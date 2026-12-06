#!/usr/bin/env bash
# Linux / Omarchy 啟動：建置前端後由 FastAPI 一併服務，開 http://127.0.0.1:8000
# 用法：scripts/start.sh [--llm anthropic] [--data-dir 路徑] [--port 8000]
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
(
    cd "$ROOT/frontend"
    [ -d node_modules ] || npm ci
    npm run build
)
exec uv run --locked --project "$ROOT/backend" paperread serve --data-dir "${PAPERREAD_DATA:-$ROOT/data}" "$@"
