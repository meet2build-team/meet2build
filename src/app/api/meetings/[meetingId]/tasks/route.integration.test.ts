// Live checks for issue #22 against a local Supabase stack (PostgREST, RLS,
// database functions, triggers). Only requireUser is replaced, to hand the
// routes a real signed-in client. See src/test/local-supabase.ts.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { GET as listTasks } from "@/app/api/meetings/[meetingId]/tasks/route";
import { PATCH as editTask } from "@/app/api/tasks/[taskId]/route";
import { requireUser } from "@/lib/auth";
import {
  integrationEnabled,
  newClient,
  rpc,
  signUp,
  type TestUser,
  uniqueTag,
} from "@/test/local-supabase";

vi.mock("@/lib/auth", () => ({ requireUser: vi.fn() }));

const tag = uniqueTag("it22");

let owner: TestUser, member: TestUser, outsider: TestUser;
let meeting1: string, meeting2: string, meeting3: string;
let v1: { id: string }, v2: { id: string };
let runA: string, runB: string, runC: string, runEmpty: string;

// v1 has a non-BMP character before the quote, so UTF-16 slicing would be wrong.
const v1Text = "Hi 👋 team. Ana will write the API docs by Friday. Bo fixes login.";
const v2Text = "Version two text: Bo fixes the login page bug next week. Done.";

function as(user: TestUser | null) {
  vi.mocked(requireUser).mockResolvedValue(
    user ? ({ user: { id: user.id }, supabase: user.client } as never) : null,
  );
}

function list(meetingId: string, query = "") {
  return listTasks(new Request(`http://localhost/api/meetings/${meetingId}/tasks${query}`), {
    params: Promise.resolve({ meetingId }),
  });
}

function edit(taskId: string, body: unknown) {
  return editTask(
    new Request(`http://localhost/api/tasks/${taskId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ taskId }) },
  );
}

async function json(response: Response, status: number) {
  const body = await response.json();
  expect({ status: response.status, body }).toMatchObject({ status });
  return body;
}

async function taskByTitle(meetingId: string, title: string) {
  as(owner);
  const { tasks } = await json(await list(meetingId), 200);
  return tasks.find((t: { title: string }) => t.title === title);
}

describe.skipIf(!integrationEnabled)("task review endpoints (local Supabase)", () => {
  beforeAll(async () => {
    [owner, member, outsider] = await Promise.all([
      signUp(tag, "owner"),
      signUp(tag, "member"),
      signUp(tag, "outsider"),
    ]);

    const project = await rpc(owner.client, "create_project", { p_name: `Issue 22 check ${tag}` });
    await rpc(owner.client, "add_project_member", { p_project_id: project.id, p_email: member.email, p_role: "member" });
    await rpc(outsider.client, "create_project", { p_name: `Issue 22 other ${tag}` });

    meeting1 = (await rpc(owner.client, "create_meeting", { p_project_id: project.id, p_title: "M1" })).id;
    meeting2 = (await rpc(owner.client, "create_meeting", { p_project_id: project.id, p_title: "M2" })).id;
    meeting3 = (await rpc(owner.client, "create_meeting", { p_project_id: project.id, p_title: "M3" })).id;

    v1 = await rpc(owner.client, "save_transcript", {
      p_meeting_id: meeting1, p_expected_version_id: null, p_full_text: v1Text, p_segments: [],
    });
    v2 = await rpc(owner.client, "save_transcript", {
      p_meeting_id: meeting1, p_expected_version_id: v1.id, p_full_text: v2Text, p_segments: [],
    });
    const m2v1 = await rpc(owner.client, "save_transcript", {
      p_meeting_id: meeting2, p_expected_version_id: null, p_full_text: "Other meeting. Cy deploys.", p_segments: [],
    });

    runA = crypto.randomUUID();
    runB = crypto.randomUUID();
    runC = crypto.randomUUID();
    runEmpty = crypto.randomUUID();

    // Run A analyses the older version v1 although v2 is the latest.
    await rpc(member.client, "save_analysis_result", {
      p_run_id: runA, p_transcript_version_id: v1.id, p_model: "model-a",
      p_proposals: [
        { title: "Write API docs", description: "REST docs", assignee: "Ana", due_date: "2026-11-27", source_quote: "Ana will write the API docs" },
        { title: "Unverified task", description: null, assignee: null, due_date: null, source_quote: "not in the transcript" },
        { title: "No quote task" },
      ],
    });
    await rpc(member.client, "save_analysis_result", {
      p_run_id: runB, p_transcript_version_id: v2.id, p_model: "model-b",
      p_proposals: [{ title: "Fix login", assignee: "Bo", source_quote: "Bo fixes the login page bug" }],
    });
    await rpc(owner.client, "save_analysis_result", {
      p_run_id: runC, p_transcript_version_id: m2v1.id, p_model: "model-a",
      p_proposals: [{ title: "Deploy", source_quote: "Cy deploys" }],
    });
    await rpc(owner.client, "save_analysis_result", {
      p_run_id: runEmpty, p_transcript_version_id: v2.id, p_model: "model-c", p_proposals: [],
    });
  }, 60_000);

  describe("GET /api/meetings/{meetingId}/tasks", () => {
    it("returns 404 to a non-member and for a missing meeting", async () => {
      as(outsider);
      expect(await json(await list(meeting1), 404)).toEqual({ error: "Meeting not found" });
      as(member);
      expect(await json(await list(crypto.randomUUID()), 404)).toEqual({ error: "Meeting not found" });
    });

    it("returns an empty list for a meeting without proposals", async () => {
      as(member);
      expect(await json(await list(meeting3), 200)).toEqual({ tasks: [] });
    });

    it("lists all proposals of the meeting with their run and analysed version", async () => {
      as(member);
      const { tasks } = await json(await list(meeting1), 200);
      expect(tasks).toHaveLength(4);
      expect(tasks.map((t: { analysis_run_id: string }) => t.analysis_run_id).sort()).toEqual(
        [runA, runA, runA, runB].sort(),
      );

      const docs = tasks.find((t: { title: string }) => t.title === "Write API docs");
      const offset = Array.from(v1Text).join("").indexOf("Ana"); // UTF-16 index
      expect(docs).toMatchObject({
        description: "REST docs", assignee: "Ana", due_date: "2026-11-27",
        revision: 1, review_status: "pending_review",
        source_start: offset - 1, // one fewer: 👋 is two UTF-16 units, one character
        source_excerpt: "Ana will write the API docs",
        analysis_run: {
          id: runA, transcript_version_id: v1.id, model: "model-a",
          transcript_version: { id: v1.id, version_number: 1 },
        },
      });

      const login = tasks.find((t: { title: string }) => t.title === "Fix login");
      expect(login).toMatchObject({
        source_excerpt: "Bo fixes the login page bug",
        analysis_run: { id: runB, transcript_version: { id: v2.id, version_number: 2 } },
      });

      for (const title of ["Unverified task", "No quote task"]) {
        expect(tasks.find((t: { title: string }) => t.title === title)).toMatchObject({
          source_start: null, source_end: null, source_excerpt: null,
          analysis_run: { transcript_version: { id: v1.id } },
        });
      }
      expect(tasks.some((t: { title: string }) => t.title === "Deploy")).toBe(false);
    });

    it("filters by analysis run and isolates other meetings' runs", async () => {
      as(member);
      const a = await json(await list(meeting1, `?analysis_run_id=${runA}`), 200);
      expect(a.tasks).toHaveLength(3);
      expect(await json(await list(meeting1, `?analysis_run_id=${runEmpty}`), 200)).toEqual({ tasks: [] });
      expect(await json(await list(meeting1, `?analysis_run_id=${runC}`), 404)).toEqual({ error: "Analysis run not found" });
      expect(await json(await list(meeting1, `?analysis_run_id=${crypto.randomUUID()}`), 404)).toEqual({ error: "Analysis run not found" });
      expect(await json(await list(meeting1, "?analysis_run_id=abc"), 400)).toEqual({ error: "Invalid analysis run ID" });
      const c = await json(await list(meeting2, `?analysis_run_id=${runC}`), 200);
      expect(c.tasks.map((t: { title: string }) => t.title)).toEqual(["Deploy"]);
    });
  });

  describe("PATCH /api/tasks/{taskId}", () => {
    it("lets a member edit one field and keeps the others", async () => {
      const task = await taskByTitle(meeting1, "Write API docs");
      as(member);
      const updated = await json(await edit(task.id, { expected_revision: 1, title: "  Write REST docs " }), 200);
      expect(updated).toMatchObject({
        id: task.id, title: "Write REST docs", description: "REST docs", assignee: "Ana",
        due_date: "2026-11-27", revision: 2, review_status: "pending_review",
        analysis_run_id: runA, source_start: task.source_start, source_end: task.source_end,
      });
      // Visible to the other member.
      expect(await taskByTitle(meeting1, "Write REST docs")).toMatchObject({ revision: 2 });
    });

    it("lets an owner clear nullable fields with null and rejects a stale revision", async () => {
      const task = await taskByTitle(meeting1, "Write REST docs");
      as(owner);
      const updated = await json(await edit(task.id, { expected_revision: 2, description: null, assignee: null, due_date: null }), 200);
      expect(updated).toMatchObject({ title: "Write REST docs", description: null, assignee: null, due_date: null, revision: 3 });

      as(member);
      expect(await json(await edit(task.id, { expected_revision: 2, title: "Stale" }), 409)).toEqual({ error: "Task revision conflict" });
      // A full edit goes straight to the database, which detects the conflict.
      expect(await json(await edit(task.id, { expected_revision: 2, title: "Stale", description: null, assignee: null, due_date: null }), 409))
        .toEqual({ error: "Task revision conflict" });
      expect(await taskByTitle(meeting1, "Write REST docs")).toMatchObject({ revision: 3 });
    });

    it("returns an approved task to pending review after an edit", async () => {
      const task = await taskByTitle(meeting1, "No quote task");
      await rpc(owner.client, "approve_task_proposal", { p_task_id: task.id, p_expected_revision: 1 });
      as(member);
      const updated = await json(await edit(task.id, { expected_revision: 1, due_date: "2028-02-29" }), 200);
      expect(updated).toMatchObject({ review_status: "pending_review", revision: 2, due_date: "2028-02-29", source_start: null });
    });

    it("keeps the revision for an edit that changes nothing", async () => {
      const task = await taskByTitle(meeting1, "No quote task");
      as(member);
      expect(await json(await edit(task.id, { expected_revision: 2, title: "No quote task" }), 200)).toMatchObject({ revision: 2 });
    });

    it("refuses edits to a task locked by a Jira export", async () => {
      const task = await taskByTitle(meeting1, "Fix login");
      await rpc(owner.client, "approve_task_proposal", { p_task_id: task.id, p_expected_revision: 1 });
      const begun = await rpc(owner.client, "begin_jira_export", {
        p_task_id: task.id, p_expected_revision: 1, p_jira_site_url: "https://example.atlassian.net", p_jira_project_id: "10000",
      });
      expect(begun.should_send).toBe(true);

      as(member);
      expect(await json(await edit(task.id, { expected_revision: 1, title: "Changed" }), 409)).toEqual({ error: "Task is locked by Jira export" });
      expect(await json(await edit(task.id, { expected_revision: 1, title: "Changed", description: "x", assignee: "Bo", due_date: null }), 409))
        .toEqual({ error: "Task is locked by Jira export" });
      expect(await taskByTitle(meeting1, "Fix login")).toMatchObject({ title: "Fix login", revision: 1, review_status: "approved" });
    });

    it("rejects protected fields without changing the task", async () => {
      const task = await taskByTitle(meeting1, "Unverified task");
      as(member);
      for (const extra of [{ review_status: "approved" }, { revision: 5 }, { source_start: 0 }, { analysis_run_id: runB }]) {
        expect(await json(await edit(task.id, { expected_revision: 1, title: "X", ...extra }), 400)).toEqual({
          error: "Only title, description, assignee and due_date can be edited",
        });
      }
      expect(await taskByTitle(meeting1, "Unverified task")).toMatchObject({ revision: 1, review_status: "pending_review" });
    });

    it("returns 404 to a non-member and for a missing task", async () => {
      const task = await taskByTitle(meeting1, "Unverified task");
      as(outsider);
      expect(await json(await edit(task.id, { expected_revision: 1, title: "X" }), 404)).toEqual({ error: "Task not found" });
      expect(await json(await edit(task.id, { expected_revision: 1, title: "X", description: null, assignee: null, due_date: null }), 404))
        .toEqual({ error: "Task not found" });
      as(member);
      expect(await json(await edit(crypto.randomUUID(), { expected_revision: 1, title: "X", description: null, assignee: null, due_date: null }), 404))
        .toEqual({ error: "Task not found" });
      expect(await taskByTitle(meeting1, "Unverified task")).toMatchObject({ title: "Unverified task", revision: 1 });
    });

    it("confirms the database error codes the route maps", async () => {
      const task = await taskByTitle(meeting1, "Unverified task");
      const args = { p_task_id: task.id, p_expected_revision: 1, p_title: "X", p_description: null, p_assignee: null, p_due_date: null };
      // No session: the anon role has no EXECUTE grant.
      expect((await newClient().rpc("update_task_proposal", args)).error?.code).toBe("42501");
      expect((await member.client.rpc("update_task_proposal", { ...args, p_title: "  " })).error?.code).toBe("22023");
      expect((await member.client.rpc("update_task_proposal", { ...args, p_expected_revision: 9 })).error?.code).toBe("PT409");
      expect((await outsider.client.rpc("update_task_proposal", args)).error?.code).toBe("PT404");
    });
  });
});
