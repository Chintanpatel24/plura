#!/usr/bin/env bash
#
# Plura — runs the app locally. Self-contained folder-format application.
# Board data is stored inside data/ (or plura/data).
#
#   ./start.sh              # http://localhost:3000
#   PORT=8080 ./start.sh    # http://localhost:8080
#
set -euo pipefail
cd "$(dirname "$0")"

PORT="${PORT:-3000}"
URL="http://localhost:${PORT}"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 18+ is required: https://nodejs.org"
  exit 1
fi

# Ensure data storage directory exists (supports plura/data structure)
mkdir -p data

if [ ! -d node_modules ]; then
  echo "Installing dependencies for Plura..."
  npm install --no-audit --no-fund
fi

# Best-effort: open the app in your default browser once it's up.
( sleep 1
  if command -v xdg-open >/dev/null 2>&1; then xdg-open "$URL" >/dev/null 2>&1 || true
  elif command -v open >/dev/null 2>&1; then open "$URL" >/dev/null 2>&1 || true
  fi ) &

echo ""
echo "  Plura — real-time collaborative canvas"
echo ""
echo "  Local  ->  ${URL}"
echo "  Data   ->  $(pwd)/data"
echo ""
echo "  Need a public link? Run any tunnel yourself in another terminal:"
echo "    cloudflared tunnel --url ${URL}"
echo "    npx cloudflared tunnel --url ${URL}   (no install needed)"
echo "    ngrok http ${PORT}"
echo "    ssh -R 80:localhost:${PORT} localhost.run"
echo ""
echo "  Then share that link together with your board code + password."
echo "  Press Ctrl+C to stop."
echo ""

exec node server.js
