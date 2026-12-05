import crypto from "node:crypto";

export type Role = "admin" | "editor" | "viewer";

export interface TokenPayload {
  sub: string;
  email: string;
  fullName: string;
  company: string;
  role: Role;
  iat: number;
  exp: number;
}

const ROLE_WEIGHT: Record<Role, number> = {
  viewer: 1,
  editor: 2,
  admin: 3
};

// Ephemeral fallback secrets for local/test runs when env vars are unset.
// Production deployments must supply JWT_SECRET and WEBHOOK_HMAC_SECRET via environment.
const EPHEMERAL_JWT_SECRET = crypto.randomBytes(32).toString("hex");
const EPHEMERAL_WEBHOOK_SECRET = crypto.randomBytes(32).toString("hex");

export function getJwtSecret(): string {
  return process.env.JWT_SECRET && process.env.JWT_SECRET.length >= 16
    ? process.env.JWT_SECRET
    : EPHEMERAL_JWT_SECRET;
}

export function getWebhookSecret(): string {
  return process.env.WEBHOOK_HMAC_SECRET && process.env.WEBHOOK_HMAC_SECRET.length >= 16
    ? process.env.WEBHOOK_HMAC_SECRET
    : EPHEMERAL_WEBHOOK_SECRET;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    return false;
  }
  const [, salt, originalHex] = parts;
  if (!salt || !originalHex) {
    return false;
  }
  const derived = crypto.scryptSync(password, salt, 64);
  const original = Buffer.from(originalHex, "hex");
  if (derived.length !== original.length) {
    return false;
  }
  return crypto.timingSafeEqual(derived, original);
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function base64UrlDecode(input: string): string {
  const padLen = (4 - (input.length % 4)) % 4;
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat(padLen);
  return Buffer.from(normalized, "base64").toString("utf8");
}

export function signJwt(
  claims: Omit<TokenPayload, "iat" | "exp">,
  ttlSeconds = 60 * 60 * 12,
  secret = getJwtSecret()
): string {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64UrlEncode(
    JSON.stringify({
      ...claims,
      iat: now,
      exp: now + ttlSeconds
    })
  );
  const signingInput = `${header}.${payload}`;
  const signature = base64UrlEncode(
    crypto.createHmac("sha256", secret).update(signingInput).digest()
  );
  return `${signingInput}.${signature}`;
}

export function verifyJwt(token: string, secret = getJwtSecret()): TokenPayload | null {
  try {
    const segments = token.split(".");
    if (segments.length !== 3) return null;
    const [headerB64, payloadB64, sigB64] = segments;
    if (!headerB64 || !payloadB64 || !sigB64) return null;

    const signingInput = `${headerB64}.${payloadB64}`;
    const expectedSig = base64UrlEncode(
      crypto.createHmac("sha256", secret).update(signingInput).digest()
    );

    const a = Buffer.from(sigB64);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return null;
    }

    const decoded = JSON.parse(base64UrlDecode(payloadB64)) as TokenPayload;
    const now = Math.floor(Date.now() / 1000);
    if (typeof decoded.exp !== "number" || decoded.exp < now) {
      return null;
    }
    if (!decoded.sub || !decoded.email || !decoded.role) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

export function hasRole(userRole: Role, allowedRoles: Role[]): boolean {
  if (allowedRoles.includes(userRole)) return true;
  const minRequired = Math.min(...allowedRoles.map((r) => ROLE_WEIGHT[r]));
  return ROLE_WEIGHT[userRole] >= minRequired;
}

export function signWebhookPayload(
  rawBody: string,
  timestampSeconds: number,
  secret = getWebhookSecret()
): string {
  const signedContent = `${timestampSeconds}.${rawBody}`;
  const digest = crypto.createHmac("sha256", secret).update(signedContent).digest("hex");
  return `sha256=${digest}`;
}

export function verifyWebhookSignature(params: {
  rawBody: string;
  signatureHeader: string | undefined;
  timestampHeader: string | undefined;
  secret?: string;
  maxAgeSeconds?: number;
}): { valid: boolean; reason?: string } {
  const {
    rawBody,
    signatureHeader,
    timestampHeader,
    secret = getWebhookSecret(),
    maxAgeSeconds = 300
  } = params;

  if (!signatureHeader || !timestampHeader) {
    return { valid: false, reason: "Missing X-GS-Signature or X-GS-Timestamp header" };
  }

  const ts = Number(timestampHeader);
  if (!Number.isFinite(ts) || ts <= 0) {
    return { valid: false, reason: "Invalid X-GS-Timestamp header" };
  }

  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - ts) > maxAgeSeconds) {
    return { valid: false, reason: "Webhook timestamp outside replay window" };
  }

  const expected = signWebhookPayload(rawBody, ts, secret);
  const normalizedProvided = signatureHeader.startsWith("sha256=")
    ? signatureHeader
    : `sha256=${signatureHeader}`;

  const a = Buffer.from(normalizedProvided);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false, reason: "Invalid HMAC-SHA256 signature" };
  }

  return { valid: true };
}
