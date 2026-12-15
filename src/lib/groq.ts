import { setTimeout as wait } from "node:timers/promises";

const baseUrl = "https://api.groq.com/openai/v1";
const retryableStatuses = new Set([429, 500, 502, 503]);
const maxAttempts = 3;

// Also used by the diarization client, so both wait the same way.
export function retryDelayMs(response: Response, attempt: number): number {
  const fallback = (attempt + 1) * 1_000;
  const retryAfter = response.headers.get("retry-after")?.trim();

  if (!retryAfter) return fallback;

  const requestedDelay = /^\d+$/.test(retryAfter)
    ? Number(retryAfter) * 1_000
    : Date.parse(retryAfter) - Date.now();

  return Number.isNaN(requestedDelay)
    ? fallback
    : Math.max(fallback, requestedDelay);
}
export async function requestGroq(
  path: string,
  body: FormData | object,
  apiKey: string,
  signal: AbortSignal,
  deadline: number,
): Promise<Response | null> {
  const headers: Record<string, string> = { Authorization: `Bearer ${apiKey}` };
  const isForm = body instanceof FormData;
  if (!isForm) headers["Content-Type"] = "application/json";

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    signal.throwIfAborted();

    if (Date.now() >= deadline) return null;

    let response: Response;

    try {
      response = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers,
        body: isForm ? body : JSON.stringify(body),
        cache: "no-store",
        redirect: "error",
        signal,
      });
    } catch {
      signal.throwIfAborted();
      return null;
    }

    signal.throwIfAborted();

    if (
      !retryableStatuses.has(response.status) ||
      attempt === maxAttempts - 1
    ) {
      return response;
    }

    const delayMs = retryDelayMs(response, attempt);

    if (delayMs >= deadline - Date.now()) {
      return response;
    }

    await response.body?.cancel().catch(() => undefined);
    await wait(delayMs, undefined, { signal });
  }

  return null;
}
