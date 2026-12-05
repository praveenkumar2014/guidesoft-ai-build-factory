export type Role = "admin" | "editor" | "viewer";

export type PipelineStage = "applied" | "screening" | "interview" | "offer" | "hired";

export const PIPELINE_STAGES: PipelineStage[] = [
  "applied",
  "screening",
  "interview",
  "offer",
  "hired",
];

export const STAGE_LABELS: Record<PipelineStage, string> = {
  applied: "Applied",
  screening: "Screening",
  interview: "Interview",
  offer: "Offer",
  hired: "Hired",
};

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
  department: string;
  created_at: string;
}

export interface Requisition {
  id: string;
  code: string;
  title: string;
  department: string;
  location: string;
  employment_type: "full_time" | "part_time" | "contract" | "internship";
  work_mode: "remote" | "hybrid" | "onsite";
  status: "draft" | "open" | "paused" | "closed";
  headcount: number;
  salary_min: number;
  salary_max: number;
  currency: string;
  description: string;
  requirements: string[];
  application_count?: number;
  created_at: string;
  updated_at: string;
}

export interface Application {
  id: string;
  requisition_id: string;
  requisition_code?: string;
  requisition_title?: string;
  candidate_name: string;
  candidate_email: string;
  candidate_phone: string;
  location: string;
  source: string;
  current_stage: PipelineStage;
  status: "active" | "rejected" | "withdrawn";
  resume_url: string;
  linkedin_url: string;
  skills: string[];
  notes: string;
  rating_avg: number;
  scorecard_count: number;
  created_at: string;
  updated_at: string;
}

export interface Scorecard {
  id: string;
  application_id: string;
  candidate_name?: string;
  candidate_email?: string;
  requisition_code?: string;
  interviewer_id: string | null;
  interviewer_name: string;
  interview_round: string;
  technical_depth: number;
  problem_solving: number;
  communication: number;
  culture_add: number;
  role_alignment: number;
  overall_score: number;
  recommendation: "strong_hire" | "hire" | "no_hire" | "strong_no_hire";
  strengths: string;
  concerns: string;
  summary: string;
  created_at: string;
}

export interface StageTransition {
  id: string;
  application_id: string;
  from_stage: string;
  to_stage: string;
  changed_by_name: string;
  reason: string;
  created_at: string;
}

export interface WebhookEvent {
  id: string;
  direction: "inbound" | "outbound";
  provider: string;
  event_type: string;
  idempotency_key: string;
  signature_valid: boolean;
  status: "processed" | "rejected" | "delivered" | "failed";
  payload_json: string;
  response_json: string;
  error_message: string;
  created_at: string;
}

export interface AuditLog {
  id: string;
  actor_email: string;
  actor_role: string;
  action: string;
  resource_type: string;
  resource_id: string;
  metadata_json: string;
  created_at: string;
}

export interface DashboardMetrics {
  open_requisitions: number;
  total_open_seats: number;
  total_active_applications: number;
  total_scorecards: number;
  average_rubric_score: number;
  stages: Record<PipelineStage, number>;
}
