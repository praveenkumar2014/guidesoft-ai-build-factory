import crypto from "node:crypto";
import { api, APIError, Header } from "encore.dev/api";
import { CronJob } from "encore.dev/cron";
import { requireBearerUser } from "../auth/api.ts";
import { db } from "./db.ts";
import { CandidateStageTopic, ScorecardSubmittedTopic } from "./events.ts";
import {
  CreateApplicationSchema,
  CreateRequisitionSchema,
  CreateScorecardSchema,
  TransitionStageSchema,
  UpdateRequisitionSchema,
} from "../shared/schemas.ts";

export interface RequisitionRecord {
  id: string;
  code: string;
  title: string;
  department: string;
  location: string;
  employment_type: string;
  work_mode: string;
  status: string;
  headcount: number;
  salary_min: number;
  salary_max: number;
  currency: string;
  description: string;
  requirements: string[];
  created_at: string;
  updated_at: string;
}

export interface ApplicationRecord {
  id: string;
  requisition_id: string;
  candidate_name: string;
  candidate_email: string;
  candidate_phone: string;
  location: string;
  source: string;
  current_stage: string;
  status: string;
  resume_url: string;
  linkedin_url: string;
  skills: string[];
  notes: string;
  rating_avg: number;
  scorecard_count: number;
  created_at: string;
  updated_at: string;
}

export interface ScorecardRecord {
  id: string;
  application_id: string;
  interviewer_id: string | null;
  interviewer_name: string;
  interview_round: string;
  technical_depth: number;
  problem_solving: number;
  communication: number;
  culture_add: number;
  role_alignment: number;
  overall_score: number;
  recommendation: string;
  strengths: string;
  concerns: string;
  summary: string;
  created_at: string;
}

function parseStringArray(raw: string): string[] {
  try {
    const val = JSON.parse(raw);
    return Array.isArray(val) ? val.map(String) : [];
  } catch {
    return [];
  }
}

export const health = api(
  { expose: true, method: "GET", path: "/health" },
  async (): Promise<{ status: string; service: string; timestamp: string }> => {
    return {
      status: "ok",
      service: "gs-talent-ats",
      timestamp: new Date().toISOString(),
    };
  }
);

export const listRequisitions = api(
  { expose: true, method: "GET", path: "/api/requisitions" },
  async (params: {
    status?: string;
    department?: string;
    authorization?: Header<"Authorization">;
  }): Promise<{ requisitions: RequisitionRecord[] }> => {
    requireBearerUser(params.authorization, ["admin", "editor", "viewer"]);
    const requisitions: RequisitionRecord[] = [];
    for await (const row of db.query<{
      id: string;
      code: string;
      title: string;
      department: string;
      location: string;
      employment_type: string;
      work_mode: string;
      status: string;
      headcount: number;
      salary_min: number;
      salary_max: number;
      currency: string;
      description: string;
      requirements_json: string;
      created_at: string;
      updated_at: string;
    }>`
      SELECT id, code, title, department, location, employment_type, work_mode, status,
             headcount, salary_min, salary_max, currency, description, requirements_json,
             created_at, updated_at
      FROM requisitions
      ORDER BY created_at DESC
    `) {
      if (params.status && row.status !== params.status) continue;
      if (params.department && row.department !== params.department) continue;
      requisitions.push({
        id: row.id,
        code: row.code,
        title: row.title,
        department: row.department,
        location: row.location,
        employment_type: row.employment_type,
        work_mode: row.work_mode,
        status: row.status,
        headcount: Number(row.headcount),
        salary_min: Number(row.salary_min),
        salary_max: Number(row.salary_max),
        currency: row.currency,
        description: row.description,
        requirements: parseStringArray(row.requirements_json),
        created_at: String(row.created_at),
        updated_at: String(row.updated_at),
      });
    }
    return { requisitions };
  }
);

export const createRequisition = api(
  { expose: true, method: "POST", path: "/api/requisitions" },
  async (params: {
    code?: string;
    title: string;
    department: string;
    location: string;
    employment_type?: "full_time" | "part_time" | "contract" | "internship";
    work_mode?: "remote" | "hybrid" | "onsite";
    status?: "draft" | "open" | "paused" | "closed";
    headcount?: number;
    salary_min?: number;
    salary_max?: number;
    currency?: string;
    description: string;
    requirements?: string[];
    authorization?: Header<"Authorization">;
  }): Promise<{ requisition: RequisitionRecord }> => {
    const actor = requireBearerUser(params.authorization, ["admin", "editor"]);
    const parsed = CreateRequisitionSchema.safeParse(params);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid requisition payload");
    }
    const id = crypto.randomUUID();
    const code = parsed.data.code ?? `REQ-${Math.floor(1000 + Math.random() * 9000)}`;
    const now = new Date().toISOString();

    await db.exec`
      INSERT INTO requisitions (
        id, code, title, department, location, employment_type, work_mode, status,
        headcount, salary_min, salary_max, currency, description, requirements_json,
        hiring_manager_id, created_by, created_at, updated_at
      )
      VALUES (
        ${id}, ${code}, ${parsed.data.title}, ${parsed.data.department}, ${parsed.data.location},
        ${parsed.data.employment_type}, ${parsed.data.work_mode}, ${parsed.data.status},
        ${parsed.data.headcount}, ${parsed.data.salary_min}, ${parsed.data.salary_max},
        ${parsed.data.currency}, ${parsed.data.description}, ${JSON.stringify(parsed.data.requirements)},
        ${actor.sub}, ${actor.sub}, ${now}, ${now}
      )
    `;

    return {
      requisition: {
        id,
        code,
        title: parsed.data.title,
        department: parsed.data.department,
        location: parsed.data.location,
        employment_type: parsed.data.employment_type,
        work_mode: parsed.data.work_mode,
        status: parsed.data.status,
        headcount: parsed.data.headcount,
        salary_min: parsed.data.salary_min,
        salary_max: parsed.data.salary_max,
        currency: parsed.data.currency,
        description: parsed.data.description,
        requirements: parsed.data.requirements,
        created_at: now,
        updated_at: now,
      },
    };
  }
);

export const updateRequisition = api(
  { expose: true, method: "PATCH", path: "/api/requisitions/:id" },
  async (params: {
    id: string;
    title?: string;
    department?: string;
    location?: string;
    employment_type?: "full_time" | "part_time" | "contract" | "internship";
    work_mode?: "remote" | "hybrid" | "onsite";
    status?: "draft" | "open" | "paused" | "closed";
    headcount?: number;
    salary_min?: number;
    salary_max?: number;
    currency?: string;
    description?: string;
    requirements?: string[];
    authorization?: Header<"Authorization">;
  }): Promise<{ requisition: RequisitionRecord }> => {
    requireBearerUser(params.authorization, ["admin", "editor"]);
    const parsed = UpdateRequisitionSchema.safeParse(params);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid update payload");
    }
    const existing = await db.queryRow<{
      id: string;
      code: string;
      title: string;
      department: string;
      location: string;
      employment_type: string;
      work_mode: string;
      status: string;
      headcount: number;
      salary_min: number;
      salary_max: number;
      currency: string;
      description: string;
      requirements_json: string;
      created_at: string;
      updated_at: string;
    }>`SELECT * FROM requisitions WHERE id = ${params.id}`;

    if (!existing) {
      throw APIError.notFound("Requisition not found");
    }

    const now = new Date().toISOString();
    const nextTitle = parsed.data.title ?? existing.title;
    const nextDept = parsed.data.department ?? existing.department;
    const nextLoc = parsed.data.location ?? existing.location;
    const nextType = parsed.data.employment_type ?? existing.employment_type;
    const nextMode = parsed.data.work_mode ?? existing.work_mode;
    const nextStatus = parsed.data.status ?? existing.status;
    const nextHeadcount = parsed.data.headcount ?? Number(existing.headcount);
    const nextSalMin = parsed.data.salary_min ?? Number(existing.salary_min);
    const nextSalMax = parsed.data.salary_max ?? Number(existing.salary_max);
    const nextCurrency = parsed.data.currency ?? existing.currency;
    const nextDesc = parsed.data.description ?? existing.description;
    const nextReqs = parsed.data.requirements ?? parseStringArray(existing.requirements_json);

    await db.exec`
      UPDATE requisitions
      SET title = ${nextTitle}, department = ${nextDept}, location = ${nextLoc},
          employment_type = ${nextType}, work_mode = ${nextMode}, status = ${nextStatus},
          headcount = ${nextHeadcount}, salary_min = ${nextSalMin}, salary_max = ${nextSalMax},
          currency = ${nextCurrency}, description = ${nextDesc},
          requirements_json = ${JSON.stringify(nextReqs)}, updated_at = ${now}
      WHERE id = ${params.id}
    `;

    return {
      requisition: {
        id: existing.id,
        code: existing.code,
        title: nextTitle,
        department: nextDept,
        location: nextLoc,
        employment_type: nextType,
        work_mode: nextMode,
        status: nextStatus,
        headcount: nextHeadcount,
        salary_min: nextSalMin,
        salary_max: nextSalMax,
        currency: nextCurrency,
        description: nextDesc,
        requirements: nextReqs,
        created_at: String(existing.created_at),
        updated_at: now,
      },
    };
  }
);

export const deleteRequisition = api(
  { expose: true, method: "DELETE", path: "/api/requisitions/:id" },
  async (params: { id: string; authorization?: Header<"Authorization"> }): Promise<{ deleted: boolean }> => {
    requireBearerUser(params.authorization, ["admin"]);
    const existing = await db.queryRow<{ id: string }>`SELECT id FROM requisitions WHERE id = ${params.id}`;
    if (!existing) {
      throw APIError.notFound("Requisition not found");
    }
    await db.exec`DELETE FROM requisitions WHERE id = ${params.id}`;
    return { deleted: true };
  }
);

export const listApplications = api(
  { expose: true, method: "GET", path: "/api/applications" },
  async (params: {
    requisition_id?: string;
    stage?: string;
    authorization?: Header<"Authorization">;
  }): Promise<{ applications: ApplicationRecord[] }> => {
    requireBearerUser(params.authorization, ["admin", "editor", "viewer"]);
    const applications: ApplicationRecord[] = [];
    for await (const row of db.query<{
      id: string;
      requisition_id: string;
      candidate_name: string;
      candidate_email: string;
      candidate_phone: string;
      location: string;
      source: string;
      current_stage: string;
      status: string;
      resume_url: string;
      linkedin_url: string;
      skills_json: string;
      notes: string;
      rating_avg: number;
      scorecard_count: number;
      created_at: string;
      updated_at: string;
    }>`SELECT * FROM applications ORDER BY updated_at DESC`) {
      if (params.requisition_id && row.requisition_id !== params.requisition_id) continue;
      if (params.stage && row.current_stage !== params.stage) continue;
      applications.push({
        id: row.id,
        requisition_id: row.requisition_id,
        candidate_name: row.candidate_name,
        candidate_email: row.candidate_email,
        candidate_phone: row.candidate_phone,
        location: row.location,
        source: row.source,
        current_stage: row.current_stage,
        status: row.status,
        resume_url: row.resume_url,
        linkedin_url: row.linkedin_url,
        skills: parseStringArray(row.skills_json),
        notes: row.notes,
        rating_avg: Number(row.rating_avg),
        scorecard_count: Number(row.scorecard_count),
        created_at: String(row.created_at),
        updated_at: String(row.updated_at),
      });
    }
    return { applications };
  }
);

export const createApplication = api(
  { expose: true, method: "POST", path: "/api/applications" },
  async (params: {
    requisition_id: string;
    candidate_name: string;
    candidate_email: string;
    candidate_phone?: string;
    location?: string;
    source?: "career_portal" | "linkedin" | "referral" | "indeed" | "webhook" | "direct";
    current_stage?: "applied" | "screening" | "interview" | "offer" | "hired";
    resume_url?: string;
    linkedin_url?: string;
    skills?: string[];
    notes?: string;
    authorization?: Header<"Authorization">;
  }): Promise<{ application: ApplicationRecord }> => {
    requireBearerUser(params.authorization, ["admin", "editor"]);
    const parsed = CreateApplicationSchema.safeParse(params);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid application payload");
    }

    const reqRow = await db.queryRow<{ id: string }>`
      SELECT id FROM requisitions WHERE id = ${parsed.data.requisition_id}
    `;
    if (!reqRow) {
      throw APIError.notFound("Target requisition not found");
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const email = parsed.data.candidate_email.toLowerCase();

    await db.exec`
      INSERT INTO applications (
        id, requisition_id, candidate_name, candidate_email, candidate_phone, location,
        source, current_stage, status, resume_url, linkedin_url, skills_json, notes,
        rating_avg, scorecard_count, external_id, created_at, updated_at
      )
      VALUES (
        ${id}, ${parsed.data.requisition_id}, ${parsed.data.candidate_name}, ${email},
        ${parsed.data.candidate_phone}, ${parsed.data.location}, ${parsed.data.source},
        ${parsed.data.current_stage}, 'active', ${parsed.data.resume_url}, ${parsed.data.linkedin_url},
        ${JSON.stringify(parsed.data.skills)}, ${parsed.data.notes}, 0, 0, '', ${now}, ${now}
      )
    `;

    return {
      application: {
        id,
        requisition_id: parsed.data.requisition_id,
        candidate_name: parsed.data.candidate_name,
        candidate_email: email,
        candidate_phone: parsed.data.candidate_phone,
        location: parsed.data.location,
        source: parsed.data.source,
        current_stage: parsed.data.current_stage,
        status: "active",
        resume_url: parsed.data.resume_url,
        linkedin_url: parsed.data.linkedin_url,
        skills: parsed.data.skills,
        notes: parsed.data.notes,
        rating_avg: 0,
        scorecard_count: 0,
        created_at: now,
        updated_at: now,
      },
    };
  }
);

export const transitionStage = api(
  { expose: true, method: "PATCH", path: "/api/applications/:id/stage" },
  async (params: {
    id: string;
    to_stage: "applied" | "screening" | "interview" | "offer" | "hired";
    reason?: string;
    status?: "active" | "rejected" | "withdrawn";
    authorization?: Header<"Authorization">;
  }): Promise<{ application: ApplicationRecord }> => {
    const actor = requireBearerUser(params.authorization, ["admin", "editor"]);
    const parsed = TransitionStageSchema.safeParse(params);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid stage transition");
    }

    const app = await db.queryRow<{
      id: string;
      requisition_id: string;
      candidate_name: string;
      candidate_email: string;
      candidate_phone: string;
      location: string;
      source: string;
      current_stage: string;
      status: string;
      resume_url: string;
      linkedin_url: string;
      skills_json: string;
      notes: string;
      rating_avg: number;
      scorecard_count: number;
      created_at: string;
    }>`SELECT * FROM applications WHERE id = ${params.id}`;

    if (!app) {
      throw APIError.notFound("Application not found");
    }

    const now = new Date().toISOString();
    const nextStatus = parsed.data.status ?? app.status;
    await db.exec`
      UPDATE applications
      SET current_stage = ${parsed.data.to_stage}, status = ${nextStatus}, updated_at = ${now}
      WHERE id = ${params.id}
    `;

    await db.exec`
      INSERT INTO stage_transitions (id, application_id, from_stage, to_stage, changed_by, changed_by_name, reason, created_at)
      VALUES (${crypto.randomUUID()}, ${params.id}, ${app.current_stage}, ${parsed.data.to_stage}, ${actor.sub}, ${actor.name}, ${parsed.data.reason}, ${now})
    `;

    await CandidateStageTopic.publish({
      applicationId: app.id,
      requisitionId: app.requisition_id,
      candidateEmail: app.candidate_email,
      candidateName: app.candidate_name,
      fromStage: app.current_stage,
      toStage: parsed.data.to_stage,
      actorEmail: actor.email,
      occurredAt: now,
    });

    return {
      application: {
        id: app.id,
        requisition_id: app.requisition_id,
        candidate_name: app.candidate_name,
        candidate_email: app.candidate_email,
        candidate_phone: app.candidate_phone,
        location: app.location,
        source: app.source,
        current_stage: parsed.data.to_stage,
        status: nextStatus,
        resume_url: app.resume_url,
        linkedin_url: app.linkedin_url,
        skills: parseStringArray(app.skills_json),
        notes: app.notes,
        rating_avg: Number(app.rating_avg),
        scorecard_count: Number(app.scorecard_count),
        created_at: String(app.created_at),
        updated_at: now,
      },
    };
  }
);

export const createScorecard = api(
  { expose: true, method: "POST", path: "/api/scorecards" },
  async (params: {
    application_id: string;
    interview_round: string;
    interviewer_name?: string;
    technical_depth: number;
    problem_solving: number;
    communication: number;
    culture_add: number;
    role_alignment: number;
    recommendation: "strong_hire" | "hire" | "no_hire" | "strong_no_hire";
    strengths?: string;
    concerns?: string;
    summary: string;
    authorization?: Header<"Authorization">;
  }): Promise<{ scorecard: ScorecardRecord }> => {
    const actor = requireBearerUser(params.authorization, ["admin", "editor"]);
    const parsed = CreateScorecardSchema.safeParse(params);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid scorecard payload");
    }

    const app = await db.queryRow<{ id: string }>`
      SELECT id FROM applications WHERE id = ${parsed.data.application_id}
    `;
    if (!app) {
      throw APIError.notFound("Application not found");
    }

    const overallScore = Number(
      (
        (parsed.data.technical_depth +
          parsed.data.problem_solving +
          parsed.data.communication +
          parsed.data.culture_add +
          parsed.data.role_alignment) /
        5
      ).toFixed(2)
    );

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const interviewerName = parsed.data.interviewer_name ?? actor.name;

    await db.exec`
      INSERT INTO scorecards (
        id, application_id, interviewer_id, interviewer_name, interview_round,
        technical_depth, problem_solving, communication, culture_add, role_alignment,
        overall_score, recommendation, strengths, concerns, summary, created_at, updated_at
      )
      VALUES (
        ${id}, ${parsed.data.application_id}, ${actor.sub}, ${interviewerName}, ${parsed.data.interview_round},
        ${parsed.data.technical_depth}, ${parsed.data.problem_solving}, ${parsed.data.communication},
        ${parsed.data.culture_add}, ${parsed.data.role_alignment}, ${overallScore},
        ${parsed.data.recommendation}, ${parsed.data.strengths}, ${parsed.data.concerns},
        ${parsed.data.summary}, ${now}, ${now}
      )
    `;

    const stats = await db.queryRow<{ avg_score: number; cnt: number }>`
      SELECT COALESCE(AVG(overall_score), 0) AS avg_score, COUNT(*)::int AS cnt
      FROM scorecards WHERE application_id = ${parsed.data.application_id}
    `;
    await db.exec`
      UPDATE applications
      SET rating_avg = ${Number((stats?.avg_score ?? overallScore).toFixed(2))},
          scorecard_count = ${Number(stats?.cnt ?? 1)},
          updated_at = ${now}
      WHERE id = ${parsed.data.application_id}
    `;

    await ScorecardSubmittedTopic.publish({
      scorecardId: id,
      applicationId: parsed.data.application_id,
      interviewerName,
      overallScore,
      recommendation: parsed.data.recommendation,
      occurredAt: now,
    });

    return {
      scorecard: {
        id,
        application_id: parsed.data.application_id,
        interviewer_id: actor.sub,
        interviewer_name: interviewerName,
        interview_round: parsed.data.interview_round,
        technical_depth: parsed.data.technical_depth,
        problem_solving: parsed.data.problem_solving,
        communication: parsed.data.communication,
        culture_add: parsed.data.culture_add,
        role_alignment: parsed.data.role_alignment,
        overall_score: overallScore,
        recommendation: parsed.data.recommendation,
        strengths: parsed.data.strengths,
        concerns: parsed.data.concerns,
        summary: parsed.data.summary,
        created_at: now,
      },
    };
  }
);

export const stalePipelineDigest = api(
  { expose: false, method: "POST", path: "/internal/sla-digest" },
  async (): Promise<{ checked: number }> => {
    const row = await db.queryRow<{ cnt: number }>`
      SELECT COUNT(*)::int AS cnt FROM applications WHERE status = 'active'
    `;
    return { checked: Number(row?.cnt ?? 0) };
  }
);

export const slaCron = new CronJob("gs-talent-ats-pipeline-sla-check", {
  title: "Check active candidate stage SLA",
  every: "6h",
  endpoint: stalePipelineDigest,
});
