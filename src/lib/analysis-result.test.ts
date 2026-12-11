import { describe, expect, it } from "vitest";
import {
  ANALYSIS_RESULT_SCHEMA,
  PROPOSAL_FIELDS,
  RESULT_FIELDS,
  parseAnalysisResult,
  saveAnalysisResultParams,
} from "@/lib/analysis-result";

const proposal = {
  title: "Довършване на регистрацията",
  description: "Грешките да са на български.",
  assignee: "Мария",
  due_date: "2026-12-11",
  source_quotes: ["Мария, можеш ли да довършиш регистрацията до петък?", "Мария: Да, ще я довърша."],
};

function parseError(value: unknown) {
  const parsed = parseAnalysisResult(value);
  expect(parsed.ok).toBe(false);
  return parsed.ok ? "" : parsed.error;
}

describe("parseAnalysisResult", () => {
  it("accepts a complete result as it is", () => {
    const value = {
      summary: "Екипът прегледа спринта.",
      decisions: ["Лимитът остава 25 MB."],
      proposals: [proposal],
    };

    expect(parseAnalysisResult(value)).toEqual({ ok: true, result: value });
  });

  it("accepts a meeting without tasks", () => {
    expect(parseAnalysisResult({ summary: null, decisions: [], proposals: [] })).toEqual({
      ok: true,
      result: { summary: null, decisions: [], proposals: [] },
    });
  });

  it("treats a missing summary, decisions and optional proposal fields as none", () => {
    expect(parseAnalysisResult({ proposals: [{ title: "Задача" }] })).toEqual({
      ok: true,
      result: {
        summary: null,
        decisions: [],
        proposals: [
          { title: "Задача", description: null, assignee: null, due_date: null, source_quotes: [] },
        ],
      },
    });
  });

  it("trims text and turns blank optional text into null", () => {
    const parsed = parseAnalysisResult({
      summary: "   ",
      decisions: ["  Решение  ", "", "   "],
      proposals: [
        { title: "  Задача ", description: "", assignee: " ", due_date: "", source_quotes: ["  думи  ", " "] },
      ],
    });

    expect(parsed).toEqual({
      ok: true,
      result: {
        summary: null,
        decisions: ["Решение"],
        proposals: [
          { title: "Задача", description: null, assignee: null, due_date: null, source_quotes: ["думи"] },
        ],
      },
    });
  });

  it("refuses anything but an object", () => {
    for (const value of [null, "text", 3, [], undefined]) {
      expect(parseError(value)).toBe("The result must be an object");
    }
  });

  it("refuses a result without a proposals list", () => {
    expect(parseError({ summary: "Кратко." })).toBe("proposals must be an array");
    expect(parseError({ proposals: {} })).toBe("proposals must be an array");
  });

  it("refuses unknown fields, as the database does", () => {
    expect(parseError({ proposals: [], tasks: [] })).toBe('result: unknown field "tasks"');
    expect(parseError({ proposals: [{ ...proposal, priority: "high" }] })).toBe(
      'proposals[0]: unknown field "priority"',
    );
  });

  it("refuses a proposal without a title", () => {
    expect(parseError({ proposals: [proposal, { ...proposal, title: "  " }] })).toBe(
      "proposals[1].title cannot be empty",
    );
    expect(parseError({ proposals: [{ description: "Без заглавие" }] })).toBe(
      "proposals[0].title cannot be empty",
    );
  });

  it("refuses values of the wrong type", () => {
    expect(parseError({ proposals: ["Задача"] })).toBe("proposals[0] must be an object");
    expect(parseError({ proposals: [{ ...proposal, assignee: 7 }] })).toBe(
      "proposals[0].assignee must be text or null",
    );
    expect(parseError({ summary: ["a"], proposals: [] })).toBe("summary must be text or null");
    expect(parseError({ decisions: "Решение", proposals: [] })).toBe("decisions must be an array");
    expect(parseError({ decisions: [1], proposals: [] })).toBe("decisions[0] must be text or null");
  });

  it("keeps up to three different source quotes", () => {
    const parsed = parseAnalysisResult({
      proposals: [{ title: "Задача", source_quotes: ["едно", "две", "едно", "три", "четири"] }],
    });

    expect(parsed.ok && parsed.result.proposals[0].source_quotes).toEqual(["едно", "две", "три"]);
  });

  it("refuses source quotes that are not a list of text", () => {
    expect(parseError({ proposals: [{ title: "Задача", source_quotes: "думи" }] })).toBe(
      "proposals[0].source_quotes must be an array",
    );
    expect(parseError({ proposals: [{ title: "Задача", source_quotes: [3] }] })).toBe(
      "proposals[0].source_quotes[0] must be text or null",
    );
    expect(parseError({ proposals: [{ title: "Задача", source_quote: "думи" }] })).toBe(
      'proposals[0]: unknown field "source_quote"',
    );
  });

  it("refuses due dates that are not real YYYY-MM-DD dates", () => {
    for (const dueDate of ["11.12.2026", "2026-02-30", "2026-12-11T10:00:00Z", "0000-01-01", "петък"]) {
      expect(parseError({ proposals: [{ ...proposal, due_date: dueDate }] })).toBe(
        "proposals[0].due_date must be a real date in YYYY-MM-DD form",
      );
    }
  });
});

describe("ANALYSIS_RESULT_SCHEMA", () => {
  it("lists the same fields that parseAnalysisResult accepts", () => {
    expect(Object.keys(ANALYSIS_RESULT_SCHEMA.properties)).toEqual([...RESULT_FIELDS]);
    expect(ANALYSIS_RESULT_SCHEMA.required).toEqual([...RESULT_FIELDS]);

    const item = ANALYSIS_RESULT_SCHEMA.properties.proposals.items;
    expect(Object.keys(item.properties)).toEqual([...PROPOSAL_FIELDS]);
    expect(item.required).toEqual([...PROPOSAL_FIELDS]);
    expect(item.additionalProperties).toBe(false);
  });
});

describe("saveAnalysisResultParams", () => {
  it("maps a result to the arguments of save_analysis_result", () => {
    const result = { summary: "Кратко.", decisions: ["Решение"], proposals: [proposal] };

    expect(saveAnalysisResultParams("run-id", "version-id", "llama-3.3-70b-versatile", result)).toEqual({
      p_run_id: "run-id",
      p_transcript_version_id: "version-id",
      p_model: "llama-3.3-70b-versatile",
      p_proposals: [proposal],
      p_summary: "Кратко.",
      p_decisions: ["Решение"],
      p_prompt_version: null,
    });
  });

  it("passes the prompt version when given", () => {
    const result = { summary: null, decisions: [], proposals: [] };
    expect(saveAnalysisResultParams("run-id", "version-id", "model", result, "2026-12-11")).toMatchObject({
      p_prompt_version: "2026-12-11",
    });
  });
});
