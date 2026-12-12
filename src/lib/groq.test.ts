import { afterEach, describe, expect, it, vi } from "vitest";
import { requestGroq } from "@/lib/groq";

vi.mock("node:timers/promises", () => ({ setTimeout: vi.fn(async () => undefined) }));

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFetch(...responses: (Response | Error)[]) {
  const fetchMock = vi.fn<typeof fetch>(async () => {
    const next = responses.shift();
    if (!next) throw new Error("No more responses");
    if (next instanceof Error) throw next;
    return next;
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const later = () => Date.now() + 60_000;
const signal = () => new AbortController().signal;

describe("requestGroq", () => {
  it("sends JSON with the key and returns the answer", async () => {
    const fetchMock = stubFetch(Response.json({ ok: true }));

    const response = await requestGroq("/chat/completions", { model: "m" }, "key", signal(), later());

    expect(response?.status).toBe(200);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.groq.com/openai/v1/chat/completions");
    expect(init?.headers).toEqual({ Authorization: "Bearer key", "Content-Type": "application/json" });
    expect(JSON.parse(String(init?.body))).toEqual({ model: "m" });
  });

  it("sends a form as it is, without a JSON content type", async () => {
    const fetchMock = stubFetch(Response.json({ text: "" }));
    const form = new FormData();
    form.set("model", "whisper-large-v3");

    await requestGroq("/audio/transcriptions", form, "key", signal(), later());

    const [, init] = fetchMock.mock.calls[0];
    expect(init?.body).toBe(form);
    expect(init?.headers).toEqual({ Authorization: "Bearer key" });
  });

  it("retries busy and failing answers", async () => {
    const fetchMock = stubFetch(
      new Response("busy", { status: 429 }),
      new Response("down", { status: 503 }),
      Response.json({ ok: true }),
    );

    const response = await requestGroq("/chat/completions", {}, "key", signal(), later());

    expect(response?.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("returns the last answer after three attempts", async () => {
    const fetchMock = stubFetch(
      new Response("", { status: 500 }),
      new Response("", { status: 500 }),
      new Response("", { status: 500 }),
    );

    const response = await requestGroq("/chat/completions", {}, "key", signal(), later());

    expect(response?.status).toBe(500);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("does not retry answers that will not change", async () => {
    const fetchMock = stubFetch(new Response("", { status: 400 }));

    const response = await requestGroq("/chat/completions", {}, "key", signal(), later());

    expect(response?.status).toBe(400);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not wait past the deadline for a retry", async () => {
    const fetchMock = stubFetch(new Response("", { status: 429, headers: { "retry-after": "120" } }));

    const response = await requestGroq("/chat/completions", {}, "key", signal(), later());

    expect(response?.status).toBe(429);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("returns null when the network fails or the deadline has passed", async () => {
    stubFetch(new TypeError("fetch failed"));
    expect(await requestGroq("/chat/completions", {}, "key", signal(), later())).toBeNull();

    const fetchMock = stubFetch();
    expect(await requestGroq("/chat/completions", {}, "key", signal(), Date.now() - 1)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("throws when the request is cancelled", async () => {
    stubFetch();
    const controller = new AbortController();
    controller.abort();

    await expect(
      requestGroq("/chat/completions", {}, "key", controller.signal, later()),
    ).rejects.toThrow();
  });
});
