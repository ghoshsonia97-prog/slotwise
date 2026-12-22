import { apiError } from "@/lib/api-response";
import { isRazorpayPaymentsEnabled } from "@/schemas/server-env";

export function ensureRazorpayPaymentsEnabledResponse() {
  if (!isRazorpayPaymentsEnabled()) {
    return apiError(
      "INTERNAL_ERROR",
      "Online payments are not enabled on this environment yet.",
      503,
    );
  }
  return null;
}
