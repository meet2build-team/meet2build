import { requireProjectRole } from "@/lib/api/auth";
import { parseJiraSettingsInput } from "@/lib/api/jira-settings";
import { encryptJiraToken, readJiraTokenKey } from "@/lib/api/jira-token";
import { readJsonObject } from "@/lib/api/request";
import { errorResponse, internalError, jsonResponse } from "@/lib/api/response";

type Context = { params: Promise<{ projectId: string }> };

// Jira settings of a project (#75, FR-01). The API token is never returned.
//
// GET: { configured } for a member; an owner also gets siteUrl, projectKey,
// email and hasToken.
export async function GET(_request: Request, { params }: Context) {
  const { projectId } = await params;

  const access = await requireProjectRole(projectId, "member");
  if (access instanceof Response) return access;

  const { data, error } = await access.supabase.rpc("get_jira_settings", {
    p_project_id: projectId,
  });

  // PT404: the user stopped being a member after the role check.
  if (error?.code === "PT404") return errorResponse(404, "Project not found");
  if (error) return internalError("Failed to load Jira settings", error);

  return jsonResponse(data);
}

// PUT: owners save { siteUrl, projectKey, email, apiToken? }. Without
// apiToken the saved token is kept; the first save needs one. The token is
// encrypted here, so the database never sees it in plain text. Saving does
// not call Jira; the owner checks the connection with POST .../test.
export async function PUT(request: Request, { params }: Context) {
  const { projectId } = await params;

  const access = await requireProjectRole(projectId, "owner");
  if (access instanceof Response) return access;

  const body = await readJsonObject(request);
  if (body instanceof Response) return body;

  const input = parseJiraSettingsInput(body);
  if (!input.ok) return errorResponse(400, input.error);

  let encryptedToken: string | null = null;
  if (input.value.apiToken !== undefined) {
    try {
      encryptedToken = encryptJiraToken(input.value.apiToken, projectId, readJiraTokenKey());
    } catch (cause) {
      return internalError("Jira token encryption key is not configured", cause);
    }
  }

  const { data, error } = await access.supabase.rpc("save_jira_settings", {
    p_project_id: projectId,
    p_site_url: input.value.siteUrl,
    p_project_key: input.value.projectKey,
    p_email: input.value.email,
    p_api_token_encrypted: encryptedToken,
  });

  if (error) {
    switch (error.code) {
      // No token on the first save, or values the database rejected.
      case "22023":
        return errorResponse(
          400,
          error.message === "API token is required"
            ? "API token is required"
            : "Invalid Jira settings",
        );
      // The caller's role changed after the check above.
      case "PT403":
        return errorResponse(403, "Project owner role required");
      case "PT404":
        return errorResponse(404, "Project not found");
    }
    return internalError("Failed to save Jira settings", error);
  }

  return jsonResponse(data);
}