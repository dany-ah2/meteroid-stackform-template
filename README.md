# Meteroid — Stackform Template

CDK template that deploys [Meteroid](https://github.com/meteroid-oss/meteroid), an open-source billing and subscription management platform, on AWS using ECS Fargate.

## What gets deployed

- **4 application services** on ECS Fargate: API (REST + gRPC), Scheduler, Metering API, Web Dashboard
- **RDS PostgreSQL 17** with logical replication (required by Meteroid for CDC)
- **ClickHouse** on Fargate with EFS persistence (usage analytics, ReplicatedMergeTree)
- **Redpanda** on Fargate with EFS persistence (Kafka-compatible event streaming)
- **Application Load Balancer** with path-based routing (REST, gRPC, Web)
- **S3 bucket** for object store (invoices, documents)
- **Secrets Manager** — 5 auto-generated secrets (JWT, encryption key, DB password, etc.)
- **VPC** with public/private subnets, NAT gateway, and Cloud Map service discovery

### Architecture

```
Internet
  │
  └── ALB (public)
        ├── /            → meteroid-web (nginx, port 80)
        ├── /api/*, /v1/ → meteroid-api (REST, port 8084)
        └── gRPC         → meteroid-api (gRPC, port 50061)

VPC (private subnets)
  ├── meteroid-api ──────→ RDS PostgreSQL, metering-api, S3
  ├── meteroid-scheduler → RDS PostgreSQL, metering-api
  ├── metering-api ──────→ ClickHouse, Redpanda
  ├── ClickHouse (EFS)
  └── Redpanda (EFS)
```

## Configuration

| Parameter | Type | Required | Default | Description |
|-----------|------|----------|---------|-------------|
| `instanceSize` | `small` \| `medium` \| `large` | Yes | — | Controls CPU/memory for all services and RDS tier |
| `enableMultiOrg` | boolean | No | `false` | Enable tenant isolation for SaaS billing |
| `domainName` | string | No | — | Custom domain (e.g., `billing.example.com`). Requires Route 53 hosted zone |
| `certificateArn` | string | No | — | ACM certificate ARN. Required if using custom domain |

### Sizing presets

| Preset | API | Scheduler | Metering | Web | ClickHouse | Redpanda | RDS |
|--------|-----|-----------|----------|-----|------------|----------|-----|
| **small** | 0.5 vCPU / 1 GB | 0.25 / 0.5 GB | 0.25 / 0.5 GB | 0.25 / 0.5 GB | 0.5 / 1 GB | 0.5 / 1 GB | db.t4g.micro |
| **medium** | 1 vCPU / 2 GB | 0.5 / 1 GB | 0.5 / 1 GB | 0.25 / 0.5 GB | 1 / 2 GB | 1 / 2 GB | db.t4g.small |
| **large** | 2 vCPU / 4 GB | 1 / 2 GB | 1 / 2 GB | 0.5 / 1 GB | 2 / 4 GB | 2 / 4 GB | db.r7g.large |

## Estimated monthly cost (us-east-1)

### Small preset (~$153/mo)

| Resource | Cost |
|----------|------|
| Fargate (6 tasks) | ~$81 |
| NAT Gateway | ~$33 |
| ALB | ~$17 |
| RDS db.t4g.micro (20 GB) | ~$15 |
| EFS (2 volumes) | ~$2 |
| Secrets Manager (5 secrets) | ~$2 |
| CloudWatch Logs + Cloud Map | ~$3 |

### Medium preset (~$280/mo)

| Resource | Cost |
|----------|------|
| Fargate (6 tasks) | ~$175 |
| NAT Gateway | ~$33 |
| ALB | ~$17 |
| RDS db.t4g.small (50 GB) | ~$35 |
| EFS (2 volumes) | ~$5 |
| Secrets Manager + Logs | ~$5 |

### Large preset (~$700/mo)

| Resource | Cost |
|----------|------|
| Fargate (6 tasks) | ~$400 |
| NAT Gateway | ~$33 |
| ALB | ~$17 |
| RDS db.r7g.large (100 GB) | ~$220 |
| EFS (2 volumes) | ~$15 |
| Secrets Manager + Logs | ~$5 |

> Data transfer and ALB LCU charges are usage-dependent and not included above.

## Deploy via Stackform

1. Register this repo as a customer template in Stackform (Templates > Create > paste the GitHub URL)
2. Stackform auto-detects `stackform.json` and populates the template fields
3. Select an AWS account, region, and configure the instance size
4. Deploy — takes 15-25 minutes

## Deploy standalone (without Stackform)

```bash
# Install dependencies
npm install

# Configure AWS credentials
export AWS_PROFILE=your-profile
export CDK_DEFAULT_ACCOUNT=123456789012
export CDK_DEFAULT_REGION=us-east-1

# Bootstrap CDK (first time only)
npx cdk bootstrap

# Deploy with default config (small)
npx cdk deploy

# Deploy with custom config
npx cdk deploy -c toolConfig='{"instanceSize":"medium","enableMultiOrg":true}'
```

## Post-deployment

1. Find the ALB URL in the CloudFormation outputs (`MeteroidUrl`)
2. Open the dashboard and create your first organization and admin user
3. Configure Stripe or payment provider in Meteroid settings
4. (Optional) Update Secrets Manager with SMTP credentials for invoice emails

## Project structure

```
bin/app.ts                     # CDK app entry point
lib/
  meteroid-stack.ts            # Main stack — wires all constructs
  sizing.ts                    # small/medium/large presets
  constructs/
    networking.ts              # VPC, security groups, Cloud Map
    secrets.ts                 # Secrets Manager (5 auto-generated)
    database.ts                # RDS PostgreSQL 17
    clickhouse.ts              # ClickHouse on Fargate + EFS
    redpanda.ts                # Redpanda on Fargate + EFS
    load-balancer.ts           # ALB with path + gRPC routing
    application.ts             # 4 Fargate services + S3 bucket
stackform.json                 # Stackform template metadata
```
