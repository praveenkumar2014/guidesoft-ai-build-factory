import crypto from "node:crypto";
import { api, APIError, Header, Query } from "encore.dev/api";
import { SQLDatabase } from "encore.dev/storage/sqldb";
import { Topic, Subscription } from "encore.dev/pubsub";
import {
  CreateActivitySchema,
  CreateDealSchema,
  InboundLeadWebhookSchema,
  LoginSchema,
  PIPELINE_STAGES,
  PipelineStage,
  RegisterSchema,
  STAGE_DEFAULT_PROBABILITY,
  UpdateDealSchema
} from "../shared/schemas.js";
import {
  hasRole,
  hashPassword,
  JwtClaims,
  Role,
  signJwt,
  verifyJwt,
  verifyPassword,
  verifyWebhookSignature
} from "../shared/security.js";

export const db = new SQLDatabase("core", {
  migrations: "./migrations"
});

export interface DealLifecycleEvent {
  eventId: string;
  dealId: string;
  action: "created" | "updated" | "stage_changed" | "deleted" | "webhook_captured";
  actorId: string;
  actorEmail: string;
  fromStage?: PipelineStage;
  toStage?: PipelineStage;
  timestamp: string;
}

export const dealEventsTopic = new Topic<DealLifecycleEvent>("deal-lifecycle-events", {
  deliveryGuarantee: "at-least-once"
});

const _auditSubscription = new Subscription(dealEventsTopic, "deal-audit-logger", {
  handler: async (event) => {
    await db.exec`
      INSERT INTO audit_logs (id, actor_id, actor_email, action, entity_type, entity_id, details_json)
      VALUES (
        ${event.eventId},
        ${event.actorId || null},
        ${event.actorEmail},
        ${event.action},
        ${"deal"},
        ${event.dealId},
        ${JSON.stringify({ fromStage: event.fromStage, toStage: event.toStage, timestamp: event.timestamp })}
      )
      ON CONFLICT (id) DO NOTHING
    `;
  }
});

function getJwtSecret(): string {
  return process.env.JWT_SECRET || "dev-gs-crm-pipeline-jwt-secret-change-me";
}

function getWebhookSecret(): string {
  return process.env.WEBHOOK_HMAC_SECRET || "dev-gs-crm-pipeline-webhook-secret-change-me";
}

function requireAuth(authorization?: string, allowedRoles?: Role[]): JwtClaims {
  if (!authorization || !authorization.startsWith("Bearer ")) {
    throw APIError.unauthenticated("Missing or invalid Authorization header");
  }
  const token = authorization.slice("Bearer ".length).trim();
  const claims = verifyJwt(token, getJwtSecret());
  if (!claims) {
    throw APIError.unauthenticated("Invalid or expired authentication token");
  }
  if (allowedRoles && !hasRole(claims.role, allowedRoles)) {
    throw APIError.permissionDenied(`Requires one of roles: ${allowedRoles.join(", ")}`);
  }
  return claims;
}

export interface DealDTO {
  id: string;
  title: string;
  company: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  stage: PipelineStage;
  valueCents: number;
  currency: string;
  probability: number;
  source: string;
  notes: string;
  expectedCloseDate: string;
  ownerId: string | null;
  createdAt: string;
  updatedAt: string;
}

function mapDealRow(row: Record<string, unknown>): DealDTO {
  return {
    id: String(row.id),
    title: String(row.title),
    company: String(row.company),
    contactName: String(row.contact_name),
    contactEmail: String(row.contact_email),
    contactPhone: String(row.contact_phone ?? ""),
    stage: row.stage as PipelineStage,
    valueCents: Number(row.value_cents),
    currency: String(row.currency ?? "USD"),
    probability: Number(row.probability),
    source: String(row.source ?? "manual"),
    notes: String(row.notes ?? ""),
    expectedCloseDate: String(row.expected_close_date ?? ""),
    ownerId: row.owner_id ? String(row.owner_id) : null,
    createdAt: new Date(String(row.created_at)).toISOString(),
    updatedAt: new Date(String(row.updated_at)).toISOString()
  };
}

export const health = api(
  { expose: true, method: "GET", path: "/api/health" },
  async (): Promise<{ status: string; service: string; db: string; timestamp: string }> => {
    await db.queryRow`SELECT 1 AS ok`;
    return {
      status: "ok",
      service: "gs-crm-pipeline",
      db: "postgresql",
      timestamp: new Date().toISOString()
    };
  }
);

export const register = api(
  { expose: true, method: "POST", path: "/api/auth/register" },
  async (req: {
    email: string;
    password: string;
    fullName: string;
  }): Promise<{
    token: string;
    user: { id: string; email: string; fullName: string; role: Role };
  }> => {
    const parsed = RegisterSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message || "Invalid registration payload");
    }
    const email = parsed.data.email.toLowerCase();
    const existing = await db.queryRow<{ id: string }>`SELECT id FROM users WHERE email = ${email}`;
    if (existing) {
      throw APIError.alreadyExists("An account with this email already exists");
    }
    const countRow = await db.queryRow<{ count: number }>`SELECT COUNT(*)::int AS count FROM users`;
    const role: Role = (countRow?.count ?? 0) === 0 ? "admin" : "viewer";
    const id = crypto.randomUUID();
    const passwordHash = hashPassword(parsed.data.password);

    await db.exec`
      INSERT INTO users (id, email, full_name, password_hash, role)
      VALUES (${id}, ${email}, ${parsed.data.fullName}, ${passwordHash}, ${role})
    `;

    const token = signJwt({ sub: id, email, fullName: parsed.data.fullName, role }, getJwtSecret());
    return {
      token,
      user: { id, email, fullName: parsed.data.fullName, role }
    };
  }
);

export const login = api(
  { expose: true, method: "POST", path: "/api/auth/login" },
  async (req: {
    email: string;
    password: string;
  }): Promise<{
    token: string;
    user: { id: string; email: string; fullName: string; role: Role };
  }> => {
    const parsed = LoginSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message || "Invalid login payload");
    }
    const email = parsed.data.email.toLowerCase();
    const userRow = await db.queryRow<{
      id: string;
      email: string;
      full_name: string;
      password_hash: string;
      role: Role;
    }>`SELECT id, email, full_name, password_hash, role FROM users WHERE email = ${email}`;

    if (!userRow || !verifyPassword(parsed.data.password, userRow.password_hash)) {
      throw APIError.unauthenticated("Invalid email or password");
    }

    const token = signJwt(
      { sub: userRow.id, email: userRow.email, fullName: userRow.full_name, role: userRow.role },
      getJwtSecret()
    );
    return {
      token,
      user: {
        id: userRow.id,
        email: userRow.email,
        fullName: userRow.full_name,
        role: userRow.role
      }
    };
  }
);

export const me = api(
  { expose: true, method: "GET", path: "/api/auth/me" },
  async (req: {
    authorization?: Header<"Authorization">;
  }): Promise<{ user: { id: string; email: string; fullName: string; role: Role } }> => {
    const claims = requireAuth(req.authorization);
    return {
      user: {
        id: claims.sub,
        email: claims.email,
        fullName: claims.fullName,
        role: claims.role
      }
    };
  }
);

export const listDeals = api(
  { expose: true, method: "GET", path: "/api/deals" },
  async (req: {
    authorization?: Header<"Authorization">;
    stage?: Query<string>;
    search?: Query<string>;
  }): Promise<{
    deals: DealDTO[];
    summary: {
      totalDeals: number;
      totalValueCents: number;
      weightedValueCents: number;
      winRatePercent: number;
      byStage: Record<PipelineStage, { count: number; valueCents: number }>;
    };
  }> => {
    requireAuth(req.authorization, ["admin", "editor", "viewer"]);
    const rows = await db.queryAll<Record<string, unknown>>`
      SELECT * FROM deals ORDER BY updated_at DESC
    `;

    let deals = rows.map(mapDealRow);
    if (req.stage && PIPELINE_STAGES.includes(req.stage as PipelineStage)) {
      deals = deals.filter((d) => d.stage === req.stage);
    }
    if (req.search && req.search.trim()) {
      const q = req.search.trim().toLowerCase();
      deals = deals.filter(
        (d) =>
          d.title.toLowerCase().includes(q) ||
          d.company.toLowerCase().includes(q) ||
          d.contactName.toLowerCase().includes(q) ||
          d.contactEmail.toLowerCase().includes(q)
      );
    }

    const byStage = {
      new: { count: 0, valueCents: 0 },
      qualified: { count: 0, valueCents: 0 },
      proposal: { count: 0, valueCents: 0 },
      won: { count: 0, valueCents: 0 },
      lost: { count: 0, valueCents: 0 }
    };

    let totalValueCents = 0;
    let weightedValueCents = 0;
    for (const deal of deals) {
      byStage[deal.stage].count += 1;
      byStage[deal.stage].valueCents += deal.valueCents;
      if (deal.stage !== "lost") {
        totalValueCents += deal.valueCents;
        weightedValueCents += Math.round((deal.valueCents * deal.probability) / 100);
      }
    }

    const closedCount = byStage.won.count + byStage.lost.count;
    const winRatePercent = closedCount > 0 ? Math.round((byStage.won.count / closedCount) * 100) : 0;

    return {
      deals,
      summary: {
        totalDeals: deals.length,
        totalValueCents,
        weightedValueCents,
        winRatePercent,
        byStage
      }
    };
  }
);

export const createDeal = api(
  { expose: true, method: "POST", path: "/api/deals" },
  async (req: {
    authorization?: Header<"Authorization">;
    title: string;
    company: string;
    contactName: string;
    contactEmail: string;
    contactPhone?: string;
    stage?: PipelineStage;
    valueCents: number;
    currency?: string;
    probability?: number;
    source?: string;
    notes?: string;
    expectedCloseDate?: string;
  }): Promise<{ deal: DealDTO }> => {
    const claims = requireAuth(req.authorization, ["admin", "editor"]);
    const parsed = CreateDealSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message || "Invalid deal payload");
    }
    const data = parsed.data;
    const id = crypto.randomUUID();
    const probability = data.probability ?? STAGE_DEFAULT_PROBABILITY[data.stage];

    const row = await db.queryRow<Record<string, unknown>>`
      INSERT INTO deals (
        id, title, company, contact_name, contact_email, contact_phone,
        stage, value_cents, currency, probability, source, notes,
        expected_close_date, owner_id, created_by
      )
      VALUES (
        ${id}, ${data.title}, ${data.company}, ${data.contactName}, ${data.contactEmail}, ${data.contactPhone},
        ${data.stage}, ${data.valueCents}, ${data.currency}, ${probability}, ${data.source}, ${data.notes},
        ${data.expectedCloseDate}, ${data.ownerId ?? claims.sub}, ${claims.sub}
      )
      RETURNING *
    `;

    await db.exec`
      INSERT INTO deal_activities (id, deal_id, user_id, author_name, activity_type, content)
      VALUES (${crypto.randomUUID()}, ${id}, ${claims.sub}, ${claims.fullName}, ${"note"}, ${`Deal created in stage "${data.stage}"`})
    `;

    await dealEventsTopic.publish({
      eventId: crypto.randomUUID(),
      dealId: id,
      action: "created",
      actorId: claims.sub,
      actorEmail: claims.email,
      toStage: data.stage,
      timestamp: new Date().toISOString()
    });

    return { deal: mapDealRow(row!) };
  }
);

export const updateDeal = api(
  { expose: true, method: "PATCH", path: "/api/deals/:id" },
  async (req: {
    authorization?: Header<"Authorization">;
    id: string;
    title?: string;
    company?: string;
    contactName?: string;
    contactEmail?: string;
    contactPhone?: string;
    stage?: PipelineStage;
    valueCents?: number;
    currency?: string;
    probability?: number;
    source?: string;
    notes?: string;
    expectedCloseDate?: string;
  }): Promise<{ deal: DealDTO }> => {
    const claims = requireAuth(req.authorization, ["admin", "editor"]);
    const { id, authorization: _auth, ...patch } = req;
    const parsed = UpdateDealSchema.safeParse(patch);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message || "Invalid update payload");
    }

    const existing = await db.queryRow<Record<string, unknown>>`SELECT * FROM deals WHERE id = ${id}`;
    if (!existing) {
      throw APIError.notFound("Deal not found");
    }

    const current = mapDealRow(existing);
    const nextStage = parsed.data.stage ?? current.stage;
    const stageChanged = nextStage !== current.stage;
    const nextProb =
      parsed.data.probability ??
      (stageChanged ? STAGE_DEFAULT_PROBABILITY[nextStage] : current.probability);

    const updated = await db.queryRow<Record<string, unknown>>`
      UPDATE deals SET
        title = ${parsed.data.title ?? current.title},
        company = ${parsed.data.company ?? current.company},
        contact_name = ${parsed.data.contactName ?? current.contactName},
        contact_email = ${parsed.data.contactEmail ?? current.contactEmail},
        contact_phone = ${parsed.data.contactPhone ?? current.contactPhone},
        stage = ${nextStage},
        value_cents = ${parsed.data.valueCents ?? current.valueCents},
        currency = ${parsed.data.currency ?? current.currency},
        probability = ${nextProb},
        source = ${parsed.data.source ?? current.source},
        notes = ${parsed.data.notes ?? current.notes},
        expected_close_date = ${parsed.data.expectedCloseDate ?? current.expectedCloseDate},
        updated_at = NOW()
      WHERE id = ${id}
      RETURNING *
    `;

    if (stageChanged) {
      await db.exec`
        INSERT INTO deal_activities (id, deal_id, user_id, author_name, activity_type, content, metadata_json)
        VALUES (
          ${crypto.randomUUID()}, ${id}, ${claims.sub}, ${claims.fullName}, ${"stage_change"},
          ${`Stage moved from ${current.stage} to ${nextStage}`},
          ${JSON.stringify({ from: current.stage, to: nextStage })}
        )
      `;
    }

    await dealEventsTopic.publish({
      eventId: crypto.randomUUID(),
      dealId: id,
      action: stageChanged ? "stage_changed" : "updated",
      actorId: claims.sub,
      actorEmail: claims.email,
      fromStage: current.stage,
      toStage: nextStage,
      timestamp: new Date().toISOString()
    });

    return { deal: mapDealRow(updated!) };
  }
);

export const deleteDeal = api(
  { expose: true, method: "DELETE", path: "/api/deals/:id" },
  async (req: { authorization?: Header<"Authorization">; id: string }): Promise<{ deleted: boolean }> => {
    const claims = requireAuth(req.authorization, ["admin"]);
    const existing = await db.queryRow<{ id: string }>`SELECT id FROM deals WHERE id = ${req.id}`;
    if (!existing) {
      throw APIError.notFound("Deal not found");
    }
    await db.exec`DELETE FROM deals WHERE id = ${req.id}`;
    await dealEventsTopic.publish({
      eventId: crypto.randomUUID(),
      dealId: req.id,
      action: "deleted",
      actorId: claims.sub,
      actorEmail: claims.email,
      timestamp: new Date().toISOString()
    });
    return { deleted: true };
  }
);

export const addDealActivity = api(
  { expose: true, method: "POST", path: "/api/deals/:id/activities" },
  async (req: {
    authorization?: Header<"Authorization">;
    id: string;
    activityType?: "note" | "call" | "email" | "meeting";
    content: string;
  }): Promise<{ activityId: string }> => {
    const claims = requireAuth(req.authorization, ["admin", "editor"]);
    const parsed = CreateActivitySchema.safeParse({
      activityType: req.activityType,
      content: req.content
    });
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message || "Invalid activity payload");
    }

    const existing = await db.queryRow<{ id: string }>`SELECT id FROM deals WHERE id = ${req.id}`;
    if (!existing) {
      throw APIError.notFound("Deal not found");
    }

    const activityId = crypto.randomUUID();
    await db.exec`
      INSERT INTO deal_activities (id, deal_id, user_id, author_name, activity_type, content)
      VALUES (${activityId}, ${req.id}, ${claims.sub}, ${claims.fullName}, ${parsed.data.activityType}, ${parsed.data.content})
    `;
    await db.exec`UPDATE deals SET updated_at = NOW() WHERE id = ${req.id}`;
    return { activityId };
  }
);

export const inboundLeadWebhook = api.raw(
  { expose: true, method: "POST", path: "/api/webhooks/inbound-lead" },
  async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const rawBody = Buffer.concat(chunks).toString("utf8");
    const sigHeader = req.headers["x-webhook-signature"];
    const tsHeader = req.headers["x-webhook-timestamp"];
    const signature = Array.isArray(sigHeader) ? sigHeader[0] : sigHeader;
    const timestamp = Array.isArray(tsHeader) ? tsHeader[0] : tsHeader;

    const validSig = verifyWebhookSignature(rawBody, signature, getWebhookSecret(), timestamp);
    if (!validSig) {
      await db.exec`
        INSERT INTO webhook_events (id, direction, event_type, source, signature_valid, status, http_status, payload_json, error_message)
        VALUES (${crypto.randomUUID()}, ${"inbound"}, ${"lead.capture"}, ${"external"}, ${false}, ${"rejected"}, ${401}, ${rawBody || "{}"}, ${"Invalid HMAC-SHA256 signature"})
      `;
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid HMAC-SHA256 webhook signature" }));
      return;
    }

    let bodyJson: unknown;
    try {
      bodyJson = JSON.parse(rawBody);
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid JSON payload" }));
      return;
    }

    const parsed = InboundLeadWebhookSchema.safeParse(bodyJson);
    if (!parsed.success) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: parsed.error.issues[0]?.message || "Validation error" }));
      return;
    }

    const dealId = crypto.randomUUID();
    const webhookId = crypto.randomUUID();
    const lead = parsed.data;
    const title = lead.title || `${lead.company} — Inbound Lead`;

    await db.exec`
      INSERT INTO deals (id, title, company, contact_name, contact_email, contact_phone, stage, value_cents, probability, source, notes)
      VALUES (${dealId}, ${title}, ${lead.company}, ${lead.contactName}, ${lead.contactEmail}, ${lead.contactPhone}, ${"new"}, ${lead.estimatedValueCents}, ${15}, ${lead.source}, ${lead.notes})
    `;
    await db.exec`
      INSERT INTO webhook_events (id, direction, event_type, source, signature_valid, status, http_status, payload_json, deal_id)
      VALUES (${webhookId}, ${"inbound"}, ${"lead.capture"}, ${lead.source}, ${true}, ${"accepted"}, ${202}, ${rawBody}, ${dealId})
    `;

    res.writeHead(202, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ status: "accepted", dealId, webhookEventId: webhookId }));
  }
);
