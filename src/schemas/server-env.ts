import { z } from "zod";

const serverEnvSchema = z.object({
  SUPABASE_SECRET_KEY: z.string().min(1),
  RESEND_API_KEY: z.string().min(1).optional(),
  RESEND_FROM_EMAIL: z.string().min(1).optional(),
  EMAIL_ISOLATION_MODE: z.string().min(1).optional(),
  EMAIL_QA_ALLOWLIST: z.string().min(1).optional(),
  EMAIL_QA_REDIRECT_TO: z.string().min(1).optional(),
  EMAIL_PRODUCTION_SENDER: z.string().min(1).optional(),
  CRON_SECRET: z.string().min(1).optional(),
  QR_HMAC_SECRET: z.string().min(1).optional(),
  RAZORPAY_PAYMENTS_ENABLED: z.string().optional(),
  RAZORPAY_PARTNER_CLIENT_ID: z.string().min(1).optional(),
  RAZORPAY_PARTNER_CLIENT_SECRET: z.string().min(1).optional(),
  RAZORPAY_OAUTH_REDIRECT_URI: z.string().url().optional(),
  RAZORPAY_OAUTH_STATE_SECRET: z.string().min(16).optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().min(1).optional(),
  RAZORPAY_TOKEN_ENCRYPTION_KEY: z.string().min(32).optional(),
  RAZORPAY_HOLD_MINUTES: z.coerce.number().int().min(5).max(30).optional(),
  SUBSCRIPTION_BILLING_ENABLED: z.string().optional(),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;

export interface RazorpayPartnerConfig {
  enabled: boolean;
  clientId: string;
  clientSecret: string;
  oauthRedirectUri: string;
  oauthStateSecret: string;
  webhookSecret: string;
  tokenEncryptionKey: string;
  holdMinutes: number;
}

/**
 * Reads and validates server-only secrets.
 * Prefers SUPABASE_SECRET_KEY and falls back to SUPABASE_SERVICE_ROLE_KEY
 * for backward compatibility. Never call or import from browser/client code.
 */
export function getServerEnv(): ServerEnv {
  if (typeof window !== "undefined") {
    throw new Error(
      "getServerEnv() cannot be invoked in a browser environment.",
    );
  }

  const secretKey =
    process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY;

  return serverEnvSchema.parse({
    SUPABASE_SECRET_KEY: secretKey,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    RESEND_FROM_EMAIL: process.env.RESEND_FROM_EMAIL,
    EMAIL_ISOLATION_MODE: process.env.EMAIL_ISOLATION_MODE,
    EMAIL_QA_ALLOWLIST: process.env.EMAIL_QA_ALLOWLIST,
    EMAIL_QA_REDIRECT_TO: process.env.EMAIL_QA_REDIRECT_TO,
    EMAIL_PRODUCTION_SENDER: process.env.EMAIL_PRODUCTION_SENDER,
    CRON_SECRET: process.env.CRON_SECRET,
    QR_HMAC_SECRET: process.env.QR_HMAC_SECRET,
    RAZORPAY_PAYMENTS_ENABLED: process.env.RAZORPAY_PAYMENTS_ENABLED,
    RAZORPAY_PARTNER_CLIENT_ID: process.env.RAZORPAY_PARTNER_CLIENT_ID,
    RAZORPAY_PARTNER_CLIENT_SECRET: process.env.RAZORPAY_PARTNER_CLIENT_SECRET,
    RAZORPAY_OAUTH_REDIRECT_URI: process.env.RAZORPAY_OAUTH_REDIRECT_URI,
    RAZORPAY_OAUTH_STATE_SECRET: process.env.RAZORPAY_OAUTH_STATE_SECRET,
    RAZORPAY_WEBHOOK_SECRET: process.env.RAZORPAY_WEBHOOK_SECRET,
    RAZORPAY_TOKEN_ENCRYPTION_KEY: process.env.RAZORPAY_TOKEN_ENCRYPTION_KEY,
    RAZORPAY_HOLD_MINUTES: process.env.RAZORPAY_HOLD_MINUTES,
    SUBSCRIPTION_BILLING_ENABLED: process.env.SUBSCRIPTION_BILLING_ENABLED,
  });
}

export function isSubscriptionBillingEnabled(): boolean {
  if (typeof window !== "undefined") {
    return false;
  }
  return (
    process.env.SUBSCRIPTION_BILLING_ENABLED?.trim().toLowerCase() === "true"
  );
}

export function isRazorpayPaymentsEnabled(): boolean {
  if (typeof window !== "undefined") {
    return false;
  }
  return process.env.RAZORPAY_PAYMENTS_ENABLED?.trim().toLowerCase() === "true";
}

export function getRazorpayHoldMinutes(): number {
  const raw = Number(process.env.RAZORPAY_HOLD_MINUTES ?? 10);
  if (!Number.isInteger(raw) || raw < 5 || raw > 30) {
    return 10;
  }
  return raw;
}

/**
 * Returns validated Razorpay Partner OAuth & webhook secrets when enabled.
 * Fails closed if enabled without complete credentials.
 */
export function getRazorpayPartnerConfig(): RazorpayPartnerConfig {
  const env = getServerEnv();
  if (!isRazorpayPaymentsEnabled()) {
    throw new Error("RAZORPAY_PAYMENTS_DISABLED");
  }

  if (
    !env.RAZORPAY_PARTNER_CLIENT_ID ||
    !env.RAZORPAY_PARTNER_CLIENT_SECRET ||
    !env.RAZORPAY_OAUTH_REDIRECT_URI ||
    !env.RAZORPAY_OAUTH_STATE_SECRET ||
    !env.RAZORPAY_WEBHOOK_SECRET ||
    !env.RAZORPAY_TOKEN_ENCRYPTION_KEY
  ) {
    throw new Error(
      "RAZORPAY_MISCONFIGURED: Missing required Razorpay Partner OAuth, encryption, or webhook environment variables.",
    );
  }

  return {
    enabled: true,
    clientId: env.RAZORPAY_PARTNER_CLIENT_ID,
    clientSecret: env.RAZORPAY_PARTNER_CLIENT_SECRET,
    oauthRedirectUri: env.RAZORPAY_OAUTH_REDIRECT_URI,
    oauthStateSecret: env.RAZORPAY_OAUTH_STATE_SECRET,
    webhookSecret: env.RAZORPAY_WEBHOOK_SECRET,
    tokenEncryptionKey: env.RAZORPAY_TOKEN_ENCRYPTION_KEY,
    holdMinutes: env.RAZORPAY_HOLD_MINUTES ?? 10,
  };
}
