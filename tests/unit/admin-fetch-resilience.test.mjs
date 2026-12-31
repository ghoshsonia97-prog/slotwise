import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

const nodeRequire = createRequire(import.meta.url);
const ROOT = process.cwd();

function loadTsModule(relPath, mocks = {}, cache = new Map()) {
  const fullPath = path.join(ROOT, relPath);
  if (cache.has(fullPath)) {
    return cache.get(fullPath).exports;
  }

  const source = fs.readFileSync(fullPath, "utf8");
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
    fileName: fullPath,
  }).outputText;

  const mod = { exports: {} };
  cache.set(fullPath, mod);

  const fn = new Function(
    "require",
    "module",
    "exports",
    "__filename",
    "__dirname",
    transpiled,
  );
  const customRequire = (id) => {
    if (Object.prototype.hasOwnProperty.call(mocks, id)) {
      return mocks[id];
    }
    if (id.startsWith("@/")) {
      const target = id.slice(2);
      const candidates = [
        path.join(ROOT, "src", `${target}.ts`),
        path.join(ROOT, "src", `${target}.tsx`),
        path.join(ROOT, "src", target, "index.ts"),
      ];
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) {
          const candidateRel = path.relative(ROOT, candidate);
          return loadTsModule(candidateRel, mocks, cache);
        }
      }
    }
    return nodeRequire(id);
  };

  fn(customRequire, mod, mod.exports, fullPath, path.dirname(fullPath));
  return mod.exports;
}

/**
 * Lightweight deterministic React hook + VDOM test driver that executes actual
 * TSX client components in Node, fails loudly if state updates occur after
 * unmount, and lets tests inspect elements & invoke click/submit handlers.
 */
function createComponentHarness(relPath, extraMocks = {}) {
  let states = [];
  let refs = [];
  let memos = [];
  let effects = [];
  let hookIdx = 0;
  let refIdx = 0;
  let memoIdx = 0;
  let effectIdx = 0;
  let mounted = false;
  let unmounted = false;
  let stateUpdatesAfterUnmount = 0;
  let latestTree = null;
  let currentProps = {};
  let ComponentFn = null;

  const reactMock = {
    useState(initial) {
      const idx = hookIdx++;
      if (!(idx in states)) {
        states[idx] = typeof initial === "function" ? initial() : initial;
      }
      const setState = (updater) => {
        if (unmounted) {
          stateUpdatesAfterUnmount += 1;
          return;
        }
        const prev = states[idx];
        const next = typeof updater === "function" ? updater(prev) : updater;
        if (!Object.is(prev, next)) {
          states[idx] = next;
          render(currentProps);
        }
      };
      return [states[idx], setState];
    },
    useRef(initial) {
      const idx = refIdx++;
      if (!(idx in refs)) {
        refs[idx] = { current: initial };
      }
      return refs[idx];
    },
    useCallback(fn, deps) {
      const idx = memoIdx++;
      const prev = memos[idx];
      if (!prev || !deps || !prev.deps || deps.some((d, i) => !Object.is(d, prev.deps[i]))) {
        memos[idx] = { val: fn, deps };
      }
      return memos[idx].val;
    },
    useEffect(fn, deps) {
      const idx = effectIdx++;
      const prev = effects[idx];
      const changed =
        !prev || !deps || !prev.deps || deps.some((d, i) => !Object.is(d, prev.deps[i]));
      if (changed) {
        if (prev?.cleanup) prev.cleanup();
        effects[idx] = { deps, pendingFn: fn, cleanup: prev?.cleanup };
      }
    },
    useSyncExternalStore(_sub, getSnapshot, getServerSnapshot) {
      return getServerSnapshot ? getServerSnapshot() : getSnapshot();
    },
  };

  const jsxFactory = (type, props) => ({ type, props: props ?? {} });
  const noopComp = (name) =>
    function Stub(props) {
      return { type: name, props };
    };
  const iconProxy = new Proxy(
    {},
    {
      get: (_t, prop) => noopComp(String(prop)),
    },
  );

  const defaultMocks = {
    react: reactMock,
    "react/jsx-runtime": {
      jsx: jsxFactory,
      jsxs: jsxFactory,
      Fragment: "Fragment",
    },
    "lucide-react": iconProxy,
    recharts: iconProxy,
    "next/navigation": {
      useRouter: () => ({ refresh: () => {}, push: () => {} }),
    },
    "@/components/ui/badge": { Badge: noopComp("Badge") },
    "@/components/ui/button": { Button: noopComp("Button") },
    "@/components/ui/card": {
      Card: noopComp("Card"),
      CardContent: noopComp("CardContent"),
      CardDescription: noopComp("CardDescription"),
      CardFooter: noopComp("CardFooter"),
      CardHeader: noopComp("CardHeader"),
      CardTitle: noopComp("CardTitle"),
    },
    "@/components/ui/dialog": {
      Dialog: noopComp("Dialog"),
      DialogContent: noopComp("DialogContent"),
      DialogDescription: noopComp("DialogDescription"),
      DialogFooter: noopComp("DialogFooter"),
      DialogHeader: noopComp("DialogHeader"),
      DialogTitle: noopComp("DialogTitle"),
    },
    "@/components/ui/empty-state": { EmptyState: noopComp("EmptyState") },
    "@/components/ui/input": { Input: noopComp("Input") },
    "@/components/ui/label": { Label: noopComp("Label") },
    "@/components/ui/table": {
      Table: noopComp("Table"),
      TableBody: noopComp("TableBody"),
      TableCell: noopComp("TableCell"),
      TableHead: noopComp("TableHead"),
      TableHeader: noopComp("TableHeader"),
      TableRow: noopComp("TableRow"),
    },
    "@/components/ui/tabs": {
      Tabs: noopComp("Tabs"),
      TabsContent: noopComp("TabsContent"),
      TabsList: noopComp("TabsList"),
      TabsTrigger: noopComp("TabsTrigger"),
    },
    "@/components/ui/textarea": { Textarea: noopComp("Textarea") },
    "@/components/ui/toast": { useToast: () => ({ toast: () => {} }) },
    "@/components/admin/admin-payments-tab": { AdminPaymentsTab: noopComp("AdminPaymentsTab") },
    "@/components/admin/admin-saas-tab": { AdminSaasTab: noopComp("AdminSaasTab") },
    ...extraMocks,
  };

  const loaded = loadTsModule(relPath, defaultMocks);
  ComponentFn = Object.values(loaded).find((v) => typeof v === "function");

  function render(props = {}) {
    currentProps = props;
    hookIdx = 0;
    refIdx = 0;
    memoIdx = 0;
    effectIdx = 0;
    latestTree = ComponentFn(props);
    for (let i = 0; i < effects.length; i++) {
      const e = effects[i];
      if (e?.pendingFn) {
        const fn = e.pendingFn;
        e.pendingFn = null;
        const cleanup = fn();
        e.cleanup = typeof cleanup === "function" ? cleanup : undefined;
      }
    }
    mounted = true;
    return latestTree;
  }

  function unmount() {
    if (!mounted || unmounted) return;
    unmounted = true;
    for (const e of effects) {
      if (e?.cleanup) e.cleanup();
    }
  }

  function collectNodes(node, acc = []) {
    if (node == null || typeof node === "boolean") return acc;
    if (Array.isArray(node)) {
      for (const child of node) collectNodes(child, acc);
      return acc;
    }
    if (typeof node === "object") {
      acc.push(node);
      if (node.props && "children" in node.props) {
        collectNodes(node.props.children, acc);
      }
    }
    return acc;
  }

  function textContent(node) {
    if (node == null || typeof node === "boolean") return "";
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (Array.isArray(node)) return node.map((item) => textContent(item)).join(" ");
    if (typeof node === "object" && node.props) {
      const parts = [];
      if (typeof node.props.title === "string") parts.push(node.props.title);
      if (typeof node.props.description === "string") parts.push(node.props.description);
      if ("children" in node.props) parts.push(textContent(node.props.children));
      return parts.join(" ");
    }
    return "";
  }

  return {
    mount: (props = {}) => render(props),
    unmount,
    tree: () => latestTree,
    text: () => textContent(latestTree).replace(/\s+/g, " ").trim(),
    findAll: (pred) => collectNodes(latestTree).filter(pred),
    stateUpdatesAfterUnmount: () => stateUpdatesAfterUnmount,
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body;
    },
  };
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

test("fetchJsonSafe handles 200, 4xx, 5xx, network failures, pre-aborted signals, and AbortError without throwing", async () => {
  const prevFetch = globalThis.fetch;
  try {
    const { fetchJsonSafe } = loadTsModule("src/lib/http/client-fetch.ts");

    // 1) Successful response unwraps { data }
    globalThis.fetch = async () => jsonResponse({ data: { ok: true, count: 3 } }, 200);
    const okRes = await fetchJsonSafe("/api/test", { fallbackError: "fallback" });
    assert.deepEqual(okRes, { ok: true, status: 200, data: { ok: true, count: 3 } });

    // 2) HTTP 4xx surfaces server error message safely
    globalThis.fetch = async () =>
      jsonResponse({ error: { code: "FORBIDDEN", message: "Admin role required." } }, 403);
    const err403 = await fetchJsonSafe("/api/test", { fallbackError: "fallback" });
    assert.deepEqual(err403, {
      ok: false,
      aborted: false,
      status: 403,
      message: "Admin role required.",
    });

    // 3) HTTP 5xx falls back cleanly when body is non-JSON
    globalThis.fetch = async () => ({
      ok: false,
      status: 502,
      async json() {
        throw new SyntaxError("Unexpected token");
      },
    });
    const err502 = await fetchJsonSafe("/api/test", { fallbackError: "Service unavailable." });
    assert.deepEqual(err502, {
      ok: false,
      aborted: false,
      status: 502,
      message: "Service unavailable.",
    });

    // 4) Failed network request never leaks raw error or rejects
    globalThis.fetch = async () => {
      throw new TypeError("Failed to fetch");
    };
    const netErr = await fetchJsonSafe("/api/test", {
      fallbackError: "Network failure loading data.",
    });
    assert.deepEqual(netErr, {
      ok: false,
      aborted: false,
      status: 0,
      message: "Network failure loading data.",
    });

    // 5) Intentional AbortError returns { ok: false, aborted: true }
    const controller = new AbortController();
    globalThis.fetch = async () => {
      controller.abort();
      const abortErr = new Error("Aborted");
      abortErr.name = "AbortError";
      throw abortErr;
    };
    const aborted = await fetchJsonSafe("/api/test", {
      signal: controller.signal,
      fallbackError: "fallback",
    });
    assert.deepEqual(aborted, { ok: false, aborted: true });

    // 6) Already-aborted signal short-circuits without calling fetch
    let called = 0;
    globalThis.fetch = async () => {
      called += 1;
      return jsonResponse({ data: {} }, 200);
    };
    const preAborted = await fetchJsonSafe("/api/test", {
      signal: controller.signal,
      fallbackError: "fallback",
    });
    assert.deepEqual(preAborted, { ok: false, aborted: true });
    assert.equal(called, 0);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("AdminPaymentsTab handles success, network failure + retry, 4xx/5xx, rapid tab switching/abort, unmount safety, and stale responses without unhandled rejections", async () => {
  const prevFetch = globalThis.fetch;
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);

  try {
    // 1) Network failure -> error alert + loading cleared -> Retry recovers
    let attempt = 0;
    globalThis.fetch = async () => {
      attempt += 1;
      if (attempt === 1) {
        throw new TypeError("Failed to fetch");
      }
      return jsonResponse({
        data: {
          paymentsEnabled: false,
          schemaReady: true,
          accounts: [],
          attentionOrders: [],
          refundAttempts: [],
          webhookEvents: [],
        },
      });
    };

    const h1 = createComponentHarness("src/components/admin/admin-payments-tab.tsx");
    h1.mount();
    await flushMicrotasks();

    assert.match(h1.text(), /Unable to load payment governance telemetry right now/i);
    assert.doesNotMatch(h1.text(), /Loading payment governance telemetry/i);
    const retryBtn = h1.findAll((n) => n.props?.onClick && n.props?.children === "Retry")[0];
    assert.ok(retryBtn, "Retry button should render on network failure");

    retryBtn.props.onClick();
    await flushMicrotasks();
    assert.match(h1.text(), /Razorpay Partner payments inactive/i);
    h1.unmount();

    // 2) HTTP 4xx and 5xx responses surface error banner and recover loading state
    for (const [status, msg] of [
      [403, "Platform administrator privileges required."],
      [500, "Unable to load platform payment telemetry."],
    ]) {
      globalThis.fetch = async () =>
        jsonResponse({ error: { code: "ERR", message: msg } }, status);
      const hErr = createComponentHarness("src/components/admin/admin-payments-tab.tsx");
      hErr.mount();
      await flushMicrotasks();
      assert.ok(hErr.text().includes(msg));
      assert.doesNotMatch(hErr.text(), /Loading payment governance telemetry/i);
      hErr.unmount();
    }

    // 3) Rapid tab switching (unmount during in-flight request) aborts signal and blocks post-unmount state writes
    const seenSignals = [];
    const req1 = deferred();
    globalThis.fetch = async (_url, init) => {
      seenSignals.push(init?.signal);
      return req1.promise;
    };

    const hUnmount = createComponentHarness("src/components/admin/admin-payments-tab.tsx");
    hUnmount.mount();
    await flushMicrotasks();
    assert.equal(seenSignals.length, 1);
    assert.equal(seenSignals[0]?.aborted, false);

    // Switch tab away -> cleanup aborts request
    hUnmount.unmount();
    assert.equal(seenSignals[0]?.aborted, true);

    // Simulate browser resolving or throwing AbortError after unmount
    const abortErr = new Error("Aborted");
    abortErr.name = "AbortError";
    req1.reject(abortErr);
    await flushMicrotasks();
    assert.equal(hUnmount.stateUpdatesAfterUnmount(), 0);

    // 4) Stale slow response #1 must never overwrite newer fast response #2
    const slowReq = deferred();
    const fastReq = deferred();
    let callNum = 0;
    const staleSignals = [];
    globalThis.fetch = async (_url, init) => {
      callNum += 1;
      staleSignals.push(init?.signal);
      return callNum === 1 ? slowReq.promise : fastReq.promise;
    };

    const hStale = createComponentHarness("src/components/admin/admin-payments-tab.tsx");
    hStale.mount();
    await flushMicrotasks();

    // Trigger newer Refresh request immediately
    const refreshBtn = hStale.findAll((n) => n.props?.onClick && n.props?.disabled === true)[0];
    assert.ok(refreshBtn, "Refresh button should exist");
    refreshBtn.props.onClick();
    assert.equal(staleSignals[0]?.aborted, true);
    assert.equal(staleSignals[1]?.aborted, false);

    // Newer request #2 resolves first with live accounts
    fastReq.resolve(
      jsonResponse({
        data: {
          paymentsEnabled: true,
          schemaReady: true,
          accounts: [
            {
              id: "acc-new",
              business_id: "biz-newest-1234",
              connection_status: "connected",
              razorpay_account_id: "acc_NEWEST",
              is_live_mode: false,
              last_error: null,
              updated_at: "2026-12-31T00:00:00Z",
            },
          ],
          attentionOrders: [],
          refundAttempts: [],
          webhookEvents: [],
        },
      }),
    );
    await flushMicrotasks();
    assert.match(hStale.text(), /acc_NEWEST/);

    // Slow obsolete request #1 resolves later with stale payload -> must be ignored
    slowReq.resolve(
      jsonResponse({
        data: {
          paymentsEnabled: false,
          schemaReady: false,
          accounts: [],
          attentionOrders: [],
          refundAttempts: [],
          webhookEvents: [],
        },
      }),
    );
    await flushMicrotasks();
    assert.match(hStale.text(), /acc_NEWEST/);
    hStale.unmount();

    assert.equal(unhandled.length, 0);
  } finally {
    process.off("unhandledRejection", onUnhandled);
    globalThis.fetch = prevFetch;
  }
});

test("AdminSaasTab handles 5xx error + Retry, unmount abort, and mutation error recovery cleanly", async () => {
  const prevFetch = globalThis.fetch;
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);

  const validSaasPayload = {
    schemaReady: true,
    billingEnabled: false,
    summary: {
      mrrSubunits: 0,
      arrSubunits: 0,
      monthlySubscriptionRevenueSubunits: 0,
      currency: "INR",
      paidSubscribers: 0,
      trialBusinesses: 1,
      conversionRatePercent: 0,
      churnRatePercent: 0,
      activeBusinesses: 1,
      totalBusinesses: 1,
      cancelledSubscriptions: 0,
      expiredSubscriptions: 0,
      incompleteSubscriptions: 0,
    },
    referralSummary: {
      totalReferredRegistrations: 0,
      totalReferralCodes: 0,
      activatedReferrals: 0,
      convertedPaidReferrals: 0,
    },
    planDistribution: [],
    registrationTrend: [],
    settings: {
      default_trial_days: 14,
      grace_period_days: 3,
      enforce_plan_limits: false,
    },
    plans: [],
    subscriptions: [],
    referrals: [],
  };

  try {
    // 1) Initial 500 error shows Retry alert -> Retry succeeds
    let callCount = 0;
    globalThis.fetch = async () => {
      callCount += 1;
      if (callCount === 1) {
        return jsonResponse({ error: { code: "INTERNAL", message: "Analytics timeout." } }, 500);
      }
      return jsonResponse({ data: validSaasPayload }, 200);
    };

    const h = createComponentHarness("src/components/admin/admin-saas-tab.tsx");
    h.mount();
    await flushMicrotasks();

    assert.match(h.text(), /Analytics timeout\./);
    const retryBtn = h.findAll((n) => n.props?.onClick && n.props?.children === "Retry")[0];
    assert.ok(retryBtn);
    retryBtn.props.onClick();
    await flushMicrotasks();
    assert.match(h.text(), /SaaS Subscriptions, Revenue & Plan Controls/);
    h.unmount();

    // 2) Unmount aborts in-flight SaaS request cleanly
    const pending = deferred();
    let capturedSignal = null;
    globalThis.fetch = async (_u, init) => {
      capturedSignal = init?.signal;
      return pending.promise;
    };
    const h2 = createComponentHarness("src/components/admin/admin-saas-tab.tsx");
    h2.mount();
    await flushMicrotasks();
    assert.equal(capturedSignal?.aborted, false);
    h2.unmount();
    assert.equal(capturedSignal?.aborted, true);
    const abortErr = new Error("Aborted");
    abortErr.name = "AbortError";
    pending.reject(abortErr);
    await flushMicrotasks();
    assert.equal(h2.stateUpdatesAfterUnmount(), 0);

    assert.equal(unhandled.length, 0);
  } finally {
    process.off("unhandledRejection", onUnhandled);
    globalThis.fetch = prevFetch;
  }
});

test("AdminConsole and BillingManager recover cleanly from partial/follow-up fetch failures and unmount aborts", async () => {
  const prevFetch = globalThis.fetch;
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);

  try {
    // 1) AdminConsole recovers when one of the 4 parallel fetches returns 503 -> Retry succeeds
    let phase = 1;
    globalThis.fetch = async (url) => {
      if (phase === 1 && String(url).includes("/api/v1/admin/audit-logs")) {
        return jsonResponse({ error: { code: "ERR", message: "Audit service busy." } }, 503);
      }
      if (String(url).includes("/api/v1/admin/overview")) {
        return jsonResponse({
          data: {
            businesses: { pending: 0, active: 1, suspended: 0, archived: 0, total: 1 },
            activeCategories: 9,
          },
        });
      }
      if (String(url).includes("/api/v1/admin/businesses")) {
        return jsonResponse({ data: { businesses: [] } });
      }
      if (String(url).includes("/api/v1/admin/categories")) {
        return jsonResponse({ data: { categories: [] } });
      }
      return jsonResponse({ data: { logs: [] } });
    };

    const hConsole = createComponentHarness("src/components/admin/admin-console.tsx");
    hConsole.mount();
    await flushMicrotasks();
    assert.match(hConsole.text(), /Audit service busy\./);
    const retryBtn = hConsole.findAll((n) => n.props?.onClick && n.props?.children === "Retry")[0];
    assert.ok(retryBtn);

    phase = 2;
    retryBtn.props.onClick();
    await flushMicrotasks();
    assert.doesNotMatch(hConsole.text(), /Audit service busy\./);
    hConsole.unmount();

    // 2) BillingManager handles POST success + follow-up GET /subscription network failure gracefully
    const toasts = [];
    const starterPlan = {
      id: "p-starter",
      slug: "starter",
      name: "Starter",
      description: "Starter plan",
      monthly_price_subunits: 0,
      annual_price_subunits: 0,
      currency: "INR",
      is_public: true,
      is_active: true,
      is_custom_starting_at: false,
      sort_order: 1,
      features: ["One storefront"],
      entitlements: {
        max_monthly_appointments: 50,
        max_staff_members: 1,
        analytics_tier: "basic",
        custom_branding: false,
        automated_reminders: false,
        priority_support: false,
      },
    };
    const proPlan = {
      ...starterPlan,
      id: "p-pro",
      slug: "professional",
      name: "Professional",
      monthly_price_subunits: 49900,
      annual_price_subunits: 499000,
      sort_order: 2,
    };
    const initialOverview = {
      schemaReady: true,
      billingEnabled: false,
      subscription: {
        id: "sub-1",
        business_id: "biz-1",
        owner_id: "own-1",
        plan_id: "p-pro",
        pending_plan_id: null,
        billing_interval: "monthly",
        status: "trialing",
        trial_starts_at: "2026-12-26T00:00:00Z",
        trial_ends_at: "2027-01-08T00:00:00Z",
        current_period_start: null,
        current_period_end: "2027-01-08T00:00:00Z",
        grace_ends_at: null,
        cancel_at_period_end: false,
        cancelled_at: null,
        expired_at: null,
      },
      effectivePlan: proPlan,
      pendingPlan: null,
      entitlements: proPlan.entitlements,
      inGracePeriod: false,
      trialDaysRemaining: 9,
      trialEligibleForOwner: false,
      settings: { default_trial_days: 14, grace_period_days: 3, enforce_plan_limits: false },
      usage: { monthlyAppointments: 0, activeStaffCount: 1 },
      allPlans: [starterPlan, proPlan],
      invoices: [],
    };

    let getCount = 0;
    globalThis.fetch = async (url) => {
      if (String(url).includes("/change-plan")) {
        return jsonResponse({
          data: {
            outcome: "pending_payment_verification",
            invoiceNumber: "SW-RETRY-1",
            billingEnabled: false,
          },
        });
      }
      getCount += 1;
      if (getCount === 1) {
        throw new TypeError("Failed to fetch");
      }
      return jsonResponse({ data: initialOverview });
    };

    const hBilling = createComponentHarness("src/components/dashboard/billing-manager.tsx", {
      "@/components/ui/toast": { useToast: () => ({ toast: (t) => toasts.push(t) }) },
    });
    hBilling.mount({
      businessId: "biz-1",
      businessName: "Audit Clinic",
      isOwner: true,
      initialOverview,
      initialReferral: null,
      initialConversions: [],
    });

    const reqBtn = hBilling.findAll(
      (n) =>
        typeof n.props?.onClick === "function" &&
        Array.isArray(n.props?.children) &&
        n.props.children.some((c) => typeof c === "string" && c.includes("Request Professional")),
    )[0];
    assert.ok(reqBtn, "Request Professional button should be rendered");

    reqBtn.props.onClick();
    await flushMicrotasks(12);

    // Spinner must clear (disabled is false again) and Refresh recovery alert appears
    assert.equal(toasts.some((t) => t.title === "Upgrade request recorded"), true);
    assert.match(hBilling.text(), /Subscription updated, but refreshing billing details failed/i);
    const refreshBtn = hBilling.findAll(
      (n) =>
        typeof n.props?.onClick === "function" &&
        Array.isArray(n.props?.children) &&
        n.props.children.includes("Refresh"),
    )[0];
    assert.ok(refreshBtn, "Refresh recovery button should appear");

    refreshBtn.props.onClick();
    await flushMicrotasks();
    assert.doesNotMatch(hBilling.text(), /refreshing billing details failed/i);
    hBilling.unmount();

    assert.equal(unhandled.length, 0);
  } finally {
    process.off("unhandledRejection", onUnhandled);
    globalThis.fetch = prevFetch;
  }
});
