import { afterEach, describe, expect, it, vi } from "vitest";
import { buildAnalysisMessages, describeMeetingDate } from "@/lib/analysis-prompt";
import { ANALYSIS_RESULT_SCHEMA } from "@/lib/analysis-result";
import { analysisRequestBody, analyzeTranscript } from "@/lib/analyze-transcript";

vi.mock("node:timers/promises", () => ({ setTimeout: vi.fn(async () => undefined) }));

afterEach(() => {
  vi.unstubAllGlobals();
});

const transcript = "Иван: Мария, можеш ли да довършиш регистрацията до петък?\nМария: Да.";
const meetingDate = new Date("2026-12-09T10:00:00Z");

const result = {
  summary: "Кратко.",
  decisions: [],
  proposals: [
    {
      title: "Довършване на регистрацията",
      description: null,
      assignee: "Мария",
      due_date: "2026-12-11",
      source_quotes: ["Мария, можеш ли да довършиш регистрацията до петък?", "Мария: Да."],
    },
  ],
};

function completion(content: unknown, finishReason = "stop") {
  return Response.json({
    choices: [{ message: { role: "assistant", content }, finish_reason: finishReason }],
  });
}

function stubFetch(...responses: Response[]) {
  const fetchMock = vi.fn<typeof fetch>(async () => responses.shift() ?? new Response("", { status: 500 }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function analyze(model = "openai/gpt-oss-120b", deadline = Date.now() + 60_000) {
  return analyzeTranscript({
    model,
    transcript,
    meetingDate,
    apiKey: "key",
    signal: new AbortController().signal,
    deadline,
  });
}

describe("buildAnalysisMessages", () => {
  it("gives the meeting date and the transcript as data", () => {
    const [system, user] = buildAnalysisMessages(transcript, meetingDate, false);

    expect(system.role).toBe("system");
    expect(system.content).toContain("committed");
    expect(user).toEqual({
      role: "user",
      content: `Meeting date: 2026-12-09 (Wednesday)\n\n<transcript>\n${transcript}\n</transcript>`,
    });
  });

  it("spells out the schema only when asked", () => {
    const schema = JSON.stringify(ANALYSIS_RESULT_SCHEMA);
    expect(buildAnalysisMessages(transcript, meetingDate, false)[0].content).not.toContain(schema);
    expect(buildAnalysisMessages(transcript, meetingDate, true)[0].content).toContain(schema);
  });

  it("uses the date in Sofia", () => {
    expect(describeMeetingDate(new Date("2026-12-09T23:30:00Z"))).toBe("2026-12-10 (Thursday)");
  });
});

describe("analysisRequestBody", () => {
  it("asks GPT-OSS for the schema in strict mode", () => {
    const body = analysisRequestBody("openai/gpt-oss-120b", transcript, meetingDate);

    expect(body.response_format).toEqual({
      type: "json_schema",
      json_schema: { name: "analysis_result", strict: true, schema: ANALYSIS_RESULT_SCHEMA },
    });
    expect(body.messages[0].content).not.toContain('"additionalProperties"');
  });

  it("asks Qwen for the schema in strict mode too", () => {
    expect(analysisRequestBody("qwen/qwen3.8-27b", transcript, meetingDate).response_format).toMatchObject({
      type: "json_schema",
    });
  });

  it("asks other models for a JSON object with the schema in the instructions", () => {
    const body = analysisRequestBody("some-other-model", transcript, meetingDate);

    expect(body.response_format).toEqual({ type: "json_object" });
    expect(body.messages[0].content).toContain(JSON.stringify(ANALYSIS_RESULT_SCHEMA));
  });
});

describe("analyzeTranscript", () => {
  it("returns the checked result", async () => {
    const fetchMock = stubFetch(completion(JSON.stringify(result)));

    expect(await analyze()).toEqual({ ok: true, result });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.groq.com/openai/v1/chat/completions");
    expect(JSON.parse(String(init?.body)).model).toBe("openai/gpt-oss-120b");
  });

  it("refuses an answer that is not JSON or not an analysis result", async () => {
    stubFetch(completion("Ето задачите: ..."));
    expect(await analyze()).toMatchObject({ ok: false, failure: "invalid_result", detail: "The answer is not JSON" });

    stubFetch(completion(JSON.stringify({ tasks: [] })));
    expect(await analyze()).toMatchObject({ ok: false, failure: "invalid_result" });

    stubFetch(completion(JSON.stringify({ ...result, proposals: [{ title: "" }] })));
    expect(await analyze()).toMatchObject({
      ok: false,
      failure: "invalid_result",
      detail: "proposals[0].title cannot be empty",
    });
  });

  it("refuses an answer cut off at the token limit or without content", async () => {
    stubFetch(completion('{"summary": "Кра', "length"));
    expect(await analyze()).toMatchObject({ ok: false, failure: "invalid_result" });

    stubFetch(completion(null));
    expect(await analyze()).toMatchObject({ ok: false, failure: "invalid_result" });
  });

  it("tells Groq's errors apart", async () => {
    const groqError = (status: number, code: string) =>
      Response.json({ error: { message: "...", code } }, { status });

    stubFetch(groqError(400, "json_validate_failed"));
    expect(await analyze("qwen/qwen3.8-27b")).toMatchObject({ ok: false, failure: "invalid_result" });

    stubFetch(groqError(413, "request_too_large"));
    expect(await analyze()).toMatchObject({ ok: false, failure: "too_long" });

    stubFetch(groqError(400, "context_length_exceeded"));
    expect(await analyze()).toMatchObject({ ok: false, failure: "too_long" });

    stubFetch(groqError(401, "invalid_api_key"));
    expect(await analyze()).toMatchObject({
      ok: false,
      failure: "provider_error",
      detail: "Groq answered 401 invalid_api_key",
    });
  });

  it("gives up after Groq keeps failing", async () => {
    const fetchMock = stubFetch(
      new Response("", { status: 503 }),
      new Response("", { status: 503 }),
      new Response("", { status: 503 }),
    );

    expect(await analyze()).toMatchObject({ ok: false, failure: "provider_error" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("times out when the deadline has passed", async () => {
    stubFetch();
    expect(await analyze("openai/gpt-oss-120b", Date.now() - 1)).toMatchObject({ ok: false, failure: "timeout" });
  });
});
