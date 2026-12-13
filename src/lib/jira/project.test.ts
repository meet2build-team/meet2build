import { describe, expect, it, vi } from "vitest";
import { loadTaskProjectId } from "@/lib/jira/project";

const taskId = "0b9c2b0e-4f1a-4c3e-9d2a-7f6e5d4c3b2a";
const projectId = "51f33787-6254-4fa7-ae22-d9263d00c8ba";

function client(result: { data: unknown; error: unknown }) {
  const chain = {
    select: vi.fn(() => chain),
    eq: vi.fn(() => chain),
    maybeSingle: vi.fn(async () => result),
  };
  const from = vi.fn(() => chain);
  return { supabase: { from } as never, from, chain };
}

const nested = {
  analysis_runs: {
    transcript_versions: { meetings: { project_id: projectId } },
  },
};

describe("loadTaskProjectId", () => {
  it("follows task → analysis run → transcript version → meeting → project", async () => {
    const { supabase, from, chain } = client({ data: nested, error: null });

    expect(await loadTaskProjectId(supabase, taskId)).toBe(projectId);
    expect(from).toHaveBeenCalledWith("task_proposals");
    expect(chain.select).toHaveBeenCalledWith(
      "analysis_runs(transcript_versions(meetings(project_id)))",
    );
    expect(chain.eq).toHaveBeenCalledWith("id", taskId);
  });

  it("accepts relations returned as arrays", async () => {
    const { supabase } = client({
      data: {
        analysis_runs: [
          { transcript_versions: [{ meetings: [{ project_id: projectId }] }] },
        ],
      },
      error: null,
    });

    expect(await loadTaskProjectId(supabase, taskId)).toBe(projectId);
  });

  it("returns 404 when the task is not visible to the user", async () => {
    const { supabase } = client({ data: null, error: null });
    const response = await loadTaskProjectId(supabase, taskId);

    expect(response).toBeInstanceOf(Response);
    expect((response as Response).status).toBe(404);
    expect(await (response as Response).json()).toEqual({ error: "Task not found" });
  });

  it("returns a generic 500 when the query fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { supabase } = client({
      data: null,
      error: { code: "PGRST200", message: "relationship not found" },
    });
    const response = await loadTaskProjectId(supabase, taskId);

    expect((response as Response).status).toBe(500);
    expect(await (response as Response).json()).toEqual({
      error: "Internal server error",
    });
    vi.restoreAllMocks();
  });

  it.each([
    ["no analysis run", { analysis_runs: null }],
    ["no meeting", { analysis_runs: { transcript_versions: { meetings: null } } }],
    [
      "a project ID that is not a UUID",
      { analysis_runs: { transcript_versions: { meetings: { project_id: "1" } } } },
    ],
  ])("returns a 500 for a visible task with %s", async (_name, data) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { supabase } = client({ data, error: null });

    expect(((await loadTaskProjectId(supabase, taskId)) as Response).status).toBe(500);
    vi.restoreAllMocks();
  });
});