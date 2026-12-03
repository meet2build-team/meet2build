import { afterEach, describe, expect, it, vi } from "vitest";
import { ANALYSIS_NOT_AVAILABLE, formatDueDate, modelLabel, startAnalysis } from "@/lib/analysis";

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFetch(response: Response) {
  const fetchMock = vi.fn<typeof fetch>(async () => response);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const meetingId = "11111111-1111-4111-8111-111111111111";
const versionId = "22222222-2222-4222-8222-222222222222";

describe("startAnalysis", () => {
  it("sends the version and the model and returns the new run", async () => {
    const run = {
      id: "33333333-3333-4333-8333-333333333333",
      transcript_version_id: versionId,
      model: "llama-3.3-70b-versatile",
      created_at: "2026-12-03T20:00:00Z",
    };
    const fetchMock = stubFetch(Response.json(run, { status: 201 }));

    const result = await startAnalysis(meetingId, versionId, run.model);

    expect(result).toEqual({ ok: true, run });
    const [path, init] = fetchMock.mock.calls[0];
    expect(path).toBe(`/api/meetings/${meetingId}/analyses`);
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({
      transcriptVersionId: versionId,
      model: run.model,
    });
  });

  it("says that the analysis is not available while the route is missing", async () => {
    stubFetch(new Response("<html>404</html>", { status: 404 }));

    const result = await startAnalysis(meetingId, versionId, "llama-3.3-70b-versatile");

    expect(result).toEqual({ ok: false, message: ANALYSIS_NOT_AVAILABLE, notAvailable: true });
  });

  it("keeps a JSON 404 from the route as a normal error", async () => {
    stubFetch(Response.json({ error: "Meeting not found" }, { status: 404 }));

    const result = await startAnalysis(meetingId, versionId, "llama-3.3-70b-versatile");

    expect(result).toEqual({
      ok: false,
      message: "Срещата не е намерена.",
      notAvailable: false,
    });
  });

  it("explains an invalid result structure", async () => {
    stubFetch(Response.json({ error: "Invalid analysis result" }, { status: 422 }));

    const result = await startAnalysis(meetingId, versionId, "openai/gpt-oss-120b");

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toContain("неправилен вид");
      expect(result.notAvailable).toBe(false);
    }
  });
});

describe("labels", () => {
  it("names a known model and keeps an unknown one", () => {
    expect(modelLabel("openai/gpt-oss-120b")).toBe("GPT-OSS 120B");
    expect(modelLabel("some-other-model")).toBe("some-other-model");
  });

  it("shows a due date without moving it to another day", () => {
    expect(formatDueDate("2026-12-05")).toContain("5");
    expect(formatDueDate("2026-12-05")).toContain("2026");
  });
});
