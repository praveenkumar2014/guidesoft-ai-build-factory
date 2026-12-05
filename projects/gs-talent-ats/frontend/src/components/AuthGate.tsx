import React, { useState } from "react";
import { Briefcase, Lock, ShieldCheck, Sparkles, UserCheck } from "lucide-react";
import { api, setStoredToken } from "../lib/api.ts";
import type { User } from "../types.ts";
import { Badge, Button, Card, Input, ThemeToggle } from "./ui.tsx";

const DEMO_ACCOUNTS = [
  {
    label: "Admin",
    email: "admin@gstalent.local",
    password: "TalentAdmin!2026",
    desc: "Full RBAC, delete reqs, manage team",
  },
  {
    label: "Recruiter (Editor)",
    email: "recruiter@gstalent.local",
    password: "Recruiter!2026",
    desc: "Create reqs, move stages, scorecards",
  },
  {
    label: "Hiring Mgr (Viewer)",
    email: "viewer@gstalent.local",
    password: "ViewerPass!2026",
    desc: "Read-only pipeline & rubrics",
  },
];

export function AuthGate({
  dark,
  onToggleTheme,
  onAuthenticated,
}: {
  dark: boolean;
  onToggleTheme: () => void;
  onAuthenticated: (user: User) => void;
}) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("admin@gstalent.local");
  const [password, setPassword] = useState("TalentAdmin!2026");
  const [name, setName] = useState("");
  const [department, setDepartment] = useState("Engineering");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res =
        mode === "login"
          ? await api.login(email, password)
          : await api.register({ email, name, password, department });
      setStoredToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setLoading(false);
    }
  };

  const quickDemoLogin = async (demoEmail: string, demoPassword: string) => {
    setError(null);
    setLoading(true);
    try {
      const res = await api.login(demoEmail, demoPassword);
      setStoredToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Demo login failed");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col justify-between bg-gs-bg text-gs-text p-4 sm:p-8">
      <div className="flex items-center justify-between max-w-5xl w-full mx-auto">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-gs-primary to-gs-accent flex items-center justify-center text-white shadow-sm">
            <Briefcase className="w-5 h-5" />
          </div>
          <div>
            <span className="font-semibold text-sm tracking-tight block">GS Talent ATS</span>
            <span className="text-[11px] text-gs-subtle">Interview &amp; Pipeline Hub</span>
          </div>
        </div>
        <ThemeToggle dark={dark} onToggle={onToggleTheme} />
      </div>

      <div className="max-w-5xl w-full mx-auto grid grid-cols-1 lg:grid-cols-12 gap-8 items-center my-8">
        <div className="lg:col-span-6 space-y-6">
          <Badge tone="primary">
            <Sparkles className="w-3 h-3" /> GUIDESOFT Enterprise Recruiting
          </Badge>
          <h1 className="text-3xl sm:text-4xl font-bold tracking-tight leading-tight">
            Structured hiring pipelines with calibrated interview rubrics.
          </h1>
          <p className="text-sm sm:text-base text-gs-subtle leading-relaxed">
            Manage open requisitions, advance candidates across a 5-stage pipeline, capture 1–5
            competency scorecards, and ingest external job-board applications with HMAC-SHA256
            signature verification.
          </p>

          <div className="space-y-2.5">
            <p className="text-xs font-semibold uppercase tracking-wider text-gs-subtle">
              Instant Demo Role Access
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              {DEMO_ACCOUNTS.map((acct) => (
                <button
                  key={acct.email}
                  type="button"
                  disabled={loading}
                  onClick={() => quickDemoLogin(acct.email, acct.password)}
                  className="text-left p-3 rounded-xl border border-gs-border bg-gs-surface hover:border-gs-primary transition group cursor-pointer"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-gs-text group-hover:text-gs-primary">
                      {acct.label}
                    </span>
                    <UserCheck className="w-3.5 h-3.5 text-gs-primary" />
                  </div>
                  <p className="text-[11px] text-gs-subtle mt-1 leading-snug">{acct.desc}</p>
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="lg:col-span-6">
          <Card className="p-6 sm:p-8 shadow-xl">
            <div className="flex items-center justify-between mb-6">
              <div>
                <h2 className="text-lg font-semibold">
                  {mode === "login" ? "Sign in to Workspace" : "Create Viewer Account"}
                </h2>
                <p className="text-xs text-gs-subtle mt-0.5">
                  {mode === "login"
                    ? "HMAC-SHA256 JWT session authentication"
                    : "New registrations start with least-privilege viewer access"}
                </p>
              </div>
              <Lock className="w-5 h-5 text-gs-primary" />
            </div>

            <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-gs-muted mb-5">
              <button
                type="button"
                onClick={() => {
                  setMode("login");
                  setError(null);
                }}
                className={`py-1.5 text-xs font-medium rounded-md transition cursor-pointer ${
                  mode === "login"
                    ? "bg-gs-surface text-gs-text shadow-sm"
                    : "text-gs-subtle hover:text-gs-text"
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode("register");
                  setError(null);
                }}
                className={`py-1.5 text-xs font-medium rounded-md transition cursor-pointer ${
                  mode === "register"
                    ? "bg-gs-surface text-gs-text shadow-sm"
                    : "text-gs-subtle hover:text-gs-text"
                }`}
              >
                Register
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              {mode === "register" && (
                <>
                  <Input
                    label="Full Name"
                    placeholder="Jordan Blake"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    required
                  />
                  <Input
                    label="Department"
                    placeholder="Engineering"
                    value={department}
                    onChange={(e) => setDepartment(e.target.value)}
                    required
                  />
                </>
              )}

              <Input
                label="Work Email"
                type="email"
                placeholder="name@company.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />

              <Input
                label="Password"
                type="password"
                placeholder="Minimum 8 characters"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />

              {error && (
                <div className="p-3 rounded-lg bg-gs-danger/10 border border-gs-danger/30 text-xs text-gs-danger">
                  {error}
                </div>
              )}

              <Button type="submit" className="w-full" disabled={loading}>
                {loading
                  ? "Authenticating..."
                  : mode === "login"
                    ? "Sign In"
                    : "Create Account"}
              </Button>
            </form>
          </Card>
        </div>
      </div>

      <div className="max-w-5xl w-full mx-auto flex flex-wrap items-center justify-between gap-2 text-[11px] text-gs-subtle border-t border-gs-border pt-4">
        <span className="inline-flex items-center gap-1.5">
          <ShieldCheck className="w-3.5 h-3.5 text-gs-success" /> Scrypt password hashing &amp; RBAC enforced
        </span>
        <span>Isolated Service: gs-talent-ats · Port 4108</span>
      </div>
    </div>
  );
}
