import { Construct } from "constructs";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as servicediscovery from "aws-cdk-lib/aws-servicediscovery";

export interface NetworkingProps {
  prefix: string;
}

export class Networking extends Construct {
  public readonly vpc: ec2.IVpc;
  public readonly albSecurityGroup: ec2.SecurityGroup;
  public readonly appSecurityGroup: ec2.SecurityGroup;
  public readonly dbSecurityGroup: ec2.SecurityGroup;
  public readonly dataSecurityGroup: ec2.SecurityGroup;
  public readonly namespace: servicediscovery.PrivateDnsNamespace;

  constructor(scope: Construct, id: string, props: NetworkingProps) {
    super(scope, id);

    this.vpc = new ec2.Vpc(this, "Vpc", {
      maxAzs: 2,
      natGateways: 1,
      subnetConfiguration: [
        { name: "Public", subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
        {
          name: "Private",
          subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
          cidrMask: 24,
        },
      ],
    });

    // ALB security group — public HTTP/HTTPS + gRPC
    this.albSecurityGroup = new ec2.SecurityGroup(this, "AlbSg", {
      vpc: this.vpc,
      description: "ALB - public inbound",
    });
    this.albSecurityGroup.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(80));
    this.albSecurityGroup.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(443));

    // App services security group
    this.appSecurityGroup = new ec2.SecurityGroup(this, "AppSg", {
      vpc: this.vpc,
      description: "Meteroid app services",
    });
    this.appSecurityGroup.addIngressRule(
      this.albSecurityGroup,
      ec2.Port.tcp(8084),
      "REST from ALB",
    );
    this.appSecurityGroup.addIngressRule(
      this.albSecurityGroup,
      ec2.Port.tcp(50061),
      "gRPC from ALB",
    );
    this.appSecurityGroup.addIngressRule(
      this.albSecurityGroup,
      ec2.Port.tcp(80),
      "Web from ALB",
    );
    // App-to-app communication (metering gRPC, internal API)
    this.appSecurityGroup.addIngressRule(
      this.appSecurityGroup,
      ec2.Port.allTcp(),
      "Inter-service",
    );

    // Database security group — only app services can connect
    this.dbSecurityGroup = new ec2.SecurityGroup(this, "DbSg", {
      vpc: this.vpc,
      description: "RDS PostgreSQL",
    });
    this.dbSecurityGroup.addIngressRule(
      this.appSecurityGroup,
      ec2.Port.tcp(5432),
      "PG from app",
    );

    // Data services (ClickHouse + Redpanda) — only app services connect
    this.dataSecurityGroup = new ec2.SecurityGroup(this, "DataSg", {
      vpc: this.vpc,
      description: "ClickHouse + Redpanda",
    });
    this.dataSecurityGroup.addIngressRule(
      this.appSecurityGroup,
      ec2.Port.tcp(8123),
      "ClickHouse HTTP",
    );
    this.dataSecurityGroup.addIngressRule(
      this.appSecurityGroup,
      ec2.Port.tcp(9000),
      "ClickHouse TCP",
    );
    this.dataSecurityGroup.addIngressRule(
      this.appSecurityGroup,
      ec2.Port.tcp(9092),
      "Kafka external",
    );
    this.dataSecurityGroup.addIngressRule(
      this.dataSecurityGroup,
      ec2.Port.tcp(29092),
      "Kafka internal",
    );
    // ClickHouse needs to reach Redpanda for Kafka engine
    this.dataSecurityGroup.addIngressRule(
      this.dataSecurityGroup,
      ec2.Port.allTcp(),
      "Data inter-service",
    );

    // Cloud Map namespace for service discovery
    this.namespace = new servicediscovery.PrivateDnsNamespace(
      this,
      "Namespace",
      {
        name: "meteroid.local",
        vpc: this.vpc,
      },
    );
  }
}
