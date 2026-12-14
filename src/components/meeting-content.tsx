"use client";

import { useState } from "react";
import {
  AudioUploader,
  type UploadedAudioFile,
} from "@/components/audio-uploader";
import { MeetingTextInput, TxtFileInput } from "@/components/meeting-text-input";
import { Button } from "@/components/ui/button";

const TABS = [
  { id: "text", label: "Текст" },
  { id: "txt", label: "TXT файл" },
  { id: "audio", label: "Аудиозапис" },
] as const;

type Tab = (typeof TABS)[number]["id"];

type Props = {
  meetingId: string;
  latestVersionId: string | null;
  uploadedAudio: UploadedAudioFile[] | null;
};

// The three ways to add the content of a meeting (FR-02): typed text and a
// TXT file are saved directly, and only audio needs transcription (#68).
// Hidden tabs stay mounted, so switching does not lose an upload in progress.
export function MeetingContent({
  meetingId,
  latestVersionId,
  uploadedAudio,
}: Props) {
  const [tab, setTab] = useState<Tab>("text");

  return (
    <div className="flex flex-col gap-4">
      <div role="tablist" aria-label="Начин за добавяне" className="flex flex-wrap gap-2">
        {TABS.map((item) => (
          <Button
            key={item.id}
            role="tab"
            id={`content-tab-${item.id}`}
            aria-selected={tab === item.id}
            aria-controls={`content-panel-${item.id}`}
            variant={tab === item.id ? "default" : "outline"}
            size="sm"
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </Button>
        ))}
      </div>

      <div
        role="tabpanel"
        id="content-panel-text"
        aria-labelledby="content-tab-text"
        hidden={tab !== "text"}
      >
        <MeetingTextInput meetingId={meetingId} latestVersionId={latestVersionId} />
      </div>
      <div
        role="tabpanel"
        id="content-panel-txt"
        aria-labelledby="content-tab-txt"
        hidden={tab !== "txt"}
      >
        <TxtFileInput meetingId={meetingId} latestVersionId={latestVersionId} />
      </div>
      <div
        role="tabpanel"
        id="content-panel-audio"
        aria-labelledby="content-tab-audio"
        hidden={tab !== "audio"}
      >
        <AudioUploader
          meetingId={meetingId}
          latestVersionId={latestVersionId}
          uploadedAudio={uploadedAudio}
        />
      </div>
    </div>
  );
}
