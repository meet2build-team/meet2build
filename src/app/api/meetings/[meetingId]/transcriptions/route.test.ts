import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/meetings/[meetingId]/transcriptions/route";
import { assignSpeakers } from "@/lib/audio/assign-speakers";
import { getDiarizationConfig, requestDiarization } from "@/lib/audio/request-diarization";
import { requestGroqTranscription } from "@/lib/audio/request-groq-transcription";
import { requireUser } from "@/lib/auth";

vi.mock("@/lib/auth", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/audio/request-groq-transcription", () => ({ requestGroqTranscription: vi.fn() }));
vi.mock("@/lib/audio/request-diarization", () => ({
  getDiarizationConfig: vi.fn(),
  requestDiarization: vi.fn(),
}));
// The pause between diarization retries.
vi.mock("node:timers/promises", () => ({ setTimeout: vi.fn(async () => undefined) }));
vi.mock("@/lib/audio/assign-speakers", () => ({
  assignSpeakers: vi.fn((segments: unknown) => segments),
}));

const meetingId = "0b9c2b0e-4f1a-4c3e-9d2a-7f6e5d4c3b2a";
const fileId = "51f33787-6254-4fa7-ae22-d9263d00c8ba";
const versionId = "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const newVersionId = "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b";
const audioBytes = new Uint8Array([1, 2, 3, 4]);
const groqReply = { text: "Hello team", segments: [{ text: "Hello team", start: 0, end: 1.2 }] };

type Result = { data: unknown; error: unknown };
type Call = { name: string; args: Record<string, unknown>; signal?: AbortSignal };

// What the database answers. The latest transcript version is read twice at
// most: before the attempt and, after a failed save, to see whether it saved.
function setup(overrides: Partial<{
  audio: Result;
  versions: string[];
  download: Result;
  save: Result;
  record: Result;
}> = {}) {
  const state = {
    audio: { data: { storage_path: `${meetingId}/${fileId}`, format: "mp3", size_bytes: 4 }, error: null },
    versions: [versionId],
    download: { data: new Blob([audioBytes]), error: null },
    save: { data: { id: newVersionId, version_number: 2 }, error: null },
    record: { data: { id: "x" }, error: null },
    ...overrides,
  };
  const calls: Call[] = [];

  const rpc = vi.fn((name: string, args: Record<string, unknown>) => {
    const call: Call = { name, args };
    calls.push(call);
    const result = (): Result =>
      name === "get_uploaded_meeting_audio" ? state.audio
      : name === "save_transcript" ? state.save
      : name === "record_failed_transcription" ? state.record
      : { data: null, error: { code: "XX000" } };
    const builder = {
      abortSignal(signal: AbortSignal) { call.signal = signal; return builder; },
      maybeSingle: async () => result(),
      single: async () => result(),
      then: (resolve: (value: Result) => unknown, reject: (reason: unknown) => unknown) =>
        Promise.resolve(result()).then(resolve, reject),
    };
    return builder;
  });

  let versionReads = 0;
  const from = vi.fn(() => {
    const query = {
      select: () => query,
      eq: () => query,
      order: () => query,
      limit: () => query,
      abortSignal: () => query,
      maybeSingle: async () => {
        const id = state.versions[Math.min(versionReads++, state.versions.length - 1)];
        return { data: id ? { id } : null, error: null };
      },
    };
    return query;
  });
  const storage = { from: () => ({ download: async () => state.download }) };

  vi.mocked(requireUser).mockResolvedValue({
    user: { id: "user-1" },
    supabase: { rpc, from, storage },
  } as unknown as Awaited<ReturnType<typeof requireUser>>);

  return { calls, records: () => calls.filter((c) => c.name === "record_failed_transcription") };
}

function transcribe(body: unknown = { fileId, expectedVersionId: versionId }, signal?: AbortSignal) {
  return POST(
    new Request(`http://localhost/api/meetings/${meetingId}/transcriptions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    }),
    { params: Promise.resolve({ meetingId }) },
  );
}

async function expectError(response: Response, status: number, error: string) {
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error });
}

function groqAnswers(response: Response | null) {
  vi.mocked(requestGroqTranscription).mockResolvedValue(response);
}

function expectOneRecord(setupResult: ReturnType<typeof setup>, code: string) {
  const records = setupResult.records();
  expect(records).toHaveLength(1);
  expect(records[0].args).toEqual({
    p_attempt_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
    p_meeting_id: meetingId,
    p_file_id: fileId,
    p_model: "whisper-large-v3",
    p_failure_code: code,
  });
  // A separate time limit, never the processing signal.
  expect(records[0].signal?.aborted).toBe(false);
}

beforeEach(() => {
  vi.stubEnv("GROQ_API_KEY", "test-key");
  vi.stubEnv("DIARIZATION_ENABLED", "false");
  groqAnswers(Response.json(groqReply));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.mocked(requireUser).mockReset();
  vi.mocked(requestGroqTranscription).mockReset();
  vi.mocked(requestDiarization).mockReset();
  vi.mocked(getDiarizationConfig).mockReset();
  vi.mocked(assignSpeakers).mockImplementation((segments) => [...segments] as never);
  vi.restoreAllMocks();
});

describe("POST /api/meetings/[meetingId]/transcriptions", () => {
  it("saves a successful transcription and records no failure", async () => {
    const db = setup();

    const response = await transcribe();

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ id: newVersionId, version_number: 2 });
    expect(db.calls.map((c) => c.name)).toEqual(["get_uploaded_meeting_audio", "save_transcript"]);
  });

  it("records a provider error once and returns the same error as before", async () => {
    const db = setup();
    groqAnswers(new Response("provider details", { status: 500 }));

    await expectError(await transcribe(), 502, "Transcription provider could not process the audio");
    expectOneRecord(db, "provider_error");
    expect(db.calls.some((c) => c.name === "save_transcript")).toBe(false);
    // requestGroq already retried inside; the route does not call it again.
    expect(requestGroqTranscription).toHaveBeenCalledTimes(1);
  });

  it("records a timeout with its own database time limit", async () => {
    const db = setup();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.mocked(requestGroqTranscription).mockImplementation(async () => {
      vi.setSystemTime(Date.now() + 171_000);
      return Response.json(groqReply);
    });

    await expectError(await transcribe(), 504, "Transcription timed out");
    expectOneRecord(db, "timeout");
  });

  it.each([
    ["not configured", () => vi.stubEnv("GROQ_API_KEY", ""), 503, "Transcription is not configured", "not_configured"],
    ["a download failure", null, 502, "Could not download audio", "download_failed"],
    ["an invalid result", () => groqAnswers(Response.json({ text: "" })), 502, "Transcription provider returned an invalid result", "invalid_result"],
  ] as const)("records %s", async (_case, arrange, status, error, code) => {
    const db = setup(code === "download_failed" ? { download: { data: null, error: { message: "x" } } } : {});
    arrange?.();

    await expectError(await transcribe(), status, error);
    expectOneRecord(db, code);
  });

  describe("with diarization", () => {
    beforeEach(() => {
      vi.stubEnv("DIARIZATION_ENABLED", "true");
      vi.mocked(getDiarizationConfig).mockReturnValue({} as ReturnType<typeof getDiarizationConfig>);
    });

    it.each([
      [new Response(null, { status: 503 }), 503, "Diarization service is unavailable or could not process the audio", "diarization_error"],
      [new Response(null, { status: 504 }), 504, "Diarization timed out", "diarization_timeout"],
    ] as const)("records a diarization failure (%#)", async (reply, status, error, code) => {
      const db = setup();
      vi.mocked(requestDiarization).mockResolvedValue(reply);

      await expectError(await transcribe(), status, error);
      expectOneRecord(db, code);
    });

    // The real diarization client with its retries; only fetch is stubbed.
    async function realDiarization(...replies: Response[]) {
      const actual = await vi.importActual<typeof import("@/lib/audio/request-diarization")>(
        "@/lib/audio/request-diarization",
      );
      vi.mocked(getDiarizationConfig).mockReturnValue({
        endpoint: "http://diarization.test/diarize",
        token: "t".repeat(32),
      });
      vi.mocked(requestDiarization).mockImplementation(actual.requestDiarization);
      const fetchMock = vi.fn<typeof fetch>(async () => replies.shift() ?? new Response(null, { status: 500 }));
      vi.stubGlobal("fetch", fetchMock);
      return fetchMock;
    }

    it("saves one version without a failure when a retry succeeds", async () => {
      const db = setup();
      const fetchMock = await realDiarization(new Response(null, { status: 503 }), Response.json({ segments: [] }));

      expect((await transcribe()).status).toBe(201);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(db.calls.filter((c) => c.name === "save_transcript")).toHaveLength(1);
      expect(db.records()).toHaveLength(0);
      expect(requestGroqTranscription).toHaveBeenCalledTimes(1);
    });

    it("records one failure after the initial attempt and two retries fail", async () => {
      const db = setup();
      const fetchMock = await realDiarization(
        new Response(null, { status: 503 }),
        new Response(null, { status: 502 }),
        new Response(null, { status: 503 }),
      );

      await expectError(await transcribe(), 503, "Diarization service is unavailable or could not process the audio");
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expectOneRecord(db, "diarization_error");
      expect(requestGroqTranscription).toHaveBeenCalledTimes(1);
    });

    it("does not retry rejected credentials", async () => {
      const db = setup();
      const fetchMock = await realDiarization(new Response(null, { status: 401 }), Response.json({ segments: [] }));

      expect((await transcribe()).status).toBe(503);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expectOneRecord(db, "diarization_error");
    });

    it("records an invalid diarization result", async () => {
      const db = setup();
      vi.mocked(requestDiarization).mockResolvedValue(Response.json({ speakers: "nonsense" }));
      vi.mocked(assignSpeakers).mockImplementation(() => {
        throw new Error("Invalid diarization result");
      });

      await expectError(await transcribe(), 502, "Diarization service returned an invalid result");
      expectOneRecord(db, "diarization_invalid_result");
    });
  });

  it("records a save conflict", async () => {
    const db = setup({ save: { data: null, error: { code: "PT409" } } });

    await expectError(await transcribe(), 409, "Transcript version conflict");
    expectOneRecord(db, "save_conflict");
  });

  it("records a failed save when no new version exists", async () => {
    const db = setup({ save: { data: null, error: { code: "XX000" } }, versions: [versionId, versionId] });

    await expectError(await transcribe(), 500, "Could not save transcript");
    expectOneRecord(db, "save_failed");
  });

  it("does not record a failure when the transcript may have been saved", async () => {
    const db = setup({ save: { data: null, error: { code: "" } }, versions: [versionId, newVersionId] });

    await expectError(await transcribe(), 500, "Could not save transcript");
    expect(db.records()).toHaveLength(0);
  });

  it("gives each failed request its own attempt", async () => {
    const db = setup();
    groqAnswers(new Response(null, { status: 500 }));
    await transcribe();
    groqAnswers(new Response(null, { status: 500 }));
    await transcribe();

    const ids = db.records().map((c) => c.args.p_attempt_id);
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it("returns the original error when recording fails, and logs only safe details", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    setup({ record: { data: null, error: { code: "PT404", message: "secret detail" } } });
    groqAnswers(new Response("provider details", { status: 500 }));

    await expectError(await transcribe(), 502, "Transcription provider could not process the audio");
    expect(log).toHaveBeenCalledWith("Failed to record the failed transcription", {
      failure: "provider_error",
      code: "PT404",
    });
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/secret detail|provider details|test-key/);
  });

  it("records nothing when the client goes away", async () => {
    const db = setup();
    const client = new AbortController();
    vi.mocked(requestGroqTranscription).mockImplementation(async () => {
      client.abort();
      return null;
    });

    expect((await transcribe(undefined, client.signal)).status).toBe(504);
    expect(db.records()).toHaveLength(0);
  });

  it.each([
    ["no session", {}, undefined, 401],
    ["an invalid body", {}, { fileId: "abc", expectedVersionId: null }, 400],
    ["an inaccessible file", { audio: { data: null, error: null } }, undefined, 404],
    ["audio over the limit", { audio: { data: { storage_path: "p", format: "mp3", size_bytes: 30_000_000 }, error: null } }, undefined, 413],
    ["a stale expected version", { versions: [newVersionId] }, undefined, 409],
    ["an audio size mismatch", { download: { data: new Blob([new Uint8Array(9)]), error: null } }, undefined, 409],
  ] as const)("records nothing for %s", async (name, overrides, body, status) => {
    const db = setup(overrides as Parameters<typeof setup>[0]);
    if (name === "no session") vi.mocked(requireUser).mockResolvedValue(null);

    expect((await transcribe(body)).status).toBe(status);
    expect(db.records()).toHaveLength(0);
    expect(requestGroqTranscription).not.toHaveBeenCalled();
  });
});
