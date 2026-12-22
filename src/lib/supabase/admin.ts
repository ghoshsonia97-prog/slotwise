import { createClient } from "@supabase/supabase-js";
import { getPublicEnv } from "@/schemas/env";
import { getServerEnv } from "@/schemas/server-env";
import type { Database } from "@/types/database";

/**
 * Creates a privileged Supabase client using the server-only secret key.
 * NEVER import or invoke this module from Client Components.
 */
export function createSupabaseAdminClient() {
  if (typeof window !== "undefined") {
    throw new Error(
      "createSupabaseAdminClient() is strictly server-only and cannot run in the browser.",
    );
  }

  const { NEXT_PUBLIC_SUPABASE_URL } = getPublicEnv();
  const { SUPABASE_SECRET_KEY } = getServerEnv();

  return createClient<Database>(
    NEXT_PUBLIC_SUPABASE_URL,
    SUPABASE_SECRET_KEY,
    {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    },
  );
}
