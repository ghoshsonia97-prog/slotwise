import { createBrowserClient } from "@supabase/ssr";
import { getPublicEnv } from "@/schemas/env";
import type { Database } from "@/types/database";

/**
 * Creates a Supabase client for use in Client Components.
 * Uses only public URL and publishable/anon key.
 */
export function createSupabaseBrowserClient() {
  const { NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY } =
    getPublicEnv();

  return createBrowserClient<Database>(
    NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  );
}
