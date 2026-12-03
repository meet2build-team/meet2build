import { apiFetch, isMissingRoute } from "@/lib/api-client";
import { translateApiError } from "@/lib/error-messages";

// The language models a user can pick for an analysis (#70). Both run in
// Groq, like the transcription. analysis_runs.model stores the id, so the
// same transcript version can be analysed with each model and the runs
// compared (#71).
export const ANALYSIS_MODELS = [
  { id: "llama-3.3-70b-versatile", label: "Llama 3.3 70B" },
  { id: "openai/gpt-oss-120b", label: "GPT-OSS 120B" },
] as const;

export function modelLabel(model: string) {
  return ANALYSIS_MODELS.find((option) => option.id === model)?.label ?? model;
}

// task_proposals.review_status in Bulgarian.
export const REVIEW_STATUS_LABELS: Record<string, string> = {
  pending_review: "Чака преглед",
  approved: "Одобрена",
  rejected: "Отхвърлена",
};

// due_date is a date without time ("2026-12-05"), so it is shown as is,
// without moving it to another time zone.
export function formatDueDate(dueDate: string) {
  return new Date(`${dueDate}T00:00:00Z`).toLocaleDateString("bg-BG", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

export function formatDateTime(value: string) {
  return new Date(value).toLocaleString("bg-BG", {
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Sofia",
  });
}

export type AnalysisRun = {
  id: string;
  transcript_version_id: string;
  model: string;
  created_at: string;
};

export type StartAnalysisResult =
  | { ok: true; run: AnalysisRun }
  | { ok: false; message: string; notAvailable: boolean };

// Each failure gets its own message, as on the transcription screen.
const STATUS_MESSAGES = new Map<number, string>([
  [422, "Моделът върна резултат в неправилен вид. Опитай пак или избери другия модел."],
  [502, "Езиковият модел не успя да обработи текста. Опитай пак след малко."],
  [503, "Анализът не е настроен на сървъра."],
  [504, "Анализът отне твърде дълго. Опитай пак."],
]);

export const ANALYSIS_NOT_AVAILABLE =
  "Анализът с AI още не е наличен: сървърната част (#64) не е готова.";

// Starts an analysis of one transcript version with one model. The answer is
// the new analysis_runs row; its proposals are already saved.
export async function startAnalysis(
  meetingId: string,
  transcriptVersionId: string,
  model: string,
): Promise<StartAnalysisResult> {
  const result = await apiFetch<AnalysisRun>(`/api/meetings/${meetingId}/analyses`, {
    method: "POST",
    body: { transcriptVersionId, model },
  });

  if (result.ok) {
    return { ok: true, run: result.data };
  }

  // Until #64 is built the route does not exist.
  if (isMissingRoute(result)) {
    return { ok: false, message: ANALYSIS_NOT_AVAILABLE, notAvailable: true };
  }

  return {
    ok: false,
    message: STATUS_MESSAGES.get(result.status) ?? translateApiError(result.error),
    notAvailable: false,
  };
}
