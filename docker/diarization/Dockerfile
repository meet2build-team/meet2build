FROM python:3.12-slim-bookworm

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    HF_HOME=/models/huggingface \
    PYANNOTE_METRICS_ENABLED=0 \
    OMP_NUM_THREADS=4 \
    MKL_NUM_THREADS=4

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        ffmpeg \
        libgomp1 \
    && rm -rf /var/lib/apt/lists/*

RUN python -m pip install --no-cache-dir \
    --index-url https://download.pytorch.org/whl/cpu \
    "torch==2.11.0+cpu" \
    "torchaudio==2.11.0" \
    "torchcodec==0.16.0"

COPY requirements.lock /app/requirements.lock

RUN python -m pip install --no-cache-dir \
    --requirement /app/requirements.lock \
    && python -m pip check

WORKDIR /app

COPY diarize.py server.py /app/

CMD ["python"]
