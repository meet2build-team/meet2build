import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The confirmation email must link to /auth/confirm with the parameters the
// route reads. Supabase's default link (.ConfirmationURL) would bypass it.
const supabaseDir = join(process.cwd(), "supabase");

describe("confirmation email template", () => {
  it("links to /auth/confirm with token_hash and type=email", () => {
    const template = readFileSync(join(supabaseDir, "templates/confirmation.html"), "utf8");

    expect(template).toContain(
      'href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email"',
    );
    expect(template).not.toContain(".ConfirmationURL");
  });

  it("is the template configured for local Supabase", () => {
    const config = readFileSync(join(supabaseDir, "config.toml"), "utf8");

    expect(config).toMatch(
      /\[auth\.email\.template\.confirmation\][^[]*content_path = "\.\/supabase\/templates\/confirmation\.html"/,
    );
  });
});
