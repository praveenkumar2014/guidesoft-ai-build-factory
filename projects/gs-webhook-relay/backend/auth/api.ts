import crypto from "node:crypto";
import { api, APIError, Header } from "encore.dev/api";
import { db } from "../core/db";
import {
  hashPassword,
  hasRole,
  signJwt,
  verifyJwt,
  verifyPassword,
  type JwtPayload,
  type Role
} from "../shared/security";
import { loginSchema, registerSchema, updateUserRoleSchema } from "../shared/validation";

const JWT_SECRET = process.env.JWT_SECRET || "gs-webhook-relay-dev-jwt-secret-change-me";

export interface UserDto {
  id: string;
  email: string;
  name: string;
  role: Role;
  createdAt: string;
}

interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  role: Role;
  created_at: string;
}

function toUserDto(row: UserRow): UserDto {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    createdAt: new Date(row.created_at).toISOString()
  };
}

function authenticate(authorization?: Header<"Authorization">): JwtPayload {
  if (!authorization || !authorization.startsWith("Bearer ")) {
    throw APIError.unauthenticated("Missing Bearer authorization token");
  }
  const payload = verifyJwt(authorization.slice(7).trim(), JWT_SECRET);
  if (!payload) {
    throw APIError.unauthenticated("Invalid or expired JWT token");
  }
  return payload;
}

export interface RegisterParams {
  email: string;
  name: string;
  password: string;
}

export const register = api(
  { expose: true, method: "POST", path: "/api/auth/register" },
  async (params: RegisterParams): Promise<{ user: UserDto; token: string }> => {
    const parsed = registerSchema.safeParse(params);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid registration details");
    }
    const email = parsed.data.email.toLowerCase();
    const existing = await db.queryRow<{ id: string }>`SELECT id FROM users WHERE email = ${email}`;
    if (existing) {
      throw APIError.alreadyExists("Email is already registered");
    }

    const countRow = await db.queryRow<{ total: number }>`SELECT COUNT(*)::int AS total FROM users`;
    const assignedRole: Role = (countRow?.total ?? 0) === 0 ? "admin" : "viewer";

    const id = `usr_${crypto.randomUUID().slice(0, 12)}`;
    const passwordHash = hashPassword(parsed.data.password);

    await db.exec`
      INSERT INTO users (id, email, name, password_hash, role)
      VALUES (${id}, ${email}, ${parsed.data.name}, ${passwordHash}, ${assignedRole})
    `;

    const row = await db.queryRow<UserRow>`SELECT * FROM users WHERE id = ${id}`;
    if (!row) throw APIError.internal("Failed to load created user");
    const token = signJwt({ sub: row.id, email: row.email, name: row.name, role: row.role }, JWT_SECRET);
    return { user: toUserDto(row), token };
  }
);

export interface LoginParams {
  email: string;
  password: string;
}

export const login = api(
  { expose: true, method: "POST", path: "/api/auth/login" },
  async (params: LoginParams): Promise<{ user: UserDto; token: string }> => {
    const parsed = loginSchema.safeParse(params);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid credentials");
    }
    const email = parsed.data.email.toLowerCase();
    const row = await db.queryRow<UserRow>`SELECT * FROM users WHERE email = ${email}`;
    if (!row || !verifyPassword(parsed.data.password, row.password_hash)) {
      throw APIError.unauthenticated("Invalid email or password");
    }
    const token = signJwt({ sub: row.id, email: row.email, name: row.name, role: row.role }, JWT_SECRET);
    return { user: toUserDto(row), token };
  }
);

export const me = api(
  { expose: true, method: "GET", path: "/api/auth/me" },
  async (params: { authorization?: Header<"Authorization"> }): Promise<{ user: UserDto }> => {
    const claims = authenticate(params.authorization);
    const row = await db.queryRow<UserRow>`SELECT * FROM users WHERE id = ${claims.sub}`;
    if (!row) throw APIError.unauthenticated("User account not found");
    return { user: toUserDto(row) };
  }
);

export const listUsers = api(
  { expose: true, method: "GET", path: "/api/users" },
  async (params: { authorization?: Header<"Authorization"> }): Promise<{ users: UserDto[] }> => {
    const claims = authenticate(params.authorization);
    if (!hasRole(claims.role, "admin")) {
      throw APIError.permissionDenied("Admin role required");
    }
    const rows = await db.queryAll<UserRow>`SELECT * FROM users ORDER BY created_at ASC`;
    return { users: rows.map(toUserDto) };
  }
);

export const updateUserRole = api(
  { expose: true, method: "PATCH", path: "/api/users/:id/role" },
  async (params: {
    authorization?: Header<"Authorization">;
    id: string;
    role: Role;
  }): Promise<{ user: UserDto }> => {
    const claims = authenticate(params.authorization);
    if (!hasRole(claims.role, "admin")) {
      throw APIError.permissionDenied("Admin role required");
    }
    const parsed = updateUserRoleSchema.safeParse({ role: params.role });
    if (!parsed.success) {
      throw APIError.invalidArgument("Invalid role");
    }
    const existing = await db.queryRow<UserRow>`SELECT * FROM users WHERE id = ${params.id}`;
    if (!existing) throw APIError.notFound("User not found");

    await db.exec`UPDATE users SET role = ${parsed.data.role} WHERE id = ${params.id}`;
    const updated = await db.queryRow<UserRow>`SELECT * FROM users WHERE id = ${params.id}`;
    if (!updated) throw APIError.notFound("User not found");
    return { user: toUserDto(updated) };
  }
);
