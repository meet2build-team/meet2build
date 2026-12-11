import { buildAnalysisMessages } from "@/lib/analysis-prompt";
import {
  ANALYSIS_RESULT_SCHEMA,
  parseAnalysisResult,
  type AnalysisResult,
} from "@/lib/analysis-result";
import { requestGroq } from "@/lib/groq";

// Sends a transcript to a language model in Groq and returns its answer as
// an AnalysisResult (#60). The models are listed in ANALYSIS_MODELS
// (analysis.ts).
const strictSchemaModels = new Set(["openai/gpt-oss-120b", "qwen/qwen3.8-27b"]);

export type AnalysisFailure =
  | "timeout"
  | "too_long"
  | "invalid_result"
  | "provider_error";

export type AnalyzeOutcome =
  | { ok: true; result: AnalysisResult }
  | { ok: false; failure: AnalysisFailure; detail: string };

type Options = {
  model: string;
  transcript: string;
  meetingDate: Date;
  apiKey: string;
  signal: AbortSignal;
  deadline: number;
};

function fail(failure: AnalysisFailure, detail: string): AnalyzeOutcome {
  return { ok: false, failure, detail };
}

export function analysisRequestBody(model: string, transcript: string, meetingDate: Date) {
  const strict = strictSchemaModels.has(model);

  return {
    model,
    messages: buildAnalysisMessages(transcript, meetingDate, !strict),
    temperature: 0.2,
    response_format: strict
      ? {
          type: "json_schema",
          json_schema: { name: "analysis_result", strict: true, schema: ANALYSIS_RESULT_SCHEMA },
        }
      : { type: "json_object" },
  };
}

async function errorCode(response: Response) {
  const body: unknown = await response.json().catch(() => null);
  if (typeof body !== "object" || body === null || !("error" in body)) return null;
  const error = body.error;
  if (typeof error !== "object" || error === null || !("code" in error)) return null;
  return typeof error.code === "string" ? error.code : null;
}

function messageContent(body: unknown): string | AnalyzeOutcome {
  const choice =
    typeof body === "object" && body !== null && "choices" in body && Array.isArray(body.choices)
      ? (body.choices[0] as { message?: { content?: unknown }; finish_reason?: unknown } | undefined)
      : undefined;

  if (choice?.finish_reason === "length") {
    return fail("invalid_result", "The answer was cut off at the token limit");
  }
  const content = choice?.message?.content;
  if (typeof content !== "string" || content.trim() === "") {
    return fail("invalid_result", "The answer has no content");
  }
  return content;
}
export async function analyzeTranscript(options: Options): Promise<AnalyzeOutcome> {
  const { model, transcript, meetingDate, apiKey, signal, deadline } = options;

  const response = await requestGroq(
    "/chat/completions",
    analysisRequestBody(model, transcript, meetingDate),
    apiKey,
    signal,
    deadline,
  );

  if (!response) {
    return Date.now() >= deadline
      ? fail("timeout", "No answer before the deadline")
      : fail("provider_error", "Could not reach Groq");
  }

  if (!response.ok) {
    const code = await errorCode(response);
    if (response.status === 413 || code === "context_length_exceeded") {
      return fail("too_long", `Groq answered ${response.status} ${code ?? ""}`.trim());
    }
    if (code === "json_validate_failed") {
      return fail("invalid_result", "Groq could not produce valid JSON");
    }
    return fail("provider_error", `Groq answered ${response.status} ${code ?? ""}`.trim());
  }

  const content = messageContent(await response.json().catch(() => null));
  if (typeof content !== "string") return content;

  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    return fail("invalid_result", "The answer is not JSON");
  }

  const parsed = parseAnalysisResult(value);
  return parsed.ok ? { ok: true, result: parsed.result } : fail("invalid_result", parsed.error);
}
