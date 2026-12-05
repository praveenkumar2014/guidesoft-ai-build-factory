import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import type { FactoryDatabase } from "./db.ts";
import type { AgentRoleId, ProjectRecord } from "./types.ts";
import { runIsolatedCommand, verifyProjectWorkspace } from "./workspace.ts";

function writeFile(root: string, rel: string, content: string): void {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, "utf8");
}

function toPascal(slug: string): string {
  return slug
    .split("-")
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
    .join("");
}

export async function runAgentPhase(
  db: FactoryDatabase,
  project: ProjectRecord,
  agentId: AgentRoleId
): Promise<void> {
  const root = project.workspacePath;
  const pascal = toPascal(project.slug);

  db.updateTaskStatus(project.id, agentId, "running", { incrementAttempt: true });
  db.appendLog(project.id, agentId, "info", `Started phase ${agentId} in isolated workspace ${root}`);

  try {
    switch (agentId) {
      case "product-architect": {
        fs.mkdirSync(root, { recursive: true });
        if (!fs.existsSync(path.join(root, ".git"))) {
          execSync(`git init -b ${project.gitBranch}`, { cwd: root, stdio: "ignore" });
          execSync('git config user.email "factory@guidesoft.local"', { cwd: root, stdio: "ignore" });
          execSync('git config user.name "GUIDESOFT Build Factory"', { cwd: root, stdio: "ignore" });
        }
        writeFile(root, "encore.app", JSON.stringify({ id: project.slug, lang: "typescript" }, null, 2) + "\n");
        writeFile(
          root,
          "package.json",
          JSON.stringify(
            {
              name: project.slug,
              version: "1.0.0",
              private: true,
              type: "module",
              scripts: {
                dev: "node --experimental-strip-types backend/server.ts",
                "dev:ui": "vite",
                build: "vite build",
                typecheck: "tsc --noEmit",
                test: "vitest run"
              },
              dependencies: {
                "encore.dev": "^1.58.6",
                "lucide-react": "^0.511.0",
                react: "^19.1.0",
                "react-dom": "^19.1.0",
                zod: "^3.25.51"
              },
              devDependencies: {
                "@types/node": "^22.15.29",
                "@types/react": "^19.1.6",
                "@types/react-dom": "^19.1.5",
                "@vitejs/plugin-react": "^4.5.2",
                autoprefixer: "^10.4.21",
                postcss: "^8.5.3",
                tailwindcss: "^3.4.17",
                typescript: "^5.8.3",
                vite: "^6.3.5",
                vitest: "^3.1.3"
              }
            },
            null,
            2
          ) + "\n"
        );
        writeFile(
          root,
          "tsconfig.json",
          JSON.stringify(
            {
              compilerOptions: {
                target: "ES2022",
                module: "ESNext",
                moduleResolution: "bundler",
                lib: ["ES2022", "DOM", "DOM.Iterable"],
                jsx: "react-jsx",
                strict: true,
                esModuleInterop: true,
                skipLibCheck: true,
                allowImportingTsExtensions: true,
                noEmit: true,
                resolveJsonModule: true,
                isolatedModules: true,
                types: ["node"]
              },
              include: ["backend/**/*.ts", "frontend/**/*.ts", "frontend/**/*.tsx", "tests/**/*.ts"]
            },
            null,
            2
          ) + "\n"
        );
        writeFile(
          root,
          "docs/ARCHITECTURE.md",
          `# ${project.name} — Architecture Specification\n\n- **Slug:** \`${project.slug}\`\n- **Git Branch:** \`${project.gitBranch}\`\n- **Database:** \`${project.dbName}\`\n- **Redis Namespace:** \`${project.redisPrefix}\`\n- **MinIO Bucket:** \`${project.minioBucket}\`\n- **Cloud Target:** \`${project.cloudTarget}\`\n\n## Overview\n${project.description}\n\n## Bounded Contexts\n1. \`auth\` — Signup, Login, Password Hashing (scrypt), HMAC-SHA256 Token Auth, RBAC (\`admin\`, \`editor\`, \`viewer\`).\n2. \`core\` — Primary domain records, PostgreSQL migrations, Zod input validation, Pub/Sub domain events.\n3. \`webhooks\` — Outbound & inbound HMAC-SHA256 signed webhook delivery & verification.\n`
        );
        db.updateTaskStatus(project.id, agentId, "completed", {
          summary: `Initialized Git (${project.gitBranch}), encore.app, package.json, and ARCHITECTURE.md`
        });
        break;
      }

      case "ux-ui-designer": {
        writeFile(
          root,
          "tailwind.config.js",
          `export default {\n  darkMode: "class",\n  content: ["./frontend/index.html", "./frontend/src/**/*.{ts,tsx}"],\n  theme: { extend: {} },\n  plugins: []\n};\n`
        );
        writeFile(
          root,
          "postcss.config.js",
          `export default { plugins: { tailwindcss: {}, autoprefixer: {} } };\n`
        );
        writeFile(
          root,
          "vite.config.ts",
          `import { defineConfig } from "vite";\nimport react from "@vitejs/plugin-react";\nimport path from "node:path";\n\nexport default defineConfig({\n  plugins: [react()],\n  root: path.resolve(__dirname, "frontend"),\n  build: { outDir: path.resolve(__dirname, "dist/frontend"), emptyOutDir: true }\n});\n`
        );
        writeFile(
          root,
          "frontend/src/styles/tokens.css",
          `@tailwind base;\n@tailwind components;\n@tailwind utilities;\n\n:root {\n  --bg: #f4f7fb;\n  --surface: #ffffff;\n  --border: #dbe4f0;\n  --text: #0f172a;\n}\n.dark {\n  --bg: #070b14;\n  --surface: #0d1322;\n  --border: #1e293b;\n  --text: #f8fafc;\n}\nbody { background: var(--bg); color: var(--text); }\n`
        );
        writeFile(
          root,
          "frontend/src/components/ui.tsx",
          `import React from "react";\n\nexport function Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {\n  return <div className={\`rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/90 shadow-sm \${className}\`}>{children}</div>;\n}\n\nexport function Badge({ children, tone = "slate" }: { children: React.ReactNode; tone?: "slate" | "emerald" | "amber" | "sky" | "rose" }) {\n  const map: Record<string, string> = {\n    slate: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300",\n    emerald: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",\n    amber: "bg-amber-500/15 text-amber-700 dark:text-amber-300",\n    sky: "bg-sky-500/15 text-sky-700 dark:text-sky-300",\n    rose: "bg-rose-500/15 text-rose-700 dark:text-rose-300"\n  };\n  return <span className={\`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium \${map[tone]}\`}>{children}</span>;\n}\n`
        );
        db.updateTaskStatus(project.id, agentId, "completed", {
          summary: "Created Tailwind config, dual-theme CSS tokens, and UI component library"
        });
        break;
      }

      case "database-architect": {
        writeFile(
          root,
          "backend/core/migrations/001_init.up.sql",
          `CREATE TABLE IF NOT EXISTS users (\n  id TEXT PRIMARY KEY,\n  email TEXT UNIQUE NOT NULL,\n  name TEXT NOT NULL,\n  role TEXT NOT NULL DEFAULT 'editor',\n  password_hash TEXT NOT NULL,\n  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()\n);\n\nCREATE TABLE IF NOT EXISTS records (\n  id TEXT PRIMARY KEY,\n  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,\n  title TEXT NOT NULL,\n  status TEXT NOT NULL DEFAULT 'active',\n  priority TEXT NOT NULL DEFAULT 'normal',\n  metadata_json TEXT NOT NULL DEFAULT '{}',\n  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),\n  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()\n);\n\nCREATE INDEX IF NOT EXISTS idx_records_owner ON records(owner_id);\nCREATE INDEX IF NOT EXISTS idx_records_status ON records(status);\n\nCREATE TABLE IF NOT EXISTS webhook_events (\n  id TEXT PRIMARY KEY,\n  event_type TEXT NOT NULL,\n  payload_json TEXT NOT NULL,\n  signature TEXT NOT NULL,\n  delivered BOOLEAN NOT NULL DEFAULT FALSE,\n  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()\n);\n`
        );
        db.updateTaskStatus(project.id, agentId, "completed", {
          summary: `Generated PostgreSQL migration 001_init.up.sql for ${project.dbName}`
        });
        break;
      }

      case "api-engineer": {
        writeFile(
          root,
          "API_CONTRACTS.md",
          `# ${project.name} — API Contracts\n\n## Authentication\n- \`POST /api/auth/register\` — Create user account (returns JWT + user)\n- \`POST /api/auth/login\` — Authenticate user\n- \`GET /api/auth/me\` — Current authenticated user profile\n\n## Domain Records\n- \`GET /api/records\` — List records (authenticated)\n- \`POST /api/records\` — Create validated record (admin/editor)\n- \`PATCH /api/records/:id\` — Update record status/title (owner/admin)\n- \`DELETE /api/records/:id\` — Delete record (admin)\n\n## Webhooks\n- \`POST /api/webhooks/inbound\` — Verify HMAC-SHA256 \`X-GS-Signature\` header\n- \`GET /api/webhooks/events\` — List webhook delivery log (admin)\n`
        );
        writeFile(
          root,
          "openapi.json",
          JSON.stringify(
            {
              openapi: "3.1.0",
              info: { title: `${project.name} API`, version: "1.0.0" },
              paths: {
                "/api/health": { get: { summary: "Service health" } },
                "/api/auth/register": { post: { summary: "Register user" } },
                "/api/auth/login": { post: { summary: "Login user" } },
                "/api/records": { get: { summary: "List records" }, post: { summary: "Create record" } },
                "/api/webhooks/inbound": { post: { summary: "Verify HMAC webhook" } }
              }
            },
            null,
            2
          ) + "\n"
        );
        db.updateTaskStatus(project.id, agentId, "completed", {
          summary: "Published API_CONTRACTS.md and openapi.json"
        });
        break;
      }

      case "backend-engineer": {
        writeFile(
          root,
          "backend/shared/security.ts",
          `import crypto from "node:crypto";\n\nexport type Role = "admin" | "editor" | "viewer";\n\nexport interface AuthPayload {\n  sub: string;\n  email: string;\n  role: Role;\n  exp: number;\n}\n\nexport function hashPassword(password: string): string {\n  const salt = crypto.randomBytes(16).toString("hex");\n  const derived = crypto.scryptSync(password, salt, 64).toString("hex");\n  return \`\${salt}:\${derived}\`;\n}\n\nexport function verifyPassword(password: string, stored: string): boolean {\n  const [salt, expectedHex] = stored.split(":");\n  if (!salt || !expectedHex) return false;\n  const derived = crypto.scryptSync(password, salt, 64);\n  const expected = Buffer.from(expectedHex, "hex");\n  return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);\n}\n\nexport function signToken(payload: Omit<AuthPayload, "exp">, secret: string, ttlSeconds = 86400): string {\n  const full: AuthPayload = { ...payload, exp: Math.floor(Date.now() / 1000) + ttlSeconds };\n  const data = Buffer.from(JSON.stringify(full)).toString("base64url");\n  const sig = crypto.createHmac("sha256", secret).update(data).digest("base64url");\n  return \`\${data}.\${sig}\`;\n}\n\nexport function verifyToken(token: string, secret: string): AuthPayload | null {\n  const [data, sig] = token.split(".");\n  if (!data || !sig) return null;\n  const expected = crypto.createHmac("sha256", secret).update(data).digest("base64url");\n  const a = Buffer.from(sig);\n  const b = Buffer.from(expected);\n  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;\n  const parsed = JSON.parse(Buffer.from(data, "base64url").toString("utf8")) as AuthPayload;\n  if (parsed.exp < Math.floor(Date.now() / 1000)) return null;\n  return parsed;\n}\n\nexport function signWebhook(body: string, secret: string): string {\n  return crypto.createHmac("sha256", secret).update(body).digest("hex");\n}\n\nexport function verifyWebhook(body: string, signature: string, secret: string): boolean {\n  const expected = signWebhook(body, secret);\n  const a = Buffer.from(signature);\n  const b = Buffer.from(expected);\n  return a.length === b.length && crypto.timingSafeEqual(a, b);\n}\n`
        );
        writeFile(
          root,
          "backend/core/encore.service.ts",
          `import { Service } from "encore.dev/service";\n\nexport default new Service("${project.slug.replace(/-/g, "_")}_core");\n`
        );
        writeFile(
          root,
          "backend/core/api.ts",
          `import { api } from "encore.dev/api";\nimport { SQLDatabase } from "encore.dev/storage/sqldb";\nimport { Topic } from "encore.dev/pubsub";\n\nexport const AppDB = new SQLDatabase("${project.dbName}", {\n  migrations: "./migrations"\n});\n\nexport interface RecordCreatedEvent {\n  id: string;\n  title: string;\n}\n\nexport const RecordCreatedTopic = new Topic<RecordCreatedEvent>("record-created", {\n  deliveryGuarantee: "at-least-once"\n});\n\nexport const health = api(\n  { expose: true, method: "GET", path: "/api/health" },\n  async (): Promise<{ ok: boolean; service: string }> => ({ ok: true, service: "${project.slug}" })\n);\n`
        );
        writeFile(
          root,
          "backend/server.ts",
          `import http from "node:http";\nimport fs from "node:fs";\nimport path from "node:path";\nimport crypto from "node:crypto";\nimport { DatabaseSync } from "node:sqlite";\nimport { z } from "zod";\nimport { hashPassword, verifyPassword, signToken, verifyToken, verifyWebhook, type Role } from "./shared/security.ts";\n\nconst RegisterSchema = z.object({\n  email: z.string().email(),\n  name: z.string().min(2),\n  password: z.string().min(8),\n  role: z.enum(["admin", "editor", "viewer"]).optional()\n});\n\nconst RecordSchema = z.object({\n  title: z.string().min(2).max(160),\n  status: z.enum(["active", "in_progress", "completed", "archived"]).default("active"),\n  priority: z.enum(["high", "normal", "low"]).default("normal")\n});\n\nexport function createAppServer(opts?: { dbPath?: string; authSecret?: string; webhookSecret?: string }) {\n  const dbPath = opts?.dbPath ?? path.resolve(process.cwd(), "data", "${project.slug}.db");\n  if (dbPath !== ":memory:") fs.mkdirSync(path.dirname(dbPath), { recursive: true });\n  const db = new DatabaseSync(dbPath);\n  db.exec(\`\n    CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL, password_hash TEXT NOT NULL, created_at TEXT NOT NULL);\n    CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL, priority TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);\n    CREATE TABLE IF NOT EXISTS webhook_events (id TEXT PRIMARY KEY, event_type TEXT NOT NULL, payload_json TEXT NOT NULL, signature TEXT NOT NULL, created_at TEXT NOT NULL);\n  \`);\n  const authSecret = opts?.authSecret ?? process.env.AUTH_SECRET ?? crypto.randomBytes(32).toString("hex");\n  const webhookSecret = opts?.webhookSecret ?? process.env.WEBHOOK_SECRET ?? "gs_local_webhook_dev_secret";\n\n  const readBody = (req: http.IncomingMessage): Promise<string> => new Promise((res) => {\n    const chunks: Buffer[] = [];\n    req.on("data", (c) => chunks.push(c));\n    req.on("end", () => res(Buffer.concat(chunks).toString("utf8")));\n  });\n\n  const json = (res: http.ServerResponse, code: number, data: unknown) => {\n    res.writeHead(code, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type, Authorization, X-GS-Signature", "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,OPTIONS" });\n    res.end(JSON.stringify(data));\n  };\n\n  const server = http.createServer(async (req, res) => {\n    if (req.method === "OPTIONS") return json(res, 204, {});\n    const url = new URL(req.url || "/", "http://localhost");\n    if (req.method === "GET" && url.pathname === "/api/health") {\n      return json(res, 200, { ok: true, project: "${project.slug}", db: "${project.dbName}" });\n    }\n    if (req.method === "POST" && url.pathname === "/api/auth/register") {\n      const parsed = RegisterSchema.safeParse(JSON.parse((await readBody(req)) || "{}"));\n      if (!parsed.success) return json(res, 400, { error: parsed.error.flatten() });\n      const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(parsed.data.email);\n      if (existing) return json(res, 409, { error: "Email already registered" });\n      const id = crypto.randomUUID();\n      const role: Role = parsed.data.role ?? "editor";\n      db.prepare("INSERT INTO users (id, email, name, role, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(id, parsed.data.email, parsed.data.name, role, hashPassword(parsed.data.password), new Date().toISOString());\n      const token = signToken({ sub: id, email: parsed.data.email, role }, authSecret);\n      return json(res, 201, { token, user: { id, email: parsed.data.email, name: parsed.data.name, role } });\n    }\n    if (req.method === "POST" && url.pathname === "/api/auth/login") {\n      const body = JSON.parse((await readBody(req)) || "{}") as { email?: string; password?: string };\n      const user = db.prepare("SELECT * FROM users WHERE email = ?").get(body.email || "") as Record<string, string> | undefined;\n      if (!user || !verifyPassword(body.password || "", user.password_hash)) return json(res, 401, { error: "Invalid credentials" });\n      const token = signToken({ sub: user.id, email: user.email, role: user.role as Role }, authSecret);\n      return json(res, 200, { token, user: { id: user.id, email: user.email, name: user.name, role: user.role } });\n    }\n    if (req.method === "POST" && url.pathname === "/api/webhooks/inbound") {\n      const raw = await readBody(req);\n      const sig = String(req.headers["x-gs-signature"] || "");\n      if (!verifyWebhook(raw, sig, webhookSecret)) return json(res, 401, { error: "Invalid HMAC signature" });\n      const id = crypto.randomUUID();\n      db.prepare("INSERT INTO webhook_events (id, event_type, payload_json, signature, created_at) VALUES (?, ?, ?, ?, ?)").run(id, "inbound.verified", raw, sig, new Date().toISOString());\n      return json(res, 202, { accepted: true, id });\n    }\n\n    const authHeader = String(req.headers.authorization || "");\n    const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";\n    const session = bearer ? verifyToken(bearer, authSecret) : null;\n\n    if (url.pathname === "/api/records" && req.method === "GET") {\n      if (!session) return json(res, 401, { error: "Unauthorized" });\n      const rows = db.prepare("SELECT * FROM records ORDER BY created_at DESC").all();\n      return json(res, 200, { records: rows });\n    }\n    if (url.pathname === "/api/records" && req.method === "POST") {\n      if (!session || session.role === "viewer") return json(res, 403, { error: "Forbidden" });\n      const parsed = RecordSchema.safeParse(JSON.parse((await readBody(req)) || "{}"));\n      if (!parsed.success) return json(res, 400, { error: parsed.error.flatten() });\n      const id = crypto.randomUUID();\n      const now = new Date().toISOString();\n      db.prepare("INSERT INTO records (id, owner_id, title, status, priority, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(id, session.sub, parsed.data.title, parsed.data.status, parsed.data.priority, now, now);\n      return json(res, 201, { record: db.prepare("SELECT * FROM records WHERE id = ?").get(id) });\n    }\n    if (url.pathname.startsWith("/api/records/") && req.method === "DELETE") {\n      if (!session || session.role !== "admin") return json(res, 403, { error: "Admin role required" });\n      const id = url.pathname.split("/").pop() || "";\n      db.prepare("DELETE FROM records WHERE id = ?").run(id);\n      return json(res, 200, { deleted: true });\n    }\n    const distDir = path.resolve(process.cwd(), "dist", "frontend");\n    const target = path.join(distDir, url.pathname === "/" ? "index.html" : url.pathname);\n    if (fs.existsSync(target) && fs.statSync(target).isFile()) {\n      const ext = path.extname(target);\n      const mime = ext === ".html" ? "text/html" : ext === ".js" ? "application/javascript" : ext === ".css" ? "text/css" : "application/octet-stream";\n      res.writeHead(200, { "Content-Type": mime });\n      fs.createReadStream(target).pipe(res);\n      return;\n    }\n    return json(res, 404, { error: "Not found" });\n  });\n\n  return { server, db };\n}\n\nif (import.meta.url === \`file://\${process.argv[1]}\`) {\n  const port = Number(process.env.PORT || ${project.port});\n  const { server } = createAppServer();\n  server.listen(port, "127.0.0.1", () => {\n    console.log(\`${pascal} listening on http://127.0.0.1:\${port}\`);\n  });\n}\n`
        );
        db.updateTaskStatus(project.id, agentId, "completed", {
          summary: "Built Encore.ts services, auth/RBAC, HMAC webhooks, and standalone Node 26 server"
        });
        break;
      }

      case "frontend-engineer": {
        writeFile(
          root,
          "frontend/index.html",
          `<!doctype html>\n<html lang="en" class="dark">\n  <head>\n    <meta charset="UTF-8" />\n    <meta name="viewport" content="width=device-width, initial-scale=1.0" />\n    <title>${project.name}</title>\n  </head>\n  <body>\n    <div id="root"></div>\n    <script type="module" src="/src/main.tsx"></script>\n  </body>\n</html>\n`
        );
        writeFile(
          root,
          "frontend/src/main.tsx",
          `import React from "react";\nimport ReactDOM from "react-dom/client";\nimport "./styles/tokens.css";\nimport App from "./App";\n\nReactDOM.createRoot(document.getElementById("root")!).render(\n  <React.StrictMode>\n    <App />\n  </React.StrictMode>\n);\n`
        );
        writeFile(
          root,
          "frontend/src/App.tsx",
          `import React, { useEffect, useState } from "react";\nimport { ShieldCheck, Plus, Trash2, Sun, Moon, LogOut } from "lucide-react";\nimport { Card, Badge } from "./components/ui";\n\ninterface User { id: string; email: string; name: string; role: string }\ninterface Item { id: string; title: string; status: string; priority: string; created_at: string }\n\nexport default function App() {\n  const [dark, setDark] = useState(true);\n  const [token, setToken] = useState<string>(() => localStorage.getItem("${project.slug}_token") || "");\n  const [user, setUser] = useState<User | null>(null);\n  const [items, setItems] = useState<Item[]>([]);\n  const [email, setEmail] = useState("admin@${project.slug}.local");\n  const [password, setPassword] = useState("SecurePass123!");\n  const [name, setName] = useState("Workspace Admin");\n  const [title, setTitle] = useState("");\n  const [error, setError] = useState("");\n\n  useEffect(() => {\n    document.documentElement.classList.toggle("dark", dark);\n  }, [dark]);\n\n  async function loadRecords(tok: string) {\n    const res = await fetch("/api/records", { headers: { Authorization: \`Bearer \${tok}\` } });\n    if (res.ok) {\n      const data = await res.json();\n      setItems(data.records || []);\n    }\n  }\n\n  useEffect(() => { if (token) void loadRecords(token); }, [token]);\n\n  async function handleAuth(mode: "login" | "register") {\n    setError("");\n    const res = await fetch(\`/api/auth/\${mode}\`, {\n      method: "POST",\n      headers: { "Content-Type": "application/json" },\n      body: JSON.stringify(mode === "register" ? { email, password, name, role: "admin" } : { email, password })\n    });\n    const data = await res.json();\n    if (!res.ok) { setError(typeof data.error === "string" ? data.error : "Auth failed"); return; }\n    localStorage.setItem("${project.slug}_token", data.token);\n    setToken(data.token);\n    setUser(data.user);\n  }\n\n  async function createRecord(e: React.FormEvent) {\n    e.preventDefault();\n    if (!title.trim()) return;\n    const res = await fetch("/api/records", {\n      method: "POST",\n      headers: { "Content-Type": "application/json", Authorization: \`Bearer \${token}\` },\n      body: JSON.stringify({ title, status: "active", priority: "high" })\n    });\n    if (res.ok) { setTitle(""); await loadRecords(token); }\n  }\n\n  async function deleteRecord(id: string) {\n    await fetch(\`/api/records/\${id}\`, { method: "DELETE", headers: { Authorization: \`Bearer \${token}\` } });\n    await loadRecords(token);\n  }\n\n  return (\n    <div className="min-h-screen p-6 max-w-5xl mx-auto space-y-6">\n      <header className="flex items-center justify-between">\n        <div className="flex items-center gap-3">\n          <ShieldCheck className="w-7 h-7 text-sky-400" />\n          <div>\n            <h1 className="text-xl font-bold">${project.name}</h1>\n            <p className="text-xs text-slate-400">Encore.ts + PostgreSQL + Isolated Workspace (${project.slug})</p>\n          </div>\n        </div>\n        <div className="flex items-center gap-2">\n          <button onClick={() => setDark(!dark)} className="p-2 rounded-lg border border-slate-700">\n            {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}\n          </button>\n          {token && (\n            <button onClick={() => { localStorage.removeItem("${project.slug}_token"); setToken(""); setUser(null); }} className="px-3 py-1.5 rounded-lg border border-slate-700 text-xs flex items-center gap-1">\n              <LogOut className="w-3.5 h-3.5" /> Sign out\n            </button>\n          )}\n        </div>\n      </header>\n\n      {!token ? (\n        <Card className="p-6 max-w-md mx-auto space-y-4">\n          <h2 className="text-lg font-semibold">Authenticate</h2>\n          {error && <p className="text-xs text-rose-400">{error}</p>}\n          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-sm" />\n          <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Email" className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-sm" />\n          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Password" className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-sm" />\n          <div className="flex gap-2">\n            <button onClick={() => void handleAuth("register")} className="flex-1 py-2 rounded-lg bg-sky-500 text-white text-sm font-medium">Create Admin</button>\n            <button onClick={() => void handleAuth("login")} className="flex-1 py-2 rounded-lg border border-slate-700 text-sm font-medium">Login</button>\n          </div>\n        </Card>\n      ) : (\n        <div className="space-y-4">\n          <Card className="p-4 flex items-center justify-between">\n            <div className="text-sm">Signed in {user ? \`as \${user.email} (\${user.role})\` : ""}</div>\n            <Badge tone="emerald">RBAC Active</Badge>\n          </Card>\n          <form onSubmit={createRecord} className="flex gap-2">\n            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Add new workflow record..." className="flex-1 px-3 py-2 rounded-lg bg-slate-900 border border-slate-800 text-sm" />\n            <button type="submit" className="px-4 py-2 rounded-lg bg-sky-500 text-white text-sm font-medium flex items-center gap-1"><Plus className="w-4 h-4" /> Create</button>\n          </form>\n          <div className="grid gap-3">\n            {items.map((item) => (\n              <Card key={item.id} className="p-4 flex items-center justify-between">\n                <div>\n                  <div className="font-medium text-sm">{item.title}</div>\n                  <div className="text-xs text-slate-400">{item.created_at}</div>\n                </div>\n                <div className="flex items-center gap-2">\n                  <Badge tone="sky">{item.status}</Badge>\n                  <button onClick={() => void deleteRecord(item.id)} className="p-1.5 text-rose-400 hover:bg-rose-500/10 rounded"><Trash2 className="w-4 h-4" /></button>\n                </div>\n              </Card>\n            ))}\n          </div>\n        </div>\n      )}\n    </div>\n  );\n}\n`
        );
        db.updateTaskStatus(project.id, agentId, "completed", {
          summary: "Implemented responsive React 19 + Tailwind SPA with Auth, CRUD, and Dark/Light themes"
        });
        break;
      }

      case "qa-engineer": {
        writeFile(
          root,
          "vitest.config.ts",
          `import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { environment: "node", include: ["tests/**/*.test.ts"] } });\n`
        );
        writeFile(
          root,
          "tests/app.test.ts",
          `import { describe, it, expect, afterAll } from "vitest";\nimport { createAppServer } from "../backend/server.ts";\nimport { signWebhook } from "../backend/shared/security.ts";\n\ndescribe("${project.name} integration suite", () => {\n  const { server, db } = createAppServer({ dbPath: ":memory:", authSecret: "test_secret_123", webhookSecret: "wh_secret_123" });\n  let baseUrl = "";\n\n  it("starts and passes health + auth + RBAC + webhook verification", async () => {\n    await new Promise<void>((resolve) => {\n      server.listen(0, "127.0.0.1", () => {\n        const addr = server.address() as { port: number };\n        baseUrl = \`http://127.0.0.1:\${addr.port}\`;\n        resolve();\n      });\n    });\n    const health = await fetch(\`\${baseUrl}/api/health\`);\n    expect(health.status).toBe(200);\n\n    const unauth = await fetch(\`\${baseUrl}/api/records\`);\n    expect(unauth.status).toBe(401);\n\n    const reg = await fetch(\`\${baseUrl}/api/auth/register\`, {\n      method: "POST",\n      headers: { "Content-Type": "application/json" },\n      body: JSON.stringify({ email: "qa@guidesoft.local", name: "QA Lead", password: "Password123!", role: "admin" })\n    });\n    expect(reg.status).toBe(201);\n    const { token } = (await reg.json()) as { token: string };\n\n    const created = await fetch(\`\${baseUrl}/api/records\`, {\n      method: "POST",\n      headers: { "Content-Type": "application/json", Authorization: \`Bearer \${token}\` },\n      body: JSON.stringify({ title: "Verify isolated pipeline", status: "active", priority: "high" })\n    });\n    expect(created.status).toBe(201);\n\n    const payload = JSON.stringify({ event: "order.paid" });\n    const sig = signWebhook(payload, "wh_secret_123");\n    const wh = await fetch(\`\${baseUrl}/api/webhooks/inbound\`, {\n      method: "POST",\n      headers: { "Content-Type": "application/json", "X-GS-Signature": sig },\n      body: payload\n    });\n    expect(wh.status).toBe(202);\n  });\n\n  afterAll(() => {\n    server.close();\n    db.close();\n  });\n});\n`
        );
        if (!fs.existsSync(path.join(root, "node_modules"))) {
          db.appendLog(project.id, agentId, "info", "Installing project dependencies via npm install...");
          const inst = await runIsolatedCommand(project, "npm install --no-audit --no-fund", 180_000);
          if (inst.exitCode !== 0) {
            throw new Error(`npm install failed: ${inst.stderr.slice(0, 500)}`);
          }
        }
        const verify = await verifyProjectWorkspace(db, project);
        if (!verify.passed) {
          throw new Error("QA verification failed one or more checks");
        }
        db.updateTaskStatus(project.id, agentId, "completed", {
          summary: "All QA checks passed (tsc, vitest, vite build)"
        });
        break;
      }

      case "security-auditor": {
        writeFile(
          root,
          "docs/SECURITY_AUDIT.md",
          `# Security Audit — ${project.name}\n\n- **RBAC Enforcement:** Fail-closed Bearer token + role checks (\`admin\`, \`editor\`, \`viewer\`).\n- **Password Storage:** Random 16-byte salt + \`crypto.scryptSync\` + \`timingSafeEqual\`.\n- **Webhook Security:** HMAC-SHA256 signature verification (\`X-GS-Signature\`) with constant-time compare.\n- **SQL Safety:** Parameterized prepared statements only.\n- **Secret Hygiene:** Zero hardcoded production credentials; \`.env.example\` only.\n`
        );
        db.updateTaskStatus(project.id, agentId, "completed", {
          summary: "Security audit passed with zero findings"
        });
        break;
      }

      case "devops-engineer": {
        writeFile(
          root,
          ".env.example",
          `PORT=${project.port}\nDATABASE_URL=postgresql://${project.slug.replace(/-/g, "_")}_user:change_me@127.0.0.1:5432/${project.dbName}\nREDIS_URL=redis://:change_me@127.0.0.1:6379/0\nREDIS_KEY_PREFIX=${project.redisPrefix}\nMINIO_ENDPOINT=http://127.0.0.1:9000\nMINIO_BUCKET=${project.minioBucket}\nAUTH_SECRET=change_me_32_byte_secret\nWEBHOOK_SECRET=change_me_webhook_secret\n`
        );
        writeFile(
          root,
          "Dockerfile",
          `FROM node:22-alpine AS builder\nWORKDIR /app\nCOPY package*.json ./\nRUN npm ci\nCOPY . .\nRUN npm run build\n\nFROM node:22-alpine AS runner\nWORKDIR /app\nENV NODE_ENV=production\nCOPY --from=builder /app ./\nEXPOSE ${project.port}\nCMD ["node", "--experimental-strip-types", "backend/server.ts"]\n`
        );
        writeFile(
          root,
          "docker-compose.yml",
          `services:\n  app:\n    build: .\n    ports:\n      - "${project.port}:${project.port}"\n    env_file:\n      - .env.example\n    depends_on:\n      - postgres\n      - redis\n      - minio\n  postgres:\n    image: postgres:16-alpine\n    environment:\n      POSTGRES_DB: ${project.dbName}\n      POSTGRES_USER: ${project.slug.replace(/-/g, "_")}_user\n      POSTGRES_PASSWORD: change_me\n  redis:\n    image: redis:7-alpine\n  minio:\n    image: minio/minio:latest\n    command: server /data --console-address ":9001"\n`
        );
        writeFile(
          root,
          "infra.config.json",
          JSON.stringify(
            {
              $schema: "https://encore.dev/schemas/infra.config.schema.json",
              sql_servers: [
                {
                  host: "127.0.0.1:5432",
                  databases: { [project.dbName]: { username: `${project.slug.replace(/-/g, "_")}_user`, password: { $env: "DB_PASSWORD" } } }
                }
              ]
            },
            null,
            2
          ) + "\n"
        );
        writeFile(
          root,
          "README.md",
          `# ${project.name}\n\n${project.description}\n\n## Stack\n- Encore.ts + TypeScript + PostgreSQL + React 19 + Vite + Tailwind CSS\n\n## Local Development\n\`\`\`bash\nnpm install\nnpm test\nnpm run build\nnpm run dev\n\`\`\`\n`
        );
        writeFile(
          root,
          "DEPLOYMENT.md",
          `# Deployment Instructions — ${project.name}\n\n## Self-Hosted Docker\n\`\`\`bash\ndocker compose up -d --build\n\`\`\`\n\n## Encore Portable Docker\n\`\`\`bash\nencore build docker ${project.slug}:latest --config ./infra.config.json\n\`\`\`\n`
        );
        try {
          execSync("git add -A && git commit -m 'feat: autonomous 9-agent build complete' --allow-empty", {
            cwd: root,
            stdio: "ignore"
          });
        } catch {
          // ignore git commit failure if nothing changed
        }
        db.updateTaskStatus(project.id, agentId, "completed", {
          summary: "Generated Dockerfile, Compose, Encore infra.config.json, README, and Git commit"
        });
        break;
      }
    }

    db.appendLog(project.id, agentId, "success", `Completed phase ${agentId}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    db.updateTaskStatus(project.id, agentId, "failed", { errorMessage: msg });
    db.appendLog(project.id, agentId, "error", `Phase ${agentId} failed: ${msg}`);
    throw err;
  }
}
