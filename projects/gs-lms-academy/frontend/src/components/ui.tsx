import React from "react";
import { Moon, Sun } from "lucide-react";

export function Card({
  children,
  className = ""
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`rounded-xl border border-gs-border bg-gs-surface shadow-sm transition-colors ${className}`}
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
  const tones: Record<string, string> = {
    neutral: "bg-gs-muted text-gs-subtle border-gs-border",
    primary: "bg-sky-500/10 text-gs-primary border-sky-500/30",
    accent: "bg-indigo-500/10 text-gs-accent border-indigo-500/30",
    success: "bg-emerald-500/10 text-gs-success border-emerald-500/30",
    warning: "bg-amber-500/10 text-gs-warning border-amber-500/30",
    danger: "bg-rose-500/10 text-gs-danger border-rose-500/30"
  };

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium ${tones[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

export function Button({
  children,
  variant = "primary",
  size = "md",
  className = "",
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md";
}) {
  const variants: Record<string, string> = {
    primary:
      "bg-gs-primary text-slate-950 font-semibold hover:bg-gs-primary-hover shadow-sm disabled:opacity-50",
    secondary:
      "bg-gs-muted text-gs-text border border-gs-border hover:border-gs-primary/50 disabled:opacity-50",
    ghost:
      "text-gs-subtle hover:text-gs-text hover:bg-gs-muted disabled:opacity-50",
    danger:
      "bg-rose-500/15 text-gs-danger border border-rose-500/30 hover:bg-rose-500/25 disabled:opacity-50"
  };
  const sizes: Record<string, string> = {
    sm: "px-3 py-1.5 text-xs rounded-lg",
    md: "px-4 py-2 text-sm rounded-lg"
  };
  return (
    <button
      {...props}
      className={`inline-flex items-center justify-center gap-2 transition-all active:scale-[0.99] disabled:cursor-not-allowed ${variants[variant]} ${sizes[size]} ${className}`}
    >
      {children}
    </button>
  );
}

export function Input({
  label,
  className = "",
  ...props
}: React.InputHTMLAttributes<HTMLInputElement> & { label?: string }) {
  return (
    <label className="block space-y-1.5">
      {label && <span className="text-xs font-medium text-gs-subtle">{label}</span>}
      <input
        {...props}
        className={`w-full rounded-lg border border-gs-border bg-gs-bg px-3 py-2 text-sm text-gs-text placeholder:text-gs-subtle/60 focus:border-gs-primary focus:outline-none focus:ring-2 focus:ring-gs-primary/20 ${className}`}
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
      {label && <span className="text-xs font-medium text-gs-subtle">{label}</span>}
      <select
        {...props}
        className={`w-full rounded-lg border border-gs-border bg-gs-bg px-3 py-2 text-sm text-gs-text focus:border-gs-primary focus:outline-none focus:ring-2 focus:ring-gs-primary/20 ${className}`}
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
      {label && <span className="text-xs font-medium text-gs-subtle">{label}</span>}
      <textarea
        {...props}
        className={`w-full rounded-lg border border-gs-border bg-gs-bg px-3 py-2 text-sm text-gs-text placeholder:text-gs-subtle/60 focus:border-gs-primary focus:outline-none focus:ring-2 focus:ring-gs-primary/20 ${className}`}
      />
    </label>
  );
}

export function ThemeToggle({
  theme,
  onToggle
}: {
  theme: "dark" | "light";
  onToggle: () => void;
}) {
  return (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      onClick={onToggle}
      aria-label="Toggle color theme"
      title={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
    >
      {theme === "dark" ? <Sun className="h-4 w-4 text-amber-400" /> : <Moon className="h-4 w-4 text-indigo-600" />}
      <span className="hidden sm:inline">{theme === "dark" ? "Light" : "Dark"}</span>
    </Button>
  );
}
