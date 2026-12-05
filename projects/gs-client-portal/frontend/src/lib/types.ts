export type Role = "admin" | "editor" | "viewer";
export type EngagementStatus = "discovery" | "active" | "on_hold" | "completed";
export type MilestoneStatus = "draft" | "in_review" | "approved" | "revision_requested";
export type ArtifactType =
  | "architecture_doc"
  | "release_build"
  | "security_report"
  | "design_spec"
  | "runbook";
export type BudgetCategory =
  | "engineering"
  | "cloud_infra"
  | "design"
  | "qa_security"
  | "retainer";

export interface User {
  id: string;
  email: string;
  fullName: string;
  company: string;
  role: Role;
  createdAt?: string;
}

export interface Engagement {
  id: string;
  code: string;
  clientName: string;
  title: string;
  description: string;
  status: EngagementStatus;
  totalBudgetCents: number;
  spentBudgetCents: number;
  currency: string;
  accountLeadEmail: string;
  startDate: string;
  targetEndDate: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface Milestone {
  id: string;
  engagementId: string;
  title: string;
  description: string;
  deliverableUrl: string;
  dueDate: string;
  budgetAllocationCents: number;
  status: MilestoneStatus;
  reviewerNotes: string;
  signedOffBy: string | null;
  signedOffAt: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface Deliverable {
  id: string;
  milestoneId: string;
  name: string;
  artifactType: ArtifactType;
  storageKey: string;
  checksumSha256: string;
  notes: string;
  submittedBy: string;
  createdAt: string;
}

export interface BudgetEntry {
  id: string;
  engagementId: string;
  milestoneId: string | null;
  category: BudgetCategory;
  description: string;
  amountCents: number;
  recordedBy: string;
  recordedAt: string;
}

export interface WebhookEvent {
  id: string;
  direction: "inbound" | "outbound";
  eventType: string;
  idempotencyKey: string | null;
  signature: string;
  verified: boolean;
  httpStatus: number;
  payloadJson: string;
  createdAt: string;
}

export interface AuditLog {
  id: string;
  actorId: string | null;
  actorEmail: string;
  action: string;
  entityType: string;
  entityId: string;
  metadataJson: string;
  createdAt: string;
}

export interface PortalSummary {
  totalEngagements: number;
  activeEngagements: number;
  totalBudgetCents: number;
  spentBudgetCents: number;
  milestoneCounts: Record<MilestoneStatus, number>;
  pendingReviewCount: number;
}
