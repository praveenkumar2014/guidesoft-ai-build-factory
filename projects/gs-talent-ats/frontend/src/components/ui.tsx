import React, { useEffect } from "react";
import { Moon, Star, Sun, X } from "lucide-react";

export function cn(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(" ");
}

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md";
}

export function Button({
  variant = "primary",
  size = "md",
  className,
  children,
  ...props
}: ButtonProps) {
  const variants: Record<NonNullable<ButtonProps["variant"]>, string> = {
    primary:
      "bg-gs-primary text-white hover:bg-gs-primary-hover shadow-sm border border-transparent",
    secondary:
      "bg-gs-surface text-gs-text border border-gs-border hover:bg-gs-muted",
    ghost:
      "bg-transparent text-gs-subtle hover:text-gs-text hover:bg-gs-muted border border-transparent",
    danger:
      "bg-gs-danger/10 text-gs-danger border border-gs-danger/30 hover:bg-gs-danger hover:text-white",
  };
  const sizes: Record<NonNullable<ButtonProps["size"]>, string> = {
    sm: "h-8 px-3 text-xs rounded-lg gap-1.5",
    md: "h-9 px-4 text-sm rounded-lg gap-2",
  };

  return (
    <button
      className={cn(
        "inline-flex items-center justify-center font-medium transition-all duration-150 focus:outline-none focus:ring-2 focus:ring-gs-primary/40 disabled:opacity-50 disabled:pointer-events-none cursor-pointer",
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

export function Card({
  className,
  children,
  onClick,
}: {
  className?: string;
  children: React.ReactNode;
  onClick?: () => void;
}) {
  return (
    <div
      onClick={onClick}
      className={cn(
        "bg-gs-surface border border-gs-border rounded-xl shadow-sm transition-colors",
        onClick && "cursor-pointer hover:border-gs-primary/60",
        className
      )}
    >
      {children}
    </div>
  );
}

export type BadgeTone = "neutral" | "primary" | "accent" | "success" | "warning" | "danger";

export function Badge({
  tone = "neutral",
  className,
  children,
}: {
  tone?: BadgeTone;
  className?: string;
  children: React.ReactNode;
}) {
  const tones: Record<BadgeTone, string> = {
    neutral: "bg-gs-muted text-gs-subtle border-gs-border",
    primary: "bg-gs-primary/12 text-gs-primary border-gs-primary/25",
    accent: "bg-gs-accent/12 text-gs-accent border-gs-accent/25",
    success: "bg-gs-success/12 text-gs-success border-gs-success/25",
    warning: "bg-gs-warning/12 text-gs-warning border-gs-warning/25",
    danger: "bg-gs-danger/12 text-gs-danger border-gs-danger/25",
  };

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded-full border capitalize whitespace-nowrap",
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
    <label className="block space-y-1.5">
      {label && <span className="block text-xs font-medium text-gs-subtle">{label}</span>}
      <input
        className={cn(
          "w-full h-9 px-3 text-sm bg-gs-bg border border-gs-border rounded-lg text-gs-text placeholder:text-gs-subtle/70 focus:outline-none focus:ring-2 focus:ring-gs-primary/40 focus:border-gs-primary transition",
          className
        )}
        {...props}
      />
    </label>
  );
}

export function Select({
  label,
  className,
  children,
  ...props
}: React.SelectHTMLAttributes<HTMLSelectElement> & { label?: string }) {
  return (
    <label className="block space-y-1.5">
      {label && <span className="block text-xs font-medium text-gs-subtle">{label}</span>}
      <select
        className={cn(
          "w-full h-9 px-3 text-sm bg-gs-bg border border-gs-border rounded-lg text-gs-text focus:outline-none focus:ring-2 focus:ring-gs-primary/40 focus:border-gs-primary transition",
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
    <label className="block space-y-1.5">
      {label && <span className="block text-xs font-medium text-gs-subtle">{label}</span>}
      <textarea
        className={cn(
          "w-full p-3 text-sm bg-gs-bg border border-gs-border rounded-lg text-gs-text placeholder:text-gs-subtle/70 focus:outline-none focus:ring-2 focus:ring-gs-primary/40 focus:border-gs-primary transition",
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
  maxWidth = "max-w-2xl",
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  maxWidth?: string;
  children: React.ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm">
      <div
        className={cn(
          "w-full bg-gs-surface border border-gs-border rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]",
          maxWidth
        )}
      >
        <div className="flex items-start justify-between px-6 py-4 border-b border-gs-border bg-gs-muted/40">
          <div>
            <h2 className="text-base font-semibold text-gs-text">{title}</h2>
            {subtitle && <p className="text-xs text-gs-subtle mt-0.5">{subtitle}</p>}
          </div>
          <button
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 rounded-lg text-gs-subtle hover:text-gs-text hover:bg-gs-muted transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-6 overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}

export function ThemeToggle({
  dark,
  onToggle,
}: {
  dark: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={dark ? "Switch to light mode" : "Switch to dark mode"}
      className="h-9 w-9 inline-flex items-center justify-center rounded-lg border border-gs-border bg-gs-surface text-gs-subtle hover:text-gs-text hover:bg-gs-muted transition cursor-pointer"
    >
      {dark ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4" />}
    </button>
  );
}

export function StarRatingInput({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (next: number) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5">
      <span className="text-sm font-medium text-gs-text">{label}</span>
      <div className="flex items-center gap-1">
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            onClick={() => onChange(n)}
            aria-label={`${label} ${n} of 5`}
            className={cn(
              "p-1 rounded-md transition cursor-pointer",
              n <= value
                ? "text-amber-400 hover:scale-110"
                : "text-gs-border hover:text-gs-subtle"
            )}
          >
            <Star className={cn("w-4 h-4", n <= value && "fill-current")} />
          </button>
        ))}
        <span className="ml-1.5 w-6 text-right text-xs font-mono text-gs-subtle">{value}/5</span>
      </div>
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center text-center py-12 px-4 border border-dashed border-gs-border rounded-xl bg-gs-muted/20">
      <div className="p-3 rounded-xl bg-gs-muted text-gs-primary mb-3">{icon}</div>
      <h3 className="text-sm font-semibold text-gs-text">{title}</h3>
      <p className="text-xs text-gs-subtle mt-1 max-w-sm">{description}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
