import { z } from "zod";

const RESEND_EMAILS_ENDPOINT = "https://api.resend.com/emails";
const STAGING_VERCEL_PROJECT_ID = "prj_mGanuxUq4I43mZ1mt8gzi6XSucCT";
const STAGING_SUPABASE_REF = "osnbqmlbvivqtsnwtlla";
const emailAddressSchema = z.string().trim().email().max(254);
const domainRuleSchema = z
  .string()
  .trim()
  .regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i);

export type EmailIsolationMode = "off" | "allowlist" | "redirect" | "suppress";

export type EmailIsolationAction =
  | "live_allowed"
  | "allowlist_allowed"
  | "redirected"
  | "suppressed"
  | "blocked_non_allowlisted"
  | "blocked_misconfigured";

export interface EmailIsolationMetadata {
  mode: EmailIsolationMode | "unconfigured";
  action: EmailIsolationAction;
  suppressed: boolean;
  redirectedTo?: string | null;
  blockedRecipients?: string[];
  environmentClass: "production" | "non_production";
}

export interface EmailIsolationConfig {
  mode?: string;
  qaAllowlist?: string;
  qaRedirectTo?: string;
  productionSender?: string;
  nodeEnv?: string;
  vercelEnv?: string;
  vercelTargetEnv?: string;
  vercelProjectId?: string;
  vercelGitCommitRef?: string;
  vercelUrl?: string;
  vercelProjectProductionUrl?: string;
  slotwiseEnv?: string;
  appUrl?: string;
  supabaseUrl?: string;
}

export type EmailDeliveryPreflightResult =
  | {
      allowed: true;
      deliveryMode: "resend" | "suppressed" | "supabase_default";
      isolation: EmailIsolationMetadata;
    }
  | {
      allowed: false;
      httpStatus: 400 | 403 | 503;
      errorCode: "BAD_REQUEST" | "FORBIDDEN" | "INTERNAL_ERROR";
      error: string;
      isolation: EmailIsolationMetadata;
    };

export interface SendTransactionalEmailInput {
  to: string | string[];
  cc?: string | string[] | null;
  bcc?: string | string[] | null;
  subject: string;
  html: string;
  text: string;
  idempotencyKey?: string;
  replyTo?: string | null;
}

export type SendEmailResult =
  | {
      ok: true;
      provider: "resend" | "resend_isolated";
      messageId: string;
      httpStatus: number;
      suppressed?: boolean;
      isolation?: EmailIsolationMetadata;
    }
  | {
      ok: false;
      provider: "resend" | "resend_isolated";
      retryable: boolean;
      permanent: boolean;
      error: string;
      httpStatus?: number;
      blockedByIsolation?: boolean;
      isolation?: EmailIsolationMetadata;
    };

export interface ResendTransportConfig {
  apiKey?: string;
  fromEmail?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  isolation?: EmailIsolationConfig;
}

export function isValidEmailAddress(email: string | null | undefined): boolean {
  if (!email) return false;
  if (/[\r\n<>]/.test(email)) return false;
  return emailAddressSchema.safeParse(email).success;
}

export function extractBareEmailAddress(value: string | null | undefined): string | null {
  if (!value || /[\r\n]/.test(value)) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  const angleOpen = trimmed.indexOf("<");
  const angleClose = trimmed.lastIndexOf(">");
  let candidate = trimmed;
  if (angleOpen !== -1 || angleClose !== -1) {
    if (
      angleOpen === -1 ||
      angleClose !== trimmed.length - 1 ||
      angleClose <= angleOpen + 1
    ) {
      return null;
    }
    const afterOpen = trimmed.slice(angleOpen + 1, angleClose);
    if (afterOpen.includes("<") || afterOpen.includes(">")) {
      return null;
    }
    candidate = afterOpen.trim();
  }

  return isValidEmailAddress(candidate) ? candidate.toLowerCase() : null;
}

export function isResendConfigured(): boolean {
  if (typeof window !== "undefined") return false;
  return Boolean(
    process.env.RESEND_API_KEY?.trim() &&
      process.env.RESEND_FROM_EMAIL?.trim(),
  );
}

function assertServerOnly() {
  if (typeof window !== "undefined") {
    throw new Error("Resend email delivery must execute strictly on the server.");
  }
}

function normalizeRecipientList(
  value: string | string[] | null | undefined,
): { ok: true; addresses: string[] } | { ok: false; error: string } {
  if (value == null) {
    return { ok: true, addresses: [] };
  }
  const rawItems = Array.isArray(value) ? value : [value];
  const seen = new Set<string>();
  const normalized: string[] = [];

  for (const item of rawItems) {
    if (typeof item !== "string") {
      return { ok: false, error: "Invalid recipient email address." };
    }
    const trimmed = item.trim();
    if (!isValidEmailAddress(trimmed)) {
      return { ok: false, error: "Invalid recipient email address." };
    }
    const lower = trimmed.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      normalized.push(trimmed);
    }
  }

  return { ok: true, addresses: normalized };
}

type ParsedAllowlist = {
  exactEmails: Set<string>;
  domains: Set<string>;
};

function parseQaAllowlist(
  raw: string | undefined,
): { ok: true; allowlist: ParsedAllowlist } | { ok: false; error: string } {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) {
    return {
      ok: false,
      error: "Email isolation fail-closed: EMAIL_QA_ALLOWLIST must be configured for allowlist mode.",
    };
  }

  const tokens = trimmed
    .split(/[\s,;]+/)
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);

  if (tokens.length === 0) {
    return {
      ok: false,
      error: "Email isolation fail-closed: EMAIL_QA_ALLOWLIST contains no entries.",
    };
  }

  const exactEmails = new Set<string>();
  const domains = new Set<string>();

  for (const token of tokens) {
    if (token.startsWith("*@") || token.startsWith("@")) {
      const domain = token.startsWith("*@") ? token.slice(2) : token.slice(1);
      if (!domainRuleSchema.safeParse(domain).success) {
        return {
          ok: false,
          error: "Email isolation fail-closed: EMAIL_QA_ALLOWLIST contains an invalid domain entry.",
        };
      }
      domains.add(domain);
    } else if (isValidEmailAddress(token)) {
      exactEmails.add(token);
    } else {
      return {
        ok: false,
        error: "Email isolation fail-closed: EMAIL_QA_ALLOWLIST contains an invalid email entry.",
      };
    }
  }

  return { ok: true, allowlist: { exactEmails, domains } };
}

function isAddressAllowlisted(address: string, allowlist: ParsedAllowlist): boolean {
  const lower = address.trim().toLowerCase();
  if (allowlist.exactEmails.has(lower)) {
    return true;
  }
  const atIndex = lower.lastIndexOf("@");
  if (atIndex === -1) return false;
  const domain = lower.slice(atIndex + 1);
  return allowlist.domains.has(domain);
}

function extractUrlHostname(rawUrl: string): { valid: boolean; hostname: string | null } {
  const trimmed = rawUrl.trim().toLowerCase();
  if (!trimmed) {
    return { valid: true, hostname: null };
  }
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return { valid: false, hostname: null };
    }
    const rawHostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    if (!rawHostname || rawHostname.includes("..")) {
      return { valid: false, hostname: null };
    }
    const hostname = rawHostname.endsWith(".")
      ? rawHostname.slice(0, -1)
      : rawHostname;
    return { valid: Boolean(hostname), hostname: hostname || null };
  } catch {
    return { valid: false, hostname: null };
  }
}

function isStagingOrLocalHostname(hostname: string): boolean {
  if (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1"
  ) {
    return true;
  }
  if (
    hostname === "slotwise-staging" ||
    hostname === "slotwise-staging.vercel.app" ||
    hostname.startsWith("slotwise-staging-") ||
    hostname.endsWith(".slotwise-staging.vercel.app")
  ) {
    return true;
  }
  return false;
}

export function detectEnvironmentClass(
  isolation?: EmailIsolationConfig,
): "production" | "non_production" {
  const nodeEnv = (isolation?.nodeEnv ?? process.env.NODE_ENV ?? "")
    .trim()
    .toLowerCase();
  const vercelEnv = (isolation?.vercelEnv ?? process.env.VERCEL_ENV ?? "")
    .trim()
    .toLowerCase();
  const vercelTargetEnv = (
    isolation?.vercelTargetEnv ?? process.env.VERCEL_TARGET_ENV ?? ""
  )
    .trim()
    .toLowerCase();
  const vercelProjectId = (
    isolation?.vercelProjectId ?? process.env.VERCEL_PROJECT_ID ?? ""
  ).trim();
  const vercelGitRef = (
    isolation?.vercelGitCommitRef ?? process.env.VERCEL_GIT_COMMIT_REF ?? ""
  )
    .trim()
    .toLowerCase();
  const slotwiseEnv = (isolation?.slotwiseEnv ?? process.env.SLOTWISE_ENV ?? "")
    .trim()
    .toLowerCase();
  const appUrl = (isolation?.appUrl ?? process.env.NEXT_PUBLIC_APP_URL ?? "")
    .trim()
    .toLowerCase();
  const supabaseUrl = (
    isolation?.supabaseUrl ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? ""
  )
    .trim()
    .toLowerCase();
  const rawVercelUrl = (isolation?.vercelUrl ?? process.env.VERCEL_URL ?? "").trim();
  const rawVercelProdUrl = (
    isolation?.vercelProjectProductionUrl ??
    process.env.VERCEL_PROJECT_PRODUCTION_URL ??
    ""
  ).trim();

  if (nodeEnv !== "production") {
    return "non_production";
  }
  if (vercelProjectId && vercelProjectId === STAGING_VERCEL_PROJECT_ID) {
    return "non_production";
  }
  if (vercelGitRef && vercelGitRef !== "main") {
    return "non_production";
  }
  if (vercelEnv && vercelEnv !== "production") {
    return "non_production";
  }
  if (vercelTargetEnv && vercelTargetEnv !== "production") {
    return "non_production";
  }
  if (slotwiseEnv && slotwiseEnv !== "production") {
    return "non_production";
  }
  if (vercelEnv !== "production" && slotwiseEnv !== "production") {
    return "non_production";
  }
  if (!supabaseUrl || supabaseUrl.includes(STAGING_SUPABASE_REF)) {
    return "non_production";
  }

  const parsedAppUrl = extractUrlHostname(appUrl);
  if (!parsedAppUrl.valid || !parsedAppUrl.hostname) {
    return "non_production";
  }
  if (isStagingOrLocalHostname(parsedAppUrl.hostname)) {
    return "non_production";
  }

  for (const candidateUrl of [rawVercelUrl, rawVercelProdUrl]) {
    if (!candidateUrl) continue;
    const parsedHost = extractUrlHostname(candidateUrl);
    if (!parsedHost.valid || !parsedHost.hostname) {
      return "non_production";
    }
    if (isStagingOrLocalHostname(parsedHost.hostname)) {
      return "non_production";
    }
  }

  return "production";
}

function escapeHtmlNotice(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function maskEmailAddress(address: string): string {
  const lower = address.trim().toLowerCase();
  const atIndex = lower.lastIndexOf("@");
  if (atIndex <= 0) return "***";
  const local = lower.slice(0, atIndex);
  const domain = lower.slice(atIndex + 1);
  const prefix = local.length > 2 ? local.slice(0, 2) : local.slice(0, 1);
  return `${prefix}***@${domain}`;
}

type IsolationEvaluation =
  | {
      allowed: true;
      mode: EmailIsolationMode;
      environmentClass: "production" | "non_production";
      suppress: boolean;
      to: string[];
      cc: string[];
      bcc: string[];
      replyTo: string | null;
      subject: string;
      html: string;
      text: string;
      redirectedTo?: string | null;
    }
  | {
      allowed: false;
      error: string;
      metadata: EmailIsolationMetadata;
    };

function evaluateEmailIsolation(params: {
  to: string[];
  cc: string[];
  bcc: string[];
  replyTo: string | null;
  subject: string;
  html: string;
  text: string;
  fromEmail?: string;
  config?: EmailIsolationConfig;
}): IsolationEvaluation {
  const cfg = params.config;
  const environmentClass = detectEnvironmentClass(cfg);
  const rawMode = (cfg?.mode ?? process.env.EMAIL_ISOLATION_MODE ?? "")
    .trim()
    .toLowerCase();

  let effectiveMode: EmailIsolationMode;
  if (!rawMode) {
    if (environmentClass === "non_production") {
      return {
        allowed: false,
        error:
          "Email isolation fail-closed: EMAIL_ISOLATION_MODE is required in staging, preview, local, and test environments.",
        metadata: {
          mode: "unconfigured",
          action: "blocked_misconfigured",
          suppressed: false,
          environmentClass,
        },
      };
    }
    effectiveMode = "off";
  } else if (
    rawMode === "off" ||
    rawMode === "allowlist" ||
    rawMode === "redirect" ||
    rawMode === "suppress"
  ) {
    effectiveMode = rawMode;
  } else {
    return {
      allowed: false,
      error:
        "Email isolation fail-closed: invalid EMAIL_ISOLATION_MODE value.",
      metadata: {
        mode: "unconfigured",
        action: "blocked_misconfigured",
        suppressed: false,
        environmentClass,
      },
    };
  }

  if (environmentClass === "non_production" && effectiveMode === "off") {
    return {
      allowed: false,
      error:
        "Email isolation fail-closed: EMAIL_ISOLATION_MODE=off is prohibited in staging, preview, local, and test environments.",
      metadata: {
        mode: "off",
        action: "blocked_misconfigured",
        suppressed: false,
        environmentClass,
      },
    };
  }

  // Suppressed mode never sends mail or resolves a From address, so short-circuit
  // after verifying the environment/mode gate and before sender validation.
  if (effectiveMode === "suppress") {
    return {
      allowed: true,
      mode: "suppress",
      environmentClass,
      suppress: true,
      to: params.to,
      cc: params.cc,
      bcc: params.bcc,
      replyTo: params.replyTo,
      subject: params.subject,
      html: params.html,
      text: params.text,
    };
  }

  const rawProdSender = (
    cfg?.productionSender ?? process.env.EMAIL_PRODUCTION_SENDER ?? ""
  ).trim();
  let prodSenderBare: string | null = null;
  if (rawProdSender) {
    prodSenderBare = extractBareEmailAddress(rawProdSender);
    if (!prodSenderBare) {
      return {
        allowed: false,
        error:
          "Email isolation fail-closed: EMAIL_PRODUCTION_SENDER is malformed.",
        metadata: {
          mode: effectiveMode,
          action: "blocked_misconfigured",
          suppressed: false,
          environmentClass,
        },
      };
    }
  }

  if (effectiveMode !== "off" && prodSenderBare && params.fromEmail) {
    const fromBare = extractBareEmailAddress(params.fromEmail);
    if (!fromBare || fromBare === prodSenderBare) {
      return {
        allowed: false,
        error:
          "Email isolation fail-closed: isolated environment cannot send using EMAIL_PRODUCTION_SENDER.",
        metadata: {
          mode: effectiveMode,
          action: "blocked_misconfigured",
          suppressed: false,
          environmentClass,
        },
      };
    }
  }

  if (effectiveMode === "allowlist") {
    const parsedAllowlist = parseQaAllowlist(
      cfg?.qaAllowlist ?? process.env.EMAIL_QA_ALLOWLIST,
    );
    if (!parsedAllowlist.ok) {
      return {
        allowed: false,
        error: parsedAllowlist.error,
        metadata: {
          mode: "allowlist",
          action: "blocked_misconfigured",
          suppressed: false,
          environmentClass,
        },
      };
    }

    const allRecipients = [...params.to, ...params.cc, ...params.bcc];
    const disallowed = allRecipients.filter(
      (addr) => !isAddressAllowlisted(addr, parsedAllowlist.allowlist),
    );
    if (disallowed.length > 0) {
      const masked = disallowed.map(maskEmailAddress);
      return {
        allowed: false,
        error: `Email delivery blocked by staging QA allowlist (${disallowed.length} recipient${disallowed.length === 1 ? "" : "s"} not allowlisted).`,
        metadata: {
          mode: "allowlist",
          action: "blocked_non_allowlisted",
          suppressed: false,
          blockedRecipients: masked,
          environmentClass,
        },
      };
    }

    const safeReplyTo =
      params.replyTo && isAddressAllowlisted(params.replyTo, parsedAllowlist.allowlist)
        ? params.replyTo
        : null;

    return {
      allowed: true,
      mode: "allowlist",
      environmentClass,
      suppress: false,
      to: params.to,
      cc: params.cc,
      bcc: params.bcc,
      replyTo: safeReplyTo,
      subject: params.subject,
      html: params.html,
      text: params.text,
    };
  }

  if (effectiveMode === "redirect") {
    const rawRedirect = (
      cfg?.qaRedirectTo ?? process.env.EMAIL_QA_REDIRECT_TO ?? ""
    ).trim();
    if (!isValidEmailAddress(rawRedirect)) {
      return {
        allowed: false,
        error:
          "Email isolation fail-closed: EMAIL_QA_REDIRECT_TO must be a valid email address in redirect mode.",
        metadata: {
          mode: "redirect",
          action: "blocked_misconfigured",
          suppressed: false,
          environmentClass,
        },
      };
    }
    const redirectBare = rawRedirect.toLowerCase();
    if (prodSenderBare && redirectBare === prodSenderBare) {
      return {
        allowed: false,
        error:
          "Email isolation fail-closed: EMAIL_QA_REDIRECT_TO cannot equal EMAIL_PRODUCTION_SENDER.",
        metadata: {
          mode: "redirect",
          action: "blocked_misconfigured",
          suppressed: false,
          environmentClass,
        },
      };
    }

    const maskedTargets = [...params.to, ...params.cc, ...params.bcc]
      .map(maskEmailAddress)
      .join(", ");
    const safeHtmlTargets = escapeHtmlNotice(maskedTargets);
    const safeSubject = params.subject.startsWith("[QA REDIRECT]")
      ? params.subject
      : `[QA REDIRECT] ${params.subject}`;

    return {
      allowed: true,
      mode: "redirect",
      environmentClass,
      suppress: false,
      to: [rawRedirect],
      cc: [],
      bcc: [],
      replyTo: null,
      subject: safeSubject,
      html: `<p style="font-size:12px;color:#4b5563;">[QA Redirect Notice — Original target(s): ${safeHtmlTargets}]</p>\n${params.html}`,
      text: `[QA Redirect Notice — Original target(s): ${maskedTargets}]\n\n${params.text}`,
      redirectedTo: rawRedirect,
    };
  }

  return {
    allowed: true,
    mode: "off",
    environmentClass,
    suppress: false,
    to: params.to,
    cc: params.cc,
    bcc: params.bcc,
    replyTo: params.replyTo,
    subject: params.subject,
    html: params.html,
    text: params.text,
  };
}

export function preflightEmailDelivery(
  input: Pick<SendTransactionalEmailInput, "to" | "cc" | "bcc" | "replyTo">,
  config?: ResendTransportConfig,
): EmailDeliveryPreflightResult {
  assertServerOnly();

  const toRes = normalizeRecipientList(input.to);
  const ccRes = normalizeRecipientList(input.cc);
  const bccRes = normalizeRecipientList(input.bcc);
  const environmentClass = detectEnvironmentClass(config?.isolation);

  if (!toRes.ok || toRes.addresses.length === 0 || !ccRes.ok || !bccRes.ok) {
    return {
      allowed: false,
      httpStatus: 400,
      errorCode: "BAD_REQUEST",
      error: "Invalid recipient email address.",
      isolation: {
        mode: "unconfigured",
        action: "blocked_misconfigured",
        suppressed: false,
        environmentClass,
      },
    };
  }

  if (input.replyTo && !isValidEmailAddress(input.replyTo)) {
    return {
      allowed: false,
      httpStatus: 400,
      errorCode: "BAD_REQUEST",
      error: "Invalid reply-to email address.",
      isolation: {
        mode: "unconfigured",
        action: "blocked_misconfigured",
        suppressed: false,
        environmentClass,
      },
    };
  }

  const apiKey = (config?.apiKey ?? process.env.RESEND_API_KEY)?.trim();
  const fromEmail = (config?.fromEmail ?? process.env.RESEND_FROM_EMAIL)?.trim();
  const replyTo = input.replyTo ? input.replyTo.trim() : null;

  const isolation = evaluateEmailIsolation({
    to: toRes.addresses,
    cc: ccRes.addresses,
    bcc: bccRes.addresses,
    replyTo,
    subject: "",
    html: "",
    text: "",
    fromEmail,
    config: config?.isolation,
  });

  if (!isolation.allowed) {
    const isAllowlistBlock =
      isolation.metadata.action === "blocked_non_allowlisted";
    return {
      allowed: false,
      httpStatus: isAllowlistBlock ? 403 : 503,
      errorCode: isAllowlistBlock ? "FORBIDDEN" : "INTERNAL_ERROR",
      error: isolation.error,
      isolation: isolation.metadata,
    };
  }

  if (isolation.suppress) {
    return {
      allowed: true,
      deliveryMode: "suppressed",
      isolation: {
        mode: "suppress",
        action: "suppressed",
        suppressed: true,
        environmentClass: isolation.environmentClass,
      },
    };
  }

  const metadata: EmailIsolationMetadata = {
    mode: isolation.mode,
    action:
      isolation.mode === "redirect"
        ? "redirected"
        : isolation.mode === "allowlist"
          ? "allowlist_allowed"
          : "live_allowed",
    suppressed: false,
    redirectedTo: isolation.redirectedTo ?? null,
    environmentClass: isolation.environmentClass,
  };

  if (apiKey && fromEmail) {
    return {
      allowed: true,
      deliveryMode: "resend",
      isolation: metadata,
    };
  }

  // Only allow Supabase Auth's default emailer when positively classified as
  // live production with isolation explicitly off and Resend unconfigured.
  if (isolation.environmentClass === "production" && isolation.mode === "off") {
    return {
      allowed: true,
      deliveryMode: "supabase_default",
      isolation: metadata,
    };
  }

  return {
    allowed: false,
    httpStatus: 503,
    errorCode: "INTERNAL_ERROR",
    error:
      "Email isolation fail-closed: transactional mailer is not configured for this isolated environment.",
    isolation: {
      mode: isolation.mode,
      action: "blocked_misconfigured",
      suppressed: false,
      environmentClass: isolation.environmentClass,
    },
  };
}

export async function sendEmailWithResend(
  input: SendTransactionalEmailInput,
  config?: ResendTransportConfig,
): Promise<SendEmailResult> {
  assertServerOnly();

  const toRes = normalizeRecipientList(input.to);
  const ccRes = normalizeRecipientList(input.cc);
  const bccRes = normalizeRecipientList(input.bcc);
  if (!toRes.ok || toRes.addresses.length === 0 || !ccRes.ok || !bccRes.ok) {
    return {
      ok: false,
      provider: "resend",
      retryable: false,
      permanent: true,
      error: "Invalid recipient email address.",
    };
  }

  if (input.replyTo && !isValidEmailAddress(input.replyTo)) {
    return {
      ok: false,
      provider: "resend",
      retryable: false,
      permanent: true,
      error: "Invalid reply-to email address.",
    };
  }

  const apiKey = (config?.apiKey ?? process.env.RESEND_API_KEY)?.trim();
  const fromEmail = (config?.fromEmail ?? process.env.RESEND_FROM_EMAIL)?.trim();
  const replyTo = input.replyTo ? input.replyTo.trim() : null;

  const isolation = evaluateEmailIsolation({
    to: toRes.addresses,
    cc: ccRes.addresses,
    bcc: bccRes.addresses,
    replyTo,
    subject: input.subject,
    html: input.html,
    text: input.text,
    fromEmail,
    config: config?.isolation,
  });

  if (!isolation.allowed) {
    return {
      ok: false,
      provider: "resend_isolated",
      retryable: false,
      permanent: true,
      blockedByIsolation: true,
      error: isolation.error,
      isolation: isolation.metadata,
    };
  }

  if (isolation.suppress) {
    const maskedAll = [...toRes.addresses, ...ccRes.addresses, ...bccRes.addresses].map(
      maskEmailAddress,
    );
    const suppressedId = input.idempotencyKey
      ? `isolated-suppressed:${input.idempotencyKey.slice(0, 120)}`
      : "isolated-suppressed";
    return {
      ok: true,
      provider: "resend_isolated",
      messageId: suppressedId,
      httpStatus: 204,
      suppressed: true,
      isolation: {
        mode: "suppress",
        action: "suppressed",
        suppressed: true,
        blockedRecipients: maskedAll,
        environmentClass: isolation.environmentClass,
      },
    };
  }

  if (!apiKey || !fromEmail) {
    return {
      ok: false,
      provider: "resend",
      retryable: true,
      permanent: false,
      error:
        "Resend provider not configured: set RESEND_API_KEY and RESEND_FROM_EMAIL.",
    };
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
  };

  if (input.idempotencyKey) {
    headers["Idempotency-Key"] = input.idempotencyKey.slice(0, 255);
  }

  const body: Record<string, unknown> = {
    from: fromEmail,
    to: isolation.to,
    subject: isolation.subject,
    html: isolation.html,
    text: isolation.text,
  };

  if (isolation.cc.length > 0) {
    body.cc = isolation.cc;
  }
  if (isolation.bcc.length > 0) {
    body.bcc = isolation.bcc;
  }
  if (isolation.replyTo) {
    body.reply_to = isolation.replyTo;
  }

  const fetchFn = config?.fetchImpl ?? fetch;
  const timeoutMs = config?.timeoutMs ?? 10_000;

  try {
    const response = await fetchFn(RESEND_EMAILS_ENDPOINT, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });

    const json = (await response.json().catch(() => null)) as {
      id?: string;
      message?: string;
      name?: string;
    } | null;

    const isolationMetadata: EmailIsolationMetadata = {
      mode: isolation.mode,
      action:
        isolation.mode === "redirect"
          ? "redirected"
          : isolation.mode === "allowlist"
            ? "allowlist_allowed"
            : "live_allowed",
      suppressed: false,
      redirectedTo: isolation.redirectedTo ?? null,
      environmentClass: isolation.environmentClass,
    };

    if (response.ok) {
      return {
        ok: true,
        provider: "resend",
        messageId: json?.id ?? "resend-accepted",
        httpStatus: response.status,
        isolation: isolationMetadata,
      };
    }

    const message =
      json?.message ??
      `Resend API responded with HTTP ${response.status}.`;
    const isRetryable =
      response.status === 429 || response.status >= 500;

    return {
      ok: false,
      provider: "resend",
      retryable: isRetryable,
      permanent: !isRetryable,
      error: message,
      httpStatus: response.status,
      isolation: isolationMetadata,
    };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Network failure calling Resend.";
    return {
      ok: false,
      provider: "resend",
      retryable: true,
      permanent: false,
      error: message,
    };
  }
}
