import { z } from "zod";

const publicEnvSchema = z.object({
  NEXT_PUBLIC_APP_URL: z.string().url().default("http://localhost:3000"),
  NEXT_PUBLIC_SUPABASE_URL: z.string().url(),
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: z.string().min(1),
});

export type PublicEnv = z.infer<typeof publicEnvSchema>;

export function getPublicEnv(): PublicEnv {
  const publishableKey =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  return publicEnvSchema.parse({
    NEXT_PUBLIC_APP_URL:
      process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000",
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: publishableKey,
  });
}

export function isSupabaseConfigured(): boolean {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  return Boolean(url && key);
}

export function getPublicSupportConfig(): {
  supportEmail: string | null;
  supportUrl: string | null;
} {
  const emailRaw = process.env.NEXT_PUBLIC_SUPPORT_EMAIL?.trim() ?? "";
  const urlRaw = process.env.NEXT_PUBLIC_BILLING_SUPPORT_URL?.trim() ?? "";

  const supportEmail =
    emailRaw.length > 0 && z.string().email().safeParse(emailRaw).success
      ? emailRaw
      : null;

  let supportUrl: string | null = null;
  if (urlRaw.length > 0) {
    try {
      const parsed = new URL(urlRaw);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        supportUrl = parsed.toString();
      }
    } catch {
      supportUrl = null;
    }
  }

  return { supportEmail, supportUrl };
}
