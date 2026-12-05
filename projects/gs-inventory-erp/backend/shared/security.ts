import crypto from "node:crypto";
import type { JwtClaims, UserRole } from "./types.ts";

const ROLE_WEIGHT: Record<UserRole, number> = {
  viewer: 1,
  editor: 2,
  admin: 3
};

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    return false;
  }
  const [, salt, hashHex] = parts;
  if (!salt || !hashHex) {
    return false;
  }
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(hashHex, "hex");
    if (derived.length !== expected.length) {
      return false;
    }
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
  const pad = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, "base64").toString("utf8");
}

export function signJwt(
  claims: Omit<JwtClaims, "iat" | "exp">,
  secret: string,
  ttlSeconds = 86400
): string {
  const now = Math.floor(Date.now() / 1000);
  const fullClaims: JwtClaims = {
    ...claims,
    iat: now,
    exp: now + ttlSeconds
  };
  const headerSegment = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payloadSegment = base64UrlEncode(JSON.stringify(fullClaims));
  const signingInput = `${headerSegment}.${payloadSegment}`;
  const signature = crypto
    .createHmac("sha256", secret)
    .update(signingInput)
    .digest();
  return `${signingInput}.${base64UrlEncode(signature)}`;
}

export function verifyJwt(token: string, secret: string): JwtClaims | null {
  if (!token || typeof token !== "string") {
    return null;
  }
  const parts = token.split(".");
  if (parts.length !== 3) {
    return null;
  }
  const [headerSeg, payloadSeg, sigSeg] = parts;
  if (!headerSeg || !payloadSeg || !sigSeg) {
    return null;
  }
  try {
    const header = JSON.parse(base64UrlDecode(headerSeg)) as { alg?: string; typ?: string };
    if (header.alg !== "HS256") {
      return null;
    }
    const signingInput = `${headerSeg}.${payloadSeg}`;
    const expectedSig = base64UrlEncode(
      crypto.createHmac("sha256", secret).update(signingInput).digest()
    );
    const sigBuf = Buffer.from(sigSeg, "utf8");
    const expectedBuf = Buffer.from(expectedSig, "utf8");
    if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
      return null;
    }
    const claims = JSON.parse(base64UrlDecode(payloadSeg)) as JwtClaims;
    const now = Math.floor(Date.now() / 1000);
    if (!claims.sub || !claims.role || typeof claims.exp !== "number" || claims.exp <= now) {
      return null;
    }
    if (!(claims.role in ROLE_WEIGHT)) {
      return null;
    }
    return claims;
  } catch {
    return null;
  }
}

export function hasRole(userRole: UserRole, required: UserRole | UserRole[]): boolean {
  if (Array.isArray(required)) {
    return required.includes(userRole);
  }
  return (ROLE_WEIGHT[userRole] ?? 0) >= (ROLE_WEIGHT[required] ?? Number.MAX_SAFE_INTEGER);
}

export function signWebhookPayload(
  rawBody: string,
  secret: string,
  timestamp?: string
): { signature: string; timestamp: string } {
  const ts = timestamp ?? String(Math.floor(Date.now() / 1000));
  const digest = crypto
    .createHmac("sha256", secret)
    .update(`${ts}.${rawBody}`)
    .digest("hex");
  return {
    signature: `sha256=${digest}`,
    timestamp: ts
  };
}

export function verifyWebhookSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  timestampHeader: string | undefined,
  secret: string,
  replayWindowSeconds = 300
): { valid: boolean; reason?: string } {
  if (!signatureHeader || !timestampHeader) {
    return { valid: false, reason: "Missing X-GS-Signature or X-GS-Timestamp header" };
  }

  const parsedTs = Number(timestampHeader);
  if (!Number.isFinite(parsedTs)) {
    return { valid: false, reason: "Invalid X-GS-Timestamp header" };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - parsedTs) > replayWindowSeconds) {
    return { valid: false, reason: "Webhook timestamp outside replay window" };
  }

  const normalizedSig = signatureHeader.startsWith("sha256=")
    ? signatureHeader.slice("sha256=".length)
    : signatureHeader;

  if (!/^[a-fA-F0-9]{64}$/.test(normalizedSig)) {
    return { valid: false, reason: "Malformed HMAC signature format" };
  }

  const expectedHex = crypto
    .createHmac("sha256", secret)
    .update(`${timestampHeader}.${rawBody}`)
    .digest("hex");

  const providedBuf = Buffer.from(normalizedSig.toLowerCase(), "hex");
  const expectedBuf = Buffer.from(expectedHex.toLowerCase(), "hex");
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return { valid: false, reason: "HMAC signature mismatch" };
  }

  return { valid: true };
}
