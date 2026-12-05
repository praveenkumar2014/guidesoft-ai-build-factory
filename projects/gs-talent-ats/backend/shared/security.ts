import crypto from "node:crypto";
import path from "node:path";

export type Role = "admin" | "editor" | "viewer";

export interface JwtClaims {
  sub: string;
  email: string;
  name: string;
  role: Role;
  iat: number;
  exp: number;
}

const SCRYPT_KEYLEN = 64;
const SCRYPT_COST = { N: 16384, r: 8, p: 1 };

/**
 * Hash a plaintext password using scrypt with a 16-byte cryptographic salt.
 */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN, SCRYPT_COST).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

/**
 * Verify a plaintext password against a stored scrypt hash using constant-time comparison.
 */
export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    return false;
  }
  const salt = parts[1];
  const expectedHex = parts[2];
  if (!salt || !expectedHex) {
    return false;
  }
  const expectedBuf = Buffer.from(expectedHex, "hex");
  const actualBuf = crypto.scryptSync(password, salt, expectedBuf.length, SCRYPT_COST);
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return buf.toString("base64url");
}

function base64UrlDecode(input: string): string {
  return Buffer.from(input, "base64url").toString("utf8");
}

/**
 * Sign an HMAC-SHA256 JWT token.
 */
export function signJwt(
  payload: Omit<JwtClaims, "iat" | "exp">,
  secret: string,
  ttlSeconds = 86400
): string {
  const now = Math.floor(Date.now() / 1000);
  const claims: JwtClaims = {
    ...payload,
    iat: now,
    exp: now + ttlSeconds,
  };
  const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = base64UrlEncode(JSON.stringify(claims));
  const signingInput = `${header}.${body}`;
  const signature = crypto
    .createHmac("sha256", secret)
    .update(signingInput)
    .digest("base64url");
  return `${signingInput}.${signature}`;
}

/**
 * Verify an HMAC-SHA256 JWT token using constant-time signature checks and expiration enforcement.
 */
export function verifyJwt(token: string, secret: string): JwtClaims | null {
  const parts = token.split(".");
  if (parts.length !== 3) {
    return null;
  }
  const [header, body, sig] = parts;
  if (!header || !body || !sig) {
    return null;
  }
  const signingInput = `${header}.${body}`;
  const expectedSig = crypto
    .createHmac("sha256", secret)
    .update(signingInput)
    .digest();

  let providedSig: Buffer;
  try {
    providedSig = Buffer.from(sig, "base64url");
  } catch {
    return null;
  }
  if (providedSig.length !== expectedSig.length) {
    return null;
  }
  if (!crypto.timingSafeEqual(providedSig, expectedSig)) {
    return null;
  }

  try {
    const parsedHeader = JSON.parse(base64UrlDecode(header)) as { alg?: string; typ?: string };
    if (parsedHeader.alg !== "HS256") {
      return null;
    }
    const claims = JSON.parse(base64UrlDecode(body)) as JwtClaims;
    const now = Math.floor(Date.now() / 1000);
    if (typeof claims.exp !== "number" || claims.exp <= now) {
      return null;
    }
    if (!claims.sub || !claims.email || !claims.role) {
      return null;
    }
    if (claims.role !== "admin" && claims.role !== "editor" && claims.role !== "viewer") {
      return null;
    }
    return claims;
  } catch {
    return null;
  }
}

export function hasRole(userRole: Role, allowedRoles: readonly Role[]): boolean {
  return allowedRoles.includes(userRole);
}

/**
 * Sign a webhook payload using HMAC-SHA256 over `<timestamp>.<rawBody>`.
 */
export function signWebhookPayload(rawBody: string, timestamp: string, secret: string): string {
  const digest = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`)
    .digest("hex");
  return `sha256=${digest}`;
}

export interface WebhookVerificationInput {
  rawBody: string;
  signatureHeader: string | undefined;
  timestampHeader: string | undefined;
  secret: string;
  toleranceSeconds?: number;
  nowSeconds?: number;
}

export interface WebhookVerificationResult {
  valid: boolean;
  reason?: string;
}

/**
 * Verify inbound job-board webhook signature (`X-GS-Signature`) and timestamp replay window (`X-GS-Timestamp`).
 */
export function verifyWebhookSignature(input: WebhookVerificationInput): WebhookVerificationResult {
  const tolerance = input.toleranceSeconds ?? 300;
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);

  if (!input.signatureHeader) {
    return { valid: false, reason: "Missing X-GS-Signature header" };
  }
  if (!input.timestampHeader) {
    return { valid: false, reason: "Missing X-GS-Timestamp header" };
  }

  const parsedTs = Number(input.timestampHeader);
  if (!Number.isFinite(parsedTs) || parsedTs <= 0) {
    return { valid: false, reason: "Invalid X-GS-Timestamp header" };
  }
  if (Math.abs(now - parsedTs) > tolerance) {
    return { valid: false, reason: "Webhook timestamp outside replay tolerance window" };
  }

  const normalizedProvided = input.signatureHeader.startsWith("sha256=")
    ? input.signatureHeader.slice("sha256=".length)
    : input.signatureHeader;

  if (!/^[a-fA-F0-9]{64}$/.test(normalizedProvided)) {
    return { valid: false, reason: "Malformed HMAC signature digest" };
  }

  const expectedHex = crypto
    .createHmac("sha256", input.secret)
    .update(`${input.timestampHeader}.${input.rawBody}`)
    .digest("hex");

  const providedBuf = Buffer.from(normalizedProvided.toLowerCase(), "hex");
  const expectedBuf = Buffer.from(expectedHex, "hex");

  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return { valid: false, reason: "HMAC signature mismatch" };
  }

  return { valid: true };
}

/**
 * Resolve a static file path safely within a base directory, preventing path traversal.
 */
export function safeResolveStaticPath(baseDir: string, requestPath: string): string | null {
  const resolvedBase = path.resolve(baseDir);
  const cleanRel = requestPath.split("?")[0]?.replace(/^\/+/, "") ?? "";
  const candidate = path.resolve(resolvedBase, cleanRel);
  if (candidate !== resolvedBase && !candidate.startsWith(resolvedBase + path.sep)) {
    return null;
  }
  return candidate;
}
