// Live checks for issue #24 against a local Supabase stack. Calls the task
// approval module with real signed-in clients; nothing is sent to Jira.
// See src/test/local-supabase.ts.
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { beginJiraExport, listApprovedTasks } from "@/lib/api/task-approval";
import {
  integrationEnabled,
  newClient,
  rpc,
  signUp,
  type TestUser,
  uniqueTag,
} from "@/test/local-supabase";

const tag = uniqueTag("it24");
const destination = { siteUrl: "https://example.atlassian.net/", projectId: " 10000 " };

let owner: TestUser, member: TestUser, outsider: TestUser;
let meeting1: string, meeting2: string, outsiderMeeting: string;
let runA: string, runB: string;
const ids: Record<string, string> = {};

const as = (c: SupabaseClient) => c as never;

async function expectError(result: unknown, status: number, error: string) {
  expect(result).toBeInstanceOf(Response);
  const response = result as Response;
  expect({ status: response.status, body: await response.json() }).toEqual({ status, body: { error } });
}

async function analyse(c: SupabaseClient, meetingId: string, titles: string[]) {
  const latest = await c.from("transcript_versions").select("id").eq("meeting_id", meetingId)
    .order("version_number", { ascending: false }).limit(1).maybeSingle();
  const version = await rpc(c, "save_transcript", {
    p_meeting_id: meetingId, p_expected_version_id: latest.data?.id ?? null, p_full_text: `Transcript ${titles.join(" ")}`, p_segments: [],
  });
  const runId = crypto.randomUUID();
  await rpc(c, "save_analysis_result", {
    p_run_id: runId, p_transcript_version_id: version.id, p_model: "model",
    p_proposals: titles.map((title) => ({ title })),
  });
  const { data } = await c.from("task_proposals").select("id, title").eq("analysis_run_id", runId);
  for (const row of data!) ids[row.title] = row.id;
  return runId;
}

async function exportCount() {
  const { count, error } = await owner.client.from("jira_exports").select("id", { count: "exact", head: true });
  if (error) throw error;
  return count;
}

describe.skipIf(!integrationEnabled)("task approval module (local Supabase)", () => {
  beforeAll(async () => {
    [owner, member, outsider] = await Promise.all([
      signUp(tag, "owner"),
      signUp(tag, "member"),
      signUp(tag, "outsider"),
    ]);
    const project = await rpc(owner.client, "create_project", { p_name: `Issue 24 check ${tag}` });
    await rpc(owner.client, "add_project_member", { p_project_id: project.id, p_email: member.email, p_role: "member" });
    meeting1 = (await rpc(owner.client, "create_meeting", { p_project_id: project.id, p_title: "M1" })).id;
    meeting2 = (await rpc(owner.client, "create_meeting", { p_project_id: project.id, p_title: "M2" })).id;
    const other = await rpc(outsider.client, "create_project", { p_name: `Issue 24 other ${tag}` });
    outsiderMeeting = (await rpc(outsider.client, "create_meeting", { p_project_id: other.id, p_title: "X" })).id;

    runA = await analyse(owner.client, meeting1, ["Approved1", "Rejected", "Pending", "Edited"]);
    runB = await analyse(owner.client, meeting1, ["Approved2"]);
    await analyse(owner.client, meeting2, ["OtherMeeting"]);
    await analyse(outsider.client, outsiderMeeting, ["OtherProject"]);

    const review = (fn: string, title: string, revision = 1) =>
      rpc(member.client, fn, { p_task_id: ids[title], p_expected_revision: revision });
    await review("approve_task_proposal", "Approved1");
    await review("reject_task_proposal", "Rejected");
    await review("approve_task_proposal", "Edited");
    await review("approve_task_proposal", "Approved2");
    await review("approve_task_proposal", "OtherMeeting");
    await rpc(outsider.client, "approve_task_proposal", { p_task_id: ids.OtherProject, p_expected_revision: 1 });
    // Editing an approved task returns it to pending review at revision 2.
    await rpc(member.client, "update_task_proposal", {
      p_task_id: ids.Edited, p_expected_revision: 1, p_title: "Edited", p_description: "changed", p_assignee: null, p_due_date: null,
    });
  }, 60_000);

  describe("listApprovedTasks", () => {
    it("lists only the approved proposals of the meeting without reserving anything", async () => {
      const before = await exportCount();
      const tasks = await listApprovedTasks(as(member.client), meeting1);
      expect(tasks).not.toBeInstanceOf(Response);
      expect((tasks as { title: string }[]).map((t) => t.title).sort()).toEqual(["Approved1", "Approved2"]);
      expect(tasks).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: ids.Approved1, review_status: "approved", revision: 1, analysis_run: expect.objectContaining({ id: runA }) }),
      ]));
      expect(await exportCount()).toBe(before);
    });

    it("filters by analysis run and isolates meetings and projects", async () => {
      const a = (await listApprovedTasks(as(member.client), meeting1, runA)) as { title: string }[];
      expect(a.map((t) => t.title)).toEqual(["Approved1"]);
      const b = (await listApprovedTasks(as(member.client), meeting1, runB)) as { title: string }[];
      expect(b.map((t) => t.title)).toEqual(["Approved2"]);
      await expectError(await listApprovedTasks(as(member.client), meeting2, runA), 404, "Analysis run not found");
      await expectError(await listApprovedTasks(as(member.client), outsiderMeeting), 404, "Meeting not found");
      await expectError(await listApprovedTasks(as(outsider.client), meeting1), 404, "Meeting not found");
    });

    it("returns an empty list for a meeting without approved proposals", async () => {
      const empty = (await rpc(owner.client, "create_meeting", { p_project_id: (await owner.client.from("meetings").select("project_id").eq("id", meeting1).single()).data!.project_id, p_title: "Empty" })).id;
      await analyse(owner.client, empty, ["OnlyPending"]);
      expect(await listApprovedTasks(as(member.client), empty)).toEqual([]);
    });
  });

  describe("beginJiraExport", () => {
    it("refuses pending and rejected tasks", async () => {
      const before = await exportCount();
      await expectError(await beginJiraExport(as(member.client), ids.Pending, 1, destination), 409, "Task must be approved before Jira export");
      await expectError(await beginJiraExport(as(member.client), ids.Rejected, 1, destination), 409, "Task must be approved before Jira export");
      expect(await exportCount()).toBe(before);
    });

    it("refuses an edited task until it is approved again, and stale revisions", async () => {
      await expectError(await beginJiraExport(as(member.client), ids.Edited, 2, destination), 409, "Task must be approved before Jira export");
      await expectError(await beginJiraExport(as(member.client), ids.Edited, 1, destination), 409, "Task revision conflict");
      await rpc(owner.client, "approve_task_proposal", { p_task_id: ids.Edited, p_expected_revision: 2 });
      await expectError(await beginJiraExport(as(member.client), ids.Edited, 1, destination), 409, "Task revision conflict");

      const reserved = await beginJiraExport(as(member.client), ids.Edited, 2, destination);
      expect(reserved).toMatchObject({
        should_send: true,
        export: { task_revision: 2, status: "processing", task_snapshot: { id: ids.Edited, description: "changed", revision: 2, review_status: "approved" } },
      });
    });

    it("returns 404 to a non-member and for a missing task", async () => {
      await expectError(await beginJiraExport(as(outsider.client), ids.Approved1, 1, destination), 404, "Task not found");
      await expectError(await beginJiraExport(as(member.client), crypto.randomUUID(), 1, destination), 404, "Task not found");
    });

    it("lets only one of many concurrent requests send, then keeps returning that reservation", async () => {
      const clients = [owner, member, owner, member, owner, member, owner, member].map((u) => u.client);
      const results = await Promise.all(clients.map((c) => beginJiraExport(as(c), ids.Approved1, 1, destination)));
      for (const r of results) expect(r).not.toBeInstanceOf(Response);

      const reservations = results as { should_send: boolean; export: { id: string; status: string; jira_site_url: string; jira_project_id: string; task_snapshot: { title: string; revision: number } } }[];
      expect(reservations.filter((r) => r.should_send)).toHaveLength(1);
      expect(new Set(reservations.map((r) => r.export.id)).size).toBe(1);
      expect(reservations[0].export).toMatchObject({
        status: "processing",
        // The database normalises the destination.
        jira_site_url: "https://example.atlassian.net",
        jira_project_id: "10000",
        task_snapshot: { title: "Approved1", revision: 1 },
      });

      const again = await beginJiraExport(as(member.client), ids.Approved1, 1, destination);
      expect(again).toMatchObject({ should_send: false, export: { id: reservations[0].export.id, status: "processing" } });
    });

    it("keeps the reserved task locked against edits and review changes", async () => {
      const edit = await member.client.rpc("update_task_proposal", {
        p_task_id: ids.Approved1, p_expected_revision: 1, p_title: "Changed", p_description: null, p_assignee: null, p_due_date: null,
      });
      expect(edit.error).toMatchObject({ code: "PT409", message: "Task proposal is locked by Jira export" });
      const reject = await member.client.rpc("reject_task_proposal", { p_task_id: ids.Approved1, p_expected_revision: 1 });
      expect(reject.error).toMatchObject({ code: "PT409", message: "Task proposal is locked by Jira export" });
    });

    it("cannot finish an export with the user's client", async () => {
      const { data } = await member.client.from("jira_exports").select("id").eq("task_id", ids.Approved1).single();
      const finish = await member.client.rpc("finish_jira_export", { p_export_id: data!.id, p_status: "failed", p_error_message: "x" });
      expect(finish.error?.code).toBe("42501");
    });

    it("confirms the database error codes the module maps", async () => {
      const args = { p_task_id: ids.Approved2, p_expected_revision: 1, p_jira_site_url: "https://x", p_jira_project_id: "1" };
      expect((await newClient().rpc("begin_jira_export", args)).error?.code).toBe("42501");
      expect((await member.client.rpc("begin_jira_export", { ...args, p_jira_site_url: " / " })).error?.code).toBe("22023");
      expect((await member.client.rpc("begin_jira_export", { ...args, p_expected_revision: 3 })).error?.code).toBe("PT409");
      expect((await outsider.client.rpc("begin_jira_export", args)).error?.code).toBe("PT404");
    });
  });
});
