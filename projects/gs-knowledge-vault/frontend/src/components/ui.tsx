import React from "react";
import { Moon, Sun, X } from "lucide-react";
import type { DocStatus, Role } from "../lib/api";

export const Button: React.FC<
  React.ButtonHTMLAttributes<HTMLButtonElement> & {
    variant?: "primary" | "secondary" | "ghost" | "danger";
    size?: "sm" | "md";
  }
> = ({ variant = "primary", size = "md", className = "", children, ...props }) => {
  const base =
    "inline-flex items-center justify-center gap-1.5 rounded-lg font-medium transition-all focus:outline-none focus:ring-2 focus:ring-gs-primary/40 disabled:opacity-50 disabled:cursor-not-allowed";
  const sizes = size === "sm" ? "px-2.5 py-1.5 text-xs" : "px-3.5 py-2 text-sm";
  const variants: Record<string, string> = {
    primary: "bg-gs-primary text-slate-950 hover:bg-gs-primary-hover shadow-sm",
    secondary: "bg-gs-muted text-gs-text border border-gs-border hover:bg-gs-border/40",
    ghost: "text-gs-subtle hover:text-gs-text hover:bg-gs-muted/60",
    danger: "bg-gs-danger/15 text-gs-danger border border-gs-danger/30 hover:bg-gs-danger/25"
  };
  return (
    <button className={`${base} ${sizes} ${variants[variant]} ${className}`} {...props}>
      {children}
    </button>
  );
};

export const Card: React.FC<{
  className?: string;
  children: React.ReactNode;
}> = ({ className = "", children }) => (
  <div className={`rounded-xl border border-gs-border bg-gs-surface shadow-sm ${className}`}>
    {children}
  </div>
);

export const Badge: React.FC<{
  tone?: "default" | "primary" | "accent" | "success" | "warning" | "danger";
  className?: string;
  children: React.ReactNode;
}> = ({ tone = "default", className = "", children }) => {
  const tones: Record<string, string> = {
    default: "bg-gs-muted text-gs-subtle border-gs-border",
    primary: "bg-gs-primary/15 text-gs-primary border-gs-primary/30",
    accent: "bg-gs-accent/15 text-gs-accent border-gs-accent/30",
    success: "bg-gs-success/15 text-gs-success border-gs-success/30",
    warning: "bg-gs-warning/15 text-gs-warning border-gs-warning/30",
    danger: "bg-gs-danger/15 text-gs-danger border-gs-danger/30"
  };
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${tones[tone]} ${className}`}
    >
      {children}
    </span>
  );
};

export const RoleBadge: React.FC<{ role: Role }> = ({ role }) => {
  const tone = role === "admin" ? "accent" : role === "editor" ? "primary" : "default";
  return <Badge tone={tone}>{role.toUpperCase()}</Badge>;
};

export const StatusBadge: React.FC<{ status: DocStatus }> = ({ status }) => {
  const tone =
    status === "published"
      ? "success"
      : status === "review"
        ? "warning"
        : status === "archived"
          ? "danger"
          : "default";
  return <Badge tone={tone}>{status}</Badge>;
};

export const Input: React.FC<React.InputHTMLAttributes<HTMLInputElement>> = ({
  className = "",
  ...props
}) => (
  <input
    className={`w-full rounded-lg border border-gs-border bg-gs-bg px-3 py-2 text-sm text-gs-text placeholder:text-gs-subtle focus:border-gs-primary focus:outline-none focus:ring-2 focus:ring-gs-primary/25 ${className}`}
    {...props}
  />
);

export const Textarea: React.FC<React.TextareaHTMLAttributes<HTMLTextAreaElement>> = ({
  className = "",
  ...props
}) => (
  <textarea
    className={`w-full rounded-lg border border-gs-border bg-gs-bg px-3 py-2 text-sm text-gs-text placeholder:text-gs-subtle focus:border-gs-primary focus:outline-none focus:ring-2 focus:ring-gs-primary/25 ${className}`}
    {...props}
  />
);

export const Select: React.FC<React.SelectHTMLAttributes<HTMLSelectElement>> = ({
  className = "",
  children,
  ...props
}) => (
  <select
    className={`w-full rounded-lg border border-gs-border bg-gs-bg px-3 py-2 text-sm text-gs-text focus:border-gs-primary focus:outline-none focus:ring-2 focus:ring-gs-primary/25 ${className}`}
    {...props}
  >
    {children}
  </select>
);

export const Modal: React.FC<{
  open: boolean;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}> = ({ open, title, onClose, children }) => {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
      <div className="w-full max-w-lg rounded-2xl border border-gs-border bg-gs-surface p-5 shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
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
};

export const ThemeToggle: React.FC<{ dark: boolean; onToggle: () => void }> = ({
  dark,
  onToggle
}) => (
  <button
    type="button"
    onClick={onToggle}
    aria-label="Toggle color theme"
    className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-gs-border bg-gs-muted text-gs-text transition hover:border-gs-primary/50"
  >
    {dark ? <Sun className="h-4 w-4 text-gs-warning" /> : <Moon className="h-4 w-4 text-gs-accent" />}
  </button>
);
