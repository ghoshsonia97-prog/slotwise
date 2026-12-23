import {
  asPaymentAdminBridge,
  isPaymentSchemaMissingError,
} from "@/lib/payments/types";
import type { OnlinePaymentAvailabilityConfig } from "@/lib/payments/razorpay-checkout-client";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { isRazorpayPaymentsEnabled } from "@/schemas/server-env";

/**
 * Resolves whether a storefront can accept online Razorpay Partner payments
 * without ever exposing merchant tokens to public browser props.
 */
export async function getStorefrontOnlinePaymentConfig(
  businessId: string,
): Promise<OnlinePaymentAvailabilityConfig> {
  if (!isRazorpayPaymentsEnabled()) {
    return { enabled: false, supportedCurrencies: [] };
  }

  const admin = asPaymentAdminBridge(createSupabaseAdminClient());
  const { data, error } = await admin
    .from("business_payment_accounts")
    .select(
      "connection_status, supported_currencies, public_token, access_token_encrypted",
    )
    .eq("business_id", businessId)
    .maybeSingle();

  if (error) {
    if (!isPaymentSchemaMissingError(error)) {
      console.error(
        "[payments/storefront] Unable to inspect payment eligibility:",
        error.message,
      );
    }
    return { enabled: false, supportedCurrencies: [] };
  }

  const account = data as {
    connection_status?: string;
    supported_currencies?: string[];
    public_token?: string | null;
    access_token_encrypted?: string | null;
  } | null;

  if (
    !account ||
    account.connection_status !== "connected" ||
    !account.public_token ||
    !account.access_token_encrypted
  ) {
    return { enabled: false, supportedCurrencies: [] };
  }

  return {
    enabled: true,
    supportedCurrencies: Array.isArray(account.supported_currencies)
      ? account.supported_currencies
      : ["INR"],
  };
}
