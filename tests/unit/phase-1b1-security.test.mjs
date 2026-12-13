import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

const nodeRequire = createRequire(import.meta.url);
const ROOT = process.cwd();
const MIGRATION_13_PATH = path.join(
  ROOT,
  "supabase/migrations/20261213195214_public_rate_limit_rpcs.sql",
);
const MIGRATION_14_DRAFT_PATH = path.join(
  ROOT,
  "supabase/drafts/migration-14_pending_business_limit.sql",
);
const IMAGE_VALIDATION_PATH = path.join(
  ROOT,
  "src/lib/media/image-validation.ts",
);
const RATE_LIMIT_PATH = path.join(ROOT, "src/lib/auth/rate-limit.ts");
const API_RESPONSE_PATH = path.join(ROOT, "src/lib/api-response.ts");
const MEDIA_ROUTE_PATH = path.join(
  ROOT,
  "src/app/api/v1/businesses/[businessId]/media/route.ts",
);

function transpileTsFile(filePath, mocks = {}) {
  const source = fs.readFileSync(filePath, "utf8");
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;

  const mod = { exports: {} };
  const fn = new Function("require", "module", "exports", transpiled);
  const customRequire = (id) => {
    if (Object.prototype.hasOwnProperty.call(mocks, id)) {
      return mocks[id];
    }
    return nodeRequire(id);
  };
  fn(customRequire, mod, mod.exports);
  return mod.exports;
}

const imageValidation = transpileTsFile(IMAGE_VALIDATION_PATH);

function makeFakeHeaders(record) {
  const normalized = new Map(
    Object.entries(record).map(([k, v]) => [k.toLowerCase(), v]),
  );
  return {
    get(name) {
      return normalized.get(name.toLowerCase()) ?? null;
    },
  };
}

function makeMockNextResponseModule() {
  return {
    NextResponse: {
      json(body, init = {}) {
        const headers = new Map();
        return {
          status: init.status ?? 200,
          body,
          headers: {
            set(k, v) {
              headers.set(k.toLowerCase(), String(v));
            },
            get(k) {
              return headers.get(k.toLowerCase()) ?? null;
            },
          },
        };
      },
    },
  };
}

function loadRateLimitModule() {
  const mockNext = makeMockNextResponseModule();
  const apiResponse = transpileTsFile(API_RESPONSE_PATH, {
    "next/server": mockNext,
  });

  return transpileTsFile(RATE_LIMIT_PATH, {
    "next/server": mockNext,
    "@/lib/api-response": apiResponse,
    "@/lib/supabase/admin": {
      createSupabaseAdminClient() {
        throw new Error("Unexpected admin client call in mocked unit test");
      },
    },
  });
}

test("Migration 13 contains only rate-limit RPCs/cleanup; Migration 14 draft isolates pending-business trigger", () => {
  const sql = fs.readFileSync(MIGRATION_13_PATH, "utf8");
  const lower = sql.toLowerCase();

  assert.match(lower, /create index if not exists rate_limit_buckets_window_reset_idx/);
  assert.match(lower, /create or replace function public\.check_rate_limit\(/);
  assert.match(lower, /create or replace function public\.cleanup_expired_rate_limits\(/);
  assert.match(lower, /for update skip locked/);
  assert.match(lower, /and target\.window_reset_at <= now\(\)/);
  assert.match(lower, /coalesce\(v_reset_at,/);
  assert.match(lower, /security definer/);
  assert.match(lower, /set search_path = ''/);
  assert.match(
    lower,
    /revoke all on function public\.check_rate_limit\(text, integer, integer\) from public, anon, authenticated;/,
  );
  assert.match(
    lower,
    /grant execute on function public\.check_rate_limit\(text, integer, integer\) to service_role;/,
  );
  assert.match(
    lower,
    /revoke all on function public\.cleanup_expired_rate_limits\(integer\) from public, anon, authenticated;/,
  );
  assert.match(
    lower,
    /grant execute on function public\.cleanup_expired_rate_limits\(integer\) to service_role;/,
  );
  assert.equal(/enforce_pending_business_limit|businesses_enforce_pending_limit/.test(lower), false);

  const draftSql = fs.readFileSync(MIGRATION_14_DRAFT_PATH, "utf8");
  const draftLower = draftSql.toLowerCase();
  assert.match(draftSql, /DESIGN DRAFT ONLY — DO NOT APPLY\./);
  assert.match(draftLower, /create or replace function private\.enforce_pending_business_limit\(/);
  assert.match(draftLower, /pg_advisory_xact_lock\(/);
  assert.match(draftLower, /create trigger businesses_enforce_pending_limit\s+before insert on public\.businesses/);
});

test("extractTrustedClientIp & resolveRequiredClientIp enforce strict proxy rules and fail closed with 503 when untrusted in prod", () => {
  const rl = loadRateLimitModule();

  // Production without proxy trust must ignore client-supplied headers and return 503 via resolveRequiredClientIp
  const untrustedProd = rl.resolveRequiredClientIp(
    makeFakeHeaders({
      "x-forwarded-for": "1.2.3.4",
      "x-real-ip": "5.6.7.8",
    }),
    { NODE_ENV: "production" },
  );
  assert.equal(untrustedProd.ip, null);
  assert.equal(untrustedProd.ipHash, null);
  assert.equal(untrustedProd.errorResponse.status, 503);
  assert.equal(untrustedProd.errorResponse.body.error.code, "INTERNAL_ERROR");

  // Vercel production missing edge IP headers must fail closed with 503
  const vercelMissingIp = rl.resolveRequiredClientIp(
    makeFakeHeaders({ "x-forwarded-for": "1.2.3.4" }),
    { NODE_ENV: "production", VERCEL: "1" },
  );
  assert.equal(vercelMissingIp.ip, null);
  assert.equal(vercelMissingIp.errorResponse.status, 503);

  // On Vercel: prefer x-vercel-forwarded-for over client-spoofed x-forwarded-for
  assert.equal(
    rl.extractTrustedClientIp(
      makeFakeHeaders({
        "x-forwarded-for": "9.9.9.9",
        "x-vercel-forwarded-for": "203.0.113.42",
      }),
      { NODE_ENV: "production", VERCEL: "1" },
    ),
    "203.0.113.42",
  );

  // With TRUST_PROXY_HEADERS=1: rightmost x-forwarded-for takes precedence over spoofable x-real-ip
  assert.equal(
    rl.extractTrustedClientIp(
      makeFakeHeaders({
        "x-real-ip": "9.9.9.9",
        "x-forwarded-for": "1.1.1.1, 198.51.100.77",
      }),
      { NODE_ENV: "production", TRUST_PROXY_HEADERS: "1" },
    ),
    "198.51.100.77",
  );

  // With TRUST_PROXY_HEADERS=1: fall back to x-real-ip only when x-forwarded-for is absent
  assert.equal(
    rl.extractTrustedClientIp(
      makeFakeHeaders({
        "x-real-ip": "198.51.100.88",
      }),
      { NODE_ENV: "production", TRUST_PROXY_HEADERS: "1" },
    ),
    "198.51.100.88",
  );

  // Reject malformed IP values cleanly
  assert.equal(
    rl.extractTrustedClientIp(
      makeFakeHeaders({
        "x-vercel-forwarded-for": "not-an-ip, 2001:db8::1",
      }),
      { NODE_ENV: "production", VERCEL: "1" },
    ),
    "2001:db8::1",
  );
});

test("enforceRateLimits fails closed (503) in production on all RPC errors and malformed responses", async () => {
  const rl = loadRateLimitModule();

  // 1. Blocked -> 429 RATE_LIMITED with Retry-After
  const blockedRes = await rl.enforceRateLimits(
    [
      {
        bucketKey: "book:ip-1m:abc",
        maxHits: 10,
        windowSeconds: 60,
        message: "Slow down",
      },
    ],
    {
      adminClient: {
        async rpc() {
          return {
            data: [
              {
                allowed: false,
                remaining: 0,
                retry_after_seconds: 47,
                reset_at: "2026-12-13T12:00:00Z",
              },
            ],
            error: null,
          };
        },
      },
      env: { NODE_ENV: "production" },
    },
  );
  assert.equal(blockedRes.allowed, false);
  assert.equal(blockedRes.response.status, 429);
  assert.equal(blockedRes.response.body.error.code, "RATE_LIMITED");
  assert.equal(blockedRes.response.headers.get("Retry-After"), "47");
  assert.equal(blockedRes.response.headers.get("Cache-Control"), "no-store");

  // 2. Missing RPC (PGRST202 / 42883) in PRODUCTION MUST fail closed with 503 (never 429 or allow-all)
  for (const code of ["PGRST202", "42883", "57P03"]) {
    const res = await rl.enforceRateLimits(
      [{ bucketKey: "book:ip-1m:abc", maxHits: 10, windowSeconds: 60 }],
      {
        adminClient: {
          async rpc() {
            return {
              data: null,
              error: { code, message: `Internal Postgres detail for ${code}` },
            };
          },
        },
        env: { NODE_ENV: "production" },
      },
    );
    assert.equal(res.allowed, false, `Expected fail-closed for ${code} in production`);
    assert.equal(res.response.status, 503);
    assert.equal(res.response.body.error.code, "INTERNAL_ERROR");
    assert.equal(
      res.response.body.error.message.includes("Postgres"),
      false,
      "Must not leak internal database error details",
    );
  }

  // 3. Development fallback allowed strictly outside production
  const devFallback = await rl.enforceRateLimits(
    [{ bucketKey: "book:ip-1m:abc", maxHits: 10, windowSeconds: 60 }],
    {
      adminClient: {
        async rpc() {
          return { data: null, error: { code: "PGRST202", message: "missing" } };
        },
      },
      env: { NODE_ENV: "development" },
    },
  );
  assert.equal(devFallback.allowed, true);

  // 4. Malformed / empty / null RPC data fails closed with 503 in all environments
  for (const badData of [null, [], {}, [{ remaining: 5 }]]) {
    const badRes = await rl.enforceRateLimits(
      [{ bucketKey: "book:ip-1m:abc", maxHits: 10, windowSeconds: 60 }],
      {
        adminClient: {
          async rpc() {
            return { data: badData, error: null };
          },
        },
        env: { NODE_ENV: "production" },
      },
    );
    assert.equal(badRes.allowed, false);
    assert.equal(badRes.response.status, 503);
  }
});

test("detectImageFormatFromBytes validates strict PNG/JPEG/WebP signatures and rejects spoofed or tiny headers", () => {
  const validPng = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d,
    0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  ]);
  assert.deepEqual(imageValidation.detectImageFormatFromBytes(validPng), {
    mimeType: "image/png",
    ext: "png",
  });

  const validJpeg = new Uint8Array([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46,
    0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48,
  ]);
  assert.deepEqual(imageValidation.detectImageFormatFromBytes(validJpeg), {
    mimeType: "image/jpeg",
    ext: "jpg",
  });

  // Short 4-byte or invalid 0xFF JPEG marker must be rejected
  assert.equal(
    imageValidation.detectImageFormatFromBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])),
    null,
  );
  assert.equal(
    imageValidation.detectImageFormatFromBytes(
      new Uint8Array([0xff, 0xd8, 0xff, 0xff, ...new Array(16).fill(0)]),
    ),
    null,
  );

  const validWebp = Buffer.concat([
    Buffer.from("RIFF"),
    Buffer.from([0x24, 0x00, 0x00, 0x00]),
    Buffer.from("WEBP"),
    Buffer.from("VP8 "),
    Buffer.from([0x00, 0x00, 0x00, 0x00]),
  ]);
  assert.deepEqual(imageValidation.detectImageFormatFromBytes(validWebp), {
    mimeType: "image/webp",
    ext: "webp",
  });

  const fakeSvg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  assert.equal(imageValidation.detectImageFormatFromBytes(fakeSvg), null);

  assert.equal(
    imageValidation.validateClientMediaFile({ type: "image/svg+xml", size: 100 }),
    "Only PNG, JPEG, and WebP images are supported.",
  );
  assert.equal(
    imageValidation.validateClientMediaFile({
      type: "image/png",
      size: imageValidation.MAX_BUSINESS_MEDIA_BYTES + 1,
    }),
    "Image file must be 2 MB or smaller.",
  );
  assert.equal(
    imageValidation.validateClientMediaFile({ type: "image/png", size: 1024 }),
    null,
  );
});

test("extractBusinessLogoStoragePath only allows matching business-logos object paths", () => {
  const bizId = "11111111-1111-4111-8111-111111111111";
  const otherBizId = "22222222-2222-4222-8222-222222222222";

  assert.equal(
    imageValidation.extractBusinessLogoStoragePath(
      `https://example.supabase.co/storage/v1/object/public/business-logos/${bizId}/logo-abc.png?v=123`,
      bizId,
    ),
    `${bizId}/logo-abc.png`,
  );
  assert.equal(
    imageValidation.extractBusinessLogoStoragePath(
      `https://example.supabase.co/storage/v1/object/public/business-logos/${otherBizId}/logo-abc.png`,
      bizId,
    ),
    null,
  );
  assert.equal(
    imageValidation.extractBusinessLogoStoragePath(
      "https://evil.example/logo.png",
      bizId,
    ),
    null,
  );
});

test("media/route.ts enforces bounded size, magic bytes, DB-error rollback, and CAS 409 conflict", async () => {
  const mockNext = makeMockNextResponseModule();
  const apiResponse = transpileTsFile(API_RESPONSE_PATH, {
    "next/server": mockNext,
  });

  const bizId = "11111111-1111-4111-8111-111111111111";
  const previousUrl = `https://example.supabase.co/storage/v1/object/public/business-logos/${bizId}/logo-old.png`;
  const state = {
    uploads: [],
    removals: [],
    updateMode: "success",
  };

  const mockSupabase = {
    storage: {
      from() {
        return {
          async upload(objPath) {
            state.uploads.push(objPath);
            return { error: null };
          },
          getPublicUrl(objPath) {
            return {
              data: {
                publicUrl: `https://example.supabase.co/storage/v1/object/public/business-logos/${objPath}`,
              },
            };
          },
          async remove(paths) {
            state.removals.push(paths);
            return { error: null };
          },
        };
      },
    },
    from() {
      const chain = {
        update() {
          return chain;
        },
        eq() {
          return chain;
        },
        is() {
          return chain;
        },
        select() {
          return chain;
        },
        async maybeSingle() {
          if (state.updateMode === "db_error") {
            return { data: null, error: { message: "db error" } };
          }
          if (state.updateMode === "cas_conflict") {
            return { data: null, error: null };
          }
          return {
            data: { id: bizId, logo_url: "updated" },
            error: null,
          };
        },
      };
      return chain;
    },
  };

  const mediaRoute = transpileTsFile(MEDIA_ROUTE_PATH, {
    "next/server": mockNext,
    "@/lib/api-response": apiResponse,
    "@/lib/auth/guards": {
      async requireApiBusinessAccess() {
        return {
          user: { id: "user-1" },
          supabase: mockSupabase,
          business: {
            id: bizId,
            status: "active",
            logo_url: previousUrl,
            cover_image_url: null,
          },
          errorResponse: null,
        };
      },
    },
    "@/lib/auth/rate-limit": {
      async enforceRateLimits() {
        return { allowed: true, retryAfterSeconds: 0 };
      },
    },
    "@/lib/media/image-validation": imageValidation,
    "@/lib/supabase/admin": {
      createSupabaseAdminClient() {
        return {
          from() {
            return { async insert() { return { error: null }; } };
          },
        };
      },
    },
  });

  const ctx = { params: Promise.resolve({ businessId: bizId }) };

  // 1. Oversized Content-Length rejected before body consumption (413)
  const bigHeaderReq = new Request("http://localhost/media", {
    method: "POST",
    headers: {
      "content-type": "multipart/form-data; boundary=---abc",
      "content-length": String(imageValidation.MAX_MULTIPART_MEDIA_BYTES + 100),
    },
  });
  const bigHeaderRes = await mediaRoute.POST(bigHeaderReq, ctx);
  assert.equal(bigHeaderRes.status, 413);

  // 2. Spoofed MIME header rejected without uploading
  const spoofFd = new FormData();
  spoofFd.append("kind", "logo");
  spoofFd.append(
    "file",
    new File([Buffer.from("<svg><script>alert(1)</script></svg>")], "bad.png", {
      type: "image/png",
    }),
  );
  const spoofRes = await mediaRoute.POST(
    new Request("http://localhost/media", { method: "POST", body: spoofFd }),
    ctx,
  );
  assert.equal(spoofRes.status, 400);
  assert.equal(state.uploads.length, 0);

  // Valid minimal PNG payload
  const validPng = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  ]);
  const makeValidReq = () => {
    const fd = new FormData();
    fd.append("kind", "logo");
    fd.append("file", new File([validPng], "logo.png", { type: "image/png" }));
    return new Request("http://localhost/media", { method: "POST", body: fd });
  };

  // 3. DB error rolls back ONLY the new upload, never previousUrl
  state.updateMode = "db_error";
  const dbErrRes = await mediaRoute.POST(makeValidReq(), ctx);
  assert.equal(dbErrRes.status, 500);
  assert.equal(state.uploads.length, 1);
  assert.deepEqual(state.removals[0], [state.uploads[0]]);

  // 4. CAS concurrent conflict rolls back new upload and returns 409
  state.updateMode = "cas_conflict";
  const casRes = await mediaRoute.POST(makeValidReq(), ctx);
  assert.equal(casRes.status, 409);
  assert.equal(state.uploads.length, 2);
  assert.deepEqual(state.removals[1], [state.uploads[1]]);

  // 5. Successful upload removes previous old file AFTER DB commit
  state.updateMode = "success";
  const okRes = await mediaRoute.POST(makeValidReq(), ctx);
  assert.equal(okRes.status, 200);
  assert.equal(state.uploads.length, 3);
  assert.deepEqual(state.removals[2], [`${bizId}/logo-old.png`]);
});

test("Target routes wire fail-closed IP resolution, rate limits, cron cleanup, and safe media controls", () => {
  for (const relPath of [
    "src/app/api/v1/bookings/route.ts",
    "src/app/api/v1/businesses/[businessId]/availability/route.ts",
    "src/app/api/v1/bookings/pass/[checkinToken]/route.ts",
    "src/app/api/v1/businesses/route.ts",
  ]) {
    const content = fs.readFileSync(path.join(ROOT, relPath), "utf8");
    assert.match(content, /resolveRequiredClientIp/, `${relPath} must require trusted IP`);
    assert.match(content, /enforceRateLimits/, `${relPath} must enforce rate limits`);
  }

  const bizRoute = fs.readFileSync(
    path.join(ROOT, "src/app/api/v1/businesses/route.ts"),
    "utf8",
  );
  assert.match(bizRoute, /MAX_PENDING_BUSINESSES_PER_OWNER/);
  assert.match(bizRoute, /PENDING_BUSINESS_LIMIT/);

  for (const cronPath of [
    "src/app/api/cron/reminders/route.ts",
    "src/app/api/cron/outbox/route.ts",
  ]) {
    const content = fs.readFileSync(path.join(ROOT, cronPath), "utf8");
    assert.match(content, /cleanupExpiredRateLimitsSafely/);
  }
});
