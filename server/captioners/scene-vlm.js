// Scene VLM Auto-Tagger (local vision-language model)
// Samples video frames and describes scene content with timestamped semantic tags.

const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawnSync } = require("child_process");
const { downscaleToCanonicalTags, computeCanonicalMatchQuality, CANONICAL_SCENE_TAGS } = require("../lib/markupers");
const { applyTagBias } = require("../lib/caption-profiles");

let _logger;
function getLogger() {
  if (!_logger) {
    try { _logger = require("../lib/logger").logger; } catch { _logger = { info(){}, warn(){}, error(){}, debug(){} }; }
  }
  return _logger;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithRetry(url, options, cfg = {}) {
  const retries = Number(cfg.retries ?? process.env.FRAMECUT_VLM_FETCH_RETRIES ?? 3);
  const baseDelayMs = Number(cfg.baseDelayMs ?? process.env.FRAMECUT_VLM_FETCH_RETRY_MS ?? 900);
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fetch(url, options);
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        const delay = baseDelayMs * Math.pow(2, attempt);
        getLogger().warn("scene-vlm fetch retry", {
          attempt: attempt + 1,
          retries,
          delayMs: delay,
          error: err.message
        });
        await sleep(delay);
      }
    }
  }
  throw lastErr;
}

const DEFAULT_SCRIPT = path.resolve(__dirname, "..", "..", "tools", "scene-activity-tagger.py");

function mergeActivities(activities, interval = 1.5) {
  if (!activities || activities.length === 0) return [];
  const merged = [];
  let current = {
    ...activities[0],
    start: activities[0].time,
    end: activities[0].time + interval,
    _salienceSum: (activities[0].salience || activities[0].intensity || 0.75),
    _salienceCount: 1,
    _sals: [activities[0].salience || activities[0].intensity || 0.75],
    _matchSum: (activities[0]._matchQ != null ? activities[0]._matchQ : 0.7),
    _matchCount: 1
  };
  for (let i = 1; i < activities.length; i++) {
    const act = activities[i];
    const same = Array.isArray(act.tags) && Array.isArray(current.tags) &&
                 act.tags.length === current.tags.length &&
                 act.tags.every((t, idx) => t === current.tags[idx]);
    if (same && (act.time - current.end) < 3.0) {
      current.end = act.time + interval;
      if ((act.text || '').length > (current.text || '').length) {
        current.text = act.text;
      }
      const sal = (act.salience || act.intensity || 0.75);
      current._salienceSum += sal;
      current._salienceCount += 1;
      current._sals.push(sal);
      const mq = (act._matchQ != null ? act._matchQ : 0.7);
      current._matchSum += mq;
      current._matchCount += 1;
    } else {
      const mean = current._salienceSum / current._salienceCount;
      let variance = 0;
      if (current._sals.length > 1) {
        for (const s of current._sals) variance += Math.pow(s - mean, 2);
        variance /= current._sals.length;
      }
      const std = Math.sqrt(variance);
      const normVar = Math.min(1, std / 0.35);
      const avgMatch = current._matchSum / current._matchCount;
      let eff = mean * (1 - 0.25 * normVar) * (0.6 + 0.4 * avgMatch);
      eff = Math.max(0.1, Math.min(1, eff));
      current.salience = eff;
      delete current._salienceSum;
      delete current._salienceCount;
      delete current._sals;
      delete current._matchSum;
      delete current._matchCount;
      merged.push(current);
      const initSal = (act.salience || act.intensity || 0.75);
      const initMq = (act._matchQ != null ? act._matchQ : 0.7);
      current = {
        ...act,
        start: act.time,
        end: act.time + interval,
        _salienceSum: initSal,
        _salienceCount: 1,
        _sals: [initSal],
        _matchSum: initMq,
        _matchCount: 1
      };
    }
  }
  const mean = current._salienceSum / current._salienceCount;
  let variance = 0;
  if (current._sals.length > 1) {
    for (const s of current._sals) variance += Math.pow(s - mean, 2);
    variance /= current._sals.length;
  }
  const std = Math.sqrt(variance);
  const normVar = Math.min(1, std / 0.35);
  const avgMatch = current._matchSum / current._matchCount;
  let eff = mean * (1 - 0.25 * normVar) * (0.6 + 0.4 * avgMatch);
  eff = Math.max(0.1, Math.min(1, eff));
  current.salience = eff;
  delete current._salienceSum;
  delete current._salienceCount;
  delete current._sals;
  delete current._matchSum;
  delete current._matchCount;
  merged.push(current);
  return merged;
}

function resolveCaptionCtx(helpers) {
  return helpers?.captionContext || helpers?.project?.captionContext || {};
}

async function runLocalVLMTagger(absPath, duration, helpers, onProgress) {
  const ctx = resolveCaptionCtx(helpers);
  const interval = parseFloat(process.env.FRAMECUT_VLM_INTERVAL || '1.5');
  const maxFrames = parseInt(process.env.FRAMECUT_VLM_MAX_FRAMES || '120', 10);

  const backend = (process.env.FRAMECUT_VLM_BACKEND || 'lmstudio').toLowerCase();
  let apiBase = process.env.FRAMECUT_OLLAMA_URL || process.env.FRAMECUT_LMSTUDIO_URL;
  let model = process.env.FRAMECUT_VLM_MODEL || 'qwen2-vl:7b';

  if (!apiBase) {
    apiBase = backend === 'lmstudio' ? 'http://localhost:1234' : 'http://localhost:11434';
  }

  getLogger().info('scene-vlm using local VLM backend', { apiBase, model });
  if (onProgress) onProgress({ type: 'progress', message: `Connecting to ${backend} VLM at ${apiBase} (model: ${model})`, step: 'vlm_connect' });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'framecut-scene-'));
  const frameInfos = [];

  if (onProgress) onProgress({ type: 'progress', message: `Sampling frames from video (every ${interval}s)...`, step: 'frame_sampling', current: 0, total: Math.floor(duration / interval) + 1 });

  try {
    let t = 0;
    let idx = 0;
    const maxSafe = Math.min(Math.ceil(duration / interval) + 10, maxFrames);
    while (t < duration && idx < maxSafe) {
      const outPath = path.join(tmpDir, `frame_${String(idx).padStart(4, '0')}.jpg`);
      const ffArgs = ['-ss', t.toFixed(3), '-i', absPath, '-frames:v', '1', '-q:v', '3', '-y', outPath];
      const res = spawnSync('ffmpeg', ffArgs, { stdio: 'ignore', windowsHide: true });
      if (res.status === 0 && fs.existsSync(outPath)) {
        frameInfos.push({ time: t, path: outPath });
        if (onProgress) onProgress({ type: 'frame_extracted', time: t, index: frameInfos.length, total: maxSafe });
      }
      t += interval;
      idx++;
    }

    if (frameInfos.length === 0) {
      getLogger().warn('scene-vlm no frames extracted');
      return [];
    }

    if (onProgress) onProgress({ type: 'progress', message: `Extracted ${frameInfos.length} frames. Starting VLM queries...`, step: 'vlm_analysis', current: 0, total: frameInfos.length });

    const rawActivities = [];
    const canonicalList = Array.isArray(ctx.canonicalTags) && ctx.canonicalTags.length
      ? ctx.canonicalTags
      : CANONICAL_SCENE_TAGS;
    const canonicalListStr = canonicalList.join(', ');
    const extraInstructions = ctx.instructions ? `${ctx.instructions}\n` : '';
    let lastPrimaryTag = null;

    for (let fidx = 0; fidx < frameInfos.length; fidx++) {
      const f = frameInfos[fidx];
      try {
        const imgBase64 = fs.readFileSync(f.path, { encoding: 'base64' });
        const dataUrl = `data:image/jpeg;base64,${imgBase64}`;

        let contextPrompt = '';
        if (lastPrimaryTag) {
          contextPrompt = `CONTINUITY: The previous sampled frame (~${interval}s earlier) was primarily "${lastPrimaryTag}". If the SAME dominant scene type continues, output that EXACT canonical tag. Switch ONLY when a clearly different scene type is visible. `;
        }

        const promptText = contextPrompt + extraInstructions + `You are a professional video scene analyzer. At timestamp ${f.time.toFixed(1)}s, identify the SINGLE most dominant visible scene type or activity. Output ONLY one JSON object (no markdown):\n` +
          `{"description": "short neutral description (max 18 words)", "acts": ["EXACT canonical tag from the list if it matches, else empty"], "intensity": 0.0-1.0}\n` +
          `Rules: 1) Name the clearest scene type. 2) Prefer exact strings from the canonical list. 3) Keep descriptions factual and family-friendly. 4) No invented tags.\n` +
          `Canonical tags: ${canonicalListStr}`;

        const body = {
          model,
          messages: [{
            role: "user",
            content: [
              { type: "text", text: promptText },
              { type: "image_url", image_url: { url: dataUrl } }
            ]
          }],
          max_tokens: 350,
          temperature: 0.08
        };

        const url = `${apiBase.replace(/\/+$/, '')}/v1/chat/completions`;
        if (onProgress) onProgress({ type: 'vlm_query', time: f.time, index: fidx + 1, total: frameInfos.length, message: `Querying VLM for frame at ${f.time.toFixed(1)}s...` });

        const resp = await fetchWithRetry(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        });

        if (!resp.ok) {
          const errText = await resp.text().catch(() => '');
          throw new Error(`HTTP ${resp.status}: ${errText.slice(0, 300)}`);
        }

        const data = await resp.json();
        let content = data.choices?.[0]?.message?.content || '';
        content = content.replace(/^```json\s*|\s*```$/g, '').trim().replace(/```/g, '').trim();

        let parsed = {};
        try {
          parsed = JSON.parse(content.trim());
        } catch {
          const jsonMatch = content.match(/\{[\s\S]*?\}/);
          if (jsonMatch) {
            try { parsed = JSON.parse(jsonMatch[0]); } catch (_) {}
          }
        }

        const safeIntensity = Math.max(0.05, Math.min(1, typeof parsed.intensity === 'number' ? parsed.intensity : 0.55));

        rawActivities.push({
          time: f.time,
          description: parsed.description || content.slice(0, 220),
          acts: Array.isArray(parsed.acts) ? parsed.acts : (parsed.acts ? [parsed.acts] : []),
          intensity: safeIntensity
        });

        let normForLive = downscaleToCanonicalTags(
          parsed.description || content.slice(0, 220),
          Array.isArray(parsed.acts) ? parsed.acts : [],
          canonicalList,
          { lastTag: lastPrimaryTag }
        );
        normForLive = applyTagBias(normForLive, ctx);
        if (onProgress) onProgress({ type: 'activity_detected', time: f.time, tags: normForLive, text: parsed.description || content.slice(0, 220), index: fidx + 1, total: frameInfos.length });

        if (normForLive && normForLive[0] && normForLive[0] !== 'unclassified') {
          lastPrimaryTag = normForLive[0];
        }
      } catch (frameErr) {
        getLogger().warn('scene-vlm VLM frame failed', { time: f.time, error: frameErr.message });
      }
    }

    if (onProgress) onProgress({ type: 'progress', message: 'Downscaling to canonical scene tags and merging segments...', step: 'postprocess' });

    let hystTag = lastPrimaryTag;
    const processed = rawActivities.map(r => {
      let normTags = downscaleToCanonicalTags(r.description || '', r.acts || [], canonicalList, { lastTag: hystTag });
      normTags = applyTagBias(normTags, ctx);
      const matchQ = computeCanonicalMatchQuality(r.description || '', r.acts || [], canonicalList);
      const calibrated = (r.intensity || 0.75) * (0.5 + 0.5 * matchQ);
      if (normTags && normTags[0] && normTags[0] !== 'unclassified') {
        hystTag = normTags[0];
      }
      return {
        time: r.time,
        text: r.description || 'scene activity',
        tags: normTags,
        action: normTags[0] !== 'unclassified' ? normTags[0] : 'scene_activity',
        salience: Math.max(0.1, Math.min(1, calibrated)),
        _matchQ: matchQ
      };
    });

    const merged = mergeActivities(processed, interval);
    getLogger().info('scene-vlm merge complete', { phases: merged.length });

    if (onProgress) onProgress({ type: 'progress', message: `Merged into ${merged.length} scene segments.`, step: 'segments_ready' });

    const cues = merged.map(m => ({
      start: Number(m.start.toFixed(3)),
      end: Number(m.end.toFixed(3)),
      text: m.text,
      tags: m.tags,
      action: m.action,
      salience: Number(m.salience || 0.75),
      confidence: Number(m.salience || 0.75)
    }));

    if (onProgress) onProgress({ type: 'captioning_complete', cues: cues.length, message: `Captioning complete. ${cues.length} scene segments ready.` });

    return cues;
  } finally {
    try {
      if (tmpDir && fs.existsSync(tmpDir)) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    } catch {}
  }
}

function normalizeCustomCues(rawCues, ctx = {}) {
  const canonicalList = Array.isArray(ctx.canonicalTags) && ctx.canonicalTags.length
    ? ctx.canonicalTags
    : CANONICAL_SCENE_TAGS;
  return rawCues.map(c => {
    const rawTags = c.tags || c.acts || [];
    let normTags = downscaleToCanonicalTags(c.text || c.description || "", rawTags, canonicalList);
    normTags = applyTagBias(normTags, ctx);
    const matchQ = computeCanonicalMatchQuality(c.text || c.description || "", rawTags, canonicalList);
    const baseSal = Number(c.salience ?? c.intensity ?? 0.75);
    const calibrated = baseSal * (0.5 + 0.5 * matchQ);
    return {
      start: Number(c.start ?? c.time ?? 0),
      end: Number(c.end ?? (c.start ?? 0) + 2),
      text: c.text || c.description || "scene activity",
      tags: normTags,
      action: normTags[0] !== "unclassified" ? normTags[0] : (c.action || "scene_activity"),
      salience: Math.max(0.1, Math.min(1, calibrated)),
      concepts: c.concepts || rawTags || [],
      _raw_tags: rawTags
    };
  });
}

module.exports = {
  id: "scene-vlm",
  label: "Scene VLM Tagger (local vision model via Ollama / LM Studio / custom)",

  async caption({ asset, absPath, helpers, onProgress }) {
    const duration = asset.duration || 0;
    if (!absPath || !duration) return [];
    const ctx = resolveCaptionCtx(helpers);

    const customCmd = process.env.FRAMECUT_SCENE_TAGGER_CMD;
    if (customCmd) {
      const parts = customCmd.split(/\s+/);
      const cmd = parts[0];
      let args = parts.slice(1).map(p =>
        p.replace("{file}", absPath).replace("{duration}", String(duration))
      );
      if (!args.some(a => a.includes(absPath))) args.push(absPath);

      getLogger().info('scene-vlm running custom tagger', { cmd });
      if (onProgress) onProgress({ type: 'progress', message: 'Running external scene tagger...', step: 'external_tagger' });

      const result = spawnSync(cmd, args, {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        timeout: Math.max(120000, Math.min(600000, duration * 8000)),
      });

      if (result.error || result.status !== 0) {
        getLogger().error('scene-vlm custom tagger failed', { code: result.status || result.error });
        return [];
      }

      let parsed;
      try {
        parsed = JSON.parse((result.stdout || '').trim());
      } catch {
        getLogger().error('scene-vlm failed to parse custom tagger output');
        return [];
      }

      const rawCues = Array.isArray(parsed) ? parsed : (parsed.cues || parsed.activities || []);
      return normalizeCustomCues(rawCues, ctx);
    }

    try {
      return await runLocalVLMTagger(absPath, duration, helpers, onProgress);
    } catch (e) {
      getLogger().error('scene-vlm local VLM path failed', { error: e.message });
      if (onProgress) onProgress({ type: 'error', message: e.message });
      return [];
    }
  }
};