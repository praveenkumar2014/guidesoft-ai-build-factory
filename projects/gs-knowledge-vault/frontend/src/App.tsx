import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  BookOpen,
  CheckCircle2,
  Clock,
  Code2,
  Eye,
  FileText,
  FolderPlus,
  HardDrive,
  History,
  KeyRound,
  LogOut,
  Menu,
  Paperclip,
  Plus,
  RefreshCw,
  Search,
  Send,
  Shield,
  SplitSquareHorizontal,
  Tag,
  Trash2,
  Users,
  Webhook,
  X
} from "lucide-react";
import {
  api,
  AuditLog,
  Collection,
  DocAttachment,
  DocStatus,
  DocumentItem,
  DocumentRevision,
  getStoredToken,
  Role,
  setStoredToken,
  User,
  Visibility,
  WebhookDelivery
} from "./lib/api";
import { MarkdownRenderer } from "./lib/markdown";
import {
  Badge,
  Button,
  Card,
  Input,
  Modal,
  RoleBadge,
  Select,
  StatusBadge,
  Textarea,
  ThemeToggle
} from "./components/ui";

type ActiveView = "studio" | "webhooks" | "access";
type EditorMode = "preview" | "split" | "edit";
type DocSubTab = "content" | "revisions" | "attachments";

async function sha256Hex(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export default function App() {
  const [dark, setDark] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const [booting, setBooting] = useState(true);
  const [authTab, setAuthTab] = useState<"login" | "register">("login");
  const [authEmail, setAuthEmail] = useState("");
  const [authName, setAuthName] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [activeView, setActiveView] = useState<ActiveView>("studio");
  const [toast, setToast] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // Knowledge Vault data
  const [collections, setCollections] = useState<Collection[]>([]);
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [allTags, setAllTags] = useState<string[]>([]);
  const [selectedCollectionId, setSelectedCollectionId] = useState<string>("");
  const [selectedTag, setSelectedTag] = useState<string>("");
  const [selectedStatus, setSelectedStatus] = useState<string>("");
  const [searchQuery, setSearchQuery] = useState<string>("");

  // Selected document + studio editor state
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [revisions, setRevisions] = useState<DocumentRevision[]>([]);
  const [attachments, setAttachments] = useState<DocAttachment[]>([]);
  const [editorMode, setEditorMode] = useState<EditorMode>("split");
  const [docSubTab, setDocSubTab] = useState<DocSubTab>("content");
  const [draftTitle, setDraftTitle] = useState("");
  const [draftSummary, setDraftSummary] = useState("");
  const [draftContent, setDraftContent] = useState("");
  const [draftTags, setDraftTags] = useState("");
  const [draftStatus, setDraftStatus] = useState<DocStatus>("draft");
  const [draftChangeNote, setDraftChangeNote] = useState("");
  const [savingDoc, setSavingDoc] = useState(false);
  const [inspectedRevision, setInspectedRevision] = useState<DocumentRevision | null>(null);

  // Modals
  const [showNewColModal, setShowNewColModal] = useState(false);
  const [newColTitle, setNewColTitle] = useState("");
  const [newColDesc, setNewColDesc] = useState("");
  const [newColVisibility, setNewColVisibility] = useState<Visibility>("internal");
  const [newColColor, setNewColColor] = useState("#0284c7");

  const [showNewDocModal, setShowNewDocModal] = useState(false);
  const [newDocColId, setNewDocColId] = useState("");
  const [newDocTitle, setNewDocTitle] = useState("");
  const [newDocSummary, setNewDocSummary] = useState("");
  const [newDocTags, setNewDocTags] = useState("architecture, guide");
  const [newDocStatus, setNewDocStatus] = useState<DocStatus>("draft");
  const [newDocContent, setNewDocContent] = useState("# New Document\n\nStart writing markdown here...");

  const [showAttachmentModal, setShowAttachmentModal] = useState(false);
  const [attFilename, setAttFilename] = useState("");
  const [attObjectKey, setAttObjectKey] = useState("");
  const [attContentType, setAttContentType] = useState("application/pdf");
  const [attSizeBytes, setAttSizeBytes] = useState("102400");

  // Webhooks, Audit & Users
  const [deliveries, setDeliveries] = useState<WebhookDelivery[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [usersList, setUsersList] = useState<User[]>([]);
  const [webhookTargetUrl, setWebhookTargetUrl] = useState("https://hooks.internal.local/docs-mirror");
  const [webhookEventType, setWebhookEventType] = useState<
    "doc.published" | "doc.updated" | "collection.synced"
  >("doc.published");
  const [webhookDocId, setWebhookDocId] = useState("");

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);

  const notify = useCallback((kind: "ok" | "err", text: string) => {
    setToast({ kind, text });
    window.setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 4000);
  }, []);

  const canEdit = user?.role === "admin" || user?.role === "editor";
  const isAdmin = user?.role === "admin";

  const selectedDoc = useMemo(
    () => documents.find((d) => d.id === selectedDocId) ?? null,
    [documents, selectedDocId]
  );

  const loadWorkspace = useCallback(async () => {
    const [colRes, docRes] = await Promise.all([
      api.listCollections(),
      api.listDocuments({
        q: searchQuery || undefined,
        tag: selectedTag || undefined,
        collectionId: selectedCollectionId || undefined,
        status: selectedStatus || undefined
      })
    ]);
    setCollections(colRes.collections);
    setDocuments(docRes.documents);
    setAllTags(docRes.allTags);
    if (!newDocColId && colRes.collections.length > 0) {
      setNewDocColId(colRes.collections[0].id);
    }
    if (!webhookDocId && docRes.documents.length > 0) {
      setWebhookDocId(docRes.documents[0].id);
    }
  }, [searchQuery, selectedTag, selectedCollectionId, selectedStatus, newDocColId, webhookDocId]);

  const loadDocumentDetails = useCallback(async (docId: string) => {
    try {
      const detail = await api.getDocument(docId);
      setRevisions(detail.revisions);
      setAttachments(detail.attachments);
      setDraftTitle(detail.document.title);
      setDraftSummary(detail.document.summary);
      setDraftContent(detail.document.contentMd);
      setDraftTags(detail.document.tags.join(", "));
      setDraftStatus(detail.document.status);
      setDraftChangeNote("");
      setInspectedRevision(null);
    } catch (err) {
      notify("err", (err as Error).message);
    }
  }, [notify]);

  const loadAdminAndWebhookData = useCallback(async () => {
    if (!user) return;
    if (user.role === "admin" || user.role === "editor") {
      try {
        const [delRes, audRes] = await Promise.all([
          api.listWebhookDeliveries(),
          api.listAuditLogs()
        ]);
        setDeliveries(delRes.deliveries);
        setAuditLogs(audRes.logs);
      } catch (err) {
        notify("err", (err as Error).message);
      }
    }
    if (user.role === "admin") {
      try {
        const usrRes = await api.listUsers();
        setUsersList(usrRes.users);
      } catch (err) {
        notify("err", (err as Error).message);
      }
    }
  }, [user, notify]);

  useEffect(() => {
    const token = getStoredToken();
    if (!token) {
      setBooting(false);
      return;
    }
    api
      .me()
      .then((res) => setUser(res.user))
      .catch(() => setStoredToken(null))
      .finally(() => setBooting(false));
  }, []);

  useEffect(() => {
    if (!user) return;
    loadWorkspace().catch((err) => notify("err", (err as Error).message));
  }, [user, loadWorkspace, notify]);

  useEffect(() => {
    if (user && documents.length > 0 && (!selectedDocId || !documents.some((d) => d.id === selectedDocId))) {
      setSelectedDocId(documents[0].id);
    } else if (documents.length === 0) {
      setSelectedDocId(null);
    }
  }, [user, documents, selectedDocId]);

  useEffect(() => {
    if (user && selectedDocId) {
      loadDocumentDetails(selectedDocId);
    }
  }, [user, selectedDocId, loadDocumentDetails]);

  useEffect(() => {
    if (user && (activeView === "webhooks" || activeView === "access")) {
      loadAdminAndWebhookData();
    }
  }, [user, activeView, loadAdminAndWebhookData]);

  async function handleAuthSubmit(e: React.FormEvent) {
    e.preventDefault();
    setAuthError(null);
    setAuthSubmitting(true);
    try {
      const res =
        authTab === "login"
          ? await api.login({ email: authEmail, password: authPassword })
          : await api.register({ email: authEmail, name: authName, password: authPassword });
      setStoredToken(res.token);
      setUser(res.user);
      setAuthPassword("");
    } catch (err) {
      setAuthError((err as Error).message);
    } finally {
      setAuthSubmitting(false);
    }
  }

  function handleLogout() {
    setStoredToken(null);
    setUser(null);
    setCollections([]);
    setDocuments([]);
    setSelectedDocId(null);
  }

  async function handleCreateCollection(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await api.createCollection({
        title: newColTitle,
        description: newColDesc,
        visibility: newColVisibility,
        color: newColColor
      });
      setShowNewColModal(false);
      setNewColTitle("");
      setNewColDesc("");
      setSelectedCollectionId(res.collection.id);
      await loadWorkspace();
      notify("ok", `Collection "${res.collection.title}" created`);
    } catch (err) {
      notify("err", (err as Error).message);
    }
  }

  async function handleDeleteCollection(id: string, title: string) {
    try {
      await api.deleteCollection(id);
      if (selectedCollectionId === id) setSelectedCollectionId("");
      await loadWorkspace();
      notify("ok", `Deleted collection "${title}"`);
    } catch (err) {
      notify("err", (err as Error).message);
    }
  }

  async function handleCreateDocument(e: React.FormEvent) {
    e.preventDefault();
    try {
      const tags = newDocTags
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const res = await api.createDocument({
        collectionId: newDocColId || collections[0]?.id,
        title: newDocTitle,
        summary: newDocSummary,
        contentMd: newDocContent,
        tags,
        status: newDocStatus,
        changeNote: "Created via Docs Studio"
      });
      setShowNewDocModal(false);
      setNewDocTitle("");
      setNewDocSummary("");
      await loadWorkspace();
      setSelectedDocId(res.document.id);
      notify("ok", `Created "${res.document.title}" (rev 1)`);
    } catch (err) {
      notify("err", (err as Error).message);
    }
  }

  async function handleSaveDocument() {
    if (!selectedDocId) return;
    setSavingDoc(true);
    try {
      const tags = draftTags
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const res = await api.updateDocument(selectedDocId, {
        title: draftTitle,
        summary: draftSummary,
        contentMd: draftContent,
        tags,
        status: draftStatus,
        changeNote: draftChangeNote.trim() || "Updated in Docs Studio"
      });
      await loadWorkspace();
      await loadDocumentDetails(selectedDocId);
      notify("ok", `Saved "${res.document.title}" — Revision ${res.document.revision}`);
    } catch (err) {
      notify("err", (err as Error).message);
    } finally {
      setSavingDoc(false);
    }
  }

  async function handleDeleteDocument(id: string) {
    try {
      await api.deleteDocument(id);
      setSelectedDocId(null);
      await loadWorkspace();
      notify("ok", "Document deleted");
    } catch (err) {
      notify("err", (err as Error).message);
    }
  }

  async function handleAddAttachment(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedDocId) return;
    try {
      const checksumSha256 = await sha256Hex(`${attObjectKey}:${attFilename}:${Date.now()}`);
      await api.addAttachment(selectedDocId, {
        objectKey: attObjectKey.trim() || `docs/${selectedDocId}/${attFilename.trim()}`,
        filename: attFilename.trim(),
        contentType: attContentType.trim(),
        sizeBytes: Number(attSizeBytes) || 1024,
        checksumSha256
      });
      setShowAttachmentModal(false);
      setAttFilename("");
      setAttObjectKey("");
      await loadDocumentDetails(selectedDocId);
      await loadWorkspace();
      notify("ok", "MinIO object attachment metadata registered");
    } catch (err) {
      notify("err", (err as Error).message);
    }
  }

  async function handleDeleteAttachment(attId: string) {
    if (!selectedDocId) return;
    try {
      await api.deleteAttachment(selectedDocId, attId);
      await loadDocumentDetails(selectedDocId);
      await loadWorkspace();
      notify("ok", "Attachment metadata removed");
    } catch (err) {
      notify("err", (err as Error).message);
    }
  }

  async function handleDispatchWebhook(e: React.FormEvent) {
    e.preventDefault();
    if (!webhookDocId) return;
    try {
      const res = await api.dispatchOutboundWebhook({
        targetUrl: webhookTargetUrl,
        eventType: webhookEventType,
        documentId: webhookDocId
      });
      await loadAdminAndWebhookData();
      notify("ok", `Signed outbound webhook (${res.delivery.eventType}) queued`);
    } catch (err) {
      notify("err", (err as Error).message);
    }
  }

  async function handleRoleChange(userId: string, role: Role) {
    try {
      await api.updateUserRole(userId, role);
      await loadAdminAndWebhookData();
      notify("ok", `Updated role to ${role}`);
    } catch (err) {
      notify("err", (err as Error).message);
    }
  }

  if (booting) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-gs-bg text-gs-subtle">
        Loading GS Knowledge Vault...
      </div>
    );
  }

  if (!user) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-gs-bg px-4 py-10">
        <div className="absolute top-4 right-4">
          <ThemeToggle dark={dark} onToggle={() => setDark((d) => !d)} />
        </div>
        <Card className="w-full max-w-md p-6">
          <div className="mb-6 flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-gs-primary/15 text-gs-primary">
              <BookOpen className="h-6 w-6" />
            </div>
            <div>
              <h1 className="text-lg font-bold tracking-tight text-gs-text">
                GS Knowledge Vault
              </h1>
              <p className="text-xs text-gs-subtle">
                Docs Studio · Encore.ts · PostgreSQL · MinIO
              </p>
            </div>
          </div>

          <div className="mb-5 grid grid-cols-2 rounded-lg border border-gs-border bg-gs-muted p-1">
            <button
              type="button"
              onClick={() => {
                setAuthTab("login");
                setAuthError(null);
              }}
              className={`rounded-md py-1.5 text-xs font-semibold transition ${
                authTab === "login"
                  ? "bg-gs-surface text-gs-text shadow-sm"
                  : "text-gs-subtle hover:text-gs-text"
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setAuthTab("register");
                setAuthError(null);
              }}
              className={`rounded-md py-1.5 text-xs font-semibold transition ${
                authTab === "register"
                  ? "bg-gs-surface text-gs-text shadow-sm"
                  : "text-gs-subtle hover:text-gs-text"
              }`}
            >
              Create Account
            </button>
          </div>

          {authError && (
            <div className="mb-4 rounded-lg border border-gs-danger/40 bg-gs-danger/10 px-3 py-2 text-xs text-gs-danger">
              {authError}
            </div>
          )}

          <form onSubmit={handleAuthSubmit} className="space-y-3.5">
            {authTab === "register" && (
              <div>
                <label className="mb-1 block text-xs font-medium text-gs-subtle">Full Name</label>
                <Input
                  required
                  placeholder="Ada Lovelace"
                  value={authName}
                  onChange={(e) => setAuthName(e.target.value)}
                />
              </div>
            )}
            <div>
              <label className="mb-1 block text-xs font-medium text-gs-subtle">Work Email</label>
              <Input
                type="email"
                required
                placeholder="engineer@guidesoft.local"
                value={authEmail}
                onChange={(e) => setAuthEmail(e.target.value)}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-gs-subtle">Password</label>
              <Input
                type="password"
                required
                minLength={8}
                placeholder="Minimum 8 characters"
                value={authPassword}
                onChange={(e) => setAuthPassword(e.target.value)}
              />
            </div>
            <Button type="submit" className="w-full" disabled={authSubmitting}>
              <KeyRound className="h-4 w-4" />
              {authSubmitting
                ? "Authenticating..."
                : authTab === "login"
                  ? "Sign In to Vault"
                  : "Bootstrap / Register Account"}
            </Button>
          </form>

          <p className="mt-4 rounded-lg border border-gs-border bg-gs-muted/60 p-3 text-[11px] leading-relaxed text-gs-subtle">
            RBAC Security: First registered user on a fresh vault is bootstrapped as{" "}
            <strong className="text-gs-text">Admin</strong>; subsequent accounts default to{" "}
            <strong className="text-gs-text">Viewer</strong> until promoted.
          </p>
        </Card>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-gs-bg text-gs-text">
      {/* Toast Notification */}
      {toast && (
        <div
          className={`fixed right-4 bottom-4 z-50 flex items-center gap-2 rounded-xl border px-4 py-2.5 text-xs font-medium shadow-lg ${
            toast.kind === "ok"
              ? "border-gs-success/40 bg-gs-surface text-gs-success"
              : "border-gs-danger/40 bg-gs-surface text-gs-danger"
          }`}
        >
          <CheckCircle2 className="h-4 w-4" />
          <span>{toast.text}</span>
        </div>
      )}

      {/* Top Navigation */}
      <header className="sticky top-0 z-30 border-b border-gs-border bg-gs-surface/90 backdrop-blur-md">
        <div className="flex h-14 items-center justify-between gap-3 px-4">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              className="rounded-lg border border-gs-border p-1.5 text-gs-subtle hover:text-gs-text lg:hidden"
              aria-label="Toggle sidebar"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gs-primary/15 text-gs-primary">
              <BookOpen className="h-4 w-4" />
            </div>
            <div className="hidden sm:block">
              <div className="text-sm font-bold leading-none text-gs-text">
                GS Knowledge Vault
              </div>
              <div className="mt-0.5 text-[11px] text-gs-subtle">Docs Studio &amp; Sync</div>
            </div>
          </div>

          {/* Global Full-Text Search */}
          <div className="relative max-w-md flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-gs-subtle" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Full-text search docs, markdown, tags..."
              className="w-full rounded-lg border border-gs-border bg-gs-bg py-1.5 pr-3 pl-9 text-xs text-gs-text placeholder:text-gs-subtle focus:border-gs-primary focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-2">
            <div className="hidden items-center gap-2 rounded-lg border border-gs-border bg-gs-muted/60 px-2.5 py-1 md:flex">
              <span className="text-xs font-medium text-gs-text">{user.name}</span>
              <RoleBadge role={user.role} />
            </div>
            <ThemeToggle dark={dark} onToggle={() => setDark((d) => !d)} />
            <Button variant="ghost" size="sm" onClick={handleLogout} title="Sign Out">
              <LogOut className="h-4 w-4" />
              <span className="hidden sm:inline">Sign Out</span>
            </Button>
          </div>
        </div>
      </header>

      {/* Main Responsive Shell */}
      <div className="flex flex-1 overflow-hidden">
        {/* Sidebar */}
        <aside
          className={`${
            mobileMenuOpen ? "fixed inset-y-14 left-0 z-40 block" : "hidden"
          } w-72 shrink-0 overflow-y-auto border-r border-gs-border bg-gs-surface p-4 lg:static lg:block`}
        >
          <div className="mb-4 flex items-center justify-between lg:hidden">
            <span className="text-xs font-semibold uppercase tracking-wider text-gs-subtle">
              Navigation
            </span>
            <button type="button" onClick={() => setMobileMenuOpen(false)}>
              <X className="h-4 w-4 text-gs-subtle" />
            </button>
          </div>

          {/* Primary Views */}
          <div className="mb-5 space-y-1">
            <button
              type="button"
              onClick={() => {
                setActiveView("studio");
                setMobileMenuOpen(false);
              }}
              className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium transition ${
                activeView === "studio"
                  ? "bg-gs-primary/15 text-gs-primary"
                  : "text-gs-subtle hover:bg-gs-muted hover:text-gs-text"
              }`}
            >
              <FileText className="h-4 w-4" />
              Documents Studio
            </button>
            {canEdit && (
              <button
                type="button"
                onClick={() => {
                  setActiveView("webhooks");
                  setMobileMenuOpen(false);
                }}
                className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium transition ${
                  activeView === "webhooks"
                    ? "bg-gs-primary/15 text-gs-primary"
                    : "text-gs-subtle hover:bg-gs-muted hover:text-gs-text"
                }`}
              >
                <Webhook className="h-4 w-4" />
                Webhooks &amp; Audit
              </button>
            )}
            {isAdmin && (
              <button
                type="button"
                onClick={() => {
                  setActiveView("access");
                  setMobileMenuOpen(false);
                }}
                className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium transition ${
                  activeView === "access"
                    ? "bg-gs-primary/15 text-gs-primary"
                    : "text-gs-subtle hover:bg-gs-muted hover:text-gs-text"
                }`}
              >
                <Users className="h-4 w-4" />
                Access Control
              </button>
            )}
          </div>

          {/* Collections */}
          <div className="mb-5">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-gs-subtle">
                Collections
              </span>
              {canEdit && (
                <button
                  type="button"
                  onClick={() => setShowNewColModal(true)}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-gs-primary hover:underline"
                >
                  <FolderPlus className="h-3.5 w-3.5" />
                  New
                </button>
              )}
            </div>
            <div className="space-y-1">
              <button
                type="button"
                onClick={() => setSelectedCollectionId("")}
                className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs transition ${
                  selectedCollectionId === ""
                    ? "bg-gs-muted font-semibold text-gs-text"
                    : "text-gs-subtle hover:bg-gs-muted/50"
                }`}
              >
                <span>All Collections</span>
                <span className="text-[11px]">{documents.length}</span>
              </button>
              {collections.map((col) => (
                <div
                  key={col.id}
                  className={`group flex items-center justify-between rounded-lg px-2.5 py-1.5 text-xs transition ${
                    selectedCollectionId === col.id
                      ? "bg-gs-muted font-semibold text-gs-text"
                      : "text-gs-subtle hover:bg-gs-muted/50"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedCollectionId(col.id);
                      setActiveView("studio");
                    }}
                    className="flex flex-1 items-center gap-2 truncate text-left"
                  >
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: col.color }}
                    />
                    <span className="truncate">{col.title}</span>
                  </button>
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11px] text-gs-subtle">{col.documentCount}</span>
                    {isAdmin && (
                      <button
                        type="button"
                        onClick={() => handleDeleteCollection(col.id, col.title)}
                        className="hidden text-gs-danger hover:opacity-80 group-hover:inline-flex"
                        title="Delete collection (Admin)"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Status Filter */}
          <div className="mb-5">
            <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-gs-subtle">
              Workflow Status
            </label>
            <Select
              value={selectedStatus}
              onChange={(e) => setSelectedStatus(e.target.value)}
              className="py-1.5 text-xs"
            >
              <option value="">All statuses</option>
              <option value="published">Published</option>
              <option value="review">In Review</option>
              <option value="draft">Draft</option>
              <option value="archived">Archived</option>
            </Select>
          </div>

          {/* Tags Filter */}
          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-gs-subtle">
                Tags
              </span>
              {selectedTag && (
                <button
                  type="button"
                  onClick={() => setSelectedTag("")}
                  className="text-[11px] text-gs-primary hover:underline"
                >
                  Clear
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {allTags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => setSelectedTag(selectedTag === tag ? "" : tag)}
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition ${
                    selectedTag === tag
                      ? "border-gs-primary bg-gs-primary/20 text-gs-primary"
                      : "border-gs-border bg-gs-bg text-gs-subtle hover:border-gs-primary/40"
                  }`}
                >
                  <Tag className="h-2.5 w-2.5" />
                  {tag}
                </button>
              ))}
            </div>
          </div>
        </aside>

        {/* Main Content Area */}
        <main className="flex-1 overflow-y-auto p-4 lg:p-6">
          {activeView === "studio" && (
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
              {/* Document List Column */}
              <div className="space-y-3 xl:col-span-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="text-sm font-semibold text-gs-text">
                      Documents ({documents.length})
                    </h2>
                    <p className="text-xs text-gs-subtle">
                      Select a document to view, edit, or inspect revisions
                    </p>
                  </div>
                  {canEdit && (
                    <Button size="sm" onClick={() => setShowNewDocModal(true)}>
                      <Plus className="h-3.5 w-3.5" />
                      New Doc
                    </Button>
                  )}
                </div>

                {documents.length === 0 ? (
                  <Card className="p-6 text-center text-xs text-gs-subtle">
                    No matching documents found. Adjust filters or create a new document.
                  </Card>
                ) : (
                  <div className="space-y-2.5">
                    {documents.map((doc) => {
                      const active = doc.id === selectedDocId;
                      return (
                        <button
                          key={doc.id}
                          type="button"
                          onClick={() => setSelectedDocId(doc.id)}
                          className={`w-full rounded-xl border p-3.5 text-left transition ${
                            active
                              ? "border-gs-primary bg-gs-primary/5 shadow-sm"
                              : "border-gs-border bg-gs-surface hover:border-gs-primary/40"
                          }`}
                        >
                          <div className="mb-1.5 flex items-start justify-between gap-2">
                            <h3 className="text-sm font-semibold text-gs-text">{doc.title}</h3>
                            <StatusBadge status={doc.status} />
                          </div>
                          {doc.summary && (
                            <p className="mb-2 line-clamp-2 text-xs text-gs-subtle">{doc.summary}</p>
                          )}
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-gs-subtle">
                            <span className="truncate font-medium text-gs-primary">
                              {doc.collectionTitle}
                            </span>
                            <div className="flex items-center gap-2">
                              <span className="inline-flex items-center gap-1 rounded bg-gs-muted px-1.5 py-0.5 font-mono">
                                rev {doc.revision}
                              </span>
                              <span className="inline-flex items-center gap-1">
                                <Paperclip className="h-3 w-3" />
                                {doc.attachmentCount}
                              </span>
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Active Document Studio */}
              <div className="xl:col-span-8">
                {!selectedDoc ? (
                  <Card className="flex h-80 flex-col items-center justify-center p-8 text-center">
                    <FileText className="mb-3 h-10 w-10 text-gs-subtle/50" />
                    <h3 className="text-sm font-semibold text-gs-text">No Document Selected</h3>
                    <p className="mt-1 text-xs text-gs-subtle">
                      Pick a markdown document from the list or create a new one.
                    </p>
                  </Card>
                ) : (
                  <Card className="overflow-hidden">
                    {/* Studio Header */}
                    <div className="border-b border-gs-border bg-gs-muted/40 p-4">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-2">
                          <Badge tone="primary">rev {selectedDoc.revision}</Badge>
                          <StatusBadge status={selectedDoc.status} />
                          <span className="font-mono text-xs text-gs-subtle">
                            /{selectedDoc.slug}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <div className="inline-flex rounded-lg border border-gs-border bg-gs-bg p-0.5">
                            <button
                              type="button"
                              onClick={() => setEditorMode("preview")}
                              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs ${
                                editorMode === "preview"
                                  ? "bg-gs-surface text-gs-text shadow-sm"
                                  : "text-gs-subtle"
                              }`}
                            >
                              <Eye className="h-3 w-3" /> Preview
                            </button>
                            {canEdit && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => setEditorMode("split")}
                                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs ${
                                    editorMode === "split"
                                      ? "bg-gs-surface text-gs-text shadow-sm"
                                      : "text-gs-subtle"
                                  }`}
                                >
                                  <SplitSquareHorizontal className="h-3 w-3" /> Split
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditorMode("edit")}
                                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs ${
                                    editorMode === "edit"
                                      ? "bg-gs-surface text-gs-text shadow-sm"
                                      : "text-gs-subtle"
                                  }`}
                                >
                                  <Code2 className="h-3 w-3" /> Markdown
                                </button>
                              </>
                            )}
                          </div>
                          {canEdit && (
                            <Button
                              variant="danger"
                              size="sm"
                              onClick={() => handleDeleteDocument(selectedDoc.id)}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </div>
                      </div>

                      {/* Sub-tabs */}
                      <div className="mt-3 flex gap-4 border-t border-gs-border/60 pt-3 text-xs font-medium">
                        <button
                          type="button"
                          onClick={() => setDocSubTab("content")}
                          className={`pb-1 transition ${
                            docSubTab === "content"
                              ? "border-b-2 border-gs-primary text-gs-primary"
                              : "text-gs-subtle hover:text-gs-text"
                          }`}
                        >
                          Document Studio
                        </button>
                        <button
                          type="button"
                          onClick={() => setDocSubTab("revisions")}
                          className={`inline-flex items-center gap-1.5 pb-1 transition ${
                            docSubTab === "revisions"
                              ? "border-b-2 border-gs-primary text-gs-primary"
                              : "text-gs-subtle hover:text-gs-text"
                          }`}
                        >
                          <History className="h-3.5 w-3.5" />
                          Revisions ({revisions.length})
                        </button>
                        <button
                          type="button"
                          onClick={() => setDocSubTab("attachments")}
                          className={`inline-flex items-center gap-1.5 pb-1 transition ${
                            docSubTab === "attachments"
                              ? "border-b-2 border-gs-primary text-gs-primary"
                              : "text-gs-subtle hover:text-gs-text"
                          }`}
                        >
                          <HardDrive className="h-3.5 w-3.5" />
                          MinIO Attachments ({attachments.length})
                        </button>
                      </div>
                    </div>

                    {/* Studio Body */}
                    {docSubTab === "content" && (
                      <div className="p-4 space-y-4">
                        {canEdit && editorMode !== "preview" && (
                          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                            <div className="md:col-span-2">
                              <label className="mb-1 block text-[11px] font-medium text-gs-subtle">
                                Title
                              </label>
                              <Input
                                value={draftTitle}
                                onChange={(e) => setDraftTitle(e.target.value)}
                              />
                            </div>
                            <div>
                              <label className="mb-1 block text-[11px] font-medium text-gs-subtle">
                                Status
                              </label>
                              <Select
                                value={draftStatus}
                                onChange={(e) => setDraftStatus(e.target.value as DocStatus)}
                              >
                                <option value="draft">Draft</option>
                                <option value="review">Review</option>
                                <option value="published">Published</option>
                                <option value="archived">Archived</option>
                              </Select>
                            </div>
                            <div className="md:col-span-2">
                              <label className="mb-1 block text-[11px] font-medium text-gs-subtle">
                                Summary
                              </label>
                              <Input
                                value={draftSummary}
                                onChange={(e) => setDraftSummary(e.target.value)}
                              />
                            </div>
                            <div>
                              <label className="mb-1 block text-[11px] font-medium text-gs-subtle">
                                Tags (comma-separated)
                              </label>
                              <Input
                                value={draftTags}
                                onChange={(e) => setDraftTags(e.target.value)}
                              />
                            </div>
                          </div>
                        )}

                        <div
                          className={`grid gap-4 ${
                            editorMode === "split" && canEdit ? "grid-cols-1 lg:grid-cols-2" : "grid-cols-1"
                          }`}
                        >
                          {canEdit && editorMode !== "preview" && (
                            <div>
                              <label className="mb-1 block text-[11px] font-medium text-gs-subtle">
                                Markdown Source
                              </label>
                              <Textarea
                                rows={16}
                                value={draftContent}
                                onChange={(e) => setDraftContent(e.target.value)}
                                className="font-mono text-xs leading-relaxed"
                              />
                            </div>
                          )}
                          {(editorMode === "preview" || editorMode === "split" || !canEdit) && (
                            <div className="rounded-xl border border-gs-border bg-gs-bg/60 p-4">
                              <div className="mb-3 flex items-center justify-between border-b border-gs-border pb-2">
                                <span className="text-[11px] font-semibold uppercase tracking-wider text-gs-subtle">
                                  Rendered Markdown
                                </span>
                                <div className="flex flex-wrap gap-1">
                                  {selectedDoc.tags.map((t) => (
                                    <Badge key={t}>{t}</Badge>
                                  ))}
                                </div>
                              </div>
                              <MarkdownRenderer content={canEdit ? draftContent : selectedDoc.contentMd} />
                            </div>
                          )}
                        </div>

                        {canEdit && (
                          <div className="flex flex-col gap-2 border-t border-gs-border pt-3 sm:flex-row sm:items-center">
                            <Input
                              placeholder="Revision change note (e.g. Updated MinIO bucket policy)"
                              value={draftChangeNote}
                              onChange={(e) => setDraftChangeNote(e.target.value)}
                              className="flex-1"
                            />
                            <Button onClick={handleSaveDocument} disabled={savingDoc}>
                              <RefreshCw className={`h-4 w-4 ${savingDoc ? "animate-spin" : ""}`} />
                              {savingDoc ? "Saving..." : `Save Revision #${selectedDoc.revision + 1}`}
                            </Button>
                          </div>
                        )}
                      </div>
                    )}

                    {docSubTab === "revisions" && (
                      <div className="p-4 space-y-4">
                        <div className="space-y-2">
                          {revisions.map((rev) => (
                            <div
                              key={rev.id}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-gs-border bg-gs-bg p-3 text-xs"
                            >
                              <div>
                                <div className="flex items-center gap-2">
                                  <Badge tone="primary">rev {rev.revision}</Badge>
                                  <span className="font-semibold text-gs-text">{rev.title}</span>
                                </div>
                                <p className="mt-1 text-gs-subtle">
                                  {rev.changeNote || "No change note"} ·{" "}
                                  <span className="font-mono">
                                    {new Date(rev.createdAt).toLocaleString()}
                                  </span>
                                </p>
                              </div>
                              <div className="flex items-center gap-2">
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  onClick={() => setInspectedRevision(rev)}
                                >
                                  Inspect Snapshot
                                </Button>
                                {canEdit && (
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => {
                                      setDraftTitle(rev.title);
                                      setDraftContent(rev.contentMd);
                                      setDraftChangeNote(`Restored from rev ${rev.revision}`);
                                      setDocSubTab("content");
                                      notify("ok", `Loaded rev ${rev.revision} into studio editor`);
                                    }}
                                  >
                                    Load in Editor
                                  </Button>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>

                        {inspectedRevision && (
                          <div className="rounded-xl border border-gs-primary/40 bg-gs-bg p-4">
                            <div className="mb-2 flex items-center justify-between">
                              <span className="text-xs font-semibold text-gs-primary">
                                Snapshot Preview — Revision {inspectedRevision.revision}
                              </span>
                              <button
                                type="button"
                                onClick={() => setInspectedRevision(null)}
                                className="text-xs text-gs-subtle hover:text-gs-text"
                              >
                                Close
                              </button>
                            </div>
                            <MarkdownRenderer content={inspectedRevision.contentMd} />
                          </div>
                        )}
                      </div>
                    )}

                    {docSubTab === "attachments" && (
                      <div className="p-4 space-y-4">
                        <div className="flex items-center justify-between">
                          <div className="text-xs text-gs-subtle">
                            Isolated MinIO object metadata bound to{" "}
                            <code className="font-mono text-gs-primary">gs-knowledge-vault-assets</code>
                          </div>
                          {canEdit && (
                            <Button size="sm" onClick={() => setShowAttachmentModal(true)}>
                              <Plus className="h-3.5 w-3.5" />
                              Register MinIO Object
                            </Button>
                          )}
                        </div>

                        {attachments.length === 0 ? (
                          <div className="rounded-lg border border-dashed border-gs-border p-6 text-center text-xs text-gs-subtle">
                            No MinIO object attachments linked to this document yet.
                          </div>
                        ) : (
                          <div className="space-y-2">
                            {attachments.map((att) => (
                              <div
                                key={att.id}
                                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-gs-border bg-gs-bg p-3 text-xs"
                              >
                                <div className="space-y-1">
                                  <div className="flex items-center gap-2 font-semibold text-gs-text">
                                    <Paperclip className="h-3.5 w-3.5 text-gs-primary" />
                                    <span>{att.filename}</span>
                                    <Badge>{att.contentType}</Badge>
                                  </div>
                                  <div className="font-mono text-[11px] text-gs-subtle">
                                    s3://{att.bucket}/{att.objectKey} · {(att.sizeBytes / 1024).toFixed(1)} KB
                                  </div>
                                  <div className="font-mono text-[10px] text-gs-subtle">
                                    sha256: {att.checksumSha256.slice(0, 24)}...
                                  </div>
                                </div>
                                {canEdit && (
                                  <Button
                                    variant="danger"
                                    size="sm"
                                    onClick={() => handleDeleteAttachment(att.id)}
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </Button>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </Card>
                )}
              </div>
            </div>
          )}

          {activeView === "webhooks" && canEdit && (
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
              <Card className="p-5 lg:col-span-5">
                <div className="mb-4 flex items-center gap-2">
                  <Webhook className="h-5 w-5 text-gs-primary" />
                  <div>
                    <h2 className="text-sm font-semibold text-gs-text">
                      HMAC-SHA256 Doc-Sync Studio
                    </h2>
                    <p className="text-xs text-gs-subtle">
                      Sign &amp; dispatch outbound doc-sync envelopes or inspect inbound webhook calls
                    </p>
                  </div>
                </div>

                <form onSubmit={handleDispatchWebhook} className="space-y-3">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-gs-subtle">
                      Target Webhook URL
                    </label>
                    <Input
                      required
                      type="url"
                      value={webhookTargetUrl}
                      onChange={(e) => setWebhookTargetUrl(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-gs-subtle">
                      Event Type
                    </label>
                    <Select
                      value={webhookEventType}
                      onChange={(e) =>
                        setWebhookEventType(
                          e.target.value as "doc.published" | "doc.updated" | "collection.synced"
                        )
                      }
                    >
                      <option value="doc.published">doc.published</option>
                      <option value="doc.updated">doc.updated</option>
                      <option value="collection.synced">collection.synced</option>
                    </Select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-gs-subtle">
                      Source Document
                    </label>
                    <Select
                      value={webhookDocId}
                      onChange={(e) => setWebhookDocId(e.target.value)}
                    >
                      {documents.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.title} (rev {d.revision})
                        </option>
                      ))}
                    </Select>
                  </div>
                  <Button type="submit" className="w-full">
                    <Send className="h-4 w-4" />
                    Sign &amp; Dispatch Envelope
                  </Button>
                </form>

                <div className="mt-5 rounded-xl border border-gs-border bg-gs-bg p-3.5 text-xs">
                  <div className="mb-1.5 font-semibold text-gs-text">
                    Inbound Endpoint Contract
                  </div>
                  <code className="block font-mono text-[11px] text-gs-primary">
                    POST /api/webhooks/doc-sync
                  </code>
                  <p className="mt-1.5 text-[11px] text-gs-subtle">
                    Requires <code>X-GS-Timestamp</code> (±300s) and{" "}
                    <code>X-GS-Signature: sha256=&lt;hmac&gt;</code> over{" "}
                    <code>timestamp + &quot;.&quot; + rawBody</code>.
                  </p>
                </div>
              </Card>

              <div className="space-y-5 lg:col-span-7">
                <Card className="p-5">
                  <div className="mb-3 flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-gs-text">
                      Webhook Deliveries ({deliveries.length})
                    </h3>
                    <Button variant="secondary" size="sm" onClick={loadAdminAndWebhookData}>
                      <RefreshCw className="h-3.5 w-3.5" /> Refresh
                    </Button>
                  </div>
                  <div className="space-y-2 max-h-72 overflow-y-auto">
                    {deliveries.length === 0 ? (
                      <p className="text-xs text-gs-subtle">No webhook deliveries recorded yet.</p>
                    ) : (
                      deliveries.map((del) => (
                        <div
                          key={del.id}
                          className="rounded-lg border border-gs-border bg-gs-bg p-3 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <Badge tone={del.direction === "inbound" ? "accent" : "primary"}>
                                {del.direction}
                              </Badge>
                              <span className="font-mono font-semibold text-gs-text">
                                {del.eventType}
                              </span>
                            </div>
                            <Badge
                              tone={
                                del.status === "accepted" || del.status === "delivered"
                                  ? "success"
                                  : "danger"
                              }
                            >
                              HTTP {del.statusCode} · {del.status}
                            </Badge>
                          </div>
                          <p className="mt-1 text-gs-subtle">{del.responseNote}</p>
                          {del.signature && (
                            <div className="mt-1 truncate font-mono text-[10px] text-gs-subtle">
                              sig: {del.signature}
                            </div>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </Card>

                <Card className="p-5">
                  <div className="mb-3 flex items-center gap-2">
                    <Activity className="h-4 w-4 text-gs-accent" />
                    <h3 className="text-sm font-semibold text-gs-text">
                      Security &amp; Document Audit Log
                    </h3>
                  </div>
                  <div className="space-y-2 max-h-64 overflow-y-auto">
                    {auditLogs.map((log) => (
                      <div
                        key={log.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-gs-border bg-gs-bg px-3 py-2 text-xs"
                      >
                        <div>
                          <span className="font-mono font-semibold text-gs-primary">
                            {log.action}
                          </span>{" "}
                          <span className="text-gs-subtle">by {log.actorEmail}</span>
                          {log.details && (
                            <div className="text-[11px] text-gs-subtle">{log.details}</div>
                          )}
                        </div>
                        <span className="inline-flex items-center gap-1 font-mono text-[10px] text-gs-subtle">
                          <Clock className="h-3 w-3" />
                          {new Date(log.createdAt).toLocaleTimeString()}
                        </span>
                      </div>
                    ))}
                  </div>
                </Card>
              </div>
            </div>
          )}

          {activeView === "access" && isAdmin && (
            <Card className="p-5">
              <div className="mb-4 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Shield className="h-5 w-5 text-gs-accent" />
                  <div>
                    <h2 className="text-sm font-semibold text-gs-text">
                      RBAC Access Control Matrix
                    </h2>
                    <p className="text-xs text-gs-subtle">
                      Manage Admin, Editor, and Viewer permissions across the Knowledge Vault
                    </p>
                  </div>
                </div>
                <Button variant="secondary" size="sm" onClick={loadAdminAndWebhookData}>
                  <RefreshCw className="h-3.5 w-3.5" /> Refresh
                </Button>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-gs-border text-gs-subtle">
                      <th className="py-2 pr-4 font-semibold">Member</th>
                      <th className="py-2 pr-4 font-semibold">Email</th>
                      <th className="py-2 pr-4 font-semibold">Current Role</th>
                      <th className="py-2 font-semibold">Assign Role</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gs-border">
                    {usersList.map((u) => (
                      <tr key={u.id}>
                        <td className="py-2.5 pr-4 font-medium text-gs-text">{u.name}</td>
                        <td className="py-2.5 pr-4 font-mono text-gs-subtle">{u.email}</td>
                        <td className="py-2.5 pr-4">
                          <RoleBadge role={u.role} />
                        </td>
                        <td className="py-2.5">
                          <Select
                            value={u.role}
                            onChange={(e) => handleRoleChange(u.id, e.target.value as Role)}
                            className="max-w-[140px] py-1 text-xs"
                          >
                            <option value="admin">admin</option>
                            <option value="editor">editor</option>
                            <option value="viewer">viewer</option>
                          </Select>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </main>
      </div>

      {/* Modal: New Collection */}
      <Modal
        open={showNewColModal}
        title="Create Knowledge Collection"
        onClose={() => setShowNewColModal(false)}
      >
        <form onSubmit={handleCreateCollection} className="space-y-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-gs-subtle">Title</label>
            <Input
              required
              placeholder="e.g. Kubernetes Platform Playbooks"
              value={newColTitle}
              onChange={(e) => setNewColTitle(e.target.value)}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-gs-subtle">Description</label>
            <Textarea
              rows={2}
              placeholder="Scope and purpose of this knowledge collection..."
              value={newColDesc}
              onChange={(e) => setNewColDesc(e.target.value)}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-gs-subtle">Visibility</label>
              <Select
                value={newColVisibility}
                onChange={(e) => setNewColVisibility(e.target.value as Visibility)}
              >
                <option value="internal">Internal</option>
                <option value="private">Private</option>
                <option value="public">Public</option>
              </Select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-gs-subtle">Accent Color</label>
              <Input
                type="color"
                value={newColColor}
                onChange={(e) => setNewColColor(e.target.value)}
                className="h-9 p-1"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" type="button" onClick={() => setShowNewColModal(false)}>
              Cancel
            </Button>
            <Button type="submit">Create Collection</Button>
          </div>
        </form>
      </Modal>

      {/* Modal: New Document */}
      <Modal
        open={showNewDocModal}
        title="Create Markdown Document"
        onClose={() => setShowNewDocModal(false)}
      >
        <form onSubmit={handleCreateDocument} className="space-y-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-gs-subtle">Collection</label>
            <Select value={newDocColId} onChange={(e) => setNewDocColId(e.target.value)}>
              {collections.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-gs-subtle">Document Title</label>
            <Input
              required
              placeholder="e.g. Zero-Downtime Postgres Migration Guide"
              value={newDocTitle}
              onChange={(e) => setNewDocTitle(e.target.value)}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-gs-subtle">Summary</label>
            <Input
              placeholder="Short summary for search results"
              value={newDocSummary}
              onChange={(e) => setNewDocSummary(e.target.value)}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-gs-subtle">
                Tags (comma-separated)
              </label>
              <Input value={newDocTags} onChange={(e) => setNewDocTags(e.target.value)} />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-gs-subtle">Status</label>
              <Select
                value={newDocStatus}
                onChange={(e) => setNewDocStatus(e.target.value as DocStatus)}
              >
                <option value="draft">Draft</option>
                <option value="review">Review</option>
                <option value="published">Published</option>
              </Select>
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-gs-subtle">
              Initial Markdown
            </label>
            <Textarea
              rows={5}
              required
              value={newDocContent}
              onChange={(e) => setNewDocContent(e.target.value)}
              className="font-mono text-xs"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" type="button" onClick={() => setShowNewDocModal(false)}>
              Cancel
            </Button>
            <Button type="submit">Create Document</Button>
          </div>
        </form>
      </Modal>

      {/* Modal: Register MinIO Attachment */}
      <Modal
        open={showAttachmentModal}
        title="Register MinIO Object Attachment"
        onClose={() => setShowAttachmentModal(false)}
      >
        <form onSubmit={handleAddAttachment} className="space-y-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-gs-subtle">Filename</label>
            <Input
              required
              placeholder="system-diagram.pdf"
              value={attFilename}
              onChange={(e) => setAttFilename(e.target.value)}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-gs-subtle">
              MinIO Object Key
            </label>
            <Input
              required
              placeholder="architecture/2026/system-diagram.pdf"
              value={attObjectKey}
              onChange={(e) => setAttObjectKey(e.target.value)}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-gs-subtle">Content Type</label>
              <Input
                required
                value={attContentType}
                onChange={(e) => setAttContentType(e.target.value)}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-gs-subtle">Size (bytes)</label>
              <Input
                type="number"
                min={1}
                required
                value={attSizeBytes}
                onChange={(e) => setAttSizeBytes(e.target.value)}
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button
              variant="secondary"
              type="button"
              onClick={() => setShowAttachmentModal(false)}
            >
              Cancel
            </Button>
            <Button type="submit">Attach Object</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
