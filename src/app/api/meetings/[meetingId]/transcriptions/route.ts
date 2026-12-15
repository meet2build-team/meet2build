import { assignSpeakers } from "@/lib/audio/assign-speakers";
import { normalizeTranscription } from "@/lib/audio/normalize-transcription";
import {
  getDiarizationConfig,
  requestDiarization,
} from "@/lib/audio/request-diarization";
import { requestGroqTranscription } from "@/lib/audio/request-groq-transcription";
import { requireUser } from "@/lib/auth";
import {
  TRANSCRIPTION_MODEL,
  type TranscriptionFailureCode,
} from "@/lib/transcription-failures";

export const maxDuration = 180;

const noStore = { "Cache-Control": "private, no-store" };
const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const maxAudioBytes = 25_000_000;

// Recording a failure has its own time limit, so it also works after the
// transcription itself timed out.
const recordTimeoutMs = 5_000;

function isUuid(value: unknown): value is string {
  return typeof value === "string" && uuidPattern.test(value);
}

type UploadedAudio = {
  storage_path: string;
  format: "wav" | "mp3";
  size_bytes: number;
};

type Supabase = NonNullable<Awaited<ReturnType<typeof requireUser>>>["supabase"];

function isUploadedAudio(value: unknown): value is UploadedAudio {
  return (
    typeof value === "object" &&
    value !== null &&
    "storage_path" in value &&
    typeof value.storage_path === "string" &&
    value.storage_path.length > 0 &&
    "format" in value &&
    (value.format === "wav" || value.format === "mp3") &&
    "size_bytes" in value &&
    typeof value.size_bytes === "number" &&
    Number.isSafeInteger(value.size_bytes) &&
    value.size_bytes > 0
  );
}

function fail(status: number, error: string) {
  return Response.json({ error }, { status, headers: noStore });
}

// Records a failed attempt for the processing history (FR-08). If that does
// not work, the caller still gets the original error; only the error code is
// logged.
async function recordFailure(
  supabase: Supabase,
  attempt: { id: string; meetingId: string; fileId: string },
  code: TranscriptionFailureCode,
) {
  try {
    const { error } = await supabase
      .rpc("record_failed_transcription", {
        p_attempt_id: attempt.id,
        p_meeting_id: attempt.meetingId,
        p_file_id: attempt.fileId,
        p_model: TRANSCRIPTION_MODEL,
        p_failure_code: code,
      })
      .abortSignal(AbortSignal.timeout(recordTimeoutMs));
    if (error) {
      console.error("Failed to record the failed transcription", { failure: code, code: error.code });
    }
  } catch (error) {
    console.error("Failed to record the failed transcription", {
      failure: code,
      name: error instanceof Error ? error.name : "unknown",
    });
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ meetingId: string }> },
) {
  const { meetingId } = await params;
  if (!isUuid(meetingId)) {
    return fail(400, "Invalid meeting ID");
  }

  const contentType = request.headers.get("content-type")?.split(";")[0]?.trim();
  if (contentType?.toLowerCase() !== "application/json") {
    return fail(415, "Expected application/json");
  }

  const body: unknown = await request.json().catch(() => null);
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return fail(400, "Invalid request body");
  }

  const { fileId, expectedVersionId, language } = body as {
    fileId?: unknown;
    expectedVersionId?: unknown;
    language?: unknown;
  };

  if (!isUuid(fileId)) {
    return fail(400, "Invalid file ID");
  }
  if (expectedVersionId !== null && !isUuid(expectedVersionId)) {
    return fail(400, "Expected version ID must be a UUID or null");
  }
  if (
    language !== undefined &&
    (typeof language !== "string" || !/^[a-z]{2}$/.test(language))
  ) {
    return fail(400, "Invalid transcription language");
  }

  const timeoutMs = 170_000;
  const deadline = Date.now() + timeoutMs;

  const signal = AbortSignal.any([
    request.signal,
    AbortSignal.timeout(timeoutMs),
  ]);

  let auth: Awaited<ReturnType<typeof requireUser>>;
  try {
    auth = await requireUser();
  } catch {
    // Supabase Auth is unreachable: a server error, not a 401.
    return signal.aborted || Date.now() >= deadline
      ? fail(504, "Transcription timed out")
      : fail(500, "Could not complete transcription");
  }
  if (!auth) return fail(401, "Unauthorized");
  const { supabase } = auth;

  const attempt = { id: crypto.randomUUID(), meetingId, fileId };
  const expectedId =
    typeof expectedVersionId === "string" ? expectedVersionId.toLowerCase() : null;
  // Set once the request is checked and the audio file is accessible. Only
  // failures after that are transcription attempts for the history.
  let attemptStarted = false;
  let recorded = false;
  let saving = false;

  // Returns the error and records it once. A client that went away saw no
  // failure, so nothing is recorded then.
  async function failAttempt(
    status: number,
    error: string,
    code: TranscriptionFailureCode,
  ) {
    if (attemptStarted && !recorded && !request.signal.aborted) {
      recorded = true;
      await recordFailure(supabase, attempt, code);
    }
    return fail(status, error);
  }

  // Whether a newer transcript version than expectedVersionId exists, or
  // null when that cannot be read.
  async function hasNewVersion() {
    try {
      const { data, error } = await supabase
        .from("transcript_versions")
        .select("id")
        .eq("meeting_id", meetingId)
        .order("version_number", { ascending: false })
        .limit(1)
        .abortSignal(AbortSignal.timeout(recordTimeoutMs))
        .maybeSingle();
      if (error) return null;
      return (data?.id ?? null) !== expectedId;
    } catch {
      return null;
    }
  }

  // Saving may have worked although no answer arrived. The failure is
  // recorded only when no new version exists.
  async function failSave(
    status: number,
    error: string,
    code: TranscriptionFailureCode,
  ) {
    if (attemptStarted && !request.signal.aborted && (await hasNewVersion()) === false) {
      return failAttempt(status, error, code);
    }
    return fail(status, error);
  }

  try {
    const { data: audio, error: metadataError } = await supabase
      .rpc("get_uploaded_meeting_audio", {
        p_meeting_id: meetingId,
        p_file_id: fileId,
      })
      .abortSignal(signal)
      .maybeSingle();

    if (signal.aborted) return fail(504, "Transcription timed out");
    if (metadataError) return fail(500, "Could not load audio metadata");
    if (!audio) return fail(404, "Uploaded audio file not found");
    if (!isUploadedAudio(audio)) {
      return fail(500, "Invalid stored audio metadata");
    }
    if (audio.size_bytes > maxAudioBytes) {
      return fail(413, "Audio exceeds the 25 MB transcription limit");
    }

    const { data: current, error: currentError } = await supabase
      .from("transcript_versions")
      .select("id")
      .eq("meeting_id", meetingId)
      .order("version_number", { ascending: false })
      .limit(1)
      .abortSignal(signal)
      .maybeSingle();

    if (signal.aborted) return fail(504, "Transcription timed out");
    if (currentError) return fail(500, "Could not load current transcript version");
    if ((current?.id ?? null) !== (expectedVersionId?.toLowerCase() ?? null)) {
      return fail(409, "Transcript version conflict");
    }

    attemptStarted = true;

    const apiKey = process.env.GROQ_API_KEY?.trim();
    if (!apiKey) {
      return failAttempt(503, "Transcription is not configured", "not_configured");
    }

    const diarizationSetting =
      process.env.DIARIZATION_ENABLED?.trim() || "false";

    if (diarizationSetting !== "true" && diarizationSetting !== "false") {
      return failAttempt(503, "Invalid diarization configuration", "not_configured");
    }

    const diarizationEnabled = diarizationSetting === "true";

    const diarizationConfig =
      diarizationEnabled ? getDiarizationConfig() : null;

    if (diarizationEnabled && !diarizationConfig) {
      return failAttempt(503, "Diarization is not configured", "not_configured");
    }

    const { data: file, error: downloadError } = await supabase.storage
      .from("meeting-files")
      .download(audio.storage_path, {}, { cache: "no-store", signal });

    if (signal.aborted) return failAttempt(504, "Transcription timed out", "timeout");
    if (downloadError || !file) {
      return failAttempt(502, "Could not download audio", "download_failed");
    }
    if (file.size !== audio.size_bytes) {
      return fail(409, "Audio size does not match its registration");
    }

    const mimeType = audio.format === "wav" ? "audio/wav" : "audio/mpeg";
    const audioBlob = file.slice(0, file.size, mimeType);

    const form = new FormData();
    form.set("file", audioBlob, `audio.${audio.format}`);
    form.set("model", TRANSCRIPTION_MODEL);
    form.set("response_format", "verbose_json");
    form.append("timestamp_granularities[]", "segment");
    if (language !== undefined) form.set("language", language);

    const groqResponse = await requestGroqTranscription(
      form,
      apiKey,
      signal,
      deadline,
    );

    if (signal.aborted || Date.now() >= deadline) {
      return failAttempt(504, "Transcription timed out", "timeout");
    }
    if (!groqResponse?.ok) {
      return failAttempt(
        groqResponse?.status === 429 ? 503 : 502,
        "Transcription provider could not process the audio",
        "provider_error",
      );
    }

    let transcript: ReturnType<typeof normalizeTranscription>;

    try {
      transcript = normalizeTranscription(await groqResponse.json());
    } catch {
      if (signal.aborted || Date.now() >= deadline) {
        return failAttempt(504, "Transcription timed out", "timeout");
      }
      return failAttempt(
        502,
        "Transcription provider returned an invalid result",
        "invalid_result",
      );
    }

    if (diarizationConfig) {
      if (transcript.p_segments.length === 0) {
        return failAttempt(
          502,
          "Transcription provider returned no usable timed segments",
          "invalid_result",
        );
      }

      const diarizationResponse = await requestDiarization(
        audioBlob,
        diarizationConfig,
        signal,
        deadline,
      );

      if (
        signal.aborted ||
        Date.now() >= deadline ||
        diarizationResponse?.status === 504
      ) {
        return failAttempt(504, "Diarization timed out", "diarization_timeout");
      }

      if (!diarizationResponse?.ok) {
        const status = diarizationResponse?.status;
        const unavailable =
          status === 401 || status === 403 || status === 503;

        return failAttempt(
          unavailable ? 503 : 502,
          "Diarization service is unavailable or could not process the audio",
          "diarization_error",
        );
      }

      try {
        const result: unknown = await diarizationResponse.json();

        transcript = {
          ...transcript,
          p_segments: assignSpeakers(transcript.p_segments, result),
        };
      } catch {
        if (signal.aborted || Date.now() >= deadline) {
          return failAttempt(504, "Diarization timed out", "diarization_timeout");
        }
        return failAttempt(
          502,
          "Diarization service returned an invalid result",
          "diarization_invalid_result",
        );
      }
    }

    if (signal.aborted || Date.now() >= deadline) {
      return failAttempt(504, "Transcription timed out", "timeout");
    }

    saving = true;
    const { data: saved, error: saveError } = await supabase
      .rpc("save_transcript", {
        p_meeting_id: meetingId,
        p_expected_version_id: expectedVersionId,
        ...transcript,
      })
      .abortSignal(signal)
      .single();
    saving = false;

    if (saveError?.code === "PT409") {
      return failAttempt(409, "Transcript version conflict", "save_conflict");
    }
    if (saveError?.code === "42501") return fail(403, "Project access denied");
    if (signal.aborted) return failSave(504, "Transcription timed out", "timeout");
    if (saveError || !saved) return failSave(500, "Could not save transcript", "save_failed");

    return Response.json(saved, { status: 201, headers: noStore });
  } catch {
    const timedOut = signal.aborted || Date.now() >= deadline;
    const status = timedOut ? 504 : 500;
    const error = timedOut ? "Transcription timed out" : "Could not complete transcription";
    const code: TranscriptionFailureCode = timedOut ? "timeout" : "unexpected_error";
    return saving ? failSave(status, error, code) : failAttempt(status, error, code);
  }
}
