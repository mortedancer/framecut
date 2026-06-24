const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");

let _logger;
function getLogger() {
  if (!_logger) {
    try { _logger = require("./logger").logger; } catch { _logger = { info(){}, warn(){}, error(){}, debug(){} }; }
  }
  return _logger;
}

function createId(prefix = "id") {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

function nowIso() {
  return new Date().toISOString();
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, Number(value) || 0));
}

function round(value, places = 3) {
  const factor = 10 ** places;
  return Math.round((Number(value) || 0) * factor) / factor;
}

function sanitizeFileName(name) {
  const base = path.basename(String(name || "file"));
  const cleaned = base
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || "file";
}

function slugify(text) {
  const cleaned = String(text || "project")
    .toLowerCase()
    .replace(/[^a-z0-9а-яё]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned || "project";
}

async function ensureDir(dir) {
  await fsp.mkdir(dir, { recursive: true });
}

async function readJson(file, fallback = null) {
  try {
    return JSON.parse(await fsp.readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw error;
  }
}

async function writeJson(file, value) {
  await ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fsp.writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  // Retry rename a few times on Windows EPERM (common with concurrent access or antivirus)
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await fsp.rename(tmp, file);
      return;
    } catch (err) {
      if (err.code === 'EPERM' && attempt < 4) {
        await new Promise(r => setTimeout(r, 50 * (attempt + 1)));
        continue;
      }
      throw err;
    }
  }
}

function parseJsonBody(req, limitBytes = 10 * 1024 * 1024) {
  return readRequestBody(req, limitBytes).then((buffer) => {
    if (!buffer.length) return {};
    return JSON.parse(buffer.toString("utf8"));
  });
}

function readRequestBody(req, limitBytes = 1024 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on("data", (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > limitBytes) {
        settled = true;
        reject(Object.assign(new Error("Request body is too large"), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("error", (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
  });
}

function sendJson(res, statusCode, value) {
  if (res.headersSent || res.writableEnded) return;
  const body = Buffer.from(JSON.stringify(value, null, 2));
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "content-length": body.length,
    "cache-control": "no-store"
  });
  res.end(body);
}

function sendText(res, statusCode, value, type = "text/plain; charset=utf-8") {
  if (res.headersSent || res.writableEnded) return;
  const body = Buffer.from(String(value));
  res.writeHead(statusCode, {
    "content-type": type,
    "content-length": body.length,
    "cache-control": "no-store"
  });
  res.end(body);
}

function contentType(file) {
  const ext = path.extname(file).toLowerCase();
  const map = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".mp4": "video/mp4",
    ".mov": "video/quicktime",
    ".mkv": "video/x-matroska",
    ".webm": "video/webm",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".srt": "text/plain; charset=utf-8",
    ".vtt": "text/vtt; charset=utf-8"
  };
  return map[ext] || "application/octet-stream";
}

function isSafeId(id) {
  return /^[a-zA-Z0-9_-]+$/.test(String(id || ""));
}

function safeJoin(root, ...parts) {
  const resolved = path.resolve(root, ...parts);
  const normalizedRoot = path.resolve(root);
  if (resolved !== normalizedRoot && !resolved.startsWith(`${normalizedRoot}${path.sep}`)) {
    throw Object.assign(new Error("Unsafe path"), { statusCode: 400 });
  }
  return resolved;
}

function splitCommand(commandLine) {
  const parts = [];
  const re = /"([^"]*)"|'([^']*)'|([^\s]+)/g;
  let match;
  while ((match = re.exec(commandLine))) {
    parts.push(match[1] ?? match[2] ?? match[3]);
  }
  return parts;
}

function runCommand(command, args = [], options = {}) {
  const logger = getLogger();
  const timeoutMs = options.timeoutMs || 120000;
  const maxBuffer = options.maxBuffer || 96 * 1024 * 1024;
  const start = Date.now();
  const cmdStr = `${command} ${args.join(' ')}`.slice(0, 300);

  logger.info('runCommand start', { command: cmdStr, timeoutMs, cwd: options.cwd || process.cwd() });

  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: { ...process.env, ...(options.env || {}) },
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    const stdout = [];
    const stderr = [];
    let stdoutSize = 0;
    let stderrSize = 0;
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      child.kill("SIGKILL");
      settled = true;
      const dur = Date.now() - start;
      logger.error('runCommand timeout', { command: cmdStr, durationMs: dur });
      reject(Object.assign(new Error(`${command} timed out after ${timeoutMs}ms`), { statusCode: 504 }));
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      stdoutSize += chunk.length;
      if (stdoutSize <= maxBuffer) stdout.push(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderrSize += chunk.length;
      if (stderrSize <= maxBuffer) stderr.push(chunk);
    });
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const dur = Date.now() - start;
      logger.error('runCommand spawn error', { command: cmdStr, durationMs: dur, error: error.message });
      reject(error);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const dur = Date.now() - start;
      const result = {
        code,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8")
      };
      if (code === 0 || options.allowFailure) {
        logger.info('runCommand success', { command: cmdStr, durationMs: dur, code });
        resolve(result);
      } else {
        logger.error('runCommand failed', {
          command: cmdStr,
          durationMs: dur,
          code,
          stderrTail: result.stderr.slice(-1500)
        });
        const error = new Error(`${command} exited with code ${code}: ${result.stderr.slice(-2000)}`);
        error.result = result;
        reject(error);
      }
    });
  });
}

function streamFile(req, res, file, type = contentType(file)) {
  fs.stat(file, (error, stat) => {
    if (error) {
      sendJson(res, error.code === "ENOENT" ? 404 : 500, { error: error.message });
      return;
    }
    const range = req.headers.range;
    if (!range) {
      res.writeHead(200, {
        "content-type": type,
        "content-length": stat.size,
        "accept-ranges": "bytes"
      });
      fs.createReadStream(file).pipe(res);
      return;
    }

    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match) {
      res.writeHead(416, { "content-range": `bytes */${stat.size}` });
      res.end();
      return;
    }
    const start = match[1] ? Number(match[1]) : 0;
    const end = match[2] ? Number(match[2]) : stat.size - 1;
    if (Number.isNaN(start) || Number.isNaN(end) || start > end || end >= stat.size) {
      res.writeHead(416, { "content-range": `bytes */${stat.size}` });
      res.end();
      return;
    }
    res.writeHead(206, {
      "content-type": type,
      "content-length": end - start + 1,
      "content-range": `bytes ${start}-${end}/${stat.size}`,
      "accept-ranges": "bytes"
    });
    fs.createReadStream(file, { start, end }).pipe(res);
  });
}

module.exports = {
  clamp,
  contentType,
  createId,
  ensureDir,
  isSafeId,
  nowIso,
  parseJsonBody,
  readJson,
  readRequestBody,
  round,
  runCommand,
  safeJoin,
  sanitizeFileName,
  sendJson,
  sendText,
  slugify,
  splitCommand,
  streamFile,
  writeJson
};
