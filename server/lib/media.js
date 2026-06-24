const { spawn } = require("child_process");
const path = require("path");
const { clamp, createId, round, runCommand } = require("./utils");

async function probeMedia(file) {
  const result = await runCommand("ffprobe", [
    "-v",
    "error",
    "-print_format",
    "json",
    "-show_format",
    "-show_streams",
    file
  ], { timeoutMs: 60000 });
  const info = JSON.parse(result.stdout || "{}");
  const streams = Array.isArray(info.streams) ? info.streams : [];
  const video = streams.find((stream) => stream.codec_type === "video");
  const audio = streams.find((stream) => stream.codec_type === "audio");
  const duration = Number(info.format?.duration || video?.duration || audio?.duration || 0);
  const fps = parseFps(video?.avg_frame_rate || video?.r_frame_rate);
  return {
    duration: round(duration, 3),
    width: Number(video?.width || 0),
    height: Number(video?.height || 0),
    fps: fps ? round(fps, 3) : null,
    videoCodec: video?.codec_name || null,
    audioCodec: audio?.codec_name || null,
    hasVideo: Boolean(video),
    hasAudio: Boolean(audio),
    format: info.format?.format_name || null,
    bitRate: Number(info.format?.bit_rate || 0) || null
  };
}

function parseFps(value) {
  if (!value || value === "0/0") return null;
  const [num, den] = String(value).split("/").map(Number);
  if (!den) return num || null;
  return num / den;
}

async function detectSceneCuts(file, duration, options = {}) {
  const threshold = clamp(options.threshold ?? 0.28, 0.05, 0.9);
  if (!duration || duration < 2) return [];
  const result = await runCommand("ffmpeg", [
    "-hide_banner",
    "-nostdin",
    "-i",
    file,
    "-vf",
    `select=gt(scene\\,${threshold}),showinfo`,
    "-an",
    "-f",
    "null",
    "-"
  ], {
    allowFailure: true,
    timeoutMs: Math.max(60000, Math.min(420000, duration * 7000)),
    maxBuffer: 32 * 1024 * 1024
  });
  const text = `${result.stdout}\n${result.stderr}`;
  const cuts = [];
  const re = /pts_time:([0-9.]+)/g;
  let match;
  while ((match = re.exec(text))) {
    const time = Number(match[1]);
    if (time > 0.35 && time < duration - 0.35) cuts.push(round(time, 3));
  }
  return uniqueTimes(cuts, 0.3);
}

function uniqueTimes(times, minGap = 0.1) {
  const sorted = [...times].filter(Number.isFinite).sort((a, b) => a - b);
  const out = [];
  for (const time of sorted) {
    if (!out.length || time - out[out.length - 1] >= minGap) out.push(round(time, 3));
  }
  return out;
}

function makeSegments(asset, cuts = [], captions = [], options = {}) {
  const duration = Number(asset.duration || 0);
  if (!duration) return [];
  const minLength = clamp(options.minLength ?? 0.8, 0.2, 10);
  const boundaries = uniqueTimes([0, ...cuts, duration], 0.12);
  if (boundaries[0] !== 0) boundaries.unshift(0);
  if (boundaries[boundaries.length - 1] < duration) boundaries.push(duration);

  let segments = [];
  for (let index = 0; index < boundaries.length - 1; index += 1) {
    const start = boundaries[index];
    const end = boundaries[index + 1];
    if (end - start < minLength) continue;
    segments.push(segmentFromRange(asset, start, end, captions, cuts.length ? "scene" : "range", cuts));
  }

  if (segments.length < 3) {
    segments = makeUniformSegments(asset, captions);
  }

  const captionSegments = makeCaptionSegments(asset, captions);
  const merged = [...segments, ...captionSegments].sort((a, b) => b.score - a.score);
  const limited = [];
  for (const segment of merged) {
    const overlaps = limited.some((existing) => {
      if (existing.assetId !== segment.assetId) return false;
      const overlap = Math.min(existing.end, segment.end) - Math.max(existing.start, segment.start);
      return overlap > Math.min(existing.duration, segment.duration) * 0.65;
    });
    if (!overlaps) limited.push(segment);
  }
  return limited
    .sort((a, b) => a.start - b.start)
    .map((segment, index) => ({ ...segment, order: index }));
}

function segmentFromRange(asset, start, end, captions, source, cuts = []) {
  const duration = round(end - start, 3);
  const overlapping = captions.filter((cue) => overlaps(start, end, cue.start, cue.end));
  const strongCaption = overlapping.some((cue) => cue.provider !== "filename");
  const captionText = overlapping.map((cue) => cue.text).join(" ").slice(0, 180);
  const semantic = summarizeCueSemantics(overlapping);
  const profile = makeSegmentProfile(asset, start, end, overlapping, cuts, source);
  const lengthScore = duration >= 1.2 && duration <= 6 ? 0.32 : 0.18;
  const captionScore = strongCaption ? 0.42 : overlapping.length ? 0.1 : 0;
  const semanticScore = (semantic.tags.length ? 0.06 : 0) + semantic.salience * 0.16;
  const openingScore = start < 2 ? 0.08 : 0;
  const role = roleFromSemantic(semantic, profile.role);
  return {
    id: createId("seg"),
    assetId: asset.id,
    assetName: asset.name,
    start: round(start),
    end: round(end),
    duration,
    source,
    caption: captionText,
    score: round(0.18 + lengthScore + captionScore + semanticScore + openingScore + profile.energy * 0.28 + profile.motion * 0.12, 3),
    energy: profile.energy,
    motion: profile.motion,
    audioEnergy: profile.audioEnergy,
    beatDensity: profile.beatDensity,
    role,
    color: segmentColor(asset.id, start, profile.energy, role),
    semantic,
    tags: [...new Set([...(strongCaption ? ["captioned"] : []), role, ...semantic.tags])]
  };
}

function makeUniformSegments(asset, captions) {
  const duration = Number(asset.duration || 0);
  const target = duration < 20 ? 4 : 6;
  const step = Math.max(1.5, target * 0.8);
  const segments = [];
  for (let start = 0; start < duration - 0.5; start += step) {
    const end = Math.min(duration, start + target);
    if (end - start >= 0.8) segments.push(segmentFromRange(asset, start, end, captions, "uniform", []));
  }
  return segments;
}

function makeCaptionSegments(asset, captions) {
  const out = [];
  for (const cue of captions) {
    if (cue.provider === "filename") continue;
    const start = Math.max(0, cue.start - 0.45);
    const end = Math.min(asset.duration || cue.end, cue.end + 0.55);
    if (end - start < 0.7) continue;
    out.push({
      ...segmentFromRange(asset, start, end, [cue], "caption", []),
      score: 1.02,
      tags: ["captioned", "caption-anchor"]
    });
  }
  return out;
}

function overlaps(aStart, aEnd, bStart, bEnd) {
  return Math.min(aEnd, bEnd) > Math.max(aStart, bStart);
}

async function analyzeAudioBeats(file, duration) {
  if (!duration || duration < 1) {
    return { beats: [], waveform: [], tempo: null };
  }
  const pcm = await decodePcm(file, duration);
  if (!pcm.samples.length) return fallbackBeats(duration);
  const sampleRate = pcm.sampleRate;
  const frameSize = 1024;
  const hop = 512;
  const energies = [];
  for (let offset = 0; offset + frameSize < pcm.samples.length; offset += hop) {
    let sum = 0;
    for (let i = 0; i < frameSize; i += 1) {
      const value = pcm.samples[offset + i] / 32768;
      sum += value * value;
    }
    energies.push(Math.sqrt(sum / frameSize));
  }
  const flux = energies.map((energy, index) => Math.max(0, energy - (energies[index - 1] || 0)));
  const beats = [];
  const window = 22;
  let lastBeat = -Infinity;
  for (let i = 1; i < flux.length - 1; i += 1) {
    const local = flux.slice(Math.max(0, i - window), Math.min(flux.length, i + window));
    const avg = local.reduce((sum, value) => sum + value, 0) / Math.max(1, local.length);
    const variance = local.reduce((sum, value) => sum + (value - avg) ** 2, 0) / Math.max(1, local.length);
    const threshold = avg + Math.sqrt(variance) * 1.05;
    const time = (i * hop) / sampleRate;
    const isPeak = flux[i] > flux[i - 1] && flux[i] >= flux[i + 1];
    if (isPeak && flux[i] > threshold && time - lastBeat >= 0.24) {
      beats.push({
        time: round(time, 3),
        strength: round(clamp(flux[i] / Math.max(0.0001, threshold * 2), 0.1, 1), 3)
      });
      lastBeat = time;
    }
  }

  const clean = annotateBeats(cleanBeats(beats, duration));
  const waveform = makeWaveform(energies, 360);
  const tempo = estimateTempo(clean.map((beat) => beat.time));
  if (clean.length < 4) {
    const fallback = fallbackBeats(duration);
    return { ...fallback, waveform, tempo: fallback.tempo };
  }
  return { beats: clean, waveform, tempo };
}

function decodePcm(file, duration) {
  return new Promise((resolve, reject) => {
    const sampleRate = 11025;
    const child = spawn("ffmpeg", [
      "-hide_banner",
      "-nostdin",
      "-i",
      file,
      "-vn",
      "-ac",
      "1",
      "-ar",
      String(sampleRate),
      "-f",
      "s16le",
      "pipe:1"
    ], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    const chunks = [];
    const errors = [];
    let total = 0;
    const maxBytes = Math.min(256 * 1024 * 1024, Math.ceil(duration * sampleRate * 2) + 4096);
    const timer = setTimeout(() => child.kill("SIGKILL"), Math.max(60000, Math.min(360000, duration * 4000)));
    child.stdout.on("data", (chunk) => {
      total += chunk.length;
      if (total <= maxBytes) chunks.push(chunk);
      else child.kill("SIGKILL");
    });
    child.stderr.on("data", (chunk) => errors.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0 && !chunks.length) {
        reject(new Error(Buffer.concat(errors).toString("utf8").slice(-2000)));
        return;
      }
      const buffer = Buffer.concat(chunks);
      const samples = new Int16Array(buffer.buffer, buffer.byteOffset, Math.floor(buffer.length / 2));
      resolve({ samples, sampleRate });
    });
  });
}

function cleanBeats(beats, duration) {
  const out = [];
  for (const beat of beats) {
    if (beat.time < 0.08 || beat.time > duration - 0.05) continue;
    const previous = out[out.length - 1];
    if (previous && beat.time - previous.time < 0.22) {
      if (beat.strength > previous.strength) out[out.length - 1] = beat;
      continue;
    }
    out.push(beat);
  }
  if (!out.length || out[0].time > 0.12) out.unshift({ time: 0, strength: 0.5 });
  return out;
}

function fallbackBeats(duration) {
  const interval = 0.5;
  const beats = [];
  for (let time = 0; time < duration; time += interval) {
    beats.push({ time: round(time, 3), strength: time === 0 ? 0.5 : 0.35 });
  }
  return { beats: annotateBeats(beats), waveform: [], tempo: 120 };
}

function annotateBeats(beats) {
  return beats.map((beat, index) => ({
    ...beat,
    index,
    bar: Math.floor(index / 4),
    phrase: Math.floor(index / 16),
    isDownbeat: index % 4 === 0,
    isPhrase: index % 16 === 0
  }));
}

function estimateTempo(times) {
  if (times.length < 4) return null;
  const intervals = [];
  for (let i = 1; i < times.length; i += 1) {
    const diff = times[i] - times[i - 1];
    if (diff >= 0.25 && diff <= 1.5) intervals.push(diff);
  }
  if (!intervals.length) return null;
  intervals.sort((a, b) => a - b);
  const median = intervals[Math.floor(intervals.length / 2)];
  let bpm = 60 / median;
  while (bpm < 80) bpm *= 2;
  while (bpm > 180) bpm /= 2;
  return round(bpm, 1);
}

function makeWaveform(energies, bins) {
  if (!energies.length) return [];
  const out = [];
  const step = energies.length / bins;
  for (let i = 0; i < bins; i += 1) {
    const start = Math.floor(i * step);
    const end = Math.max(start + 1, Math.floor((i + 1) * step));
    let peak = 0;
    for (let j = start; j < end && j < energies.length; j += 1) peak = Math.max(peak, energies[j]);
    out.push(round(clamp(peak * 3, 0, 1), 3));
  }
  return out;
}

function makeSegmentProfile(asset, start, end, captions, cuts, source) {
  const duration = Math.max(0.01, end - start);
  const strongCaption = captions.some((cue) => cue.provider !== "filename");
  const audioEnergy = averageWaveform(asset.sourceAudio?.waveform || asset.waveform || [], start, end, asset.duration);
  const beatDensity = countInRange(asset.sourceAudio?.beats || [], start, end) / duration;
  const localCuts = cuts.filter((cut) => cut >= start && cut <= end).length;
  const motion = clamp((sourceMotionScore(asset, start, end) + localCuts * 0.14 + (duration < 2 ? 0.12 : 0)) / 1.25, 0, 1);
  const captionBoost = strongCaption ? 0.14 : captions.length ? 0.05 : 0;
  const position = asset.duration ? clamp((start + duration / 2) / asset.duration, 0, 1) : 0.5;
  const narrativeCurve = 0.35 + Math.sin(position * Math.PI) * 0.28 + (position > 0.72 ? 0.18 : 0);
  const energy = clamp(audioEnergy * 0.48 + motion * 0.36 + beatDensity * 0.16 + narrativeCurve * 0.18 + captionBoost, 0, 1);
  const role = chooseSegmentRole({ strongCaption, energy, motion, duration, position, source });
  return {
    audioEnergy: round(audioEnergy, 3),
    beatDensity: round(beatDensity, 3),
    motion: round(motion, 3),
    energy: round(energy, 3),
    role,
    color: segmentColor(asset.id, start, energy, role)
  };
}

function summarizeCueSemantics(cues) {
  const tags = new Set();
  const moods = new Set();
  const actions = new Set();
  let salience = 0;
  for (const cue of cues || []) {
    for (const tag of [...(cue.tags || []), ...(cue.concepts || [])]) tags.add(String(tag).toLowerCase());
    if (cue.mood) moods.add(String(cue.mood).toLowerCase());
    if (cue.action) actions.add(String(cue.action).toLowerCase());
    salience = Math.max(salience, Number(cue.salience || 0));
  }
  for (const mood of moods) tags.add(`mood-${mood.replace(/\s+/g, "-").slice(0, 32)}`);
  for (const action of actions) tags.add(`action-${action.replace(/\s+/g, "-").slice(0, 32)}`);
  return {
    tags: [...tags].filter(Boolean).slice(0, 16),
    moods: [...moods].slice(0, 5),
    actions: [...actions].slice(0, 5),
    salience: round(salience, 3)
  };
}

function roleFromSemantic(semantic, fallback) {
  const text = (semantic.tags || []).join(" ");
  if (/dialog|speech|voice|face|person|interview|quote|story/.test(text)) return "story";
  if (/dance|run|jump|fight|sport|action|crash|impact|peak/.test(text)) return "peak";
  if (/move|motion|drive|walk|gesture|camera/.test(text)) return "motion";
  if (/calm|quiet|pause|breath|landscape|wide/.test(text)) return "breath";
  return fallback;
}

function chooseSegmentRole({ strongCaption, energy, motion, duration, position, source }) {
  if (strongCaption) return "story";
  if (source === "uniform" || source === "range") {
    if (position < 0.22) return energy > 0.72 ? "motion" : "texture";
    if (position > 0.78) return "breath";
  }
  if (duration >= 5.2) return energy > 0.82 ? "motion" : "breath";
  if (energy > 0.82 && duration <= 3.4) return "peak";
  if (motion > 0.5) return "motion";
  if (duration > 3.8) return "breath";
  return "texture";
}

function averageWaveform(waveform, start, end, duration) {
  if (!Array.isArray(waveform) || !waveform.length || !duration) return 0.35;
  const first = Math.floor(clamp(start / duration, 0, 1) * waveform.length);
  const last = Math.max(first + 1, Math.ceil(clamp(end / duration, 0, 1) * waveform.length));
  let sum = 0;
  let peak = 0;
  let count = 0;
  for (let i = first; i < last && i < waveform.length; i += 1) {
    const value = Number(waveform[i]) || 0;
    sum += value;
    peak = Math.max(peak, value);
    count += 1;
  }
  const avg = count ? sum / count : 0.35;
  return clamp(avg * 0.65 + peak * 0.35, 0, 1);
}

function countInRange(items, start, end) {
  if (!Array.isArray(items)) return 0;
  return items.filter((item) => {
    const time = item.time ?? item;
    return time >= start && time < end;
  }).length;
}

function sourceMotionScore(asset, start, end) {
  const duration = Math.max(0.1, end - start);
  const spanScore = clamp(1.8 / duration, 0, 0.55);
  const resolutionScore = asset.width && asset.height ? clamp((asset.width * asset.height) / (1920 * 1080), 0, 0.25) : 0.08;
  const position = asset.duration ? (start + duration / 2) / asset.duration : 0.5;
  const curveScore = Math.sin(position * Math.PI * 2 + 0.7) * 0.12 + 0.18;
  return clamp(spanScore + resolutionScore + curveScore, 0, 1);
}

function segmentColor(assetId, start, energy, role) {
  const roleHue = {
    story: 268,
    peak: 5,
    motion: 188,
    breath: 142,
    texture: 214
  }[role] ?? 190;
  const seed = String(assetId || "").split("").reduce((sum, char) => sum + char.charCodeAt(0), 0);
  const hue = Math.round((roleHue + seed * 0.7 + start * 9) % 360);
  const saturation = Math.round(52 + energy * 28);
  const lightness = Math.round(36 + energy * 10);
  return `hsl(${hue} ${saturation}% ${lightness}%)`;
}

function assetPublicFields(asset) {
  return {
    ...asset,
    path: undefined,
    libraryPath: undefined,
    url: asset.type === "caption" ? null : `/media/${asset.projectId}/${asset.id}`
  };
}

function inferAssetType(fileName, fallback = "video") {
  const ext = path.extname(fileName).toLowerCase();
  if ([".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg"].includes(ext)) return "music";
  if ([".srt", ".vtt", ".json", ".txt"].includes(ext)) return "caption";
  if ([".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v"].includes(ext)) return "video";
  return fallback;
}

module.exports = {
  analyzeAudioBeats,
  assetPublicFields,
  detectSceneCuts,
  inferAssetType,
  makeSegments,
  probeMedia
};
