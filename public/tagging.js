const API = {
  async call(path, options = {}) {
    const init = { method: options.method || "GET", headers: options.headers || {} };
    if (options.body !== undefined) {
      init.headers["content-type"] = "application/json";
      init.body = JSON.stringify(options.body);
    }
    const res = await fetch(path, init);
    const text = await res.text();
    const data = text ? JSON.parse(text) : {};
    if (!res.ok) throw new Error(data.error || res.statusText);
    return data;
  }
};

const state = {
  item: null,
  duration: 0,
  markups: [],
  selectedMarkupId: null,
  captions: [],
  dirty: false,
  selection: null,
  player: null,
  profiles: [],
  analyzing: false
};

function getItemId() {
  const p = new URLSearchParams(location.search);
  return p.get("id") || p.get("item") || "";
}

function formatDuration(value) {
  const safe = Math.max(0, Number(value) || 0);
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${minutes}:${seconds.toFixed(2).padStart(5, "0")}`;
}

function escapeHtml(v) {
  return String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function escapeAttr(v) {
  return escapeHtml(v).replace(/'/g, "&#39;");
}

function setStatus(msg) {
  const el = document.getElementById("tagStatus");
  if (el) el.textContent = msg;
}

function appendLog(line) {
  const el = document.getElementById("tagLog");
  if (!el) return;
  const ts = new Date().toLocaleTimeString();
  el.textContent = `${ts} ${line}\n` + (el.textContent || "").slice(0, 4000);
}

function round(v, p = 3) {
  const f = 10 ** p;
  return Math.round((Number(v) || 0) * f) / f;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, Number(value) || 0));
}

function normalizeTagName(rawTag) {
  let tag = String(rawTag || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64);
  return tag || "";
}

function parseTags(text) {
  return String(text || "")
    .split(/[,;]+/)
    .map((t) => normalizeTagName(t))
    .filter(Boolean);
}

function selectedMarkup() {
  return state.markups.find((m) => m.id === state.selectedMarkupId) || null;
}

function autoMarkup() {
  return state.markups.find((m) => m.name === "Auto: semantic content tags") ||
    state.markups.find((m) => /auto.*(semantic|theme|content|tag)/i.test(m.name || "")) ||
    null;
}

function markDirty() {
  state.dirty = true;
  document.getElementById("tagSave")?.removeAttribute("disabled");
}

function syncMarkupForm() {
  const markup = selectedMarkup();
  if (!markup) return;
  markup.name = document.getElementById("tagMarkupName")?.value?.trim() || markup.name;
  markup.description = document.getElementById("tagMarkupDesc")?.value || "";
  markup.tags = parseTags(document.getElementById("tagMarkupTags")?.value);
}

function findSegmentForInterval(markup, start, end, tol = 0.2) {
  if (!markup?.segments) return null;
  return markup.segments.find((seg) =>
    Math.abs(seg.start - start) <= tol && Math.abs(seg.end - end) <= tol
  ) || null;
}

function upsertSegmentInMarkup(markup, input) {
  markup.segments = Array.isArray(markup.segments) ? markup.segments : [];
  const existing = findSegmentForInterval(markup, input.start, input.end);
  if (existing) {
    Object.assign(existing, input);
    return existing;
  }
  const seg = {
    id: `seg_${Math.random().toString(16).slice(2)}${Date.now().toString(16)}`,
    start: round(input.start),
    end: round(input.end),
    label: input.label || "",
    annotation: input.annotation || "",
    tags: input.tags || []
  };
  markup.segments.push(seg);
  markup.segments.sort((a, b) => a.start - b.start);
  return seg;
}

function upsertTimelineInterval(markup, tag, start, end) {
  markup.timelines = markup.timelines || {};
  const key = normalizeTagName(tag);
  if (!key) return;
  markup.timelines[key] = markup.timelines[key] || [];
  const exists = markup.timelines[key].some((iv) =>
    Math.abs(iv.start - start) < 0.15 && Math.abs(iv.end - end) < 0.15
  );
  if (!exists) {
    markup.timelines[key].push({ start: round(start), end: round(end) });
    markup.timelines[key].sort((a, b) => a.start - b.start);
  }
}

async function loadProfiles() {
  try {
    const data = await API.call("/api/caption-profiles");
    state.profiles = data.profiles || [];
    const sel = document.getElementById("tagCaptionProfile");
    if (sel) {
      sel.innerHTML = state.profiles.map((p) =>
        `<option value="${escapeAttr(p.id)}">${escapeHtml(p.label || p.id)}</option>`
      ).join("");
    }
  } catch (_) {
    state.profiles = [];
  }
}

async function loadItem() {
  const id = getItemId();
  if (!id) {
    document.getElementById("tagTitle").textContent = "No ?id= — open from Library";
    return null;
  }
  setStatus("Loading library item…");
  const data = await API.call(`/api/library/${encodeURIComponent(id)}`);
  const item = data.item;
  state.item = item;
  state.duration = Number(item.duration || item.metadata?.duration || 0);
  state.markups = (item.markups || []).map((m) => structuredClone(m));
  state.captions = item.latestAnalysis?.captions || [];

  let chosen = autoMarkup() || state.markups.find((m) => m.timelines && Object.keys(m.timelines).length) || state.markups[0];
  state.selectedMarkupId = chosen?.id || null;
  state.dirty = false;
  state.selection = null;

  document.getElementById("tagSegLink").href = `segments.html?id=${encodeURIComponent(id)}`;
  renderAll();
  setStatus("Ready");
  return item;
}

function bindPlayer() {
  const video = document.getElementById("tagPlayer");
  if (!video || !state.item) return;
  state.player = video;
  video.src = `/library-media/${encodeURIComponent(state.item.id)}`;
  video.addEventListener("timeupdate", () => {
    const cur = video.currentTime || 0;
    const dur = video.duration || state.duration || 0;
    document.getElementById("tagCurrentTime").textContent =
      `${formatDuration(cur)} / ${formatDuration(dur)}`;
  });
}

function renderHeader() {
  const item = state.item;
  if (!item) return;
  document.getElementById("tagTitle").textContent = item.name || item.originalName || item.id;
  document.getElementById("tagDuration").textContent = formatDuration(state.duration);
  const analysis = item.analysisStatus || {};
  const label = analysis.state === "running"
    ? "analysis running"
    : (item.analyzed || item.latestAnalysis?.captionCount)
      ? `${item.latestAnalysis?.captionCount || 0} captions`
      : "not analyzed";
  document.getElementById("tagAnalysisState").textContent = label;
}

function renderMarkupList() {
  const cont = document.getElementById("tagMarkupList");
  if (!cont) return;
  if (!state.markups.length) {
    cont.innerHTML = `<div class="tag-empty">No markups. Create one or run analysis.</div>`;
    return;
  }
  cont.innerHTML = state.markups.map((m) => {
    const active = m.id === state.selectedMarkupId ? " active" : "";
    const segCount = m.segments?.length || 0;
    const laneCount = m.timelines ? Object.keys(m.timelines).length : 0;
    return `
      <button type="button" class="tag-markup-btn${active}" data-markup-id="${escapeAttr(m.id)}">
        ${escapeHtml(m.name)}
        <small>${segCount} segments · ${laneCount} tag lanes</small>
      </button>
    `;
  }).join("");
  cont.querySelectorAll("[data-markup-id]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (state.dirty && !confirm("Discard unsaved changes?")) return;
      state.selectedMarkupId = btn.dataset.markupId;
      state.selection = null;
      state.dirty = false;
      document.getElementById("tagSave")?.setAttribute("disabled", "disabled");
      renderAll();
    });
  });
  document.getElementById("tagDeleteMarkup")?.toggleAttribute("disabled", !selectedMarkup());
}

function renderMarkupEditor() {
  const markup = selectedMarkup();
  document.getElementById("tagMarkupName").value = markup?.name || "";
  document.getElementById("tagMarkupDesc").value = markup?.description || "";
  document.getElementById("tagMarkupTags").value = (markup?.tags || []).join(", ");
  renderSelectionFields();
}

function renderLanes() {
  const cont = document.getElementById("tagLanes");
  const markup = selectedMarkup();
  if (!cont) return;
  if (!markup?.timelines || !Object.keys(markup.timelines).length) {
    cont.innerHTML = `<div class="tag-empty">No per-tag timelines in this markup. Run analysis or add segments with tags.</div>`;
    return;
  }
  const dur = state.duration || 1;
  const tags = Object.keys(markup.timelines).sort();
  cont.innerHTML = tags.map((tag) => {
    const ivs = markup.timelines[tag] || [];
    const blocks = ivs.map((iv, idx) => {
      const left = (iv.start / dur) * 100;
      const width = Math.max(0.4, ((iv.end - iv.start) / dur) * 100);
      const sel = state.selection?.tag === tag &&
        Math.abs(state.selection.start - iv.start) < 0.15 &&
        Math.abs(state.selection.end - iv.end) < 0.15;
      return `<div class="tag-lane-block${sel ? " selected" : ""}" data-tag="${escapeAttr(tag)}" data-idx="${idx}" style="left:${left}%;width:${width}%;" title="${formatDuration(iv.start)}–${formatDuration(iv.end)}"></div>`;
    }).join("");
    return `
      <div class="tag-lane">
        <div class="tag-lane-title">
          <span>${escapeHtml(tag)}</span>
          <span>${ivs.length} phases</span>
        </div>
        <div class="tag-lane-track" data-lane-tag="${escapeAttr(tag)}">${blocks}</div>
      </div>
    `;
  }).join("");

  cont.querySelectorAll(".tag-lane-block").forEach((block) => {
    block.addEventListener("click", () => {
      const tag = block.dataset.tag;
      const markup = selectedMarkup();
      const iv = markup?.timelines?.[tag]?.[Number(block.dataset.idx)];
      if (!iv) return;
      selectInterval({ tag, start: iv.start, end: iv.end });
    });
  });
}

function renderCaptions() {
  const cont = document.getElementById("tagCaptions");
  if (!cont) return;
  const cues = state.captions || [];
  if (!cues.length) {
    cont.innerHTML = `<div class="tag-empty">No stored captions yet. Run Re-analyze to populate scene descriptions.</div>`;
    return;
  }
  cont.innerHTML = cues.slice(0, 200).map((cue, idx) => {
    const tags = (cue.tags || []).join(", ");
    const active = state.selection &&
      Math.abs(state.selection.start - cue.start) < 0.2 &&
      Math.abs(state.selection.end - cue.end) < 0.2;
    return `
      <div class="tag-caption-row${active ? " active" : ""}" data-cap-idx="${idx}">
        <div class="tag-caption-time">${formatDuration(cue.start)} – ${formatDuration(cue.end)}${tags ? ` · ${escapeHtml(tags)}` : ""}</div>
        <div>${escapeHtml(cue.text || "")}</div>
      </div>
    `;
  }).join("");
  cont.querySelectorAll(".tag-caption-row").forEach((row) => {
    row.addEventListener("click", () => {
      const cue = cues[Number(row.dataset.capIdx)];
      if (!cue) return;
      const primaryTag = (cue.tags && cue.tags[0]) || "unclassified";
      selectInterval({
        tag: primaryTag,
        start: cue.start,
        end: cue.end,
        label: primaryTag,
        annotation: cue.text || "",
        tags: cue.tags || []
      });
    });
  });
}

function renderSelectionFields() {
  const sel = state.selection;
  document.getElementById("tagSelStart").value = sel ? sel.start : "";
  document.getElementById("tagSelEnd").value = sel ? sel.end : "";
  document.getElementById("tagSelLabel").value = sel?.label || sel?.tag || "";
  document.getElementById("tagSelTags").value = (sel?.tags || (sel?.tag ? [sel.tag] : [])).join(", ");
  document.getElementById("tagSelAnnotation").value = sel?.annotation || "";
  renderLanes();
  renderCaptions();
}

function selectInterval(input) {
  const markup = selectedMarkup();
  const seg = markup ? findSegmentForInterval(markup, input.start, input.end) : null;
  state.selection = {
    tag: input.tag || (input.tags && input.tags[0]) || "",
    start: Number(input.start) || 0,
    end: Number(input.end) || 0,
    label: input.label || seg?.label || "",
    annotation: input.annotation || seg?.annotation || "",
    tags: input.tags || seg?.tags || (input.tag ? [input.tag] : [])
  };
  if (state.player) state.player.currentTime = state.selection.start;
  renderSelectionFields();
  setStatus(`Selected ${formatDuration(state.selection.start)}–${formatDuration(state.selection.end)}`);
}

function renderAll() {
  renderHeader();
  renderMarkupList();
  renderMarkupEditor();
  renderLanes();
  renderCaptions();
  bindPlayer();
}

async function saveMarkup() {
  const markup = selectedMarkup();
  if (!state.item || !markup) return;
  syncMarkupForm();
  setStatus("Saving markup…");
  const data = await API.call(
    `/api/library/${encodeURIComponent(state.item.id)}/markups/${encodeURIComponent(markup.id)}`,
    { method: "PUT", body: markup }
  );
  state.item = data.item;
  state.markups = (data.item.markups || []).map((m) => structuredClone(m));
  state.selectedMarkupId = data.markup.id;
  state.dirty = false;
  document.getElementById("tagSave")?.setAttribute("disabled", "disabled");
  renderAll();
  setStatus("Markup saved");
}

async function createMarkup() {
  if (!state.item) return;
  const data = await API.call(`/api/library/${encodeURIComponent(state.item.id)}/markups`, {
    method: "POST",
    body: { name: `Manual markup ${state.markups.length + 1}` }
  });
  state.item = data.item;
  state.markups = (data.item.markups || []).map((m) => structuredClone(m));
  state.selectedMarkupId = data.markup.id;
  state.dirty = false;
  renderAll();
  setStatus("Markup created");
}

async function deleteMarkup() {
  const markup = selectedMarkup();
  if (!state.item || !markup) return;
  if (!confirm(`Delete markup "${markup.name}"?`)) return;
  const data = await API.call(
    `/api/library/${encodeURIComponent(state.item.id)}/markups/${encodeURIComponent(markup.id)}`,
    { method: "DELETE" }
  );
  state.item = data.item;
  state.markups = (data.item.markups || []).map((m) => structuredClone(m));
  state.selectedMarkupId = state.markups[0]?.id || null;
  state.dirty = false;
  renderAll();
  setStatus("Markup deleted");
}

function applySegmentEdits() {
  const markup = selectedMarkup();
  if (!markup || !state.selection) return;
  syncMarkupForm();
  const start = Number(document.getElementById("tagSelStart").value);
  const end = Number(document.getElementById("tagSelEnd").value);
  if (!(end > start)) {
    setStatus("End must be after start");
    return;
  }
  const tags = parseTags(document.getElementById("tagSelTags").value);
  const label = document.getElementById("tagSelLabel").value.trim();
  const annotation = document.getElementById("tagSelAnnotation").value.trim();
  upsertSegmentInMarkup(markup, { start, end, label, annotation, tags });
  for (const tag of tags) upsertTimelineInterval(markup, tag, start, end);
  state.selection = { ...state.selection, start, end, label, annotation, tags };
  markDirty();
  renderLanes();
  setStatus("Applied edits locally — save markup to persist");
}

async function removeSelectedInterval() {
  if (!state.item || !state.selection) return;
  const tag = state.selection.tag || parseTags(document.getElementById("tagSelTags").value)[0];
  if (!tag) return;
  if (!confirm(`Remove interval ${formatDuration(state.selection.start)}–${formatDuration(state.selection.end)} from tag "${tag}"?`)) return;
  const data = await API.call(`/api/library/${encodeURIComponent(state.item.id)}/remove-interval`, {
    method: "POST",
    body: {
      tag,
      start: state.selection.start,
      end: state.selection.end,
      tolerance: 0.25
    }
  });
  state.item = data.item;
  state.markups = (data.item.markups || []).map((m) => structuredClone(m));
  state.selection = null;
  state.dirty = false;
  renderAll();
  setStatus("Interval removed");
}

async function runAnalyze() {
  if (!state.item || state.analyzing) return;
  state.analyzing = true;
  const btn = document.getElementById("tagAnalyze");
  btn?.setAttribute("disabled", "disabled");
  setStatus("Running streamed analysis…");
  appendLog("Analysis started");

  const profileId = document.getElementById("tagCaptionProfile")?.value || "general";
  const instructions = document.getElementById("tagCaptionInstructions")?.value?.trim() || "";
  const body = {
    force: true,
    captioners: ["scene-vlm", "sidecar", "filename"],
    captionProfile: profileId,
    captionInstructions: instructions
  };

  try {
    const resp = await fetch(`/api/library/${encodeURIComponent(state.item.id)}/analyze?stream=1`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream"
      },
      body: JSON.stringify(body)
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split("\n\n");
      buffer = parts.pop() || "";
      for (const part of parts) {
        if (!part.startsWith("data: ")) continue;
        try {
          const event = JSON.parse(part.slice(6));
          if (event.type === "progress" || event.type === "vlm_query") {
            appendLog(event.message || event.type);
          } else if (event.type === "step_start") {
            appendLog(`Step: ${event.label || event.id}`);
          } else if (event.type === "error") {
            appendLog(`Error: ${event.message}`);
          } else if (event.type === "done") {
            appendLog("Analysis complete");
          }
        } catch (_) {}
      }
    }
    await loadItem();
    setStatus("Analysis complete — markup and captions refreshed");
  } catch (err) {
    appendLog(`Failed: ${err.message}`);
    setStatus(`Analysis error: ${err.message}`);
  } finally {
    state.analyzing = false;
    btn?.removeAttribute("disabled");
  }
}

function bindEvents() {
  document.getElementById("tagRefresh")?.addEventListener("click", () => loadItem().catch((e) => setStatus(e.message)));
  document.getElementById("tagSave")?.addEventListener("click", () => saveMarkup().catch((e) => setStatus(e.message)));
  document.getElementById("tagNewMarkup")?.addEventListener("click", () => createMarkup().catch((e) => setStatus(e.message)));
  document.getElementById("tagDeleteMarkup")?.addEventListener("click", () => deleteMarkup().catch((e) => setStatus(e.message)));
  document.getElementById("tagApplySegment")?.addEventListener("click", applySegmentEdits);
  document.getElementById("tagRemoveInterval")?.addEventListener("click", () => removeSelectedInterval().catch((e) => setStatus(e.message)));
  document.getElementById("tagJumpSel")?.addEventListener("click", () => {
    if (state.player && state.selection) state.player.currentTime = state.selection.start;
  });
  document.getElementById("tagAnalyze")?.addEventListener("click", () => runAnalyze());

  ["tagMarkupName", "tagMarkupDesc", "tagMarkupTags"].forEach((id) => {
    document.getElementById(id)?.addEventListener("input", () => markDirty());
  });
}

async function init() {
  bindEvents();
  await loadProfiles();
  try {
    await loadItem();
  } catch (err) {
    setStatus(err.message);
    appendLog(err.message);
  }
}

init();