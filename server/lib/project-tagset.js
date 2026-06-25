const { getAutoGenreMarkup, buildGenreTimelines } = require("./library");
const { getCaptionProfile } = require("./caption-profiles");

const MAX_PROJECT_TAGS = 24;

function normalizeTag(raw) {
  return String(raw || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
}

/**
 * Collect tags from a video asset / library item with frequency weighting.
 */
function collectVideoTags(asset, libraryItem = null) {
  const counts = new Map();
  const add = (raw, weight = 1) => {
    const tag = normalizeTag(raw);
    if (!tag || tag === "unclassified") return;
    counts.set(tag, (counts.get(tag) || 0) + weight);
  };

  for (const t of asset?.contentTags || []) add(t, 2);
  for (const t of asset?.tags || []) add(t, 1);

  const captions = asset?.captions || [];
  for (const cue of captions) {
    for (const t of cue.tags || cue.concepts || []) add(t, 0.5);
  }

  const timelines = asset?.genreTimelines || {};
  for (const [tag, intervals] of Object.entries(timelines)) {
    const dur = Array.isArray(intervals)
      ? intervals.reduce((sum, iv) => sum + Math.max(0, Number(iv.end || 0) - Number(iv.start || 0)), 0)
      : 0;
    add(tag, Math.max(1, dur * 0.15));
  }

  if (libraryItem) {
    const auto = getAutoGenreMarkup(libraryItem);
    if (auto) {
      for (const t of auto.tags || []) add(t, 2);
      const gt = buildGenreTimelines(auto, Number(libraryItem.metadata?.duration || asset?.duration || 0));
      for (const [tag, intervals] of Object.entries(gt)) {
        const dur = intervals.reduce((s, iv) => s + Math.max(0, iv.end - iv.start), 0);
        add(tag, Math.max(1, dur * 0.2));
      }
    }
  }

  return counts;
}

/**
 * Build project tagset: normalized union across videos, ranked by frequency × coverage,
 * trimmed to MAX_PROJECT_TAGS, with protected tags pinned and disabled state preserved.
 */
async function buildProjectTagset(project, libraryLookup = async () => null, options = {}) {
  const videos = (project.assets || []).filter((a) => a.type === "video");
  const totalVideos = videos.length;
  const tagTotals = new Map();
  const tagVideoCoverage = new Map();

  for (const asset of videos) {
    const libItem = asset.libraryId ? await libraryLookup(asset.libraryId) : null;
    const local = collectVideoTags(asset, libItem);
    const seenInVideo = new Set();
    for (const [tag, weight] of local.entries()) {
      tagTotals.set(tag, (tagTotals.get(tag) || 0) + weight);
      if (!seenInVideo.has(tag)) {
        seenInVideo.add(tag);
        tagVideoCoverage.set(tag, (tagVideoCoverage.get(tag) || 0) + 1);
      }
    }
  }

  const prev = project.tagset || {};
  const disabled = { ...(prev.disabled || {}) };
  const profile = getCaptionProfile(options.profile || prev.profile || project.captioner?.profile || "general");
  const protectedTags = [
    ...new Set([
      ...(prev.protected || []),
      ...(profile.protectedTags || []),
      ...(options.protected || [])
    ].map(normalizeTag).filter(Boolean))
  ];

  const scored = [];
  for (const [tag, freq] of tagTotals.entries()) {
    const coverage = tagVideoCoverage.get(tag) || 0;
    const coverageRatio = totalVideos > 0 ? coverage / totalVideos : 0;
    const score = freq * (0.45 + 0.55 * coverageRatio);
    scored.push({ tag, freq, coverage, coverageRatio, score });
  }
  scored.sort((a, b) => b.score - a.score || b.coverage - a.coverage || a.tag.localeCompare(b.tag));

  const ordered = [];
  const used = new Set();

  for (const tag of protectedTags) {
    if (!used.has(tag)) {
      used.add(tag);
      const found = scored.find((s) => s.tag === tag);
      ordered.push({
        tag,
        protected: true,
        active: !disabled[tag],
        freq: found?.freq || 0,
        coverage: found?.coverage || 0,
        score: found?.score || 0.01
      });
    }
  }

  for (const entry of scored) {
    if (used.has(entry.tag)) continue;
    if (ordered.length >= MAX_PROJECT_TAGS) break;
    used.add(entry.tag);
    ordered.push({
      tag: entry.tag,
      protected: protectedTags.includes(entry.tag),
      active: !disabled[entry.tag],
      freq: entry.freq,
      coverage: entry.coverage,
      score: round(entry.score, 3)
    });
  }

  const activeTags = ordered.filter((t) => t.active).map((t) => t.tag);

  return {
    tags: ordered,
    activeTags,
    disabled,
    protected: protectedTags,
    profile: profile.id,
    customInstructions: prev.customInstructions || "",
    videoCount: totalVideos,
    rebuiltAt: new Date().toISOString()
  };
}

function toggleProjectTag(project, tag, active) {
  const normalized = normalizeTag(tag);
  if (!normalized) return project.tagset || {};
  const tagset = { ...(project.tagset || {}) };
  tagset.disabled = { ...(tagset.disabled || {}) };
  if (active === false) tagset.disabled[normalized] = true;
  else delete tagset.disabled[normalized];

  tagset.tags = (tagset.tags || []).map((entry) => {
    const t = typeof entry === "string" ? entry : entry.tag;
    if (t !== normalized) return entry;
    if (typeof entry === "string") return { tag: t, active: active !== false };
    return { ...entry, active: active !== false };
  });

  tagset.activeTags = tagset.tags.filter((e) => {
    const t = typeof e === "string" ? e : e.tag;
    return t && !tagset.disabled[t] && (typeof e === "string" ? true : e.active !== false);
  }).map((e) => (typeof e === "string" ? e : e.tag));

  return tagset;
}

function round(v, p = 3) {
  const f = 10 ** p;
  return Math.round((Number(v) || 0) * f) / f;
}

module.exports = {
  MAX_PROJECT_TAGS,
  buildProjectTagset,
  collectVideoTags,
  normalizeTag,
  toggleProjectTag
};