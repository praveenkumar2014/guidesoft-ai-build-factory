import { CronJob } from "encore.dev/cron";
import { sweepMonitorsCronHandler } from "./api.ts";

export const uptimeSweepJob = new CronJob("uptime-sweep", {
  title: "Periodic Endpoint Uptime Sweep",
  every: "5m",
  endpoint: sweepMonitorsCronHandler
});
