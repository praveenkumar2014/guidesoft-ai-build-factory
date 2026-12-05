import { Topic } from "encore.dev/pubsub";

export interface DocSyncEvent {
  eventType: "doc.created" | "doc.updated" | "doc.published" | "doc.archived" | "doc.synced";
  documentId: string;
  collectionId: string;
  title: string;
  revision: number;
  actorEmail: string;
  occurredAt: string;
}

export const docEventsTopic = new Topic<DocSyncEvent>("gs-knowledge-vault-doc-events", {
  deliveryGuarantee: "at-least-once"
});
