// Failed audio transcriptions (FR-08). The API route records one of these
// codes; the database accepts only them (failed_transcriptions.failure_code),
// and the processing history shows the Bulgarian text.

export const TRANSCRIPTION_MODEL = "whisper-large-v3";

export type TranscriptionFailureCode =
  | "not_configured"
  | "download_failed"
  | "provider_error"
  | "timeout"
  | "invalid_result"
  | "diarization_error"
  | "diarization_timeout"
  | "diarization_invalid_result"
  | "save_conflict"
  | "save_failed"
  | "unexpected_error";

export const transcriptionFailureMessages: Record<TranscriptionFailureCode, string> = {
  not_configured: "транскрипцията не е настроена на сървъра",
  download_failed: "записът не можа да се изтегли от хранилището",
  provider_error: "услугата за транскрипция не успя да обработи записа",
  timeout: "транскрипцията отне твърде дълго",
  invalid_result: "услугата за транскрипция върна неразбираем резултат",
  diarization_error: "разпознаването на говорителите не успя",
  diarization_timeout: "разпознаването на говорителите отне твърде дълго",
  diarization_invalid_result: "разпознаването на говорителите върна неразбираем резултат",
  save_conflict: "междувременно е записана друга версия на текста",
  save_failed: "текстът не можа да се запише",
  unexpected_error: "възникна неочаквана грешка",
};
