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

export async function requestDiarization(
  audio: Blob,
  config: DiarizationConfig,
  signal: AbortSignal,
  deadline: number,
): Promise<Response | null> {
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

  try {
    const response = await fetch(config.endpoint, {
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

    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
    }

    return response;
  } catch {
    signal.throwIfAborted();
    return null;
  }
}
