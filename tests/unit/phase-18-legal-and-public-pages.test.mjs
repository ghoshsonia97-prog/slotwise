import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const nodeRequire = createRequire(import.meta.url);
const ROOT = process.cwd();

function loadTsModule(relPath, extraMocks = {}, cache = new Map()) {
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
    if (Object.prototype.hasOwnProperty.call(extraMocks, id)) {
      return extraMocks[id];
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
          return loadTsModule(path.relative(ROOT, candidate), extraMocks, cache);
        }
      }
    }
    return nodeRequire(id);
  };

  fn(customRequire, mod, mod.exports, fullPath, path.dirname(fullPath));
  return mod.exports;
}

const passTag = (tag) =>
  function MockComp(rawProps) {
    const { children, ...props } = rawProps;
    delete props.asChild;
    delete props.variant;
    delete props.size;
    return React.createElement(tag, props, children);
  };

const MOCK_UI = {
  "next/link": ({ href, children, ...props }) =>
    React.createElement("a", { href, ...props }, children),
  "next/navigation": {
    useRouter: () => ({ push() {}, refresh() {} }),
  },
  "lucide-react": new Proxy(
    {},
    {
      get: (_, k) => (props) =>
        React.createElement("svg", { "data-icon": String(k), ...props }),
    },
  ),
  "@/components/ui/badge": { Badge: passTag("span") },
  "@/components/ui/button": {
    Button: ({ asChild, children, ...props }) =>
      asChild ? React.createElement(React.Fragment, null, children) : React.createElement("button", props, children),
  },
  "@/components/ui/card": {
    Card: passTag("div"),
    CardHeader: passTag("div"),
    CardTitle: passTag("h3"),
    CardDescription: passTag("p"),
    CardContent: passTag("div"),
    CardFooter: passTag("div"),
  },
  "@/components/ui/input": { Input: (props) => React.createElement("input", props) },
  "@/components/ui/label": { Label: passTag("label") },
};

const SAMPLE_PLANS = [
  {
    id: "plan-starter",
    slug: "starter",
    name: "Starter",
    description: "Starter scheduling.",
    monthly_price_subunits: 0,
    annual_price_subunits: 0,
    currency: "INR",
    is_public: true,
    is_active: true,
    is_custom_starting_at: false,
    sort_order: 1,
    features: ["1 storefront"],
    entitlements: {
      max_monthly_appointments: 50,
      max_staff_members: 1,
      analytics_tier: "basic",
      custom_branding: false,
      automated_reminders: false,
      priority_support: false,
    },
  },
  {
    id: "plan-pro",
    slug: "professional",
    name: "Professional",
    description: "Pro scheduling.",
    monthly_price_subunits: 49900,
    annual_price_subunits: 499000,
    currency: "INR",
    is_public: true,
    is_active: true,
    is_custom_starting_at: false,
    sort_order: 2,
    features: ["Unlimited appointments"],
    entitlements: {
      max_monthly_appointments: null,
      max_staff_members: 5,
      analytics_tier: "standard",
      custom_branding: true,
      automated_reminders: true,
      priority_support: false,
    },
  },
  {
    id: "plan-bp",
    slug: "business_plus",
    name: "Business Plus",
    description: "Multi-staff.",
    monthly_price_subunits: 149900,
    annual_price_subunits: 1499000,
    currency: "INR",
    is_public: true,
    is_active: true,
    is_custom_starting_at: false,
    sort_order: 3,
    features: ["Priority analytics"],
    entitlements: {
      max_monthly_appointments: null,
      max_staff_members: 15,
      analytics_tier: "advanced",
      custom_branding: true,
      automated_reminders: true,
      priority_support: true,
    },
  },
  {
    id: "plan-custom",
    slug: "custom",
    name: "Custom",
    description: "Custom workspace.",
    monthly_price_subunits: 399900,
    annual_price_subunits: 3999000,
    currency: "INR",
    is_public: true,
    is_active: true,
    is_custom_starting_at: true,
    sort_order: 4,
    features: ["Custom SLA"],
    entitlements: {
      max_monthly_appointments: null,
      max_staff_members: null,
      analytics_tier: "custom",
      custom_branding: true,
      automated_reminders: true,
      priority_support: true,
    },
  },
];

const SAMPLE_SETTINGS = {
  default_trial_days: 14,
  grace_period_days: 3,
  enforce_plan_limits: false,
};

const POLICY_ROUTES = [
  { route: "/about", file: "src/app/about/page.tsx" },
  { route: "/privacy", file: "src/app/privacy/page.tsx" },
  { route: "/terms", file: "src/app/terms/page.tsx" },
  { route: "/cancellation-policy", file: "src/app/cancellation-policy/page.tsx" },
  { route: "/refund-policy", file: "src/app/refund-policy/page.tsx" },
  { route: "/contact", file: "src/app/contact/page.tsx" },
];

test("Phase 18: Policy routes render with PolicyPageShell, currentPath, and genuine [TO BE CONFIRMED] guards without fabricated details", () => {
  for (const entry of POLICY_ROUTES) {
    const src = fs.readFileSync(path.join(ROOT, entry.file), "utf8");
    assert.match(src, /PolicyPageShell/);
    assert.match(src, new RegExp(`currentPath="${entry.route}"`));
    assert.match(src, /\[TO BE CONFIRMED/);

    // Must never invent support emails, phone numbers, tax/company registration IDs, or hardcoded refund SLAs
    assert.doesNotMatch(src, /@[a-z0-9.-]+\.[a-z]{2,}/i);
    assert.doesNotMatch(src, /\+\d[\d\s-]{7,}/);
    assert.doesNotMatch(src, /sb_secret_|rzp_live_|SUPABASE_SECRET_KEY/);
  }
});

test("Phase 18: Cancellation and refund policies accurately reflect disabled payments and non-self-service cancellation", () => {
  const cancelSrc = fs.readFileSync(
    path.join(ROOT, "src/app/cancellation-policy/page.tsx"),
    "utf8",
  );
  assert.doesNotMatch(
    cancelSrc,
    /cancel eligible upcoming bookings within the permitted cutoff window from their account bookings page/i,
  );
  assert.match(cancelSrc, /does not\s+currently provide a self-service booking cancellation button/i);
  assert.match(cancelSrc, /contact the\s+service business directly/i);
  assert.match(cancelSrc, /payment collection is currently disabled/i);

  const refundSrc = fs.readFileSync(
    path.join(ROOT, "src/app/refund-policy/page.tsx"),
    "utf8",
  );
  assert.match(refundSrc, /currently disabled/i);
  assert.match(refundSrc, /Slotwise does not\s+process customer card, UPI, or wallet payments/i);
  assert.doesNotMatch(refundSrc, /5[\s–-]7 business days/i);

  const aboutSrc = fs.readFileSync(path.join(ROOT, "src/app/about/page.tsx"), "utf8");
  assert.match(aboutSrc, /currently disabled/i);

  const termsSrc = fs.readFileSync(path.join(ROOT, "src/app/terms/page.tsx"), "utf8");
  assert.doesNotMatch(termsSrc, /Staging Pricing/i);
  assert.match(termsSrc, /currently disabled/i);
});

test("Phase 18: Privacy policy accurately documents Auth, bookings, outbox notifications, security metadata, processors, and deletion behavior", () => {
  const privacySrc = fs.readFileSync(
    path.join(ROOT, "src/app/privacy/page.tsx"),
    "utf8",
  );

  for (const term of [
    /Supabase Auth/,
    /Supabase Storage/,
    /Vercel/,
    /Resend/,
    /Razorpay \(currently disabled\)/,
    /database outbox/i,
    /SHA-256 IP digests/i,
    /audit log/i,
    /does not currently provide an automated self-service account\s+deletion button/i,
  ]) {
    assert.match(privacySrc, term);
  }
});

test("Phase 18: Navigation, footer, sitemap, robots, signup, and design tokens expose accessible policy links", () => {
  const shellSrc = fs.readFileSync(
    path.join(ROOT, "src/components/layout/policy-page-shell.tsx"),
    "utf8",
  );
  assert.match(shellSrc, /DRAFT DOCUMENT — INTERNAL STAGING REVIEW ONLY/);
  assert.match(shellSrc, /aria-current=\{isActive \? "page" : undefined\}/);
  assert.match(shellSrc, /focus-visible:ring-2/);

  const footerSrc = fs.readFileSync(
    path.join(ROOT, "src/components/layout/site-footer.tsx"),
    "utf8",
  );
  const sitemapSrc = fs.readFileSync(path.join(ROOT, "src/app/sitemap.ts"), "utf8");
  const robotsSrc = fs.readFileSync(path.join(ROOT, "src/app/robots.ts"), "utf8");

  for (const { route } of POLICY_ROUTES) {
    assert.match(shellSrc, new RegExp(`"${route}"`));
    assert.match(footerSrc, new RegExp(`href="${route}"`));
    assert.match(sitemapSrc, new RegExp(`"${route}"`));
    assert.match(robotsSrc, new RegExp(`"${route}"`));
  }

  assert.match(footerSrc, /focus-visible:ring-2/);

  const signupSrc = fs.readFileSync(
    path.join(ROOT, "src/components/auth/signup-form.tsx"),
    "utf8",
  );
  assert.match(signupSrc, /href="\/privacy"/);
  assert.match(signupSrc, /href="\/terms"/);

  const pricingSrc = fs.readFileSync(
    path.join(ROOT, "src/components/pricing/pricing-experience.tsx"),
    "utf8",
  );
  assert.match(pricingSrc, /billingEnabled = false/);
  assert.match(pricingSrc, /paymentsEnabled = false/);
  assert.match(
    pricingSrc,
    /automated subscription billing and online customer payment collection are currently disabled/i,
  );

  const cssSrc = fs.readFileSync(path.join(ROOT, "src/app/globals.css"), "utf8");
  assert.match(cssSrc, /--background:\s*#FAFAF9;/i);
  assert.match(cssSrc, /--primary:\s*#4338CA;/i);
});

test("Phase 18.2: Public /pricing hides unconfirmed DB prices when billing is disabled while preserving manual request routing", () => {
  const { PricingExperience } = loadTsModule(
    "src/components/pricing/pricing-experience.tsx",
    MOCK_UI,
  );

  const guestHtml = renderToStaticMarkup(
    React.createElement(PricingExperience, {
      plans: SAMPLE_PLANS,
      settings: SAMPLE_SETTINGS,
      isSignedIn: false,
      hasBusiness: false,
      billingEnabled: false,
      paymentsEnabled: false,
    }),
  );

  // Must not present provisional INR prices or commercial discount claims as approved prices
  assert.doesNotMatch(guestHtml, /₹499/);
  assert.doesNotMatch(guestHtml, /₹1,499/);
  assert.doesNotMatch(guestHtml, /₹3,999/);
  assert.doesNotMatch(guestHtml, /₹4,990/);
  assert.doesNotMatch(guestHtml, /Save 2 months/);
  assert.doesNotMatch(guestHtml, /Select Business Plus/);
  assert.doesNotMatch(guestHtml, /Switch to Business Plus/);

  // Clearly communicates provisional status, disabled billing, and request-only distinction
  assert.match(guestHtml, /PROVISIONAL TIERS — COMMERCIAL BILLING/i);
  assert.match(guestHtml, /whitespace-normal/);
  assert.match(guestHtml, /max-w-full/);
  assert.match(guestHtml, /h-auto/);
  assert.match(guestHtml, /text-center/);
  assert.match(guestHtml, /Pricing To Be Confirmed/);
  assert.match(guestHtml, /Provisional · To Be Confirmed/);
  assert.match(guestHtml, /Monthly preference/);
  assert.match(guestHtml, /Annual preference/);
  assert.match(guestHtml, /Request 14-Day Trial/);
  assert.match(guestHtml, /Request Business Plus/);
  assert.match(guestHtml, /Manual plan request only — no automated checkout or charge/);
  assert.match(guestHtml, /href="\/auth\/signup\?plan=business_plus&amp;interval=monthly"/);

  // Business owner flow preserves direct routing into Dashboard -> Billing manual requests
  const bizId = "d29a5794-0e48-4aec-b0df-f491155409f0";
  const ownerHtml = renderToStaticMarkup(
    React.createElement(PricingExperience, {
      plans: SAMPLE_PLANS,
      settings: SAMPLE_SETTINGS,
      isSignedIn: true,
      hasBusiness: true,
      primaryBusinessId: bizId,
      billingEnabled: false,
      paymentsEnabled: false,
    }),
  );
  assert.match(
    ownerHtml,
    new RegExp(`href="/dashboard/${bizId}/billing\\?plan=business_plus&amp;interval=monthly"`),
  );
  assert.match(ownerHtml, /Request Business Plus in Billing/);
  assert.match(ownerHtml, /Request Professional in Billing/);

  // When billingEnabled is explicitly true in future, approved formatted prices display normally
  const enabledHtml = renderToStaticMarkup(
    React.createElement(PricingExperience, {
      plans: SAMPLE_PLANS,
      settings: SAMPLE_SETTINGS,
      isSignedIn: false,
      hasBusiness: false,
      billingEnabled: true,
      paymentsEnabled: true,
    }),
  );
  assert.match(enabledHtml, /₹499/);
  assert.match(enabledHtml, /Save 2 months/);
  assert.doesNotMatch(enabledHtml, /PROVISIONAL TIERS — COMMERCIAL BILLING/i);
});

test("Phase 18.2: Signup, onboarding, and terms disclose manual non-paid requests consistently with /pricing", () => {
  const { SignupForm } = loadTsModule("src/components/auth/signup-form.tsx", MOCK_UI);

  const paidSignupHtml = renderToStaticMarkup(
    React.createElement(SignupForm, {
      nextPath: "/onboarding?plan=business_plus&interval=annual",
      selectedPlan: "business_plus",
      referralCode: null,
    }),
  );
  assert.match(paidSignupHtml, /Requested plan preference:/);
  assert.match(paidSignupHtml, /manual request/i);
  assert.match(paidSignupHtml, /no payment collected; commercial pricing is to be confirmed/i);

  const starterSignupHtml = renderToStaticMarkup(
    React.createElement(SignupForm, {
      nextPath: "/onboarding?plan=starter",
      selectedPlan: "starter",
      referralCode: null,
    }),
  );
  assert.match(starterSignupHtml, /Selected workspace tier:/);
  assert.match(starterSignupHtml, /Starter \(Free\)/);

  const pricingPageSrc = fs.readFileSync(
    path.join(ROOT, "src/app/pricing/page.tsx"),
    "utf8",
  );
  assert.match(pricingPageSrc, /billingEnabled=\{isSubscriptionBillingEnabled\(\)\}/);
  assert.match(pricingPageSrc, /paymentsEnabled=\{isRazorpayPaymentsEnabled\(\)\}/);

  const onboardingSrc = fs.readFileSync(
    path.join(ROOT, "src/components/onboarding/onboarding-form.tsx"),
    "utf8",
  );
  assert.match(onboardingSrc, /linked as a manual request in Billing/i);

  const termsSrc = fs.readFileSync(
    path.join(ROOT, "src/app/terms/page.tsx"),
    "utf8",
  );
  assert.match(termsSrc, /logs or pre-selects a\s+manual plan request rather than completing a subscription purchase/i);
});
