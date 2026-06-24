/**
 * Detailed timestamped logging system for FrameCut.
 * - Always logs to console with precise timestamps.
 * - Optionally writes to daily rotating log files in data/logs/.
 * - In-memory ring buffer of recent log entries for UI inspection (/api/logs).
 * - Structured data support.
 * - Levels: debug < info < warn < error (controlled by LOG_LEVEL env or setLevel()).
 *
 * Usage:
 *   const { logger } = require('./logger');
 *   logger.info('Server starting', { port: 5177 });
 *   logger.error('Precut failed', { itemId, tag, error: e.message, stack: e.stack });
 *   const recent = logger.getRecent(50);
 *
 * Env:
 *   LOG_LEVEL=debug|info|warn|error   (default: info)
 *   LOG_TO_FILE=1                     (default: 1, writes to data/logs/)
 *   LOG_MAX_BUFFER=500                (ring buffer size)
 */

const fs = require('fs');
const path = require('path');

const LOGS_DIR = path.resolve(__dirname, '..', '..', 'data', 'logs');

let currentLevel = (process.env.LOG_LEVEL || 'info').toLowerCase();
const LEVELS = { debug: 0, info: 1, warn: 2, error: 3 };
const MAX_BUFFER = parseInt(process.env.LOG_MAX_BUFFER || '500', 10);
const LOG_TO_FILE = process.env.LOG_TO_FILE !== '0';

let logBuffer = []; // [{ ts: '2026-...', level: 'INFO', message: '...', data?: any }]
let logStream = null;
let currentLogDate = null;

function getLevelNum(level) {
  return LEVELS[level] ?? 1;
}

function formatTimestamp() {
  const d = new Date();
  // High precision: ISO with ms
  return d.toISOString();
}

function formatForConsole(level, message, data) {
  const ts = formatTimestamp();
  const lvl = level.toUpperCase().padEnd(5);
  let line = `[${ts}] [${lvl}] ${message}`;
  if (data && Object.keys(data).length > 0) {
    try {
      // Compact but readable
      line += ' ' + JSON.stringify(data, (k, v) => {
        if (v instanceof Error) return { message: v.message, stack: v.stack };
        if (typeof v === 'string' && v.length > 500) return v.slice(0, 500) + '...';
        return v;
      });
    } catch (e) {
      line += ' [unserializable data]';
    }
  }
  return line;
}

function ensureLogFile() {
  if (!LOG_TO_FILE) return;
  const today = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
  if (today === currentLogDate && logStream) return;

  // Close old
  if (logStream) {
    try { logStream.end(); } catch {}
    logStream = null;
  }

  currentLogDate = today;
  const filename = `framecut-${today}.log`;
  const filepath = path.join(LOGS_DIR, filename);

  try {
    // Append mode, create if needed
    logStream = fs.createWriteStream(filepath, { flags: 'a' });
    // Write a startup marker
    const header = `\n=== Log started ${new Date().toISOString()} ===\n`;
    logStream.write(header);
  } catch (e) {
    // Fallback: console only if can't open file
    console.error('[logger] Failed to open log file', filepath, e.message);
    logStream = null;
  }
}

function writeToFile(line) {
  if (!LOG_TO_FILE || !logStream) return;
  try {
    logStream.write(line + '\n');
  } catch (e) {
    // ignore file write errors after initial
  }
}

function pushToBuffer(entry) {
  logBuffer.push(entry);
  if (logBuffer.length > MAX_BUFFER) {
    logBuffer.shift();
  }
}

function log(level, message, data = null) {
  const lvlNum = getLevelNum(level);
  const minNum = getLevelNum(currentLevel);
  if (lvlNum < minNum) return;

  const ts = formatTimestamp();
  const entry = { ts, level: level.toUpperCase(), message: String(message) };
  if (data && typeof data === 'object' && Object.keys(data).length > 0) {
    entry.data = data;
  }

  // Console
  const consoleLine = formatForConsole(level, message, data);
  if (lvlNum >= 2) { // warn/error to stderr
    console.error(consoleLine);
  } else {
    console.log(consoleLine);
  }

  // File
  writeToFile(consoleLine);

  // Buffer (for UI /api/logs)
  pushToBuffer(entry);
}

const logger = {
  debug(msg, data) { log('debug', msg, data); },
  info(msg, data) { log('info', msg, data); },
  warn(msg, data) { log('warn', msg, data); },
  error(msg, data) { log('error', msg, data); },

  /**
   * Get the most recent N log entries (newest last).
   */
  getRecent(limit = 100) {
    const n = Math.max(1, Math.min(limit, MAX_BUFFER));
    return logBuffer.slice(-n);
  },

  /**
   * Clear the in-memory buffer (does not affect files).
   */
  clearBuffer() {
    logBuffer = [];
  },

  setLevel(level) {
    const l = String(level || 'info').toLowerCase();
    if (LEVELS.hasOwnProperty(l)) {
      currentLevel = l;
      logger.info('Log level changed', { level: currentLevel });
    } else {
      logger.warn('Invalid log level, keeping current', { requested: level, current: currentLevel });
    }
  },

  getLevel() {
    return currentLevel;
  },

  /**
   * Initialize logging (create dir, first log file, etc.).
   * Call early in server startup.
   */
  init() {
    try {
      if (LOG_TO_FILE) {
        if (!fs.existsSync(LOGS_DIR)) {
          fs.mkdirSync(LOGS_DIR, { recursive: true });
        }
        ensureLogFile();
      }
      logger.info('Logging system initialized', {
        level: currentLevel,
        toFile: LOG_TO_FILE,
        logsDir: LOGS_DIR,
        bufferSize: MAX_BUFFER
      });
    } catch (e) {
      console.error('[logger] init failed', e);
    }
  }
};

// Auto-init on require (safe)
logger.init();

module.exports = { logger };
