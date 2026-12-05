import crypto from "node:crypto";
import { api, APIError, Gateway, Header } from "encore.dev/api";
import { authHandler } from "encore.dev/auth";
import { db } from "../core/db.ts";
import {
  LoginSchema,
  RegisterSchema,
  UpdateUserRoleSchema,
} from "../shared/schemas.ts";
import {
  hashPassword,
  hasRole,
  type JwtClaims,
  type Role,
  signJwt,
  verifyJwt,
  verifyPassword,
} from "../shared/security.ts";

export interface AuthParams {
  authorization: Header<"Authorization">;
}

export interface AuthData {
  userID: string;
  email: string;
  name: string;
  role: Role;
}

function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (secret && secret.length >= 16) {
    return secret;
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("JWT_SECRET must be configured with at least 16 characters in production");
  }
  return "dev-ephemeral-jwt-secret-change-me";
}

export function requireBearerUser(authorization?: string, allowedRoles?: readonly Role[]): JwtClaims {
  if (!authorization || !authorization.startsWith("Bearer ")) {
    throw APIError.unauthenticated("Missing or malformed Authorization header");
  }
  const token = authorization.slice("Bearer ".length).trim();
  const claims = verifyJwt(token, getJwtSecret());
  if (!claims) {
    throw APIError.unauthenticated("Invalid or expired session token");
  }
  if (allowedRoles && !hasRole(claims.role, allowedRoles)) {
    throw APIError.permissionDenied("Insufficient role permissions");
  }
  return claims;
}

export const auth = authHandler<AuthParams, AuthData>(async (params) => {
  const claims = requireBearerUser(params.authorization);
  return {
    userID: claims.sub,
    email: claims.email,
    name: claims.name,
    role: claims.role,
  };
});

export const gateway = new Gateway({ authHandler: auth });

interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  role: Role;
  department: string;
  created_at: string;
}

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  department: string;
  created_at: string;
}

export interface AuthResponse {
  token: string;
  user: PublicUser;
}

export const register = api(
  { expose: true, method: "POST", path: "/api/auth/register" },
  async (body: {
    email: string;
    name: string;
    password: string;
    department?: string;
  }): Promise<AuthResponse> => {
    const parsed = RegisterSchema.safeParse(body);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid registration payload");
    }
    const email = parsed.data.email.toLowerCase();
    const existing = await db.queryRow<{ id: string }>`
      SELECT id FROM users WHERE email = ${email}
    `;
    if (existing) {
      throw APIError.alreadyExists("An account with this email already exists");
    }
    const id = crypto.randomUUID();
    const passwordHash = hashPassword(parsed.data.password);
    const role: Role = "viewer";
    const now = new Date().toISOString();

    await db.exec`
      INSERT INTO users (id, email, name, password_hash, role, department, created_at, updated_at)
      VALUES (${id}, ${email}, ${parsed.data.name}, ${passwordHash}, ${role}, ${parsed.data.department}, ${now}, ${now})
    `;

    const token = signJwt({ sub: id, email, name: parsed.data.name, role }, getJwtSecret());
    return {
      token,
      user: {
        id,
        email,
        name: parsed.data.name,
        role,
        department: parsed.data.department,
        created_at: now,
      },
    };
  }
);

export const login = api(
  { expose: true, method: "POST", path: "/api/auth/login" },
  async (body: { email: string; password: string }): Promise<AuthResponse> => {
    const parsed = LoginSchema.safeParse(body);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid login payload");
    }
    const email = parsed.data.email.toLowerCase();
    const user = await db.queryRow<UserRow>`
      SELECT id, email, name, password_hash, role, department, created_at
      FROM users WHERE email = ${email}
    `;
    if (!user || !verifyPassword(parsed.data.password, user.password_hash)) {
      throw APIError.unauthenticated("Invalid email or password");
    }
    const token = signJwt(
      { sub: user.id, email: user.email, name: user.name, role: user.role },
      getJwtSecret()
    );
    return {
      token,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        department: user.department,
        created_at: String(user.created_at),
      },
    };
  }
);

export const me = api(
  { expose: true, method: "GET", path: "/api/auth/me" },
  async (params: { authorization?: Header<"Authorization"> }): Promise<{ user: PublicUser }> => {
    const claims = requireBearerUser(params.authorization);
    const user = await db.queryRow<UserRow>`
      SELECT id, email, name, password_hash, role, department, created_at
      FROM users WHERE id = ${claims.sub}
    `;
    if (!user) {
      throw APIError.notFound("User account not found");
    }
    return {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        department: user.department,
        created_at: String(user.created_at),
      },
    };
  }
);

export const listUsers = api(
  { expose: true, method: "GET", path: "/api/auth/users" },
  async (params: { authorization?: Header<"Authorization"> }): Promise<{ users: PublicUser[] }> => {
    requireBearerUser(params.authorization, ["admin"]);
    const rows: PublicUser[] = [];
    for await (const row of db.query<UserRow>`
      SELECT id, email, name, password_hash, role, department, created_at
      FROM users ORDER BY created_at DESC
    `) {
      rows.push({
        id: row.id,
        email: row.email,
        name: row.name,
        role: row.role,
        department: row.department,
        created_at: String(row.created_at),
      });
    }
    return { users: rows };
  }
);

export const updateUserRole = api(
  { expose: true, method: "PATCH", path: "/api/auth/users/:id/role" },
  async (params: {
    id: string;
    role: Role;
    authorization?: Header<"Authorization">;
  }): Promise<{ user: PublicUser }> => {
    requireBearerUser(params.authorization, ["admin"]);
    const parsed = UpdateUserRoleSchema.safeParse({ role: params.role });
    if (!parsed.success) {
      throw APIError.invalidArgument("Invalid role");
    }
    const now = new Date().toISOString();
    await db.exec`
      UPDATE users SET role = ${parsed.data.role}, updated_at = ${now} WHERE id = ${params.id}
    `;
    const updated = await db.queryRow<UserRow>`
      SELECT id, email, name, password_hash, role, department, created_at
      FROM users WHERE id = ${params.id}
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
        department: updated.department,
        created_at: String(updated.created_at),
      },
    };
  }
);
