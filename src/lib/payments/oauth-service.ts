import crypto from "node:crypto";
import { sanitizeNextPath } from "@/lib/auth/redirect";
import {
  computeSha256Hex,
  createSignedOAuthState,
  decryptSecretToken,
  encryptSecretToken,
  verifySignedOAuthState,
} from "@/lib/payments/crypto";
import {
  buildPartnerAuthorizeUrl,
  exchangeOAuthCode,
  RazorpayApiError,
  refreshOAuthToken,
  revokeOAuthToken,
} from "@/lib/payments/razorpay-partner";
import {
  asPaymentAdminBridge,
  type BusinessPaymentAccountRow,
  type PaymentAdminBridge,
} from "@/lib/payments/types";
import { getRazorpayPartnerConfig } from "@/schemas/server-env";

const TOKEN_REFRESH_BUFFER_MS = 5 * 60 * 1000;
export const RAZORPAY_OAUTH_NONCE_COOKIE = "slotwise_rzp_oauth_nonce";
export const RAZORPAY_OAUTH_STATE_TTL_SECONDS = 600;

export function initiateBusinessRazorpayOAuth(params: {
  businessId: string;
  userId: string;
  returnTo?: string;
}): { authorizeUrl: string; nonce: string; maxAgeSeconds: number } {
  const cfg = getRazorpayPartnerConfig();
  const fallbackReturnTo = `/dashboard/${params.businessId}/settings`;
  const safeReturnTo = sanitizeNextPath(params.returnTo, fallbackReturnTo);
  const nonce = crypto.randomBytes(24).toString("base64url");
  const state = createSignedOAuthState(
    {
      businessId: params.businessId,
      userId: params.userId,
      returnTo: safeReturnTo,
      nonce,
      ttlMs: RAZORPAY_OAUTH_STATE_TTL_SECONDS * 1000,
    },
    cfg.oauthStateSecret,
  );
  const authorizeUrl = buildPartnerAuthorizeUrl({
    clientId: cfg.clientId,
    redirectUri: cfg.oauthRedirectUri,
    state,
    scope: "read_write",
  });
  return {
    authorizeUrl,
    nonce,
    maxAgeSeconds: RAZORPAY_OAUTH_STATE_TTL_SECONDS,
  };
}

export async function completeBusinessRazorpayOAuthCallback(
  params: {
    code: string;
    state: string;
    authenticatedUserId: string;
    expectedNonce: string | null | undefined;
  },
  adminClient: PaymentAdminBridge,
  fetchImpl: typeof fetch = fetch,
): Promise<{
  businessId: string;
  returnTo: string;
  razorpayAccountId: string | null;
}> {
  const cfg = getRazorpayPartnerConfig();
  const expectedNonce = params.expectedNonce?.trim() ?? "";
  if (!expectedNonce) {
    throw new Error(
      "OAUTH_NONCE_MISSING: Missing OAuth browser binding cookie.",
    );
  }

  const parsedState = verifySignedOAuthState(
    params.state,
    cfg.oauthStateSecret,
    {
      expectedUserId: params.authenticatedUserId,
      expectedNonce,
    },
  );

  const { data: ownership, error: ownerErr } = await adminClient
    .from("business_members")
    .select("id, role, is_active")
    .eq("business_id", parsedState.businessId)
    .eq("user_id", params.authenticatedUserId)
    .eq("is_active", true)
    .maybeSingle();

  if (ownerErr || !ownership || ownership.role !== "owner") {
    throw new Error(
      "OAUTH_FORBIDDEN: Only an active business owner can connect a Razorpay account.",
    );
  }

  // Atomically consume the OAuth state nonce once across concurrent/replayed
  // callbacks using PostgreSQL rate-limit bucket row locking (maxHits=1).
  const nonceBucketKey = `rzp_oauth_nonce:${computeSha256Hex(parsedState.nonce)}`;
  const { data: nonceRows, error: nonceErr } = await adminClient.rpc(
    "check_rate_limit",
    {
      p_bucket_key: nonceBucketKey,
      p_max_hits: 1,
      p_window_seconds: RAZORPAY_OAUTH_STATE_TTL_SECONDS,
    },
  );
  const nonceClaim = (
    Array.isArray(nonceRows) ? nonceRows[0] : nonceRows
  ) as { allowed?: boolean } | null | undefined;
  if (nonceErr || !nonceClaim || nonceClaim.allowed !== true) {
    throw new Error(
      "OAUTH_NONCE_REPLAYED: OAuth authorization state has already been used or could not be verified.",
    );
  }

  const tokens = await exchangeOAuthCode(
    {
      clientId: cfg.clientId,
      clientSecret: cfg.clientSecret,
      redirectUri: cfg.oauthRedirectUri,
      code: params.code,
    },
    fetchImpl,
  );

  if (!tokens.access_token || !tokens.public_token) {
    throw new Error(
      "OAUTH_TOKEN_INVALID: Razorpay response omitted access_token or public_token.",
    );
  }

  const now = Date.now();
  const expiresAt = tokens.expires_in
    ? new Date(now + tokens.expires_in * 1000).toISOString()
    : null;
  const accessEncrypted = encryptSecretToken(
    tokens.access_token,
    cfg.tokenEncryptionKey,
    parsedState.businessId,
  );
  const refreshEncrypted = tokens.refresh_token
    ? encryptSecretToken(
        tokens.refresh_token,
        cfg.tokenEncryptionKey,
        parsedState.businessId,
      )
    : null;

  const scopes = tokens.scope
    ? tokens.scope.split(/[\s,]+/).filter(Boolean)
    : ["read_write"];
  const isLiveMode = tokens.public_token.startsWith("rzp_live_");

  const { error: upsertErr } = await adminClient
    .from("business_payment_accounts")
    .upsert(
      {
        business_id: parsedState.businessId,
        provider: "razorpay",
        connection_status: "connected",
        razorpay_account_id: tokens.razorpay_account_id ?? null,
        public_token: tokens.public_token,
        access_token_encrypted: accessEncrypted,
        refresh_token_encrypted: refreshEncrypted,
        token_expires_at: expiresAt,
        scopes,
        is_live_mode: isLiveMode,
        connected_by: params.authenticatedUserId,
        connected_at: new Date(now).toISOString(),
        revoked_at: null,
        last_error: null,
      },
      { onConflict: "business_id" },
    );

  if (upsertErr) {
    throw new Error(
      `OAUTH_PERSIST_FAILED: Unable to store merchant payment connection (${upsertErr.message}).`,
    );
  }

  await adminClient.from("audit_logs").insert({
    business_id: parsedState.businessId,
    actor_id: params.authenticatedUserId,
    action: "payment.merchant_connected",
    target_type: "business_payment_account",
    target_id: parsedState.businessId,
    metadata: {
      provider: "razorpay",
      razorpayAccountId: tokens.razorpay_account_id ?? null,
      isLiveMode,
      scopes,
    },
  });

  return {
    businessId: parsedState.businessId,
    returnTo: parsedState.returnTo,
    razorpayAccountId: tokens.razorpay_account_id ?? null,
  };
}

export async function getValidMerchantCredentials(
  params: { businessId: string; paymentAccountId?: string },
  adminClient: PaymentAdminBridge,
  fetchImpl: typeof fetch = fetch,
): Promise<{
  account: BusinessPaymentAccountRow;
  accessToken: string;
  publicToken: string;
}> {
  const cfg = getRazorpayPartnerConfig();
  let query = adminClient
    .from("business_payment_accounts")
    .select("*")
    .eq("business_id", params.businessId)
    .eq("connection_status", "connected");

  if (params.paymentAccountId) {
    query = query.eq("id", params.paymentAccountId);
  }

  const { data: account, error } = await query.maybeSingle();
  const row = account as BusinessPaymentAccountRow | null;
  if (
    error ||
    !row ||
    !row.access_token_encrypted ||
    !row.public_token
  ) {
    throw new Error(
      "PAYMENT_ACCOUNT_NOT_CONNECTED: Active Razorpay merchant connection not found.",
    );
  }

  const expiresMs = row.token_expires_at
    ? new Date(row.token_expires_at).getTime()
    : Number.POSITIVE_INFINITY;
  const needsRefresh =
    Number.isFinite(expiresMs) && expiresMs <= Date.now() + TOKEN_REFRESH_BUFFER_MS;

  if (!needsRefresh) {
    return {
      account: row,
      accessToken: decryptSecretToken(
        row.access_token_encrypted,
        cfg.tokenEncryptionKey,
        row.business_id,
      ),
      publicToken: row.public_token,
    };
  }

  if (!row.refresh_token_encrypted) {
    await adminClient
      .from("business_payment_accounts")
      .update({
        connection_status: "error",
        last_error: "OAuth access token expired and no refresh token is stored.",
      })
      .eq("id", row.id);
    throw new Error(
      "PAYMENT_TOKEN_EXPIRED: Merchant must reconnect Razorpay account.",
    );
  }

  const refreshPlain = decryptSecretToken(
    row.refresh_token_encrypted,
    cfg.tokenEncryptionKey,
    row.business_id,
  );

  let refreshed;
  try {
    refreshed = await refreshOAuthToken(
      {
        clientId: cfg.clientId,
        clientSecret: cfg.clientSecret,
        refreshToken: refreshPlain,
      },
      fetchImpl,
    );
  } catch (refreshErr) {
    // Re-read once in case a concurrent worker already rotated and saved newer tokens.
    const { data: latestRaw } = await adminClient
      .from("business_payment_accounts")
      .select("*")
      .eq("id", row.id)
      .eq("connection_status", "connected")
      .maybeSingle();
    const latest = latestRaw as BusinessPaymentAccountRow | null;
    if (
      latest?.access_token_encrypted &&
      latest.public_token &&
      latest.access_token_encrypted !== row.access_token_encrypted
    ) {
      const latestExp = latest.token_expires_at
        ? new Date(latest.token_expires_at).getTime()
        : Number.POSITIVE_INFINITY;
      if (!Number.isFinite(latestExp) || latestExp > Date.now() + TOKEN_REFRESH_BUFFER_MS) {
        return {
          account: latest,
          accessToken: decryptSecretToken(
            latest.access_token_encrypted,
            cfg.tokenEncryptionKey,
            latest.business_id,
          ),
          publicToken: latest.public_token,
        };
      }
    }

    if (
      refreshErr instanceof RazorpayApiError &&
      (refreshErr.status === 400 || refreshErr.status === 401)
    ) {
      await adminClient
        .from("business_payment_accounts")
        .update({
          connection_status: "error",
          last_error: refreshErr.message.slice(0, 300),
        })
        .eq("id", row.id);
      throw new Error(
        "PAYMENT_TOKEN_EXPIRED: Merchant must reconnect Razorpay account.",
      );
    }
    throw refreshErr;
  }

  if (!refreshed.access_token) {
    await adminClient
      .from("business_payment_accounts")
      .update({
        connection_status: "error",
        last_error: "OAuth refresh response omitted access token.",
      })
      .eq("id", row.id);
    throw new Error(
      "PAYMENT_TOKEN_EXPIRED: Merchant must reconnect Razorpay account.",
    );
  }

  const nextAccessEnc = encryptSecretToken(
    refreshed.access_token,
    cfg.tokenEncryptionKey,
    row.business_id,
  );
  const nextRefreshEnc = refreshed.refresh_token
    ? encryptSecretToken(
        refreshed.refresh_token,
        cfg.tokenEncryptionKey,
        row.business_id,
      )
    : row.refresh_token_encrypted;
  const nextPublicToken = refreshed.public_token ?? row.public_token;
  const nextExpiresAt = refreshed.expires_in
    ? new Date(Date.now() + refreshed.expires_in * 1000).toISOString()
    : row.token_expires_at;

  await adminClient
    .from("business_payment_accounts")
    .update({
      public_token: nextPublicToken,
      access_token_encrypted: nextAccessEnc,
      refresh_token_encrypted: nextRefreshEnc,
      token_expires_at: nextExpiresAt,
      last_error: null,
    })
    .eq("id", row.id);

  return {
    account: {
      ...row,
      public_token: nextPublicToken,
      token_expires_at: nextExpiresAt,
    },
    accessToken: refreshed.access_token,
    publicToken: nextPublicToken,
  };
}

export async function disconnectBusinessRazorpayAccount(
  params: { businessId: string; actorId: string },
  adminClient: PaymentAdminBridge,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const cfg = getRazorpayPartnerConfig();
  const { data } = await adminClient
    .from("business_payment_accounts")
    .select("*")
    .eq("business_id", params.businessId)
    .maybeSingle();

  const row = data as BusinessPaymentAccountRow | null;
  if (!row) return;

  if (row.access_token_encrypted) {
    try {
      const accessPlain = decryptSecretToken(
        row.access_token_encrypted,
        cfg.tokenEncryptionKey,
        row.business_id,
      );
      await revokeOAuthToken(
        {
          clientId: cfg.clientId,
          clientSecret: cfg.clientSecret,
          token: accessPlain,
          tokenTypeHint: "access_token",
        },
        fetchImpl,
      );
    } catch (err) {
      console.error("[payments/oauth] Token revocation warning:", err);
    }
  }

  await adminClient
    .from("business_payment_accounts")
    .update({
      connection_status: "disconnected",
      public_token: null,
      access_token_encrypted: null,
      refresh_token_encrypted: null,
      token_expires_at: null,
      revoked_at: new Date().toISOString(),
      last_error: null,
    })
    .eq("id", row.id);

  await adminClient.from("audit_logs").insert({
    business_id: params.businessId,
    actor_id: params.actorId,
    action: "payment.merchant_disconnected",
    target_type: "business_payment_account",
    target_id: row.id,
    metadata: { razorpayAccountId: row.razorpay_account_id },
  });
}

export { asPaymentAdminBridge };
