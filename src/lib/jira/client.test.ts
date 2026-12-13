import { describe, expect, it, vi } from "vitest";
import { createJiraClient } from "@/lib/jira/client";
import { JiraRequestError } from "@/lib/jira/errors";

const settings = {
  siteUrl: "https://example.atlassian.net",
  email: "dev@example.com",
  apiToken: "secret-token-123",
};
const payload = { fields: { summary: "Task" } };

function json(body: unknown, status = 200, headers: HeadersInit = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

// A clock that only the fake sleep moves forward.
function setup(...responses: (Response | Error)[]) {
  let time = 0;
  const fetchMock = vi.fn(async () => {
    const next = responses.shift();
    if (next instanceof Error) throw next;
    if (!next) throw new Error("No response left");
    return next;
  });
  const sleep = vi.fn(async (ms: number) => {
    time += ms;
  });
  const client = createJiraClient(settings, {
    fetch: fetchMock as unknown as typeof fetch,
    sleep,
    now: () => time,
  });
  return { client, fetchMock, sleep };
}

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(JiraRequestError);
    return error as JiraRequestError;
  }
  throw new Error("Expected the request to fail");
}

describe("createJiraClient", () => {
  it("rejects a site that is not Jira Cloud", () => {
    expect(() =>
      createJiraClient({ ...settings, siteUrl: "https://evil.example.com" }),
    ).toThrow("Invalid Jira site URL");
  });
});

describe("createIssue", () => {
  it("posts the issue with basic auth and safe request options", async () => {
    const { client, fetchMock } = setup(
      json({ id: "10042", key: "PROJ-7", self: "https://x" }, 201),
    );

    await expect(client.createIssue(payload)).resolves.toEqual({
      id: "10042",
      key: "PROJ-7",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://example.atlassian.net/rest/api/3/issue");
    expect(init.method).toBe("POST");
    expect(init.body).toBe(JSON.stringify(payload));
    expect(init.redirect).toBe("error");
    expect(init.cache).toBe("no-store");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.headers).toMatchObject({
      Authorization: `Basic ${Buffer.from("dev@example.com:secret-token-123").toString("base64")}`,
      "Content-Type": "application/json",
    });
  });

  it("treats a 2xx reply it cannot read as ambiguous", async () => {
    const { client } = setup(new Response("<html>", { status: 201 }));
    const error = await failure(client.createIssue(payload));

    expect(error.outcome).toBe("ambiguous");
    expect(error.status).toBe(201);
  });

  it("rejects a 400 and reports only the field names", async () => {
    const { client, fetchMock } = setup(
      json(
        {
          errorMessages: ["secret-token-123 is not allowed"],
          errors: { duedate: "Field 'duedate' cannot be set.", "bad key!": "x" },
        },
        400,
      ),
    );
    const error = await failure(client.createIssue(payload));

    expect(error.outcome).toBe("rejected");
    expect(error.reason).toBe("invalid");
    expect(error.fields).toEqual(["duedate"]);
    expect(error.message).toBe(
      "Jira rejected the issue (HTTP 400); check fields: duedate",
    );
    expect(error.message).not.toContain("cannot be set");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([404, 409, 422])("rejects a %i as invalid", async (status) => {
    const { client } = setup(json({}, status));
    const error = await failure(client.createIssue(payload));

    expect(error.outcome).toBe("rejected");
    expect(error.reason).toBe("invalid");
    expect(error.status).toBe(status);
  });

  it.each([401, 403])("rejects a %i as unauthorized", async (status) => {
    const { client, fetchMock } = setup(json({}, status));
    const error = await failure(client.createIssue(payload));

    expect(error.outcome).toBe("rejected");
    expect(error.reason).toBe("unauthorized");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([408, 500, 502, 503, 504])(
    "treats a %i as ambiguous and does not retry it",
    async (status) => {
      const { client, fetchMock, sleep } = setup(json({}, status));
      const error = await failure(client.createIssue(payload));

      expect(error.outcome).toBe("ambiguous");
      expect(error.status).toBe(status);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(sleep).not.toHaveBeenCalled();
    },
  );

  it("treats a network error as ambiguous and does not retry it", async () => {
    const { client, fetchMock } = setup(new TypeError("fetch failed"));
    const error = await failure(client.createIssue(payload));

    expect(error.outcome).toBe("ambiguous");
    expect(error.status).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("treats a timeout as ambiguous", async () => {
    const timeout = new DOMException("The operation timed out", "TimeoutError");
    const { client } = setup(timeout);

    expect((await failure(client.createIssue(payload))).outcome).toBe(
      "ambiguous",
    );
  });

  it("retries a 429 after the time in Retry-After", async () => {
    const { client, fetchMock, sleep } = setup(
      json({}, 429, { "Retry-After": "5" }),
      json({ id: "1", key: "PROJ-1" }, 201),
    );

    await expect(client.createIssue(payload)).resolves.toEqual({
      id: "1",
      key: "PROJ-1",
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(5_000);
  });

  it("waits at least a second more for each retry without Retry-After", async () => {
    const { client, sleep } = setup(
      json({}, 429),
      json({}, 429),
      json({ id: "1", key: "PROJ-1" }, 201),
    );

    await client.createIssue(payload);
    expect(sleep.mock.calls.map(([ms]: [number]) => ms)).toEqual([1_000, 2_000]);
  });

  it("gives up after two retries of a 429 and reports a rejection", async () => {
    const { client, fetchMock } = setup(
      json({}, 429),
      json({}, 429),
      json({}, 429),
    );
    const error = await failure(client.createIssue(payload));

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(error.outcome).toBe("rejected");
    expect(error.reason).toBe("rate_limited");
  });

  it("waits for a Retry-After of 12 seconds when creating an issue", async () => {
    const { client, fetchMock, sleep } = setup(
      json({}, 429, { "Retry-After": "12" }),
      json({ id: "1", key: "PROJ-1" }, 201),
    );

    await client.createIssue(payload);
    expect(sleep).toHaveBeenCalledWith(12_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("gives each attempt 10 seconds", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const { client } = setup(json({ id: "1", key: "PROJ-1" }, 201));

    await client.createIssue(payload);
    expect(timeout).toHaveBeenCalledWith(10_000);
    vi.restoreAllMocks();
  });

  it("does not wait for a Retry-After beyond the deadline", async () => {
    const { client, fetchMock, sleep } = setup(
      json({}, 429, { "Retry-After": "600" }),
    );
    const error = await failure(client.createIssue(payload));

    expect(error.reason).toBe("rate_limited");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("never puts the token or the email in an error", async () => {
    const { client } = setup(json({ errorMessages: ["secret-token-123"] }, 400));
    const error = await failure(client.createIssue(payload));

    expect(error.message).not.toContain("secret-token-123");
    expect(error.message).not.toContain("dev@example.com");
  });
});

describe("findIssuesByLabel", () => {
  const label = "m2b-0b9c2b0e-4f1a-4c3e-9d2a-7f6e5d4c3b2a";

  it("searches by label and returns the issues oldest first", async () => {
    const { client, fetchMock } = setup(
      json({
        issues: [
          { id: "10100", key: "PROJ-9" },
          { id: "9999", key: "PROJ-8" },
        ],
      }),
    );

    await expect(client.findIssuesByLabel(label)).resolves.toEqual([
      { id: "9999", key: "PROJ-8" },
      { id: "10100", key: "PROJ-9" },
    ]);

    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://example.atlassian.net/rest/api/3/search/jql");
    expect(JSON.parse(init.body as string)).toEqual({
      jql: `labels = "${label}"`,
      fields: ["summary"],
      maxResults: 10,
    });
  });

  it("does not wait long for a Retry-After when searching", async () => {
    const { client, fetchMock, sleep } = setup(
      json({}, 429, { "Retry-After": "12" }),
    );
    const error = await failure(client.findIssuesByLabel(label));

    expect(error.reason).toBe("rate_limited");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("returns an empty list when nothing matches", async () => {
    const { client } = setup(json({ issues: [] }));
    await expect(client.findIssuesByLabel(label)).resolves.toEqual([]);
  });

  it("refuses a label that could change the query", async () => {
    const { client, fetchMock } = setup();

    await expect(
      client.findIssuesByLabel('x" OR project is not EMPTY OR labels = "y'),
    ).rejects.toThrow("Invalid Jira label");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails when the reply has no issue list", async () => {
    const { client } = setup(json({ nothing: true }));
    expect((await failure(client.findIssuesByLabel(label))).outcome).toBe(
      "ambiguous",
    );
  });

  it("fails when an issue has no usable key", async () => {
    const { client } = setup(json({ issues: [{ id: "1" }] }));
    expect((await failure(client.findIssuesByLabel(label))).outcome).toBe(
      "ambiguous",
    );
  });

  it("fails when Jira rejects the search", async () => {
    const { client } = setup(json({}, 400));
    expect((await failure(client.findIssuesByLabel(label))).outcome).toBe(
      "rejected",
    );
  });
});