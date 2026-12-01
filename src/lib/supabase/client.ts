import { createBrowserClient } from "@supabase/ssr";

// Creates a Supabase client for client components. It uses the session
// cookies set by the auth API routes, so every call runs under the database
// RLS policies. Use it only for Storage uploads and for database functions
// that have no API route; server code keeps using ./server.ts.
export function createClient() {
  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
  );
}
