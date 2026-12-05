import { SQLDatabase } from "encore.dev/storage/sqldb";
import { Topic } from "encore.dev/pubsub";

export const db = new SQLDatabase("gs_gs_webhook_relay", {
  migrations: "./migrations"
});

export interface EventPublishedMessage {
  eventId: string;
  eventType: string;
  source: string;
  payloadJson: string;
  publishedBy: string;
}

export const eventPublishedTopic = new Topic<EventPublishedMessage>("event-published", {
  deliveryGuarantee: "at-least-once"
});

export interface DlqRetryMessage {
  deliveryId: string;
  requestedBy: string;
}

export const dlqRetryTopic = new Topic<DlqRetryMessage>("dlq-retry", {
  deliveryGuarantee: "at-least-once"
});
