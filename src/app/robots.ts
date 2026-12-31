import type { MetadataRoute } from "next";
import { getPublicEnv } from "@/schemas/env";

export default function robots(): MetadataRoute.Robots {
  const baseUrl = getPublicEnv().NEXT_PUBLIC_APP_URL.replace(/\/+$/, "");

  return {
    rules: [
      {
        userAgent: "*",
        allow: ["/", "/b/", "/pricing", "/about", "/contact", "/privacy", "/terms", "/cancellation-policy", "/refund-policy"],
        disallow: [
          "/admin",
          "/dashboard",
          "/account",
          "/onboarding",
          "/api/",
          "/bookings/",
          "/invites/",
          "/auth/",
        ],
      },
    ],
    sitemap: `${baseUrl}/sitemap.xml`,
  };
}
