import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { JiraExportButton } from "@/components/jira-export-button";
import type { JiraExportRow } from "@/lib/analysis-data";

const taskId = "44444444-4444-4444-8444-444444444444";

function exportRow(fields: Partial<JiraExportRow>): JiraExportRow {
  return {
    id: "66666666-6666-4666-8666-666666666666",
    task_id: taskId,
    status: "processing",
    jira_issue_key: null,
    issue_url: null,
    error_message: null,
    created_at: "2026-12-15T10:00:00Z",
    ...fields,
  };
}

function render(lastExport: JiraExportRow | null, approved = true) {
  return renderToStaticMarkup(
    createElement(JiraExportButton, { taskId, revision: 2, approved, lastExport }),
  );
}

describe("JiraExportButton", () => {
  it("shows the Jira issue link of a successful export instead of the button", () => {
    const html = render(
      exportRow({
        status: "succeeded",
        jira_issue_key: "M2B-7",
        issue_url: "https://team.atlassian.net/browse/M2B-7",
      }),
    );

    expect(html).toContain('href="https://team.atlassian.net/browse/M2B-7"');
    expect(html).toContain(">M2B-7</a>");
    expect(html).not.toContain("Изпрати в Jira");
  });

  it.each(["unknown", "processing"] as const)(
    "offers only Провери for a %s export",
    (status) => {
      const html = render(exportRow({ status }));

      expect(html).toContain("Провери");
      expect(html).not.toContain("Изпрати в Jira");
    },
  );

  it("allows sending again after a failed export and shows why it failed", () => {
    const html = render(exportRow({ status: "failed", error_message: "Jira rejected the task" }));

    expect(html).toContain("Изпрати в Jira");
    expect(html).toContain("Последният опит не успя: Jira rejected the task");
  });

  it("disables the button for a task that is not approved", () => {
    const html = render(null, false);

    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Изпрати в Jira<\/button>/);
    expect(html).toContain("Само одобрена задача може да се изпрати в Jira.");
  });
});
