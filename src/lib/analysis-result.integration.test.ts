import { beforeAll, describe, expect, it } from "vitest";
import { parseAnalysisResult, saveAnalysisResultParams } from "@/lib/analysis-result";
import { integrationEnabled, rpc, signUp, type TestUser, uniqueTag } from "@/test/local-supabase";

const tag = uniqueTag("analysis-result");

const transcript =
  "Иван: Добро утро 👋. Мария, можеш ли да довършиш регистрацията до петък?\n" +
  "Мария: Да. Решаваме лимитът да остане 25 MB.\n";

const modelAnswer = {
  summary: "  Кратък преглед на спринта.  ",
  decisions: ["Лимитът остава 25 MB.", ""],
  proposals: [
    {
      title: " Довършване на регистрацията ",
      description: "",
      assignee: "Мария",
      due_date: "2026-12-11",
      source_quote: "Мария, можеш ли да довършиш регистрацията до петък?",
    },
    {
      title: "Задача без източник",
      description: null,
      assignee: null,
      due_date: null,
      source_quote: "думи, които ги няма в текста",
    },
  ],
};

let owner: TestUser;
let versionId: string;

describe.skipIf(!integrationEnabled)("analysis result format (local Supabase)", () => {
  beforeAll(async () => {
    owner = await signUp(tag, "owner");
    const project = await rpc(owner.client, "create_project", { p_name: `Analysis result ${tag}` });
    const meeting = await rpc(owner.client, "create_meeting", {
      p_project_id: project.id,
      p_title: "Спринт",
    });
    const version = await rpc(owner.client, "save_transcript", {
      p_meeting_id: meeting.id,
      p_expected_version_id: null,
      p_full_text: transcript,
      p_segments: [],
    });
    versionId = version.id;
  });

  it("saves a parsed result and reads the same data back", async () => {
    const parsed = parseAnalysisResult(modelAnswer);
    if (!parsed.ok) throw new Error(parsed.error);

    const runId = crypto.randomUUID();
    const run = await rpc(
      owner.client,
      "save_analysis_result",
      saveAnalysisResultParams(runId, versionId, "test-model", parsed.result),
    );

    expect(run).toMatchObject({
      id: runId,
      transcript_version_id: versionId,
      model: "test-model",
      summary: "Кратък преглед на спринта.",
      decisions: ["Лимитът остава 25 MB."],
    });

    const { data, error } = await owner.client
      .from("task_proposals")
      .select("title, description, assignee, due_date, source_start, source_end, review_status")
      .eq("analysis_run_id", runId)
      .order("title");
    if (error) throw error;

    const quote = modelAnswer.proposals[0].source_quote;
    const start = Array.from(transcript.slice(0, transcript.indexOf(quote))).length;

    expect(data).toEqual([
      {
        title: "Довършване на регистрацията",
        description: null,
        assignee: "Мария",
        due_date: "2026-12-11",
        source_start: start,
        source_end: start + Array.from(quote).length,
        review_status: "pending_review",
      },
      {
        title: "Задача без източник",
        description: null,
        assignee: null,
        due_date: null,
        source_start: null,
        source_end: null,
        review_status: "pending_review",
      },
    ]);
  });

  it("saves a meeting without tasks", async () => {
    const parsed = parseAnalysisResult({ summary: null, decisions: [], proposals: [] });
    if (!parsed.ok) throw new Error(parsed.error);

    const run = await rpc(
      owner.client,
      "save_analysis_result",
      saveAnalysisResultParams(crypto.randomUUID(), versionId, "test-model", parsed.result),
    );

    expect(run).toMatchObject({ summary: null, decisions: [] });
  });
});
