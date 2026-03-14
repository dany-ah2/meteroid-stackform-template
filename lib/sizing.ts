export type InstanceSize = "small" | "medium" | "large";

export interface SizePreset {
  api: { cpu: number; memory: number };
  scheduler: { cpu: number; memory: number };
  metering: { cpu: number; memory: number };
  web: { cpu: number; memory: number };
  clickhouse: { cpu: number; memory: number };
  redpanda: { cpu: number; memory: number; jvmMemory: string };
  dbInstanceClass: string;
  rdsAllocatedStorage: number;
}

const PRESETS: Record<InstanceSize, SizePreset> = {
  small: {
    api: { cpu: 512, memory: 1024 },
    scheduler: { cpu: 256, memory: 512 },
    metering: { cpu: 256, memory: 512 },
    web: { cpu: 256, memory: 512 },
    clickhouse: { cpu: 512, memory: 1024 },
    redpanda: { cpu: 512, memory: 1024, jvmMemory: "512M" },
    dbInstanceClass: "db.t4g.micro",
    rdsAllocatedStorage: 20,
  },
  medium: {
    api: { cpu: 1024, memory: 2048 },
    scheduler: { cpu: 512, memory: 1024 },
    metering: { cpu: 512, memory: 1024 },
    web: { cpu: 256, memory: 512 },
    clickhouse: { cpu: 1024, memory: 2048 },
    redpanda: { cpu: 1024, memory: 2048, jvmMemory: "1G" },
    dbInstanceClass: "db.t4g.small",
    rdsAllocatedStorage: 50,
  },
  large: {
    api: { cpu: 2048, memory: 4096 },
    scheduler: { cpu: 1024, memory: 2048 },
    metering: { cpu: 1024, memory: 2048 },
    web: { cpu: 512, memory: 1024 },
    clickhouse: { cpu: 2048, memory: 4096 },
    redpanda: { cpu: 2048, memory: 4096, jvmMemory: "2G" },
    dbInstanceClass: "db.r7g.large",
    rdsAllocatedStorage: 100,
  },
};

export function getSizePreset(size: InstanceSize): SizePreset {
  return PRESETS[size] || PRESETS.small;
}
