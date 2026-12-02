import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Shared setup for the live integration tests (*.integration.test.ts).
//
// They sign up throwaway users and create projects, so they only run when
// SUPABASE_INTEGRATION_TESTS=1 and only against a Supabase stack on this
// machine with its public key. They never delete data; each run uses new,
// uniquely named users. See "Тестове" in README.md for the commands.
//
// CI sets these variables for its disposable `supabase start` stack.

export const integrationEnabled = process.env.SUPABASE_INTEGRATION_TESTS === "1";

const localHosts = ["127.0.0.1", "localhost", "[::1]"];

// True for a legacy Supabase key (a JWT) whose role claim is "anon".
function isAnonJwt(key: string) {
  const parts = key.split(".");
  if (parts.length !== 3) return false;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return payload?.role === "anon";
  } catch {
    return false;
  }
}

// Throws unless the configured stack is local and the key is a public one.
// Runs before any request; error messages never include the key.
function localStack() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) {
    throw new Error(
      "Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY to the local Supabase stack",
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL is not a valid URL");
  }
  if (
    parsed.protocol !== "http:" ||
    !localHosts.includes(parsed.hostname) ||
    parsed.username !== "" ||
    parsed.password !== ""
  ) {
    throw new Error(
      `Integration tests only run against a local Supabase stack, not ${parsed.hostname}`,
    );
  }

  // Only public keys: secret and service_role keys bypass RLS, which the
  // tests rely on.
  if (!key.startsWith("sb_publishable_") && !isAnonJwt(key)) {
    throw new Error(
      "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY must be the publishable key or the legacy anon key",
    );
  }

  return { url, key };
}

// A client without a session, as an anonymous visitor.
export function newClient(): SupabaseClient {
  const { url, key } = localStack();
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

// A prefix for this run's fixture names, unique across runs and workers.
export function uniqueTag(prefix: string) {
  return `${prefix}-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
}

export type TestUser = { id: string; email: string; client: SupabaseClient };

// Signs up a new user. Local email confirmation is off, so the user gets a
// session right away.
export async function signUp(tag: string, name: string): Promise<TestUser> {
  const client = newClient();
  const email = `${tag}-${name}@example.test`;
  const { data, error } = await client.auth.signUp({ email, password: "Password123!" });
  if (error || !data.session || !data.user) throw error ?? new Error("Sign-up returned no session");
  return { id: data.user.id, email, client };
}

// Calls a database function and throws on errors, for fixture setup.
export async function rpc(client: SupabaseClient, fn: string, args: object) {
  const { data, error } = await client.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.code} ${error.message}`);
  return data;
}
