const fs = require("fs/promises");
const path = require("path");
const http = require("http");
const { URL } = require("url");
const {
  createId,
  ensureDir,
  parseJsonBody,
  readRequestBody,
  round,
  safeJoin,
  sanitizeFileName,
  sendJson,
  sendText,
  streamFile
} = require("./lib/utils");

const { logger } = require("./lib/logger");

const {
  ROOT,
  assetAbsPath,
  createProject,
  getProject,
  initStore,
  listProjects,
  outputPath,
  projectDir,
  removeProject,
  saveProject,
  uploadPath
} = require("./lib/store");
const {
  analyzeAudioBeats,
  assetPublicFields,
  detectSceneCuts,
  inferAssetType,
  makeSegments,
  probeMedia
} = require("./lib/media");
const {
  applyLibraryAnalysis,
  createLibraryMarkup,
  deleteLibraryItem,
  deleteLibraryMarkup,
  deriveContentTags,
  buildGenreTimelines,
  getLibraryAnalysis,
  getLibraryItem,
  getLibraryItemByHash,
  initLibrary,
  libraryAbsPath,
  libraryItemToProjectAsset,
  MIN_ANNOTATION_CONFIDENCE,
  listLibraryItems,
  makeReusableAnalysis,
  publicLibraryItem,
  publicLibraryItemDetail,
  registerLibraryBuffer,
  registerLibraryFile,
  updateLibraryAnalysis,
  updateLibraryAnalysisStatus,
  updateLibraryMarkup,
  updateLibraryMetadata,
  upsertAutoGenreMarkup,
  removeTagFromMarkup,
  removeTagFromAutoGenreMarkup,
  removeIntervalFromAuto,
  ensurePrecutSegment,
  ensureAnalysisProxy,
  ensureLibraryThumbnail,
  getPrecutForItem,
  computePrecutPaths
} = require("./lib/library");
const { listCaptioners, runCaptioners } = require("./lib/captioners");
const { listMarkupers, runMarkupers, downscaleToCanonicalTags, computeCanonicalMatchQuality, CANONICAL_SCENE_TAGS } = require("./lib/markupers");
const { PRESETS, buildDraft } = require("./lib/builder");
const { buildDraftVariants, scoreTimelineFlow } = require("./lib/flow-score");
const { generateHooks, applyHookToTimeline, HOOK_STYLES } = require("./lib/hook-lab");
const { getJob, startRenderJob } = require("./lib/render");
const { buildProjectTagset, toggleProjectTag } = require("./lib/project-tagset");
const { listCaptionProfiles, resolveCaptionContext } = require("./lib/caption-profiles");

const PORT = Number(process.env.PORT || 5178);
const PUBLIC_ROOT = path.join(ROOT, "public");
const DEFAULT_LIBRARY_ANALYSIS_OPTIONS = Object.freeze({ sceneThreshold: 0.28, minSegmentLength: 0.8 });
const UPLOAD_LIMIT_BYTES = Math.max(256 * 1024 * 1024, Math.floor(Number(process.env.FRAMECUT_UPLOAD_LIMIT_GB || 3) * 1024 * 1024 * 1024));
const libraryAnalysisQueue = new Map();

function resolveLibraryCaptionContext(options = {}) {
  const fakeProject = {
    captioner: {
      profile: options.captionProfile || options.profile || "general",
      customInstructions: options.captionInstructions || options.instructions || ""
    },
    tagset: {}
  };
  return resolveCaptionContext(fakeProject, options);
}

async function main() {
  await initStore();
  await initLibrary();
  setTimeout(() => retryLibraryAnalysisOnStartup().catch((error) => {
    logger.warn("startup library analysis retry failed", { error: error.message });
  }), 1200);
  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      const statusCode = error.statusCode || 500;
      console.error(error);
      if (!res.headersSent && !res.writableEnded) {
        sendJson(res, statusCode, { error: error.message || "Internal server error" });
      } else if (!res.writableEnded) {
        res.end();
      }
    });
  });
  server.listen(PORT, () => {
    console.log(`FrameCut running at http://localhost:${PORT}  (logs: data/logs/  |  /api/logs for recent)`);
  });
}

async function handle(req, res) {
  const start = Date.now();
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const pathname = decodeURIComponent(url.pathname);
  const method = req.method;

  if (req.method === "OPTIONS") {
    res.writeHead(204, corsHeaders());
    res.end();
    return;
  }
  Object.entries(corsHeaders()).forEach(([key, value]) => res.setHeader(key, value));

  // Basic request logging (detailed for API)
  const isApi = pathname.startsWith("/api/");
  if (isApi) {
    logger.debug('API request', { method, path: pathname });
  }

  try {
    if (pathname.startsWith("/api/")) {
      await handleApi(req, res, url);
    } else if (pathname.startsWith("/media/")) {
      await handleMedia(req, res, pathname);
    } else if (pathname.startsWith("/library-media/")) {
      await handleLibraryMedia(req, res, pathname);
    } else if (pathname.startsWith("/library-thumb/")) {
      await handleLibraryThumb(req, res, url, pathname);
    } else if (pathname.startsWith("/library-precuts")) {
      await handleLibraryPrecut(req, res, pathname);
    } else if (pathname.startsWith("/outputs/")) {
      await handleOutput(req, res, pathname);
    } else {
      await serveStatic(req, res, pathname);
    }

    if (isApi) {
      const dur = Date.now() - start;
      logger.info('API response', { method, path: pathname, durationMs: dur });
    }
  } catch (error) {
    const dur = Date.now() - start;
    const statusCode = error.statusCode || 500;
    logger.error('Request error', {
      method,
      path: pathname,
      durationMs: dur,
      status: statusCode,
      error: error.message
    });
    if (!res.headersSent && !res.writableEnded) {
      sendJson(res, statusCode, { error: error.message || "Internal server error" });
    }
  }
}

function corsHeaders() {
  return {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET,POST,PUT,DELETE,OPTIONS",
    "access-control-allow-headers": "content-type,range"
  };
}

async function handleApi(req, res, url) {
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts[1] === "health") {
    sendJson(res, 200, { ok: true, ffmpeg: "required", time: new Date().toISOString() });
    return;
  }
  if (parts[1] === "logs" && req.method === "GET") {
    const limit = Math.min(500, parseInt(url.searchParams.get("limit") || "100", 10));
    const recent = logger.getRecent(limit);
    sendJson(res, 200, { logs: recent, level: logger.getLevel(), count: recent.length });
    return;
  }
  if (parts[1] === "captioners" && req.method === "GET") {
    sendJson(res, 200, { captioners: await listCaptioners() });
    return;
  }
  if (parts[1] === "markupers" && req.method === "GET") {
    sendJson(res, 200, { markupers: await listMarkupers() });
    return;
  }
  if (parts[1] === "presets" && req.method === "GET") {
    sendJson(res, 200, { presets: PRESETS });
    return;
  }
  if (parts[1] === "hook-styles" && req.method === "GET") {
    sendJson(res, 200, { styles: HOOK_STYLES.map((style) => ({ id: style.id, label: style.label, description: style.description })) });
    return;
  }
  if (parts[1] === "caption-profiles" && req.method === "GET") {
    sendJson(res, 200, { profiles: listCaptionProfiles() });
    return;
  }
  if (parts[1] === "library") {
    await handleLibraryApi(req, res, url);
    return;
  }
  if (parts[1] === "jobs" && req.method === "GET") {
    const job = getJob(parts[2]);
    if (!job) throw Object.assign(new Error("Job not found"), { statusCode: 404 });
    sendJson(res, 200, { job });
    return;
  }
  if (parts[1] !== "projects") {
    throw Object.assign(new Error("API route not found"), { statusCode: 404 });
  }

  if (parts.length === 2 && req.method === "GET") {
    sendJson(res, 200, { projects: await listProjects() });
    return;
  }
  if (parts.length === 2 && req.method === "POST") {
    const body = await parseJsonBody(req).catch(() => ({}));
    const project = await createProject(body.name || "Untitled cut");
    sendJson(res, 201, { project: publicProject(project) });
    return;
  }

  const projectId = parts[2];
  const project = await getProject(projectId);
  if (await migrateProjectAssetsToLibrary(project)) await saveProject(project);
  if (parts.length === 3 && req.method === "GET") {
    sendJson(res, 200, { project: publicProject(project) });
    return;
  }
  if (parts.length === 3 && req.method === "DELETE") {
    await removeProject(projectId);
    sendJson(res, 200, { ok: true });
    return;
  }

  const action = parts[3];
  if (action === "assets" && parts[4] && req.method === "DELETE") {
    removeAssetFromProject(project, parts[4]);
    await saveProject(project);
    sendJson(res, 200, { project: publicProject(project) });
    return;
  }
  if (action === "library-assets" && req.method === "POST") {
    const asset = await attachLibraryAsset(req, project);
    if (asset.type === "video") await syncProjectTagset(project);
    await saveProject(project);
    sendJson(res, 200, { asset: assetPublicFields(asset), project: publicProject(project) });
    return;
  }
  if (action === "upload" && req.method === "POST") {
    const asset = await uploadAsset(req, url, project);
    if (asset.type === "video") await syncProjectTagset(project);
    await saveProject(project);
    sendJson(res, 201, { asset: assetPublicFields(asset), project: publicProject(project) });
    return;
  }
  if (action === "import-local" && req.method === "POST") {
    const asset = await importLocalAsset(req, project);
    if (asset.type === "video") await syncProjectTagset(project);
    await saveProject(project);
    sendJson(res, 201, { asset: assetPublicFields(asset), project: publicProject(project) });
    return;
  }
  if (action === "analyze" && req.method === "POST") {
    const body = await parseJsonBody(req).catch(() => ({}));
    await analyzeProject(project, body);
    await syncProjectTagset(project);
    await saveProject(project);
    sendJson(res, 200, { project: publicProject(project) });
    return;
  }
  if (action === "build" && req.method === "POST") {
    const body = await parseJsonBody(req).catch(() => ({}));
    project.timeline = buildDraft(project, body);
    await saveProject(project);
    sendJson(res, 200, { timeline: project.timeline, project: publicProject(project) });
    return;
  }
  if (action === "build-variants" && req.method === "POST") {
    const body = await parseJsonBody(req).catch(() => ({}));
    const result = buildDraftVariants(project, buildDraft, body);
    sendJson(res, 200, {
      ...result,
      variants: result.variants.map((variant) => ({
        id: variant.id,
        seed: variant.seed,
        rank: variant.rank,
        label: variant.label,
        tone: variant.tone,
        recommended: variant.recommended,
        summary: variant.summary,
        flow: variant.flow,
        timeline: variant.timeline
      }))
    });
    return;
  }
  if (action === "hook-lab" && parts[4] === "apply" && req.method === "POST") {
    const body = await parseJsonBody(req).catch(() => ({}));
    const hookTimeline = body.hookTimeline || body.hook?.timeline;
    const baseTimeline = body.timeline || project.timeline;
    if (!hookTimeline) throw Object.assign(new Error("hookTimeline is required."), { statusCode: 400 });
    if (!baseTimeline) throw Object.assign(new Error("Build a draft before applying a hook."), { statusCode: 400 });
    project.timeline = applyHookToTimeline(baseTimeline, hookTimeline, { mode: body.mode || "replace" });
    if (project.timeline?.flow == null) {
      project.timeline.flow = scoreTimelineFlow(project.timeline, { preset: project.timeline.options?.preset });
      project.timeline.quality = {
        ...(project.timeline.quality || {}),
        flowScore: project.timeline.flow.flowScore,
        transitionScore: project.timeline.flow.transitionScore,
        phraseScore: project.timeline.flow.phraseScore,
        noveltyScore: project.timeline.flow.noveltyScore,
        flowHighlights: project.timeline.flow.highlights,
        flowWarnings: project.timeline.flow.warnings
      };
    }
    await saveProject(project);
    sendJson(res, 200, { timeline: project.timeline, project: publicProject(project) });
    return;
  }
  if (action === "hook-lab" && req.method === "POST") {
    const body = await parseJsonBody(req).catch(() => ({}));
    const result = generateHooks(project, body);
    sendJson(res, 200, {
      ...result,
      hooks: result.hooks.map((hook) => ({
        id: hook.id,
        styleId: hook.styleId,
        label: hook.label,
        description: hook.description,
        seed: hook.seed,
        duration: hook.duration,
        clipCount: hook.clipCount,
        score: hook.score,
        breakdown: hook.breakdown,
        preview: hook.preview,
        timeline: hook.timeline,
        rank: hook.rank,
        recommended: hook.recommended
      }))
    });
    return;
  }
  if (action === "timeline" && req.method === "PUT") {
    const body = await parseJsonBody(req);
    project.timeline = body.timeline;
    await saveProject(project);
    sendJson(res, 200, { timeline: project.timeline, project: publicProject(project) });
    return;
  }
  if (action === "render" && req.method === "POST") {
    const body = await parseJsonBody(req).catch(() => ({}));
    const timeline = body.timeline || project.timeline;
    if (!timeline) throw Object.assign(new Error("Build or save a timeline before rendering."), { statusCode: 400 });
    project.timeline = timeline;
    await saveProject(project);
    const job = startRenderJob(project, timeline, body.options || {});
    sendJson(res, 202, { job });
    return;
  }
  if (action === "tagset" && req.method === "GET") {
    sendJson(res, 200, { tagset: project.tagset || {}, captioner: project.captioner || {} });
    return;
  }
  if (action === "tagset" && parts[4] === "rebuild" && req.method === "POST") {
    const body = await parseJsonBody(req).catch(() => ({}));
    await syncProjectTagset(project, body);
    await saveProject(project);
    sendJson(res, 200, { tagset: project.tagset, project: publicProject(project) });
    return;
  }
  if (action === "tagset" && parts[4] === "toggle" && req.method === "POST") {
    const body = await parseJsonBody(req).catch(() => ({}));
    project.tagset = toggleProjectTag(project, body.tag, body.active);
    project.analysis = project.analysis || {};
    project.analysis.contentTags = project.tagset.activeTags || [];
    await saveProject(project);
    sendJson(res, 200, { tagset: project.tagset, project: publicProject(project) });
    return;
  }
  if (action === "tagset" && req.method === "PUT") {
    const body = await parseJsonBody(req).catch(() => ({}));
    project.tagset = { ...(project.tagset || {}), ...body };
    if (Array.isArray(body.protected)) project.tagset.protected = body.protected;
    if (body.customInstructions != null) project.tagset.customInstructions = String(body.customInstructions);
    if (body.profile) project.tagset.profile = body.profile;
    project.analysis = project.analysis || {};
    project.analysis.contentTags = (project.tagset.tags || [])
      .filter((e) => {
        const t = typeof e === "string" ? e : e.tag;
        return t && !(project.tagset.disabled || {})[t] && (typeof e === "string" || e.active !== false);
      })
      .map((e) => (typeof e === "string" ? e : e.tag));
    project.tagset.activeTags = project.analysis.contentTags;
    await saveProject(project);
    sendJson(res, 200, { tagset: project.tagset, project: publicProject(project) });
    return;
  }
  if (action === "captioner" && req.method === "PUT") {
    const body = await parseJsonBody(req).catch(() => ({}));
    project.captioner = { ...(project.captioner || {}), ...body };
    if (body.profile) {
      project.tagset = project.tagset || {};
      project.tagset.profile = body.profile;
    }
    if (body.customInstructions != null) {
      project.tagset = project.tagset || {};
      project.tagset.customInstructions = String(body.customInstructions);
    }
    await saveProject(project);
    sendJson(res, 200, { captioner: project.captioner, project: publicProject(project) });
    return;
  }

  throw Object.assign(new Error("Project route not found"), { statusCode: 404 });
}

async function syncProjectTagset(project, options = {}) {
  project.tagset = await buildProjectTagset(project, (id) => getLibraryItem(id), options);
  project.analysis = project.analysis || {};
  project.analysis.contentTags = project.tagset.activeTags || [];
  return project.tagset;
}

async function handleLibraryApi(req, res, url) {
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length === 2 && req.method === "GET") {
    sendJson(res, 200, { items: (await listLibraryItems()).map(publicLibraryItem) });
    return;
  }
  if (parts[2] === "upload" && req.method === "POST") {
    const result = await uploadLibrarySource(req, url);
    sendJson(res, 201, result);
    return;
  }
  if (parts[2] === "import-local" && req.method === "POST") {
    const result = await importLocalLibrarySource(req);
    sendJson(res, 201, result);
    return;
  }
  if (parts[2] === "check" && req.method === "GET") {
    const item = await getLibraryItemByHash(url.searchParams.get("hash") || "");
    sendJson(res, 200, { item: item ? publicLibraryItem(item) : null });
    return;
  }
  const itemId = parts[2];
  if (parts.length === 3 && req.method === "GET") {
    const item = await getLibraryItem(itemId);
    if (!item) throw Object.assign(new Error("Library source not found."), { statusCode: 404 });
    sendJson(res, 200, { item: publicLibraryItemDetail(item) });
    return;
  }
  if (parts.length === 3 && req.method === "DELETE") {
    const item = await deleteLibraryItem(itemId);
    if (!item) throw Object.assign(new Error("Library source not found."), { statusCode: 404 });
    sendJson(res, 200, { ok: true, id: item.id });
    return;
  }
  if (parts[3] === "markups" && parts.length === 4 && req.method === "POST") {
    const body = await parseJsonBody(req).catch(() => ({}));
    const result = await createLibraryMarkup(itemId, body);
    if (!result) throw Object.assign(new Error("Library source not found."), { statusCode: 404 });
    sendJson(res, 201, { item: publicLibraryItemDetail(result.item), markup: result.markup });
    return;
  }
  if (parts[3] === "markups" && parts[4] && req.method === "PUT") {
    const body = await parseJsonBody(req).catch(() => ({}));
    const result = await updateLibraryMarkup(itemId, parts[4], body);
    if (!result) throw Object.assign(new Error("Library markup not found."), { statusCode: 404 });
    sendJson(res, 200, { item: publicLibraryItemDetail(result.item), markup: result.markup });
    return;
  }
  if (parts[3] === "markups" && parts[4] && req.method === "DELETE") {
    const item = await deleteLibraryMarkup(itemId, parts[4]);
    if (!item) throw Object.assign(new Error("Library markup not found."), { statusCode: 404 });
    sendJson(res, 200, { item: publicLibraryItemDetail(item) });
    return;
  }
  if (parts[3] === "analyze" && req.method === "POST") {
    const body = await parseJsonBody(req).catch(() => ({}));
    const item = await getLibraryItem(itemId);
    if (!item) throw Object.assign(new Error("Library source not found."), { statusCode: 404 });
    if (body.background) {
      await ensureLibrarySourceAnalysis(itemId, { reason: "manual-background", force: Boolean(body.force) });
      const fresh = await getLibraryItem(itemId);
      sendJson(res, 202, { item: publicLibraryItemDetail(fresh), queued: true });
      return;
    }
    const wantsStream = (req.headers.accept && req.headers.accept.includes('text/event-stream')) ||
                        (url.searchParams && url.searchParams.get('stream') === '1');

    if (wantsStream) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'Access-Control-Allow-Origin': '*'
      });

      const sendEvent = (event) => {
        res.write(`data: ${JSON.stringify(event)}\n\n`);
        // flush if possible
        if (res.flush) res.flush();
      };

      try {
        const result = await runLibraryAnalysisJob(itemId, body, sendEvent);
        sendEvent({ type: 'done', item: result.item, steps: result.steps });
        res.end();
      } catch (e) {
        sendEvent({ type: 'error', message: e.message });
        res.end();
      }
      return;
    }

    const result = await runLibraryAnalysisJob(itemId, body);
    sendJson(res, 200, result);
    return;
  }
  // Manual tag removal from Auto markup (used by timeline viz X buttons and tag-search squares)
  if (parts[3] === "remove-tag" && req.method === "POST") {
    const body = await parseJsonBody(req).catch(() => ({}));
    const item = await removeTagFromAutoGenreMarkup(itemId, body.tag);
    if (!item) throw Object.assign(new Error("Library source or Auto markup not found."), { statusCode: 404 });
    sendJson(res, 200, { item: publicLibraryItemDetail(item) });
    return;
  }
  // Generic: remove from a specific markup
  if (parts[3] === "markups" && parts[4] && parts[5] === "remove-tag" && req.method === "POST") {
    const body = await parseJsonBody(req).catch(() => ({}));
    const item = await removeTagFromMarkup(itemId, parts[4], body.tag);
    if (!item) throw Object.assign(new Error("Library markup not found."), { statusCode: 404 });
    sendJson(res, 200, { item: publicLibraryItemDetail(item) });
    return;
  }
  // Remove one precise interval (for segmented view per-phase curation)
  if (parts[3] === "remove-interval" && req.method === "POST") {
    const body = await parseJsonBody(req).catch(() => ({}));
    const item = await removeIntervalFromAuto(itemId, body.tag, body.start, body.end, body.tolerance);
    if (!item) throw Object.assign(new Error("Library source or Auto markup/interval not found."), { statusCode: 404 });
    sendJson(res, 200, { item: publicLibraryItemDetail(item) });
    return;
  }
  // On-demand pre-cut generation for fast segment playback (no repeated full-file seeks / frame work)
  // POST body {tag, start, end} or GET with query params; ensures the small mp4 exists and records it.
  if (parts[3] === "precuts" && (req.method === "POST" || req.method === "GET")) {
    let body = {};
    if (req.method === "POST") body = await parseJsonBody(req).catch(() => ({}));
    const tag = body.tag || url.searchParams.get("tag");
    const start = parseFloat(body.start ?? url.searchParams.get("start"));
    const end = parseFloat(body.end ?? url.searchParams.get("end"));
    if (!tag || isNaN(start) || isNaN(end)) {
      // no specific = ensure all for the item's Auto timelines (batch prepare)
      const item = await getLibraryItem(itemId);
      const auto = getAutoGenreMarkup(item);
      const tls = (auto && auto.timelines) || item?.genreTimelines || {};
      let count = 0;
      for (const [t, ivs] of Object.entries(tls)) {
        for (const iv of (ivs || [])) {
          await ensurePrecutSegment(itemId, t, iv.start, iv.end).catch(() => {});
          count++;
        }
      }
      const fresh = await getLibraryItem(itemId);
      sendJson(res, 200, { ensured: count, item: publicLibraryItemDetail(fresh) });
      return;
    }
    const ensured = await ensurePrecutSegment(itemId, tag, start, end);
    const fresh = await getLibraryItem(itemId);
    sendJson(res, 200, {
      ensured: true,
      url: `/library-precuts?item=${encodeURIComponent(itemId)}&tag=${encodeURIComponent(tag)}&start=${start}&end=${end}`,
      path: ensured.relPath,
      item: publicLibraryItemDetail(fresh)
    });
    return;
  }
  throw Object.assign(new Error("Library route not found"), { statusCode: 404 });
}

async function uploadLibrarySource(req, url) {
  const parts = parseMultipart(await readRequestBody(req, UPLOAD_LIMIT_BYTES), req.headers["content-type"] || "");
  const file = parts.find((part) => part.filename);
  if (!file) throw Object.assign(new Error("No file field in multipart upload."), { statusCode: 400 });
  const originalName = sanitizeFileName(file.filename);
  const kind = inferAssetType(originalName, url.searchParams.get("kind") || "video");
  const result = await registerLibraryBuffer({ buffer: file.data, originalName, type: kind });
  await ensureLibrarySourceAnalysis(result.item.id, { reason: result.existing ? "upload-existing" : "upload-new" });
  const fresh = await getLibraryItem(result.item.id);
  return { item: publicLibraryItemDetail(fresh), existing: result.existing };
}

async function importLocalLibrarySource(req) {
  const body = await parseJsonBody(req);
  const absPath = path.resolve(String(body.path || ""));
  const stat = await fs.stat(absPath).catch(() => null);
  if (!stat?.isFile()) throw Object.assign(new Error("Local path does not point to a file."), { statusCode: 400 });
  const type = inferAssetType(absPath, body.kind || "video");
  const result = await registerLibraryFile({
    file: absPath,
    originalName: path.basename(absPath),
    type
  });
  await ensureLibrarySourceAnalysis(result.item.id, { reason: result.existing ? "import-existing" : "import-new" });
  const fresh = await getLibraryItem(result.item.id);
  return { item: publicLibraryItemDetail(fresh), existing: result.existing };
}

function findExistingProjectAsset(project, candidate) {
  return project.assets.find((asset) => {
    if (asset.type !== candidate.type) return false;
    if (asset.hash && candidate.hash && asset.hash === candidate.hash) return true;
    if (asset.libraryId && candidate.libraryId && asset.libraryId === candidate.libraryId) return true;
    return false;
  }) || null;
}

function removeAssetFromProject(project, assetId) {
  const asset = project.assets.find((item) => item.id === assetId);
  if (!asset) throw Object.assign(new Error("Asset not found"), { statusCode: 404 });
  project.assets = project.assets.filter((item) => item.id !== assetId);
  if (!project.timeline?.tracks) return;

  for (const track of project.timeline.tracks) {
    track.clips = (track.clips || []).filter((clip) => {
      if (clip.assetId === assetId) return false;
      if (clip.sourceAssetId === assetId) return false;
      return true;
    });
  }

  const videoTrack = project.timeline.tracks.find((track) => track.type === "video");
  if (videoTrack) {
    collapseVideoTrack(project.timeline, videoTrack);
  }
  const duration = project.timeline.duration || 0;
  for (const track of project.timeline.tracks) {
    if (track.type === "audio") {
      for (const clip of track.clips || []) clip.end = Math.min(clip.end, duration);
    }
    if (track.type === "caption") {
      track.clips = (track.clips || []).filter((clip) => clip.start < duration && clip.end > 0);
      for (const clip of track.clips) clip.end = Math.min(clip.end, duration);
    }
  }
}

function collapseVideoTrack(timeline, track) {
  let cursor = 0;
  track.clips = (track.clips || []).sort((a, b) => a.start - b.start).map((clip) => {
    const duration = Math.max(0.25, (clip.end || 0) - (clip.start || 0));
    const next = {
      ...clip,
      start: round(cursor),
      end: round(cursor + duration)
    };
    cursor = next.end;
    return next;
  });
  timeline.duration = round(cursor);
}

async function migrateProjectAssetsToLibrary(project) {
  let changed = false;
  for (let index = 0; index < project.assets.length; index += 1) {
    const asset = project.assets[index];
    if (asset.libraryId || asset.libraryPath || asset.type === "caption" && !asset.path) continue;
    const oldAbsPath = assetAbsPath(asset);
    const stat = await fs.stat(oldAbsPath).catch(() => null);
    if (!stat?.isFile()) continue;
    const { item } = await registerLibraryFile({
      file: oldAbsPath,
      originalName: asset.originalName || asset.name || path.basename(oldAbsPath),
      type: asset.type
    });
    const migrated = libraryItemToProjectAsset(project, item, {
      id: asset.id,
      type: asset.type,
      name: asset.name || item.name,
      forAssetId: asset.forAssetId
    });
    Object.assign(migrated, mediaMetadata(asset), {
      importedAt: asset.importedAt || migrated.importedAt
    });
    copyExistingAnalysis(asset, migrated);
    project.assets[index] = migrated;
    await updateLibraryMetadata(item.id, mediaMetadata(migrated));
    await persistMigratedAnalysis(item.id, migrated);
    if (!asset.external && isInsideProject(project.id, oldAbsPath)) {
      await fs.rm(oldAbsPath, { force: true }).catch(() => {});
    }
    changed = true;
  }
  return changed;
}

function copyExistingAnalysis(source, target) {
  for (const key of ["captions", "sourceAudio", "sceneCuts", "segments", "beats", "waveform", "contentTags", "genreTimelines", "timelines"]) {
    if (source[key] != null) target[key] = source[key];
  }
  for (const key of ["tempo", "analyzedAt", "analysisKey"]) {
    if (source[key] != null) target[key] = source[key];
  }
}

async function persistMigratedAnalysis(libraryId, asset) {
  if (asset.type === "music" && Array.isArray(asset.beats) && asset.beats.length) {
    asset.analysisKey = "audio:v1";
    await updateLibraryAnalysis(libraryId, "audio:v1", makeReusableAnalysis(asset, { analysisKey: "audio:v1" }));
    return;
  }
  if (asset.type === "video" && (Array.isArray(asset.segments) && asset.segments.length || Array.isArray(asset.sceneCuts) && asset.sceneCuts.length)) {
    const key = asset.analysisKey || buildAnalysisKey({});
    asset.analysisKey = key;
    await updateLibraryAnalysis(libraryId, key, makeReusableAnalysis(asset, { analysisKey: key }));
  }
}

function isInsideProject(projectId, file) {
  const root = projectDir(projectId);
  const resolved = path.resolve(file);
  return resolved === root || resolved.startsWith(`${root}${path.sep}`);
}

async function uploadAsset(req, url, project) {
  const kind = inferAssetType(url.searchParams.get("kind") || "video", url.searchParams.get("kind") || "video");
  const forAssetId = url.searchParams.get("assetId") || null;
  const parts = parseMultipart(await readRequestBody(req, UPLOAD_LIMIT_BYTES), req.headers["content-type"] || "");
  const file = parts.find((part) => part.filename);
  if (!file) throw Object.assign(new Error("No file field in multipart upload."), { statusCode: 400 });
  const originalName = sanitizeFileName(file.filename);
  const { item } = await registerLibraryBuffer({ buffer: file.data, originalName, type: kind });
  await ensureLibrarySourceAnalysis(item.id, { reason: "project-upload" });
  const asset = await makeAssetFromLibrary(project, item, {
    type: kind,
    name: originalName,
    forAssetId
  });
  const existing = findExistingProjectAsset(project, asset);
  if (existing) return existing;
  project.assets.push(asset);
  return asset;
}

async function importLocalAsset(req, project) {
  const body = await parseJsonBody(req);
  const absPath = path.resolve(String(body.path || ""));
  const stat = await fs.stat(absPath).catch(() => null);
  if (!stat?.isFile()) throw Object.assign(new Error("Local path does not point to a file."), { statusCode: 400 });
  const type = inferAssetType(absPath, body.kind || "video");
  const { item } = await registerLibraryFile({
    file: absPath,
    originalName: path.basename(absPath),
    type
  });
  await ensureLibrarySourceAnalysis(item.id, { reason: "project-import-local" });
  const asset = await makeAssetFromLibrary(project, item, {
    type,
    name: sanitizeFileName(path.basename(absPath)),
    forAssetId: body.assetId || null
  });
  const existing = findExistingProjectAsset(project, asset);
  if (existing) return existing;
  project.assets.push(asset);
  return asset;
}

async function attachLibraryAsset(req, project) {
  const body = await parseJsonBody(req);
  const item = body.libraryId
    ? await getLibraryItem(String(body.libraryId))
    : await getLibraryItemByHash(String(body.hash || ""));
  if (!item) throw Object.assign(new Error("Library source not found."), { statusCode: 404 });
  await ensureLibrarySourceAnalysis(item.id, { reason: "project-attach" });
  const type = inferAssetType(body.name || item.name || item.originalName, body.kind || item.type || "video");
  const asset = await makeAssetFromLibrary(project, item, {
    type,
    name: sanitizeFileName(body.name || item.name || item.originalName),
    forAssetId: body.assetId || null
  });
  const existing = findExistingProjectAsset(project, asset);
  if (existing) return existing;
  project.assets.push(asset);
  return asset;
}

async function makeAssetFromLibrary(project, item, options = {}) {
  const asset = libraryItemToProjectAsset(project, item, options);
  if (asset.type === "caption") return asset;
  if (asset.duration && (asset.hasVideo || asset.hasAudio)) return asset;
  const absPath = assetAbsPath(asset);
  const info = await probeMedia(absPath);
  Object.assign(asset, info);
  await updateLibraryMetadata(item.id, info);
  return asset;
}

async function analyzeProject(project, options) {
  const videoAssets = project.assets.filter((asset) => asset.type === "video");
  const musicAssets = project.assets.filter((asset) => asset.type === "music");
  const captionerReports = [];
  const captionContext = resolveCaptionContext(project, options);
  const enabledCaptioners = options.captioners
    || project.captioner?.captioners
    || ["scene-vlm", "sidecar", "filename"];
  const analysisKey = buildAnalysisKey({ ...options, captioners: enabledCaptioners });
  const audioKey = "audio:v1";

  for (const asset of videoAssets) {
    const libraryItem = asset.libraryId ? await getLibraryItem(asset.libraryId) : null;
    const cached = getLibraryAnalysis(libraryItem, analysisKey);
    if (cached) {
      applyLibraryAnalysis(asset, cached);
      captionerReports.push({ assetId: asset.id, assetName: asset.name, reports: cached.captionReports || [] });
      if (libraryItem) {
        const absPath = assetAbsPath(asset);
        const mres = await runMarkupers(asset, project, { enabled: options.markupers, absPath });
        asset.contentTags = mres.tags || [];
        if (mres.timelines && Object.keys(mres.timelines).length) {
          asset.genreTimelines = mres.timelines;
        }
        await upsertAutoGenreMarkup(libraryItem.id, mres);
      }
      continue;
    }
    if (asset.analysisKey === analysisKey && asset.analyzedAt && Array.isArray(asset.segments) && asset.segments.length) {
      captionerReports.push({ assetId: asset.id, assetName: asset.name, reports: [] });
      if (libraryItem) {
        const absPath = assetAbsPath(asset);
        const mres = await runMarkupers(asset, project, { enabled: options.markupers, absPath });
        asset.contentTags = mres.tags || [];
        if (mres.timelines && Object.keys(mres.timelines).length) {
          asset.genreTimelines = mres.timelines;
        }
        await upsertAutoGenreMarkup(libraryItem.id, mres);
      }
      continue;
    }
    const absPath = assetAbsPath(asset);
    if (!asset.duration) Object.assign(asset, await probeMedia(absPath));
    const captions = await runCaptioners(asset, project, {
      enabled: enabledCaptioners,
      captionContext
    });
    asset.captions = captions.cues;
    captionerReports.push({ assetId: asset.id, assetName: asset.name, reports: captions.reports });
    if (asset.hasAudio) {
      const sourceAudio = await analyzeAudioBeats(absPath, asset.duration).catch(() => null);
      if (sourceAudio) {
        asset.sourceAudio = {
          beats: sourceAudio.beats,
          waveform: sourceAudio.waveform,
          tempo: sourceAudio.tempo
        };
      }
    }
    const cuts = await detectSceneCuts(absPath, asset.duration, { threshold: options.sceneThreshold ?? 0.28 });
    asset.sceneCuts = cuts;
    asset.segments = makeSegments(asset, cuts, captions.cues, {
      minLength: options.minSegmentLength ?? 0.8
    });
    asset.analyzedAt = new Date().toISOString();
    asset.analysisKey = analysisKey;
    if (libraryItem) {
      await updateLibraryMetadata(libraryItem.id, mediaMetadata(asset));
      const absPath = assetAbsPath(asset);
      const mres = await runMarkupers(asset, project, { enabled: options.markupers, absPath });
      asset.contentTags = mres.tags || [];
      if (mres.timelines && Object.keys(mres.timelines).length) {
        asset.genreTimelines = mres.timelines;
      }
      await upsertAutoGenreMarkup(libraryItem.id, mres);
      await updateLibraryAnalysis(libraryItem.id, analysisKey, makeReusableAnalysis(asset, {
        analysisKey,
        captionReports: captions.reports
      }));
    }
  }

  // aggregate available content genres for high-level control in builds
  const allContentTags = new Set();
  for (const a of videoAssets) {
    for (const t of (a.contentTags || [])) allContentTags.add(t);
  }
  project.analysis.contentTags = [...allContentTags].sort();

  project.analysis.captioners = captionerReports;
  if (musicAssets[0]) {
    const music = musicAssets[0];
    const libraryItem = music.libraryId ? await getLibraryItem(music.libraryId) : null;
    const cached = getLibraryAnalysis(libraryItem, audioKey);
    if (cached) {
      applyLibraryAnalysis(music, cached);
      project.analysis.beats = music.beats || [];
      project.analysis.waveform = music.waveform || [];
      project.analysis.tempo = music.tempo || null;
      return;
    }
    if (music.analysisKey === audioKey && Array.isArray(music.beats) && music.beats.length) {
      project.analysis.beats = music.beats;
      project.analysis.waveform = music.waveform || [];
      project.analysis.tempo = music.tempo || null;
      return;
    }
    const absPath = assetAbsPath(music);
    if (!music.duration) Object.assign(music, await probeMedia(absPath));
    const audio = await analyzeAudioBeats(absPath, music.duration);
    music.beats = audio.beats;
    music.waveform = audio.waveform;
    music.tempo = audio.tempo;
    music.analysisKey = audioKey;
    music.analyzedAt = new Date().toISOString();
    project.analysis.beats = audio.beats;
    project.analysis.waveform = audio.waveform;
    project.analysis.tempo = audio.tempo;
    if (libraryItem) {
      await updateLibraryMetadata(libraryItem.id, mediaMetadata(music));
      await updateLibraryAnalysis(libraryItem.id, audioKey, makeReusableAnalysis(music, {
        analysisKey: audioKey
      }));
    }
  }
}

function buildAnalysisKey(options = {}) {
  const captioners = Array.isArray(options.captioners) ? [...options.captioners].sort().join(",") : "default";
  const sceneThreshold = Number(options.sceneThreshold ?? 0.28).toFixed(3);
  const minSegmentLength = Number(options.minSegmentLength ?? 0.8).toFixed(3);
  // markupers affect auto-genre tags but not the structural segments, so not part of key
  return `video:v1:scene=${sceneThreshold}:min=${minSegmentLength}:captioners=${captioners}`;
}

function libraryAnalysisKeyFor(item, options = DEFAULT_LIBRARY_ANALYSIS_OPTIONS) {
  if (item?.type === "music") return "audio:v1";
  if (item?.type === "video") return buildAnalysisKey(options);
  return null;
}

async function ensureLibrarySourceAnalysis(itemId, options = {}) {
  const item = await getLibraryItem(itemId);
  if (!item || !["video", "music"].includes(item.type)) return null;
  const key = libraryAnalysisKeyFor(item, DEFAULT_LIBRARY_ANALYSIS_OPTIONS);
  const existing = getLibraryAnalysis(item, key);
  if (existing && !options.force) {
    await updateLibraryAnalysisStatus(item.id, {
      state: "complete",
      key,
      lastError: null,
      completedAt: new Date().toISOString(),
      retryOnStartup: false
    });
    return item;
  }
  if (libraryAnalysisQueue.has(item.id)) return item;
  const attempts = Number(item.analysisStatus?.attempts || 0);
  await updateLibraryAnalysisStatus(item.id, {
    state: "pending",
    key,
    reason: options.reason || "library-ingest",
    attempts,
    retryOnStartup: true
  });
  const task = runLibraryAnalysisJob(item.id, { ...DEFAULT_LIBRARY_ANALYSIS_OPTIONS, force: Boolean(options.force) })
    .catch((error) => logger.warn("library analysis background job failed", { itemId: item.id, error: error.message }))
    .finally(() => libraryAnalysisQueue.delete(item.id));
  libraryAnalysisQueue.set(item.id, task);
  return item;
}

async function runLibraryAnalysisJob(itemId, options = DEFAULT_LIBRARY_ANALYSIS_OPTIONS, onProgress = null) {
  const item = await getLibraryItem(itemId);
  if (!item || !["video", "music"].includes(item.type)) return null;
  const key = libraryAnalysisKeyFor(item, options);
  const attempts = Number(item.analysisStatus?.attempts || 0) + 1;
  await updateLibraryAnalysisStatus(item.id, {
    state: "running",
    key,
    attempts,
    startedAt: new Date().toISOString(),
    lastError: null,
    retryOnStartup: true
  });
  try {
    const result = item.type === "music"
      ? await analyzeLibraryAudioItem(item.id)
      : await analyzeLibraryItem(item.id, options, onProgress);
    await updateLibraryAnalysisStatus(item.id, {
      state: "complete",
      key,
      lastError: null,
      completedAt: new Date().toISOString(),
      retryOnStartup: false
    });
    return result;
  } catch (error) {
    await updateLibraryAnalysisStatus(item.id, {
      state: "failed",
      key,
      attempts,
      lastError: error.message,
      failedAt: new Date().toISOString(),
      retryOnStartup: true
    });
    throw error;
  }
}

async function retryLibraryAnalysisOnStartup() {
  const items = await listLibraryItems();
  let queued = 0;
  for (const item of items) {
    if (!["video", "music"].includes(item.type)) continue;
    const key = libraryAnalysisKeyFor(item, DEFAULT_LIBRARY_ANALYSIS_OPTIONS);
    const status = item.analysisStatus || {};
    const shouldRetry = !getLibraryAnalysis(item, key) && (
      status.state === "pending" ||
      status.state === "running" ||
      status.state === "failed" ||
      status.retryOnStartup
    );
    if (!shouldRetry) continue;
    await ensureLibrarySourceAnalysis(item.id, { reason: "startup-retry" });
    queued += 1;
  }
  if (queued) logger.info("queued library analysis startup retries", { queued });
}

async function analyzeLibraryAudioItem(itemId) {
  const item = await getLibraryItem(itemId);
  if (!item) throw Object.assign(new Error("Library source not found."), { statusCode: 404 });
  if (item.type !== "music") throw Object.assign(new Error("Only music library items can be audio-analyzed."), { statusCode: 400 });
  const absPath = libraryAbsPath(item);
  let meta = item.metadata || {};
  if (!meta.duration) {
    meta = await probeMedia(absPath);
    await updateLibraryMetadata(item.id, meta);
  }
  const duration = Number(meta.duration || 0);
  const audio = await analyzeAudioBeats(absPath, duration);
  const asset = {
    id: item.id,
    name: item.name,
    type: "music",
    duration,
    ...meta,
    beats: audio.beats,
    waveform: audio.waveform,
    tempo: audio.tempo,
    analysisKey: "audio:v1",
    analyzedAt: new Date().toISOString()
  };
  await updateLibraryMetadata(item.id, { ...meta, tempo: audio.tempo });
  await updateLibraryAnalysis(item.id, "audio:v1", makeReusableAnalysis(asset, { analysisKey: "audio:v1" }));
  const updated = await getLibraryItem(itemId);
  return {
    item: publicLibraryItemDetail(updated),
    steps: [
      { id: "probe", label: "Probe audio media", status: "done", result: meta },
      { id: "audio", label: "Beat, waveform, and tempo analysis", status: "done", result: { beats: audio.beats.length, waveform: audio.waveform.length, tempo: audio.tempo } }
    ],
    analysisKey: "audio:v1"
  };
}

async function analyzeLibraryItem(itemId, options = {}, onProgress = null) {
  const item = await getLibraryItem(itemId);
  if (!item) throw Object.assign(new Error("Library source not found."), { statusCode: 404 });
  if (item.type !== "video") throw Object.assign(new Error("Only video library items can be analyzed."), { statusCode: 400 });

  let absPath = libraryAbsPath(item);
  const steps = [];

  // Step 1: Probe
  logger.info('analysis probe', { itemId });
  if (onProgress) onProgress({ type: 'step_start', id: 'probe', label: 'Probe media (ffprobe)' });
  steps.push({ id: "probe", label: "Probe media (ffprobe)", status: "running" });
  if (!item.metadata?.duration) {
    const info = await probeMedia(absPath);
    await updateLibraryMetadata(item.id, info);
  }
  const meta = (await getLibraryItem(itemId)).metadata || {};
  steps[steps.length - 1] = { id: "probe", label: "Probe media (ffprobe)", status: "done", result: meta };
  if (onProgress) onProgress({ type: 'step_complete', step: steps[steps.length-1] });
  logger.debug('analysis probe done', { itemId, duration: meta.duration });

  const duration = Number(meta.duration || 0);
  const proxy = await ensureAnalysisProxy(itemId, {
    maxSide: Number(options.analysisMaxSide || 1280),
    maxFps: Number(options.analysisMaxFps || 30)
  });
  absPath = proxy.absPath || absPath;
  const analysisLibraryPath = proxy.path || item.path;
  if (proxy.usedProxy) {
    steps.push({
      id: "analysis-proxy",
      label: "Analysis proxy",
      status: "done",
      result: { path: proxy.path, maxSide: 1280, maxFps: 30 }
    });
    if (onProgress) onProgress({ type: "step_complete", step: steps[steps.length - 1] });
  }

  // Step 2: Scene cuts
  steps.push({ id: "scenes", label: "Scene cut detection", status: "running" });
  const analysisKey = buildAnalysisKey(options);
  let analysis = getLibraryAnalysis(item, analysisKey) || {};
  let sceneCuts = analysis.sceneCuts;
  if (!Array.isArray(sceneCuts) || options.force) {
    sceneCuts = await detectSceneCuts(absPath, duration, { threshold: options.sceneThreshold ?? 0.28 });
  }
  steps[steps.length - 1] = { id: "scenes", label: "Scene cut detection", status: "done", result: { cuts: sceneCuts, count: sceneCuts.length } };

  // Step 3: Captions
  if (onProgress) onProgress({ type: 'step_start', id: 'captions', label: 'Caption extraction' });
  steps.push({ id: "captions", label: "Caption extraction", status: "running" });
  let captions = analysis.captions || [];
  let captionReports = analysis.captionReports || [];
  if (!captions.length || options.force) {
    const capRes = await runCaptioners(
      { id: item.id, name: item.name, originalName: item.originalName, duration, libraryPath: analysisLibraryPath },
      null,
      { enabled: options.captioners, onProgress, captionContext: resolveLibraryCaptionContext(options) }
    );
    captions = capRes.cues;
    captionReports = capRes.reports;
  }
  steps[steps.length - 1] = { id: "captions", label: "Caption extraction", status: "done", result: { cues: captions.length, reports: captionReports } };
  if (onProgress) onProgress({ type: 'step_complete', step: steps[steps.length-1] });

  // Downscale any caption descriptions to the canonical scene tag list (or "unclassified")
  // This ensures consistent "logical meaning" tags across all caption sources.
  // Also backfill calibrated salience for cues that only have raw intensity (keeps 0.8 gate effective).
  captions = captions.map((cue) => {
    const norm = downscaleToCanonicalTags(cue.text || cue.description || "", cue.tags || cue.concepts || []);
    let sal = typeof cue.salience === 'number' ? cue.salience : (typeof cue.intensity === 'number' ? cue.intensity : undefined);
    if (sal == null) {
      // compute match-based calibration even for non-VLM captions (robustness)
      const mq = computeCanonicalMatchQuality(cue.text || cue.description || "", cue.tags || cue.concepts || []);
      sal = Math.max(0.1, Math.min(1, 0.65 * (0.5 + 0.5 * mq))); // conservative default for unknown sources
    }
    const out = { ...cue, tags: norm };
    if (typeof sal === 'number') {
      out.salience = sal;
      out.confidence = sal;
    }
    return out;
  });

  // Collect scene VLM cues — direct output of vision-model captioning with logical segments.
  const sceneVlmCues = captions.filter(c =>
    (c.provider && String(c.provider).toLowerCase().includes('scene-vlm')) ||
    (Array.isArray(c.tags) && c.tags.some(t => CANONICAL_SCENE_TAGS.includes(t) && t !== 'unclassified'))
  );

  // By default, only accept VLM annotations with confidence >= 80%
  let highConfSceneCues = sceneVlmCues.filter(c => {
    const conf = typeof c.salience === 'number' ? c.salience : (typeof c.intensity === 'number' ? c.intensity : 0.75);
    return conf >= MIN_ANNOTATION_CONFIDENCE;
  });

  // Refine high-conf activity segment boundaries to nearest scene cuts (if within ~0.75s).
  // This improves precision of the "cut points" for pre-cuts/editing/timeline while the
  // logical grouping (start/end meaning) stays from VLM activity detection. Robust: only snaps close cuts.
  if (Array.isArray(sceneCuts) && sceneCuts.length > 0 && highConfSceneCues.length > 0) {
    const cutTimes = sceneCuts
      .map(c => (typeof c === 'number' ? c : (c.time || c.start || c)))
      .filter(t => typeof t === 'number')
      .sort((a, b) => a - b);
    if (cutTimes.length > 0) {
      highConfSceneCues = highConfSceneCues.map(cue => {
        let { start, end } = cue;
        let snappedStart = start;
        let minD = 0.75;
        for (let ct of cutTimes) {
          const d = Math.abs(ct - start);
          if (d < minD) {
            minD = d;
            snappedStart = ct;
          }
        }
        let snappedEnd = end;
        minD = 0.75;
        for (let ct of cutTimes) {
          if (ct < snappedStart + 0.1) continue;
          const d = Math.abs(ct - end);
          if (d < minD) {
            minD = d;
            snappedEnd = ct;
          }
        }
        if (snappedEnd - snappedStart < 0.25) return cue;
        return {
          ...cue,
          start: Number(snappedStart.toFixed(3)),
          end: Number(snappedEnd.toFixed(3))
        };
      });
    }
  }

  logger.debug && logger.debug('scene-vlm high-conf filter + boundary snap', { totalScene: sceneVlmCues.length, highConfAfter: highConfSceneCues.length, snappedSample: highConfSceneCues.slice(0,2).map(c=>({t:c.start, tag:c.tags&&c.tags[0], sal:c.salience})) });

  // Step 3.5: Logical segmentation (by semantic/activity meaning) + downscale descriptions to canonical tags (or "unclassified")
  // Powered primarily by the scene-vlm captioner (VL model + post-processing against controlled vocabulary)
  // and our activity-change aware merging in the tagger.
  if (onProgress) onProgress({ type: 'step_start', id: 'logical_segmentation_and_canonical_classification', label: 'Logical segmentation + canonical downscale' });
  steps.push({
    id: "logical_segmentation_and_canonical_classification",
    label: "Logical segmentation by meaning + caption downscaling to canonical tags or unclassified",
    status: "done",
    result: {
      note: "Segments are grouped by changes in dominant scene type (logical phases). Captions/descriptions are downscaled to a fixed list of tags (e.g. 'interview_dialogue', 'landscape_nature') or marked 'unclassified'. This produces clean per-tag timelines and consistent data for auto-compile.",
      canonical_example: "tags now come from controlled list instead of free-form model output"
    }
  });
  if (onProgress) onProgress({ type: 'step_complete', step: steps[steps.length-1] });

  // Step 4: Semantic theme mapping
  if (onProgress) onProgress({ type: 'step_start', id: 'themes', label: 'Semantic content themes mapping' });
  steps.push({ id: "themes", label: "Semantic content themes mapping", status: "running" });
  const mres = await runMarkupers({ id: item.id, name: item.name, originalName: item.originalName, duration, libraryPath: analysisLibraryPath, hash: item.hash }, null, { enabled: options.markupers });
  await upsertAutoGenreMarkup(item.id, mres);
  const autoMarkup = (await getLibraryItem(itemId)).markups?.find(m => m.name === "Auto: semantic content tags") || {};
  steps[steps.length - 1] = {
    id: "themes",
    label: "Semantic content themes mapping",
    status: "done",
    result: {
      tags: mres.tags || [],
      timelines: mres.timelines || {},
      timelineTagCount: Object.keys(mres.timelines || {}).length,
      sources: "filename + sidecar(trained) + external",
      autoMarkupName: autoMarkup.name,
      autoMarkupTags: autoMarkup.tags || []
    }
  };
  if (onProgress) onProgress({ type: 'step_complete', step: steps[steps.length-1] });

  // Step 5: Segmenting
  if (onProgress) onProgress({ type: 'step_start', id: 'segments', label: 'Segmenting (cuts + captions + roles)' });
  steps.push({ id: "segments", label: "Segmenting (cuts + captions + roles)", status: "running" });
  let segments = analysis.segments || [];
  if (!segments.length || options.force) {
    segments = makeSegments({ id: item.id, name: item.name, duration, ...meta }, sceneCuts, captions, {
      minLength: options.minSegmentLength ?? 0.8
    });
    // store back
    const reusable = makeReusableAnalysis({ segments, sceneCuts, captions, analyzedAt: new Date().toISOString(), analysisKey }, { analysisKey });
    await updateLibraryAnalysis(item.id, analysisKey, reusable);
  }
  // attach genre info to segments for viz
  const genreTimelines = autoMarkup.timelines || {};
  const enrichedSegments = segments.map(seg => {
    const overlappingGenres = [];
    const s = seg.start, e = seg.end;
    for (const [tag, ivs] of Object.entries(genreTimelines)) {
      const overlap = ivs.some(iv => Math.max(s, iv.start) < Math.min(e, iv.end));
      if (overlap) overlappingGenres.push(tag);
    }
    return { ...seg, genreTags: overlappingGenres };
  });
  steps[steps.length - 1] = {
    id: "segments",
    label: "Segmenting (cuts + captions + roles)",
    status: "done",
    result: { count: enrichedSegments.length, segments: enrichedSegments.slice(0, 5), hasGenreOverlap: enrichedSegments.some(s => s.genreTags?.length) }
  };
  if (onProgress) onProgress({ type: 'step_complete', step: steps[steps.length-1] });

  // Step 6: Per-tag timelines (final derived)
  if (onProgress) onProgress({ type: 'step_start', id: 'genre-timelines', label: 'Per-tag genre timelines (each tag on own timeline)' });
  steps.push({ id: "genre-timelines", label: "Per-tag genre timelines (each tag on own timeline)", status: "running" });
  const finalTimelines = buildGenreTimelines({ timelines: genreTimelines, segments: enrichedSegments }, duration);
  // For the VLM high-conf part, we can derive a clean high-conf timelines too
  let vlmHighConfTimelines = {};
  if (highConfSceneCues.length > 0) {
    const highConfSegs = highConfSceneCues.map(c => ({
      start: c.start,
      end: c.end,
      tags: c.tags || [],
      confidence: typeof c.salience === 'number' ? c.salience : undefined
    }));
    vlmHighConfTimelines = buildGenreTimelines({ segments: highConfSegs }, duration);
  }
  steps[steps.length - 1] = {
    id: "genre-timelines",
    label: "Per-tag genre timelines (each tag on own timeline)",
    status: "done",
    result: { tagCount: Object.keys(finalTimelines).length, tags: Object.keys(finalTimelines) }
  };
  if (onProgress) onProgress({ type: 'step_complete', step: steps[steps.length-1] });

  // Persist scene VLM captioning results into the library item's auto markup timelines.
  if (Object.keys(finalTimelines).length > 0 || highConfSceneCues.length > 0) {
    await upsertAutoGenreMarkup(itemId, {
      tags: Object.keys(finalTimelines).length ? Object.keys(finalTimelines) : [...new Set(highConfSceneCues.flatMap(c => c.tags || []))],
      segments: highConfSceneCues.length > 0 ? highConfSceneCues.map(c => ({
        start: c.start,
        end: c.end,
        label: (c.tags || []).join(' / '),
        tags: c.tags || [],
        annotation: c.text || c.description || '',
        confidence: typeof c.salience === 'number' ? Math.max(0, Math.min(1, c.salience)) : undefined
      })) : undefined,
      timelines: Object.keys(vlmHighConfTimelines).length > 0 ? vlmHighConfTimelines : finalTimelines,
      description: "Full video scene analysis (scene-vlm via Ollama/LM Studio or custom tagger). Logical scene-based segments downscaled to canonical tags or unclassified. Each segment carries confidence (0-1) from VLM intensity averaged over the phase. Only annotations with confidence >= 0.8 are accepted by default."
    });
  }

  const updated = await getLibraryItem(itemId);
  logger.info('analysis complete (library item updated)', { itemId, analysisKey });
  return {
    item: publicLibraryItemDetail(updated),
    steps,
    analysisKey
  };
}

function mediaMetadata(asset) {
  return {
    duration: asset.duration,
    width: asset.width,
    height: asset.height,
    fps: asset.fps,
    videoCodec: asset.videoCodec,
    audioCodec: asset.audioCodec,
    hasVideo: asset.hasVideo,
    hasAudio: asset.hasAudio,
    format: asset.format,
    bitRate: asset.bitRate
  };
}

function publicProject(project) {
  return {
    ...project,
    assets: project.assets.map(assetPublicFields)
  };
}

function parseMultipart(body, contentType) {
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  if (!match) throw Object.assign(new Error("Missing multipart boundary."), { statusCode: 400 });
  const boundary = Buffer.from(`--${match[1] || match[2]}`);
  const headerSep = Buffer.from("\r\n\r\n");
  const parts = [];
  let cursor = body.indexOf(boundary);
  while (cursor !== -1) {
    cursor += boundary.length;
    if (body[cursor] === 45 && body[cursor + 1] === 45) break;
    if (body[cursor] === 13 && body[cursor + 1] === 10) cursor += 2;
    const headerEnd = body.indexOf(headerSep, cursor);
    if (headerEnd === -1) break;
    const next = body.indexOf(boundary, headerEnd + headerSep.length);
    if (next === -1) break;
    const headerText = body.slice(cursor, headerEnd).toString("utf8");
    let dataEnd = next;
    if (body[dataEnd - 2] === 13 && body[dataEnd - 1] === 10) dataEnd -= 2;
    const data = body.slice(headerEnd + headerSep.length, dataEnd);
    const disposition = /content-disposition:\s*form-data;([^\r\n]+)/i.exec(headerText)?.[1] || "";
    const name = /name="([^"]+)"/i.exec(disposition)?.[1] || "";
    const filename = /filename="([^"]*)"/i.exec(disposition)?.[1] || null;
    parts.push({ name, filename, data, headers: headerText });
    cursor = next;
  }
  return parts;
}

async function handleMedia(req, res, pathname) {
  const [, , projectId, assetId] = pathname.split("/");
  const project = await getProject(projectId);
  const asset = project.assets.find((item) => item.id === assetId);
  if (!asset) throw Object.assign(new Error("Asset not found"), { statusCode: 404 });
  streamFile(req, res, assetAbsPath(asset));
}

async function handleLibraryMedia(req, res, pathname) {
  const [, , itemId] = pathname.split("/");
  const item = await getLibraryItem(itemId);
  if (!item) throw Object.assign(new Error("Library source not found."), { statusCode: 404 });
  streamFile(req, res, libraryAbsPath(item));
}

async function handleLibraryThumb(req, res, url, pathname) {
  const [, , itemId] = pathname.split("/");
  const time = Number(url.searchParams.get("time") || 0);
  const thumb = await ensureLibraryThumbnail(itemId, Number.isFinite(time) ? time : 0);
  res.setHeader("cache-control", "public, max-age=604800, immutable");
  streamFile(req, res, thumb.absPath, "image/jpeg");
}

async function handleLibraryPrecut(req, res, pathname) {
  // Supports:
  // /library-precuts?item=lib_xxx&tag=interview_dialogue&start=12.3&end=18.7
  // or path-based /library-precuts/lib_xxx/interview_dialogue/12300/18700 (times in ms for url safety)
  const u = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  let itemId = u.searchParams.get("item");
  let tag = u.searchParams.get("tag");
  let start = parseFloat(u.searchParams.get("start"));
  let end = parseFloat(u.searchParams.get("end"));

  if (!itemId || !tag || isNaN(start) || isNaN(end)) {
    // try path parse fallback
    const parts = pathname.split("/").filter(Boolean);
    if (parts.length >= 2) itemId = itemId || parts[1];
    if (parts.length >= 3) tag = tag || parts[2];
    if (parts.length >= 4) start = start || (parseInt(parts[3], 10) / 1000);
    if (parts.length >= 5) end = end || (parseInt(parts[4], 10) / 1000);
  }

  if (!itemId || !tag || isNaN(start) || isNaN(end)) {
    logger.warn('precut bad params', { pathname, itemId, tag, start, end });
    res.writeHead(400, {"content-type": "text/plain"});
    res.end("Missing item/tag/start/end for precut");
    return;
  }

  try {
    const item = await getLibraryItem(itemId);
    if (!item) throw Object.assign(new Error("item not found"), { statusCode: 404 });

    // Always compute the canonical location the same way ensure does (deterministic from hash + rounded times)
    const computed = computePrecutPaths(item, tag, start, end);
    let targetAbs = computed.absPath;

    // Ensure it exists (on-demand generation or no-op if present)
    await ensurePrecutSegment(itemId, tag, start, end);

    // small retry for FS visibility on Windows right after write
    for (let attempt = 0; attempt < 3; attempt++) {
      const st = await fs.stat(targetAbs).catch(() => null);
      if (st && st.isFile() && st.size > 4096) break;
      await new Promise(r => setTimeout(r, 100));
    }

    logger.debug('precut serve streaming', { targetAbs, itemId, tag, start, end });
    streamFile(req, res, targetAbs);
  } catch (e) {
    logger.error('precut serve error', { itemId, tag, start, end, error: e.message });
    res.writeHead(e.statusCode || 500, {"content-type": "text/plain"});
    res.end("Precut generation or serve failed: " + e.message);
  }
}

async function handleOutput(req, res, pathname) {
  const [, , projectId, fileName] = pathname.split("/");
  streamFile(req, res, outputPath(projectId, sanitizeFileName(fileName)));
}

async function serveStatic(req, res, pathname) {
  const requested = pathname === "/" ? "index.html" : pathname.slice(1);
  const file = safeJoin(PUBLIC_ROOT, requested);
  const stat = await fs.stat(file).catch(() => null);
  if (!stat?.isFile()) {
    sendText(res, 404, "Not found");
    return;
  }
  streamFile(req, res, file);
}

main().catch((error) => {
  logger.error('Fatal startup error', { error: error.message, stack: error.stack });
  console.error(error);
  process.exit(1);
});
