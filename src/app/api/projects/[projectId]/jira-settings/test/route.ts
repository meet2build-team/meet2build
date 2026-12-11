import { requireProjectRole } from "@/lib/api/auth";
import { loadJiraConnection, testJiraConnection } from "@/lib/api/jira-connection";
import { jsonResponse } from "@/lib/api/response";

type Context = { params: Promise<{ projectId: string }> };

// Checks the saved Jira settings (#75): can the account see the project and
// create issues in it? Owners only, like the rest of the settings.
// Answers { canBrowseProject, canCreateIssues, message? }; 422 when Jira is
// not configured or the saved token cannot be read; 502 when Jira cannot be
// reached.
export async function POST(_request: Request, { params }: Context) {
  const { projectId } = await params;

  const access = await requireProjectRole(projectId, "owner");
  if (access instanceof Response) return access;

  const connection = await loadJiraConnection(access.supabase, projectId);
  if (connection instanceof Response) return connection;

  const result = await testJiraConnection(connection);
  if (result instanceof Response) return result;

  return jsonResponse(result);
}