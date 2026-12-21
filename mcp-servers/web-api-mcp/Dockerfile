# web-api-mcp MCP server. Build context = repo root (-f mcp-servers/web-api-mcp/Dockerfile).
# Outbound-only (TMDB); MUST NOT attach to backend-network (see compose.yaml).
# renovate-matured: 20261124045944
FROM python:3.14-slim@sha256:f57c4c23b985d95deea5bc5249e2f9c8a512b4cc9d5d3fd31900cbd2f5f0a604 AS build
# renovate-matured: 20261221030415
COPY --from=ghcr.io/astral-sh/uv:0.14.0@sha256:63f073253f2826c7776cfd6072c08003422c4ada0ed87c7edc734ad2358f2c7f /uv /usr/local/bin/uv
WORKDIR /app
COPY mcp-servers/web-api-mcp/pyproject.toml mcp-servers/web-api-mcp/uv.lock ./
RUN uv sync --frozen --no-dev
COPY mcp-servers/web-api-mcp/src ./src

# renovate-matured: 20261124045944
FROM python:3.14-slim@sha256:f57c4c23b985d95deea5bc5249e2f9c8a512b4cc9d5d3fd31900cbd2f5f0a604 AS runtime

# No pip at runtime (GHSA-6q48-6c7w-9gw2): the base's pip vendors a stale certifi that Trivy flags,
# and nothing here uses it — deps arrive as the uv-built /app/.venv. Rationale in full:
# agents/movie-assistant/Dockerfile.
RUN python -m pip uninstall --yes --root-user-action=ignore pip

# Non-root user (defense-in-depth; feature 034). /app (.venv + source) is copied ROOT-owned, so the
# `app` user can read and run it but not modify it (item #604: the comment once claimed this while
# --chown=app:app made it writable). Nothing here writes to disk at runtime.
RUN groupadd --system app && useradd --system --gid app --no-create-home app
WORKDIR /app
COPY --from=build /app /app
ENV PATH="/app/.venv/bin:$PATH"
USER app
CMD ["python", "-m", "src.server"]
