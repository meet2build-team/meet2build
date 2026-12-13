import { createClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServiceClient } from "@/lib/supabase/service";

vi.mock("@supabase/supabase-js", () => ({ createClient: vi.fn() }));

afterEach(() => {
  vi.mocked(createClient).mockReset();
  vi.unstubAllEnvs();
});

describe("createServiceClient", () => {
  it("creates a client with the service-role key and no session", () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-key");

    createServiceClient();

    expect(createClient).toHaveBeenCalledWith(
      "https://project.supabase.co",
      "service-key",
      {
        auth: {
          autoRefreshToken: false,
          detectSessionInUrl: false,
          persistSession: false,
        },
      },
    );
  });

  it("throws when the service-role key is missing", () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");

    expect(() => createServiceClient()).toThrow(
      "Supabase service role is not configured",
    );
    expect(createClient).not.toHaveBeenCalled();
  });

  it("throws when the project URL is missing", () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-key");

    expect(() => createServiceClient()).toThrow();
  });
});