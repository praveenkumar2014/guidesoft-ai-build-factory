import crypto from "node:crypto";

export type Role = "admin" | "editor" | "viewer";

export interface JwtPayload {
  sub: string;
  email: string;
  name: string;
  role: Role;
  iat: number;
  exp: number;
}

const ROLE_WEIGHT: Record<Role, number> = {
  viewer: 1,
  editor: 2,
  admin: 3
};

export function hasRole(userRole: Role, requiredRole: Role): boolean {
  return (ROLE_WEIGHT[userRole] ?? 0) >= (ROLE_WEIGHT[requiredRole] ?? 99);
}

/**
 * Hash a plaintext password with Node crypto.scrypt and a 16-byte random salt.
 */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt}$${derived.toString("hex")}`;
}

/**
 * Constant-time password verification against a stored scrypt digest.
 */
export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    return false;
  }
  const [, salt, hexDigest] = parts;
  if (!salt || !hexDigest) {
    return false;
  }
  const expected = Buffer.from(hexDigest, "hex");
  const actual = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  if (expected.length !== actual.length) {
    return false;
  }
  return crypto.timingSafeEqual(expected, actual);
}

function toBase64Url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

function fromBase64Url(input: string): Buffer {
  const normalized = input.replaceAll("-", "+").replaceAll("_", "/");
  const padLen = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + "=".repeat(padLen), "base64");
}

/**
 * Sign an HS256 JWT token using HMAC-SHA256.
 */
export function signJwt(
  claims: Omit<JwtPayload, "iat" | "exp">,
  secret: string,
  ttlSeconds = 60 * 60 * 12
): string {
  const now = Math.floor(Date.now() / 1000);
  const fullPayload: JwtPayload = {
    ...claims,
    iat: now,
    exp: now + ttlSeconds
  };
  const headerB64 = toBase64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payloadB64 = toBase64Url(JSON.stringify(fullPayload));
  const signingInput = `${headerB64}.${payloadB64}`;
  const sig = crypto.createHmac("sha256", secret).update(signingInput).digest();
  return `${signingInput}.${toBase64Url(sig)}`;
}

/**
 * Verify an HS256 JWT token with constant-time signature comparison and expiration validation.
 */
export function verifyJwt(token: string, secret: string): JwtPayload | null {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [headerB64, payloadB64, sigB64] = parts;
    if (!headerB64 || !payloadB64 || !sigB64) return null;

    const header = JSON.parse(fromBase64Url(headerB64).toString("utf8")) as { alg?: string };
    if (header.alg !== "HS256") return null;

    const signingInput = `${headerB64}.${payloadB64}`;
    const expectedSig = crypto.createHmac("sha256", secret).update(signingInput).digest();
    const actualSig = fromBase64Url(sigB64);

    if (expectedSig.length !== actualSig.length) return null;
    if (!crypto.timingSafeEqual(expectedSig, actualSig)) return null;

    const payload = JSON.parse(fromBase64Url(payloadB64).toString("utf8")) as JwtPayload;
    const now = Math.floor(Date.now() / 1000);
    if (typeof payload.exp !== "number" || payload.exp <= now) return null;
    if (!payload.sub || !payload.email || !payload.role) return null;
    return payload;
  } catch {
    return null;
  }
}

export function generateWebhookSecret(): string {
  return `whsec_${crypto.randomBytes(24).toString("hex")}`;
}

export function maskWebhookSecret(secret: string): string {
  if (secret.length <= 12) return "whsec_••••••••";
  return `${secret.slice(0, 10)}••••••••${secret.slice(-4)}`;
}

export interface SignedWebhookHeaders {
  timestamp: number;
  signature: string;
  header: string;
}

/**
 * Sign a webhook payload body using HMAC-SHA256 over `<timestamp>.<rawBody>`.
 */
export function signWebhookPayload(
  rawBody: string,
  secret: string,
  timestamp = Math.floor(Date.now() / 1000)
): SignedWebhookHeaders {
  const signedContent = `${timestamp}.${rawBody}`;
  const signature = crypto.createHmac("sha256", secret).update(signedContent).digest("hex");
  return {
    timestamp,
    signature,
    header: `t=${timestamp},v1=${signature}`
  };
}

export interface WebhookVerifyResult {
  valid: boolean;
  reason?: string;
  timestamp?: number;
}

/**
 * Verify an inbound webhook HMAC-SHA256 signature (`t=<ts>,v1=<hex>` or `sha256=<hex>`).
 */
export function verifyWebhookSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  secret: string,
  replayWindowSec = 300,
  nowSec = Math.floor(Date.now() / 1000)
): WebhookVerifyResult {
  if (!signatureHeader || !signatureHeader.trim()) {
    return { valid: false, reason: "Missing X-GS-Signature header" };
  }

  const trimmed = signatureHeader.trim();

  // Format 1: t=<unix_seconds>,v1=<hex>
  if (trimmed.includes("t=") && trimmed.includes("v1=")) {
    const segments = trimmed.split(",").map((s) => s.trim());
    const tSeg = segments.find((s) => s.startsWith("t="));
    const v1Seg = segments.find((s) => s.startsWith("v1="));
    if (!tSeg || !v1Seg) {
      return { valid: false, reason: "Malformed signature header" };
    }
    const ts = Number(tSeg.slice(2));
    const providedHex = v1Seg.slice(3);
    if (!Number.isFinite(ts) || ts <= 0) {
      return { valid: false, reason: "Invalid signature timestamp" };
    }
    if (Math.abs(nowSec - ts) > replayWindowSec) {
      return { valid: false, reason: "Signature timestamp outside replay tolerance window", timestamp: ts };
    }
    if (!/^[a-fA-F0-9]{64}$/.test(providedHex)) {
      return { valid: false, reason: "Invalid HMAC hex format", timestamp: ts };
    }

    const expectedHex = crypto
      .createHmac("sha256", secret)
      .update(`${ts}.${rawBody}`)
      .digest("hex");

    const expectedBuf = Buffer.from(expectedHex, "hex");
    const providedBuf = Buffer.from(providedHex, "hex");
    if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
      return { valid: false, reason: "HMAC signature mismatch", timestamp: ts };
    }
    return { valid: true, timestamp: ts };
  }

  // Format 2: sha256=<hex>
  if (trimmed.startsWith("sha256=")) {
    const providedHex = trimmed.slice(7);
    if (!/^[a-fA-F0-9]{64}$/.test(providedHex)) {
      return { valid: false, reason: "Invalid sha256 signature format" };
    }
    const expectedHex = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
    const expectedBuf = Buffer.from(expectedHex, "hex");
    const providedBuf = Buffer.from(providedHex, "hex");
    if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
      return { valid: false, reason: "HMAC signature mismatch" };
    }
    return { valid: true };
  }

  return { valid: false, reason: "Unsupported signature header format" };
}

/**
 * Match a subscription pattern (supports `*`, `prefix.*`, `*.suffix`, or exact match) against an event type.
 */
export function matchEventPattern(pattern: string, eventType: string): boolean {
  const cleanPattern = pattern.trim();
  if (cleanPattern === "*") return true;
  if (cleanPattern === eventType) return true;
  if (cleanPattern.endsWith(".*")) {
    const prefix = cleanPattern.slice(0, -1); // keep trailing dot
    return eventType.startsWith(prefix);
  }
  if (cleanPattern.startsWith("*.")) {
    const suffix = cleanPattern.slice(1); // keep leading dot
    return eventType.endsWith(suffix);
  }
  return false;
}
