import crypto from "node:crypto";

export type Role = "admin" | "editor" | "viewer";

export const ROLE_RANK: Record<Role, number> = {
  viewer: 1,
  editor: 2,
  admin: 3
};

export interface JwtClaims {
  sub: string;
  email: string;
  fullName: string;
  role: Role;
  iat: number;
  exp: number;
}

const SCRYPT_KEY_LEN = 64;

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEY_LEN).toString("hex");
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(":");
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;

  const expectedBuf = Buffer.from(expectedHex, "hex");
  const actualBuf = crypto.scryptSync(password, salt, SCRYPT_KEY_LEN);
  if (expectedBuf.length !== actualBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return buf.toString("base64url");
}

function base64UrlDecode(input: string): string {
  return Buffer.from(input, "base64url").toString("utf8");
}

export function signJwt(
  payload: Omit<JwtClaims, "iat" | "exp">,
  secret: string,
  ttlSeconds = 86400
): string {
  const now = Math.floor(Date.now() / 1000);
  const fullPayload: JwtClaims = {
    ...payload,
    iat: now,
    exp: now + ttlSeconds
  };
  const headerSegment = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payloadSegment = base64UrlEncode(JSON.stringify(fullPayload));
  const signingInput = `${headerSegment}.${payloadSegment}`;
  const sig = crypto.createHmac("sha256", secret).update(signingInput).digest();
  return `${signingInput}.${base64UrlEncode(sig)}`;
}

export function verifyJwt(token: string, secret: string): JwtClaims | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [headerSegment, payloadSegment, sigSegment] = parts;
  if (!headerSegment || !payloadSegment || !sigSegment) return null;

  const signingInput = `${headerSegment}.${payloadSegment}`;
  const expectedSig = crypto.createHmac("sha256", secret).update(signingInput).digest();
  let providedSig: Buffer;
  try {
    providedSig = Buffer.from(sigSegment, "base64url");
  } catch {
    return null;
  }

  if (expectedSig.length !== providedSig.length) return null;
  if (!crypto.timingSafeEqual(expectedSig, providedSig)) return null;

  try {
    const parsed = JSON.parse(base64UrlDecode(payloadSegment)) as JwtClaims;
    if (!parsed.sub || !parsed.role || typeof parsed.exp !== "number") return null;
    const now = Math.floor(Date.now() / 1000);
    if (parsed.exp <= now) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function hasRole(userRole: Role, allowedRoles: Role[]): boolean {
  return allowedRoles.includes(userRole);
}

export function signWebhookPayload(
  rawBody: string,
  secret: string,
  timestamp?: number
): { signature: string; timestamp: string } {
  const ts = String(timestamp ?? Math.floor(Date.now() / 1000));
  const signedContent = `${ts}.${rawBody}`;
  const digest = crypto.createHmac("sha256", secret).update(signedContent).digest("hex");
  return {
    signature: `sha256=${digest}`,
    timestamp: ts
  };
}

export function signRawWebhookBody(rawBody: string, secret: string): string {
  const digest = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  return `sha256=${digest}`;
}

export function verifyWebhookSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  secret: string,
  timestampHeader?: string
): boolean {
  if (!signatureHeader || !secret) return false;
  const normalizedProvided = signatureHeader.trim();
  const providedHex = normalizedProvided.startsWith("sha256=")
    ? normalizedProvided.slice("sha256=".length)
    : normalizedProvided;

  if (!/^[a-fA-F0-9]{64}$/.test(providedHex)) {
    return false;
  }

  const providedBuf = Buffer.from(providedHex.toLowerCase(), "hex");

  // Support both timestamp-bound HMAC (`<ts>.<body>`) and raw body HMAC (`<body>`)
  const signedPayload = timestampHeader ? `${timestampHeader.trim()}.${rawBody}` : rawBody;
  const expectedBuf = crypto.createHmac("sha256", secret).update(signedPayload).digest();

  if (providedBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}
