import { Construct } from "constructs";
import * as rds from "aws-cdk-lib/aws-rds";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as secretsmanager from "aws-cdk-lib/aws-secretsmanager";
import { RemovalPolicy } from "aws-cdk-lib";

export interface DatabaseProps {
  vpc: ec2.IVpc;
  securityGroup: ec2.SecurityGroup;
  instanceClass: string;
  allocatedStorage: number;
  password: secretsmanager.Secret;
}

export class Database extends Construct {
  public readonly instance: rds.DatabaseInstance;
  public readonly databaseName: string;
  public readonly username: string;

  constructor(scope: Construct, id: string, props: DatabaseProps) {
    super(scope, id);

    this.databaseName = "meteroid";
    this.username = "meteroid";

    // Parameter group with logical replication (required by Meteroid for CDC/Svix)
    const parameterGroup = new rds.ParameterGroup(this, "PgParams", {
      engine: rds.DatabaseInstanceEngine.postgres({
        version: rds.PostgresEngineVersion.VER_17,
      }),
      parameters: {
        "rds.logical_replication": "1",
        "shared_preload_libraries": "pg_stat_statements",
      },
    });

    this.instance = new rds.DatabaseInstance(this, "Instance", {
      engine: rds.DatabaseInstanceEngine.postgres({
        version: rds.PostgresEngineVersion.VER_17,
      }),
      instanceType: new ec2.InstanceType(
        props.instanceClass.replace("db.", ""),
      ),
      vpc: props.vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      securityGroups: [props.securityGroup],
      databaseName: this.databaseName,
      credentials: rds.Credentials.fromPassword(
        this.username,
        props.password.secretValue,
      ),
      parameterGroup,
      allocatedStorage: props.allocatedStorage,
      maxAllocatedStorage: props.allocatedStorage * 4,
      storageEncrypted: true,
      multiAz: false, // Phase 2
      deletionProtection: false, // Template default; user can override
      removalPolicy: RemovalPolicy.SNAPSHOT,
      backupRetention: { toDays: () => 7 } as any,
    });
  }

  /** Connection string for Meteroid services */
  public connectionUrl(password: secretsmanager.Secret): string {
    // At runtime, ECS resolves the secret ARN; here we build the template
    return `postgres://${this.username}:\${DB_PASSWORD}@${this.instance.instanceEndpoint.hostname}:5432/${this.databaseName}?sslmode=require`;
  }
}
