const fs = require("fs/promises");
const path = require("path");
const { clamp, round, runCommand, splitCommand } = require("./utils");

const CONTENT_THEME_PATTERNS = [
  { re: /\b(interview|podcast|q\s*&\s*a|talking.?head)\b/i, tag: "interview" },
  { re: /\b(tutorial|how.?to|walkthrough|guide|lesson)\b/i, tag: "tutorial" },
  { re: /\b(lecture|keynote|presentation|seminar|webinar|conference)\b/i, tag: "presentation" },
  { re: /\b(vlog|daily|behind.?the.?scenes|bts)\b/i, tag: "vlog" },
  { re: /\b(documentary|docu|reportage)\b/i, tag: "documentary" },
  { re: /\b(sport|game|match|training|workout|fitness|athlet)\b/i, tag: "sports" },
  { re: /\b(travel|trip|tour|vacation|holiday|city.?walk)\b/i, tag: "travel" },
  { re: /\b(cook|recipe|kitchen|baking|food.?prep)\b/i, tag: "cooking" },
  { re: /\b(craft|diy|build|maker|workshop)\b/i, tag: "crafting" },
  { re: /\b(demo|product|unboxing|review|showcase)\b/i, tag: "product-demo" },
  { re: /\b(wedding|ceremony|graduation|celebration|party|event)\b/i, tag: "event" },
  { re: /\b(montage|highlight|recap|compilation|reel)\b/i, tag: "montage" },
  { re: /\b(timelapse|time.?lapse|hyperlapse)\b/i, tag: "timelapse" },
  { re: /\b(drone|aerial|overhead|bird.?s.?eye)\b/i, tag: "aerial" },
  { re: /\b(nature|landscape|wildlife|outdoor|hiking|forest)\b/i, tag: "nature" },
  { re: /\b(city|urban|street|downtown|skyline)\b/i, tag: "urban" },
  { re: /\b(music|concert|performance|stage|dance)\b/i, tag: "performance" },
  { re: /\b(classroom|education|school|campus|lab)\b/i, tag: "education" },
  { re: /\b(corporate|office|meeting|team)\b/i, tag: "corporate" },
  { re: /\b(news|broadcast|anchor|press)\b/i, tag: "news" },
  { re: /\b(b.?roll|broll|cutaway|insert)\b/i, tag: "b-roll" },
  { re: /\b(close.?up|macro|detail)\b/i, tag: "close-up" },
  { re: /\b(wide|establishing|panoramic)\b/i, tag: "wide-shot" }
];

function normalizeGenreList(value) {
  const raw = Array.isArray(value) ? value : String(value || "").split(/[,\s;\/|]+/);
  return [...new Set(raw
    .map((item) => String(item || "").toLowerCase().trim().replace(/[^a-z0-9-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 40))
    .filter(Boolean))]
    .slice(0, 24);
}

/**
 * Canonical scene/activity tags for downscaling free-form VLM descriptions
 * to a controlled vocabulary. Unmatched descriptions become "unclassified".
 */
const CANONICAL_SCENE_TAGS = [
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
];

function downscaleToCanonicalTags(description = "", rawTags = [], canonical = CANONICAL_SCENE_TAGS, context = {}) {
  const text = String(description || "").toLowerCase() + " " + (Array.isArray(rawTags) ? rawTags.join(" ") : String(rawTags)).toLowerCase();
  const scores = {};
  const SYN = {
    interview_dialogue: ["interview", "dialogue", "talking head", "speaker", "one on one", "q and a", "podcast"],
    presentation_lecture: ["presentation", "lecture", "keynote", "seminar", "webinar", "slides", "speaker at podium"],
    tutorial_demo: ["tutorial", "how to", "demo", "walkthrough", "instruction", "step by step", "guide"],
    conversation_group: ["group discussion", "meeting", "roundtable", "panel", "conversation", "people talking"],
    walking_moving: ["walking", "strolling", "moving through", "on foot", "path", "hallway walk"],
    running_sports_action: ["running", "sports", "athletic", "workout", "game play", "training", "exercise"],
    performance_stage: ["performance", "concert", "stage", "dance", "live show", "performer"],
    cooking_food_prep: ["cooking", "kitchen", "recipe", "food prep", "baking", "chef", "chopping"],
    crafting_making: ["crafting", "making", "diy", "workshop", "building", "assembly", "hands on"],
    product_closeup: ["product", "closeup object", "unboxing", "gadget", "device", "item detail"],
    landscape_nature: ["landscape", "nature", "mountain", "forest", "beach", "scenic", "wildlife"],
    cityscape_urban: ["city", "urban", "street", "skyline", "downtown", "traffic", "buildings"],
    indoor_workspace: ["indoor", "office", "workspace", "studio interior", "room", "desk"],
    outdoor_environment: ["outdoor", "outside", "park", "garden", "open air", "field"],
    crowd_event: ["crowd", "audience", "festival", "gathering", "stadium", "public event"],
    celebration_ceremony: ["celebration", "ceremony", "wedding", "graduation", "toast", "applause"],
    travel_transport: ["travel", "transport", "airport", "train", "car ride", "commute", "journey"],
    close_up_face: ["close up face", "portrait", "face shot", "headshot", "facial"],
    wide_establishing_shot: ["wide shot", "establishing", "panoramic", "full scene", "overview"],
    b_roll_detail: ["b roll", "cutaway", "detail shot", "insert", "supporting footage"],
    title_card_graphics: ["title card", "graphics", "text overlay", "lower third", "logo card"],
    transition_montage: ["montage", "transition", "quick cuts", "sequence", "highlight reel"],
    night_scene: ["night", "evening", "dark", "low light", "neon", "after dark"],
    daylight_scene: ["daylight", "daytime", "bright", "sunlit", "morning", "afternoon sun"]
  };

  for (const tag of canonical) {
    if (tag === "unclassified") continue;
    let score = 0;
    const tagText = tag.replace(/_/g, " ");
    if (text.includes(tagText) || text.includes(tag)) score += 3;

    const syns = SYN[tag] || [];
    for (const s of syns) if (text.includes(s)) score += 2;

    const core = tagText.split(/\s+/);
    for (const w of core) {
      if (w.length > 3 && text.includes(w)) score += 0.7;
    }
    scores[tag] = score;
  }

  const sorted = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  if (!sorted.length || sorted[0][1] < 1) return ["unclassified"];

  let bestTag = sorted[0][0];
  let bestScore = sorted[0][1];

  const lastTag = context && context.lastTag;
  if (lastTag && scores[lastTag] != null && lastTag !== bestTag) {
    const lastScore = scores[lastTag];
    const delta = bestScore - lastScore;
    if (lastScore >= 1 && (delta < 1.6 || (sorted.length > 1 && sorted[1][0] === lastTag))) {
      bestTag = lastTag;
      bestScore = lastScore;
    }
  }

  const res = [bestTag];
  if (sorted.length > 1) {
    const second = sorted[1];
    if (second[1] >= bestScore - 1.2 && second[0] !== bestTag) {
      res.push(second[0]);
    }
  }
  return res;
}

function computeCanonicalMatchQuality(description = "", rawTags = [], canonical = CANONICAL_SCENE_TAGS) {
  const text = String(description || "").toLowerCase() + " " + (Array.isArray(rawTags) ? rawTags.join(" ") : String(rawTags)).toLowerCase();
  let maxScore = 0;
  const SYN = {
    interview_dialogue: ["interview", "dialogue", "talking head", "podcast"],
    presentation_lecture: ["presentation", "lecture", "keynote", "seminar"],
    tutorial_demo: ["tutorial", "how to", "demo", "walkthrough"],
    running_sports_action: ["running", "sports", "athletic", "workout"],
    landscape_nature: ["landscape", "nature", "mountain", "forest"],
    cityscape_urban: ["city", "urban", "street", "skyline"],
    cooking_food_prep: ["cooking", "kitchen", "recipe", "food prep"],
    close_up_face: ["close up face", "portrait", "face shot"],
    wide_establishing_shot: ["wide shot", "establishing", "panoramic"]
  };
  for (const tag of canonical) {
    if (tag === "unclassified") continue;
    let score = 0;
    if (text.includes(tag.replace(/_/g, " ")) || text.includes(tag)) score += 3;
    const syns = SYN[tag] || [];
    for (const s of syns) if (text.includes(s)) score += 2;
    maxScore = Math.max(maxScore, score);
  }
  return Math.min(1, maxScore / 6);
}

function extractGenresFromText(text) {
  if (!text) return [];
  const found = new Set();
  const lower = String(text).toLowerCase();
  for (const { re, tag } of CONTENT_THEME_PATTERNS) {
    if (re.test(lower)) found.add(tag);
  }
  const tokens = lower.split(/[\s_\-]+/).filter((t) => t.length > 2 && t.length < 24);
  for (const tok of tokens) {
    if (CONTENT_THEME_PATTERNS.some((p) => p.tag === tok || p.re.test(tok))) {
      found.add(tok.replace(/[^a-z0-9-]/g, ""));
    }
  }
  return [...found];
}

function collectTrainedTags(obj) {
  if (!obj || typeof obj !== "object") return [];
  const out = new Set();

  function add(val) {
    if (!val) return;
    if (Array.isArray(val)) {
      val.forEach(add);
      return;
    }
    if (typeof val === "string") {
      out.add(val);
      return;
    }
    if (typeof val === "object") {
      const candidate = val.label || val.name || val.tag || val.concept || val.category || val.text || val.value || val.genre;
      if (candidate) add(candidate);
      if (val.tags) add(val.tags);
      if (val.genres) add(val.genres);
      if (val.concepts) add(val.concepts);
      if (val.categories) add(val.categories);
    }
  }

  const keys = [
    "tags", "genres", "contentTags", "themeTags", "genreTags", "categories", "concepts",
    "labels", "keywords", "classes", "predictions", "results", "attributes", "activities", "scenes"
  ];
  for (const k of keys) {
    if (k in obj) add(obj[k]);
  }

  if (Array.isArray(obj)) add(obj);
  if (Array.isArray(obj.tags)) add(obj.tags);

  const maybe = obj.model_output || obj.output || obj.data || obj.annotations || {};
  for (const k of Object.keys(maybe)) add(maybe[k]);

  return [...out];
}

function buildGenreTimelines(data) {
  const timelines = {};
  if (!data || typeof data !== "object") return timelines;

  const addInterval = (tag, start, end) => {
    if (!tag || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) return;
    const t = String(tag).toLowerCase().trim().replace(/\s+/g, "-").slice(0, 40);
    if (!t) return;
    if (!timelines[t]) timelines[t] = [];
    timelines[t].push({ start: round(start, 3), end: round(end, 3) });
  };

  if (data.timelines && typeof data.timelines === "object") {
    for (const [tag, intervals] of Object.entries(data.timelines)) {
      if (Array.isArray(intervals)) {
        intervals.forEach((iv) => {
          const s = Number(iv.start ?? iv.from ?? iv[0]);
          const e = Number(iv.end ?? iv.to ?? iv[1] ?? (s + (iv.duration || 2)));
          addInterval(tag, s, e);
        });
      }
    }
  }

  const dets = data.detections || data.events || data.timecodes || data.timeline || [];
  if (Array.isArray(dets)) {
    dets.forEach((d) => {
      const tag = d.tag || d.label || d.name || d.concept || d.category || d.genre;
      const s = Number(d.start ?? d.from ?? d.time ?? d.begin);
      let e = Number(d.end ?? d.to ?? d.stop);
      if (!Number.isFinite(e) && Number.isFinite(d.duration)) e = s + d.duration;
      if (tag && Number.isFinite(s)) addInterval(tag, s, e || (s + 2));
    });
  }

  const segs = data.segments || data.themeSegments || data.annotations || [];
  if (Array.isArray(segs)) {
    segs.forEach((s) => {
      const sStart = Number(s.start || s.from || 0);
      const sEnd = Number(s.end || s.to || sStart + 2);
      const sTags = collectTrainedTags(s);
      sTags.forEach((tg) => addInterval(tg, sStart, sEnd));
    });
  }

  for (const tag of Object.keys(timelines)) {
    timelines[tag] = timelines[tag]
      .sort((a, b) => a.start - b.start)
      .filter((iv, idx, arr) => idx === 0 || iv.start >= arr[idx - 1].end - 0.05);
  }

  return timelines;
}

async function sidecarMarkupImpl({ asset, project, absPath }) {
  const dir = path.dirname(absPath || "");
  const bases = [];
  const origBase = stripExt(asset.originalName || asset.name || "");
  if (origBase) bases.push(origBase);
  const hashBase = stripExt(path.basename(absPath || "")) || (asset.hash ? asset.hash : "");
  if (hashBase && hashBase !== origBase) bases.push(hashBase);

  const candidates = [];
  for (const b of bases) {
    candidates.push(
      path.join(dir, `${b}.json`),
      path.join(dir, `${b}.genres.json`),
      path.join(dir, `${b}.tags.json`),
      path.join(dir, `${b}.markup.json`),
      path.join(dir, `${b}.trained.json`)
    );
  }
  if (asset.hash) {
    const h = asset.hash;
    candidates.push(
      path.join(dir, `${h}.json`),
      path.join(dir, `${h}.trained.json`)
    );
  }

  for (const file of candidates) {
    try {
      const stat = await fs.stat(file).catch(() => null);
      if (!stat?.isFile()) continue;
      const text = await fs.readFile(file, "utf8");
      const data = JSON.parse(text);
      const rawTags = collectTrainedTags(data);
      const tags = normalizeGenreList(rawTags);
      let segments = [];
      const segSrc = data.segments || data.themeSegments || data.shots || data.cuts || data.annotations || [];
      if (Array.isArray(segSrc)) {
        segments = segSrc.map((s) => ({
          start: Number(s.start || s.from || s.time || 0),
          end: Number(s.end || s.to || (s.start || 0) + (s.duration || 3)),
          tags: normalizeGenreList(collectTrainedTags(s)),
          label: String(s.label || s.annotation || s.text || s.title || "").slice(0, 120)
        })).filter(s => s.end > s.start);
      }
      if (tags.length || segments.length) {
        const desc = data.description || data.note || data.summary || data.model || "Loaded from trained/sidecar markup JSON.";
        const timelines = buildGenreTimelines(data);
        return { tags, segments, timelines, description: String(desc).slice(0, 600) };
      }
    } catch {
      // ignore parse errors / missing
    }
  }
  return { tags: [] };
}

async function loadPluginMarkupers() {
  const dir = path.resolve(__dirname, "..", "markupers");
  const entries = await fs.readdir(dir).catch(() => []);
  const plugins = [];
  for (const entry of entries) {
    if (!entry.endsWith(".js")) continue;
    if (entry.startsWith("example-")) continue;
    const file = path.join(dir, entry);
    delete require.cache[require.resolve(file)];
    const plugin = require(file);
    if (plugin && plugin.id && typeof plugin.markup === "function") plugins.push(plugin);
  }
  return plugins;
}

const builtInMarkupers = [
  {
    id: "filename",
    label: "Filename content themes",
    async markup({ asset, absPath }) {
      const name = asset.originalName || asset.name || (absPath ? path.basename(absPath) : "");
      const tags = extractGenresFromText(name);
      return { tags, description: tags.length ? "Derived from filename tokens." : "" };
    }
  },
  {
    id: "sidecar",
    label: "Sidecar / trained markup (JSON)",
    async markup(ctx) {
      return sidecarMarkupImpl(ctx);
    }
  },
  {
    id: "trained",
    label: "Trained / pretrained markup (rich sidecar JSONs from taggers & datasets)",
    async markup(ctx) {
      return sidecarMarkupImpl(ctx);
    }
  },
  {
    id: "external-command",
    label: "External command",
    async markup({ asset, absPath }) {
      const commandLine = process.env.FRAMECUT_MARKUPER_CMD;
      if (!commandLine) return { tags: [] };
      const parts = splitCommand(commandLine);
      if (!parts.length) return { tags: [] };
      const command = parts[0];
      const args = parts.slice(1).map((part) => {
        if (part === "{file}") return absPath;
        if (part === "{duration}") return String(asset.duration || 0);
        if (part === "{name}") return asset.originalName || asset.name || "";
        return part;
      });
      if (!args.includes(absPath)) args.push(absPath);
      const result = await runCommand(command, args, {
        timeoutMs: Math.max(120000, Math.min(1800000, (asset.duration || 60) * 12000)),
        maxBuffer: 32 * 1024 * 1024,
        allowFailure: true
      });
      let parsed;
      try {
        parsed = JSON.parse(result.stdout || "{}");
      } catch {
        return { tags: [] };
      }
      const tags = normalizeGenreList(parsed.tags || parsed.genres || parsed.contentTags || []);
      const segments = Array.isArray(parsed.segments) ? parsed.segments.map((s) => ({
        start: Number(s.start || 0),
        end: Number(s.end || s.start + 1),
        tags: normalizeGenreList(s.tags || s.genres || []),
        label: String(s.label || s.text || "")
      })) : [];
      return {
        tags,
        segments,
        description: parsed.description || parsed.note || ""
      };
    }
  }
];

function stripExt(file) {
  return path.basename(String(file || ""), path.extname(String(file || "")));
}

async function listMarkupers() {
  const plugins = await loadPluginMarkupers();
  return [...builtInMarkupers, ...plugins].map((m) => ({
    id: m.id,
    label: m.label || m.id
  }));
}

async function runMarkupers(asset, project, options = {}) {
  let explicitAbs = options.absPath || options.filePath || null;
  const resolvedAbs = explicitAbs || assetAbsSafe(asset);
  const enabled = new Set(options.enabled || []);
  const plugins = await loadPluginMarkupers();
  const active = [...builtInMarkupers, ...plugins].filter((m) => {
    if (!enabled.size) return true;
    return enabled.has(m.id);
  });
  const allTags = new Set();
  const allSegments = [];
  const allTimelines = {};
  let description = "";
  const helpers = { project, asset };

  function mergeTimeline(tag, intervals) {
    if (!tag || !Array.isArray(intervals)) return;
    const t = String(tag).toLowerCase().trim().replace(/\s+/g, "-").slice(0, 40);
    if (!t) return;
    if (!allTimelines[t]) allTimelines[t] = [];
    intervals.forEach((iv) => {
      const s = Number(iv.start);
      const e = Number(iv.end);
      if (Number.isFinite(s) && Number.isFinite(e) && e > s) {
        allTimelines[t].push({ start: round(s, 3), end: round(e, 3) });
      }
    });
  }

  for (const markuper of active) {
    try {
      const res = await markuper.markup({ asset, project, absPath: resolvedAbs, helpers });
      const tags = normalizeGenreList(res && (res.tags || res.genres || res.contentTags));
      tags.forEach((t) => allTags.add(t));
      if (Array.isArray(res && res.segments)) {
        for (const seg of res.segments) {
          const st = Number(seg.start || 0);
          const en = Number(seg.end || seg.start + 2);
          if (en > st) {
            allSegments.push({
              start: st,
              end: en,
              tags: normalizeGenreList(seg.tags || seg.genres),
              label: String(seg.label || seg.annotation || "").slice(0, 120)
            });
          }
        }
      }
      if (res && res.timelines) {
        for (const [tag, ivs] of Object.entries(res.timelines)) {
          mergeTimeline(tag, ivs);
        }
      }
      if (res && res.description) description = String(res.description).slice(0, 500);
    } catch {
      // silent per markuper; analysis continues
    }
  }

  for (const t of Object.keys(allTimelines)) {
    allTimelines[t] = allTimelines[t]
      .sort((a, b) => a.start - b.start)
      .filter((iv, i, arr) => i === 0 || iv.start > arr[i - 1].end - 0.1);
  }

  return {
    tags: [...allTags],
    segments: allSegments,
    timelines: allTimelines,
    description
  };
}

function assetAbsSafe(asset) {
  if (!asset) return "";
  if (asset.libraryPath) {
    try {
      const lib = require("./library");
      if (typeof lib.libraryAbsPath === "function") {
        return lib.libraryAbsPath({ path: asset.libraryPath });
      }
    } catch {}
  }
  if (asset.path) return asset.path;
  return "";
}

module.exports = {
  CONTENT_THEME_PATTERNS,
  buildGenreTimelines,
  CANONICAL_SCENE_TAGS,
  collectTrainedTags,
  downscaleToCanonicalTags,
  computeCanonicalMatchQuality,
  listMarkupers,
  normalizeGenreList,
  runMarkupers,
  sidecarMarkupImpl
};