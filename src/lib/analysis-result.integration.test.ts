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
      source_quotes: ["Мария, можеш ли да довършиш регистрацията до петък?", "Мария: Да."],
    },
    {
      title: "Задача без източник",
      description: null,
      assignee: null,
      due_date: null,
      source_quotes: ["думи, които ги няма в текста"],
    },
  ],
};

let owner: TestUser;
let versionId: string;

function range(quote: string) {
  const start = Array.from(transcript.slice(0, transcript.indexOf(quote))).length;
  return { source_start: start, source_end: start + Array.from(quote).length };
}
async function sourcesOf(runId: string) {
  const { data, error } = await owner.client
    .from("task_proposals")
    .select("title, task_proposal_sources(position, source_start, source_end)")
    .eq("analysis_run_id", runId)
    .order("title");
  if (error) throw error;
  return Object.fromEntries(
    data.map((task) => [
      task.title,
      [...task.task_proposal_sources]
        .sort((a, b) => a.position - b.position)
        .map(({ source_start, source_end }) => ({ source_start, source_end })),
    ]),
  );
}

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

    const [question] = modelAnswer.proposals[0].source_quotes;

    expect(data).toEqual([
      {
        title: "Довършване на регистрацията",
        description: null,
        assignee: "Мария",
        due_date: "2026-12-11",
        ...range(question),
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

  it("stores every found quote as a source of the task", async () => {
    const parsed = parseAnalysisResult(modelAnswer);
    if (!parsed.ok) throw new Error(parsed.error);
    const runId = crypto.randomUUID();
    await rpc(owner.client, "save_analysis_result", saveAnalysisResultParams(runId, versionId, "test-model", parsed.result));

    const [question, answer] = modelAnswer.proposals[0].source_quotes;
    expect(await sourcesOf(runId)).toEqual({
      "Довършване на регистрацията": [range(question), range(answer)],
      "Задача без източник": [],
    });
  });

  it("stores a repeated quote once and skips quotes that occur twice", async () => {
    const question = "Мария, можеш ли да довършиш регистрацията до петък?";
    const runId = crypto.randomUUID();
    await rpc(owner.client, "save_analysis_result", {
      p_run_id: runId,
      p_transcript_version_id: versionId,
      p_model: "test-model",
      // "Мария" occurs twice, so it cannot point to one place.
      p_proposals: [{ title: "Задача", source_quotes: [question, question, "Мария"] }],
    });

    expect(await sourcesOf(runId)).toEqual({ Задача: [range(question)] });
  });

  it("still accepts the single source_quote of earlier callers", async () => {
    const answer = "Мария: Да.";
    const runId = crypto.randomUUID();
    await rpc(owner.client, "save_analysis_result", {
      p_run_id: runId,
      p_transcript_version_id: versionId,
      p_model: "test-model",
      p_proposals: [{ title: "Задача", source_quote: answer }],
    });

    expect(await sourcesOf(runId)).toEqual({ Задача: [range(answer)] });
  });

  it("refuses more than three quotes", async () => {
    const { error } = await owner.client.rpc("save_analysis_result", {
      p_run_id: crypto.randomUUID(),
      p_transcript_version_id: versionId,
      p_model: "test-model",
      p_proposals: [{ title: "Задача", source_quotes: ["а", "б", "в", "г"] }],
    });

    expect(error).toMatchObject({ code: "22023", message: "A proposal can have at most 3 source quotes" });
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
  it("saves nothing when one proposal of a result is invalid", async () => {
    const runId = crypto.randomUUID();
    const { error } = await owner.client.rpc("save_analysis_result", {
      p_run_id: runId,
      p_transcript_version_id: versionId,
      p_model: "test-model",
      p_proposals: [{ title: "Валидна задача" }, { title: "Още една" }, { title: "   " }],
    });
    expect(error).toMatchObject({ code: "22023", message: "Task title cannot be empty" });

    const runs = await owner.client.from("analysis_runs").select("id").eq("id", runId);
    const tasks = await owner.client.from("task_proposals").select("id").eq("analysis_run_id", runId);
    expect(runs.data).toEqual([]);
    expect(tasks.data).toEqual([]);
  });

  it("stores the prompt version with a successful run", async () => {
    const parsed = parseAnalysisResult({ summary: null, decisions: [], proposals: [] });
    if (!parsed.ok) throw new Error(parsed.error);

    const run = await rpc(
      owner.client,
      "save_analysis_result",
      saveAnalysisResultParams(crypto.randomUUID(), versionId, "test-model", parsed.result, "2026-12-11"),
    );

    expect(run).toMatchObject({
      transcript_version_id: versionId,
      model: "test-model",
      prompt_version: "2026-12-11",
      status: "succeeded",
      failure_reason: null,
    });
  });

  it("records a failed analysis without proposals", async () => {
    const runId = crypto.randomUUID();
    const run = await rpc(owner.client, "record_failed_analysis", {
      p_run_id: runId,
      p_transcript_version_id: versionId,
      p_model: "test-model",
      p_prompt_version: "2026-12-11",
      p_failure_reason: "Моделът не отговори навреме.",
    });

    expect(run).toMatchObject({
      id: runId,
      status: "failed",
      failure_reason: "Моделът не отговори навреме.",
      summary: null,
      decisions: [],
    });
    const tasks = await owner.client.from("task_proposals").select("id").eq("analysis_run_id", runId);
    expect(tasks.data).toEqual([]);
  });

  it("refuses a failed analysis without a reason, twice, or by a non-member", async () => {
    const failed = (client: TestUser["client"], runId: string, reason: string) =>
      client.rpc("record_failed_analysis", {
        p_run_id: runId,
        p_transcript_version_id: versionId,
        p_model: "test-model",
        p_prompt_version: null,
        p_failure_reason: reason,
      });

    expect((await failed(owner.client, crypto.randomUUID(), "  ")).error).toMatchObject({
      code: "22023",
      message: "Failure reason cannot be empty",
    });

    const runId = crypto.randomUUID();
    expect((await failed(owner.client, runId, "Грешка.")).error).toBeNull();
    expect((await failed(owner.client, runId, "Грешка.")).error).toMatchObject({ code: "PT409" });

    const outsider = await signUp(tag, "outsider");
    expect((await failed(outsider.client, crypto.randomUUID(), "Грешка.")).error).toMatchObject({
      code: "PT404",
    });
  });
});
