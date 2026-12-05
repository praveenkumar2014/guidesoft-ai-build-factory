import crypto from "node:crypto";
import path from "node:path";

export type Role = "admin" | "editor" | "viewer";

export const ROLE_RANK: Record<Role, number> = {
  viewer: 1,
  editor: 2,
  admin: 3
};

export interface JwtPayload {
  sub: string;
  email: string;
  name: string;
  role: Role;
  iat: number;
  exp: number;
}

const SCRYPT_KEYLEN = 64;

/**
 * Hash a plaintext password with a random 16-byte salt using Node crypto.scryptSync.
 */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

/**
 * Constant-time verification of a password against a stored scrypt hash.
 */
export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    return false;
  }
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) {
    return false;
  }
  const expectedBuf = Buffer.from(expectedHex, "hex");
  const actualBuf = crypto.scryptSync(password, salt, expectedBuf.length);
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function base64UrlDecode(input: string): Buffer {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const padding = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + padding, "base64");
}

/**
 * Sign an HMAC-SHA256 JWT token.
 */
export function signJwt(
  claims: Omit<JwtPayload, "iat" | "exp">,
  secret: string,
  ttlSeconds = 60 * 60 * 12
): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: JwtPayload = {
    ...claims,
    iat: now,
    exp: now + ttlSeconds
  };
  const headerB64 = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payloadB64 = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${headerB64}.${payloadB64}`;
  const sig = crypto.createHmac("sha256", secret).update(signingInput).digest();
  return `${signingInput}.${base64UrlEncode(sig)}`;
}

/**
 * Verify an HMAC-SHA256 JWT token using constant-time signature comparison.
 */
export function verifyJwt(token: string, secret: string): JwtPayload | null {
  const parts = token.split(".");
  if (parts.length !== 3) {
    return null;
  }
  const [headerB64, payloadB64, sigB64] = parts;
  if (!headerB64 || !payloadB64 || !sigB64) {
    return null;
  }

  const signingInput = `${headerB64}.${payloadB64}`;
  const expectedSig = crypto.createHmac("sha256", secret).update(signingInput).digest();
  const actualSig = base64UrlDecode(sigB64);

  if (actualSig.length !== expectedSig.length) {
    return null;
  }
  if (!crypto.timingSafeEqual(actualSig, expectedSig)) {
    return null;
  }

  try {
    const header = JSON.parse(base64UrlDecode(headerB64).toString("utf8")) as { alg?: string };
    if (header.alg !== "HS256") {
      return null;
    }
    const payload = JSON.parse(base64UrlDecode(payloadB64).toString("utf8")) as JwtPayload;
    const now = Math.floor(Date.now() / 1000);
    if (!payload.sub || !payload.role || typeof payload.exp !== "number" || payload.exp <= now) {
      return null;
    }
    if (!(payload.role in ROLE_RANK)) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

/**
 * Fail-closed RBAC role verification.
 */
export function hasRequiredRole(userRole: Role | undefined | null, allowedRoles: readonly Role[]): boolean {
  if (!userRole || !(userRole in ROLE_RANK)) {
    return false;
  }
  return allowedRoles.includes(userRole);
}

/**
 * Generate an HMAC-SHA256 webhook signature over `${timestamp}.${rawBody}`.
 */
export function signWebhookPayload(secret: string, timestamp: string, rawBody: string): string {
  const mac = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`)
    .digest("hex");
  return `sha256=${mac}`;
}

export interface WebhookVerifyResult {
  valid: boolean;
  reason?: string;
}

/**
 * Verify X-GS-Signature (HMAC-SHA256) and X-GS-Timestamp replay window.
 */
export function verifyWebhookSignature(
  secret: string,
  timestampHeader: string | undefined,
  signatureHeader: string | undefined,
  rawBody: string,
  maxSkewSeconds = 300
): WebhookVerifyResult {
  if (!timestampHeader || !signatureHeader) {
    return { valid: false, reason: "Missing X-GS-Timestamp or X-GS-Signature header" };
  }

  const tsNum = Number(timestampHeader);
  if (!Number.isFinite(tsNum) || tsNum <= 0) {
    return { valid: false, reason: "Invalid X-GS-Timestamp header" };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - tsNum) > maxSkewSeconds) {
    return { valid: false, reason: "Webhook timestamp outside allowed replay window" };
  }

  const expected = signWebhookPayload(secret, timestampHeader, rawBody);
  const expectedBuf = Buffer.from(expected, "utf8");
  const providedBuf = Buffer.from(signatureHeader.trim(), "utf8");

  if (expectedBuf.length !== providedBuf.length) {
    return { valid: false, reason: "Signature mismatch" };
  }
  if (!crypto.timingSafeEqual(expectedBuf, providedBuf)) {
    return { valid: false, reason: "Signature mismatch" };
  }

  return { valid: true };
}

/**
 * Resolve a requested static path safely inside rootDir, preventing path traversal.
 */
export function resolveSafeStaticPath(rootDir: string, requestPath: string): string | null {
  const cleanRel = requestPath.split("?")[0]?.replace(/^\/+/, "") ?? "";
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(resolvedRoot, cleanRel);
  if (resolvedTarget !== resolvedRoot && !resolvedTarget.startsWith(`${resolvedRoot}${path.sep}`)) {
    return null;
  }
  return resolvedTarget;
}
