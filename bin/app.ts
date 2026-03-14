#!/usr/bin/env node
import "source-map-support/register";
import * as cdk from "aws-cdk-lib";
import { MeteroidStack } from "../lib/meteroid-stack";
import { InstanceSize } from "../lib/sizing";

const app = new cdk.App();

// Stackform passes user configuration via cdk.json context → toolConfig
const config = app.node.tryGetContext("toolConfig") || {};

const stackName =
  process.env.STACK_NAME || `Meteroid-${config.instanceSize || "small"}`;

new MeteroidStack(app, stackName, {
  env: {
    account: process.env.ACCOUNT_ID || process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.ACCOUNT_REGION || process.env.CDK_DEFAULT_REGION,
  },
  instanceSize: (config.instanceSize as InstanceSize) || "small",
  enableMultiOrg: config.enableMultiOrg === true,
  domainName: config.domainName || undefined,
  certificateArn: config.certificateArn || undefined,
});
