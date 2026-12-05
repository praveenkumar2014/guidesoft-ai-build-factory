import React, { useEffect, useState } from "react";
import { api } from "../lib/api.ts";
import type { Requisition } from "../types.ts";
import { Button, Input, Modal, Select, Textarea } from "./ui.tsx";

export function RequisitionModal({
  open,
  initial,
  onClose,
  onSaved,
}: {
  open: boolean;
  initial: Requisition | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [title, setTitle] = useState("");
  const [department, setDepartment] = useState("Platform Engineering");
  const [location, setLocation] = useState("Remote (US/EU)");
  const [employmentType, setEmploymentType] = useState<Requisition["employment_type"]>("full_time");
  const [workMode, setWorkMode] = useState<Requisition["work_mode"]>("remote");
  const [status, setStatus] = useState<Requisition["status"]>("open");
  const [headcount, setHeadcount] = useState("1");
  const [salaryMin, setSalaryMin] = useState("140000");
  const [salaryMax, setSalaryMax] = useState("185000");
  const [description, setDescription] = useState("");
  const [requirementsText, setRequirementsText] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (initial) {
      setTitle(initial.title);
      setDepartment(initial.department);
      setLocation(initial.location);
      setEmploymentType(initial.employment_type);
      setWorkMode(initial.work_mode);
      setStatus(initial.status);
      setHeadcount(String(initial.headcount));
      setSalaryMin(String(initial.salary_min));
      setSalaryMax(String(initial.salary_max));
      setDescription(initial.description);
      setRequirementsText(initial.requirements.join("\n"));
    } else {
      setTitle("");
      setDepartment("Platform Engineering");
      setLocation("Remote (US/EU)");
      setEmploymentType("full_time");
      setWorkMode("remote");
      setStatus("open");
      setHeadcount("1");
      setSalaryMin("140000");
      setSalaryMax("185000");
      setDescription("");
      setRequirementsText("");
    }
    setError(null);
  }, [initial, open]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const requirements = requirementsText
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean);

      const payload = {
        title,
        department,
        location,
        employment_type: employmentType,
        work_mode: workMode,
        status,
        headcount: Number(headcount) || 1,
        salary_min: Number(salaryMin) || 0,
        salary_max: Number(salaryMax) || 0,
        description,
        requirements,
      };

      if (initial) {
        await api.updateRequisition(initial.id, payload);
      } else {
        await api.createRequisition(payload);
      }
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save requisition");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={initial ? `Edit Requisition · ${initial.code}` : "Create Job Requisition"}
      subtitle="Define role scope, compensation band, headcount, and hiring status"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <Input
          label="Role Title"
          placeholder="Senior Distributed Systems Engineer"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          required
        />

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input
            label="Department"
            value={department}
            onChange={(e) => setDepartment(e.target.value)}
            required
          />
          <Input
            label="Location"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            required
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Select
            label="Employment Type"
            value={employmentType}
            onChange={(e) => setEmploymentType(e.target.value as Requisition["employment_type"])}
          >
            <option value="full_time">Full Time</option>
            <option value="part_time">Part Time</option>
            <option value="contract">Contract</option>
            <option value="internship">Internship</option>
          </Select>
          <Select
            label="Work Mode"
            value={workMode}
            onChange={(e) => setWorkMode(e.target.value as Requisition["work_mode"])}
          >
            <option value="remote">Remote</option>
            <option value="hybrid">Hybrid</option>
            <option value="onsite">Onsite</option>
          </Select>
          <Select
            label="Status"
            value={status}
            onChange={(e) => setStatus(e.target.value as Requisition["status"])}
          >
            <option value="draft">Draft</option>
            <option value="open">Open</option>
            <option value="paused">Paused</option>
            <option value="closed">Closed</option>
          </Select>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Input
            label="Headcount"
            type="number"
            min={1}
            value={headcount}
            onChange={(e) => setHeadcount(e.target.value)}
            required
          />
          <Input
            label="Salary Min (USD)"
            type="number"
            min={0}
            value={salaryMin}
            onChange={(e) => setSalaryMin(e.target.value)}
            required
          />
          <Input
            label="Salary Max (USD)"
            type="number"
            min={0}
            value={salaryMax}
            onChange={(e) => setSalaryMax(e.target.value)}
            required
          />
        </div>

        <Textarea
          label="Role Description"
          rows={3}
          placeholder="Describe mission, ownership, and key architectural challenges..."
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          required
        />

        <Textarea
          label="Requirements (one per line)"
          rows={3}
          placeholder={"5+ years TypeScript & PostgreSQL\nProduction observability & CI/CD"}
          value={requirementsText}
          onChange={(e) => setRequirementsText(e.target.value)}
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
            {saving ? "Saving..." : initial ? "Save Changes" : "Publish Requisition"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
