import crypto from "node:crypto";
import { api, APIError, type Header } from "encore.dev/api";
import { erpDb } from "../core/db.ts";
import {
  hashPassword,
  verifyPassword,
  signJwt,
  verifyJwt,
  hasRole
} from "../shared/security.ts";
import {
  registerSchema,
  loginSchema,
  roleUpdateSchema,
  formatZodError
} from "../shared/validation.ts";
import type { JwtClaims, PublicUser, UserRole } from "../shared/types.ts";

let runtimeFallbackJwtSecret: string | null = null;

export function getJwtSecret(): string {
  const envSecret = process.env.JWT_SECRET;
  if (envSecret && envSecret.length >= 16) {
    return envSecret;
  }
  if (!runtimeFallbackJwtSecret) {
    runtimeFallbackJwtSecret = crypto.randomBytes(32).toString("hex");
  }
  return runtimeFallbackJwtSecret;
}

export function requireAuth(
  authorization: string | undefined,
  minimumRole: UserRole = "viewer"
): JwtClaims {
  if (!authorization || !authorization.startsWith("Bearer ")) {
    throw APIError.unauthenticated("Missing or malformed Authorization Bearer token");
  }
  const token = authorization.slice("Bearer ".length).trim();
  const claims = verifyJwt(token, getJwtSecret());
  if (!claims) {
    throw APIError.unauthenticated("Invalid or expired session token");
  }
  if (!hasRole(claims.role, minimumRole)) {
    throw APIError.permissionDenied(
      `Role '${claims.role}' lacks required '${minimumRole}' permission`
    );
  }
  return claims;
}

interface RegisterRequest {
  email: string;
  name: string;
  password: string;
}

interface LoginRequest {
  email: string;
  password: string;
}

interface AuthResponse {
  token: string;
  user: PublicUser;
}

interface MeRequest {
  authorization?: Header<"Authorization">;
}

interface ListUsersRequest {
  authorization?: Header<"Authorization">;
}

interface UpdateRoleRequest {
  id: string;
  role: UserRole;
  authorization?: Header<"Authorization">;
}

export const register = api(
  { expose: true, method: "POST", path: "/api/auth/register" },
  async (req: RegisterRequest): Promise<AuthResponse> => {
    const parsed = registerSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument(formatZodError(parsed.error));
    }
    const email = parsed.data.email.toLowerCase();
    const existing = await erpDb.queryRow<{ id: string }>`
      SELECT id FROM users WHERE email = ${email}
    `;
    if (existing) {
      throw APIError.alreadyExists("An account with this email already exists");
    }

    const countRow = await erpDb.queryRow<{ count: number }>`
      SELECT COUNT(*)::int AS count FROM users
    `;
    // Fail-closed RBAC: only the very first bootstrap account becomes admin; all subsequent signups default to viewer.
    const assignedRole: UserRole = (countRow?.count ?? 0) === 0 ? "admin" : "viewer";
    const id = crypto.randomUUID();
    const passwordHash = hashPassword(parsed.data.password);
    const now = new Date().toISOString();

    await erpDb.exec`
      INSERT INTO users (id, email, name, password_hash, role, is_active, created_at, updated_at)
      VALUES (${id}, ${email}, ${parsed.data.name}, ${passwordHash}, ${assignedRole}, TRUE, ${now}, ${now})
    `;

    const user: PublicUser = {
      id,
      email,
      name: parsed.data.name,
      role: assignedRole,
      isActive: true,
      createdAt: now
    };
    const token = signJwt(
      { sub: user.id, email: user.email, name: user.name, role: user.role },
      getJwtSecret(),
      Number(process.env.JWT_TTL_SECONDS ?? 86400)
    );
    return { token, user };
  }
);

export const login = api(
  { expose: true, method: "POST", path: "/api/auth/login" },
  async (req: LoginRequest): Promise<AuthResponse> => {
    const parsed = loginSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument(formatZodError(parsed.error));
    }
    const email = parsed.data.email.toLowerCase();
    const row = await erpDb.queryRow<{
      id: string;
      email: string;
      name: string;
      password_hash: string;
      role: UserRole;
      is_active: boolean;
      created_at: string;
    }>`
      SELECT id, email, name, password_hash, role, is_active, created_at::text
      FROM users WHERE email = ${email}
    `;

    if (!row || !row.is_active || !verifyPassword(parsed.data.password, row.password_hash)) {
      throw APIError.unauthenticated("Invalid email or password");
    }

    const user: PublicUser = {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
      isActive: row.is_active,
      createdAt: row.created_at
    };
    const token = signJwt(
      { sub: user.id, email: user.email, name: user.name, role: user.role },
      getJwtSecret(),
      Number(process.env.JWT_TTL_SECONDS ?? 86400)
    );
    return { token, user };
  }
);

export const me = api(
  { expose: true, method: "GET", path: "/api/auth/me" },
  async (req: MeRequest): Promise<{ user: PublicUser }> => {
    const claims = requireAuth(req.authorization, "viewer");
    const row = await erpDb.queryRow<{
      id: string;
      email: string;
      name: string;
      role: UserRole;
      is_active: boolean;
      created_at: string;
    }>`
      SELECT id, email, name, role, is_active, created_at::text
      FROM users WHERE id = ${claims.sub}
    `;
    if (!row || !row.is_active) {
      throw APIError.unauthenticated("User account is inactive or missing");
    }
    return {
      user: {
        id: row.id,
        email: row.email,
        name: row.name,
        role: row.role,
        isActive: row.is_active,
        createdAt: row.created_at
      }
    };
  }
);

export const listUsers = api(
  { expose: true, method: "GET", path: "/api/users" },
  async (req: ListUsersRequest): Promise<{ users: PublicUser[] }> => {
    requireAuth(req.authorization, "admin");
    const users: PublicUser[] = [];
    for await (const row of erpDb.query<{
      id: string;
      email: string;
      name: string;
      role: UserRole;
      is_active: boolean;
      created_at: string;
    }>`
      SELECT id, email, name, role, is_active, created_at::text
      FROM users ORDER BY created_at ASC
    `) {
      users.push({
        id: row.id,
        email: row.email,
        name: row.name,
        role: row.role,
        isActive: row.is_active,
        createdAt: row.created_at
      });
    }
    return { users };
  }
);

export const updateUserRole = api(
  { expose: true, method: "PATCH", path: "/api/users/:id/role" },
  async (req: UpdateRoleRequest): Promise<{ user: PublicUser }> => {
    requireAuth(req.authorization, "admin");
    const parsed = roleUpdateSchema.safeParse({ role: req.role });
    if (!parsed.success) {
      throw APIError.invalidArgument(formatZodError(parsed.error));
    }
    const now = new Date().toISOString();
    const updated = await erpDb.queryRow<{
      id: string;
      email: string;
      name: string;
      role: UserRole;
      is_active: boolean;
      created_at: string;
    }>`
      UPDATE users SET role = ${parsed.data.role}, updated_at = ${now}
      WHERE id = ${req.id}
      RETURNING id, email, name, role, is_active, created_at::text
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
        isActive: updated.is_active,
        createdAt: updated.created_at
      }
    };
  }
);
