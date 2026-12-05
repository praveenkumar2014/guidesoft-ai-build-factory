import crypto from "node:crypto";
import { api, APIError, Header, Query } from "encore.dev/api";
import { pulseDb } from "./db.ts";
import { monitorAlertTopic } from "./events.ts";
import { verifyJwt, hasRequiredRole, type JwtPayload } from "../shared/security.ts";
import {
  createMonitorSchema,
  updateMonitorSchema,
  simulateCheckSchema,
  createIncidentSchema,
  incidentNoteSchema
} from "../shared/validation.ts";

function getJwtSecret(): string {
  return process.env.JWT_SECRET ?? "encore-dev-jwt-secret-gs-devops-pulse";
}

function requireAuth(authorization: string | undefined, allowedRoles?: readonly ("admin" | "editor" | "viewer")[]): JwtPayload {
  if (!authorization || !authorization.startsWith("Bearer ")) {
    throw APIError.unauthenticated("Authentication required");
  }
  const user = verifyJwt(authorization.slice(7).trim(), getJwtSecret());
  if (!user) {
    throw APIError.unauthenticated("Invalid or expired token");
  }
  if (allowedRoles && !hasRequiredRole(user.role, allowedRoles)) {
    throw APIError.permissionDenied(`Requires one of roles: ${allowedRoles.join(", ")}`);
  }
  return user;
}

export interface MonitorRecord {
  id: string;
  name: string;
  url: string;
  method: string;
  region: string;
  intervalSeconds: number;
  timeoutMs: number;
  expectedStatus: number;
  status: string;
  lastLatencyMs: number;
  uptimePct: number;
  isPublic: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface IncidentRecord {
  id: string;
  monitorId: string | null;
  title: string;
  description: string;
  severity: string;
  status: string;
  source: string;
  createdAt: string;
  updatedAt: string;
}

export const healthCheck = api(
  { expose: true, method: "GET", path: "/api/health" },
  async () => {
    await pulseDb.queryRow`SELECT 1 as ok`;
    return {
      status: "ok",
      service: "gs-devops-pulse",
      database: "connected",
      timestamp: new Date().toISOString()
    };
  }
);

export const getPublicStatus = api(
  { expose: true, method: "GET", path: "/api/status/public" },
  async () => {
    const monitors = await pulseDb.queryAll<MonitorRecord>`
      SELECT id, name, url, method, region,
             interval_seconds as "intervalSeconds",
             timeout_ms as "timeoutMs",
             expected_status as "expectedStatus",
             status,
             last_latency_ms as "lastLatencyMs",
             uptime_pct as "uptimePct",
             is_public as "isPublic",
             created_at::text as "createdAt",
             updated_at::text as "updatedAt"
      FROM monitors
      WHERE is_public = TRUE
      ORDER BY name ASC
    `;

    const activeIncidents = await pulseDb.queryAll<IncidentRecord>`
      SELECT id, monitor_id as "monitorId", title, description, severity, status, source,
             created_at::text as "createdAt", updated_at::text as "updatedAt"
      FROM incidents
      WHERE status != 'resolved'
      ORDER BY created_at DESC
    `;

    const downCount = monitors.filter((m) => m.status === "down").length;
    const degradedCount = monitors.filter((m) => m.status === "degraded").length;
    const overallStatus =
      downCount > 0 ? "major_outage" : degradedCount > 0 || activeIncidents.length > 0 ? "degraded" : "operational";
    const avgUptimePct =
      monitors.length > 0
        ? Number((monitors.reduce((sum, m) => sum + Number(m.uptimePct), 0) / monitors.length).toFixed(2))
        : 100;

    return {
      overallStatus,
      avgUptimePct,
      totalPublicMonitors: monitors.length,
      activeIncidentCount: activeIncidents.length,
      monitors,
      activeIncidents,
      generatedAt: new Date().toISOString()
    };
  }
);

interface ListMonitorsParams {
  authorization?: Header<"Authorization">;
  status?: Query<string>;
  region?: Query<string>;
}

export const listMonitors = api(
  { expose: true, method: "GET", path: "/api/monitors" },
  async (params: ListMonitorsParams) => {
    requireAuth(params.authorization);
    const monitors = await pulseDb.queryAll<MonitorRecord>`
      SELECT id, name, url, method, region,
             interval_seconds as "intervalSeconds",
             timeout_ms as "timeoutMs",
             expected_status as "expectedStatus",
             status,
             last_latency_ms as "lastLatencyMs",
             uptime_pct as "uptimePct",
             is_public as "isPublic",
             created_at::text as "createdAt",
             updated_at::text as "updatedAt"
      FROM monitors
      WHERE (${params.status ?? null}::text IS NULL OR status = ${params.status ?? null})
        AND (${params.region ?? null}::text IS NULL OR region = ${params.region ?? null})
      ORDER BY created_at DESC
    `;
    return { monitors };
  }
);

interface CreateMonitorParams {
  authorization?: Header<"Authorization">;
  name: string;
  url: string;
  method?: "GET" | "POST" | "HEAD";
  region?: "us-east" | "us-west" | "eu-west" | "ap-south";
  intervalSeconds?: number;
  timeoutMs?: number;
  expectedStatus?: number;
  isPublic?: boolean;
}

export const createMonitor = api(
  { expose: true, method: "POST", path: "/api/monitors" },
  async (params: CreateMonitorParams) => {
    const user = requireAuth(params.authorization, ["admin", "editor"]);
    const parsed = createMonitorSchema.safeParse(params);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid monitor payload");
    }
    const d = parsed.data;
    const id = `mon_${crypto.randomUUID().slice(0, 12)}`;
    await pulseDb.exec`
      INSERT INTO monitors (id, name, url, method, region, interval_seconds, timeout_ms, expected_status, status, last_latency_ms, uptime_pct, is_public, created_by)
      VALUES (${id}, ${d.name}, ${d.url}, ${d.method}, ${d.region}, ${d.intervalSeconds}, ${d.timeoutMs}, ${d.expectedStatus}, 'up', 35, 100.0, ${d.isPublic}, ${user.sub})
    `;
    await pulseDb.exec`
      INSERT INTO uptime_checks (id, monitor_id, status_code, latency_ms, ok, region)
      VALUES (${crypto.randomUUID()}, ${id}, ${d.expectedStatus}, 35, TRUE, ${d.region})
    `;

    const monitor = await pulseDb.queryRow<MonitorRecord>`
      SELECT id, name, url, method, region,
             interval_seconds as "intervalSeconds",
             timeout_ms as "timeoutMs",
             expected_status as "expectedStatus",
             status,
             last_latency_ms as "lastLatencyMs",
             uptime_pct as "uptimePct",
             is_public as "isPublic",
             created_at::text as "createdAt",
             updated_at::text as "updatedAt"
      FROM monitors WHERE id = ${id}
    `;
    return { monitor };
  }
);

interface UpdateMonitorParams {
  authorization?: Header<"Authorization">;
  id: string;
  name?: string;
  url?: string;
  method?: "GET" | "POST" | "HEAD";
  region?: "us-east" | "us-west" | "eu-west" | "ap-south";
  intervalSeconds?: number;
  timeoutMs?: number;
  expectedStatus?: number;
  status?: "up" | "degraded" | "down";
  isPublic?: boolean;
}

export const updateMonitor = api(
  { expose: true, method: "PATCH", path: "/api/monitors/:id" },
  async (params: UpdateMonitorParams) => {
    requireAuth(params.authorization, ["admin", "editor"]);
    const { authorization: _auth, id, ...body } = params;
    const parsed = updateMonitorSchema.safeParse(body);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid update payload");
    }
    const existing = await pulseDb.queryRow<MonitorRecord>`
      SELECT id, name, url, method, region,
             interval_seconds as "intervalSeconds",
             timeout_ms as "timeoutMs",
             expected_status as "expectedStatus",
             status, is_public as "isPublic"
      FROM monitors WHERE id = ${id}
    `;
    if (!existing) {
      throw APIError.notFound("Monitor not found");
    }
    const d = parsed.data;
    await pulseDb.exec`
      UPDATE monitors SET
        name = ${d.name ?? existing.name},
        url = ${d.url ?? existing.url},
        method = ${d.method ?? existing.method},
        region = ${d.region ?? existing.region},
        interval_seconds = ${d.intervalSeconds ?? existing.intervalSeconds},
        timeout_ms = ${d.timeoutMs ?? existing.timeoutMs},
        expected_status = ${d.expectedStatus ?? existing.expectedStatus},
        status = ${d.status ?? existing.status},
        is_public = ${d.isPublic ?? existing.isPublic},
        updated_at = NOW()
      WHERE id = ${id}
    `;
    const monitor = await pulseDb.queryRow<MonitorRecord>`
      SELECT id, name, url, method, region,
             interval_seconds as "intervalSeconds",
             timeout_ms as "timeoutMs",
             expected_status as "expectedStatus",
             status,
             last_latency_ms as "lastLatencyMs",
             uptime_pct as "uptimePct",
             is_public as "isPublic",
             created_at::text as "createdAt",
             updated_at::text as "updatedAt"
      FROM monitors WHERE id = ${id}
    `;
    return { monitor };
  }
);

export const deleteMonitor = api(
  { expose: true, method: "DELETE", path: "/api/monitors/:id" },
  async (params: { authorization?: Header<"Authorization">; id: string }) => {
    requireAuth(params.authorization, ["admin"]);
    const existing = await pulseDb.queryRow<{ id: string }>`SELECT id FROM monitors WHERE id = ${params.id}`;
    if (!existing) {
      throw APIError.notFound("Monitor not found");
    }
    await pulseDb.exec`DELETE FROM monitors WHERE id = ${params.id}`;
    return { deleted: true, id: params.id };
  }
);

interface SimulateCheckParams {
  authorization?: Header<"Authorization">;
  id: string;
  simulateStatus?: "up" | "degraded" | "down";
  latencyMs?: number;
  statusCode?: number;
  region?: "us-east" | "us-west" | "eu-west" | "ap-south";
  errorMessage?: string;
}

export const runMonitorCheck = api(
  { expose: true, method: "POST", path: "/api/monitors/:id/check" },
  async (params: SimulateCheckParams) => {
    const user = requireAuth(params.authorization, ["admin", "editor"]);
    const { authorization: _auth, id, ...body } = params;
    const parsed = simulateCheckSchema.safeParse(body);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid check parameters");
    }

    const mon = await pulseDb.queryRow<{ id: string; name: string; region: string; expected_status: number }>`
      SELECT id, name, region, expected_status FROM monitors WHERE id = ${id}
    `;
    if (!mon) {
      throw APIError.notFound("Monitor not found");
    }

    const sim = parsed.data;
    const targetStatus = sim.simulateStatus ?? "up";
    const statusCode = sim.statusCode ?? (targetStatus === "up" ? mon.expected_status : targetStatus === "degraded" ? 429 : 503);
    const latencyMs = sim.latencyMs ?? (targetStatus === "up" ? 45 : targetStatus === "degraded" ? 480 : 1850);
    const ok = targetStatus === "up";
    const region = sim.region ?? mon.region;
    const errorMessage = sim.errorMessage ?? (ok ? null : `Probe reported ${targetStatus} (HTTP ${statusCode})`);
    const checkId = crypto.randomUUID();

    await pulseDb.exec`
      INSERT INTO uptime_checks (id, monitor_id, status_code, latency_ms, ok, region, error_message)
      VALUES (${checkId}, ${id}, ${statusCode}, ${latencyMs}, ${ok}, ${region}, ${errorMessage})
    `;

    const recent = await pulseDb.queryAll<{ ok: boolean }>`
      SELECT ok FROM uptime_checks WHERE monitor_id = ${id} ORDER BY checked_at DESC LIMIT 50
    `;
    const okCount = recent.filter((r) => r.ok).length;
    const uptimePct = recent.length > 0 ? Number(((okCount / recent.length) * 100).toFixed(2)) : 100;

    await pulseDb.exec`
      UPDATE monitors SET status = ${targetStatus}, last_latency_ms = ${latencyMs}, uptime_pct = ${uptimePct}, updated_at = NOW()
      WHERE id = ${id}
    `;

    let autoIncidentId: string | null = null;
    if (targetStatus === "down") {
      const openInc = await pulseDb.queryRow<{ id: string }>`
        SELECT id FROM incidents WHERE monitor_id = ${id} AND status != 'resolved' LIMIT 1
      `;
      if (!openInc) {
        autoIncidentId = crypto.randomUUID();
        const title = `${mon.name} probe failure (HTTP ${statusCode})`;
        const desc = errorMessage ?? `Automated probe failed for monitor ${mon.name}`;
        await pulseDb.exec`
          INSERT INTO incidents (id, monitor_id, title, description, severity, status, source, created_by)
          VALUES (${autoIncidentId}, ${id}, ${title}, ${desc}, 'critical', 'open', 'probe', ${user.sub})
        `;
        await pulseDb.exec`
          INSERT INTO incident_events (id, incident_id, actor_id, actor_email, event_type, message)
          VALUES (${crypto.randomUUID()}, ${autoIncidentId}, ${user.sub}, ${user.email}, 'created', ${desc})
        `;
        await monitorAlertTopic.publish({
          eventType: "monitor.down",
          monitorId: id,
          incidentId: autoIncidentId,
          severity: "critical",
          title,
          description: desc,
          occurredAt: new Date().toISOString()
        });
      }
    }

    return { checkId, monitorId: id, status: targetStatus, latencyMs, uptimePct, autoIncidentId };
  }
);

export const listIncidents = api(
  { expose: true, method: "GET", path: "/api/incidents" },
  async (params: { authorization?: Header<"Authorization">; status?: Query<string> }) => {
    requireAuth(params.authorization);
    const incidents = await pulseDb.queryAll<IncidentRecord>`
      SELECT id, monitor_id as "monitorId", title, description, severity, status, source,
             created_at::text as "createdAt", updated_at::text as "updatedAt"
      FROM incidents
      WHERE (${params.status ?? null}::text IS NULL OR status = ${params.status ?? null})
      ORDER BY created_at DESC
    `;
    return { incidents };
  }
);

interface CreateIncidentParams {
  authorization?: Header<"Authorization">;
  monitorId?: string | null;
  title: string;
  description: string;
  severity?: "critical" | "high" | "medium" | "low";
}

export const createIncident = api(
  { expose: true, method: "POST", path: "/api/incidents" },
  async (params: CreateIncidentParams) => {
    const user = requireAuth(params.authorization, ["admin", "editor"]);
    const parsed = createIncidentSchema.safeParse(params);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid incident payload");
    }
    const d = parsed.data;
    const id = `inc_${crypto.randomUUID().slice(0, 12)}`;
    await pulseDb.exec`
      INSERT INTO incidents (id, monitor_id, title, description, severity, status, source, created_by)
      VALUES (${id}, ${d.monitorId ?? null}, ${d.title}, ${d.description}, ${d.severity}, 'open', 'manual', ${user.sub})
    `;
    await pulseDb.exec`
      INSERT INTO incident_events (id, incident_id, actor_id, actor_email, event_type, message)
      VALUES (${crypto.randomUUID()}, ${id}, ${user.sub}, ${user.email}, 'created', ${d.description})
    `;
    const incident = await pulseDb.queryRow<IncidentRecord>`
      SELECT id, monitor_id as "monitorId", title, description, severity, status, source,
             created_at::text as "createdAt", updated_at::text as "updatedAt"
      FROM incidents WHERE id = ${id}
    `;
    return { incident };
  }
);

export const acknowledgeIncident = api(
  { expose: true, method: "POST", path: "/api/incidents/:id/acknowledge" },
  async (params: { authorization?: Header<"Authorization">; id: string; note?: string }) => {
    const user = requireAuth(params.authorization, ["admin", "editor"]);
    const parsed = incidentNoteSchema.safeParse({ note: params.note });
    if (!parsed.success) {
      throw APIError.invalidArgument("Invalid note");
    }
    const existing = await pulseDb.queryRow<{ id: string; status: string }>`
      SELECT id, status FROM incidents WHERE id = ${params.id}
    `;
    if (!existing) {
      throw APIError.notFound("Incident not found");
    }
    if (existing.status === "resolved") {
      throw APIError.failedPrecondition("Cannot acknowledge resolved incident");
    }
    await pulseDb.exec`
      UPDATE incidents SET status = 'acknowledged', acknowledged_by = ${user.sub}, acknowledged_at = NOW(), updated_at = NOW()
      WHERE id = ${params.id}
    `;
    await pulseDb.exec`
      INSERT INTO incident_events (id, incident_id, actor_id, actor_email, event_type, message)
      VALUES (${crypto.randomUUID()}, ${params.id}, ${user.sub}, ${user.email}, 'acknowledged', ${parsed.data.note ?? "Incident acknowledged"})
    `;
    return { id: params.id, status: "acknowledged" };
  }
);

export const resolveIncident = api(
  { expose: true, method: "POST", path: "/api/incidents/:id/resolve" },
  async (params: { authorization?: Header<"Authorization">; id: string; note?: string }) => {
    const user = requireAuth(params.authorization, ["admin", "editor"]);
    const parsed = incidentNoteSchema.safeParse({ note: params.note });
    if (!parsed.success) {
      throw APIError.invalidArgument("Invalid note");
    }
    const existing = await pulseDb.queryRow<{ id: string; monitor_id: string | null }>`
      SELECT id, monitor_id FROM incidents WHERE id = ${params.id}
    `;
    if (!existing) {
      throw APIError.notFound("Incident not found");
    }
    await pulseDb.exec`
      UPDATE incidents SET status = 'resolved', resolved_by = ${user.sub}, resolved_at = NOW(), updated_at = NOW()
      WHERE id = ${params.id}
    `;
    await pulseDb.exec`
      INSERT INTO incident_events (id, incident_id, actor_id, actor_email, event_type, message)
      VALUES (${crypto.randomUUID()}, ${params.id}, ${user.sub}, ${user.email}, 'resolved', ${parsed.data.note ?? "Incident resolved"})
    `;
    if (existing.monitor_id) {
      await pulseDb.exec`UPDATE monitors SET status = 'up', updated_at = NOW() WHERE id = ${existing.monitor_id}`;
    }
    return { id: params.id, status: "resolved" };
  }
);

export const sweepMonitorsCronHandler = api(
  { expose: false, method: "POST", path: "/internal/cron/uptime-sweep" },
  async () => {
    const monitors = await pulseDb.queryAll<{ id: string; region: string; expected_status: number }>`
      SELECT id, region, expected_status FROM monitors
    `;
    for (const mon of monitors) {
      await pulseDb.exec`
        INSERT INTO uptime_checks (id, monitor_id, status_code, latency_ms, ok, region)
        VALUES (${crypto.randomUUID()}, ${mon.id}, ${mon.expected_status}, 44, TRUE, ${mon.region})
      `;
    }
    return { swept: monitors.length };
  }
);
