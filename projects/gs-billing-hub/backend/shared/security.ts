import crypto from "node:crypto";

export type UserRole = "admin" | "editor" | "viewer";

export interface AuthTokenPayload {
  sub: string;
  email: string;
  name: string;
  role: UserRole;
  iat: number;
  exp: number;
}

export interface SecurityConfig {
  jwtSecret: string;
  webhookSecret: string;
  webhookToleranceSec: number;
  tokenTtlSec: number;
}

export function getSecurityConfig(overrides?: Partial<SecurityConfig>): SecurityConfig {
  const jwtSecret =
    overrides?.jwtSecret ??
    process.env.JWT_SECRET ??
    "gs-billing-hub-ephemeral-dev-jwt-secret-change-in-prod";
  const webhookSecret =
    overrides?.webhookSecret ??
    process.env.WEBHOOK_HMAC_SECRET ??
    "gs-billing-hub-ephemeral-dev-webhook-secret-change-in-prod";
  const webhookToleranceSec =
    overrides?.webhookToleranceSec ??
    Number(process.env.WEBHOOK_REPLAY_TOLERANCE_SEC ?? 300);
  const tokenTtlSec = overrides?.tokenTtlSec ?? 8 * 60 * 60;

  return {
    jwtSecret,
    webhookSecret,
    webhookToleranceSec: Number.isFinite(webhookToleranceSec) && webhookToleranceSec > 0 ? webhookToleranceSec : 300,
    tokenTtlSec
  };
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(":");
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;

  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(expectedHex, "hex");
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input).toString("base64url");
}

function base64UrlDecode(input: string): string {
  return Buffer.from(input, "base64url").toString("utf8");
}

export function signToken(
  user: { id: string; email: string; name: string; role: UserRole },
  secret: string,
  ttlSec = 8 * 60 * 60
): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payloadObj: AuthTokenPayload = {
    sub: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    iat: nowSec,
    exp: nowSec + ttlSec
  };
  const payload = base64UrlEncode(JSON.stringify(payloadObj));
  const signingInput = `${header}.${payload}`;
  const sig = crypto.createHmac("sha256", secret).update(signingInput).digest("base64url");
  return `${signingInput}.${sig}`;
}

export function verifyToken(token: string, secret: string): AuthTokenPayload | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, payload, sig] = parts;
  if (!header || !payload || !sig) return null;

  try {
    const signingInput = `${header}.${payload}`;
    const expectedSig = crypto.createHmac("sha256", secret).update(signingInput).digest("base64url");
    const sigBuf = Buffer.from(sig);
    const expectedBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expectedBuf.length) return null;
    if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;

    const decoded = JSON.parse(base64UrlDecode(payload)) as AuthTokenPayload;
    if (!decoded || typeof decoded.sub !== "string" || typeof decoded.exp !== "number") {
      return null;
    }
    if (!["admin", "editor", "viewer"].includes(decoded.role)) {
      return null;
    }
    const nowSec = Math.floor(Date.now() / 1000);
    if (decoded.exp <= nowSec) return null;
    return decoded;
  } catch {
    return null;
  }
}

export function canAccessRoles(userRole: UserRole, allowedRoles: UserRole[]): boolean {
  return allowedRoles.includes(userRole);
}

/**
 * Canonical webhook signature format:
 *   Header X-GS-Timestamp: <unix_seconds>
 *   Header X-GS-Signature: sha256=<hex(HMAC_SHA256(secret, `${timestamp}.${rawBody}`))>
 */
export function signWebhookPayload(
  rawBody: string,
  secret: string,
  timestampSec = Math.floor(Date.now() / 1000)
): { signature: string; timestamp: string } {
  const ts = String(timestampSec);
  const signedContent = `${ts}.${rawBody}`;
  const digest = crypto.createHmac("sha256", secret).update(signedContent).digest("hex");
  return {
    signature: `sha256=${digest}`,
    timestamp: ts
  };
}

export interface WebhookVerificationResult {
  valid: boolean;
  reason?: string;
}

export function verifyWebhookSignature(params: {
  rawBody: string;
  signatureHeader: string | undefined;
  timestampHeader: string | undefined;
  secret: string;
  toleranceSec?: number;
  nowSec?: number;
}): WebhookVerificationResult {
  const { rawBody, signatureHeader, timestampHeader, secret } = params;
  const toleranceSec = params.toleranceSec ?? 300;
  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);

  if (!signatureHeader || !timestampHeader) {
    return { valid: false, reason: "Missing X-GS-Signature or X-GS-Timestamp header" };
  }

  const tsNum = Number(timestampHeader);
  if (!Number.isFinite(tsNum) || tsNum <= 0) {
    return { valid: false, reason: "Invalid X-GS-Timestamp header" };
  }

  if (Math.abs(nowSec - tsNum) > toleranceSec) {
    return { valid: false, reason: "Webhook timestamp outside replay tolerance window" };
  }

  const providedHex = signatureHeader.startsWith("sha256=")
    ? signatureHeader.slice("sha256=".length).trim().toLowerCase()
    : signatureHeader.trim().toLowerCase();

  if (!/^[a-f0-9]{64}$/.test(providedHex)) {
    return { valid: false, reason: "Malformed HMAC-SHA256 signature" };
  }

  const expectedHex = crypto
    .createHmac("sha256", secret)
    .update(`${timestampHeader}.${rawBody}`)
    .digest("hex");

  const providedBuf = Buffer.from(providedHex, "hex");
  const expectedBuf = Buffer.from(expectedHex, "hex");

  if (providedBuf.length !== expectedBuf.length) {
    return { valid: false, reason: "Signature length mismatch" };
  }

  if (!crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return { valid: false, reason: "Signature verification failed" };
  }

  return { valid: true };
}
