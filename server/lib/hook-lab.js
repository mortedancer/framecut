const { clamp, createId, round } = require("./utils");
const { buildDraft, PRESETS } = require("./builder");

const HOOK_STYLES = [
  {
    id: "impact_snap",
    label: "Impact Snap",
    description: "Hard beat-hit opener with flash accent and peak-energy source.",
    preset: "impactCut",
    fxStyle: "impact",
    cutMode: "pulse",
    loopChance: 0.08,
    speedPulse: 0.55
  },
  {
    id: "loop_stutter",
    label: "Loop Stutter",
    description: "Micro-loop hook that repeats a salient moment on the downbeat.",
    preset: "loopHook",
    fxStyle: "loop",
    cutMode: "pulse",
    loopChance: 0.72,
    speedPulse: 0.42
  },
  {
    id: "salience_peak",
    label: "Salience Peak",
    description: "Opens on the highest semantic salience moment in the library.",
    preset: "highlight",
    fxStyle: "impact",
    cutMode: "beat",
    matchStrategy: "story",
    loopChance: 0.12
  },
  {
    id: "beat_drop",
    label: "Beat Drop",
    description: "Syncs the first cut to the strongest early downbeat hit.",
    preset: "beatSync",
    fxStyle: "impact",
    cutMode: "beat",
    loopChance: 0.18,
    speedPulse: 0.48
  },
  {
    id: "motion_rush",
    label: "Motion Rush",
    description: "High-motion clip with rhythmic acceleration into the body.",
    preset: "motionMatch",
    fxStyle: "impact",
    cutMode: "pulse",
    matchStrategy: "motion",
    loopChance: 0.14
  },
  {
    id: "cinematic_tease",
    label: "Cinematic Tease",
    description: "Slower anticipation build with a soft handoff into the draft.",
    preset: "cinematicFlow",
    fxStyle: "flow",
    cutMode: "phrase",
    matchStrategy: "story",
    loopChance: 0.02
  },
  {
    id: "genre_flash",
    label: "Genre Flash",
    description: "Prioritizes preferred genre tags for an immediate thematic hook.",
    preset: "themeDriven",
    fxStyle: "impact",
    cutMode: "pulse",
    loopChance: 0.16
  },
  {
    id: "glitch_pop",
    label: "Glitch Pop",
    description: "Glitch-accent stutter for high-retention short-form energy.",
    preset: "rapid",
    fxStyle: "glitch",
    cutMode: "pulse",
    loopChance: 0.28,
    speedPulse: 0.36
  }
];

function segmentSalience(segment) {
  const semantic = segment.semantic || {};
  const base = clamp(segment.score ?? 0.35, 0, 1) * 0.35
    + clamp(segment.energy ?? 0.4, 0, 1) * 0.25
    + clamp(segment.motion ?? 0.3, 0, 1) * 0.2
    + clamp(semantic.salience ?? 0, 0, 1) * 0.2;
  const captionBoost = segment.caption ? 0.06 : 0;
  return clamp(base + captionBoost, 0, 1);
}

function flattenVideoSegments(project) {
  const out = [];
  for (const asset of project.assets || []) {
    if (asset.type !== "video") continue;
    const segments = Array.isArray(asset.segments) && asset.segments.length
      ? asset.segments
      : [{
          id: `${asset.id}_whole`,
          assetId: asset.id,
          assetName: asset.name,
          start: 0,
          end: asset.duration,
          duration: asset.duration,
          score: 0.35,
          energy: 0.42,
          motion: 0.3,
          role: "texture",
          tags: []
        }];
    for (const segment of segments) {
      out.push({ ...segment, asset, salience: segmentSalience(segment) });
    }
  }
  return out.sort((a, b) => b.salience - a.salience);
}

function scoreHookTimeline(timeline, project, style, hookDuration) {
  const clips = timeline.tracks?.find((track) => track.type === "video")?.clips || [];
  const beats = timeline.beats || project.analysis?.beats || [];
  if (!clips.length) return { score: 0, breakdown: {} };

  const duration = Math.min(hookDuration, timeline.duration || hookDuration);
  const first = clips[0];
  const lastHookClip = clips.filter((clip) => clip.end <= duration + 0.02).at(-1) || clips[0];

  const beatAlign = beats.length
    ? clamp(1 - Math.min(...beats.slice(0, 12).map((beat) => Math.abs(beat.time - (lastHookClip?.end || 0)))), 0, 1)
    : 0.45;

  const salience = clamp(first?.semantic?.salience ?? first?.score ?? 0.4, 0, 1);
  const motion = clamp(first?.motion ?? 0.3, 0, 1);
  const energy = clamp(first?.energy ?? 0.4, 0, 1);
  const rhythm = first?.rhythmLocked ? 0.82 : 0.48;
  const impact = (first?.effect && first.effect !== "none") || first?.transition === "impact-flash" ? 0.88 : 0.42;
  const loopFeel = clips.length >= 2 && clips.some((clip) => (clip.tags || []).includes("loop-accent")) ? 0.9 : 0.35;

  const styleWeights = {
    impact_snap: { beat: 0.28, salience: 0.18, motion: 0.14, energy: 0.2, rhythm: 0.12, impact: 0.08 },
    loop_stutter: { loop: 0.34, beat: 0.2, salience: 0.16, motion: 0.12, energy: 0.1, rhythm: 0.08 },
    salience_peak: { salience: 0.42, energy: 0.18, motion: 0.14, beat: 0.12, rhythm: 0.08, impact: 0.06 },
    beat_drop: { beat: 0.38, rhythm: 0.22, energy: 0.16, impact: 0.12, motion: 0.08, salience: 0.04 },
    motion_rush: { motion: 0.36, energy: 0.24, beat: 0.14, rhythm: 0.12, salience: 0.08, impact: 0.06 },
    cinematic_tease: { salience: 0.28, energy: 0.22, motion: 0.18, beat: 0.14, rhythm: 0.1, impact: 0.08 },
    genre_flash: { salience: 0.24, energy: 0.22, beat: 0.18, motion: 0.14, rhythm: 0.12, impact: 0.1 },
    glitch_pop: { impact: 0.26, loop: 0.22, beat: 0.18, motion: 0.14, energy: 0.12, rhythm: 0.08 }
  };

  const weights = styleWeights[style.id] || styleWeights.impact_snap;
  const factors = {
    beat: round(beatAlign, 3),
    salience: round(salience, 3),
    motion: round(motion, 3),
    energy: round(energy, 3),
    rhythm: round(rhythm, 3),
    impact: round(impact, 3),
    loop: round(loopFeel, 3)
  };

  let score = 0;
  for (const [key, weight] of Object.entries(weights)) {
    score += (factors[key] || 0) * weight;
  }

  return { score: round(clamp(score, 0, 1), 3), breakdown: factors };
}

function buildHookTimeline(project, style, userOptions = {}) {
  const hookDuration = clamp(Number(userOptions.hookDuration) || 2.4, 0.5, 3.5);
  const seed = Number(userOptions.seed || Date.now());
  const preset = PRESETS[style.preset] ? style.preset : "impactCut";

  const timeline = buildDraft(project, {
    ...userOptions,
    preset,
    seed,
    targetDuration: hookDuration,
    minClip: Math.min(0.45, hookDuration / 3),
    maxClip: Math.min(1.8, hookDuration),
    fxStyle: style.fxStyle || userOptions.fxStyle,
    cutMode: style.cutMode || userOptions.cutMode,
    matchStrategy: style.matchStrategy || userOptions.matchStrategy,
    loopChance: style.loopChance ?? userOptions.loopChance,
    speedPulse: style.speedPulse ?? userOptions.speedPulse,
    intensity: clamp((userOptions.intensity ?? 0.65) + 0.12, 0, 1),
    randomness: clamp((userOptions.randomness ?? 0.35) * 0.85, 0, 1)
  });

  const videoTrack = timeline.tracks?.find((track) => track.type === "video");
  if (videoTrack?.clips?.length) {
    let cursor = 0;
    const trimmed = [];
    for (const clip of videoTrack.clips) {
      if (cursor >= hookDuration - 0.02) break;
      const end = Math.min(hookDuration, clip.end, cursor + (clip.end - clip.start));
      if (end - cursor < 0.08) continue;
      trimmed.push({
        ...clip,
        id: createId("hook"),
        start: round(cursor),
        end: round(end),
        phrase: "intro",
        reason: `${style.label} hook · ${clip.reason || "beat-led opener"}`
      });
      cursor = end;
    }
    videoTrack.clips = trimmed;
    timeline.duration = round(cursor);
    const captionTrack = timeline.tracks?.find((track) => track.type === "caption");
    if (captionTrack) {
      captionTrack.clips = (captionTrack.clips || []).filter((cap) => cap.end > 0 && cap.start < timeline.duration)
        .map((cap) => ({
          ...cap,
          start: Math.max(0, cap.start),
          end: Math.min(timeline.duration, cap.end)
        }));
    }
    const musicTrack = timeline.tracks?.find((track) => track.type === "audio");
    if (musicTrack?.clips?.[0]) {
      musicTrack.clips[0].end = timeline.duration;
      musicTrack.clips[0].sourceEnd = timeline.duration;
    }
  }

  timeline.hook = {
    styleId: style.id,
    duration: timeline.duration,
    targetDuration: hookDuration
  };

  return timeline;
}

function generateHooks(project, userOptions = {}) {
  const hookDuration = clamp(Number(userOptions.hookDuration) || 2.4, 0.5, 3.5);
  const maxCount = clamp(Math.floor(Number(userOptions.count) || 8), 4, 12);
  const styles = HOOK_STYLES.slice(0, maxCount);
  const baseSeed = Number(userOptions.seed || Date.now());
  const topSegments = flattenVideoSegments(project).slice(0, 6);

  const hooks = styles.map((style, index) => {
    const seed = baseSeed + index * 3571;
    const timeline = buildHookTimeline(project, style, { ...userOptions, seed, hookDuration });
    const scored = scoreHookTimeline(timeline, project, style, hookDuration);
    const clips = timeline.tracks?.find((track) => track.type === "video")?.clips || [];

    return {
      id: `hook_${style.id}_${String(seed).slice(-6)}`,
      styleId: style.id,
      label: style.label,
      description: style.description,
      seed,
      duration: timeline.duration,
      clipCount: clips.length,
      score: scored.score,
      breakdown: scored.breakdown,
      preview: {
        duration: timeline.duration,
        clips: clips.map((clip) => ({
          id: clip.id,
          assetId: clip.assetId,
          assetName: clip.assetName,
          start: clip.start,
          end: clip.end,
          effect: clip.effect,
          transition: clip.transition,
          tags: clip.tags,
          reason: clip.reason
        })),
        firstAssetName: clips[0]?.assetName || null,
        leadTag: clips[0]?.tags?.[0] || clips[0]?.semantic?.tags?.[0] || null
      },
      timeline,
      topSource: topSegments[0]?.assetName || null,
      rank: 0,
      recommended: false
    };
  });

  hooks.sort((a, b) => b.score - a.score);
  hooks.forEach((hook, index) => {
    hook.rank = index + 1;
    hook.recommended = index === 0;
  });

  return {
    hooks,
    recommendedId: hooks[0]?.id || null,
    hookDuration,
    generatedAt: new Date().toISOString(),
    styles: HOOK_STYLES.map((style) => ({ id: style.id, label: style.label, description: style.description }))
  };
}

function applyHookToTimeline(timeline, hookTimeline, options = {}) {
  if (!timeline || !hookTimeline) throw Object.assign(new Error("Timeline and hook are required."), { statusCode: 400 });

  const hookTrack = hookTimeline.tracks?.find((track) => track.type === "video");
  const hookClips = hookTrack?.clips || [];
  if (!hookClips.length) throw Object.assign(new Error("Hook has no video clips."), { statusCode: 400 });

  const hookDuration = hookTimeline.duration || hookClips.at(-1)?.end || 0;
  const mode = options.mode === "prepend" ? "prepend" : "replace";
  const out = structuredCloneSafe(timeline);
  const videoTrack = out.tracks?.find((track) => track.type === "video");
  const captionTrack = out.tracks?.find((track) => track.type === "caption");
  if (!videoTrack) throw Object.assign(new Error("Timeline has no video track."), { statusCode: 400 });

  if (mode === "prepend") {
    const bumped = (videoTrack.clips || []).map((clip) => ({
      ...clip,
      id: createId("clip"),
      start: round(clip.start + hookDuration),
      end: round(clip.end + hookDuration)
    }));
    videoTrack.clips = [
      ...hookClips.map((clip) => ({ ...clip, id: createId("clip") })),
      ...bumped
    ];
  } else {
    const shifted = (videoTrack.clips || [])
      .filter((clip) => clip.start >= hookDuration - 0.02)
      .map((clip) => ({
        ...clip,
        id: createId("clip"),
        start: round(clip.start - hookDuration),
        end: round(clip.end - hookDuration)
      }));
    videoTrack.clips = [
      ...hookClips.map((clip) => ({ ...clip, id: createId("clip") })),
      ...shifted
    ];
  }

  if (captionTrack) {
    const hookCaptions = hookTimeline.tracks?.find((track) => track.type === "caption")?.clips || [];
    const bodyCaptions = (captionTrack.clips || []).filter((cap) => cap.start >= hookDuration - 0.02)
      .map((cap) => ({
        ...cap,
        id: createId("cap"),
        start: round(cap.start - hookDuration),
        end: round(cap.end - hookDuration)
      }));
    captionTrack.clips = [
      ...hookCaptions.map((cap) => ({ ...cap, id: createId("cap") })),
      ...bodyCaptions
    ];
  }

  const lastEnd = videoTrack.clips.length ? videoTrack.clips.at(-1).end : hookDuration;
  out.duration = round(lastEnd);
  const musicTrack = out.tracks?.find((track) => track.type === "audio");
  if (musicTrack?.clips?.[0]) {
    musicTrack.clips[0].end = out.duration;
    musicTrack.clips[0].sourceEnd = Math.min(musicTrack.clips[0].sourceEnd || out.duration, out.duration);
  }

  out.hookApplied = {
    at: new Date().toISOString(),
    styleId: hookTimeline.hook?.styleId || null,
    duration: hookDuration,
    mode
  };

  return out;
}

function structuredCloneSafe(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

module.exports = {
  HOOK_STYLES,
  generateHooks,
  applyHookToTimeline,
  scoreHookTimeline,
  buildHookTimeline
};