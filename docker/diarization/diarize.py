import argparse
from contextlib import redirect_stdout
import json
import math
import os
from pathlib import Path
import sys
from time import perf_counter

os.environ["HF_HUB_OFFLINE"] = "1"

MODEL_ID = "pyannote/speaker-diarization-community-1"
MODEL_REVISION = "3533c8cf8e369892e6b79ff1bf80f7b0286a54ee"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("audio", type=Path)
    args = parser.parse_args()

    if not args.audio.is_file():
        parser.error(f"Audio file not found: {args.audio}")

    hf_home = Path(os.environ.get("HF_HOME", "/models/huggingface"))
    model_path = (
        hf_home
        / "hub"
        / "models--pyannote--speaker-diarization-community-1"
        / "snapshots"
        / MODEL_REVISION
    )

    if not (model_path / "config.yaml").is_file():
        parser.error(f"Model revision is not available locally: {MODEL_REVISION}")

    started = perf_counter()

    with redirect_stdout(sys.stderr):
        import torch
        from pyannote.audio import Audio, Pipeline
        from pyannote.audio.pipelines.utils.hook import ProgressHook

        print("Decoding audio...", flush=True)
        waveform, sample_rate = Audio(sample_rate=16000)(str(args.audio))
        if waveform.shape[0] > 1:
            waveform = waveform.mean(dim=0, keepdim=True)

        print("Loading community-1 on CPU...", flush=True)
        pipeline = Pipeline.from_pretrained(str(model_path))
        pipeline.to(torch.device("cpu"))

        print("Starting diarization...", flush=True)
        inference_started = perf_counter()

        with ProgressHook() as hook:
            output = pipeline(
                {"waveform": waveform, "sample_rate": sample_rate},
                hook=hook,
            )

        inference_ms = round((perf_counter() - inference_started) * 1000)

    segments = []

    for turn, _, speaker in output.exclusive_speaker_diarization.itertracks(
        yield_label=True
    ):
        if (
            not math.isfinite(turn.start)
            or not math.isfinite(turn.end)
            or turn.start < 0
            or turn.end <= turn.start
        ):
            raise ValueError("Diarization returned an invalid time range")

        start_ms = round(turn.start * 1000)
        end_ms = round(turn.end * 1000)

        if end_ms <= start_ms:
            raise ValueError("Diarization interval is shorter than one millisecond")

        if not isinstance(speaker, str) or not speaker.strip():
            raise ValueError("Diarization returned an invalid speaker identifier")

        segments.append(
            {
                "start_ms": start_ms,
                "end_ms": end_ms,
                "speaker_id": speaker,
            }
        )

    speaker_count = len({segment["speaker_id"] for segment in segments})

    result = {
        "model": MODEL_ID,
        "revision": MODEL_REVISION,
        "mode": "exclusive",
        "speaker_count": speaker_count,
        "inference_ms": inference_ms,
        "elapsed_ms": round((perf_counter() - started) * 1000),
        "segments": segments,
    }

    print(json.dumps(result, ensure_ascii=False, allow_nan=False))

    print(
        f"PASS diarization: speakers={speaker_count} segments={len(segments)}",
        file=sys.stderr,
    )


if __name__ == "__main__":
    main()
