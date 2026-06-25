const state = {
  projects: [],
  project: null,
  presets: {},
  selectedAssetId: null,
  selectedClipId: null,
  playhead: 0,
  zoom: 1,
  timelinePan: 0,
  snap: true,
  ripple: true,
  playing: false,
  raf: null,
  playStartedAt: 0,
  previewClipId: null,
  saveTimer: null,
  renderTimer: null,
  mediaFilter: "all",
  mediaSearch: "",
  tagMediaFilter: new Set(), // selected tags for filtering imported project media / clips by tag

  advancedOpen: false,
  creativeLab: {
    open: false,
    tab: "ti",
    loading: false,
    variants: [],
    hooks: [],
    selectedKind: null,
    selectedId: null,
    previewBackup: null
  }
};

const TRACK_LABEL_WIDTH = 92;
const TIMELINE_RIGHT_PAD = 18;

const el = {};

document.addEventListener("DOMContentLoaded", () => {
  bindElements();
  bindEvents();
  boot();
});

function bindElements() {
  for (const id of [
    "health", "projectSelect", "projectName", "newProject", "refreshProject", "status",
    "videoUpload", "musicUpload", "captionUpload", "localPath", "localKind", "importLocal",
    "mediaSearch", "mediaFilter", "mediaCount", "workflowSteps", "briefSummary",
    "assetList", "previewFrame", "previewFormat", "previewVideo", "previewAudio", "captionOverlay", "emptyPreview",
    "playPause", "stop", "splitClip", "duplicateClip", "deleteClip", "nudgeLeft", "nudgeRight",
    "timeReadout", "preset", "matchStrategy", "cutMode", "colorMode", "targetDuration", "minClip", "maxClip",
    "intensity", "randomness", "motionWeight", "rhythmWeight", "energyWeight", "aspect", "transitionStyle",
    "fxStyle", "fxAmount", "loopChance", "speedPulse", "snapToggle", "captionToggle", "rippleToggle", "analyze", "buildDraft", "saveTimeline",
    "preferredGenres", "genreWeight",
    "render", "renderStatus", "presetInfo", "advancedToggle", "advancedBuilder", "draftHealth", "clipInsight",
    "fitTimeline", "ripplePill", "snapPill", "captionsPill", "selectedClipSummary",
    "zoom", "timelineStats", "timelineViewport", "timeline", "inspectorBody",
    "projectTagCount", "projectTagList", "captionProfile", "captionInstructions", "rebuildTagset",
    "openCreativeLab", "creativeLabModal", "closeCreativeLab", "tiVariantCount", "hookDuration",
    "hookCount", "runTransitionIntel", "runHookLab", "creativeLabStatus", "tiVariantGrid", "hookGrid",
    "labInspector", "previewLabItem", "applyLabItem", "tiPanel", "hookPanel"
  ]) {
    el[id] = document.getElementById(id);
  }
}

function bindEvents() {
  el.newProject.addEventListener("click", createProject);
  el.refreshProject.addEventListener("click", () => loadProject(state.project?.id));
  el.projectSelect.addEventListener("change", () => loadProject(el.projectSelect.value));
  el.videoUpload.addEventListener("change", () => uploadFiles(el.videoUpload.files, "video"));
  el.musicUpload.addEventListener("change", () => uploadFiles(el.musicUpload.files, "music"));
  el.captionUpload.addEventListener("change", () => uploadFiles(el.captionUpload.files, "caption"));
  el.importLocal.addEventListener("click", importLocal);
  el.mediaSearch?.addEventListener("input", () => {
    state.mediaSearch = el.mediaSearch.value.trim().toLowerCase();
    renderAssets();
  });
  el.mediaFilter?.addEventListener("change", () => {
    state.mediaFilter = el.mediaFilter.value;
    renderAssets();
  });
  el.analyze.addEventListener("click", analyzeProject);
  el.buildDraft.addEventListener("click", buildDraft);
  el.rebuildTagset?.addEventListener("click", rebuildProjectTagset);
  el.captionProfile?.addEventListener("change", saveCaptionerConfig);
  el.captionInstructions?.addEventListener("change", saveCaptionerConfig);
  el.openCreativeLab?.addEventListener("click", openCreativeLab);
  el.closeCreativeLab?.addEventListener("click", closeCreativeLab);
  el.creativeLabModal?.addEventListener("click", (event) => {
    if (event.target === el.creativeLabModal) closeCreativeLab();
  });
  el.runTransitionIntel?.addEventListener("click", runTransitionIntel);
  el.runHookLab?.addEventListener("click", runHookLab);
  el.previewLabItem?.addEventListener("click", previewLabSelection);
  el.applyLabItem?.addEventListener("click", applyLabSelection);
  document.querySelectorAll(".lab-tab").forEach((tab) => {
    tab.addEventListener("click", () => setCreativeLabTab(tab.dataset.labTab));
  });
  el.saveTimeline.addEventListener("click", saveTimelineNow);
  el.render.addEventListener("click", renderProject);
  el.advancedToggle?.addEventListener("click", () => {
    state.advancedOpen = !state.advancedOpen;
    el.advancedBuilder.hidden = !state.advancedOpen;
    el.advancedToggle.textContent = state.advancedOpen ? "Hide advanced" : "Advanced";
  });
  el.preset.addEventListener("change", applyPresetDefaults);
  for (const id of ["matchStrategy", "cutMode", "colorMode", "randomness", "motionWeight", "rhythmWeight", "energyWeight", "transitionStyle", "fxStyle", "fxAmount", "loopChance", "speedPulse"]) {
    el[id]?.addEventListener("change", updateBuilderPreview);
    el[id]?.addEventListener("input", updateBuilderPreview);
  }
  el.playPause.addEventListener("click", togglePlay);
  el.stop.addEventListener("click", stopPlayback);
  el.splitClip.addEventListener("click", splitSelectedClip);
  el.duplicateClip.addEventListener("click", duplicateSelectedClip);
  el.deleteClip.addEventListener("click", deleteSelectedClip);
  el.nudgeLeft.addEventListener("click", () => nudgeSelected(-0.1));
  el.nudgeRight.addEventListener("click", () => nudgeSelected(0.1));
  el.fitTimeline?.addEventListener("click", fitTimeline);
  el.zoom.addEventListener("input", () => {
    state.zoom = Number(el.zoom.value);
    clampTimelinePan();
    renderTimeline();
  });
  el.snapToggle.addEventListener("change", () => {
    state.snap = el.snapToggle.checked;
    renderStudioState();
  });
  el.rippleToggle.addEventListener("change", () => {
    state.ripple = el.rippleToggle.checked;
    renderStudioState();
  });
  el.captionToggle.addEventListener("change", () => {
    renderStudioState();
  });
  el.aspect.addEventListener("change", () => {
    if (state.project?.timeline) {
      state.project.timeline.aspect = el.aspect.value;
      scheduleSave();
    }
    updatePreviewAspect();
  });
  el.timelineViewport.addEventListener("click", (event) => {
    if (event.target.closest(".clip")) return;
    const x = event.clientX - el.timeline.getBoundingClientRect().left;
    setPlayhead(snapTime(xToTimelineTime(x)));
  });
  el.timelineViewport.addEventListener("wheel", handleTimelineWheel, { passive: false });
  el.timelineViewport.addEventListener("mousedown", startTimelinePan);
  window.addEventListener("resize", () => {
    clampTimelinePan();
    renderTimeline();
  });
  window.addEventListener("keydown", handleKeys);
}

async function boot() {
  try {
    const health = await api("/api/health");
    el.health.textContent = health.ok ? "Local" : "Offline";
  } catch {
    el.health.textContent = "Offline";
  }
  await loadPresets();
  await loadProjects();
  if (state.projects.length) {
    await loadProject(state.projects[0].id);
  } else {
    await createProject("First cut");
  }
}

async function api(path, options = {}) {
  const init = { method: options.method || "GET", headers: options.headers || {} };
  if (options.body !== undefined) {
    init.headers["content-type"] = "application/json";
    init.body = JSON.stringify(options.body);
  }
  if (options.form) {
    delete init.headers["content-type"];
    init.method = options.method || "POST";
    init.body = options.form;
  }
  const response = await fetch(path, init);
  const text = await response.text();
  const data = text ? JSON.parse(text) : {};
  if (!response.ok) throw new Error(data.error || response.statusText);
  return data;
}

function setStatus(message) {
  el.status.textContent = message;
}

async function loadProjects() {
  const data = await api("/api/projects");
  state.projects = data.projects || [];
  el.projectSelect.innerHTML = state.projects.map((project) => {
    return `<option value="${escapeHtml(project.id)}">${escapeHtml(project.name)}</option>`;
  }).join("");
}

async function loadPresets() {
  const data = await api("/api/presets").catch(() => ({ presets: {} }));
  state.presets = data.presets || {};
  const entries = Object.entries(state.presets);
  if (entries.length) {
    el.preset.innerHTML = entries.map(([id, preset]) => {
      return `<option value="${escapeHtml(id)}">${escapeHtml(preset.label || id)}</option>`;
    }).join("");
  }
  applyPresetDefaults();
}

function applyPresetDefaults() {
  const preset = state.presets[el.preset.value];
  if (!preset) return updateBuilderPreview();
  el.minClip.value = preset.minClip ?? el.minClip.value;
  el.maxClip.value = preset.maxClip ?? el.maxClip.value;
  el.matchStrategy.value = preset.matchStrategy || "balanced";
  el.cutMode.value = preset.cutMode || "beat";
  el.randomness.value = preset.randomness ?? el.randomness.value;
  if (el.fxStyle && preset.fxStyle) el.fxStyle.value = preset.fxStyle;
  if (el.fxAmount && preset.fxAmount != null) el.fxAmount.value = preset.fxAmount;
  if (el.loopChance && preset.loopChance != null) el.loopChance.value = preset.loopChance;
  if (el.speedPulse && preset.speedPulse != null) el.speedPulse.value = preset.speedPulse;
  if (el.genreWeight && preset.genreWeight != null) el.genreWeight.value = preset.genreWeight;
  updateBuilderPreview();
}

function updateBuilderPreview() {
  const preset = state.presets[el.preset.value];
  const chips = [
    preset?.description || "",
    `match ${el.matchStrategy?.value || "balanced"}`,
    `cuts ${el.cutMode?.value || "beat"}`,
    `random ${Math.round(Number(el.randomness?.value || 0) * 100)}%`,
    `color ${el.colorMode?.value || "role"}`,
    `fx ${el.fxStyle?.value || "clean"}`,
    `loops ${Math.round(Number(el.loopChance?.value || 0) * 100)}%`
  ].filter(Boolean);
  el.presetInfo.innerHTML = chips.map((text) => `<span>${escapeHtml(text)}</span>`).join("");
  renderStudioState();
  if (state.project?.timeline && el.colorMode) {
    state.project.timeline.options = state.project.timeline.options || {};
    state.project.timeline.options.colorMode = el.colorMode.value;
    if (el.fxStyle) state.project.timeline.options.fxStyle = el.fxStyle.value;
    if (el.fxAmount) state.project.timeline.options.fxAmount = Number(el.fxAmount.value);
    if (el.loopChance) state.project.timeline.options.loopChance = Number(el.loopChance.value);
    if (el.speedPulse) state.project.timeline.options.speedPulse = Number(el.speedPulse.value);
    renderTimeline();
    scheduleSave();
  }
}

async function createProject(name) {
  const projectName = typeof name === "string" ? name : el.projectName.value;
  setStatus("Creating project");
  const data = await api("/api/projects", {
    method: "POST",
    body: { name: projectName || "Untitled cut" }
  });
  el.projectName.value = "";
  await loadProjects();
  await loadProject(data.project.id);
}

async function loadProject(id) {
  if (!id) return;
  const data = await api(`/api/projects/${id}`);
  state.project = data.project;
  state.selectedClipId = null;
  state.selectedAssetId = null;
  state.previewClipId = null;
  state.playhead = 0;
  el.projectSelect.value = id;
  hydrateBuilderFromProject();
  renderAll();
  setStatus(`Loaded ${state.project.name}`);
}

function hydrateBuilderFromProject() {
  const timeline = state.project?.timeline;
  if (timeline?.options?.targetDurationAuto) {
    el.targetDuration.value = -1;
  } else if (timeline) {
    el.targetDuration.value = Math.max(5, Math.round(timeline.duration || 45));
  } else {
    el.targetDuration.value = -1;
  }
  if (!timeline) {
    syncTagsetUiFromProject();
    return;
  }
  el.aspect.value = timeline.aspect || "16:9";
  if (timeline.options?.preset) el.preset.value = timeline.options.preset;
  if (timeline.options?.matchStrategy) el.matchStrategy.value = timeline.options.matchStrategy;
  if (timeline.options?.cutMode) el.cutMode.value = timeline.options.cutMode;
  if (timeline.options?.colorMode) el.colorMode.value = timeline.options.colorMode;
  if (timeline.options?.randomness != null) el.randomness.value = timeline.options.randomness;
  if (timeline.options?.motionWeight != null) el.motionWeight.value = timeline.options.motionWeight;
  if (timeline.options?.rhythmWeight != null) el.rhythmWeight.value = timeline.options.rhythmWeight;
  if (timeline.options?.energyWeight != null) el.energyWeight.value = timeline.options.energyWeight;
  if (timeline.options?.transitionStyle) el.transitionStyle.value = timeline.options.transitionStyle;
  if (timeline.options?.fxStyle && el.fxStyle) el.fxStyle.value = timeline.options.fxStyle;
  if (timeline.options?.fxAmount != null && el.fxAmount) el.fxAmount.value = timeline.options.fxAmount;
  if (timeline.options?.loopChance != null && el.loopChance) el.loopChance.value = timeline.options.loopChance;
  if (timeline.options?.speedPulse != null && el.speedPulse) el.speedPulse.value = timeline.options.speedPulse;
  el.snapToggle.checked = timeline.options?.snapToBeats !== false;
  state.snap = el.snapToggle.checked;
  el.rippleToggle.checked = timeline.options?.ripple !== false;
  state.ripple = el.rippleToggle.checked;
  updateBuilderPreview();
  syncTagsetUiFromProject();
}

function syncTagsetUiFromProject() {
  const tagset = state.project?.tagset || {};
  const captioner = state.project?.captioner || {};
  if (el.captionProfile) el.captionProfile.value = captioner.profile || tagset.profile || "general";
  if (el.captionInstructions) {
    el.captionInstructions.value = captioner.customInstructions || tagset.customInstructions || "";
  }
  if (el.preferredGenres && (tagset.activeTags || []).length) {
    el.preferredGenres.value = tagset.activeTags.join(", ");
  }
  renderProjectTagset();
}

function renderProjectTagset() {
  if (!el.projectTagList) return;
  const tagset = state.project?.tagset || {};
  const tags = tagset.tags || [];
  const activeCount = (tagset.activeTags || tags.filter((e) => (typeof e === "string" ? true : e.active !== false)).map((e) => (typeof e === "string" ? e : e.tag))).length;
  if (el.projectTagCount) el.projectTagCount.textContent = `${activeCount} active`;

  if (!state.project) {
    el.projectTagList.innerHTML = `<div class="asset-meta">Open a project to manage tags.</div>`;
    return;
  }
  if (!tags.length) {
    el.projectTagList.innerHTML = `<div class="asset-meta">Import videos and click Rebuild to derive project tags.</div>`;
    return;
  }

  el.projectTagList.innerHTML = tags.map((entry) => {
    const tag = typeof entry === "string" ? entry : entry.tag;
    const active = typeof entry === "string" ? !(tagset.disabled || {})[tag] : entry.active !== false && !(tagset.disabled || {})[tag];
    const prot = typeof entry === "object" && entry.protected;
    const freq = typeof entry === "object" && entry.freq ? ` · ${entry.freq}` : "";
    return `<span class="project-tag-chip${active ? "" : " inactive"}${prot ? " protected" : ""}" data-tag="${escapeAttr(tag)}">
      <label><input type="checkbox" data-tag-toggle="${escapeAttr(tag)}" ${active ? "checked" : ""}> ${escapeHtml(tag)}${freq}</label>
    </span>`;
  }).join("");

  el.projectTagList.querySelectorAll("[data-tag-toggle]").forEach((input) => {
    input.addEventListener("change", () => toggleProjectTag(input.dataset.tagToggle, input.checked));
  });
}

async function toggleProjectTag(tag, active) {
  if (!state.project?.id) return;
  const data = await api(`/api/projects/${state.project.id}/tagset/toggle`, {
    method: "POST",
    body: { tag, active }
  });
  state.project = data.project;
  syncTagsetUiFromProject();
}

async function rebuildProjectTagset() {
  if (!state.project?.id) return;
  setStatus("Rebuilding project tagset");
  const data = await api(`/api/projects/${state.project.id}/tagset/rebuild`, { method: "POST", body: {} });
  state.project = data.project;
  syncTagsetUiFromProject();
  setStatus("Project tagset rebuilt");
}

async function saveCaptionerConfig() {
  if (!state.project?.id) return;
  const data = await api(`/api/projects/${state.project.id}/captioner`, {
    method: "PUT",
    body: {
      profile: el.captionProfile?.value || "general",
      customInstructions: el.captionInstructions?.value || ""
    }
  });
  state.project = data.project;
  syncTagsetUiFromProject();
}

async function uploadFiles(files, kind) {
  if (!state.project || !files?.length) return;
  for (const file of files) {
    setStatus(`Checking Library for ${file.name}`);
    const hash = await hashFile(file).catch(() => null);
    if (hash) {
      const cached = await api(`/api/library/check?hash=${encodeURIComponent(hash)}`);
      if (cached.item) {
        setStatus(`Reusing Library source ${file.name}`);
        await api(`/api/library/${encodeURIComponent(cached.item.id)}/analyze`, {
          method: "POST",
          body: { background: true }
        }).catch(() => {});
        await api(`/api/projects/${state.project.id}/library-assets`, {
          method: "POST",
          body: { hash, kind, name: file.name }
        });
        continue;
      }
    }
    setStatus(`Adding ${file.name} to Library`);
    const form = new FormData();
    form.append("file", file);
    const data = await api(`/api/library/upload?kind=${encodeURIComponent(kind)}`, { form });
    await api(`/api/projects/${state.project.id}/library-assets`, {
      method: "POST",
      body: { libraryId: data.item.id, kind, name: file.name }
    });
  }
  clearUploadInputs();
  await loadProject(state.project.id);
}

async function hashFile(file) {
  if (!globalThis.crypto?.subtle) throw new Error("Browser hashing is unavailable.");
  const buffer = await file.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function clearUploadInputs() {
  el.videoUpload.value = "";
  el.musicUpload.value = "";
  el.captionUpload.value = "";
}

async function importLocal() {
  if (!state.project || !el.localPath.value.trim()) return;
  setStatus("Adding local file to Library");
  const data = await api("/api/library/import-local", {
    method: "POST",
    body: { path: el.localPath.value.trim(), kind: el.localKind.value }
  });
  await api(`/api/projects/${state.project.id}/library-assets`, {
    method: "POST",
    body: { libraryId: data.item.id, kind: data.item.type || el.localKind.value, name: data.item.name }
  });
  el.localPath.value = "";
  await loadProject(state.project.id);
}

async function analyzeProject() {
  if (!state.project) return;
  setStatus("Analyzing media");
  el.analyze.disabled = true;
  try {
    const data = await api(`/api/projects/${state.project.id}/analyze`, {
      method: "POST",
      body: { sceneThreshold: 0.28, minSegmentLength: 0.8 }
    });
    state.project = data.project;
    renderAll();
    setStatus("Analysis complete");
  } finally {
    el.analyze.disabled = false;
  }
}

async function analyzeSelectedVideo(asset) {
  if (!asset) return;
  const libId = asset.libraryId;
  if (!libId) {
    setStatus("Asset not linked to library source yet. Run full project Analyze first.");
    return;
  }
  setStatus("Starting real-time analysis...");

  // Open live visualizer immediately
  const { modal, update } = showLiveAnalysisVisualizer(asset);

  try {
    const body = { 
      force: true,
      captioners: ["scene-vlm", "sidecar", "filename"]
    };

    const resp = await fetch(`/api/library/${encodeURIComponent(libId)}/analyze?stream=1`, {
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
          } catch (e) {
            // ignore parse errors in stream
          }
        }
      }
    }

    // final refresh
    state.project = await (await fetch(`/api/projects/${state.project.id}`)).json().then(r => r.project);
    renderAll();
    setStatus("Real-time analysis complete");
  } catch (e) {
    setStatus("Analyze failed: " + e.message);
    if (modal && modal.parentNode) modal.parentNode.removeChild(modal);
  }
}

function showAnalysisVisualizer(item, steps = null) {
  if (!item) return;
  // Build steps from item data if not provided
  if (!steps || !steps.length) {
    steps = buildStepsFromLibraryItem(item);
  }

  const modal = document.createElement("div");
  modal.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,0.75);z-index:9999;display:flex;align-items:center;justify-content:center";
  modal.innerHTML = `
    <div style="background:#111;color:#ddd;max-width:920px;width:95%;max-height:90vh;overflow:auto;border:1px solid #444;border-radius:8px;padding:16px">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
        <b>Analysis Steps for ${escapeHtml(item.name || item.originalName || "")}</b>
        <button id="closeViz" style="background:#333;color:#ddd;border:0;padding:4px 10px;cursor:pointer">Close</button>
      </div>
      <div id="vizSteps"></div>
      <div style="margin-top:12px;font-size:12px;opacity:0.7">Each step of the pipeline is shown. Theme mapping and segmenting are highlighted. Timelines show per-tag precise time domains.</div>
    </div>
  `;
  document.body.appendChild(modal);

  const container = modal.querySelector("#vizSteps");
  steps.forEach((step, idx) => {
    const div = document.createElement("div");
    div.style.cssText = "border:1px solid #333;margin:8px 0;padding:10px;border-radius:4px;background:#1a1a1a";
    let html = `<div><b>${idx+1}. ${escapeHtml(step.label || step.id)}</b> <span style="color:#6f6">[${step.status || "done"}]</span></div>`;
    if (step.result) {
      if (step.id === "themes") {
        html += `<div style="margin-top:6px">Tags: <span class="genre-tag">${escapeHtml((step.result.tags || []).join(", "))}</span></div>`;
        if (step.result.timelines && Object.keys(step.result.timelines).length) {
          html += `<div style="margin-top:4px"><b>Per-tag timelines (each tag on own timeline):</b></div>`;
          html += renderMiniTimelines(step.result.timelines, item.metadata?.duration || 60);
        }
        if (step.result.sources) html += `<div style="font-size:11px;opacity:.7">Sources: ${escapeHtml(step.result.sources)}</div>`;
      } else if (step.id === "segments") {
        html += `<div>Segments created: ${step.result.count || 0}</div>`;
        if (step.result.hasGenreOverlap) html += `<div style="color:#ff9">Some segments overlap semantic theme timelines</div>`;
        // simple list
        const sample = (step.result.segments || []).slice(0,3).map(s => `${s.start.toFixed(1)}-${s.end.toFixed(1)} ${s.role || ""} ${s.genreTags?.length ? "["+s.genreTags.join(",")+"]" : ""}`).join(" | ");
        if (sample) html += `<div style="font-family:monospace;font-size:11px">${escapeHtml(sample)}</div>`;
      } else if (step.id === "genre-timelines") {
        html += `<div>Active genre timelines: ${step.result.tagCount} — ${escapeHtml((step.result.tags||[]).join(", "))}</div>`;
      } else if (step.id === "scenes") {
        html += `<div>Cuts: ${step.result.count} at times [${(step.result.cuts||[]).slice(0,5).map(t=>t.toFixed(1)).join(", ")}...]</div>`;
      } else if (step.id === "logical_segmentation_and_canonical_classification") {
        html += `<div style="margin-top:4px;color:#ff9"><b>Logical meaning segmentation + canonical downscale:</b> ${escapeHtml(step.result?.note || "Segments grouped by activity changes; descriptions normalized to fixed tag list or 'unclassified'")}</div>`;
      } else {
        html += `<pre style="font-size:11px;max-height:120px;overflow:auto;background:#000;margin:4px 0;padding:4px">${escapeHtml(JSON.stringify(step.result, null, 2).slice(0,800))}</pre>`;
      }
    }
    div.innerHTML = html;
    container.appendChild(div);
  });

  // Add a nice per-tag timelines highlight at the bottom if present
  const auto = (item.markups || []).find(m => m.name && m.name.includes("Auto"));
  if (auto && auto.timelines && Object.keys(auto.timelines).length) {
    const extra = document.createElement("div");
    extra.style.marginTop = "12px";
    extra.innerHTML = `<b>Final per-tag theme timelines visualization</b>` + renderMiniTimelines(auto.timelines, item.metadata?.duration || 60);
    container.appendChild(extra);
  }

  modal.querySelector("#closeViz").onclick = () => modal.remove();
  modal.onclick = (e) => { if (e.target === modal) modal.remove(); };
}

function getColorForTag(tag) {
  let hash = 0;
  for (let i = 0; i < tag.length; i++) {
    hash = tag.charCodeAt(i) + ((hash << 5) - hash);
  }
  const hue = Math.abs(hash) % 360;
  return `hsl(${hue}, 65%, 55%)`;
}

function renderMiniTimelines(timelines, totalDuration = 60) {
  if (!timelines || !Object.keys(timelines).length) return "<i>no timelines</i>";
  const dur = Math.max(1, Number(totalDuration) || 60);
  let html = `<div style="font-size:9px; border:1px solid #444; background:#0f0f0f; padding:2px; margin-top:4px;">`;
  // Compact ruler on top like professional annotation timelines
  html += `<div style="height:14px; background:#1f1f1f; position:relative; margin-bottom:2px; border-bottom:1px solid #555; font-size:7px;">`;
  const tickCount = 6;
  for (let i = 0; i <= tickCount; i++) {
    const pct = (i / tickCount) * 100;
    const time = (i / tickCount) * dur;
    html += `<div style="position:absolute; left:${pct}%; top:0; bottom:0; border-left:1px solid #666;"></div>`;
    html += `<div style="position:absolute; left:${pct}%; top:0; font-size:6px; color:#888; transform:translateX(-50%); white-space:nowrap;">${formatDuration(time)}</div>`;
  }
  html += `</div>`;
  // Parallel lanes - one per category, compact height
  const sortedTags = Object.keys(timelines).sort();
  for (const tag of sortedTags) {
    const ivs = timelines[tag] || [];
    const color = getColorForTag(tag);
    html += `<div style="display:flex; align-items:center; margin:1px 0; height:16px;">`;
    html += `<span style="width:105px; font-size:8px; color:#ff9aa2; overflow:hidden; text-overflow:ellipsis; padding-right:3px; flex-shrink:0; line-height:14px;">${escapeHtml(tag)}</span>`;
    html += `<div style="flex:1; height:10px; background:#0a0a0a; position:relative; border:1px solid #333; margin-right:2px;">`;
    ivs.forEach(iv => {
      const left = Math.max(0, (iv.start / dur) * 100);
      const w = Math.max(0.4, ((iv.end - iv.start) / dur) * 100);
      html += `<div style="position:absolute; left:${left}%; width:${w}%; top:1px; bottom:1px; background:${color}; opacity:0.85; border-radius:1px;" title="${tag}: ${iv.start.toFixed(1)}s - ${iv.end.toFixed(1)}s"></div>`;
    });
    html += `</div></div>`;
  }
  html += `</div>`;
  return html;
}

function buildStepsFromLibraryItem(item) {
  const steps = [];
  const meta = item.metadata || {};
  steps.push({ id: "probe", label: "Probe media (ffprobe)", status: "done", result: meta });

  const analysis = (item.analysis && item.lastAnalysisKey && item.analysis[item.lastAnalysisKey]) || {};
  if (analysis.sceneCuts) {
    steps.push({ id: "scenes", label: "Scene cut detection", status: "done", result: { cuts: analysis.sceneCuts, count: analysis.sceneCuts.length } });
  }
  if (analysis.captions) {
    steps.push({ id: "captions", label: "Caption extraction", status: "done", result: { cues: analysis.captions.length } });
  }

  const auto = (item.markups || []).find(m => m.name === "Auto: semantic content tags");
  if (auto) {
    steps.push({
      id: "themes",
      label: "Semantic content themes mapping",
      status: "done",
      result: { tags: auto.tags || [], timelines: auto.timelines || {}, sources: "auto from trained sidecars + filename" }
    });
  }

  const segs = analysis.segments || [];
  if (segs.length) {
    steps.push({ id: "segments", label: "Segmenting (cuts + captions + roles)", status: "done", result: { count: segs.length, segments: segs.slice(0,4) } });
  }

  const gt = item.genreTimelines || (auto && auto.timelines) || {};
  if (Object.keys(gt).length) {
    steps.push({ id: "genre-timelines", label: "Per-tag genre timelines (each tag on own timeline)", status: "done", result: { tagCount: Object.keys(gt).length, tags: Object.keys(gt) } });
  }
  return steps;
}

/**
 * Live version of the analysis visualizer for real-time captioning feedback.
 * Returns {modal, update} so the caller can feed SSE events as they arrive.
 */
function showLiveAnalysisVisualizer(asset) {
  const modal = document.createElement("div");
  modal.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,0.75);z-index:9999;display:flex;align-items:center;justify-content:center";
  modal.innerHTML = `
    <div style="background:#111;color:#ddd;max-width:920px;width:95%;max-height:90vh;overflow:auto;border:1px solid #444;border-radius:8px;padding:16px">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
        <b>Live Captioning & Analysis — ${escapeHtml(asset.name || "")}</b>
        <button id="closeLiveViz" style="background:#333;color:#ddd;border:0;padding:4px 10px;cursor:pointer">Close</button>
      </div>
      <div id="liveProgress" style="margin-bottom:12px;font-family:monospace;font-size:12px;background:#1a1a1a;padding:8px;border-radius:4px;max-height:110px;overflow:auto;white-space:pre-wrap"></div>
      <div id="liveSteps"></div>
      <div id="liveActivities" style="margin-top:12px">
        <b>Live detected activities (real-time from VLM)</b>
        <div id="liveActivitiesList" style="font-size:11px;max-height:130px;overflow:auto;background:#1a1a1a;padding:6px;border-radius:3px"></div>
      </div>
      <div id="liveTimelines" style="margin-top:12px"></div>
      <div style="margin-top:12px;font-size:12px;opacity:0.7">Captioning feedback streams live. Activities are downscaled to canonical tags and grouped into logical segments.</div>
    </div>
  `;
  document.body.appendChild(modal);

  const progressEl = modal.querySelector("#liveProgress");
  const stepsEl = modal.querySelector("#liveSteps");
  const activitiesList = modal.querySelector("#liveActivitiesList");
  const timelinesEl = modal.querySelector("#liveTimelines");

  let liveSteps = [];
  let liveActivities = [];
  let liveTimelines = {};

  const renderLiveTimelines = () => {
    if (!Object.keys(liveTimelines).length) {
      timelinesEl.innerHTML = '';
      return;
    }
    let html = `<b>Live per-tag timelines (updating in real time)</b>` + renderMiniTimelines(liveTimelines, asset.duration || 60);
    timelinesEl.innerHTML = html;
  };

  const update = (event) => {
    // append to progress log
    if (event.message || event.type) {
      const msg = event.message || `${event.type} ${event.id || ''}`;
      const line = document.createElement('div');
      line.textContent = `[${new Date().toLocaleTimeString()}] ${msg}`;
      progressEl.appendChild(line);
      progressEl.scrollTop = progressEl.scrollHeight;
    }

    if (event.type === 'step_start' || event.type === 'step_complete' || event.type === 'captioner_start' || event.type === 'captioner_done') {
      const id = event.step ? event.step.id : event.id;
      const existingIdx = liveSteps.findIndex(s => s.id === id);
      const stepData = event.step || { id: event.id, label: event.label || id, status: event.type.includes('complete') || event.type.includes('done') ? 'done' : 'running' };
      if (existingIdx >= 0) {
        liveSteps[existingIdx] = { ...liveSteps[existingIdx], ...stepData };
      } else {
        liveSteps.push(stepData);
      }
      // re-render steps
      stepsEl.innerHTML = '';
      liveSteps.forEach((s, i) => {
        const d = document.createElement('div');
        d.style.cssText = "border:1px solid #333;margin:4px 0;padding:6px;border-radius:3px;background:#1a1a1a";
        d.innerHTML = `<b>${i+1}. ${escapeHtml(s.label || s.id)}</b> <span style="color:#6f6">[${s.status || 'running'}]</span>`;
        if (s.result && s.result.note) {
          d.innerHTML += `<div style="font-size:10px;opacity:0.7">${escapeHtml(String(s.result.note).slice(0,110))}</div>`;
        }
        stepsEl.appendChild(d);
      });
    }

    if (event.type === 'activity_detected' || event.type === 'vlm_result') {
      liveActivities.unshift(event);
      if (liveActivities.length > 25) liveActivities.length = 25;
      activitiesList.innerHTML = liveActivities.map(a => {
        const t = (a.time || 0).toFixed(1);
        const tags = (a.tags || []).join(', ');
        const txt = (a.text || '').slice(0, 55);
        return `<div>${t}s → <span class="genre-tag">${escapeHtml(tags)}</span> ${escapeHtml(txt)}</div>`;
      }).join('');

      // live update timelines
      if (Array.isArray(event.tags) && event.tags.length) {
        const primary = event.tags[0];
        if (!liveTimelines[primary]) liveTimelines[primary] = [];
        const t = event.time || 0;
        liveTimelines[primary].push({start: t, end: t + 1.8});
        liveTimelines[primary].sort((x,y) => x.start - y.start);
        renderLiveTimelines();
      }
    }

    if (event.type === 'captioning_complete' || event.type === 'done') {
      if (event.steps) {
        liveSteps = event.steps;
        stepsEl.innerHTML = '';
        liveSteps.forEach((s, i) => {
          const d = document.createElement('div');
          d.style.cssText = "border:1px solid #333;margin:4px 0;padding:6px;border-radius:3px;background:#1a1a1a";
          d.innerHTML = `<b>${i+1}. ${escapeHtml(s.label || s.id)}</b> <span style="color:#6f6">[${s.status || 'done'}]</span>`;
          stepsEl.appendChild(d);
        });
      }
      if (event.item) {
        // Map the full results to the library timeline / asset
        // Refresh state so main UI (library timelines, asset genreTimelines) sees the complete data
        if (state.detail && state.detail.id === (event.item.id || state.detail.id)) {
          state.detail = event.item;
          renderDetail();
        }
        // Refresh project to bind the saved caption results (timelines, segments from VLM) to the video assets
        if (state.project && state.project.id) {
          fetch(`/api/projects/${state.project.id}`)
            .then(r => r.json())
            .then(p => {
              state.project = p.project;
              renderAll();
            })
            .catch(() => {});
        }
      }
    }
  };

  modal.querySelector("#closeLiveViz").onclick = () => { if (modal.parentNode) modal.parentNode.removeChild(modal); };
  modal.onclick = (e) => { if (e.target === modal) modal.remove(); };

  renderLiveTimelines();

  return { modal, update };
}

function collectBuildOptions(extra = {}) {
  const rawDur = Number(el.targetDuration.value);
  const activeTags = (state.project?.tagset?.activeTags || []).filter(Boolean);
  return {
    preset: el.preset.value,
    targetDuration: rawDur <= 0 ? -1 : rawDur,
    minClip: Number(el.minClip.value),
    maxClip: Number(el.maxClip.value),
    intensity: Number(el.intensity.value),
    randomness: Number(el.randomness.value),
    motionWeight: Number(el.motionWeight.value),
    rhythmWeight: Number(el.rhythmWeight.value),
    energyWeight: Number(el.energyWeight.value),
    matchStrategy: el.matchStrategy.value,
    cutMode: el.cutMode.value,
    colorMode: el.colorMode.value,
    transitionStyle: el.transitionStyle.value,
    fxStyle: el.fxStyle?.value || "clean",
    fxAmount: Number(el.fxAmount?.value || 0),
    loopChance: Number(el.loopChance?.value || 0),
    speedPulse: Number(el.speedPulse?.value || 0),
    aspect: el.aspect.value,
    snapToBeats: el.snapToggle.checked,
    includeCaptions: el.captionToggle.checked,
    ripple: el.rippleToggle.checked,
    preferredGenres: (el.preferredGenres?.value || "").split(/[\s,]+/).map((s) => s.trim()).filter(Boolean).length
      ? (el.preferredGenres?.value || "").split(/[\s,]+/).map((s) => s.trim()).filter(Boolean)
      : activeTags,
    genreWeight: Number(el.genreWeight?.value || 0.45),
    ...extra
  };
}

async function buildDraft() {
  if (!state.project) return;
  setStatus("Building draft");
  const data = await api(`/api/projects/${state.project.id}/build`, {
    method: "POST",
    body: collectBuildOptions()
  });
  state.project = data.project;
  state.playhead = 0;
  renderAll();
  setStatus("Draft ready");
}

function openCreativeLab() {
  if (!state.project) return;
  state.creativeLab.open = true;
  el.creativeLabModal.hidden = false;
  setCreativeLabStatus("Ready — generate Transition Intelligence variants or Hook Lab openers.");
  renderCreativeLab();
}

function closeCreativeLab() {
  state.creativeLab.open = false;
  el.creativeLabModal.hidden = true;
  restoreLabPreview();
}

function setCreativeLabTab(tab) {
  state.creativeLab.tab = tab === "hooks" ? "hooks" : "ti";
  document.querySelectorAll(".lab-tab").forEach((button) => {
    button.classList.toggle("active", button.dataset.labTab === state.creativeLab.tab);
  });
  el.tiPanel.hidden = state.creativeLab.tab !== "ti";
  el.hookPanel.hidden = state.creativeLab.tab !== "hooks";
  state.creativeLab.selectedKind = null;
  state.creativeLab.selectedId = null;
  renderCreativeLab();
}

function setCreativeLabStatus(message, tone = "") {
  if (!el.creativeLabStatus) return;
  el.creativeLabStatus.textContent = message;
  el.creativeLabStatus.classList.remove("busy", "ready");
  if (tone) el.creativeLabStatus.classList.add(tone);
}

async function runTransitionIntel() {
  if (!state.project) return;
  state.creativeLab.loading = true;
  setCreativeLabStatus("Generating ranked draft variants with Transition Intelligence…", "busy");
  renderCreativeLab();
  try {
    const data = await api(`/api/projects/${state.project.id}/build-variants`, {
      method: "POST",
      body: collectBuildOptions({
        variantCount: Number(el.tiVariantCount?.value || 5),
        transitionIntelligence: true
      })
    });
    state.creativeLab.variants = data.variants || [];
    state.creativeLab.tab = "ti";
    setCreativeLabTab("ti");
    const top = state.creativeLab.variants[0];
    if (top) selectLabItem("variant", top.id);
    setCreativeLabStatus(`Generated ${state.creativeLab.variants.length} variants. Top flow: ${Math.round((top?.flow?.flowScore || 0) * 100)}%.`, "ready");
  } catch (error) {
    setCreativeLabStatus(error.message || "Variant generation failed.");
  } finally {
    state.creativeLab.loading = false;
    renderCreativeLab();
  }
}

async function runHookLab() {
  if (!state.project) return;
  state.creativeLab.loading = true;
  setCreativeLabStatus("Generating Hook Lab openers…", "busy");
  renderCreativeLab();
  try {
    const data = await api(`/api/projects/${state.project.id}/hook-lab`, {
      method: "POST",
      body: collectBuildOptions({
        hookDuration: Number(el.hookDuration?.value || 2.4),
        count: Number(el.hookCount?.value || 8)
      })
    });
    state.creativeLab.hooks = data.hooks || [];
    state.creativeLab.tab = "hooks";
    setCreativeLabTab("hooks");
    const top = state.creativeLab.hooks[0];
    if (top) selectLabItem("hook", top.id);
    setCreativeLabStatus(`Generated ${state.creativeLab.hooks.length} hooks. Top score: ${Math.round((top?.score || 0) * 100)}%.`, "ready");
  } catch (error) {
    setCreativeLabStatus(error.message || "Hook generation failed.");
  } finally {
    state.creativeLab.loading = false;
    renderCreativeLab();
  }
}

function selectLabItem(kind, id) {
  state.creativeLab.selectedKind = kind;
  state.creativeLab.selectedId = id;
  renderCreativeLab();
}

function getLabSelection() {
  const { selectedKind, selectedId, variants, hooks } = state.creativeLab;
  if (!selectedKind || !selectedId) return null;
  if (selectedKind === "variant") return { kind: "variant", item: variants.find((entry) => entry.id === selectedId) };
  return { kind: "hook", item: hooks.find((entry) => entry.id === selectedId) };
}

function restoreLabPreview() {
  if (!state.creativeLab.previewBackup || !state.project) return;
  state.project.timeline = state.creativeLab.previewBackup;
  state.creativeLab.previewBackup = null;
  renderAll();
}

function previewLabSelection() {
  const selection = getLabSelection();
  if (!selection?.item || !state.project) return;
  if (!state.creativeLab.previewBackup) {
    state.creativeLab.previewBackup = state.project.timeline ? JSON.parse(JSON.stringify(state.project.timeline)) : null;
  }
  const timeline = selection.kind === "variant"
    ? selection.item.timeline
    : mergeHookPreviewTimeline(state.project.timeline, selection.item.timeline);
  state.project.timeline = timeline;
  state.playhead = 0;
  stopPlayback();
  renderAll();
  syncPreviewAt(0, true);
  setCreativeLabStatus(`Previewing ${selection.kind === "variant" ? "variant" : "hook"} in the main player.`, "ready");
}

function mergeHookPreviewTimeline(baseTimeline, hookTimeline) {
  if (!baseTimeline) return hookTimeline;
  const hookDuration = hookTimeline?.duration || 0;
  const out = JSON.parse(JSON.stringify(baseTimeline));
  const videoTrack = out.tracks?.find((track) => track.type === "video");
  const hookTrack = hookTimeline.tracks?.find((track) => track.type === "video");
  if (!videoTrack || !hookTrack?.clips?.length) return hookTimeline;
  const body = (videoTrack.clips || []).filter((clip) => clip.start >= hookDuration - 0.02)
    .map((clip) => ({
      ...clip,
      start: clip.start - hookDuration,
      end: clip.end - hookDuration
    }));
  videoTrack.clips = [...hookTrack.clips, ...body];
  out.duration = videoTrack.clips.at(-1)?.end || hookDuration;
  return out;
}

async function applyLabSelection() {
  const selection = getLabSelection();
  if (!selection?.item || !state.project) return;
  restoreLabPreview();
  try {
    if (selection.kind === "variant") {
      state.project.timeline = selection.item.timeline;
      await api(`/api/projects/${state.project.id}/timeline`, {
        method: "PUT",
        body: { timeline: state.project.timeline }
      });
      setStatus("Variant applied");
      setCreativeLabStatus(`Applied ${selection.item.label} to the project timeline.`, "ready");
    } else {
      const data = await api(`/api/projects/${state.project.id}/hook-lab/apply`, {
        method: "POST",
        body: {
          timeline: state.project.timeline,
          hookTimeline: selection.item.timeline,
          mode: "replace"
        }
      });
      state.project = data.project;
      setStatus("Hook applied");
      setCreativeLabStatus(`Applied ${selection.item.label} as the opening hook.`, "ready");
    }
    state.playhead = 0;
    renderAll();
    closeCreativeLab();
  } catch (error) {
    setCreativeLabStatus(error.message || "Apply failed.");
  }
}

function renderCreativeLab() {
  renderVariantGrid();
  renderHookGrid();
  renderLabInspector();
  const hasSelection = Boolean(getLabSelection()?.item);
  const busy = state.creativeLab.loading;
  if (el.previewLabItem) el.previewLabItem.disabled = !hasSelection || busy;
  if (el.applyLabItem) el.applyLabItem.disabled = !hasSelection || busy;
  if (el.runTransitionIntel) el.runTransitionIntel.disabled = busy;
  if (el.runHookLab) el.runHookLab.disabled = busy;
}

function renderVariantGrid() {
  if (!el.tiVariantGrid) return;
  const variants = state.creativeLab.variants;
  if (!variants.length) {
    el.tiVariantGrid.innerHTML = `<div class="lab-empty">No variants yet. Generate multiple ranked drafts scored on transition flow, phrase arcs, and novelty budget.</div>`;
    return;
  }
  el.tiVariantGrid.innerHTML = variants.map((variant) => {
    const flow = variant.flow || {};
    const selected = state.creativeLab.selectedKind === "variant" && state.creativeLab.selectedId === variant.id;
    return `
      <article class="variant-card${selected ? " selected" : ""}${variant.recommended ? " recommended" : ""}" data-kind="variant" data-id="${escapeHtml(variant.id)}">
        <div class="variant-card-head">
          <b>${escapeHtml(variant.label || "Variant")}</b>
          <span class="variant-rank">#${variant.rank || 0}</span>
        </div>
        <div class="variant-score ${scoreTone(flow.flowScore)}">${Math.round((flow.flowScore || 0) * 100)}%</div>
        <div class="variant-meta">Flow score · ${escapeHtml(variant.summary || "")}</div>
        ${renderFlowBars(flow)}
        <div class="variant-summary">${(flow.highlights || []).slice(0, 2).map((line) => escapeHtml(line)).join("<br>") || "Balanced transition intelligence profile."}</div>
      </article>
    `;
  }).join("");
  el.tiVariantGrid.querySelectorAll(".variant-card").forEach((card) => {
    card.addEventListener("click", () => selectLabItem(card.dataset.kind, card.dataset.id));
  });
}

function renderHookGrid() {
  if (!el.hookGrid) return;
  const hooks = state.creativeLab.hooks;
  if (!hooks.length) {
    el.hookGrid.innerHTML = `<div class="lab-empty">No hooks yet. Generate beat-aligned openers scored on salience, motion, rhythm, and retention impact.</div>`;
    return;
  }
  el.hookGrid.innerHTML = hooks.map((hook) => {
    const selected = state.creativeLab.selectedKind === "hook" && state.creativeLab.selectedId === hook.id;
    return `
      <article class="variant-card${selected ? " selected" : ""}${hook.recommended ? " recommended" : ""}" data-kind="hook" data-id="${escapeHtml(hook.id)}">
        <div class="variant-card-head">
          <b>${escapeHtml(hook.label || "Hook")}</b>
          <span class="variant-rank">#${hook.rank || 0}</span>
        </div>
        <div class="variant-score ${scoreTone(hook.score)}">${Math.round((hook.score || 0) * 100)}%</div>
        <div class="variant-meta">${formatTime(hook.duration || 0)} · ${hook.clipCount || 0} clips · ${escapeHtml(hook.preview?.firstAssetName || "source")}</div>
        ${renderHookBars(hook.breakdown || {})}
        <div class="variant-summary">${escapeHtml(hook.description || "")}</div>
      </article>
    `;
  }).join("");
  el.hookGrid.querySelectorAll(".variant-card").forEach((card) => {
    card.addEventListener("click", () => selectLabItem(card.dataset.kind, card.dataset.id));
  });
}

function renderFlowBars(flow) {
  const rows = [
    ["Transitions", flow.transitionScore],
    ["Phrases", flow.phraseScore],
    ["Novelty", flow.noveltyScore]
  ];
  return `<div class="variant-bars">${rows.map(([label, value]) => renderBarRow(label, value)).join("")}</div>`;
}

function renderHookBars(breakdown) {
  const rows = [
    ["Beat", breakdown.beat],
    ["Salience", breakdown.salience],
    ["Motion", breakdown.motion],
    ["Impact", breakdown.impact]
  ];
  return `<div class="variant-bars">${rows.map(([label, value]) => renderBarRow(label, value)).join("")}</div>`;
}

function renderBarRow(label, value) {
  const pct = Math.round(Math.max(0, Math.min(1, Number(value) || 0)) * 100);
  return `
    <div class="variant-bar-row">
      <span>${escapeHtml(label)}</span>
      <div class="variant-bar-track"><div class="variant-bar-fill" style="width:${pct}%"></div></div>
      <span>${pct}%</span>
    </div>
  `;
}

function scoreTone(value) {
  const pct = Number(value) || 0;
  if (pct >= 0.7) return "";
  if (pct >= 0.5) return "warn";
  return "low";
}

function renderLabInspector() {
  if (!el.labInspector) return;
  const selection = getLabSelection();
  if (!selection?.item) {
    el.labInspector.innerHTML = `<p class="lab-empty">Select a variant or hook to inspect flow scores, breakdown, and actions.</p>`;
    return;
  }
  if (selection.kind === "variant") {
    const variant = selection.item;
    const flow = variant.flow || {};
    el.labInspector.innerHTML = `
      <div class="lab-detail">
        <h4>${escapeHtml(variant.label)}</h4>
        <p>${escapeHtml(variant.summary || "")}</p>
        <div class="lab-metric-grid">
          <div class="lab-metric"><span>Flow score</span><b>${Math.round((flow.flowScore || 0) * 100)}%</b></div>
          <div class="lab-metric"><span>Transitions</span><b>${Math.round((flow.transitionScore || 0) * 100)}%</b></div>
          <div class="lab-metric"><span>Phrase arc</span><b>${Math.round((flow.phraseScore || 0) * 100)}%</b></div>
          <div class="lab-metric"><span>Novelty budget</span><b>${Math.round((flow.noveltyScore || 0) * 100)}%</b></div>
          <div class="lab-metric"><span>Duration</span><b>${formatTime(variant.timeline?.duration || 0)}</b></div>
        </div>
        <div class="lab-chip-list">
          ${(flow.highlights || []).map((line) => `<span class="lab-chip">${escapeHtml(line)}</span>`).join("")}
        </div>
        ${(flow.warnings || []).length ? `<p style="margin-top:10px;color:#f7c85f;font-size:12px;">${flow.warnings.map((line) => escapeHtml(line)).join("<br>")}</p>` : ""}
      </div>
    `;
    return;
  }
  const hook = selection.item;
  const breakdown = hook.breakdown || {};
  el.labInspector.innerHTML = `
    <div class="lab-detail">
      <h4>${escapeHtml(hook.label)}</h4>
      <p>${escapeHtml(hook.description || "")}</p>
      <div class="lab-metric-grid">
        <div class="lab-metric"><span>Hook score</span><b>${Math.round((hook.score || 0) * 100)}%</b></div>
        <div class="lab-metric"><span>Duration</span><b>${formatTime(hook.duration || 0)}</b></div>
        <div class="lab-metric"><span>Beat align</span><b>${Math.round((breakdown.beat || 0) * 100)}%</b></div>
        <div class="lab-metric"><span>Salience</span><b>${Math.round((breakdown.salience || 0) * 100)}%</b></div>
        <div class="lab-metric"><span>Motion</span><b>${Math.round((breakdown.motion || 0) * 100)}%</b></div>
        <div class="lab-metric"><span>Impact</span><b>${Math.round((breakdown.impact || 0) * 100)}%</b></div>
      </div>
      <div class="lab-chip-list">
        ${(hook.preview?.clips || []).map((clip) => `<span class="lab-chip">${escapeHtml(clip.assetName || "clip")} · ${formatTime((clip.end || 0) - (clip.start || 0))}</span>`).join("")}
      </div>
      <p style="margin-top:10px;color:#b8c4d1;font-size:12px;">Applies as a <b>replace</b> opener — swaps the first ${formatTime(hook.duration || 0)} of the current draft.</p>
    </div>
  `;
}

async function saveTimelineNow() {
  if (!state.project?.timeline) return;
  await api(`/api/projects/${state.project.id}/timeline`, {
    method: "PUT",
    body: { timeline: state.project.timeline }
  });
  setStatus("Timeline saved");
}

function scheduleSave() {
  if (!state.project?.timeline) return;
  window.clearTimeout(state.saveTimer);
  state.saveTimer = window.setTimeout(() => {
    saveTimelineNow().catch((error) => setStatus(error.message));
  }, 650);
}

async function renderProject() {
  if (!state.project?.timeline) return;
  setStatus("Starting render");
  const data = await api(`/api/projects/${state.project.id}/render`, {
    method: "POST",
    body: {
      timeline: state.project.timeline,
      options: { burnCaptions: el.captionToggle.checked }
    }
  });
  pollJob(data.job.id);
}

function pollJob(id) {
  window.clearInterval(state.renderTimer);
  state.renderTimer = window.setInterval(async () => {
    const data = await api(`/api/jobs/${id}`);
    const job = data.job;
    const pct = `${Math.round((job.progress || 0) * 100)}%`;
    el.renderStatus.innerHTML = job.outputUrl
      ? `Render complete: <a href="${job.outputUrl}" target="_blank">open MP4</a>`
      : `${escapeHtml(job.stage || job.status)} ${pct}`;
    setStatus(`${job.stage || job.status} ${pct}`);
    if (job.status === "completed" || job.status === "failed") {
      window.clearInterval(state.renderTimer);
      if (job.status === "failed") el.renderStatus.textContent = job.error || "Render failed";
    }
  }, 900);
}

function renderAll() {
  renderStudioState();
  renderProjectTagset();
  renderAssets();
  updatePreviewAspect();
  renderTimelineStats();
  renderTimeline();
  renderInspector();
  syncPreviewAt(state.playhead, true);
}

function renderStudioState() {
  renderWorkflow();
  renderBriefSummary();
  renderDraftHealth();
  renderClipInsight();
  renderModePills();
}

function renderWorkflow() {
  if (!el.workflowSteps) return;
  const assets = state.project?.assets || [];
  const hasAssets = assets.length > 0;
  const analyzed = assets.some((asset) => asset.analyzedAt || asset.segments?.length || asset.beats?.length || asset.captions?.length);
  const hasDraft = Boolean(state.project?.timeline);
  const hasSelection = Boolean(state.selectedClipId || state.selectedAssetId);
  const steps = [
    ["Import", hasAssets, `${assets.length} assets`],
    ["Analyze", analyzed, analyzed ? "media ready" : "waiting"],
    ["Build", hasDraft, hasDraft ? "draft ready" : "no draft"],
    ["Review", hasSelection, hasSelection ? "selection active" : "select a cut"],
    ["Export", Boolean(el.renderStatus?.textContent), el.renderStatus?.textContent || "ready"]
  ];
  const activeIndex = steps.findIndex((step) => !step[1]);
  el.workflowSteps.innerHTML = steps.map(([name, done, note], index) => {
    const active = activeIndex === index || activeIndex === -1 && index === 3;
    return `
      <div class="workflow-step${done ? " done" : ""}${active ? " active" : ""}">
        <span>${done ? "ok" : index + 1}</span>
        <div><b>${escapeHtml(name)}</b><small>${escapeHtml(note)}</small></div>
      </div>
    `;
  }).join("");
}

function renderBriefSummary() {
  if (!el.briefSummary) return;
  const preset = state.presets[el.preset?.value] || {};
  const parts = [
    preset.label || el.preset?.selectedOptions?.[0]?.textContent || "Balanced",
    Number(el.targetDuration?.value) <= 0 ? "auto length" : `${Math.round(Number(el.targetDuration?.value || state.project?.timeline?.duration || 45))}s`,
    el.aspect?.value || state.project?.timeline?.aspect || "16:9",
    `${el.cutMode?.value || "beat"} cuts`,
    `${el.fxStyle?.value || "clean"} FX`,
    el.captionToggle?.checked ? "captions on" : "captions off"
  ];
  el.briefSummary.textContent = parts.join(" · ");
}

function renderDraftHealth() {
  if (!el.draftHealth) return;
  const quality = state.project?.timeline?.quality;
  if (!quality) {
    el.draftHealth.innerHTML = `
      <div class="health-empty">Build a draft to see rhythm, fit, variety, and export readiness.</div>
    `;
    return;
  }
  const warnings = healthWarnings(quality);
  const cards = [
    ["Flow", quality.flowScore ?? state.project?.timeline?.flow?.flowScore ?? 0, "transition IQ"],
    ["Rhythm", quality.rhythmHitRate, "beat alignment"],
    ["Energy", quality.avgEnergyFit, "clip fit"],
    ["Variety", quality.variety, "role mix"]
  ];
  el.draftHealth.innerHTML = `
    <div class="health-grid">
      ${cards.map(([label, value, note]) => healthCard(label, value, note)).join("")}
    </div>
    <div class="warning-list">
      ${warnings.map((warning) => `<div class="warning ${warning.level}"><b>${escapeHtml(warning.label)}</b><span>${escapeHtml(warning.text)}</span></div>`).join("")}
    </div>
  `;
}

function healthCard(label, value, note) {
  const pct = Math.round(Math.max(0, Math.min(1, Number(value) || 0)) * 100);
  const level = pct >= 70 ? "good" : pct >= 45 ? "warn" : "bad";
  return `<div class="health-card ${level}"><b>${pct}%</b><span>${escapeHtml(label)}</span><small>${escapeHtml(note)}</small></div>`;
}

function healthWarnings(quality) {
  const warnings = [];
  const flowWarnings = quality.flowWarnings || state.project?.timeline?.flow?.warnings || [];
  if ((quality.flowScore || 0) > 0 && (quality.flowScore || 0) < 0.52) {
    warnings.push({ level: "warn", label: "Flow review", text: "Adjacent cuts may feel abrupt — try Creative Lab variants." });
  }
  if ((quality.rhythmHitRate || 0) < 0.45) warnings.push({ level: "warn", label: "Rhythm review", text: "Many cuts miss beat boundaries." });
  if ((quality.variety || 0) < 0.35) warnings.push({ level: "warn", label: "Repetition risk", text: "Draft repeats similar roles too often." });
  if ((quality.fxDensity || 0) > 0.68) warnings.push({ level: "warn", label: "FX heavy", text: "Effects may feel dense; review impact clips." });
  for (const text of flowWarnings.slice(0, 2)) warnings.push({ level: "warn", label: "Transition IQ", text });
  if (!warnings.length) warnings.push({ level: "good", label: "Export ready", text: "No blocking warnings detected." });
  return warnings;
}

function renderClipInsight() {
  if (!el.clipInsight) return;
  const found = findClip(state.selectedClipId);
  if (!found) {
    el.clipInsight.innerHTML = `
      <div class="why-card">
        <h3>Why this clip?</h3>
        <p>Select a timeline clip to see the generator reason, beat fit, role, and FX treatment.</p>
      </div>
    `;
    if (el.selectedClipSummary) el.selectedClipSummary.textContent = state.selectedAssetId ? "Asset" : "Idle";
    return;
  }
  const { clip, track } = found;
  const duration = Math.max(0, (clip.end || 0) - (clip.start || 0));
  const reason = clip.reason || (track.type === "caption" ? "Caption clip selected for timing and text edits." : "Manual timeline clip.");
  const beat = clip.rhythmLocked ? `${clip.beatSpan || 0} beats · ${Math.round((clip.musicStrength || 0) * 100)}% strength` : "free timing";
  const fx = [clip.effect, clip.transition, Math.abs((clip.speed || 1) - 1) > 0.03 ? `${Number(clip.speed || 1).toFixed(2)}x` : ""].filter(Boolean).join(" · ");
  el.clipInsight.innerHTML = `
    <div class="why-card">
      <h3>Why this clip?</h3>
      <p>${escapeHtml(reason)}</p>
      <div class="insight-metrics">
        <span><b>${escapeHtml(clip.role || track.type)}</b> role</span>
        <span><b>${escapeHtml(beat)}</b> rhythm</span>
        <span><b>${Math.round((clip.energyFit || clip.energy || 0) * 100)}%</b> energy fit</span>
        <span><b>${escapeHtml(fx || "clean")}</b> treatment</span>
      </div>
    </div>
  `;
  if (el.selectedClipSummary) el.selectedClipSummary.textContent = `${track.type} · ${formatTime(duration)}`;
}

function renderModePills() {
  el.ripplePill?.classList.toggle("active", Boolean(state.ripple));
  el.snapPill?.classList.toggle("active", Boolean(state.snap));
  el.captionsPill?.classList.toggle("active", Boolean(el.captionToggle?.checked));
}

function renderAssets() {
  const allAssets = state.project?.assets || [];
  const assets = allAssets.filter(assetMatchesMediaFilter);
  if (el.mediaCount) el.mediaCount.textContent = `${allAssets.length} assets`;
  // cleanup previous injected tag filter notes (avoid accumulation)
  if (el.assetList && el.assetList.parentNode) {
    el.assetList.parentNode.querySelectorAll(".asset-tag-filter-note").forEach(n => n.remove());
  }
  if (state.tagMediaFilter && state.tagMediaFilter.size) {
    const active = [...state.tagMediaFilter].map(t => `<span class="genre-tag" style="cursor:pointer" data-clear-tag="${escapeHtml(t)}">${escapeHtml(t)} ×</span>`).join(" ");
    if (el.assetList) {
      const note = document.createElement("div");
      note.className = "asset-tag-filter-note";
      note.style.cssText = "font-size:10px;margin:2px 0;color:#ff9aa2;";
      note.innerHTML = `Filtering project media by tags: ${active} <button style="font-size:9px;padding:0 3px;" id="clearTagMediaFilter">clear</button>`;
      el.assetList.parentNode.insertBefore(note, el.assetList);
      note.querySelectorAll("[data-clear-tag]").forEach(s => {
        s.onclick = () => { state.tagMediaFilter.delete(s.getAttribute("data-clear-tag")); renderAssets(); };
      });
      const clr = note.querySelector("#clearTagMediaFilter");
      if (clr) clr.onclick = () => { state.tagMediaFilter.clear(); renderAssets(); };
    }
  }
  if (!assets.length) {
    el.assetList.innerHTML = `<div class="asset-meta">${allAssets.length ? "No media matches this filter" : "No media yet"}</div>`;
    return;
  }
  el.assetList.innerHTML = assets.map((asset) => {
    const selected = asset.id === state.selectedAssetId ? " selected" : "";
    const meta = assetMeta(asset);
    const status = assetStatus(asset);
    const used = assetUsedCount(asset.id);
    const roles = asset.type === "video" ? roleSummary(asset).replace(/^, /, "") : "";
    const genres = asset.type === "video" ? genresSummary(asset) : "";
    return `
      <div class="asset-item${selected}" data-asset-id="${escapeHtml(asset.id)}" title="${escapeAttr(asset.name)}">
        ${assetThumbHtml(asset)}
        <div class="asset-card-main">
          <div class="asset-card-top">
            <span class="asset-type ${escapeHtml(asset.type)}">${escapeHtml(asset.type)}</span>
            <span class="asset-status ${escapeHtml(status.kind)}">${escapeHtml(status.label)}</span>
            <button class="asset-remove" data-remove-asset="${escapeHtml(asset.id)}" title="Remove source">x</button>
          </div>
          <div class="asset-name">${escapeHtml(asset.name)}${asset.libraryId ? ` <button class="tiny-seg" data-seg-id="${escapeAttr(asset.libraryId)}" style="font-size:8px;padding:0 2px;height:14px;vertical-align:middle;">seg</button>` : ""}</div>
          <div class="asset-meta">${escapeHtml(meta)}</div>
          <div class="asset-tags">
            ${roles ? `<span>${escapeHtml(roles)}</span>` : ""}
            ${used ? `<span>used ${used}x</span>` : ""}
            ${genres ? `<span class="genre-tag">${escapeHtml(genres)}</span>` : ""}
          </div>
        </div>
      </div>
    `;
  }).join("");
  el.assetList.querySelectorAll(".asset-item").forEach((item) => {
    item.addEventListener("click", () => {
      state.selectedAssetId = item.dataset.assetId;
      state.selectedClipId = null;
      renderAll();
    });
  });
  el.assetList.querySelectorAll("[data-remove-asset]").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      deleteProjectAsset(button.dataset.removeAsset);
    });
  });

  // tiny seg buttons on library-sourced assets → open the dedicated low-element-count segmented view
  el.assetList.querySelectorAll("[data-seg-id]").forEach((btn) => {
    btn.onclick = (ev) => {
      ev.stopPropagation();
      location.href = `segments.html?id=${encodeURIComponent(btn.dataset.segId)}`;
    };
  });

  // Make shown genre tags clickable to filter the asset list by tag (keeps explorer light — no per-asset heavy video players)
  el.assetList.querySelectorAll(".asset-tags .genre-tag").forEach((span) => {
    span.style.cursor = "pointer";
    span.title = "Toggle filter by this tag (for project media)";
    span.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (!state.tagMediaFilter) state.tagMediaFilter = new Set();
      const t = span.textContent.trim().toLowerCase();
      if (!t) return;
      if (state.tagMediaFilter.has(t)) state.tagMediaFilter.delete(t);
      else state.tagMediaFilter.add(t);
      renderAssets();
      // optional: also update a visible active filter pill if we add one later
    });
  });
}

function assetMatchesMediaFilter(asset) {
  const filter = state.mediaFilter || "all";
  const query = state.mediaSearch || "";
  const tagFilter = (state.tagMediaFilter && state.tagMediaFilter.size) ? state.tagMediaFilter : null;

  if (query) {
    const haystack = `${asset.name || ""} ${asset.type || ""} ${roleSummary(asset)} ${(asset.contentTags||[]).join(" ")} ${(asset.genreTimelines ? Object.keys(asset.genreTimelines).join(" ") : "")}`.toLowerCase();
    if (!haystack.includes(query)) return false;
  }
  if (tagFilter) {
    const aTags = new Set([
      ...(asset.contentTags || []),
      ...(asset.genreTimelines ? Object.keys(asset.genreTimelines) : [])
    ]);
    let hit = false;
    for (const t of tagFilter) if (aTags.has(t)) { hit = true; break; }
    if (!hit) return false;
  }
  if (filter === "all") return true;
  if (filter === "analyzed") return Boolean(asset.analyzedAt || asset.segments?.length || asset.beats?.length || asset.captions?.length);
  if (filter === "used") return assetUsedCount(asset.id) > 0;
  return asset.type === filter;
}

function assetStatus(asset) {
  if (asset.type === "caption") return asset.cues?.length || asset.captions?.length ? { kind: "ready", label: "ready" } : { kind: "pending", label: "sidecar" };
  if (asset.analyzedAt || asset.segments?.length || asset.beats?.length || asset.waveform?.length) return { kind: "ready", label: "analyzed" };
  return { kind: "pending", label: "pending" };
}

function assetUsedCount(assetId) {
  let count = 0;
  for (const track of state.project?.timeline?.tracks || []) {
    for (const clip of track.clips || []) {
      if (clip.assetId === assetId || clip.sourceAssetId === assetId) count += 1;
    }
  }
  return count;
}

function assetThumbHtml(asset) {
  if (asset.type === "video" && asset.url) {
    // Lightweight thumb for list (avoids many simultaneous video decoders in large projects).
    // Real playback is in the dedicated preview or the per-video Segmented screen.
    const hue = (asset.libraryId || asset.id || "").split("").reduce((h,c)=> (h*31 + c.charCodeAt(0))%360 , 210);
    return `<div class="asset-thumb video-thumb" style="background:linear-gradient(135deg, hsl(${hue} 40% 22%), #111); display:flex;align-items:center;justify-content:center;font-size:10px;color:#ff9aa2;border:1px solid #333;" title="Click to preview or use Segmented view for interactive phases">vid</div>`;
  }
  if (asset.type === "music" && asset.url) {
    return `<div class="asset-thumb audio-thumb">${waveformBars(asset.waveform || state.project?.analysis?.waveform || [], 18)}</div>`;
  }
  return `<div class="asset-thumb file-thumb">${escapeHtml(asset.type.slice(0, 3).toUpperCase())}</div>`;
}

function assetInspectorPreview(asset) {
  if (asset.type === "video" && asset.url) {
    return `<video class="inspector-media" src="${escapeAttr(asset.url)}" controls playsinline preload="metadata"></video>`;
  }
  if (asset.type === "music" && asset.url) {
    return `<audio class="inspector-audio" src="${escapeAttr(asset.url)}" controls preload="metadata"></audio>`;
  }
  return "";
}

function waveformBars(values, count = 32) {
  const source = Array.isArray(values) && values.length ? values : Array.from({ length: count }, (_, index) => 0.18 + Math.sin(index * 1.7) * 0.12);
  const step = Math.max(1, source.length / count);
  const bars = [];
  for (let i = 0; i < count; i += 1) {
    const start = Math.floor(i * step);
    const end = Math.max(start + 1, Math.floor((i + 1) * step));
    let peak = 0.08;
    for (let j = start; j < end && j < source.length; j += 1) peak = Math.max(peak, Number(source[j]) || 0);
    bars.push(`<i style="height:${Math.round(10 + peak * 82)}%"></i>`);
  }
  return bars.join("");
}

function assetMeta(asset) {
  if (asset.type === "caption") return "caption sidecar";
  const base = [formatTime(asset.duration || 0)];
  if (asset.width && asset.height) base.push(`${asset.width}x${asset.height}`);
  if (asset.type === "video") base.push(`${asset.segments?.length || 0} seg`);
  if (asset.type === "music") {
    base.push(`${asset.beats?.length || 0} beats`);
    if (asset.tempo) base.push(`${asset.tempo} BPM`);
  }
  if (asset.analyzedAt) base.push("analyzed");
  return base.join(" · ");
}

async function deleteProjectAsset(assetId) {
  if (!state.project || !assetId) return;
  setStatus("Removing source");
  const data = await api(`/api/projects/${state.project.id}/assets/${assetId}`, { method: "DELETE" });
  state.project = data.project;
  if (state.selectedAssetId === assetId) state.selectedAssetId = null;
  renderAll();
  setStatus("Source removed from project");
}

function renderTimeline() {
  const timeline = state.project?.timeline;
  if (!timeline) {
    el.timeline.innerHTML = `<div class="asset-meta">No draft yet</div>`;
    el.timeline.style.width = "";
    updateTimeReadout();
    return;
  }
  const tracks = timeline.tracks || [];
  const metrics = timelineMetrics(timeline);
  clampTimelinePan(metrics);
  const grid = renderTimelineGrid(timeline, metrics);
  const trackHtml = tracks.map((track) => renderTrack(track, metrics)).join("");
  el.timeline.style.width = "100%";
  el.timeline.innerHTML = `${grid}${trackHtml}<div class="playhead" style="left:${timeToX(state.playhead, metrics)}px"></div>`;
  bindClipEvents();
  updateTimeReadout();
}

function timelineMetrics(timeline = state.project?.timeline) {
  const viewportWidth = Math.max(320, el.timelineViewport?.clientWidth || 900);
  const duration = Math.max(1, Number(timeline?.duration || 10));
  const available = Math.max(160, viewportWidth - TRACK_LABEL_WIDTH - TIMELINE_RIGHT_PAD);
  const fitPxPerSecond = available / duration;
  return {
    viewportWidth,
    duration,
    fitPxPerSecond,
    pxPerSecond: fitPxPerSecond * Math.max(1, Number(state.zoom || 1)),
    contentWidth: TRACK_LABEL_WIDTH + fitPxPerSecond * Math.max(1, Number(state.zoom || 1)) * duration + TIMELINE_RIGHT_PAD
  };
}

function timeToX(time, metrics = timelineMetrics()) {
  return TRACK_LABEL_WIDTH + Number(time || 0) * metrics.pxPerSecond - state.timelinePan;
}

function xToTimelineTime(x, metrics = timelineMetrics()) {
  const time = (Number(x || 0) - TRACK_LABEL_WIDTH + state.timelinePan) / metrics.pxPerSecond;
  return Math.max(0, Math.min(metrics.duration, time));
}

function clampTimelinePan(metrics = timelineMetrics()) {
  const maxPan = Math.max(0, metrics.contentWidth - metrics.viewportWidth);
  state.timelinePan = Math.max(0, Math.min(maxPan, Number(state.timelinePan || 0)));
}

function handleTimelineWheel(event) {
  const timeline = state.project?.timeline;
  if (!timeline) return;
  event.preventDefault();
  const metrics = timelineMetrics(timeline);
  const rect = el.timeline.getBoundingClientRect();
  const cursorX = event.clientX - rect.left;
  const cursorTime = xToTimelineTime(cursorX, metrics);
  const nextZoom = Math.max(1, Math.min(8, state.zoom * (event.deltaY > 0 ? 0.9 : 1.1)));
  state.zoom = round(nextZoom, 2);
  el.zoom.value = state.zoom;
  const nextMetrics = timelineMetrics(timeline);
  state.timelinePan = TRACK_LABEL_WIDTH + cursorTime * nextMetrics.pxPerSecond - cursorX;
  clampTimelinePan(nextMetrics);
  renderTimeline();
}

function fitTimeline() {
  state.zoom = 1;
  state.timelinePan = 0;
  if (el.zoom) el.zoom.value = "1";
  renderTimeline();
}

function startTimelinePan(event) {
  if (event.target.closest(".clip")) return;
  if (state.zoom <= 1 || event.button !== 1 && !event.altKey) return;
  event.preventDefault();
  const startX = event.clientX;
  const startPan = state.timelinePan;
  const move = (moveEvent) => {
    state.timelinePan = startPan - (moveEvent.clientX - startX);
    clampTimelinePan();
    renderTimeline();
  };
  const up = () => {
    document.removeEventListener("mousemove", move);
    document.removeEventListener("mouseup", up);
  };
  document.addEventListener("mousemove", move);
  document.addEventListener("mouseup", up);
}

function renderTimelineStats() {
  const timeline = state.project?.timeline;
  if (!timeline?.quality) {
    el.timelineStats.innerHTML = "";
    return;
  }
  const quality = timeline.quality;
  const flowScore = quality.flowScore ?? timeline.flow?.flowScore;
  el.timelineStats.innerHTML = [
    flowScore != null ? `Flow ${Math.round(flowScore * 100)}%` : "",
    `Rhythm ${Math.round((quality.rhythmHitRate || 0) * 100)}%`,
    `Fit ${Math.round((quality.avgEnergyFit || 0) * 100)}%`,
    `Var ${Math.round((quality.variety || 0) * 100)}%`,
    `Clip ${formatTime(quality.averageClip || 0)}`
  ].filter(Boolean).map((text) => `<span class="stat-chip">${escapeHtml(text)}</span>`).join("");
}

function renderTimelineGrid(timeline, metrics) {
  const seconds = [];
  const maxSecond = Math.ceil(timeline.duration || 0);
  for (let sec = 0; sec <= maxSecond; sec += 1) {
    const left = timeToX(sec, metrics);
    if (left >= TRACK_LABEL_WIDTH - 4 && left <= metrics.viewportWidth + 4) {
      seconds.push(`<div class="second-line" style="left:${left}px"></div>`);
    }
  }
  const beats = (timeline.beats || state.project?.analysis?.beats || []).filter((beat) => beat.time <= (timeline.duration || 0));
  const beatLines = beats.map((beat) => {
    const left = timeToX(beat.time, metrics);
    if (left < TRACK_LABEL_WIDTH - 4 || left > metrics.viewportWidth + 4) return "";
    const opacity = 0.22 + (beat.strength || 0.4) * 0.45;
    const className = beat.isDownbeat ? "beat-line downbeat" : "beat-line";
    return `<div class="${className}" style="left:${left}px; opacity:${opacity}"></div>`;
  });
  const phrases = (timeline.phrases || []).map((marker) => {
    const left = timeToX(marker.time, metrics);
    if (left < TRACK_LABEL_WIDTH - 4 || left > metrics.viewportWidth + 4) return "";
    return `<div class="phrase-line" style="left:${left}px"></div><div class="phrase-label" style="left:${left}px">${escapeHtml(marker.label)}</div>`;
  });
  return `<div style="position:absolute;left:0;top:0;right:0;bottom:0">${seconds.join("")}${beatLines.join("")}${phrases.join("")}</div>`;
}

function renderTrack(track, metrics) {
  const clips = (track.clips || []).map((clip) => renderClip(track, clip, metrics)).join("");
  return `
    <div class="track" data-track-id="${escapeHtml(track.id)}">
      <div class="track-label">${escapeHtml(track.name || track.type)}</div>
      ${clips}
    </div>
  `;
}

function renderClip(track, clip, metrics = timelineMetrics(state.project?.timeline)) {
  const start = Number(clip.start || 0);
  const end = Number(clip.end || start + 1);
  const left = timeToX(start, metrics) - TRACK_LABEL_WIDTH;
  const width = Math.max(16, (end - start) * metrics.pxPerSecond);
  const typeClass = track.type === "caption" ? " caption" : track.type === "audio" ? " audio" : "";
  const selected = clip.id === state.selectedClipId ? " selected" : "";
  const effectClass = track.type === "video" && clip.effect ? ` fx-${escapeHtml(clip.effect)}` : "";
  const title = track.type === "caption" ? clip.text : clip.assetName || clip.assetId;
  const color = track.type === "video" ? `background:${escapeAttr(colorForTimelineClip(clip))};` : "";
  const energy = track.type === "video" ? `--energy:${Math.max(0.05, Math.min(1, clip.energy || 0.45))};` : "";
  const showRole = track.type === "video" && width > 112;
  const fxLabel = track.type === "video" ? clipFxLabel(clip) : "";
  const role = track.type === "video" ? `${showRole ? `<div class="clip-role">${escapeHtml(clip.role || "")}</div>` : ""}${fxLabel && width > 78 ? `<div class="fx-badge">${escapeHtml(fxLabel)}</div>` : ""}<div class="energy-strip"></div>` : "";
  const waveform = track.type === "audio" ? `<div class="clip-waveform">${waveformBars(waveformForClip(clip), Math.max(12, Math.floor(width / 7)))}</div>` : "";
  return `
    <div class="clip${typeClass}${selected}${showRole ? " has-role" : ""}${effectClass}" data-track-id="${escapeHtml(track.id)}" data-clip-id="${escapeHtml(clip.id)}"
      style="left:${left}px;width:${width}px;${color}${energy}" title="${escapeAttr(clip.reason || title || "")}">
      <div class="trim left" data-handle="left"></div>
      <div class="trim right" data-handle="right"></div>
      ${role}
      ${waveform}
      <div class="clip-title">${escapeHtml(title || "")}</div>
      <div class="clip-time">${formatTime(start)} - ${formatTime(end)}</div>
    </div>
  `;
}

function waveformForClip(clip) {
  const asset = state.project?.assets?.find((item) => item.id === clip.assetId);
  return asset?.waveform || state.project?.analysis?.waveform || [];
}

function clipFxLabel(clip) {
  const labels = {
    impact: "IMPACT",
    flow: "FLOW",
    stutter: "LOOP",
    "stutter-alt": "LOOP",
    glitch: "GLITCH",
    breath: "BREATH",
    none: ""
  };
  const parts = [];
  if (clip.effect && clip.effect !== "none") parts.push(labels[clip.effect] || String(clip.effect).toUpperCase());
  const speed = Number(clip.speed || 1);
  if (Math.abs(speed - 1) > 0.03) parts.push(`${speed.toFixed(2)}x`);
  return parts.join(" ");
}

function colorForTimelineClip(clip) {
  const mode = el.colorMode?.value || state.project?.timeline?.options?.colorMode || "role";
  if (mode === "energy") return metricColor(clip.energy || 0.45, 6, 142);
  if (mode === "motion") return metricColor(clip.motion || 0.35, 214, 188);
  if (mode === "rhythm") return metricColor(clip.musicStrength || 0.35, 268, 42);
  if (mode === "source") return hashColor(clip.assetId || clip.assetName || "clip");
  return clip.color || metricColor(clip.energy || 0.45, 214, 6);
}

function metricColor(value, lowHue, highHue) {
  const safe = Math.max(0, Math.min(1, Number(value) || 0));
  const hue = Math.round(lowHue + (highHue - lowHue) * safe);
  return `hsl(${hue} ${Math.round(58 + safe * 20)}% ${Math.round(34 + safe * 12)}%)`;
}

function hashColor(value) {
  const text = String(value || "");
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) hash = (hash + text.charCodeAt(i) * (i + 3)) % 360;
  return `hsl(${hash} 64% 38%)`;
}

function bindClipEvents() {
  el.timeline.querySelectorAll(".clip").forEach((node) => {
    node.addEventListener("mousedown", startClipDrag);
    node.addEventListener("click", (event) => {
      event.stopPropagation();
      state.selectedClipId = node.dataset.clipId;
      state.selectedAssetId = null;
      const clip = findClip(state.selectedClipId)?.clip;
      if (clip) setPlayhead(clip.start);
      renderAll();
    });
  });
}

function startClipDrag(event) {
  event.preventDefault();
  event.stopPropagation();
  const target = event.currentTarget;
  const found = findClip(target.dataset.clipId);
  if (!found) return;
  state.selectedClipId = found.clip.id;
  const mode = event.target.dataset.handle || "move";
  const startX = event.clientX;
  const original = structuredClone(found.clip);
  const trackType = found.track.type;
  document.body.style.cursor = mode === "move" ? "grabbing" : "ew-resize";

  const move = (moveEvent) => {
    const delta = (moveEvent.clientX - startX) / timelineMetrics().pxPerSecond;
    if (mode === "move") moveClip(found.clip, original, delta);
    if (mode === "left" && trackType !== "audio") trimLeft(found.clip, original, delta);
    if (mode === "right" && trackType !== "audio") trimRight(found.clip, original, delta);
    renderTimeline();
    syncPreviewAt(state.playhead, false);
  };
  const up = () => {
    document.removeEventListener("mousemove", move);
    document.removeEventListener("mouseup", up);
    document.body.style.cursor = "";
    if (state.ripple && mode === "move" && found.track.type === "video") {
      rippleInsertClip(found.track, found.clip, original);
    } else {
      normalizeTrack(found.track);
    }
    renderAll();
    scheduleSave();
  };
  document.addEventListener("mousemove", move);
  document.addEventListener("mouseup", up);
}

function moveClip(clip, original, delta) {
  const duration = original.end - original.start;
  const nextStart = snapTime(Math.max(0, original.start + delta));
  clip.start = round(nextStart);
  clip.end = round(nextStart + duration);
}

function trimLeft(clip, original, delta) {
  const nextStart = snapTime(Math.min(original.end - 0.25, Math.max(0, original.start + delta)));
  const sourceDelta = nextStart - original.start;
  clip.start = round(nextStart);
  if (clip.sourceStart != null) clip.sourceStart = round(Math.max(0, original.sourceStart + sourceDelta));
}

function trimRight(clip, original, delta) {
  const nextEnd = snapTime(Math.max(original.start + 0.25, original.end + delta));
  const sourceDelta = nextEnd - original.end;
  clip.end = round(nextEnd);
  if (clip.sourceEnd != null) clip.sourceEnd = round(Math.max(clip.sourceStart || 0.1, original.sourceEnd + sourceDelta));
}

function normalizeTrack(track) {
  if (!track?.clips) return;
  track.clips.sort((a, b) => a.start - b.start);
  if (track.type === "video") {
    const timeline = state.project.timeline;
    timeline.duration = round(Math.max(...track.clips.map((clip) => clip.end), 0));
    const audio = timeline.tracks.find((item) => item.type === "audio")?.clips?.[0];
    if (audio) audio.end = timeline.duration;
  }
}

function rippleInsertClip(track, clip, original) {
  const duration = Math.max(0.25, original.end - original.start);
  const insertAt = clip.start;
  const others = track.clips
    .filter((item) => item.id !== clip.id)
    .sort((a, b) => a.start - b.start);
  let index = others.findIndex((item) => insertAt < item.start + (item.end - item.start) / 2);
  if (index === -1) index = others.length;
  const nextClips = [];
  let cursor = 0;
  for (let i = 0; i <= others.length; i += 1) {
    if (i === index) {
      clip.start = round(cursor);
      clip.end = round(cursor + duration);
      nextClips.push(clip);
      cursor = clip.end;
    }
    const item = others[i];
    if (!item) continue;
    const itemDuration = Math.max(0.25, item.end - item.start);
    item.start = round(cursor);
    item.end = round(cursor + itemDuration);
    nextClips.push(item);
    cursor = item.end;
  }
  track.clips = nextClips;
  normalizeTrack(track);
}

function renderInspector() {
  const asset = state.project?.assets?.find((item) => item.id === state.selectedAssetId);
  const found = findClip(state.selectedClipId);
  if (asset) {
    el.inspectorBody.innerHTML = `
      ${assetInspectorPreview(asset)}
      <div class="kv"><strong>Name</strong><span>${escapeHtml(asset.name)}</span></div>
      <div class="kv"><strong>Type</strong><span>${escapeHtml(asset.type)}</span></div>
      <div class="kv"><strong>Duration</strong><span>${formatTime(asset.duration || 0)}</span></div>
      ${asset.width ? `<div class="kv"><strong>Frame</strong><span>${asset.width}x${asset.height} ${asset.fps ? `${asset.fps} fps` : ""}</span></div>` : ""}
      ${asset.hash ? `<div class="kv"><strong>Library</strong><span>${escapeHtml(asset.hash.slice(0, 12))}</span></div>` : ""}
      <div class="kv"><strong>Segments</strong><span>${asset.segments?.length || 0}</span></div>
      <div class="kv"><strong>Captions</strong><span>${asset.captions?.length || 0}</span></div>
      ${asset.type === "video" ? `<div class="kv"><strong>Roles</strong><span>${escapeHtml(roleSummary(asset).replace(/^, /, "") || "Not analyzed")}</span></div>` : ""}
      ${asset.type === "video" && genresSummary(asset) ? `<div class="kv"><strong>Content genres</strong><span class="genre-tag">${escapeHtml(genresSummary(asset))}</span></div>` : ""}
      ${asset.type === "video" && asset.genreTimelines && Object.keys(asset.genreTimelines).length ? `<div class="kv"><strong>Per-tag timelines</strong><span>${Object.keys(asset.genreTimelines).length} tags (precise times)</span></div>` : ""}
      ${asset.type === "music" ? `<div class="inspector-wave">${waveformBars(asset.waveform || [], 48)}</div>` : ""}
      ${asset.type === "video" ? `<button id="analyzeVideoBtn" style="margin: 8px 0; width: 100%;">Analyze this video (show steps incl. themes + segmenting)</button>` : ""}
      <button class="danger-action" id="removeAssetFromInspector">Remove source from project</button>
    `;
    document.getElementById("removeAssetFromInspector")?.addEventListener("click", () => deleteProjectAsset(asset.id));
    document.getElementById("analyzeVideoBtn")?.addEventListener("click", () => analyzeSelectedVideo(asset));
    return;
  }
  if (found) {
    const { clip, track } = found;
    const captionEditor = track.type === "caption"
      ? `<textarea id="captionText">${escapeHtml(clip.text || "")}</textarea>`
      : "";
    el.inspectorBody.innerHTML = `
      <div class="inspector-card">
        <b>${escapeHtml(track.type === "caption" ? "Caption edit" : "Selected cut")}</b>
        <p>${escapeHtml(clip.reason || "Manual edit point. Adjust timing, effect, transition, or caption text below.")}</p>
      </div>
      <div class="kv"><strong>Track</strong><span>${escapeHtml(track.name || track.type)}</span></div>
      <div class="kv"><strong>Start</strong><input id="clipStart" type="number" step="0.01" value="${clip.start}"></div>
      <div class="kv"><strong>End</strong><input id="clipEnd" type="number" step="0.01" value="${clip.end}"></div>
      ${track.type === "video" ? `<div class="kv"><strong>Source</strong><span>${formatTime(clip.sourceStart || 0)} - ${formatTime(clip.sourceEnd || 0)}</span></div>` : ""}
      ${track.type === "video" ? `<div class="kv"><strong>Speed</strong><input id="clipSpeed" type="number" min="0.25" max="4" step="0.01" value="${round(clip.speed || 1, 2)}"></div>` : ""}
      ${track.type === "video" ? `<div class="kv"><strong>Effect</strong><select id="clipEffect">${selectOptions(["none", "flow", "impact", "stutter", "glitch", "breath"], clip.effect || "none")}</select></div>` : ""}
      ${track.type === "video" ? `<div class="kv"><strong>Transition</strong><select id="clipTransition">${selectOptions(["cut", "soft-cut", "beat-cut", "impact-flash", "breath-cut", "beat-stutter"], clip.transition || "cut")}</select></div>` : ""}
      ${track.type === "video" ? `<div class="kv"><strong>Role</strong><span>${escapeHtml(clip.role || "")} / ${escapeHtml(clip.phrase || "")}</span></div>` : ""}
      ${track.type === "video" ? `<div class="kv"><strong>Energy</strong><span>${Math.round((clip.energy || 0) * 100)}%, fit ${Math.round((clip.energyFit || 0) * 100)}%</span></div>` : ""}
      ${track.type === "video" ? `<div class="kv"><strong>Rhythm</strong><span>${clip.rhythmLocked ? `${clip.beatSpan || 0} beats` : "free"} ${Math.round((clip.musicStrength || 0) * 100)}%</span></div>` : ""}
      ${track.type === "video" ? `<div class="kv"><strong>Why</strong><span>${escapeHtml(clip.reason || "")}</span></div>` : ""}
      ${track.type === "video" && clip.tags?.length ? `<div class="kv"><strong>Tags</strong><span>${escapeHtml(clip.tags.slice(0, 8).join(", "))}</span></div>` : ""}
      ${track.type === "video" && clip.contentTags?.length ? `<div class="kv"><strong>Genres</strong><span class="genre-tag">${escapeHtml(clip.contentTags.slice(0, 6).join(", "))}</span></div>` : ""}
      ${track.type === "video" && clip.genreTimelines && Object.keys(clip.genreTimelines).length ? `<div class="kv"><strong>Per-tag times</strong><span class="genre-tag">${Object.keys(clip.genreTimelines).slice(0,4).join(", ")} (precise)</span></div>` : ""}
      ${captionEditor}
    `;
    const startInput = document.getElementById("clipStart");
    const endInput = document.getElementById("clipEnd");
    startInput?.addEventListener("change", () => {
      clip.start = snapTime(Math.max(0, Number(startInput.value)));
      if (clip.end <= clip.start) clip.end = round(clip.start + 0.25);
      normalizeTrack(track);
      renderAll();
      scheduleSave();
    });
    endInput?.addEventListener("change", () => {
      clip.end = snapTime(Math.max(clip.start + 0.25, Number(endInput.value)));
      normalizeTrack(track);
      renderAll();
      scheduleSave();
    });
    document.getElementById("clipSpeed")?.addEventListener("change", (event) => {
      clip.speed = round(Math.max(0.25, Math.min(4, Number(event.target.value) || 1)), 2);
      renderAll();
      scheduleSave();
    });
    document.getElementById("clipEffect")?.addEventListener("change", (event) => {
      clip.effect = event.target.value;
      renderAll();
      scheduleSave();
    });
    document.getElementById("clipTransition")?.addEventListener("change", (event) => {
      clip.transition = event.target.value;
      renderAll();
      scheduleSave();
    });
    document.getElementById("captionText")?.addEventListener("input", (event) => {
      clip.text = event.target.value;
      renderTimeline();
      syncPreviewAt(state.playhead, false);
      scheduleSave();
    });
    return;
  }
  el.inspectorBody.textContent = "Select a clip or asset";
}

function togglePlay() {
  if (state.playing) {
    pausePlayback();
  } else {
    startPlayback();
  }
}

function startPlayback() {
  const timeline = state.project?.timeline;
  if (!timeline) return;
  state.playing = true;
  state.playStartedAt = performance.now() - state.playhead * 1000;
  el.playPause.textContent = "Pause";
  syncAudio(true);
  tickPlayback();
}

function pausePlayback() {
  state.playing = false;
  el.playPause.textContent = "Play";
  cancelAnimationFrame(state.raf);
  el.previewVideo.pause();
  el.previewAudio.pause();
}

function stopPlayback() {
  pausePlayback();
  setPlayhead(0);
}

function tickPlayback() {
  if (!state.playing) return;
  const timeline = state.project?.timeline;
  const next = (performance.now() - state.playStartedAt) / 1000;
  if (!timeline || next >= timeline.duration) {
    stopPlayback();
    return;
  }
  setPlayhead(next, false);
  syncPreviewAt(next, false);
  state.raf = requestAnimationFrame(tickPlayback);
}

function setPlayhead(time, sync = true) {
  const duration = state.project?.timeline?.duration || 0;
  state.playhead = round(Math.max(0, Math.min(duration, time)), 3);
  const previousPan = state.timelinePan;
  ensurePlayheadVisible();
  if (previousPan !== state.timelinePan) renderTimeline();
  else updatePlayheadDom();
  updateTimeReadout();
  if (sync) syncPreviewAt(state.playhead, true);
}

function ensurePlayheadVisible() {
  if (state.zoom <= 1) return;
  const metrics = timelineMetrics();
  const x = timeToX(state.playhead, metrics);
  const leftEdge = TRACK_LABEL_WIDTH + 12;
  const rightEdge = metrics.viewportWidth - 24;
  if (x < leftEdge) state.timelinePan -= leftEdge - x;
  if (x > rightEdge) state.timelinePan += x - rightEdge;
  clampTimelinePan(metrics);
}

function updatePlayheadDom() {
  const node = el.timeline.querySelector(".playhead");
  if (node) node.style.left = `${timeToX(state.playhead)}px`;
}

function syncPreviewAt(time, forceSeek) {
  const timeline = state.project?.timeline;
  const videoTrack = timeline?.tracks?.find((track) => track.type === "video");
  const clip = videoTrack?.clips?.find((item) => time >= item.start && time < item.end);
  if (!clip) {
    el.emptyPreview.style.display = "block";
    el.captionOverlay.style.display = "none";
    el.previewVideo.playbackRate = 1;
    return;
  }
  const asset = state.project.assets.find((item) => item.id === clip.assetId);
  if (!asset?.url) return;
  el.emptyPreview.style.display = "none";
  const desiredSrc = new URL(asset.url, location.href).href;
  const previewSpeed = Math.max(0.25, Math.min(4, Number(clip.speed || 1)));
  el.previewVideo.playbackRate = previewSpeed;
  const sourceTime = (clip.sourceStart || 0) + (time - clip.start) * previewSpeed;
  if (state.previewClipId !== clip.id || el.previewVideo.src !== desiredSrc) {
    state.previewClipId = clip.id;
    el.previewVideo.src = desiredSrc;
    el.previewVideo.currentTime = Math.max(0, sourceTime);
    if (state.playing) el.previewVideo.play().catch(() => {});
  } else if (forceSeek || Math.abs(el.previewVideo.currentTime - sourceTime) > 0.2) {
    el.previewVideo.currentTime = Math.max(0, sourceTime);
  }
  if (state.playing && el.previewVideo.paused) el.previewVideo.play().catch(() => {});
  syncCaption(time);
  syncAudio(false);
}

function updatePreviewAspect() {
  const aspect = state.project?.timeline?.aspect || el.aspect?.value || "16:9";
  el.previewFrame.className = `preview-frame aspect-${aspect.replace(":", "-")}`;
  el.previewFormat.textContent = aspect;
}

function syncCaption(time) {
  const captionTrack = state.project?.timeline?.tracks?.find((track) => track.type === "caption");
  const caption = captionTrack?.clips?.find((item) => time >= item.start && time < item.end);
  if (caption?.text) {
    el.captionOverlay.textContent = caption.text;
    el.captionOverlay.style.display = "block";
  } else {
    el.captionOverlay.style.display = "none";
  }
}

function syncAudio(force) {
  const timeline = state.project?.timeline;
  const audioClip = timeline?.tracks?.find((track) => track.type === "audio")?.clips?.[0];
  const asset = audioClip ? state.project.assets.find((item) => item.id === audioClip.assetId) : null;
  if (!asset?.url) return;
  const desiredSrc = new URL(asset.url, location.href).href;
  if (el.previewAudio.src !== desiredSrc) el.previewAudio.src = desiredSrc;
  const desiredTime = (audioClip.sourceStart || 0) + Math.max(0, state.playhead - (audioClip.start || 0));
  if (force || Math.abs(el.previewAudio.currentTime - desiredTime) > 0.25) {
    el.previewAudio.currentTime = desiredTime;
  }
  el.previewAudio.volume = Math.max(0, Math.min(1, audioClip.volume ?? 0.85));
  if (state.playing && el.previewAudio.paused) el.previewAudio.play().catch(() => {});
}

function splitSelectedClip() {
  const found = findClip(state.selectedClipId);
  if (!found || found.track.type !== "video") return;
  const { clip, track } = found;
  const time = state.playhead;
  if (time <= clip.start + 0.15 || time >= clip.end - 0.15) return;
  const sourceSplit = (clip.sourceStart || 0) + (time - clip.start);
  const right = {
    ...structuredClone(clip),
    id: makeClientId("clip"),
    start: round(time),
    sourceStart: round(sourceSplit)
  };
  clip.end = round(time);
  clip.sourceEnd = round(sourceSplit);
  track.clips.push(right);
  normalizeTrack(track);
  state.selectedClipId = right.id;
  renderAll();
  scheduleSave();
}

function duplicateSelectedClip() {
  const found = findClip(state.selectedClipId);
  if (!found) return;
  const copy = structuredClone(found.clip);
  const duration = copy.end - copy.start;
  copy.id = makeClientId(found.track.type === "caption" ? "cap" : "clip");
  copy.start = snapTime(copy.end);
  copy.end = round(copy.start + duration);
  found.track.clips.push(copy);
  if (state.ripple && found.track.type === "video") {
    rippleInsertClip(found.track, copy, { start: copy.start, end: copy.end });
  } else {
    normalizeTrack(found.track);
  }
  state.selectedClipId = copy.id;
  renderAll();
  scheduleSave();
}

function deleteSelectedClip() {
  const found = findClip(state.selectedClipId);
  if (!found) return;
  const duration = found.clip.end - found.clip.start;
  found.track.clips = found.track.clips.filter((clip) => clip.id !== found.clip.id);
  if (state.ripple && found.track.type === "video") {
    for (const clip of found.track.clips) {
      if (clip.start >= found.clip.end) {
        clip.start = round(Math.max(0, clip.start - duration));
        clip.end = round(Math.max(clip.start + 0.25, clip.end - duration));
      }
    }
  }
  normalizeTrack(found.track);
  state.selectedClipId = null;
  renderAll();
  scheduleSave();
}

function nudgeSelected(delta) {
  const found = findClip(state.selectedClipId);
  if (!found) return;
  const duration = found.clip.end - found.clip.start;
  found.clip.start = snapTime(Math.max(0, found.clip.start + delta));
  found.clip.end = round(found.clip.start + duration);
  normalizeTrack(found.track);
  renderAll();
  scheduleSave();
}

function findClip(id) {
  if (!id || !state.project?.timeline) return null;
  for (const track of state.project.timeline.tracks || []) {
    const clip = track.clips?.find((item) => item.id === id);
    if (clip) return { track, clip };
  }
  return null;
}

function snapTime(value) {
  const rounded = round(value, 3);
  if (!state.snap) return rounded;
  const beats = state.project?.timeline?.beats || state.project?.analysis?.beats || [];
  let best = rounded;
  let distance = 0.08;
  for (const beat of beats) {
    const diff = Math.abs(beat.time - rounded);
    if (diff < distance) {
      best = beat.time;
      distance = diff;
    }
  }
  return round(best, 3);
}

function handleKeys(event) {
  if (event.key === "Escape" && state.creativeLab.open) {
    closeCreativeLab();
    return;
  }
  if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;
  if (event.code === "Space") {
    event.preventDefault();
    togglePlay();
  }
  if (event.key === "Delete" || event.key === "Backspace") deleteSelectedClip();
  if (event.key === "b" || event.key === "B") splitSelectedClip();
  if (event.key === "ArrowLeft") {
    event.preventDefault();
    setPlayhead(state.playhead - (event.shiftKey ? 1 : 0.1));
  }
  if (event.key === "ArrowRight") {
    event.preventDefault();
    setPlayhead(state.playhead + (event.shiftKey ? 1 : 0.1));
  }
}

function updateTimeReadout() {
  const duration = state.project?.timeline?.duration || 0;
  el.timeReadout.textContent = `${formatTime(state.playhead)} / ${formatTime(duration)}`;
}

function formatTime(value) {
  const safe = Math.max(0, Number(value) || 0);
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${minutes}:${seconds.toFixed(2).padStart(5, "0")}`;
}

function roleSummary(asset) {
  const segments = asset.segments || [];
  if (!segments.length) return "";
  const counts = new Map();
  for (const segment of segments) counts.set(segment.role || "clip", (counts.get(segment.role || "clip") || 0) + 1);
  return `, ${[...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([role, count]) => `${role} ${count}`).join(", ")}`;
}

function genresSummary(asset) {
  const tags = Array.isArray(asset.contentTags) ? asset.contentTags : [];
  if (!tags.length) return "";
  return tags.slice(0, 5).join(", ");
}

function round(value, places = 3) {
  const factor = 10 ** places;
  return Math.round((Number(value) || 0) * factor) / factor;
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

function selectOptions(values, selected) {
  return values.map((value) => {
    const isSelected = value === selected ? " selected" : "";
    return `<option value="${escapeAttr(value)}"${isSelected}>${escapeHtml(value)}</option>`;
  }).join("");
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/'/g, "&#39;");
}
