import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as importTranscript } from "@/app/api/meetings/[meetingId]/transcripts/import/route";
import { requireUser } from "@/lib/auth";

vi.mock("@/lib/auth", () => ({ requireUser: vi.fn() }));

type Auth = Awaited<ReturnType<typeof requireUser>>;
type Result = { data: unknown; error: unknown };

const meetingId = "1c8d3a1f-5e2b-4d4f-8e3b-6a5f4e3d2c1b";
const fileId = "8de4ab8f-2f9c-4ebf-9fac-1b0a9f8e7d6c";
const versionId = "2d7e4b2a-6f3c-4e5a-9f4c-5b4a3f2e1d0c";

const saved = {
  id: "3e9f5c3b-7a4d-4f6b-8a5d-4c3b2a1f0e9d",
  meeting_id: meetingId,
  version_number: 2,
  full_text: "Hello",
  segment_count: 0,
  created_by: "9f8e7d6c-5b4a-4321-8fed-cba987654321",
  created_at: "2026-12-02T10:00:00Z",
};

const ok = (data: unknown): Result => ({ data, error: null });
const encode = (text: string) => new TextEncoder().encode(text);

function metadata(size: number, format = "txt") {
  return { storage_path: `${meetingId}/${fileId}`, format, size_bytes: size };
}

// Signs in a user whose client serves the TXT file `bytes`. The real
// readUploadedTxt runs on top: only the database and Storage are faked.
function signIn({
  bytes = encode("Hello"),
  meta,
  download,
  save = ok(saved),
}: { bytes?: Uint8Array<ArrayBuffer>; meta?: Result; download?: () => Promise<Result>; save?: Result } = {}) {
  const downloadFile = vi.fn(download ?? (async () => ok(new Blob([bytes]))));
  const supabase = {
    rpc: vi.fn((fn: string) => {
      if (fn === "get_uploaded_meeting_file") {
        const query = {
          abortSignal: vi.fn((): typeof query => query),
          maybeSingle: vi.fn(async () => meta ?? ok(metadata(bytes.byteLength))),
        };
        return query;
      }
      return Promise.resolve(save);
    }),
    storage: { from: vi.fn(() => ({ download: downloadFile })) },
  };

  vi.mocked(requireUser).mockResolvedValue({
    user: { id: saved.created_by },
    supabase,
  } as unknown as Auth);

  return { supabase, downloadFile };
}

// The arguments of each save_transcript call.
function saveCalls(supabase: ReturnType<typeof signIn>["supabase"]) {
  return supabase.rpc.mock.calls
    .map((call) => call as unknown[])
    .filter(([fn]) => fn === "save_transcript")
    .map(([, args]) => args);
}

function post(
  body: unknown,
  { id = meetingId, contentType = "application/json", signal }: { id?: string; contentType?: string; signal?: AbortSignal } = {},
) {
  return importTranscript(
    new Request(`http://localhost/api/meetings/${id}/transcripts/import`, {
      method: "POST",
      headers: { "Content-Type": contentType },
      body: typeof body === "string" ? body : JSON.stringify(body),
      signal,
    }),
    { params: Promise.resolve({ meetingId: id }) },
  );
}

async function expectJson(response: Response, status: number, body: unknown) {
  expect(response.status).toBe(status);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(await response.json()).toEqual(body);
}

const valid = { file_id: fileId, expected_version_id: versionId };

beforeEach(() => {
  vi.mocked(requireUser).mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /api/meetings/{meetingId}/transcripts/import", () => {
  describe("request validation", () => {
    it("returns 401 before reading the body", async () => {
      vi.mocked(requireUser).mockResolvedValue(null);
      await expectJson(await post("{"), 401, { error: "Unauthorized" });
    });

    it("returns 400 for an invalid meeting ID", async () => {
      const { supabase } = signIn();
      await expectJson(await post(valid, { id: "abc" }), 400, { error: "Invalid meeting ID" });
      expect(supabase.rpc).not.toHaveBeenCalled();
    });

    it("returns 415 for a non-JSON content type", async () => {
      const { supabase } = signIn();
      await expectJson(await post(valid, { contentType: "text/plain" }), 415, {
        error: "Content-Type must be application/json",
      });
      expect(supabase.rpc).not.toHaveBeenCalled();
    });

    it("returns 400 for malformed JSON and non-object bodies", async () => {
      signIn();
      await expectJson(await post("{"), 400, { error: "Request body must be valid JSON" });
      await expectJson(await post([valid]), 400, { error: "Request body must be a JSON object" });
    });

    it.each([undefined, null, "", "abc", 42, `${fileId}x`])(
      "returns 400 for the file ID %j",
      async (id) => {
        const { supabase } = signIn();
        await expectJson(await post({ ...valid, file_id: id }), 400, { error: "Invalid file ID" });
        expect(supabase.rpc).not.toHaveBeenCalled();
      },
    );

    it.each([undefined, "", "abc", 1, false])(
      "returns 400 for the expected version ID %j",
      async (expected) => {
        const { supabase } = signIn();
        await expectJson(await post({ ...valid, expected_version_id: expected }), 400, {
          error: "expected_version_id must be a UUID or null",
        });
        expect(supabase.rpc).not.toHaveBeenCalled();
      },
    );
  });

  describe("successful import", () => {
    it("saves the TXT text as a new version without segments and returns 201", async () => {
      const { supabase, downloadFile } = signIn({ bytes: encode("Hello") });

      await expectJson(await post(valid), 201, saved);
      expect(supabase.rpc).toHaveBeenCalledWith("get_uploaded_meeting_file", {
        p_meeting_id: meetingId,
        p_file_id: fileId,
      });
      expect(downloadFile).toHaveBeenCalledWith(
        `${meetingId}/${fileId}`,
        {},
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
      expect(saveCalls(supabase)).toEqual([
        {
          p_meeting_id: meetingId,
          p_expected_version_id: versionId,
          p_full_text: "Hello",
          p_segments: [],
        },
      ]);
    });

    it("imports the first version with expected_version_id null", async () => {
      const { supabase } = signIn();

      await expectJson(await post({ ...valid, expected_version_id: null }), 201, saved);
      expect(saveCalls(supabase)[0]).toMatchObject({ p_expected_version_id: null });
    });

    it("keeps spaces, tabs, line breaks and non-ASCII text unchanged", async () => {
      const text = "  Ана:\tздравей  \r\n\r\n  Bo: 👋 done \n\n";
      const { supabase } = signIn({ bytes: encode(text) });

      expect((await post(valid)).status).toBe(201);
      expect(saveCalls(supabase)[0]).toMatchObject({ p_full_text: text });
    });

    it("drops only a leading UTF-8 byte order mark", async () => {
      const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...encode(" Hello\n")]);
      const { supabase } = signIn({ bytes });

      expect((await post(valid)).status).toBe(201);
      expect(saveCalls(supabase)[0]).toMatchObject({ p_full_text: " Hello\n" });
    });
  });

  describe("file errors (no transcript is saved)", () => {
    it("returns 404 for a missing, unconfirmed or inaccessible file", async () => {
      const { supabase, downloadFile } = signIn({ meta: ok(null) });

      await expectJson(await post(valid), 404, { error: "Uploaded file not found" });
      expect(downloadFile).not.toHaveBeenCalled();
      expect(saveCalls(supabase)).toEqual([]);
    });

    it.each(["mp3", "wav"])("returns 400 for a %s file", async (format) => {
      const { supabase, downloadFile } = signIn({ meta: ok(metadata(5, format)) });

      await expectJson(await post(valid), 400, { error: "The uploaded file must be TXT" });
      expect(downloadFile).not.toHaveBeenCalled();
      expect(saveCalls(supabase)).toEqual([]);
    });

    it.each([
      ["invalid UTF-8", new Uint8Array([0x48, 0xff, 0xfe]), "TXT file must contain valid UTF-8 text"],
      ["a null character", encode("Hello\0"), "TXT content must not contain null characters"],
      ["only whitespace", encode(" \r\n\t "), "TXT content must not be empty"],
      ["too many characters", encode("a".repeat(500_001)), "TXT content must be at most 500000 characters"],
    ])("returns 400 for a TXT file with %s", async (_case, bytes, error) => {
      const { supabase } = signIn({ bytes });

      await expectJson(await post(valid), 400, { error });
      expect(saveCalls(supabase)).toEqual([]);
    });

    it("returns 400 without downloading a file registered as too large", async () => {
      const { supabase, downloadFile } = signIn({ meta: ok(metadata(2_000_004)) });

      await expectJson(await post(valid), 400, {
        error: "TXT content must be at most 500000 characters",
      });
      expect(downloadFile).not.toHaveBeenCalled();
      expect(saveCalls(supabase)).toEqual([]);
    });

    it("returns 409 when the stored file size differs from its registration", async () => {
      const { supabase } = signIn({ bytes: encode("Hello"), meta: ok(metadata(6)) });

      await expectJson(await post(valid), 409, {
        error: "File size does not match its registration",
      });
      expect(saveCalls(supabase)).toEqual([]);
    });

    it("returns 502 and logs when the download fails", async () => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const { supabase } = signIn({
        download: async () => ({ data: null, error: { message: "secret detail" } }),
      });

      await expectJson(await post(valid), 502, {
        error: "Could not download the uploaded TXT file",
      });
      expect(log).toHaveBeenCalledWith(
        "Could not download the uploaded TXT file",
        expect.objectContaining({ message: "secret detail" }),
      );
      expect(saveCalls(supabase)).toEqual([]);
    });

    it.each([
      ["the metadata query fails", { data: null, error: { code: "XX000", message: "secret detail" } }],
      ["the stored metadata is invalid", ok({ ...metadata(5), storage_path: "other/path" })],
    ])("returns a generic 500 when %s", async (_case, meta) => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const { supabase } = signIn({ meta });

      await expectJson(await post(valid), 500, { error: "Internal server error" });
      expect(log).toHaveBeenCalledWith("Failed to read uploaded TXT file", expect.anything());
      expect(saveCalls(supabase)).toEqual([]);
    });

    it("returns 504 without saving when the request is cancelled during the download", async () => {
      const controller = new AbortController();
      const { supabase } = signIn({
        download: async () => {
          controller.abort();
          return { data: null, error: { message: "aborted" } };
        },
      });

      await expectJson(await post(valid, { signal: controller.signal }), 504, {
        error: "Reading the TXT file was cancelled or timed out",
      });
      expect(saveCalls(supabase)).toEqual([]);
    });
  });

  describe("database errors when saving", () => {
    it.each([
      ["PT409", 409, "Transcript version conflict"],
      ["42501", 404, "Meeting not found"],
      ["22023", 400, "Invalid transcript data"],
    ])("maps %s to %i", async (code, status, error) => {
      signIn({ save: { data: null, error: { code, message: "detail" } } });
      await expectJson(await post(valid), status, { error });
    });

    it("returns a generic 500 and logs other database errors", async () => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      signIn({ save: { data: null, error: { code: "XX000", message: "secret detail" } } });

      await expectJson(await post(valid), 500, { error: "Internal server error" });
      expect(log).toHaveBeenCalledWith(
        "Failed to import transcript",
        expect.objectContaining({ code: "XX000" }),
      );
    });
  });
});
