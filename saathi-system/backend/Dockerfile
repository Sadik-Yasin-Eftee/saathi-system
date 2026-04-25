# Saathi backend container.
#
# Multi-stage build keeps the runtime image lean. The wheel-build stage
# pre-builds OpenCV and MediaPipe wheels into a virtualenv that the
# runtime stage inherits, so the final image doesn't ship build tools.

# ───────────────────────── Build stage ──────────────────────────
FROM python:3.12-slim AS build

WORKDIR /app

# System libs MediaPipe / OpenCV need at *runtime*; keep them in the
# build stage so we can verify imports succeed before we ship.
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    libgl1 \
    libglib2.0-0 \
 && rm -rf /var/lib/apt/lists/*

COPY backend/requirements.txt ./
RUN python -m venv /opt/venv \
 && /opt/venv/bin/pip install --upgrade pip \
 && /opt/venv/bin/pip install --no-cache-dir -r requirements.txt

# ────────────────────────── Runtime ─────────────────────────────
FROM python:3.12-slim AS runtime

# Same libs at runtime (they aren't statically linked into the wheels)
RUN apt-get update && apt-get install -y --no-install-recommends \
    libgl1 \
    libglib2.0-0 \
 && rm -rf /var/lib/apt/lists/*

COPY --from=build /opt/venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1

WORKDIR /app
COPY backend/app /app/app
COPY backend/conftest.py /app/conftest.py

# Drop privileges
RUN useradd --create-home --shell /bin/bash saathi
USER saathi

EXPOSE 8000

# Single-worker uvicorn is the right default — sessions are stored in
# process memory. For multi-worker, swap in a sticky-session router.
CMD ["uvicorn", "app.api.main:app", "--host", "0.0.0.0", "--port", "8000"]
