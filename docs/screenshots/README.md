# FrameCut screenshots

Real UI captures from a local FrameCut Studio session (`node server/server.js` → `http://localhost:5178`).  
Captured with Playwright at 1440×900. Workflow strip/GIF assembled from those frames (teal accent `#0f766e`).

**Do not** commit user media from `data/library/` here — only UI screenshots.

## Gallery

| File | What it shows |
|------|----------------|
| [`01-studio.png`](./01-studio.png) | **Studio home** — FrameCut Studio workspace: project select, sources sidebar, preview, Draft Health, Build Brief, timeline, Inspector, **Export MP4**. |
| [`02-library.png`](./02-library.png) | **Library** — shared media library page (`library.html`): browse/filter assets used across projects. |
| [`03-build-brief.png`](./03-build-brief.png) | **Build Brief** — preset / match / cuts / color / duration / aspect / FX pass, plus **Analyze**, **Build Draft**, and **Creative Lab**. |
| [`04-export-area.png`](./04-export-area.png) | **Top bar / export** — brand, brief strip, project controls, Library link, Save, **Export MP4**. |
| [`05-preview-health.png`](./05-preview-health.png) | **Preview + Draft Health** — video preview transport and quality metrics (Flow, Rhythm, Energy, Variety, risks). |
| [`06-timeline.png`](./06-timeline.png) | **Timeline** — blade/duplicate/delete, nudge, fit, snap/captions pills, zoom, clip lanes. |
| [`workflow-steps.png`](./workflow-steps.png) | **Storyboard** — 6 labeled panels: Start → Add media → Library → Analyze & Build → Preview → Export. |
| [`workflow.gif`](./workflow.gif) | **Animated workflow** — same 6 steps cycling (~1.6s per frame). |

## Suggested root README embeds

```markdown
## Screenshots

### Studio
![FrameCut Studio](docs/screenshots/01-studio.png)

### Library
![FrameCut Library](docs/screenshots/02-library.png)

### Workflow
![FrameCut workflow steps](docs/screenshots/workflow-steps.png)

![FrameCut workflow animation](docs/screenshots/workflow.gif)

<details>
<summary>More UI panels</summary>

![Build Brief](docs/screenshots/03-build-brief.png)

![Export bar](docs/screenshots/04-export-area.png)

![Preview and Draft Health](docs/screenshots/05-preview-health.png)

![Timeline](docs/screenshots/06-timeline.png)

</details>
```

Compact hero-only variant:

```markdown
![FrameCut Studio](docs/screenshots/01-studio.png)

![Workflow](docs/screenshots/workflow.gif)
```

## Recapture notes

1. Start the app: `node server/server.js` (default port **5178**).
2. Open Studio and Library in a 1440×900 viewport.
3. Prefer a demo project with analysis already done so preview/timeline look populated.
4. Avoid copying binary media from `data/library/files/` into this folder.
