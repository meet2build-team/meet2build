import { requestGroq } from "@/lib/groq";

export async function requestGroqTranscription(
  form: FormData,
  apiKey: string,
  signal: AbortSignal,
  deadline: number,
): Promise<Response | null> {
  return requestGroq("/audio/transcriptions", form, apiKey, signal, deadline);
}
