#!/usr/bin/env sh
# VayuMitra one-command start (macOS / Linux):   ./start.sh
#   1. checks Docker is running
#   2. first run only: creates .env from .env.example (replay mode, no key needed)
#   3. starts the whole stack, waits for the Copilot UI, opens it and Grafana
# Stop with:   docker compose stop
set -e
cd "$(dirname "$0")"

if ! docker info >/dev/null 2>&1; then
  echo "Docker is not running. Start Docker Desktop (or the docker service) and run this again."
  exit 1
fi

[ -f .env ] || { cp .env.example .env; echo "Created .env from .env.example (replay mode, no Gemini key needed)."; }
echo "AI mode: $(grep '^AI_MODE=' .env | cut -d= -f2)"

echo "Starting the stack (the first run downloads images and can take several minutes)..."
docker compose up -d --build

printf "Waiting for the Copilot UI"
i=0
until curl -sf -o /dev/null http://localhost:1880/copilot/; do
  i=$((i + 1))
  if [ "$i" -ge 60 ]; then echo; echo "The UI did not answer in 2 minutes. Try: docker compose logs node-red"; exit 1; fi
  printf "."; sleep 2
done
echo

open_url() { if command -v open >/dev/null 2>&1; then open "$1"; elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$1" >/dev/null 2>&1; fi; }
open_url "http://localhost:1880/copilot/"

echo "VayuMitra is running."
echo "  Building   : http://localhost:1880/copilot/   (click a room for its copilot)"
echo "  Grafana    : http://localhost:3000"
echo "  Stop with  : docker compose stop"
