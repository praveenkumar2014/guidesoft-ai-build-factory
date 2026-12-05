import React from "react";
import { Moon, Sun, X, Shield, Clock, AlertTriangle, CheckCircle2, Flame } from "lucide-react";
import type { Role, SlaHealth, TicketPriority, TicketStatus } from "../lib/api";

export function Button({
  children,
  variant = "primary",
  size = "md",
  className = "",
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger" | "outline";
  size?: "sm" | "md" | "lg";
}) {
  const base =
    "inline-flex items-center justify-center gap-2 font-medium transition-all duration-150 rounded-lg focus:outline-none focus:ring-2 focus:ring-gs-primary/40 disabled:opacity-50 disabled:pointer-events-none";
  const sizes = {
    sm: "px-2.5 py-1.5 text-xs",
    md: "px-3.5 py-2 text-sm",
    lg: "px-5 py-2.5 text-sm"
  }[size];
  const variants = {
    primary: "bg-gs-primary text-slate-950 font-semibold hover:bg-gs-primaryHover shadow-sm",
    secondary: "bg-gs-muted text-gs-text hover:border-gs-primary/50 border border-gs-border",
    outline: "bg-transparent text-gs-text border border-gs-border hover:bg-gs-muted",
    ghost: "bg-transparent text-gs-subtle hover:text-gs-text hover:bg-gs-muted",
    danger: "bg-gs-danger/15 text-gs-danger border border-gs-danger/30 hover:bg-gs-danger/25"
  }[variant];

  return (
    <button className={`${base} ${sizes} ${variants} ${className}`} {...props}>
      {children}
    </button>
  );
}

export function Card({
  children,
  className = ""
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`bg-gs-surface border border-gs-border rounded-xl shadow-sm transition-colors ${className}`}
    >
      {children}
    </div>
  );
}

export function Badge({
  children,
  tone = "neutral",
  className = ""
}: {
  children: React.ReactNode;
  tone?: "neutral" | "primary" | "accent" | "success" | "warning" | "danger";
  className?: string;
}) {
  const tones = {
    neutral: "bg-gs-muted text-gs-subtle border-gs-border",
    primary: "bg-gs-primary/15 text-gs-primary border-gs-primary/30",
    accent: "bg-gs-accent/15 text-gs-accent border-gs-accent/30",
    success: "bg-gs-success/15 text-gs-success border-gs-success/30",
    warning: "bg-gs-warning/15 text-gs-warning border-gs-warning/30",
    danger: "bg-gs-danger/15 text-gs-danger border-gs-danger/30"
  }[tone];

  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 text-xs font-medium rounded-full border ${tones} ${className}`}
    >
      {children}
    </span>
  );
}

export function Input({
  label,
  error,
  className = "",
  ...props
}: React.InputHTMLAttributes<HTMLInputElement> & { label?: string; error?: string }) {
  return (
    <label className="block space-y-1.5">
      {label && <span className="block text-xs font-medium text-gs-subtle">{label}</span>}
      <input
        className={`w-full rounded-lg bg-gs-bg border border-gs-border px-3 py-2 text-sm text-gs-text placeholder:text-gs-subtle/70 focus:outline-none focus:ring-2 focus:ring-gs-primary/40 focus:border-gs-primary transition ${className}`}
        {...props}
      />
      {error && <span className="block text-xs text-gs-danger">{error}</span>}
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
      {label && <span className="block text-xs font-medium text-gs-subtle">{label}</span>}
      <textarea
        className={`w-full rounded-lg bg-gs-bg border border-gs-border px-3 py-2 text-sm text-gs-text placeholder:text-gs-subtle/70 focus:outline-none focus:ring-2 focus:ring-gs-primary/40 focus:border-gs-primary transition ${className}`}
        {...props}
      />
    </label>
  );
}

export function Select({
  label,
  children,
  className = "",
  ...props
}: React.SelectHTMLAttributes<HTMLSelectElement> & { label?: string }) {
  return (
    <label className="block space-y-1.5">
      {label && <span className="block text-xs font-medium text-gs-subtle">{label}</span>}
      <select
        className={`w-full rounded-lg bg-gs-bg border border-gs-border px-3 py-2 text-sm text-gs-text focus:outline-none focus:ring-2 focus:ring-gs-primary/40 focus:border-gs-primary transition ${className}`}
        {...props}
      >
        {children}
      </select>
    </label>
  );
}

export function Modal({
  open,
  title,
  onClose,
  children
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/65 backdrop-blur-sm">
      <div className="w-full max-w-lg bg-gs-surface border border-gs-border rounded-2xl shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150">
        <div className="flex items-center justify-between px-5 py-4 border-b border-gs-border">
          <h3 className="text-base font-semibold text-gs-text">{title}</h3>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-gs-subtle hover:text-gs-text hover:bg-gs-muted"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

export function Tabs<T extends string>({
  tabs,
  active,
  onChange
}: {
  tabs: Array<{ id: T; label: string; icon?: React.ReactNode; badge?: string | number }>;
  active: T;
  onChange: (id: T) => void;
}) {
  return (
    <div className="flex items-center gap-1 overflow-x-auto border-b border-gs-border pb-px">
      {tabs.map((tab) => {
        const isActive = tab.id === active;
        return (
          <button
            key={tab.id}
            type="button"
            onClick={() => onChange(tab.id)}
            className={`inline-flex items-center gap-2 px-3.5 py-2.5 text-sm font-medium border-b-2 whitespace-nowrap transition-colors ${
              isActive
                ? "border-gs-primary text-gs-primary"
                : "border-transparent text-gs-subtle hover:text-gs-text"
            }`}
          >
            {tab.icon}
            <span>{tab.label}</span>
            {tab.badge !== undefined && (
              <span
                className={`px-1.5 py-0.5 text-[11px] rounded-full ${
                  isActive ? "bg-gs-primary/15 text-gs-primary" : "bg-gs-muted text-gs-subtle"
                }`}
              >
                {tab.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function ThemeToggle({ theme, onToggle }: { theme: "dark" | "light"; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className="inline-flex items-center justify-center w-9 h-9 rounded-lg border border-gs-border bg-gs-muted text-gs-text hover:border-gs-primary/50 transition"
      title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
      aria-label="Toggle theme"
    >
      {theme === "dark" ? <Sun className="w-4 h-4 text-gs-warning" /> : <Moon className="w-4 h-4 text-gs-accent" />}
    </button>
  );
}

export function RoleBadge({ role }: { role: Role }) {
  const map: Record<Role, { label: string; tone: "danger" | "primary" | "neutral" }> = {
    admin: { label: "Admin", tone: "danger" },
    editor: { label: "Editor · Agent", tone: "primary" },
    viewer: { label: "Viewer · Requester", tone: "neutral" }
  };
  const cfg = map[role];
  return (
    <Badge tone={cfg.tone}>
      <Shield className="w-3 h-3" />
      {cfg.label}
    </Badge>
  );
}

export function StatusPill({ status }: { status: TicketStatus }) {
  const map: Record<TicketStatus, { label: string; tone: "primary" | "warning" | "success" | "neutral" }> = {
    open: { label: "Open", tone: "primary" },
    pending: { label: "Pending", tone: "warning" },
    resolved: { label: "Resolved", tone: "success" },
    closed: { label: "Closed", tone: "neutral" }
  };
  const cfg = map[status];
  return <Badge tone={cfg.tone}>{cfg.label}</Badge>;
}

export function PriorityBadge({ priority }: { priority: TicketPriority }) {
  const map: Record<TicketPriority, { label: string; tone: "danger" | "warning" | "primary" | "neutral" }> = {
    urgent: { label: "P1 Urgent", tone: "danger" },
    high: { label: "P2 High", tone: "warning" },
    normal: { label: "P3 Normal", tone: "primary" },
    low: { label: "P4 Low", tone: "neutral" }
  };
  const cfg = map[priority];
  return (
    <Badge tone={cfg.tone}>
      {priority === "urgent" && <Flame className="w-3 h-3" />}
      {cfg.label}
    </Badge>
  );
}

export function SlaTimerBadge({
  state,
  remainingMinutes
}: {
  state: SlaHealth;
  remainingMinutes: number;
}) {
  const formatDelta = (mins: number) => {
    const abs = Math.abs(mins);
    const hrs = Math.floor(abs / 60);
    const rem = abs % 60;
    const text = hrs > 0 ? `${hrs}h ${rem}m` : `${rem}m`;
    return mins < 0 ? `${text} overdue` : `${text} left`;
  };

  if (state === "met") {
    return (
      <Badge tone="success">
        <CheckCircle2 className="w-3 h-3" />
        SLA Met
      </Badge>
    );
  }
  if (state === "breached") {
    return (
      <Badge tone="danger">
        <AlertTriangle className="w-3 h-3" />
        Breached ({formatDelta(remainingMinutes)})
      </Badge>
    );
  }
  if (state === "at_risk") {
    return (
      <Badge tone="warning">
        <Clock className="w-3 h-3" />
        At Risk ({formatDelta(remainingMinutes)})
      </Badge>
    );
  }
  return (
    <Badge tone="success">
      <Clock className="w-3 h-3" />
      Healthy ({formatDelta(remainingMinutes)})
    </Badge>
  );
}
