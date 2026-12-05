import { SQLDatabase } from "encore.dev/storage/sqldb";
import { Topic } from "encore.dev/pubsub";
import type { GatewayType, InvoiceStatus } from "../shared/billing.ts";

export const billingDb = new SQLDatabase("gs_gs_billing_hub", {
  migrations: "./migrations"
});

export interface BillingDomainEvent {
  eventId: string;
  eventType: "invoice.created" | "invoice.settled" | "invoice.failed" | "invoice.refunded" | "subscription.updated";
  gateway: GatewayType;
  invoiceId?: string;
  subscriptionId?: string;
  status: InvoiceStatus | string;
  occurredAt: string;
}

export const billingEventsTopic = new Topic<BillingDomainEvent>("billing-events", {
  deliveryGuarantee: "at-least-once"
});
