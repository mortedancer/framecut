# FrameCut — Docker

Run FrameCut in a container with Node 20 and system **ffmpeg** / **ffprobe**. You do **not** need ffmpeg installed on the host.

## Requirements

- [Docker](https://docs.docker.com/get-docker/) and Docker Compose v2+

## Quick start

From the repo root:

```bash
docker compose up -d --build
```

Open **http://localhost:5178**

Stop:

```bash
docker compose down
```

Rebuild after code changes:

```bash
docker compose up -d --build
```

## Build image only

```bash
docker build -t framecut:latest .
docker run --rm -p 5178:5178 -v "%cd%/data:/app/data" -e PORT=5178 framecut:latest
```

On Linux/macOS use `-v "$(pwd)/data:/app/data"`.

## Data volume

`docker-compose.yml` mounts **`./data` → `/app/data`**. That directory holds:

| Path | Contents |
|------|----------|
| `data/library/` | Imported media, proxies, thumbs, segments |
| `data/projects/` | Project JSON, uploads, render outputs, temp jobs |
| `data/jobs/` | Job metadata |
| `data/logs/` | Application logs |

Host files under `./data` survive container restarts and rebuilds. Prefer **uploads in the UI** (or API) for media in Docker; host path import that relies on absolute host paths will not resolve inside the container unless those paths are also mounted.

## Port

Default is **5178** (`PORT`). Change the host mapping in `docker-compose.yml` if needed, e.g. `"8080:5178"`.

## Optional VLM (Ollama / LM Studio)

Scene tagging can call a vision model over HTTP. The model server usually runs on the **host** or another machine — not inside this image.

1. Uncomment the VLM block in `docker-compose.yml`.
2. Set `FRAMECUT_VLM_BACKEND` to `ollama` or `lmstudio`.
3. Point `FRAMECUT_OLLAMA_URL` / `FRAMECUT_LMSTUDIO_URL` at a URL reachable **from the container**:
   - Docker Desktop: `http://host.docker.internal:11434` (Ollama default)
   - Linux: enable `extra_hosts: ["host.docker.internal:host-gateway"]` (already in the commented example), or use the host’s LAN IP
   - Same Compose network: e.g. `http://ollama:11434` if you add an Ollama service

Do **not** use `http://localhost:...` for a host-side Ollama from inside the container unless you use host networking (`network_mode: host` on Linux only).

Related env vars: `FRAMECUT_VLM_MODEL`, `FRAMECUT_VLM_INTERVAL`, `FRAMECUT_VLM_MAX_FRAMES`, `FRAMECUT_UPLOAD_LIMIT_GB`.

## Notes

- Image: `node:20-bookworm-slim` + Debian `ffmpeg` package (includes `ffprobe`).
- No `npm install` — FrameCut has zero npm dependencies.
- Process runs as the non-root `node` user (UID 1000 in the official Node image).
- Quick check: `GET http://localhost:5178/api/health` or open the UI root.
