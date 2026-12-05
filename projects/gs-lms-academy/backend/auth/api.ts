import crypto from "node:crypto";
import { api, APIError, Header } from "encore.dev/api";
import { authHandler } from "encore.dev/auth";
import { lmsDb } from "../core/db";
import {
  getJwtSecret,
  hashPassword,
  hasRequiredRole,
  Role,
  signJwt,
  verifyJwt,
  verifyPassword
} from "../shared/security";
import {
  LoginSchema,
  RegisterSchema,
  UpdateUserRoleSchema
} from "../shared/validation";

export interface AuthParams {
  authorization?: Header<"Authorization">;
}

export interface AuthData {
  userID: string;
  email: string;
  fullName: string;
  role: Role;
}

export const gatewayAuth = authHandler<AuthParams, AuthData>(async (params) => {
  const header = params.authorization ?? "";
  if (!header.startsWith("Bearer ")) {
    throw APIError.unauthenticated("Missing Bearer authorization token");
  }
  const token = header.slice(7).trim();
  const claims = verifyJwt(token, getJwtSecret());
  if (!claims) {
    throw APIError.unauthenticated("Invalid or expired token");
  }
  return {
    userID: claims.sub,
    email: claims.email,
    fullName: claims.fullName,
    role: claims.role
  };
});

export function requireAuthHeader(authorization?: string): AuthData {
  if (!authorization || !authorization.startsWith("Bearer ")) {
    throw APIError.unauthenticated("Authentication required");
  }
  const claims = verifyJwt(authorization.slice(7).trim(), getJwtSecret());
  if (!claims) {
    throw APIError.unauthenticated("Invalid or expired session token");
  }
  return {
    userID: claims.sub,
    email: claims.email,
    fullName: claims.fullName,
    role: claims.role
  };
}

export interface RegisterRequest {
  email: string;
  fullName: string;
  password: string;
}

export interface AuthUserDTO {
  id: string;
  email: string;
  fullName: string;
  role: Role;
  createdAt: string;
}

export interface AuthResponse {
  token: string;
  user: AuthUserDTO;
}

export const register = api<RegisterRequest, AuthResponse>(
  { method: "POST", path: "/api/auth/register", expose: true },
  async (req) => {
    const parsed = RegisterSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid payload");
    }

    const email = parsed.data.email.toLowerCase();
    const existing = await lmsDb.queryRow<{ id: string }>`
      SELECT id FROM users WHERE email = ${email}
    `;
    if (existing) {
      throw APIError.alreadyExists("Account with this email already exists");
    }

    const id = crypto.randomUUID();
    const role: Role = "viewer";
    const passwordHash = hashPassword(parsed.data.password);
    const now = new Date().toISOString();

    await lmsDb.exec`
      INSERT INTO users (id, email, full_name, role, password_hash, created_at, updated_at)
      VALUES (${id}, ${email}, ${parsed.data.fullName}, ${role}, ${passwordHash}, ${now}, ${now})
    `;

    const token = signJwt({
      sub: id,
      email,
      fullName: parsed.data.fullName,
      role
    });

    return {
      token,
      user: {
        id,
        email,
        fullName: parsed.data.fullName,
        role,
        createdAt: now
      }
    };
  }
);

export interface LoginRequest {
  email: string;
  password: string;
}

export const login = api<LoginRequest, AuthResponse>(
  { method: "POST", path: "/api/auth/login", expose: true },
  async (req) => {
    const parsed = LoginSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument("Email and password are required");
    }

    const email = parsed.data.email.toLowerCase();
    const row = await lmsDb.queryRow<{
      id: string;
      email: string;
      full_name: string;
      role: Role;
      password_hash: string;
      created_at: string;
    }>`
      SELECT id, email, full_name, role, password_hash, created_at
      FROM users WHERE email = ${email}
    `;

    if (!row || !verifyPassword(parsed.data.password, row.password_hash)) {
      throw APIError.unauthenticated("Invalid email or password");
    }

    const token = signJwt({
      sub: row.id,
      email: row.email,
      fullName: row.full_name,
      role: row.role
    });

    return {
      token,
      user: {
        id: row.id,
        email: row.email,
        fullName: row.full_name,
        role: row.role,
        createdAt: row.created_at
      }
    };
  }
);

export const me = api<{ authorization?: Header<"Authorization"> }, { user: AuthUserDTO }>(
  { method: "GET", path: "/api/auth/me", expose: true },
  async (req) => {
    const auth = requireAuthHeader(req.authorization);
    const row = await lmsDb.queryRow<{
      id: string;
      email: string;
      full_name: string;
      role: Role;
      created_at: string;
    }>`
      SELECT id, email, full_name, role, created_at FROM users WHERE id = ${auth.userID}
    `;
    if (!row) {
      throw APIError.notFound("User account not found");
    }
    return {
      user: {
        id: row.id,
        email: row.email,
        fullName: row.full_name,
        role: row.role,
        createdAt: row.created_at
      }
    };
  }
);

export const updateUserRole = api<
  { id: string; role: Role; authorization?: Header<"Authorization"> },
  { user: AuthUserDTO }
>(
  { method: "PATCH", path: "/api/auth/users/:id/role", expose: true },
  async (req) => {
    const auth = requireAuthHeader(req.authorization);
    if (!hasRequiredRole(auth.role, ["admin"])) {
      throw APIError.permissionDenied("Only administrators may change user roles");
    }
    const parsed = UpdateUserRoleSchema.safeParse({ role: req.role });
    if (!parsed.success) {
      throw APIError.invalidArgument("Invalid role");
    }
    const now = new Date().toISOString();
    await lmsDb.exec`
      UPDATE users SET role = ${parsed.data.role}, updated_at = ${now} WHERE id = ${req.id}
    `;
    const updated = await lmsDb.queryRow<{
      id: string;
      email: string;
      full_name: string;
      role: Role;
      created_at: string;
    }>`
      SELECT id, email, full_name, role, created_at FROM users WHERE id = ${req.id}
    `;
    if (!updated) {
      throw APIError.notFound("User not found");
    }
    return {
      user: {
        id: updated.id,
        email: updated.email,
        fullName: updated.full_name,
        role: updated.role,
        createdAt: updated.created_at
      }
    };
  }
);
