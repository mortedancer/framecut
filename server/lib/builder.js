const { clamp, createId, round } = require("./utils");
const { scoreTimelineFlow, enrichQualityWithFlow } = require("./flow-score");

const PRESETS = {
  balanced: {
    label: "Balanced",
    description: "Even pacing with moderate rhythm lock and varied source roles.",
    minClip: 1.2,
    maxClip: 5.8,
    captionWeight: 0.38,
    matchStrategy: "balanced",
    cutMode: "beat",
    randomness: 0.35,
    fxStyle: "flow",
    fxAmount: 0.32,
    loopChance: 0.08,
    speedPulse: 0.14,
    variety: 0.7,
    spanBias: { 1: 0.1, 2: 0.65, 3: 0.72, 4: 0.95, 6: 0.58, 8: 0.34, 12: 0.08, 16: 0.05 }
  },
  rapid: {
    label: "Rapid",
    description: "Short cuts, strong beat response, and high source variety.",
    minClip: 0.55,
    maxClip: 2.9,
    captionWeight: 0.22,
    matchStrategy: "rhythm",
    cutMode: "pulse",
    randomness: 0.48,
    fxStyle: "impact",
    fxAmount: 0.64,
    loopChance: 0.22,
    speedPulse: 0.38,
    variety: 0.9,
    spanBias: { 1: 0.75, 2: 0.98, 3: 0.52, 4: 0.3, 6: 0.1, 8: 0.04, 12: 0.02, 16: 0.01 }
  },
  narrative: {
    label: "Narrative",
    description: "Longer cuts, caption anchors, and lower jumpiness.",
    minClip: 2.2,
    maxClip: 9.5,
    captionWeight: 0.86,
    matchStrategy: "story",
    cutMode: "phrase",
    randomness: 0.18,
    fxStyle: "flow",
    fxAmount: 0.22,
    loopChance: 0.03,
    speedPulse: 0.08,
    variety: 0.52,
    spanBias: { 1: 0.02, 2: 0.12, 3: 0.22, 4: 0.62, 6: 0.8, 8: 0.98, 12: 0.56, 16: 0.32 }
  },
  highlight: {
    label: "Highlight",
    description: "Punchier peaks with caption and motion preference.",
    minClip: 0.85,
    maxClip: 4.2,
    captionWeight: 0.58,
    matchStrategy: "motion",
    cutMode: "beat",
    randomness: 0.4,
    fxStyle: "impact",
    fxAmount: 0.56,
    loopChance: 0.16,
    speedPulse: 0.3,
    variety: 0.82,
    spanBias: { 1: 0.24, 2: 0.82, 3: 0.92, 4: 0.72, 6: 0.36, 8: 0.22, 12: 0.05, 16: 0.03 }
  },
  impactCut: {
    label: "Impact Cut",
    description: "Sharper beat hits with flash accents, speed pulses, and high-energy source picks.",
    minClip: 0.55,
    maxClip: 3.6,
    captionWeight: 0.3,
    matchStrategy: "rhythm",
    cutMode: "pulse",
    randomness: 0.32,
    fxStyle: "impact",
    fxAmount: 0.86,
    loopChance: 0.24,
    speedPulse: 0.52,
    variety: 0.86,
    spanBias: { 1: 0.56, 2: 1, 3: 0.66, 4: 0.44, 6: 0.18, 8: 0.08, 12: 0.03, 16: 0.02 }
  },
  loopHook: {
    label: "Loop Hook",
    description: "Adds micro-loop motifs around strong beats so the edit feels more hooky and memorable.",
    minClip: 0.5,
    maxClip: 3.2,
    captionWeight: 0.22,
    matchStrategy: "rhythm",
    cutMode: "pulse",
    randomness: 0.28,
    fxStyle: "loop",
    fxAmount: 0.72,
    loopChance: 0.42,
    speedPulse: 0.36,
    variety: 0.78,
    spanBias: { 1: 0.64, 2: 0.96, 3: 0.58, 4: 0.36, 6: 0.16, 8: 0.06, 12: 0.03, 16: 0.02 }
  },
  cinematicFlow: {
    label: "Cinematic Flow",
    description: "Smoother phrase-aware pacing with restrained fades and lower visual jumpiness.",
    minClip: 1.8,
    maxClip: 7.4,
    captionWeight: 0.48,
    matchStrategy: "color",
    cutMode: "phrase",
    randomness: 0.16,
    fxStyle: "flow",
    fxAmount: 0.42,
    loopChance: 0.04,
    speedPulse: 0.1,
    variety: 0.54,
    spanBias: { 1: 0.03, 2: 0.12, 3: 0.24, 4: 0.62, 6: 0.92, 8: 1, 12: 0.56, 16: 0.3 }
  },
  beatSync: {
    label: "Beat Sync",
    description: "Cuts land aggressively on downbeats and phrase starts.",
    minClip: 0.5,
    maxClip: 3.4,
    captionWeight: 0.2,
    matchStrategy: "rhythm",
    cutMode: "beat",
    randomness: 0.22,
    fxStyle: "impact",
    fxAmount: 0.7,
    loopChance: 0.2,
    speedPulse: 0.38,
    variety: 0.76,
    spanBias: { 1: 0.36, 2: 0.9, 3: 0.48, 4: 1, 6: 0.28, 8: 0.38, 12: 0.12, 16: 0.08 }
  },
  motionMatch: {
    label: "Motion Match",
    description: "Prioritizes active clips and motion-compatible transitions.",
    minClip: 0.75,
    maxClip: 4.8,
    captionWeight: 0.28,
    matchStrategy: "motion",
    cutMode: "pulse",
    randomness: 0.32,
    fxStyle: "impact",
    fxAmount: 0.52,
    loopChance: 0.12,
    speedPulse: 0.28,
    variety: 0.86,
    spanBias: { 1: 0.22, 2: 0.72, 3: 0.86, 4: 0.62, 6: 0.3, 8: 0.16, 12: 0.05, 16: 0.03 }
  },
  colorFlow: {
    label: "Color Flow",
    description: "Groups clips by visual role color for smoother runs.",
    minClip: 1.4,
    maxClip: 6.4,
    captionWeight: 0.32,
    matchStrategy: "color",
    cutMode: "phrase",
    randomness: 0.2,
    fxStyle: "flow",
    fxAmount: 0.36,
    loopChance: 0.05,
    speedPulse: 0.12,
    variety: 0.46,
    spanBias: { 1: 0.04, 2: 0.26, 3: 0.44, 4: 0.78, 6: 0.96, 8: 0.68, 12: 0.24, 16: 0.16 }
  },
  shuffle: {
    label: "Shuffle",
    description: "Looser randomization while keeping clip lengths usable.",
    minClip: 0.8,
    maxClip: 5.2,
    captionWeight: 0.24,
    matchStrategy: "random",
    cutMode: "free",
    randomness: 0.86,
    fxStyle: "glitch",
    fxAmount: 0.48,
    loopChance: 0.18,
    speedPulse: 0.24,
    variety: 0.95,
    spanBias: { 1: 0.18, 2: 0.46, 3: 0.52, 4: 0.5, 6: 0.42, 8: 0.24, 12: 0.12, 16: 0.08 }
  },
  themeDriven: {
    label: "Theme Driven",
    description: "Rhythm-driven cuts with strong bias toward semantic content tags (use with preferredGenres for theme-based automation).",
    minClip: 0.6,
    maxClip: 4.2,
    captionWeight: 0.22,
    matchStrategy: "rhythm",
    cutMode: "pulse",
    randomness: 0.38,
    fxStyle: "impact",
    fxAmount: 0.58,
    loopChance: 0.18,
    speedPulse: 0.32,
    variety: 0.82,
    genreWeight: 0.72,
    spanBias: { 1: 0.52, 2: 0.95, 3: 0.68, 4: 0.38, 6: 0.16, 8: 0.06, 12: 0.02, 16: 0.01 }
  }
};

function buildDraft(project, userOptions = {}) {
  const presetName = PRESETS[userOptions.preset] ? userOptions.preset : "balanced";
  const preset = PRESETS[presetName];
  const options = normalizeOptions(project, presetName, preset, userOptions);
  const random = mulberry32(options.seed);
  const videoAssets = project.assets.filter((asset) => asset.type === "video" && asset.duration);
  const music = project.assets.find((asset) => asset.type === "music");
  const beats = normalizeBeatGrid(project.analysis?.beats || [], options.targetDuration, music?.duration);
  const phraseMarkers = buildPhraseMarkers(beats, options.targetDuration);
  const segments = flattenSegments(videoAssets, options, random);
  if (!segments.length) throw Object.assign(new Error("No analyzed video segments available. Analyze videos first."), { statusCode: 400 });

  const videoClips = [];
  const captionClips = [];
  const used = new Map();
  const recent = [];
  let cursor = 0;
  let beatIndex = 0;
  let previousSpan = 0;

  while (cursor < options.targetDuration - 0.05) {
    const cut = chooseCut({
      cursor,
      beatIndex,
      previousSpan,
      beats,
      preset,
      presetName,
      options,
      random
    });
    const clipDuration = Math.min(cut.duration, options.targetDuration - cursor);
    if (clipDuration < 0.32) break;

    const startTime = round(cursor);
    const endTime = round(cursor + clipDuration);
    const intent = artisticIntent((startTime + endTime) / 2, options.targetDuration, cut.musicStrength, presetName, options);
    const segment = pickSegment(segments, {
      used,
      recent,
      clipDuration,
      preset,
      options,
      intent,
      random
    });
    const requestedSpeed = chooseClipSpeed(segment, clipDuration, intent, cut, options, random);
    const source = chooseSourceRange(segment, clipDuration * requestedSpeed, intent, random);
    const actualSpeed = clamp((source.end - source.start) / Math.max(0.1, clipDuration), 0.25, 4);
    const fitScore = scoreEnergyFit(segment.energy, intent.energy);
    const clip = {
      id: createId("clip"),
      assetId: segment.assetId,
      assetName: segment.assetName,
      start: startTime,
      end: endTime,
      sourceStart: round(source.start),
      sourceEnd: round(source.end),
      fit: "cover",
      speed: round(actualSpeed, 2),
      transition: transitionFor(intent, cut, options),
      effect: effectFor(intent, cut, options, random),
      score: round(segment.score, 3),
      energy: round(segment.energy ?? intent.energy, 3),
      motion: round(segment.motion ?? 0.35, 3),
      role: segment.role || intent.role,
      phrase: intent.phase,
      beatSpan: cut.span,
      musicStrength: round(cut.musicStrength, 3),
      rhythmLocked: cut.rhythmLocked,
      energyFit: round(fitScore, 3),
      color: segment.color || colorForClip(intent.energy, segment.role),
      reason: buildReason(segment, intent, cut, fitScore),
      caption: segment.caption || "",
      tags: Array.isArray(segment.tags) ? segment.tags.slice(0, 12) : [],
      semantic: segment.semantic || null,
      contentTags: Array.isArray(segment.contentTags) ? segment.contentTags.slice(0, 10) : undefined,
      genreTimelines: segment.genreTimelines || undefined
    };
    const clipPack = maybeMakeLoopPack(clip, segment, intent, cut, options, random);
    videoClips.push(...clipPack);
    if (options.includeCaptions) {
      for (const packedClip of clipPack) captionClips.push(...captionsForClip(segment.asset, packedClip));
    }
    used.set(segment.id, (used.get(segment.id) || 0) + 1);
    recent.push({ assetId: segment.assetId, role: segment.role, color: segment.color, start: segment.start });
    while (recent.length > 6) recent.shift();
    previousSpan = cut.span;
    beatIndex = cut.endBeatIndex;
    cursor = endTime;
  }

  const duration = videoClips.length ? round(videoClips[videoClips.length - 1].end) : 0;
  const tracks = [
    { id: "video", type: "video", name: "Video", clips: videoClips },
    { id: "captions", type: "caption", name: "Captions", clips: squashCaptions(captionClips, duration) }
  ];
  if (music) {
    tracks.push({
      id: "music",
      type: "audio",
      name: "Music",
      clips: [{
        id: createId("aud"),
        assetId: music.id,
        assetName: music.name,
        start: 0,
        end: duration,
        sourceStart: 0,
        sourceEnd: Math.min(music.duration || duration, duration),
        volume: options.musicVolume
      }]
    });
  }

  return {
    id: createId("tml"),
    createdAt: new Date().toISOString(),
    duration,
    aspect: options.aspect,
    options,
    beats: beats.filter((beat) => beat.time <= duration + 0.01),
    phrases: phraseMarkers.filter((marker) => marker.time <= duration + 0.01),
    quality: enrichQualityWithFlow(
      buildQualityReport(videoClips, beats),
      scoreTimelineFlow({ tracks, duration, beats, phrases: phraseMarkers, options }, { preset: presetName })
    ),
    flow: scoreTimelineFlow({ tracks, duration, beats, phrases: phraseMarkers, options }, { preset: presetName }),
    tracks
  };
}

function resolveTargetDuration(project, userOptions = {}) {
  const raw = Number(userOptions.targetDuration ?? -1);
  if (raw > 0) return clamp(raw, 5, 3600);

  const music = (project.assets || []).find((asset) => asset.type === "music");
  let duration = Number(music?.duration || 0);

  const hook = project.timeline?.hookApplied;
  if (hook?.duration && hook.mode === "prepend") {
    duration += Number(hook.duration);
  }

  if (duration > 0) return clamp(duration, 5, 3600);
  if (project.timeline?.duration > 0) return clamp(project.timeline.duration, 5, 3600);
  return 45;
}

function normalizeOptions(project, presetName, preset, userOptions) {
  const options = {
    preset: presetName,
    targetDuration: resolveTargetDuration(project, userOptions),
    targetDurationAuto: Number(userOptions.targetDuration ?? -1) <= 0,
    minClip: clamp(userOptions.minClip ?? preset.minClip, 0.35, 60),
    maxClip: clamp(userOptions.maxClip ?? preset.maxClip, 0.45, 120),
    intensity: clamp(userOptions.intensity ?? 0.65, 0, 1),
    captionWeight: clamp(userOptions.captionWeight ?? preset.captionWeight, 0, 1),
    snapToBeats: userOptions.snapToBeats !== false,
    includeCaptions: userOptions.includeCaptions !== false,
    seed: Number(userOptions.seed || Date.now()),
    aspect: userOptions.aspect || project.settings?.aspect || "16:9",
    musicVolume: clamp(userOptions.musicVolume ?? 0.85, 0, 1.5),
    matchStrategy: normalizeChoice(userOptions.matchStrategy || preset.matchStrategy, ["balanced", "motion", "rhythm", "story", "color", "random"], "balanced"),
    cutMode: normalizeChoice(userOptions.cutMode || preset.cutMode, ["beat", "phrase", "pulse", "free"], "beat"),
    colorMode: normalizeChoice(userOptions.colorMode || "role", ["role", "energy", "motion", "rhythm", "source"], "role"),
    randomness: clamp(userOptions.randomness ?? preset.randomness ?? 0.35, 0, 1),
    energyWeight: clamp(userOptions.energyWeight ?? 0.5, 0, 1),
    motionWeight: clamp(userOptions.motionWeight ?? 0.35, 0, 1),
    rhythmWeight: clamp(userOptions.rhythmWeight ?? 0.35, 0, 1),
    transitionStyle: normalizeChoice(userOptions.transitionStyle || "auto", ["auto", "hard", "soft", "beat"], "auto"),
    fxStyle: normalizeChoice(userOptions.fxStyle || preset.fxStyle || "clean", ["clean", "flow", "impact", "loop", "glitch"], "clean"),
    fxAmount: clamp(userOptions.fxAmount ?? preset.fxAmount ?? 0.35, 0, 1),
    loopChance: clamp(userOptions.loopChance ?? preset.loopChance ?? 0.08, 0, 1),
    speedPulse: clamp(userOptions.speedPulse ?? preset.speedPulse ?? 0.16, 0, 1),
    ripple: userOptions.ripple !== false,
    preferredGenres: normalizeGenreList(userOptions.preferredGenres || userOptions.genres || userOptions.contentTags || []),
    genreWeight: clamp(userOptions.genreWeight ?? preset.genreWeight ?? 0.42, 0, 1)
  };
  if (options.minClip > options.maxClip) {
    const mid = options.minClip;
    options.minClip = options.maxClip;
    options.maxClip = mid;
  }
  return options;
}

function normalizeChoice(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback;
}

function normalizeGenreList(list) {
  const raw = Array.isArray(list) ? list : String(list || "").split(/[,\s;\/|]+/);
  return [...new Set(raw
    .map((g) => String(g || "").toLowerCase().trim().replace(/[^a-z0-9-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 40))
    .filter(Boolean))]
    .slice(0, 16);
}

function flattenSegments(videoAssets, options, random) {
  const out = [];
  for (const asset of videoAssets) {
    const sourceSegments = Array.isArray(asset.segments) && asset.segments.length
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
          color: colorForClip(0.42, "texture"),
          tags: []
        }];
    const assetContentTags = Array.isArray(asset.contentTags) ? asset.contentTags.slice() : [];
    const assetGenreTimelines = asset.genreTimelines || asset.timelines || {};
    for (const segment of sourceSegments) {
      if ((segment.duration || segment.end - segment.start) < 0.32) continue;
      const hasCaption = segment.tags?.includes("captioned") || Boolean(segment.caption);
      const baseEnergy = clamp(segment.energy ?? 0.42, 0, 1);
      const score = (segment.score || 0.25)
        + baseEnergy * 0.22
        + (segment.motion || 0) * 0.16
        + (hasCaption ? options.captionWeight * 0.45 : 0)
        + random() * 0.05;
      out.push({
        ...segment,
        asset,
        energy: baseEnergy,
        motion: clamp(segment.motion ?? 0.25, 0, 1),
        score: round(score, 3),
        color: segment.color || colorForClip(baseEnergy, segment.role),
        contentTags: assetContentTags,
        genreTimelines: assetGenreTimelines
      });
    }
  }
  out.sort((a, b) => b.score - a.score);
  return out;
}

function normalizeBeatGrid(beats, targetDuration, musicDuration) {
  const max = Math.max(targetDuration, musicDuration || 0);
  const clean = (beats || [])
    .map((beat, index) => ({
      time: round(beat.time ?? beat, 3),
      strength: clamp(beat.strength ?? 0.5, 0, 1),
      index: beat.index ?? index,
      bar: beat.bar ?? Math.floor(index / 4),
      phrase: beat.phrase ?? Math.floor(index / 16),
      isDownbeat: beat.isDownbeat ?? index % 4 === 0,
      isPhrase: beat.isPhrase ?? index % 16 === 0
    }))
    .filter((beat) => Number.isFinite(beat.time) && beat.time >= 0)
    .sort((a, b) => a.time - b.time);
  if (!clean.length || clean[0].time > 0.05) clean.unshift({ time: 0, strength: 0.5, index: 0, bar: 0, phrase: 0, isDownbeat: true, isPhrase: true });
  if (clean.length >= 4) return clean.map((beat, index) => ({
    ...beat,
    index,
    bar: Math.floor(index / 4),
    phrase: Math.floor(index / 16),
    isDownbeat: index % 4 === 0,
    isPhrase: index % 16 === 0
  }));
  const fallback = [];
  for (let time = 0; time <= max + 1; time += 0.5) {
    const index = fallback.length;
    fallback.push({
      time: round(time),
      strength: time === 0 ? 0.5 : 0.35,
      index,
      bar: Math.floor(index / 4),
      phrase: Math.floor(index / 16),
      isDownbeat: index % 4 === 0,
      isPhrase: index % 16 === 0
    });
  }
  return fallback;
}

function chooseCut({ cursor, beatIndex, previousSpan, beats, preset, presetName, options, random }) {
  if (!options.snapToBeats || options.cutMode === "free" || beats.length < 3) {
    const duration = chooseFreeDuration(cursor, options, random);
    return {
      duration,
      span: 0,
      endBeatIndex: beatIndex,
      musicStrength: localBeatStrength(beats, cursor),
      rhythmLocked: false
    };
  }

  const startBeatIndex = findBeatIndex(beats, cursor);
  const candidates = [];
  const intent = artisticIntent(cursor, options.targetDuration, localBeatStrength(beats, cursor), presetName, options);
  const spans = cutSpans(options.cutMode);
  for (const span of spans) {
    const endBeatIndex = Math.min(beats.length - 1, startBeatIndex + span);
    const endTime = beats[endBeatIndex]?.time;
    if (endTime == null || endTime <= cursor) continue;
    const duration = endTime - cursor;
    if (duration < options.minClip * 0.72 || duration > options.maxClip * 1.18) continue;
    const endBeat = beats[endBeatIndex];
    const clipPace = 1 - clamp((duration - options.minClip) / Math.max(0.01, options.maxClip - options.minClip), 0, 1);
    const phraseBoost = endBeat.isPhrase ? 0.34 : endBeat.isDownbeat ? 0.18 : 0;
    const strongBeatBoost = (endBeat.strength || 0.4) * 0.18;
    const spanBias = preset.spanBias[span] ?? 0.08;
    const variation = span === previousSpan ? -0.24 : span % 2 !== previousSpan % 2 ? 0.08 : 0;
    const breathBoost = intent.phase === "release" && span >= 6 ? 0.24 : 0;
    const peakBoost = intent.phase === "peak" && span <= 3 ? 0.22 : 0;
    const paceFit = 1 - Math.abs(clipPace - intent.pace);
    const score = spanBias + phraseBoost + strongBeatBoost + variation + breathBoost + peakBoost + paceFit * 0.5 + random() * (0.08 + options.randomness * 0.28);
    candidates.push({ duration: round(duration), span, endBeatIndex, musicStrength: endBeat.strength || 0.4, rhythmLocked: true, score });
  }

  if (!candidates.length) {
    const duration = chooseFreeDuration(cursor, options, random);
    return {
      duration,
      span: 0,
      endBeatIndex: findBeatIndex(beats, cursor + duration),
      musicStrength: localBeatStrength(beats, cursor),
      rhythmLocked: false
    };
  }
  candidates.sort((a, b) => b.score - a.score);
  return weightedTopPick(candidates, random);
}

function cutSpans(cutMode) {
  if (cutMode === "phrase") return [4, 6, 8, 12, 16];
  if (cutMode === "pulse") return [1, 2, 3, 4, 6];
  return [1, 2, 3, 4, 6, 8, 12, 16];
}

function chooseFreeDuration(cursor, options, random) {
  const intent = artisticIntent(cursor, options.targetDuration, 0.4, options.preset, options);
  const span = options.maxClip - options.minClip;
  const center = options.minClip + span * (1 - intent.pace);
  const jitter = (random() - 0.5) * span * (0.18 + options.intensity * 0.28 + options.randomness * 0.7);
  return round(clamp(center + jitter, options.minClip, options.maxClip));
}

function artisticIntent(time, totalDuration, musicStrength, presetName, options) {
  const t = clamp(time / Math.max(1, totalDuration), 0, 1);
  const phase = t < 0.18 ? "intro" : t < 0.62 ? "build" : t < 0.84 ? "peak" : "release";
  const arc = phase === "intro"
    ? 0.32 + t * 1.6
    : phase === "build"
      ? 0.48 + (t - 0.18) * 0.72
      : phase === "peak"
        ? 0.82 + Math.sin((t - 0.62) / 0.22 * Math.PI) * 0.12
        : 0.62 - (t - 0.84) * 1.1;
  const presetBoost = presetName === "rapid" ? 0.12 : presetName === "narrative" ? -0.08 : presetName === "highlight" ? 0.07 : 0;
  const energy = clamp(arc + musicStrength * 0.24 + options.intensity * 0.18 + presetBoost, 0.08, 1);
  return {
    phase,
    role: phase === "peak" ? "peak" : phase === "release" ? "breath" : phase === "intro" ? "story" : "motion",
    energy: round(energy, 3),
    pace: round(clamp(energy * 0.82 + options.intensity * 0.18, 0, 1), 3)
  };
}

function pickSegment(segments, context) {
  const { used, recent, clipDuration, preset, options, intent, random } = context;
  const scored = [];
  for (const segment of segments) {
    const segmentDuration = segment.duration || segment.end - segment.start;
    if (segmentDuration < Math.min(clipDuration, options.minClip) * 0.7) continue;
    const timesUsed = used.get(segment.id) || 0;
    const sameAssetRecently = recent.filter((item) => item.assetId === segment.assetId).length;
    const sameRoleRecently = recent.filter((item) => item.role === segment.role).length;
    const lengthFit = 1 - Math.min(1, Math.abs(segmentDuration - clipDuration) / Math.max(segmentDuration, clipDuration));
    const energyFit = scoreEnergyFit(segment.energy, intent.energy);
    const roleFit = scoreRoleFit(segment.role, intent.phase);
    const captionFit = segment.caption ? options.captionWeight * (intent.phase === "peak" ? 0.18 : 0.42) : 0;
    const audioFit = 1 - Math.abs((segment.audioEnergy ?? segment.energy ?? 0.4) - intent.energy);
    const motionFit = clamp(segment.motion ?? 0.25, 0, 1);
    const rhythmFit = clamp((segment.beatDensity || 0) / 3.2, 0, 1);
    const strategyFit = scoreStrategyFit(segment, intent, options, recent);
    const genreFit = scoreGenreFit(segment, options.preferredGenres);
    const repeatPenalty = timesUsed * 0.56 + sameAssetRecently * (0.16 + preset.variety * 0.12) + sameRoleRecently * 0.08;
    const score = segment.score
      + lengthFit * 0.22
      + energyFit * (0.18 + options.energyWeight * 0.56)
      + motionFit * options.motionWeight * 0.44
      + rhythmFit * options.rhythmWeight * 0.38
      + roleFit * 0.34
      + strategyFit * 0.52
      + audioFit * 0.16
      + captionFit
      + genreFit * (0.18 + options.genreWeight * 0.72)
      - repeatPenalty
      + random() * (0.04 + options.randomness * 0.34);
    scored.push({ segment, score });
  }
  if (!scored.length) return segments[Math.floor(random() * segments.length)];
  scored.sort((a, b) => b.score - a.score);
  return weightedTopPick(scored.slice(0, 8), random).segment;
}

function scoreStrategyFit(segment, intent, options, recent) {
  if (options.matchStrategy === "random") return 0.5;
  if (options.matchStrategy === "motion") return clamp((segment.motion || 0) * 0.75 + (segment.energy || 0) * 0.25, 0, 1);
  if (options.matchStrategy === "rhythm") return clamp((segment.beatDensity || 0) / 2.4 + (segment.audioEnergy || 0) * 0.22, 0, 1);
  if (options.matchStrategy === "story") return segment.caption ? 1 : scoreRoleFit(segment.role, intent.phase) * 0.72;
  if (options.matchStrategy === "color") {
    const previous = recent[recent.length - 1];
    if (!previous?.color || !segment.color) return scoreRoleFit(segment.role, intent.phase) * 0.55;
    return 1 - Math.min(1, Math.abs(hueOf(previous.color) - hueOf(segment.color)) / 180);
  }
  return scoreEnergyFit(segment.energy, intent.energy) * 0.6 + scoreRoleFit(segment.role, intent.phase) * 0.4;
}

function scoreGenreFit(segment, preferred = []) {
  if (!preferred || !preferred.length) return 0.5;
  const segStart = Number(segment.start || 0);
  const segEnd = Number(segment.end || segStart + 1);
  const segDur = Math.max(0.01, segEnd - segStart);

  const sTags = new Set([
    ...(segment.contentTags || []),
    ...(segment.tags || []),
    ...(segment.semantic?.tags || [])
  ].map((t) => String(t).toLowerCase()));

  const timelines = segment.genreTimelines || {};

  let hit = 0;
  let timeHit = 0;
  for (const p of preferred) {
    const pt = String(p).toLowerCase();
    if (sTags.has(pt)) hit += 1;

    // Precise time-domain: how much of this segment overlaps the tag's own timeline?
    const ivs = timelines[pt] || [];
    if (ivs.length && segDur > 0) {
      let overlap = 0;
      for (const iv of ivs) {
        const oStart = Math.max(segStart, iv.start);
        const oEnd = Math.min(segEnd, iv.end);
        if (oEnd > oStart) {
          const ivConf = typeof iv.confidence === 'number' ? iv.confidence : 0.8;
          overlap += (oEnd - oStart) * ivConf;  // weight by annotation confidence
        }
      }
      timeHit += clamp(overlap / segDur, 0, 1);
    }
  }

  const tagScore = hit / preferred.length;
  const timeScore = timeHit / preferred.length;
  // Blend tag presence with precise temporal overlap on that tag's dedicated timeline
  return clamp(tagScore * 0.4 + timeScore * 0.6, 0, 1);
}

function hueOf(color) {
  const match = /hsl\(([-0-9.]+)/.exec(String(color || ""));
  return match ? Number(match[1]) || 0 : 0;
}

function chooseSourceRange(segment, clipDuration, intent, random) {
  const start = Number(segment.start || 0);
  const end = Number(segment.end || start + clipDuration);
  const available = Math.max(0.1, end - start);
  if (available <= clipDuration + 0.08) return { start, end: Math.min(end, start + clipDuration) };
  const intentBias = intent.phase === "peak" ? 0.58 : intent.phase === "intro" ? 0.18 : segment.caption ? 0.35 : random();
  const offset = (available - clipDuration) * clamp(intentBias + (random() - 0.5) * 0.28, 0, 1);
  return { start: start + offset, end: start + offset + clipDuration };
}

function transitionFor(intent, cut, options) {
  if (options.transitionStyle === "hard") return "cut";
  if (options.transitionStyle === "soft") return "soft-cut";
  if (options.transitionStyle === "beat") return cut.rhythmLocked ? "beat-cut" : "cut";
  if (options.fxStyle === "flow") return intent.phase === "peak" && cut.rhythmLocked ? "beat-cut" : "soft-cut";
  if ((options.fxStyle === "impact" || options.fxStyle === "glitch") && cut.rhythmLocked && (cut.span <= 2 || intent.phase === "peak")) return "impact-flash";
  if (options.fxStyle === "loop" && cut.rhythmLocked && cut.span <= 3) return "beat-stutter";
  if (cut.rhythmLocked && (cut.span <= 2 || intent.phase === "peak")) return "beat-cut";
  if (intent.phase === "release" && options.intensity < 0.7) return "breath-cut";
  return options.intensity > 0.72 ? "cut" : "soft-cut";
}

function effectFor(intent, cut, options, random) {
  if (options.fxStyle === "clean" || options.fxAmount < 0.08) return "none";
  const hotBeat = cut.rhythmLocked && (cut.span <= 2 || (cut.musicStrength || 0) > 0.62);
  if (options.fxStyle === "flow") return intent.phase === "release" ? "breath" : "flow";
  if (options.fxStyle === "impact") return hotBeat || intent.phase === "peak" ? "impact" : random() < options.fxAmount * 0.35 ? "impact" : "none";
  if (options.fxStyle === "loop") return hotBeat && random() < 0.45 + options.fxAmount * 0.35 ? "stutter" : "impact";
  if (options.fxStyle === "glitch") return hotBeat && random() < 0.35 + options.fxAmount * 0.45 ? "glitch" : "impact";
  return "none";
}

function chooseClipSpeed(segment, clipDuration, intent, cut, options, random) {
  const segmentDuration = Math.max(0.1, Number(segment.duration || segment.end - segment.start || clipDuration));
  const maxSpeed = clamp(segmentDuration / Math.max(0.1, clipDuration), 0.35, 1.45);
  if (!options.speedPulse || options.fxStyle === "clean") return Math.min(1, maxSpeed);
  const hotBeat = cut.rhythmLocked && (cut.span <= 2 || intent.phase === "peak");
  if (!hotBeat && random() > options.speedPulse * 0.45) return Math.min(1, maxSpeed);
  const direction = intent.phase === "release" || random() < 0.28 ? -1 : 1;
  const amount = (0.07 + options.speedPulse * 0.28 + options.fxAmount * 0.1) * direction;
  return clamp(1 + amount, 0.68, maxSpeed);
}

function maybeMakeLoopPack(clip, segment, intent, cut, options, random) {
  const duration = Math.max(0.01, clip.end - clip.start);
  const hotBeat = cut.rhythmLocked && (cut.span <= 2 || intent.phase === "peak");
  const chance = clamp(options.loopChance + (options.fxStyle === "loop" ? 0.22 : 0) + (hotBeat ? 0.14 : 0), 0, 0.92);
  if (duration < 0.54 || random() > chance) return [clip];
  const repeats = duration > 1.05 && options.fxAmount > 0.45 ? 3 : 2;
  const segmentStart = Number(segment.start || clip.sourceStart || 0);
  const segmentEnd = Number(segment.end || clip.sourceEnd || segmentStart + duration);
  const part = duration / repeats;
  const out = [];
  let cursor = clip.start;
  for (let index = 0; index < repeats; index += 1) {
    const end = index === repeats - 1 ? clip.end : round(cursor + part);
    const partDuration = Math.max(0.08, end - cursor);
    const desiredSource = partDuration * Math.max(0.25, clip.speed || 1);
    const available = Math.max(0.08, segmentEnd - segmentStart);
    const sourceDuration = Math.min(available, desiredSource);
    const sourceStart = Math.min(segmentEnd - sourceDuration, Math.max(segmentStart, clip.sourceStart || segmentStart));
    const actualSpeed = clamp(sourceDuration / partDuration, 0.25, 4);
    out.push({
      ...clip,
      id: createId("clip"),
      start: round(cursor),
      end: round(end),
      sourceStart: round(sourceStart),
      sourceEnd: round(sourceStart + sourceDuration),
      speed: round(actualSpeed, 2),
      effect: index % 2 ? "stutter-alt" : "stutter",
      transition: index ? "beat-stutter" : "impact-flash",
      reason: `${clip.reason} · loop accent`,
      tags: [...new Set([...(clip.tags || []), "loop-accent"])]
    });
    cursor = end;
  }
  return out;
}

function buildReason(segment, intent, cut, energyFit) {
  const parts = [
    `${intent.phase} ${Math.round(intent.energy * 100)}%`,
    segment.role || "clip",
    `${cut.rhythmLocked ? `${cut.span} beat` : "free"} cut`,
    `${Math.round(energyFit * 100)}% fit`
  ];
  if (segment.caption) parts.push("caption");
  if (segment.semantic?.tags?.length) parts.push(segment.semantic.tags.slice(0, 2).join("/"));
  return parts.join(" · ");
}

function scoreEnergyFit(segmentEnergy = 0.4, targetEnergy = 0.5) {
  return clamp(1 - Math.abs(segmentEnergy - targetEnergy), 0, 1);
}

function scoreRoleFit(role, phase) {
  const table = {
    intro: { story: 1, breath: 0.78, texture: 0.7, motion: 0.48, peak: 0.24 },
    build: { motion: 1, story: 0.76, texture: 0.64, peak: 0.58, breath: 0.46 },
    peak: { peak: 1, motion: 0.82, story: 0.44, texture: 0.38, breath: 0.18 },
    release: { breath: 1, story: 0.78, texture: 0.68, motion: 0.38, peak: 0.2 }
  };
  return table[phase]?.[role] ?? 0.52;
}

function buildPhraseMarkers(beats, targetDuration) {
  const markers = beats
    .filter((beat) => beat.isPhrase || beat.isDownbeat && beat.index % 8 === 0)
    .map((beat) => ({
      time: beat.time,
      index: beat.index,
      label: beat.isPhrase ? `P${Math.floor(beat.index / 16) + 1}` : `B${Math.floor(beat.index / 4) + 1}`,
      strength: beat.strength,
      major: beat.isPhrase
    }));
  if (!markers.length || markers[0].time > 0.05) markers.unshift({ time: 0, index: 0, label: "P1", strength: 0.5, major: true });
  return markers.filter((marker) => marker.time <= targetDuration + 0.5);
}

function buildQualityReport(clips, beats) {
  if (!clips.length) return { rhythmHitRate: 0, avgEnergyFit: 0, averageClip: 0, variety: 0 };
  const rhythmHits = clips.filter((clip) => isNearBeat(clip.end, beats, 0.035)).length;
  const avgEnergyFit = clips.reduce((sum, clip) => sum + (clip.energyFit || 0), 0) / clips.length;
  const avgClip = clips.reduce((sum, clip) => sum + (clip.end - clip.start), 0) / clips.length;
  const roles = new Set(clips.map((clip) => clip.role));
  const fxCount = clips.filter((clip) => clip.effect && clip.effect !== "none" || Math.abs((clip.speed || 1) - 1) > 0.03 || clip.transition && !["cut", "soft-cut"].includes(clip.transition)).length;
  const durations = clips.map((clip) => clip.end - clip.start);
  const mean = avgClip;
  const variance = durations.reduce((sum, duration) => sum + (duration - mean) ** 2, 0) / durations.length;
  return {
    rhythmHitRate: round(rhythmHits / clips.length, 3),
    avgEnergyFit: round(avgEnergyFit, 3),
    averageClip: round(avgClip, 3),
    lengthVariance: round(Math.sqrt(variance), 3),
    variety: round(roles.size / 5, 3),
    fxDensity: round(fxCount / clips.length, 3)
  };
}

function isNearBeat(time, beats, tolerance) {
  return beats.some((beat) => Math.abs(beat.time - time) <= tolerance);
}

function findBeatIndex(beats, time) {
  let index = 0;
  while (index < beats.length - 1 && beats[index].time < time - 0.01) index += 1;
  return index;
}

function localBeatStrength(beats, cursor) {
  const nearby = beats.filter((beat) => beat.time >= cursor && beat.time <= cursor + 2.5);
  if (!nearby.length) return 0.4;
  return nearby.reduce((sum, beat) => sum + beat.strength, 0) / nearby.length;
}

function weightedTopPick(items, random) {
  const top = items.slice(0, Math.min(5, items.length));
  const min = Math.min(...top.map((item) => item.score));
  const weights = top.map((item) => Math.max(0.01, item.score - min + 0.08));
  const total = weights.reduce((sum, value) => sum + value, 0);
  let roll = random() * total;
  for (let i = 0; i < top.length; i += 1) {
    roll -= weights[i];
    if (roll <= 0) return top[i];
  }
  return top[0];
}

function captionsForClip(asset, clip) {
  if (!Array.isArray(asset.captions)) return [];
  const out = [];
  for (const cue of asset.captions) {
    const overlapStart = Math.max(cue.start, clip.sourceStart);
    const overlapEnd = Math.min(cue.end, clip.sourceEnd);
    if (overlapEnd <= overlapStart) continue;
    out.push({
      id: createId("cap"),
      start: round(clip.start + (overlapStart - clip.sourceStart)),
      end: round(clip.start + (overlapEnd - clip.sourceStart)),
      text: cue.text,
      sourceAssetId: asset.id,
      provider: cue.provider
    });
  }
  return out;
}

function squashCaptions(captions, duration) {
  const sorted = captions
    .filter((caption) => caption.text && caption.end > caption.start)
    .sort((a, b) => a.start - b.start);
  const out = [];
  for (const caption of sorted) {
    const previous = out[out.length - 1];
    if (previous && caption.start - previous.end < 0.12 && previous.text === caption.text) {
      previous.end = Math.min(duration, Math.max(previous.end, caption.end));
    } else {
      out.push({ ...caption, start: Math.max(0, caption.start), end: Math.min(duration, caption.end) });
    }
  }
  return out;
}

function colorForClip(energy = 0.45, role = "texture") {
  const hue = {
    story: 268,
    peak: 6,
    motion: 188,
    breath: 142,
    texture: 214
  }[role] ?? 198;
  return `hsl(${hue} ${Math.round(52 + energy * 25)}% ${Math.round(36 + energy * 10)}%)`;
}

function mulberry32(seed) {
  let t = seed >>> 0;
  return function random() {
    t += 0x6D2B79F5;
    let value = t;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

module.exports = {
  PRESETS,
  buildDraft,
  resolveTargetDuration
};
