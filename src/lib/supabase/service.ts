import { createClient } from "@supabase/supabase-js";

// Creates a Supabase client with the service-role key. It bypasses RLS, so
// use it only for database functions that are granted to service_role and
// that no user may call, such as finish_jira_export. Never use it to read
// or write on behalf of a user; ./server.ts does that under RLS.
//
// The key comes from SUPABASE_SERVICE_ROLE_KEY, which has no NEXT_PUBLIC_
// prefix, so Next.js never sends it to the browser. Import this file from
// server code only. Create a new client for each request.
//
// Throws when the URL or the key is not set. Callers check this before
// they change any data, so a missing key cannot leave work half done.
export function createServiceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !key) {
    throw new Error("Supabase service role is not configured");
  }

  return createClient(url, key, {
    auth: {
      autoRefreshToken: false,
      detectSessionInUrl: false,
      persistSession: false,
    },
  });
}