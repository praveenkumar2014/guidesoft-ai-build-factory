import crypto from "node:crypto";
import { api, APIError, type Header } from "encore.dev/api";
import { db } from "../core/db";
import {
  hashPassword,
  hasRole,
  signJwt,
  verifyJwt,
  verifyPassword,
  type Role
} from "../shared/security";
import {
  LoginInputSchema,
  RegisterInputSchema,
  UpdateRoleInputSchema
} from "../shared/validation";

interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  role: Role;
  created_at: string | Date;
}

export const register = api(
  { expose: true, method: "POST", path: "/api/auth/register" },
  async (params: { email: string; name: string; password: string }) => {
    const parsed = RegisterInputSchema.safeParse(params);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid registration input");
    }

    const normalizedEmail = parsed.data.email.toLowerCase();
    const existing = await db.queryRow<{ id: string }>`
      SELECT id FROM users WHERE email = ${normalizedEmail}
    `;
    if (existing) {
      throw APIError.alreadyExists("Account with this email already exists");
    }

    const id = crypto.randomUUID();
    const role: Role = "viewer";
    const passwordHash = hashPassword(parsed.data.password);
    const createdAt = new Date().toISOString();

    await db.exec`
      INSERT INTO users (id, email, name, password_hash, role, created_at)
      VALUES (${id}, ${normalizedEmail}, ${parsed.data.name}, ${passwordHash}, ${role}, ${createdAt})
    `;

    const token = signJwt({ sub: id, email: normalizedEmail, name: parsed.data.name, role });
    return {
      token,
      user: { id, email: normalizedEmail, name: parsed.data.name, role, createdAt }
    };
  }
);

export const login = api(
  { expose: true, method: "POST", path: "/api/auth/login" },
  async (params: { email: string; password: string }) => {
    const parsed = LoginInputSchema.safeParse(params);
    if (!parsed.success) {
      throw APIError.invalidArgument("Valid email and password are required");
    }

    const normalizedEmail = parsed.data.email.toLowerCase();
    const user = await db.queryRow<UserRow>`
      SELECT * FROM users WHERE email = ${normalizedEmail}
    `;
    if (!user || !verifyPassword(parsed.data.password, user.password_hash)) {
      throw APIError.unauthenticated("Invalid email or password");
    }

    const token = signJwt({ sub: user.id, email: user.email, name: user.name, role: user.role });
    return {
      token,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        createdAt: user.created_at instanceof Date ? user.created_at.toISOString() : String(user.created_at)
      }
    };
  }
);

export const me = api(
  { expose: true, method: "GET", path: "/api/auth/me" },
  async (params: { authorization?: Header<"authorization"> }) => {
    const header = params.authorization;
    if (!header || !header.startsWith("Bearer ")) {
      throw APIError.unauthenticated("Missing Bearer token");
    }
    const claims = verifyJwt(header.slice("Bearer ".length).trim());
    if (!claims) {
      throw APIError.unauthenticated("Invalid or expired token");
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
  async (params: {
    id: string;
    role: Role;
    authorization?: Header<"authorization">;
  }) => {
    const header = params.authorization;
    if (!header || !header.startsWith("Bearer ")) {
      throw APIError.unauthenticated("Missing Bearer token");
    }
    const claims = verifyJwt(header.slice("Bearer ".length).trim());
    if (!claims) {
      throw APIError.unauthenticated("Invalid or expired token");
    }
    if (!hasRole(claims.role, ["admin"])) {
      throw APIError.permissionDenied("Only admins may change user roles");
    }

    const parsed = UpdateRoleInputSchema.safeParse({ role: params.role });
    if (!parsed.success) {
      throw APIError.invalidArgument("Invalid role");
    }

    const updated = await db.queryRow<UserRow>`
      UPDATE users SET role = ${parsed.data.role} WHERE id = ${params.id} RETURNING *
    `;
    if (!updated) {
      throw APIError.notFound("User not found");
    }

    return {
      user: {
        id: updated.id,
        email: updated.email,
        name: updated.name,
        role: updated.role
      }
    };
  }
);
