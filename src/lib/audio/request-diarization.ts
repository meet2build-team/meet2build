import { setTimeout as wait } from "node:timers/promises";
import { retryDelayMs } from "@/lib/groq";

type DiarizationConfig = {
  endpoint: string;
  token: string;
};

export function getDiarizationConfig(): DiarizationConfig | null {
  const baseUrl = process.env.DIARIZATION_URL?.trim();
  const token = process.env.DIARIZATION_API_TOKEN?.trim();

  if (!baseUrl || !token || token.length < 32) {
    return null;
  }

  try {
    const endpoint = new URL("/diarize", baseUrl);

    if (
      (endpoint.protocol !== "http:" && endpoint.protocol !== "https:") ||
      endpoint.username ||
      endpoint.password
    ) {
      return null;
    }

    return { endpoint: endpoint.href, token };
  } catch {
    return null;
  }
}

// FR-08: a temporary failure is tried again up to two times, waiting like
// the Groq client (Retry-After when given). Diarization only reads the
// audio, so sending it again is safe. Credentials, input errors and 504
// (the service ran out of the time it was given) are final.
const retryableStatuses = new Set([429, 500, 502, 503]);
const maxAttempts = 3;

export async function requestDiarization(
  audio: Blob,
  config: DiarizationConfig,
  signal: AbortSignal,
  deadline: number,
): Promise<Response | null> {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    signal.throwIfAborted();

    const timeoutMs = Math.min(
      170_000,
      Math.floor(deadline - Date.now()),
    );

    if (timeoutMs <= 0) return null;

    const requestSignal = AbortSignal.any([
      signal,
      AbortSignal.timeout(timeoutMs),
    ]);

    let response: Response | null;
    try {
      response = await fetch(config.endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.token}`,
          "Content-Type": audio.type,
          "X-Timeout-Ms": String(timeoutMs),
        },
        body: audio,
        cache: "no-store",
        redirect: "error",
        signal: requestSignal,
      });
    } catch {
      signal.throwIfAborted();
      // The time limit ran out, which is the overall deadline: no retry.
      if (requestSignal.aborted) return null;
      // The service could not be reached.
      response = null;
    }

    const lastAttempt = attempt === maxAttempts - 1;
    if (response && (!retryableStatuses.has(response.status) || lastAttempt)) {
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
      }
      return response;
    }
    if (!response && lastAttempt) return null;

    const delayMs = retryDelayMs(response ?? new Response(null), attempt);
    if (delayMs >= deadline - Date.now()) {
      await response?.body?.cancel().catch(() => undefined);
      return response;
    }

    await response?.body?.cancel().catch(() => undefined);
    await wait(delayMs, undefined, { signal });
  }

  return null;
}
