import crypto from "node:crypto";

export type Role = "admin" | "editor" | "viewer";

export interface JwtClaims {
  sub: string;
  email: string;
  fullName: string;
  role: Role;
  iat: number;
  exp: number;
}

const SCRYPT_KEYLEN = 64;
const DEFAULT_JWT_TTL_SECONDS = 60 * 60 * 12; // 12 hours
const DEFAULT_WEBHOOK_TOLERANCE_SECONDS = 300; // 5 minutes

export function getJwtSecret(): string {
  return process.env.JWT_SECRET || "gs-lms-academy-dev-jwt-secret-key-32-chars";
}

export function getWebhookSecret(): string {
  return process.env.WEBHOOK_SECRET || "gs-lms-academy-dev-webhook-hmac-secret";
}

export function getCertSigningSecret(): string {
  return process.env.CERT_SIGNING_SECRET || "gs-lms-academy-dev-cert-signing-secret";
}

/**
 * Hashes a plaintext password using scrypt with a random 16-byte salt.
 */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN).toString("hex");
  return `${salt}:${derived}`;
}

/**
 * Verifies a plaintext password against a stored salt:hash string in constant time.
 */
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

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function base64UrlDecode(input: string): string {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + "=".repeat(padLen), "base64").toString("utf8");
}

/**
 * Issues an HMAC-SHA256 signed JWT token.
 */
export function signJwt(
  claims: Omit<JwtClaims, "iat" | "exp">,
  secret: string = getJwtSecret(),
  ttlSeconds: number = DEFAULT_JWT_TTL_SECONDS
): string {
  const now = Math.floor(Date.now() / 1000);
  const fullClaims: JwtClaims = {
    ...claims,
    iat: now,
    exp: now + ttlSeconds
  };
  const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64UrlEncode(JSON.stringify(fullClaims));
  const signingInput = `${header}.${payload}`;
  const sig = base64UrlEncode(
    crypto.createHmac("sha256", secret).update(signingInput).digest()
  );
  return `${signingInput}.${sig}`;
}

/**
 * Verifies an HMAC-SHA256 JWT token using constant-time comparison and checks expiration.
 */
export function verifyJwt(token: string, secret: string = getJwtSecret()): JwtClaims | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  if (!headerB64 || !payloadB64 || !sigB64) return null;

  const signingInput = `${headerB64}.${payloadB64}`;
  const expectedSig = base64UrlEncode(
    crypto.createHmac("sha256", secret).update(signingInput).digest()
  );

  const actualBuf = Buffer.from(sigB64, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (actualBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(actualBuf, expectedBuf)) return null;

  try {
    const claims = JSON.parse(base64UrlDecode(payloadB64)) as JwtClaims;
    const now = Math.floor(Date.now() / 1000);
    if (typeof claims.exp !== "number" || claims.exp <= now) return null;
    if (!claims.sub || !claims.email || !claims.role) return null;
    return claims;
  } catch {
    return null;
  }
}

/**
 * Checks whether the caller's role is permitted to access a resource.
 */
export function hasRequiredRole(role: Role, allowedRoles: Role[]): boolean {
  return allowedRoles.includes(role);
}

/**
 * Signs an outbound or test webhook payload with HMAC-SHA256 and timestamp.
 * Format: t=<unix_seconds>,v1=<hex_digest>
 */
export function signWebhookPayload(
  rawBody: string,
  secret: string = getWebhookSecret(),
  timestampSec: number = Math.floor(Date.now() / 1000)
): { header: string; timestamp: number; signature: string } {
  const signedContent = `${timestampSec}.${rawBody}`;
  const signature = crypto
    .createHmac("sha256", secret)
    .update(signedContent)
    .digest("hex");
  return {
    header: `t=${timestampSec},v1=${signature}`,
    timestamp: timestampSec,
    signature
  };
}

/**
 * Verifies an incoming X-GS-Signature header with constant-time HMAC-SHA256 comparison
 * and timestamp replay window enforcement.
 */
export function verifyWebhookSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  secret: string = getWebhookSecret(),
  toleranceSeconds: number = DEFAULT_WEBHOOK_TOLERANCE_SECONDS
): { valid: boolean; reason?: string; timestamp?: number } {
  if (!signatureHeader || typeof signatureHeader !== "string") {
    return { valid: false, reason: "Missing X-GS-Signature header" };
  }

  const segments = signatureHeader.split(",").map((s) => s.trim());
  let timestampStr = "";
  let v1Hex = "";

  for (const seg of segments) {
    if (seg.startsWith("t=")) timestampStr = seg.slice(2);
    if (seg.startsWith("v1=")) v1Hex = seg.slice(3);
  }

  const timestamp = Number.parseInt(timestampStr, 10);
  if (!Number.isFinite(timestamp) || timestamp <= 0 || !/^[a-f0-9]{64}$/i.test(v1Hex)) {
    return { valid: false, reason: "Malformed X-GS-Signature header" };
  }

  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - timestamp) > toleranceSeconds) {
    return { valid: false, reason: "Webhook timestamp outside replay tolerance window" };
  }

  const expectedHex = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`)
    .digest("hex");

  const actualBuf = Buffer.from(v1Hex.toLowerCase(), "utf8");
  const expectedBuf = Buffer.from(expectedHex.toLowerCase(), "utf8");
  if (actualBuf.length !== expectedBuf.length) {
    return { valid: false, reason: "Signature length mismatch" };
  }

  if (!crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    return { valid: false, reason: "Invalid HMAC-SHA256 signature" };
  }

  return { valid: true, timestamp };
}

/**
 * Computes a tamper-evident HMAC-SHA256 digest for issued certificates.
 */
export function signCertificateFields(
  fields: {
    certificateCode: string;
    courseId: string;
    userId: string;
    scorePercent: number;
    issuedAt: string;
  },
  secret: string = getCertSigningSecret()
): string {
  const canonical = `${fields.certificateCode}|${fields.courseId}|${fields.userId}|${fields.scorePercent}|${fields.issuedAt}`;
  return crypto.createHmac("sha256", secret).update(canonical).digest("hex");
}

export function verifyCertificateSignature(
  fields: {
    certificateCode: string;
    courseId: string;
    userId: string;
    scorePercent: number;
    issuedAt: string;
  },
  signatureHex: string,
  secret: string = getCertSigningSecret()
): boolean {
  const expected = signCertificateFields(fields, secret);
  const actualBuf = Buffer.from(signatureHex, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export function generateCertificateCode(): string {
  const year = new Date().getUTCFullYear();
  const suffix = crypto.randomBytes(4).toString("hex").toUpperCase();
  return `GS-CERT-${year}-${suffix}`;
}
