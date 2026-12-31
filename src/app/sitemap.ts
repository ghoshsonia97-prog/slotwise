import type { MetadataRoute } from "next";
import { createClient } from "@supabase/supabase-js";
import { getPublicEnv } from "@/schemas/env";
import type { Database } from "@/types/database";

const STATIC_PUBLIC_PATHS = [
  "/",
  "/pricing",
  "/about",
  "/contact",
  "/privacy",
  "/terms",
  "/cancellation-policy",
  "/refund-policy",
];

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const env = getPublicEnv();
  const baseUrl = env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "");

  const entries: MetadataRoute.Sitemap = STATIC_PUBLIC_PATHS.map((route) => ({
    url: `${baseUrl}${route}`,
    changeFrequency: route === "/" ? "daily" : "weekly",
    priority: route === "/" ? 1 : 0.7,
  }));

  try {
    const supabase = createClient<Database>(
      env.NEXT_PUBLIC_SUPABASE_URL,
      env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
      { auth: { persistSession: false, autoRefreshToken: false } },
    );
    const { data } = await supabase
      .from("public_businesses")
      .select("slug")
      .order("name", { ascending: true })
      .limit(500);

    for (const row of data ?? []) {
      if (row.slug) {
        entries.push({
          url: `${baseUrl}/b/${row.slug}`,
          changeFrequency: "daily",
          priority: 0.8,
        });
      }
    }
  } catch {
    // Serve static routes if public_businesses lookup fails during offline build
  }

  return entries;
}
