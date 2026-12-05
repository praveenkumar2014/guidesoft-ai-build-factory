import React from "react";
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import { Moon, Sun, X } from "lucide-react";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "ghost" | "danger" | "outline";
  size?: "sm" | "md" | "lg";
}

export function Button({
  variant = "primary",
  size = "md",
  className,
  children,
  ...props
}: ButtonProps) {
  const base =
    "inline-flex items-center justify-center gap-2 rounded-lg font-medium transition-all duration-150 focus:outline-none focus:ring-2 focus:ring-gs-primary/50 disabled:opacity-50 disabled:cursor-not-allowed";
  const variants: Record<NonNullable<ButtonProps["variant"]>, string> = {
    primary: "bg-gs-primary text-slate-950 font-semibold hover:opacity-90 shadow-sm",
    secondary: "bg-gs-muted text-gs-text hover:bg-gs-border/60 border border-gs-border",
    outline: "bg-transparent text-gs-text border border-gs-border hover:bg-gs-muted",
    ghost: "bg-transparent text-gs-subtle hover:text-gs-text hover:bg-gs-muted",
    danger: "bg-gs-danger/15 text-gs-danger border border-gs-danger/30 hover:bg-gs-danger/25"
  };
  const sizes: Record<NonNullable<ButtonProps["size"]>, string> = {
    sm: "px-2.5 py-1.5 text-xs",
    md: "px-3.5 py-2 text-sm",
    lg: "px-5 py-2.5 text-sm"
  };
  return (
    <button className={cn(base, variants[variant], sizes[size], className)} {...props}>
      {children}
    </button>
  );
}

export function Card({
  className,
  children
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "rounded-xl border border-gs-border bg-gs-surface shadow-sm transition-colors",
        className
      )}
    >
      {children}
    </div>
  );
}

export type BadgeTone = "neutral" | "primary" | "success" | "warning" | "danger" | "accent";

export function Badge({
  tone = "neutral",
  className,
  children
}: {
  tone?: BadgeTone;
  className?: string;
  children: React.ReactNode;
}) {
  const tones: Record<BadgeTone, string> = {
    neutral: "bg-gs-muted text-gs-subtle border-gs-border",
    primary: "bg-gs-primary/15 text-gs-primary border-gs-primary/30",
    success: "bg-gs-success/15 text-gs-success border-gs-success/30",
    warning: "bg-gs-warning/15 text-gs-warning border-gs-warning/30",
    danger: "bg-gs-danger/15 text-gs-danger border-gs-danger/30",
    accent: "bg-gs-accent/15 text-gs-accent border-gs-accent/30"
  };
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium",
        tones[tone],
        className
      )}
    >
      {children}
    </span>
  );
}

export function Input({
  label,
  error,
  className,
  ...props
}: React.InputHTMLAttributes<HTMLInputElement> & { label?: string; error?: string }) {
  return (
    <label className="block space-y-1.5">
      {label && <span className="block text-xs font-medium text-gs-subtle">{label}</span>}
      <input
        className={cn(
          "w-full rounded-lg border border-gs-border bg-gs-bg px-3 py-2 text-sm text-gs-text placeholder:text-gs-subtle/60 focus:border-gs-primary focus:outline-none focus:ring-2 focus:ring-gs-primary/25",
          className
        )}
        {...props}
      />
      {error && <span className="block text-xs text-gs-danger">{error}</span>}
    </label>
  );
}

export function Textarea({
  label,
  className,
  ...props
}: React.TextareaHTMLAttributes<HTMLTextAreaElement> & { label?: string }) {
  return (
    <label className="block space-y-1.5">
      {label && <span className="block text-xs font-medium text-gs-subtle">{label}</span>}
      <textarea
        className={cn(
          "w-full rounded-lg border border-gs-border bg-gs-bg px-3 py-2 font-mono text-xs text-gs-text placeholder:text-gs-subtle/60 focus:border-gs-primary focus:outline-none focus:ring-2 focus:ring-gs-primary/25",
          className
        )}
        {...props}
      />
    </label>
  );
}

export function Modal({
  open,
  onClose,
  title,
  subtitle,
  children
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-xl rounded-2xl border border-gs-border bg-gs-surface p-6 shadow-2xl">
        <div className="mb-4 flex items-start justify-between gap-4 border-b border-gs-border pb-3">
          <div>
            <h3 className="text-base font-semibold text-gs-text">{title}</h3>
            {subtitle && <p className="mt-0.5 text-xs text-gs-subtle">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-gs-subtle hover:bg-gs-muted hover:text-gs-text"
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

export function Tabs({
  items,
  active,
  onChange
}: {
  items: Array<{ id: string; label: string; badge?: number | string; icon?: React.ReactNode }>;
  active: string;
  onChange: (id: string) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5 rounded-xl border border-gs-border bg-gs-surface p-1.5">
      {items.map((item) => {
        const isActive = item.id === active;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onChange(item.id)}
            className={cn(
              "inline-flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium transition-all sm:text-sm",
              isActive
                ? "bg-gs-primary text-slate-950 font-semibold shadow-sm"
                : "text-gs-subtle hover:bg-gs-muted hover:text-gs-text"
            )}
          >
            {item.icon}
            <span>{item.label}</span>
            {item.badge !== undefined && (
              <span
                className={cn(
                  "rounded-full px-1.5 py-0.5 text-[10px] font-semibold",
                  isActive ? "bg-slate-950/15 text-slate-950" : "bg-gs-muted text-gs-text"
                )}
              >
                {item.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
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
      className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-gs-border bg-gs-surface text-gs-subtle transition-colors hover:bg-gs-muted hover:text-gs-text"
      aria-label={dark ? "Switch to light mode" : "Switch to dark mode"}
      title={dark ? "Switch to light mode" : "Switch to dark mode"}
    >
      {dark ? <Sun className="h-4 w-4 text-amber-400" /> : <Moon className="h-4 w-4 text-sky-600" />}
    </button>
  );
}

export function StatCard({
  label,
  value,
  hint,
  icon,
  tone = "primary"
}: {
  label: string;
  value: string | number;
  hint?: string;
  icon: React.ReactNode;
  tone?: "primary" | "success" | "warning" | "danger" | "accent";
}) {
  const iconTone: Record<typeof tone, string> = {
    primary: "bg-gs-primary/15 text-gs-primary",
    success: "bg-gs-success/15 text-gs-success",
    warning: "bg-gs-warning/15 text-gs-warning",
    danger: "bg-gs-danger/15 text-gs-danger",
    accent: "bg-gs-accent/15 text-gs-accent"
  };

  return (
    <Card className="p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-medium text-gs-subtle">{label}</p>
          <p className="mt-1.5 text-2xl font-bold tracking-tight text-gs-text">{value}</p>
          {hint && <p className="mt-1 text-xs text-gs-subtle">{hint}</p>}
        </div>
        <div className={cn("rounded-xl p-2.5", iconTone[tone])}>{icon}</div>
      </div>
    </Card>
  );
}
