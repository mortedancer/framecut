# FrameCut — Windows setup

This folder has scripts so you can install and run FrameCut on Windows without being a developer.

FrameCut is a **local** app: it runs on your PC and serves a web UI at `http://localhost:5178`. Nothing is uploaded to the cloud.

## What you need

| Tool | Why | How to install |
|------|-----|----------------|
| **Node.js 20+** | Runs the FrameCut server | `winget install OpenJS.NodeJS.LTS` or [nodejs.org](https://nodejs.org/) |
| **FFmpeg** (`ffmpeg` + `ffprobe` on PATH) | Video analysis and export | `winget install Gyan.FFmpeg` or `choco install ffmpeg` |

Optional later: a local vision model (Ollama / LM Studio) for automatic scene tagging. Not required to start the app.

You do **not** need administrator rights for these scripts. You do **not** need to change firewall settings for local use.

---

## First-time setup (recommended)

1. Install **Node.js 20+** and **FFmpeg** (see table above).
2. Close and reopen any open terminals (so PATH updates).
3. Open PowerShell in the FrameCut folder (the one that contains `server\` and `Start-FrameCut.bat`).
4. Run the installer:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\install\Install-FrameCut.ps1
```

Optional flags:

```powershell
# Also put a "FrameCut" shortcut on your Desktop
.\install\Install-FrameCut.ps1 -CreateShortcut

# Install checks + start the app immediately
.\install\Install-FrameCut.ps1 -CreateShortcut -StartAfterInstall

# Skip version checks (not recommended)
.\install\Install-FrameCut.ps1 -SkipChecks
```

The installer will:

- Confirm Node.js >= 20 and print its version
- Confirm `ffmpeg` and `ffprobe` and print versions
- Create `data\library`, `data\projects`, `data\logs`, and `data\jobs` if missing
- Optionally create a desktop shortcut

**Exit codes:** `0` = success; non-zero = Node and/or FFmpeg missing or other error.

---

## Start FrameCut every day

**Easiest:** double-click `Start-FrameCut.bat` in the FrameCut folder (or use the desktop shortcut if you created one).

Or from PowerShell:

```powershell
.\install\Start-FrameCut.ps1
```

That will:

1. Check Node.js and FFmpeg again (friendly errors if something is missing)
2. Start the server from the repo root
3. Open your browser to `http://localhost:5178`
4. Keep the window open — press **Ctrl+C** to stop the server

Useful options:

```powershell
.\install\Start-FrameCut.ps1 -NoBrowser   # do not open a browser
.\install\Start-FrameCut.ps1 -SkipChecks  # skip preflight (faster)
.\install\Start-FrameCut.ps1 -Port 5180   # custom port
```

---

## If PowerShell blocks scripts

Windows may block scripts if execution policy is strict. The `.bat` and examples above use:

```text
-ExecutionPolicy Bypass
```

only for that one run. They do **not** permanently change your system policy.

If double-clicking the `.bat` fails with a policy or security message:

1. Right-click `Start-FrameCut.bat` → **Run as** is **not** required (no admin needed).
2. Or open PowerShell in the FrameCut folder and run:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\install\Start-FrameCut.ps1
```

If PowerShell itself is missing, the `.bat` falls back to `node server\server.js` and prints install hints.

---

## Troubleshooting

| Problem | What to do |
|---------|------------|
| `Node.js is not on PATH` | Install LTS, then **close and reopen** the terminal. Confirm with `node -v` (should be v20+). |
| `ffmpeg` / `ffprobe` missing | Install FFmpeg and reopen the terminal. Confirm with `ffmpeg -version` and `ffprobe -version`. |
| Browser does not open | Go to [http://localhost:5178](http://localhost:5178) manually. |
| Port already in use | Stop the other process, or run `.\install\Start-FrameCut.ps1 -Port 5180`. |
| Need logs | Look under `data\logs\` (daily files like `framecut-YYYY-MM-DD.log`). |

---

## What these scripts do **not** do

- They do **not** download or run remote install scripts silently.
- They do **not** change Windows Firewall rules.
- They do **not** require Administrator unless *you* choose an install method (e.g. some package managers) that does.
- They do **not** install npm packages (FrameCut has no required npm dependencies).

---

## Quick reference

| Action | Command |
|--------|---------|
| Install / check setup | `.\install\Install-FrameCut.ps1` |
| Start app | Double-click `Start-FrameCut.bat` or `.\install\Start-FrameCut.ps1` |
| UI | http://localhost:5178 |
| Logs | `data\logs\` |
