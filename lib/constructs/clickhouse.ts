import { Construct } from "constructs";
import * as ecs from "aws-cdk-lib/aws-ecs";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as efs from "aws-cdk-lib/aws-efs";
import * as logs from "aws-cdk-lib/aws-logs";
import * as secretsmanager from "aws-cdk-lib/aws-secretsmanager";
import * as servicediscovery from "aws-cdk-lib/aws-servicediscovery";
import { RemovalPolicy } from "aws-cdk-lib";

export interface ClickHouseProps {
  cluster: ecs.Cluster;
  vpc: ec2.IVpc;
  securityGroup: ec2.SecurityGroup;
  namespace: servicediscovery.PrivateDnsNamespace;
  password: secretsmanager.Secret;
  cpu: number;
  memory: number;
}

// ClickHouse cluster config for single-node with embedded Keeper
const CLICKHOUSE_CONFIG_XML = `<clickhouse>
  <keeper_server>
    <tcp_port>9181</tcp_port>
    <server_id>1</server_id>
    <log_storage_path>/var/lib/clickhouse/coordination/log</log_storage_path>
    <snapshot_storage_path>/var/lib/clickhouse/coordination/snapshots</snapshot_storage_path>
    <coordination_settings>
      <operation_timeout_ms>10000</operation_timeout_ms>
      <session_timeout_ms>30000</session_timeout_ms>
    </coordination_settings>
    <raft_configuration>
      <server><id>1</id><hostname>localhost</hostname><port>9234</port></server>
    </raft_configuration>
  </keeper_server>
  <zookeeper>
    <node><host>localhost</host><port>9181</port></node>
  </zookeeper>
  <remote_servers>
    <meteroid>
      <shard>
        <replica><host>localhost</host><port>9000</port></replica>
      </shard>
    </meteroid>
  </remote_servers>
  <macros>
    <cluster>meteroid</cluster>
    <shard>1</shard>
    <replica>replica-1</replica>
  </macros>
</clickhouse>`;

export class ClickHouse extends Construct {
  public readonly service: ecs.FargateService;
  public readonly httpEndpoint: string;
  public readonly tcpEndpoint: string;

  constructor(scope: Construct, id: string, props: ClickHouseProps) {
    super(scope, id);

    // EFS for persistent ClickHouse data
    const fileSystem = new efs.FileSystem(this, "Efs", {
      vpc: props.vpc,
      encrypted: true,
      removalPolicy: RemovalPolicy.RETAIN,
      performanceMode: efs.PerformanceMode.GENERAL_PURPOSE,
      throughputMode: efs.ThroughputMode.ELASTIC,
      securityGroup: props.securityGroup,
    });

    const dataAccessPoint = fileSystem.addAccessPoint("Data", {
      path: "/clickhouse-data",
      posixUser: { uid: "101", gid: "101" },
      createAcl: { ownerUid: "101", ownerGid: "101", permissions: "755" },
    });

    const coordAccessPoint = fileSystem.addAccessPoint("Coordination", {
      path: "/clickhouse-coordination",
      posixUser: { uid: "101", gid: "101" },
      createAcl: { ownerUid: "101", ownerGid: "101", permissions: "755" },
    });

    // Task definition
    const taskDef = new ecs.FargateTaskDefinition(this, "TaskDef", {
      cpu: props.cpu,
      memoryLimitMiB: props.memory,
    });

    taskDef.addVolume({
      name: "ch-data",
      efsVolumeConfiguration: {
        fileSystemId: fileSystem.fileSystemId,
        transitEncryption: "ENABLED",
        authorizationConfig: {
          accessPointId: dataAccessPoint.accessPointId,
          iam: "ENABLED",
        },
      },
    });

    taskDef.addVolume({
      name: "ch-coordination",
      efsVolumeConfiguration: {
        fileSystemId: fileSystem.fileSystemId,
        transitEncryption: "ENABLED",
        authorizationConfig: {
          accessPointId: coordAccessPoint.accessPointId,
          iam: "ENABLED",
        },
      },
    });

    // Init container — writes cluster config XML
    const initContainer = taskDef.addContainer("InitConfig", {
      image: ecs.ContainerImage.fromRegistry("alpine:3.20"),
      essential: false,
      command: [
        "sh",
        "-c",
        `mkdir -p /etc/clickhouse-server/config.d && cat > /etc/clickhouse-server/config.d/cluster.xml << 'XMLEOF'\n${CLICKHOUSE_CONFIG_XML}\nXMLEOF`,
      ],
      logging: ecs.LogDrivers.awsLogs({
        streamPrefix: "ch-init",
        logGroup: new logs.LogGroup(this, "InitLogs", {
          retention: logs.RetentionDays.ONE_WEEK,
          removalPolicy: RemovalPolicy.DESTROY,
        }),
      }),
    });

    // Share config via a tmpfs volume
    taskDef.addVolume({ name: "ch-config" });
    initContainer.addMountPoints({
      sourceVolume: "ch-config",
      containerPath: "/etc/clickhouse-server/config.d",
      readOnly: false,
    });

    // Main ClickHouse container
    const container = taskDef.addContainer("ClickHouse", {
      image: ecs.ContainerImage.fromRegistry(
        "clickhouse/clickhouse-server:25.6.2-alpine",
      ),
      essential: true,
      environment: {
        CLICKHOUSE_DB: "meteroid",
        CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT: "1",
      },
      secrets: {
        CLICKHOUSE_USER: ecs.Secret.fromSecretsManager(props.password, "username"),
        CLICKHOUSE_PASSWORD: ecs.Secret.fromSecretsManager(props.password),
      },
      portMappings: [
        { containerPort: 8123, protocol: ecs.Protocol.TCP },
        { containerPort: 9000, protocol: ecs.Protocol.TCP },
      ],
      healthCheck: {
        command: [
          "CMD-SHELL",
          "wget --no-verbose --tries=1 --spider http://localhost:8123/ping || exit 1",
        ],
        interval: { toSeconds: () => 10 } as any,
        timeout: { toSeconds: () => 5 } as any,
        retries: 20,
      },
      logging: ecs.LogDrivers.awsLogs({
        streamPrefix: "clickhouse",
        logGroup: new logs.LogGroup(this, "Logs", {
          retention: logs.RetentionDays.TWO_WEEKS,
          removalPolicy: RemovalPolicy.DESTROY,
        }),
      }),
    });

    container.addContainerDependencies({
      container: initContainer,
      condition: ecs.ContainerDependencyCondition.SUCCESS,
    });

    container.addMountPoints(
      {
        sourceVolume: "ch-data",
        containerPath: "/var/lib/clickhouse",
        readOnly: false,
      },
      {
        sourceVolume: "ch-coordination",
        containerPath: "/var/lib/clickhouse/coordination",
        readOnly: false,
      },
      {
        sourceVolume: "ch-config",
        containerPath: "/etc/clickhouse-server/config.d",
        readOnly: true,
      },
    );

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
        name: "clickhouse",
        cloudMapNamespace: props.namespace,
      },
      enableExecuteCommand: true,
    });

    this.httpEndpoint = "http://clickhouse.meteroid.local:8123";
    this.tcpEndpoint = "clickhouse.meteroid.local:9000";
  }
}
