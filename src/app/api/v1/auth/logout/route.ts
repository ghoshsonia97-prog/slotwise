import { apiPrivateError, apiPrivateSuccess } from "@/lib/api-response";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export async function POST() {
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.signOut();

  if (error) {
    return apiPrivateError("INTERNAL_ERROR", "Unable to sign out.", 500);
  }

  return apiPrivateSuccess({ signedOut: true });
}
