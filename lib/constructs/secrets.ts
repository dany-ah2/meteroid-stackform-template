import { Construct } from "constructs";
import * as secretsmanager from "aws-cdk-lib/aws-secretsmanager";

export class MeteroidSecrets extends Construct {
  public readonly jwtSecret: secretsmanager.Secret;
  public readonly internalApiSecret: secretsmanager.Secret;
  public readonly cryptKey: secretsmanager.Secret;
  public readonly dbPassword: secretsmanager.Secret;
  public readonly clickhousePassword: secretsmanager.Secret;

  constructor(scope: Construct, id: string) {
    super(scope, id);

    this.jwtSecret = new secretsmanager.Secret(this, "JwtSecret", {
      description: "Meteroid JWT signing secret",
      generateSecretString: {
        excludePunctuation: true,
        passwordLength: 48,
      },
    });

    this.internalApiSecret = new secretsmanager.Secret(
      this,
      "InternalApiSecret",
      {
        description: "Meteroid internal service-to-service auth secret",
        generateSecretString: {
          excludePunctuation: true,
          passwordLength: 48,
        },
      },
    );

    // Must be exactly 32 characters (hex string for AES-256)
    this.cryptKey = new secretsmanager.Secret(this, "CryptKey", {
      description: "Meteroid field encryption key (32 chars)",
      generateSecretString: {
        excludePunctuation: true,
        excludeUppercase: true,
        includeSpace: false,
        passwordLength: 32,
      },
    });

    this.dbPassword = new secretsmanager.Secret(this, "DbPassword", {
      description: "Meteroid PostgreSQL password",
      generateSecretString: {
        excludePunctuation: true,
        passwordLength: 32,
      },
    });

    this.clickhousePassword = new secretsmanager.Secret(
      this,
      "ClickhousePassword",
      {
        description: "ClickHouse default user password",
        generateSecretString: {
          excludePunctuation: true,
          passwordLength: 24,
        },
      },
    );
  }
}
