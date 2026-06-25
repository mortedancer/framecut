const fsSync = require("fs");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { CANONICAL_SCENE_TAGS } = require("./markupers");
const { probeMedia } = require("./media");
const {
  NATIVE_AUDIO_EXT,
  NATIVE_VIDEO_EXT,
  ingestMetadataExtras,
  normalizeMediaToNative
} = require("./transcode");
const {
  createId,
  ensureDir,
  nowIso,
  readJson,
  round,
  runCommand,
  safeJoin,
  sanitizeFileName,
  writeJson
} = require("./utils");

const { logger } = require("./logger");

const ROOT = path.resolve(__dirname, "..", "..");
const DATA_ROOT = path.join(ROOT, "data");
const LIBRARY_ROOT = path.join(DATA_ROOT, "library");
const FILES_ROOT = path.join(LIBRARY_ROOT, "files");
const SEGMENTS_ROOT = path.join(LIBRARY_ROOT, "segments");
const THUMBS_ROOT = path.join(LIBRARY_ROOT, "thumbs");
const PROXIES_ROOT = path.join(LIBRARY_ROOT, "proxies");
const MANIFEST_FILE = path.join(LIBRARY_ROOT, "library.json");
const CANONICAL_ACTIVITY_TAG_SET = new Set(CANONICAL_SCENE_TAGS || []);
const GENERIC_ACTIVITY_TAGS = new Set([
  "action-scene_activity",
  "scene_activity",
  "action-general",
  "general"
]);

// Serialize all writes to the shared library.json to prevent concurrent rename races (EPERM on Windows)
let libraryWriteChain = Promise.resolve();

// Prevent duplicate parallel transcodes of the same source path (e.g. double-click import)
const ingestInflight = new Map();

// Prevent concurrent ffmpeg writes to the same precut output path
const precutInflight = new Map();

async function initLibrary() {
  await ensureDir(FILES_ROOT);
  await ensureDir(SEGMENTS_ROOT);
  await ensureDir(THUMBS_ROOT);
  await ensureDir(PROXIES_ROOT);
  const manifest = await readJson(MANIFEST_FILE, null);
  if (!manifest) await writeLibrary({ version: 1, items: [] });
}

async function readLibrary() {
  const start = Date.now();
  await libraryWriteChain; // ensure any in-flight write completes before reading (avoids seeing inconsistent state)
  await initLibrary();
  const manifest = await readJson(MANIFEST_FILE, { version: 1, items: [] });
  manifest.items = Array.isArray(manifest.items) ? manifest.items : [];
  logger.debug('library read', { items: manifest.items.length, waitedMs: Date.now() - start });
  return manifest;
}

async function writeLibrary(manifest) {
  const previous = libraryWriteChain;
  let resolveNext;
  libraryWriteChain = new Promise(r => { resolveNext = r; });

  await previous;

  const start = Date.now();
  try {
    manifest.version = manifest.version || 1;
    manifest.items = Array.isArray(manifest.items) ? manifest.items : [];
    await writeJson(MANIFEST_FILE, manifest);
    logger.debug('library write complete', { items: manifest.items.length, durationMs: Date.now() - start });
  } catch (e) {
    logger.error('library write failed', { error: e.message, items: manifest.items ? manifest.items.length : 0 });
    throw e;
  } finally {
    resolveNext();
  }
}

function libraryAbsPath(itemOrPath) {
  const relPath = typeof itemOrPath === "string" ? itemOrPath : itemOrPath?.path;
  if (!relPath) throw Object.assign(new Error("Library item has no file path."), { statusCode: 500 });
  return safeJoin(LIBRARY_ROOT, relPath);
}

function libraryAnalysisAbsPath(item) {
  const proxyPath = item?.analysisProxy?.path || item?.metadata?.analysisProxy?.path;
  if (proxyPath) return libraryAbsPath(proxyPath);
  return libraryAbsPath(item);
}

async function listLibraryItems() {
  const manifest = await readLibrary();
  return manifest.items
    .slice()
    .sort((a, b) => String(b.lastUsedAt || b.createdAt).localeCompare(String(a.lastUsedAt || a.createdAt)));
}

async function getLibraryItem(id) {
  const manifest = await readLibrary();
  return manifest.items.find((item) => item.id === id) || null;
}

async function getLibraryItemByHash(hash) {
  if (!isSha256(hash)) return null;
  const manifest = await readLibrary();
  return manifest.items.find((item) => item.hash === hash) || null;
}

async function registerLibraryBuffer({ buffer, originalName, type }) {
  if (!Buffer.isBuffer(buffer)) throw Object.assign(new Error("Expected upload buffer."), { statusCode: 400 });
  const safeName = sanitizeFileName(originalName || "media");
  const ext = path.extname(safeName) || ".bin";
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "framecut-ingest-"));
  const tmpInput = path.join(tmpDir, `upload${ext}`);
  try {
    await fs.writeFile(tmpInput, buffer);
    return await ingestLibraryMedia({
      inputPath: tmpInput,
      originalName: safeName,
      type
    });
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function registerLibraryFile({ file, originalName, type }) {
  const absSource = path.resolve(String(file || ""));
  const stat = await fs.stat(absSource).catch(() => null);
  if (!stat?.isFile()) throw Object.assign(new Error("Local path does not point to a file."), { statusCode: 400 });
  return ingestLibraryMedia({
    inputPath: absSource,
    originalName: originalName || path.basename(absSource),
    type
  });
}

async function ingestLibraryMedia({ inputPath, originalName, type }) {
  const resolvedPath = path.resolve(String(inputPath || ""));
  const inflightKey = `${type}:${resolvedPath}`;
  if (ingestInflight.has(inflightKey)) {
    logger.info("transcoding library ingest deduped (in-flight)", {
      name: originalName || path.basename(resolvedPath),
      type,
      inputPath: resolvedPath
    });
    return ingestInflight.get(inflightKey);
  }

  const job = ingestLibraryMediaInner({
    inputPath: resolvedPath,
    originalName,
    type
  });
  ingestInflight.set(inflightKey, job);
  try {
    return await job;
  } finally {
    ingestInflight.delete(inflightKey);
  }
}

async function ingestLibraryMediaInner({ inputPath, originalName, type }) {
  const safeName = sanitizeFileName(originalName || path.basename(inputPath) || "media");

  if (type === "caption") {
    const { hash, size } = await sha256File(inputPath);
    const existing = await getLibraryItemByHash(hash);
    if (existing) {
      await touchLibraryItem(existing.id);
      return { item: existing, existing: true };
    }
    const item = makeLibraryItem({ hash, size, originalName: safeName, type });
    const absPath = libraryAbsPath(item);
    await ensureDir(path.dirname(absPath));
    await fs.copyFile(inputPath, absPath);
    await addLibraryItem(item);
    return { item, existing: false };
  }

  if (!["video", "music"].includes(type)) {
    throw Object.assign(new Error(`Unsupported library media type: ${type}`), { statusCode: 400 });
  }

  logger.info("transcoding library ingest", { name: safeName, type, inputPath });
  const normalized = await normalizeMediaToNative(inputPath, type);
  try {
    const { hash, size } = await sha256File(normalized.outputPath);
    const existing = await getLibraryItemByHash(hash);
    if (existing) {
      await touchLibraryItem(existing.id);
      return { item: existing, existing: true };
    }

    const item = makeLibraryItem({ hash, size, originalName: safeName, type });
    const absPath = libraryAbsPath(item);
    await ensureDir(path.dirname(absPath));
    await fs.copyFile(normalized.outputPath, absPath);

    const storedMeta = await probeMedia(absPath);
    item.metadata = {
      ...storedMeta,
      ingest: {
        ...ingestMetadataExtras(normalized.sourceMeta),
        originalName: safeName,
        transcodedAt: nowIso()
      }
    };

    await addLibraryItem(item);

    logger.info("library ingest stored native media", {
      id: item.id,
      type,
      hash: hash.slice(0, 16),
      size,
      width: storedMeta.width,
      height: storedMeta.height,
      fps: storedMeta.fps
    });

    return { item, existing: false };
  } finally {
    await normalized.cleanup();
  }
}

function nativeExtensionForType(type, originalName = "media") {
  if (type === "video") return NATIVE_VIDEO_EXT;
  if (type === "music") return NATIVE_AUDIO_EXT;
  return path.extname(sanitizeFileName(originalName)).toLowerCase() || "";
}

function makeLibraryItem({ hash, size, originalName, type }) {
  const safeName = sanitizeFileName(originalName || "media");
  const ext = nativeExtensionForType(type, safeName);
  const createdAt = nowIso();
  return {
    id: `lib_${hash.slice(0, 16)}`,
    hash,
    type,
    name: safeName,
    originalName: safeName,
    path: path.join("files", `${hash}${ext}`),
    size,
    createdAt,
    updatedAt: createdAt,
    lastUsedAt: createdAt,
    metadata: {},
    analysis: {},
    markups: [],
    lastAnalysisKey: null
  };
}

async function addLibraryItem(item) {
  const manifest = await readLibrary();
  if (!manifest.items.some((existing) => existing.id === item.id || existing.hash === item.hash)) {
    manifest.items.push(item);
  }
  await writeLibrary(manifest);
}

async function touchLibraryItem(id) {
  const manifest = await readLibrary();
  const item = manifest.items.find((entry) => entry.id === id);
  if (!item) return null;
  item.lastUsedAt = nowIso();
  item.updatedAt = nowIso();
  await writeLibrary(manifest);
  return item;
}

async function updateLibraryMetadata(id, metadata) {
  const manifest = await readLibrary();
  const item = manifest.items.find((entry) => entry.id === id);
  if (!item) return null;
  item.metadata = { ...(item.metadata || {}), ...(metadata || {}) };
  item.updatedAt = nowIso();
  await writeLibrary(manifest);
  return item;
}

async function updateLibraryAnalysis(id, key, analysis) {
  const manifest = await readLibrary();
  const item = manifest.items.find((entry) => entry.id === id);
  if (!item) return null;
  item.analysis = item.analysis || {};
  item.analysis[key] = {
    ...analysis,
    analyzedAt: analysis.analyzedAt || nowIso()
  };
  item.lastAnalysisKey = key;
  item.updatedAt = nowIso();
  item.lastUsedAt = nowIso();
  await writeLibrary(manifest);
  return item;
}

async function updateLibraryAnalysisStatus(id, patch = {}) {
  const manifest = await readLibrary();
  const item = manifest.items.find((entry) => entry.id === id);
  if (!item) return null;
  const previous = item.analysisStatus || {};
  item.analysisStatus = {
    ...previous,
    ...patch,
    updatedAt: nowIso()
  };
  item.updatedAt = nowIso();
  await writeLibrary(manifest);
  return item;
}

async function ensureAnalysisProxy(itemId, options = {}) {
  await ensureDir(PROXIES_ROOT);
  const item = await getLibraryItem(itemId);
  if (!item) throw Object.assign(new Error("Library source not found."), { statusCode: 404 });
  if (item.type !== "video") return { item, path: item.path, absPath: libraryAbsPath(item), usedProxy: false };

  const meta = item.metadata || {};
  const width = Number(meta.width || 0);
  const height = Number(meta.height || 0);
  const fps = Number(meta.fps || 0);
  const size = Number(item.size || 0);
  const maxSide = Number(options.maxSide || 1280);
  const maxFps = Number(options.maxFps || 30);
  const sizeThreshold = Number(options.sizeThreshold || 700 * 1024 * 1024);
  const needsProxy = Math.max(width, height) > maxSide || fps > maxFps + 0.5 || size > sizeThreshold;
  if (!needsProxy) return { item, path: item.path, absPath: libraryAbsPath(item), usedProxy: false };

  const key = `${item.hash.slice(0, 16)}_${maxSide}p_${maxFps}fps`;
  const relPath = path.join("proxies", `${key}.mp4`);
  const absPath = path.join(LIBRARY_ROOT, relPath);
  const already = await fs.stat(absPath).then((st) => st.isFile() && st.size > 32 * 1024).catch(() => false);
  if (!already) {
    await updateLibraryAnalysisStatus(item.id, {
      state: "running",
      phase: "proxy",
      message: `Creating ${maxSide}px analysis proxy`,
      retryOnStartup: true
    });
    logger.info("analysis proxy generating", { itemId: item.id, name: item.name, width, height, fps, size, relPath });
    const vf = `scale='if(gte(iw,ih),min(${maxSide},iw),-2)':'if(gte(ih,iw),min(${maxSide},ih),-2)',fps=${maxFps}`;
    await runCommand("ffmpeg", [
      "-hide_banner",
      "-nostdin",
      "-i", libraryAbsPath(item),
      "-vf", vf,
      "-map", "0:v:0",
      "-an",
      "-c:v", "libx264",
      "-preset", "veryfast",
      "-crf", "25",
      "-movflags", "+faststart",
      "-y",
      absPath
    ], {
      timeoutMs: Math.max(180000, Math.min(1800000, Number(meta.duration || 0) * 14000 || 420000)),
      maxBuffer: 32 * 1024 * 1024
    });
    logger.info("analysis proxy generated", { itemId: item.id, relPath });
  }

  const manifest = await readLibrary();
  const target = manifest.items.find((entry) => entry.id === item.id);
  if (target) {
    target.analysisProxy = {
      path: relPath,
      maxSide,
      maxFps,
      sourceWidth: width || null,
      sourceHeight: height || null,
      sourceFps: fps || null,
      createdAt: target.analysisProxy?.createdAt || nowIso()
    };
    target.metadata = {
      ...(target.metadata || {}),
      analysisProxy: target.analysisProxy
    };
    target.updatedAt = nowIso();
    await writeLibrary(manifest);
  }
  const fresh = await getLibraryItem(item.id);
  return { item: fresh || item, path: relPath, absPath, usedProxy: true };
}

async function createLibraryMarkup(id, input = {}) {
  const manifest = await readLibrary();
  const item = manifest.items.find((entry) => entry.id === id);
  if (!item) return null;
  item.markups = Array.isArray(item.markups) ? item.markups : [];
  const createdAt = nowIso();
  const markup = normalizeMarkup({
    id: createId("mk"),
    name: input.name || "New markup",
    description: input.description || "",
    tags: input.tags || [],
    segments: input.segments || [],
    createdAt,
    updatedAt: createdAt
  }, item);
  item.markups.push(markup);
  item.updatedAt = nowIso();
  await writeLibrary(manifest);
  return { item, markup };
}

async function updateLibraryMarkup(id, markupId, input = {}) {
  const manifest = await readLibrary();
  const item = manifest.items.find((entry) => entry.id === id);
  if (!item) return null;
  item.markups = Array.isArray(item.markups) ? item.markups : [];
  const index = item.markups.findIndex((markup) => markup.id === markupId);
  if (index === -1) return null;
  const existing = item.markups[index];
  item.markups[index] = normalizeMarkup({
    ...existing,
    ...input,
    id: existing.id,
    createdAt: existing.createdAt || nowIso(),
    updatedAt: nowIso()
  }, item);
  item.updatedAt = nowIso();
  await writeLibrary(manifest);
  return { item, markup: item.markups[index] };
}

async function deleteLibraryMarkup(id, markupId) {
  const manifest = await readLibrary();
  const item = manifest.items.find((entry) => entry.id === id);
  if (!item) return null;
  item.markups = Array.isArray(item.markups) ? item.markups : [];
  const before = item.markups.length;
  item.markups = item.markups.filter((markup) => markup.id !== markupId);
  if (item.markups.length === before) return null;
  item.updatedAt = nowIso();
  await writeLibrary(manifest);
  return item;
}

function getLibraryAnalysis(item, key) {
  if (!item?.analysis || !key) return null;
  return item.analysis[key] || null;
}

function latestLibraryAnalysis(item) {
  if (!item?.analysis) return null;
  if (item.lastAnalysisKey && item.analysis[item.lastAnalysisKey]) return item.analysis[item.lastAnalysisKey];
  const keys = Object.keys(item.analysis);
  return keys.length ? item.analysis[keys[keys.length - 1]] : null;
}

function libraryItemToProjectAsset(project, item, options = {}) {
  const type = options.type || item.type;
  const importedAt = nowIso();
  const asset = {
    id: options.id || createId(type.slice(0, 3)),
    projectId: project.id,
    libraryId: item.id,
    hash: item.hash,
    type,
    name: sanitizeFileName(options.name || item.name || item.originalName || "media"),
    originalName: item.originalName || item.name || "media",
    libraryPath: item.path,
    external: false,
    importedAt
  };
  if (options.forAssetId) asset.forAssetId = options.forAssetId;
  Object.assign(asset, item.metadata || {});
  applyLibraryAnalysis(asset, latestLibraryAnalysis(item));
  const tags = deriveContentTags(item);
  if (tags.length) asset.contentTags = tags;

  // Precise per-tag timelines for "each tag on its own timeline"
  let gt = asset.genreTimelines;
  if (!gt || Object.keys(gt).length === 0) {
    const autoM = getAutoGenreMarkup(item);
    if (autoM) {
      gt = buildGenreTimelines(autoM, Number(item?.metadata?.duration || 0));
    }
  }
  if (gt && Object.keys(gt).length) asset.genreTimelines = gt;

  return asset;
}

function applyLibraryAnalysis(asset, analysis) {
  if (!asset || !analysis) return asset;
  if (Array.isArray(analysis.captions)) asset.captions = structuredCloneSafe(analysis.captions);
  if (analysis.sourceAudio) asset.sourceAudio = structuredCloneSafe(analysis.sourceAudio);
  if (Array.isArray(analysis.sceneCuts)) asset.sceneCuts = structuredCloneSafe(analysis.sceneCuts);
  if (Array.isArray(analysis.segments)) {
    asset.segments = analysis.segments.map((segment, index) => ({
      ...structuredCloneSafe(segment),
      id: `${asset.id}_seg_${String(index).padStart(4, "0")}`,
      assetId: asset.id,
      assetName: asset.name,
      order: index
    }));
  }
  if (Array.isArray(analysis.beats)) asset.beats = structuredCloneSafe(analysis.beats);
  if (Array.isArray(analysis.waveform)) asset.waveform = structuredCloneSafe(analysis.waveform);
  if (analysis.tempo != null) asset.tempo = analysis.tempo;
  if (Array.isArray(analysis.contentTags)) asset.contentTags = structuredCloneSafe(analysis.contentTags);
  if (analysis.genreTimelines || analysis.timelines) {
    asset.genreTimelines = structuredCloneSafe(analysis.genreTimelines || analysis.timelines);
  }
  if (analysis.analyzedAt) asset.analyzedAt = analysis.analyzedAt;
  if (analysis.analysisKey) asset.analysisKey = analysis.analysisKey;
  return asset;
}

function makeReusableAnalysis(asset, extras = {}) {
  return {
    analysisKey: asset.analysisKey || extras.analysisKey || null,
    captions: structuredCloneSafe(asset.captions || []),
    sourceAudio: structuredCloneSafe(asset.sourceAudio || null),
    sceneCuts: structuredCloneSafe(asset.sceneCuts || []),
    segments: (asset.segments || []).map((segment) => ({
      ...structuredCloneSafe(segment),
      assetId: null,
      assetName: null
    })),
    beats: structuredCloneSafe(asset.beats || []),
    waveform: structuredCloneSafe(asset.waveform || []),
    tempo: asset.tempo ?? null,
    contentTags: structuredCloneSafe(asset.contentTags || []),
    genreTimelines: structuredCloneSafe(asset.genreTimelines || asset.timelines || {}),
    captionReports: structuredCloneSafe(extras.captionReports || []),
    analyzedAt: asset.analyzedAt || nowIso()
  };
}

function publicLibraryItem(item) {
  const markups = Array.isArray(item.markups) ? item.markups : [];
  return {
    id: item.id,
    hash: item.hash,
    type: item.type,
    name: item.name,
    originalName: item.originalName,
    size: item.size,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    lastUsedAt: item.lastUsedAt,
    analyzed: Boolean(item.lastAnalysisKey),
    duration: item.metadata?.duration,
    width: item.metadata?.width,
    height: item.metadata?.height,
    hasAudio: item.metadata?.hasAudio,
    hasVideo: item.metadata?.hasVideo,
    tempo: latestLibraryAnalysis(item)?.tempo ?? item.metadata?.tempo ?? null
    ,
    analysisStatus: item.analysisStatus || null,
    analysisProxy: item.analysisProxy || item.metadata?.analysisProxy || null,
    markupCount: markups.length,
    segmentCount: markups.reduce((sum, markup) => sum + (Array.isArray(markup.segments) ? markup.segments.length : 0), 0),
    timelineTagCount: markups.reduce((sum, m) => sum + (m.timelines ? Object.keys(m.timelines).length : 0), 0),
    tags: [...new Set(markups.flatMap((markup) => markup.tags || []))].slice(0, 16),
    precutCount: item.precutSegments ? Object.values(item.precutSegments).reduce((n, arr) => n + (Array.isArray(arr) ? arr.length : 0), 0) : 0,
    timelineTags: (() => {
      const s = new Set();
      for (const m of markups) {
        if (m && m.timelines && typeof m.timelines === "object") {
          for (const k of Object.keys(m.timelines)) if (k) s.add(k);
        }
        for (const t of (m.tags || [])) if (t) s.add(t);
      }
      return [...s].slice(0, 64);
    })()
  };
}

function publicLibraryItemDetail(item) {
  const latest = latestLibraryAnalysis(item);
  return {
    ...publicLibraryItem(item),
    markups: (Array.isArray(item.markups) ? item.markups : []).map((markup) => normalizeMarkup(markup, item)),
    metadata: structuredCloneSafe(item.metadata || {}),
    analysisKeys: item.analysis ? Object.keys(item.analysis) : [],
    lastAnalysisKey: item.lastAnalysisKey || null,
    latestAnalysis: latest ? {
      analysisKey: item.lastAnalysisKey || latest.analysisKey || null,
      analyzedAt: latest.analyzedAt || null,
      captionCount: Array.isArray(latest.captions) ? latest.captions.length : 0,
      captions: structuredCloneSafe(latest.captions || []),
      segmentCount: Array.isArray(latest.segments) ? latest.segments.length : 0
    } : null,
    precutSegments: item.precutSegments || {}
  };
}

function normalizeMarkup(markup, item) {
  const duration = Number(item?.metadata?.duration || 0);
  const createdAt = markup.createdAt || nowIso();
  return {
    id: String(markup.id || createId("mk")),
    name: String(markup.name || "Untitled markup").trim().slice(0, 120) || "Untitled markup",
    description: String(markup.description || "").slice(0, 2000),
    tags: normalizeTags(markup.tags),
    segments: normalizeSegments(markup.segments, duration),
    timelines: normalizeTimelines(markup.timelines, duration),
    createdAt,
    updatedAt: markup.updatedAt || createdAt
  };
}

function normalizeSegments(segments, duration) {
  const safeDuration = Number(duration || 0);
  return (Array.isArray(segments) ? segments : [])
    .map((segment) => {
      const start = Math.max(0, Number(segment.start || 0));
      const maxEnd = safeDuration > 0 ? safeDuration : Number.MAX_SAFE_INTEGER;
      const end = Math.min(maxEnd, Math.max(start + 0.01, Number(segment.end || start + 1)));
      return {
        id: String(segment.id || createId("seg")),
        start: round(start, 3),
        end: round(end, 3),
        label: String(segment.label || "").trim().slice(0, 160),
        annotation: String(segment.annotation || "").slice(0, 4000),
        tags: normalizeTags(segment.tags),
        confidence: typeof segment.confidence === 'number' ? Math.max(0, Math.min(1, segment.confidence)) : undefined
      };
    })
    .filter((segment) => {
      if (typeof segment.confidence === 'number' && segment.confidence < MIN_ANNOTATION_CONFIDENCE) return false;
      return segment.end > segment.start;
    })
    .sort((a, b) => a.start - b.start);
}

function normalizeTags(tags) {
  const source = Array.isArray(tags) ? tags : String(tags || "").split(",");
  return [...new Set(source
    .map((tag) => normalizeTagName(tag))
    .filter(Boolean))]
    .slice(0, 32);
}

const MIN_ANNOTATION_CONFIDENCE = 0.8;

function normalizeTagName(rawTag) {
  let tag = String(rawTag || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64);
  if (!tag) return "";

  if (GENERIC_ACTIVITY_TAGS.has(tag)) return "";

  const actionPrefix = tag.match(/^(?:action|activity)[-_](.+)$/);
  if (actionPrefix) {
    tag = actionPrefix[1];
    if (GENERIC_ACTIVITY_TAGS.has(tag)) return "";
  }

  if (CANONICAL_ACTIVITY_TAG_SET.has(tag)) return tag.slice(0, 48);
  const underscore = tag.replace(/-/g, "_");
  if (CANONICAL_ACTIVITY_TAG_SET.has(underscore)) return underscore.slice(0, 48);

  return tag.slice(0, 48);
}

function normalizeTimelines(timelines, duration) {
  const safeDuration = Number(duration || 0);
  const maxEnd = safeDuration > 0 ? safeDuration : Number.MAX_SAFE_INTEGER;
  const out = {};
  if (!timelines || typeof timelines !== "object") return out;
  for (const [rawTag, intervals] of Object.entries(timelines)) {
    const tag = normalizeTagName(rawTag);
    if (!tag || !Array.isArray(intervals)) continue;
    let clean = intervals
      .map((iv) => {
        const start = Math.max(0, Number(iv.start || iv.from || 0));
        const end = Math.min(maxEnd, Math.max(start + 0.01, Number(iv.end || iv.to || start + 1)));
        const conf = typeof iv.confidence === 'number' ? Math.max(0, Math.min(1, iv.confidence)) : undefined;
        const res = { start: round(start, 3), end: round(end, 3) };
        if (conf !== undefined) res.confidence = conf;
        return res;
      })
      .filter((iv) => iv.end > iv.start)
      .sort((a, b) => a.start - b.start);
    // Filter low-confidence annotations by default (user request: only accept > 80%)
    clean = clean.filter(iv => typeof iv.confidence !== 'number' || iv.confidence >= MIN_ANNOTATION_CONFIDENCE);
    clean = dedupeTimelineIntervals(clean);
    // Note (user request): we do *not* auto-merge adjacent same-tag intervals here.
    // The request to merge was for the flat overall sequence. With per-category lanes
    // it no longer applies. We show the intervals as the captioner produced them.
    if (clean.length) {
      out[tag] = dedupeTimelineIntervals([...(out[tag] || []), ...clean]);
    }
  }
  return out;
}

/**
 * Derive per-tag precise timelines from a markup's explicit timelines or by grouping its segments.
 * This gives "each tag on its own timeline" for precise time-domain control.
 */
function buildGenreTimelines(markupOrSegments, duration = 0) {
  const out = {};
  let sourceTimelines = null;
  let sourceSegments = null;

  if (markupOrSegments && typeof markupOrSegments === "object") {
    if (markupOrSegments.timelines) sourceTimelines = markupOrSegments.timelines;
    if (Array.isArray(markupOrSegments.segments)) sourceSegments = markupOrSegments.segments;
    if (Array.isArray(markupOrSegments)) sourceSegments = markupOrSegments; // direct segments array
  }

  // Prefer explicit timelines
  if (sourceTimelines) {
    const norm = normalizeTimelines(sourceTimelines, duration);
    Object.assign(out, norm);
  }

  // Also / fallback: group segments by their tags
  if (sourceSegments) {
    const byTag = {};
    for (const seg of sourceSegments) {
      const s = Number(seg.start || 0);
      const e = Number(seg.end || s + 1);
      if (!(e > s)) continue;
      const segConf = typeof seg.confidence === 'number' ? seg.confidence : undefined;
      if (segConf !== undefined && segConf < MIN_ANNOTATION_CONFIDENCE) continue; // default: only high-conf annotations
      const tgs = Array.isArray(seg.tags) ? seg.tags : [];
      for (const tg of tgs) {
        const tag = normalizeTagName(tg);
        if (!tag) continue;
        if (!byTag[tag]) byTag[tag] = [];
        const iv = { start: round(s, 3), end: round(e, 3) };
        if (segConf !== undefined) iv.confidence = segConf;
        byTag[tag].push(iv);
      }
    }
    for (const [tag, ivs] of Object.entries(byTag)) {
      if (!out[tag]) out[tag] = [];
      out[tag].push(...ivs);
      // merge simple overlaps later if needed; for now keep and sort unique
      out[tag] = out[tag].sort((a,b)=>a.start-b.start);
    }
  }

  // de-dup per tag (simple non-overlapping)
  for (const tag of Object.keys(out)) {
    out[tag] = dedupeTimelineIntervals(out[tag]);
  }
  // We intentionally do not auto-merge adjacent same-tag intervals at the per-tag timeline level.
  // Per user clarification: "when I asked to merge adjacent categories I meant in the whole
  // sequence; after splitting into lanes this has no sense anymore".
  // We preserve exactly the intervals coming from the captioner’s logical segmentation.
  return out;
}

function dedupeTimelineIntervals(intervals, tolerance = 0.05) {
  const clean = (Array.isArray(intervals) ? intervals : [])
    .filter((iv) => iv && Number(iv.end) > Number(iv.start))
    .map((iv) => ({
      ...iv,
      start: round(iv.start, 3),
      end: round(iv.end, 3)
    }))
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const out = [];
  for (const iv of clean) {
    const duplicate = out.find((existing) =>
      Math.abs(existing.start - iv.start) <= tolerance &&
      Math.abs(existing.end - iv.end) <= tolerance
    );
    if (duplicate) {
      if (typeof iv.confidence === "number") {
        duplicate.confidence = typeof duplicate.confidence === "number"
          ? Math.max(duplicate.confidence, iv.confidence)
          : iv.confidence;
      }
      continue;
    }
    out.push(iv);
  }
  return out;
}

function sha256Buffer(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fsSync.createReadStream(file);
    let size = 0;
    stream.on("data", (chunk) => {
      size += chunk.length;
      hash.update(chunk);
    });
    stream.on("error", reject);
    stream.on("end", () => resolve({ hash: hash.digest("hex"), size }));
  });
}

function isSha256(value) {
  return /^[a-f0-9]{64}$/i.test(String(value || ""));
}

function structuredCloneSafe(value) {
  if (value == null) return value;
  return JSON.parse(JSON.stringify(value));
}

function getAutoGenreMarkup(item) {
  if (!item) return null;
  const ms = Array.isArray(item.markups) ? item.markups : [];
  let m = ms.find((x) => x.name === "Auto: semantic content tags");
  if (m) return m;
  m = ms.find((x) => /auto.*(semantic|theme|content|tag)/i.test(String(x.name || "")));
  return m || null;
}

function deriveContentTags(item) {
  const m = getAutoGenreMarkup(item);
  if (m && Array.isArray(m.tags) && m.tags.length) return [...m.tags];
  // fallback: aggregate tags from any markups (manual genre annotations count too)
  const agg = new Set();
  for (const mu of (Array.isArray(item?.markups) ? item.markups : [])) {
    for (const t of (mu.tags || [])) agg.add(t);
  }
  return [...agg].slice(0, 24);
}

async function upsertAutoGenreMarkup(id, data = {}) {
  const manifest = await readLibrary();
  const item = manifest.items.find((entry) => entry.id === id);
  if (!item) return null;
  item.markups = Array.isArray(item.markups) ? item.markups : [];
  const AUTO_NAME = "Auto: semantic content tags";
  const now = nowIso();
  const incomingTags = normalizeTags(data.tags || data.genres || data.contentTags || []);
  const dur = Number(item.metadata?.duration || 0);
  const incomingSegments = normalizeSegments(data.segments || [], dur);
  const incomingTimelines = normalizeTimelines(data.timelines || {}, dur);
  let existingIdx = item.markups.findIndex((m) => m.name === AUTO_NAME);
  if (existingIdx === -1) {
    existingIdx = item.markups.findIndex((m) => /auto.*(semantic|theme|content|tag)/i.test(String(m.name || "")));
  }
  if (existingIdx >= 0) {
    const ex = item.markups[existingIdx];
    const mergedTags = [...new Set([...(ex.tags || []), ...incomingTags])];
    // merge timelines per tag (union of intervals)
    const mergedTimelines = { ...(ex.timelines || {}) };
    for (const [tag, ivs] of Object.entries(incomingTimelines || {})) {
      if (!mergedTimelines[tag]) mergedTimelines[tag] = [];
      mergedTimelines[tag].push(...ivs);
      // simple sort + de-overlap
      mergedTimelines[tag] = mergedTimelines[tag].sort((a,b)=>a.start-b.start);
    }
    item.markups[existingIdx] = normalizeMarkup({
      ...ex,
      tags: mergedTags,
      segments: incomingSegments.length ? incomingSegments : (ex.segments || []),
      timelines: mergedTimelines,
      description: data.description || ex.description || "Auto-detected semantic content tags from filename, sidecars, or external classifier. Safe to edit or delete.",
      updatedAt: now
    }, item);
  } else {
    const markup = normalizeMarkup({
      id: createId("mk"),
      name: AUTO_NAME,
      description: data.description || "Auto-detected semantic content tags from filename, sidecars, or external classifier. Safe to edit or delete.",
      tags: incomingTags,
      segments: incomingSegments,
      timelines: incomingTimelines,
      createdAt: now,
      updatedAt: now
    }, item);
    item.markups.push(markup);
  }
  item.updatedAt = now;
  await writeLibrary(manifest);
  return item;
}

/**
 * Remove a tag (and all its timeline intervals) from a specific markup on a library item.
 * Cleans .tags list, .timelines[key], and strips the tag from any segments' tags (falling back to "unclassified" if a segment loses all tags).
 * This enables manual curation of auto (or any) tag data from timeline viz or search results.
 */
async function removeTagFromMarkup(id, markupId, tagToRemove) {
  const manifest = await readLibrary();
  const item = manifest.items.find((entry) => entry.id === id);
  if (!item) return null;
  item.markups = Array.isArray(item.markups) ? item.markups : [];
  const index = item.markups.findIndex((m) => m.id === markupId);
  if (index === -1) return null;

  const m = item.markups[index];
  const tag = String(tagToRemove || "").trim().toLowerCase().replace(/\s+/g, "-").slice(0, 48);
  if (!tag) return { item };

  // strip from top-level tags
  if (Array.isArray(m.tags)) {
    m.tags = m.tags.filter((t) => t !== tag);
  }

  // drop the timeline lane entirely
  if (m.timelines && typeof m.timelines === "object" && m.timelines[tag]) {
    delete m.timelines[tag];
  }

  // clean segments: remove tag from their tag arrays
  if (Array.isArray(m.segments)) {
    for (const seg of m.segments) {
      if (Array.isArray(seg.tags)) {
        seg.tags = seg.tags.filter((t) => t !== tag);
        if (seg.tags.length === 0) {
          seg.tags = ["unclassified"];
        }
      }
    }
  }

  item.markups[index] = normalizeMarkup(m, item);
  item.updatedAt = nowIso();
  await writeLibrary(manifest);
  return item;
}

/** Convenience: remove from the "Auto: semantic content tags" markup if present. */
async function removeTagFromAutoGenreMarkup(id, tag) {
  const manifest = await readLibrary();
  const item = manifest.items.find((entry) => entry.id === id);
  if (!item) return null;
  item.markups = Array.isArray(item.markups) ? item.markups : [];
  const auto = getAutoGenreMarkup(item);
  if (!auto || !auto.id) return null;
  return removeTagFromMarkup(id, auto.id, tag);
}

/**
 * Remove one specific interval from a tag's timeline in the Auto markup.
 * Matches approximately (within tolerance) so floating point from UI is safe.
 * If the tag ends up with no intervals, the key is dropped.
 * Also attempts to strip matching segments.
 */
async function removeIntervalFromAuto(id, tag, approxStart, approxEnd, tolerance = 0.25) {
  const manifest = await readLibrary();
  const item = manifest.items.find((entry) => entry.id === id);
  if (!item) return null;

  item.markups = Array.isArray(item.markups) ? item.markups : [];
  const autoIdx = item.markups.findIndex((m) => m.name === "Auto: semantic content tags" || /auto.*(semantic|theme|content|tag)/i.test(String(m.name || "")));
  if (autoIdx < 0) return null;

  const m = item.markups[autoIdx];
  const normTag = String(tag || "").trim().toLowerCase().replace(/\s+/g, "-").slice(0, 48);
  if (!normTag || !m.timelines || !Array.isArray(m.timelines[normTag])) return item;

  const targetS = Number(approxStart) || 0;
  const targetE = Number(approxEnd) || targetS + 1;
  const tol = Number(tolerance) || 0.25;

  let removed = false;
  m.timelines[normTag] = (m.timelines[normTag] || []).filter((iv) => {
    const match = Math.abs(Number(iv.start) - targetS) <= tol && Math.abs(Number(iv.end) - targetE) <= tol;
    if (match) removed = true;
    return !match;
  });

  if (m.timelines[normTag].length === 0) {
    delete m.timelines[normTag];
  }

  // best effort: remove or untag matching segments
  if (Array.isArray(m.segments)) {
    m.segments = m.segments.filter((seg) => {
      const sMatch = Math.abs(Number(seg.start) - targetS) <= tol && Math.abs(Number(seg.end) - targetE) <= tol;
      if (!sMatch) return true;
      if (Array.isArray(seg.tags)) {
        seg.tags = seg.tags.filter((t) => t !== normTag);
        if (seg.tags.length === 0) seg.tags = ["unclassified"];
        return true; // keep the segment but cleaned
      }
      return false; // if no tags concept, drop exact match
    });
  }

  item.markups[autoIdx] = normalizeMarkup(m, item);
  item.updatedAt = nowIso();
  await writeLibrary(manifest);
  return item;
}

/**
 * Pre-cut a specific [start, end] phase from a library video into a small standalone mp4.
 * Stored under data/library/segments/ for fast on-demand loading in UI (squares, segmented view, multi-players).
 * Uses fast re-encode (ultrafast) so it doesn't take forever; falls back to stream copy.
 * Records the relative path in the item's precutSegments so we can serve + avoid re-work.
 * "on demand" - only generated when first requested for a phase.
 */
async function sourceHasAudio(item, absSource) {
  if (item?.metadata && item.metadata.hasAudio != null) return Boolean(item.metadata.hasAudio);
  try {
    const meta = await probeMedia(absSource);
    return Boolean(meta.hasAudio);
  } catch {
    return false;
  }
}

function buildPrecutEncodeArgs({ absSource, absOut, start, duration, hasAudio }) {
  const args = [
    "-ss", start.toFixed(3),
    "-i", absSource,
    "-t", duration.toFixed(3),
    "-c:v", "libx264",
    "-preset", "ultrafast",
    "-crf", "23"
  ];
  if (hasAudio) {
    args.push("-c:a", "aac", "-b:a", "96k");
  } else {
    args.push("-an");
  }
  args.push("-movflags", "+faststart", "-avoid_negative_ts", "1", "-y", absOut);
  return args;
}

function buildPrecutCopyArgs({ absSource, absOut, start, duration, hasAudio }) {
  const args = [
    "-ss", start.toFixed(3),
    "-i", absSource,
    "-t", duration.toFixed(3)
  ];
  if (hasAudio) {
    args.push("-c", "copy");
  } else {
    args.push("-c:v", "copy", "-an");
  }
  args.push("-avoid_negative_ts", "1", "-y", absOut);
  return args;
}

async function generatePrecutSegment({ item, itemId, absSource, absOut, relPath, rawTag, start, end, hasAudio }) {
  const dur = end - start;
  logger.info("precut generating", { itemId, item: item.name, tag: rawTag, start, end, relPath, hasAudio });

  const encodeArgs = buildPrecutEncodeArgs({
    absSource,
    absOut,
    start,
    duration: dur,
    hasAudio
  });

  try {
    await runCommand("ffmpeg", encodeArgs, { timeoutMs: 180000, maxBuffer: 32 * 1024 * 1024 });
    logger.info("precut generated", { relPath, itemId });
    return;
  } catch (err) {
    logger.warn("precut re-encode failed, trying stream copy fallback", {
      err: err.message,
      itemId,
      relPath,
      hasAudio
    });
  }

  const copyArgs = buildPrecutCopyArgs({
    absSource,
    absOut,
    start,
    duration: dur,
    hasAudio
  });

  try {
    await runCommand("ffmpeg", copyArgs, { timeoutMs: 120000 });
    logger.info("precut generated (copy fallback)", { relPath, itemId });
    return;
  } catch (copyErr) {
    await fs.unlink(absOut).catch(() => {});
    throw Object.assign(
      new Error(`Precut generation failed after encode and copy fallbacks: ${copyErr.message}`),
      { statusCode: 500, cause: copyErr }
    );
  }
}

async function ensurePrecutSegment(itemId, rawTag, start, end) {
  await ensureDir(SEGMENTS_ROOT);

  const item = await getLibraryItem(itemId);
  if (!item) throw Object.assign(new Error("Library item not found for precut"), { statusCode: 404 });

  const absSource = libraryAbsPath(item);
  const paths = computePrecutPaths(item, rawTag, start, end);
  const { relPath, absPath: absOut } = paths;
  const s = paths.start;
  const e = paths.end;

  const already = await fs.stat(absOut).then((st) => st.isFile() && st.size > 4096).catch(() => false);
  if (already) {
    await recordPrecut(itemId, rawTag, s, e, relPath);
    return { relPath, absPath: absOut, existed: true };
  }

  if (precutInflight.has(absOut)) {
    await precutInflight.get(absOut).catch(() => {});
    const afterWait = await fs.stat(absOut).then((st) => st.isFile() && st.size > 4096).catch(() => false);
    if (afterWait) {
      await recordPrecut(itemId, rawTag, s, e, relPath);
      return { relPath, absPath: absOut, existed: true };
    }
  }

  const hasAudio = await sourceHasAudio(item, absSource);
  const job = generatePrecutSegment({
    item,
    itemId,
    absSource,
    absOut,
    relPath,
    rawTag,
    start: s,
    end: e,
    hasAudio
  });
  precutInflight.set(absOut, job);
  try {
    await job;
  } finally {
    precutInflight.delete(absOut);
  }

  await recordPrecut(itemId, rawTag, s, e, relPath);
  return { relPath, absPath: absOut, existed: false };
}

async function recordPrecut(itemId, rawTag, start, end, relPath) {
  const manifest = await readLibrary();
  const item = manifest.items.find((entry) => entry.id === itemId);
  if (!item) return;

  const tag = String(rawTag || "").trim().toLowerCase().replace(/\s+/g, "-").slice(0, 48);
  if (!tag) return;

  item.precutSegments = item.precutSegments || {};
  if (!item.precutSegments[tag]) item.precutSegments[tag] = [];

  const roundedStart = round(start, 3);
  const roundedEnd = round(end, 3);

  const exists = item.precutSegments[tag].some(p =>
    Math.abs(p.start - roundedStart) < 0.15 && Math.abs(p.end - roundedEnd) < 0.15
  );
  if (!exists) {
    item.precutSegments[tag].push({
      start: roundedStart,
      end: roundedEnd,
      path: relPath
    });
  }
  item.updatedAt = nowIso();
  await writeLibrary(manifest);
}

function getPrecutForItem(item, tag, start, end, tol = 0.3) {
  if (!item || !item.precutSegments) return null;
  const list = item.precutSegments[tag] || item.precutSegments[String(tag).toLowerCase().replace(/\s+/g,"-")];
  if (!Array.isArray(list)) return null;
  const rs = Number(start), re = Number(end);
  return list.find(p => Math.abs(p.start - rs) <= tol && Math.abs(p.end - re) <= tol) || null;
}

/** Pure computation of the expected pre-cut file location (no IO, no generation). */
function computePrecutPaths(item, rawTag, start, end) {
  const s = Math.max(0, Number(start) || 0);
  const e = Math.max(s + 0.2, Number(end) || s + 1);
  const safeTag = sanitizeFileName(String(rawTag || "phase").replace(/[^a-z0-9_-]/gi, "_")).slice(0, 48);
  const key = `${item.hash.slice(0, 12)}_${safeTag}_${Math.floor(s * 1000)}_${Math.floor(e * 1000)}`;
  const relPath = path.join("segments", `${key}.mp4`);
  const absPath = path.join(LIBRARY_ROOT, relPath);
  return { relPath, absPath, start: round(s, 3), end: round(e, 3) };
}

function computeThumbnailPaths(item, rawTime = 0) {
  const time = Math.max(0, Number(rawTime) || 0);
  const key = `${item.hash.slice(0, 16)}_${Math.floor(time * 1000)}`;
  const relPath = path.join("thumbs", `${key}.jpg`);
  const absPath = path.join(LIBRARY_ROOT, relPath);
  return { relPath, absPath, time: round(time, 3) };
}

async function deleteLibraryItem(id) {
  const manifest = await readLibrary();
  const index = manifest.items.findIndex((entry) => entry.id === id);
  if (index === -1) return null;
  const item = manifest.items[index];

  const pathsToRemove = new Set();
  try {
    pathsToRemove.add(libraryAbsPath(item));
  } catch {}
  if (item.analysisProxy?.path) {
    try { pathsToRemove.add(libraryAbsPath(item.analysisProxy.path)); } catch {}
  }

  for (const rel of pathsToRemove) {
    await fs.rm(rel, { force: true }).catch(() => {});
  }

  const hashPrefix = String(item.hash || "").slice(0, 16);
  if (hashPrefix) {
    for (const root of [THUMBS_ROOT, SEGMENTS_ROOT, PROXIES_ROOT]) {
      const entries = await fs.readdir(root).catch(() => []);
      for (const name of entries) {
        if (name.startsWith(hashPrefix)) {
          await fs.rm(path.join(root, name), { force: true }).catch(() => {});
        }
      }
    }
  }

  manifest.items.splice(index, 1);
  await writeLibrary(manifest);
  logger.info("library item deleted", { id, name: item.name, type: item.type });
  return item;
}

async function ensureLibraryThumbnail(itemId, rawTime = 0) {
  await ensureDir(THUMBS_ROOT);
  const item = await getLibraryItem(itemId);
  if (!item) throw Object.assign(new Error("Library source not found."), { statusCode: 404 });
  if (item.type !== "video") throw Object.assign(new Error("Thumbnails are available for video sources only."), { statusCode: 404 });

  const paths = computeThumbnailPaths(item, rawTime);
  const already = await fs.stat(paths.absPath).then((st) => st.isFile() && st.size > 1024).catch(() => false);
  if (already) return { ...paths, existed: true };

  const absSource = libraryAbsPath(item);
  const args = [
    "-ss", paths.time.toFixed(3),
    "-i", absSource,
    "-frames:v", "1",
    "-vf", "scale='min(360,iw)':-2",
    "-q:v", "4",
    "-y",
    paths.absPath
  ];
  await runCommand("ffmpeg", args, { timeoutMs: 45000, maxBuffer: 8 * 1024 * 1024 });
  return { ...paths, existed: false };
}

module.exports = {
  LIBRARY_ROOT,
  applyLibraryAnalysis,
  createLibraryMarkup,
  deleteLibraryItem,
  deleteLibraryMarkup,
  ensureAnalysisProxy,
  getLibraryAnalysis,
  getLibraryItem,
  getLibraryItemByHash,
  initLibrary,
  latestLibraryAnalysis,
  libraryAbsPath,
  libraryAnalysisAbsPath,
  libraryItemToProjectAsset,
  listLibraryItems,
  makeReusableAnalysis,
  publicLibraryItem,
  publicLibraryItemDetail,
  ingestLibraryMedia,
  registerLibraryBuffer,
  registerLibraryFile,
  updateLibraryAnalysis,
  updateLibraryAnalysisStatus,
  updateLibraryMarkup,
  updateLibraryMetadata,
  upsertAutoGenreMarkup,
  getAutoGenreMarkup,
  deriveContentTags,
  buildGenreTimelines,
  normalizeTimelines,
  removeTagFromMarkup,
  removeTagFromAutoGenreMarkup,
  removeIntervalFromAuto,
  ensurePrecutSegment,
  ensureLibraryThumbnail,
  getPrecutForItem,
  computePrecutPaths,
  computeThumbnailPaths,
  MIN_ANNOTATION_CONFIDENCE
};
