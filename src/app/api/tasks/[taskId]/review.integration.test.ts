// Live checks for issue #23 against a local Supabase stack. Only requireUser
// is replaced, to hand the routes a real signed-in client.
// See src/test/local-supabase.ts.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { GET as listTasks } from "@/app/api/meetings/[meetingId]/tasks/route";
import { POST as approveTask } from "@/app/api/tasks/[taskId]/approve/route";
import { POST as rejectTask } from "@/app/api/tasks/[taskId]/reject/route";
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

const tag = uniqueTag("it23");

let owner: TestUser, member: TestUser, outsider: TestUser;
let meetingId: string;
const ids: Record<string, string> = {};

function as(user: TestUser | null) {
  vi.mocked(requireUser).mockResolvedValue(
    user ? ({ user: { id: user.id }, supabase: user.client } as never) : null,
  );
}

function call(handler: typeof approveTask, taskId: string, body: unknown, method = "POST") {
  return handler(
    new Request(`http://localhost/api/tasks/${taskId}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ taskId }) },
  );
}
const approve = (id: string, revision: number) => call(approveTask, id, { expected_revision: revision });
const reject = (id: string, revision: number) => call(rejectTask, id, { expected_revision: revision });
const edit = (id: string, body: unknown) => call(editTask, id, body, "PATCH");

async function json(response: Response, status: number) {
  const body = await response.json();
  expect({ status: response.status, body }).toMatchObject({ status });
  return body;
}

async function listed(title: string) {
  as(member);
  const response = await listTasks(new Request(`http://localhost/api/meetings/${meetingId}/tasks`), {
    params: Promise.resolve({ meetingId }),
  });
  const { tasks } = await json(response, 200);
  return tasks.find((t: { title: string }) => t.title === title);
}

describe.skipIf(!integrationEnabled)("task approval and rejection endpoints (local Supabase)", () => {
  beforeAll(async () => {
    [owner, member, outsider] = await Promise.all([
      signUp(tag, "owner"),
      signUp(tag, "member"),
      signUp(tag, "outsider"),
    ]);
    const project = await rpc(owner.client, "create_project", { p_name: `Issue 23 check ${tag}` });
    await rpc(owner.client, "add_project_member", { p_project_id: project.id, p_email: member.email, p_role: "member" });
    meetingId = (await rpc(owner.client, "create_meeting", { p_project_id: project.id, p_title: "Review" })).id;
    const version = await rpc(owner.client, "save_transcript", {
      p_meeting_id: meetingId, p_expected_version_id: null, p_full_text: "Ana writes docs. Bo fixes login. Cy deploys.", p_segments: [],
    });
    const runId = crypto.randomUUID();
    await rpc(owner.client, "save_analysis_result", {
      p_run_id: runId, p_transcript_version_id: version.id, p_model: "model",
      p_proposals: ["A", "B", "C", "D"].map((title) => ({ title, source_quote: null })),
    });
    for (const title of ["A", "B", "C", "D"]) ids[title] = (await listed(title)).id;
  }, 60_000);

  it("lets an owner approve and a member reject without changing the revision", async () => {
    as(owner);
    expect(await json(await approve(ids.A, 1), 200)).toMatchObject({ id: ids.A, review_status: "approved", revision: 1, title: "A" });
    as(member);
    expect(await json(await reject(ids.B, 1), 200)).toMatchObject({ id: ids.B, review_status: "rejected", revision: 1 });

    expect(await listed("A")).toMatchObject({ review_status: "approved", revision: 1 });
    expect(await listed("B")).toMatchObject({ review_status: "rejected", revision: 1 });
  });

  it("lets a member approve and an owner reject", async () => {
    as(member);
    expect(await json(await approve(ids.C, 1), 200)).toMatchObject({ review_status: "approved", revision: 1 });
    as(owner);
    expect(await json(await reject(ids.C, 1), 200)).toMatchObject({ review_status: "rejected", revision: 1 });
    // The database allows a rejected task to be approved again.
    expect(await json(await approve(ids.C, 1), 200)).toMatchObject({ review_status: "approved", revision: 1 });
  });

  it("returns the existing task when the same review is repeated", async () => {
    as(member);
    const first = await listed("A");
    expect(await json(await approve(ids.A, 1), 200)).toEqual(
      Object.fromEntries(Object.entries(first).filter(([k]) => !["analysis_run", "source_excerpt", "source_excerpts"].includes(k))),
    );
    expect(await json(await reject(ids.B, 1), 200)).toMatchObject({ review_status: "rejected", revision: 1 });
  });

  it("returns 404 to a non-member and for a missing task without changing the task", async () => {
    as(outsider);
    expect(await json(await approve(ids.D, 1), 404)).toEqual({ error: "Task not found" });
    expect(await json(await reject(ids.D, 1), 404)).toEqual({ error: "Task not found" });
    as(member);
    expect(await json(await approve(crypto.randomUUID(), 1), 404)).toEqual({ error: "Task not found" });
    expect(await listed("D")).toMatchObject({ review_status: "pending_review", revision: 1 });
  });

  it("applies a review only to the exact revision", async () => {
    as(member);
    expect(await json(await approve(ids.D, 2), 409)).toEqual({ error: "Task revision conflict" });
    expect(await json(await approve(ids.D, 1), 200)).toMatchObject({ review_status: "approved", revision: 1 });

    // Editing the approved task (#22) returns it to pending review.
    expect(await json(await edit(ids.D, { expected_revision: 1, title: "D edited" }), 200))
      .toMatchObject({ review_status: "pending_review", revision: 2 });

    // The revision the user approved before the edit is now outdated.
    expect(await json(await approve(ids.D, 1), 409)).toEqual({ error: "Task revision conflict" });
    expect(await json(await reject(ids.D, 1), 409)).toEqual({ error: "Task revision conflict" });
    expect(await listed("D edited")).toMatchObject({ review_status: "pending_review", revision: 2 });

    expect(await json(await approve(ids.D, 2), 200)).toMatchObject({ review_status: "approved", revision: 2 });
    expect(await listed("D edited")).toMatchObject({ review_status: "approved", revision: 2 });
  });

  it("refuses status changes to a task locked by a Jira export", async () => {
    // A is approved at revision 1.
    const begun = await rpc(owner.client, "begin_jira_export", {
      p_task_id: ids.A, p_expected_revision: 1, p_jira_site_url: "https://example.atlassian.net", p_jira_project_id: "10000",
    });
    expect(begun.should_send).toBe(true);

    as(member);
    expect(await json(await reject(ids.A, 1), 409)).toEqual({ error: "Task is locked by Jira export" });
    // Repeating the approval changes nothing, so the database returns the task.
    expect(await json(await approve(ids.A, 1), 200)).toMatchObject({ review_status: "approved", revision: 1 });
    expect(await listed("A")).toMatchObject({ review_status: "approved", revision: 1 });
  });

  it("confirms the database error codes the route maps", async () => {
    const args = { p_task_id: ids.B, p_expected_revision: 1 };
    expect((await newClient().rpc("approve_task_proposal", args)).error?.code).toBe("42501");
    expect((await member.client.rpc("approve_task_proposal", { ...args, p_expected_revision: 0 })).error?.code).toBe("22023");
    expect((await member.client.rpc("reject_task_proposal", { ...args, p_expected_revision: 5 })).error?.code).toBe("PT409");
    expect((await outsider.client.rpc("reject_task_proposal", args)).error?.code).toBe("PT404");
  });
});
