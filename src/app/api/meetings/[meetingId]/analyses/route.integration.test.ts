import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as listRuns, POST as startAnalysis } from "@/app/api/meetings/[meetingId]/analyses/route";
import { GET as listTasks } from "@/app/api/meetings/[meetingId]/tasks/route";
import { ANALYSIS_PROMPT_VERSION } from "@/lib/analysis-prompt";
import { requireUser } from "@/lib/auth";
import { integrationEnabled, rpc, signUp, type TestUser, uniqueTag } from "@/test/local-supabase";

vi.mock("@/lib/auth", () => ({ requireUser: vi.fn() }));
vi.mock("node:timers/promises", () => ({ setTimeout: vi.fn(async () => undefined) }));

const tag = uniqueTag("it64");

const transcript =
  "Иван: Да прегледаме спринта.\n" +
  "Иван: Мария, можеш ли да довършиш регистрацията до петък?\n" +
  "Мария: Да, ще я довърша.\n" +
  "Иван: Решаваме лимитът да остане 25 MB.\n";

const modelResult = {
  summary: "Преглед на спринта.",
  decisions: ["Лимитът остава 25 MB."],
  proposals: [
    {
      title: "Довършване на регистрацията",
      description: null,
      assignee: "Мария",
      due_date: "2026-12-11",
      source_quotes: ["Мария, можеш ли да довършиш регистрацията до петък?", "Мария: Да, ще я довърша."],
    },
  ],
};

let owner: TestUser, outsider: TestUser;
let meetingId: string, otherMeetingId: string, versionId: string;
let groqAnswers: Response[] = [];
const groqRequests: { model: string; messages: { content: string }[] }[] = [];

const realFetch = globalThis.fetch;

function as(user: TestUser | null) {
  vi.mocked(requireUser).mockResolvedValue(
    user ? ({ user: { id: user.id }, supabase: user.client } as never) : null,
  );
}

function completion(content: unknown) {
  return Response.json({ choices: [{ message: { content }, finish_reason: "stop" }] });
}

function post(id: string, body: unknown) {
  return startAnalysis(
    new Request(`http://localhost/api/meetings/${id}/analyses`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ meetingId: id }) },
  );
}

function get(id: string) {
  return listRuns(new Request(`http://localhost/api/meetings/${id}/analyses`), {
    params: Promise.resolve({ meetingId: id }),
  });
}

async function json(response: Response, status: number) {
  const body = await response.json();
  expect({ status: response.status, body }).toMatchObject({ status });
  return body;
}

// The meeting's newest run, as the screens list it.
async function newestRun() {
  as(owner);
  return (await json(await get(meetingId), 200)).runs[0];
}

async function runCount() {
  as(owner);
  return (await json(await get(meetingId), 200)).runs.length;
}

describe.skipIf(!integrationEnabled)("AI analysis endpoints (local Supabase)", () => {
  beforeAll(async () => {
    [owner, outsider] = await Promise.all([signUp(tag, "owner"), signUp(tag, "outsider")]);

    const project = await rpc(owner.client, "create_project", { p_name: `Issue 64 check ${tag}` });
    meetingId = (await rpc(owner.client, "create_meeting", { p_project_id: project.id, p_title: "Спринт" })).id;
    otherMeetingId = (await rpc(owner.client, "create_meeting", { p_project_id: project.id, p_title: "Друга" })).id;
    versionId = (
      await rpc(owner.client, "save_transcript", {
        p_meeting_id: meetingId, p_expected_version_id: null, p_full_text: transcript, p_segments: [],
      })
    ).id;

    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.startsWith("https://api.groq.com/")) return realFetch(input, init);
      groqRequests.push(JSON.parse(String(init?.body)));
      return groqAnswers.shift() ?? new Response("", { status: 500 });
    });
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    vi.stubEnv("GROQ_API_KEY", "test-key");
    groqAnswers = [];
    groqRequests.length = 0;
  });

  it("analyses a transcript version and saves the run with its proposals", async () => {
    groqAnswers = [completion(JSON.stringify(modelResult))];
    as(owner);

    const run = await json(await post(meetingId, { transcriptVersionId: versionId, model: "openai/gpt-oss-120b" }), 201);

    expect(run).toMatchObject({
      transcript_version_id: versionId,
      model: "openai/gpt-oss-120b",
      status: "succeeded",
      failure_reason: null,
      prompt_version: ANALYSIS_PROMPT_VERSION,
      summary: "Преглед на спринта.",
      decisions: ["Лимитът остава 25 MB."],
    });
    expect(groqRequests).toHaveLength(1);
    expect(groqRequests[0].model).toBe("openai/gpt-oss-120b");
    expect(groqRequests[0].messages[1].content).toContain(transcript);

    const listed = await json(await get(meetingId), 200);
    expect(listed.runs[0]).toMatchObject({ id: run.id, version_number: 1, proposal_count: 1 });

    const tasks = await json(
      await listTasks(new Request(`http://localhost/api/meetings/${meetingId}/tasks?analysis_run_id=${run.id}`), {
        params: Promise.resolve({ meetingId }),
      }),
      200,
    );
    expect(tasks.tasks).toEqual([
      expect.objectContaining({
        title: "Довършване на регистрацията",
        assignee: "Мария",
        due_date: "2026-12-11",
        review_status: "pending_review",
        source_excerpt: "Мария, можеш ли да довършиш регистрацията до петък?",
        source_excerpts: ["Мария, можеш ли да довършиш регистрацията до петък?", "Мария: Да, ще я довърша."],
      }),
    ]);
  });

  it("analyses the same version with the other model for comparison", async () => {
    groqAnswers = [completion(JSON.stringify({ ...modelResult, proposals: [] }))];
    as(owner);

    const run = await json(await post(meetingId, { transcriptVersionId: versionId, model: "qwen/qwen3.8-27b" }), 201);

    expect(run).toMatchObject({ transcript_version_id: versionId, model: "qwen/qwen3.8-27b" });
  });

  it("keeps an invalid model answer out of the results and records the failed run", async () => {
    const before = await runCount();
    groqAnswers = [completion('{"tasks": []}')];
    as(owner);

    expect(await json(await post(meetingId, { transcriptVersionId: versionId, model: "openai/gpt-oss-120b" }), 422))
      .toEqual({ error: "The model returned an invalid result" });
    expect(await runCount()).toBe(before + 1);
    expect(await newestRun()).toMatchObject({
      model: "openai/gpt-oss-120b",
      status: "failed",
      failure_reason: "Моделът върна резултат в неправилен вид.",
      proposal_count: 0,
      summary: null,
    });
  });

  it("answers 502 when Groq keeps failing and records the failed run", async () => {
    as(owner);
    expect(await json(await post(meetingId, { transcriptVersionId: versionId, model: "qwen/qwen3.8-27b" }), 502))
      .toEqual({ error: "The language model could not process the transcript" });
    expect(await newestRun()).toMatchObject({
      model: "qwen/qwen3.8-27b",
      status: "failed",
      failure_reason: "Езиковият модел не успя да обработи текста.",
    });
  });

  it("records nothing when the analysis never started", async () => {
    const before = await runCount();
    vi.stubEnv("GROQ_API_KEY", "");
    as(owner);
    await json(await post(meetingId, { transcriptVersionId: versionId, model: "openai/gpt-oss-120b" }), 503);
    await json(await post(otherMeetingId, { transcriptVersionId: versionId, model: "openai/gpt-oss-120b" }), 404);

    expect(await runCount()).toBe(before);
  });

  it("answers 503 without a Groq key and does not call Groq", async () => {
    vi.stubEnv("GROQ_API_KEY", "");
    as(owner);

    expect(await json(await post(meetingId, { transcriptVersionId: versionId, model: "openai/gpt-oss-120b" }), 503))
      .toEqual({ error: "Analysis is not configured" });
    expect(groqRequests).toHaveLength(0);
  });

  it("refuses versions of another meeting and of other projects", async () => {
    as(owner);
    expect(await json(await post(otherMeetingId, { transcriptVersionId: versionId, model: "openai/gpt-oss-120b" }), 404))
      .toEqual({ error: "Transcript version not found" });

    as(outsider);
    expect(await json(await post(meetingId, { transcriptVersionId: versionId, model: "openai/gpt-oss-120b" }), 404))
      .toEqual({ error: "Transcript version not found" });
    expect(await json(await get(meetingId), 404)).toEqual({ error: "Meeting not found" });
    expect(groqRequests).toHaveLength(0);
  });

  it("checks the request before calling Groq", async () => {
    as(null);
    await json(await post(meetingId, { transcriptVersionId: versionId, model: "openai/gpt-oss-120b" }), 401);

    as(owner);
    expect(await json(await post("not-a-uuid", {}), 400)).toEqual({ error: "Invalid meeting ID" });
    expect(await json(await post(meetingId, { transcriptVersionId: "x", model: "openai/gpt-oss-120b" }), 400))
      .toEqual({ error: "Invalid transcript version ID" });
    expect(await json(await post(meetingId, { transcriptVersionId: versionId, model: "gpt-4" }), 400))
      .toEqual({ error: "Unknown analysis model" });
    expect(groqRequests).toHaveLength(0);
  });
});
