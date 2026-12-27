import crypto from "node:crypto";
import { sanitizeNextPath } from "@/lib/auth/redirect";

const AES_GCM_VERSION = "v1";
const AES_GCM_IV_BYTES = 12;
const DEFAULT_STATE_TTL_MS = 10 * 60 * 1000;

export interface SignedOAuthStatePayload {
  businessId: string;
  userId: string;
  returnTo: string;
  nonce: string;
  iat: number;
  exp: number;
}

/**
 * Decodes a 32-byte symmetric key from 64 hex characters or 44-char base64.
 */
export function parseAes256Key(keyMaterial: string): Buffer {
  const trimmed = keyMaterial.trim();
  if (/^[a-fA-F0-9]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }
  const b64 = Buffer.from(trimmed, "base64");
  if (b64.length === 32) {
    return b64;
  }
  throw new Error(
    "Invalid AES-256 encryption key: expected 64 hex characters or 32-byte base64.",
  );
}

/**
 * Encrypts sensitive merchant OAuth tokens using AES-256-GCM with optional AAD
 * (such as businessId) to prevent cross-tenant ciphertext transplantation.
 */
export function encryptSecretToken(
  plaintext: string,
  keyMaterial: string,
  aad?: string,
): string {
  if (!plaintext) {
    throw new Error("Cannot encrypt an empty secret token.");
  }
  const key = parseAes256Key(keyMaterial);
  const iv = crypto.randomBytes(AES_GCM_IV_BYTES);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  if (aad) {
    cipher.setAAD(Buffer.from(aad, "utf8"));
  }
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return [
    AES_GCM_VERSION,
    iv.toString("base64url"),
    tag.toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(":");
}

export function decryptSecretToken(
  encoded: string,
  keyMaterial: string,
  aad?: string,
): string {
  const parts = encoded.split(":");
  if (parts.length !== 4 || parts[0] !== AES_GCM_VERSION) {
    throw new Error("Unsupported or malformed encrypted token payload.");
  }
  const key = parseAes256Key(keyMaterial);
  const iv = Buffer.from(parts[1], "base64url");
  const tag = Buffer.from(parts[2], "base64url");
  const ciphertext = Buffer.from(parts[3], "base64url");

  if (iv.length !== AES_GCM_IV_BYTES || tag.length !== 16) {
    throw new Error("Corrupted AES-GCM metadata on encrypted token.");
  }

  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  if (aad) {
    decipher.setAAD(Buffer.from(aad, "utf8"));
  }
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plain.toString("utf8");
}

function signHmacSha256Hex(message: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(message, "utf8").digest("hex");
}

function timingSafeHexEqual(expectedHex: string, actualHex: string): boolean {
  const normalizedActual = actualHex.trim().toLowerCase();
  const normalizedExpected = expectedHex.trim().toLowerCase();
  if (
    !/^[a-f0-9]+$/.test(normalizedActual) ||
    normalizedActual.length !== normalizedExpected.length
  ) {
    return false;
  }
  return crypto.timingSafeEqual(
    Buffer.from(normalizedExpected, "utf8"),
    Buffer.from(normalizedActual, "utf8"),
  );
}

export function timingSafeTextEqual(expected: string, actual: string): boolean {
  const expectedBuf = crypto.createHash("sha256").update(expected, "utf8").digest();
  const actualBuf = crypto.createHash("sha256").update(actual, "utf8").digest();
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

/**
 * Creates a stateless CSRF/Origin-bound HMAC-signed OAuth state token.
 */
export function createSignedOAuthState(
  input: {
    businessId: string;
    userId: string;
    returnTo: string;
    nonce?: string;
    nowMs?: number;
    ttlMs?: number;
  },
  secret: string,
): string {
  if (!secret || secret.length < 16) {
    throw new Error("OAuth state secret must be at least 16 characters.");
  }
  const nowMs = input.nowMs ?? Date.now();
  const ttlMs = input.ttlMs ?? DEFAULT_STATE_TTL_MS;
  const fallbackReturnTo = `/dashboard/${input.businessId}/settings`;
  const safeReturnTo = sanitizeNextPath(input.returnTo, fallbackReturnTo);
  const nonce = input.nonce?.trim() || crypto.randomBytes(24).toString("base64url");

  const payload: SignedOAuthStatePayload = {
    businessId: input.businessId,
    userId: input.userId,
    returnTo: safeReturnTo,
    nonce,
    iat: nowMs,
    exp: nowMs + ttlMs,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const sig = signHmacSha256Hex(encodedPayload, secret);
  return `${encodedPayload}.${sig}`;
}

export function verifySignedOAuthState(
  stateToken: string,
  secret: string,
  options?: {
    expectedUserId?: string;
    expectedNonce?: string;
    nowMs?: number;
  },
): SignedOAuthStatePayload {
  const dotIdx = stateToken.lastIndexOf(".");
  if (dotIdx <= 0) {
    throw new Error("OAUTH_STATE_INVALID: Malformed state parameter.");
  }
  const encodedPayload = stateToken.slice(0, dotIdx);
  const providedSig = stateToken.slice(dotIdx + 1);
  const expectedSig = signHmacSha256Hex(encodedPayload, secret);

  if (!timingSafeHexEqual(expectedSig, providedSig)) {
    throw new Error("OAUTH_STATE_INVALID: Signature mismatch.");
  }

  let parsed: SignedOAuthStatePayload;
  try {
    parsed = JSON.parse(
      Buffer.from(encodedPayload, "base64url").toString("utf8"),
    ) as SignedOAuthStatePayload;
  } catch {
    throw new Error("OAUTH_STATE_INVALID: Unparseable payload.");
  }

  const nowMs = options?.nowMs ?? Date.now();
  if (
    !parsed.businessId ||
    !parsed.userId ||
    !parsed.nonce ||
    typeof parsed.exp !== "number" ||
    nowMs > parsed.exp
  ) {
    throw new Error("OAUTH_STATE_EXPIRED: OAuth authorization session expired.");
  }

  if (options?.expectedUserId && parsed.userId !== options.expectedUserId) {
    throw new Error("OAUTH_STATE_USER_MISMATCH: Session owner mismatch.");
  }

  if (options?.expectedNonce !== undefined) {
    const cleanNonce = options.expectedNonce.trim();
    if (!cleanNonce || !timingSafeTextEqual(parsed.nonce, cleanNonce)) {
      throw new Error("OAUTH_NONCE_MISMATCH: OAuth CSRF nonce mismatch.");
    }
  }

  parsed.returnTo = sanitizeNextPath(
    parsed.returnTo,
    `/dashboard/${parsed.businessId}/settings`,
  );

  return parsed;
}

/**
 * Verifies Razorpay webhook X-Razorpay-Signature against exact raw request body.
 */
export function verifyRazorpayWebhookSignature(
  rawBody: string,
  signatureHeader: string | null | undefined,
  webhookSecret: string,
): boolean {
  if (!signatureHeader || !webhookSecret) {
    return false;
  }
  const expected = signHmacSha256Hex(rawBody, webhookSecret);
  return timingSafeHexEqual(expected, signatureHeader);
}

/**
 * Verifies Razorpay Checkout signature (HMAC-SHA256 of `${orderId}|${paymentId}`).
 */
export function verifyRazorpayCheckoutSignature(
  orderId: string,
  paymentId: string,
  signature: string,
  signingSecret: string,
): boolean {
  if (!orderId || !paymentId || !signature || !signingSecret) {
    return false;
  }
  const expected = signHmacSha256Hex(`${orderId}|${paymentId}`, signingSecret);
  return timingSafeHexEqual(expected, signature);
}

export function computeSha256Hex(rawBody: string): string {
  return crypto.createHash("sha256").update(rawBody, "utf8").digest("hex");
}

const GUEST_CANCEL_DOMAIN_PREFIX = "guest_cancel_v1.";
const MAX_GUEST_CANCEL_TTL_MS = 30 * 60 * 1000;

export interface SignedGuestCancelPayload {
  businessId: string;
  appointmentId: string;
  paymentOrderId: string;
  providerOrderId: string;
  nonce: string;
  iat: number;
  exp: number;
}

export interface GuestCancelCapabilityResult {
  token: string;
  tokenHash: string;
  expiresAt: string;
  maxAgeSeconds: number;
  payload: SignedGuestCancelPayload;
}

/**
 * Generates an HMAC-SHA256 capability token bound to a specific guest
 * checkout appointment, payment order, business, and provider order ID.
 * Capability lifetime is strictly bounded by payment_expires_at and never
 * extends an expiring or expired payment hold.
 */
export function createSignedGuestCancelCapability(
  input: {
    businessId: string;
    appointmentId: string;
    paymentOrderId: string;
    providerOrderId: string;
    expiresAtIso: string | null | undefined;
    nowMs?: number;
  },
  secret: string,
): GuestCancelCapabilityResult {
  if (!secret || secret.length < 16) {
    throw new Error("RAZORPAY_OAUTH_STATE_SECRET is not properly configured.");
  }
  if (
    !input.businessId ||
    !input.appointmentId ||
    !input.paymentOrderId ||
    !input.providerOrderId
  ) {
    throw new Error("INVALID_GUEST_CANCEL_INPUT: Missing checkout identifiers.");
  }

  const nowMs = input.nowMs ?? Date.now();
  const rawExpiryStr =
    typeof input.expiresAtIso === "string" ? input.expiresAtIso.trim() : "";
  if (!rawExpiryStr) {
    throw new Error(
      "GUEST_CANCEL_HOLD_INVALID: Missing payment hold expiration timestamp.",
    );
  }

  const parsedExpiry = new Date(rawExpiryStr).getTime();
  if (!Number.isFinite(parsedExpiry) || parsedExpiry <= 0) {
    throw new Error(
      "GUEST_CANCEL_HOLD_INVALID: Malformed payment hold expiration timestamp.",
    );
  }

  const rawTtl = parsedExpiry - nowMs;
  if (rawTtl <= 0) {
    throw new Error(
      "CHECKOUT_SESSION_EXPIRED: Payment hold has already expired.",
    );
  }

  const ttlMs = Math.min(MAX_GUEST_CANCEL_TTL_MS, rawTtl);
  const exp = nowMs + ttlMs;

  const payload: SignedGuestCancelPayload = {
    businessId: input.businessId,
    appointmentId: input.appointmentId,
    paymentOrderId: input.paymentOrderId,
    providerOrderId: input.providerOrderId,
    nonce: crypto.randomBytes(32).toString("base64url"),
    iat: nowMs,
    exp,
  };

  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const sig = signHmacSha256Hex(
    `${GUEST_CANCEL_DOMAIN_PREFIX}${encoded}`,
    secret,
  );
  const token = `${encoded}.${sig}`;

  return {
    token,
    tokenHash: computeSha256Hex(token),
    expiresAt: new Date(exp).toISOString(),
    maxAgeSeconds: Math.max(1, Math.ceil(ttlMs / 1000)),
    payload,
  };
}

/**
 * Verifies a guest checkout cancellation capability signature, expiry,
 * and expected tenant/appointment/order bindings using constant-time comparisons.
 */
export function verifySignedGuestCancelCapability(
  token: string,
  secret: string,
  expected?: {
    businessId?: string;
    appointmentId?: string;
    paymentOrderId?: string;
    providerOrderId?: string;
    nowMs?: number;
  },
): SignedGuestCancelPayload {
  const dotIdx = token.lastIndexOf(".");
  if (dotIdx <= 0) {
    throw new Error(
      "GUEST_CANCEL_INVALID: Malformed cancellation capability.",
    );
  }
  const encoded = token.slice(0, dotIdx);
  const providedSig = token.slice(dotIdx + 1);
  const expectedSig = signHmacSha256Hex(
    `${GUEST_CANCEL_DOMAIN_PREFIX}${encoded}`,
    secret,
  );

  if (!timingSafeHexEqual(expectedSig, providedSig)) {
    throw new Error(
      "GUEST_CANCEL_INVALID_SIGNATURE: Cancellation capability signature invalid.",
    );
  }

  let parsed: SignedGuestCancelPayload;
  try {
    parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8"),
    ) as SignedGuestCancelPayload;
  } catch {
    throw new Error(
      "GUEST_CANCEL_INVALID: Cancellation capability payload unreadable.",
    );
  }

  if (
    !parsed.businessId ||
    !parsed.appointmentId ||
    !parsed.paymentOrderId ||
    !parsed.providerOrderId ||
    !parsed.nonce ||
    !Number.isFinite(parsed.iat) ||
    !Number.isFinite(parsed.exp)
  ) {
    throw new Error(
      "GUEST_CANCEL_INVALID: Incomplete cancellation capability payload.",
    );
  }

  const nowMs = expected?.nowMs ?? Date.now();
  if (nowMs > parsed.exp) {
    throw new Error(
      "GUEST_CANCEL_EXPIRED: Cancellation capability has expired.",
    );
  }

  if (
    expected?.businessId !== undefined &&
    !timingSafeTextEqual(parsed.businessId, expected.businessId)
  ) {
    throw new Error(
      "GUEST_CANCEL_MISMATCH: Cancellation capability business mismatch.",
    );
  }
  if (
    expected?.appointmentId !== undefined &&
    !timingSafeTextEqual(parsed.appointmentId, expected.appointmentId)
  ) {
    throw new Error(
      "GUEST_CANCEL_MISMATCH: Cancellation capability appointment mismatch.",
    );
  }
  if (
    expected?.paymentOrderId !== undefined &&
    !timingSafeTextEqual(parsed.paymentOrderId, expected.paymentOrderId)
  ) {
    throw new Error(
      "GUEST_CANCEL_MISMATCH: Cancellation capability payment order mismatch.",
    );
  }
  if (
    expected?.providerOrderId !== undefined &&
    !timingSafeTextEqual(parsed.providerOrderId, expected.providerOrderId)
  ) {
    throw new Error(
      "GUEST_CANCEL_MISMATCH: Cancellation capability provider order mismatch.",
    );
  }

  return parsed;
}
