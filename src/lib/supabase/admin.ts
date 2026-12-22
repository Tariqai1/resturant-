import { readFetch } from "./resilience";
import { createClient } from "@supabase/supabase-js";

export function createAdminClient() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const secretKey =
    process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!secretKey) {
    throw new Error("Missing SUPABASE_SECRET_KEY or SUPABASE_SERVICE_ROLE_KEY");
  }

  return createClient(supabaseUrl, secretKey, {
    global: { fetch: readFetch },
    db: { retry: false },
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}
