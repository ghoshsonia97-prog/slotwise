import { createServerClient } from "@supabase/ssr";
import { io } from "next/cache";
import { cookies } from "next/headers";
import { getPublicEnv } from "@/schemas/env";
import type { Database } from "@/types/database";

/**
 * Creates a request-scoped Supabase client for Server Components, Server Actions,
 * and Route Handlers. Always create a fresh instance per request.
 *
 * Awaits `io()` first so Next.js 16 Partial Prefetching excludes downstream
 * Supabase auth/session clock reads (`Date.now()`) from runtime prerendering.
 */
export async function createSupabaseServerClient() {
  await io();
  const { NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY } =
    getPublicEnv();
  const cookieStore = await cookies();

  return createServerClient<Database>(
    NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            for (const { name, value, options } of cookiesToSet) {
              cookieStore.set(name, value, options);
            }
          } catch {
            // Ignored when called from a read-only Server Component;
            // src/proxy.ts handles session cookie writes on navigation.
          }
        },
      },
    },
  );
}
