"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  loadJiraSettings,
  saveJiraSettings,
  testJiraConnection,
  type JiraConnectionTest,
  type JiraSettings as Settings,
} from "@/lib/jira";

type Props = {
  projectId: string;
  isOwner: boolean;
};

type Loaded =
  | { state: "loading" }
  | { state: "not-available"; message: string }
  | { state: "error"; message: string }
  | { state: "ready"; settings: Settings };

// The Jira settings of a project (#75). Only an owner sees and edits them; a
// member only sees whether Jira is configured (FR-01). A saved API token is
// never shown again: the field only replaces it.
export function JiraSettings({ projectId, isOwner }: Props) {
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  const [siteUrl, setSiteUrl] = useState("");
  const [projectKey, setProjectKey] = useState("");
  const [email, setEmail] = useState("");
  const [apiToken, setApiToken] = useState("");
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [test, setTest] = useState<JiraConnectionTest | null>(null);

  useEffect(() => {
    let active = true;
    loadJiraSettings(projectId).then((result) => {
      if (!active) {
        return;
      }
      if (!result.ok) {
        setLoaded(
          result.notAvailable
            ? { state: "not-available", message: result.message }
            : { state: "error", message: result.message },
        );
        return;
      }
      setLoaded({ state: "ready", settings: result.data });
      setSiteUrl(result.data.siteUrl ?? "");
      setProjectKey(result.data.projectKey ?? "");
      setEmail(result.data.email ?? "");
    });
    return () => {
      active = false;
    };
  }, [projectId]);

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setNotice("");
    setTest(null);
    setIsBusy(true);
    const result = await saveJiraSettings(projectId, {
      siteUrl: siteUrl.trim(),
      projectKey: projectKey.trim(),
      email: email.trim(),
      // An empty field keeps the saved token.
      apiToken: apiToken === "" ? undefined : apiToken,
    });
    setIsBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setApiToken("");
    setLoaded({ state: "ready", settings: result.data });
    setNotice("Настройките са запазени.");
  }

  async function handleTest() {
    setError("");
    setNotice("");
    setTest(null);
    setIsBusy(true);
    const result = await testJiraConnection(projectId);
    setIsBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setTest(result.data);
  }

  if (loaded.state === "loading") {
    return <p className="text-sm text-muted-foreground">Зареждане...</p>;
  }
  if (loaded.state === "not-available") {
    return (
      <p className="rounded-xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
        {loaded.message} Когато сървърната част е готова, тук собственикът ще въвежда адреса на
        Jira, ключа на проекта, имейла и API токена.
      </p>
    );
  }
  if (loaded.state === "error") {
    return (
      <Alert variant="destructive">
        <AlertDescription>{loaded.message}</AlertDescription>
      </Alert>
    );
  }

  const { settings } = loaded;

  if (!isOwner) {
    return (
      <p className="text-sm text-muted-foreground">
        {settings.configured
          ? "Jira е настроена за този проект."
          : "Jira още не е настроена. Само собственикът на проекта може да я настрои."}
      </p>
    );
  }

  return (
    <form onSubmit={handleSave} className="flex flex-col gap-3 rounded-xl border p-4">
      <p className="text-sm text-muted-foreground">
        {settings.configured ? "Jira е настроена." : "Jira още не е настроена."} Само собствениците
        виждат и променят тези настройки.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="jira-site">Адрес на Jira</Label>
          <Input
            id="jira-site"
            type="url"
            placeholder="https://example.atlassian.net"
            value={siteUrl}
            onChange={(event) => setSiteUrl(event.target.value)}
            disabled={isBusy}
            required
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="jira-project-key">Ключ на проекта в Jira</Label>
          <Input
            id="jira-project-key"
            placeholder="Например: M2B"
            value={projectKey}
            onChange={(event) => setProjectKey(event.target.value)}
            disabled={isBusy}
            required
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="jira-email">Имейл на акаунта в Jira</Label>
          <Input
            id="jira-email"
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            disabled={isBusy}
            required
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="jira-token">API токен</Label>
          <Input
            id="jira-token"
            type="password"
            autoComplete="new-password"
            placeholder={
              settings.hasToken ? "Има запазен токен. Попълни само за смяна." : "Токен от Atlassian"
            }
            value={apiToken}
            onChange={(event) => setApiToken(event.target.value)}
            disabled={isBusy}
            required={!settings.hasToken}
          />
        </div>
      </div>

      {notice !== "" && (
        <p role="status" className="text-sm text-muted-foreground">
          {notice}
        </p>
      )}
      {error !== "" && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {test !== null && (
        <ul className="flex flex-col gap-1 text-sm">
          <li>
            {test.canBrowseProject ? "✓" : "✗"} Meet2Build вижда проекта в Jira
          </li>
          <li>
            {test.canCreateIssues ? "✓" : "✗"} Meet2Build може да създава задачи в него
          </li>
          {test.message && <li className="text-muted-foreground">{test.message}</li>}
        </ul>
      )}

      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={isBusy}>
          {isBusy ? "Запазване..." : "Запази"}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={handleTest}
          disabled={isBusy || !settings.configured}
        >
          Провери връзката
        </Button>
      </div>
    </form>
  );
}
