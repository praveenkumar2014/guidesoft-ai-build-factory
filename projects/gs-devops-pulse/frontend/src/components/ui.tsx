import React from "react";
import { Moon, Sun, X } from "lucide-react";

export function cn(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(" ");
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
        "rounded-xl border border-gs-border bg-gs-surface/95 shadow-sm backdrop-blur-sm transition-colors",
        className
      )}
    >
      {children}
    </div>
  );
}

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "success";

export function Button({
  children,
  variant = "primary",
  size = "md",
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: "sm" | "md";
}) {
  const variants: Record<ButtonVariant, string> = {
    primary: "bg-gs-primary text-slate-950 dark:text-slate-950 font-semibold hover:opacity-90 shadow-sm",
    secondary: "bg-gs-muted text-gs-text border border-gs-border hover:border-gs-primary/50",
    ghost: "bg-transparent text-gs-subtle hover:text-gs-text hover:bg-gs-muted/70",
    danger: "bg-gs-danger/15 text-gs-danger border border-gs-danger/30 hover:bg-gs-danger/25",
    success: "bg-gs-success/15 text-gs-success border border-gs-success/30 hover:bg-gs-success/25"
  };
  const sizes = {
    sm: "px-2.5 py-1.5 text-xs rounded-lg gap-1.5",
    md: "px-3.5 py-2 text-sm rounded-lg gap-2"
  };

  return (
    <button
      className={cn(
        "inline-flex items-center justify-center font-medium transition-all disabled:cursor-not-allowed disabled:opacity-50",
        variants[variant],
        sizes[size],
        className
      )}
      {...props}
    >
      {children}
    </button>
  );
}

type BadgeTone = "neutral" | "success" | "warning" | "danger" | "primary" | "accent";

export function Badge({
  children,
  tone = "neutral",
  className
}: {
  children: React.ReactNode;
  tone?: BadgeTone;
  className?: string;
}) {
  const tones: Record<BadgeTone, string> = {
    neutral: "bg-gs-muted text-gs-subtle border-gs-border",
    success: "bg-gs-success/15 text-gs-success border-gs-success/30",
    warning: "bg-gs-warning/15 text-gs-warning border-gs-warning/30",
    danger: "bg-gs-danger/15 text-gs-danger border-gs-danger/30",
    primary: "bg-gs-primary/15 text-gs-primary border-gs-primary/30",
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
  className,
  ...props
}: React.InputHTMLAttributes<HTMLInputElement> & { label?: string }) {
  return (
    <label className="block space-y-1.5 text-sm">
      {label && <span className="block text-xs font-medium text-gs-subtle">{label}</span>}
      <input
        className={cn(
          "w-full rounded-lg border border-gs-border bg-gs-bg/70 px-3 py-2 text-sm text-gs-text placeholder:text-gs-subtle/60 focus:border-gs-primary focus:outline-none focus:ring-2 focus:ring-gs-primary/20",
          className
        )}
        {...props}
      />
    </label>
  );
}

export function Select({
  label,
  children,
  className,
  ...props
}: React.SelectHTMLAttributes<HTMLSelectElement> & { label?: string }) {
  return (
    <label className="block space-y-1.5 text-sm">
      {label && <span className="block text-xs font-medium text-gs-subtle">{label}</span>}
      <select
        className={cn(
          "w-full rounded-lg border border-gs-border bg-gs-bg/70 px-3 py-2 text-sm text-gs-text focus:border-gs-primary focus:outline-none focus:ring-2 focus:ring-gs-primary/20",
          className
        )}
        {...props}
      >
        {children}
      </select>
    </label>
  );
}

export function Textarea({
  label,
  className,
  ...props
}: React.TextareaHTMLAttributes<HTMLTextAreaElement> & { label?: string }) {
  return (
    <label className="block space-y-1.5 text-sm">
      {label && <span className="block text-xs font-medium text-gs-subtle">{label}</span>}
      <textarea
        className={cn(
          "w-full rounded-lg border border-gs-border bg-gs-bg/70 px-3 py-2 text-sm text-gs-text placeholder:text-gs-subtle/60 focus:border-gs-primary focus:outline-none focus:ring-2 focus:ring-gs-primary/20",
          className
        )}
        {...props}
      />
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm">
      <div className="w-full max-w-lg rounded-2xl border border-gs-border bg-gs-surface p-5 shadow-2xl">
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
      className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-gs-border bg-gs-muted/70 text-gs-text transition-colors hover:border-gs-primary/50"
      title={dark ? "Switch to Light Mode" : "Switch to Dark Mode"}
      aria-label="Toggle color theme"
    >
      {dark ? <Sun className="h-4 w-4 text-gs-warning" /> : <Moon className="h-4 w-4 text-gs-accent" />}
    </button>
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
  tone?: BadgeTone;
}) {
  const iconTone: Record<BadgeTone, string> = {
    neutral: "bg-gs-muted text-gs-subtle",
    success: "bg-gs-success/15 text-gs-success",
    warning: "bg-gs-warning/15 text-gs-warning",
    danger: "bg-gs-danger/15 text-gs-danger",
    primary: "bg-gs-primary/15 text-gs-primary",
    accent: "bg-gs-accent/15 text-gs-accent"
  };

  return (
    <Card className="p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-gs-subtle">{label}</p>
          <p className="mt-1.5 font-mono text-2xl font-bold text-gs-text">{value}</p>
          {subtext && <p className="mt-1 text-xs text-gs-subtle">{subtext}</p>}
        </div>
        <div className={cn("rounded-xl p-2.5", iconTone[tone])}>{icon}</div>
      </div>
    </Card>
  );
}
