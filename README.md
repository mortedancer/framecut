# FrameCut

**Local-first video montage editor** — build beat-synced compilations from a reusable media library, with semantic scene tagging and optional local vision-language models. All processing runs on your machine. No cloud uploads, no database.

![FrameCut main workflow](docs/screenshots/workflow.gif)

![FrameCut Studio](docs/screenshots/01-studio.png)

## Features

- **Media library** — import, deduplicate, and annotate source videos, music, and captions
- **Scene analysis** — FFmpeg scene detection, beat grid alignment, multi-track timeline editing
- **Semantic tagging** — filename / JSON sidecars or a local VLM (`scene-vlm` via Ollama / LM Studio)
- **Auto-compile** — editable drafts from presets (balanced, rapid, narrative, highlight, theme-driven)
- **Export** — render MP4 with optional burned captions, effects, and background music

## Quick start

### Windows (recommended)

1. Install **Node.js 20+** and **FFmpeg**:

```powershell
winget install OpenJS.NodeJS.LTS
winget install Gyan.FFmpeg
```

2. Reopen the terminal, then bootstrap and run:

```powershell
cd path\to\framecut
powershell -NoProfile -ExecutionPolicy Bypass -File .\install\Install-FrameCut.ps1
# double-click Start-FrameCut.bat   — or:
.\install\Start-FrameCut.ps1
```

Open [http://localhost:5178](http://localhost:5178)

Full Windows guide: [install/README.md](install/README.md)

### Docker

No host Node/FFmpeg required:

```bash
docker compose up -d --build
```

Open [http://localhost:5178](http://localhost:5178) · stop with `docker compose down`

Details: [docs/DOCKER.md](docs/DOCKER.md)

### Manual (any OS)

```bash
# Needs Node.js 20+ and ffmpeg/ffprobe on PATH
node server/server.js
# or: npm start
```

## Main workflow (8 steps)

1. Open **Studio** at http://localhost:5178  
2. Create and name a **project**  
3. **Add videos** (and optional music) to Library & project  
4. Open **Library** → analyze / annotate sources → back to Studio  
5. Pick a **preset** → **Build Draft**  
6. **Preview** and tweak the timeline  
7. **Export MP4**  
8. Find output under `data/projects/<id>/output/`

Step-by-step guide: [docs/HOWTO.md](docs/HOWTO.md)

### Screenshots

| Studio | Library |
|--------|---------|
| ![Studio](docs/screenshots/01-studio.png) | ![Library](docs/screenshots/02-library.png) |

![Workflow steps](docs/screenshots/workflow-steps.png)

More panels: [docs/screenshots/](docs/screenshots/)

## Requirements

| Runtime | Need |
|---------|------|
| Native | Node.js 20+, `ffmpeg` + `ffprobe` on PATH |
| Docker | Docker + Compose only (ffmpeg is in the image) |
| Optional | Ollama or LM Studio + vision model (e.g. `qwen2-vl:7b`) for auto scene tags |

VLM is **optional**. Import → FFmpeg analyze → Build → Export works without any AI backend.

## Docs

| Doc | Topic |
|-----|--------|
| [docs/HOWTO.md](docs/HOWTO.md) | Everyday Studio / Library path, no-AI path, troubleshooting |
| [docs/DOCKER.md](docs/DOCKER.md) | Build, run, volumes, VLM from a container |
| [install/README.md](install/README.md) | Windows installer, shortcuts, daily start |
| [docs/screenshots/](docs/screenshots/) | UI captures and workflow GIF |

---

## Scene VLM captioner

The `scene-vlm` captioner samples video frames and sends them to a local vision model. Output is downscaled to a controlled vocabulary of scene types and merged into per-tag timelines.

### Setup (Ollama or LM Studio)

```bash
export FRAMECUT_VLM_BACKEND=ollama      # or "lmstudio"
export FRAMECUT_VLM_MODEL=qwen2-vl:7b   # any capable vision model

# Optional overrides
# export FRAMECUT_OLLAMA_URL=http://localhost:11434
# export FRAMECUT_LMSTUDIO_URL=http://localhost:1234
```

Enable during library analysis:

```json
{
  "captioners": ["scene-vlm", "sidecar", "filename"]
}
```

### Apple Silicon / MLX (optional)

```bash
pip install mlx-vlm
export FRAMECUT_SCENE_TAGGER_CMD='python3 tools/scene-activity-tagger.py {file} --interval 1.5 --max-frames 120'
```

### Example output

```json
[
  {
    "start": 4.2,
    "end": 12.8,
    "text": "Presenter at podium explaining slides to audience",
    "tags": ["presentation_lecture"],
    "action": "presentation_lecture",
    "salience": 0.88
  }
]
```

## Auto markup (semantic content tags)

During analysis, FrameCut extracts content themes and stores them as **"Auto: semantic content tags"** in the library.

Built-in sources:

- **filename** — tokens like `tutorial`, `interview`, `travel`, `sports`
- **sidecar** — JSON files with `tags`, `genres`, `contentTags`, or timed `segments`
- **external-command** — set `FRAMECUT_MARKUPER_CMD` for a custom classifier
- **plugins** — drop `.js` modules in `server/markupers/` (rename `example-markuper.js` to activate)

## Theme-driven auto-compile

Pass preferred themes to the build endpoint or Advanced panel:

```json
{
  "preset": "themeDriven",
  "preferredGenres": ["travel", "landscape_nature"],
  "genreWeight": 0.7,
  "targetDuration": 120
}
```

- `preferredGenres` — boosts segments whose source carries matching content tags
- `genreWeight` — 0..1 strength of theme bias
- `themeDriven` preset starts with high `genreWeight` for tag-oriented compiles

## Captioner plugins

Built-in captioners: `sidecar`, `filename`, `external-command`, `scene-vlm`.

Add custom captioners in `server/captioners/*.js`:

```js
module.exports = {
  id: "my-captioner",
  label: "My captioner",
  async caption({ asset, absPath, helpers }) {
    return [
      { start: 0, end: Math.min(asset.duration || 3, 3), text: "Opening shot" }
    ];
  }
};
```

Sidecar JSON captions can include semantic fields: `tags`, `concepts`, `mood`, `action`, `salience`.

## Environment variables

| Variable | Purpose |
|----------|---------|
| `PORT` | Server port (default `5178`) |
| `FRAMECUT_VLM_BACKEND` | `ollama` or `lmstudio` |
| `FRAMECUT_VLM_MODEL` | Vision model name |
| `FRAMECUT_SCENE_TAGGER_CMD` | External scene tagger command |
| `FRAMECUT_CAPTIONER_CMD` | External captioner command |
| `FRAMECUT_MARKUPER_CMD` | External markup classifier |
| `FRAMECUT_UPLOAD_LIMIT_GB` | Max upload size in GB |
| `LOG_LEVEL` | `debug` for verbose logs |

## Native media formats

On ingest (upload or local import), FrameCut automatically transcodes library media:

- **Video** → MP4 (H.264 + AAC), stored as `files/{hash}.mp4`
- **Audio** → MP3 (LAME VBR), stored as `files/{hash}.mp3`
- **Captions** → stored as-is (SRT, VTT, JSON, TXT)

Default encode limits (see `server/lib/transcode.js`):

| Constant | Default | Meaning |
|----------|---------|---------|
| `Q_MAX` | `23` | H.264 CRF ceiling (quality does not exceed this) |
| `TARGET_MAX_WIDTH` | `1920` | Downscale width if source is larger |
| `TARGET_MAX_HEIGHT` | `1080` | Downscale height if source is larger |
| `TARGET_MAX_FPS` | `30` | Reduce frame rate if source is higher |

Resolution and frame rate are capped independently — a 4K 60fps source becomes up to 1080p within the width/height box at 30fps. Original format metadata is preserved in `metadata.ingest`.

## Data layout

- `data/library/` — hashed media files and annotations
- `data/projects/` — project timelines and exports
- `data/logs/` — server logs

## License

[MIT](LICENSE) — suitable for academic and professional use.
