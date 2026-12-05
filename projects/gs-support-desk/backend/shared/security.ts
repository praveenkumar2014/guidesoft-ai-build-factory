import crypto from "node:crypto";

export type Role = "admin" | "editor" | "viewer";

export const ROLE_RANK: Record<Role, number> = {
  viewer: 1,
  editor: 2,
  admin: 3
};

export interface AuthTokenPayload {
  sub: string;
  email: string;
  name: string;
  role: Role;
  iat: number;
  exp: number;
}

const SCRYPT_KEYLEN = 64;
const MAX_WEBHOOK_AGE_SECONDS = 300;

export function getJwtSecret(): string {
  return process.env.JWT_SECRET || "gs-support-desk-dev-jwt-secret-change-in-prod-32b";
}

export function getWebhookSecret(): string {
  return process.env.WEBHOOK_SECRET || "gs-support-desk-dev-webhook-hmac-secret-32b";
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN).toString("hex");
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(":");
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  try {
    const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN);
    const expected = Buffer.from(expectedHex, "hex");
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function base64UrlDecode(input: string): Buffer {
  const pad = input.length % 4 === 0 ? "" : "=".repeat(4 - (input.length % 4));
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/") + pad;
  return Buffer.from(normalized, "base64");
}

export function signJwt(
  claims: Omit<AuthTokenPayload, "iat" | "exp">,
  ttlSeconds = Number(process.env.JWT_TTL_SECONDS || 86400),
  secret = getJwtSecret()
): string {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "HS256", typ: "JWT" };
  const payload: AuthTokenPayload = {
    ...claims,
    iat: now,
    exp: now + ttlSeconds
  };
  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signature = crypto
    .createHmac("sha256", secret)
    .update(signingInput)
    .digest();
  return `${signingInput}.${base64UrlEncode(signature)}`;
}

export function verifyJwt(token: string, secret = getJwtSecret()): AuthTokenPayload | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [encodedHeader, encodedPayload, encodedSig] = parts;
  if (!encodedHeader || !encodedPayload || !encodedSig) return null;

  try {
    const signingInput = `${encodedHeader}.${encodedPayload}`;
    const expectedSig = crypto
      .createHmac("sha256", secret)
      .update(signingInput)
      .digest();
    const providedSig = base64UrlDecode(encodedSig);
    if (expectedSig.length !== providedSig.length) return null;
    if (!crypto.timingSafeEqual(expectedSig, providedSig)) return null;

    const parsed = JSON.parse(base64UrlDecode(encodedPayload).toString("utf8")) as AuthTokenPayload;
    if (!parsed.sub || !parsed.email || !parsed.role || typeof parsed.exp !== "number") {
      return null;
    }
    const now = Math.floor(Date.now() / 1000);
    if (parsed.exp <= now) return null;
    if (!(parsed.role in ROLE_RANK)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function hasRole(userRole: Role, allowedRoles: readonly Role[]): boolean {
  if (!allowedRoles.length) return false;
  return allowedRoles.includes(userRole);
}

export function hasMinimumRole(userRole: Role, minRole: Role): boolean {
  return ROLE_RANK[userRole] >= ROLE_RANK[minRole];
}

export function signWebhookPayload(
  rawBody: string,
  timestampSeconds = Math.floor(Date.now() / 1000),
  secret = getWebhookSecret()
): { signature: string; timestamp: string } {
  const ts = String(timestampSeconds);
  const signedContent = `${ts}.${rawBody}`;
  const digest = crypto.createHmac("sha256", secret).update(signedContent).digest("hex");
  return {
    signature: `sha256=${digest}`,
    timestamp: ts
  };
}

export function verifyWebhookSignature(params: {
  rawBody: string;
  signatureHeader: string | undefined;
  timestampHeader: string | undefined;
  secret?: string;
  nowSeconds?: number;
  maxAgeSeconds?: number;
}): { valid: boolean; reason?: string } {
  const {
    rawBody,
    signatureHeader,
    timestampHeader,
    secret = getWebhookSecret(),
    nowSeconds = Math.floor(Date.now() / 1000),
    maxAgeSeconds = MAX_WEBHOOK_AGE_SECONDS
  } = params;

  if (!signatureHeader || !timestampHeader) {
    return { valid: false, reason: "Missing X-GS-Signature or X-GS-Timestamp header" };
  }

  const ts = Number(timestampHeader);
  if (!Number.isFinite(ts) || ts <= 0) {
    return { valid: false, reason: "Invalid X-GS-Timestamp header" };
  }

  if (Math.abs(nowSeconds - ts) > maxAgeSeconds) {
    return { valid: false, reason: "Webhook timestamp outside replay window" };
  }

  const prefix = "sha256=";
  if (!signatureHeader.startsWith(prefix)) {
    return { valid: false, reason: "Signature must be prefixed with sha256=" };
  }
  const providedHex = signatureHeader.slice(prefix.length);
  if (!/^[a-f0-9]{64}$/i.test(providedHex)) {
    return { valid: false, reason: "Malformed SHA-256 signature hex" };
  }

  const expectedDigest = crypto
    .createHmac("sha256", secret)
    .update(`${timestampHeader}.${rawBody}`)
    .digest();
  const providedDigest = Buffer.from(providedHex, "hex");

  if (expectedDigest.length !== providedDigest.length) {
    return { valid: false, reason: "Signature length mismatch" };
  }

  if (!crypto.timingSafeEqual(expectedDigest, providedDigest)) {
    return { valid: false, reason: "HMAC-SHA256 signature verification failed" };
  }

  return { valid: true };
}
