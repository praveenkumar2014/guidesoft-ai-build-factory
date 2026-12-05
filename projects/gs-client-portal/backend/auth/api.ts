import { api, APIError, Header } from "encore.dev/api";
import { SQLDatabase } from "encore.dev/storage/sqldb";
import crypto from "node:crypto";
import {
  hashPassword,
  verifyPassword,
  signJwt,
  verifyJwt,
  hasRole,
  type Role,
  type TokenPayload
} from "../shared/security";
import { LoginSchema, RegisterSchema, UpdateUserRoleSchema } from "../shared/validation";

const db = SQLDatabase.named("core");

export interface AuthResponse {
  token: string;
  user: {
    id: string;
    email: string;
    fullName: string;
    company: string;
    role: Role;
    createdAt: string;
  };
}

export interface MeRequest {
  authorization: Header<"Authorization">;
}

export interface MeResponse {
  user: {
    id: string;
    email: string;
    fullName: string;
    company: string;
    role: Role;
  };
}

export function requireAuthHeader(authHeader?: string, allowedRoles?: Role[]): TokenPayload {
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    throw APIError.unauthenticated("Missing or invalid Bearer token");
  }
  const token = authHeader.slice("Bearer ".length).trim();
  const payload = verifyJwt(token);
  if (!payload) {
    throw APIError.unauthenticated("Invalid or expired authentication token");
  }
  if (allowedRoles && !hasRole(payload.role, allowedRoles)) {
    throw APIError.permissionDenied("Insufficient role permissions for this operation");
  }
  return payload;
}

export const register = api(
  { expose: true, method: "POST", path: "/api/auth/register" },
  async (req: {
    email: string;
    password: string;
    fullName: string;
    company?: string;
    role?: Role;
    authorization?: Header<"Authorization">;
  }): Promise<AuthResponse> => {
    const parsed = RegisterSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid registration data");
    }

    const { email, password, fullName, company, role } = parsed.data;
    const normalizedEmail = email.toLowerCase();

    const adminCountRow = await db.queryRow<{ count: number }>`
      SELECT COUNT(*)::int AS count FROM users WHERE role = 'admin'
    `;
    const adminCount = Number(adminCountRow?.count ?? 0);

    let effectiveRole: Role = role;
    if (role === "admin" && adminCount > 0) {
      requireAuthHeader(req.authorization, ["admin"]);
    }
    if (adminCount === 0 && !req.role) {
      effectiveRole = "admin";
    }

    const existing = await db.queryRow<{ id: string }>`
      SELECT id FROM users WHERE email = ${normalizedEmail}
    `;
    if (existing) {
      throw APIError.alreadyExists("An account with this email already exists");
    }

    const id = `usr_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    const passwordHash = hashPassword(password);

    await db.exec`
      INSERT INTO users (id, email, full_name, company, role, password_hash, created_at, updated_at)
      VALUES (${id}, ${normalizedEmail}, ${fullName}, ${company}, ${effectiveRole}, ${passwordHash}, ${now}, ${now})
    `;

    const token = signJwt({
      sub: id,
      email: normalizedEmail,
      fullName,
      company,
      role: effectiveRole
    });

    return {
      token,
      user: {
        id,
        email: normalizedEmail,
        fullName,
        company,
        role: effectiveRole,
        createdAt: now
      }
    };
  }
);

export const login = api(
  { expose: true, method: "POST", path: "/api/auth/login" },
  async (req: { email: string; password: string }): Promise<AuthResponse> => {
    const parsed = LoginSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument("Invalid login credentials format");
    }

    const email = parsed.data.email.toLowerCase();
    const row = await db.queryRow<{
      id: string;
      email: string;
      full_name: string;
      company: string;
      role: Role;
      password_hash: string;
      created_at: string;
    }>`
      SELECT id, email, full_name, company, role, password_hash, created_at::text AS created_at
      FROM users WHERE email = ${email}
    `;

    if (!row || !verifyPassword(parsed.data.password, row.password_hash)) {
      throw APIError.unauthenticated("Invalid email or password");
    }

    const token = signJwt({
      sub: row.id,
      email: row.email,
      fullName: row.full_name,
      company: row.company,
      role: row.role
    });

    return {
      token,
      user: {
        id: row.id,
        email: row.email,
        fullName: row.full_name,
        company: row.company,
        role: row.role,
        createdAt: row.created_at
      }
    };
  }
);

export const me = api(
  { expose: true, method: "GET", path: "/api/auth/me" },
  async (req: MeRequest): Promise<MeResponse> => {
    const actor = requireAuthHeader(req.authorization);
    return {
      user: {
        id: actor.sub,
        email: actor.email,
        fullName: actor.fullName,
        company: actor.company,
        role: actor.role
      }
    };
  }
);

export const updateUserRole = api(
  { expose: true, method: "PATCH", path: "/api/users/:id/role" },
  async (req: {
    id: string;
    role: Role;
    authorization: Header<"Authorization">;
  }): Promise<{ id: string; role: Role }> => {
    requireAuthHeader(req.authorization, ["admin"]);
    const parsed = UpdateUserRoleSchema.safeParse({ role: req.role });
    if (!parsed.success) {
      throw APIError.invalidArgument("Invalid role");
    }
    const existing = await db.queryRow<{ id: string }>`SELECT id FROM users WHERE id = ${req.id}`;
    if (!existing) {
      throw APIError.notFound("User not found");
    }
    const now = new Date().toISOString();
    await db.exec`
      UPDATE users SET role = ${parsed.data.role}, updated_at = ${now} WHERE id = ${req.id}
    `;
    return { id: req.id, role: parsed.data.role };
  }
);
