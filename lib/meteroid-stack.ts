import { Stack, StackProps, CfnOutput } from "aws-cdk-lib";
import * as ecs from "aws-cdk-lib/aws-ecs";
import { Construct } from "constructs";
import { Networking } from "./constructs/networking";
import { MeteroidSecrets } from "./constructs/secrets";
import { Database } from "./constructs/database";
import { ClickHouse } from "./constructs/clickhouse";
import { Redpanda } from "./constructs/redpanda";
import { LoadBalancer } from "./constructs/load-balancer";
import { Application } from "./constructs/application";
import { getSizePreset, InstanceSize } from "./sizing";

export interface MeteroidStackProps extends StackProps {
  instanceSize: InstanceSize;
  enableMultiOrg: boolean;
  domainName?: string;
  certificateArn?: string;
}

export class MeteroidStack extends Stack {
  constructor(scope: Construct, id: string, props: MeteroidStackProps) {
    super(scope, id, props);

    const sizing = getSizePreset(props.instanceSize);

    // ── Networking ──
    const networking = new Networking(this, "Networking", {
      prefix: "meteroid",
    });

    // ── Secrets ──
    const secrets = new MeteroidSecrets(this, "Secrets");

    // ── Database ──
    const database = new Database(this, "Database", {
      vpc: networking.vpc,
      securityGroup: networking.dbSecurityGroup,
      instanceClass: sizing.dbInstanceClass,
      allocatedStorage: sizing.rdsAllocatedStorage,
      password: secrets.dbPassword,
    });

    // ── ECS Cluster ──
    const cluster = new ecs.Cluster(this, "Cluster", {
      vpc: networking.vpc,
      containerInsightsV2: ecs.ContainerInsights.ENHANCED,
    });

    // ── ClickHouse ──
    const clickhouse = new ClickHouse(this, "ClickHouse", {
      cluster,
      vpc: networking.vpc,
      securityGroup: networking.dataSecurityGroup,
      namespace: networking.namespace,
      password: secrets.clickhousePassword,
      cpu: sizing.clickhouse.cpu,
      memory: sizing.clickhouse.memory,
    });

    // ── Redpanda ──
    const redpanda = new Redpanda(this, "Redpanda", {
      cluster,
      vpc: networking.vpc,
      securityGroup: networking.dataSecurityGroup,
      namespace: networking.namespace,
      cpu: sizing.redpanda.cpu,
      memory: sizing.redpanda.memory,
      jvmMemory: sizing.redpanda.jvmMemory,
    });

    // ── Load Balancer ──
    const lb = new LoadBalancer(this, "LoadBalancer", {
      vpc: networking.vpc,
      securityGroup: networking.albSecurityGroup,
      certificateArn: props.certificateArn,
    });

    // ── Application Services ──
    const publicUrl = props.domainName
      ? `https://${props.domainName}`
      : undefined;

    const app = new Application(this, "Application", {
      cluster,
      vpc: networking.vpc,
      securityGroup: networking.appSecurityGroup,
      namespace: networking.namespace,
      secrets,
      sizing,
      dbEndpoint: database.instance.instanceEndpoint.hostname,
      clickhouseHttpEndpoint: clickhouse.httpEndpoint,
      clickhouseTcpEndpoint: clickhouse.tcpEndpoint,
      kafkaBootstrapServers: redpanda.bootstrapServers,
      kafkaInternalServers: redpanda.internalBootstrapServers,
      webTargetGroup: lb.webTargetGroup,
      apiRestTargetGroup: lb.apiRestTargetGroup,
      apiGrpcTargetGroup: lb.apiGrpcTargetGroup,
      albDnsName: lb.dnsName,
      enableMultiOrg: props.enableMultiOrg,
      publicUrl,
    });

    // ── Outputs ──
    new CfnOutput(this, "MeteroidUrl", {
      value: publicUrl || `http://${lb.dnsName}`,
      description: "Meteroid dashboard URL",
    });

    new CfnOutput(this, "MeteroidApiRestUrl", {
      value: `${publicUrl || `http://${lb.dnsName}`}/api`,
      description: "Meteroid REST API endpoint",
    });

    new CfnOutput(this, "DatabaseEndpoint", {
      value: database.instance.instanceEndpoint.hostname,
      description: "RDS PostgreSQL endpoint",
    });

    new CfnOutput(this, "ObjectStoreBucket", {
      value: app.objectStoreBucket.bucketName,
      description: "S3 bucket for invoices and documents",
    });
  }
}
