import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

const nodeRequire = createRequire(import.meta.url);
const ROOT = process.cwd();
const PUBLIC_ENV_PATH = path.join(ROOT, "src/schemas/env.ts");
const SERVER_ENV_PATH = path.join(ROOT, "src/schemas/server-env.ts");

function loadTsModule(filePath) {
  const source = fs.readFileSync(filePath, "utf8");
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
  }).outputText;

  const mod = { exports: {} };
  const fn = new Function("require", "module", "exports", transpiled);
  fn(nodeRequire, mod, mod.exports);
  return mod.exports;
}

function collectTsFiles(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectTsFiles(full));
    } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
      files.push(full);
    }
  }
  return files;
}

test("client-safe env schema contains no server-only secret identifiers", () => {
  const source = fs.readFileSync(PUBLIC_ENV_PATH, "utf8");
  for (const forbidden of [
    "SUPABASE_SECRET_KEY",
    "SUPABASE_SERVICE_ROLE_KEY",
    "CRON_SECRET",
    "QR_HMAC_SECRET",
    "RESEND_API_KEY",
    "RESEND_FROM_EMAIL",
    "getServerEnv",
    "serverEnvSchema",
    "server-env",
  ]) {
    assert.equal(
      source.includes(forbidden),
      false,
      `src/schemas/env.ts must not reference ${forbidden}`,
    );
  }
});

test("no client module imports server-env or supabase/admin", () => {
  const srcDir = path.join(ROOT, "src");
  const allFiles = collectTsFiles(srcDir);

  for (const filePath of allFiles) {
    const source = fs.readFileSync(filePath, "utf8");
    const isClientDirective = /^\s*["']use client["']/.test(source);
    const isBrowserClient =
      filePath.endsWith(path.join("src", "lib", "supabase", "client.ts")) ||
      filePath.includes(`${path.sep}hooks${path.sep}`);

    if (isClientDirective || isBrowserClient) {
      assert.equal(
        source.includes("@/schemas/server-env"),
        false,
        `${filePath} must not import @/schemas/server-env`,
      );
      assert.equal(
        source.includes("@/lib/supabase/admin"),
        false,
        `${filePath} must not import @/lib/supabase/admin`,
      );
    }
  }
});

test("getPublicEnv preserves validation and fallbacks", () => {
  const { getPublicEnv, isSupabaseConfigured } = loadTsModule(PUBLIC_ENV_PATH);
  const prev = { ...process.env };
  try {
    delete process.env.NEXT_PUBLIC_APP_URL;
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "sb_publishable_test";

    assert.equal(isSupabaseConfigured(), true);
    const parsed = getPublicEnv();
    assert.equal(parsed.NEXT_PUBLIC_APP_URL, "http://localhost:3000");
    assert.equal(parsed.NEXT_PUBLIC_SUPABASE_URL, "https://example.supabase.co");
    assert.equal(parsed.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, "sb_publishable_test");

    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    assert.equal(isSupabaseConfigured(), false);
    assert.throws(() => getPublicEnv());
  } finally {
    process.env = prev;
  }
});

test("getServerEnv enforces server-only execution and secret validation", () => {
  const { getServerEnv } = loadTsModule(SERVER_ENV_PATH);
  const prev = { ...process.env };
  const prevWindow = globalThis.window;
  try {
    delete process.env.SUPABASE_SECRET_KEY;
    process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_legacy";
    process.env.CRON_SECRET = "cron-test-secret";

    const parsed = getServerEnv();
    assert.equal(parsed.SUPABASE_SECRET_KEY, "sb_secret_legacy");
    assert.equal(parsed.CRON_SECRET, "cron-test-secret");

    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    assert.throws(() => getServerEnv());

    globalThis.window = {};
    process.env.SUPABASE_SECRET_KEY = "sb_secret_test";
    assert.throws(
      () => getServerEnv(),
      /cannot be invoked in a browser environment/,
    );
  } finally {
    process.env = prev;
    if (prevWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = prevWindow;
    }
  }
});
