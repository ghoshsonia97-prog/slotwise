import { apiSuccess } from "@/lib/api-response";
import { isSupabaseConfigured } from "@/schemas/env";

export async function GET() {
  return apiSuccess({
    service: "slotwise",
    status: "ok",
    supabaseConfigured: isSupabaseConfigured(),
    timestamp: new Date().toISOString(),
  });
}
