import { SQLDatabase } from "encore.dev/storage/sqldb";
import { Topic } from "encore.dev/pubsub";
import type { TicketPriority, TicketStatus } from "../shared/validation";

export const db = new SQLDatabase("gs_gs_support_desk", {
  migrations: "./migrations"
});

export interface TicketEventMessage {
  eventType: "ticket.created" | "ticket.updated" | "ticket.status_changed" | "ticket.deleted";
  ticketId: string;
  ticketNumber: string;
  status: TicketStatus;
  priority: TicketPriority;
  actorId: string;
  occurredAt: string;
}

export interface EscalationEventMessage {
  deliveryId: string;
  ticketId: string;
  ticketNumber: string;
  priority: TicketPriority;
  reason: string;
  targetUrl?: string;
  triggeredBy: string;
  occurredAt: string;
}

export const ticketEventsTopic = new Topic<TicketEventMessage>("gs-support-desk-ticket-events", {
  deliveryGuarantee: "at-least-once"
});

export const escalationTopic = new Topic<EscalationEventMessage>("gs-support-desk-escalations", {
  deliveryGuarantee: "at-least-once"
});
