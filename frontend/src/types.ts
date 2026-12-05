export type ProjectStatus = "pending" | "running" | "blocked" | "completed" | "failed";
export type TaskStatus = "pending" | "ready" | "running" | "completed" | "failed" | "blocked";

export interface AgentTask {
  id: string;
  projectId: string;
  agentId: string;
  agentName: string;
  phaseOrder: number;
  dependsOn: string[];
  status: TaskStatus;
  attempt: number;
  summary: string | null;
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
}

export interface ProjectItem {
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
  git?: { branch: string; clean: boolean; commitCount: number };
  tasks?: AgentTask[];
  createdAt: string;
  updatedAt: string;
}

export interface QueueItem {
  id: string;
  projectId: string;
  slug: string;
  priority: "high" | "normal" | "low";
  status: "queued" | "dispatched" | "completed" | "failed" | "cancelled";
  resumeToken: string;
  attempts: number;
  lastError: string | null;
  createdAt: string;
}

export interface BuildLog {
  id: number;
  projectId: string;
  agentId: string;
  level: "info" | "warn" | "error" | "success";
  message: string;
  createdAt: string;
}

export interface FileTreeNode {
  name: string;
  path: string;
  type: "file" | "directory";
  size?: number;
  children?: FileTreeNode[];
}

export interface LedgerSummary {
  counts: Record<ProjectStatus, number>;
  total: number;
  queueDepth: number;
  runningProjects: number;
}

export interface AgentUtilization {
  agentId: string;
  name: string;
  order: number;
  runningCount: number;
  completedCount: number;
  failedCount: number;
}
