<div align="center">

<img src="public/assets/logo.svg" width="72" alt="Zana logo">

# Zana

**A lightweight, self-hosted, real-time collaborative canvas.**
Notes, workflows, mind-maps and nested sub-boards - drawn together, live.

No accounts · No database · Boards are plain folders · One command to run

</div>

---

## Quick start

```bash
git clone https://github.com/Chintanpatel24/zana.git
cd zana
./start.sh
```

`start.sh` installs dependencies (first run), boots the server, and opens
<http://localhost:3000> locally. That's it — the board is yours.

- `PORT=8080 ./start.sh` — pick a different port
- Or plain Node: `npm install && npm start`

### Sharing with your team

Zana deliberately does **not** open a tunnel for you. Run whichever you like,
pointed at the local URL, and share the link it prints together with your
board code + password:

```bash
cloudflared tunnel --url http://localhost:3000   # Cloudflare (or: npm run tunnel)
npx cloudflared tunnel --url http://localhost:3000   # same, no install
ngrok http 3000                                  # ngrok
npx localtunnel --port 3000                      # localtunnel
```

To put Zana somewhere permanent: any VPS / Render / Railway / Fly.io works —
run `npm start` behind HTTPS and persist the `data/` folder.

## How a session works

1. On the home page you enter your **name** (required — it's shown on your live cursor), optionally a board title and password, and create the board. You are its **host**.
2. Share the **board code** (or link) + password.
3. Everyone who joins lands in a **lobby**; the host's panel shows the request and **Accepts** or **Rejects**. If no host is online, people wait until one returns. The host can **kick** anyone later.
4. The canvas syncs in real time over one WebSocket: objects, text, cursors — all live.

## Features

| | |
|---|---|
| **Infinite canvas** | Smooth inertial panning and buttery wheel zoom on an endless grid |
| **Flowcharts** | Terminator / process / decision / data shapes with elbow connectors and editable labels ("Yes"/"No") |
| **Mind-maps** | Drag from any node into empty space — a connected child node appears, ready to type |
| **Graph-in-graph** | Place a **sub-board portal** (`B`); double-click to open a full live board in a floating window, nested as deep as you like |
| **Sticky notes, text, pen, shapes, images** | Paste / drag-drop images (auto-downscaled, stored as real files) |
| **Board templates** | Start from a blank canvas, a project workflow, a sprint retro, or a SWOT grid |
| **Markdown** | `**bold**`, `*italic*`, `` `code` `` and `@names` render inline in sticky notes and text |
| **Comments + @mentions** | Select anything and press `M` (or press `M` and click the canvas); mentions ping people live with a jump-to-context link |
| **Follow view** | The host presses the monitor button to share their viewport; members press it to follow along — perfect for walkthroughs |
| **Named live cursors** | Every pointer carries the person's name and colour; host avatars show a gold dot |
| **Host approval lobby** | Board code + password + explicit host accept; kick anytime; approval per session |
| **Autosave** | Every change persists about a second later; the bar shows the last save time |
| **Undo/redo** | `Ctrl+Z` / `Ctrl+Y`, per user |
| **File-based boards** | Each board is `data/<code>/board.json` + `uploads/` — back up or move a server by copying one folder |
| **Folder in, folder out** | Import a board folder from your device; download the whole folder as ZIP (host-controlled) |
| **Export** | PNG snapshot or JSON, anytime |

## Shortcuts

| Key | Action | Key | Action |
|---|---|---|---|
| `V` | Select / move | `C` | Connector |
| `H` / `Space` / middle-drag | Pan (fling it — it glides) | `F` | Flow shapes (repeat to cycle) |
| `P` | Pen | `B` | Sub-board portal |
| `E` | Eraser | `R` / `O` / `A` | Rect / ellipse / arrow |
| `N` / `T` | Sticky note / text | `I` | Image |
| `M` | Comment on selection / canvas | monitor button | Share (host) / follow (members) view |
| `Ctrl+Z` / `Ctrl+Y` | Undo / redo | `Del` | Delete selection |
| double-click | Edit / open portal (empty canvas: new text) | `Esc` | Close window / clear selection |
| wheel | Zoom | arrows (`Shift` x10) | Nudge |

## Security notes

- Joining a board requires: the code, the password (if set), and live host approval.
- Passwords are stored as SHA-256 hashes in `board.json`; host keys gate host powers. Keep the `data/` folder private on the host machine.
- Raw folder access over HTTP needs a per-board read key (only admitted members receive one); `board.json` is never served over HTTP — only inside a ZIP the host has enabled.
- Optional server-side admin: `ADMIN_KEY=secret npm start` gates the board listing (`?admin=secret`) and enables admin deletes.
- No telemetry, no third-party calls. Two runtime dependencies: `express` and `ws`.

## Current limits (kept lightweight on purpose)

- Sync is last-write-wins per object (two people typing in the very same shape can clash).
- ZIP download caps at 80 MB of stored data; images are re-encoded to max 1600 px.
- Approval is per browser session: closing the browser means asking the host again (brief network drops rejoin silently).

## License

MIT — see [LICENSE](LICENSE).
