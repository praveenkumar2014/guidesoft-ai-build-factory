import { Topic } from "encore.dev/pubsub";

export interface MonitorAlertEvent {
  eventType: "monitor.down" | "monitor.degraded" | "monitor.recovered" | "alert.fired";
  monitorId: string | null;
  incidentId: string | null;
  severity: "critical" | "high" | "medium" | "low";
  title: string;
  description: string;
  occurredAt: string;
}

export const monitorAlertTopic = new Topic<MonitorAlertEvent>("monitor-alerts", {
  deliveryGuarantee: "at-least-once"
});
