import { z } from "zod";

const RESEND_EMAILS_ENDPOINT = "https://api.resend.com/emails";
const emailAddressSchema = z.string().trim().email().max(254);

export interface SendTransactionalEmailInput {
  to: string;
  subject: string;
  html: string;
  text: string;
  idempotencyKey?: string;
  replyTo?: string | null;
}

export type SendEmailResult =
  | {
      ok: true;
      provider: "resend";
      messageId: string;
      httpStatus: number;
    }
  | {
      ok: false;
      provider: "resend";
      retryable: boolean;
      permanent: boolean;
      error: string;
      httpStatus?: number;
    };

export interface ResendTransportConfig {
  apiKey?: string;
  fromEmail?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export function isValidEmailAddress(email: string | null | undefined): boolean {
  if (!email) return false;
  return emailAddressSchema.safeParse(email).success;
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

export async function sendEmailWithResend(
  input: SendTransactionalEmailInput,
  config?: ResendTransportConfig,
): Promise<SendEmailResult> {
  assertServerOnly();

  const recipient = input.to.trim();
  if (!isValidEmailAddress(recipient)) {
    return {
      ok: false,
      provider: "resend",
      retryable: false,
      permanent: true,
      error: "Invalid recipient email address.",
    };
  }

  const apiKey = (config?.apiKey ?? process.env.RESEND_API_KEY)?.trim();
  const fromEmail = (config?.fromEmail ?? process.env.RESEND_FROM_EMAIL)?.trim();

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
    to: [recipient],
    subject: input.subject,
    html: input.html,
    text: input.text,
  };

  if (input.replyTo && isValidEmailAddress(input.replyTo)) {
    body.reply_to = input.replyTo.trim();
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

    if (response.ok) {
      return {
        ok: true,
        provider: "resend",
        messageId: json?.id ?? "resend-accepted",
        httpStatus: response.status,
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
