import crypto from "node:crypto";
import { api, APIError, Header } from "encore.dev/api";
import { vaultDb } from "../core/db";
import {
  hashPassword,
  hasRole,
  Role,
  signJwt,
  verifyJwt,
  verifyPassword
} from "../shared/security";
import { loginSchema, registerSchema, updateUserRoleSchema } from "../shared/validation";

function getJwtSecret(): string {
  return process.env.JWT_SECRET || "dev-only-ephemeral-secret-change-in-production";
}

export interface AuthUserView {
  id: string;
  email: string;
  name: string;
  role: Role;
  createdAt: string;
}

export interface AuthResponse {
  token: string;
  user: AuthUserView;
}

export function requireAuthHeader(authorization?: string) {
  if (!authorization || !authorization.startsWith("Bearer ")) {
    throw APIError.unauthenticated("Missing or malformed Bearer token");
  }
  const token = authorization.slice("Bearer ".length).trim();
  const claims = verifyJwt(token, getJwtSecret());
  if (!claims) {
    throw APIError.unauthenticated("Invalid or expired authentication token");
  }
  return claims;
}

export const register = api(
  { method: "POST", path: "/api/auth/register", expose: true },
  async (params: { email: string; name: string; password: string }): Promise<AuthResponse> => {
    const parsed = registerSchema.safeParse(params);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues.map((i) => i.message).join("; "));
    }

    const email = parsed.data.email.toLowerCase();
    const existing = await vaultDb.queryRow<{ id: string }>`
      SELECT id FROM users WHERE email = ${email}
    `;
    if (existing) {
      throw APIError.alreadyExists("An account with this email already exists");
    }

    const countRow = await vaultDb.queryRow<{ total: string }>`
      SELECT COUNT(*)::text AS total FROM users
    `;
    const isFirstUser = Number(countRow?.total ?? "0") === 0;
    const role: Role = isFirstUser ? "admin" : "viewer";

    const id = `usr_${crypto.randomUUID()}`;
    const passwordHash = hashPassword(parsed.data.password);
    const createdAt = new Date().toISOString();

    await vaultDb.exec`
      INSERT INTO users (id, email, name, password_hash, role, created_at, updated_at)
      VALUES (${id}, ${email}, ${parsed.data.name}, ${passwordHash}, ${role}, ${createdAt}, ${createdAt})
    `;

    const token = signJwt({ sub: id, email, name: parsed.data.name, role }, getJwtSecret());
    return {
      token,
      user: { id, email, name: parsed.data.name, role, createdAt }
    };
  }
);

export const login = api(
  { method: "POST", path: "/api/auth/login", expose: true },
  async (params: { email: string; password: string }): Promise<AuthResponse> => {
    const parsed = loginSchema.safeParse(params);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues.map((i) => i.message).join("; "));
    }

    const email = parsed.data.email.toLowerCase();
    const row = await vaultDb.queryRow<{
      id: string;
      email: string;
      name: string;
      password_hash: string;
      role: Role;
      created_at: string;
    }>`
      SELECT id, email, name, password_hash, role, created_at::text
      FROM users
      WHERE email = ${email}
    `;

    if (!row || !verifyPassword(parsed.data.password, row.password_hash)) {
      throw APIError.unauthenticated("Invalid email or password");
    }

    const token = signJwt(
      { sub: row.id, email: row.email, name: row.name, role: row.role },
      getJwtSecret()
    );
    return {
      token,
      user: {
        id: row.id,
        email: row.email,
        name: row.name,
        role: row.role,
        createdAt: row.created_at
      }
    };
  }
);

export const me = api(
  { method: "GET", path: "/api/auth/me", expose: true },
  async (params: { authorization?: Header<"Authorization"> }): Promise<{ user: AuthUserView }> => {
    const claims = requireAuthHeader(params.authorization);
    const row = await vaultDb.queryRow<{
      id: string;
      email: string;
      name: string;
      role: Role;
      created_at: string;
    }>`
      SELECT id, email, name, role, created_at::text FROM users WHERE id = ${claims.sub}
    `;
    if (!row) {
      throw APIError.notFound("Authenticated user no longer exists");
    }
    return {
      user: {
        id: row.id,
        email: row.email,
        name: row.name,
        role: row.role,
        createdAt: row.created_at
      }
    };
  }
);

export const listUsers = api(
  { method: "GET", path: "/api/users", expose: true },
  async (params: { authorization?: Header<"Authorization"> }): Promise<{ users: AuthUserView[] }> => {
    const claims = requireAuthHeader(params.authorization);
    if (!hasRole(claims.role, ["admin"])) {
      throw APIError.permissionDenied("Admin role required to view user directory");
    }
    const users: AuthUserView[] = [];
    for await (const row of vaultDb.query<{
      id: string;
      email: string;
      name: string;
      role: Role;
      created_at: string;
    }>`SELECT id, email, name, role, created_at::text FROM users ORDER BY created_at ASC`) {
      users.push({
        id: row.id,
        email: row.email,
        name: row.name,
        role: row.role,
        createdAt: row.created_at
      });
    }
    return { users };
  }
);

export const updateUserRole = api(
  { method: "PATCH", path: "/api/users/:id/role", expose: true },
  async (params: {
    id: string;
    role: Role;
    authorization?: Header<"Authorization">;
  }): Promise<{ user: AuthUserView }> => {
    const claims = requireAuthHeader(params.authorization);
    if (!hasRole(claims.role, ["admin"])) {
      throw APIError.permissionDenied("Admin role required to change user roles");
    }
    const parsed = updateUserRoleSchema.safeParse({ role: params.role });
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues.map((i) => i.message).join("; "));
    }

    const updated = await vaultDb.queryRow<{
      id: string;
      email: string;
      name: string;
      role: Role;
      created_at: string;
    }>`
      UPDATE users
      SET role = ${parsed.data.role}, updated_at = NOW()
      WHERE id = ${params.id}
      RETURNING id, email, name, role, created_at::text
    `;
    if (!updated) {
      throw APIError.notFound("User not found");
    }
    return {
      user: {
        id: updated.id,
        email: updated.email,
        name: updated.name,
        role: updated.role,
        createdAt: updated.created_at
      }
    };
  }
);
