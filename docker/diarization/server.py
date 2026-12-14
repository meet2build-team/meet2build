import asyncio
from contextlib import suppress
import json
import logging
import os
from pathlib import Path
import secrets
import sys
import tempfile
from time import monotonic

from aiohttp import web

from diarize import MODEL_ID, MODEL_REVISION


MAX_AUDIO_BYTES = 25_000_000
MAX_TIMEOUT_MS = 170_000
SCRIPT_PATH = Path(__file__).with_name("diarize.py")

logger = logging.getLogger(__name__)


def fail(status, message):
    return web.json_response(
        {"error": message},
        status=status,
        headers={"Cache-Control": "no-store"},
    )


async def run_diarization(audio_path, deadline):
    process = await asyncio.create_subprocess_exec(
        sys.executable,
        str(SCRIPT_PATH),
        str(audio_path),
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
    )

    try:
        stdout, _ = await asyncio.wait_for(
            process.communicate(),
            timeout=max(0, deadline - monotonic()),
        )
    finally:
        if process.returncode is None:
            with suppress(ProcessLookupError):
                process.kill()
            await process.communicate()

    if process.returncode != 0:
        raise RuntimeError(
            f"Diarization process exited with code {process.returncode}"
        )

    result = json.loads(stdout)

    if (
        not isinstance(result, dict)
        or result.get("mode") != "exclusive"
        or not isinstance(result.get("segments"), list)
    ):
        raise ValueError("Invalid diarization response")

    return result


def create_app():
    token = os.environ.get("DIARIZATION_API_TOKEN", "").strip()
    if len(token) < 32:
        raise RuntimeError(
            "DIARIZATION_API_TOKEN must contain at least 32 characters"
        )

    expected_authorization = f"Bearer {token}".encode("utf-8")

    hf_home = Path(os.environ.get("HF_HOME", "/models/huggingface"))
    model_config = (
        hf_home
        / "hub"
        / "models--pyannote--speaker-diarization-community-1"
        / "snapshots"
        / MODEL_REVISION
        / "config.yaml"
    )

    busy = False

    @web.middleware
    async def authorize(request, handler):
        authorization = request.headers.get(
            "Authorization", ""
        ).encode("utf-8")

        if not secrets.compare_digest(
            authorization, expected_authorization
        ):
            return fail(401, "Unauthorized")

        return await handler(request)

    async def health(request):
        if not model_config.is_file():
            return fail(503, "Diarization model is not available locally")

        return web.json_response(
            {
                "status": "ok",
                "model": MODEL_ID,
                "revision": MODEL_REVISION,
                "busy": busy,
            },
            headers={"Cache-Control": "no-store"},
        )

    async def diarize(request):
        nonlocal busy

        suffix = {
            "audio/wav": ".wav",
            "audio/mpeg": ".mp3",
        }.get(request.content_type)

        if suffix is None:
            return fail(415, "Expected WAV or MP3 audio")

        if (
            request.content_length is not None
            and request.content_length > MAX_AUDIO_BYTES
        ):
            return fail(413, "Audio exceeds the 25 MB limit")

        if not model_config.is_file():
            return fail(503, "Diarization model is not available locally")

        try:
            timeout_ms = int(
                request.headers.get(
                    "X-Timeout-Ms", str(MAX_TIMEOUT_MS)
                )
            )
        except ValueError:
            return fail(400, "Invalid timeout")

        if not 1 <= timeout_ms <= MAX_TIMEOUT_MS:
            return fail(400, "Invalid timeout")

        if busy:
            return fail(503, "Diarization is busy")

        busy = True
        deadline = monotonic() + timeout_ms / 1000

        try:
            audio = await asyncio.wait_for(
                request.read(),
                timeout=min(30, timeout_ms / 1000),
            )

            if not audio:
                return fail(400, "Audio is empty")

            if len(audio) > MAX_AUDIO_BYTES:
                return fail(413, "Audio exceeds the 25 MB limit")

            with tempfile.TemporaryDirectory(
                prefix="meet2build-diarization-"
            ) as directory:
                audio_path = Path(directory) / f"audio{suffix}"
                audio_path.write_bytes(audio)

                result = await run_diarization(
                    audio_path, deadline
                )

            return web.json_response(
                result,
                headers={"Cache-Control": "no-store"},
            )

        except web.HTTPException:
            raise
        except TimeoutError:
            return fail(504, "Diarization timed out")
        except Exception:
            logger.exception("Diarization request failed")
            return fail(502, "Could not process the audio")
        finally:
            busy = False

    app = web.Application(
        client_max_size=MAX_AUDIO_BYTES + 1,
        middlewares=[authorize],
    )
    app.router.add_get("/health", health)
    app.router.add_post("/diarize", diarize)

    return app


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)

    web.run_app(
        create_app(),
        host="0.0.0.0",
        port=8000,
        handler_cancellation=True,
    )
