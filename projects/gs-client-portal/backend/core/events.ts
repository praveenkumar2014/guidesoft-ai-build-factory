import { Topic } from "encore.dev/pubsub";

export interface MilestoneLifecycleEvent {
  eventId: string;
  eventType: "milestone.submitted" | "milestone.approved" | "milestone.revision_requested";
  milestoneId: string;
  engagementId: string;
  engagementCode: string;
  previousStatus: string;
  newStatus: string;
  actorEmail: string;
  reviewerNotes: string;
  occurredAt: string;
}

export const MilestoneEventsTopic = new Topic<MilestoneLifecycleEvent>(
  "gs-client-portal-milestone-events",
  {
    deliveryGuarantee: "at-least-once"
  }
);
