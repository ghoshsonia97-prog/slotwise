import { z } from "zod";

const serverEnvSchema = z.object({
  SUPABASE_SECRET_KEY: z.string().min(1),
  RESEND_API_KEY: z.string().min(1).optional(),
  RESEND_FROM_EMAIL: z.string().min(1).optional(),
  CRON_SECRET: z.string().min(1).optional(),
  QR_HMAC_SECRET: z.string().min(1).optional(),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;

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
    CRON_SECRET: process.env.CRON_SECRET,
    QR_HMAC_SECRET: process.env.QR_HMAC_SECRET,
  });
}
