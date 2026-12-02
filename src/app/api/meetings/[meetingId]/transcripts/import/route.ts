import { authenticate } from "@/lib/api/auth";
import { isUuid, readJsonObject } from "@/lib/api/request";
import { errorResponse, internalError, jsonResponse } from "@/lib/api/response";
import { readUploadedTxt, UploadedTxtError } from "@/lib/files/read-uploaded-txt";

type Context = { params: Promise<{ meetingId: string }> };

// Downloading and checking a TXT file of at most 500,000 characters.
const readTimeoutMs = 30_000;

// Imports a confirmed TXT file of the meeting as a new transcript version.
// The text is saved unchanged, without segments, through save_transcript,
// which checks membership and rejects the save with PT409 when
// expected_version_id is not the latest version. No AI service is called.
//
// readUploadedTxt only returns files of this meeting that the user can see
// and that were confirmed as uploaded, so a missing, unconfirmed or
// inaccessible file returns 404.
export async function POST(request: Request, { params }: Context) {
  const auth = await authenticate();
  if (auth instanceof Response) return auth;

  const { meetingId } = await params;
  if (!isUuid(meetingId)) return errorResponse(400, "Invalid meeting ID");

  const body = await readJsonObject(request);
  if (body instanceof Response) return body;

  const fileId = body.file_id;
  const expectedVersionId = body.expected_version_id;

  if (!isUuid(fileId)) return errorResponse(400, "Invalid file ID");
  // Must be sent explicitly: null for the first version, otherwise the ID
  // of the latest version the user has seen.
  if (expectedVersionId !== null && !isUuid(expectedVersionId)) {
    return errorResponse(400, "expected_version_id must be a UUID or null");
  }

  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(readTimeoutMs)]);

  let text: string;
  try {
    text = await readUploadedTxt(auth.supabase, meetingId, fileId, signal);
  } catch (error) {
    if (signal.aborted) {
      return errorResponse(504, "Reading the TXT file was cancelled or timed out");
    }
    if (!(error instanceof UploadedTxtError) || error.status === 500) {
      return internalError("Failed to read uploaded TXT file", error);
    }
    if (error.status >= 500) console.error(error.message, error.cause);
    return errorResponse(error.status, error.message);
  }

  // Not aborted once started: the save may already be committed.
  const { data, error } = await auth.supabase.rpc("save_transcript", {
    p_meeting_id: meetingId,
    p_expected_version_id: expectedVersionId,
    p_full_text: text,
    p_segments: [],
  });

  // 42501: the meeting does not exist or the user is not a member.
  if (error?.code === "42501") return errorResponse(404, "Meeting not found");
  // 22023: the database rejected the text.
  if (error?.code === "22023") return errorResponse(400, "Invalid transcript data");
  // PT409: another version was saved after expected_version_id.
  if (error?.code === "PT409") {
    return errorResponse(409, "Transcript version conflict");
  }
  if (error) return internalError("Failed to import transcript", error);

  return jsonResponse(data, 201);
}
