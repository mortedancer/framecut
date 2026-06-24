const { clamp, round } = require("./utils");

const ROLE_FLOW = {
  story: { story: 0.92, breath: 0.78, texture: 0.7, motion: 0.58, peak: 0.42 },
  breath: { story: 0.82, texture: 0.88, breath: 0.74, motion: 0.48, peak: 0.28 },
  texture: { texture: 0.86, story: 0.72, breath: 0.76, motion: 0.62, peak: 0.44 },
  motion: { motion: 0.9, peak: 0.82, story: 0.52, texture: 0.56, breath: 0.38 },
  peak: { peak: 0.88, motion: 0.8, story: 0.4, texture: 0.36, breath: 0.22 }
};

const PHRASE_MOTIF_TAGS = ["face", "close-up", "close_up", "anticipation", "turn", "hook", "eyes"];

function hueOf(color) {
  const match = /hsl\(([-0-9.]+)/.exec(String(color || ""));
  return match ? Number(match[1]) || 0 : 0;
}

function hueDistance(a, b) {
  const delta = Math.abs(hueOf(a) - hueOf(b));
  return Math.min(delta, 360 - delta);
}

function tagOverlap(a = [], b = []) {
  const left = new Set(a.map((t) => String(t).toLowerCase()));
  if (!left.size) return 0;
  let hits = 0;
  for (const tag of b) {
    if (left.has(String(tag).toLowerCase())) hits += 1;
  }
  return hits / Math.max(1, Math.min(left.size, b.length || left.size));
}

function motifStrength(tags = []) {
  const normalized = tags.map((t) => String(t).toLowerCase());
  return normalized.some((tag) => PHRASE_MOTIF_TAGS.some((motif) => tag.includes(motif))) ? 1 : 0;
}

function energyAtTime(time, totalDuration) {
  const t = clamp(time / Math.max(1, totalDuration), 0, 1);
  if (t < 0.18) return 0.32 + t * 1.4;
  if (t < 0.62) return 0.48 + (t - 0.18) * 0.68;
  if (t < 0.84) return 0.82;
  return 0.62 - (t - 0.84) * 1.05;
}

function scoreTransitionPair(prev, next, context = {}) {
  if (!prev || !next) return { score: 0.5, factors: {} };

  const duration = Math.max(0.01, context.duration || next.end || 1);
  const prevEnergy = clamp(prev.energy ?? 0.4, 0, 1);
  const nextEnergy = clamp(next.energy ?? 0.4, 0, 1);
  const energyDelta = nextEnergy - prevEnergy;
  const targetEnergy = energyAtTime(next.start || 0, duration);
  const arcIntent = clamp(1 - Math.abs(nextEnergy - targetEnergy), 0, 1);

  const motionPrev = clamp(prev.motion ?? 0.3, 0, 1);
  const motionNext = clamp(next.motion ?? 0.3, 0, 1);
  const motionDelta = Math.abs(motionPrev - motionNext);
  const motionFlow = context.preset === "rapid" || context.preset === "impactCut"
    ? clamp(0.45 + motionDelta * 0.55, 0, 1)
    : clamp(1 - motionDelta * 0.72, 0, 1);

  const colorScore = 1 - Math.min(1, hueDistance(prev.color, next.color) / 140);
  const roleScore = ROLE_FLOW[prev.role || "texture"]?.[next.role || "texture"] ?? 0.52;

  const semanticContrast = energyDelta > 0.18 && next.phrase === "peak" ? 0.88
    : energyDelta < -0.12 && next.phrase === "release" ? 0.84
      : Math.abs(energyDelta) < 0.08 ? 0.72
        : 0.56;

  const tagRhyme = tagOverlap(prev.tags, next.tags);
  const semantic = tagRhyme * 0.55 + tagOverlap(prev.semantic?.tags, next.semantic?.tags) * 0.45;

  const beatHandoff = prev.rhythmLocked && next.rhythmLocked && Math.abs((prev.beatSpan || 0) - (next.beatSpan || 0)) <= 2
    ? 0.86
    : prev.rhythmLocked || next.rhythmLocked ? 0.62 : 0.48;

  const score = clamp(
    motionFlow * 0.2
    + colorScore * 0.16
    + roleScore * 0.14
    + arcIntent * 0.18
    + semanticContrast * 0.12
    + semantic * 0.1
    + beatHandoff * 0.1,
    0,
    1
  );

  return {
    score: round(score, 3),
    factors: {
      motion: round(motionFlow, 3),
      color: round(colorScore, 3),
      role: round(roleScore, 3),
      arc: round(arcIntent, 3),
      contrast: round(semanticContrast, 3),
      semantic: round(semantic, 3),
      beat: round(beatHandoff, 3)
    }
  };
}

function scorePhraseArc(clips, beats, duration) {
  if (!clips.length || !beats.length) return { score: 0.5, phraseHits: 0, motifRepeats: 0 };

  const phraseStarts = beats.filter((beat) => beat.isPhrase).map((beat) => beat.time);
  if (!phraseStarts.length) return { score: 0.55, phraseHits: 0, motifRepeats: 0 };

  let phraseHits = 0;
  let motifRepeats = 0;
  const motifAtPhrase = [];

  for (const phraseTime of phraseStarts) {
    const clip = clips.find((item) => item.start <= phraseTime + 0.04 && item.end > phraseTime - 0.04)
      || clips.find((item) => item.start >= phraseTime && item.start <= phraseTime + 0.8);
    if (!clip) continue;
    phraseHits += 1;
    const motif = motifStrength(clip.tags);
    if (motif) {
      const repeated = motifAtPhrase.some((entry) => tagOverlap(entry, clip.tags) > 0.35);
      if (repeated) motifRepeats += 1;
      motifAtPhrase.push(clip.tags || []);
    }
    if ((clip.musicStrength || 0) > 0.55 || clip.phrase === "peak") phraseHits += 0.25;
  }

  const coverage = phraseHits / Math.max(1, phraseStarts.length);
  const motifBonus = motifRepeats > 0 ? clamp(0.55 + motifRepeats * 0.12, 0, 1) : 0.42;
  return {
    score: round(clamp(coverage * 0.62 + motifBonus * 0.38, 0, 1), 3),
    phraseHits: Math.round(phraseHits),
    motifRepeats
  };
}

function scoreNoveltyBudget(clips, duration) {
  if (!clips.length) return { score: 0.5, overspend: 0 };

  let overspend = 0;
  let checks = 0;
  for (const clip of clips) {
    const localEnergy = energyAtTime(clip.start || 0, duration);
    const isHot = (clip.effect && clip.effect !== "none")
      || (clip.transition && !["cut", "soft-cut", "breath-cut"].includes(clip.transition))
      || Math.abs((clip.speed || 1) - 1) > 0.05;
    if (!isHot) continue;
    checks += 1;
    if (localEnergy < 0.45 && (clip.effect === "impact" || clip.transition === "impact-flash")) overspend += 1;
    if (localEnergy < 0.38 && clip.effect === "stutter") overspend += 0.8;
  }

  const density = checks / clips.length;
  const score = clamp(1 - overspend / Math.max(1, checks) * 0.65 - Math.max(0, density - 0.42) * 0.4, 0, 1);
  return { score: round(score, 3), overspend: round(overspend, 2), fxDensity: round(density, 3) };
}

function scoreTimelineFlow(timeline, options = {}) {
  const videoTrack = timeline.tracks?.find((track) => track.type === "video");
  const clips = videoTrack?.clips || [];
  const beats = timeline.beats || [];
  const duration = timeline.duration || clips.at(-1)?.end || 0;
  const preset = options.preset || timeline.options?.preset;

  if (clips.length < 2) {
    return {
      flowScore: 0.5,
      transitionScore: 0.5,
      phraseScore: 0.5,
      noveltyScore: 0.5,
      transitions: [],
      highlights: [],
      warnings: clips.length ? ["Add more clips to evaluate transition flow."] : ["No video clips to score."]
    };
  }

  const transitions = [];
  for (let i = 1; i < clips.length; i += 1) {
    const result = scoreTransitionPair(clips[i - 1], clips[i], { duration, preset });
    transitions.push({
      index: i,
      from: clips[i - 1].id,
      to: clips[i].id,
      at: round(clips[i].start || 0, 3),
      score: result.score,
      factors: result.factors
    });
  }

  const transitionScore = transitions.reduce((sum, item) => sum + item.score, 0) / transitions.length;
  const phrase = scorePhraseArc(clips, beats, duration);
  const novelty = scoreNoveltyBudget(clips, duration);

  const weak = transitions.filter((item) => item.score < 0.48).slice(0, 4);
  const strong = [...transitions].sort((a, b) => b.score - a.score).slice(0, 3);
  const warnings = [];
  const highlights = [];

  if (transitionScore < 0.52) warnings.push("Several joins feel visually abrupt — consider softer transitions in low-energy sections.");
  if (phrase.score < 0.45) warnings.push("Phrase starts lack strong visual anchors — motif repeats could help structure.");
  if (novelty.overspend > 1.2) warnings.push("FX budget is overspent before the peak — hooks may feel noisy.");
  if (!warnings.length) highlights.push("Transitions stay coherent across the arc.");
  if (phrase.motifRepeats > 0) highlights.push(`Visual motif repeats at ${phrase.motifRepeats} phrase boundary(s).`);
  for (const item of strong) {
    highlights.push(`Strong join at ${item.at}s (${Math.round(item.score * 100)}% flow).`);
  }
  for (const item of weak) {
    warnings.push(`Weak join at ${item.at}s (${Math.round(item.score * 100)}% flow).`);
  }

  const flowScore = clamp(
    transitionScore * 0.56 + phrase.score * 0.24 + novelty.score * 0.2,
    0,
    1
  );

  return {
    flowScore: round(flowScore, 3),
    transitionScore: round(transitionScore, 3),
    phraseScore: phrase.score,
    noveltyScore: novelty.score,
    transitions,
    phrase,
    novelty,
    highlights: highlights.slice(0, 5),
    warnings: warnings.slice(0, 5),
    weakTransitions: weak,
    strongTransitions: strong
  };
}

function enrichQualityWithFlow(quality, flow) {
  return {
    ...quality,
    flowScore: flow.flowScore,
    transitionScore: flow.transitionScore,
    phraseScore: flow.phraseScore,
    noveltyScore: flow.noveltyScore,
    flowHighlights: flow.highlights,
    flowWarnings: flow.warnings
  };
}

function labelVariant(flow, index) {
  const pct = Math.round((flow.flowScore || 0) * 100);
  if (flow.phraseScore > 0.72 && flow.transitionScore > 0.68) return { id: `arc-${index}`, label: `Arc Master · ${pct}%`, tone: "arc" };
  if (flow.transitionScore > 0.74) return { id: `flow-${index}`, label: `Silky Flow · ${pct}%`, tone: "flow" };
  if (flow.phraseScore > 0.7) return { id: `phrase-${index}`, label: `Phrase Tight · ${pct}%`, tone: "phrase" };
  if (flow.noveltyScore > 0.72) return { id: `novel-${index}`, label: `Novelty Clean · ${pct}%`, tone: "novel" };
  return { id: `mix-${index}`, label: `Variant ${index + 1} · ${pct}%`, tone: "mix" };
}

function buildDraftVariants(project, buildDraft, userOptions = {}) {
  const count = clamp(Math.floor(Number(userOptions.variantCount) || 5), 2, 8);
  const baseSeed = Number(userOptions.seed || Date.now());
  const variants = [];

  for (let i = 0; i < count; i += 1) {
    const seed = baseSeed + i * 7919;
    const timeline = buildDraft(project, { ...userOptions, seed });
    const flow = scoreTimelineFlow(timeline, { preset: timeline.options?.preset });
    timeline.quality = enrichQualityWithFlow(timeline.quality || {}, flow);
    timeline.flow = flow;
    const meta = labelVariant(flow, i);
    variants.push({
      id: createVariantId(seed),
      seed,
      rank: 0,
      ...meta,
      flow,
      timeline,
      summary: summarizeVariant(flow, timeline)
    });
  }

  variants.sort((a, b) => b.flow.flowScore - a.flow.flowScore);
  variants.forEach((variant, index) => {
    variant.rank = index + 1;
    variant.recommended = index === 0;
  });

  return {
    variants,
    recommendedId: variants[0]?.id || null,
    generatedAt: new Date().toISOString(),
    count: variants.length
  };
}

function createVariantId(seed) {
  return `var_${String(seed).slice(-8)}`;
}

function summarizeVariant(flow, timeline) {
  const clips = timeline.tracks?.find((track) => track.type === "video")?.clips?.length || 0;
  return [
    `${clips} clips`,
    `${Math.round((flow.transitionScore || 0) * 100)}% transitions`,
    `${Math.round((flow.phraseScore || 0) * 100)}% phrases`,
    `${Math.round((flow.noveltyScore || 0) * 100)}% novelty`
  ].join(" · ");
}

module.exports = {
  scoreTransitionPair,
  scoreTimelineFlow,
  enrichQualityWithFlow,
  buildDraftVariants,
  labelVariant
};