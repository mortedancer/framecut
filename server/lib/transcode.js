const fs = require("fs/promises");
const os = require("os");
const path = require("path");
const { probeMedia } = require("./media");
const { clamp, runCommand } = require("./utils");
const { logger } = require("./logger");

/**
 * Maximum encode quality ceiling.
 * Video: H.264 CRF (lower = higher quality). Stored encodes use exactly this CRF — never better.
 * Audio: LAME VBR quality 0–9 (0 = best). Derived from Q_MAX, capped so quality does not exceed Q_MAX.
 */
const Q_MAX = 23;

/** Downscale targets applied independently from source resolution and frame rate. */
const TARGET_MAX_WIDTH = 1920;
const TARGET_MAX_HEIGHT = 1080;
const TARGET_MAX_FPS = 30;

const NATIVE_VIDEO_EXT = ".mp4";
const NATIVE_AUDIO_EXT = ".mp3";

function audioLameQuality() {
  return clamp(Math.round(Q_MAX / 5), 2, 7);
}

function buildVideoFilters(meta = {}) {
  const filters = [];
  const width = Number(meta.width || 0);
  const height = Number(meta.height || 0);
  const fps = Number(meta.fps || 0);

  const needsScale = width > TARGET_MAX_WIDTH || height > TARGET_MAX_HEIGHT;
  if (needsScale) {
    filters.push(
      `scale='min(${TARGET_MAX_WIDTH},iw)':'min(${TARGET_MAX_HEIGHT},ih)':force_original_aspect_ratio=decrease`
    );
    filters.push("scale=trunc(iw/2)*2:trunc(ih/2)*2");
  } else if (width > 0 && (width % 2 !== 0 || height % 2 !== 0)) {
    filters.push("scale=trunc(iw/2)*2:trunc(ih/2)*2");
  }

  if (fps > TARGET_MAX_FPS + 0.01) {
    filters.push(`fps=${TARGET_MAX_FPS}`);
  }

  return filters.length ? filters.join(",") : null;
}

function transcodeTimeoutMs(duration = 0) {
  return clamp(Math.max(120000, Math.min(3600000, Number(duration || 0) * 12000)), 120000, 3600000);
}

async function transcodeVideoToMp4(inputPath, outputPath, meta = {}) {
  const vf = buildVideoFilters(meta);
  const args = ["-hide_banner", "-nostdin", "-i", inputPath];

  if (meta.hasVideo) {
    if (vf) args.push("-vf", vf);
    args.push("-map", "0:v:0", "-c:v", "libx264", "-preset", "medium", "-crf", String(Q_MAX));
  }

  if (meta.hasAudio) {
    args.push("-map", "0:a:0?", "-c:a", "aac", "-b:a", "192k");
  } else if (meta.hasVideo) {
    args.push("-an");
  }

  args.push("-movflags", "+faststart", "-y", outputPath);

  await runCommand("ffmpeg", args, {
    timeoutMs: transcodeTimeoutMs(meta.duration),
    maxBuffer: 32 * 1024 * 1024
  });
}

async function transcodeAudioToMp3(inputPath, outputPath, meta = {}) {
  await runCommand("ffmpeg", [
    "-hide_banner",
    "-nostdin",
    "-i", inputPath,
    "-vn",
    "-c:a", "libmp3lame",
    "-q:a", String(audioLameQuality()),
    "-y", outputPath
  ], {
    timeoutMs: transcodeTimeoutMs(meta.duration),
    maxBuffer: 32 * 1024 * 1024
  });
}

function ingestMetadataExtras(sourceMeta = {}) {
  return {
    sourceFormat: sourceMeta.format || null,
    sourceWidth: sourceMeta.width || null,
    sourceHeight: sourceMeta.height || null,
    sourceFps: sourceMeta.fps || null,
    sourceVideoCodec: sourceMeta.videoCodec || null,
    sourceAudioCodec: sourceMeta.audioCodec || null,
    targetMaxWidth: TARGET_MAX_WIDTH,
    targetMaxHeight: TARGET_MAX_HEIGHT,
    targetMaxFps: TARGET_MAX_FPS,
    qMax: Q_MAX,
    nativeVideoExt: NATIVE_VIDEO_EXT,
    nativeAudioExt: NATIVE_AUDIO_EXT
  };
}

/**
 * Transcode source media to native library format (MP4 / MP3), returning path to temp output.
 */
async function normalizeMediaToNative(inputPath, type) {
  const sourceMeta = await probeMedia(inputPath).catch(() => ({}));
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "framecut-native-"));
  const outputPath = path.join(
    tmpDir,
    type === "video" ? `native${NATIVE_VIDEO_EXT}` : `native${NATIVE_AUDIO_EXT}`
  );

  try {
    if (type === "video") {
      if (!sourceMeta.hasVideo && !sourceMeta.hasAudio) {
        throw Object.assign(new Error("No readable video or audio stream found."), { statusCode: 400 });
      }
      await transcodeVideoToMp4(inputPath, outputPath, sourceMeta);
    } else if (type === "music") {
      if (!sourceMeta.hasAudio) {
        throw Object.assign(new Error("No readable audio stream found."), { statusCode: 400 });
      }
      await transcodeAudioToMp3(inputPath, outputPath, sourceMeta);
    } else {
      throw Object.assign(new Error(`Unsupported media type for transcode: ${type}`), { statusCode: 400 });
    }

    return {
      outputPath,
      tmpDir,
      sourceMeta,
      cleanup: async () => {
        await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      }
    };
  } catch (error) {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    logger.error("media transcode failed", { inputPath, type, error: error.message });
    throw Object.assign(new Error(`Failed to transcode media to native format: ${error.message}`), {
      statusCode: 422,
      cause: error
    });
  }
}

module.exports = {
  Q_MAX,
  TARGET_MAX_WIDTH,
  TARGET_MAX_HEIGHT,
  TARGET_MAX_FPS,
  NATIVE_VIDEO_EXT,
  NATIVE_AUDIO_EXT,
  audioLameQuality,
  buildVideoFilters,
  ingestMetadataExtras,
  normalizeMediaToNative,
  transcodeAudioToMp3,
  transcodeVideoToMp4
};