import { isDate } from "@/lib/api/request";

export type TaskProposalDraft = {
  title: string;
  description: string | null;
  assignee: string | null;
  due_date: string | null;
  source_quotes: string[];
};

export type AnalysisResult = {
  summary: string | null;
  decisions: string[];
  proposals: TaskProposalDraft[];
};

export type ParseAnalysisResult =
  | { ok: true; result: AnalysisResult }
  | { ok: false; error: string };

export const RESULT_FIELDS = ["summary", "decisions", "proposals"] as const;
export const PROPOSAL_FIELDS = [
  "title",
  "description",
  "assignee",
  "due_date",
  "source_quotes",
] as const;

export const MAX_SOURCE_QUOTES = 3;

export const ANALYSIS_RESULT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [...RESULT_FIELDS],
  properties: {
    summary: {
      type: ["string", "null"],
      description:
        "A short summary of the meeting in the language of the transcript, or null when there is nothing to summarise.",
    },
    decisions: {
      type: "array",
      description: "Each decision the meeting made, one per item. Empty when it made none.",
      items: { type: "string" },
    },
    proposals: {
      type: "array",
      description: "The tasks the meeting assigned. Empty when it assigned none.",
      items: {
        type: "object",
        additionalProperties: false,
        required: [...PROPOSAL_FIELDS],
        properties: {
          title: {
            type: "string",
            description: "A short task title in the language of the transcript.",
          },
          description: {
            type: ["string", "null"],
            description: "What has to be done, or null when the title says it all.",
          },
          assignee: {
            type: ["string", "null"],
            description: "The name of the person who got the task, as said in the meeting, or null.",
          },
          due_date: {
            type: ["string", "null"],
            description:
              "The due date as YYYY-MM-DD, only when the meeting named a date; otherwise null.",
          },
          source_quotes: {
            type: "array",
            description:
              "One to three passages of the transcript that show the task was agreed, each copied without changes. Empty when there is none.",
            items: { type: "string" },
          },
        },
      },
    },
  },
} as const;

class InvalidResult extends Error {}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function checkFields(value: Record<string, unknown>, allowed: readonly string[], path: string) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      throw new InvalidResult(`${path}: unknown field "${key}"`);
    }
  }
}

function optionalText(value: unknown, path: string) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw new InvalidResult(`${path} must be text or null`);
  }
  const text = value.trim();
  return text === "" ? null : text;
}

function parseProposal(value: unknown, path: string): TaskProposalDraft {
  if (!isObject(value)) throw new InvalidResult(`${path} must be an object`);
  checkFields(value, PROPOSAL_FIELDS, path);

  const title = optionalText(value.title, `${path}.title`);
  if (title === null) throw new InvalidResult(`${path}.title cannot be empty`);

  const dueDate = optionalText(value.due_date, `${path}.due_date`);
  if (dueDate !== null && !isDate(dueDate)) {
    throw new InvalidResult(`${path}.due_date must be a real date in YYYY-MM-DD form`);
  }

  return {
    title,
    description: optionalText(value.description, `${path}.description`),
    assignee: optionalText(value.assignee, `${path}.assignee`),
    due_date: dueDate,
    source_quotes: parseSourceQuotes(value.source_quotes, `${path}.source_quotes`),
  };
}
function parseSourceQuotes(value: unknown, path: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new InvalidResult(`${path} must be an array`);

  const quotes = value.flatMap((item, index) => {
    const quote = optionalText(item, `${path}[${index}]`);
    return quote === null ? [] : [quote];
  });
  return [...new Set(quotes)].slice(0, MAX_SOURCE_QUOTES);
}

function parseDecisions(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new InvalidResult("decisions must be an array");

  return value.flatMap((item, index) => {
    const text = optionalText(item, `decisions[${index}]`);
    return text === null ? [] : [text];
  });
}

export function parseAnalysisResult(value: unknown): ParseAnalysisResult {
  try {
    if (!isObject(value)) throw new InvalidResult("The result must be an object");
    checkFields(value, RESULT_FIELDS, "result");

    if (!Array.isArray(value.proposals)) {
      throw new InvalidResult("proposals must be an array");
    }

    return {
      ok: true,
      result: {
        summary: optionalText(value.summary, "summary"),
        decisions: parseDecisions(value.decisions),
        proposals: value.proposals.map((item, index) =>
          parseProposal(item, `proposals[${index}]`),
        ),
      },
    };
  } catch (error) {
    if (error instanceof InvalidResult) return { ok: false, error: error.message };
    throw error;
  }
}
export function saveAnalysisResultParams(
  runId: string,
  transcriptVersionId: string,
  model: string,
  result: AnalysisResult,
  promptVersion: string | null = null,
) {
  return {
    p_run_id: runId,
    p_transcript_version_id: transcriptVersionId,
    p_model: model,
    p_proposals: result.proposals,
    p_summary: result.summary,
    p_decisions: result.decisions,
    p_prompt_version: promptVersion,
  };
}
