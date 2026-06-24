const fs = require("fs/promises");
const path = require("path");
const { assetAbsPath, outputPath, projectDir, tmpPath } = require("./store");
const { clamp, createId, ensureDir, round, runCommand, sanitizeFileName } = require("./utils");

const jobs = new Map();

function startRenderJob(project, timeline, options = {}) {
  const id = createId("job");
  const job = {
    id,
    projectId: project.id,
    status: "queued",
    progress: 0,
    stage: "Queued",
    log: [],
    outputUrl: null,
    outputPath: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  jobs.set(id, job);
  render(project, timeline, options, job).catch((error) => {
    updateJob(job, {
      status: "failed",
      stage: "Failed",
      error: error.message,
      progress: 1
    });
  });
  return job;
}

function getJob(id) {
  return jobs.get(id) || null;
}

async function render(project, timeline, options, job) {
  updateJob(job, { status: "running", stage: "Preparing", progress: 0.02 });
  const videoTrack = timeline.tracks?.find((track) => track.type === "video");
  const captionTrack = timeline.tracks?.find((track) => track.type === "caption");
  const audioTrack = timeline.tracks?.find((track) => track.type === "audio");
  const clips = videoTrack?.clips || [];
  if (!clips.length) throw new Error("Timeline has no video clips.");

  const dimensions = dimensionsForAspect(timeline.aspect || project.settings?.aspect || "16:9");
  const jobDir = tmpPath(project.id, job.id);
  await fs.rm(jobDir, { recursive: true, force: true });
  await ensureDir(jobDir);

  const assetById = new Map(project.assets.map((asset) => [asset.id, asset]));
  const clipFiles = [];
  for (let index = 0; index < clips.length; index += 1) {
    const clip = clips[index];
    const asset = assetById.get(clip.assetId);
    if (!asset) throw new Error(`Missing asset ${clip.assetId}`);
    const source = assetAbsPath(asset);
    const out = path.join(jobDir, `clip_${String(index).padStart(4, "0")}.mp4`);
    const timelineDuration = Math.max(0.1, (clip.end || 0) - (clip.start || 0));
    const clipDuration = Math.max(0.1, (clip.sourceEnd ?? ((clip.sourceStart || 0) + timelineDuration)) - (clip.sourceStart ?? 0));
    const speed = clamp(clip.speed ?? clipDuration / timelineDuration, 0.25, 4);
    updateJob(job, {
      stage: `Rendering clip ${index + 1}/${clips.length}`,
      progress: 0.04 + (index / clips.length) * 0.62
    });
    await runCommand("ffmpeg", [
      "-hide_banner",
      "-y",
      "-nostdin",
      "-ss",
      String(round(clip.sourceStart || 0, 3)),
      "-t",
      String(round(clipDuration, 3)),
      "-i",
      source,
      "-vf",
      makeClipVideoFilter(dimensions, clip, timelineDuration, speed),
      "-an",
      "-c:v",
      "libx264",
      "-preset",
      options.preset || "veryfast",
      "-crf",
      String(options.crf ?? 20),
      "-pix_fmt",
      "yuv420p",
      out
    ], {
      timeoutMs: Math.max(120000, clipDuration * 30000)
    });
    clipFiles.push(out);
  }

  updateJob(job, { stage: "Joining clips", progress: 0.7 });
  const concatFile = path.join(jobDir, "concat.txt");
  await fs.writeFile(concatFile, clipFiles.map((file) => `file '${escapeConcatPath(file)}'`).join("\n"), "utf8");
  const joined = path.join(jobDir, "joined.mp4");
  await runCommand("ffmpeg", [
    "-hide_banner",
    "-y",
    "-nostdin",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    concatFile,
    "-c",
    "copy",
    joined
  ], { timeoutMs: 300000 });

  let videoInput = joined;
  if ((options.burnCaptions ?? project.settings?.burnCaptions ?? true) && captionTrack?.clips?.length) {
    updateJob(job, { stage: "Burning captions", progress: 0.78 });
    const assFile = path.join(jobDir, "captions.ass");
    await fs.writeFile(assFile, makeAssFile(captionTrack.clips, dimensions), "utf8");
    const captioned = path.join(jobDir, "captioned.mp4");
    await runCommand("ffmpeg", [
      "-hide_banner",
      "-y",
      "-nostdin",
      "-i",
      videoInput,
      "-vf",
      "subtitles=captions.ass",
      "-c:v",
      "libx264",
      "-preset",
      options.preset || "veryfast",
      "-crf",
      String(options.crf ?? 20),
      "-pix_fmt",
      "yuv420p",
      captioned
    ], {
      cwd: jobDir,
      timeoutMs: 300000
    });
    videoInput = captioned;
  }

  const safeName = sanitizeFileName(`${project.slug || "framecut"}-${new Date().toISOString().replace(/[:.]/g, "-")}.mp4`);
  const finalPath = outputPath(project.id, safeName);
  const musicClip = audioTrack?.clips?.[0];
  const musicAsset = musicClip ? assetById.get(musicClip.assetId) : null;
  if (musicAsset) {
    updateJob(job, { stage: "Mixing music", progress: 0.88 });
    const duration = timeline.duration || clips[clips.length - 1].end || 0;
    const fadeStart = Math.max(0, duration - 2);
    const volume = Math.max(0, Math.min(1.5, musicClip.volume ?? options.musicVolume ?? 0.85));
    const audioFilter = duration > 3
      ? `volume=${volume},afade=t=out:st=${round(fadeStart, 3)}:d=2`
      : `volume=${volume}`;
    await runCommand("ffmpeg", [
      "-hide_banner",
      "-y",
      "-nostdin",
      "-i",
      videoInput,
      "-stream_loop",
      "-1",
      "-i",
      assetAbsPath(musicAsset),
      "-shortest",
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
      "-c:v",
      "copy",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-af",
      audioFilter,
      finalPath
    ], { timeoutMs: 300000 });
  } else {
    updateJob(job, { stage: "Writing output", progress: 0.9 });
    await fs.copyFile(videoInput, finalPath);
  }

  updateJob(job, {
    status: "completed",
    stage: "Completed",
    progress: 1,
    outputPath: finalPath,
    outputUrl: `/outputs/${project.id}/${path.basename(finalPath)}`
  });
}

function updateJob(job, patch) {
  Object.assign(job, patch, { updatedAt: new Date().toISOString() });
  if (patch.stage) job.log.push({ at: job.updatedAt, stage: patch.stage, progress: job.progress });
  jobs.set(job.id, job);
}

function dimensionsForAspect(aspect) {
  if (aspect === "9:16") return { width: 1080, height: 1920 };
  if (aspect === "1:1") return { width: 1080, height: 1080 };
  if (aspect === "4:5") return { width: 1080, height: 1350 };
  return { width: 1280, height: 720 };
}

function makeClipVideoFilter(dimensions, clip, targetDuration, speed) {
  const safeDuration = round(Math.max(0.1, targetDuration), 3);
  const safeSpeed = round(clamp(speed || 1, 0.25, 4), 3);
  const filters = [
    `scale=${dimensions.width}:${dimensions.height}:force_original_aspect_ratio=increase`,
    `crop=${dimensions.width}:${dimensions.height}`,
    "setsar=1",
    "fps=30",
    `setpts=PTS/${safeSpeed}`,
    `trim=duration=${safeDuration}`,
    "setpts=PTS-STARTPTS"
  ];

  const effect = clip.effect || "none";
  filters.push("eq=contrast=1.035:saturation=1.045:gamma=0.99");
  if (effect === "flow") {
    filters.push("eq=contrast=1.07:saturation=1.08:gamma=0.97", "vignette=PI/7");
  }
  if (effect === "breath") {
    filters.push("eq=contrast=1.015:saturation=0.9:gamma=1.025", "vignette=PI/8");
  }
  if (effect === "impact" || effect === "stutter" || effect === "stutter-alt") {
    filters.push("eq=contrast=1.18:saturation=1.22:gamma=0.96", "unsharp=5:5:0.72:3:3:0.28");
  }
  if (effect === "glitch") {
    filters.push("eq=contrast=1.14:saturation=1.18:gamma=0.98", "noise=alls=6:allf=t+u");
  }

  const transition = clip.transition || "cut";
  if ((transition === "impact-flash" || transition === "beat-stutter") && safeDuration > 0.16) {
    const flash = Math.min(0.09, Math.max(0.035, safeDuration * 0.12));
    filters.push(`fade=t=in:st=0:d=${round(flash, 3)}:color=white`);
  } else if ((transition === "soft-cut" || transition === "breath-cut" || effect === "flow" || effect === "breath") && safeDuration > 0.28) {
    const fade = Math.min(0.14, Math.max(0.045, safeDuration * 0.08));
    filters.push(`fade=t=in:st=0:d=${round(fade, 3)}`);
    if (transition === "breath-cut" || effect === "breath") {
      filters.push(`fade=t=out:st=${round(Math.max(0, safeDuration - fade), 3)}:d=${round(fade, 3)}`);
    }
  }

  return filters.join(",");
}

function escapeConcatPath(file) {
  return file.replace(/\\/g, "/").replace(/'/g, "'\\''");
}

function makeAssFile(captions, dimensions) {
  const fontSize = dimensions.height >= 1500 ? 64 : 38;
  const marginV = Math.round(dimensions.height * 0.08);
  const header = [
    "[Script Info]",
    "ScriptType: v4.00+",
    "PlayResX: " + dimensions.width,
    "PlayResY: " + dimensions.height,
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Default,Arial,${fontSize},&H00FFFFFF,&H000000FF,&H00111111,&H99000000,-1,0,0,0,100,100,0,0,1,3,1,2,72,72,${marginV},1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text"
  ];
  const events = captions
    .filter((caption) => caption.text && caption.end > caption.start)
    .map((caption) => `Dialogue: 0,${assTime(caption.start)},${assTime(caption.end)},Default,,0,0,0,,${escapeAss(caption.text)}`);
  return `${header.concat(events).join("\n")}\n`;
}

function assTime(value) {
  const total = Math.max(0, Number(value) || 0);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = Math.floor(total % 60);
  const centis = Math.floor((total - Math.floor(total)) * 100);
  return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(centis).padStart(2, "0")}`;
}

function escapeAss(text) {
  return String(text)
    .replace(/[{}]/g, "")
    .replace(/\r?\n/g, "\\N")
    .slice(0, 500);
}

module.exports = {
  getJob,
  startRenderJob
};
