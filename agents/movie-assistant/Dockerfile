# Agent Gateway (langgraph-api) image for the MCM conversational assistant.
# Build context is the repo root (constitution: build from root with -f).
# Multi-stage: install deps with uv, then run the langgraph-api server hosting the graph.
# renovate-matured: 20261124045944
FROM python:3.14-slim@sha256:f57c4c23b985d95deea5bc5249e2f9c8a512b4cc9d5d3fd31900cbd2f5f0a604 AS build
# renovate-matured: 20261221030415
COPY --from=ghcr.io/astral-sh/uv:0.14.0@sha256:63f073253f2826c7776cfd6072c08003422c4ada0ed87c7edc734ad2358f2c7f /uv /usr/local/bin/uv
# A C/C++ toolchain is required: nemoguardrails pulls `annoy`, which has no cp313 wheel
# and compiles from source (needs g++). build-essential lives only in this build stage;
# the runtime stage gets just the compiled .venv.
RUN apt-get update \
  && apt-get install -y --no-install-recommends build-essential \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY agents/movie-assistant/pyproject.toml agents/movie-assistant/uv.lock ./
# `--no-install-package pip` — the SECOND pip (GHSA-6q48-6c7w-9gw2, see the runtime stage). guardrails-ai
# declares pip as a dependency for its `guardrails hub install` CLI, so the lock puts pip 26.2.1, with
# its vendored certifi 2026.6.17, into /app/.venv. src/ never imports guardrails-ai (src/guardrails is
# our own package) and nothing here runs the hub CLI, so pip is skipped rather than shipped. The lock is
# untouched: --frozen still verifies it, and every other package installs exactly as locked.
RUN uv sync --frozen --no-dev --no-install-package pip
COPY agents/movie-assistant/src ./src
COPY agents/movie-assistant/langgraph.json ./

# renovate-matured: 20261124045944
FROM python:3.14-slim@sha256:f57c4c23b985d95deea5bc5249e2f9c8a512b4cc9d5d3fd31900cbd2f5f0a604 AS runtime

# No pip in the runtime image (GHSA-6q48-6c7w-9gw2, cd-deploy run 5745). The python base ships pip,
# and pip VENDORS its own certifi (pip/_vendor/certifi) — 2026.6.17 in this digest, a fixable Critical
# that Trivy reports against the image even though the app's own .venv already carries the fixed
# certifi. Nothing at runtime uses pip: dependencies are resolved by `uv sync` in the build stage and
# copied in as /app/.venv (a uv venv has no pip of its own, and the build stage keeps guardrails-ai's
# transitive pip out of it), and the healthcheck is plain `python -c`.
# Uninstalling it removes the whole class of "pip's vendored copy is stale" findings, rather than
# chasing each one with an allowlist entry or a base bump. `pip uninstall` removes the vendored tree
# and the pip/pip3 entry points with it (measured: no pip/_vendor tree left in system site-packages).
RUN python -m pip uninstall --yes --root-user-action=ignore pip

# Non-root user (defense-in-depth; feature 034). /app (.venv + source) is copied ROOT-owned, so the
# `app` user can read and run it but not modify it (item #604: the comment once claimed this while
# --chown=app:app made it writable). Nothing here writes to disk at runtime.
RUN groupadd --system app && useradd --system --gid app --no-create-home app
WORKDIR /app
COPY --from=build /app /app
ENV PATH="/app/.venv/bin:$PATH"
USER app
# Private network only — no published port in container/prod compose (see compose.yaml).
EXPOSE 8000

# Feature 055 (item #179) — a process that is RUNNING is not a process that is SERVING.
#
# MEASURED three times on 2026-08-12: this gateway wedged at 100% CPU on one core with memory at 1%,
# /health timing out and its log 40 minutes stale, while `docker inspect` reported
# `status=running OOMKilled=false ExitCode=0 RestartCount=0`. `restart: always` is set on the service
# and is irrelevant to that — the process never exits, so Docker never sees a failure to restart from.
# With no healthcheck, `docker ps` printed a bare `Up` throughout, and two full E2E suites were
# measured against the dead process before anything noticed.
#
# In the DOCKERFILE rather than in compose, deliberately: the local stack is started by
# `scripts/agent-stack.mjs` with `docker run`, and prod composes the same image. A compose-only
# healthcheck would have covered neither of the two places this actually wedged.
#
# `python -c` rather than curl/wget: this is a slim image and has neither. Adding a package to run a
# probe would grow the runtime image and its CVE surface for a health check.
#
# 30s/3 retries detects a wedge inside ~90s — far inside the ~7-minute suite it needs to catch —
# while staying cheap enough not to become the perturbation it is measuring on a single-threaded
# event loop under load.
#
# It does NOT recover the container, and that is the point: a wedged gateway must stay wedged and
# visible. Docker does not restart a merely-unhealthy container, so `unhealthy` is a report, not a
# remedy. Silently restarting it would erase both the evidence and the incidence rate.
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD ["python", "-c", "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=4).status == 200 else 1)"]
# FastAPI app emitting AG-UI natively (ag-ui-langgraph). create_app() mounts the
# supervisor graph (T020). Served by uvicorn on the private network.
CMD ["uvicorn", "src.gateway:create_app", "--factory", "--host", "0.0.0.0", "--port", "8000"]
