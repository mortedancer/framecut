/**
 * Captioner / tagger behavior profiles with injectable instructions.
 * Projects can override tagsets and pick a profile for adaptive analysis.
 */

const { CANONICAL_SCENE_TAGS } = require("./markupers");

const CAPTION_PROFILES = {
  general: {
    id: "general",
    label: "General",
    description: "Balanced scene tagging for mixed source libraries.",
    instructions:
      "Describe visible scene content neutrally. Prefer factual labels about setting, activity, and shot type.",
    protectedTags: ["unclassified"],
    tagBias: {}
  },
  documentary: {
    id: "documentary",
    label: "Documentary",
    description: "Interviews, B-roll, establishing shots, and real-world context.",
    instructions:
      "Focus on documentary structure: interviews, voice-over contexts, B-roll, landscapes, crowd scenes, and factual actions. Avoid sensational language.",
    protectedTags: ["interview_dialogue", "wide_establishing_shot", "b_roll_detail", "landscape_nature"],
    tagBias: {
      interview_dialogue: 1.4,
      presentation_lecture: 1.2,
      landscape_nature: 1.15,
      b_roll_detail: 1.1
    }
  },
  tutorial: {
    id: "tutorial",
    label: "Tutorial",
    description: "Demos, screen work, hands-on tasks, and instructional pacing.",
    instructions:
      "Prioritize instructional content: tutorials, demos, product close-ups, indoor workspace, and step-by-step actions.",
    protectedTags: ["tutorial_demo", "product_closeup", "indoor_workspace"],
    tagBias: {
      tutorial_demo: 1.5,
      product_closeup: 1.3,
      crafting_making: 1.15,
      close_up_face: 1.1
    }
  },
  vlog: {
    id: "vlog",
    label: "Vlog / Travel",
    description: "Personal narrative, travel, urban exploration, and lifestyle.",
    instructions:
      "Tag travel, walking, urban environments, celebrations, food prep, and conversational moments suitable for vlog-style edits.",
    protectedTags: ["walking_moving", "cityscape_urban", "travel_transport", "close_up_face"],
    tagBias: {
      walking_moving: 1.25,
      cityscape_urban: 1.2,
      travel_transport: 1.2,
      celebration_ceremony: 1.1,
      cooking_food_prep: 1.05
    }
  },
  event: {
    id: "event",
    label: "Event / Performance",
    description: "Stages, crowds, ceremonies, and live performance.",
    instructions:
      "Emphasize performances, crowds, ceremonies, stage shots, and high-energy group activities.",
    protectedTags: ["performance_stage", "crowd_event", "celebration_ceremony"],
    tagBias: {
      performance_stage: 1.4,
      crowd_event: 1.3,
      celebration_ceremony: 1.25,
      running_sports_action: 1.1
    }
  }
};

const DEFAULT_PROTECTED_TAGS = ["unclassified"];

function listCaptionProfiles() {
  return Object.values(CAPTION_PROFILES).map((p) => ({
    id: p.id,
    label: p.label,
    description: p.description,
    protectedTags: p.protectedTags || []
  }));
}

function getCaptionProfile(id) {
  return CAPTION_PROFILES[id] || CAPTION_PROFILES.general;
}

/**
 * Build runtime caption/tagger context for a project analysis pass.
 */
function resolveCaptionContext(project, options = {}) {
  const tagset = project?.tagset || {};
  const captioner = { ...(project?.captioner || {}), ...(options.captioner || {}) };
  const profile = getCaptionProfile(captioner.profile || tagset.profile || "general");
  const disabled = tagset.disabled || {};
  const protectedTags = [
    ...new Set([
      ...DEFAULT_PROTECTED_TAGS,
      ...(tagset.protected || []),
      ...(profile.protectedTags || []),
      ...(captioner.protectedTags || [])
    ])
  ];

  const activeTags = (tagset.tags || [])
    .filter((entry) => {
      const tag = typeof entry === "string" ? entry : entry.tag;
      return tag && !disabled[tag];
    })
    .map((entry) => (typeof entry === "string" ? entry : entry.tag));

  const canonicalBase = activeTags.length
    ? [...new Set([...protectedTags, ...activeTags, "unclassified"])]
    : [...CANONICAL_SCENE_TAGS];

  const customInstructions = String(
    captioner.customInstructions || tagset.customInstructions || ""
  ).trim();

  const instructionParts = [profile.instructions];
  if (customInstructions) instructionParts.push(customInstructions);
  if (activeTags.length) {
    instructionParts.push(
      `Prefer these project tags when they match: ${activeTags.join(", ")}.`
    );
  }
  if (protectedTags.length) {
    instructionParts.push(
      `Protected tags (always consider): ${protectedTags.join(", ")}.`
    );
  }

  return {
    profileId: profile.id,
    profileLabel: profile.label,
    instructions: instructionParts.join(" "),
    activeTags,
    protectedTags,
    canonicalTags: canonicalBase,
    tagBias: { ...(profile.tagBias || {}), ...(captioner.tagBias || {}) },
    selectionWeight: clamp01(captioner.selectionWeight ?? 0.35)
  };
}

function applyTagBias(tags, context = {}) {
  if (!Array.isArray(tags) || !tags.length) return tags;
  const bias = context.tagBias || {};
  const protectedSet = new Set(context.protectedTags || []);
  const scored = tags.map((tag, idx) => ({
    tag,
    idx,
    score: (bias[tag] || 1) + (protectedSet.has(tag) ? 0.5 : 0)
  }));
  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return scored.map((s) => s.tag);
}

function clamp01(v) {
  return Math.max(0, Math.min(1, Number(v) || 0));
}

module.exports = {
  CAPTION_PROFILES,
  DEFAULT_PROTECTED_TAGS,
  applyTagBias,
  getCaptionProfile,
  listCaptionProfiles,
  resolveCaptionContext
};