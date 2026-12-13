import { describe, expect, it } from "vitest";
import {
  buildJiraConfig,
  normalizeJiraSiteUrl,
  readJiraOptions,
} from "@/lib/jira/config";

const connection = {
  siteUrl: "https://example.atlassian.net",
  projectKey: "M2B",
  email: "dev@example.com",
  apiToken: "ATATT3xFfGF0abc_def-123=",
};
const options = { issueType: "Task", setDueDate: false };

describe("normalizeJiraSiteUrl", () => {
  it("accepts a Jira Cloud site and normalizes it", () => {
    expect(normalizeJiraSiteUrl("https://example.atlassian.net")).toBe(
      "https://example.atlassian.net",
    );
    expect(normalizeJiraSiteUrl("  https://Example.Atlassian.net/ ")).toBe(
      "https://example.atlassian.net",
    );
    expect(normalizeJiraSiteUrl("https://my-team-2.atlassian.net")).toBe(
      "https://my-team-2.atlassian.net",
    );
  });

  it.each([
    ["http instead of https", "http://example.atlassian.net"],
    ["another host", "https://example.com"],
    ["a host that only ends like Jira", "https://example.atlassian.net.evil.com"],
    ["a host that only starts like Jira", "https://evil.com/example.atlassian.net"],
    ["a subdomain of a site", "https://a.b.atlassian.net"],
    ["the bare domain", "https://atlassian.net"],
    ["user info before the host", "https://evil.com@example.atlassian.net"],
    ["a port", "https://example.atlassian.net:8443"],
    ["a path", "https://example.atlassian.net/jira"],
    ["a double slash", "https://example.atlassian.net//"],
    ["a query", "https://example.atlassian.net/?a=1"],
    ["a fragment", "https://example.atlassian.net/#x"],
    ["an IP address", "https://127.0.0.1"],
    ["text that is not a URL", "example.atlassian.net"],
    ["an empty value", ""],
  ])("rejects %s", (_name, value) => {
    expect(normalizeJiraSiteUrl(value)).toBeNull();
  });
});

describe("readJiraOptions", () => {
  it("defaults to the Task issue type and leaves the due date field alone", () => {
    expect(readJiraOptions({})).toEqual({
      ok: true,
      options: { issueType: "Task", setDueDate: false },
    });
  });

  it("reads the optional issue type and due date setting", () => {
    expect(
      readJiraOptions({ JIRA_ISSUE_TYPE: " Story ", JIRA_SET_DUE_DATE: "true" }),
    ).toEqual({ ok: true, options: { issueType: "Story", setDueDate: true } });
  });

  it("turns the due date setting on only for the exact value true", () => {
    expect(readJiraOptions({ JIRA_SET_DUE_DATE: "yes" })).toMatchObject({
      ok: true,
      options: { setDueDate: false },
    });
  });

  it.each(["bad\u0000type", "x".repeat(61)])(
    "rejects an invalid issue type",
    (value) => {
      expect(readJiraOptions({ JIRA_ISSUE_TYPE: value })).toEqual({
        ok: false,
        invalid: ["JIRA_ISSUE_TYPE"],
      });
    },
  );
});

describe("buildJiraConfig", () => {
  it("combines the saved connection with the options", () => {
    expect(buildJiraConfig(connection, options)).toEqual({
      ok: true,
      config: { ...connection, ...options },
    });
  });

  it("normalizes the saved site", () => {
    expect(
      buildJiraConfig({ ...connection, siteUrl: "https://Example.atlassian.net/" }, options),
    ).toMatchObject({ ok: true, config: { siteUrl: "https://example.atlassian.net" } });
  });

  it("names every invalid field and never reports values", () => {
    const result = buildJiraConfig(
      { siteUrl: "https://evil.example.com", projectKey: "m2b", email: "x", apiToken: "a b" },
      options,
    );

    expect(result).toEqual({
      ok: false,
      invalid: ["siteUrl", "projectKey", "email", "apiToken"],
    });
    expect(JSON.stringify(result)).not.toContain("evil.example.com");
  });

  it.each([
    ["siteUrl", "http://example.atlassian.net"],
    ["siteUrl", "https://example.atlassian.net/jira"],
    ["projectKey", "A"],
    ["projectKey", "KEY WITH SPACE"],
    ["email", "not-an-email"],
    ["apiToken", ""],
    ["apiToken", "line\nbreak"],
    ["apiToken", "t".repeat(1025)],
  ])("rejects an invalid saved %s", (name, value) => {
    expect(buildJiraConfig({ ...connection, [name]: value }, options)).toEqual({
      ok: false,
      invalid: [name],
    });
  });
});