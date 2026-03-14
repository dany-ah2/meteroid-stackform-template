import { Construct } from "constructs";
import * as elbv2 from "aws-cdk-lib/aws-elasticloadbalancingv2";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as ecs from "aws-cdk-lib/aws-ecs";
import { Duration } from "aws-cdk-lib";

export interface LoadBalancerProps {
  vpc: ec2.IVpc;
  securityGroup: ec2.SecurityGroup;
  certificateArn?: string;
}

export class LoadBalancer extends Construct {
  public readonly alb: elbv2.ApplicationLoadBalancer;
  public readonly webTargetGroup: elbv2.ApplicationTargetGroup;
  public readonly apiRestTargetGroup: elbv2.ApplicationTargetGroup;
  public readonly apiGrpcTargetGroup: elbv2.ApplicationTargetGroup;
  public readonly dnsName: string;

  constructor(scope: Construct, id: string, props: LoadBalancerProps) {
    super(scope, id);

    this.alb = new elbv2.ApplicationLoadBalancer(this, "Alb", {
      vpc: props.vpc,
      internetFacing: true,
      securityGroup: props.securityGroup,
    });

    this.dnsName = this.alb.loadBalancerDnsName;

    // Target groups
    this.webTargetGroup = new elbv2.ApplicationTargetGroup(this, "WebTg", {
      vpc: props.vpc,
      port: 80,
      protocol: elbv2.ApplicationProtocol.HTTP,
      targetType: elbv2.TargetType.IP,
      healthCheck: {
        path: "/",
        interval: Duration.seconds(30),
        healthyThresholdCount: 2,
      },
    });

    this.apiRestTargetGroup = new elbv2.ApplicationTargetGroup(
      this,
      "ApiRestTg",
      {
        vpc: props.vpc,
        port: 8084,
        protocol: elbv2.ApplicationProtocol.HTTP,
        targetType: elbv2.TargetType.IP,
        healthCheck: {
          path: "/health",
          port: "8084",
          interval: Duration.seconds(30),
          healthyThresholdCount: 2,
        },
      },
    );

    this.apiGrpcTargetGroup = new elbv2.ApplicationTargetGroup(
      this,
      "ApiGrpcTg",
      {
        vpc: props.vpc,
        port: 50061,
        protocol: elbv2.ApplicationProtocol.HTTP,
        protocolVersion: elbv2.ApplicationProtocolVersion.GRPC,
        targetType: elbv2.TargetType.IP,
        healthCheck: {
          enabled: true,
          interval: Duration.seconds(30),
          healthyThresholdCount: 2,
          // gRPC health check
          healthyGrpcCodes: "0-99",
        },
      },
    );

    // HTTP listener with path-based routing
    const httpListener = this.alb.addListener("Http", {
      port: 80,
      protocol: elbv2.ApplicationProtocol.HTTP,
      defaultTargetGroups: [this.webTargetGroup],
    });

    // API REST routes: /api/* and /v1/*
    httpListener.addAction("ApiRestRoute", {
      priority: 10,
      conditions: [
        elbv2.ListenerCondition.pathPatterns(["/api/*", "/v1/*"]),
      ],
      action: elbv2.ListenerAction.forward([this.apiRestTargetGroup]),
    });

    // gRPC routes — match on content-type header
    httpListener.addAction("GrpcRoute", {
      priority: 5,
      conditions: [
        elbv2.ListenerCondition.httpHeader("content-type", [
          "application/grpc",
          "application/grpc+proto",
        ]),
      ],
      action: elbv2.ListenerAction.forward([this.apiGrpcTargetGroup]),
    });

    // If HTTPS certificate provided, add HTTPS listener and redirect HTTP
    if (props.certificateArn) {
      const httpsListener = this.alb.addListener("Https", {
        port: 443,
        protocol: elbv2.ApplicationProtocol.HTTPS,
        certificates: [
          elbv2.ListenerCertificate.fromArn(props.certificateArn),
        ],
        defaultTargetGroups: [this.webTargetGroup],
      });

      httpsListener.addAction("ApiRestRoute", {
        priority: 10,
        conditions: [
          elbv2.ListenerCondition.pathPatterns(["/api/*", "/v1/*"]),
        ],
        action: elbv2.ListenerAction.forward([this.apiRestTargetGroup]),
      });

      httpsListener.addAction("GrpcRoute", {
        priority: 5,
        conditions: [
          elbv2.ListenerCondition.httpHeader("content-type", [
            "application/grpc",
            "application/grpc+proto",
          ]),
        ],
        action: elbv2.ListenerAction.forward([this.apiGrpcTargetGroup]),
      });

      // Redirect HTTP to HTTPS
      httpListener.addAction("HttpsRedirect", {
        priority: 1,
        conditions: [elbv2.ListenerCondition.pathPatterns(["*"])],
        action: elbv2.ListenerAction.redirect({
          protocol: "HTTPS",
          port: "443",
          permanent: true,
        }),
      });
    }
  }
}
