import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Award,
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Copy,
  FilePlus2,
  GraduationCap,
  Layers,
  Lock,
  LogOut,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Users,
  Webhook,
  XCircle
} from "lucide-react";
import {
  apiRequest,
  AuditLogItem,
  CertificateItem,
  CourseItem,
  EnrollmentItem,
  ModuleItem,
  QuizItem,
  Role,
  UserProfile,
  WebhookDeliveryItem,
  WebhookEndpointItem
} from "./lib/api";
import {
  Badge,
  Button,
  Card,
  Input,
  Select,
  Textarea,
  ThemeToggle
} from "./components/ui";

type PortalTab =
  | "catalog"
  | "assessments"
  | "certificates"
  | "studio"
  | "webhooks";

interface VerificationResult {
  valid: boolean;
  status: string;
  certificateCode: string;
  recipientName: string;
  courseTitle: string;
  scorePercent: number;
  issuedAt: string;
  revokedAt?: string | null;
  revokedReason?: string | null;
  signatureValid: boolean;
  qrPayload: string;
  qrSvg: string;
}

interface QuizBreakdownItem {
  questionId: string;
  prompt: string;
  selectedIndex: number;
  correctIndex: number;
  correct: boolean;
  explanation: string;
}

interface QuizAttemptSummary {
  id: string;
  quizId: string;
  courseId: string;
  quizTitle: string;
  courseTitle: string;
  studentEmail: string;
  scorePercent: number;
  passed: boolean;
  submittedAt: string;
}

const TOKEN_STORAGE_KEY = "gs_lms_academy_token";
const THEME_STORAGE_KEY = "gs_lms_academy_theme";

function roleBadgeTone(role: Role): "danger" | "accent" | "primary" {
  if (role === "admin") return "danger";
  if (role === "editor") return "accent";
  return "primary";
}

function difficultyTone(d: CourseItem["difficulty"]): "success" | "warning" | "danger" {
  if (d === "beginner") return "success";
  if (d === "intermediate") return "warning";
  return "danger";
}

export function App() {
  const [theme, setTheme] = useState<"dark" | "light">(() => {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    return saved === "light" ? "light" : "dark";
  });

  const [token, setToken] = useState<string | null>(() =>
    localStorage.getItem(TOKEN_STORAGE_KEY)
  );
  const [user, setUser] = useState<UserProfile | null>(null);
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [authForm, setAuthForm] = useState({
    email: "",
    fullName: "",
    password: ""
  });
  const [authBusy, setAuthBusy] = useState(false);

  const [activeTab, setActiveTab] = useState<PortalTab>("catalog");
  const [toast, setToast] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  // Domain state
  const [courses, setCourses] = useState<CourseItem[]>([]);
  const [enrollments, setEnrollments] = useState<EnrollmentItem[]>([]);
  const [certificates, setCertificates] = useState<CertificateItem[]>([]);
  const [attempts, setAttempts] = useState<QuizAttemptSummary[]>([]);
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [webhookEndpoints, setWebhookEndpoints] = useState<WebhookEndpointItem[]>([]);
  const [webhookDeliveries, setWebhookDeliveries] = useState<WebhookDeliveryItem[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>([]);

  // Course detail & learning workspace
  const [searchQuery, setSearchQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [difficultyFilter, setDifficultyFilter] = useState("");
  const [selectedCourseId, setSelectedCourseId] = useState<string | null>(null);
  const [courseDetail, setCourseDetail] = useState<{
    course: CourseItem;
    modules: ModuleItem[];
    quizzes: QuizItem[];
  } | null>(null);

  // Quiz taking state
  const [activeQuiz, setActiveQuiz] = useState<QuizItem | null>(null);
  const [quizAnswers, setQuizAnswers] = useState<number[]>([]);
  const [quizResult, setQuizResult] = useState<{
    scorePercent: number;
    passingScore: number;
    passed: boolean;
    breakdown: QuizBreakdownItem[];
    certificate?: {
      certificateCode: string;
      qrPayload: string;
      qrSvg: string;
      issuedAt: string;
    };
  } | null>(null);

  // Public QR verification state
  const [verifyCodeInput, setVerifyCodeInput] = useState<string>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get("code") || "GS-CERT-2026-DEMO9001";
  });
  const [verifyResult, setVerifyResult] = useState<VerificationResult | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);

  // Studio forms
  const [newCourse, setNewCourse] = useState({
    slug: "",
    title: "",
    subtitle: "",
    description: "",
    category: "Full-Stack Systems",
    difficulty: "intermediate" as CourseItem["difficulty"],
    durationHours: 10,
    passingScore: 75,
    status: "published" as CourseItem["status"]
  });
  const [newModule, setNewModule] = useState({
    courseId: "",
    title: "",
    summary: "",
    contentMarkdown: "",
    durationMinutes: 30
  });
  const [newQuiz, setNewQuiz] = useState({
    courseId: "",
    title: "",
    passingScore: 70,
    prompt: "",
    optA: "",
    optB: "",
    optC: "",
    optD: "",
    correctIndex: 0,
    explanation: ""
  });
  const [manualCert, setManualCert] = useState({
    courseId: "",
    userId: "",
    scorePercent: 95
  });
  const [newWebhook, setNewWebhook] = useState({
    name: "",
    url: "",
    event: "course.completed" as "course.completed" | "certificate.issued" | "quiz.passed"
  });

  const notify = useCallback((type: "success" | "error", message: string) => {
    setToast({ type, message });
    setTimeout(() => {
      setToast((prev) => (prev?.message === message ? null : prev));
    }, 4500);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === "dark") root.classList.add("dark");
    else root.classList.remove("dark");
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  }, [theme]);

  const handleLookupCode = useCallback(async (codeToCheck: string) => {
    const trimmed = codeToCheck.trim();
    if (!trimmed) return;
    setVerifyError(null);
    try {
      const res = await apiRequest<VerificationResult>(
        `/api/certificates/verify/${encodeURIComponent(trimmed)}`
      );
      setVerifyResult(res);
    } catch (err) {
      setVerifyResult(null);
      setVerifyError(err instanceof Error ? err.message : "Verification lookup failed");
    }
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const code = params.get("code");
    if (code) {
      setVerifyCodeInput(code);
      void handleLookupCode(code);
      if (token) setActiveTab("certificates");
    }
  }, [handleLookupCode, token]);

  const loadWorkspaceData = useCallback(
    async (activeToken: string, currentUser: UserProfile) => {
      try {
        const [coursesRes, enrollmentsRes, certsRes, attemptsRes] = await Promise.all([
          apiRequest<{ courses: CourseItem[] }>("/api/courses", {}, activeToken),
          apiRequest<{ enrollments: EnrollmentItem[] }>("/api/enrollments", {}, activeToken),
          apiRequest<{ certificates: CertificateItem[] }>("/api/certificates", {}, activeToken),
          apiRequest<{ attempts: QuizAttemptSummary[] }>("/api/quiz-attempts", {}, activeToken)
        ]);
        setCourses(coursesRes.courses);
        setEnrollments(enrollmentsRes.enrollments);
        setCertificates(certsRes.certificates);
        setAttempts(attemptsRes.attempts);

        if (coursesRes.courses.length > 0) {
          const firstCourseId = coursesRes.courses[0].id;
          setSelectedCourseId((prev) => prev || firstCourseId);
          setNewModule((prev) => (prev.courseId ? prev : { ...prev, courseId: firstCourseId }));
          setNewQuiz((prev) => (prev.courseId ? prev : { ...prev, courseId: firstCourseId }));
          setManualCert((prev) => (prev.courseId ? prev : { ...prev, courseId: firstCourseId }));
        }

        if (currentUser.role === "admin" || currentUser.role === "editor") {
          const [epRes, delRes, auditRes] = await Promise.all([
            apiRequest<{ endpoints: WebhookEndpointItem[] }>("/api/webhooks/endpoints", {}, activeToken),
            apiRequest<{ deliveries: WebhookDeliveryItem[] }>("/api/webhooks/deliveries", {}, activeToken),
            apiRequest<{ logs: AuditLogItem[] }>("/api/audit-logs", {}, activeToken)
          ]);
          setWebhookEndpoints(epRes.endpoints);
          setWebhookDeliveries(delRes.deliveries);
          setAuditLogs(auditRes.logs);
        }

        if (currentUser.role === "admin") {
          const usersRes = await apiRequest<{ users: UserProfile[] }>(
            "/api/auth/users",
            {},
            activeToken
          );
          setUsers(usersRes.users);
          if (usersRes.users.length > 0) {
            setManualCert((prev) =>
              prev.userId ? prev : { ...prev, userId: usersRes.users[0].id }
            );
          }
        }
      } catch (err) {
        notify("error", err instanceof Error ? err.message : "Failed to load portal data");
      }
    },
    [notify]
  );

  useEffect(() => {
    if (!token) {
      setUser(null);
      return;
    }
    let cancelled = false;
    apiRequest<{ user: UserProfile }>("/api/auth/me", {}, token)
      .then((res) => {
        if (cancelled) return;
        setUser(res.user);
        void loadWorkspaceData(token, res.user);
      })
      .catch(() => {
        if (cancelled) return;
        localStorage.removeItem(TOKEN_STORAGE_KEY);
        setToken(null);
        setUser(null);
      });
    return () => {
      cancelled = true;
    };
  }, [token, loadWorkspaceData]);

  const loadCourseDetail = useCallback(
    async (courseId: string) => {
      if (!token) return;
      try {
        const res = await apiRequest<{
          course: CourseItem;
          modules: ModuleItem[];
          quizzes: QuizItem[];
        }>(`/api/courses/${courseId}`, {}, token);
        setCourseDetail(res);
      } catch (err) {
        notify("error", err instanceof Error ? err.message : "Failed to load course details");
      }
    },
    [token, notify]
  );

  useEffect(() => {
    if (token && selectedCourseId) {
      void loadCourseDetail(selectedCourseId);
    }
  }, [token, selectedCourseId, loadCourseDetail]);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthBusy(true);
    try {
      const endpoint = authMode === "login" ? "/api/auth/login" : "/api/auth/register";
      const payload =
        authMode === "login"
          ? { email: authForm.email, password: authForm.password }
          : authForm;
      const res = await apiRequest<{ token: string; user: UserProfile }>(endpoint, {
        method: "POST",
        body: JSON.stringify(payload)
      });
      localStorage.setItem(TOKEN_STORAGE_KEY, res.token);
      setToken(res.token);
      setUser(res.user);
      notify("success", `Welcome back, ${res.user.fullName}`);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setAuthBusy(false);
    }
  };

  const quickDemoLogin = async (email: string, password: string) => {
    setAuthMode("login");
    setAuthForm({ email, fullName: "", password });
    setAuthBusy(true);
    try {
      const res = await apiRequest<{ token: string; user: UserProfile }>(
        "/api/auth/login",
        {
          method: "POST",
          body: JSON.stringify({ email, password })
        }
      );
      localStorage.setItem(TOKEN_STORAGE_KEY, res.token);
      setToken(res.token);
      setUser(res.user);
      notify("success", `Signed in as ${res.user.role.toUpperCase()}: ${res.user.fullName}`);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Demo login failed");
    } finally {
      setAuthBusy(false);
    }
  };

  const logout = () => {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
    setToken(null);
    setUser(null);
    setCourseDetail(null);
    setActiveQuiz(null);
    setQuizResult(null);
  };

  const filteredCourses = useMemo(() => {
    return courses.filter((c) => {
      if (categoryFilter && c.category !== categoryFilter) return false;
      if (difficultyFilter && c.difficulty !== difficultyFilter) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const text = `${c.title} ${c.subtitle} ${c.category} ${c.description}`.toLowerCase();
        if (!text.includes(q)) return false;
      }
      return true;
    });
  }, [courses, categoryFilter, difficultyFilter, searchQuery]);

  const categories = useMemo(
    () => Array.from(new Set(courses.map((c) => c.category))),
    [courses]
  );

  const enrollmentByCourseId = useMemo(() => {
    const map = new Map<string, EnrollmentItem>();
    for (const enr of enrollments) {
      if (enr.userId === user?.id) {
        map.set(enr.courseId, enr);
      }
    }
    return map;
  }, [enrollments, user?.id]);

  const handleEnroll = async (courseId: string) => {
    if (!token || !user) return;
    try {
      await apiRequest(
        "/api/enrollments",
        { method: "POST", body: JSON.stringify({ courseId }) },
        token
      );
      notify("success", "Enrolled in course successfully");
      await loadWorkspaceData(token, user);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Enrollment failed");
    }
  };

  const handleCompleteModule = async (enrollmentId: string, moduleId: string) => {
    if (!token || !user) return;
    try {
      await apiRequest(
        `/api/enrollments/${enrollmentId}/modules/${moduleId}/complete`,
        { method: "POST" },
        token
      );
      notify("success", "Module marked complete");
      await loadWorkspaceData(token, user);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Failed to update progress");
    }
  };

  const startQuiz = (quiz: QuizItem) => {
    setActiveQuiz(quiz);
    setQuizAnswers(new Array(quiz.questions.length).fill(0));
    setQuizResult(null);
    setActiveTab("assessments");
  };

  const handleSubmitQuiz = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !user || !activeQuiz) return;
    try {
      const res = await apiRequest<{
        attempt: {
          scorePercent: number;
          passingScore: number;
          passed: boolean;
          breakdown: QuizBreakdownItem[];
        };
        certificate?: {
          certificateCode: string;
          qrPayload: string;
          qrSvg: string;
          issuedAt: string;
        };
      }>(
        `/api/quizzes/${activeQuiz.id}/submit`,
        {
          method: "POST",
          body: JSON.stringify({ answers: quizAnswers })
        },
        token
      );
      setQuizResult({
        scorePercent: res.attempt.scorePercent,
        passingScore: res.attempt.passingScore,
        passed: res.attempt.passed,
        breakdown: res.attempt.breakdown,
        certificate: res.certificate
      });
      notify(
        res.attempt.passed ? "success" : "error",
        res.attempt.passed
          ? `Passed with ${res.attempt.scorePercent}%! Certificate issued.`
          : `Scored ${res.attempt.scorePercent}% (requires ${res.attempt.passingScore}%).`
      );
      await loadWorkspaceData(token, user);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Quiz submission failed");
    }
  };

  const handleCreateCourse = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !user) return;
    try {
      await apiRequest(
        "/api/courses",
        {
          method: "POST",
          body: JSON.stringify({
            ...newCourse,
            durationHours: Number(newCourse.durationHours),
            passingScore: Number(newCourse.passingScore)
          })
        },
        token
      );
      notify("success", `Course "${newCourse.title}" published`);
      setNewCourse({
        slug: "",
        title: "",
        subtitle: "",
        description: "",
        category: "Full-Stack Systems",
        difficulty: "intermediate",
        durationHours: 10,
        passingScore: 75,
        status: "published"
      });
      await loadWorkspaceData(token, user);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Failed to create course");
    }
  };

  const handleDeleteCourse = async (courseId: string) => {
    if (!token || !user) return;
    try {
      await apiRequest(`/api/courses/${courseId}`, { method: "DELETE" }, token);
      notify("success", "Course deleted");
      if (selectedCourseId === courseId) {
        setSelectedCourseId(null);
        setCourseDetail(null);
      }
      await loadWorkspaceData(token, user);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Delete failed");
    }
  };

  const handleAddModule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !user || !newModule.courseId) return;
    try {
      await apiRequest(
        `/api/courses/${newModule.courseId}/modules`,
        {
          method: "POST",
          body: JSON.stringify({
            title: newModule.title,
            summary: newModule.summary,
            contentMarkdown: newModule.contentMarkdown,
            durationMinutes: Number(newModule.durationMinutes)
          })
        },
        token
      );
      notify("success", "Module added to course");
      setNewModule((prev) => ({
        ...prev,
        title: "",
        summary: "",
        contentMarkdown: "",
        durationMinutes: 30
      }));
      if (selectedCourseId === newModule.courseId) {
        await loadCourseDetail(newModule.courseId);
      }
      await loadWorkspaceData(token, user);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Failed to add module");
    }
  };

  const handleCreateQuiz = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !user || !newQuiz.courseId) return;
    try {
      await apiRequest(
        `/api/courses/${newQuiz.courseId}/quizzes`,
        {
          method: "POST",
          body: JSON.stringify({
            title: newQuiz.title,
            passingScore: Number(newQuiz.passingScore),
            timeLimitMinutes: 20,
            questions: [
              {
                prompt: newQuiz.prompt,
                options: [newQuiz.optA, newQuiz.optB, newQuiz.optC, newQuiz.optD].filter(
                  Boolean
                ),
                correctIndex: Number(newQuiz.correctIndex),
                explanation: newQuiz.explanation,
                points: 100
              }
            ]
          })
        },
        token
      );
      notify("success", "Assessment quiz saved");
      setNewQuiz((prev) => ({
        ...prev,
        title: "",
        prompt: "",
        optA: "",
        optB: "",
        optC: "",
        optD: "",
        explanation: ""
      }));
      if (selectedCourseId === newQuiz.courseId) {
        await loadCourseDetail(newQuiz.courseId);
      }
      await loadWorkspaceData(token, user);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Failed to create quiz");
    }
  };

  const handleManualIssueCert = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !user) return;
    try {
      const res = await apiRequest<{ certificate: CertificateItem }>(
        "/api/certificates/issue",
        {
          method: "POST",
          body: JSON.stringify({
            courseId: manualCert.courseId,
            userId: manualCert.userId,
            scorePercent: Number(manualCert.scorePercent)
          })
        },
        token
      );
      notify("success", `Issued certificate ${res.certificate.certificateCode}`);
      await loadWorkspaceData(token, user);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Failed to issue certificate");
    }
  };

  const handleRevokeCert = async (certId: string) => {
    if (!token || !user) return;
    try {
      await apiRequest(
        `/api/certificates/${certId}/revoke`,
        {
          method: "POST",
          body: JSON.stringify({ reason: "Revoked via Administrator Portal" })
        },
        token
      );
      notify("success", "Certificate revoked");
      await loadWorkspaceData(token, user);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Revocation failed");
    }
  };

  const handleRoleChange = async (userId: string, role: Role) => {
    if (!token || !user) return;
    try {
      await apiRequest(
        `/api/auth/users/${userId}/role`,
        { method: "PATCH", body: JSON.stringify({ role }) },
        token
      );
      notify("success", `Updated user role to ${role}`);
      await loadWorkspaceData(token, user);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Failed to update role");
    }
  };

  const handleCreateWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !user) return;
    try {
      await apiRequest(
        "/api/webhooks/endpoints",
        {
          method: "POST",
          body: JSON.stringify({
            name: newWebhook.name,
            url: newWebhook.url,
            events: [newWebhook.event]
          })
        },
        token
      );
      notify("success", "Webhook endpoint registered");
      setNewWebhook({ name: "", url: "", event: "course.completed" });
      await loadWorkspaceData(token, user);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Webhook creation failed");
    }
  };

  const handleTestWebhookDispatch = async () => {
    if (!token || !user) return;
    try {
      await apiRequest("/api/webhooks/test-dispatch", { method: "POST" }, token);
      notify("success", "Dispatched HMAC-SHA256 signed completion webhook");
      await loadWorkspaceData(token, user);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Test dispatch failed");
    }
  };

  const copyVerifyLink = async (code: string) => {
    const url = `${window.location.origin}/?code=${encodeURIComponent(code)}`;
    try {
      await navigator.clipboard.writeText(url);
      notify("success", "Verification URL copied to clipboard");
    } catch {
      notify("success", `Verification code: ${code}`);
    }
  };

  const isPrivileged = user?.role === "admin" || user?.role === "editor";

  // --- UNAUTHENTICATED LOGIN + PUBLIC VERIFIER VIEW ---
  if (!user) {
    return (
      <div className="min-h-screen bg-gs-bg text-gs-text">
        <header className="border-b border-gs-border bg-gs-surface/80 backdrop-blur">
          <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3 sm:px-6">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-sky-500 to-indigo-600 text-white shadow">
                <GraduationCap className="h-5 w-5" />
              </div>
              <div>
                <h1 className="text-sm font-bold tracking-tight sm:text-base">
                  GS LMS &amp; Certification Portal
                </h1>
                <p className="text-xs text-gs-subtle">
                  GuideSoft Engineering Academy
                </p>
              </div>
            </div>
            <ThemeToggle
              theme={theme}
              onToggle={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
            />
          </div>
        </header>

        {toast && (
          <div className="mx-auto mt-4 max-w-6xl px-4 sm:px-6">
            <div
              className={`rounded-lg border px-4 py-2.5 text-sm ${
                toast.type === "success"
                  ? "border-emerald-500/40 bg-emerald-500/10 text-gs-success"
                  : "border-rose-500/40 bg-rose-500/10 text-gs-danger"
              }`}
            >
              {toast.message}
            </div>
          </div>
        )}

        <main className="mx-auto grid max-w-6xl gap-6 px-4 py-8 sm:px-6 lg:grid-cols-12">
          <Card className="p-6 lg:col-span-6">
            <div className="mb-5 flex items-center justify-between">
              <div>
                <Badge tone="primary">
                  <Lock className="h-3 w-3" /> Scrypt + HMAC-SHA256 JWT
                </Badge>
                <h2 className="mt-2 text-xl font-bold">
                  {authMode === "login" ? "Sign in to Academy Portal" : "Create Learner Account"}
                </h2>
              </div>
              <div className="flex rounded-lg border border-gs-border bg-gs-muted p-1">
                <button
                  type="button"
                  onClick={() => setAuthMode("login")}
                  className={`rounded-md px-3 py-1 text-xs font-medium ${
                    authMode === "login"
                      ? "bg-gs-surface text-gs-text shadow-sm"
                      : "text-gs-subtle"
                  }`}
                >
                  Login
                </button>
                <button
                  type="button"
                  onClick={() => setAuthMode("register")}
                  className={`rounded-md px-3 py-1 text-xs font-medium ${
                    authMode === "register"
                      ? "bg-gs-surface text-gs-text shadow-sm"
                      : "text-gs-subtle"
                  }`}
                >
                  Register
                </button>
              </div>
            </div>

            <form onSubmit={handleAuthSubmit} className="space-y-4">
              {authMode === "register" && (
                <Input
                  label="Full Name"
                  placeholder="Ada Lovelace"
                  required
                  value={authForm.fullName}
                  onChange={(e) =>
                    setAuthForm((prev) => ({ ...prev, fullName: e.target.value }))
                  }
                />
              )}
              <Input
                label="Email Address"
                type="email"
                placeholder="you@gs-academy.local"
                required
                value={authForm.email}
                onChange={(e) =>
                  setAuthForm((prev) => ({ ...prev, email: e.target.value }))
                }
              />
              <Input
                label="Password"
                type="password"
                placeholder="Minimum 8 characters"
                required
                value={authForm.password}
                onChange={(e) =>
                  setAuthForm((prev) => ({ ...prev, password: e.target.value }))
                }
              />
              <Button type="submit" disabled={authBusy} className="w-full">
                {authBusy
                  ? "Authenticating..."
                  : authMode === "login"
                    ? "Sign In"
                    : "Create Account (Viewer)"}
              </Button>
            </form>

            <div className="mt-6 border-t border-gs-border pt-5">
              <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-gs-subtle">
                Instant RBAC Demo Accounts
              </p>
              <div className="grid gap-2 sm:grid-cols-3">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => quickDemoLogin("admin@gs-academy.local", "Admin@1234")}
                >
                  <ShieldCheck className="h-3.5 w-3.5 text-rose-400" /> Admin
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => quickDemoLogin("editor@gs-academy.local", "Editor@1234")}
                >
                  <Sparkles className="h-3.5 w-3.5 text-indigo-400" /> Editor
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => quickDemoLogin("learner@gs-academy.local", "Learner@1234")}
                >
                  <BookOpen className="h-3.5 w-3.5 text-sky-400" /> Viewer
                </Button>
              </div>
            </div>
          </Card>

          <Card className="p-6 lg:col-span-6">
            <Badge tone="success">
              <QrCode className="h-3 w-3" /> Public Verification Registry
            </Badge>
            <h2 className="mt-2 text-xl font-bold">Verify QR Certificate Code</h2>
            <p className="mt-1 text-sm text-gs-subtle">
              Employers and auditors can verify cryptographic certificate authenticity without logging in.
            </p>

            <div className="mt-4 flex gap-2">
              <input
                type="text"
                value={verifyCodeInput}
                onChange={(e) => setVerifyCodeInput(e.target.value)}
                placeholder="GS-CERT-2026-DEMO9001"
                className="flex-1 rounded-lg border border-gs-border bg-gs-bg px-3 py-2 font-mono text-sm text-gs-text focus:border-gs-primary focus:outline-none"
              />
              <Button
                type="button"
                onClick={() => void handleLookupCode(verifyCodeInput)}
              >
                <Search className="h-4 w-4" /> Verify
              </Button>
            </div>

            {verifyError && (
              <div className="mt-4 flex items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-gs-danger">
                <XCircle className="h-4 w-4 shrink-0" />
                <span>{verifyError}</span>
              </div>
            )}

            {verifyResult && (
              <div className="mt-5 rounded-xl border border-gs-border bg-gs-muted/60 p-4">
                <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2">
                      <Badge tone={verifyResult.valid ? "success" : "danger"}>
                        {verifyResult.valid ? "VERIFIED & ACTIVE" : verifyResult.status.toUpperCase()}
                      </Badge>
                      <Badge tone={verifyResult.signatureValid ? "primary" : "danger"}>
                        HMAC {verifyResult.signatureValid ? "Valid" : "Tampered"}
                      </Badge>
                    </div>
                    <h3 className="text-base font-bold">{verifyResult.courseTitle}</h3>
                    <p className="text-sm text-gs-subtle">
                      Awarded to <strong className="text-gs-text">{verifyResult.recipientName}</strong>
                    </p>
                    <p className="font-mono text-xs text-gs-subtle">
                      Code: {verifyResult.certificateCode} · Score: {verifyResult.scorePercent}%
                    </p>
                  </div>
                  <div
                    className="shrink-0 overflow-hidden rounded-lg border border-gs-border bg-white p-2"
                    dangerouslySetInnerHTML={{ __html: verifyResult.qrSvg }}
                  />
                </div>
              </div>
            )}
          </Card>
        </main>
      </div>
    );
  }

  const activeEnrollment = selectedCourseId
    ? enrollmentByCourseId.get(selectedCourseId)
    : undefined;

  return (
    <div className="min-h-screen bg-gs-bg text-gs-text">
      {/* Studio Top Bar */}
      <header className="sticky top-0 z-30 border-b border-gs-border gs-glass">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-sky-500 to-indigo-600 text-white shadow">
              <GraduationCap className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-sm font-bold tracking-tight sm:text-base">
                  GS LMS &amp; Certification Portal
                </h1>
                <Badge tone={roleBadgeTone(user.role)}>{user.role.toUpperCase()}</Badge>
              </div>
              <p className="text-xs text-gs-subtle">
                {user.fullName} · {user.email}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void loadWorkspaceData(token!, user)}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Refresh</span>
            </Button>
            <ThemeToggle
              theme={theme}
              onToggle={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
            />
            <Button type="button" variant="secondary" size="sm" onClick={logout}>
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Sign Out</span>
            </Button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <nav className="mx-auto flex max-w-7xl gap-1 overflow-x-auto px-4 pb-2 sm:px-6">
          {(
            [
              { id: "catalog", label: "Catalog & Learning", icon: BookOpen, show: true },
              { id: "assessments", label: "Assessment Center", icon: ClipboardCheck, show: true },
              { id: "certificates", label: "Certificates & QR Verify", icon: Award, show: true },
              { id: "studio", label: "Instructor Studio", icon: Layers, show: isPrivileged },
              { id: "webhooks", label: "Webhooks & Audit", icon: Webhook, show: isPrivileged }
            ] as const
          )
            .filter((t) => t.show)
            .map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex shrink-0 items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors sm:text-sm ${
                    active
                      ? "bg-gs-primary text-slate-950 shadow-sm"
                      : "text-gs-subtle hover:bg-gs-muted hover:text-gs-text"
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  {tab.label}
                </button>
              );
            })}
        </nav>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
        {toast && (
          <div
            className={`flex items-center justify-between rounded-xl border px-4 py-3 text-sm shadow-sm ${
              toast.type === "success"
                ? "border-emerald-500/40 bg-emerald-500/10 text-gs-success"
                : "border-rose-500/40 bg-rose-500/10 text-gs-danger"
            }`}
          >
            <span>{toast.message}</span>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="text-xs underline opacity-80"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* KPI Strip */}
        <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Card className="p-4">
            <p className="text-xs text-gs-subtle">Catalog Courses</p>
            <p className="mt-1 text-2xl font-bold">{courses.length}</p>
          </Card>
          <Card className="p-4">
            <p className="text-xs text-gs-subtle">My Enrollments</p>
            <p className="mt-1 text-2xl font-bold">
              {enrollments.filter((e) => e.userId === user.id).length}
            </p>
          </Card>
          <Card className="p-4">
            <p className="text-xs text-gs-subtle">Passed Assessments</p>
            <p className="mt-1 text-2xl font-bold text-gs-success">
              {attempts.filter((a) => a.passed).length}
            </p>
          </Card>
          <Card className="p-4">
            <p className="text-xs text-gs-subtle">QR Certificates</p>
            <p className="mt-1 text-2xl font-bold text-gs-primary">
              {certificates.filter((c) => c.status === "valid").length}
            </p>
          </Card>
        </section>

        {/* TAB 1: CATALOG & LEARNING */}
        {activeTab === "catalog" && (
          <div className="grid gap-6 lg:grid-cols-12">
            <div className="space-y-4 lg:col-span-5">
              <Card className="p-4 space-y-3">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-gs-subtle" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search courses, skills, categories..."
                    className="w-full rounded-lg border border-gs-border bg-gs-bg py-2 pl-9 pr-3 text-sm text-gs-text focus:border-gs-primary focus:outline-none"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <Select
                    value={categoryFilter}
                    onChange={(e) => setCategoryFilter(e.target.value)}
                  >
                    <option value="">All Categories</option>
                    {categories.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </Select>
                  <Select
                    value={difficultyFilter}
                    onChange={(e) => setDifficultyFilter(e.target.value)}
                  >
                    <option value="">All Levels</option>
                    <option value="beginner">Beginner</option>
                    <option value="intermediate">Intermediate</option>
                    <option value="advanced">Advanced</option>
                  </Select>
                </div>
              </Card>

              <div className="space-y-3">
                {filteredCourses.map((course) => {
                  const enr = enrollmentByCourseId.get(course.id);
                  const selected = selectedCourseId === course.id;
                  return (
                    <Card
                      key={course.id}
                      className={`cursor-pointer p-4 transition-all ${
                        selected ? "border-gs-primary ring-2 ring-gs-primary/20" : "hover:border-gs-primary/40"
                      }`}
                    >
                      <div
                        onClick={() => setSelectedCourseId(course.id)}
                        className="space-y-2"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge tone={difficultyTone(course.difficulty)}>
                              {course.difficulty}
                            </Badge>
                            <Badge tone="neutral">{course.category}</Badge>
                            {course.status !== "published" && (
                              <Badge tone="warning">{course.status}</Badge>
                            )}
                          </div>
                          <span className="flex items-center gap-1 text-xs text-gs-subtle">
                            <Clock className="h-3 w-3" /> {course.durationHours}h
                          </span>
                        </div>
                        <h3 className="text-base font-bold">{course.title}</h3>
                        <p className="text-xs text-gs-subtle line-clamp-2">
                          {course.subtitle}
                        </p>
                        {enr && (
                          <div className="pt-1">
                            <div className="mb-1 flex justify-between text-xs">
                              <span className="text-gs-subtle">Progress</span>
                              <span className="font-semibold text-gs-primary">
                                {enr.progressPercent}% ({enr.status})
                              </span>
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-gs-muted">
                              <div
                                className="h-full rounded-full bg-gs-primary transition-all"
                                style={{ width: `${enr.progressPercent}%` }}
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    </Card>
                  );
                })}
                {filteredCourses.length === 0 && (
                  <Card className="p-6 text-center text-sm text-gs-subtle">
                    No courses match your current filters.
                  </Card>
                )}
              </div>
            </div>

            {/* Course & Module Workspace */}
            <div className="lg:col-span-7">
              {courseDetail ? (
                <Card className="p-6 space-y-6">
                  <div className="flex flex-wrap items-start justify-between gap-4 border-b border-gs-border pb-4">
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone="primary">{courseDetail.course.category}</Badge>
                        <Badge tone={difficultyTone(courseDetail.course.difficulty)}>
                          {courseDetail.course.difficulty}
                        </Badge>
                        <Badge tone="neutral">
                          Pass {courseDetail.course.passingScore}%
                        </Badge>
                      </div>
                      <h2 className="text-xl font-bold">{courseDetail.course.title}</h2>
                      <p className="text-sm text-gs-subtle">
                        {courseDetail.course.description}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {!activeEnrollment ? (
                        <Button
                          type="button"
                          onClick={() => void handleEnroll(courseDetail.course.id)}
                        >
                          <Plus className="h-4 w-4" /> Enroll Now
                        </Button>
                      ) : (
                        <Badge tone={activeEnrollment.status === "completed" ? "success" : "primary"}>
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {activeEnrollment.status === "completed"
                            ? "Completed (100%)"
                            : `Enrolled · ${activeEnrollment.progressPercent}%`}
                        </Badge>
                      )}
                      {user.role === "admin" && (
                        <Button
                          type="button"
                          variant="danger"
                          size="sm"
                          onClick={() => void handleDeleteCourse(courseDetail.course.id)}
                        >
                          <Trash2 className="h-3.5 w-3.5" /> Delete
                        </Button>
                      )}
                    </div>
                  </div>

                  {/* Modules List */}
                  <div className="space-y-3">
                    <h3 className="text-sm font-semibold uppercase tracking-wider text-gs-subtle">
                      Curriculum Modules ({courseDetail.modules.length})
                    </h3>
                    {courseDetail.modules.map((mod) => {
                      const isDone = activeEnrollment?.completedModuleIds.includes(mod.id);
                      return (
                        <div
                          key={mod.id}
                          className="rounded-xl border border-gs-border bg-gs-muted/40 p-4 space-y-2"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <h4 className="font-semibold text-sm">{mod.title}</h4>
                              <p className="text-xs text-gs-subtle">{mod.summary}</p>
                            </div>
                            <div className="flex items-center gap-2">
                              <span className="text-xs text-gs-subtle">
                                {mod.durationMinutes} min
                              </span>
                              {activeEnrollment && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant={isDone ? "secondary" : "primary"}
                                  disabled={Boolean(isDone)}
                                  onClick={() =>
                                    void handleCompleteModule(activeEnrollment.id, mod.id)
                                  }
                                >
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                  {isDone ? "Completed" : "Mark Complete"}
                                </Button>
                              )}
                            </div>
                          </div>
                          <pre className="whitespace-pre-wrap rounded-lg border border-gs-border bg-gs-surface p-3 font-sans text-xs text-gs-subtle">
                            {mod.contentMarkdown}
                          </pre>
                        </div>
                      );
                    })}
                    {courseDetail.modules.length === 0 && (
                      <p className="text-sm text-gs-subtle">
                        No modules added to this course yet.
                      </p>
                    )}
                  </div>

                  {/* Quizzes attached to course */}
                  <div className="border-t border-gs-border pt-4 space-y-3">
                    <h3 className="text-sm font-semibold uppercase tracking-wider text-gs-subtle">
                      Certification Assessments ({courseDetail.quizzes.length})
                    </h3>
                    {courseDetail.quizzes.map((qz) => (
                      <div
                        key={qz.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-gs-border bg-gs-muted/50 p-4"
                      >
                        <div>
                          <p className="font-semibold text-sm">{qz.title}</p>
                          <p className="text-xs text-gs-subtle">
                            {qz.questions.length} questions · Pass threshold {qz.passingScore}% ·{" "}
                            {qz.timeLimitMinutes} mins
                          </p>
                        </div>
                        <Button type="button" onClick={() => startQuiz(qz)}>
                          <ClipboardCheck className="h-4 w-4" /> Take Assessment
                        </Button>
                      </div>
                    ))}
                  </div>
                </Card>
              ) : (
                <Card className="p-10 text-center text-sm text-gs-subtle">
                  Select a course from the catalog to explore modules and assessments.
                </Card>
              )}
            </div>
          </div>
        )}

        {/* TAB 2: ASSESSMENT CENTER */}
        {activeTab === "assessments" && (
          <div className="grid gap-6 lg:grid-cols-12">
            <div className="space-y-4 lg:col-span-8">
              <Card className="p-6">
                {!activeQuiz ? (
                  <div className="space-y-4">
                    <h2 className="text-lg font-bold">Launch a Course Certification Exam</h2>
                    <p className="text-sm text-gs-subtle">
                      Select any course in the catalog and click &ldquo;Take Assessment&rdquo; to complete an auto-graded exam and automatically earn a QR-verifiable certificate.
                    </p>
                    {courseDetail && courseDetail.quizzes.length > 0 && (
                      <div className="space-y-2">
                        {courseDetail.quizzes.map((qz) => (
                          <div
                            key={qz.id}
                            className="flex items-center justify-between rounded-lg border border-gs-border p-3"
                          >
                            <div>
                              <p className="text-sm font-semibold">{qz.title}</p>
                              <p className="text-xs text-gs-subtle">
                                {courseDetail.course.title} · Passing: {qz.passingScore}%
                              </p>
                            </div>
                            <Button type="button" size="sm" onClick={() => startQuiz(qz)}>
                              Start Quiz
                            </Button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ) : (
                  <form onSubmit={handleSubmitQuiz} className="space-y-6">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gs-border pb-3">
                      <div>
                        <Badge tone="accent">Auto-Graded Assessment</Badge>
                        <h2 className="mt-1 text-lg font-bold">{activeQuiz.title}</h2>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setActiveQuiz(null);
                          setQuizResult(null);
                        }}
                      >
                        Change Quiz
                      </Button>
                    </div>

                    {activeQuiz.questions.map((q, qIdx) => (
                      <div
                        key={q.id}
                        className="rounded-xl border border-gs-border bg-gs-muted/40 p-4 space-y-3"
                      >
                        <p className="text-sm font-semibold">
                          {qIdx + 1}. {q.prompt}
                        </p>
                        <div className="space-y-2">
                          {q.options.map((opt, optIdx) => (
                            <label
                              key={optIdx}
                              className={`flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-sm transition-colors ${
                                quizAnswers[qIdx] === optIdx
                                  ? "border-gs-primary bg-sky-500/10"
                                  : "border-gs-border bg-gs-surface hover:border-gs-primary/40"
                              }`}
                            >
                              <input
                                type="radio"
                                name={`quiz-q-${q.id}`}
                                checked={quizAnswers[qIdx] === optIdx}
                                onChange={() =>
                                  setQuizAnswers((prev) => {
                                    const next = [...prev];
                                    next[qIdx] = optIdx;
                                    return next;
                                  })
                                }
                              />
                              <span>{opt}</span>
                            </label>
                          ))}
                        </div>
                      </div>
                    ))}

                    <Button type="submit" className="w-full">
                      Submit Assessment for Auto-Grading
                    </Button>
                  </form>
                )}

                {quizResult && (
                  <div className="mt-6 space-y-4 border-t border-gs-border pt-6">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <Badge tone={quizResult.passed ? "success" : "danger"}>
                          {quizResult.passed ? "PASSED" : "DID NOT PASS"}
                        </Badge>
                        <h3 className="mt-1 text-lg font-bold">
                          Score: {quizResult.scorePercent}% (Required {quizResult.passingScore}%)
                        </h3>
                      </div>
                      {quizResult.certificate && (
                        <div className="flex items-center gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3">
                          <div
                            className="rounded bg-white p-1"
                            dangerouslySetInnerHTML={{
                              __html: quizResult.certificate.qrSvg
                            }}
                          />
                          <div className="text-xs">
                            <p className="font-bold text-gs-success">Certificate Issued!</p>
                            <p className="font-mono">{quizResult.certificate.certificateCode}</p>
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="space-y-2">
                      {quizResult.breakdown.map((b) => (
                        <div
                          key={b.questionId}
                          className={`rounded-lg border p-3 text-xs ${
                            b.correct
                              ? "border-emerald-500/30 bg-emerald-500/5"
                              : "border-rose-500/30 bg-rose-500/5"
                          }`}
                        >
                          <p className="font-semibold">{b.prompt}</p>
                          <p className="mt-1 text-gs-subtle">{b.explanation}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </Card>
            </div>

            <div className="lg:col-span-4">
              <Card className="p-5 space-y-3">
                <h3 className="text-sm font-bold">Recent Assessment Attempts</h3>
                <div className="space-y-2">
                  {attempts.map((a) => (
                    <div
                      key={a.id}
                      className="rounded-lg border border-gs-border bg-gs-muted/40 p-3 text-xs space-y-1"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold">{a.quizTitle}</span>
                        <Badge tone={a.passed ? "success" : "danger"}>
                          {a.scorePercent}%
                        </Badge>
                      </div>
                      <p className="text-gs-subtle">{a.courseTitle}</p>
                    </div>
                  ))}
                  {attempts.length === 0 && (
                    <p className="text-xs text-gs-subtle">No quiz attempts recorded yet.</p>
                  )}
                </div>
              </Card>
            </div>
          </div>
        )}

        {/* TAB 3: CERTIFICATES & QR VERIFICATION */}
        {activeTab === "certificates" && (
          <div className="space-y-6">
            <Card className="p-6">
              <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
                <div className="space-y-1">
                  <Badge tone="success">
                    <QrCode className="h-3 w-3" /> Cryptographic Verification Lookup
                  </Badge>
                  <h2 className="text-lg font-bold">Verify Any Certificate Code</h2>
                </div>
                <div className="flex w-full max-w-md gap-2">
                  <input
                    type="text"
                    value={verifyCodeInput}
                    onChange={(e) => setVerifyCodeInput(e.target.value)}
                    placeholder="GS-CERT-2026-..."
                    className="flex-1 rounded-lg border border-gs-border bg-gs-bg px-3 py-2 font-mono text-sm text-gs-text focus:border-gs-primary focus:outline-none"
                  />
                  <Button
                    type="button"
                    onClick={() => void handleLookupCode(verifyCodeInput)}
                  >
                    Lookup
                  </Button>
                </div>
              </div>

              {verifyError && (
                <p className="mt-3 text-sm text-gs-danger">{verifyError}</p>
              )}

              {verifyResult && (
                <div className="mt-4 flex flex-col gap-4 rounded-xl border border-gs-border bg-gs-muted/50 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <Badge tone={verifyResult.valid ? "success" : "danger"}>
                        {verifyResult.valid ? "VALID CREDENTIAL" : verifyResult.status.toUpperCase()}
                      </Badge>
                      <Badge tone={verifyResult.signatureValid ? "primary" : "danger"}>
                        HMAC Signature: {verifyResult.signatureValid ? "Verified" : "Mismatch"}
                      </Badge>
                    </div>
                    <p className="text-base font-bold">{verifyResult.courseTitle}</p>
                    <p className="text-sm text-gs-subtle">
                      Recipient: <strong className="text-gs-text">{verifyResult.recipientName}</strong> · Score:{" "}
                      {verifyResult.scorePercent}%
                    </p>
                    <p className="font-mono text-xs text-gs-subtle">
                      {verifyResult.certificateCode} · Issued {new Date(verifyResult.issuedAt).toLocaleDateString()}
                    </p>
                  </div>
                  <div
                    className="w-fit rounded-lg border border-gs-border bg-white p-2"
                    dangerouslySetInnerHTML={{ __html: verifyResult.qrSvg }}
                  />
                </div>
              )}
            </Card>

            <div className="grid gap-4 md:grid-cols-2">
              {certificates.map((cert) => (
                <Card key={cert.id} className="p-5">
                  <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone={cert.status === "valid" ? "success" : "danger"}>
                          {cert.status.toUpperCase()}
                        </Badge>
                        <Badge tone="primary">{cert.scorePercent}% Score</Badge>
                      </div>
                      <h3 className="text-base font-bold">{cert.courseTitle}</h3>
                      <p className="text-sm text-gs-subtle">
                        Awarded to <strong className="text-gs-text">{cert.recipientName}</strong>
                      </p>
                      <p className="font-mono text-xs text-gs-subtle">
                        {cert.certificateCode}
                      </p>
                      <div className="flex flex-wrap gap-2 pt-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          onClick={() => void copyVerifyLink(cert.certificateCode)}
                        >
                          <Copy className="h-3.5 w-3.5" /> Copy Verify Link
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setVerifyCodeInput(cert.certificateCode);
                            void handleLookupCode(cert.certificateCode);
                          }}
                        >
                          <QrCode className="h-3.5 w-3.5" /> Inspect
                        </Button>
                        {user.role === "admin" && cert.status === "valid" && (
                          <Button
                            type="button"
                            size="sm"
                            variant="danger"
                            onClick={() => void handleRevokeCert(cert.id)}
                          >
                            <ShieldAlert className="h-3.5 w-3.5" /> Revoke
                          </Button>
                        )}
                      </div>
                    </div>
                    <div
                      className="w-fit shrink-0 rounded-xl border border-gs-border bg-white p-2 shadow-sm"
                      dangerouslySetInnerHTML={{ __html: cert.qrSvg }}
                    />
                  </div>
                </Card>
              ))}
              {certificates.length === 0 && (
                <Card className="p-8 text-center text-sm text-gs-subtle md:col-span-2">
                  Complete a course assessment to earn your first QR-verifiable certificate.
                </Card>
              )}
            </div>
          </div>
        )}

        {/* TAB 4: INSTRUCTOR STUDIO (ADMIN / EDITOR) */}
        {activeTab === "studio" && isPrivileged && (
          <div className="grid gap-6 lg:grid-cols-2">
            <Card className="p-6">
              <div className="mb-4 flex items-center gap-2">
                <FilePlus2 className="h-5 w-5 text-gs-primary" />
                <h2 className="text-base font-bold">Create New Course</h2>
              </div>
              <form onSubmit={handleCreateCourse} className="space-y-3">
                <div className="grid gap-3 sm:grid-cols-2">
                  <Input
                    label="Slug"
                    placeholder="kubernetes-production-ops"
                    required
                    value={newCourse.slug}
                    onChange={(e) =>
                      setNewCourse((p) => ({ ...p, slug: e.target.value }))
                    }
                  />
                  <Input
                    label="Category"
                    required
                    value={newCourse.category}
                    onChange={(e) =>
                      setNewCourse((p) => ({ ...p, category: e.target.value }))
                    }
                  />
                </div>
                <Input
                  label="Course Title"
                  placeholder="Kubernetes Production Operations"
                  required
                  value={newCourse.title}
                  onChange={(e) =>
                    setNewCourse((p) => ({ ...p, title: e.target.value }))
                  }
                />
                <Input
                  label="Subtitle"
                  placeholder="Zero-downtime rollouts, autoscaling & observability"
                  required
                  value={newCourse.subtitle}
                  onChange={(e) =>
                    setNewCourse((p) => ({ ...p, subtitle: e.target.value }))
                  }
                />
                <Textarea
                  label="Description"
                  rows={3}
                  required
                  value={newCourse.description}
                  onChange={(e) =>
                    setNewCourse((p) => ({ ...p, description: e.target.value }))
                  }
                />
                <div className="grid grid-cols-3 gap-2">
                  <Select
                    label="Difficulty"
                    value={newCourse.difficulty}
                    onChange={(e) =>
                      setNewCourse((p) => ({
                        ...p,
                        difficulty: e.target.value as CourseItem["difficulty"]
                      }))
                    }
                  >
                    <option value="beginner">Beginner</option>
                    <option value="intermediate">Intermediate</option>
                    <option value="advanced">Advanced</option>
                  </Select>
                  <Input
                    label="Hours"
                    type="number"
                    min={1}
                    value={newCourse.durationHours}
                    onChange={(e) =>
                      setNewCourse((p) => ({
                        ...p,
                        durationHours: Number(e.target.value)
                      }))
                    }
                  />
                  <Input
                    label="Pass %"
                    type="number"
                    min={50}
                    max={100}
                    value={newCourse.passingScore}
                    onChange={(e) =>
                      setNewCourse((p) => ({
                        ...p,
                        passingScore: Number(e.target.value)
                      }))
                    }
                  />
                </div>
                <Button type="submit" className="w-full">
                  Publish Course
                </Button>
              </form>
            </Card>

            <Card className="p-6">
              <div className="mb-4 flex items-center gap-2">
                <Layers className="h-5 w-5 text-gs-accent" />
                <h2 className="text-base font-bold">Add Curriculum Module</h2>
              </div>
              <form onSubmit={handleAddModule} className="space-y-3">
                <Select
                  label="Target Course"
                  value={newModule.courseId}
                  onChange={(e) =>
                    setNewModule((p) => ({ ...p, courseId: e.target.value }))
                  }
                >
                  {courses.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </Select>
                <Input
                  label="Module Title"
                  placeholder="4. Observability & OpenTelemetry Tracing"
                  required
                  value={newModule.title}
                  onChange={(e) =>
                    setNewModule((p) => ({ ...p, title: e.target.value }))
                  }
                />
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="sm:col-span-2">
                    <Input
                      label="Summary"
                      required
                      value={newModule.summary}
                      onChange={(e) =>
                        setNewModule((p) => ({ ...p, summary: e.target.value }))
                      }
                    />
                  </div>
                  <Input
                    label="Minutes"
                    type="number"
                    min={1}
                    value={newModule.durationMinutes}
                    onChange={(e) =>
                      setNewModule((p) => ({
                        ...p,
                        durationMinutes: Number(e.target.value)
                      }))
                    }
                  />
                </div>
                <Textarea
                  label="Lesson Content (Markdown)"
                  rows={4}
                  required
                  value={newModule.contentMarkdown}
                  onChange={(e) =>
                    setNewModule((p) => ({ ...p, contentMarkdown: e.target.value }))
                  }
                />
                <Button type="submit" variant="secondary" className="w-full">
                  Add Module
                </Button>
              </form>
            </Card>

            <Card className="p-6">
              <div className="mb-4 flex items-center gap-2">
                <ClipboardCheck className="h-5 w-5 text-gs-success" />
                <h2 className="text-base font-bold">Author Auto-Graded Quiz</h2>
              </div>
              <form onSubmit={handleCreateQuiz} className="space-y-3">
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="sm:col-span-2">
                    <Select
                      label="Course"
                      value={newQuiz.courseId}
                      onChange={(e) =>
                        setNewQuiz((p) => ({ ...p, courseId: e.target.value }))
                      }
                    >
                      {courses.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.title}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <Input
                    label="Pass %"
                    type="number"
                    min={50}
                    max={100}
                    value={newQuiz.passingScore}
                    onChange={(e) =>
                      setNewQuiz((p) => ({
                        ...p,
                        passingScore: Number(e.target.value)
                      }))
                    }
                  />
                </div>
                <Input
                  label="Quiz Title"
                  required
                  value={newQuiz.title}
                  onChange={(e) =>
                    setNewQuiz((p) => ({ ...p, title: e.target.value }))
                  }
                />
                <Input
                  label="Question Prompt"
                  required
                  value={newQuiz.prompt}
                  onChange={(e) =>
                    setNewQuiz((p) => ({ ...p, prompt: e.target.value }))
                  }
                />
                <div className="grid gap-2 sm:grid-cols-2">
                  <Input
                    label="Option 0"
                    required
                    value={newQuiz.optA}
                    onChange={(e) =>
                      setNewQuiz((p) => ({ ...p, optA: e.target.value }))
                    }
                  />
                  <Input
                    label="Option 1"
                    required
                    value={newQuiz.optB}
                    onChange={(e) =>
                      setNewQuiz((p) => ({ ...p, optB: e.target.value }))
                    }
                  />
                  <Input
                    label="Option 2"
                    value={newQuiz.optC}
                    onChange={(e) =>
                      setNewQuiz((p) => ({ ...p, optC: e.target.value }))
                    }
                  />
                  <Input
                    label="Option 3"
                    value={newQuiz.optD}
                    onChange={(e) =>
                      setNewQuiz((p) => ({ ...p, optD: e.target.value }))
                    }
                  />
                </div>
                <div className="grid gap-3 sm:grid-cols-3">
                  <Select
                    label="Correct Option"
                    value={newQuiz.correctIndex}
                    onChange={(e) =>
                      setNewQuiz((p) => ({
                        ...p,
                        correctIndex: Number(e.target.value)
                      }))
                    }
                  >
                    <option value={0}>Option 0</option>
                    <option value={1}>Option 1</option>
                    <option value={2}>Option 2</option>
                    <option value={3}>Option 3</option>
                  </Select>
                  <div className="sm:col-span-2">
                    <Input
                      label="Answer Explanation"
                      required
                      value={newQuiz.explanation}
                      onChange={(e) =>
                        setNewQuiz((p) => ({ ...p, explanation: e.target.value }))
                      }
                    />
                  </div>
                </div>
                <Button type="submit" className="w-full">
                  Save Auto-Graded Quiz
                </Button>
              </form>
            </Card>

            {user.role === "admin" && (
              <Card className="p-6 space-y-5">
                <div className="flex items-center gap-2">
                  <Users className="h-5 w-5 text-gs-primary" />
                  <h2 className="text-base font-bold">
                    RBAC User Management &amp; Certificate Issuance
                  </h2>
                </div>
                <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                  {users.map((u) => (
                    <div
                      key={u.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-gs-border bg-gs-muted/40 p-2.5 text-xs"
                    >
                      <div>
                        <p className="font-semibold">{u.fullName}</p>
                        <p className="text-gs-subtle">{u.email}</p>
                      </div>
                      <select
                        value={u.role}
                        onChange={(e) =>
                          void handleRoleChange(u.id, e.target.value as Role)
                        }
                        className="rounded border border-gs-border bg-gs-surface px-2 py-1 text-xs"
                      >
                        <option value="admin">admin</option>
                        <option value="editor">editor</option>
                        <option value="viewer">viewer</option>
                      </select>
                    </div>
                  ))}
                </div>

                <form
                  onSubmit={handleManualIssueCert}
                  className="space-y-3 border-t border-gs-border pt-4"
                >
                  <p className="text-xs font-semibold uppercase tracking-wider text-gs-subtle">
                    Manual Certificate Issuance
                  </p>
                  <div className="grid gap-2 sm:grid-cols-3">
                    <Select
                      label="Learner"
                      value={manualCert.userId}
                      onChange={(e) =>
                        setManualCert((p) => ({ ...p, userId: e.target.value }))
                      }
                    >
                      {users.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.fullName}
                        </option>
                      ))}
                    </Select>
                    <Select
                      label="Course"
                      value={manualCert.courseId}
                      onChange={(e) =>
                        setManualCert((p) => ({ ...p, courseId: e.target.value }))
                      }
                    >
                      {courses.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.title}
                        </option>
                      ))}
                    </Select>
                    <Input
                      label="Score %"
                      type="number"
                      min={50}
                      max={100}
                      value={manualCert.scorePercent}
                      onChange={(e) =>
                        setManualCert((p) => ({
                          ...p,
                          scorePercent: Number(e.target.value)
                        }))
                      }
                    />
                  </div>
                  <Button type="submit" variant="secondary" className="w-full">
                    <Award className="h-4 w-4" /> Issue QR Certificate
                  </Button>
                </form>
              </Card>
            )}
          </div>
        )}

        {/* TAB 5: WEBHOOKS & AUDIT INSPECTOR */}
        {activeTab === "webhooks" && isPrivileged && (
          <div className="grid gap-6 lg:grid-cols-12">
            <Card className="p-6 space-y-5 lg:col-span-5">
              <div className="flex items-center justify-between">
                <div>
                  <Badge tone="primary">HMAC-SHA256 Signed</Badge>
                  <h2 className="mt-1 text-base font-bold">Webhook Endpoints</h2>
                </div>
                <Button type="button" size="sm" onClick={handleTestWebhookDispatch}>
                  <Send className="h-3.5 w-3.5" /> Test Dispatch
                </Button>
              </div>

              <div className="space-y-2">
                {webhookEndpoints.map((ep) => (
                  <div
                    key={ep.id}
                    className="rounded-lg border border-gs-border bg-gs-muted/40 p-3 text-xs space-y-1"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold">{ep.name}</span>
                      <Badge tone={ep.active ? "success" : "neutral"}>
                        {ep.active ? "Active" : "Paused"}
                      </Badge>
                    </div>
                    <p className="font-mono text-gs-subtle break-all">{ep.url}</p>
                    <p className="text-gs-subtle">
                      Secret: <span className="font-mono">{ep.secretMasked}</span> · Events:{" "}
                      {ep.events.join(", ")}
                    </p>
                  </div>
                ))}
              </div>

              {user.role === "admin" && (
                <form
                  onSubmit={handleCreateWebhook}
                  className="space-y-3 border-t border-gs-border pt-4"
                >
                  <p className="text-xs font-semibold uppercase tracking-wider text-gs-subtle">
                    Register Outbound Endpoint
                  </p>
                  <Input
                    label="Endpoint Name"
                    placeholder="Slack Credential Alerts"
                    required
                    value={newWebhook.name}
                    onChange={(e) =>
                      setNewWebhook((p) => ({ ...p, name: e.target.value }))
                    }
                  />
                  <Input
                    label="HTTPS URL"
                    type="url"
                    placeholder="https://hooks.example.com/lms"
                    required
                    value={newWebhook.url}
                    onChange={(e) =>
                      setNewWebhook((p) => ({ ...p, url: e.target.value }))
                    }
                  />
                  <Select
                    label="Event Trigger"
                    value={newWebhook.event}
                    onChange={(e) =>
                      setNewWebhook((p) => ({
                        ...p,
                        event: e.target.value as typeof newWebhook.event
                      }))
                    }
                  >
                    <option value="course.completed">course.completed</option>
                    <option value="certificate.issued">certificate.issued</option>
                    <option value="quiz.passed">quiz.passed</option>
                  </Select>
                  <Button type="submit" className="w-full">
                    Register Webhook
                  </Button>
                </form>
              )}
            </Card>

            <Card className="p-6 space-y-5 lg:col-span-7">
              <h2 className="text-base font-bold">
                HMAC Delivery Log &amp; Audit Trail
              </h2>
              <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                {webhookDeliveries.map((d) => (
                  <div
                    key={d.id}
                    className="rounded-lg border border-gs-border bg-gs-muted/40 p-3 text-xs space-y-1"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Badge tone={d.direction === "inbound" ? "accent" : "primary"}>
                          {d.direction.toUpperCase()}
                        </Badge>
                        <span className="font-semibold">{d.eventType}</span>
                      </div>
                      <Badge tone={d.verified && d.statusCode < 400 ? "success" : "danger"}>
                        HTTP {d.statusCode} · {d.verified ? "HMAC Verified" : "Rejected"}
                      </Badge>
                    </div>
                    <p className="font-mono text-[11px] text-gs-subtle truncate">
                      X-GS-Signature: {d.signature || "(missing)"}
                    </p>
                  </div>
                ))}
              </div>

              <div className="border-t border-gs-border pt-4 space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-gs-subtle">
                  Security &amp; Activity Audit Logs
                </h3>
                <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                  {auditLogs.map((log) => (
                    <div
                      key={log.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-gs-border bg-gs-surface px-3 py-2 text-xs"
                    >
                      <div>
                        <span className="font-mono font-semibold text-gs-primary">
                          {log.action}
                        </span>{" "}
                        <span className="text-gs-subtle">by {log.actorEmail}</span>
                      </div>
                      <span className="font-mono text-[11px] text-gs-subtle">
                        {log.resourceType}:{log.resourceId.slice(0, 14)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </Card>
          </div>
        )}
      </main>
    </div>
  );
}

export default App;
