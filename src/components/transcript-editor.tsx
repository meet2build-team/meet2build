"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { apiFetch } from "@/lib/api-client";
import { translateApiError } from "@/lib/error-messages";
import { cn } from "@/lib/utils";

export type TranscriptSegment = {
  text: string;
  start_ms: number | null;
  end_ms: number | null;
  speaker_id: string | null;
};

type Props = {
  meetingId: string;
  versionNumber: number;
  isLatest: boolean;
  latestVersionId: string;
  fullText: string;
  segments: TranscriptSegment[];
};

// Same limit as POST /api/meetings/[meetingId]/transcripts.
const MAX_TRANSCRIPT_LENGTH = 500_000;

// Diarization names the speakers SPEAKER_00, SPEAKER_01 and so on.
const DIARIZATION_LABEL = /^SPEAKER_\d+$/i;

const SPEAKER_COLORS = [
  "bg-sky-100 text-sky-900",
  "bg-amber-100 text-amber-900",
  "bg-emerald-100 text-emerald-900",
  "bg-rose-100 text-rose-900",
  "bg-violet-100 text-violet-900",
  "bg-lime-100 text-lime-900",
];

// Shows a transcript version and saves edits as a new version (#30).
// Only the latest version is edited: a save must name the latest version
// in expected_version_id, otherwise the API answers 409.
export function TranscriptEditor({
  meetingId,
  versionNumber,
  isLatest,
  latestVersionId,
  fullText,
  segments,
}: Props) {
  const router = useRouter();
  const hasSegments = segments.length > 0;
  const speakerIds = uniqueSpeakers(segments);

  const [texts, setTexts] = useState(() => segments.map((segment) => segment.text));
  const [plainText, setPlainText] = useState(fullText);
  const [names, setNames] = useState<Record<string, string>>(() =>
    Object.fromEntries(speakerIds.map((id) => [id, initialName(id)])),
  );
  const [error, setError] = useState("");
  const [hasConflict, setHasConflict] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  const isDirty = hasSegments
    ? texts.some((text, index) => text !== segments[index].text) ||
      speakerIds.some((id) => names[id].trim() !== initialName(id))
    : plainText !== fullText;

  // The name typed for the speaker, or "Говорител N" for a diarization label.
  function speakerLabel(id: string) {
    const name = names[id]?.trim();
    if (name) return name;
    return defaultLabel(id, speakerIds.indexOf(id));
  }

  async function handleSave() {
    let newSegments: TranscriptSegment[] = [];
    let newFullText = plainText;

    if (hasSegments) {
      // A segment whose text was cleared is removed: the database rejects
      // empty segments, and the segments joined together must equal full_text.
      newSegments = segments
        .map((segment, index) => ({
          text: texts[index],
          start_ms: segment.start_ms,
          end_ms: segment.end_ms,
          speaker_id:
            segment.speaker_id === null
              ? null
              : names[segment.speaker_id].trim() || segment.speaker_id,
        }))
        .filter((segment) => segment.text !== "");
      newFullText = newSegments.map((segment) => segment.text).join("");
    }

    if (newFullText.trim() === "") {
      setError("Транскрипцията не може да е празна.");
      return;
    }
    if (newFullText.length > MAX_TRANSCRIPT_LENGTH) {
      setError("Текстът е твърде дълъг: най-много 500 000 знака.");
      return;
    }

    setError("");
    setHasConflict(false);
    setIsSaving(true);
    const result = await apiFetch(`/api/meetings/${meetingId}/transcripts`, {
      method: "POST",
      body: {
        full_text: newFullText,
        segments: newSegments,
        expected_version_id: latestVersionId,
      },
    });
    setIsSaving(false);

    if (!result.ok) {
      if (result.status === 409) {
        setHasConflict(true);
      } else {
        setError(translateApiError(result.error));
      }
      return;
    }

    // Opens the new latest version.
    router.push(`/meetings/${meetingId}`);
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-4">
      {!isLatest && (
        <Alert>
          <AlertDescription>
            Това е версия {versionNumber}. Редактира се само последната версия.
          </AlertDescription>
        </Alert>
      )}

      {isLatest && speakerIds.length > 0 && (
        <fieldset className="flex flex-col gap-3 rounded-xl border p-4">
          <legend className="px-1 text-sm font-medium">Говорители</legend>
          <p className="text-sm text-muted-foreground">
            Напиши кой е всеки говорител. Имената се записват в новата версия.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {speakerIds.map((id, index) => (
              <div key={id} className="flex flex-col gap-1.5">
                <Label htmlFor={`speaker-${index}`}>
                  <span className={cn("rounded-md px-2 py-0.5", speakerColor(index))}>
                    {defaultLabel(id, index)}
                  </span>
                </Label>
                <Input
                  id={`speaker-${index}`}
                  value={names[id]}
                  onChange={(event) => setNames({ ...names, [id]: event.target.value })}
                  maxLength={100}
                  placeholder="Например: Иван"
                />
              </div>
            ))}
          </div>
        </fieldset>
      )}

      {hasSegments ? (
        <ol className="flex flex-col gap-3">
          {segments.map((segment, index) => (
            <li key={index} className="flex flex-col gap-1.5 rounded-xl border p-3">
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                {segment.speaker_id !== null && (
                  <span
                    className={cn(
                      "rounded-md px-2 py-0.5 font-medium",
                      speakerColor(speakerIds.indexOf(segment.speaker_id)),
                    )}
                  >
                    {speakerLabel(segment.speaker_id)}
                  </span>
                )}
                {segment.start_ms !== null && (
                  <span>
                    {formatTime(segment.start_ms)}
                    {segment.end_ms !== null && ` – ${formatTime(segment.end_ms)}`}
                  </span>
                )}
              </div>
              {isLatest ? (
                <Textarea
                  aria-label={`Откъс ${index + 1}`}
                  value={texts[index]}
                  onChange={(event) =>
                    setTexts(texts.map((text, i) => (i === index ? event.target.value : text)))
                  }
                  className="min-h-10"
                />
              ) : (
                <p className="text-sm whitespace-pre-wrap">{segment.text}</p>
              )}
            </li>
          ))}
        </ol>
      ) : isLatest ? (
        <Textarea
          aria-label="Текст на срещата"
          value={plainText}
          onChange={(event) => setPlainText(event.target.value)}
          className="min-h-64"
        />
      ) : (
        <p className="rounded-xl border p-4 text-sm whitespace-pre-wrap">{fullText}</p>
      )}

      {error !== "" && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {hasConflict && (
        <div className="flex flex-col gap-2">
          <Alert variant="destructive">
            <AlertDescription>
              Някой друг е записал по-нова версия, затова промените ти не са записани.
              Копирай текста си, ако ти трябва, и зареди новата версия.
            </AlertDescription>
          </Alert>
          <Button variant="outline" className="self-start" onClick={() => router.refresh()}>
            Зареди новата версия
          </Button>
        </div>
      )}

      {isLatest && (
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={handleSave} disabled={!isDirty || isSaving}>
            {isSaving ? "Записване..." : "Запази като нова версия"}
          </Button>
          {isDirty && (
            <span className="text-sm text-muted-foreground">Има незапазени промени.</span>
          )}
        </div>
      )}
    </div>
  );
}

// The speakers in the order they first speak.
function uniqueSpeakers(segments: TranscriptSegment[]) {
  const ids: string[] = [];
  for (const segment of segments) {
    if (segment.speaker_id !== null && !ids.includes(segment.speaker_id)) {
      ids.push(segment.speaker_id);
    }
  }
  return ids;
}

// A diarization label starts without a name; a name saved earlier is kept.
function initialName(id: string) {
  return DIARIZATION_LABEL.test(id) ? "" : id;
}

function defaultLabel(id: string, index: number) {
  return DIARIZATION_LABEL.test(id) ? `Говорител ${index + 1}` : id;
}

function speakerColor(index: number) {
  return SPEAKER_COLORS[index % SPEAKER_COLORS.length];
}

// 65_000 → "01:05", 3_725_000 → "1:02:05".
function formatTime(ms: number) {
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}
