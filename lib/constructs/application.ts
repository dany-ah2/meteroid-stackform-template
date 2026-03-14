import { Construct } from "constructs";
import * as ecs from "aws-cdk-lib/aws-ecs";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as logs from "aws-cdk-lib/aws-logs";
import * as elbv2 from "aws-cdk-lib/aws-elasticloadbalancingv2";
import * as servicediscovery from "aws-cdk-lib/aws-servicediscovery";
import { RemovalPolicy } from "aws-cdk-lib";
import { MeteroidSecrets } from "./secrets";
import { SizePreset } from "../sizing";

export interface ApplicationProps {
  cluster: ecs.Cluster;
  vpc: ec2.IVpc;
  securityGroup: ec2.SecurityGroup;
  namespace: servicediscovery.PrivateDnsNamespace;
  secrets: MeteroidSecrets;
  sizing: SizePreset;
  dbEndpoint: string;
  clickhouseHttpEndpoint: string;
  clickhouseTcpEndpoint: string;
  kafkaBootstrapServers: string;
  kafkaInternalServers: string;
  webTargetGroup: elbv2.ApplicationTargetGroup;
  apiRestTargetGroup: elbv2.ApplicationTargetGroup;
  apiGrpcTargetGroup: elbv2.ApplicationTargetGroup;
  albDnsName: string;
  enableMultiOrg: boolean;
  publicUrl?: string;
}

export class Application extends Construct {
  public readonly objectStoreBucket: s3.Bucket;
  public readonly apiService: ecs.FargateService;
  public readonly schedulerService: ecs.FargateService;
  public readonly meteringService: ecs.FargateService;
  public readonly webService: ecs.FargateService;

  constructor(scope: Construct, id: string, props: ApplicationProps) {
    super(scope, id);

    // S3 bucket for object store (invoices, docs)
    this.objectStoreBucket = new s3.Bucket(this, "ObjectStore", {
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      removalPolicy: RemovalPolicy.RETAIN,
      versioned: true,
    });

    const publicUrl =
      props.publicUrl || `http://${props.albDnsName}`;

    // Shared log group
    const logGroup = new logs.LogGroup(this, "Logs", {
      retention: logs.RetentionDays.TWO_WEEKS,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    // ── DATABASE_URL template ──
    // ECS resolves the secret at container startup
    const dbUrl = `postgres://meteroid:\${DB_PASSWORD}@${props.dbEndpoint}:5432/meteroid?sslmode=require`;

    // ── Shared secret references ──
    const jwtSecret = ecs.Secret.fromSecretsManager(props.secrets.jwtSecret);
    const internalApiSecret = ecs.Secret.fromSecretsManager(
      props.secrets.internalApiSecret,
    );
    const cryptKey = ecs.Secret.fromSecretsManager(props.secrets.cryptKey);
    const dbPassword = ecs.Secret.fromSecretsManager(props.secrets.dbPassword);
    const chPassword = ecs.Secret.fromSecretsManager(
      props.secrets.clickhousePassword,
    );

    // ═══════════════════════════════════════════
    // METERING API
    // ═══════════════════════════════════════════
    const meteringTaskDef = new ecs.FargateTaskDefinition(
      this,
      "MeteringTaskDef",
      { cpu: props.sizing.metering.cpu, memoryLimitMiB: props.sizing.metering.memory },
    );

    meteringTaskDef.addContainer("Metering", {
      image: ecs.ContainerImage.fromRegistry(
        "ghcr.io/meteroid-oss/metering-api:latest",
      ),
      essential: true,
      environment: {
        METERING_API_LISTEN_ADDRESS: "0.0.0.0:50062",
        KAFKA_BOOTSTRAP_SERVERS: props.kafkaInternalServers,
        KAFKA_RAW_TOPIC: "meteroid-events-raw",
        CLICKHOUSE_DATABASE: "meteroid",
        CLICKHOUSE_HTTP_ADDRESS: props.clickhouseHttpEndpoint,
        CLICKHOUSE_TCP_ADDRESS: props.clickhouseTcpEndpoint,
        CLICKHOUSE_USERNAME: "default",
        CLICKHOUSE_CLUSTER_NAME: "meteroid",
      },
      secrets: {
        INTERNAL_API_SECRET: internalApiSecret,
        CLICKHOUSE_PASSWORD: chPassword,
      },
      portMappings: [{ containerPort: 50062 }],
      logging: ecs.LogDrivers.awsLogs({
        streamPrefix: "metering",
        logGroup,
      }),
    });

    this.meteringService = new ecs.FargateService(this, "MeteringService", {
      cluster: props.cluster,
      taskDefinition: meteringTaskDef,
      desiredCount: 1,
      securityGroups: [props.securityGroup],
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      cloudMapOptions: {
        name: "metering-api",
        cloudMapNamespace: props.namespace,
      },
      enableExecuteCommand: true,
    });

    // ═══════════════════════════════════════════
    // METEROID API
    // ═══════════════════════════════════════════
    const apiTaskDef = new ecs.FargateTaskDefinition(this, "ApiTaskDef", {
      cpu: props.sizing.api.cpu,
      memoryLimitMiB: props.sizing.api.memory,
    });

    const apiContainer = apiTaskDef.addContainer("Api", {
      image: ecs.ContainerImage.fromRegistry(
        "ghcr.io/meteroid-oss/meteroid-api:latest",
      ),
      essential: true,
      environment: {
        DATABASE_URL: dbUrl,
        METEROID_API_LISTEN_ADDRESS: "0.0.0.0:50061",
        METEROID_REST_API_LISTEN_ADDRESS: "0.0.0.0:8084",
        METERING_API_EXTERNAL_URL: "http://metering-api.meteroid.local:50062",
        ENABLE_MULTI_ORGANIZATION: props.enableMultiOrg ? "true" : "false",
        METEROID_PUBLIC_URL: publicUrl,
        OBJECT_STORE_URI: `s3://${this.objectStoreBucket.bucketName}`,
      },
      secrets: {
        JWT_SECRET: jwtSecret,
        INTERNAL_API_SECRET: internalApiSecret,
        SECRETS_CRYPT_KEY: cryptKey,
        DB_PASSWORD: dbPassword,
      },
      portMappings: [
        { containerPort: 8084 },
        { containerPort: 50061 },
      ],
      healthCheck: {
        command: [
          "CMD-SHELL",
          "/bin/grpc_health_probe -addr=:50061 || exit 1",
        ],
        interval: { toSeconds: () => 10 } as any,
        timeout: { toSeconds: () => 5 } as any,
        retries: 10,
        startPeriod: { toSeconds: () => 60 } as any,
      },
      logging: ecs.LogDrivers.awsLogs({
        streamPrefix: "meteroid-api",
        logGroup,
      }),
    });

    this.objectStoreBucket.grantReadWrite(apiTaskDef.taskRole);

    this.apiService = new ecs.FargateService(this, "ApiService", {
      cluster: props.cluster,
      taskDefinition: apiTaskDef,
      desiredCount: 1,
      securityGroups: [props.securityGroup],
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      cloudMapOptions: {
        name: "meteroid-api",
        cloudMapNamespace: props.namespace,
      },
      enableExecuteCommand: true,
    });

    // Register with ALB target groups
    this.apiService.attachToApplicationTargetGroup(props.apiRestTargetGroup);
    this.apiService.attachToApplicationTargetGroup(props.apiGrpcTargetGroup);

    // ═══════════════════════════════════════════
    // METEROID SCHEDULER
    // ═══════════════════════════════════════════
    const schedulerTaskDef = new ecs.FargateTaskDefinition(
      this,
      "SchedulerTaskDef",
      {
        cpu: props.sizing.scheduler.cpu,
        memoryLimitMiB: props.sizing.scheduler.memory,
      },
    );

    schedulerTaskDef.addContainer("Scheduler", {
      image: ecs.ContainerImage.fromRegistry(
        "ghcr.io/meteroid-oss/meteroid-scheduler:latest",
      ),
      essential: true,
      environment: {
        DATABASE_URL: dbUrl,
        METEROID_API_LISTEN_ADDRESS: "0.0.0.0:50061",
        METEROID_REST_API_LISTEN_ADDRESS: "0.0.0.0:8084",
        METERING_API_EXTERNAL_URL: "http://metering-api.meteroid.local:50062",
        ENABLE_MULTI_ORGANIZATION: props.enableMultiOrg ? "true" : "false",
        METEROID_PUBLIC_URL: publicUrl,
        OBJECT_STORE_URI: `s3://${this.objectStoreBucket.bucketName}`,
      },
      secrets: {
        JWT_SECRET: jwtSecret,
        INTERNAL_API_SECRET: internalApiSecret,
        SECRETS_CRYPT_KEY: cryptKey,
        DB_PASSWORD: dbPassword,
      },
      logging: ecs.LogDrivers.awsLogs({
        streamPrefix: "scheduler",
        logGroup,
      }),
    });

    this.objectStoreBucket.grantReadWrite(schedulerTaskDef.taskRole);

    this.schedulerService = new ecs.FargateService(
      this,
      "SchedulerService",
      {
        cluster: props.cluster,
        taskDefinition: schedulerTaskDef,
        desiredCount: 1,
        securityGroups: [props.securityGroup],
        vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
        enableExecuteCommand: true,
      },
    );

    // ═══════════════════════════════════════════
    // METEROID WEB
    // ═══════════════════════════════════════════
    const webTaskDef = new ecs.FargateTaskDefinition(this, "WebTaskDef", {
      cpu: props.sizing.web.cpu,
      memoryLimitMiB: props.sizing.web.memory,
    });

    webTaskDef.addContainer("Web", {
      image: ecs.ContainerImage.fromRegistry(
        "ghcr.io/meteroid-oss/meteroid-web:latest",
      ),
      essential: true,
      environment: {
        VITE_METEROID_API_EXTERNAL_URL: `${publicUrl}`,
        VITE_METEROID_REST_API_EXTERNAL_URL: `${publicUrl}`,
      },
      portMappings: [{ containerPort: 80 }],
      logging: ecs.LogDrivers.awsLogs({
        streamPrefix: "web",
        logGroup,
      }),
    });

    this.webService = new ecs.FargateService(this, "WebService", {
      cluster: props.cluster,
      taskDefinition: webTaskDef,
      desiredCount: 1,
      securityGroups: [props.securityGroup],
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      enableExecuteCommand: true,
    });

    this.webService.attachToApplicationTargetGroup(props.webTargetGroup);
  }
}
