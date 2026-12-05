import { z } from "zod";

export const RoleEnum = z.enum(["admin", "editor", "viewer"]);
export const EmploymentTypeEnum = z.enum(["full_time", "part_time", "contract", "internship"]);
export const WorkModeEnum = z.enum(["remote", "hybrid", "onsite"]);
export const RequisitionStatusEnum = z.enum(["draft", "open", "paused", "closed"]);
export const PipelineStageEnum = z.enum(["applied", "screening", "interview", "offer", "hired"]);
export const ApplicationStatusEnum = z.enum(["active", "rejected", "withdrawn"]);
export const CandidateSourceEnum = z.enum([
  "career_portal",
  "linkedin",
  "referral",
  "indeed",
  "webhook",
  "direct",
]);
export const RecommendationEnum = z.enum(["strong_hire", "hire", "no_hire", "strong_no_hire"]);

export const PIPELINE_STAGES = PipelineStageEnum.options;

export const RegisterSchema = z.object({
  email: z.string().trim().email("Valid email is required").max(160),
  name: z.string().trim().min(2, "Name must be at least 2 characters").max(100),
  password: z.string().min(8, "Password must be at least 8 characters").max(128),
  department: z.string().trim().min(2).max(80).optional().default("Talent Acquisition"),
});

export const LoginSchema = z.object({
  email: z.string().trim().email("Valid email is required"),
  password: z.string().min(1, "Password is required"),
});

export const UpdateUserRoleSchema = z.object({
  role: RoleEnum,
});

export const CreateRequisitionSchema = z
  .object({
    code: z
      .string()
      .trim()
      .regex(/^[A-Z0-9-]{3,24}$/, "Code must be 3-24 uppercase alphanumeric/hyphen characters")
      .optional(),
    title: z.string().trim().min(3, "Title must be at least 3 characters").max(140),
    department: z.string().trim().min(2, "Department is required").max(80),
    location: z.string().trim().min(2, "Location is required").max(100),
    employment_type: EmploymentTypeEnum.default("full_time"),
    work_mode: WorkModeEnum.default("hybrid"),
    status: RequisitionStatusEnum.default("open"),
    headcount: z.number().int().min(1).max(200).default(1),
    salary_min: z.number().int().min(0).max(2000000).default(90000),
    salary_max: z.number().int().min(0).max(2500000).default(140000),
    currency: z.string().trim().min(3).max(6).default("USD"),
    description: z.string().trim().min(10, "Description must be at least 10 characters").max(4000),
    requirements: z.array(z.string().trim().min(1).max(160)).max(25).default([]),
  })
  .refine((data) => data.salary_max >= data.salary_min, {
    message: "salary_max must be greater than or equal to salary_min",
    path: ["salary_max"],
  });

export const UpdateRequisitionSchema = z
  .object({
    title: z.string().trim().min(3).max(140).optional(),
    department: z.string().trim().min(2).max(80).optional(),
    location: z.string().trim().min(2).max(100).optional(),
    employment_type: EmploymentTypeEnum.optional(),
    work_mode: WorkModeEnum.optional(),
    status: RequisitionStatusEnum.optional(),
    headcount: z.number().int().min(1).max(200).optional(),
    salary_min: z.number().int().min(0).max(2000000).optional(),
    salary_max: z.number().int().min(0).max(2500000).optional(),
    currency: z.string().trim().min(3).max(6).optional(),
    description: z.string().trim().min(10).max(4000).optional(),
    requirements: z.array(z.string().trim().min(1).max(160)).max(25).optional(),
  })
  .refine(
    (data) =>
      data.salary_min === undefined ||
      data.salary_max === undefined ||
      data.salary_max >= data.salary_min,
    {
      message: "salary_max must be greater than or equal to salary_min",
      path: ["salary_max"],
    }
  );

export const CreateApplicationSchema = z.object({
  requisition_id: z.string().trim().min(1, "requisition_id is required"),
  candidate_name: z.string().trim().min(2, "Candidate name is required").max(120),
  candidate_email: z.string().trim().email("Valid candidate email is required").max(160),
  candidate_phone: z.string().trim().max(40).optional().default(""),
  location: z.string().trim().max(100).optional().default(""),
  source: CandidateSourceEnum.default("direct"),
  current_stage: PipelineStageEnum.default("applied"),
  resume_url: z.string().trim().max(500).optional().default(""),
  linkedin_url: z.string().trim().max(500).optional().default(""),
  skills: z.array(z.string().trim().min(1).max(60)).max(30).default([]),
  notes: z.string().trim().max(3000).optional().default(""),
});

export const UpdateApplicationSchema = z.object({
  candidate_name: z.string().trim().min(2).max(120).optional(),
  candidate_phone: z.string().trim().max(40).optional(),
  location: z.string().trim().max(100).optional(),
  status: ApplicationStatusEnum.optional(),
  resume_url: z.string().trim().max(500).optional(),
  linkedin_url: z.string().trim().max(500).optional(),
  skills: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
  notes: z.string().trim().max(3000).optional(),
});

export const TransitionStageSchema = z.object({
  to_stage: PipelineStageEnum,
  reason: z.string().trim().max(500).optional().default(""),
  status: ApplicationStatusEnum.optional(),
});

const RatingScoreSchema = z
  .number()
  .int("Score must be an integer between 1 and 5")
  .min(1, "Minimum score is 1")
  .max(5, "Maximum score is 5");

export const CreateScorecardSchema = z.object({
  application_id: z.string().trim().min(1, "application_id is required"),
  interview_round: z.string().trim().min(2, "Interview round is required").max(80),
  interviewer_name: z.string().trim().min(2).max(100).optional(),
  technical_depth: RatingScoreSchema,
  problem_solving: RatingScoreSchema,
  communication: RatingScoreSchema,
  culture_add: RatingScoreSchema,
  role_alignment: RatingScoreSchema,
  recommendation: RecommendationEnum,
  strengths: z.string().trim().max(1500).optional().default(""),
  concerns: z.string().trim().max(1500).optional().default(""),
  summary: z.string().trim().min(5, "Summary must be at least 5 characters").max(2000),
});

export const JobBoardWebhookSchema = z.object({
  provider: z.string().trim().min(2).max(60).default("linkedin_jobs"),
  event_type: z
    .enum(["application.created", "application.updated"])
    .default("application.created"),
  requisition_code: z.string().trim().min(2).max(40).optional(),
  requisition_id: z.string().trim().min(2).max(80).optional(),
  candidate: z.object({
    external_id: z.string().trim().max(100).optional().default(""),
    name: z.string().trim().min(2, "Candidate name is required").max(120),
    email: z.string().trim().email("Valid candidate email is required").max(160),
    phone: z.string().trim().max(40).optional().default(""),
    location: z.string().trim().max(100).optional().default(""),
    resume_url: z.string().trim().max(500).optional().default(""),
    linkedin_url: z.string().trim().max(500).optional().default(""),
    skills: z.array(z.string().trim().min(1).max(60)).max(30).optional().default([]),
    notes: z.string().trim().max(3000).optional().default(""),
  }),
});
