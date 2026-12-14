type TimedSegment = {
  start_ms: number;
  end_ms: number;
};

type SpeakerTurn = TimedSegment & {
  speaker_id: string;
};

function readSpeakerTurns(value: unknown): SpeakerTurn[] {
  if (typeof value !== "object" || value === null) {
    throw new Error("Invalid diarization result");
  }

  const result = value as {
    mode?: unknown;
    segments?: unknown;
  };

  if (result.mode !== "exclusive" || !Array.isArray(result.segments)) {
    throw new Error("Expected exclusive diarization segments");
  }

  const turns: SpeakerTurn[] = [];
  let previousEnd = 0;

  for (const value of result.segments) {
    if (typeof value !== "object" || value === null) {
      throw new Error("Invalid diarization segment");
    }

    const { start_ms, end_ms, speaker_id } = value;

    if (
      typeof start_ms !== "number" ||
      typeof end_ms !== "number" ||
      !Number.isSafeInteger(start_ms) ||
      !Number.isSafeInteger(end_ms) ||
      start_ms < previousEnd ||
      end_ms <= start_ms ||
      typeof speaker_id !== "string" ||
      speaker_id.trim() === ""
    ) {
      throw new Error("Invalid or overlapping diarization segments");
    }

    turns.push({ start_ms, end_ms, speaker_id });
    previousEnd = end_ms;
  }

  return turns;
}

export function assignSpeakers<T extends TimedSegment>(
  segments: readonly T[],
  diarization: unknown,
): Array<T & { speaker_id: string | null }> {
  const turns = readSpeakerTurns(diarization);

  return segments.map((segment) => {
    const { start_ms, end_ms } = segment;

    if (
      !Number.isSafeInteger(start_ms) ||
      !Number.isSafeInteger(end_ms) ||
      start_ms < 0 ||
      end_ms < start_ms
    ) {
      throw new Error("Invalid transcript segment timestamps");
    }

    const duration = end_ms - start_ms;
    const coverage = new Map<string, number>();

    if (duration > 0) {
      for (const turn of turns) {
        if (turn.end_ms <= start_ms) continue;
        if (turn.start_ms >= end_ms) break;

        const overlap =
          Math.min(end_ms, turn.end_ms) -
          Math.max(start_ms, turn.start_ms);

        coverage.set(
          turn.speaker_id,
          (coverage.get(turn.speaker_id) ?? 0) + overlap,
        );
      }
    }

    let speakerId: string | null = null;

    for (const [speaker, coveredMs] of coverage) {
      if (coveredMs >= duration * 0.8) {
        speakerId = speaker;
        break;
      }
    }

    return { ...segment, speaker_id: speakerId };
  });
}
