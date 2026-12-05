import crypto from "node:crypto";
import { api, APIError, Gateway, type Header } from "encore.dev/api";
import { authHandler } from "encore.dev/auth";
import { billingDb } from "../core/db.ts";
import {
  getSecurityConfig,
  hashPassword,
  signToken,
  verifyPassword,
  verifyToken,
  type UserRole
} from "../shared/security.ts";
import { LoginSchema, RegisterSchema } from "../shared/schemas.ts";

interface AuthParams {
  authorization: Header<"Authorization">;
}

export interface AuthData {
  userID: string;
  email: string;
  name: string;
  role: UserRole;
}

export const bearerAuthHandler = authHandler<AuthParams, AuthData>(async (params) => {
  const header = params.authorization ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) return null;
  const cfg = getSecurityConfig();
  const payload = verifyToken(token, cfg.jwtSecret);
  if (!payload) return null;
  return {
    userID: payload.sub,
    email: payload.email,
    name: payload.name,
    role: payload.role
  };
});

export const gateway = new Gateway({ authHandler: bearerAuthHandler });

export function extractActorFromHeader(authorization?: string): AuthData {
  const token = authorization?.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
  if (!token) {
    throw APIError.unauthenticated("Missing bearer token");
  }
  const payload = verifyToken(token, getSecurityConfig().jwtSecret);
  if (!payload) {
    throw APIError.unauthenticated("Invalid or expired token");
  }
  return {
    userID: payload.sub,
    email: payload.email,
    name: payload.name,
    role: payload.role
  };
}

export interface RegisterRequest {
  email: string;
  name: string;
  password: string;
}

export interface AuthResponse {
  token: string;
  user: {
    id: string;
    email: string;
    name: string;
    role: UserRole;
  };
}

export const register = api(
  { expose: true, method: "POST", path: "/api/auth/register" },
  async (req: RegisterRequest): Promise<AuthResponse> => {
    const parsed = RegisterSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid registration input");
    }

    const email = parsed.data.email.toLowerCase();
    const existing = await billingDb.queryRow<{ id: string }>`
      SELECT id FROM users WHERE email = ${email}
    `;
    if (existing) {
      throw APIError.alreadyExists("Account with this email already exists");
    }

    const countRow = await billingDb.queryRow<{ cnt: string }>`
      SELECT COUNT(*)::text AS cnt FROM users
    `;
    const isFirstUser = Number(countRow?.cnt ?? "0") === 0;
    const role: UserRole = isFirstUser ? "admin" : "viewer";
    const id = `usr_${crypto.randomUUID().slice(0, 12)}`;
    const passHash = hashPassword(parsed.data.password);

    await billingDb.exec`
      INSERT INTO users (id, email, name, password_hash, role)
      VALUES (${id}, ${email}, ${parsed.data.name}, ${passHash}, ${role})
    `;

    const cfg = getSecurityConfig();
    const token = signToken({ id, email, name: parsed.data.name, role }, cfg.jwtSecret, cfg.tokenTtlSec);
    return {
      token,
      user: { id, email, name: parsed.data.name, role }
    };
  }
);

export interface LoginRequest {
  email: string;
  password: string;
}

export const login = api(
  { expose: true, method: "POST", path: "/api/auth/login" },
  async (req: LoginRequest): Promise<AuthResponse> => {
    const parsed = LoginSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument("Invalid login credentials payload");
    }

    const email = parsed.data.email.toLowerCase();
    const row = await billingDb.queryRow<{
      id: string;
      email: string;
      name: string;
      password_hash: string;
      role: UserRole;
    }>`
      SELECT id, email, name, password_hash, role FROM users WHERE email = ${email}
    `;

    if (!row || !verifyPassword(parsed.data.password, row.password_hash)) {
      throw APIError.unauthenticated("Invalid email or password");
    }

    const cfg = getSecurityConfig();
    const token = signToken(
      { id: row.id, email: row.email, name: row.name, role: row.role },
      cfg.jwtSecret,
      cfg.tokenTtlSec
    );

    return {
      token,
      user: { id: row.id, email: row.email, name: row.name, role: row.role }
    };
  }
);

export const me = api(
  { expose: true, auth: true, method: "GET", path: "/api/auth/me" },
  async (req: { authorization: Header<"Authorization"> }): Promise<{ user: AuthData }> => {
    const actor = extractActorFromHeader(req.authorization);
    return { user: actor };
  }
);
