import React from "react";
import { X } from "lucide-react";

export type Role = "admin" | "editor" | "viewer";
export type PipelineStage = "new" | "qualified" | "proposal" | "won" | "lost";

export function Button({
  variant = "primary",
  size = "md",
  className = "",
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md";
}) {
  const base =
    "inline-flex items-center justify-center gap-1.5 rounded-lg font-medium transition-all duration-150 focus:outline-none focus:ring-2 focus:ring-blue-500/40 disabled:opacity-50 disabled:cursor-not-allowed";
  const sizes = {
    sm: "px-2.5 py-1.5 text-xs",
    md: "px-3.5 py-2 text-sm"
  };
  const variants = {
    primary: "bg-blue-600 text-white hover:bg-blue-700 shadow-sm",
    secondary:
      "bg-surface text-primary border border-theme-strong hover:bg-elevated shadow-theme",
    ghost: "text-secondary hover:text-primary hover:bg-elevated",
    danger: "bg-red-600 text-white hover:bg-red-700 shadow-sm"
  };
  return (
    <button className={`${base} ${sizes[size]} ${variants[variant]} ${className}`} {...props}>
      {children}
    </button>
  );
}

export function Card({
  className = "",
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={`rounded-xl bg-surface border border-theme shadow-theme ${className}`}
      {...props}
    >
      {children}
    </div>
  );
}

export function Badge({
  tone = "neutral",
  className = "",
  children
}: {
  tone?: "neutral" | "blue" | "amber" | "purple" | "emerald" | "red";
  className?: string;
  children: React.ReactNode;
}) {
  const tones = {
    neutral: "bg-slate-500/15 text-slate-600 dark:text-slate-300 border-slate-500/20",
    blue: "bg-blue-500/15 text-blue-600 dark:text-blue-400 border-blue-500/25",
    amber: "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/25",
    purple: "bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/25",
    emerald: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/25",
    red: "bg-red-500/15 text-red-700 dark:text-red-400 border-red-500/25"
  };
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium ${tones[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

export function RoleBadge({ role }: { role: Role }) {
  const map: Record<Role, { label: string; tone: "purple" | "blue" | "neutral" }> = {
    admin: { label: "Admin", tone: "purple" },
    editor: { label: "Editor", tone: "blue" },
    viewer: { label: "Viewer", tone: "neutral" }
  };
  const cfg = map[role];
  return <Badge tone={cfg.tone}>{cfg.label}</Badge>;
}

export const STAGE_META: Record<
  PipelineStage,
  { label: string; tone: "blue" | "amber" | "purple" | "emerald" | "red"; dot: string }
> = {
  new: { label: "New Lead", tone: "blue", dot: "bg-blue-500" },
  qualified: { label: "Qualified", tone: "amber", dot: "bg-amber-500" },
  proposal: { label: "Proposal", tone: "purple", dot: "bg-violet-500" },
  won: { label: "Closed Won", tone: "emerald", dot: "bg-emerald-500" },
  lost: { label: "Closed Lost", tone: "red", dot: "bg-red-500" }
};

export function StageBadge({ stage }: { stage: PipelineStage }) {
  const cfg = STAGE_META[stage];
  return (
    <Badge tone={cfg.tone}>
      <span className={`h-1.5 w-1.5 rounded-full ${cfg.dot}`} />
      {cfg.label}
    </Badge>
  );
}

export function Input({
  label,
  className = "",
  ...props
}: React.InputHTMLAttributes<HTMLInputElement> & { label?: string }) {
  return (
    <label className="block space-y-1.5">
      {label && <span className="block text-xs font-medium text-secondary">{label}</span>}
      <input
        className={`w-full rounded-lg border border-theme-strong bg-surface px-3 py-2 text-sm text-primary placeholder:text-muted focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20 ${className}`}
        {...props}
      />
    </label>
  );
}

export function Select({
  label,
  className = "",
  children,
  ...props
}: React.SelectHTMLAttributes<HTMLSelectElement> & { label?: string }) {
  return (
    <label className="block space-y-1.5">
      {label && <span className="block text-xs font-medium text-secondary">{label}</span>}
      <select
        className={`w-full rounded-lg border border-theme-strong bg-surface px-3 py-2 text-sm text-primary focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20 ${className}`}
        {...props}
      >
        {children}
      </select>
    </label>
  );
}

export function Textarea({
  label,
  className = "",
  ...props
}: React.TextareaHTMLAttributes<HTMLTextAreaElement> & { label?: string }) {
  return (
    <label className="block space-y-1.5">
      {label && <span className="block text-xs font-medium text-secondary">{label}</span>}
      <textarea
        className={`w-full rounded-lg border border-theme-strong bg-surface px-3 py-2 text-sm text-primary placeholder:text-muted focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20 ${className}`}
        {...props}
      />
    </label>
  );
}

export function StatCard({
  label,
  value,
  subtext,
  icon
}: {
  label: string;
  value: string;
  subtext?: string;
  icon: React.ReactNode;
}) {
  return (
    <Card className="p-4 flex items-start justify-between gap-3">
      <div className="space-y-1 min-w-0">
        <p className="text-xs font-medium text-muted uppercase tracking-wider">{label}</p>
        <p className="text-2xl font-bold tracking-tight text-primary truncate">{value}</p>
        {subtext && <p className="text-xs text-secondary truncate">{subtext}</p>}
      </div>
      <div className="rounded-lg bg-elevated p-2.5 text-blue-500 shrink-0">{icon}</div>
    </Card>
  );
}

export function Modal({
  open,
  title,
  subtitle,
  onClose,
  children,
  maxWidth = "max-w-2xl"
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
  maxWidth?: string;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm">
      <div
        className={`w-full ${maxWidth} max-h-[90vh] flex flex-col rounded-2xl bg-surface border border-theme shadow-theme-modal overflow-hidden`}
      >
        <div className="flex items-start justify-between gap-4 px-5 py-4 border-b border-theme">
          <div>
            <h2 className="text-base font-semibold text-primary">{title}</h2>
            {subtitle && <p className="text-xs text-muted mt-0.5">{subtitle}</p>}
          </div>
          <button
            onClick={onClose}
            aria-label="Close dialog"
            className="rounded-lg p-1.5 text-muted hover:text-primary hover:bg-elevated transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="overflow-y-auto p-5">{children}</div>
      </div>
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center text-center py-12 px-4 rounded-xl border border-dashed border-theme-strong bg-surface/50">
      <div className="rounded-full bg-elevated p-3 text-muted mb-3">{icon}</div>
      <h3 className="text-sm font-semibold text-primary">{title}</h3>
      <p className="text-xs text-muted max-w-sm mt-1 mb-4">{description}</p>
      {action}
    </div>
  );
}
