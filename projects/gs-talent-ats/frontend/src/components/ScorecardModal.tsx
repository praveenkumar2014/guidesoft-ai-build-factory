import React, { useEffect, useState } from "react";
import { api } from "../lib/api.ts";
import type { Application, Scorecard } from "../types.ts";
import { Button, Input, Modal, Select, StarRatingInput, Textarea } from "./ui.tsx";

export function ScorecardModal({
  open,
  applications,
  defaultApplicationId,
  onClose,
  onSaved,
}: {
  open: boolean;
  applications: Application[];
  defaultApplicationId?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [applicationId, setApplicationId] = useState(defaultApplicationId ?? "");
  const [interviewRound, setInterviewRound] = useState("Technical Deep Dive");
  const [technicalDepth, setTechnicalDepth] = useState(4);
  const [problemSolving, setProblemSolving] = useState(4);
  const [communication, setCommunication] = useState(4);
  const [cultureAdd, setCultureAdd] = useState(4);
  const [roleAlignment, setRoleAlignment] = useState(4);
  const [recommendation, setRecommendation] = useState<Scorecard["recommendation"]>("hire");
  const [strengths, setStrengths] = useState("");
  const [concerns, setConcerns] = useState("");
  const [summary, setSummary] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setApplicationId(defaultApplicationId || applications[0]?.id || "");
      setInterviewRound("Technical Deep Dive");
      setTechnicalDepth(4);
      setProblemSolving(4);
      setCommunication(4);
      setCultureAdd(4);
      setRoleAlignment(4);
      setRecommendation("hire");
      setStrengths("");
      setConcerns("");
      setSummary("");
      setError(null);
    }
  }, [open, defaultApplicationId, applications]);

  const computedAvg = (
    (technicalDepth + problemSolving + communication + cultureAdd + roleAlignment) /
    5
  ).toFixed(2);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!applicationId) {
      setError("Please select a candidate application");
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await api.createScorecard({
        application_id: applicationId,
        interview_round: interviewRound,
        technical_depth: technicalDepth,
        problem_solving: problemSolving,
        communication: communication,
        culture_add: cultureAdd,
        role_alignment: roleAlignment,
        recommendation,
        strengths,
        concerns,
        summary,
      });
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to submit scorecard");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Submit Interview Rubric Scorecard"
      subtitle="Calibrated 1–5 competency ratings automatically update candidate composite score"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Select
            label="Candidate Application"
            value={applicationId}
            onChange={(e) => setApplicationId(e.target.value)}
            required
          >
            {applications.map((app) => (
              <option key={app.id} value={app.id}>
                {app.candidate_name} ({app.requisition_code ?? app.current_stage})
              </option>
            ))}
          </Select>

          <Input
            label="Interview Round"
            placeholder="System Architecture / Hiring Manager"
            value={interviewRound}
            onChange={(e) => setInterviewRound(e.target.value)}
            required
          />
        </div>

        <div className="p-4 rounded-xl bg-gs-muted/50 border border-gs-border divide-y divide-gs-border">
          <StarRatingInput label="Technical Depth" value={technicalDepth} onChange={setTechnicalDepth} />
          <StarRatingInput label="Problem Solving" value={problemSolving} onChange={setProblemSolving} />
          <StarRatingInput label="Communication" value={communication} onChange={setCommunication} />
          <StarRatingInput label="Culture Add" value={cultureAdd} onChange={setCultureAdd} />
          <StarRatingInput label="Role Alignment" value={roleAlignment} onChange={setRoleAlignment} />
          <div className="pt-2.5 flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-gs-subtle">
              Composite Rubric Score
            </span>
            <span className="text-base font-bold font-mono text-gs-primary">{computedAvg} / 5.00</span>
          </div>
        </div>

        <Select
          label="Hiring Recommendation"
          value={recommendation}
          onChange={(e) => setRecommendation(e.target.value as Scorecard["recommendation"])}
        >
          <option value="strong_hire">Strong Hire</option>
          <option value="hire">Hire</option>
          <option value="no_hire">No Hire</option>
          <option value="strong_no_hire">Strong No Hire</option>
        </Select>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Textarea
            label="Key Strengths"
            rows={2}
            placeholder="Evidence-backed signals..."
            value={strengths}
            onChange={(e) => setStrengths(e.target.value)}
          />
          <Textarea
            label="Risks / Concerns"
            rows={2}
            placeholder="Follow-up areas for next panel..."
            value={concerns}
            onChange={(e) => setConcerns(e.target.value)}
          />
        </div>

        <Textarea
          label="Executive Summary"
          rows={3}
          placeholder="Concise hiring committee synthesis..."
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
          required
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
            {saving ? "Submitting..." : "Submit Scorecard"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
