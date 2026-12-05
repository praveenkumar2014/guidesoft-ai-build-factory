import { z } from "zod";

export const ProjectStatusSchema = z.enum([
  "pending",
  "running",
  "blocked",
  "completed",
  "failed"
]);
export type ProjectStatus = z.infer<typeof ProjectStatusSchema>;

export const TaskStatusSchema = z.enum([
  "pending",
  "ready",
  "running",
  "completed",
  "failed",
  "blocked"
]);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

export const QueueStatusSchema = z.enum([
  "queued",
  "dispatched",
  "completed",
  "failed",
  "cancelled"
]);
export type QueueStatus = z.infer<typeof QueueStatusSchema>;

export const AgentRoleIdSchema = z.enum([
  "product-architect",
  "ux-ui-designer",
  "database-architect",
  "api-engineer",
  "backend-engineer",
  "frontend-engineer",
  "qa-engineer",
  "security-auditor",
  "devops-engineer"
]);
export type AgentRoleId = z.infer<typeof AgentRoleIdSchema>;

export const CreateBuildRequestSchema = z.object({
  slug: z
    .string()
    .min(3)
    .max(48)
    .regex(/^[a-z0-9-]+$/, "Slug must be lowercase alphanumeric with hyphens"),
  name: z.string().min(2).max(80),
  description: z.string().min(10).max(1000),
  stack: z.string().default("react-vite-tailwind-encore-postgres"),
  cloudTarget: z.enum(["self-hosted", "aws", "gcp"]).default("self-hosted"),
  priority: z.enum(["high", "normal", "low"]).default("normal"),
  autoRun: z.boolean().default(true)
});
export type CreateBuildRequest = z.infer<typeof CreateBuildRequestSchema>;

export interface AgentRoleDefinition {
  id: AgentRoleId;
  name: string;
  order: number;
  dependsOn: AgentRoleId[];
  responsibilities: string[];
}

export interface ProjectRecord {
  id: string;
  slug: string;
  name: string;
  description: string;
  status: ProjectStatus;
  stack: string;
  cloudTarget: "self-hosted" | "aws" | "gcp";
  workspacePath: string;
  gitBranch: string;
  dbName: string;
  redisPrefix: string;
  minioBucket: string;
  port: number;
  progress: number;
  previewStatus: "stopped" | "running";
  previewUrl: string | null;
  lastVerifiedAt: string | null;
  verificationSummary: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AgentTaskRecord {
  id: string;
  projectId: string;
  agentId: AgentRoleId;
  agentName: string;
  phaseOrder: number;
  dependsOn: AgentRoleId[];
  status: TaskStatus;
  attempt: number;
  summary: string | null;
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
}

export interface QueueItemRecord {
  id: string;
  projectId: string;
  slug: string;
  priority: "high" | "normal" | "low";
  status: QueueStatus;
  resumeToken: string;
  attempts: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BuildLogRecord {
  id: number;
  projectId: string;
  agentId: string;
  level: "info" | "warn" | "error" | "success";
  message: string;
  createdAt: string;
}

export const AGENT_ROSTER: AgentRoleDefinition[] = [
  {
    id: "product-architect",
    name: "Product Architect",
    order: 1,
    dependsOn: [],
    responsibilities: ["Bounded contexts", "Domain model", "Architecture spec", "Encore manifest"]
  },
  {
    id: "ux-ui-designer",
    name: "UX/UI Designer",
    order: 2,
    dependsOn: ["product-architect"],
    responsibilities: ["Design tokens", "Light/Dark themes", "Responsive layout", "Component kit"]
  },
  {
    id: "database-architect",
    name: "Database Architect",
    order: 3,
    dependsOn: ["product-architect"],
    responsibilities: ["PostgreSQL schema", "SQL migrations", "Indexes & constraints", "Isolated DB config"]
  },
  {
    id: "api-engineer",
    name: "API Engineer",
    order: 4,
    dependsOn: ["product-architect", "database-architect"],
    responsibilities: ["REST API contracts", "OpenAPI spec", "Zod schemas", "Webhook contracts"]
  },
  {
    id: "backend-engineer",
    name: "Backend Engineer",
    order: 5,
    dependsOn: ["database-architect", "api-engineer"],
    responsibilities: ["Encore.ts services", "Auth & RBAC", "Pub/Sub topics", "HMAC webhooks & storage"]
  },
  {
    id: "frontend-engineer",
    name: "Frontend Engineer",
    order: 6,
    dependsOn: ["ux-ui-designer", "api-engineer"],
    responsibilities: ["React + TypeScript SPA", "Typed API client", "Auth flows", "Interactive CRUD views"]
  },
  {
    id: "qa-engineer",
    name: "QA Engineer",
    order: 7,
    dependsOn: ["backend-engineer", "frontend-engineer"],
    responsibilities: ["Vitest integration tests", "TypeScript strict check", "Production bundle test"]
  },
  {
    id: "security-auditor",
    name: "Security Auditor",
    order: 8,
    dependsOn: ["backend-engineer", "frontend-engineer"],
    responsibilities: ["RBAC fail-closed audit", "Secret scan", "Path traversal & SQLi audit"]
  },
  {
    id: "devops-engineer",
    name: "DevOps Engineer",
    order: 9,
    dependsOn: ["qa-engineer", "security-auditor"],
    responsibilities: ["Dockerfile & Compose", "Encore infra.config.json", "AWS/GCP Terraform", "README & Deployment docs"]
  }
];
