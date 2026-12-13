import { describe, expect, it } from "vitest";
import {
  buildIssuePayload,
  exportLabel,
  parseTaskSnapshot,
  taskLabel,
  type TaskSnapshot,
} from "@/lib/jira/payload";

const taskId = "0b9c2b0e-4f1a-4c3e-9d2a-7f6e5d4c3b2a";
const settings = { projectKey: "M2B", issueType: "Task", setDueDate: false };

const task: TaskSnapshot = {
  id: taskId,
  revision: 3,
  title: "Send the report",
  description: "Include the Q3 numbers.\n\nAsk finance to review.",
  assignee: "Ivan Petrov",
  dueDate: "2026-12-15",
};

// The row that begin_jira_export copies into task_snapshot.
const row = {
  id: taskId,
  analysis_run_id: "1c8d3a1f-5e2b-4d4f-8e3b-6a5f4e3d2c1b",
  title: "Send the report",
  description: "Include the Q3 numbers.",
  assignee: "Ivan Petrov",
  due_date: "2026-12-15",
  source_start: 10,
  source_end: 42,
  revision: 3,
  review_status: "approved",
  created_at: "2026-11-20T10:00:00+00:00",
};

describe("taskLabel", () => {
  it("is m2b-<task ID>, deterministic and without spaces", () => {
    expect(taskLabel(taskId)).toBe(`m2b-${taskId}`);
    expect(taskLabel(taskId.toUpperCase())).toBe(taskLabel(taskId));
    expect(taskLabel(taskId)).toMatch(/^[a-z0-9-]+$/);
  });
});

describe("parseTaskSnapshot", () => {
  it("reads the task fields from the stored row", () => {
    expect(parseTaskSnapshot(row)).toEqual({
      ...task,
      description: "Include the Q3 numbers.",
    });
  });

  it("accepts missing and null optional fields", () => {
    expect(
      parseTaskSnapshot({
        id: taskId,
        title: "T",
        revision: 1,
        description: null,
        assignee: undefined,
        due_date: null,
      }),
    ).toEqual({
      id: taskId,
      title: "T",
      revision: 1,
      description: null,
      assignee: null,
      dueDate: null,
    });
  });

  it("does not copy the transcript source fields", () => {
    expect(Object.keys(parseTaskSnapshot(row) ?? {}).sort()).toEqual([
      "assignee",
      "description",
      "dueDate",
      "id",
      "revision",
      "title",
    ]);
  });

  it.each([
    ["null", null],
    ["a string", "task"],
    ["a bad id", { ...row, id: "123" }],
    ["a blank title", { ...row, title: "   " }],
    ["a title of control characters", { ...row, title: "\u0000\u0001" }],
    ["a numeric title", { ...row, title: 5 }],
    ["a bad revision", { ...row, revision: 1.5 }],
    ["a numeric description", { ...row, description: 5 }],
    ["a bad due date", { ...row, due_date: "15/12/2026" }],
  ])("rejects %s", (_name, value) => {
    expect(parseTaskSnapshot(value)).toBeNull();
  });
});

describe("buildIssuePayload", () => {
  it("sets the project, the issue type and the labels", () => {
    const { fields } = buildIssuePayload(task, settings);

    expect(fields.project).toEqual({ key: "M2B" });
    expect(fields.issuetype).toEqual({ name: "Task" });
    expect(fields.summary).toBe("Send the report");
    expect(fields.labels).toEqual([exportLabel, taskLabel(taskId)]);
  });

  it("never assigns the issue", () => {
    const { fields } = buildIssuePayload(task, settings);

    expect(fields).not.toHaveProperty("assignee");
    expect(fields).not.toHaveProperty("reporter");
  });

  it("writes the description as ADF with the task details", () => {
    const { fields } = buildIssuePayload(task, settings);
    const text = JSON.stringify(fields.description);

    expect(fields.description).toMatchObject({ version: 1, type: "doc" });
    expect(text).toContain("Include the Q3 numbers.");
    expect(text).toContain("Ask finance to review.");
    expect(text).toContain("Suggested assignee: ");
    expect(text).toContain("Ivan Petrov");
    expect(text).toContain("Due date: ");
    expect(text).toContain("2026-12-15");
    expect(text).toContain(`Task ID: ${taskId}, revision 3`);
  });

  it("leaves Jira's due date field alone unless it is enabled", () => {
    expect(buildIssuePayload(task, settings).fields).not.toHaveProperty(
      "duedate",
    );
    expect(
      buildIssuePayload(task, { ...settings, setDueDate: true }).fields.duedate,
    ).toBe("2026-12-15");
    expect(
      buildIssuePayload(
        { ...task, dueDate: null },
        { ...settings, setDueDate: true },
      ).fields,
    ).not.toHaveProperty("duedate");
  });

  it("uses the configured issue type", () => {
    const { fields } = buildIssuePayload(task, { ...settings, issueType: "Bug" });
    expect(fields.issuetype).toEqual({ name: "Bug" });
  });

  it("collapses the title to one line of at most 255 characters", () => {
    const { fields } = buildIssuePayload(
      { ...task, title: `  Line one\n  line   two ${"x".repeat(300)}` },
      settings,
    );

    expect(fields.summary).not.toMatch(/\n/);
    expect([...(fields.summary as string)]).toHaveLength(255);
    expect(fields.summary).toMatch(/^Line one line two x+…$/);
  });

  it("works for a task with only a title", () => {
    const { fields } = buildIssuePayload(
      { ...task, description: null, assignee: null, dueDate: null },
      settings,
    );
    const text = JSON.stringify(fields.description);

    expect(text).not.toContain("Suggested assignee");
    expect(text).not.toContain("Due date");
    expect(text).toContain("Exported from Meet2Build");
  });

  it("limits the description length", () => {
    const { fields } = buildIssuePayload(
      { ...task, description: "y".repeat(40_000) },
      settings,
    );

    expect(JSON.stringify(fields.description).length).toBeLessThan(31_000);
  });

  it("keeps Cyrillic text intact", () => {
    const { fields } = buildIssuePayload(
      { ...task, title: "Изпрати отчета", assignee: "Иван Петров" },
      settings,
    );

    expect(fields.summary).toBe("Изпрати отчета");
    expect(JSON.stringify(fields.description)).toContain("Иван Петров");
  });
});