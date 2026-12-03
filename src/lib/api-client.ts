// Calls the app's API routes from client components. Every route answers
// errors with { "error": "..." }; the helper returns that message together
// with the HTTP status, so each screen can react to the status it expects.

export type ApiResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; error: string };

type Options = {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  // Sent as JSON when present.
  body?: unknown;
};

// Status 0 means that the request never got an answer.
export const NETWORK_ERROR = "Network error";

// On sign-in, 401 means a wrong email or password and is shown on the form.
const SIGN_IN_PATH = "/api/auth/sign-in";

export async function apiFetch<T = unknown>(
  path: string,
  options: Options = {},
): Promise<ApiResult<T>> {
  const init: RequestInit = { method: options.method ?? "GET" };
  if (options.body !== undefined) {
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(options.body);
  }

  let response: Response;
  try {
    response = await fetch(path, init);
  } catch {
    return { ok: false, status: 0, error: NETWORK_ERROR };
  }

  // Some responses have no JSON body, for example a 502 from a proxy.
  const body: unknown = await response.json().catch(() => null);

  if (response.ok) {
    return { ok: true, status: response.status, data: body as T };
  }

  if (response.status === 401 && path !== SIGN_IN_PATH && typeof window !== "undefined") {
    window.location.assign("/login");
  }

  return {
    ok: false,
    status: response.status,
    error: hasErrorMessage(body) ? body.error : `Request failed with status ${response.status}`,
  };
}

function hasErrorMessage(body: unknown): body is { error: string } {
  return (
    typeof body === "object" &&
    body !== null &&
    "error" in body &&
    typeof body.error === "string"
  );
}

// A route that the backend has not built yet answers 404 or 405 from Next.js
// itself, without the JSON message every API route sends. Screens whose API
// is still missing (#64, the Jira endpoints) use it to say so.
export function isMissingRoute(result: ApiResult<unknown>) {
  return (
    !result.ok &&
    (result.status === 404 || result.status === 405) &&
    result.error.startsWith("Request failed")
  );
}
