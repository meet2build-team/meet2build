import { setTimeout as wait } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { requestDiarization } from "@/lib/audio/request-diarization";

// The pause between attempts; it honours the cancellation signal.
vi.mock("node:timers/promises", () => ({
  setTimeout: vi.fn(async (_ms: number, _value: unknown, options?: { signal?: AbortSignal }) => {
    options?.signal?.throwIfAborted();
  }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(wait).mockClear();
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

const config = { endpoint: "http://diarization.test/diarize", token: "t".repeat(32) };
const audio = new Blob([new Uint8Array([1, 2, 3])], { type: "audio/mpeg" });
const later = () => Date.now() + 60_000;
const signal = () => new AbortController().signal;
const status = (code: number, headers?: HeadersInit) => new Response(null, { status: code, headers });

describe("requestDiarization", () => {
  it("retries a temporary failure and returns the success", async () => {
    const fetchMock = stubFetch(status(503), Response.json({ segments: [] }));

    const response = await requestDiarization(audio, config, signal(), later());

    expect(response?.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(wait).toHaveBeenCalledWith(1_000, undefined, expect.anything());
    // The same audio is sent again.
    expect(fetchMock.mock.calls[1][1]?.body).toBe(audio);
  });

  it("retries an unreachable service", async () => {
    const fetchMock = stubFetch(new TypeError("fetch failed"), Response.json({ segments: [] }));

    expect((await requestDiarization(audio, config, signal(), later()))?.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("stops after the initial attempt and two retries", async () => {
    const fetchMock = stubFetch(status(502), status(500), status(429), status(200));

    expect((await requestDiarization(audio, config, signal(), later()))?.status).toBe(429);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(vi.mocked(wait).mock.calls.map(([ms]) => ms)).toEqual([1_000, 2_000]);
  });

  it("returns null after three unreachable attempts", async () => {
    const fetchMock = stubFetch(new TypeError("a"), new TypeError("b"), new TypeError("c"));

    expect(await requestDiarization(audio, config, signal(), later())).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each([400, 401, 403, 413, 422, 504])("does not retry status %i", async (code) => {
    const fetchMock = stubFetch(status(code), status(200));

    expect((await requestDiarization(audio, config, signal(), later()))?.status).toBe(code);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("waits as long as Retry-After asks", async () => {
    stubFetch(status(503, { "retry-after": "5" }), status(200));

    await requestDiarization(audio, config, signal(), later());

    expect(wait).toHaveBeenCalledWith(5_000, undefined, expect.anything());
  });

  it("does not wait past the deadline for a retry", async () => {
    const fetchMock = stubFetch(status(503, { "retry-after": "120" }), status(200));

    expect((await requestDiarization(audio, config, signal(), later()))?.status).toBe(503);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(wait).not.toHaveBeenCalled();
  });

  it("gives each attempt only the time that is left", async () => {
    const fetchMock = stubFetch(status(503), status(200));
    const deadline = Date.now() + 30_000;

    await requestDiarization(audio, config, signal(), deadline);

    for (const [, init] of fetchMock.mock.calls) {
      const timeout = Number(new Headers(init?.headers).get("X-Timeout-Ms"));
      expect(timeout).toBeGreaterThan(0);
      expect(timeout).toBeLessThanOrEqual(30_000);
    }
  });

  it("returns null without a request when the deadline has passed", async () => {
    const fetchMock = stubFetch();

    expect(await requestDiarization(audio, config, signal(), Date.now() - 1)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stops retrying when the request is cancelled during the pause", async () => {
    const controller = new AbortController();
    const fetchMock = stubFetch(status(503), status(200));
    vi.mocked(wait).mockImplementationOnce(async () => {
      controller.abort();
      controller.signal.throwIfAborted();
    });

    await expect(requestDiarization(audio, config, controller.signal, later())).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
