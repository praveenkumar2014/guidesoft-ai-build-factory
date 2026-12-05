import crypto from "node:crypto";
import { api, APIError, Header } from "encore.dev/api";
import { pulseDb } from "../core/db.ts";
import {
  hashPassword,
  verifyPassword,
  signJwt,
  verifyJwt,
  hasRequiredRole,
  type Role
} from "../shared/security.ts";
import { registerSchema, loginSchema, updateRoleSchema } from "../shared/validation.ts";

function getJwtSecret(): string {
  return process.env.JWT_SECRET ?? "encore-dev-jwt-secret-gs-devops-pulse";
}

export const registerUser = api(
  { expose: true, method: "POST", path: "/api/auth/register" },
  async (params: { email: string; name: string; password: string }) => {
    const parsed = registerSchema.safeParse(params);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid registration payload");
    }
    const emailLower = parsed.data.email.toLowerCase();
    const existing = await pulseDb.queryRow<{ id: string }>`SELECT id FROM users WHERE email = ${emailLower}`;
    if (existing) {
      throw APIError.alreadyExists("Email already registered");
    }
    const countRow = await pulseDb.queryRow<{ cnt: number }>`SELECT COUNT(*)::int as cnt FROM users`;
    const role: Role = (countRow?.cnt ?? 0) === 0 ? "admin" : "viewer";
    const id = crypto.randomUUID();
    const passwordHash = hashPassword(parsed.data.password);

    await pulseDb.exec`
      INSERT INTO users (id, email, name, password_hash, role)
      VALUES (${id}, ${emailLower}, ${parsed.data.name}, ${passwordHash}, ${role})
    `;

    const token = signJwt({ sub: id, email: emailLower, name: parsed.data.name, role }, getJwtSecret());
    return {
      token,
      user: { id, email: emailLower, name: parsed.data.name, role }
    };
  }
);

export const loginUser = api(
  { expose: true, method: "POST", path: "/api/auth/login" },
  async (params: { email: string; password: string }) => {
    const parsed = loginSchema.safeParse(params);
    if (!parsed.success) {
      throw APIError.invalidArgument("Valid email and password are required");
    }
    const emailLower = parsed.data.email.toLowerCase();
    const userRow = await pulseDb.queryRow<{ id: string; email: string; name: string; password_hash: string; role: Role }>`
      SELECT id, email, name, password_hash, role FROM users WHERE email = ${emailLower}
    `;
    if (!userRow || !verifyPassword(parsed.data.password, userRow.password_hash)) {
      throw APIError.unauthenticated("Invalid email or password");
    }
    const token = signJwt({ sub: userRow.id, email: userRow.email, name: userRow.name, role: userRow.role }, getJwtSecret());
    return {
      token,
      user: { id: userRow.id, email: userRow.email, name: userRow.name, role: userRow.role }
    };
  }
);

export const getMe = api(
  { expose: true, method: "GET", path: "/api/auth/me" },
  async (params: { authorization?: Header<"Authorization"> }) => {
    const auth = params.authorization;
    if (!auth || !auth.startsWith("Bearer ")) {
      throw APIError.unauthenticated("Authentication required");
    }
    const claims = verifyJwt(auth.slice(7).trim(), getJwtSecret());
    if (!claims) {
      throw APIError.unauthenticated("Invalid token");
    }
    return {
      user: {
        id: claims.sub,
        email: claims.email,
        name: claims.name,
        role: claims.role
      }
    };
  }
);

export const updateUserRole = api(
  { expose: true, method: "PATCH", path: "/api/auth/users/:id/role" },
  async (params: { authorization?: Header<"Authorization">; id: string; role: Role }) => {
    const auth = params.authorization;
    if (!auth || !auth.startsWith("Bearer ")) {
      throw APIError.unauthenticated("Authentication required");
    }
    const claims = verifyJwt(auth.slice(7).trim(), getJwtSecret());
    if (!claims || !hasRequiredRole(claims.role, ["admin"])) {
      throw APIError.permissionDenied("Admin role required");
    }
    const parsed = updateRoleSchema.safeParse({ role: params.role });
    if (!parsed.success) {
      throw APIError.invalidArgument("Invalid role");
    }
    await pulseDb.exec`UPDATE users SET role = ${parsed.data.role} WHERE id = ${params.id}`;
    return { updated: true, id: params.id, role: parsed.data.role };
  }
);
