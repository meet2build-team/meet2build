// Live checks for issue #97 against a local Supabase stack (database
// functions, RLS and Storage). Only requireUser is replaced, to hand the
// route a real signed-in client. See src/test/local-supabase.ts.
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { POST as importTranscript } from "@/app/api/meetings/[meetingId]/transcripts/import/route";
import { requireUser } from "@/lib/auth";
import { integrationEnabled, rpc, signUp, type TestUser, uniqueTag } from "@/test/local-supabase";

vi.mock("@/lib/auth", () => ({ requireUser: vi.fn() }));

const tag = uniqueTag("it97");
const encode = (text: string) => new TextEncoder().encode(text);

// Spaces, tabs, Windows and Unix line breaks, Cyrillic and a non-BMP emoji.
const firstText = "  Ана:\tздравей, екип!  \r\n\r\n  Bo: 👋 готово \n\n";
const secondText = "Втора версия\n\tс отстъп\n";

let owner: TestUser, outsider: TestUser;
let meetingId: string, otherMeetingId: string;
let firstVersionId: string;

function as(user: TestUser) {
  vi.mocked(requireUser).mockResolvedValue({ user: { id: user.id }, supabase: user.client } as never);
}

function post(fileId: string, expectedVersionId: string | null, id = meetingId) {
  return importTranscript(
    new Request(`http://localhost/api/meetings/${id}/transcripts/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ file_id: fileId, expected_version_id: expectedVersionId }),
    }),
    { params: Promise.resolve({ meetingId: id }) },
  );
}

async function json(response: Response, status: number) {
  const body = await response.json();
  expect({ status: response.status, body }).toMatchObject({ status });
  return body;
}

// Registers, uploads and (unless `confirm` is false) confirms a file, the
// way the browser does before an import.
async function upload(
  client: SupabaseClient,
  meeting: string,
  bytes: Uint8Array,
  { format = "txt", confirm = true } = {},
) {
  const [file] = await rpc(client, "register_meeting_file", {
    p_meeting_id: meeting,
    p_original_name: `notes.${format}`,
    p_format: format,
    p_size_bytes: bytes.byteLength,
  });
  const { error } = await client.storage
    .from("meeting-files")
    .upload(file.storage_path, bytes, { contentType: format === "txt" ? "text/plain" : "audio/mpeg" });
  if (error) throw error;
  if (confirm) await rpc(client, "confirm_meeting_file_upload", { p_file_id: file.file_id });
  return file.file_id as string;
}

async function versions() {
  const { data, error } = await owner.client
    .from("transcript_versions")
    .select("id, version_number, full_text, segment_count")
    .eq("meeting_id", meetingId)
    .order("version_number");
  if (error) throw error;
  return data;
}

describe.skipIf(!integrationEnabled)("TXT transcript import (local Supabase)", () => {
  beforeAll(async () => {
    [owner, outsider] = await Promise.all([signUp(tag, "owner"), signUp(tag, "outsider")]);
    const project = await rpc(owner.client, "create_project", { p_name: `Issue 97 check ${tag}` });
    meetingId = (await rpc(owner.client, "create_meeting", { p_project_id: project.id, p_title: "Import" })).id;
    otherMeetingId = (await rpc(owner.client, "create_meeting", { p_project_id: project.id, p_title: "Other" })).id;
  }, 60_000);

  it("imports a confirmed TXT file as the first version, keeping its text exactly", async () => {
    const fileId = await upload(owner.client, meetingId, encode(firstText));
    as(owner);

    const saved = await json(await post(fileId, null), 201);
    expect(saved).toMatchObject({
      meeting_id: meetingId,
      version_number: 1,
      full_text: firstText,
      segment_count: 0,
      created_by: owner.id,
    });
    firstVersionId = saved.id;
    expect(await versions()).toEqual([
      { id: firstVersionId, version_number: 1, full_text: firstText, segment_count: 0 },
    ]);
  });

  it("adds a new version and keeps the earlier one", async () => {
    const fileId = await upload(owner.client, meetingId, encode(secondText));
    as(owner);

    expect(await json(await post(fileId, firstVersionId), 201)).toMatchObject({
      version_number: 2,
      full_text: secondText,
    });
    expect((await versions()).map((v) => [v.version_number, v.full_text])).toEqual([
      [1, firstText],
      [2, secondText],
    ]);
  });

  it("returns 409 for an outdated expected version without saving", async () => {
    const fileId = await upload(owner.client, meetingId, encode("Late edit"));
    as(owner);

    expect(await json(await post(fileId, firstVersionId), 409)).toEqual({ error: "Transcript version conflict" });
    expect(await json(await post(fileId, null), 409)).toEqual({ error: "Transcript version conflict" });
    expect(await versions()).toHaveLength(2);
  });

  it("returns 404 to a non-member without saving", async () => {
    const fileId = await upload(owner.client, meetingId, encode("Private notes"));
    as(outsider);

    expect(await json(await post(fileId, null), 404)).toEqual({ error: "Uploaded file not found" });
    expect(await versions()).toHaveLength(2);
  });

  it("returns 404 for an unconfirmed file and for a file of another meeting", async () => {
    const pending = await upload(owner.client, meetingId, encode("Not confirmed"), { confirm: false });
    const elsewhere = await upload(owner.client, otherMeetingId, encode("Other meeting"));
    as(owner);

    expect(await json(await post(pending, null), 404)).toEqual({ error: "Uploaded file not found" });
    expect(await json(await post(elsewhere, null), 404)).toEqual({ error: "Uploaded file not found" });
    expect(await versions()).toHaveLength(2);
  });

  it("returns 400 for an MP3 file and for invalid TXT content without saving", async () => {
    const mp3 = await upload(owner.client, meetingId, new Uint8Array([0x49, 0x44, 0x33, 0x04]), { format: "mp3" });
    const invalidUtf8 = await upload(owner.client, meetingId, new Uint8Array([0x48, 0xff, 0xfe]));
    const blank = await upload(owner.client, meetingId, encode(" \r\n\t "));
    as(owner);

    expect(await json(await post(mp3, null), 400)).toEqual({ error: "The uploaded file must be TXT" });
    expect(await json(await post(invalidUtf8, null), 400)).toEqual({ error: "TXT file must contain valid UTF-8 text" });
    expect(await json(await post(blank, null), 400)).toEqual({ error: "TXT content must not be empty" });
    expect(await versions()).toHaveLength(2);
  });
});
