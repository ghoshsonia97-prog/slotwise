const RAZORPAY_AUTH_BASE = "https://auth.razorpay.com";
const RAZORPAY_API_BASE = "https://api.razorpay.com/v1";

export interface RazorpayOAuthTokens {
  access_token: string;
  token_type: string;
  expires_in: number;
  refresh_token?: string;
  public_token?: string;
  razorpay_account_id?: string;
  scope?: string;
}

export interface RazorpayOrderEntity {
  id: string;
  entity: "order";
  amount: number;
  amount_paid: number;
  amount_due: number;
  currency: string;
  receipt: string | null;
  status: "created" | "attempted" | "paid";
  created_at: number;
}

export interface RazorpayPaymentEntity {
  id: string;
  entity: "payment";
  amount: number;
  currency: string;
  status: "created" | "authorized" | "captured" | "refunded" | "failed";
  order_id: string | null;
  captured: boolean;
  created_at: number;
  error_description?: string | null;
}

export interface RazorpayRefundEntity {
  id: string;
  entity: "refund";
  amount: number;
  currency: string;
  payment_id: string;
  status: "pending" | "processed" | "failed";
  created_at: number;
  speed_processed?: string;
  notes?: Record<string, string>;
}

export class RazorpayApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code = "RAZORPAY_API_ERROR") {
    super(message);
    this.name = "RazorpayApiError";
    this.status = status;
    this.code = code;
  }
}

export function buildPartnerAuthorizeUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
  scope?: "read_only" | "read_write";
}): string {
  const url = new URL(`${RAZORPAY_AUTH_BASE}/authorize`);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("scope", params.scope ?? "read_write");
  url.searchParams.set("state", params.state);
  return url.toString();
}

async function parseRazorpayJson<T>(res: Response): Promise<T> {
  const text = await res.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new RazorpayApiError(
      `Invalid non-JSON response from Razorpay (HTTP ${res.status})`,
      res.status,
    );
  }

  if (!res.ok) {
    const errObj = (json as { error?: { description?: string; code?: string } })?.error;
    throw new RazorpayApiError(
      errObj?.description ?? `Razorpay request failed with HTTP ${res.status}`,
      res.status,
      errObj?.code ?? "RAZORPAY_API_ERROR",
    );
  }

  return json as T;
}

export async function exchangeOAuthCode(
  params: {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    code: string;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<RazorpayOAuthTokens> {
  const res = await fetchImpl(`${RAZORPAY_AUTH_BASE}/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: params.clientId,
      client_secret: params.clientSecret,
      grant_type: "authorization_code",
      redirect_uri: params.redirectUri,
      code: params.code,
    }),
  });
  return parseRazorpayJson<RazorpayOAuthTokens>(res);
}

export async function refreshOAuthToken(
  params: {
    clientId: string;
    clientSecret: string;
    refreshToken: string;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<RazorpayOAuthTokens> {
  const res = await fetchImpl(`${RAZORPAY_AUTH_BASE}/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: params.clientId,
      client_secret: params.clientSecret,
      grant_type: "refresh_token",
      refresh_token: params.refreshToken,
    }),
  });
  return parseRazorpayJson<RazorpayOAuthTokens>(res);
}

export async function revokeOAuthToken(
  params: {
    clientId: string;
    clientSecret: string;
    token: string;
    tokenTypeHint?: "access_token" | "refresh_token";
  },
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const res = await fetchImpl(`${RAZORPAY_AUTH_BASE}/revoke`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: params.clientId,
      client_secret: params.clientSecret,
      token: params.token,
      token_type_hint: params.tokenTypeHint ?? "access_token",
    }),
  });
  if (!res.ok) {
    throw new RazorpayApiError(
      `Failed to revoke Razorpay token (HTTP ${res.status})`,
      res.status,
    );
  }
}

export async function createMerchantOrder(
  params: {
    accessToken: string;
    amountSubunits: number;
    currency: string;
    receipt: string;
    notes?: Record<string, string>;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<RazorpayOrderEntity> {
  const res = await fetchImpl(`${RAZORPAY_API_BASE}/orders`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      amount: params.amountSubunits,
      currency: params.currency,
      receipt: params.receipt.slice(0, 40),
      payment_capture: 1,
      notes: params.notes ?? {},
    }),
  });
  return parseRazorpayJson<RazorpayOrderEntity>(res);
}

export async function fetchMerchantOrder(
  params: { accessToken: string; orderId: string },
  fetchImpl: typeof fetch = fetch,
): Promise<RazorpayOrderEntity> {
  const res = await fetchImpl(
    `${RAZORPAY_API_BASE}/orders/${encodeURIComponent(params.orderId)}`,
    {
      method: "GET",
      headers: { Authorization: `Bearer ${params.accessToken}` },
    },
  );
  return parseRazorpayJson<RazorpayOrderEntity>(res);
}

export async function fetchMerchantPayment(
  params: { accessToken: string; paymentId: string },
  fetchImpl: typeof fetch = fetch,
): Promise<RazorpayPaymentEntity> {
  const res = await fetchImpl(
    `${RAZORPAY_API_BASE}/payments/${encodeURIComponent(params.paymentId)}`,
    {
      method: "GET",
      headers: { Authorization: `Bearer ${params.accessToken}` },
    },
  );
  return parseRazorpayJson<RazorpayPaymentEntity>(res);
}

export async function createMerchantRefund(
  params: {
    accessToken: string;
    paymentId: string;
    amountSubunits: number;
    idempotencyKey: string;
    notes?: Record<string, string>;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<RazorpayRefundEntity> {
  const res = await fetchImpl(
    `${RAZORPAY_API_BASE}/payments/${encodeURIComponent(params.paymentId)}/refund`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        "Content-Type": "application/json",
        "X-Razorpay-Idempotency": params.idempotencyKey,
      },
      body: JSON.stringify({
        amount: params.amountSubunits,
        notes: params.notes ?? {},
      }),
    },
  );
  return parseRazorpayJson<RazorpayRefundEntity>(res);
}

export async function fetchPaymentRefunds(
  params: { accessToken: string; paymentId: string },
  fetchImpl: typeof fetch = fetch,
): Promise<{ items: RazorpayRefundEntity[] }> {
  const res = await fetchImpl(
    `${RAZORPAY_API_BASE}/payments/${encodeURIComponent(params.paymentId)}/refunds`,
    {
      method: "GET",
      headers: { Authorization: `Bearer ${params.accessToken}` },
    },
  );
  return parseRazorpayJson<{ items: RazorpayRefundEntity[] }>(res);
}
