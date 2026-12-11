import { loadMeetingAnalyses } from "@/lib/analysis-data";
import { ANALYSIS_MODELS } from "@/lib/analysis";
import { ANALYSIS_PROMPT_VERSION } from "@/lib/analysis-prompt";
import { saveAnalysisResultParams } from "@/lib/analysis-result";
import { analyzeTranscript, type AnalysisFailure } from "@/lib/analyze-transcript";
import { authenticate } from "@/lib/api/auth";
import { isUuid, readJsonObject } from "@/lib/api/request";
import { errorResponse, internalError, jsonResponse } from "@/lib/api/response";

export const maxDuration = 120;

const timeoutMs = 110_000;

type Context = { params: Promise<{ meetingId: string }> };

const modelIds: ReadonlySet<string> = new Set(ANALYSIS_MODELS.map((model) => model.id));

// The statuses the analysis screen expects (startAnalysis in analysis.ts).
const failureResponses: Record<AnalysisFailure, [number, string]> = {
  timeout: [504, "Analysis timed out"],
  too_long: [413, "Transcript is too long for the model"],
  invalid_result: [422, "The model returned an invalid result"],
  provider_error: [502, "The language model could not process the transcript"],
};

const failureReasons: Record<AnalysisFailure, string> = {
  timeout: "Моделът не отговори навреме.",
  too_long: "Текстът е твърде дълъг за този модел.",
  invalid_result: "Моделът върна резултат в неправилен вид.",
  provider_error: "Езиковият модел не успя да обработи текста.",
};

type Supabase = Exclude<Awaited<ReturnType<typeof authenticate>>, Response>["supabase"];

async function recordFailure(
  supabase: Supabase,
  run: { id: string; transcriptVersionId: string; model: string },
  failure: AnalysisFailure,
) {
  const { error } = await supabase
    .rpc("record_failed_analysis", {
      p_run_id: run.id,
      p_transcript_version_id: run.transcriptVersionId,
      p_model: run.model,
      p_prompt_version: ANALYSIS_PROMPT_VERSION,
      p_failure_reason: failureReasons[failure],
    })
    .abortSignal(AbortSignal.timeout(5_000));
  if (error) console.error("Failed to record the failed analysis", error);
}

export async function POST(request: Request, { params }: Context) {
  const auth = await authenticate();
  if (auth instanceof Response) return auth;

  const { meetingId } = await params;
  if (!isUuid(meetingId)) return errorResponse(400, "Invalid meeting ID");

  const body = await readJsonObject(request);
  if (body instanceof Response) return body;

  const { transcriptVersionId, model } = body;
  if (!isUuid(transcriptVersionId)) {
    return errorResponse(400, "Invalid transcript version ID");
  }
  if (typeof model !== "string" || !modelIds.has(model)) {
    return errorResponse(400, "Unknown analysis model");
  }

  const run = { id: crypto.randomUUID(), transcriptVersionId, model };
  let analysing = false;
  const deadline = Date.now() + timeoutMs;
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(timeoutMs)]);

  try {
    const version = await auth.supabase
      .from("transcript_versions")
      .select("id, full_text, meeting:meetings!inner(created_at)")
      .eq("id", transcriptVersionId)
      .eq("meeting_id", meetingId)
      .abortSignal(signal)
      .maybeSingle();

    if (signal.aborted) return errorResponse(504, "Analysis timed out");
    if (version.error) return internalError("Failed to load transcript version", version.error);
    if (!version.data) return errorResponse(404, "Transcript version not found");

    const apiKey = process.env.GROQ_API_KEY?.trim();
    if (!apiKey) return errorResponse(503, "Analysis is not configured");

    const { full_text: transcript, meeting } = version.data as unknown as {
      full_text: string;
      meeting: { created_at: string };
    };

    analysing = true;
    const outcome = await analyzeTranscript({
      model,
      transcript,
      meetingDate: new Date(meeting.created_at),
      apiKey,
      signal,
      deadline,
    });
    analysing = false;

    if (!outcome.ok) {
      console.error("AI analysis failed", { model, failure: outcome.failure, detail: outcome.detail });
      await recordFailure(auth.supabase, run, outcome.failure);
      const [status, message] = failureResponses[outcome.failure];
      return errorResponse(status, message);
    }

    const saved = await auth.supabase
      .rpc(
        "save_analysis_result",
        saveAnalysisResultParams(run.id, transcriptVersionId, model, outcome.result, ANALYSIS_PROMPT_VERSION),
      )
      .abortSignal(signal)
      .single();

    if (saved.error?.code === "PT404") return errorResponse(404, "Transcript version not found");
    if (saved.error?.code === "42501") return errorResponse(403, "Project access denied");
    if (signal.aborted) return errorResponse(504, "Analysis timed out");
    if (saved.error || !saved.data) return internalError("Failed to save analysis result", saved.error);

    return jsonResponse(saved.data, 201);
  } catch (error) {
    if (signal.aborted) {
      if (analysing && !request.signal.aborted) await recordFailure(auth.supabase, run, "timeout");
      return errorResponse(504, "Analysis timed out");
    }
    return internalError("Failed to analyse transcript", error);
  }
}

export async function GET(_request: Request, { params }: Context) {
  const auth = await authenticate();
  if (auth instanceof Response) return auth;

  const { meetingId } = await params;
  if (!isUuid(meetingId)) return errorResponse(400, "Invalid meeting ID");

  try {
    const analyses = await loadMeetingAnalyses(auth.supabase, meetingId);
    if (!analyses) return errorResponse(404, "Meeting not found");
    return jsonResponse({ runs: analyses.runs });
  } catch (error) {
    return internalError("Failed to list analysis runs", error);
  }
}
