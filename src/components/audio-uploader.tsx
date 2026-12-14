"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { formatDateTime } from "@/lib/analysis";
import { TranscribeButton } from "@/components/transcribe-button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  MAX_FILE_BYTES,
  MAX_FILE_NAME_LENGTH,
  uploadMeetingFile,
  type UploadStep,
} from "@/lib/meeting-files";
import { cn } from "@/lib/utils";

// The transcription route accepts audio files of at most 25 MB.
const MAX_TRANSCRIPTION_BYTES = 25_000_000;

const STEPS: { step: UploadStep; label: string }[] = [
  { step: "register", label: "Регистриране" },
  { step: "upload", label: "Качване" },
  { step: "confirm", label: "Потвърждаване" },
];

type Status =
  | { kind: "idle" }
  | { kind: "running"; step: UploadStep }
  | { kind: "failed"; step: UploadStep; message: string }
  | { kind: "uploaded"; fileId: string };

export type UploadedAudioFile = {
  file_id: string;
  original_name: string;
  format: "mp3" | "wav";
  size_bytes: number;
  uploaded_at: string;
};

type Props = {
  meetingId: string;
  latestVersionId: string | null;
  uploadedAudio: UploadedAudioFile[] | null;
};

// Uploads a new recording and offers transcription immediately.
export function AudioUploader({
  meetingId,
  latestVersionId,
  uploadedAudio,
}: Props) {
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState("");
  const [status, setStatus] = useState<Status>({ kind: "idle" });

  const isRunning = status.kind === "running";
  const isTooLargeToTranscribe = file !== null && file.size > MAX_TRANSCRIPTION_BYTES;

  function handleFileChange(selected: File | null) {
    setStatus({ kind: "idle" });
    setFile(null);
    setFileError("");
    if (selected === null) return;

    const format = audioFormat(selected.name);
    if (format === null) {
      setFileError("Този файл не се поддържа. Поддържани формати: MP3 и WAV.");
      return;
    }
    if (selected.size === 0) {
      setFileError("Файлът е празен.");
      return;
    }
    if (selected.size > MAX_FILE_BYTES) {
      setFileError("Файлът е над 50 MiB и не може да се качи.");
      return;
    }
    if (selected.name.length > MAX_FILE_NAME_LENGTH) {
      setFileError("Името на файла е твърде дълго: най-много 255 знака.");
      return;
    }
    setFile(selected);
  }

  async function handleUpload() {
    if (file === null) return;
    const format = audioFormat(file.name);
    if (format === null) return;

    const result = await uploadMeetingFile(meetingId, file, format, (step) =>
      setStatus({ kind: "running", step }),
    );
    setStatus(
      result.ok
        ? { kind: "uploaded", fileId: result.fileId }
        : { kind: "failed", step: result.step, message: result.message },
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="audio-file">Аудиозапис (MP3 или WAV, до 50 MiB)</Label>
        <Input
          id="audio-file"
          type="file"
          accept=".mp3,.wav,audio/mpeg,audio/wav"
          disabled={isRunning}
          onChange={(event) => handleFileChange(event.target.files?.[0] ?? null)}
        />
        <p className="text-sm text-muted-foreground">
          За транскрипция записът трябва да е до 25 MB.
        </p>
      </div>

      {fileError !== "" && (
        <Alert variant="destructive">
          <AlertDescription>{fileError}</AlertDescription>
        </Alert>
      )}
      {isTooLargeToTranscribe && (
        <Alert>
          <AlertDescription>
            Файлът е над 25 MB. Ще се запази към срещата, но за да се транскрибира,
            трябва да е 25 MB или по-малък.
          </AlertDescription>
        </Alert>
      )}

      {file !== null && status.kind !== "uploaded" && (
        <Button className="self-start" onClick={handleUpload} disabled={isRunning}>
          {isRunning ? "Качване..." : status.kind === "failed" ? "Качи отново" : "Качи записа"}
        </Button>
      )}

      {status.kind !== "idle" && (
        <ol className="flex flex-wrap gap-2 text-sm" aria-label="Стъпки на качването">
          {STEPS.map(({ step, label }, index) => {
            const state = stepState(status, step);
            return (
              <li
                key={step}
                className={cn(
                  "rounded-md border px-2.5 py-1",
                  state === "done" && "border-emerald-300 bg-emerald-50 text-emerald-900",
                  state === "running" && "border-foreground/30 bg-muted",
                  state === "failed" && "border-destructive/40 bg-destructive/5 text-destructive",
                  state === "waiting" && "text-muted-foreground",
                )}
              >
                {index + 1}. {label}
                {state === "done" && " ✓"}
                {state === "running" && "..."}
                {state === "failed" && " ✗"}
              </li>
            );
          })}
        </ol>
      )}

      {status.kind === "failed" && (
        <Alert variant="destructive">
          <AlertDescription>{status.message}</AlertDescription>
        </Alert>
      )}

      {status.kind === "uploaded" &&
        (isTooLargeToTranscribe ? (
          <p className="text-sm text-muted-foreground">
            Записът е качен, но е над 25 MB и не може да се транскрибира.
          </p>
        ) : (
          <TranscribeButton
            meetingId={meetingId}
            fileId={status.fileId}
            latestVersionId={latestVersionId}
          />
        ))}

      <UploadedAudioList
        meetingId={meetingId}
        latestVersionId={latestVersionId}
        uploadedAudio={uploadedAudio}
      />
    </div>
  );
}

function audioFormat(name: string): "mp3" | "wav" | null {
  const lowerName = name.toLowerCase();
  if (lowerName.endsWith(".mp3")) return "mp3";
  if (lowerName.endsWith(".wav")) return "wav";
  return null;
}

function stepState(status: Status, step: UploadStep) {
  const order: UploadStep[] = ["register", "upload", "confirm"];
  if (status.kind === "uploaded") return "done";
  if (status.kind === "idle") return "waiting";
  const current = order.indexOf(status.step);
  const index = order.indexOf(step);
  if (index < current) return "done";
  if (index > current) return "waiting";
  return status.kind === "running" ? "running" : "failed";
}

function UploadedAudioList({
  meetingId,
  latestVersionId,
  uploadedAudio: files,
}: Props) {
  const router = useRouter();
  const selectId = useId();
  const [selectedId, setSelectedId] = useState("");
  const [isRefreshing, startTransition] = useTransition();

  const selected = files?.find((file) => file.file_id === selectedId) ?? null;

  return (
    <section className="flex flex-col gap-3 border-t pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">Качени записи</h3>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={isRefreshing}
          onClick={() => startTransition(() => router.refresh())}
        >
          {isRefreshing ? "Обновяване..." : "Обнови списъка"}
        </Button>
      </div>

      {files === null ? (
        <Alert variant="destructive">
          <AlertDescription>
            Качените записи не можаха да се заредят. Опитай да обновиш списъка.
          </AlertDescription>
        </Alert>
      ) : files.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Още няма потвърдени аудиозаписи към тази среща.
        </p>
      ) : (
        <>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={selectId}>Избери качен запис</Label>
            <select
              id={selectId}
              value={selected?.file_id ?? ""}
              onChange={(event) => setSelectedId(event.target.value)}
              disabled={isRefreshing}
              className="h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 text-sm"
            >
              <option value="">Избери запис...</option>
              {files.map((file) => (
                <option key={file.file_id} value={file.file_id}>
                  {file.original_name} · {(file.size_bytes / 1_000_000).toFixed(2)} MB
                  {" · "}
                  {formatDateTime(file.uploaded_at)}
                </option>
              ))}
            </select>
          </div>

          {selected !== null &&
            (selected.size_bytes > MAX_TRANSCRIPTION_BYTES ? (
              <p className="text-sm text-muted-foreground">
                Записът е над 25 MB и не може да се транскрибира.
              </p>
            ) : (
              <TranscribeButton
                key={selected.file_id}
                meetingId={meetingId}
                fileId={selected.file_id}
                latestVersionId={latestVersionId}
              />
            ))}
        </>
      )}
    </section>
  );
}
