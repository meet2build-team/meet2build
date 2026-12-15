import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { RegisterForm } from "@/components/auth/register-form";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

// The HTML the browser has before React hydrates. If the form is submitted
// then (JavaScript disabled, slow or failed), the browser sends it itself:
// with GET, the email and password would end up in the URL.
describe("RegisterForm before hydration", () => {
  it("submits the email and password with POST, never in the URL", () => {
    const html = renderToStaticMarkup(createElement(RegisterForm));
    const form = html.match(/<form\b[^>]*>/)?.[0] ?? "";

    expect(form).toMatch(/\bmethod="post"/i);
    expect(form).not.toMatch(/\baction=/);
    expect(html).toContain('name="email"');
    expect(html).toContain('name="password"');
  });
});
