# FrameCut HOWTO

This guide walks through the everyday path: import media, analyze sources, build a draft montage, and export an MP4. FrameCut runs entirely on your machine.

## What you need

- **Node.js 20+**
- **ffmpeg** and **ffprobe** on your PATH (used for probe, scene cuts, transcode, and export)
- Optional: **Ollama** or **LM Studio** with a vision model (for automatic scene tags via `scene-vlm`)

No cloud account and no database are required. Media and projects live under `data/`.

## Install & start

### Windows

1. Install Node.js 20+ and FFmpeg (`winget install OpenJS.NodeJS.LTS` and `winget install Gyan.FFmpeg`), then reopen the terminal.
2. From the repo root run `powershell -NoProfile -ExecutionPolicy Bypass -File .\install\Install-FrameCut.ps1` (see [install/README.md](../install/README.md)).
3. Start with double-click `Start-FrameCut.bat` or `.\install\Start-FrameCut.ps1`.
4. Open [http://localhost:5178](http://localhost:5178).

### Docker

See [DOCKER.md](./DOCKER.md).

### Manual

```powershell
cd .\framecut
node server\server.js
```

Or:

```bash
npm start
```

Then open [http://localhost:5178](http://localhost:5178). The default port is `5178` (override with the `PORT` environment variable).

## Main workflow (GIF / screenshots path)

Use this sequence for demos and first-time runs. Studio and Library are two pages of the same app.

1. **Open Studio** at [http://localhost:5178](http://localhost:5178). The header should show **FrameCut Studio** and a health status that is no longer stuck on “Starting”.
2. **Create and name a project.** Type a name in **New project**, click **New**, or pick an existing project from the project dropdown. Use **Refresh** if the list looks stale.
3. **Add videos (and optional music) to Library & project.** In the left **Project Sources** panel use:
   - **Add videos to Library & project**
   - **Add music to Library & project**
   - optionally **Add captions to Library & project**
   - or **Add local media path to Library** + **Import** for files already on disk  

   Uploads go into the shared Library and are attached to the current project.
4. **Open Library → analyze / annotate sources.** Click **Library** in the top bar. On a video source, run **Analyze** (scene detection, optional VLM tags, segmenting). You can also mark segments by hand (**Mark start**, labels, tags) and save markups on the source. Return with **Back to Studio**.
5. **Back to Studio → choose a preset → Build draft.** Under **Build Brief**, pick a **Preset** (for example **Balanced**, **Rapid**, **Narrative**, **Highlight**, or **Theme Driven**), adjust Match / Cuts / Duration / Aspect if you like, then click **Build Draft**. (You can also click **Analyze** in Studio for project-level media analysis without opening Library first.)
6. **Preview and tweak the timeline if needed.** Use **Play** / **Stop** in the preview, inspect **Draft Health**, and edit clips on the **Timeline** (Blade, Duplicate, Delete, nudge, zoom). Click **Save** to keep timeline changes.
7. **Export MP4.** Click **Export MP4** in the top bar and wait for the status bar / render status to finish.
8. **Find the output** under `data/projects/<project-id>/output/` (filename includes the project name and a timestamp).

Studio’s own checklist (Import → Analyze → Build → Review → Export) mirrors this path.

## Without AI (no VLM)

You do **not** need Ollama, LM Studio, or `scene-vlm` to produce a montage.

What still works:

- Import and native transcode of video/music into the Library
- FFmpeg scene detection and beat-oriented analysis (Studio **Analyze**, Library analysis without a vision backend)
- Manual markup in Library (segments, tags, descriptions)
- Filename- and sidecar-based semantic hints when those files exist
- Presets, **Build Draft**, timeline edits, and **Export MP4**

Skip vision setup entirely. If analysis offers VLM captioners and no model is running, prefer a plain project **Analyze** in Studio, or rely on scene cuts and manual tags only. Drafts still compile from detected segments and your build brief.

## With optional scene-vlm

For automatic scene descriptions and content tags:

1. Run Ollama or LM Studio with a vision model (for example `qwen2-vl:7b`).
2. Set environment variables before starting FrameCut, for example:
   - `FRAMECUT_VLM_BACKEND=ollama` (or `lmstudio`)
   - `FRAMECUT_VLM_MODEL=qwen2-vl:7b`
3. In Library, analyze a video with the full captioner set (`scene-vlm`, `sidecar`, `filename`). Tags and caption timelines appear on the source and feed theme-aware compiles.

See the root README for backend URLs, MLX tagger options, and plugin paths. In Studio, **Project Tags** → **Caption profile** and **Tagger instructions** can bias how `scene-vlm` is prompted when you re-analyze.

## Troubleshooting

| Problem | What to try |
|--------|-------------|
| **ffmpeg / ffprobe not found** | Install FFmpeg and ensure both binaries are on PATH. Restart the shell (and FrameCut) after install. Probe, analysis, and export all depend on them. |
| **Port already in use** | Something else is bound to `5178`. Stop that process or start with `PORT=5180` (or another free port) and open that URL instead. |
| **Large uploads fail or hang** | Prefer **local path Import** for big files. Raise the limit with `FRAMECUT_UPLOAD_LIMIT_GB` if you must upload over the browser. Browser uploads of multi‑GB media are slower and more fragile than importing a path. |
| **Analysis is slow** | Scene detection scales with length and resolution. `scene-vlm` is much slower (frames + local model). Analyze one long source at a time; use filename/sidecar tags when you only need light themes. |
| **Studio health stuck on “Starting”** | Confirm `node server/server.js` is still running and that you opened the correct host/port. Check `data/logs/` for startup errors. |
| **Build Draft produces little or nothing** | Ensure videos are analyzed (segments present) and at least one video asset is on the project. Add music if you want beat-synced length; Duration `-1` auto-fits to music. |
| **Export status never finishes** | Watch the status bar and `data/logs/`. Failed ffmpeg encodes usually leave a message there. Disk space under `data/projects/.../tmp/` and `output/` matters for long renders. |

## Tips

- **Theme-driven compile.** Choose preset **Theme Driven**, or open **Advanced** and set **Genres** (comma-separated content tags) plus **Genre weight**. Sources that already carry matching Auto / manual tags are preferred in the draft.
- **Project tags.** Use **Project Tags** → **Rebuild from sources** after library analysis so Studio knows which themes are available for the current project. Caption profile (General, Documentary, Tutorial, Vlog / Travel, Event / Performance) steers later VLM re-analysis.
- **Library reuse.** Media lives in `data/library/`, not inside a single project. Analyze and mark once, then attach the same sources to many projects from Library (**Projects** tab → **Add selected sources**) or by uploading again into a project (deduplicated by content hash).
- **Captions.** Toggle **Captions** in Advanced before export if you want burned-in text. Sidecar `.srt` / `.vtt` / JSON can be added as caption assets.
- **Aspect and FX.** Aspect (**16:9**, **9:16**, **1:1**, **4:5**) and **FX pass** (Clean, Flow, Impact, Loop Hook, Glitch Pop) are part of the build brief; change them before **Build Draft**, or rebuild after changing them.
- **Creative Lab** is optional polish (transition variants and hooks) after you have a draft and analyzed video—not required for a first export.

## Where files land

| Path | Contents |
|------|----------|
| `data/library/` | Hashed media, thumbs, segment previews, library annotations |
| `data/projects/<id>/` | Project JSON, uploads linkage, temp encode work |
| `data/projects/<id>/output/` | Finished MP4 exports |
| `data/logs/` | Server logs |

For install variants and container notes, start from [docs/README.md](./README.md).
