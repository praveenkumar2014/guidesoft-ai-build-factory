import React from "react";
import { Moon, Sun, X } from "lucide-react";

export function cn(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(" ");
}

export type BadgeTone = "neutral" | "primary" | "success" | "warning" | "danger" | "accent";

const BADGE_STYLES: Record<BadgeTone, string> = {
  neutral: "bg-gs-muted text-gs-subtle border-gs-border",
  primary: "bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-500/25",
  success: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/25",
  warning: "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/25",
  danger: "bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/25",
  accent: "bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border-indigo-500/25"
};

export function Badge({
  children,
  tone = "neutral",
  className
}: {
  children: React.ReactNode;
  tone?: BadgeTone;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium",
        BADGE_STYLES[tone],
        className
      )}
    >
      {children}
    </span>
  );
}

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

const BUTTON_STYLES: Record<ButtonVariant, string> = {
  primary:
    "bg-gs-primary text-white dark:text-slate-950 hover:opacity-90 shadow-sm",
  secondary:
    "bg-gs-surface border border-gs-border text-gs-text hover:bg-gs-muted",
  ghost: "text-gs-subtle hover:text-gs-text hover:bg-gs-muted",
  danger: "bg-rose-600 text-white hover:bg-rose-700 shadow-sm"
};

export function Button({
  children,
  variant = "primary",
  size = "md",
  className,
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: "sm" | "md";
}) {
  return (
    <button
      {...rest}
      className={cn(
        "inline-flex items-center justify-center gap-2 rounded-lg font-medium transition-all disabled:cursor-not-allowed disabled:opacity-50",
        size === "sm" ? "px-3 py-1.5 text-xs" : "px-4 py-2 text-sm",
        BUTTON_STYLES[variant],
        className
      )}
    >
      {children}
    </button>
  );
}

export function Card({
  children,
  className
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "rounded-xl border border-gs-border bg-gs-surface shadow-sm",
        className
      )}
    >
      {children}
    </div>
  );
}

export function Input({
  label,
  error,
  className,
  ...rest
}: React.InputHTMLAttributes<HTMLInputElement> & {
  label?: string;
  error?: string;
}) {
  return (
    <label className="block space-y-1.5">
      {label && <span className="block text-xs font-medium text-gs-subtle">{label}</span>}
      <input
        {...rest}
        className={cn(
          "w-full rounded-lg border border-gs-border bg-gs-bg px-3 py-2 text-sm text-gs-text placeholder:text-gs-subtle/60 focus:border-gs-primary focus:outline-none focus:ring-2 focus:ring-gs-primary/20",
          className
        )}
      />
      {error && <span className="block text-xs text-gs-danger">{error}</span>}
    </label>
  );
}

export function Select({
  label,
  children,
  className,
  ...rest
}: React.SelectHTMLAttributes<HTMLSelectElement> & {
  label?: string;
}) {
  return (
    <label className="block space-y-1.5">
      {label && <span className="block text-xs font-medium text-gs-subtle">{label}</span>}
      <select
        {...rest}
        className={cn(
          "w-full rounded-lg border border-gs-border bg-gs-bg px-3 py-2 text-sm text-gs-text focus:border-gs-primary focus:outline-none focus:ring-2 focus:ring-gs-primary/20",
          className
        )}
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
  children,
  maxWidth = "max-w-lg"
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  maxWidth?: string;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm">
      <div
        className={cn(
          "w-full rounded-2xl border border-gs-border bg-gs-surface p-6 shadow-2xl",
          maxWidth
        )}
      >
        <div className="mb-4 flex items-center justify-between border-b border-gs-border pb-3">
          <h3 className="text-base font-semibold text-gs-text">{title}</h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-gs-subtle hover:bg-gs-muted hover:text-gs-text"
            aria-label="Close modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function StatCard({
  label,
  value,
  subtext,
  icon,
  tone = "primary"
}: {
  label: string;
  value: string | number;
  subtext?: string;
  icon: React.ReactNode;
  tone?: "primary" | "success" | "warning" | "danger" | "accent";
}) {
  const iconColors = {
    primary: "bg-sky-500/10 text-sky-600 dark:text-sky-400",
    success: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
    warning: "bg-amber-500/10 text-amber-600 dark:text-amber-400",
    danger: "bg-rose-500/10 text-rose-600 dark:text-rose-400",
    accent: "bg-indigo-500/10 text-indigo-600 dark:text-indigo-400"
  };

  return (
    <Card className="p-4">
      <div className="flex items-start justify-between">
        <div>
          <p className="text-xs font-medium text-gs-subtle">{label}</p>
          <p className="mt-1.5 text-2xl font-bold tracking-tight text-gs-text">{value}</p>
          {subtext && <p className="mt-1 text-xs text-gs-subtle">{subtext}</p>}
        </div>
        <div className={cn("rounded-xl p-2.5", iconColors[tone])}>{icon}</div>
      </div>
    </Card>
  );
}

export function ThemeToggle({
  dark,
  onToggle
}: {
  dark: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={dark ? "Switch to light theme" : "Switch to dark theme"}
      className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-gs-border bg-gs-surface text-gs-subtle hover:bg-gs-muted hover:text-gs-text"
    >
      {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
    </button>
  );
}

export function Tabs<T extends string>({
  tabs,
  active,
  onChange
}: {
  tabs: { id: T; label: string; icon?: React.ReactNode; badge?: number }[];
  active: T;
  onChange: (id: T) => void;
}) {
  return (
    <div className="flex gap-1.5 overflow-x-auto rounded-xl border border-gs-border bg-gs-surface p-1.5">
      {tabs.map((tab) => {
        const isActive = tab.id === active;
        return (
          <button
            key={tab.id}
            type="button"
            onClick={() => onChange(tab.id)}
            className={cn(
              "inline-flex shrink-0 items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium transition-all",
              isActive
                ? "bg-gs-primary text-white dark:text-slate-950 shadow-sm"
                : "text-gs-subtle hover:bg-gs-muted hover:text-gs-text"
            )}
          >
            {tab.icon}
            <span>{tab.label}</span>
            {typeof tab.badge === "number" && tab.badge > 0 && (
              <span
                className={cn(
                  "rounded-full px-1.5 py-0.5 text-[10px] font-bold",
                  isActive
                    ? "bg-white/20 text-white dark:bg-slate-950/20 dark:text-slate-950"
                    : "bg-rose-500/15 text-rose-600 dark:text-rose-400"
                )}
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

export function EmptyState({
  icon,
  title,
  description
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-gs-border bg-gs-muted/40 px-6 py-12 text-center">
      <div className="mb-3 rounded-full bg-gs-surface p-3 text-gs-subtle shadow-sm">{icon}</div>
      <p className="text-sm font-semibold text-gs-text">{title}</p>
      <p className="mt-1 max-w-sm text-xs text-gs-subtle">{description}</p>
    </div>
  );
}
