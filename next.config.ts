import type { NextConfig } from "next";

const useWorkerThreads =
  process.env.SLOTWISE_TURBOPACK_WORKER_THREADS === "1";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  ...(useWorkerThreads
    ? {
        experimental: {
          turbopackPluginRuntimeStrategy: "forceWorkerThreads" as const,
        },
      }
    : {}),
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
