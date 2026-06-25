const state = {
  items: [],
  selectedId: null,
  detail: null,
  selectedMarkupId: null,
  search: "",
  type: "all",
  dirty: false,
  pendingMarkStart: null,
  selectedSegments: new Set(),
  autosaveTimer: null,
  mediaDuration: 0,
  dragging: null,
  // tag search / video squares state
  tagFilter: new Set(),
  tagSearchResults: [],
  selectedForGroup: new Set(),
  ingestPlaceholders: [],
  groupPreset: "per-tag-clusters",
  groupMinDur: 1.2,
  groupMaxGap: 3.0,
  groupMaxClips: 20,
  targetProjectId: null,
  projectsCache: [],
  activeWorkspace: "sources",
  theme: localStorage.getItem("framecut-library-theme") || "studio",
  sourceBrowserMode: localStorage.getItem("framecut-library-source-browser") || "sources",
  timelineZoom: 1,
  timelineOffset: 0,
  laneMode: localStorage.getItem("framecut-lane-mode") || "multi"
};

const el = {};

const CANONICAL_ACTIVITY_TAGS = new Set([
  "unclassified",
  "interview_dialogue",
  "presentation_lecture",
  "tutorial_demo",
  "conversation_group",
  "walking_moving",
  "running_sports_action",
  "performance_stage",
  "cooking_food_prep",
  "crafting_making",
  "product_closeup",
  "landscape_nature",
  "cityscape_urban",
  "indoor_workspace",
  "outdoor_environment",
  "crowd_event",
  "celebration_ceremony",
  "travel_transport",
  "close_up_face",
  "wide_establishing_shot",
  "b_roll_detail",
  "title_card_graphics",
  "transition_montage",
  "night_scene",
  "daylight_scene"
]);

const GENERIC_ACTIVITY_TAGS = new Set([
  "action-scene_activity",
  "scene_activity",
  "action-general",
  "general"
]);

function normalizeTimelineTag(rawTag) {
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

  if (CANONICAL_ACTIVITY_TAGS.has(tag)) return tag.slice(0, 48);
  const underscore = tag.replace(/-/g, "_");
  if (CANONICAL_ACTIVITY_TAGS.has(underscore)) return underscore.slice(0, 48);
  return tag.slice(0, 48);
}

document.addEventListener("DOMContentLoaded", () => {
  bindElements();
  bindEvents();
  applyTheme(state.theme);
  setLaneMode(state.laneMode);
  setWorkspace(state.activeWorkspace);
  initTagSearchUI();
  setSourceBrowserMode(state.sourceBrowserMode);
  loadLibrary();
});

function bindElements() {
  for (const id of [
    "libraryHealth", "librarySummary", "refreshLibrary", "newMarkup", "saveMarkup", "deleteMarkup",
    "librarySearch", "libraryType", "libraryUpload", "libraryLocalPath", "libraryImportKind",
    "libraryImportLocal", "libraryIngestStatus", "libraryCount", "libraryList", "sourceTitle",
    "sourceMeta", "sourcePreview", "libraryPlay", "markSegment", "clearMark",
    "playbackSpeed", "loopSelection", "timeDisplay", "mediaTimeline", "timelineFill",
    "markupRange", "annotationLanes", "timelineSegments", "timelinePlayhead", "markHint",
    "workspaceModeTitle", "workspaceModeHint", "libraryProjectsPanel", "libraryThemesPanel",
    "projectCount", "projectList", "reloadProjects", "addSelectedSourcesToProjectTop",
    "selectionSummary", "exposureStrip", "exposureCursor", "markStats", "timelineZoom",
    "markupTabs", "markupName", "markupTags",
    "markupDescription", "setSegmentStart", "setSegmentEnd", "segmentStart",
    "segmentEnd", "segmentLabel", "segmentTags", "segmentAnnotation", "addSegment",
    "selectAllSegments", "clearSegmentSelection", "bulkTag", "applyBulkTag",
    "segmentCount", "segmentList", "libraryStatus"
  ]) {
    el[id] = document.getElementById(id);
  }
}

function bindEvents() {
  el.refreshLibrary.addEventListener("click", loadLibrary);
  document.querySelectorAll("[data-workspace-tab]").forEach((button) => {
    button.addEventListener("click", () => setWorkspace(button.dataset.workspaceTab));
  });
  document.querySelectorAll("[data-theme]").forEach((button) => {
    button.addEventListener("click", () => applyTheme(button.dataset.theme));
  });
  document.querySelectorAll("[data-source-browser-mode]").forEach((button) => {
    button.addEventListener("click", () => setSourceBrowserMode(button.dataset.sourceBrowserMode));
  });
  el.reloadProjects?.addEventListener("click", () => loadTargetProjects(document.getElementById("tagSearchContainer")));
  el.addSelectedSourcesToProjectTop?.addEventListener("click", addSelectedSourcesToProject);

  // Add server logs button for detailed timestamped diagnostics (the thing that saves you when stuck)
  if (el.refreshLibrary && el.refreshLibrary.parentNode) {
    const logsBtn = document.createElement("button");
    logsBtn.textContent = "Server Logs";
    logsBtn.style.marginLeft = "6px";
    logsBtn.onclick = showServerLogsModal;
    el.refreshLibrary.parentNode.appendChild(logsBtn);
  }
  el.librarySearch.addEventListener("input", () => {
    state.search = el.librarySearch.value.trim().toLowerCase();
    renderLibraryList();
    renderTagSearchPanel();
  });
  el.libraryType.addEventListener("change", () => {
    state.type = el.libraryType.value;
    renderLibraryList();
    renderTagSearchPanel();
  });
  el.libraryUpload?.addEventListener("change", () => uploadLibraryFiles(el.libraryUpload.files));
  el.libraryImportLocal?.addEventListener("click", importLocalToLibrary);
  el.newMarkup.addEventListener("click", createMarkup);
  el.saveMarkup.addEventListener("click", saveMarkup);
  el.deleteMarkup.addEventListener("click", deleteMarkup);
  el.libraryPlay.addEventListener("click", togglePlayback);
  el.markSegment.addEventListener("click", markSegmentAtPlayhead);
  el.clearMark.addEventListener("click", clearPendingMark);
  el.playbackSpeed.addEventListener("change", () => {
    const media = currentMedia();
    if (media) media.playbackRate = Number(el.playbackSpeed.value || 1);
  });
  el.mediaTimeline.addEventListener("mousedown", handleTimelineMouseDown);
  el.mediaTimeline.addEventListener("click", handleTimelineClick);
  el.mediaTimeline.addEventListener("wheel", handleTimelineWheel, { passive: false });
  el.exposureStrip?.addEventListener("click", (event) => jumpTo(timelineTimeFromEvent(event, el.exposureStrip)));
  document.querySelectorAll("[data-lane-mode]").forEach((button) => {
    button.addEventListener("click", () => setLaneMode(button.dataset.laneMode));
  });
  document.querySelectorAll("[data-zoom-action]").forEach((button) => {
    button.addEventListener("click", () => zoomTimeline(button.dataset.zoomAction));
  });
  document.addEventListener("mousemove", handleTimelineDrag);
  document.addEventListener("mouseup", stopTimelineDrag);
  for (const input of [el.markupName, el.markupTags, el.markupDescription]) {
    input.addEventListener("input", () => {
      syncMarkupFromForm();
      markDirty();
      scheduleAutosave(1000);
    });
  }
  el.setSegmentStart.addEventListener("click", () => setSegmentTime("start"));
  el.setSegmentEnd.addEventListener("click", () => setSegmentTime("end"));
  el.addSegment.addEventListener("click", addSegmentFromForm);
  el.selectAllSegments.addEventListener("click", selectAllSegments);
  el.clearSegmentSelection.addEventListener("click", () => {
    state.selectedSegments.clear();
    renderSegments();
    renderMediaTimeline();
  });
  el.applyBulkTag.addEventListener("click", applyBulkTag);
}

function setLaneMode(mode) {
  state.laneMode = ["multi", "single", "off"].includes(mode) ? mode : "multi";
  localStorage.setItem("framecut-lane-mode", state.laneMode);
  document.querySelectorAll("[data-lane-mode]").forEach((button) => {
    button.classList.toggle("active", button.dataset.laneMode === state.laneMode);
  });
  renderMediaTimeline();
}

function setWorkspace(mode) {
  state.activeWorkspace = mode || "sources";
  document.querySelectorAll("[data-workspace-tab]").forEach((button) => {
    button.classList.toggle("active", button.dataset.workspaceTab === state.activeWorkspace);
  });
  document.querySelectorAll(".workspace-section").forEach((section) => {
    section.hidden = section.dataset.section !== state.activeWorkspace;
  });
  document.body.classList.toggle("show-projects", state.activeWorkspace === "projects");
  document.body.classList.toggle("show-themes", state.activeWorkspace === "themes");
  document.body.classList.toggle("focus-annotate", state.activeWorkspace === "annotate");
  const copy = {
    sources: ["Media Sources", "Search, select, and inspect reusable library media."],
    projects: ["Projects", "Project workspace is separate from source storage; add selected sources here."],
    annotate: ["Annotate", "Fast two-click segment marking, timeline trimming, tags, and descriptions."],
    themes: ["UI Themes", "Switch between proposed visual treatments without touching data."]
  }[state.activeWorkspace] || ["Media Sources", ""];
  if (el.workspaceModeTitle) el.workspaceModeTitle.textContent = copy[0];
  if (el.workspaceModeHint) el.workspaceModeHint.textContent = copy[1];
  renderTagSearchPanel();
  renderProjectList();
}

function setSourceBrowserMode(mode) {
  state.sourceBrowserMode = mode === "segments" ? "segments" : "sources";
  localStorage.setItem("framecut-library-source-browser", state.sourceBrowserMode);
  document.querySelectorAll("[data-source-browser-mode]").forEach((button) => {
    button.classList.toggle("active", button.dataset.sourceBrowserMode === state.sourceBrowserMode);
  });
  const tagPanel = document.getElementById("tagSearchContainer");
  if (tagPanel) tagPanel.hidden = state.sourceBrowserMode !== "segments";
  if (el.libraryList) el.libraryList.hidden = state.sourceBrowserMode !== "sources";
  document.body.classList.toggle("source-browser-segments", state.sourceBrowserMode === "segments");
  document.body.classList.toggle("source-browser-list", state.sourceBrowserMode === "sources");
  if (state.sourceBrowserMode === "segments") {
    renderTagSearchPanel();
    loadTargetProjects(tagPanel);
  } else {
    renderLibraryList();
  }
}

function applyTheme(theme) {
  state.theme = theme || "studio";
  localStorage.setItem("framecut-library-theme", state.theme);
  document.body.dataset.libraryTheme = state.theme;
  document.querySelectorAll("[data-theme]").forEach((button) => {
    button.classList.toggle("active", button.dataset.theme === state.theme);
  });
}

async function api(path, options = {}) {
  const init = { method: options.method || "GET", headers: options.headers || {} };
  if (options.body !== undefined) {
    init.headers["content-type"] = "application/json";
    init.body = JSON.stringify(options.body);
  }
  const response = await fetch(path, init);
  const text = await response.text();
  const data = text ? JSON.parse(text) : {};
  if (!response.ok) throw new Error(data.error || response.statusText);
  return data;
}

function setStatus(message) {
  el.libraryStatus.textContent = message;
  if (el.libraryIngestStatus) el.libraryIngestStatus.textContent = message;
}

async function uploadLibraryFiles(files) {
  if (!files?.length) return;
  for (const file of files) {
    const placeholder = addIngestPlaceholder({
      name: file.name,
      type: kindFromFile(file.name),
      size: file.size,
      status: "uploading",
      progress: 0,
      message: "Preparing upload"
    });
    setStatus(`Uploading ${file.name}`);
    const form = new FormData();
    form.append("file", file);
    try {
      await uploadWithProgress(`/api/library/upload?kind=${encodeURIComponent(kindFromFile(file.name))}`, form, (progress) => {
        updateIngestPlaceholder(placeholder.id, {
          progress,
          message: progress < 100 ? `Uploading ${progress}%` : "Finalizing Library item"
        });
        setStatus(`Uploading ${file.name}: ${progress}%`);
      });
      updateIngestPlaceholder(placeholder.id, {
        status: "queued",
        progress: 100,
        message: "Queued for analysis"
      });
      setStatus(`Queued analysis for ${file.name}`);
    } catch (error) {
      updateIngestPlaceholder(placeholder.id, {
        status: "failed",
        message: error.message || "Upload failed"
      });
      setStatus(`Import failed: ${file.name}`);
    }
  }
  el.libraryUpload.value = "";
  await loadLibrary();
}

const importInflight = new Set();

async function importLocalToLibrary() {
  const file = el.libraryLocalPath.value.trim();
  if (!file) return;
  const inflightKey = `${el.libraryImportKind.value}:${file}`;
  if (importInflight.has(inflightKey)) {
    setStatus("Import already in progress for this file");
    return;
  }
  importInflight.add(inflightKey);
  el.libraryImportLocal?.setAttribute("disabled", "disabled");
  const placeholder = addIngestPlaceholder({
    name: file.split(/[\\/]/).pop() || file,
    type: el.libraryImportKind.value,
    status: "copying",
    progress: 35,
    message: "Copying local file into Library"
  });
  setStatus("Adding local file to Library");
  try {
    await api("/api/library/import-local", {
      method: "POST",
      body: { path: file, kind: el.libraryImportKind.value }
    });
    updateIngestPlaceholder(placeholder.id, {
      status: "queued",
      progress: 100,
      message: "Queued for analysis"
    });
    el.libraryLocalPath.value = "";
    await loadLibrary();
  } catch (error) {
    updateIngestPlaceholder(placeholder.id, {
      status: "failed",
      message: error.message || "Local import failed"
    });
    setStatus(`Import failed: ${error.message}`);
  } finally {
    importInflight.delete(inflightKey);
    el.libraryImportLocal?.removeAttribute("disabled");
  }
}

function uploadWithProgress(url, form, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable) return;
      onProgress(Math.max(1, Math.min(99, Math.round((event.loaded / event.total) * 100))));
    };
    xhr.onload = () => {
      let data = {};
      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : {};
      } catch (error) {
        reject(new Error("Upload response was not valid JSON"));
        return;
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(100);
        resolve(data);
      } else {
        reject(new Error(data.error || xhr.statusText || "Upload failed"));
      }
    };
    xhr.onerror = () => reject(new Error("Upload connection failed"));
    xhr.onabort = () => reject(new Error("Upload aborted"));
    xhr.send(form);
  });
}

function addIngestPlaceholder(input) {
  const item = {
    id: `ingest_${Date.now()}_${Math.random().toString(16).slice(2)}`,
    name: input.name || "media",
    type: input.type || "video",
    size: input.size || 0,
    status: input.status || "pending",
    progress: input.progress || 0,
    message: input.message || "Queued",
    createdAt: new Date().toISOString()
  };
  state.ingestPlaceholders.unshift(item);
  renderLibraryList();
  return item;
}

function updateIngestPlaceholder(id, patch) {
  const item = state.ingestPlaceholders.find((entry) => entry.id === id);
  if (!item) return;
  Object.assign(item, patch || {});
  renderLibraryList();
}

function kindFromFile(name) {
  const lower = String(name || "").toLowerCase();
  if (/\.(mp3|wav|m4a|aac|flac|ogg)$/i.test(lower)) return "music";
  if (/\.(srt|vtt|json|txt)$/i.test(lower)) return "caption";
  return "video";
}

async function loadLibrary() {
  setStatus("Loading library");
  const data = await api("/api/library");
  state.items = data.items || [];
  state.ingestPlaceholders = state.ingestPlaceholders.filter((item) => item.status === "failed");
  el.libraryHealth.textContent = "Local";
  renderLibraryList();
  renderTagSearchPanel();
  if (state.sourceBrowserMode === "segments") loadTargetProjects(document.getElementById("tagSearchContainer"));
  if (!state.selectedId && state.items.length) await selectItem(state.items[0].id);
  else if (state.selectedId) await selectItem(state.selectedId);
  else renderEmptyDetail();
  setStatus("Ready");
}

function renderLibraryList() {
  const items = state.items.filter(matchesFilter);
  el.libraryCount.textContent = `${state.items.length} items`;
  updateSelectionSummary();
  const placeholders = state.ingestPlaceholders.filter(matchesIngestFilter);
  if (!items.length && !placeholders.length) {
    el.libraryList.innerHTML = `<div class="asset-meta">No library sources match this filter.</div>`;
    return;
  }
  const placeholderHtml = placeholders.map(renderIngestPlaceholder).join("");
  const itemHtml = items.map((item) => {
    const selected = item.id === state.selectedId ? " selected" : "";
    const tags = (item.tags || []).slice(0, 4).map((tag) => `<span>${escapeHtml(tag)}</span>`).join("");
    const checked = state.selectedForGroup.has(item.id) ? " checked" : "";
    const analysis = analysisStatusText(item);
    const thumb = item.type === "video"
      ? `<div class="library-thumb-wrap"><button type="button" class="library-thumb-delete" data-delete-library="${escapeAttr(item.id)}" title="Remove from library">&#128465;</button><img class="library-thumb" loading="lazy" src="${thumbnailUrl(item, 0.25)}" alt=""></div>`
      : `<div class="library-thumb-wrap"><button type="button" class="library-thumb-delete" data-delete-library="${escapeAttr(item.id)}" title="Remove from library">&#128465;</button><div class="library-thumb ${escapeHtml(item.type)}">${escapeHtml(item.type === "music" ? "Audio" : "File")}</div></div>`;
    return `
      <div class="library-item${selected}" role="button" tabindex="0" data-library-id="${escapeAttr(item.id)}">
        ${thumb}
        <span class="library-item-main">
          <span class="library-row-top">
            <span class="asset-type ${escapeHtml(item.type)}">${escapeHtml(item.type)}</span>
            <label class="source-select"><input type="checkbox" data-source-select="${escapeAttr(item.id)}"${checked}> use</label>
          </span>
          <b>${escapeHtml(item.name)}</b>
          <small>${formatDuration(item.duration)}${item.width ? ` · ${item.width}x${item.height}` : ""}</small>
          <small>${item.markupCount || 0} markups · ${item.segmentCount || 0} segments${item.timelineTagCount ? ` · ${item.timelineTagCount} timelines` : ""}${item.precutCount ? ` · ${item.precutCount} precut` : ""}</small>
          ${item.analysisProxy ? `<small class="analysis-proxy">analysis proxy · ${escapeHtml(item.analysisProxy.maxSide || "")}p</small>` : ""}
          <small class="analysis-state ${escapeAttr(analysis.state)}">${escapeHtml(analysis.label)}</small>
          <span class="asset-tags">${tags}</span>
          <span class="library-item-actions">
            <span class="seg-link tag-link" data-tag-id="${escapeAttr(item.id)}">tagging</span>
            <span class="seg-link" data-seg-id="${escapeAttr(item.id)}">segmentation</span>
          </span>
        </span>
      </div>
    `;
  }).join("");
  el.libraryList.innerHTML = placeholderHtml + itemHtml;
  el.libraryList.querySelectorAll("[data-delete-library]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const id = btn.dataset.deleteLibrary;
      const item = state.items.find((x) => x.id === id);
      if (!item) return;
      if (!confirm(`Remove "${item.name}" from the library? This cannot be undone.`)) return;
      try {
        await api(`/api/library/${encodeURIComponent(id)}`, { method: "DELETE" });
        if (state.selectedId === id) {
          state.selectedId = null;
          state.detail = null;
        }
        state.selectedForGroup.delete(id);
        await loadLibrary();
        setStatus("Removed from library");
      } catch (err) {
        setStatus(`Delete failed: ${err.message}`);
      }
    });
  });
  el.libraryList.querySelectorAll("[data-library-id]").forEach((button) => {
    button.addEventListener("click", (e) => {
      if (e.target.closest(".seg-link") || e.target.closest("[data-source-select]") || e.target.closest("[data-delete-library]")) return;
      selectItem(button.dataset.libraryId);
    });
    button.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        selectItem(button.dataset.libraryId);
      }
    });
  });
  el.libraryList.querySelectorAll("[data-source-select]").forEach((input) => {
    input.addEventListener("click", (e) => e.stopPropagation());
    input.addEventListener("change", () => {
      if (input.checked) state.selectedForGroup.add(input.dataset.sourceSelect);
      else state.selectedForGroup.delete(input.dataset.sourceSelect);
      updateSelectionSummary();
      renderProjectList();
      renderTagSearchPanel();
    });
  });
  el.libraryList.querySelectorAll(".seg-link").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (btn.dataset.tagId) {
        location.href = `tagging.html?id=${encodeURIComponent(btn.dataset.tagId)}`;
        return;
      }
      location.href = `segments.html?id=${encodeURIComponent(btn.dataset.segId)}`;
    });
  });
}

function analysisStatusText(item) {
  const status = item.analysisStatus || {};
  if (item.type === "caption") return { state: "complete", label: "metadata only" };
  if (status.state === "running") {
    const phase = status.phase === "proxy" ? "creating proxy" : "analysis running";
    return { state: "running", label: status.message || phase };
  }
  if (status.state === "pending") return { state: "pending", label: "analysis queued" };
  if (status.state === "failed") return { state: "failed", label: `analysis failed${status.attempts ? ` · retry ${status.attempts}` : ""}${status.lastError ? ` · ${status.lastError.slice(0, 42)}` : ""}` };
  if (item.analyzed) return { state: "complete", label: "analysis complete" };
  return { state: "pending", label: "analysis will run" };
}

function renderIngestPlaceholder(item) {
  const pct = Math.max(0, Math.min(100, Number(item.progress || 0)));
  const failed = item.status === "failed";
  return `
    <div class="library-item ingest-placeholder ${escapeAttr(item.status)}">
      <div class="library-thumb ingest-thumb">
        <span class="loader-ring"></span>
      </div>
      <span class="library-item-main">
        <span class="library-row-top">
          <span class="asset-type ${escapeHtml(item.type)}">${escapeHtml(item.type)}</span>
          <span class="asset-meta">${escapeHtml(formatBytes(item.size))}</span>
        </span>
        <b>${escapeHtml(item.name)}</b>
        <small>${escapeHtml(item.message || "Importing")}</small>
        <span class="ingest-progress" aria-label="Import progress">
          <span style="width:${failed ? 100 : pct}%"></span>
        </span>
        <small class="analysis-state ${failed ? "failed" : "running"}">${failed ? "import failed" : `${pct}%`}</small>
      </span>
    </div>
  `;
}

function matchesIngestFilter(item) {
  if (state.type !== "all" && state.type !== item.type) return false;
  if (!state.search) return true;
  return String(item.name || "").toLowerCase().includes(state.search);
}

function thumbnailUrl(item, time = 0) {
  return `/library-thumb/${encodeURIComponent(item.id)}?time=${Math.max(0, Number(time) || 0).toFixed(3)}`;
}

function updateSelectionSummary() {
  const count = state.selectedForGroup.size;
  if (el.selectionSummary) el.selectionSummary.textContent = `${count} selected for project`;
}

function matchesFilter(item) {
  if (state.type === "marked" && !(item.markupCount > 0)) return false;
  if (!["all", "marked"].includes(state.type) && item.type !== state.type) return false;
  if (!state.search) return true;
  const haystack = [
    item.name,
    item.originalName,
    item.type,
    ...(item.tags || [])
  ].join(" ").toLowerCase();
  return haystack.includes(state.search);
}

async function selectItem(id) {
  if (state.dirty && !confirm("Discard unsaved markup changes?")) return;
  state.selectedId = id;
  state.dirty = false;
  const data = await api(`/api/library/${encodeURIComponent(id)}`);
  state.detail = data.item;
  state.selectedMarkupId = state.detail.markups?.[0]?.id || null;
  state.selectedSegments.clear();
  state.pendingMarkStart = null;
  state.timelineZoom = 1;
  state.timelineOffset = 0;
  renderLibraryList();
  renderDetail();
  renderTagSearchPanel();
}

function renderEmptyDetail() {
  state.detail = null;
  state.selectedMarkupId = null;
  state.mediaDuration = 0;
  state.selectedSegments.clear();
  state.pendingMarkStart = null;
  el.sourceTitle.textContent = "Select a library source";
  el.sourceMeta.textContent = "Idle";
  el.sourcePreview.innerHTML = "";
  el.markupTabs.innerHTML = "";
  el.segmentList.innerHTML = "";
  el.segmentCount.textContent = "0 segments";
  setEditorEnabled(false);
  renderMediaTimeline();
}

function renderDetail() {
  const item = state.detail;
  if (!item) return renderEmptyDetail();
  const tlInfo = item.timelineTagCount ? ` · ${item.timelineTagCount} tag timelines` : "";
  el.librarySummary.textContent = `${item.name} · ${item.markupCount || 0} markups · ${item.segmentCount || 0} segments${tlInfo}`;
  el.sourceTitle.textContent = item.name;
  el.sourceMeta.textContent = `${item.type} · ${formatDuration(item.duration)}`;
  renderPreview(item);

  document.getElementById("sourceAnnotationTimelines")?.remove();

  renderMarkupTabs();
  renderMarkupEditor();
  setEditorEnabled(Boolean(item));
  updateMarkerUi();

  if (item.type !== "video") {
    document.getElementById("libAnalyzeBtn")?.remove();
    document.getElementById("libShowSegBtn")?.remove();
  }

  // Add per-video Analyze button for visualization of steps (themes + segmenting)
  if (item.type === "video") {
    let btn = document.getElementById("libAnalyzeBtn");
    if (!btn) {
      btn = document.createElement("button");
      btn.id = "libAnalyzeBtn";
      btn.textContent = "Analyze (visualize all steps incl. theme mapping + segmenting)";
      btn.style.cssText = "margin-top:8px;width:100%;background:#222;color:#ff9aa2;border:1px solid #444;padding:6px;cursor:pointer";
      el.sourcePreview.parentNode.appendChild(btn);
    }
    btn.onclick = () => analyzeLibraryItemViz(item);
  }

  // Dedicated video page for segmentation, own timeline (grouped), annotations (auto + manual layers), pre-cut segments for fast loading
  if (item.type === "video") {
    let segBtn = document.getElementById("libShowSegBtn");
    if (!segBtn) {
      segBtn = document.createElement("button");
      segBtn.id = "libShowSegBtn";
      segBtn.textContent = "Open video page: segmentation, timeline, pre-cuts (separate layer)";
      segBtn.style.cssText = "margin-top:6px;width:100%;background:#1f2a22;color:#9f9;border:1px solid #444;padding:5px;cursor:pointer;font-size:12px";
      // place near analyze
      const ref = document.getElementById("libAnalyzeBtn") || el.sourcePreview;
      if (ref && ref.parentNode) ref.parentNode.appendChild(segBtn);
      else el.sourcePreview.parentNode.appendChild(segBtn);
    }
    segBtn.onclick = () => {
      location.href = `segments.html?id=${encodeURIComponent(item.id)}`;
    };

    let tagBtn = document.getElementById("libTaggingLabBtn");
    if (!tagBtn) {
      tagBtn = document.createElement("button");
      tagBtn.id = "libTaggingLabBtn";
      tagBtn.textContent = "Open Tagging Lab (descriptions, captions, tag editing)";
      tagBtn.style.cssText = "margin-top:6px;width:100%;background:#1a2430;color:#9cf;border:1px solid #444;padding:5px;cursor:pointer;font-size:12px";
      const ref = document.getElementById("libShowSegBtn") || document.getElementById("libAnalyzeBtn") || el.sourcePreview;
      if (ref && ref.parentNode) ref.parentNode.appendChild(tagBtn);
    }
    tagBtn.onclick = () => {
      location.href = `tagging.html?id=${encodeURIComponent(item.id)}`;
    };
  }
}

function renderPreview(item) {
  const src = `/library-media/${encodeURIComponent(item.id)}`;
  if (item.type === "video") {
    el.sourcePreview.innerHTML = `<video id="libraryMedia" src="${escapeAttr(src)}" poster="${thumbnailUrl(item, 0.25)}" playsinline preload="metadata"></video>`;
  } else if (item.type === "music") {
    el.sourcePreview.innerHTML = `<audio id="libraryMedia" src="${escapeAttr(src)}" controls preload="metadata"></audio>`;
  } else {
    el.sourcePreview.innerHTML = `<div class="health-empty">Caption and sidecar files can still hold markups, but preview is not available.</div>`;
  }
  bindMediaEvents();
}

function bindMediaEvents() {
  const media = currentMedia();
  if (!media) {
    state.mediaDuration = Number(state.detail?.duration || 0);
    renderMediaTimeline();
    return;
  }
  media.playbackRate = Number(el.playbackSpeed.value || 1);
  media.addEventListener("loadedmetadata", () => {
    state.mediaDuration = Number(media.duration || state.detail?.duration || 0);
    updateTimeDisplay();
    renderMediaTimeline();
  });
  media.addEventListener("timeupdate", () => {
    enforceSegmentLoop(media);
    updateTimeDisplay();
    renderMediaTimeline();
  });
  media.addEventListener("play", () => {
    el.libraryPlay.textContent = "Pause";
  });
  media.addEventListener("pause", () => {
    el.libraryPlay.textContent = "Play";
  });
  media.addEventListener("ended", () => {
    el.libraryPlay.textContent = "Play";
  });
}

function renderMarkupTabs() {
  const markups = state.detail?.markups || [];
  if (!markups.length) {
    el.markupTabs.innerHTML = `<div class="asset-meta">No markups yet. Create one for this source.</div>`;
    return;
  }
  el.markupTabs.innerHTML = markups.map((markup) => {
    const active = markup.id === state.selectedMarkupId ? " active" : "";
    return `<button class="markup-tab${active}" data-markup-id="${escapeAttr(markup.id)}">${escapeHtml(markup.name)} <span>${markup.segments?.length || 0}</span></button>`;
  }).join("");
  el.markupTabs.querySelectorAll("[data-markup-id]").forEach((button) => {
    button.addEventListener("click", () => {
      if (state.dirty && !confirm("Discard unsaved markup changes?")) return;
      state.selectedMarkupId = button.dataset.markupId;
      state.dirty = false;
      state.selectedSegments.clear();
      state.pendingMarkStart = null;
      renderDetail();
    });
  });
}

function renderMarkupEditor() {
  const markup = selectedMarkup();
  if (!markup) {
    el.markupName.value = "";
    el.markupTags.value = "";
    el.markupDescription.value = "";
    renderSegments();
    return;
  }
  el.markupName.value = markup.name || "";
  el.markupTags.value = (markup.tags || []).join(", ");
  el.markupDescription.value = markup.description || "";
  renderSegments();
  renderMediaTimeline();
}

function renderSegments() {
  const markup = selectedMarkup();
  const segments = markup?.segments || [];
  el.segmentCount.textContent = `${segments.length} segments`;
  el.addSegment.disabled = !markup;
  el.markSegment.disabled = !state.detail;
  el.clearMark.disabled = state.pendingMarkStart == null;
  if (!segments.length) {
    el.segmentList.innerHTML = `<div class="asset-meta">No segments in this markup yet.</div>`;
    renderMediaTimeline();
    return;
  }
  el.segmentList.innerHTML = segments.map((segment) => `
    <div class="segment-card${state.selectedSegments.has(segment.id) ? " selected" : ""}" data-segment-id="${escapeAttr(segment.id)}">
      <div class="segment-head">
        <button data-jump="${escapeAttr(segment.start)}">${formatDuration(segment.start)}-${formatDuration(segment.end)}</button>
        ${segment.confidence !== undefined ? `<span style="font-size:9px;color:#8f9;margin-left:4px;" title="annotation confidence">c:${(segment.confidence*100).toFixed(0)}%</span>` : ''}
        <button data-remove="${escapeAttr(segment.id)}">Remove</button>
      </div>
      ${segmentThumbHtml(segment)}
      <div class="segment-time-grid">
        <label>Start <input data-field="start" type="number" min="0" step="0.01" value="${escapeAttr(segment.start)}"></label>
        <label>End <input data-field="end" type="number" min="0" step="0.01" value="${escapeAttr(segment.end)}"></label>
      </div>
      <label>Label <input data-field="label" value="${escapeAttr(segment.label || "")}"></label>
      <label>Tags <input data-field="tags" value="${escapeAttr((segment.tags || []).join(", "))}"></label>
      <label>Annotation <textarea data-field="annotation">${escapeHtml(segment.annotation || "")}</textarea></label>
    </div>
  `).join("");
  el.segmentList.querySelectorAll(".segment-card").forEach((card) => {
    card.addEventListener("click", (event) => {
      if (event.target.closest("button,input,textarea")) return;
      selectSegment(card.dataset.segmentId, event.ctrlKey || event.metaKey || event.shiftKey);
    });
    card.addEventListener("focusin", () => {
      if (!state.selectedSegments.has(card.dataset.segmentId)) {
        selectSegment(card.dataset.segmentId, false, false);
        el.segmentList.querySelectorAll(".segment-card").forEach((node) => {
          node.classList.toggle("selected", node === card);
        });
        renderMediaTimeline();
      }
    });
  });
  el.segmentList.querySelectorAll("[data-remove]").forEach((button) => {
    button.addEventListener("click", () => removeSegment(button.dataset.remove));
  });
  el.segmentList.querySelectorAll("[data-jump]").forEach((button) => {
    button.addEventListener("click", () => {
      const card = button.closest("[data-segment-id]");
      if (card) selectSegment(card.dataset.segmentId, false, false);
      jumpTo(Number(button.dataset.jump || 0));
      renderSegments();
      renderMediaTimeline();
    });
  });
  el.segmentList.querySelectorAll("[data-field]").forEach((input) => {
    input.addEventListener("input", () => updateSegmentField(input));
    input.addEventListener("change", () => scheduleAutosave(250));
  });
  renderMediaTimeline();
}

function segmentThumbHtml(segment) {
  if (state.detail?.type !== "video") return "";
  return `<button class="segment-thumb" data-jump="${escapeAttr(segment.start)}" title="Preview segment start"><img src="${thumbnailUrl(state.detail, segment.start)}" loading="lazy" alt=""></button>`;
}

async function createMarkup() {
  if (!state.detail) return;
  setStatus("Creating markup");
  const data = await api(`/api/library/${encodeURIComponent(state.detail.id)}/markups`, {
    method: "POST",
    body: { name: `Markup ${state.detail.markups.length + 1}` }
  });
  state.detail = data.item;
  state.selectedMarkupId = data.markup.id;
  state.selectedSegments.clear();
  state.pendingMarkStart = null;
  state.dirty = false;
  updateCachedItem(data.item);
  renderDetail();
  renderLibraryList();
  setStatus("Markup created");
}

async function saveMarkup() {
  const markup = selectedMarkup();
  if (!state.detail || !markup) return;
  syncMarkupFromForm();
  setStatus("Saving markup");
  const data = await api(`/api/library/${encodeURIComponent(state.detail.id)}/markups/${encodeURIComponent(markup.id)}`, {
    method: "PUT",
    body: markup
  });
  state.detail = data.item;
  state.selectedMarkupId = data.markup.id;
  state.dirty = false;
  updateCachedItem(data.item);
  renderDetail();
  renderLibraryList();
  setStatus("Markup saved");
  el.saveMarkup.disabled = true;
}

async function deleteMarkup() {
  const markup = selectedMarkup();
  if (!state.detail || !markup) return;
  if (!confirm(`Delete markup "${markup.name}"?`)) return;
  setStatus("Deleting markup");
  const data = await api(`/api/library/${encodeURIComponent(state.detail.id)}/markups/${encodeURIComponent(markup.id)}`, {
    method: "DELETE"
  });
  state.detail = data.item;
  state.selectedMarkupId = state.detail.markups?.[0]?.id || null;
  state.dirty = false;
  updateCachedItem(data.item);
  renderDetail();
  renderLibraryList();
  setStatus("Markup deleted");
}

function addSegmentFromForm() {
  const markup = selectedMarkup();
  if (!markup) return;
  const start = Number(el.segmentStart.value || 0);
  const end = Number(el.segmentEnd.value || 0);
  if (!(end > start)) {
    setStatus("Segment end must be after start");
    return;
  }
  const segment = createLocalSegment({
    start,
    end,
    label: el.segmentLabel.value.trim(),
    tags: parseTags(el.segmentTags.value),
    annotation: el.segmentAnnotation.value.trim()
  });
  el.segmentLabel.value = "";
  el.segmentTags.value = "";
  el.segmentAnnotation.value = "";
  selectSegment(segment.id, false);
  markDirty();
  scheduleAutosave(250);
  renderSegments();
}

function createLocalSegment(input) {
  const markup = selectedMarkup();
  if (!markup) return null;
  markup.segments = markup.segments || [];
  const index = markup.segments.length + 1;
  const base = state.detail?.name ? state.detail.name.replace(/\.[^.]+$/, "") : "segment";
  const segment = {
    id: input.id || makeClientId("seg"),
    start: round(input.start),
    end: round(input.end),
    label: input.label || `${base} ${String(index).padStart(2, "0")}`,
    tags: input.tags || [],
    annotation: input.annotation || ""
  };
  markup.segments.push(segment);
  markup.segments.sort((a, b) => a.start - b.start);
  return segment;
}

function removeSegment(id) {
  const markup = selectedMarkup();
  if (!markup) return;
  markup.segments = (markup.segments || []).filter((segment) => segment.id !== id);
  state.selectedSegments.delete(id);
  markDirty();
  scheduleAutosave(250);
  renderSegments();
}

function updateSegmentField(input) {
  const card = input.closest("[data-segment-id]");
  const markup = selectedMarkup();
  const segment = markup?.segments?.find((item) => item.id === card?.dataset.segmentId);
  if (!segment) return;
  if (input.dataset.field === "tags") segment.tags = parseTags(input.value);
  else if (input.dataset.field === "start") segment.start = round(Math.max(0, Number(input.value || 0)));
  else if (input.dataset.field === "end") segment.end = round(Math.max(segment.start + 0.01, Number(input.value || 0)));
  else segment[input.dataset.field] = input.value;
  if (segment.end <= segment.start) segment.end = round(segment.start + 0.01);
  markup.segments.sort((a, b) => a.start - b.start);
  markDirty();
  scheduleAutosave(1000);
  renderMediaTimeline();
}

function syncMarkupFromForm() {
  const markup = selectedMarkup();
  if (!markup) return;
  markup.name = el.markupName.value.trim() || "Untitled markup";
  markup.tags = parseTags(el.markupTags.value);
  markup.description = el.markupDescription.value;
}

function selectedMarkup() {
  return state.detail?.markups?.find((markup) => markup.id === state.selectedMarkupId) || null;
}

async function ensureMarkup() {
  if (selectedMarkup()) return selectedMarkup();
  if (!state.detail) return null;
  const data = await api(`/api/library/${encodeURIComponent(state.detail.id)}/markups`, {
    method: "POST",
    body: { name: "Quick marks", tags: ["quick"] }
  });
  state.detail = data.item;
  state.selectedMarkupId = data.markup.id;
  updateCachedItem(data.item);
  renderDetail();
  renderLibraryList();
  return selectedMarkup();
}

async function markSegmentAtPlayhead() {
  const media = currentMedia();
  if (!state.detail) return;
  const markup = await ensureMarkup();
  if (!markup) return;
  const time = round(media?.currentTime || Number(el.segmentStart.value || 0));
  if (state.pendingMarkStart == null) {
    state.pendingMarkStart = time;
    el.segmentStart.value = time;
    updateMarkerUi();
    renderMediaTimeline();
    setStatus(`Start mark set at ${formatDuration(time)}`);
    return;
  }
  const start = Math.min(state.pendingMarkStart, time);
  const end = Math.max(state.pendingMarkStart, time);
  if (end - start < 0.03) {
    setStatus("End mark is too close to start");
    return;
  }
  const segment = createLocalSegment({ start, end });
  state.pendingMarkStart = null;
  selectSegment(segment.id, false);
  jumpTo(start);
  if (media && el.loopSelection.checked) media.play().catch(() => {});
  markDirty();
  updateMarkerUi();
  renderSegments();
  scheduleAutosave(120);
  setStatus(`Segment added ${formatDuration(start)}-${formatDuration(end)}`);
}

function clearPendingMark() {
  state.pendingMarkStart = null;
  updateMarkerUi();
  renderMediaTimeline();
  setStatus("Pending mark cleared");
}

function updateMarkerUi() {
  const hasSource = Boolean(state.detail);
  el.markSegment.disabled = !hasSource;
  el.clearMark.disabled = state.pendingMarkStart == null;
  el.markSegment.textContent = state.pendingMarkStart == null ? "Mark start" : "Mark end";
  el.markHint.textContent = state.pendingMarkStart == null
    ? "Click Mark start while watching. Click again to finish the segment."
    : `Start at ${formatDuration(state.pendingMarkStart)}. Click Mark end to create the segment immediately.`;
}

function togglePlayback() {
  const media = currentMedia();
  if (!media) return;
  if (media.paused) media.play().catch(() => {});
  else media.pause();
}

function currentMedia() {
  return document.getElementById("libraryMedia");
}

function updateTimeDisplay() {
  const media = currentMedia();
  const current = media?.currentTime || 0;
  const duration = media?.duration || state.mediaDuration || state.detail?.duration || 0;
  el.timeDisplay.textContent = `${formatDuration(current)} / ${formatDuration(duration)}`;
}

function selectedSegment() {
  const markup = selectedMarkup();
  if (!markup || state.selectedSegments.size !== 1) return null;
  const [id] = [...state.selectedSegments];
  return markup.segments?.find((segment) => segment.id === id) || null;
}

function enforceSegmentLoop(media) {
  if (!el.loopSelection.checked) return;
  const segment = selectedSegment();
  if (!segment || media.paused) return;
  if (media.currentTime < segment.start - 0.04) return;
  if (media.currentTime >= segment.end) media.currentTime = segment.start;
}

function renderMediaTimeline() {
  const duration = timelineDuration();
  const media = currentMedia();
  const current = media?.currentTime || 0;
  keepTimelineCursorVisible(current);
  const pct = timeToTimelinePct(current);
  el.timelineFill.style.width = `${pct}%`;
  el.timelinePlayhead.style.left = `${pct}%`;
  if (el.exposureCursor) el.exposureCursor.style.left = `${duration ? clamp(current / duration, 0, 1) * 100 : 0}%`;
  if (el.timelineZoom) el.timelineZoom.textContent = `${Math.round(state.timelineZoom * 100)}%`;

  if (state.pendingMarkStart != null && duration) {
    const left = timeToTimelinePct(state.pendingMarkStart);
    el.markupRange.hidden = false;
    el.markupRange.style.left = `${left}%`;
    el.markupRange.style.width = "2px";
  } else {
    el.markupRange.hidden = true;
  }

  const markup = selectedMarkup();
  const segments = markup?.segments || [];
  updateMarkStats(segments);
  renderAnnotationLanes();
  el.timelineSegments.innerHTML = segments.map((segment) => {
    const box = intervalToTimelineBox(segment.start, segment.end);
    if (!box.visible) return "";
    const selected = state.selectedSegments.has(segment.id) ? " selected" : "";
    return `
      <div class="timeline-segment${selected}" data-segment-id="${escapeAttr(segment.id)}" style="left:${box.left}%;width:${box.width}%">
        <span class="timeline-handle left" data-handle="left"></span>
        <span class="timeline-segment-label">${escapeHtml(segment.label || "")}</span>
        <span class="timeline-handle right" data-handle="right"></span>
      </div>
    `;
  }).join("");
}

function timelineWindow() {
  const duration = timelineDuration();
  if (!duration) return { start: 0, end: 1, span: 1, duration: 0 };
  const zoom = clamp(state.timelineZoom || 1, 1, 24);
  state.timelineZoom = zoom;
  const span = duration / zoom;
  const maxStart = Math.max(0, duration - span);
  state.timelineOffset = clamp(state.timelineOffset || 0, 0, maxStart);
  return {
    start: state.timelineOffset,
    end: state.timelineOffset + span,
    span,
    duration
  };
}

function timeToTimelinePct(time) {
  const view = timelineWindow();
  if (!view.duration) return 0;
  return clamp((Number(time || 0) - view.start) / view.span, 0, 1) * 100;
}

function intervalToTimelineBox(start, end) {
  const view = timelineWindow();
  const s = Number(start || 0);
  const e = Number(end || s);
  if (!view.duration || e < view.start || s > view.end) return { visible: false, left: 0, width: 0 };
  const visibleStart = clamp(s, view.start, view.end);
  const visibleEnd = clamp(e, view.start, view.end);
  const left = ((visibleStart - view.start) / view.span) * 100;
  const width = Math.max(0.4, ((visibleEnd - visibleStart) / view.span) * 100);
  return { visible: true, left, width };
}

function keepTimelineCursorVisible(time) {
  const duration = timelineDuration();
  if (!duration || state.timelineZoom <= 1) return;
  const view = timelineWindow();
  const current = Number(time || 0);
  if (current >= view.start && current <= view.end) return;
  state.timelineOffset = clamp(current - view.span * 0.5, 0, duration - view.span);
}

function annotationTimelines() {
  const item = state.detail;
  if (!item) return {};
  const out = {};
  for (const [tag, intervals] of Object.entries(item.genreTimelines || {})) {
    const canonical = normalizeTimelineTag(tag);
    if (canonical && Array.isArray(intervals) && intervals.length) {
      out[canonical] = [...(out[canonical] || []), ...intervals];
    }
  }
  for (const markup of item.markups || []) {
    if (!markup?.timelines) continue;
    for (const [tag, intervals] of Object.entries(markup.timelines)) {
      const canonical = normalizeTimelineTag(tag);
      if (!Array.isArray(intervals) || !intervals.length) continue;
      if (!canonical) continue;
      out[canonical] = [...(out[canonical] || []), ...intervals];
    }
  }
  for (const tag of Object.keys(out)) {
    out[tag] = dedupeTimelineIntervals(out[tag]);
  }
  return out;
}

function dedupeTimelineIntervals(intervals, tolerance = 0.05) {
  const out = [];
  for (const iv of (intervals || []).slice().sort((a, b) => Number(a.start) - Number(b.start) || Number(a.end) - Number(b.end))) {
    const start = Number(iv.start || 0);
    const end = Number(iv.end || 0);
    if (!(end > start)) continue;
    const duplicate = out.find((existing) =>
      Math.abs(Number(existing.start || 0) - start) <= tolerance &&
      Math.abs(Number(existing.end || 0) - end) <= tolerance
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

function renderAnnotationLanes() {
  if (!el.annotationLanes) return;
  const timelines = annotationTimelines();
  const tags = Object.keys(timelines).sort();
  if (state.laneMode === "off" || !tags.length) {
    el.annotationLanes.innerHTML = "";
    el.mediaTimeline.classList.remove("has-annotation-lanes", "single-annotation-lane");
    return;
  }
  const visibleTags = state.laneMode === "single"
    ? tags.slice(0, 1)
    : tags.slice(0, 18);
  const hiddenCount = Math.max(0, tags.length - visibleTags.length);
  el.mediaTimeline.classList.add("has-annotation-lanes");
  el.mediaTimeline.classList.toggle("single-annotation-lane", state.laneMode === "single");
  el.annotationLanes.innerHTML = visibleTags.map((tag) => {
    const intervals = timelines[tag] || [];
    const bars = intervals.map((iv) => {
      const box = intervalToTimelineBox(iv.start, iv.end);
      if (!box.visible) return "";
      const conf = typeof iv.confidence === "number" ? iv.confidence : 0.82;
      return `<button class="annotation-interval" data-lane-start="${escapeAttr(iv.start)}" style="left:${box.left}%;width:${box.width}%;--lane-color:${getColorForTag(tag)};--lane-alpha:${0.38 + conf * 0.54}" title="${escapeAttr(`${tag}: ${Number(iv.start).toFixed(1)}-${Number(iv.end).toFixed(1)}s`)}"></button>`;
    }).join("");
    return `
      <div class="annotation-lane" data-tag="${escapeAttr(tag)}">
        <button class="annotation-remove" data-rm-lane-tag="${escapeAttr(tag)}" title="Remove tag from this video">×</button>
        <span class="annotation-lane-label">${escapeHtml(tag)}</span>
        <div class="annotation-lane-track">${bars}</div>
      </div>
    `;
  }).join("") + (hiddenCount ? `<div class="annotation-lane-more">+${hiddenCount} hidden lanes · use single/multi or search tags</div>` : "");

  el.annotationLanes.querySelectorAll("[data-lane-start]").forEach((node) => {
    node.addEventListener("click", (event) => {
      event.stopPropagation();
      jumpTo(Number(node.dataset.laneStart || 0));
    });
  });
  el.annotationLanes.querySelectorAll("[data-rm-lane-tag]").forEach((node) => {
    node.addEventListener("click", (event) => {
      event.stopPropagation();
      const tag = node.dataset.rmLaneTag;
      if (state.detail?.id && tag) removeTagFromItem(state.detail.id, tag);
    });
  });
}

function updateMarkStats(segments = selectedMarkup()?.segments || []) {
  if (!el.markStats) return;
  const selected = selectedSegment();
  if (selected) {
    const span = Math.max(0, selected.end - selected.start);
    const tags = (selected.tags || []).slice(0, 3).join(", ") || "untagged";
    el.markStats.textContent = `${segments.length} marked · selected ${formatDuration(span)} · ${tags}`;
    return;
  }
  const total = segments.reduce((sum, segment) => sum + Math.max(0, Number(segment.end) - Number(segment.start)), 0);
  el.markStats.textContent = `${segments.length} marked · ${formatDuration(total)} total`;
}

function timelineDuration() {
  return Number(state.mediaDuration || state.detail?.duration || currentMedia()?.duration || 0);
}

function handleTimelineClick(event) {
  if (state.dragging || event.target.closest(".timeline-segment")) return;
  jumpTo(timelineTimeFromEvent(event));
}

function handleTimelineMouseDown(event) {
  if (event.target.closest(".annotation-interval,.annotation-remove")) return;
  const segmentNode = event.target.closest(".timeline-segment");
  if (!segmentNode) return;
  event.preventDefault();
  const markup = selectedMarkup();
  const segment = markup?.segments?.find((item) => item.id === segmentNode.dataset.segmentId);
  if (!segment) return;
  selectSegment(segment.id, event.ctrlKey || event.metaKey || event.shiftKey);
  state.dragging = {
    segmentId: segment.id,
    mode: event.target.dataset.handle || "move",
    startX: event.clientX,
    original: { ...segment }
  };
}

function handleTimelineDrag(event) {
  if (!state.dragging) return;
  const markup = selectedMarkup();
  const segment = markup?.segments?.find((item) => item.id === state.dragging.segmentId);
  if (!segment) return;
  const rect = el.mediaTimeline.getBoundingClientRect();
  const view = timelineWindow();
  const duration = view.duration;
  const delta = (event.clientX - state.dragging.startX) / Math.max(1, rect.width) * view.span;
  if (state.dragging.mode === "left") {
    segment.start = round(clamp(state.dragging.original.start + delta, 0, segment.end - 0.03));
  } else if (state.dragging.mode === "right") {
    segment.end = round(clamp(state.dragging.original.end + delta, segment.start + 0.03, duration || Number.MAX_SAFE_INTEGER));
  } else {
    const span = state.dragging.original.end - state.dragging.original.start;
    const start = clamp(state.dragging.original.start + delta, 0, Math.max(0, duration - span));
    segment.start = round(start);
    segment.end = round(start + span);
  }
  el.segmentStart.value = segment.start;
  el.segmentEnd.value = segment.end;
  markDirty();
  renderMediaTimeline();
  renderSegments();
}

function stopTimelineDrag() {
  if (!state.dragging) return;
  state.dragging = null;
  scheduleAutosave(250);
}

function timelineTimeFromEvent(event, node = el.mediaTimeline) {
  const rect = node.getBoundingClientRect();
  const pct = clamp((event.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
  if (node === el.mediaTimeline) {
    const view = timelineWindow();
    return round(view.start + pct * view.span);
  }
  return round(pct * timelineDuration());
}

function handleTimelineWheel(event) {
  const duration = timelineDuration();
  if (!duration) return;
  event.preventDefault();
  const rect = el.mediaTimeline.getBoundingClientRect();
  const hoverPct = clamp((event.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
  const before = timelineWindow();
  const hoverTime = before.start + hoverPct * before.span;
  const factor = event.deltaY < 0 ? 1.22 : 1 / 1.22;
  applyTimelineZoom(factor, hoverTime, hoverPct);
  renderMediaTimeline();
}

function zoomTimeline(action) {
  const duration = timelineDuration();
  if (!duration) return;
  const media = currentMedia();
  const view = timelineWindow();
  const anchor = media?.currentTime || view.start + view.span * 0.5;
  applyTimelineZoom(action === "in" ? 1.22 : 1 / 1.22, anchor, 0.5);
  renderMediaTimeline();
}

function applyTimelineZoom(factor, anchorTime, anchorPct = 0.5) {
  const duration = timelineDuration();
  if (!duration) return;
  state.timelineZoom = clamp((state.timelineZoom || 1) * factor, 1, 24);
  const afterSpan = duration / state.timelineZoom;
  state.timelineOffset = clamp(anchorTime - anchorPct * afterSpan, 0, Math.max(0, duration - afterSpan));
}

function selectSegment(id, additive = false, shouldRender = true) {
  const markup = selectedMarkup();
  const segment = markup?.segments?.find((item) => item.id === id);
  if (!segment) return;
  if (!additive) state.selectedSegments.clear();
  if (state.selectedSegments.has(id) && additive) state.selectedSegments.delete(id);
  else state.selectedSegments.add(id);
  el.segmentStart.value = segment.start;
  el.segmentEnd.value = segment.end;
  el.segmentLabel.value = segment.label || "";
  el.segmentTags.value = (segment.tags || []).join(", ");
  el.segmentAnnotation.value = segment.annotation || "";
  jumpTo(segment.start);
  if (shouldRender) {
    renderSegments();
    renderMediaTimeline();
  }
}

function selectAllSegments() {
  const markup = selectedMarkup();
  state.selectedSegments = new Set((markup?.segments || []).map((segment) => segment.id));
  renderSegments();
  renderMediaTimeline();
}

function applyBulkTag() {
  const markup = selectedMarkup();
  if (!markup) return;
  const tags = parseTags(el.bulkTag.value);
  if (!tags.length) return;
  const ids = state.selectedSegments.size
    ? state.selectedSegments
    : new Set((markup.segments || []).map((segment) => segment.id));
  for (const segment of markup.segments || []) {
    if (!ids.has(segment.id)) continue;
    segment.tags = [...new Set([...(segment.tags || []), ...tags])];
  }
  el.bulkTag.value = "";
  markDirty();
  renderSegments();
  scheduleAutosave(250);
}

function setEditorEnabled(enabled) {
  for (const node of [
    el.newMarkup, el.saveMarkup, el.deleteMarkup, el.markupName, el.markupTags, el.markupDescription,
    el.setSegmentStart, el.setSegmentEnd, el.segmentStart, el.segmentEnd, el.segmentLabel,
    el.segmentTags, el.segmentAnnotation
  ]) {
    node.disabled = !enabled;
  }
  el.addSegment.disabled = !enabled || !selectedMarkup();
  if (enabled) el.deleteMarkup.disabled = !selectedMarkup();
}

function setSegmentTime(kind) {
  const media = document.getElementById("libraryMedia");
  const time = round(media?.currentTime || 0);
  if (kind === "start") el.segmentStart.value = time;
  else el.segmentEnd.value = Math.max(time, Number(el.segmentStart.value || 0) + 0.01);
}

function jumpTo(time) {
  const media = document.getElementById("libraryMedia");
  if (media) media.currentTime = Math.max(0, time);
}

function updateCachedItem(detail) {
  const index = state.items.findIndex((item) => item.id === detail.id);
  const summary = {
    ...state.items[index],
    ...detail,
    markups: undefined,
    metadata: undefined,
    analysisKeys: undefined
  };
  if (index === -1) state.items.unshift(summary);
  else state.items[index] = summary;
}

function markDirty() {
  state.dirty = true;
  el.saveMarkup.disabled = false;
  setStatus("Unsaved markup changes");
}

function scheduleAutosave(delay = 700) {
  window.clearTimeout(state.autosaveTimer);
  state.autosaveTimer = window.setTimeout(() => {
    saveMarkup().catch((error) => setStatus(error.message));
  }, delay);
}

function parseTags(value) {
  return [...new Set(String(value || "")
    .split(",")
    .map((tag) => tag.trim().toLowerCase().replace(/\s+/g, "-"))
    .filter(Boolean))]
    .slice(0, 32);
}

function formatDuration(value) {
  const safe = Math.max(0, Number(value) || 0);
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${minutes}:${seconds.toFixed(2).padStart(5, "0")}`;
}

function formatBytes(value) {
  const bytes = Math.max(0, Number(value) || 0);
  if (!bytes) return "";
  const units = ["B", "KB", "MB", "GB"];
  let amount = bytes;
  let unit = 0;
  while (amount >= 1024 && unit < units.length - 1) {
    amount /= 1024;
    unit += 1;
  }
  return `${amount.toFixed(unit ? 1 : 0)} ${units[unit]}`;
}

function round(value, places = 3) {
  const factor = 10 ** places;
  return Math.round((Number(value) || 0) * factor) / factor;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, Number(value) || 0));
}

function makeClientId(prefix) {
  return `${prefix}_${Math.random().toString(16).slice(2)}${Date.now().toString(16)}`;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function analyzeLibraryItemViz(item) {
  if (!item || !item.id) return;
  setStatus("Starting real-time captioning & analysis...");

  const { modal, update } = showLiveAnalysisVisualizer(item);

  try {
    const body = { 
      force: true,
      captioners: ["scene-vlm", "sidecar", "filename"]
    };

    const resp = await fetch(`/api/library/${encodeURIComponent(item.id)}/analyze?stream=1`, {
      method: "POST",
      headers: { 
        "Content-Type": "application/json",
        "Accept": "text/event-stream"
      },
      body: JSON.stringify(body)
    });

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split('\n\n');
      buffer = parts.pop() || '';
      for (const part of parts) {
        if (part.startsWith('data: ')) {
          try {
            const event = JSON.parse(part.slice(6));
            update(event);
          } catch (e) {}
        }
      }
    }

    // refresh detail at end
    const fresh = await api(`/api/library/${encodeURIComponent(item.id)}`);
    state.detail = fresh.item;
    updateCachedItem(fresh.item);
    renderDetail();
    renderTagSearchPanel();
    setStatus("Real-time analysis complete");
  } catch (e) {
    setStatus("Viz analyze error: " + e.message);
    if (modal && modal.parentNode) modal.parentNode.removeChild(modal);
  }
}

function showAnalysisVisualizer(item, steps = null) {
  if (!item) return;
  if (!steps || !steps.length) steps = buildStepsFromLibraryItem(item);

  const modal = document.createElement("div");
  modal.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,0.8);z-index:99999;display:flex;align-items:center;justify-content:center";
  modal.innerHTML = `
    <div style="background:#111;color:#ddd;max-width:940px;width:96%;max-height:92vh;overflow:auto;border:1px solid #444;border-radius:6px;padding:14px">
      <div style="display:flex;justify-content:space-between;margin-bottom:10px">
        <strong>Analysis Pipeline — ${escapeHtml(item.name || "")}</strong>
        <button id="closeLibViz" style="background:#222;color:#ddd;border:1px solid #555;padding:2px 8px">Close</button>
      </div>
      <div id="libVizSteps" style="display:flex;flex-direction:column;gap:8px"></div>
      <div style="font-size:11px;opacity:0.65;margin-top:10px">Visual breakdown of the analysis steps. Theme mapping shows per-tag timelines. Segmenting incorporates semantic tag relations.</div>
    </div>
  `;
  document.body.appendChild(modal);

  const cont = modal.querySelector("#libVizSteps");
  steps.forEach((step, i) => {
    const el = document.createElement("div");
    el.style.cssText = "background:#1c1c1c;border:1px solid #333;padding:8px;border-radius:3px";
    let inner = `<div><b>${i+1}. ${escapeHtml(step.label || step.id)}</b> <small>[${step.status||"done"}]</small></div>`;
    const r = step.result || {};
    if (step.id === "themes" && r.timelines) {
      inner += `<div>Tags: <span style="color:#ff9aa2">${escapeHtml((r.tags||[]).join(", "))}</span></div>`;
      inner += renderMiniTimelinesLib(r.timelines, item.duration || 60);
    } else if (step.id === "segments") {
      inner += `<div>${r.count || 0} segments created. ${r.hasGenreOverlap ? "Genre overlaps present." : ""}</div>`;
    } else if (step.id === "genre-timelines") {
      inner += `<div>${r.tagCount} tags have their own independent timelines.</div>`;
    } else if (step.id === "logical_segmentation_and_canonical_classification") {
      inner += `<div style="color:#ff9aa2;font-size:11px"><b>Logical segmentation + downscale to canonical or unclassified:</b> ${escapeHtml(r.note || "Activity-based logical segments; tags normalized from list.")}</div>`;
    } else if (r) {
      inner += `<div style="font-size:11px;opacity:0.8">${escapeHtml(JSON.stringify(r).slice(0,220))}</div>`;
    }
    el.innerHTML = inner;
    cont.appendChild(el);
  });

  // extra final timelines viz
  const auto = (item.markups || []).find(m => (m.name || "").includes("Auto"));
  if (auto && auto.timelines) {
    const ex = document.createElement("div");
    ex.style.marginTop = "8px";
    ex.innerHTML = "<b>Final per-tag theme timelines (each on own track)</b>" + renderMiniTimelinesLib(auto.timelines, item.duration || 60);
    cont.appendChild(ex);
  }

  modal.querySelector("#closeLibViz").onclick = () => modal.remove();
}

function getColorForTag(tag) {
  let hash = 0;
  for (let i = 0; i < tag.length; i++) {
    hash = tag.charCodeAt(i) + ((hash << 5) - hash);
  }
  const hue = Math.abs(hash) % 360;
  return `hsl(${hue}, 65%, 55%)`;
}

function renderMiniTimelinesLib(timelines, dur = 60, opts = {}) {
  if (!timelines || !Object.keys(timelines).length) return "";
  const total = Math.max(1, dur);
  const removable = !!opts.removable;
  const itemId = opts.itemId || (state.detail && state.detail.id) || "";
  let h = `<div style="font-size:8px; border:1px solid #444; background:#0f0f0f; padding:2px; margin-top:4px;" class="mini-lanes${removable ? " removable" : ""}">`;
  // Ruler
  h += `<div style="height:12px; background:#1f1f1f; position:relative; margin-bottom:2px; border-bottom:1px solid #555; font-size:6px;">`;
  const tickCount = 6;
  for (let i = 0; i <= tickCount; i++) {
    const pct = (i / tickCount) * 100;
    const time = (i / tickCount) * total;
    h += `<div style="position:absolute; left:${pct}%; top:0; bottom:0; border-left:1px solid #666;"></div>`;
    h += `<div style="position:absolute; left:${pct}%; top:0; font-size:5px; color:#888; transform:translateX(-50%); white-space:nowrap;">${formatDuration(time)}</div>`;
  }
  h += `</div>`;
  // Parallel compact lanes
  const sorted = Object.keys(timelines).sort();
  sorted.forEach(tag => {
    const ivs = timelines[tag] || [];
    const color = getColorForTag(tag);
    h += `<div style="display:flex; align-items:center; margin:1px 0; height:14px;">`;
    const rm = removable ? `<span data-rm-lane-tag="${escapeAttr(tag)}" data-rm-item="${escapeAttr(itemId)}" title="Remove tag from this video" style="margin-right:3px;cursor:pointer;color:#b42318;font-weight:900">×</span>` : "";
    h += `<span style="width:95px; font-size:7px; color:#ff9aa2; overflow:hidden; text-overflow:ellipsis; padding-right:2px; flex-shrink:0; display:flex; align-items:center;">${rm}${escapeHtml(tag)}</span>`;
    h += `<div style="flex:1; height:8px; background:#0a0a0a; position:relative; border:1px solid #333;">`;
    ivs.forEach(iv => {
      const l = Math.max(0, (iv.start / total) * 100);
      const w = Math.max(0.4, ((iv.end - iv.start) / total) * 100);
      const conf = typeof iv.confidence === 'number' ? iv.confidence : 0.82;
      const op = 0.35 + conf * 0.6;
      const confStr = ` conf:${(conf*100).toFixed(0)}%`;
      h += `<div data-lane-start="${escapeAttr(iv.start)}" title="${tag}: ${iv.start.toFixed(1)}s–${iv.end.toFixed(1)}s${confStr}" style="position:absolute;left:${l}%;width:${w}%;top:0;bottom:0;background:${color};opacity:${op};border-radius:1px;cursor:pointer;"></div>`;
    });
    h += `</div></div>`;
  });
  h += `</div>`;
  return h;
}

function buildStepsFromLibraryItem(item) {
  const steps = [];
  const meta = item.metadata || {};
  steps.push({id:"probe", label:"Probe media", status:"done", result: meta});

  const lastA = item.lastAnalysisKey && item.analysis ? item.analysis[item.lastAnalysisKey] : {};
  if (lastA.sceneCuts) steps.push({id:"scenes", label:"Scene cut detection", status:"done", result:{count: lastA.sceneCuts.length}});
  if (lastA.captions) steps.push({id:"captions", label:"Captions", status:"done", result:{count: lastA.captions.length}});

  const auto = (item.markups||[]).find(m => m.name === "Auto: semantic content tags");
  if (auto) {
    steps.push({id:"themes", label:"Semantic content themes mapping", status:"done", result:{tags: auto.tags, timelines: auto.timelines || {}}});
  }
  const segCount = lastA.segments ? lastA.segments.length : (item.segmentCount || 0);
  if (segCount) steps.push({id:"segments", label:"Segmenting", status:"done", result:{count: segCount}});

  const gt = item.genreTimelines || (auto && auto.timelines) || {};
  if (Object.keys(gt).length) steps.push({id:"genre-timelines", label:"Per-tag timelines", status:"done", result:{tagCount: Object.keys(gt).length}});
  return steps;
}

/** Live real-time visualizer (same as in app.js for the library page) */
function showLiveAnalysisVisualizer(item) {
  const modal = document.createElement("div");
  modal.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,0.8);z-index:99999;display:flex;align-items:center;justify-content:center";
  modal.innerHTML = `
    <div style="background:#111;color:#ddd;max-width:940px;width:96%;max-height:92vh;overflow:auto;border:1px solid #444;border-radius:6px;padding:14px">
      <div style="display:flex;justify-content:space-between;margin-bottom:10px">
        <strong>Live Captioning & Analysis — ${escapeHtml(item.name || "")}</strong>
        <button id="closeLibLiveViz" style="background:#222;color:#ddd;border:1px solid #555;padding:2px 8px">Close</button>
      </div>
      <div id="libLiveProgress" style="margin-bottom:10px;font-family:monospace;font-size:12px;background:#1c1c1c;padding:8px;border-radius:4px;max-height:100px;overflow:auto;white-space:pre-wrap"></div>
      <div id="libLiveSteps"></div>
      <div id="libLiveActivities" style="margin-top:10px">
        <b>Live activities (real-time VLM feedback)</b>
        <div id="libLiveActivitiesList" style="font-size:11px;max-height:120px;overflow:auto;background:#1c1c1c;padding:5px;border-radius:3px"></div>
      </div>
      <div id="libLiveTimelines" style="margin-top:10px"></div>
    </div>
  `;
  document.body.appendChild(modal);

  const progressEl = modal.querySelector("#libLiveProgress");
  const stepsEl = modal.querySelector("#libLiveSteps");
  const activitiesList = modal.querySelector("#libLiveActivitiesList");
  const timelinesEl = modal.querySelector("#libLiveTimelines");

  let liveSteps = [];
  let liveActivities = [];
  let liveTimelines = {};

  const renderLiveTimelines = () => {
    if (!Object.keys(liveTimelines).length) { timelinesEl.innerHTML = ''; return; }
    let h = `<b>Live per-tag timelines</b>` + renderMiniTimelinesLib(liveTimelines, item.duration || 60);
    timelinesEl.innerHTML = h;
  };

  const update = (event) => {
    if (event.message || event.type) {
      const line = document.createElement('div');
      line.textContent = `[${new Date().toLocaleTimeString()}] ${event.message || event.type}`;
      progressEl.appendChild(line);
      progressEl.scrollTop = progressEl.scrollHeight;
    }

    if (event.type === 'step_start' || event.type === 'step_complete') {
      const id = event.step ? event.step.id : event.id;
      const idx = liveSteps.findIndex(s => s.id === id);
      const sd = event.step || {id: event.id, label: event.label, status: 'running'};
      if (idx >= 0) liveSteps[idx] = {...liveSteps[idx], ...sd};
      else liveSteps.push(sd);
      stepsEl.innerHTML = '';
      liveSteps.forEach((s,i) => {
        const d = document.createElement('div');
        d.style.cssText="background:#1c1c1c;border:1px solid #333;padding:6px;margin:3px 0;border-radius:3px";
        d.innerHTML = `<b>${i+1}. ${escapeHtml(s.label||s.id)}</b> [${s.status||'running'}]`;
        stepsEl.appendChild(d);
      });
    }

    if (event.type === 'activity_detected') {
      liveActivities.unshift(event);
      if (liveActivities.length > 20) liveActivities.length=20;
      activitiesList.innerHTML = liveActivities.map(a => `<div>${(a.time||0).toFixed(1)}s → <span style="color:#ff9aa2">${escapeHtml((a.tags||[]).join(','))}</span></div>`).join('');
      const lastA = liveActivities[0];
      if (lastA && lastA.tags && lastA.tags[0]) {
        const p = lastA.tags[0];
        if (!liveTimelines[p]) liveTimelines[p]=[];
        liveTimelines[p].push({start: lastA.time||0, end:(lastA.time||0)+1.5});
        liveTimelines[p].sort((x,y)=>x.start-y.start);
        renderLiveTimelines();
      }
    }

    if (event.type === 'captioning_complete' || event.type === 'done') {
      if (event.item) {
        // Collect full captioning results and map to library timeline
        state.detail = event.item;
        updateCachedItem(event.item);
        renderDetail();  // this will show the updated markups, segments, and genreTimelines in the library UI
        renderTagSearchPanel();
        // Automatically select the Auto markup so the logical activity timeline (from captioning) is shown in the media timeline
        const autoMk = (state.detail.markups || []).find(m => m.name && m.name.toLowerCase().includes('auto'));
        if (autoMk) {
          state.selectedMarkupId = autoMk.id;
          state.selectedSegments.clear();
          renderMarkupTabs();
          renderMarkupEditor();
          updateMarkerUi();
          renderMediaTimeline();
        }
      }
    }
  };

  modal.querySelector("#closeLibLiveViz").onclick = () => modal.remove();

  renderLiveTimelines();
  return { modal, update };
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/'/g, "&#39;");
}

/** Simple modal to view detailed timestamped server logs (saves hours when stuck "where and why") */
async function showServerLogsModal() {
  const modal = document.createElement("div");
  modal.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,0.85);z-index:999999;display:flex;align-items:center;justify-content:center;padding:12px";
  modal.innerHTML = `
    <div style="background:#111;color:#ddd;width:96%;max-width:1100px;max-height:86vh;display:flex;flex-direction:column;border:1px solid #444;border-radius:8px;overflow:hidden">
      <div style="padding:8px 12px;background:#1a1a1a;display:flex;align-items:center;gap:8px">
        <strong>Server Logs (timestamped, detailed)</strong>
        <span style="margin-left:auto;font-size:11px;color:#888">Level: <span id="logLevel"></span> — auto-refreshes every 4s</span>
        <button id="closeLogs" style="background:#222;border:1px solid #555;color:#ddd;padding:2px 10px">Close</button>
        <button id="refreshLogs" style="background:#222;border:1px solid #555;color:#ddd;padding:2px 10px">Refresh</button>
        <button id="clearLogsBuf" style="background:#222;border:1px solid #555;color:#ddd;padding:2px 10px">Clear buffer</button>
      </div>
      <div id="logsContent" style="flex:1;overflow:auto;padding:8px;font-family:monospace;font-size:12px;white-space:pre-wrap;background:#0a0a0a"></div>
      <div style="padding:6px 10px;background:#1a1a1a;font-size:11px;color:#888">
        Use LOG_LEVEL=debug in env for more detail. Logs also written to data/logs/framecut-*.log
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  const content = modal.querySelector("#logsContent");
  const lvlEl = modal.querySelector("#logLevel");

  async function loadLogs() {
    try {
      const data = await api("/api/logs?limit=150");
      lvlEl.textContent = data.level || "info";
      if (!data.logs || !data.logs.length) {
        content.textContent = "(no logs yet)";
        return;
      }
      content.innerHTML = data.logs.map(l => {
        const ts = l.ts || "";
        const lvl = (l.level || "").padEnd(5);
        let line = `[${ts}] [${lvl}] ${l.message || ""}`;
        if (l.data) {
          try { line += " " + JSON.stringify(l.data); } catch {}
        }
        const color = l.level === "ERROR" ? "#ff9aa2" : l.level === "WARN" ? "#f7c85f" : "#ddd";
        return `<div style="color:${color};margin:1px 0">${escapeHtml(line)}</div>`;
      }).join("");
      content.scrollTop = content.scrollHeight;
    } catch (e) {
      content.textContent = "Failed to load logs: " + e.message;
    }
  }

  modal.querySelector("#closeLogs").onclick = () => modal.remove();
  modal.querySelector("#refreshLogs").onclick = loadLogs;
  modal.querySelector("#clearLogsBuf").onclick = async () => {
    try {
      // No dedicated clear API, just note. User can restart or we can add later.
      content.innerHTML = "<em>Buffer clear not implemented server-side (restart server or ignore old entries). New logs will appear.</em>";
    } catch {}
  };

  await loadLogs();
  const iv = setInterval(loadLogs, 4000);
  modal.addEventListener("remove", () => clearInterval(iv), { once: true });
}

window.showServerLogsModal = showServerLogsModal;

/* ===================== TAG SEARCH + HOVER VIDEO SQUARES + GROUPING + REMOVE ===================== */

function initTagSearchUI() {
  const container = document.getElementById("tagSearchContainer");
  if (!container) return;
  container.innerHTML = `
    <div class="tag-search-head">
      <span class="title">Tag search &amp; clip selection</span>
      <span style="font-size:10px;color:#666">cached thumbnails · click to select source · click × to remove tag</span>
      <button id="tsRefresh" type="button" style="height:22px;padding:0 6px;font-size:11px;margin-left:auto">Refresh tags</button>
      <button id="tsClearSel" type="button" style="height:22px;padding:0 6px;font-size:11px">Clear sel</button>
      <button id="tsSelAll" type="button" style="height:22px;padding:0 6px;font-size:11px">Select all results</button>
    </div>
    <div class="tag-chips" id="tagFilterChips"></div>
    <div class="video-squares" id="tagVideoSquares" style="margin:6px 0"></div>
    <div class="grouping-bar" id="groupingBar">
      <label>Preset
        <select id="groupPreset">
          <option value="per-tag-clusters">Per-tag clusters (longest first)</option>
          <option value="longest-phases">Longest phases overall</option>
          <option value="tag-sequence">Sequence by tag order</option>
          <option value="balanced-mix">Balanced round-robin mix</option>
          <option value="all-intervals">All qualifying intervals (no merge)</option>
        </select>
      </label>
      <label>Min dur <input id="groupMinDur" type="number" step="0.1" min="0.2" value="1.2" style="width:58px"></label>
      <label>Max gap <input id="groupMaxGap" type="number" step="0.5" min="0" value="3" style="width:52px"></label>
      <label>Max clips <input id="groupMaxClips" type="number" step="1" min="1" value="20" style="width:52px"></label>
      <button id="groupApply" type="button">Apply grouping to selected</button>
      <button id="addSourcesToProject" type="button" title="Add checked video sources as assets to a project">Add selected videos to project…</button>
      <label style="margin-left:6px">Target
        <select id="targetProject" style="min-width:120px"><option value="">— pick project —</option></select>
      </label>
    </div>
    <div id="groupProposals" class="group-proposals" style="display:none"></div>
  `;

  // wire controls
  container.querySelector("#tsRefresh").onclick = () => renderTagSearchPanel(true);
  container.querySelector("#tsClearSel").onclick = () => {
    state.selectedForGroup.clear();
    renderTagSearchPanel();
  };
  container.querySelector("#tsSelAll").onclick = () => {
    (state.tagSearchResults || []).forEach(r => state.selectedForGroup.add(r.id));
    renderTagSearchPanel();
  };
  const presetSel = container.querySelector("#groupPreset");
  presetSel.value = state.groupPreset;
  presetSel.onchange = () => { state.groupPreset = presetSel.value; };
  container.querySelector("#groupMinDur").value = state.groupMinDur;
  container.querySelector("#groupMinDur").onchange = (e) => { state.groupMinDur = parseFloat(e.target.value) || 1.2; };
  container.querySelector("#groupMaxGap").value = state.groupMaxGap;
  container.querySelector("#groupMaxGap").onchange = (e) => { state.groupMaxGap = parseFloat(e.target.value) || 3; };
  container.querySelector("#groupMaxClips").value = state.groupMaxClips;
  container.querySelector("#groupMaxClips").onchange = (e) => { state.groupMaxClips = parseInt(e.target.value) || 20; };

  container.querySelector("#groupApply").onclick = applyGroupingToSelection;
  container.querySelector("#addSourcesToProject").onclick = addSelectedSourcesToProject;

  // load projects for target select (non blocking)
  loadTargetProjects(container);

  // expose for refresh after remove
  window.__tagSearchRender = () => renderTagSearchPanel();

  // initial render will happen after library load populates state.items
}

async function loadTargetProjects(container) {
  try {
    const data = await api("/api/projects");
    state.projectsCache = data.projects || [];
    const sel = container?.querySelector("#targetProject");
    if (!sel) return;
    const cur = sel.value;
    sel.innerHTML = `<option value="">— pick project —</option>` +
      state.projectsCache.map(p => `<option value="${escapeAttr(p.id)}">${escapeHtml(p.name || p.id)}</option>`).join("");
    if (cur) sel.value = cur;
    sel.onchange = () => { state.targetProjectId = sel.value || null; };
    renderProjectList();
  } catch (e) {
    // ignore, user can still use squares
  }
}

function renderProjectList() {
  if (!el.projectList) return;
  const projects = state.projectsCache || [];
  if (el.projectCount) el.projectCount.textContent = `${projects.length} projects`;
  if (!projects.length) {
    el.projectList.innerHTML = `<div class="asset-meta">No projects loaded. Create a project in Studio, then reload.</div>`;
    return;
  }
  const selectedSources = state.selectedForGroup.size;
  el.projectList.innerHTML = projects.map((project) => {
    const active = project.id === state.targetProjectId ? " active" : "";
    const assets = Array.isArray(project.assets) ? project.assets.length : 0;
    const clips = project.timeline?.tracks
      ? project.timeline.tracks.reduce((sum, track) => sum + (track.clips?.length || 0), 0)
      : 0;
    return `
      <button class="project-card${active}" data-project-id="${escapeAttr(project.id)}" type="button">
        <b>${escapeHtml(project.name || project.id)}</b>
        <span>${assets} assets · ${clips} clips</span>
        <small>${selectedSources ? `${selectedSources} selected sources ready to add` : "Select media sources in the left rail"}</small>
      </button>
    `;
  }).join("");
  el.projectList.querySelectorAll("[data-project-id]").forEach((button) => {
    button.addEventListener("click", () => {
      state.targetProjectId = button.dataset.projectId;
      const sel = document.querySelector("#targetProject");
      if (sel) sel.value = state.targetProjectId;
      renderProjectList();
    });
  });
}

function collectAllTags() {
  const s = new Set();
  for (const it of (state.items || [])) {
    for (const t of (it.timelineTags || it.tags || [])) if (t) s.add(t);
  }
  return [...s].sort();
}

function renderTagSearchPanel(forceRefetchTags = false) {
  const container = document.getElementById("tagSearchContainer");
  if (!container) return;
  if (state.sourceBrowserMode !== "segments") return;
  const chipsEl = container.querySelector("#tagFilterChips");
  const squaresEl = container.querySelector("#tagVideoSquares");
  if (!chipsEl || !squaresEl) return;

  // tags
  const allTags = collectAllTags();
  chipsEl.innerHTML = "";
  if (!allTags.length) {
    chipsEl.innerHTML = `<span style="font-size:11px;color:#666">No tags yet — run Analyze on videos to populate Auto timelines.</span>`;
  } else {
    allTags.forEach(tag => {
      const active = state.tagFilter.has(tag);
      const chip = document.createElement("span");
      chip.className = `tag-chip${active ? " active" : ""}`;
      chip.innerHTML = `${escapeHtml(tag)} <span class="x" title="toggle filter">×</span>`;
      chip.onclick = (ev) => {
        if (ev.target.classList.contains("x")) {
          // just toggle like normal
        }
        if (state.tagFilter.has(tag)) state.tagFilter.delete(tag);
        else state.tagFilter.add(tag);
        renderTagSearchPanel();
      };
      chipsEl.appendChild(chip);
    });
  }

  // filter items that have at least one of the selected tags (or all if no filter)
  let filtered = state.items || [];
  if (state.tagFilter.size > 0) {
    filtered = filtered.filter(it => {
      const its = new Set([...(it.timelineTags || []), ...(it.tags || [])]);
      for (const t of state.tagFilter) if (its.has(t)) return true;
      return false;
    });
  }
  // also respect the top librarySearch + type a bit (simple overlap)
  if (state.search) {
    const q = state.search;
    filtered = filtered.filter(it => {
      const hay = [it.name, it.originalName, ...(it.tags||[]), ...(it.timelineTags||[])].join(" ").toLowerCase();
      return hay.includes(q);
    });
  }
  if (state.type !== "all" && state.type !== "marked") {
    filtered = filtered.filter(it => it.type === state.type);
  } else if (state.type === "marked") {
    filtered = filtered.filter(it => (it.markupCount||0) > 0);
  }

  state.tagSearchResults = filtered;

  // render squares
  squaresEl.innerHTML = "";
  if (!filtered.length) {
    squaresEl.innerHTML = `<div style="padding:8px;font-size:11px;color:#666">No matching tagged sources. Select tags above or analyze more videos.</div>`;
    return;
  }

  filtered.forEach(item => {
    const div = document.createElement("div");
    div.className = "video-square" + (state.selectedForGroup.has(item.id) ? " selected" : "");
    div.dataset.id = item.id;

    const d = Number(item.duration || 0);
    const durStr = d ? formatDuration(d) : "";

    // build tag chips for this item (prefer timelineTags)
    const itsTags = [...new Set([...(item.timelineTags || []), ...(item.tags || [])])].slice(0, 6);
    const tagsHtml = itsTags.map(t => {
      const match = state.tagFilter.has(t) ? ' style="background:#ff9aa2;color:#111"' : '';
      return `<span class="sq-tag"${match} data-tag="${escapeAttr(t)}" data-item="${escapeAttr(item.id)}">${escapeHtml(t)}<span class="rm" title="Remove this tag from video">×</span></span>`;
    }).join("");

    div.innerHTML = `
      ${item.type === "video"
        ? `<img loading="lazy" src="${thumbnailUrl(item, 0.25)}" alt="">`
        : `<div class="sq-file">${escapeHtml(item.type || "file")}</div>`}
      <div class="sq-label">${escapeHtml(item.name || item.originalName || item.id)}</div>
      <div class="sq-duration">${durStr}</div>
      <div class="sq-tags">${tagsHtml}</div>
      <button class="sq-seg" style="position:absolute;top:2px;left:2px;font-size:8px;padding:0 3px;height:14px;background:#222;color:#ff9aa2;border:1px solid #444;border-radius:2px;" title="Open dedicated segmented view for this video's tagged phases">seg</button>
    `;
    if (item.precutCount) {
      const pre = document.createElement("div");
      pre.style.cssText = "position:absolute;top:16px;right:2px;font-size:7px;background:rgba(20,50,35,0.75);color:#9c9;padding:0 2px;border-radius:2px;";
      pre.textContent = "pre";
      pre.title = `${item.precutCount} pre-cut segments ready for fast load`;
      div.appendChild(pre);
    }

    // select for group on click (not on tag rm)
    div.onclick = (e) => {
      if (e.target.closest(".sq-tag")) return;
      if (state.selectedForGroup.has(item.id)) state.selectedForGroup.delete(item.id);
      else state.selectedForGroup.add(item.id);
      div.classList.toggle("selected", state.selectedForGroup.has(item.id));
      renderLibraryList();
      renderProjectList();
      updateSelectionSummary();
    };

    // remove tag handlers (delegated on chips)
    div.querySelectorAll(".sq-tag .rm").forEach(rm => {
      rm.onclick = async (e) => {
        e.stopPropagation();
        const tag = rm.parentElement.dataset.tag;
        const iid = rm.parentElement.dataset.item;
        if (!iid || !tag) return;
        await removeTagFromItem(iid, tag);
        // squares will be re-rendered by the remove helper via window.__tagSearchRender
      };
    });

    // double click opens in detail
    div.ondblclick = () => selectItem(item.id);

    // seg button -> dedicated page (lightweight, no millions of elements on main screens)
    const segBtn = div.querySelector(".sq-seg");
    if (segBtn) {
      segBtn.onclick = (e) => {
        e.stopPropagation();
        location.href = `segments.html?id=${encodeURIComponent(item.id)}`;
      };
    }

    squaresEl.appendChild(div);
  });

  // show count hint
  const head = container.querySelector(".tag-search-head");
  if (head) {
    let cnt = head.querySelector(".res-count");
    if (!cnt) { cnt = document.createElement("span"); cnt.className="res-count"; cnt.style.cssText="margin-left:8px;font-size:10px;color:#666"; head.appendChild(cnt); }
    cnt.textContent = `${filtered.length} result${filtered.length===1?"":"s"} · ${state.selectedForGroup.size} selected`;
  }
  updateSelectionSummary();
}

async function removeTagFromItem(itemId, tag) {
  if (!itemId || !tag) return;
  setStatus(`Removing tag "${tag}" …`);
  try {
    const data = await api(`/api/library/${encodeURIComponent(itemId)}/remove-tag`, {
      method: "POST",
      body: { tag }
    });
    const fresh = data.item;
    state.detail = fresh;
    updateCachedItem(fresh);
    renderDetail();
    renderLibraryList();
    // refresh tag search squares + chips
    renderTagSearchPanel();
    setStatus(`Removed "${tag}"`);
  } catch (e) {
    setStatus("Remove tag failed: " + e.message);
  }
}

async function applyGroupingToSelection() {
  const container = document.getElementById("tagSearchContainer");
  const propEl = container && container.querySelector("#groupProposals");
  if (!propEl) return;

  const selIds = [...state.selectedForGroup];
  if (!selIds.length) {
    // fallback to current results
    selIds.push(...(state.tagSearchResults || []).map(i => i.id));
  }
  if (!selIds.length) {
    propEl.style.display = "block";
    propEl.innerHTML = `<em>No items selected or in results.</em>`;
    return;
  }

  setStatus("Fetching details for grouping...");
  const details = [];
  for (const id of selIds.slice(0, 60)) { // safety
    try {
      const d = await api(`/api/library/${encodeURIComponent(id)}`);
      if (d.item) details.push(d.item);
    } catch (_) {}
  }

  const params = {
    preset: state.groupPreset,
    minDur: state.groupMinDur,
    maxGap: state.groupMaxGap,
    maxClips: state.groupMaxClips
  };

  const proposals = computeGroupingProposals(details, params);
  renderGroupProposals(proposals, propEl);
  setStatus(`Grouped into ${proposals.length} phase proposals`);
}

function computeGroupingProposals(details, params) {
  const minD = Math.max(0.2, Number(params.minDur) || 1.2);
  const maxG = Math.max(0, Number(params.maxGap) || 3);
  const maxC = Math.max(1, Number(params.maxClips) || 20);
  const preset = params.preset || "per-tag-clusters";

  // collect all tagged intervals from Auto markups
  let all = [];
  for (const item of details) {
    const auto = (item.markups || []).find(m => m.name === "Auto: semantic content tags") ||
                 (item.markups || []).find(m => /auto.*(semantic|theme)/i.test(m.name || ""));
    const tls = (auto && auto.timelines) ? auto.timelines : (item.genreTimelines || {});
    const srcName = item.name || item.originalName || item.id;
    for (const [tag, ivs] of Object.entries(tls || {})) {
      for (const iv of (ivs || [])) {
        const s = Number(iv.start || 0);
        const e = Number(iv.end || s + 1);
        const dur = Math.max(0.01, e - s);
        if (dur >= minD) {
          all.push({ itemId: item.id, itemName: srcName, tag, start: s, end: e, dur });
        }
      }
    }
    // fallback: segments that carry tags
    if ((!auto || Object.keys(tls).length === 0) && Array.isArray(auto ? auto.segments : null)) {
      for (const seg of auto.segments) {
        const ts = Array.isArray(seg.tags) ? seg.tags : (seg.tags ? String(seg.tags).split(/[\s,]+/) : []);
        const s = Number(seg.start || 0); const e = Number(seg.end || s+1); const dur = Math.max(0.01, e-s);
        if (dur < minD) continue;
        for (const t of ts) {
          all.push({ itemId: item.id, itemName: srcName, tag: t, start: s, end: e, dur });
        }
      }
    }
  }

  if (!all.length) return [];

  let out = [];
  if (preset === "longest-phases") {
    out = all.slice().sort((a,b) => b.dur - a.dur).slice(0, maxC);
  } else if (preset === "per-tag-clusters") {
    const byTag = {};
    for (const p of all) { (byTag[p.tag] = byTag[p.tag] || []).push(p); }
    for (const tag of Object.keys(byTag)) {
      let lst = byTag[tag].slice().sort((a,b)=> b.dur - a.dur);
      // simple "cluster" note: within same video we could merge close, but for cross-video we just take longest per tag
      lst = lst.slice(0, Math.max(1, Math.floor(maxC / Math.max(1, Object.keys(byTag).length))));
      out.push(...lst);
    }
    out = out.slice(0, maxC);
  } else if (preset === "tag-sequence") {
    // sort by tag alpha then within by start time (simulates "sequence" across sources)
    out = all.slice().sort((a,b) => (a.tag.localeCompare(b.tag)) || (a.start - b.start)).slice(0, maxC);
  } else if (preset === "balanced-mix") {
    const byTag = {};
    for (const p of all) { (byTag[p.tag] = byTag[p.tag] || []).push(p); }
    const tags = Object.keys(byTag);
    let i=0;
    while (out.length < maxC && tags.length) {
      const t = tags[i % tags.length]; i++;
      const cand = byTag[t].shift();
      if (cand) out.push(cand);
      if (!byTag[t].length) tags.splice(tags.indexOf(t),1);
    }
  } else {
    // all-intervals
    out = all.slice().sort((a,b)=> a.tag.localeCompare(b.tag) || a.start-b.start).slice(0, maxC);
  }

  // final clamp
  return out.slice(0, maxC);
}

function renderGroupProposals(proposals, container) {
  container.style.display = "block";
  if (!proposals.length) {
    container.innerHTML = `<em style="color:#666">No phases matched the current filters/params.</em>`;
    return;
  }
  container.innerHTML = proposals.map((p, idx) => `
    <div class="group-proposal" data-idx="${idx}">
      <div><span class="tag">${escapeHtml(p.tag)}</span> <span class="src">${escapeHtml(p.itemName)}</span> <span style="color:#666">${p.start.toFixed(1)}–${p.end.toFixed(1)}s (${p.dur.toFixed(1)}s)</span></div>
      <div><button data-use-phase="${idx}" style="height:20px;font-size:10px;padding:0 4px">Add source</button></div>
    </div>
  `).join("");

  container.querySelectorAll("[data-use-phase]").forEach(btn => {
    btn.onclick = async () => {
      const idx = Number(btn.dataset.usePhase);
      const p = proposals[idx];
      if (!p) return;
      // quick add just the source (user can scrub to the time in project later)
      const pid = state.targetProjectId || (state.projectsCache[0] && state.projectsCache[0].id);
      if (!pid) { alert("Pick a target project first (or load projects)."); return; }
      try {
        await api(`/api/projects/${encodeURIComponent(pid)}/library-assets`, { method: "POST", body: { libraryId: p.itemId, kind: "video" } });
        setStatus(`Added ${p.itemName} to project`);
      } catch (e) { setStatus("Add failed: " + e.message); }
    };
  });
}

async function addSelectedSourcesToProject() {
  const ids = [...state.selectedForGroup];
  if (!ids.length) {
    // use current visible results
    (state.tagSearchResults || []).forEach(r => ids.push(r.id));
  }
  if (!ids.length) { setStatus("No sources selected"); return; }

  let pid = state.targetProjectId;
  if (!pid && state.projectsCache.length) pid = state.projectsCache[0].id;
  if (!pid) {
    // try reload
    try {
      const d = await api("/api/projects");
      state.projectsCache = d.projects || [];
      pid = state.projectsCache[0] && state.projectsCache[0].id;
    } catch(_) {}
  }
  if (!pid) { alert("No project available. Create one in the Studio first."); return; }

  setStatus(`Adding ${ids.length} sources to project...`);
  let added = 0;
  for (const id of ids) {
    try {
      const item = state.items.find((entry) => entry.id === id);
      await api(`/api/projects/${encodeURIComponent(pid)}/library-assets`, {
        method: "POST",
        body: { libraryId: id, kind: item?.type || "video" }
      });
      added++;
    } catch (e) {
      console.warn("attach failed for", id, e);
    }
  }
  setStatus(`Added ${added} sources to project ${pid}. Switch to Studio and refresh project.`);
  // optionally clear selection
  // state.selectedForGroup.clear(); renderTagSearchPanel();
}

function updateTagSearchAfterItems() {
  // called from load/render list
  renderTagSearchPanel();
}

// Tag panel is refreshed explicitly after loadLibrary / key updates (select, remove, etc).
// See calls to renderTagSearchPanel() near load and in removeTagFromItem / update flows.
