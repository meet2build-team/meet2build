import { afterEach, describe, expect, it, vi } from "vitest";
import { apiFetch, NETWORK_ERROR } from "@/lib/api-client";

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFetch(result: Response | Error) {
  const fetchMock = vi.fn<typeof fetch>(async () => {
    if (result instanceof Error) throw result;
    return result;
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function stubWindow() {
  const assign = vi.fn();
  vi.stubGlobal("window", { location: { assign } });
  return assign;
}

describe("apiFetch", () => {
  it("returns the parsed body of a successful response", async () => {
    stubFetch(Response.json({ id: "p1", name: "Demo" }, { status: 201 }));

    await expect(apiFetch("/api/projects", { method: "POST", body: { name: "Demo" } })).resolves.toEqual({
      ok: true,
      status: 201,
      data: { id: "p1", name: "Demo" },
    });
  });

  it("sends the body as JSON", async () => {
    const fetchMock = stubFetch(Response.json({}));

    await apiFetch("/api/projects", { method: "POST", body: { name: "Demo" } });

    expect(fetchMock).toHaveBeenCalledWith("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"name":"Demo"}',
    });
  });

  it("sends a GET request without a body by default", async () => {
    const fetchMock = stubFetch(Response.json([]));

    await apiFetch("/api/projects");

    expect(fetchMock).toHaveBeenCalledWith("/api/projects", { method: "GET" });
  });

  it("returns the message and status of an error response", async () => {
    stubFetch(Response.json({ error: "Project not found" }, { status: 404 }));

    await expect(apiFetch("/api/projects/p1")).resolves.toEqual({
      ok: false,
      status: 404,
      error: "Project not found",
    });
  });

  it("handles an error response without a JSON body", async () => {
    stubFetch(new Response("Bad gateway", { status: 502 }));

    await expect(apiFetch("/api/projects")).resolves.toEqual({
      ok: false,
      status: 502,
      error: "Request failed with status 502",
    });
  });

  it("returns null data for a successful response without a body", async () => {
    stubFetch(new Response(null, { status: 204 }));

    await expect(apiFetch("/api/projects/p1", { method: "DELETE" })).resolves.toEqual({
      ok: true,
      status: 204,
      data: null,
    });
  });

  it("reports a request that got no answer as status 0", async () => {
    stubFetch(new TypeError("fetch failed"));

    await expect(apiFetch("/api/projects")).resolves.toEqual({
      ok: false,
      status: 0,
      error: NETWORK_ERROR,
    });
  });

  it("sends the user to the login screen on 401", async () => {
    const assign = stubWindow();
    stubFetch(Response.json({ error: "Unauthorized" }, { status: 401 }));

    const result = await apiFetch("/api/projects");

    expect(assign).toHaveBeenCalledWith("/login");
    expect(result).toEqual({ ok: false, status: 401, error: "Unauthorized" });
  });

  it("keeps the user on the form on a wrong password at sign-in", async () => {
    const assign = stubWindow();
    stubFetch(Response.json({ error: "Invalid email or password" }, { status: 401 }));

    const result = await apiFetch("/api/auth/sign-in", {
      method: "POST",
      body: { email: "a@example.com", password: "wrong-password" },
    });

    expect(assign).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: false, status: 401, error: "Invalid email or password" });
  });
});
