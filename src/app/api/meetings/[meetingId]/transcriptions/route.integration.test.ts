// Live checks for failed transcriptions (FR-08) against a local Supabase
// stack: the route, the record_failed_transcription function, RLS and the
// history loader. Groq is mocked; requireUser hands the route a real client.
// See src/test/local-supabase.ts.
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as transcribe } from "@/app/api/meetings/[meetingId]/transcriptions/route";
import { loadFailedTranscriptions } from "@/lib/analysis-data";
import { requestGroqTranscription } from "@/lib/audio/request-groq-transcription";
import { requireUser } from "@/lib/auth";
import { integrationEnabled, newClient, rpc, signUp, type TestUser, uniqueTag } from "@/test/local-supabase";

vi.mock("@/lib/auth", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/audio/request-groq-transcription", () => ({ requestGroqTranscription: vi.fn() }));

const tag = uniqueTag("fr08");
const audioBytes = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x00]);

let owner: TestUser, outsider: TestUser;
let meetingId: string, otherMeetingId: string;
let audioId: string, pendingId: string, otherAudioId: string;

function as(user: TestUser) {
  vi.mocked(requireUser).mockResolvedValue({ user: { id: user.id }, supabase: user.client } as never);
}

async function upload(client: SupabaseClient, meeting: string, { confirm = true } = {}) {
  const [file] = await rpc(client, "register_meeting_file", {
    p_meeting_id: meeting,
    p_original_name: "standup.mp3",
    p_format: "mp3",
    p_size_bytes: audioBytes.byteLength,
  });
  const { error } = await client.storage
    .from("meeting-files")
    .upload(file.storage_path, audioBytes, { contentType: "audio/mpeg" });
  if (error) throw error;
  if (confirm) await rpc(client, "confirm_meeting_file_upload", { p_file_id: file.file_id });
  return file.file_id as string;
}

function post(expectedVersionId: string | null) {
  return transcribe(
    new Request(`http://localhost/api/meetings/${meetingId}/transcriptions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fileId: audioId, expectedVersionId }),
    }),
    { params: Promise.resolve({ meetingId }) },
  );
}

async function versions() {
  const { data, error } = await owner.client
    .from("transcript_versions")
    .select("id")
    .eq("meeting_id", meetingId);
  if (error) throw error;
  return data;
}

const failures = () => loadFailedTranscriptions(owner.client as never, meetingId);

function record(client: SupabaseClient, overrides: Record<string, unknown> = {}) {
  return client.rpc("record_failed_transcription", {
    p_attempt_id: crypto.randomUUID(),
    p_meeting_id: meetingId,
    p_file_id: audioId,
    p_model: "whisper-large-v3",
    p_failure_code: "timeout",
    ...overrides,
  });
}

describe.skipIf(!integrationEnabled)("failed transcriptions (local Supabase)", () => {
  beforeAll(async () => {
    [owner, outsider] = await Promise.all([signUp(tag, "owner"), signUp(tag, "outsider")]);
    const project = await rpc(owner.client, "create_project", { p_name: `FR-08 ${tag}` });
    meetingId = (await rpc(owner.client, "create_meeting", { p_project_id: project.id, p_title: "Audio" })).id;
    otherMeetingId = (await rpc(owner.client, "create_meeting", { p_project_id: project.id, p_title: "Other" })).id;
    [audioId, pendingId, otherAudioId] = await Promise.all([
      upload(owner.client, meetingId),
      upload(owner.client, meetingId, { confirm: false }),
      upload(owner.client, otherMeetingId),
    ]);
  });

  beforeEach(() => {
    vi.stubEnv("GROQ_API_KEY", "test-key");
    vi.stubEnv("DIARIZATION_ENABLED", "false");
    as(owner);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.mocked(requestGroqTranscription).mockReset();
  });

  it("lists a failed first transcription although the meeting has no transcript yet", async () => {
    vi.mocked(requestGroqTranscription).mockResolvedValue(new Response("provider details", { status: 500 }));

    expect((await post(null)).status).toBe(502);

    expect(await versions()).toEqual([]);
    expect(await failures()).toEqual([
      expect.objectContaining({ file_name: "standup.mp3", failure_code: "provider_error" }),
    ]);
  });

  it("records each failed request separately, newest first, and shows them only to members", async () => {
    vi.mocked(requestGroqTranscription).mockResolvedValue(Response.json({ text: "" }));

    expect((await post(null)).status).toBe(502);

    const rows = await failures();
    expect(rows.map((row) => row.failure_code)).toEqual(["invalid_result", "provider_error"]);
    expect(new Set(rows.map((row) => row.id)).size).toBe(2);

    const seenByOutsider = await outsider.client.from("failed_transcriptions").select("id").eq("meeting_id", meetingId);
    expect(seenByOutsider).toMatchObject({ data: [], error: null });
    const seenByAnon = await newClient().from("failed_transcriptions").select("id");
    expect(seenByAnon.data ?? []).toEqual([]);
  });

  it("saves a successful retry of the same file as a version and keeps the failures", async () => {
    vi.mocked(requestGroqTranscription).mockResolvedValue(
      Response.json({ text: "Hello team", segments: [{ text: "Hello team", start: 0, end: 1 }] }),
    );

    const response = await post(null);

    expect(response.status).toBe(201);
    expect(await versions()).toHaveLength(1);
    expect(await failures()).toHaveLength(2);
  });

  it("records one attempt only once", async () => {
    const id = crypto.randomUUID();

    expect((await record(owner.client, { p_attempt_id: id })).error).toBeNull();
    expect((await record(owner.client, { p_attempt_id: id })).error).toMatchObject({ code: "PT409" });

    const { data } = await owner.client.from("failed_transcriptions").select("id").eq("id", id);
    expect(data).toHaveLength(1);
  });

  it("refuses records for another project, other files and unknown codes", async () => {
    expect((await record(outsider.client)).error).toMatchObject({ code: "PT404" });
    expect((await record(owner.client, { p_file_id: otherAudioId })).error).toMatchObject({ code: "PT404" });
    expect((await record(owner.client, { p_file_id: pendingId })).error).toMatchObject({ code: "PT404" });
    expect((await record(owner.client, { p_failure_code: "Groq said: secret" })).error).toMatchObject({ code: "23514" });
    expect((await record(newClient())).error).not.toBeNull();
  });

  it("cannot be written directly", async () => {
    const { error } = await owner.client.from("failed_transcriptions").insert({
      id: crypto.randomUUID(),
      meeting_id: meetingId,
      file_name: "x.mp3",
      model: "whisper-large-v3",
      failure_code: "timeout",
      created_by: owner.id,
    });
    expect(error).toMatchObject({ code: "42501" });
  });
});
