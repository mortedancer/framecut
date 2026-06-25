const fs = require("fs/promises");
const path = require("path");
const { assetAbsPath } = require("./store");
const { clamp, round, runCommand, splitCommand } = require("./utils");

async function listCaptioners() {
  const plugins = await loadPluginCaptioners();
  return [...builtInCaptioners, ...plugins].map((captioner) => ({
    id: captioner.id,
    label: captioner.label || captioner.id
  }));
}

async function runCaptioners(asset, project, options = {}) {
  const absPath = assetAbsPath(asset);
  const enabled = new Set(options.enabled || []);
  const plugins = await loadPluginCaptioners();
  const captioners = [...builtInCaptioners, ...plugins].filter((captioner) => {
    if (!enabled.size) return true;
    return enabled.has(captioner.id);
  });
  const cueMap = new Map();
  const reports = [];
  const helpers = {
    parseCaptionFile,
    normalizeCues,
    project,
    asset,
    captionContext: options.captionContext || null,
    onProgress: options.onProgress || null
  };

  for (const captioner of captioners) {
    try {
      if (options.onProgress) {
        options.onProgress({ type: 'captioner_start', id: captioner.id, label: captioner.label || captioner.id });
      }
      const cues = await captioner.caption({ asset, project, absPath, helpers, onProgress: options.onProgress });
      const normalized = normalizeCues(cues, asset.duration, captioner.id);
      for (const cue of normalized) {
        const key = `${round(cue.start, 2)}:${round(cue.end, 2)}:${cue.text.toLowerCase()}`;
        cueMap.set(key, cue);
      }
      reports.push({ id: captioner.id, ok: true, cues: normalized.length });
      if (options.onProgress) {
        options.onProgress({ type: 'captioner_done', id: captioner.id, cues: normalized.length });
      }
    } catch (error) {
      reports.push({ id: captioner.id, ok: false, error: error.message });
      if (options.onProgress) {
        options.onProgress({ type: 'captioner_error', id: captioner.id, error: error.message });
      }
    }
  }

  const cues = [...cueMap.values()].sort((a, b) => a.start - b.start || a.end - b.end);
  return { cues, reports };
}

const builtInCaptioners = [
  {
    id: "sidecar",
    label: "Sidecar captions",
    async caption({ asset, project, absPath, helpers }) {
      const candidates = await findSidecarFiles(asset, project, absPath);
      const cues = [];
      for (const file of candidates) {
        const parsed = await helpers.parseCaptionFile(file, asset.duration);
        cues.push(...parsed);
      }
      return cues;
    }
  },
  {
    id: "filename",
    label: "Filename cue",
    async caption({ asset }) {
      const name = path.basename(asset.originalName || asset.name || "", path.extname(asset.originalName || asset.name || ""));
      const text = name
        .replace(/[_-]+/g, " ")
        .replace(/\b(1080p|720p|2160p|4k|x264|x265|h264|hevc|web|bluray|dvdrip)\b/gi, "")
        .replace(/\s+/g, " ")
        .trim();
      if (!text || text.length < 3) return [];
      return [{ start: 0, end: Math.min(asset.duration || 4, 4), text }];
    }
  },
  {
    id: "external-command",
    label: "External command",
    async caption({ asset, absPath }) {
      const commandLine = process.env.FRAMECUT_CAPTIONER_CMD;
      if (!commandLine) return [];
      const parts = splitCommand(commandLine);
      if (!parts.length) return [];
      const command = parts[0];
      const args = parts.slice(1).map((part) => {
        if (part === "{file}") return absPath;
        if (part === "{duration}") return String(asset.duration || 0);
        return part;
      });
      if (!args.includes(absPath)) args.push(absPath);
      const result = await runCommand(command, args, {
        timeoutMs: Math.max(120000, Math.min(1800000, (asset.duration || 60) * 12000)),
        maxBuffer: 64 * 1024 * 1024
      });
      const parsed = JSON.parse(result.stdout || "[]");
      return Array.isArray(parsed) ? parsed : parsed.cues || [];
    }
  }
];

async function loadPluginCaptioners() {
  const dir = path.resolve(__dirname, "..", "captioners");
  const entries = await fs.readdir(dir).catch(() => []);
  const plugins = [];
  for (const entry of entries) {
    if (!entry.endsWith(".js")) continue;
    const file = path.join(dir, entry);
    delete require.cache[require.resolve(file)];
    const plugin = require(file);
    if (plugin && plugin.id && typeof plugin.caption === "function") plugins.push(plugin);
  }
  return plugins;
}

async function findSidecarFiles(asset, project, absPath) {
  const candidates = [];
  const baseName = stripExt(asset.originalName || asset.name || path.basename(absPath)).toLowerCase();
  const absDir = path.dirname(absPath);
  for (const ext of [".srt", ".vtt", ".json", ".txt"]) {
    candidates.push(path.join(absDir, `${baseName}${ext}`));
  }

  for (const captionAsset of project.assets.filter((item) => item.type === "caption")) {
    if (captionAsset.forAssetId && captionAsset.forAssetId !== asset.id) continue;
    const captionBase = stripExt(captionAsset.originalName || captionAsset.name || "").toLowerCase();
    if (!captionAsset.forAssetId && captionBase && captionBase !== baseName && !baseName.includes(captionBase) && !captionBase.includes(baseName)) {
      continue;
    }
    candidates.push(assetAbsPath(captionAsset));
  }

  const existing = [];
  const seen = new Set();
  for (const file of candidates) {
    if (seen.has(file)) continue;
    seen.add(file);
    try {
      const stat = await fs.stat(file);
      if (stat.isFile()) existing.push(file);
    } catch {
      // Missing sidecars are expected.
    }
  }
  return existing;
}

function stripExt(file) {
  return path.basename(file, path.extname(file));
}

async function parseCaptionFile(file, duration) {
  const ext = path.extname(file).toLowerCase();
  const text = await fs.readFile(file, "utf8");
  if (ext === ".json") {
    const parsed = JSON.parse(text);
    return normalizeCues(Array.isArray(parsed) ? parsed : parsed.cues || parsed.segments || [], duration, "sidecar");
  }
  if (ext === ".vtt" || text.trimStart().startsWith("WEBVTT")) return parseVttOrSrt(text, duration);
  if (ext === ".srt" || /-->\s*/.test(text)) return parseVttOrSrt(text, duration);
  const clean = text.replace(/\s+/g, " ").trim();
  return clean ? [{ start: 0, end: Math.min(duration || 4, 6), text: clean.slice(0, 240) }] : [];
}

function parseVttOrSrt(text, duration) {
  const normalized = text
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
  const blocks = normalized.split(/\n{2,}/);
  const cues = [];
  for (const block of blocks) {
    const lines = block.split("\n").map((line) => line.trim()).filter(Boolean);
    const timeIndex = lines.findIndex((line) => line.includes("-->"));
    if (timeIndex === -1) continue;
    const [rawStart, rawEnd] = lines[timeIndex].split("-->").map((part) => part.trim().split(/\s+/)[0]);
    const start = parseCaptionTime(rawStart);
    const end = parseCaptionTime(rawEnd);
    const cueText = lines.slice(timeIndex + 1).join(" ").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    if (Number.isFinite(start) && Number.isFinite(end) && cueText) cues.push({ start, end, text: cueText });
  }
  return normalizeCues(cues, duration, "sidecar");
}

function parseCaptionTime(value) {
  const normalized = String(value || "").replace(",", ".");
  const parts = normalized.split(":");
  if (parts.length === 1) return Number(parts[0]);
  const seconds = Number(parts.pop());
  const minutes = Number(parts.pop() || 0);
  const hours = Number(parts.pop() || 0);
  return hours * 3600 + minutes * 60 + seconds;
}

function normalizeCues(cues, duration = 0, provider = "captioner") {
  if (!Array.isArray(cues)) return [];
  const maxDuration = Number(duration || 0);
  return cues
    .map((cue) => {
      const start = clamp(cue.start ?? cue.from ?? cue.begin ?? 0, 0, Math.max(0, maxDuration || Number.MAX_SAFE_INTEGER));
      let end = cue.end ?? cue.to ?? cue.stop;
      if (end == null && cue.duration != null) end = start + Number(cue.duration);
      end = clamp(end ?? start + 3, start + 0.15, Math.max(start + 0.15, maxDuration || start + 60));
      const text = String(cue.text ?? cue.caption ?? cue.label ?? "").replace(/\s+/g, " ").trim();
      if (!text) return null;
      return {
        id: cue.id || `${provider}_${round(start, 2)}_${round(end, 2)}`,
        start: round(start, 3),
        end: round(end, 3),
        text: text.slice(0, 500),
        provider,
        tags: normalizeTagList(cue.tags ?? cue.concepts ?? cue.labels ?? cue.keywords),
        concepts: normalizeTagList(cue.concepts ?? cue.labels),
        mood: cue.mood || cue.sentiment ? String(cue.mood || cue.sentiment).slice(0, 80) : null,
        action: cue.action ? String(cue.action).slice(0, 120) : null,
        salience: clamp(cue.salience ?? cue.importance ?? cue.score ?? 0.5, 0, 1)
      };
    })
    .filter(Boolean)
    .filter((cue) => cue.end > cue.start);
}

function normalizeTagList(value) {
  const raw = Array.isArray(value) ? value : String(value || "").split(/[;,|]/);
  return [...new Set(raw
    .map((item) => String(item || "").toLowerCase().trim())
    .filter(Boolean)
    .map((item) => item.replace(/\s+/g, "-").slice(0, 40)))]
    .slice(0, 16);
}

module.exports = {
  listCaptioners,
  normalizeCues,
  parseCaptionFile,
  runCaptioners
};
