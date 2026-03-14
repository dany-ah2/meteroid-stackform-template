import { Construct } from "constructs";
import * as ecs from "aws-cdk-lib/aws-ecs";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as efs from "aws-cdk-lib/aws-efs";
import * as logs from "aws-cdk-lib/aws-logs";
import * as servicediscovery from "aws-cdk-lib/aws-servicediscovery";
import { RemovalPolicy } from "aws-cdk-lib";

export interface RedpandaProps {
  cluster: ecs.Cluster;
  vpc: ec2.IVpc;
  securityGroup: ec2.SecurityGroup;
  namespace: servicediscovery.PrivateDnsNamespace;
  cpu: number;
  memory: number;
  jvmMemory: string;
}

export class Redpanda extends Construct {
  public readonly service: ecs.FargateService;
  public readonly bootstrapServers: string;
  public readonly internalBootstrapServers: string;

  constructor(scope: Construct, id: string, props: RedpandaProps) {
    super(scope, id);

    // EFS for persistent Redpanda data
    const fileSystem = new efs.FileSystem(this, "Efs", {
      vpc: props.vpc,
      encrypted: true,
      removalPolicy: RemovalPolicy.RETAIN,
      performanceMode: efs.PerformanceMode.GENERAL_PURPOSE,
      throughputMode: efs.ThroughputMode.ELASTIC,
      securityGroup: props.securityGroup,
    });

    const accessPoint = fileSystem.addAccessPoint("Data", {
      path: "/redpanda-data",
      posixUser: { uid: "101", gid: "101" },
      createAcl: { ownerUid: "101", ownerGid: "101", permissions: "755" },
    });

    // Task definition
    const taskDef = new ecs.FargateTaskDefinition(this, "TaskDef", {
      cpu: props.cpu,
      memoryLimitMiB: props.memory,
    });

    taskDef.addVolume({
      name: "rp-data",
      efsVolumeConfiguration: {
        fileSystemId: fileSystem.fileSystemId,
        transitEncryption: "ENABLED",
        authorizationConfig: {
          accessPointId: accessPoint.accessPointId,
          iam: "ENABLED",
        },
      },
    });

    const logGroup = new logs.LogGroup(this, "Logs", {
      retention: logs.RetentionDays.TWO_WEEKS,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    // Redpanda broker
    const broker = taskDef.addContainer("Redpanda", {
      image: ecs.ContainerImage.fromRegistry(
        "docker.redpanda.com/redpandadata/redpanda:v23.3.1",
      ),
      essential: true,
      command: [
        "redpanda",
        "start",
        "--smp", "1",
        "--memory", props.jvmMemory,
        "--overprovisioned",
        "--node-id", "0",
        "--kafka-addr", "INTERNAL://0.0.0.0:29092,EXTERNAL://0.0.0.0:9092",
        "--advertise-kafka-addr",
        "INTERNAL://redpanda.meteroid.local:29092,EXTERNAL://redpanda.meteroid.local:9092",
      ],
      portMappings: [
        { containerPort: 9092, protocol: ecs.Protocol.TCP },
        { containerPort: 29092, protocol: ecs.Protocol.TCP },
      ],
      healthCheck: {
        command: [
          "CMD-SHELL",
          "rpk cluster health | grep -E 'Healthy:.+true' || exit 1",
        ],
        interval: { toSeconds: () => 10 } as any,
        timeout: { toSeconds: () => 5 } as any,
        retries: 20,
        startPeriod: { toSeconds: () => 30 } as any,
      },
      logging: ecs.LogDrivers.awsLogs({
        streamPrefix: "redpanda",
        logGroup,
      }),
    });

    broker.addMountPoints({
      sourceVolume: "rp-data",
      containerPath: "/var/lib/redpanda/data",
      readOnly: false,
    });

    // Topic creator sidecar — runs once, then exits
    const topicCreator = taskDef.addContainer("TopicCreator", {
      image: ecs.ContainerImage.fromRegistry(
        "docker.redpanda.com/redpandadata/redpanda:v23.3.1",
      ),
      essential: false,
      command: [
        "bash",
        "-c",
        // Wait for Redpanda to be healthy, then create topic
        "until rpk cluster health --brokers redpanda.meteroid.local:29092 2>/dev/null | grep -q 'Healthy.*true'; do sleep 2; done && " +
        "rpk topic create meteroid-events-raw --brokers redpanda.meteroid.local:29092 || true",
      ],
      logging: ecs.LogDrivers.awsLogs({
        streamPrefix: "rp-topic-init",
        logGroup,
      }),
    });

    topicCreator.addContainerDependencies({
      container: broker,
      condition: ecs.ContainerDependencyCondition.HEALTHY,
    });

    // Grant EFS access
    fileSystem.grantRootAccess(taskDef.taskRole);
    fileSystem.grant(taskDef.taskRole, "elasticfilesystem:ClientMount", "elasticfilesystem:ClientWrite");

    // Fargate service with Cloud Map
    this.service = new ecs.FargateService(this, "Service", {
      cluster: props.cluster,
      taskDefinition: taskDef,
      desiredCount: 1,
      securityGroups: [props.securityGroup],
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      cloudMapOptions: {
        name: "redpanda",
        cloudMapNamespace: props.namespace,
      },
      enableExecuteCommand: true,
    });

    this.bootstrapServers = "redpanda.meteroid.local:9092";
    this.internalBootstrapServers = "redpanda.meteroid.local:29092";
  }
}
