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

let state = {
  item: null,
  duration: 0,
  timelines: {},
  mainPlayer: null,
  multiPlayers: [], // {el, tag, start, end}
  targetProjectId: null,
  projects: [],
  collapsed: new Set(),
  timelineZoom: 1,
  timelineOffset: 0,
  activeCardKey: null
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
  const el = document.getElementById("segStatus");
  if (el) el.textContent = msg;
}

function round(v, p=3) {
  const f = 10**p; return Math.round((Number(v)||0) * f) / f;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, Number(value) || 0));
}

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

  if (CANONICAL_ACTIVITY_TAGS.has(tag)) return tag.slice(0, 48);
  const underscore = tag.replace(/-/g, "_");
  if (CANONICAL_ACTIVITY_TAGS.has(underscore)) return underscore.slice(0, 48);
  return tag.slice(0, 48);
}

async function loadProjects() {
  try {
    const d = await API.call("/api/projects");
    state.projects = d.projects || [];
    const sel = document.getElementById("segTargetProject");
    if (sel) {
      sel.innerHTML = `<option value="">— project —</option>` + state.projects.map(p => `<option value="${escapeAttr(p.id)}">${escapeHtml(p.name || p.id)}</option>`).join("");
      sel.onchange = () => { state.targetProjectId = sel.value || null; };
    }
  } catch (e) { /* optional */ }
}

async function getFastSegmentUrl(itemId, tag, start, end) {
  // Triggers on-demand pre-cut generation if missing. Returns direct URL to the small standalone segment file.
  // This avoids repeatedly opening the huge source video + seeking + client-side loop enforcement.
  setStatus(`Preparing fast pre-cut for ${tag} ${start.toFixed(1)}–${end.toFixed(1)}s ...`);
  try {
    const res = await API.call(`/api/library/${encodeURIComponent(itemId)}/precuts`, {
      method: "POST",
      body: { tag, start, end }
    });
    setStatus("Pre-cut ready (or already existed). Using fast segment file.");
    if (res && res.url) return res.url;
  } catch (e) {
    console.warn("precuts ensure failed, falling back to full source seek", e);
    setStatus("Pre-cut generation failed, using full source with seek (slower).");
  }
  // fallback: full file with seek (original behavior)
  return `/library-media/${encodeURIComponent(itemId)}#t=${start}`;
}

async function loadItem() {
  const id = getItemId();
  if (!id) {
    document.getElementById("segTitle").textContent = "No ?id= provided — go back to Library and pick a video";
    return null;
  }
  setStatus("Loading item + timelines...");
  const data = await API.call(`/api/library/${encodeURIComponent(id)}`);
  const item = data.item;
  state.item = item;
  state.duration = Number(item.duration || item.metadata?.duration || 0);
  state.markups = (item.markups || []).slice();

  // default to Auto if present, else first with timelines or segments
  let chosen = state.markups.find(m => m.name === "Auto: semantic content tags" || /auto.*(semantic|theme|content|tag)/i.test(m.name || ""));
  if (!chosen || (!chosen.timelines && !chosen.segments)) {
    chosen = state.markups.find(m => m.timelines && Object.keys(m.timelines).length) || state.markups[0] || null;
  }
  state.currentMarkupId = chosen ? chosen.id : null;

  state.timelines = extractTimelinesForMarkup(chosen, item);

  return item;
}

function extractTimelinesForMarkup(markup, item) {
  if (!markup) return {};
  if (markup.timelines && Object.keys(markup.timelines).length) {
    // normalize (no forced adjacent same-tag merge — see explanation above)
    const norm = {};
    for (const [t, ivs] of Object.entries(markup.timelines)) {
      const tag = normalizeTagName(t);
      if (!tag) continue;
      let clean = (ivs || []).map(iv => {
        const res = {start: +iv.start||0, end: +iv.end||0};
        if (typeof iv.confidence === 'number') res.confidence = iv.confidence;
        return res;
      }).filter(iv=>iv.end>iv.start).sort((a,b)=>a.start-b.start);
      // default: only high-conf (>=0.8)
      clean = clean.filter(iv => typeof iv.confidence !== 'number' || iv.confidence >= 0.8);
      clean = dedupeIntervals(clean);
      if (clean.length) norm[tag] = dedupeIntervals([...(norm[tag] || []), ...clean]);
    }
    return norm;
  }
  // fallback: derive from segments tags (no forced merge)
  const byTag = {};
  (markup.segments || []).forEach(seg => {
    const tags = Array.isArray(seg.tags) ? seg.tags : (seg.tags ? String(seg.tags).split(/[\s,]+/) : []);
    const s = +seg.start || 0, e = +seg.end || s+1;
    if (e <= s) return;
    const segConf = typeof seg.confidence === 'number' ? seg.confidence : undefined;
    tags.forEach(tg => {
      const t = normalizeTagName(tg);
      if (!t) return;
      const iv = {start:s, end:e};
      if (segConf !== undefined) iv.confidence = segConf;
      (byTag[t] = byTag[t] || []).push(iv);
    });
  });
  Object.keys(byTag).forEach(t => {
    byTag[t] = byTag[t].sort((a,b)=>a.start-b.start);
    // default: only high-conf (>=0.8)
    byTag[t] = byTag[t].filter(iv => typeof iv.confidence !== 'number' || iv.confidence >= 0.8);
    byTag[t] = dedupeIntervals(byTag[t]);
  });
  return byTag;
}

function dedupeIntervals(intervals, tolerance = 0.05) {
  const out = [];
  for (const iv of (intervals || []).slice().sort((a, b) => a.start - b.start || a.end - b.end)) {
    const duplicate = out.find((existing) =>
      Math.abs(Number(existing.start || 0) - Number(iv.start || 0)) <= tolerance &&
      Math.abs(Number(existing.end || 0) - Number(iv.end || 0)) <= tolerance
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

function autoMarkupForItem(item) {
  return (item?.markups || []).find(m => /auto.*semantic/i.test(m.name || "")) ||
    (item?.markups || []).find(m => m.name === "Auto: semantic content tags") ||
    (item?.markups || []).find(m => m.name && m.name.toLowerCase().includes("auto")) ||
    null;
}

function setTimelinesFromItem(item) {
  const auto = autoMarkupForItem(item);
  if (auto) state.timelines = extractTimelinesForMarkup(auto, item);
  else state.timelines = normalizeTimelineMap(item?.genreTimelines || {});
}

function normalizeTimelineMap(timelines) {
  return extractTimelinesForMarkup({ timelines: timelines || {} }, state.item || {});
}

// IMPORTANT (user clarification 2026):
// We deliberately do NOT auto-merge adjacent intervals that belong to the *same* category
// when building per-tag timelines / lanes.
// The original request ("merge adjacent categories so there aren't many separate pieces
// of the single type") referred to the old *flat* sequence view.
// After we introduced proper per-category lanes (one horizontal track per activity type),
// pre-merging same-tag pieces in the data no longer makes sense — the visual grouping
// is already done by the lane, and small gaps within one activity can be informative.
// The *only* merging we keep is the semantic/logical one performed at caption time
// inside mergeActivities (group while the dominant act stays the same).

function renderHeader(item) {
  document.getElementById("segTitle").textContent = item.name || item.originalName || item.id;
  document.getElementById("segDuration").textContent = formatDuration(state.duration);
  const tagCount = Object.keys(state.timelines).length;
  document.getElementById("segTagCount").textContent = `${tagCount} categories · ${Object.values(state.timelines).flat().length} phases`;
}

function renderMainTimelineViz() {
  let el = document.getElementById("mainTimelineViz");
  if (!el) {
    el = document.createElement("div");
    el.id = "mainTimelineViz";
    el.className = "seg-main-timeline";
    const playerWrap = document.querySelector(".seg-player-wrap");
    if (playerWrap && playerWrap.parentNode) playerWrap.parentNode.insertBefore(el, playerWrap.nextSibling.nextSibling || playerWrap.nextSibling);
  }
  if (!state.timelines || !Object.keys(state.timelines).length) {
    el.innerHTML = `<div style="font-size:11px;color:#666;">No timelines in this markup layer.</div>`;
    return;
  }
  const view = timelineWindow();
  const current = state.mainPlayer?.currentTime || 0;
  const playheadPct = timeToTimelinePct(current);
  let axis = "";
  for (let i=0; i<=6; i++) {
    const pct = (i / 6) * 100;
    const tm = view.start + (i / 6) * view.span;
    axis += `
      <div class="seg-axis-tick" style="left:${pct}%"></div>
      <div class="seg-axis-label" style="left:${pct}%">${formatDuration(tm)}</div>
    `;
  }

  let laneLabels = `<div class="seg-axis-spacer"></div>`;
  let laneTracks = "";
  const sorted = Object.keys(state.timelines).sort();
  sorted.forEach(tag => {
    const ivs = state.timelines[tag] || [];
    const color = getColorForTag(tag);
    let bars = "";
    ivs.forEach(iv => {
      const box = intervalToTimelineBox(iv.start, iv.end);
      if (!box.visible) return;
      const conf = typeof iv.confidence === 'number' ? iv.confidence : 0.82;
      const op = 0.4 + conf * 0.55;
      const confStr = ` conf:${(conf*100).toFixed(0)}%`;
      bars += `
        <button
          type="button"
          class="seg-timeline-bar"
          data-tag="${escapeAttr(tag)}"
          data-start="${escapeAttr(iv.start)}"
          data-end="${escapeAttr(iv.end)}"
          title="${escapeAttr(`${tag} ${iv.start.toFixed(1)}-${iv.end.toFixed(1)}${confStr}`)}"
          style="left:${box.left}%;width:${box.width}%;background:${color};opacity:${op};"
        ></button>
      `;
    });
    laneLabels += `
      <div class="seg-lane-label" title="${escapeAttr(tag)}">${escapeHtml(tag)}</div>
    `;
    laneTracks += `<div class="seg-lane-track">${bars}</div>`;
  });
  el.innerHTML = `
    <div class="seg-timeline-toolbar">
      <div>
        <strong>Single grouped timeline</strong>
        <span>per-category lanes · click/drag seeks · wheel zooms around cursor</span>
      </div>
      <div class="seg-timeline-tools">
        <button type="button" data-seg-zoom="out">-</button>
        <span>${Math.round(state.timelineZoom * 100)}%</span>
        <button type="button" data-seg-zoom="in">+</button>
        <button type="button" data-seg-zoom="fit">Fit</button>
      </div>
    </div>
    <div class="seg-timeline-grid">
      <div class="seg-label-column">${laneLabels}</div>
      <div class="seg-track-column" data-seg-track="1">
        <div class="seg-playhead" style="left:${playheadPct}%"></div>
        <div class="seg-time-axis">${axis}</div>
        <div class="seg-track-lanes">${laneTracks}</div>
      </div>
    </div>
  `;
  bindMainTimelineViz(el);
  syncActiveCard();
}

function timelineWindow() {
  const duration = Math.max(0, state.duration || 0);
  if (!duration) return { start: 0, end: 1, span: 1, duration: 0 };
  state.timelineZoom = clamp(state.timelineZoom || 1, 1, 48);
  const span = duration / state.timelineZoom;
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
  return {
    visible: true,
    left: ((visibleStart - view.start) / view.span) * 100,
    width: Math.max(0.45, ((visibleEnd - visibleStart) / view.span) * 100)
  };
}

function timelineTimeFromTrackEvent(event, track) {
  const rect = track.getBoundingClientRect();
  const pct = clamp((event.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
  const view = timelineWindow();
  return round(view.start + pct * view.span);
}

function bindMainTimelineViz(root) {
  const track = root.querySelector("[data-seg-track]");
  if (!track) return;
  const seekFromEvent = (event, shouldPlay = false) => {
    seekMainPlayer(timelineTimeFromTrackEvent(event, track), { play: shouldPlay });
  };
  track.addEventListener("click", (event) => {
    if (event.target.closest(".seg-timeline-bar")) return;
    seekFromEvent(event);
  });
  track.addEventListener("mousedown", (event) => {
    if (event.button !== 0 || event.target.closest(".seg-timeline-bar")) return;
    seekFromEvent(event);
    const onMove = (moveEvent) => seekFromEvent(moveEvent);
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  });
  track.addEventListener("wheel", (event) => {
    event.preventDefault();
    const rect = track.getBoundingClientRect();
    const hoverPct = clamp((event.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    const before = timelineWindow();
    const anchorTime = before.start + hoverPct * before.span;
    applyTimelineZoom(event.deltaY < 0 ? 1.22 : 1 / 1.22, anchorTime, hoverPct);
    renderMainTimelineViz();
    updateSegmentPlaybackUi();
  }, { passive: false });
  root.querySelectorAll("[data-seg-zoom]").forEach((button) => {
    button.addEventListener("click", () => {
      const action = button.dataset.segZoom;
      if (action === "fit") {
        state.timelineZoom = 1;
        state.timelineOffset = 0;
      } else {
        const view = timelineWindow();
        const anchor = state.mainPlayer?.currentTime || view.start + view.span * 0.5;
        applyTimelineZoom(action === "in" ? 1.22 : 1 / 1.22, anchor, 0.5);
      }
      renderMainTimelineViz();
      updateSegmentPlaybackUi();
    });
  });
  root.querySelectorAll(".seg-timeline-bar").forEach((bar) => {
    bar.addEventListener("click", (event) => {
      event.stopPropagation();
      const start = Number(bar.dataset.start || 0);
      const end = Number(bar.dataset.end || start);
      const tag = bar.dataset.tag || "";
      state.activeCardKey = segmentKey(tag, start, end);
      seekMainPlayer(start, { play: false, tag, end });
    });
  });
}

function applyTimelineZoom(factor, anchorTime, anchorPct = 0.5) {
  const duration = Math.max(0, state.duration || 0);
  if (!duration) return;
  state.timelineZoom = clamp((state.timelineZoom || 1) * factor, 1, 48);
  const span = duration / state.timelineZoom;
  state.timelineOffset = clamp(anchorTime - anchorPct * span, 0, Math.max(0, duration - span));
}

function keepTimelineCursorVisible(time) {
  const duration = Math.max(0, state.duration || 0);
  if (!duration || state.timelineZoom <= 1) return false;
  const view = timelineWindow();
  const current = Number(time || 0);
  if (current >= view.start && current <= view.end) return false;
  state.timelineOffset = clamp(current - view.span * 0.5, 0, Math.max(0, duration - view.span));
  return true;
}

function setupMainPlayer(item) {
  const vid = document.getElementById("segMainPlayer");
  if (!vid) return;
  const src = `/library-media/${encodeURIComponent(item.id)}`;
  vid.src = src;
  state.mainPlayer = vid;

  vid.addEventListener("timeupdate", () => {
    const t = vid.currentTime || 0;
    document.getElementById("segCurrentTime").textContent = `${formatDuration(t)} / ${formatDuration(state.duration)}`;
    // show current tag if any
    let curTag = "";
    for (const [tag, ivs] of Object.entries(state.timelines)) {
      for (const iv of ivs) {
        if (t >= iv.start - 0.05 && t < iv.end + 0.05) { curTag = tag; break; }
      }
      if (curTag) break;
    }
    const tagEl = document.getElementById("segCurrentTag");
    if (tagEl) tagEl.textContent = curTag ? `in: ${curTag}` : "";
    if (keepTimelineCursorVisible(t)) renderMainTimelineViz();
    else updateSegmentPlaybackUi();
  });

  // basic keyboard
  document.addEventListener("keydown", (e) => {
    if (!state.mainPlayer) return;
    if (e.key === " " || e.key === "k") { e.preventDefault(); if (state.mainPlayer.paused) state.mainPlayer.play(); else state.mainPlayer.pause(); }
    if (e.key === "ArrowRight") state.mainPlayer.currentTime = Math.min(state.duration, (state.mainPlayer.currentTime || 0) + 2);
    if (e.key === "ArrowLeft") state.mainPlayer.currentTime = Math.max(0, (state.mainPlayer.currentTime || 0) - 2);
  });
}

function seekMainPlayer(time, options = {}) {
  if (!state.mainPlayer) return;
  const next = clamp(time, 0, state.duration || Number.MAX_SAFE_INTEGER);
  state.mainPlayer.currentTime = next;
  if (options.tag) {
    state.activeCardKey = segmentKey(options.tag, next, options.end ?? next);
  }
  if (keepTimelineCursorVisible(next)) renderMainTimelineViz();
  updateSegmentPlaybackUi();
  if (options.play) state.mainPlayer.play().catch(() => {});
}

function updateSegmentPlaybackUi() {
  const t = state.mainPlayer?.currentTime || 0;
  const timeEl = document.getElementById("segCurrentTime");
  if (timeEl) timeEl.textContent = `${formatDuration(t)} / ${formatDuration(state.duration)}`;
  const playhead = document.querySelector("#mainTimelineViz .seg-playhead");
  if (playhead) playhead.style.left = `${timeToTimelinePct(t)}%`;
  syncActiveCard();
}

function segmentKey(tag, start, end) {
  return `${tag}|${round(start, 2)}|${round(end, 2)}`;
}

function syncActiveCard() {
  const t = state.mainPlayer?.currentTime || 0;
  let activeKey = state.activeCardKey;
  for (const [tag, ivs] of Object.entries(state.timelines || {})) {
    const hit = (ivs || []).find((iv) => t >= Number(iv.start || 0) && t < Number(iv.end || 0));
    if (hit) {
      activeKey = segmentKey(tag, hit.start, hit.end);
      break;
    }
  }
  document.querySelectorAll(".seg-card").forEach((card) => {
    card.classList.toggle("playing", card.dataset.segmentKey === activeKey);
  });
  document.querySelectorAll(".seg-timeline-bar").forEach((bar) => {
    const key = segmentKey(bar.dataset.tag || "", Number(bar.dataset.start || 0), Number(bar.dataset.end || 0));
    bar.classList.toggle("active", key === activeKey);
  });
}

function getColorForTag(tag) {
  let h = 0;
  for (let i = 0; i < tag.length; i++) h = (h * 31 + tag.charCodeAt(i)) % 360;
  return `hsl(${h}, 68%, 52%)`;
}

function createSegmentCard(tag, iv, itemId, catContainer) {
  const dur = Math.max(0.1, (iv.end || 0) - (iv.start || 0));
  const conf = typeof iv.confidence === 'number' ? iv.confidence : undefined;
  const confHtml = conf !== undefined ? ` <span style="font-size:9px;color:#8f9;" title="annotation confidence from VLM intensity + temporal consistency (higher = more reliable)">conf:${(conf*100).toFixed(0)}%</span>` : '';
  const card = document.createElement("div");
  card.className = "seg-card";
  card.dataset.segmentKey = segmentKey(tag, iv.start, iv.end);
  card.dataset.start = String(iv.start);
  card.dataset.end = String(iv.end);
  card.dataset.tag = tag;
  card.innerHTML = `
    <div><span class="seg-time">${iv.start.toFixed(1)}–${iv.end.toFixed(1)}</span> <span style="color:#777">(${dur.toFixed(1)}s)</span>${confHtml}</div>
    <div style="font-size:10px; color:#888; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(tag)}</div>
    <div class="seg-actions">
      <button class="scrub">Scrub main</button>
      <button class="pin">Pin to multi</button>
      <button class="rm">Remove phase</button>
      <button class="addclip">+ to project</button>
    </div>
  `;

  card.addEventListener("click", (event) => {
    if (event.target.closest("button")) return;
    state.activeCardKey = segmentKey(tag, iv.start, iv.end);
    seekMainPlayer(iv.start + 0.01, { tag, end: iv.end });
  });

  const scrub = card.querySelector(".scrub");
  scrub.onclick = () => {
    state.activeCardKey = segmentKey(tag, iv.start, iv.end);
    seekMainPlayer(iv.start + 0.01, { play: true, tag, end: iv.end });
    highlightCard(card);
  };

  const pin = card.querySelector(".pin");
  pin.onclick = async () => {
    const originalText = pin.textContent;
    pin.disabled = true;
    pin.textContent = "preparing...";
    try {
      // Proactively ensure the precut for this phase so the multi player (and future loads) use the small fast file
      await getFastSegmentUrl(itemId, tag, iv.start, iv.end);
    } catch (e) {
      // ignore, pinToMulti will fall back
    }
    pin.disabled = false;
    pin.textContent = originalText;
    pinToMulti(tag, iv, itemId);
  };

  const rm = card.querySelector(".rm");
  // show if we already have a fast pre-cut file for this exact phase
  const pcs = (state.item && state.item.precutSegments && state.item.precutSegments[tag]) || [];
  const hasFast = pcs.some(p => Math.abs((p.start||0) - iv.start) < 0.2 && Math.abs((p.end||0) - iv.end) < 0.2);
  if (hasFast) {
    const fastBadge = document.createElement("span");
    fastBadge.style.cssText = "font-size:8px;color:#8f9;margin-left:4px;";
    fastBadge.textContent = "⚡fast";
    const firstLine = card.children[0];
    if (firstLine) firstLine.appendChild(fastBadge);
  }
  rm.onclick = async () => {
    if (!confirm(`Remove this exact phase [${iv.start.toFixed(1)}–${iv.end.toFixed(1)}] from "${tag}"?`)) return;
    try {
      setStatus("Removing interval...");
      const res = await API.call(`/api/library/${encodeURIComponent(itemId)}/remove-interval`, {
        method: "POST",
        body: { tag, start: iv.start, end: iv.end, tolerance: 0.3 }
      });
      // reload the item to refresh view
      const fresh = await API.call(`/api/library/${encodeURIComponent(itemId)}`);
      state.item = fresh.item;
      setTimelinesFromItem(fresh.item);
      renderCategories();
      setStatus("Interval removed");
    } catch (e) {
      setStatus("Remove failed: " + e.message);
    }
  };

  const addclip = card.querySelector(".addclip");
  addclip.onclick = () => addPhaseAsClip(itemId, tag, iv);

  return card;
}

function highlightCard(card) {
  document.querySelectorAll(".seg-card").forEach(c => c.classList.remove("playing"));
  card.classList.add("playing");
  setTimeout(() => card.classList.remove("playing"), 1400);
}

let multiStripEl = null;

function pinToMulti(tag, iv, itemId) {
  if (!multiStripEl) {
    multiStripEl = document.getElementById("multiStrip");
  }
  if (!multiStripEl) return;

  // enforce max 4
  if (state.multiPlayers.length >= 4) {
    const oldest = state.multiPlayers.shift();
    if (oldest && oldest.el && oldest.el.parentNode) oldest.el.parentNode.removeChild(oldest.el);
  }

  const small = document.createElement("video");
  small.muted = true;
  small.playsInline = true;
  small.loop = true;
  small.style.border = `2px solid ${getColorForTag(tag)}`;
  small.title = `${tag} ${iv.start.toFixed(1)}-${iv.end.toFixed(1)} (pre-cut when ready)`;

  const wrapper = document.createElement("div");
  wrapper.style.position = "relative";
  wrapper.appendChild(small);

  const label = document.createElement("div");
  label.style.cssText = "position:absolute;bottom:1px;left:2px;font-size:9px;background:rgba(0,0,0,0.6);padding:0 2px;border-radius:2px;color:#ff9aa2;";
  label.textContent = `${tag} ${iv.start.toFixed(0)}s`;
  wrapper.appendChild(label);

  multiStripEl.style.display = "flex";
  multiStripEl.appendChild(wrapper);

  const playerRec = { el: small, tag, start: iv.start, end: iv.end, wrapper, usingPrecut: false };

  // Start with fallback, then upgrade to precut (fast, no repeated ffmpeg/seek on full source)
  const fallbackSrc = `/library-media/${encodeURIComponent(itemId)}#t=${iv.start}`;
  small.src = fallbackSrc;
  small.currentTime = 0.02;

  // asynchronously get/ensure the pre-cut version for this exact phase (fast on-demand load)
  getFastSegmentUrl(itemId, tag, iv.start, iv.end).then(fastUrl => {
    if (fastUrl && fastUrl !== fallbackSrc && small.parentNode) {
      const wasPlaying = !small.paused;
      small.src = fastUrl;
      small.currentTime = 0.02;
      if (wasPlaying) small.play().catch(()=>{});
      playerRec.usingPrecut = true;
      label.textContent = `${tag} ${iv.start.toFixed(0)}s ✓`;
    }
  }).catch(() => {});

  // enforce loop (still useful even for precut file, in case of slight over/under)
  const onTime = () => {
    if (small.currentTime > (iv.end - 0.03)) {
      small.currentTime = 0.02;
    }
  };
  small.addEventListener("timeupdate", onTime);

  small.play().catch(() => {});

  state.multiPlayers.push(playerRec);

  label.onclick = () => {
    small.pause();
    if (wrapper.parentNode) wrapper.parentNode.removeChild(wrapper);
    state.multiPlayers = state.multiPlayers.filter(p => p !== playerRec);
    if (state.multiPlayers.length === 0) multiStripEl.style.display = "none";
  };
}

function clearMulti() {
  const strip = document.getElementById("multiStrip");
  if (strip) {
    strip.innerHTML = "";
    strip.style.display = "none";
  }
  state.multiPlayers.forEach(p => { try { p.el.pause(); } catch(_) {} });
  state.multiPlayers = [];
}

async function renderCategories() {
  const container = document.getElementById("segCategories");
  if (!container) return;
  container.innerHTML = "";

  const tags = Object.keys(state.timelines).sort();
  let totalPhases = 0;

  for (const tag of tags) {
    const ivs = (state.timelines[tag] || []).slice().sort((a,b) => a.start - b.start);
    totalPhases += ivs.length;

    const catWrap = document.createElement("div");
    catWrap.className = "cat";

    const isCollapsed = state.collapsed.has(tag);

    const header = document.createElement("div");
    header.className = "seg-cat-header";
    const totalDur = ivs.reduce((sum, iv) => sum + (iv.end - iv.start), 0);
    header.innerHTML = `
      <span class="seg-cat-title">${escapeHtml(tag)}</span>
      <span class="seg-cat-count">${ivs.length} phases · ${totalDur.toFixed(1)}s</span>
      <button class="toggle" style="margin-left:4px;height:20px;font-size:10px;">${isCollapsed ? "▸" : "▾"}</button>
      <button class="rmtag" style="height:20px;font-size:10px;margin-left:auto;background:#3a1f1f;color:#ff9aa2;border:1px solid #522;">Remove whole tag</button>
      <button class="sort-start" style="height:20px;font-size:10px;">Sort time</button>
      <button class="sort-dur" style="height:20px;font-size:10px;">Sort dur</button>
    `;

    const grid = document.createElement("div");
    grid.className = "seg-grid";
    grid.style.display = isCollapsed ? "none" : "grid";

    // initial cards
    ivs.forEach(iv => {
      const card = createSegmentCard(tag, iv, state.item.id, catWrap);
      grid.appendChild(card);
    });

    // toggle collapse
    header.querySelector(".toggle").onclick = () => {
      const nowCollapsed = grid.style.display !== "none";
      grid.style.display = nowCollapsed ? "none" : "grid";
      header.querySelector(".toggle").textContent = nowCollapsed ? "▸" : "▾";
      if (nowCollapsed) state.collapsed.add(tag); else state.collapsed.delete(tag);
    };

    // remove whole tag
    header.querySelector(".rmtag").onclick = async () => {
      if (!confirm(`Remove entire category "${tag}" and all its ${ivs.length} intervals from this video?`)) return;
      try {
        await API.call(`/api/library/${encodeURIComponent(state.item.id)}/remove-tag`, { method: "POST", body: { tag } });
        // reload
        const fresh = await API.call(`/api/library/${encodeURIComponent(state.item.id)}`);
        state.item = fresh.item;
        state.timelines = fresh.item.genreTimelines || {};
        const auto = (fresh.item.markups || []).find(m => m.name && m.name.toLowerCase().includes("auto"));
        if (auto && auto.timelines) state.timelines = auto.timelines;
        renderCategories();
        setStatus(`Removed category ${tag}`);
      } catch (e) { setStatus("Failed: " + e.message); }
    };

    // sorts (re-render this grid only)
    header.querySelector(".sort-start").onclick = () => {
      const sorted = ivs.slice().sort((a,b)=>a.start-b.start);
      grid.innerHTML = "";
      sorted.forEach(iv => grid.appendChild(createSegmentCard(tag, iv, state.item.id, catWrap)));
    };
    header.querySelector(".sort-dur").onclick = () => {
      const sorted = ivs.slice().sort((a,b)=> (b.end-b.start) - (a.end-a.start));
      grid.innerHTML = "";
      sorted.forEach(iv => grid.appendChild(createSegmentCard(tag, iv, state.item.id, catWrap)));
    };

    catWrap.appendChild(header);
    catWrap.appendChild(grid);
    container.appendChild(catWrap);
  }

  document.getElementById("segTotalPhases").textContent = `${tags.length} categories · ${totalPhases} phases total`;
}

async function addPhaseAsClip(itemId, tag, iv) {
  let pid = state.targetProjectId;
  if (!pid && state.projects.length) pid = state.projects[0].id;
  if (!pid) {
    alert("Pick a target project in the top bar first (or create one in Studio).");
    return;
  }

  setStatus(`Adding source + phase ${tag} ${iv.start.toFixed(1)}–${iv.end.toFixed(1)} as clip...`);
  try {
    // 1. attach source
    const attachRes = await API.call(`/api/projects/${encodeURIComponent(pid)}/library-assets`, {
      method: "POST",
      body: { libraryId: itemId, kind: "video", name: state.item.name }
    });
    const asset = attachRes.asset;

    // 2. load full project
    // Note: the attach response already includes project in some paths, but to be safe:
    const projData = await API.call(`/api/projects/${encodeURIComponent(pid)}`); // may not exist, fall back
    let project = attachRes.project || projData.project;
    if (!project) {
      // last resort: we can't easily get full, just report the source was added + times
      setStatus(`Source added. Phase: ${tag} ${iv.start.toFixed(1)}s-${iv.end.toFixed(1)}s. Open project and trim a clip to these source times.`);
      return;
    }

    // 3. find/create video track
    let vtrack = (project.timeline?.tracks || []).find(t => t.type === "video");
    if (!vtrack) {
      if (!project.timeline) project.timeline = { tracks: [], duration: 0 };
      vtrack = { id: "v1", type: "video", clips: [] };
      project.timeline.tracks.push(vtrack);
    }

    const clipDur = Math.max(0.2, iv.end - iv.start);
    const insertAt = (project.timeline.duration || 0);

    const newClip = {
      id: "clip_" + Math.random().toString(16).slice(2) + Date.now().toString(16),
      assetId: asset.id,
      start: round(insertAt),
      end: round(insertAt + clipDur),
      sourceStart: round(iv.start),
      sourceEnd: round(iv.end),
      name: `${state.item.name || ""} ${tag}`.trim()
    };

    vtrack.clips = vtrack.clips || [];
    vtrack.clips.push(newClip);

    // simple normalize (sort + update duration)
    vtrack.clips.sort((a,b)=>a.start-b.start);
    const newDur = Math.max(project.timeline.duration || 0, newClip.end);
    project.timeline.duration = round(newDur);

    // 4. save timeline
    await API.call(`/api/projects/${encodeURIComponent(pid)}/timeline`, {
      method: "PUT",
      body: { timeline: project.timeline }
    });

    setStatus(`Added clip for ${tag} ${iv.start.toFixed(1)}–${iv.end.toFixed(1)}s to project.`);
  } catch (e) {
    console.error(e);
    setStatus("Add phase as clip failed: " + e.message + " (source may still be attached)");
  }
}

async function init() {
  const id = getItemId();
  if (!id) {
    setStatus("Missing ?id= in URL. Use Library → click a square or detail → Show segmented.");
    return;
  }

  await loadProjects();

  const item = await loadItem();
  if (!item) return;

  const tagLink = document.getElementById("segTaggingLink");
  if (tagLink) tagLink.href = `tagging.html?id=${encodeURIComponent(id)}`;

  renderHeader(item);
  setupMainPlayer(item);

  // Markup layer selector (Auto vs manual markups as separate layers)
  const markupBar = document.createElement("div");
  markupBar.style.cssText = "display:flex;gap:8px;align-items:center;margin:4px 0;font-size:12px;";
  markupBar.innerHTML = `<span style="color:#888;">Markup layer:</span>`;
  const sel = document.createElement("select");
  sel.style.height = "26px";
  state.markups.forEach(m => {
    const o = document.createElement("option");
    o.value = m.id;
    o.textContent = m.name || "Untitled markup";
    if (m.id === state.currentMarkupId) o.selected = true;
    sel.appendChild(o);
  });
  sel.onchange = () => {
    const chosen = state.markups.find(mm => mm.id === sel.value);
    state.currentMarkupId = sel.value;
    state.timelines = extractTimelinesForMarkup(chosen, state.item);
    // re-render categories with new grouping
    document.getElementById("segCategories").innerHTML = "";
    renderCategories();
    // update main timeline viz if present
    renderMainTimelineViz();
    setStatus(`Switched to markup layer: ${chosen ? (chosen.name || chosen.id) : ''}`);
  };
  markupBar.appendChild(sel);
  const playerWrap = document.querySelector(".seg-player-wrap");
  if (playerWrap && playerWrap.parentNode) {
    playerWrap.parentNode.insertBefore(markupBar, playerWrap.nextSibling);
  }

  // wire buttons
  document.getElementById("segRefresh").onclick = async () => {
    const fresh = await loadItem();
    if (fresh) {
      renderHeader(fresh);
      renderCategories();
      setStatus("Refreshed");
    }
  };

  document.getElementById("segAnalyze").onclick = async () => {
    setStatus("Starting analysis (will refresh when done)...");
    try {
      // fire and forget the stream one, or simple post
      await API.call(`/api/library/${encodeURIComponent(id)}/analyze`, {
        method: "POST",
        body: { force: true, captioners: ["scene-vlm"] }
      });
      // poll a couple times
      for (let i=0; i<4; i++) {
        await new Promise(r => setTimeout(r, 2200));
        const f = await API.call(`/api/library/${encodeURIComponent(id)}`);
        if (f.item && f.item.markups && f.item.markups.some(m => m.name && m.name.includes("Auto"))) {
          state.item = f.item;
          setTimelinesFromItem(f.item);
          renderHeader(state.item);
          renderCategories();
          setStatus("Analysis complete, view updated");
          return;
        }
      }
      setStatus("Analysis started. Use Library refresh or re-open this page in a minute.");
    } catch (e) { setStatus("Analyze trigger error: "+e.message); }
  };

  document.getElementById("segPlayAllVisible").onclick = () => {
    // pin up to 4 currently visible (first ones)
    const cards = Array.from(document.querySelectorAll(".seg-card"));
    clearMulti();
    let pinned = 0;
    for (const card of cards) {
      if (pinned >= 4) break;
      // find the data from card? since we don't store on DOM easily, re-extract rough by scanning timelines (simplistic)
      // better: we can store dataset on cards when creating
      // for now just inform
    }
    setStatus("Use individual 'Pin to multi' buttons on the cards you want (max 4).");
  };

  document.getElementById("segClearMulti").onclick = clearMulti;
  document.getElementById("segCollapseAll").onclick = () => {
    state.collapsed = new Set(Object.keys(state.timelines));
    renderCategories();
  };
  document.getElementById("segExpandAll").onclick = () => {
    state.collapsed.clear();
    renderCategories();
  };

  // New: prepare all precuts for this video so cards / multi players load the small pre-cut files instantly
  // (avoids opening the giant source video + repeated seeking / client ffmpeg-like work every time)
  const prep = document.createElement("button");
  prep.textContent = "Pre-cut all phases (fast on-demand)";
  prep.style.cssText = "height:22px;font-size:10px;margin-left:8px;";
  prep.onclick = async () => {
    setStatus("Generating pre-cut segments for all phases (first time only per phase)...");
    try {
      const res = await API.call(`/api/library/${encodeURIComponent(state.item.id)}/precuts`, { method: "POST" });
      setStatus(`Pre-cuts ready for ${res.ensured || "many"} phases. Re-pinning or reloading cards will use the small files.`);
      // refresh to pick up precutSegments in the item so badges appear
      const fresh = await API.call(`/api/library/${encodeURIComponent(state.item.id)}`);
      state.item = fresh.item;
      // keep using the timeline intervals for layout, but now we have fresh precutSegments
      setTimelinesFromItem(fresh.item);
      renderCategories();
    } catch (e) {
      setStatus("Pre-cut batch failed: " + e.message);
    }
  };
  // append near the other header buttons
  const catsHeader = document.querySelector(".seg-categories > div");
  if (catsHeader) catsHeader.appendChild(prep);

  // Logs button (same as library) for when you're stuck in a long analysis on this video
  const top = document.querySelector(".seg-topbar");
  if (top) {
    const b = document.createElement("button");
    b.textContent = "Server Logs";
    b.style.cssText = "height:26px;font-size:11px;margin-left:8px";
    b.onclick = async () => {
      // self-contained logs viewer (works even if opened directly)
      const m = document.createElement('div');
      m.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.85);z-index:999999;display:flex;align-items:center;justify-content:center';
      m.innerHTML = `<div style="width:92%;max-width:1000px;max-height:80vh;background:#111;color:#ddd;border:1px solid #444;border-radius:6px;overflow:hidden;display:flex;flex-direction:column"><div style="padding:8px;background:#222;display:flex"><strong>Server Logs</strong><button style="margin-left:auto" onclick="this.closest('div[style*=\'position:fixed\']').remove()">Close</button></div><div id="lcontent" style="flex:1;overflow:auto;padding:8px;font:12px monospace;white-space:pre-wrap"></div></div>`;
      document.body.appendChild(m);
      const c = m.querySelector('#lcontent');
      try {
        const d = await (await fetch('/api/logs?limit=120')).json();
        c.innerHTML = (d.logs||[]).map(l => `[${l.ts||''}] [${(l.level||'').padEnd(5)}] ${l.message||''} ${l.data?JSON.stringify(l.data):''}`).join('\n');
      } catch(e){ c.textContent = 'Failed to fetch /api/logs: '+e; }
    };
    top.appendChild(b);
  }

  // initial render of the categorized segments
  renderCategories();
  renderMainTimelineViz();

  // also populate the main current time initially
  setTimeout(() => {
    const tEl = document.getElementById("segCurrentTime");
    if (tEl && state.mainPlayer) tEl.textContent = `0:00 / ${formatDuration(state.duration)}`;
  }, 80);

  // Warm up a few precuts in background (first phase of first few categories) so the most common "play this" actions are instant
  setTimeout(async () => {
    const tags = Object.keys(state.timelines).slice(0, 4);
    for (const t of tags) {
      const ivs = state.timelines[t] || [];
      if (ivs[0]) {
        getFastSegmentUrl(state.item.id, t, ivs[0].start, ivs[0].end).catch(() => {});
      }
    }
  }, 1200);

  setStatus("Segmented view ready. Main player + categorized lightweight cards. Pin sparingly for simultaneous playback. Pre-cuts generate on first use of a phase (fast after that).");
}

document.addEventListener("DOMContentLoaded", init);

// expose a couple for debug
window.__segState = state;
window.__segReload = () => location.reload();
