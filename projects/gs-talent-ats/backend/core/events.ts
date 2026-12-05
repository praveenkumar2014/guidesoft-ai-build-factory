import { Topic } from "encore.dev/pubsub";

export interface CandidateStageChangedEvent {
  applicationId: string;
  requisitionId: string;
  candidateEmail: string;
  candidateName: string;
  fromStage: string;
  toStage: string;
  actorEmail: string;
  occurredAt: string;
}

export interface ScorecardSubmittedEvent {
  scorecardId: string;
  applicationId: string;
  interviewerName: string;
  overallScore: number;
  recommendation: string;
  occurredAt: string;
}

export const CandidateStageTopic = new Topic<CandidateStageChangedEvent>(
  "gs-talent-ats-candidate-stage-changed",
  { deliveryGuarantee: "at-least-once" }
);

export const ScorecardSubmittedTopic = new Topic<ScorecardSubmittedEvent>(
  "gs-talent-ats-scorecard-submitted",
  { deliveryGuarantee: "at-least-once" }
);
