import { SQLDatabase } from "encore.dev/storage/sqldb";
import { Topic } from "encore.dev/pubsub";

export const erpDb = new SQLDatabase("gs_gs_inventory_erp", {
  migrations: "./migrations"
});

export interface InventoryEventMessage {
  eventId: string;
  skuId: string;
  skuCode: string;
  movementType: "in" | "out" | "audit";
  quantityDelta: number;
  newQty: number;
  referenceType: string;
  referenceId: string;
  occurredAt: string;
}

export interface LowStockAlertMessage {
  alertId: string;
  skuId: string;
  skuCode: string;
  skuName: string;
  currentQty: number;
  reorderPoint: number;
  status: "open" | "resolved";
  occurredAt: string;
}

export const inventoryEventsTopic = new Topic<InventoryEventMessage>("inventory-events", {
  deliveryGuarantee: "at-least-once"
});

export const lowStockAlertsTopic = new Topic<LowStockAlertMessage>("low-stock-alerts", {
  deliveryGuarantee: "at-least-once"
});
