import React, { useEffect, useState } from "react";
import { ArrowRight, CalendarClock, Mail, MapPin, Phone, Star } from "lucide-react";
import { api } from "../lib/api.ts";
import {
  PIPELINE_STAGES,
  STAGE_LABELS,
  type Application,
  type PipelineStage,
  type Requisition,
  type Scorecard,
  type StageTransition,
} from "../types.ts";
import { Badge, Button, Input, Modal, Select, Textarea } from "./ui.tsx";

export function CreateCandidateModal({
  open,
  requisitions,
  onClose,
  onSaved,
}: {
  open: boolean;
  requisitions: Requisition[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [requisitionId, setRequisitionId] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [location, setLocation] = useState("");
  const [source, setSource] = useState("direct");
  const [stage, setStage] = useState<PipelineStage>("applied");
  const [skillsText, setSkillsText] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setRequisitionId(requisitions[0]?.id ?? "");
      setName("");
      setEmail("");
      setPhone("");
      setLocation("");
      setSource("direct");
      setStage("applied");
      setSkillsText("");
      setNotes("");
      setError(null);
    }
  }, [open, requisitions]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const skills = skillsText
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      await api.createApplication({
        requisition_id: requisitionId,
        candidate_name: name,
        candidate_email: email,
        candidate_phone: phone,
        location,
        source,
        current_stage: stage,
        skills,
        notes,
      });
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add candidate");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add Candidate Application"
      subtitle="Attach a candidate directly to an open requisition pipeline"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <Select
          label="Target Requisition"
          value={requisitionId}
          onChange={(e) => setRequisitionId(e.target.value)}
          required
        >
          {requisitions.map((r) => (
            <option key={r.id} value={r.id}>
              {r.code} — {r.title}
            </option>
          ))}
        </Select>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input
            label="Candidate Name"
            placeholder="Alex Rivera"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />
          <Input
            label="Email Address"
            type="email"
            placeholder="alex@example.dev"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Input
            label="Phone"
            placeholder="+1-415-555-0188"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
          />
          <Input
            label="Location"
            placeholder="Remote / NYC"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
          />
          <Select label="Source" value={source} onChange={(e) => setSource(e.target.value)}>
            <option value="direct">Direct</option>
            <option value="career_portal">Career Portal</option>
            <option value="linkedin">LinkedIn</option>
            <option value="referral">Referral</option>
            <option value="indeed">Indeed</option>
          </Select>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Select
            label="Initial Stage"
            value={stage}
            onChange={(e) => setStage(e.target.value as PipelineStage)}
          >
            {PIPELINE_STAGES.map((s) => (
              <option key={s} value={s}>
                {STAGE_LABELS[s]}
              </option>
            ))}
          </Select>
          <Input
            label="Skills (comma-separated)"
            placeholder="TypeScript, PostgreSQL, React"
            value={skillsText}
            onChange={(e) => setSkillsText(e.target.value)}
          />
        </div>

        <Textarea
          label="Recruiter Notes"
          rows={3}
          placeholder="Initial context, referral notes, or compensation expectations..."
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />

        {error && (
          <div className="p-3 rounded-lg bg-gs-danger/10 border border-gs-danger/30 text-xs text-gs-danger">
            {error}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? "Adding..." : "Create Application"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function CandidateDetailModal({
  applicationId,
  canEdit,
  onClose,
  onOpenScorecard,
  onUpdated,
}: {
  applicationId: string | null;
  canEdit: boolean;
  onClose: () => void;
  onOpenScorecard: (applicationId: string) => void;
  onUpdated: () => void;
}) {
  const [app, setApp] = useState<Application | null>(null);
  const [scorecards, setScorecards] = useState<Scorecard[]>([]);
  const [transitions, setTransitions] = useState<StageTransition[]>([]);
  const [loading, setLoading] = useState(false);
  const [movingStage, setMovingStage] = useState(false);

  useEffect(() => {
    if (!applicationId) return;
    let active = true;
    setLoading(true);
    api
      .getApplicationDetail(applicationId)
      .then((res) => {
        if (!active) return;
        setApp(res.application);
        setScorecards(res.scorecards);
        setTransitions(res.transitions);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [applicationId]);

  const handleStageChange = async (nextStage: PipelineStage) => {
    if (!app || !canEdit || nextStage === app.current_stage) return;
    setMovingStage(true);
    try {
      await api.transitionStage(app.id, nextStage, `Moved in candidate detail drawer`);
      const refreshed = await api.getApplicationDetail(app.id);
      setApp(refreshed.application);
      setScorecards(refreshed.scorecards);
      setTransitions(refreshed.transitions);
      onUpdated();
    } finally {
      setMovingStage(false);
    }
  };

  return (
    <Modal
      open={Boolean(applicationId)}
      onClose={onClose}
      maxWidth="max-w-3xl"
      title={app ? app.candidate_name : "Candidate Profile"}
      subtitle={
        app
          ? `${app.requisition_code ?? ""} · ${app.requisition_title ?? ""}`
          : "Loading application history..."
      }
    >
      {loading || !app ? (
        <div className="py-10 text-center text-sm text-gs-subtle">Loading candidate record...</div>
      ) : (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-xl bg-gs-muted/40 border border-gs-border">
            <div className="space-y-1 text-xs text-gs-subtle">
              <div className="flex flex-wrap items-center gap-3">
                <span className="inline-flex items-center gap-1 text-gs-text font-medium">
                  <Mail className="w-3.5 h-3.5 text-gs-primary" /> {app.candidate_email}
                </span>
                {app.candidate_phone && (
                  <span className="inline-flex items-center gap-1">
                    <Phone className="w-3.5 h-3.5" /> {app.candidate_phone}
                  </span>
                )}
                {app.location && (
                  <span className="inline-flex items-center gap-1">
                    <MapPin className="w-3.5 h-3.5" /> {app.location}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5 pt-1">
                <Badge tone="accent">{app.source.replace("_", " ")}</Badge>
                {app.skills.map((sk) => (
                  <Badge key={sk} tone="neutral">
                    {sk}
                  </Badge>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-3">
              <div className="text-right">
                <div className="text-[11px] text-gs-subtle">Avg Rubric</div>
                <div className="text-base font-bold font-mono inline-flex items-center gap-1">
                  <Star className="w-4 h-4 text-amber-400 fill-current" />
                  {app.rating_avg > 0 ? app.rating_avg.toFixed(2) : "—"}
                </div>
              </div>
              {canEdit && (
                <Button
                  size="sm"
                  onClick={() => {
                    onClose();
                    onOpenScorecard(app.id);
                  }}
                >
                  Add Scorecard
                </Button>
              )}
            </div>
          </div>

          <div>
            <div className="text-xs font-semibold uppercase tracking-wider text-gs-subtle mb-2">
              Pipeline Stage Progression
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              {PIPELINE_STAGES.map((stage) => {
                const isCurrent = app.current_stage === stage;
                return (
                  <button
                    key={stage}
                    type="button"
                    disabled={!canEdit || movingStage || isCurrent}
                    onClick={() => handleStageChange(stage)}
                    className={`px-3 py-2 rounded-lg text-xs font-medium border transition text-center ${
                      isCurrent
                        ? "bg-gs-primary text-white border-gs-primary shadow-sm"
                        : canEdit
                          ? "bg-gs-surface border-gs-border text-gs-text hover:border-gs-primary cursor-pointer"
                          : "bg-gs-muted/40 border-gs-border text-gs-subtle cursor-default"
                    }`}
                  >
                    {STAGE_LABELS[stage]}
                  </button>
                );
              })}
            </div>
          </div>

          {app.notes && (
            <div className="p-3.5 rounded-xl bg-gs-bg border border-gs-border text-xs text-gs-text leading-relaxed">
              <span className="font-semibold text-gs-subtle block mb-1">Recruiter Notes</span>
              {app.notes}
            </div>
          )}

          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-gs-subtle mb-2.5">
              Interview Scorecards ({scorecards.length})
            </h3>
            {scorecards.length === 0 ? (
              <p className="text-xs text-gs-subtle italic">No interview rubrics submitted yet.</p>
            ) : (
              <div className="space-y-2.5">
                {scorecards.map((sc) => (
                  <div
                    key={sc.id}
                    className="p-3.5 rounded-xl border border-gs-border bg-gs-bg space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="text-sm font-semibold">{sc.interview_round}</span>
                        <span className="text-xs text-gs-subtle ml-2">by {sc.interviewer_name}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge
                          tone={
                            sc.recommendation.includes("strong_hire") || sc.recommendation === "hire"
                              ? "success"
                              : "danger"
                          }
                        >
                          {sc.recommendation.replace(/_/g, " ")}
                        </Badge>
                        <span className="font-mono text-xs font-bold text-gs-primary">
                          {Number(sc.overall_score).toFixed(2)} / 5
                        </span>
                      </div>
                    </div>
                    <p className="text-xs text-gs-text">{sc.summary}</p>
                    <div className="grid grid-cols-5 gap-2 text-[11px] text-gs-subtle pt-1">
                      <span>Tech: {sc.technical_depth}/5</span>
                      <span>Solve: {sc.problem_solving}/5</span>
                      <span>Comm: {sc.communication}/5</span>
                      <span>Culture: {sc.culture_add}/5</span>
                      <span>Role: {sc.role_alignment}/5</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-gs-subtle mb-2.5">
              Stage Audit Trail ({transitions.length})
            </h3>
            <div className="space-y-1.5">
              {transitions.map((tr) => (
                <div
                  key={tr.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-gs-muted/30 text-xs"
                >
                  <div className="flex items-center gap-1.5">
                    <Badge tone="neutral">{tr.from_stage}</Badge>
                    <ArrowRight className="w-3 h-3 text-gs-subtle" />
                    <Badge tone="primary">{tr.to_stage}</Badge>
                    <span className="text-gs-subtle ml-1">
                      by <strong className="text-gs-text">{tr.changed_by_name}</strong>
                    </span>
                    {tr.reason && <span className="text-gs-subtle">· {tr.reason}</span>}
                  </div>
                  <span className="inline-flex items-center gap-1 text-[11px] text-gs-subtle font-mono">
                    <CalendarClock className="w-3 h-3" />
                    {new Date(tr.created_at).toLocaleString()}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}
