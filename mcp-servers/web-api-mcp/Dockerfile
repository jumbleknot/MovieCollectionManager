# web-api-mcp MCP server. Build context = repo root (-f mcp-servers/web-api-mcp/Dockerfile).
# Outbound-only (TMDB); MUST NOT attach to backend-network (see compose.yaml).
FROM python:3.14-slim@sha256:f57c4c23b985d95deea5bc5249e2f9c8a512b4cc9d5d3fd31900cbd2f5f0a604 AS build
COPY --from=ghcr.io/astral-sh/uv:0.13.12@sha256:9a080616fc96583cc7014041433121eec66b0e00d255a25b4d9ba81397716fbb /uv /usr/local/bin/uv
WORKDIR /app
COPY mcp-servers/web-api-mcp/pyproject.toml mcp-servers/web-api-mcp/uv.lock ./
RUN uv sync --frozen --no-dev
COPY mcp-servers/web-api-mcp/src ./src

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
