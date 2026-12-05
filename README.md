<div align="center">

<img src="public/assets/logo.svg" width="72" alt="Plura logo">

# Plura

**A lightweight, self-hosted, real-time collaborative canvas.**
Notes, workflows, mind-maps, nested sub-boards, live laser presentations & mini-map overview — drawn together, live.

No accounts · No database · Boards are plain folders inside `plura/data` · One command to run

</div>

---

<img width="1366" height="686" alt="plura" src="https://github.com/user-attachments/assets/0b44606d-c38e-43fb-a400-9fb2109d2c00" />

## Quick start

```bash
git clone https://github.com/Chintanpatel24/plura.git
cd plura
./start.sh
```

`start.sh` automatically creates the `data/` folder, installs dependencies (first run), boots the server, and opens
<http://localhost:3000> locally. That's it — the board is yours.

- `PORT=8080 ./start.sh` — pick a different port
- Or plain Node: `npm install && npm start`

### Sharing with your team

Plura deliberately does **not** force a tunnel for you. Run whichever you like,
pointed at the local URL, and share the link it prints together with your
board code + password:

```bash
cloudflared tunnel --url http://localhost:3000   # Cloudflare (or: npm run tunnel)
npx cloudflared tunnel --url http://localhost:3000   # same, no install
ngrok http 3000                                  # ngrok
npx localtunnel --port 3000                      # localtunnel
```

To put Plura somewhere permanent: any VPS / Render / Railway / Fly.io works —
run `npm start` behind HTTPS and persist the `data/` folder.

## How a session works

1. On the home page you enter your **name** (required — it's shown on your live cursor), optionally a board title and password, and create the board. You are its **host**.
2. Share the **board code** (or link) + password.
3. Everyone who joins lands in a **lobby**; the host's panel shows the request and **Accepts** or **Rejects**. If no host is online, people wait until one returns. The host can **kick** anyone later.
4. The canvas syncs in real time over one WebSocket: objects, text, cursors, laser pointers — all live.

## Features

| | |
|---|---|
| **Right-Click Context Menu** | Right-click any object to duplicate item with same size, set exact W × H dimensions, change color, or adjust layer order |
| **Dynamic Connector Edge Attachment** | Connector lines automatically attach to shape boundaries and auto-adjust as objects are moved around |
| **Custom Color Picker** | Pick any hex/RGB custom color (e.g. pink `#ff69b4`, teal, violet) for shapes, sticky notes, pen strokes, and flowcharts |
| **Minimal 'P' Seed Logo & Branding** | Clean white rounded tile logo featuring stylized seed elements forming a 'P' |
| **Theme Toggle (Light / Dark)** | One-click toggle between light mode and dark mode canvas styling |
| **Interactive Laser Pointer (`L`)** | Presentation laser tool with glowing live trail broadcasted to all participants |
| **Mini-map Navigator** | Quick corner overview panel with real-time viewport tracking and click-to-pan |
| **Expanded Vector & PDF Exports** | Export boards as PNG, JSON, vector **SVG**, or print-ready **PDF** |
| **Infinite canvas** | Smooth inertial panning and wheel zoom on an endless grid |
| **Flowcharts** | Terminator / process / decision / data shapes with elbow connectors and editable labels |
| **Mind-maps** | Drag from any node into empty space — a connected child node appears |
| **Graph-in-graph** | Place a **sub-board portal** (`B`); double-click to open a full live board in a floating window |
| **Sticky notes, text, pen, shapes, images** | Paste / drag-drop images (stored as real files) |
| **Board templates** | Start from a blank canvas, a project workflow, a sprint retro, or a SWOT grid |
| **Comments + @mentions** | Select anything and press `M`; mentions ping people live with a jump-to-context link |
| **Follow view** | Host shares viewport; members follow along for walkthroughs |
| **Host approval lobby** | Board code + password + explicit host accept; kick anytime |
| **File-based boards (`data/`)** | Each board lives inside `data/<code>/board.json` + `uploads/` |

## Shortcuts

| Key | Action | Key | Action |
|---|---|---|---|
| `V` | Select / move | `C` | Connector |
| `H` / `Space` / middle-drag | Pan canvas | `F` | Flow shapes (repeat to cycle) |
| `P` | Pen | `L` | Laser Pointer tool |
| `E` | Eraser | `B` | Sub-board portal |
| `N` / `T` | Sticky note / text | `R` / `O` / `A` | Rect / ellipse / arrow |
| `M` | Comment on selection / canvas | `Shift+V` / `Ctrl+Z` / `Ctrl+Y` | Undo / redo |
| double-click | Edit / open portal (empty canvas: text) | `Esc` | Close window / clear selection |
| wheel | Zoom | arrows (`Shift` x10) | Nudge selection |

## Storage layout

```
plura/
├── server.js          # one Node process: HTTP + WebSocket + storage
├── start.sh           # boot script (auto-creates data/ folder format)
├── templates/         # starter layouts stamped onto new boards
│   ├── project-workflow.json
│   ├── sprint-retro.json
│   └── swot.json
├── public/            # vanilla JS client (no build step required)
│   ├── index.html
│   ├── style.css
│   ├── app.js
│   └── assets/
│       └── logo.svg   # Plura minimalist seed 'P' mark (white tile)
└── data/              # created automatically inside plura/data/
    └── <board-code>/
        ├── board.json # name + settings + objects + comments
        └── uploads/   # uploaded images as real files
```

## Security notes

- Joining a board requires: the code, the password (if set), and live host approval.
- Passwords are stored as SHA-256 hashes in `board.json`; host keys gate host powers.
- Raw folder access over HTTP needs a per-board read key (only admitted members receive one); `board.json` is never served directly over HTTP.
- Optional server-side admin: `ADMIN_KEY=secret npm start` gates the board listing (`?admin=secret`).
- No telemetry, no third-party calls. Two runtime dependencies: `express` and `ws`.

## License

MIT — see [LICENSE](LICENSE).
