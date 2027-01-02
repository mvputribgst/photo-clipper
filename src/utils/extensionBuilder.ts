import type { ShortcutBinding } from '../types.ts';
import { DEFAULT_SHORTCUTS, toChromeManifestShortcut } from './shortcuts.ts';

export interface ExtensionFileEntry {
  path: string;
  language: 'json' | 'javascript' | 'html' | 'css' | 'text';
  summary: string;
  content: string;
}

export interface ExtensionBuildOptions {
  shortcuts?: ShortcutBinding[];
  apiBaseUrl?: string;
  /** Server-only secret baked into downloaded ZIPs; never passed from client UI previews. */
  logIngestToken?: string;
}

export const EXTENSION_VERSION = '1.17.1';
export const DEFAULT_EXTENSION_API_URL = 'https://photoclipper-739795916310.asia-south1.run.app';

/**
 * Validate and sanitize optional backend base URL baked into the extension defaults.
 * Allows only https:// or http://localhost / http://127.0.0.1 URLs.
 */
export function sanitizeExtensionApiUrl(rawUrl?: string): string {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    const isHttps = parsed.protocol === 'https:';
    const isLocalHttp =
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
    if (!isHttps && !isLocalHttp) return '';
    return parsed.origin;
  } catch {
    return '';
  }
}

export function generateExtensionFiles(options: ExtensionBuildOptions = {}): ExtensionFileEntry[] {
  const shortcuts = options.shortcuts?.length ? options.shortcuts : DEFAULT_SHORTCUTS;
  const apiBaseUrl = sanitizeExtensionApiUrl(options.apiBaseUrl) || DEFAULT_EXTENSION_API_URL;
  const bakedLogToken = typeof options.logIngestToken === 'string' ? options.logIngestToken.trim() : '';

  const cropShortcut =
    shortcuts.find((s) => s.id === 'crop_and_describe')?.combo ?? '1';
  const cropOnlyShortcut =
    shortcuts.find((s) => s.id === 'crop_only')?.combo ?? '2';
  const descShortcut =
    shortcuts.find((s) => s.id === 'describe_only')?.combo ?? '3';
  const manifestCropShortcut = toChromeManifestShortcut(cropShortcut, 'crop_and_describe');
  const manifestCropOnlyShortcut = toChromeManifestShortcut(cropOnlyShortcut, 'crop_only');
  const manifestDescShortcut = toChromeManifestShortcut(descShortcut, 'describe_only');

  const manifestObj = {
    manifest_version: 3,
    name: 'PhotoClipper — Auto Crop Google Photos',
    version: EXTENSION_VERSION,
    description:
      'Potong otomatis hasil screenshot Instagram, Facebook, TikTok, X (Twitter), dan Tinder langsung di Google Photos beserta deskripsi akun otomatis.',
    permissions: ['activeTab', 'storage', 'scripting', 'offscreen'],
    content_security_policy: {
      extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
    },
    host_permissions: [
      '<all_urls>',
      'https://photos.google.com/*',
      ...(apiBaseUrl ? [`${apiBaseUrl}/*`] : []),
    ],
    action: {
      default_title: `PhotoClipper v${EXTENSION_VERSION} — Siap di Google Photos`,
      default_popup: 'popup.html',
      default_icon: {
        '16': 'icons/icon16.png',
        '48': 'icons/icon48.png',
        '128': 'icons/icon128.png',
      },
    },
    icons: {
      '16': 'icons/icon16.png',
      '48': 'icons/icon48.png',
      '128': 'icons/icon128.png',
    },
    background: {
      service_worker: 'background.js',
    },
    content_scripts: [
      {
        matches: ['https://photos.google.com/*'],
        js: ['logger.js', 'crop-engine.js', 'content.js'],
        run_at: 'document_idle',
      },
    ],
    options_page: 'options.html',
    commands: {
      crop_and_describe: {
        suggested_key: {
          default: manifestCropShortcut,
        },
        description: 'Crop screenshot & isi deskripsi akun otomatis di Google Photos',
      },
      crop_only: {
        suggested_key: {
          default: manifestCropOnlyShortcut,
        },
        description: 'Crop area foto saja (Instagram, TikTok, Story, X, dll) tanpa deskripsi',
      },
      describe_only: {
        suggested_key: {
          default: manifestDescShortcut,
        },
        description: 'Isi kolom Tambahkan deskripsi akun Instagram/Facebook saja',
      },
    },
  };

  const defaultShortcutMap: Record<string, string> = {};
  for (const s of shortcuts) {
    defaultShortcutMap[s.id] = s.combo;
  }

  const loggerJs = `// PhotoClipper v${EXTENSION_VERSION} — Adaptive Tiered Activity Logger + Privacy Scrubber + Auto Server Sync
// Clean successful runs are compacted into 1 concise summary entry (~1 KB) and synced automatically.
// Failed runs (ERROR) and user-corrected runs (FEEDBACK) retain full forensic logs + blurred preview.
// All sensitive PII (Google Account, emails, real @handles, photo IDs, filename timestamps) is scrubbed in-browser.
(function initPhotoClipperLogger(globalScope) {
  const LOG_KEY = 'photocropper_gp_logs';
  const MAX_LOGS = 800;
  const KNOWN_APP_TOKENS = new Set([
    'screenshot', 'screenshots', 'img', 'pxl', 'photo', 'pic', 'capture', 'screen',
    'instagram', 'ig', 'facebook', 'fb', 'katana', 'lite', 'tiktok', 'musically', 'trill',
    'twitter', 'x', 'tinder', 'threads', 'barcelona', 'pinterest', 'whatsapp', 'telegram',
    'chrome', 'brave', 'android', 'ios', 'com', 'app', 'feed', 'story', 'reels', 'post',
    'dark', 'light', 'crop', 'cropped', 'edited', 'original'
  ]);

  function fnv1aHex(input) {
    let hash = 0x811c9dc5;
    for (let i = 0; i < input.length; i++) {
      hash ^= input.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, '0').slice(0, 6);
  }

  function hashAnonymousHandle(raw) {
    const cleaned = String(raw || '').trim();
    if (!cleaned) return '';
    if (/^@?user_[0-9a-f]{4,8}(?:\\s*\\(\\d+ch\\))?$/i.test(cleaned)) {
      return cleaned.startsWith('@') ? cleaned : '@' + cleaned;
    }
    const withoutAt = cleaned.replace(/^@+/, '');
    if (!withoutAt) return '';
    return '@user_' + fnv1aHex(withoutAt.toLowerCase()) + ' (' + withoutAt.length + 'ch)';
  }

  function sanitizeScreenshotFileName(fileName) {
    const raw = String(fileName || '').trim();
    if (!raw) return '';
    const base = raw.split(/[\\\\/]/).pop() || raw;
    const dotIdx = base.lastIndexOf('.');
    const ext = dotIdx > 0 && dotIdx >= base.length - 6 ? base.slice(dotIdx).toLowerCase().replace(/[^.a-z0-9]/g, '') : '';
    const stem = dotIdx > 0 && ext ? base.slice(0, dotIdx) : base;
    let masked = stem
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}/gi, '[EMAIL]')
      .replace(/(?<![A-Za-z0-9])AF1Qip[A-Za-z0-9_-]{8,}(?![A-Za-z0-9])/g, '[PHOTO_ID]')
      .replace(/(?<![A-Za-z0-9])20\\d{2}[-_.]?\\d{2}[-_.]?\\d{2}(?:[-_.T ]?\\d{2}[-_.]?\\d{2}[-_.]?\\d{2}(?:[-_.]?\\d{1,4})?)?(?![A-Za-z0-9])/g, '[TS]')
      .replace(/(?<![A-Za-z0-9])\\d{6,}(?![A-Za-z0-9])/g, '[TS]')
      .replace(/(?<![A-Za-z0-9])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![A-Za-z0-9])/gi, '[ID]');
    const parts = masked.split(/([_\\-\\s]+)/);
    const safeParts = parts.map((part) => {
      if (!part || /^[_\\-\\s]+$/.test(part)) return part;
      if (/^\\[(TS|ID|EMAIL|PHOTO_ID|NAME)\\]$/.test(part)) return part;
      if (/^\\d{1,5}$/.test(part)) return '[N]';
      if (part.includes('.')) {
        const hasKnown = part.split('.').some((t) => KNOWN_APP_TOKENS.has(t.toLowerCase()));
        return hasKnown ? part : '[TOKEN]';
      }
      if (KNOWN_APP_TOKENS.has(part.toLowerCase())) return part;
      if (part.length <= 3 && /^[a-zA-Z0-9]+$/.test(part)) return part;
      return '[NAME]';
    });
    const joined = safeParts.join('').replace(/\\[TS\\](?:[_\\-\\s]+\\[TS\\])+/g, '[TS]').replace(/_+$/g, '').slice(0, 110);
    return (joined || 'file') + ext;
  }

  function scrubSensitiveText(str) {
    if (typeof str !== 'string' || !str) return str;
    let out = str
      .replace(/(Akun Google|Google Account)[ \\t]*:[ \\t]*(?:\\[AKUN_DISENSOR\\]|[^,\\n|;()]{1,80}\\([^)\\n]{1,80}\\)|(?:(?!https?:\\/\\/)[^,\\n|;]){1,80})/gi, '$1: [AKUN_DISENSOR]')
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}/gi, '[EMAIL_DISENSOR]')
      .replace(/https?:\\/\\/photos\\.google\\.com\\/[^\\s"'<>)]+/gi, 'https://photos.google.com/photo/[PHOTO_ID]')
      .replace(/(?<![A-Za-z0-9])AF1Qip[A-Za-z0-9_-]{8,}(?![A-Za-z0-9])/g, '[PHOTO_ID]');
    out = out.replace(/https?:\\/\\/[^\\s"'<>)]+/gi, (match) => {
      if (/^https?:\\/\\/photos\\.google\\.com\\/photo\\/\\[PHOTO_ID\\]/i.test(match)) return match;
      if (/\\/api\\/(analyze-screenshot|health|logs)/i.test(match)) {
        const apiPart = (match.match(/\\/api\\/[a-z0-9/_-]+/i) || ['/api/[ENDPOINT]'])[0];
        return '[API_HOST]' + apiPart;
      }
      return '[URL_DISENSOR]';
    });
    out = out.replace(/\\b(Instagram|Facebook|TikTok|Threads|Tinder)\\s*:\\s*([^\\n|;,()[\\]{}]{2,48})/gi, (_m, plat, acct) => {
      const trimmed = String(acct || '').trim();
      if (/^@?user_[0-9a-f]{4,8}/i.test(trimmed) || trimmed.startsWith('[')) return plat + ': ' + trimmed;
      return plat + ': ' + hashAnonymousHandle(trimmed);
    });
    out = out.replace(/(?<![A-Za-z0-9._%+-])@([A-Za-z0-9._]{2,32})/g, (full, handle) => {
      if (/^user_[0-9a-f]{4,8}$/i.test(handle)) return full;
      return hashAnonymousHandle(handle);
    });
    out = out.replace(/\\b(?:Screenshot|IMG|PXL)[-_][^\\s"'<>|;,]{6,90}\\.(?:jpe?g|png|webp)\\b/gi, (m) => sanitizeScreenshotFileName(m));
    return out;
  }

  function scrubSensitiveData(value, depth = 0, keyName = '') {
    if (value == null || depth > 6) return value;
    const lk = String(keyName || '').toLowerCase();
    if (typeof value === 'string') {
      if (lk === 'blurredpreviewdataurl' || lk === 'comparisonthumbdataurl') {
        return /^data:image\\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(value) && value.length <= 90000 ? value : '';
      }
      if (lk === 'filename' || lk === 'file_name') return sanitizeScreenshotFileName(value);
      if (lk === 'accountname' || lk === 'username' || lk === 'cleanaccount' || lk === 'handle') {
        return value.trim() ? hashAnonymousHandle(value) : '';
      }
      if (value.startsWith('data:image/')) return value.length <= 90000 ? value : '';
      return scrubSensitiveText(value);
    }
    if (Array.isArray(value)) {
      return value.slice(0, 60).map((item) => scrubSensitiveData(item, depth + 1, keyName));
    }
    if (typeof value === 'object') {
      const out = {};
      const keys = Object.keys(value).slice(0, 40);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        const kl = k.toLowerCase();
        if (kl.includes('token') || kl.includes('secret') || kl.includes('cookie') || k === 'imageBase64') continue;
        out[k] = scrubSensitiveData(value[k], depth + 1, k);
      }
      return out;
    }
    return value;
  }

  function notifyBackgroundServerSync(payload) {
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
        chrome.runtime.sendMessage({ type: 'PHOTOCLIPPER_QUEUE_SERVER_LOG', entry: payload }, () => {
          void chrome.runtime.lastError;
        });
      }
    } catch (_err) {
      // Never block user workflow on telemetry transport errors
    }
  }

  function trimAndCapLogs(list) {
    let thumbCount = 0;
    return list.slice(0, MAX_LOGS).map((item) => {
      if (item && item.details && (typeof item.details.comparisonThumbDataUrl === 'string' || typeof item.details.blurredPreviewDataUrl === 'string')) {
        thumbCount += 1;
        if (thumbCount > 20) {
          const copy = Object.assign({}, item.details);
          delete copy.comparisonThumbDataUrl;
          delete copy.blurredPreviewDataUrl;
          return Object.assign({}, item, { details: copy });
        }
      }
      return item;
    });
  }

  async function appendLog(entry) {
    const record = {
      id: 'log_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
      timestamp: new Date().toISOString(),
      runId: entry.runId || undefined,
      level: entry.level || 'INFO',
      stage: entry.stage || 'INIT',
      message: scrubSensitiveText(String(entry.message || '')),
      durationMs: typeof entry.durationMs === 'number' ? entry.durationMs : undefined,
      errorCode: entry.errorCode || undefined,
      details: entry.details ? scrubSensitiveData(entry.details) : undefined,
    };
    try {
      const prefix = '[PhotoClipper][' + record.level + '][' + record.stage + ']' + (record.runId ? '[' + record.runId + ']' : '');
      if (record.level === 'ERROR') {
        console.error(prefix, record.message, record.details || '');
      } else if (record.level === 'WARN') {
        console.warn(prefix, record.message, record.details || '');
      } else {
        console.log(prefix, record.message, record.details || '');
      }
      const store = await chrome.storage.local.get(LOG_KEY);
      const list = Array.isArray(store[LOG_KEY]) ? store[LOG_KEY] : [];
      list.unshift(record);
      await chrome.storage.local.set({ [LOG_KEY]: trimAndCapLogs(list) });

      // Automatically sync ERROR and FEEDBACK full bundles to server (with blurred preview only)
      if (record.stage === 'FEEDBACK') {
        const fb = (record.details && record.details.feedback) || {};
        const fbCtx = fb.context || {};
        const blurredPreview = (record.details && record.details.blurredPreviewDataUrl) || '';
        const cleanDetails = Object.assign({}, record.details || {});
        delete cleanDetails.comparisonThumbDataUrl;
        delete cleanDetails.blurredPreviewDataUrl;
        notifyBackgroundServerSync({
          clientLogId: record.id,
          category: 'feedback_bundle',
          level: 'WARN',
          stage: 'FEEDBACK',
          message: record.message,
          platform: fbCtx.platform || 'unknown',
          sourceApp: fbCtx.sourceApp || fbCtx.platform || 'unknown',
          engine: fbCtx.engine || 'unknown',
          mode: fbCtx.mode || 'feedback',
          durationMs: record.durationMs || 0,
          clientTimestamp: record.timestamp,
          summaryMetrics: {
            iou: fb.iou,
            maxEdgeDeltaPct: fb.deltas && fb.deltas.maxEdgeDeltaPct,
            stageBlame: fb.stageBlame,
            extensionBox: fb.extensionBox,
            userBox: fb.userBox,
            userTags: fb.userTags,
            theme: fbCtx.theme,
            imageWidth: fbCtx.imageWidth,
            imageHeight: fbCtx.imageHeight,
            fileName: fbCtx.fileName,
          },
          details: cleanDetails,
          blurredPreviewDataUrl: blurredPreview,
        });
      } else if (record.level === 'ERROR') {
        const runTrail = record.runId
          ? list.filter((it) => it && it.runId === record.runId).slice(0, 25).reverse().map((it) => ({
              t: it.timestamp,
              level: it.level,
              stage: it.stage,
              msg: it.message,
              dur: it.durationMs,
              err: it.errorCode,
            }))
          : [];
        const det = record.details || {};
        notifyBackgroundServerSync({
          clientLogId: record.id,
          category: 'error_bundle',
          level: 'ERROR',
          stage: record.stage || 'ERROR',
          message: record.message,
          platform: det.platform || 'unknown',
          sourceApp: det.sourceApp || det.platform || 'unknown',
          engine: det.engine || 'unknown',
          mode: det.mode || 'unknown',
          errorCode: record.errorCode || '',
          durationMs: record.durationMs || 0,
          clientTimestamp: record.timestamp,
          summaryMetrics: {
            errorCode: record.errorCode || '',
            stage: record.stage,
            fileName: det.fileName,
          },
          details: Object.assign({}, det, runTrail.length > 0 ? { runSteps: runTrail } : {}),
          blurredPreviewDataUrl: '',
        });
      }
    } catch (err) {
      console.warn('[PhotoClipper] Gagal menyimpan log:', err);
    }
    return record;
  }

  async function getLogs() {
    const store = await chrome.storage.local.get(LOG_KEY);
    return Array.isArray(store[LOG_KEY]) ? store[LOG_KEY] : [];
  }

  async function getRunLogs(runId) {
    if (!runId) return [];
    const list = await getLogs();
    return list.filter((item) => item && item.runId === runId).reverse();
  }

  /**
   * Collapses all intermediate logs of a clean successful run into 1 concise summary entry
   * and syncs a compact payload automatically to the server.
   */
  async function compactRunLogs(runId, summaryEntry) {
    if (!runId || !summaryEntry) return { compacted: false, removedCount: 0 };
    try {
      const store = await chrome.storage.local.get(LOG_KEY);
      const list = Array.isArray(store[LOG_KEY]) ? store[LOG_KEY] : [];
      const runItems = list.filter((item) => item && item.runId === runId);
      const hasProblemOrFeedback = runItems.some(
        (item) => item.level === 'ERROR' || item.level === 'WARN' || item.stage === 'FEEDBACK'
      );
      if (hasProblemOrFeedback) {
        return { compacted: false, removedCount: 0, reason: 'retained_full_due_to_warn_error_or_feedback' };
      }

      const record = {
        id: 'log_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
        timestamp: new Date().toISOString(),
        runId,
        level: summaryEntry.level || 'SUCCESS',
        stage: summaryEntry.stage || 'BADGE',
        message: scrubSensitiveText(String(summaryEntry.message || '')),
        durationMs: typeof summaryEntry.durationMs === 'number' ? summaryEntry.durationMs : undefined,
        details: summaryEntry.details ? scrubSensitiveData(summaryEntry.details) : undefined,
      };
      const others = list.filter((item) => !item || item.runId !== runId);
      others.unshift(record);
      await chrome.storage.local.set({ [LOG_KEY]: trimAndCapLogs(others) });
      console.log('[PhotoClipper][SUCCESS][BADGE][' + runId + ']', record.message, record.details || '');

      const det = record.details || {};
      notifyBackgroundServerSync({
        clientLogId: record.id,
        category: 'compact_success',
        level: 'SUCCESS',
        stage: 'SUMMARY',
        message: record.message,
        platform: det.platform || 'unknown',
        sourceApp: det.sourceApp || det.platform || 'unknown',
        engine: det.engine || 'unknown',
        mode: det.mode || 'unknown',
        durationMs: record.durationMs || 0,
        clientTimestamp: record.timestamp,
        summaryMetrics: {
          cropBox: det.cropBox || det.finalCropBox || det.actualBox,
          confidence: det.confidence,
          theme: det.theme,
          alreadyClean: det.alreadyClean,
          fileName: det.fileName,
        },
        details: det,
        blurredPreviewDataUrl: '',
      });

      return { compacted: true, removedCount: runItems.length, record };
    } catch (err) {
      console.warn('[PhotoClipper] Gagal meringkas log run:', err);
      return { compacted: false, removedCount: 0, error: String(err) };
    }
  }

  async function clearLogs() {
    await chrome.storage.local.set({ [LOG_KEY]: [] });
  }

  globalScope.PhotoClipperLogger = {
    appendLog,
    getLogs,
    getRunLogs,
    compactRunLogs,
    clearLogs,
    scrubSensitiveText,
    scrubSensitiveData,
    sanitizeScreenshotFileName,
    hashAnonymousHandle,
    LOG_KEY,
  };
})(typeof self !== 'undefined' ? self : window);
`;

  const cropEngineJs = `// PhotoClipper v${EXTENSION_VERSION} — Deterministic Screenshot Crop & Editor Frame Detector
(function initCropEngine(globalScope) {
  /**
   * Detects the actual rendered photo rectangle inside a dark pillarboxed/letterboxed
   * Google Photos editor <canvas> (e.g., a 350x620 portrait phone screenshot centered inside
   * a 1006x623 dark editor canvas).
   */
  function detectRenderedFrameInViewportRGBA(data, width, height) {
    if (width < 40 || height < 40 || data.length < width * height * 4) {
      return { found: false, rect: { x: 0, y: 0, width, height }, backdropRgb: [0, 0, 0] };
    }

    // Sample extreme corners (top-left, top-right, bottom-left, bottom-right) to identify editor dark backdrop
    const corners = [
      [2, 2],
      [width - 3, 2],
      [2, height - 3],
      [width - 3, height - 3],
      [2, Math.floor(height / 2)],
      [width - 3, Math.floor(height / 2)],
    ];
    let sr = 0, sg = 0, sb = 0;
    for (const [cx, cy] of corners) {
      const i = (cy * width + cx) * 4;
      sr += data[i]; sg += data[i + 1]; sb += data[i + 2];
    }
    const bgR = Math.round(sr / corners.length);
    const bgG = Math.round(sg / corners.length);
    const bgB = Math.round(sb / corners.length);
    const bgLuma = 0.299 * bgR + 0.587 * bgG + 0.114 * bgB;

    const isDifferentFromBackdrop = (x, y) => {
      const i = (y * width + x) * 4;
      const dr = Math.abs(data[i] - bgR);
      const dg = Math.abs(data[i + 1] - bgG);
      const db = Math.abs(data[i + 2] - bgB);
      return (dr + dg + db) > 22;
    };

    const rowStep = Math.max(1, Math.floor(height / 140));
    const colStep = Math.max(1, Math.floor(width / 140));

    let left = 0;
    let right = width - 1;
    let top = 0;
    let bottom = height - 1;

    const colHasContent = (x) => {
      let diff = 0, total = 0;
      for (let y = 0; y < height; y += rowStep) {
        if (isDifferentFromBackdrop(x, y)) diff++;
        total++;
      }
      return (diff / Math.max(1, total)) > 0.08;
    };

    const rowHasContent = (y) => {
      let diff = 0, total = 0;
      for (let x = left; x <= right; x += colStep) {
        if (isDifferentFromBackdrop(x, y)) diff++;
        total++;
      }
      return (diff / Math.max(1, total)) > 0.08;
    };

    while (left < width * 0.45 && !colHasContent(left)) left++;
    while (right > width * 0.55 && !colHasContent(right)) right--;
    while (top < height * 0.4 && !rowHasContent(top)) top++;
    while (bottom > height * 0.6 && !rowHasContent(bottom)) bottom--;

    const fw = Math.max(1, right - left + 1);
    const fh = Math.max(1, bottom - top + 1);
    const trimmedHoriz = left > width * 0.03 || (width - 1 - right) > width * 0.03;
    const trimmedVert = top > height * 0.03 || (height - 1 - bottom) > height * 0.03;

    return {
      found: bgLuma < 55 && (trimmedHoriz || trimmedVert) && fw >= width * 0.18 && fh >= height * 0.2,
      backdropRgb: [bgR, bgG, bgB],
      rect: { x: left, y: top, width: fw, height: fh },
      normalized: {
        x: Number((left / width).toFixed(4)),
        y: Number((top / height).toFixed(4)),
        width: Number((fw / width).toFixed(4)),
        height: Number((fh / height).toFixed(4)),
      },
    };
  }

  function detectPhotoBoundsFromRGBA(data, width, height) {
    if (width < 40 || height < 40 || data.length < width * height * 4) {
      return {
        isSocialScreenshot: false,
        hasTrimmableBorder: false,
        cropBox: { x: 0, y: 0, width: 1, height: 1 },
        theme: 'light',
        confidence: 0,
        borderUniformity: 0,
        topBarRatio: 0,
        bottomBarRatio: 0,
        bgRgb: [0, 0, 0],
        reasoning: 'Resolusi gambar terlalu kecil untuk dianalisis.',
      };
    }

    const topSamples = [];
    const botSamples = [];
    const sampleBand = Math.max(2, Math.floor(height * 0.035));
    const stepX = Math.max(1, Math.floor(width / 60));

    for (let y = 0; y < sampleBand; y++) {
      for (let x = 0; x < width; x += stepX) {
        const i = (y * width + x) * 4;
        topSamples.push([data[i], data[i + 1], data[i + 2]]);
      }
    }
    for (let y = height - sampleBand; y < height; y++) {
      for (let x = 0; x < width; x += stepX) {
        const i = (y * width + x) * 4;
        botSamples.push([data[i], data[i + 1], data[i + 2]]);
      }
    }

    const avgBand = (arr) => {
      let r = 0, g = 0, b = 0;
      for (const p of arr) { r += p[0]; g += p[1]; b += p[2]; }
      const n = Math.max(1, arr.length);
      return [r / n, g / n, b / n];
    };
    const bandUniformity = (arr, ref) => {
      let m = 0;
      for (const p of arr) {
        if (Math.abs(p[0] - ref[0]) + Math.abs(p[1] - ref[1]) + Math.abs(p[2] - ref[2]) <= 75) m++;
      }
      return m / Math.max(1, arr.length);
    };

    const topBg = avgBand(topSamples);
    const botBg = avgBand(botSamples);
    const topUnif = bandUniformity(topSamples, topBg);
    const botUnif = bandUniformity(botSamples, botBg);
    const splitBands = (Math.abs(topBg[0] - botBg[0]) + Math.abs(topBg[1] - botBg[1]) + Math.abs(topBg[2] - botBg[2])) > 72;

    const borderSamples = topSamples.concat(botSamples);
    const combinedBg = avgBand(borderSamples);
    const bgR = splitBands ? (topUnif >= botUnif ? topBg[0] : botBg[0]) : combinedBg[0];
    const bgG = splitBands ? (topUnif >= botUnif ? topBg[1] : botBg[1]) : combinedBg[1];
    const bgB = splitBands ? (topUnif >= botUnif ? topBg[2] : botBg[2]) : combinedBg[2];
    const theme = (0.299 * bgR + 0.587 * bgG + 0.114 * bgB) < 110 ? 'dark' : 'light';

    const combinedUnif = bandUniformity(borderSamples, combinedBg);
    const borderUniformity = splitBands ? Math.max(combinedUnif, topUnif, botUnif) : combinedUnif;

    const matchesBg = (r, g, b, tol) => {
      if (Math.abs(r - bgR) + Math.abs(g - bgG) + Math.abs(b - bgB) <= tol) return true;
      if (splitBands && topUnif >= 0.65 && Math.abs(r - topBg[0]) + Math.abs(g - topBg[1]) + Math.abs(b - topBg[2]) <= tol) return true;
      if (splitBands && botUnif >= 0.65 && Math.abs(r - botBg[0]) + Math.abs(g - botBg[1]) + Math.abs(b - botBg[2]) <= tol) return true;
      return false;
    };

    const rowIsPhoto = new Uint8Array(height);
    const rowBgRatio = new Float32Array(height);
    const rowTightBgRatio = new Float32Array(height);
    const rowAvgSat = new Float32Array(height);
    const rowAvgGrad = new Float32Array(height);
    const rowChromaRatio = new Float32Array(height);
    const rowMidToneRatio = new Float32Array(height);
    const colStep = Math.max(1, Math.floor(width / 120));
    const centerLeft = Math.floor(width * 0.22);
    const centerRight = Math.ceil(width * 0.78);

    for (let y = 0; y < height; y++) {
      let bgHits = 0, tightBgHits = 0, chromaHits = 0, midToneHits = 0, centerBgHits = 0, centerSampled = 0, sampled = 0, gradSum = 0, satSum = 0, prevLuma = -1;
      for (let x = 0; x < width; x += colStep) {
        const i = (y * width + x) * 4;
        const r = data[i], g = data[i + 1], b = data[i + 2];
        const isBg = matchesBg(r, g, b, 42);
        const isTightBg = matchesBg(r, g, b, 15);
        if (isBg) bgHits++;
        else midToneHits++;
        if (isTightBg) tightBgHits++;
        if (x >= centerLeft && x <= centerRight) {
          if (isBg) centerBgHits++;
          centerSampled++;
        }
        const luma = 0.299 * r + 0.587 * g + 0.114 * b;
        const sat = Math.max(r, g, b) - Math.min(r, g, b);
        satSum += sat;
        if (!isTightBg && sat >= 16) chromaHits++;
        if (prevLuma >= 0) gradSum += Math.abs(luma - prevLuma);
        prevLuma = luma;
        sampled++;
      }
      const bgRatio = bgHits / Math.max(1, sampled);
      const tightBgRatio = tightBgHits / Math.max(1, sampled);
      const chromaRatio = chromaHits / Math.max(1, sampled);
      const midToneRatio = midToneHits / Math.max(1, sampled);
      const centerBgRatio = centerBgHits / Math.max(1, centerSampled);
      const avgGrad = gradSum / Math.max(1, sampled - 1);
      const avgSat = satSum / Math.max(1, sampled);
      rowBgRatio[y] = bgRatio;
      rowTightBgRatio[y] = tightBgRatio;
      rowAvgSat[y] = avgSat;
      rowAvgGrad[y] = avgGrad;
      rowChromaRatio[y] = chromaRatio;
      rowMidToneRatio[y] = midToneRatio;
      if (bgRatio < 0.58 || (bgRatio < 0.72 && avgGrad > 9) || (centerBgRatio < 0.36 && bgRatio < 0.80)) {
        rowIsPhoto[y] = 1;
      }
    }

    let bestStart = 0, bestEnd = 0, curStart = -1, gap = 0;
    const maxGap = Math.max(2, Math.floor(height * 0.008));

    for (let y = 0; y < height; y++) {
      if (rowIsPhoto[y] === 1) {
        if (curStart === -1) curStart = y;
        gap = 0;
      } else if (curStart !== -1) {
        gap++;
        if (gap > maxGap) {
          const curEnd = y - gap;
          if (curEnd - curStart > bestEnd - bestStart) {
            bestStart = curStart; bestEnd = curEnd;
          }
          curStart = -1; gap = 0;
        }
      }
    }
    if (curStart !== -1) {
      const curEnd = height - 1 - gap;
      if (curEnd - curStart > bestEnd - bestStart) {
        bestStart = curStart; bestEnd = curEnd;
      }
    }

    while (bestStart < bestEnd && rowIsPhoto[bestStart] === 0) bestStart++;
    while (bestEnd > bestStart && rowIsPhoto[bestEnd] === 0) bestEnd--;

    // 3a. Low-contrast similar-color photo edge recovery (e.g. dark indoor/night/vignette photo on dark UI)
    const maxRecoverPx = Math.max(8, Math.floor(height * 0.145));
    const isPureFlatUiRow = (ry) =>
      ry < 0 || ry >= height || (rowTightBgRatio[ry] >= 0.86 && rowAvgGrad[ry] < 2.2 && rowChromaRatio[ry] < 0.05);
    const isFlatDividerRow = (ry) =>
      ry >= 0 && ry < height && rowAvgGrad[ry] < 0.45 && rowAvgSat[ry] < 3.5 && rowChromaRatio[ry] < 0.02;
    const isSubtlePhotoEdgeRow = (ry) =>
      ry >= 0 &&
      ry < height &&
      !isPureFlatUiRow(ry) &&
      !isFlatDividerRow(ry) &&
      (
        (rowTightBgRatio[ry] < 0.78 && (rowAvgGrad[ry] >= 1.4 || rowAvgSat[ry] >= 5.5 || rowBgRatio[ry] < 0.86)) ||
        (rowTightBgRatio[ry] < 0.86 && (rowChromaRatio[ry] >= 0.08 || (rowMidToneRatio[ry] >= 0.12 && rowAvgGrad[ry] >= 1.8)))
      );

    let recoveredTop = 0;
    while (
      bestStart > 2 &&
      recoveredTop < maxRecoverPx &&
      isSubtlePhotoEdgeRow(bestStart - 1) &&
      !(isPureFlatUiRow(bestStart - 1) && isPureFlatUiRow(bestStart - 2))
    ) {
      bestStart--;
      recoveredTop++;
    }
    let recoveredBottom = 0;
    while (
      bestEnd < height - 3 &&
      recoveredBottom < maxRecoverPx &&
      isSubtlePhotoEdgeRow(bestEnd + 1) &&
      !(isPureFlatUiRow(bestEnd + 1) && isPureFlatUiRow(bestEnd + 2))
    ) {
      bestEnd++;
      recoveredBottom++;
    }

    // 3b. Instagram Story & TikTok LIVE bottom comment/reply pill guard (separated OR overlapping white stroke)
    if (bestEnd >= Math.floor(height * 0.8) && bestEnd - bestStart >= Math.floor(height * 0.35)) {
      const scanUpLimit = Math.max(bestStart + 20, bestEnd - Math.floor(height * 0.14));
      let sepRun = 0;
      let sepTopY = -1;
      for (let y = bestEnd; y >= scanUpLimit; y--) {
        if (rowBgRatio[y] >= 0.78) {
          sepRun++;
          if (sepRun >= 2) sepTopY = y;
        } else if (sepTopY !== -1) {
          let belowBgSum = 0, belowSatSum = 0, belowCount = 0;
          for (let by = sepTopY; by <= bestEnd; by++) {
            belowBgSum += rowBgRatio[by];
            belowSatSum += rowAvgSat[by];
            belowCount++;
          }
          const belowAvgBg = belowBgSum / Math.max(1, belowCount);
          const belowAvgSat = belowSatSum / Math.max(1, belowCount);
          const belowSpanRatio = belowCount / Math.max(1, height);
          const photoAbove = y >= bestStart + 10 && rowBgRatio[y] < 0.6;
          if (photoAbove && belowSpanRatio <= 0.14 && (belowAvgBg >= 0.42 || belowAvgSat <= 18)) {
            bestEnd = y;
          }
          break;
        } else {
          sepRun = 0;
        }
      }
      while (bestEnd > bestStart && rowIsPhoto[bestEnd] === 0 && !isSubtlePhotoEdgeRow(bestEnd)) bestEnd--;

      // Overlapping bright horizontal pill-stroke detector (e.g. IG Story white "Kirim pesan" pill straddling bottom photo)
      if (bestEnd >= Math.floor(height * 0.83)) {
        const pillYMin = Math.max(bestStart + 30, Math.floor(height * 0.79));
        const pillYMax = Math.min(bestEnd - 4, Math.floor(height * 0.94));
        const pillXStart = Math.floor(width * 0.06);
        const pillXEnd = Math.floor(width * 0.76);
        const pillScanStep = Math.max(1, Math.floor((pillXEnd - pillXStart) / 90));
        const requiredRunSamples = Math.max(10, Math.floor((width * 0.34) / pillScanStep));

        const rowHasBrightThinStroke = (ry) => {
          if (ry < 3 || ry >= height - 3) return false;
          let curRun = 0;
          let maxRun = 0;
          for (let px = pillXStart; px <= pillXEnd; px += pillScanStep) {
            const idx = (ry * width + px) * 4;
            const r = data[idx], g = data[idx + 1], b = data[idx + 2];
            const luma = 0.299 * r + 0.587 * g + 0.114 * b;
            const sat = Math.max(r, g, b) - Math.min(r, g, b);
            const iUp = ((ry - 3) * width + px) * 4;
            const iDn = ((ry + 3) * width + px) * 4;
            const rUp = data[iUp], gUp = data[iUp + 1], bUp = data[iUp + 2];
            const rDn = data[iDn], gDn = data[iDn + 1], bDn = data[iDn + 2];
            const lUp = 0.299 * rUp + 0.587 * gUp + 0.114 * bUp;
            const lDn = 0.299 * rDn + 0.587 * gDn + 0.114 * bDn;
            const rgbDiffUp = Math.abs(r - rUp) + Math.abs(g - gUp) + Math.abs(b - bUp);
            const rgbDiffDn = Math.abs(r - rDn) + Math.abs(g - gDn) + Math.abs(b - bDn);
            const isStrokePx =
              luma >= 155 && sat <= 40 &&
              ((luma - lUp >= 20 && luma - lDn >= 18) ||
                (luma >= 205 && sat <= 24 && rgbDiffUp >= 36 && rgbDiffDn >= 36));
            if (isStrokePx) {
              curRun++;
              if (curRun > maxRun) maxRun = curRun;
            } else {
              curRun = 0;
            }
          }
          return maxRun >= requiredRunSamples;
        };

        for (let py = pillYMin; py <= pillYMax; py++) {
          if (rowHasBrightThinStroke(py)) {
            let hasBottomPillEvidence = false;
            const lowMin = Math.min(height - 4, py + Math.max(14, Math.floor(height * 0.03)));
            const lowMax = Math.min(height - 4, py + Math.max(36, Math.floor(height * 0.09)));
            for (let ly = lowMin; ly <= lowMax; ly++) {
              if (rowHasBrightThinStroke(ly)) {
                hasBottomPillEvidence = true;
                break;
              }
            }
            if (!hasBottomPillEvidence) {
              let darkNavHits = 0, navCount = 0;
              for (let ny = Math.min(height - 1, py + Math.floor(height * 0.05)); ny < height; ny++) {
                if (rowBgRatio[ny] >= 0.55) darkNavHits++;
                navCount++;
              }
              if (navCount > 0 && darkNavHits / navCount >= 0.55) {
                hasBottomPillEvidence = true;
              }
            }
            if (hasBottomPillEvidence) {
              bestEnd = Math.max(bestStart + 30, py - 2);
              break;
            }
          }
        }
      }
    }

    let leftEdge = 0, rightEdge = width - 1;
    const rowStep = Math.max(1, Math.floor((bestEnd - bestStart + 1) / 80));
    const isColPhoto = (x) => {
      let hits = 0, sampled = 0;
      for (let y = bestStart; y <= bestEnd; y += rowStep) {
        const i = (y * width + x) * 4;
        if (matchesBg(data[i], data[i + 1], data[i + 2], 40)) hits++;
        sampled++;
      }
      return hits / Math.max(1, sampled) < 0.72;
    };

    while (leftEdge < width * 0.42 && !isColPhoto(leftEdge)) leftEdge++;
    while (rightEdge > width * 0.58 && !isColPhoto(rightEdge)) rightEdge--;

    // 4b. For horizontally inset floating photo cards, tighten top/bottom inside [leftEdge..rightEdge]
    if (leftEdge > width * 0.04 || rightEdge < width * 0.96) {
      const innerStep = Math.max(1, Math.floor((rightEdge - leftEdge + 1) / 60));
      const isInnerRowPhoto = (ry) => {
        let hits = 0, s = 0;
        for (let px = leftEdge; px <= rightEdge; px += innerStep) {
          const i = (ry * width + px) * 4;
          if (matchesBg(data[i], data[i + 1], data[i + 2], 32)) hits++;
          s++;
        }
        return hits / Math.max(1, s) < 0.72;
      };
      while (bestStart < bestEnd - 24 && !isInnerRowPhoto(bestStart)) bestStart++;
      while (bestEnd > bestStart + 24 && !isInnerRowPhoto(bestEnd)) bestEnd--;
    }

    const x = leftEdge / width;
    const y = bestStart / height;
    const w = Math.max(0, (rightEdge - leftEdge + 1) / width);
    const h = Math.max(0, (bestEnd - bestStart + 1) / height);

    const topBar = y;
    const bottomBar = Math.max(0, 1 - (y + h));
    const verticalTrimmed = topBar + bottomBar;
    const horizontalTrimmed = x + Math.max(0, 1 - (x + w));
    const areaRatio = w * h;

    const hasChrome =
      (topBar >= 0.07 && bottomBar >= 0.08) ||
      (topBar >= 0.025 && bottomBar >= 0.07) ||
      (verticalTrimmed >= 0.11 && borderUniformity >= 0.52) ||
      (horizontalTrimmed >= 0.12 && borderUniformity >= 0.58);
    const isSocialScreenshot = hasChrome && w >= 0.25 && h >= 0.22 && areaRatio <= 0.96 && borderUniformity >= 0.5;

    const trimmedBandUniform =
      (topBar >= 0.02 && topUnif >= 0.74) ||
      (bottomBar >= 0.02 && botUnif >= 0.74) ||
      (horizontalTrimmed >= 0.03 && borderUniformity >= 0.68);
    const hasTrimmableBorder =
      isSocialScreenshot ||
      (w >= 0.25 && h >= 0.22 && areaRatio <= 0.975 && (verticalTrimmed >= 0.03 || horizontalTrimmed >= 0.03) && trimmedBandUniform);

    return {
      isSocialScreenshot,
      hasTrimmableBorder,
      cropBox: {
        x: Number(x.toFixed(4)),
        y: Number(y.toFixed(4)),
        width: Number(w.toFixed(4)),
        height: Number(h.toFixed(4)),
      },
      theme,
      borderUniformity: Number(borderUniformity.toFixed(3)),
      topBarRatio: Number(topBar.toFixed(4)),
      bottomBarRatio: Number(bottomBar.toFixed(4)),
      bgRgb: [Math.round(bgR), Math.round(bgG), Math.round(bgB)],
      confidence: isSocialScreenshot
        ? Number(Math.min(0.96, 0.68 + borderUniformity * 0.25).toFixed(2))
        : hasTrimmableBorder
          ? Number(Math.min(0.86, 0.55 + Math.max(topUnif, botUnif, borderUniformity) * 0.25).toFixed(2))
          : 0.2,
      reasoning: isSocialScreenshot
        ? 'Terdeteksi bingkai UI screenshot tema ' + (theme === 'dark' ? 'gelap' : 'terang') + '.'
        : hasTrimmableBorder
          ? 'Terdeteksi tepi/bilah tipis (mode foto biasa / Clear Mode) yang dapat dipotong rapi.'
          : 'Tidak ditemukan bilah UI yang perlu dipotong (foto penuh).',
    };
  }

  const STANDARD_ASPECT_RATIOS = [
    { id: '16:9', label: '16:9', ratio: 16 / 9 },
    { id: '3:2', label: '3:2', ratio: 3 / 2 },
    { id: '4:3', label: '4:3', ratio: 4 / 3 },
    { id: '5:4', label: '5:4', ratio: 5 / 4 },
    { id: '1:1', label: '1:1 (Persegi)', ratio: 1 },
    { id: '4:5', label: '4:5', ratio: 4 / 5 },
    { id: '3:4', label: '3:4', ratio: 3 / 4 },
    { id: '2:3', label: '2:3', ratio: 2 / 3 },
    { id: '9:16', label: '9:16', ratio: 9 / 16 },
  ];

  function snapCropBoxToStandardAspectRatio(cropBox, imageAspect, options) {
    const opts = options || {};
    const tolerancePct = typeof opts.tolerancePct === 'number' ? opts.tolerancePct : 0.035;
    const safeAspect = Number.isFinite(imageAspect) && imageAspect > 0.1 ? imageAspect : 1;
    const rawAspect = Number(((cropBox.width / Math.max(0.01, cropBox.height)) * safeAspect).toFixed(4));

    const ranked = STANDARD_ASPECT_RATIOS.map((def) => ({
      def,
      relErr: Math.abs(rawAspect - def.ratio) / def.ratio,
    })).sort((a, b) => a.relErr - b.relErr);

    const best = ranked[0];
    const second = ranked[1];
    const errorBeforePct = Number((best.relErr * 100).toFixed(2));
    const unambiguous = best.relErr <= 0.025 || (second && best.relErr < second.relErr * 0.85);

    if (best.relErr > tolerancePct || !unambiguous) {
      return {
        snapped: false,
        cropBox: { ...cropBox },
        matchedLabel: null,
        matchedId: null,
        targetAspect: null,
        rawAspect,
        finalAspect: rawAspect,
        errorBeforePct,
        adjustedAxis: 'none',
      };
    }

    const targetAspect = best.def.ratio;
    if (best.relErr < 0.0015) {
      return {
        snapped: true,
        cropBox: { ...cropBox },
        matchedLabel: best.def.label,
        matchedId: best.def.id,
        targetAspect: Number(targetAspect.toFixed(4)),
        rawAspect,
        finalAspect: rawAspect,
        errorBeforePct,
        adjustedAxis: 'none',
      };
    }

    const local = opts.localCropBox || null;
    const isFullWidth = cropBox.width >= 0.96;
    const targetH = (cropBox.width * safeAspect) / targetAspect;
    const targetW = (cropBox.height * targetAspect) / safeAspect;

    const canAdjustHeight = targetH >= 0.15 && targetH <= 1;
    const canAdjustWidth = !isFullWidth && targetW >= 0.15 && targetW <= 1;

    let adjustAxis = 'height';
    if (!canAdjustHeight && canAdjustWidth) {
      adjustAxis = 'width';
    } else if (canAdjustHeight && canAdjustWidth) {
      const relDH = Math.abs(targetH - cropBox.height) / Math.max(0.01, cropBox.height);
      const relDW = Math.abs(targetW - cropBox.width) / Math.max(0.01, cropBox.width);
      adjustAxis = relDW < relDH ? 'width' : 'height';
    } else if (!canAdjustHeight && !canAdjustWidth) {
      return {
        snapped: false,
        cropBox: { ...cropBox },
        matchedLabel: null,
        matchedId: null,
        targetAspect: null,
        rawAspect,
        finalAspect: rawAspect,
        errorBeforePct,
        adjustedAxis: 'none',
      };
    }

    let nextX = cropBox.x;
    let nextY = cropBox.y;
    let nextW = cropBox.width;
    let nextH = cropBox.height;

    const noSnapResult = () => ({
      snapped: false,
      cropBox: { ...cropBox },
      matchedLabel: null,
      matchedId: null,
      targetAspect: null,
      rawAspect,
      finalAspect: rawAspect,
      errorBeforePct,
      adjustedAxis: 'none',
    });

    if (adjustAxis === 'height') {
      const deltaH = targetH - cropBox.height;
      if (deltaH < 0) {
        const trim = -deltaH;
        let topFrac = 0.5;
        if (local && local.height >= 0.15) {
          const topOverhang = Math.max(0, local.y - cropBox.y);
          const bottomOverhang = Math.max(0, (cropBox.y + cropBox.height) - (local.y + local.height));
          const totalOverhang = topOverhang + bottomOverhang;
          const localAspect = (local.width / Math.max(0.01, local.height)) * safeAspect;
          const localRelErr = Math.abs(localAspect - targetAspect) / targetAspect;
          if (totalOverhang < 0.002 && (localRelErr > 0.045 || trim > 0.012)) {
            return noSnapResult();
          }
          if (totalOverhang >= 0.002) topFrac = topOverhang / totalOverhang;
        }
        nextY = cropBox.y + trim * topFrac;
        nextH = targetH;
      } else {
        let topExpFrac = 0.5;
        if (local && local.height >= 0.15) {
          const topRoom = Math.max(0, cropBox.y - local.y);
          const botRoom = Math.max(0, (local.y + local.height) - (cropBox.y + cropBox.height));
          const totalRoom = topRoom + botRoom;
          if (totalRoom >= 0.002) topExpFrac = topRoom / totalRoom;
        }
        nextY = cropBox.y - deltaH * topExpFrac;
        nextH = targetH;
        if (nextY < 0) nextY = 0;
        if (nextY + nextH > 1) nextY = Math.max(0, 1 - nextH);
      }
    } else {
      const deltaW = targetW - cropBox.width;
      if (deltaW < 0) {
        const trim = -deltaW;
        let leftFrac = 0.5;
        if (local && local.width >= 0.15) {
          const leftOverhang = Math.max(0, local.x - cropBox.x);
          const rightOverhang = Math.max(0, (cropBox.x + cropBox.width) - (local.x + local.width));
          const totalOverhang = leftOverhang + rightOverhang;
          const localAspect = (local.width / Math.max(0.01, local.height)) * safeAspect;
          const localRelErr = Math.abs(localAspect - targetAspect) / targetAspect;
          if (totalOverhang < 0.002 && (localRelErr > 0.045 || trim > 0.012)) {
            return noSnapResult();
          }
          if (totalOverhang >= 0.002) leftFrac = leftOverhang / totalOverhang;
        }
        nextX = cropBox.x + trim * leftFrac;
        nextW = targetW;
      } else {
        let leftExpFrac = 0.5;
        if (local && local.width >= 0.15) {
          const leftRoom = Math.max(0, cropBox.x - local.x);
          const rightRoom = Math.max(0, (local.x + local.width) - (cropBox.x + cropBox.width));
          const totalRoom = leftRoom + rightRoom;
          if (totalRoom >= 0.002) leftExpFrac = leftRoom / totalRoom;
        }
        nextX = cropBox.x - deltaW * leftExpFrac;
        nextW = targetW;
        if (nextX < 0) nextX = 0;
        if (nextX + nextW > 1) nextX = Math.max(0, 1 - nextW);
      }
    }

    nextX = Math.max(0, Math.min(1 - nextW, nextX));
    nextY = Math.max(0, Math.min(1 - nextH, nextY));

    const snappedBox = {
      x: Number(nextX.toFixed(4)),
      y: Number(nextY.toFixed(4)),
      width: Number(nextW.toFixed(4)),
      height: Number(nextH.toFixed(4)),
    };
    const finalAspect = Number(((snappedBox.width / Math.max(0.01, snappedBox.height)) * safeAspect).toFixed(4));

    return {
      snapped: true,
      cropBox: snappedBox,
      matchedLabel: best.def.label,
      matchedId: best.def.id,
      targetAspect: Number(targetAspect.toFixed(4)),
      rawAspect,
      finalAspect,
      errorBeforePct,
      adjustedAxis: adjustAxis,
    };
  }

  function inspectCroppedFrameEdgesRGBA(data, width, height, options) {
    const opts = options || {};
    if (width < 32 || height < 32 || data.length < width * height * 4) {
      return {
        clean: true,
        needsRefine: false,
        suspicious: false,
        residual: { top: 0, bottom: 0, left: 0, right: 0 },
        edgeUniformity: { top: 0, bottom: 0, left: 0, right: 0 },
        trimBox: { x: 0, y: 0, width: 1, height: 1 },
        reasoning: 'Ukuran pratinjau terlalu kecil untuk pemeriksaan tepi.',
      };
    }

    const maxScanRatio = Math.min(0.22, Math.max(0.06, typeof opts.maxScanRatio === 'number' ? opts.maxScanRatio : 0.18));
    const origBg = Array.isArray(opts.origBgRgb) && opts.origBgRgb.length >= 3 ? opts.origBgRgb : null;

    const spanXStart = Math.floor(width * 0.15);
    const spanXEnd = Math.ceil(width * 0.85);
    const spanYStart = Math.floor(height * 0.15);
    const spanYEnd = Math.ceil(height * 0.85);
    const stepX = Math.max(1, Math.floor((spanXEnd - spanXStart) / 70));
    const stepY = Math.max(1, Math.floor((spanYEnd - spanYStart) / 70));

    const analyzeRow = (y) => {
      let sumR = 0, sumG = 0, sumB = 0, n = 0;
      for (let x = spanXStart; x < spanXEnd; x += stepX) {
        const i = (y * width + x) * 4;
        sumR += data[i]; sumG += data[i + 1]; sumB += data[i + 2];
        n++;
      }
      const mr = sumR / Math.max(1, n);
      const mg = sumG / Math.max(1, n);
      const mb = sumB / Math.max(1, n);
      const meanLuma = 0.299 * mr + 0.587 * mg + 0.114 * mb;

      let uniformHits = 0, origBgHits = 0, gradSum = 0, prevL = -1;
      for (let x = spanXStart; x < spanXEnd; x += stepX) {
        const i = (y * width + x) * 4;
        const r = data[i], g = data[i + 1], b = data[i + 2];
        if (Math.abs(r - mr) + Math.abs(g - mg) + Math.abs(b - mb) <= 32) uniformHits++;
        if (origBg && Math.abs(r - origBg[0]) + Math.abs(g - origBg[1]) + Math.abs(b - origBg[2]) <= 58) origBgHits++;
        const l = 0.299 * r + 0.587 * g + 0.114 * b;
        if (prevL >= 0) gradSum += Math.abs(l - prevL);
        prevL = l;
      }

      const uniformity = uniformHits / Math.max(1, n);
      const origBgRatio = origBgHits / Math.max(1, n);
      const avgGrad = gradSum / Math.max(1, n - 1);
      const isSolidDarkOrLight = meanLuma < 28 || meanLuma > 235;
      const isStrongBar =
        (origBg && origBgRatio >= 0.74 && avgGrad < 12) ||
        (isSolidDarkOrLight && uniformity >= 0.86 && avgGrad < 8);
      const isModerateBar =
        !isStrongBar &&
        ((origBg && origBgRatio >= 0.58 && avgGrad < 16) ||
          (isSolidDarkOrLight && uniformity >= 0.72 && avgGrad < 11));
      return { uniformity, isStrongBar, isModerateBar };
    };

    const analyzeCol = (x) => {
      let sumR = 0, sumG = 0, sumB = 0, n = 0;
      for (let y = spanYStart; y < spanYEnd; y += stepY) {
        const i = (y * width + x) * 4;
        sumR += data[i]; sumG += data[i + 1]; sumB += data[i + 2];
        n++;
      }
      const mr = sumR / Math.max(1, n);
      const mg = sumG / Math.max(1, n);
      const mb = sumB / Math.max(1, n);
      const meanLuma = 0.299 * mr + 0.587 * mg + 0.114 * mb;

      let uniformHits = 0, origBgHits = 0, gradSum = 0, prevL = -1;
      for (let y = spanYStart; y < spanYEnd; y += stepY) {
        const i = (y * width + x) * 4;
        const r = data[i], g = data[i + 1], b = data[i + 2];
        if (Math.abs(r - mr) + Math.abs(g - mg) + Math.abs(b - mb) <= 32) uniformHits++;
        if (origBg && Math.abs(r - origBg[0]) + Math.abs(g - origBg[1]) + Math.abs(b - origBg[2]) <= 58) origBgHits++;
        const l = 0.299 * r + 0.587 * g + 0.114 * b;
        if (prevL >= 0) gradSum += Math.abs(l - prevL);
        prevL = l;
      }

      const uniformity = uniformHits / Math.max(1, n);
      const origBgRatio = origBgHits / Math.max(1, n);
      const avgGrad = gradSum / Math.max(1, n - 1);
      const isSolidDarkOrLight = meanLuma < 28 || meanLuma > 235;
      const isStrongBar =
        (origBg && origBgRatio >= 0.74 && avgGrad < 12) ||
        (isSolidDarkOrLight && uniformity >= 0.86 && avgGrad < 8);
      const isModerateBar =
        !isStrongBar &&
        ((origBg && origBgRatio >= 0.58 && avgGrad < 16) ||
          (isSolidDarkOrLight && uniformity >= 0.72 && avgGrad < 11));
      return { uniformity, isStrongBar, isModerateBar };
    };

    const scanEdge = (maxPx, totalLen, sampler, idxAt) => {
      let strongRun = 0, moderateRun = 0, firstEdgeUnif = 0;
      for (let d = 0; d < maxPx; d++) {
        const info = sampler(idxAt(d));
        if (d === 0) firstEdgeUnif = info.uniformity;
        if (info.isStrongBar) {
          strongRun = d + 1;
          moderateRun = d + 1;
        } else if (info.isModerateBar && d - strongRun <= 2) {
          moderateRun = d + 1;
        } else {
          break;
        }
      }
      if (strongRun >= maxPx - 1) {
        return { ratio: 0, suspicious: true, edgeUniformity: Number(firstEdgeUnif.toFixed(3)) };
      }
      const ratio = strongRun / Math.max(1, totalLen);
      const modRatio = moderateRun / Math.max(1, totalLen);
      const hasResidual = strongRun >= 3 && ratio >= 0.014;
      const isSuspicious = !hasResidual && modRatio >= 0.014;
      return {
        ratio: hasResidual ? Number(ratio.toFixed(4)) : 0,
        suspicious: isSuspicious,
        edgeUniformity: Number(firstEdgeUnif.toFixed(3)),
      };
    };

    const maxScanY = Math.max(6, Math.floor(height * maxScanRatio));
    const maxScanX = Math.max(6, Math.floor(width * maxScanRatio));
    const topScan = scanEdge(maxScanY, height, analyzeRow, (d) => d);
    const bottomScan = scanEdge(maxScanY, height, analyzeRow, (d) => height - 1 - d);
    const leftScan = scanEdge(maxScanX, width, analyzeCol, (d) => d);
    const rightScan = scanEdge(maxScanX, width, analyzeCol, (d) => width - 1 - d);

    const residual = {
      top: topScan.ratio,
      bottom: bottomScan.ratio,
      left: leftScan.ratio,
      right: rightScan.ratio,
    };
    const edgeUniformity = {
      top: topScan.edgeUniformity,
      bottom: bottomScan.edgeUniformity,
      left: leftScan.edgeUniformity,
      right: rightScan.edgeUniformity,
    };

    const needsRefine = residual.top > 0 || residual.bottom > 0 || residual.left > 0 || residual.right > 0;
    const suspicious = topScan.suspicious || bottomScan.suspicious || leftScan.suspicious || rightScan.suspicious;
    const trimBox = {
      x: Number(residual.left.toFixed(4)),
      y: Number(residual.top.toFixed(4)),
      width: Math.max(0.5, Number((1 - residual.left - residual.right).toFixed(4))),
      height: Math.max(0.5, Number((1 - residual.top - residual.bottom).toFixed(4))),
    };

    const parts = [];
    if (residual.top > 0) parts.push('atas ' + Math.round(residual.top * 100) + '%');
    if (residual.bottom > 0) parts.push('bawah ' + Math.round(residual.bottom * 100) + '%');
    if (residual.left > 0) parts.push('kiri ' + Math.round(residual.left * 100) + '%');
    if (residual.right > 0) parts.push('kanan ' + Math.round(residual.right * 100) + '%');

    return {
      clean: !needsRefine,
      needsRefine,
      suspicious,
      residual,
      edgeUniformity,
      trimBox,
      reasoning: needsRefine
        ? 'Terdeteksi sisa tepi UI/bilah pada hasil crop (' + parts.join(', ') + ').'
        : suspicious
          ? 'Tepi hasil crop cukup seragam; disarankan konfirmasi visual Vision jika aktif.'
          : 'Keempat sisi hasil crop bersih tanpa sisa bilah UI.',
    };
  }

  function computeSignedEdgeAdjustmentsFromDualZone(idealBoxInCapture, frameBoxInCapture, options) {
    const opts = options || {};
    const deadzone = typeof opts.deadzone === 'number' ? opts.deadzone : 0.006;
    const maxTrim = typeof opts.maxTrim === 'number' ? opts.maxTrim : 0.2;
    const maxExpand = typeof opts.maxExpand === 'number' ? opts.maxExpand : 0.16;

    const fw = Math.max(0.05, frameBoxInCapture.width);
    const fh = Math.max(0.05, frameBoxInCapture.height);
    const frameLeft = frameBoxInCapture.x;
    const frameTop = frameBoxInCapture.y;
    const frameRight = frameBoxInCapture.x + fw;
    const frameBottom = frameBoxInCapture.y + fh;

    const idealLeft = idealBoxInCapture.x;
    const idealTop = idealBoxInCapture.y;
    const idealRight = idealBoxInCapture.x + idealBoxInCapture.width;
    const idealBottom = idealBoxInCapture.y + idealBoxInCapture.height;

    function clampSigned(raw) {
      if (!Number.isFinite(raw) || Math.abs(raw) < deadzone) return 0;
      const clamped = Math.max(-maxExpand, Math.min(maxTrim, raw));
      return Number(clamped.toFixed(4));
    }

    let left = clampSigned((idealLeft - frameLeft) / fw);
    let right = clampSigned((frameRight - idealRight) / fw);
    let top = clampSigned((idealTop - frameTop) / fh);
    let bottom = clampSigned((frameBottom - idealBottom) / fh);

    if (1 - left - right < 0.65) {
      left = 0;
      right = 0;
    }
    if (1 - top - bottom < 0.65) {
      top = 0;
      bottom = 0;
    }

    const edgeAdjustments = { left, top, right, bottom };
    const overcropped = left < 0 || top < 0 || right < 0 || bottom < 0;
    const undercropped = left > 0 || top > 0 || right > 0 || bottom > 0;
    const hasAdjustment = overcropped || undercropped;

    return {
      edgeAdjustments,
      hasAdjustment,
      overcropped,
      undercropped,
      clean: !hasAdjustment,
    };
  }

  function measureEffectiveOriginFromAspect(startAspect, afterTLAspect, adj) {
    let effLeft = adj.left || 0;
    let effTop = adj.top || 0;
    let calibrated = false;

    if (
      !Number.isFinite(startAspect) ||
      !Number.isFinite(afterTLAspect) ||
      startAspect <= 0.05 ||
      afterTLAspect <= 0.05
    ) {
      return { effLeft, effTop, calibrated };
    }

    const changedTopOnly = Math.abs(effTop) >= 0.008 && Math.abs(effLeft) < 0.008;
    const changedLeftOnly = Math.abs(effLeft) >= 0.008 && Math.abs(effTop) < 0.008;

    if (changedTopOnly) {
      const measuredRemY = startAspect / afterTLAspect;
      const measuredTop = 1 - measuredRemY;
      const sameDir = (effTop > 0 && measuredTop > 0.003) || (effTop < 0 && measuredTop < -0.003);
      if (sameDir && Math.abs(measuredTop) <= 0.65) {
        effTop = Number(measuredTop.toFixed(4));
        calibrated = true;
      }
    } else if (changedLeftOnly) {
      const measuredRemX = afterTLAspect / startAspect;
      const measuredLeft = 1 - measuredRemX;
      const sameDir = (effLeft > 0 && measuredLeft > 0.003) || (effLeft < 0 && measuredLeft < -0.003);
      if (sameDir && Math.abs(measuredLeft) <= 0.65) {
        effLeft = Number(measuredLeft.toFixed(4));
        calibrated = true;
      }
    }

    return { effLeft, effTop, calibrated };
  }

  function computeBidirectionalBRTargetFractions(adj, effOrigin) {
    const remW = Math.max(0.15, 1 - (effOrigin.effLeft || 0));
    const remH = Math.max(0.15, 1 - (effOrigin.effTop || 0));
    const brTargetFracX = Number(((1 - (effOrigin.effLeft || 0) - (adj.right || 0)) / remW).toFixed(4));
    const brTargetFracY = Number(((1 - (effOrigin.effTop || 0) - (adj.bottom || 0)) / remH).toFixed(4));
    return { brTargetFracX, brTargetFracY };
  }

  function measureEffectiveBottomRightFromAspect(startAspect, afterBRAspect, adj) {
    let effRight = adj.right || 0;
    let effBottom = adj.bottom || 0;
    let calibrated = false;

    if (
      !Number.isFinite(startAspect) ||
      !Number.isFinite(afterBRAspect) ||
      startAspect <= 0.05 ||
      afterBRAspect <= 0.05
    ) {
      return { effRight, effBottom, calibrated };
    }

    const changedBottomOnly = Math.abs(effBottom) >= 0.006 && Math.abs(effRight) < 0.006;
    const changedRightOnly = Math.abs(effRight) >= 0.006 && Math.abs(effBottom) < 0.006;

    if (changedBottomOnly) {
      const measuredRemY = startAspect / afterBRAspect;
      const measuredBottom = 1 - measuredRemY;
      const sameDir = (effBottom > 0 && measuredBottom > 0.003) || (effBottom < 0 && measuredBottom < -0.003);
      if (sameDir && Math.abs(measuredBottom) <= 0.65) {
        effBottom = Number(measuredBottom.toFixed(4));
        calibrated = true;
      }
    } else if (changedRightOnly) {
      const measuredRemX = afterBRAspect / startAspect;
      const measuredRight = 1 - measuredRemX;
      const sameDir = (effRight > 0 && measuredRight > 0.003) || (effRight < 0 && measuredRight < -0.003);
      if (sameDir && Math.abs(measuredRight) <= 0.65) {
        effRight = Number(measuredRight.toFixed(4));
        calibrated = true;
      }
    }

    return { effRight, effBottom, calibrated };
  }

  function computeBidirectionalTLTargetFractions(adj, effBR) {
    const remW = Math.max(0.15, 1 - (effBR.effRight || 0));
    const remH = Math.max(0.15, 1 - (effBR.effBottom || 0));
    const tlTargetFracX = Number(((adj.left || 0) / remW).toFixed(4));
    const tlTargetFracY = Number(((adj.top || 0) / remH).toFixed(4));
    return { tlTargetFracX, tlTargetFracY };
  }

  function decomposeEdgeAdjustmentsToShiftAndResize(adj, deadzone) {
    const dz = typeof deadzone === 'number' ? deadzone : 0.006;
    function cleanVal(v) {
      return !Number.isFinite(v) || Math.abs(v) < dz ? 0 : Number(v.toFixed(4));
    }

    let shiftX = 0;
    if (adj.left > dz && adj.right < -dz) {
      shiftX = Number(Math.min(adj.left, -adj.right).toFixed(4));
    } else if (adj.left < -dz && adj.right > dz) {
      shiftX = -Number(Math.min(-adj.left, adj.right).toFixed(4));
    }

    let shiftY = 0;
    if (adj.top > dz && adj.bottom < -dz) {
      shiftY = Number(Math.min(adj.top, -adj.bottom).toFixed(4));
    } else if (adj.top < -dz && adj.bottom > dz) {
      shiftY = -Number(Math.min(-adj.top, adj.bottom).toFixed(4));
    }

    const remainingAdj = {
      left: cleanVal((adj.left || 0) - shiftX),
      top: cleanVal((adj.top || 0) - shiftY),
      right: cleanVal((adj.right || 0) + shiftX),
      bottom: cleanVal((adj.bottom || 0) + shiftY),
    };

    const hasShift = Math.abs(shiftX) >= dz || Math.abs(shiftY) >= dz;
    const hasResize =
      Math.abs(remainingAdj.left) >= dz ||
      Math.abs(remainingAdj.top) >= dz ||
      Math.abs(remainingAdj.right) >= dz ||
      Math.abs(remainingAdj.bottom) >= dz;

    return {
      shiftX,
      shiftY,
      remainingAdj,
      hasShift,
      hasResize,
      isPureShift: hasShift && !hasResize,
    };
  }

  function inspectCropInsideAndOutsideRGBA(data, width, height, frameBoxPx, options) {
    const opts = options || {};
    const fx = Math.max(0, Math.min(width - 1, Math.round(frameBoxPx.x)));
    const fy = Math.max(0, Math.min(height - 1, Math.round(frameBoxPx.y)));
    const fw = Math.max(1, Math.min(width - fx, Math.round(frameBoxPx.width)));
    const fh = Math.max(1, Math.min(height - fy, Math.round(frameBoxPx.height)));
    const fRight = fx + fw - 1;
    const fBottom = fy + fh - 1;

    const outsidePaddingPx = {
      top: fy,
      bottom: Math.max(0, height - 1 - fBottom),
      left: fx,
      right: Math.max(0, width - 1 - fRight),
    };

    if (fw < 32 || fh < 32 || data.length < width * height * 4) {
      const zeroAdj = { left: 0, top: 0, right: 0, bottom: 0 };
      return {
        clean: true,
        needsRefine: false,
        overcropped: false,
        undercropped: false,
        suspicious: false,
        residualInside: { top: 0, bottom: 0, left: 0, right: 0 },
        overcroppedOutside: { top: 0, bottom: 0, left: 0, right: 0 },
        edgeAdjustments: zeroAdj,
        edgeConfidence: { top: 0, bottom: 0, left: 0, right: 0 },
        edgeUniformity: { top: 0, bottom: 0, left: 0, right: 0 },
        outsidePaddingPx,
        shiftSuggestion: decomposeEdgeAdjustmentsToShiftAndResize(zeroAdj),
        reasoning: 'Ukuran bingkai terlalu kecil untuk pemeriksaan dalam & luar.',
      };
    }

    const origBg = Array.isArray(opts.origBgRgb) ? opts.origBgRgb : null;
    const maxInsideRatio = Math.min(0.22, Math.max(0.06, opts.maxInsideRatio || 0.18));
    const maxOutsideRatio = Math.min(0.18, Math.max(0.05, opts.maxOutsideRatio || 0.14));
    const insetPx = Math.max(2, Math.min(8, typeof opts.insetPx === 'number' ? opts.insetPx : 3));
    const outsetPx = Math.max(2, Math.min(9, typeof opts.outsetPx === 'number' ? opts.outsetPx : 3));

    const spanXStart = fx + Math.floor(fw * 0.15);
    const spanXEnd = fx + Math.ceil(fw * 0.85);
    const spanYStart = fy + Math.floor(fh * 0.15);
    const spanYEnd = fy + Math.ceil(fh * 0.85);
    const stepX = Math.max(1, Math.floor((spanXEnd - spanXStart) / 70));
    const stepY = Math.max(1, Math.floor((spanYEnd - spanYStart) / 70));

    function analyzeSpan(isRow, coord) {
      const start = isRow ? spanXStart : spanYStart;
      const end = isRow ? spanXEnd : spanYEnd;
      const step = isRow ? stepX : stepY;

      const rs = [];
      const gs = [];
      const bs = [];
      const lumas = [];

      let sumR = 0, sumG = 0, sumB = 0, n = 0;
      let satSum = 0;
      for (let p = start; p < end; p += step) {
        const i = isRow ? (coord * width + p) * 4 : (p * width + coord) * 4;
        const r = data[i], g = data[i + 1], b = data[i + 2];
        rs.push(r);
        gs.push(g);
        bs.push(b);
        const l = 0.299 * r + 0.587 * g + 0.114 * b;
        lumas.push(l);
        sumR += r; sumG += g; sumB += b;
        satSum += Math.max(r, g, b) - Math.min(r, g, b);
        n++;
      }
      const safeN = Math.max(1, n);
      const mr = sumR / safeN;
      const mg = sumG / safeN;
      const mb = sumB / safeN;
      const meanLuma = 0.299 * mr + 0.587 * mg + 0.114 * mb;
      const avgSat = satSum / safeN;

      let uniformHits = 0;
      let origBgHits = 0;
      let dimmedBgHits = 0;
      let gradSum = 0;
      let varLumaSum = 0;
      const dimBgR = origBg ? origBg[0] * 0.45 : 0;
      const dimBgG = origBg ? origBg[1] * 0.45 : 0;
      const dimBgB = origBg ? origBg[2] * 0.45 : 0;

      for (let k = 0; k < n; k++) {
        const r = rs[k], g = gs[k], b = bs[k], l = lumas[k];
        if (Math.abs(r - mr) + Math.abs(g - mg) + Math.abs(b - mb) <= 30) uniformHits++;
        if (origBg) {
          if (Math.abs(r - origBg[0]) + Math.abs(g - origBg[1]) + Math.abs(b - origBg[2]) <= 58) {
            origBgHits++;
          }
          if (Math.abs(r - dimBgR) + Math.abs(g - dimBgG) + Math.abs(b - dimBgB) <= 52) {
            dimmedBgHits++;
          }
        }
        if (k > 0) gradSum += Math.abs(l - lumas[k - 1]);
        const dl = l - meanLuma;
        varLumaSum += dl * dl;
      }

      const uniformity = uniformHits / safeN;
      const origBgRatio = origBgHits / safeN;
      const dimmedBgRatio = dimmedBgHits / safeN;
      const avgGrad = gradSum / Math.max(1, n - 1);
      const lumaStd = Math.sqrt(varLumaSum / safeN);

      const isSolidDarkOrLight = (meanLuma < 28 || meanLuma > 236) && avgSat < 10;
      const isStrongInsideBar =
        origBg !== null
          ? origBgRatio >= 0.80 && avgGrad < 8.5 && avgSat < 14
          : isSolidDarkOrLight && uniformity >= 0.92 && avgGrad < 5.0;
      const isModerateInsideBar =
        !isStrongInsideBar &&
        (origBg !== null
          ? origBgRatio >= 0.64 && avgGrad < 12
          : isSolidDarkOrLight && uniformity >= 0.82 && avgGrad < 8);

      const isPureDarkBackdrop = meanLuma < 12 && avgGrad < 2.6 && avgSat < 8;
      const isFlatDimmedUiBar =
        (uniformity >= 0.84 && avgGrad < 3.8 && avgSat < 12) ||
        (origBg !== null && dimmedBgRatio >= 0.55 && avgSat < 18);
      const isDimmedPhotoByTexture =
        !isPureDarkBackdrop &&
        !isFlatDimmedUiBar &&
        (origBg === null || dimmedBgRatio < 0.35) &&
        (avgGrad >= 5.5 ||
          (uniformity < 0.65 && avgGrad >= 3.2) ||
          (avgSat >= 18 && uniformity < 0.78));

      return {
        rs,
        gs,
        bs,
        lumas,
        mr,
        mg,
        mb,
        meanLuma,
        lumaStd,
        avgSat,
        uniformity,
        origBgRatio,
        dimmedBgRatio,
        avgGrad,
        isSolidDarkOrLight,
        isStrongInsideBar,
        isModerateInsideBar,
        isPureDarkBackdrop,
        isFlatDimmedUiBar,
        isDimmedPhotoByTexture,
      };
    }

    function evaluateCrossBorderContinuity(refIn, out) {
      const fail = { matches: false, strong: false, alpha: 0, meanRgbErr: 999, lumaCorr: 0 };
      if (refIn.isStrongInsideBar || refIn.meanLuma < 18) return fail;
      if (out.isPureDarkBackdrop) return fail;
      if (origBg !== null && out.dimmedBgRatio >= 0.80 && out.avgGrad < 4.0 && out.avgSat < 12) {
        return fail;
      }

      const n = Math.min(refIn.lumas.length, out.lumas.length);
      if (n < 6) return fail;

      const alpha = out.meanLuma / Math.max(12, refIn.meanLuma);
      if (alpha < 0.18 || alpha > 0.82) return fail;
      const invAlpha = 1 / Math.max(0.22, Math.min(0.78, alpha));

      let errSum = 0;
      let cov = 0;
      let varIn = 0;
      let varOut = 0;
      for (let k = 0; k < n; k++) {
        const rScaled = Math.min(255, out.rs[k] * invAlpha);
        const gScaled = Math.min(255, out.gs[k] * invAlpha);
        const bScaled = Math.min(255, out.bs[k] * invAlpha);
        errSum +=
          (Math.abs(rScaled - refIn.rs[k]) +
            Math.abs(gScaled - refIn.gs[k]) +
            Math.abs(bScaled - refIn.bs[k])) /
          3;

        const di = refIn.lumas[k] - refIn.meanLuma;
        const doVal = out.lumas[k] - out.meanLuma;
        cov += di * doVal;
        varIn += di * di;
        varOut += doVal * doVal;
      }
      const meanRgbErr = errSum / n;
      const denom = Math.sqrt(varIn * varOut);
      const lumaCorr = denom > 1e-3 ? cov / denom : 0;

      if (refIn.lumaStd >= 6 && out.lumaStd >= 2.2) {
        const strong = lumaCorr >= 0.58 && meanRgbErr <= 30;
        const matches = strong || (lumaCorr >= 0.45 && meanRgbErr <= 38);
        return { matches, strong, alpha, meanRgbErr, lumaCorr };
      }

      const isSyntheticNeutralUi =
        out.uniformity >= 0.94 && out.avgGrad < 2.0 && out.avgSat < 5 && refIn.avgSat < 10;
      if (isSyntheticNeutralUi && origBg === null) return fail;

      const hueMatches = refIn.avgSat < 10 || out.avgSat >= Math.max(3.5, refIn.avgSat * alpha * 0.45);
      const nonUiInterior = origBg !== null || (refIn.meanLuma >= 30 && refIn.meanLuma <= 228);
      const strong = nonUiInterior && hueMatches && out.meanLuma >= 14 && meanRgbErr <= 16;
      const matches = nonUiInterior && hueMatches && out.meanLuma >= 13 && meanRgbErr <= 23;
      return { matches, strong, alpha, meanRgbErr, lumaCorr };
    }

    function isAdjacentOutsideSimilar(prevOut, curOut) {
      if (curOut.isPureDarkBackdrop) return false;
      if (origBg !== null && curOut.dimmedBgRatio >= 0.78 && curOut.avgGrad < 4.5 && curOut.avgSat < 12) {
        return false;
      }
      const n = Math.min(prevOut.lumas.length, curOut.lumas.length);
      if (n < 6) return false;
      let errSum = 0;
      for (let k = 0; k < n; k++) {
        errSum +=
          (Math.abs(curOut.rs[k] - prevOut.rs[k]) +
            Math.abs(curOut.gs[k] - prevOut.gs[k]) +
            Math.abs(curOut.bs[k] - prevOut.bs[k])) /
          3;
      }
      const meanDiff = errSum / n;
      const lumaJump = Math.abs(curOut.meanLuma - prevOut.meanLuma);
      return meanDiff <= 14 && lumaJump <= 16;
    }

    function scanInsideEdge(isRow, maxPx, totalLen, coordAt) {
      let strongRun = 0;
      let moderateRun = 0;
      let firstEdgeUnif = 0;
      let barMeanLumaSum = 0;
      let barSatSum = 0;
      let barOrigBgHits = 0;
      let barSolidHits = 0;
      const safeMax = Math.max(0, maxPx);
      const maxCoord = (isRow ? height : width) - 1;

      for (let d = 0; d < safeMax; d++) {
        const c = coordAt(d);
        if (c < 0 || c > maxCoord) break;
        const info = analyzeSpan(isRow, c);
        if (d === 0) firstEdgeUnif = info.uniformity;
        if (info.isStrongInsideBar) {
          strongRun = d + 1;
          moderateRun = d + 1;
          barMeanLumaSum += info.meanLuma;
          barSatSum += info.avgSat;
          if (origBg !== null && info.origBgRatio >= 0.72) barOrigBgHits++;
          if (info.isSolidDarkOrLight) barSolidHits++;
        } else if (info.isModerateInsideBar && d - strongRun <= 2) {
          moderateRun = d + 1;
        } else {
          break;
        }
      }

      if (strongRun >= safeMax - 1 && safeMax >= 6) {
        return { ratio: 0, suspicious: true, confidence: 0, edgeUniformity: Number(firstEdgeUnif.toFixed(3)) };
      }

      let hasSharpStep = false;
      if (strongRun >= 2) {
        const avgBarLuma = barMeanLumaSum / strongRun;
        const avgBarSat = barSatSum / strongRun;
        let maxStepContrast = 0;
        for (let look = 0; look <= 2; look++) {
          const nextC = coordAt(strongRun + look);
          if (nextC < 0 || nextC > maxCoord) break;
          const nextInfo = analyzeSpan(isRow, nextC);
          if (!nextInfo.isStrongInsideBar) {
            const stepContrast =
              Math.abs(nextInfo.meanLuma - avgBarLuma) +
              Math.abs(nextInfo.avgSat - avgBarSat) * 0.65 +
              nextInfo.avgGrad * 1.4;
            if (stepContrast > maxStepContrast) maxStepContrast = stepContrast;
          }
        }
        hasSharpStep = maxStepContrast >= 22;
      }

      const effectivePx = strongRun >= 3 ? strongRun + Math.max(0, insetPx - 1) : 0;
      const ratio = effectivePx / Math.max(1, totalLen);
      const modRatio = (moderateRun >= 3 ? moderateRun + Math.max(0, insetPx - 1) : 0) / Math.max(1, totalLen);
      const hasResidual =
        ((strongRun >= 5 && effectivePx >= 6) || (strongRun >= 3 && hasSharpStep && effectivePx >= 5)) &&
        ratio >= 0.012;
      const isSuspicious = !hasResidual && modRatio >= 0.016;

      let confidence = 0;
      if (hasResidual) {
        const strongTypeMatch =
          barOrigBgHits >= Math.ceil(strongRun * 0.7) || (origBg === null && barSolidHits >= Math.ceil(strongRun * 0.7));
        if (hasSharpStep && strongTypeMatch && strongRun >= 4) confidence = 0.92;
        else if (hasSharpStep && strongTypeMatch) confidence = 0.85;
        else if (strongRun >= 5 && strongTypeMatch) confidence = 0.80;
        else confidence = 0.68;
      }

      return {
        ratio: hasResidual ? Number(Math.min(maxInsideRatio, ratio).toFixed(4)) : 0,
        suspicious: isSuspicious,
        confidence,
        edgeUniformity: Number(firstEdgeUnif.toFixed(3)),
      };
    }

    function scanOutsideEdge(isRow, availablePadPx, totalLen, outCoordAt, inRefCoord, insideHasResidual) {
      if (insideHasResidual || availablePadPx < outsetPx + 4) {
        return { ratio: 0, suspicious: false, confidence: 0 };
      }
      const maxScan = Math.min(availablePadPx - outsetPx, Math.max(6, Math.floor(totalLen * maxOutsideRatio)));
      if (maxScan < 4) return { ratio: 0, suspicious: false, confidence: 0 };

      const maxCoord = (isRow ? height : width) - 1;
      const refIn = inRefCoord >= 0 && inRefCoord <= maxCoord ? analyzeSpan(isRow, inRefCoord) : null;

      let photoRun = 0;
      let gap = 0;
      let startedNearBorder = false;
      let continuityHits = 0;
      let strongContinuityHits = 0;
      let textureHits = 0;
      let prevPhotoOut = null;

      for (let d = 0; d < maxScan; d++) {
        const c = outCoordAt(d);
        if (c < 0 || c > maxCoord) break;
        const info = analyzeSpan(isRow, c);

        let isPhotoLine = info.isDimmedPhotoByTexture;
        let matchedCont = false;
        let matchedStrongCont = false;

        if (refIn && d <= 5) {
          const cont = evaluateCrossBorderContinuity(refIn, info);
          if (cont.matches) {
            isPhotoLine = true;
            matchedCont = true;
            matchedStrongCont = cont.strong;
          }
        }

        if (!isPhotoLine && startedNearBorder && prevPhotoOut && continuityHits > 0) {
          if (isAdjacentOutsideSimilar(prevPhotoOut, info)) {
            isPhotoLine = true;
            matchedCont = true;
          }
        }

        if (isPhotoLine) {
          if (d <= 2) startedNearBorder = true;
          if (!startedNearBorder) break;
          photoRun = d + 1;
          gap = 0;
          prevPhotoOut = info;
          if (info.isDimmedPhotoByTexture) textureHits++;
          if (matchedCont) continuityHits++;
          if (matchedStrongCont) strongContinuityHits++;
        } else if (startedNearBorder) {
          gap++;
          if (gap > 2) break;
        } else if (d >= 2) {
          break;
        }
      }

      if (!startedNearBorder || photoRun < 3) {
        return { ratio: 0, suspicious: false, confidence: 0 };
      }

      const effectivePx = photoRun + Math.max(1, outsetPx - 1);
      const ratio = Math.min(maxOutsideRatio, effectivePx / Math.max(1, totalLen));
      const hitLimit = photoRun >= maxScan - 1;
      if (ratio < 0.008 || effectivePx < 4) return { ratio: 0, suspicious: false, confidence: 0 };

      let confidence = 0.72;
      if (textureHits >= 2 && continuityHits >= 2) {
        confidence = hitLimit ? 0.84 : 0.93;
      } else if (strongContinuityHits >= 2 && !hitLimit) {
        confidence = 0.88;
      } else if ((textureHits >= 3 || continuityHits >= 3) && !hitLimit) {
        confidence = 0.82;
      } else if (hitLimit) {
        confidence = 0.68;
      }

      return {
        ratio: Number(ratio.toFixed(4)),
        suspicious: hitLimit,
        confidence,
      };
    }

    const maxInY = Math.max(6, Math.min(Math.floor(fh / 2) - insetPx, Math.floor(fh * maxInsideRatio)));
    const maxInX = Math.max(6, Math.min(Math.floor(fw / 2) - insetPx, Math.floor(fw * maxInsideRatio)));

    const topIn = scanInsideEdge(true, maxInY, fh, function (d) { return fy + insetPx + d; });
    const bottomIn = scanInsideEdge(true, maxInY, fh, function (d) { return fBottom - insetPx - d; });
    const leftIn = scanInsideEdge(false, maxInX, fw, function (d) { return fx + insetPx + d; });
    const rightIn = scanInsideEdge(false, maxInX, fw, function (d) { return fRight - insetPx - d; });

    const topOut = scanOutsideEdge(true, outsidePaddingPx.top, fh, function (d) { return fy - outsetPx - d; }, fy + insetPx + 1, topIn.ratio > 0);
    const bottomOut = scanOutsideEdge(true, outsidePaddingPx.bottom, fh, function (d) { return fBottom + outsetPx + d; }, fBottom - insetPx - 1, bottomIn.ratio > 0);
    const leftOut = scanOutsideEdge(false, outsidePaddingPx.left, fw, function (d) { return fx - outsetPx - d; }, fx + insetPx + 1, leftIn.ratio > 0);
    const rightOut = scanOutsideEdge(false, outsidePaddingPx.right, fw, function (d) { return fRight + outsetPx + d; }, fRight - insetPx - 1, rightIn.ratio > 0);

    const residualInside = { top: topIn.ratio, bottom: bottomIn.ratio, left: leftIn.ratio, right: rightIn.ratio };
    const overcroppedOutside = { top: topOut.ratio, bottom: bottomOut.ratio, left: leftOut.ratio, right: rightOut.ratio };
    const edgeAdjustments = {
      left: residualInside.left > 0 ? residualInside.left : (overcroppedOutside.left > 0 ? -overcroppedOutside.left : 0),
      top: residualInside.top > 0 ? residualInside.top : (overcroppedOutside.top > 0 ? -overcroppedOutside.top : 0),
      right: residualInside.right > 0 ? residualInside.right : (overcroppedOutside.right > 0 ? -overcroppedOutside.right : 0),
      bottom: residualInside.bottom > 0 ? residualInside.bottom : (overcroppedOutside.bottom > 0 ? -overcroppedOutside.bottom : 0),
    };
    const edgeConfidence = {
      top: residualInside.top > 0 ? topIn.confidence : (overcroppedOutside.top > 0 ? topOut.confidence : 0),
      bottom: residualInside.bottom > 0 ? bottomIn.confidence : (overcroppedOutside.bottom > 0 ? bottomOut.confidence : 0),
      left: residualInside.left > 0 ? leftIn.confidence : (overcroppedOutside.left > 0 ? leftOut.confidence : 0),
      right: residualInside.right > 0 ? rightIn.confidence : (overcroppedOutside.right > 0 ? rightOut.confidence : 0),
    };
    const edgeUniformity = {
      top: topIn.edgeUniformity,
      bottom: bottomIn.edgeUniformity,
      left: leftIn.edgeUniformity,
      right: rightIn.edgeUniformity,
    };

    const undercropped = residualInside.top > 0 || residualInside.bottom > 0 || residualInside.left > 0 || residualInside.right > 0;
    const overcropped = overcroppedOutside.top > 0 || overcroppedOutside.bottom > 0 || overcroppedOutside.left > 0 || overcroppedOutside.right > 0;
    const needsRefine = undercropped || overcropped;
    const suspicious =
      topIn.suspicious || bottomIn.suspicious || leftIn.suspicious || rightIn.suspicious ||
      topOut.suspicious || bottomOut.suspicious || leftOut.suspicious || rightOut.suspicious;
    const shiftSuggestion = decomposeEdgeAdjustmentsToShiftAndResize(edgeAdjustments);

    const notes = [];
    if (shiftSuggestion.hasShift) {
      const dn = [];
      if (shiftSuggestion.shiftY > 0) dn.push('geser foto ke atas ~' + Math.round(shiftSuggestion.shiftY * 100) + '%');
      if (shiftSuggestion.shiftY < 0) dn.push('geser foto ke bawah ~' + Math.round(-shiftSuggestion.shiftY * 100) + '%');
      if (shiftSuggestion.shiftX > 0) dn.push('geser foto ke kiri ~' + Math.round(shiftSuggestion.shiftX * 100) + '%');
      if (shiftSuggestion.shiftX < 0) dn.push('geser foto ke kanan ~' + Math.round(-shiftSuggestion.shiftX * 100) + '%');
      notes.push('pergeseran posisi (' + dn.join(', ') + ')');
    }
    if (overcropped) {
      const p = [];
      if (overcroppedOutside.top > 0) p.push('atas -' + Math.round(overcroppedOutside.top * 100) + '%');
      if (overcroppedOutside.bottom > 0) p.push('bawah -' + Math.round(overcroppedOutside.bottom * 100) + '%');
      if (overcroppedOutside.left > 0) p.push('kiri -' + Math.round(overcroppedOutside.left * 100) + '%');
      if (overcroppedOutside.right > 0) p.push('kanan -' + Math.round(overcroppedOutside.right * 100) + '%');
      notes.push('foto terpotong di luar bingkai (' + p.join(', ') + ')');
    }
    if (undercropped) {
      const p = [];
      if (residualInside.top > 0) p.push('atas +' + Math.round(residualInside.top * 100) + '%');
      if (residualInside.bottom > 0) p.push('bawah +' + Math.round(residualInside.bottom * 100) + '%');
      if (residualInside.left > 0) p.push('kiri +' + Math.round(residualInside.left * 100) + '%');
      if (residualInside.right > 0) p.push('kanan +' + Math.round(residualInside.right * 100) + '%');
      notes.push('sisa tepi UI di dalam bingkai (' + p.join(', ') + ')');
    }

    return {
      clean: !needsRefine,
      needsRefine,
      overcropped,
      undercropped,
      suspicious,
      residualInside,
      overcroppedOutside,
      edgeAdjustments,
      edgeConfidence,
      edgeUniformity,
      outsidePaddingPx,
      shiftSuggestion,
      reasoning: needsRefine
        ? 'Pemeriksaan dalam & luar bingkai mendeteksi: ' + notes.join('; ') + '.'
        : suspicious
          ? 'Tepi bingkai cukup seragam atau dekat batas; disarankan konfirmasi visual Vision.'
          : 'Area dalam dan luar keempat tepi bingkai sudah pas tanpa foto terpotong maupun sisa UI.',
    };
  }

  function fuseDualZoneEvaluations(visionEval, localEval, options) {
    const opts = options || {};
    const maxTrim = typeof opts.maxTrim === 'number' ? opts.maxTrim : 0.18;
    const maxExpand = typeof opts.maxExpand === 'number' ? opts.maxExpand : 0.14;
    const deadzone = typeof opts.deadzone === 'number' ? opts.deadzone : 0.006;

    function clampOne(val) {
      const n = Number(val || 0);
      if (!Number.isFinite(n) || Math.abs(n) < deadzone) return 0;
      return Number(Math.max(-maxExpand, Math.min(maxTrim, n)).toFixed(4));
    }
    function clampBoxAdj(raw) {
      const src = raw || {};
      const out = {
        left: clampOne(src.left),
        top: clampOne(src.top),
        right: clampOne(src.right),
        bottom: clampOne(src.bottom),
      };
      if (1 - out.left - out.right < 0.65) { out.left = 0; out.right = 0; }
      if (1 - out.top - out.bottom < 0.65) { out.top = 0; out.bottom = 0; }
      return out;
    }

    const localAdj = localEval ? clampBoxAdj(localEval.edgeAdjustments) : { left: 0, top: 0, right: 0, bottom: 0 };
    const localConf = (localEval && localEval.edgeConfidence) || { left: 0, top: 0, right: 0, bottom: 0 };

    if (!visionEval || !visionEval.ok) {
      const shiftPlan = decomposeEdgeAdjustmentsToShiftAndResize(localAdj, deadzone);
      const overcropped = localAdj.left < 0 || localAdj.top < 0 || localAdj.right < 0 || localAdj.bottom < 0;
      const undercropped = localAdj.left > 0 || localAdj.top > 0 || localAdj.right > 0 || localAdj.bottom > 0;
      const hasAdjustment = overcropped || undercropped;
      return {
        clean: !hasAdjustment,
        hasAdjustment,
        overcropped,
        undercropped,
        edgeAdjustments: localAdj,
        shiftPlan,
        source: hasAdjustment ? 'local' : 'clean',
        rescuedEdges: [],
        reasoning: (localEval && localEval.reasoning) || 'Pemeriksaan piksel lokal selesai.',
      };
    }

    const visionHasRawAdj = !visionEval.cropClean && Boolean(visionEval.hasAdjustment);
    const visionAdj = visionHasRawAdj ? clampBoxAdj(visionEval.edgeAdjustments) : { left: 0, top: 0, right: 0, bottom: 0 };
    const visionConf = Number.isFinite(Number(visionEval.confidence)) ? Number(visionEval.confidence) : 0.85;

    const localVerticalShiftPair =
      ((localAdj.top > 0 && localAdj.bottom < 0) || (localAdj.top < 0 && localAdj.bottom > 0)) &&
      (localConf.top + localConf.bottom) / 2 >= 0.86 &&
      Math.min(localConf.top, localConf.bottom) >= 0.82 &&
      Math.min(Math.abs(localAdj.top), Math.abs(localAdj.bottom)) >= 0.018;
    const localHorizontalShiftPair =
      ((localAdj.left > 0 && localAdj.right < 0) || (localAdj.left < 0 && localAdj.right > 0)) &&
      (localConf.left + localConf.right) / 2 >= 0.86 &&
      Math.min(localConf.left, localConf.right) >= 0.82 &&
      Math.min(Math.abs(localAdj.left), Math.abs(localAdj.right)) >= 0.018;

    const edges = ['left', 'top', 'right', 'bottom'];
    const fused = { left: 0, top: 0, right: 0, bottom: 0 };
    const rescuedEdges = [];
    let usedVision = false;
    let usedLocal = false;

    for (let i = 0; i < edges.length; i++) {
      const edge = edges[i];
      const v = visionAdj[edge];
      const l = localAdj[edge];
      const lc = localConf[edge] || 0;
      const isPartOfLocalShiftPair =
        ((edge === 'top' || edge === 'bottom') && localVerticalShiftPair) ||
        ((edge === 'left' || edge === 'right') && localHorizontalShiftPair);

      if (v !== 0 && l !== 0) {
        if (v * l > 0) {
          const weightLocal = lc >= 0.86 && Math.abs(l - v) <= 0.035 ? 0.55 : 0.4;
          fused[edge] = clampOne(v * (1 - weightLocal) + l * weightLocal);
          usedVision = true;
          usedLocal = true;
        } else {
          if (lc >= 0.92 && Math.abs(v) < 0.022) {
            fused[edge] = l;
            usedLocal = true;
            rescuedEdges.push(edge);
          } else if (visionConf >= 0.86 && Math.abs(v) >= 0.025) {
            fused[edge] = v;
            usedVision = true;
          } else {
            fused[edge] = 0;
          }
        }
      } else if (v !== 0 && l === 0) {
        if (Math.abs(v) >= 0.018 && visionConf >= 0.82) {
          fused[edge] = v;
          usedVision = true;
        }
      } else if (v === 0 && l !== 0) {
        const allowRescue = isPartOfLocalShiftPair || (!visionEval.cropClean && lc >= 0.85);
        if (allowRescue && Math.abs(l) >= Math.max(deadzone, 0.015) && Math.abs(l) <= 0.10) {
          fused[edge] = l;
          usedLocal = true;
          rescuedEdges.push(edge);
        }
      }
    }

    const finalAdj = clampBoxAdj(fused);
    const shiftPlan = decomposeEdgeAdjustmentsToShiftAndResize(finalAdj, deadzone);
    const overcropped = finalAdj.left < 0 || finalAdj.top < 0 || finalAdj.right < 0 || finalAdj.bottom < 0;
    const undercropped = finalAdj.left > 0 || finalAdj.top > 0 || finalAdj.right > 0 || finalAdj.bottom > 0;
    const hasAdjustment = overcropped || undercropped;

    let source = 'clean';
    if (hasAdjustment) {
      if (rescuedEdges.length > 0 && !usedVision && shiftPlan.hasShift) {
        source = 'fused_local_shift_rescue';
      } else if (usedLocal) {
        source = 'fused_vision_plus_local';
      } else {
        source = 'vision';
      }
    }

    const reasoning = !hasAdjustment
      ? (visionEval.reasoning || (localEval && localEval.reasoning) || 'Verifikasi gabungan Vision + piksel lokal: keempat tepi sudah bersih.')
      : rescuedEdges.length > 0
        ? 'Fusi Vision + piksel lokal mendeteksi koreksi tepi (' + rescuedEdges.join(', ') + ')' + (shiftPlan.hasShift ? ' — posisi bingkai perlu digeser' : '') + '.'
        : (visionEval.reasoning || (localEval && localEval.reasoning) || 'Ditemukan penyesuaian tepi bingkai.');

    return {
      clean: !hasAdjustment,
      hasAdjustment,
      overcropped,
      undercropped,
      edgeAdjustments: finalAdj,
      shiftPlan,
      source,
      rescuedEdges,
      reasoning,
    };
  }

  function formatDescription(platform, rawAccount) {
    const cleaned = String(rawAccount || '')
      .replace(/[\\r\\n\\t]+/g, ' ')
      .replace(/\\s*[·•]\\s*(ikuti|follow|mengikuti|following).*$/i, '')
      .trim();
    if (!cleaned || cleaned.length < 2) return null;
    if (platform === 'instagram') {
      const handle = cleaned.replace(/^@+/, '').split(/\\s+/)[0].replace(/[^a-zA-Z0-9._]/g, '');
      return handle.length >= 2 ? 'Instagram @' + handle : null;
    }
    if (platform === 'tiktok') {
      const handle = cleaned.replace(/^@+/, '').split(/\\s+/)[0].replace(/[^a-zA-Z0-9._]/g, '');
      return handle.length >= 2 ? 'TikTok @' + handle : null;
    }
    if (platform === 'twitter') {
      const handle = cleaned
        .replace(/\\s*[·•]\\s*(subscribe|berlangganan|\\d+\\s*(s|m|h|j|d|w)).*$/i, '')
        .replace(/^@+/, '')
        .split(/\\s+/)[0]
        .replace(/[^a-zA-Z0-9_]/g, '');
      return handle.length >= 2 ? 'X @' + handle : null;
    }
    if (platform === 'tinder') {
      const name = cleaned
        .replace(/[✓✔✔︎☑️✅🔥✨]+/g, ' ')
        .replace(/\\s*[·•|]\\s*(recently active|aktif baru-baru ini|verified|terverifikasi|\\d+\\s*(km|kilometer|miles?|mi)\\b).*$/i, '')
        .replace(/\\s+(recently active|aktif baru-baru ini|lives in\\b|tinggal di\\b|\\d+\\s*(km|kilometer|miles?|mi)\\s*(away|dari sini)?).*$/i, '')
        .replace(/(?:,\\s*|\\s+)(?:1[89]|[2-8]\\d)(?:\\s|$).*$/, '')
        .replace(/[^a-zA-Z0-9\\s.'-]+/g, ' ')
        .replace(/\\s{2,}/g, ' ')
        .trim();
      return name.length >= 2 ? 'Tinder: ' + name : null;
    }
    if (platform === 'facebook') {
      return 'Facebook: ' + cleaned;
    }
    return null;
  }

  const STORIES_TRAY_KEYWORDS = [
    'cerita anda',
    'your story',
    'buat cerita',
    'create story',
    'tambah ke cerita',
    'add to story',
    'cerita lainnya',
    'close friends',
  ];

  const UI_NOISE_EXACT = new Set([
    'instagram', 'facebook', 'tiktok', 'twitter', 'tinder', 'reels', 'stories', 'story',
    'beranda', 'home', 'explore', 'jelajahi', 'cari', 'search', 'profil', 'profile',
    'sponsored', 'bersponsor', 'iklan', 'ad', 'ads', 'ikuti', 'follow', 'mengikuti', 'following',
    'disarankan', 'suggested', 'original', 'audio', 'live', 'suka', 'likes', 'like',
    'komentar', 'comments', 'bagikan', 'share', 'teman', 'friends', 'untuk', 'for', 'you',
    'inbox', 'kotak', 'masuk', 'kirim', 'pesan', 'send', 'message',
    'post', 'posts', 'repost', 'reposted', 'retweet', 'reply', 'replies', 'bookmark',
    'views', 'tayangan', 'grok', 'subscribe', 'berlangganan', 'matches', 'match',
    'super', 'boost', 'rewind', 'nope', 'verified', 'terverifikasi', 'about', 'tentang', 'passions', 'minat',
  ]);

  const UI_NOISE_PHRASES = [
    /^sponsored$/i,
    /^bersponsor$/i,
    /^disarankan untuk anda/i,
    /^suggested for you/i,
    /^paid partnership/i,
    /^kemitraan berbayar/i,
    /^original audio/i,
    /^audio asli/i,
    /^disukai oleh/i,
    /^liked by/i,
    /^lihat semua/i,
    /^view all/i,
    /^lihat terjemahan/i,
    /^see translation/i,
    /^kirim pesan/i,
    /^send message/i,
    /^tambahkan komentar/i,
    /^add a? ?comment/i,
    /^for you$/i,
    /^untuk anda$/i,
    /^recently active/i,
    /^aktif baru-baru ini/i,
    /^active today/i,
    /^lives in\\b/i,
    /^tinggal di\\b/i,
    /^reposted$/i,
    /^diposting ulang/i,
    /^show more$/i,
    /^tampilkan lebih banyak/i,
    /^translate post/i,
    /^terjemahkan postingan/i,
    /^\\d+\\s*(km|kilometer|miles?|mi)\\s*(away|dari sini)?\\b/i,
    /^\\d[\\d.,\\s]*(k|m|rb|jt)?\\s*(suka|likes?|komentar|comments?|tayangan|views?|reposts?|replies?)\\b/i,
    /^\\d{1,2}[:.]\\d{2}\\b/,
  ];

  const CALENDAR_NON_NAMES = new Set([
    'jan', 'feb', 'mar', 'apr', 'may', 'mei', 'jun', 'jul', 'aug', 'agu', 'sep', 'oct', 'okt', 'nov', 'dec', 'des',
    'january', 'february', 'march', 'april', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
    'januari', 'februari', 'maret', 'agustus', 'oktober', 'desember',
    'mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun',
    'senin', 'selasa', 'rabu', 'kamis', 'jumat', 'sabtu', 'minggu',
    'part', 'day', 'hari', 'episode', 'chapter', 'page', 'room', 'floor', 'level', 'no', 'top',
  ]);

  const COMMON_CAPTION_NON_HANDLES = new Set([
    'the', 'this', 'that', 'with', 'from', 'just', 'when', 'what', 'your', 'have', 'more',
    'today', 'photo', 'video', 'good', 'morning', 'night', 'yang', 'dan', 'ini', 'itu',
    'dari', 'untuk', 'dengan', 'pada', 'hari', 'pagi', 'siang', 'sore', 'malam', 'selamat',
    'cahaya', 'foto', 'kali', 'baru', 'lagi', 'bisa', 'tidak', 'sudah', 'kalau', 'ketika',
    'saat', 'disukai', 'liked',
  ]);

  function planLocalUsernameRois(cropBox) {
    const rois = [];
    const topBar = Math.max(0, cropBox.y);
    const bottomEdge = Math.min(1, cropBox.y + cropBox.height);
    const bottomBar = Math.max(0, 1 - bottomEdge);

    if (topBar >= 0.065) {
      const stripTop = Math.max(0.032, topBar - 0.088);
      const stripHeight = Math.max(0.035, topBar - stripTop - 0.004);
      if (stripHeight >= 0.03) {
        rois.push({
          zone: 'post_header',
          x: 0.11,
          y: Number(stripTop.toFixed(4)),
          width: 0.72,
          height: Number(stripHeight.toFixed(4)),
          fullStripY: Number(stripTop.toFixed(4)),
          fullStripHeight: Number(stripHeight.toFixed(4)),
        });
      }
    }

    if (topBar >= 0.16) {
      const upperTop = Math.max(0.042, topBar - 0.23);
      const upperBottom = Math.max(upperTop + 0.04, topBar - 0.072);
      const upperHeight = upperBottom - upperTop;
      if (upperHeight >= 0.04) {
        rois.push({
          zone: 'tweet_header',
          x: 0.04,
          y: Number(upperTop.toFixed(4)),
          width: 0.9,
          height: Number(upperHeight.toFixed(4)),
          fullStripY: Number(upperTop.toFixed(4)),
          fullStripHeight: Number(upperHeight.toFixed(4)),
        });
      }
    }

    if (bottomBar >= 0.095 && bottomEdge <= 0.905) {
      const capTop = Math.min(0.875, bottomEdge + 0.042);
      const capHeight = Math.min(0.11, Math.max(0, 0.945 - capTop));
      if (capHeight >= 0.04) {
        rois.push({
          zone: 'post_caption',
          x: 0.015,
          y: Number(capTop.toFixed(4)),
          width: 0.72,
          height: Number(capHeight.toFixed(4)),
        });
      }
    }

    if (cropBox.height >= 0.52 && bottomBar >= 0.08) {
      const ovTop = Math.max(cropBox.y + 0.3, bottomEdge - 0.175);
      const ovHeight = Math.max(0.06, bottomEdge - ovTop - 0.01);
      if (ovHeight >= 0.055 && ovTop + ovHeight <= 1) {
        rois.push({
          zone: 'card_overlay_bottom',
          x: Number(Math.max(0, cropBox.x + 0.015).toFixed(4)),
          y: Number(ovTop.toFixed(4)),
          width: Number(Math.min(0.75, Math.max(0.25, cropBox.width * 0.78)).toFixed(4)),
          height: Number(ovHeight.toFixed(4)),
        });
      }
    }

    if (topBar <= 0.085 && cropBox.height >= 0.7) {
      const storyTop = Math.min(0.14, cropBox.y + 0.016);
      rois.push({
        zone: 'story_header',
        x: 0.11,
        y: Number(storyTop.toFixed(4)),
        width: 0.62,
        height: 0.072,
      });
    }

    return rois;
  }

  function detectStoriesTrayInStripRGBA(data, width, height, bgRgb) {
    if (width < 60 || height < 10 || data.length < width * height * 4) {
      return {
        isStoriesTray: false,
        avatarClusterCount: 0,
        midChromaRatio: 0,
        reason: 'Strip terlalu kecil untuk pemeriksaan baris Stories.',
      };
    }

    const bg = Array.isArray(bgRgb) && bgRgb.length >= 3 ? bgRgb : [16, 16, 18];
    const bins = 24;
    const binWidth = width / bins;
    const avatarYEnd = Math.max(4, Math.floor(height * 0.68));
    const stepY = Math.max(1, Math.floor(avatarYEnd / 18));

    const binNonBg = new Float32Array(bins);
    const binChroma = new Float32Array(bins);
    let midSamples = 0;
    let midChromaHits = 0;

    for (let b = 0; b < bins; b++) {
      const x0 = Math.floor(b * binWidth);
      const x1 = Math.min(width, Math.floor((b + 1) * binWidth));
      const stepX = Math.max(1, Math.floor((x1 - x0) / 6));
      let n = 0, nonBg = 0, chroma = 0;

      for (let y = 1; y < avatarYEnd; y += stepY) {
        for (let x = x0; x < x1; x += stepX) {
          const i = (y * width + x) * 4;
          const r = data[i], g = data[i + 1], bl = data[i + 2];
          const diff = Math.abs(r - bg[0]) + Math.abs(g - bg[1]) + Math.abs(bl - bg[2]);
          const sat = Math.max(r, g, bl) - Math.min(r, g, bl);
          if (diff > 55) nonBg++;
          if (sat >= 34 && diff > 45) chroma++;
          if (b >= 6 && b <= 19) {
            midSamples++;
            if (sat >= 34 && diff > 45) midChromaHits++;
          }
          n++;
        }
      }

      binNonBg[b] = nonBg / Math.max(1, n);
      binChroma[b] = chroma / Math.max(1, n);
    }

    let clusters = 0;
    let oversizedClusters = 0;
    let bgGapBins = 0;
    let inCluster = false;
    let clusterWidthBins = 0;
    let clusterHasChroma = false;

    for (let b = 0; b < bins; b++) {
      if (binNonBg[b] < 0.28) bgGapBins++;
      const isAvatarBin = binNonBg[b] >= 0.34 && binChroma[b] >= 0.16;
      if (isAvatarBin) {
        if (!inCluster) {
          inCluster = true;
          clusterWidthBins = 1;
          clusterHasChroma = binChroma[b] >= 0.18;
        } else {
          clusterWidthBins++;
          if (binChroma[b] >= 0.18) clusterHasChroma = true;
        }
      } else if (inCluster) {
        if (clusterWidthBins >= 8) oversizedClusters++;
        else if (clusterWidthBins >= 2 && clusterHasChroma) clusters++;
        inCluster = false;
        clusterWidthBins = 0;
        clusterHasChroma = false;
      }
    }
    if (inCluster) {
      if (clusterWidthBins >= 8) oversizedClusters++;
      else if (clusterWidthBins >= 2 && clusterHasChroma) clusters++;
    }

    const midChromaRatio = Number((midChromaHits / Math.max(1, midSamples)).toFixed(3));
    const isStoriesTray =
      (clusters >= 3 && bgGapBins >= 3) ||
      (clusters >= 2 && oversizedClusters === 0 && bgGapBins >= 4 && midChromaRatio >= 0.3);

    return {
      isStoriesTray,
      avatarClusterCount: clusters,
      midChromaRatio,
      reason: isStoriesTray
        ? 'Terdeteksi ' + clusters + ' lingkaran avatar berwarna sejajar (baris Stories) di atas foto — diabaikan agar tidak salah ambil username.'
        : oversizedClusters > 0
          ? 'Strip berisi objek lebar (bukan lingkaran avatar Stories).'
          : 'Strip header sesuai pola avatar tunggal milik postingan.',
    };
  }

  function isOcrNoiseLine(line) {
    const trimmed = String(line || '').trim();
    if (!trimmed || trimmed.length < 2) return true;
    const lower = trimmed.toLowerCase();
    if (UI_NOISE_EXACT.has(lower)) return true;
    for (let i = 0; i < UI_NOISE_PHRASES.length; i++) {
      if (UI_NOISE_PHRASES[i].test(trimmed)) return true;
    }
    return false;
  }

  function isLikelyInstagramHandle(token) {
    const clean = String(token || '').replace(/^@+/, '').replace(/[,:;!?]+$/, '');
    if (clean.length < 3 || clean.length > 30) return false;
    if (!/^[a-z0-9][a-z0-9._]*[a-z0-9_]$/.test(clean)) return false;
    if (/\\.\\./.test(clean)) return false;
    const letters = clean.replace(/[^a-z]/g, '');
    if (letters.length < 2) return false;
    if (UI_NOISE_EXACT.has(clean)) return false;
    return true;
  }

  function hasStoriesTrayTextCue(fullText, lines) {
    const lowerAll = String(fullText || '').toLowerCase();
    for (let i = 0; i < STORIES_TRAY_KEYWORDS.length; i++) {
      if (lowerAll.indexOf(STORIES_TRAY_KEYWORDS[i]) !== -1) return true;
    }
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmedLine = String(line.text || '').trim();
      if (!trimmedLine || trimmedLine.indexOf(',') !== -1) continue;
      const tokens = trimmedLine
        .split(/\\s+/)
        .map((t) => t.replace(/^[^a-zA-Z0-9@_]+|[^a-zA-Z0-9._]+$/g, ''))
        .filter(Boolean);
      const handleTokens = tokens.filter((t) => t === t.toLowerCase() && isLikelyInstagramHandle(t));
      if (handleTokens.length >= 3) return true;
      if (Array.isArray(line.words) && line.words.length >= 3) {
        const validWords = line.words.filter((w) => w && String(w.text || '').trim().length >= 3 && w.bbox);
        if (validWords.length >= 3) {
          const minX = Math.min.apply(null, validWords.map((w) => w.bbox.x0));
          const maxX = Math.max.apply(null, validWords.map((w) => w.bbox.x1));
          const handlesInWords = validWords.filter((w) => {
            const clean = String(w.text || '').trim().replace(/^[^a-zA-Z0-9@_]+|[^a-zA-Z0-9._]+$/g, '');
            return clean === clean.toLowerCase() && isLikelyInstagramHandle(clean);
          });
          if (handlesInWords.length >= 3 && maxX - minX > 120) return true;
        }
      }
    }
    return false;
  }

  function isLikelyTwitterHandle(token) {
    const clean = String(token || '').replace(/^@+/, '').replace(/[,:;!?·•]+$/, '');
    if (clean.length < 2 || clean.length > 15) return false;
    if (!/^[a-zA-Z0-9_]+$/.test(clean)) return false;
    const letters = clean.replace(/[^a-zA-Z]/g, '');
    if (letters.length < 2) return false;
    if (UI_NOISE_EXACT.has(clean.toLowerCase())) return false;
    return true;
  }

  function extractTwitterHeaderCandidate(region, platformHint) {
    if (platformHint === 'instagram' || platformHint === 'facebook' || platformHint === 'tinder' || platformHint === 'tiktok') {
      return null;
    }
    const rawLines = Array.isArray(region.lines) && region.lines.length > 0
      ? region.lines.map((l) => String(l.text || ''))
      : String(region.text || '').split(/\\r?\\n/);
    for (let i = 0; i < rawLines.length; i++) {
      const line = rawLines[i].trim();
      if (!line) continue;
      const match = line.match(/(?:^|\\s)@([a-zA-Z0-9_]{2,15})(?=\\s|[·•|]|$)/);
      if (!match) continue;
      const handle = match[1];
      if (!isLikelyTwitterHandle(handle)) continue;
      const isLineStartHandle = /^@[a-zA-Z0-9_]{2,15}(\\s*[·•|]\\s*.*)?$/.test(line);
      const hasDisplayPrefix = /^[A-Za-z0-9][^\\n@]{1,36}\\s+@[a-zA-Z0-9_]{2,15}/.test(line);
      const hasTimeCue = /[·•]\\s*\\d+\\s*(s|m|h|j|d|w|hr|jam|mnt)\\b/i.test(line);
      if (platformHint === 'twitter' || isLineStartHandle || hasDisplayPrefix || hasTimeCue) {
        return {
          platform: 'twitter',
          accountName: handle,
          confidence: platformHint === 'twitter' || hasTimeCue || isLineStartHandle ? 0.9 : 0.84,
        };
      }
    }
    return null;
  }

  function hasTinderContextCue(text) {
    return /\\b(tinder|recently active|aktif baru-baru ini|active today|km away|kilometer|miles? away|lives in|tinggal di|about me|tentang saya|passions|verified|terverifikasi)\\b/i.test(String(text || ''));
  }

  function extractTinderProfileCandidate(region, platformHint, allowStandaloneWithHint) {
    if (platformHint === 'instagram' || platformHint === 'facebook' || platformHint === 'tiktok' || platformHint === 'twitter') {
      return null;
    }
    const rawLines = Array.isArray(region.lines) && region.lines.length > 0
      ? region.lines.map((l) => String(l.text || ''))
      : String(region.text || '').split(/\\r?\\n/);
    const fullText = rawLines.join('\\n');
    const hasCue = hasTinderContextCue(fullText) || platformHint === 'tinder';

    for (let i = 0; i < rawLines.length; i++) {
      const cleaned = rawLines[i].replace(/[✓✔✔︎☑️✅🔥✨|•·]+/g, ' ').replace(/\\s+/g, ' ').trim();
      if (!cleaned || isOcrNoiseLine(cleaned)) continue;
      const ageMatch = cleaned.match(/^([A-Z][a-zA-Z'’-]{1,20}(?:\\s+[A-Z][a-zA-Z'’-]{1,18})?)\\s*,?\\s+(1[89]|[2-7]\\d)(?:\\s|$)/);
      if (ageMatch) {
        const candidateName = ageMatch[1].trim();
        const firstWordLower = candidateName.split(/\\s+/)[0].toLowerCase();
        if (!UI_NOISE_EXACT.has(firstWordLower) && !CALENDAR_NON_NAMES.has(firstWordLower) && !COMMON_CAPTION_NON_HANDLES.has(firstWordLower)) {
          return {
            platform: 'tinder',
            accountName: candidateName,
            confidence: hasCue ? 0.9 : 0.84,
          };
        }
      }
    }

    if (allowStandaloneWithHint && platformHint === 'tinder') {
      for (let i = 0; i < rawLines.length; i++) {
        const cleaned = rawLines[i].replace(/[✓✔✔︎☑️✅🔥✨|•·]+/g, ' ').replace(/[^a-zA-Z\\s'’-]/g, ' ').replace(/\\s+/g, ' ').trim();
        if (!cleaned || isOcrNoiseLine(cleaned)) continue;
        const words = cleaned.split(/\\s+/).filter(Boolean);
        const firstLower = (words[0] || '').toLowerCase();
        if (words.length >= 1 && words.length <= 2 && cleaned.length >= 2 && cleaned.length <= 26 && /^[A-Z]/.test(cleaned) && !UI_NOISE_EXACT.has(firstLower) && !CALENDAR_NON_NAMES.has(firstLower)) {
          return { platform: 'tinder', accountName: cleaned, confidence: 0.78 };
        }
      }
    }
    return null;
  }

  function parseLocalUsernameFromOcr(regions, options) {
    const opts = options || {};
    const platformHint = opts.platformHint || 'unknown';
    let rejectedStoriesTray = false;
    const list = Array.isArray(regions) ? regions : [];

    const headerRegion = list.find((r) => r && r.zone === 'post_header');
    const tweetHeaderRegion = list.find((r) => r && r.zone === 'tweet_header');
    const captionRegion = list.find((r) => r && r.zone === 'post_caption');
    const cardOverlayRegion = list.find((r) => r && r.zone === 'card_overlay_bottom');
    const storyRegion = list.find((r) => r && r.zone === 'story_header');

    let headerCandidate = null;
    if (headerRegion) {
      const headerLines = Array.isArray(headerRegion.lines) && headerRegion.lines.length > 0
        ? headerRegion.lines
        : String(headerRegion.text || '').split(/\\r?\\n/).map((text) => ({ text }));

      if (headerRegion.storiesTrayDetected || hasStoriesTrayTextCue(headerRegion.text || '', headerLines)) {
        rejectedStoriesTray = true;
      } else {
        headerCandidate = extractTwitterHeaderCandidate(headerRegion, platformHint);

        if (!headerCandidate) {
          const cleanedLines = headerLines
            .map((l) => String(l.text || '').replace(/[|•·]/g, ' · ').replace(/\\s+/g, ' ').trim())
            .filter((l) => !isOcrNoiseLine(l));
          if (cleanedLines.length > 0) {
            const firstLine = cleanedLines[0]
              .replace(/\\s*[·•]\\s*(ikuti|follow|mengikuti|following|sponsored|bersponsor).*$/i, '')
              .replace(/\\s+(ikuti|follow|mengikuti|following)\\s*$/i, '')
              .replace(/\\s*[·•]\\s*\\d+\\s*(s|m|h|j|d|w|hr|jam|mnt|hari)\\b.*$/i, '')
              .replace(/\\s*[©®✓✔]+\\s*$/g, '')
              .replace(/\\s+\\.\\.\\.\\s*$/g, '')
              .trim();
            if (firstLine && !isOcrNoiseLine(firstLine)) {
              const words = firstLine.split(/\\s+/).filter(Boolean);
              const firstTokenRaw = words.length ? words[0].replace(/^[^a-zA-Z0-9@_]+|[^a-zA-Z0-9._]+$/g, '') : '';
              const firstTokenLower = firstTokenRaw.toLowerCase();

              if (platformHint === 'tiktok' || firstTokenRaw.startsWith('@')) {
                const cleanHandle = firstTokenLower.replace(/^@+/, '');
                if (isLikelyInstagramHandle(cleanHandle)) {
                  headerCandidate = { platform: platformHint === 'instagram' ? 'instagram' : 'tiktok', accountName: cleanHandle, confidence: 0.84 };
                }
              }

              if (!headerCandidate && platformHint !== 'facebook' && platformHint !== 'tinder') {
                const hasLowerShape =
                  isLikelyInstagramHandle(firstTokenRaw) &&
                  (firstTokenRaw === firstTokenLower || /[._]/.test(firstTokenRaw)) &&
                  (words.length === 1 || /^(ikuti|follow|mengikuti|following|\\d+[smhjdw]|·|•|\\.\\.\\.)$/i.test(words[1]) || platformHint === 'instagram');
                if (hasLowerShape) {
                  headerCandidate = { platform: 'instagram', accountName: firstTokenLower, confidence: /[._]/.test(firstTokenLower) ? 0.88 : 0.8 };
                }
              }

              if (!headerCandidate) {
                const fbCandidate = firstLine
                  .replace(/^[^a-zA-Z0-9]+/, '')
                  .replace(/\\s+\\d+\\s*(m|h|j|d|hr|jam|mnt|hari)\\b.*$/i, '')
                  .replace(/[^a-zA-Z0-9\\s.&'-]+/g, ' ')
                  .replace(/\\s+/g, ' ')
                  .trim();
                const fbWords = fbCandidate.split(/\\s+/).filter(Boolean);
                const looksDisplay =
                  fbCandidate.length >= 3 &&
                  fbCandidate.length <= 45 &&
                  fbWords.length >= 1 &&
                  fbWords.length <= 5 &&
                  /[A-Za-z]{2,}/.test(fbCandidate) &&
                  !isOcrNoiseLine(fbCandidate);
                if (looksDisplay && platformHint !== 'tinder' && platformHint !== 'twitter' && (platformHint === 'facebook' || (fbWords.length >= 2 && /[A-Z]/.test(fbCandidate[0])))) {
                  headerCandidate = { platform: 'facebook', accountName: fbCandidate, confidence: platformHint === 'facebook' ? 0.84 : 0.74 };
                } else if (platformHint === 'instagram' && isLikelyInstagramHandle(firstTokenLower)) {
                  headerCandidate = { platform: 'instagram', accountName: firstTokenLower, confidence: 0.78 };
                }
              }
            }
          }
        }
      }
    }

    let tweetHeaderCandidate = null;
    if (tweetHeaderRegion) {
      const tweetLines = Array.isArray(tweetHeaderRegion.lines) && tweetHeaderRegion.lines.length > 0
        ? tweetHeaderRegion.lines
        : String(tweetHeaderRegion.text || '').split(/\\r?\\n/).map((text) => ({ text }));
      if (tweetHeaderRegion.storiesTrayDetected || hasStoriesTrayTextCue(tweetHeaderRegion.text || '', tweetLines)) {
        rejectedStoriesTray = true;
      } else {
        tweetHeaderCandidate = extractTwitterHeaderCandidate(tweetHeaderRegion, platformHint);
      }
    }

    let captionCandidate = null;
    if (captionRegion) {
      const tinderCap = extractTinderProfileCandidate(captionRegion, platformHint, false);
      if (tinderCap && (platformHint === 'tinder' || hasTinderContextCue(captionRegion.text || ''))) {
        captionCandidate = tinderCap;
      } else if (platformHint !== 'facebook' && platformHint !== 'tinder' && platformHint !== 'twitter') {
        const capLines = Array.isArray(captionRegion.lines) && captionRegion.lines.length > 0
          ? captionRegion.lines.map((l) => l.text)
          : String(captionRegion.text || '').split(/\\r?\\n/);
        for (let i = 0; i < capLines.length; i++) {
          const line = String(capLines[i] || '').trim();
          if (!line || isOcrNoiseLine(line)) continue;
          if (/^(disukai|liked)\\b/i.test(line)) continue;
          const tokens = line.split(/\\s+/).filter(Boolean);
          if (tokens.length < 2) continue;
          const firstToken = tokens[0].replace(/^@+/, '').replace(/[^a-zA-Z0-9._]/g, '');
          if (
            firstToken === firstToken.toLowerCase() &&
            isLikelyInstagramHandle(firstToken) &&
            !COMMON_CAPTION_NON_HANDLES.has(firstToken) &&
            (/[._0-9]/.test(firstToken) || firstToken.length >= 5)
          ) {
            captionCandidate = { platform: 'instagram', accountName: firstToken, confidence: /[._]/.test(firstToken) ? 0.82 : 0.7 };
            break;
          }
        }
      }
    }

    if (headerCandidate && captionCandidate && headerCandidate.accountName.toLowerCase() === captionCandidate.accountName.toLowerCase()) {
      const desc = formatDescription(headerCandidate.platform, headerCandidate.accountName);
      if (desc) {
        return {
          found: true,
          platform: headerCandidate.platform,
          accountName: headerCandidate.accountName,
          formattedDescription: desc,
          source: 'post_header',
          rejectedStoriesTray,
          confidence: 0.95,
          reasoning: 'Username "' + desc + '" terkonfirmasi lokal di header postingan dan awal caption.',
        };
      }
    }

    if (tweetHeaderCandidate && (!headerCandidate || headerCandidate.confidence < tweetHeaderCandidate.confidence)) {
      const desc = formatDescription(tweetHeaderCandidate.platform, tweetHeaderCandidate.accountName);
      if (desc) {
        return {
          found: true,
          platform: tweetHeaderCandidate.platform,
          accountName: tweetHeaderCandidate.accountName,
          formattedDescription: desc,
          source: 'tweet_header',
          rejectedStoriesTray,
          confidence: tweetHeaderCandidate.confidence,
          reasoning: 'Username "' + desc + '" terdeteksi lokal dari header postingan X/Twitter di atas foto.',
        };
      }
    }

    if (headerCandidate) {
      const desc = formatDescription(headerCandidate.platform, headerCandidate.accountName);
      if (desc) {
        return {
          found: true,
          platform: headerCandidate.platform,
          accountName: headerCandidate.accountName,
          formattedDescription: desc,
          source: 'post_header',
          rejectedStoriesTray,
          confidence: headerCandidate.confidence,
          reasoning: 'Username "' + desc + '" terdeteksi lokal dari header postingan tepat di atas foto.',
        };
      }
    }

    if (captionCandidate) {
      const desc = formatDescription(captionCandidate.platform, captionCandidate.accountName);
      if (desc) {
        return {
          found: true,
          platform: captionCandidate.platform,
          accountName: captionCandidate.accountName,
          formattedDescription: desc,
          source: 'post_caption',
          rejectedStoriesTray,
          confidence: captionCandidate.confidence,
          reasoning: rejectedStoriesTray
            ? 'Baris Stories di atas diabaikan; identitas "' + desc + '" diambil dari area tepat di bawah foto.'
            : captionCandidate.platform === 'tinder'
              ? 'Profil "' + desc + '" terdeteksi lokal dari kartu bio Tinder tepat di bawah foto.'
              : 'Username "' + desc + '" terdeteksi lokal dari awal caption tepat di bawah foto.',
        };
      }
    }

    if (cardOverlayRegion) {
      let cardCandidate = extractTinderProfileCandidate(cardOverlayRegion, platformHint, true);
      if (!cardCandidate && platformHint !== 'tinder' && platformHint !== 'facebook') {
        const ovLines = Array.isArray(cardOverlayRegion.lines) && cardOverlayRegion.lines.length > 0
          ? cardOverlayRegion.lines.map((l) => l.text)
          : String(cardOverlayRegion.text || '').split(/\\r?\\n/);
        for (let i = 0; i < ovLines.length; i++) {
          const m = String(ovLines[i] || '').trim().match(/^@([a-zA-Z0-9._]{3,30})\\b/);
          if (m) {
            const handle = m[1].toLowerCase();
            if (isLikelyInstagramHandle(handle) && !COMMON_CAPTION_NON_HANDLES.has(handle)) {
              cardCandidate = { platform: 'tiktok', accountName: handle, confidence: 0.84 };
              break;
            }
          }
        }
      }
      if (cardCandidate) {
        const desc = formatDescription(cardCandidate.platform, cardCandidate.accountName);
        if (desc) {
          return {
            found: true,
            platform: cardCandidate.platform,
            accountName: cardCandidate.accountName,
            formattedDescription: desc,
            source: 'card_overlay_bottom',
            rejectedStoriesTray,
            confidence: cardCandidate.confidence,
            reasoning: cardCandidate.platform === 'tinder'
              ? 'Nama profil "' + desc + '" terdeteksi lokal dari overlay kartu Tinder di bagian bawah foto.'
              : 'Username "' + desc + '" terdeteksi lokal dari overlay kiri bawah video.',
          };
        }
      }
    }

    if (storyRegion) {
      const stLines = Array.isArray(storyRegion.lines) && storyRegion.lines.length > 0
        ? storyRegion.lines.map((l) => l.text)
        : String(storyRegion.text || '').split(/\\r?\\n/);
      for (let i = 0; i < stLines.length; i++) {
        const line = String(stLines[i] || '').trim();
        if (!line || isOcrNoiseLine(line)) continue;
        const hasCue = /\\b\\d{1,2}\\s*(s|m|h|j|d|w|jam|mnt)\\b/i.test(line) || /^@[a-z0-9][a-z0-9._]{2,29}\\b/i.test(line);
        if (!hasCue && platformHint === 'unknown') continue;
        const tokens = line.split(/\\s+/).filter(Boolean);
        if (!tokens.length) continue;
        const tok = tokens[0].replace(/^@+/, '').replace(/[^a-zA-Z0-9._]/g, '').toLowerCase();
        if (isLikelyInstagramHandle(tok) && !COMMON_CAPTION_NON_HANDLES.has(tok)) {
          const plat = platformHint === 'tiktok' ? 'tiktok' : 'instagram';
          const desc = formatDescription(plat, tok);
          if (desc) {
            return {
              found: true,
              platform: plat,
              accountName: tok,
              formattedDescription: desc,
              source: 'story_header',
              rejectedStoriesTray,
              confidence: hasCue ? 0.82 : 0.72,
              reasoning: 'Username "' + desc + '" terdeteksi lokal dari header Story/overlay kiri atas.',
            };
          }
        }
      }
    }

    return {
      found: false,
      platform: 'unknown',
      accountName: '',
      formattedDescription: '',
      source: 'none',
      rejectedStoriesTray,
      confidence: 0,
      reasoning: rejectedStoriesTray
        ? 'Baris lingkaran Stories terdeteksi di atas foto (foto kemungkinan diperbesar/zoom); username dikosongkan agar tidak salah akun.'
        : 'OCR lokal tidak menemukan username atau nama profil yang menempel langsung pada foto utama.',
    };
  }

  const FILENAME_IMAGE_EXT_RE = /\\.(png|jpe?g|webp|heic|heif|avif|gif)$/i;
  const FILENAME_SCREENSHOT_PREFIX_RE =
    /^(?:screenshot|screen[_ -]?shot|ss[_ -]|tangkapan[_ -]?layar|captura|bildschirmfoto|schermafbeelding|capture[_ -]?d[_ -]?ecran)/i;
  const FILENAME_CAMERA_RE =
    /^(?:(?:IMG|PXL|MVIMG|VID)[_ -]?\\d{4,}(?:[_ -](?:\\d+|HDR|MP|PORTRAIT|NIGHT|BURST|COVER|EDIT))*|(?:DSC|DCIM)[_ -]?\\d{3,}(?:[_ -]\\d+)*|20\\d{6}[_ -]\\d{6}(?:[_ -]\\d+)*)$/i;

  const FILENAME_PACKAGE_RULES = [
    { pattern: /com\\.instagram\\.barcelona/i, platform: 'unknown', appLabel: 'Threads' },
    { pattern: /com\\.instagram\\.(?:android|lite)/i, platform: 'instagram', appLabel: 'Instagram' },
    {
      pattern: /com\\.(?:zhiliaoapp\\.musically(?:\\.go)?|ss\\.android\\.ugc\\.(?:trill|aweme)|tiktok(?:\\.[a-z0-9_]+)?)/i,
      platform: 'tiktok',
      appLabel: 'TikTok',
    },
    { pattern: /com\\.twitter\\.android(?:\\.lite)?/i, platform: 'twitter', appLabel: 'X / Twitter' },
    { pattern: /com\\.tinder(?:\\.tinderlite)?/i, platform: 'tinder', appLabel: 'Tinder' },
    { pattern: /com\\.facebook\\.(?:orca|mlite)/i, platform: 'unknown', appLabel: 'Messenger' },
    { pattern: /com\\.facebook\\.(?:katana|lite|wakizashi)/i, platform: 'facebook', appLabel: 'Facebook' },
    { pattern: /com\\.whatsapp(?:\\.w4b)?/i, platform: 'unknown', appLabel: 'WhatsApp' },
    { pattern: /org\\.telegram\\.messenger/i, platform: 'unknown', appLabel: 'Telegram' },
    { pattern: /com\\.bumble\\.app/i, platform: 'unknown', appLabel: 'Bumble' },
    { pattern: /com\\.snapchat\\.android/i, platform: 'unknown', appLabel: 'Snapchat' },
    { pattern: /com\\.google\\.android\\.youtube/i, platform: 'unknown', appLabel: 'YouTube' },
    { pattern: /com\\.pinterest/i, platform: 'unknown', appLabel: 'Pinterest' },
    { pattern: /com\\.reddit\\.frontpage/i, platform: 'unknown', appLabel: 'Reddit' },
    { pattern: /com\\.android\\.chrome/i, platform: 'unknown', appLabel: 'Chrome' },
    { pattern: /com\\.brave\\.browser/i, platform: 'unknown', appLabel: 'Brave' },
    { pattern: /com\\.sec\\.android\\.app\\.sbrowser/i, platform: 'unknown', appLabel: 'Samsung Internet' },
    { pattern: /org\\.mozilla\\.firefox/i, platform: 'unknown', appLabel: 'Firefox' },
    { pattern: /com\\.sec\\.android\\.gallery3d/i, platform: 'unknown', appLabel: 'Gallery' },
    { pattern: /com\\.google\\.android\\.apps\\.photos/i, platform: 'unknown', appLabel: 'Google Photos' },
  ];

  const FILENAME_OTHER_APP_TOKENS = [
    { tokens: ['threads'], appLabel: 'Threads' },
    { tokens: ['whatsapp', 'wa'], appLabel: 'WhatsApp' },
    { tokens: ['telegram'], appLabel: 'Telegram' },
    { tokens: ['messenger'], appLabel: 'Messenger' },
    { tokens: ['bumble'], appLabel: 'Bumble' },
    { tokens: ['snapchat'], appLabel: 'Snapchat' },
    { tokens: ['youtube'], appLabel: 'YouTube' },
    { tokens: ['pinterest'], appLabel: 'Pinterest' },
    { tokens: ['reddit'], appLabel: 'Reddit' },
    { tokens: ['chrome'], appLabel: 'Chrome' },
    { tokens: ['brave'], appLabel: 'Brave' },
    { tokens: ['firefox'], appLabel: 'Firefox' },
    { tokens: ['gallery', 'galeri'], appLabel: 'Gallery' },
  ];

  function cleanCandidateFileName(raw) {
    return String(raw || '')
      .replace(/[\\u200B-\\u200D\\uFEFF\\u00AD]/g, '')
      .replace(/\\s*\\r?\\n\\s*/g, '')
      .trim()
      .replace(/^["']+|["']+$/g, '');
  }

  function parsePlatformHintFromFileName(rawFileName, source = 'filename_direct') {
    const fileName = cleanCandidateFileName(rawFileName);
    if (!fileName || !FILENAME_IMAGE_EXT_RE.test(fileName)) return null;
    const stem = fileName.replace(FILENAME_IMAGE_EXT_RE, '');
    if (!stem) return null;

    const isScreenshot = FILENAME_SCREENSHOT_PREFIX_RE.test(stem);
    const isCameraPhoto = !isScreenshot && FILENAME_CAMERA_RE.test(stem);

    for (let i = 0; i < FILENAME_PACKAGE_RULES.length; i++) {
      const rule = FILENAME_PACKAGE_RULES[i];
      if (rule.pattern.test(stem)) {
        return {
          fileName,
          platformHint: rule.platform,
          appLabel: rule.appLabel,
          isScreenshot,
          isCameraPhoto: false,
          confidence: rule.platform !== 'unknown' ? (isScreenshot ? 0.98 : 0.88) : 0.9,
          source,
        };
      }
    }

    const rawTokens = stem
      .split(/[_\\-\\s()[\\]]+/)
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
    const tokenSet = new Set(rawTokens);

    if (tokenSet.has('threads')) {
      return { fileName, platformHint: 'unknown', appLabel: 'Threads', isScreenshot, isCameraPhoto: false, confidence: 0.92, source };
    }
    if (tokenSet.has('instagram') || tokenSet.has('instagr') || tokenSet.has('insta') || (isScreenshot && tokenSet.has('ig'))) {
      return { fileName, platformHint: 'instagram', appLabel: 'Instagram', isScreenshot, isCameraPhoto: false, confidence: isScreenshot ? 0.96 : 0.82, source };
    }
    if (tokenSet.has('tiktok') || tokenSet.has('tiktoklite') || tokenSet.has('musically') || (tokenSet.has('tik') && tokenSet.has('tok'))) {
      return { fileName, platformHint: 'tiktok', appLabel: 'TikTok', isScreenshot, isCameraPhoto: false, confidence: isScreenshot ? 0.96 : 0.82, source };
    }
    if (tokenSet.has('tinder') || tokenSet.has('tinderlite')) {
      return { fileName, platformHint: 'tinder', appLabel: 'Tinder', isScreenshot, isCameraPhoto: false, confidence: isScreenshot ? 0.96 : 0.82, source };
    }
    if (tokenSet.has('facebook') || tokenSet.has('fblite') || (isScreenshot && tokenSet.has('fb'))) {
      return { fileName, platformHint: 'facebook', appLabel: 'Facebook', isScreenshot, isCameraPhoto: false, confidence: isScreenshot ? 0.96 : 0.8, source };
    }

    const nonNumericTokens = rawTokens.filter((t) => !/^\\d+$/.test(t));
    const lastNonNumeric = nonNumericTokens[nonNumericTokens.length - 1] || '';
    if (
      tokenSet.has('twitter') ||
      tokenSet.has('tweetdeck') ||
      (isScreenshot && lastNonNumeric === 'x' && nonNumericTokens.length >= 2)
    ) {
      return { fileName, platformHint: 'twitter', appLabel: 'X / Twitter', isScreenshot, isCameraPhoto: false, confidence: isScreenshot ? 0.95 : 0.82, source };
    }

    for (let i = 0; i < FILENAME_OTHER_APP_TOKENS.length; i++) {
      const other = FILENAME_OTHER_APP_TOKENS[i];
      for (let j = 0; j < other.tokens.length; j++) {
        const tok = other.tokens[j];
        if (tokenSet.has(tok) && (tok.length >= 3 || isScreenshot)) {
          return { fileName, platformHint: 'unknown', appLabel: other.appLabel, isScreenshot, isCameraPhoto: false, confidence: 0.85, source };
        }
      }
    }

    if (isScreenshot) {
      return { fileName, platformHint: 'unknown', appLabel: 'Screenshot', isScreenshot: true, isCameraPhoto: false, confidence: 0.65, source };
    }
    if (isCameraPhoto) {
      return { fileName, platformHint: 'unknown', appLabel: 'Kamera', isScreenshot: false, isCameraPhoto: true, confidence: 0.8, source };
    }
    return { fileName, platformHint: 'unknown', appLabel: '', isScreenshot: false, isCameraPhoto: false, confidence: 0.3, source };
  }

  function extractFileNameHintFromInfoText(rawText, source = 'info_panel_text') {
    if (!rawText || typeof rawText !== 'string') return null;
    const cleaned = rawText.replace(/[\\u200B-\\u200D\\uFEFF\\u00AD]/g, '');

    const ariaPrefixMatch = cleaned.match(
      /(?:nama\\s*file|filename|file\\s*name)\\s*[:：]\\s*([^\\r\\n]+?\\.(?:png|jpe?g|webp|heic|heif|avif|gif))/i
    );
    if (ariaPrefixMatch && ariaPrefixMatch[1]) {
      const parsedAria = parsePlatformHintFromFileName(ariaPrefixMatch[1].trim(), 'info_panel_aria');
      if (parsedAria) return parsedAria;
    }

    const rawLines = cleaned.split(/\\r?\\n/).map((l) => l.trim()).filter(Boolean);
    const candidates = [];

    for (let i = 0; i < rawLines.length; i++) {
      const line = rawLines[i];
      if (FILENAME_IMAGE_EXT_RE.test(line)) {
        const directMatch = line.match(/([A-Za-z0-9][A-Za-z0-9_.\\-() ]{1,120}\\.(?:png|jpe?g|webp|heic|heif|avif|gif))$/i);
        if (directMatch && directMatch[1]) {
          candidates.push(directMatch[1].trim());
        }
        continue;
      }
      const looksLikeWrappedStem =
        /^[A-Za-z0-9][A-Za-z0-9_.\\-()]{5,90}$/.test(line) &&
        (/[_\\-.]/.test(line) || FILENAME_SCREENSHOT_PREFIX_RE.test(line));
      if (looksLikeWrappedStem) {
        let stitched = line;
        for (let j = i + 1; j < Math.min(rawLines.length, i + 4); j++) {
          const nextLine = rawLines[j];
          if (!/^[A-Za-z0-9_.\\-()]{1,60}$/.test(nextLine)) break;
          stitched += nextLine;
          if (FILENAME_IMAGE_EXT_RE.test(stitched)) {
            candidates.push(stitched);
            i = j;
            break;
          }
        }
      }
    }

    const inlineMatches = cleaned.match(
      /\\b(?:Screenshot|Screen[_ -]?Shot|Tangkapan|IMG|PXL|MVIMG|DSC)[A-Za-z0-9_.\\-()]*\\.(?:png|jpe?g|webp|heic|heif|avif|gif)\\b/gi
    );
    if (inlineMatches) {
      for (let i = 0; i < inlineMatches.length; i++) candidates.push(inlineMatches[i]);
    }

    let best = null;
    let bestScore = -1;
    for (let i = 0; i < candidates.length; i++) {
      const parsed = parsePlatformHintFromFileName(candidates[i], source);
      if (!parsed) continue;
      const score =
        (parsed.platformHint !== 'unknown' ? 100 : 0) +
        (parsed.isScreenshot ? 40 : 0) +
        (parsed.appLabel ? 15 : 0) +
        parsed.confidence * 10;
      if (score > bestScore) {
        bestScore = score;
        best = parsed;
      }
    }
    return best;
  }

  // PILLAR 1: Pre-Drag Clean-Image Boundary Snapping
  function refineCropBoxOnOriginalRGBA(data, width, height, candidateBox, options) {
    const opts = options || {};
    const zeroDeltas = { left: 0, top: 0, right: 0, bottom: 0 };
    if (
      width < 48 ||
      height < 48 ||
      data.length < width * height * 4 ||
      !candidateBox ||
      candidateBox.width < 0.15 ||
      candidateBox.height < 0.15
    ) {
      return {
        refined: false,
        cropBox: candidateBox,
        deltas: zeroDeltas,
        snappedEdges: [],
        commentPillSnapped: false,
        reasoning: 'Ukuran gambar atau kotak kandidat terlalu kecil untuk penyempurnaan pra-crop.',
      };
    }

    const x0 = Math.max(0, Math.min(width - 2, Math.round(candidateBox.x * width)));
    const y0 = Math.max(0, Math.min(height - 2, Math.round(candidateBox.y * height)));
    const x1 = Math.max(x0 + 16, Math.min(width - 1, Math.round((candidateBox.x + candidateBox.width) * width) - 1));
    const y1 = Math.max(y0 + 16, Math.min(height - 1, Math.round((candidateBox.y + candidateBox.height) * height) - 1));
    const boxW = x1 - x0 + 1;
    const boxH = y1 - y0 + 1;

    let origBg = Array.isArray(opts.origBgRgb) ? opts.origBgRgb : null;
    if (!origBg) {
      const bgRs = [], bgGs = [], bgBs = [];
      const sampleMarginRow = (ry) => {
        if (ry < 0 || ry >= height) return;
        for (let px = 2; px < width - 2; px += Math.max(2, Math.floor(width / 24))) {
          const idx = (ry * width + px) * 4;
          bgRs.push(data[idx]); bgGs.push(data[idx + 1]); bgBs.push(data[idx + 2]);
        }
      };
      if (y0 >= 8) {
        sampleMarginRow(Math.max(0, y0 - 3));
        sampleMarginRow(Math.max(0, Math.floor(y0 * 0.5)));
      }
      if (y1 <= height - 9) {
        sampleMarginRow(Math.min(height - 1, y1 + 3));
        sampleMarginRow(Math.min(height - 1, height - 4));
      }
      if (bgRs.length >= 10) {
        bgRs.sort((a, b) => a - b); bgGs.sort((a, b) => a - b); bgBs.sort((a, b) => a - b);
        const mid = Math.floor(bgRs.length / 2);
        const mr = bgRs[mid], mg = bgGs[mid], mb = bgBs[mid];
        let closeHits = 0;
        for (let i = 0; i < bgRs.length; i++) {
          if (Math.abs(bgRs[i] - mr) + Math.abs(bgGs[i] - mg) + Math.abs(bgBs[i] - mb) <= 24) closeHits++;
        }
        if (closeHits / bgRs.length >= 0.65) origBg = [mr, mg, mb];
      }
    }

    const maxWinRatio = Math.min(0.085, Math.max(0.02, typeof opts.maxWindowRatio === 'number' ? opts.maxWindowRatio : 0.055));
    const winY = Math.max(6, Math.min(72, Math.round(height * maxWinRatio)));
    const winX = Math.max(6, Math.min(72, Math.round(width * maxWinRatio)));

    const localBox = opts.localCropBox || null;
    const maxLocalOutY = Math.max(winY, Math.min(96, Math.round(height * 0.095)));
    const maxLocalOutX = Math.max(winX, Math.min(96, Math.round(width * 0.095)));
    const localX0 = localBox && localBox.width >= 0.15 ? Math.round(localBox.x * width) : x0;
    const localY0 = localBox && localBox.height >= 0.15 ? Math.round(localBox.y * height) : y0;
    const localX1 = localBox && localBox.width >= 0.15 ? Math.round((localBox.x + localBox.width) * width) - 1 : x1;
    const localY1 = localBox && localBox.height >= 0.15 ? Math.round((localBox.y + localBox.height) * height) - 1 : y1;
    const outWinLeft = localX0 < x0 ? Math.max(winX, Math.min(maxLocalOutX, x0 - localX0 + 12)) : winX;
    const outWinRight = localX1 > x1 ? Math.max(winX, Math.min(maxLocalOutX, localX1 - x1 + 12)) : winX;
    const outWinTop = localY0 < y0 ? Math.max(winY, Math.min(maxLocalOutY, y0 - localY0 + 12)) : winY;
    const outWinBottom = localY1 > y1 ? Math.max(winY, Math.min(maxLocalOutY, localY1 - y1 + 12)) : winY;

    const spanXStart = x0 + Math.floor(boxW * 0.14);
    const spanXEnd = x0 + Math.ceil(boxW * 0.86);
    const spanYStart = y0 + Math.floor(boxH * 0.14);
    const spanYEnd = y0 + Math.ceil(boxH * 0.86);
    const stepX = Math.max(1, Math.floor((spanXEnd - spanXStart) / 64));
    const stepY = Math.max(1, Math.floor((spanYEnd - spanYStart) / 64));

    function analyzeCleanSpan(isRow, coord) {
      const start = isRow ? spanXStart : spanYStart;
      const end = isRow ? spanXEnd : spanYEnd;
      const step = isRow ? stepX : stepY;
      const rs = [], gs = [], bs = [], lumas = [];
      let sumR = 0, sumG = 0, sumB = 0, satSum = 0, n = 0;
      for (let p = start; p < end; p += step) {
        const idx = isRow ? (coord * width + p) * 4 : (p * width + coord) * 4;
        const r = data[idx], g = data[idx + 1], b = data[idx + 2];
        rs.push(r); gs.push(g); bs.push(b);
        lumas.push(0.299 * r + 0.587 * g + 0.114 * b);
        sumR += r; sumG += g; sumB += b;
        satSum += Math.max(r, g, b) - Math.min(r, g, b);
        n++;
      }
      const safeN = Math.max(1, n);
      const mr = sumR / safeN, mg = sumG / safeN, mb = sumB / safeN;
      const meanLuma = 0.299 * mr + 0.587 * mg + 0.114 * mb;
      const avgSat = satSum / safeN;
      let unifHits = 0, bgHits = 0, gradSum = 0, varSum = 0;
      for (let k = 0; k < n; k++) {
        const r = rs[k], g = gs[k], b = bs[k], l = lumas[k];
        if (Math.abs(r - mr) + Math.abs(g - mg) + Math.abs(b - mb) <= 18) unifHits++;
        if (origBg && Math.abs(r - origBg[0]) + Math.abs(g - origBg[1]) + Math.abs(b - origBg[2]) <= 22) bgHits++;
        if (k > 0) gradSum += Math.abs(l - lumas[k - 1]);
        const dl = l - meanLuma;
        varSum += dl * dl;
      }
      const uniformity = unifHits / safeN;
      const origBgRatio = bgHits / safeN;
      const avgGrad = gradSum / Math.max(1, n - 1);
      const lumaStd = Math.sqrt(varSum / safeN);
      const isPureUi = origBg !== null
        ? origBgRatio >= 0.86 && uniformity >= 0.90 && avgGrad < 3.2 && lumaStd < 5.0
        : (meanLuma < 18 || meanLuma > 242) && avgSat < 8 && uniformity >= 0.94 && avgGrad < 2.5 && lumaStd < 4.0;
      const isDefinitelyPhoto = !isPureUi && (origBg === null || origBgRatio < 0.45) && (avgGrad >= 3.2 || lumaStd >= 6.0 || avgSat >= 14);
      return { rs, gs, bs, meanLuma, lumaStd, avgSat, avgGrad, uniformity, origBgRatio, isPureUi, isDefinitelyPhoto };
    }

    function spanMeanRgbDiff(a, b) {
      const n = Math.min(a.rs.length, b.rs.length);
      if (n === 0) return 999;
      let s = 0;
      for (let k = 0; k < n; k++) {
        s += (Math.abs(a.rs[k] - b.rs[k]) + Math.abs(a.gs[k] - b.gs[k]) + Math.abs(a.bs[k] - b.bs[k])) / 3;
      }
      return s / n;
    }

    function snapSingleEdge(isRow, edgeCoord, inwardSign, maxInWinPx, maxOutWinPx, minValidCoord, maxValidCoord) {
      const maxCoord = (isRow ? height : width) - 1;
      const atEdge = analyzeCleanSpan(isRow, edgeCoord);

      if (atEdge.isPureUi) {
        let uiRun = 1;
        for (let d = 1; d <= maxInWinPx; d++) {
          const c = edgeCoord + inwardSign * d;
          if (c < minValidCoord || c > maxValidCoord) return { coord: edgeCoord, trimmedPureUi: false };
          const info = analyzeCleanSpan(isRow, c);
          if (info.isPureUi) {
            uiRun = d + 1;
          } else {
            let photoConfirm = 0;
            for (let k = 0; k < 3; k++) {
              const nc = edgeCoord + inwardSign * (d + k);
              if (nc < minValidCoord || nc > maxValidCoord) break;
              const nInfo = analyzeCleanSpan(isRow, nc);
              if (!nInfo.isPureUi && (nInfo.isDefinitelyPhoto || spanMeanRgbDiff(atEdge, nInfo) >= 12)) photoConfirm++;
            }
            if (photoConfirm >= 2 && uiRun >= 2) return { coord: edgeCoord + inwardSign * d, trimmedPureUi: true };
            return { coord: edgeCoord, trimmedPureUi: false };
          }
        }
        return { coord: edgeCoord, trimmedPureUi: false };
      }

      const firstOutCoord = edgeCoord - inwardSign;
      if (firstOutCoord < 0 || firstOutCoord > maxCoord) return { coord: edgeCoord, trimmedPureUi: false };
      const firstOut = analyzeCleanSpan(isRow, firstOutCoord);
      if (firstOut.isPureUi) return { coord: edgeCoord, trimmedPureUi: false };
      const firstContinuous =
        firstOut.isDefinitelyPhoto ||
        (!firstOut.isPureUi && (origBg === null || firstOut.origBgRatio < 0.50) && spanMeanRgbDiff(atEdge, firstOut) <= 22);
      if (!firstContinuous) return { coord: edgeCoord, trimmedPureUi: false };

      let photoOutRun = 1;
      let prevOut = firstOut;
      let hitUiWall = false;
      for (let d = 2; d <= maxOutWinPx; d++) {
        const c = edgeCoord - inwardSign * d;
        if (c < 0 || c > maxCoord) {
          photoOutRun = d;
          hitUiWall = true;
          break;
        }
        const info = analyzeCleanSpan(isRow, c);
        if (info.isPureUi) {
          const nextC = edgeCoord - inwardSign * (d + 1);
          if (nextC < 0 || nextC > maxCoord || analyzeCleanSpan(isRow, nextC).isPureUi) {
            hitUiWall = true;
            break;
          }
        }
        const cont =
          info.isDefinitelyPhoto ||
          (!info.isPureUi && (origBg === null || info.origBgRatio < 0.50) && spanMeanRgbDiff(prevOut, info) <= 22);
        if (cont) {
          photoOutRun = d;
          prevOut = info;
        } else {
          break;
        }
      }
      if (hitUiWall && photoOutRun >= 2) {
        return { coord: Math.max(0, Math.min(maxCoord, edgeCoord - inwardSign * photoOutRun)), trimmedPureUi: false };
      }
      return { coord: edgeCoord, trimmedPureUi: false };
    }

    const snapLeft = snapSingleEdge(false, x0, 1, winX, outWinLeft, 0, x1 - 24);
    const snapRight = snapSingleEdge(false, x1, -1, winX, outWinRight, snapLeft.coord + 24, width - 1);
    const snapTop = snapSingleEdge(true, y0, 1, winY, outWinTop, 0, y1 - 24);
    const snapBottom = snapSingleEdge(true, y1, -1, winY, outWinBottom, snapTop.coord + 24, height - 1);
    let newX0 = snapLeft.coord;
    let newX1 = snapRight.coord;
    let newY0 = snapTop.coord;
    let newY1 = snapBottom.coord;

    let commentPillSnapped = false;
    if (opts.checkStoryCommentPill !== false && boxH / height >= 0.55) {
      const pillScanDepth = Math.max(6, Math.min(48, Math.round(boxH * 0.085)));
      const pStart = newX0 + Math.floor((newX1 - newX0) * 0.06);
      const pEnd = newX0 + Math.ceil((newX1 - newX0) * 0.78);
      const pSpanLen = Math.max(1, pEnd - pStart);
      const measureWhiteStrokeRatio = (ry) => {
        if (ry < 0 || ry >= height) return { maxContiguousFrac: 0, brightFrac: 0 };
        let curRun = 0, maxRun = 0, brightCount = 0, totalCount = 0;
        for (let px = pStart; px < pEnd; px++) {
          const idx = (ry * width + px) * 4;
          const r = data[idx], g = data[idx + 1], b = data[idx + 2];
          const luma = 0.299 * r + 0.587 * g + 0.114 * b;
          const sat = Math.max(r, g, b) - Math.min(r, g, b);
          if (luma >= 180 && sat <= 42) {
            brightCount++;
            curRun++;
            if (curRun > maxRun) maxRun = curRun;
          } else {
            curRun = 0;
          }
          totalCount++;
        }
        return { maxContiguousFrac: maxRun / Math.max(1, totalCount), brightFrac: brightCount / Math.max(1, totalCount) };
      };
      const scanTop = Math.max(newY0 + 24, newY1 - pillScanDepth);
      for (let py = scanTop; py <= newY1; py++) {
        const cur = measureWhiteStrokeRatio(py);
        if (cur.maxContiguousFrac >= 0.36 && pSpanLen >= 40) {
          const above2 = measureWhiteStrokeRatio(py - 3);
          const below3 = measureWhiteStrokeRatio(py + 4);
          if (above2.maxContiguousFrac < 0.18 && below3.maxContiguousFrac < 0.22) {
            const snappedY1 = Math.max(newY0 + 24, py - 2);
            if (newY1 - snappedY1 >= 2) {
              newY1 = snappedY1;
              commentPillSnapped = true;
            }
            break;
          }
        }
      }
    }

    const minDeltaX = Math.max(2, Math.round(width * 0.004));
    const minDeltaY = Math.max(2, Math.round(height * 0.004));
    if (Math.abs(newX0 - x0) < (snapLeft.trimmedPureUi ? 2 : minDeltaX)) newX0 = x0;
    if (Math.abs(newX1 - x1) < (snapRight.trimmedPureUi ? 2 : minDeltaX)) newX1 = x1;
    if (Math.abs(newY0 - y0) < (snapTop.trimmedPureUi ? 2 : minDeltaY)) newY0 = y0;
    if (!commentPillSnapped && Math.abs(newY1 - y1) < (snapBottom.trimmedPureUi ? 2 : minDeltaY)) newY1 = y1;

    const snappedEdges = [];
    if (newX0 !== x0) snappedEdges.push('left');
    if (newY0 !== y0) snappedEdges.push('top');
    if (newX1 !== x1) snappedEdges.push('right');
    if (newY1 !== y1) snappedEdges.push('bottom');

    const refinedBox = {
      x: Number((newX0 / width).toFixed(4)),
      y: Number((newY0 / height).toFixed(4)),
      width: Number(((newX1 - newX0 + 1) / width).toFixed(4)),
      height: Number(((newY1 - newY0 + 1) / height).toFixed(4)),
    };
    const deltas = {
      left: Number(((newX0 - x0) / Math.max(1, boxW)).toFixed(4)),
      top: Number(((newY0 - y0) / Math.max(1, boxH)).toFixed(4)),
      right: Number(((x1 - newX1) / Math.max(1, boxW)).toFixed(4)),
      bottom: Number(((y1 - newY1) / Math.max(1, boxH)).toFixed(4)),
    };
    const refined = snappedEdges.length > 0;
    return {
      refined,
      cropBox: refined ? refinedBox : candidateBox,
      deltas,
      snappedEdges,
      commentPillSnapped,
      reasoning: !refined
        ? 'Batas pra-crop sudah menempel akurat pada foto asli (tidak perlu geser).'
        : commentPillSnapped
          ? 'Pra-crop menyempurnakan tepi (' + snappedEdges.join(', ') + ') dan memotong bersih di atas garis kotak komentar Story.'
          : 'Pra-crop menyempurnakan tepi (' + snappedEdges.join(', ') + ') tepat ke batas piksel foto asli.',
    };
  }

  // PILLAR 2: Deterministic Post-Drag Reference Registration via RGB Pearson NCC
  function measureActualCropAgainstOriginalRGBA(origData, origW, origH, postInteriorData, postW, postH, intendedBox, options) {
    const opts = options || {};
    const zeroAdj = { left: 0, top: 0, right: 0, bottom: 0 };
    const failResult = (reason, nccVal) => ({
      matched: false,
      aligned: false,
      ncc: Number((nccVal || 0).toFixed(4)),
      actualBox: intendedBox,
      edgeAdjustments: { left: 0, top: 0, right: 0, bottom: 0 },
      maxEdgeDrift: 0,
      shiftPlan: decomposeEdgeAdjustmentsToShiftAndResize(zeroAdj),
      reasoning: reason,
    });

    if (
      origW < 40 || origH < 40 || postW < 24 || postH < 24 ||
      origData.length < origW * origH * 4 || postInteriorData.length < postW * postH * 4
    ) {
      return failResult('Resolusi referensi atau hasil crop terlalu kecil untuk registrasi NCC.');
    }

    const inset = opts.insetNorm || { left: 0, top: 0, right: 0, bottom: 0 };
    const il = Math.max(0, Math.min(0.18, inset.left || 0));
    const it = Math.max(0, Math.min(0.18, inset.top || 0));
    const ir = Math.max(0, Math.min(0.18, inset.right || 0));
    const ib = Math.max(0, Math.min(0.18, inset.bottom || 0));
    const keepW = Math.max(0.5, 1 - il - ir);
    const keepH = Math.max(0.5, 1 - it - ib);

    const allowAspectChange = Boolean(opts.allowAspectChange);
    const alignTolerance = typeof opts.alignTolerance === 'number' ? opts.alignTolerance : 0.014;
    const minNcc = typeof opts.minNcc === 'number' ? opts.minNcc : 0.86;
    const maxSearchMargin = allowAspectChange
      ? Math.min(0.55, Math.max(0.28, typeof opts.maxSearchMargin === 'number' ? opts.maxSearchMargin : 0.45))
      : Math.min(0.24, Math.max(0.06, typeof opts.maxSearchMargin === 'number' ? opts.maxSearchMargin : 0.14));

    const G = 20;
    const vecLen = G * G * 3;
    const tplVec = new Float32Array(vecLen);

    function sampleBilinearRGB(buf, bw, bh, u, v) {
      const fx = Math.max(0, Math.min(bw - 1.001, u * (bw - 1)));
      const fy = Math.max(0, Math.min(bh - 1.001, v * (bh - 1)));
      const x0 = Math.floor(fx), y0 = Math.floor(fy);
      const x1 = Math.min(bw - 1, x0 + 1), y1 = Math.min(bh - 1, y0 + 1);
      const tx = fx - x0, ty = fy - y0;
      const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
      const i00 = (y0 * bw + x0) * 4, i10 = (y0 * bw + x1) * 4, i01 = (y1 * bw + x0) * 4, i11 = (y1 * bw + x1) * 4;
      return [
        buf[i00] * w00 + buf[i10] * w10 + buf[i01] * w01 + buf[i11] * w11,
        buf[i00 + 1] * w00 + buf[i10 + 1] * w10 + buf[i01 + 1] * w01 + buf[i11 + 1] * w11,
        buf[i00 + 2] * w00 + buf[i10 + 2] * w10 + buf[i01 + 2] * w01 + buf[i11 + 2] * w11,
      ];
    }

    let tplMean = 0, ptr = 0;
    for (let gy = 0; gy < G; gy++) {
      const v = (gy + 0.5) / G;
      for (let gx = 0; gx < G; gx++) {
        const u = (gx + 0.5) / G;
        const rgb = sampleBilinearRGB(postInteriorData, postW, postH, u, v);
        tplVec[ptr++] = rgb[0]; tplVec[ptr++] = rgb[1]; tplVec[ptr++] = rgb[2];
        tplMean += rgb[0] + rgb[1] + rgb[2];
      }
    }
    tplMean /= vecLen;

    let tplSqSum = 0;
    for (let i = 0; i < vecLen; i++) {
      const d = tplVec[i] - tplMean;
      tplVec[i] = d;
      tplSqSum += d * d;
    }
    const tplNorm = Math.sqrt(tplSqSum);
    const tplStd = Math.sqrt(tplSqSum / vecLen);
    if (tplStd < 3.0 || tplNorm < 1e-3) {
      return failResult('Interior hasil crop terlalu polos/seragam untuk registrasi NCC.');
    }
    for (let i = 0; i < vecLen; i++) tplVec[i] /= tplNorm;

    const candVec = new Float32Array(vecLen);
    function evalNcc(x1, y1, x2, y2) {
      const sw = x2 - x1, sh = y2 - y1;
      if (x1 < -0.01 || y1 < -0.01 || x2 > 1.01 || y2 > 1.01 || sw < 0.08 || sh < 0.08) return -1;
      let cMean = 0, p = 0;
      for (let gy = 0; gy < G; gy++) {
        const v = y1 + ((gy + 0.5) / G) * sh;
        for (let gx = 0; gx < G; gx++) {
          const u = x1 + ((gx + 0.5) / G) * sw;
          const rgb = sampleBilinearRGB(origData, origW, origH, u, v);
          candVec[p++] = rgb[0]; candVec[p++] = rgb[1]; candVec[p++] = rgb[2];
          cMean += rgb[0] + rgb[1] + rgb[2];
        }
      }
      cMean /= vecLen;
      let dot = 0, cSqSum = 0;
      for (let i = 0; i < vecLen; i++) {
        const d = candVec[i] - cMean;
        dot += d * tplVec[i];
        cSqSum += d * d;
      }
      if (cSqSum < 1e-3) return -1;
      return dot / Math.sqrt(cSqSum);
    }

    const expX1 = intendedBox.x + il * intendedBox.width;
    const expY1 = intendedBox.y + it * intendedBox.height;
    const expW = intendedBox.width * keepW;
    const expH = intendedBox.height * keepH;
    const expX2 = expX1 + expW;
    const expY2 = expY1 + expH;

    const intendedNcc = evalNcc(expX1, expY1, expX2, expY2);
    let bestX1 = expX1, bestY1 = expY1, bestX2 = expX2, bestY2 = expY2, bestNcc = intendedNcc;

    const targetInteriorRatio = (postW / Math.max(1, postH)) / Math.max(0.05, origW / Math.max(1, origH));
    const intendedInteriorRatio = expW / Math.max(0.05, expH);
    const aspectDiverged = Math.abs(targetInteriorRatio / Math.max(0.05, intendedInteriorRatio) - 1) > 0.04;

    if (allowAspectChange || aspectDiverged) {
      const GC = 10;
      const coarseLen = GC * GC * 3;
      const tplCoarse = new Float32Array(coarseLen);
      let cm = 0, cp = 0;
      for (let gy = 0; gy < GC; gy++) {
        const v = (gy + 0.5) / GC;
        for (let gx = 0; gx < GC; gx++) {
          const u = (gx + 0.5) / GC;
          const rgb = sampleBilinearRGB(postInteriorData, postW, postH, u, v);
          tplCoarse[cp++] = rgb[0]; tplCoarse[cp++] = rgb[1]; tplCoarse[cp++] = rgb[2];
          cm += rgb[0] + rgb[1] + rgb[2];
        }
      }
      cm /= coarseLen;
      let cNormSq = 0;
      for (let i = 0; i < coarseLen; i++) {
        const d = tplCoarse[i] - cm;
        tplCoarse[i] = d;
        cNormSq += d * d;
      }
      const cNorm = Math.sqrt(cNormSq);
      if (cNorm > 1e-3) {
        for (let i = 0; i < coarseLen; i++) tplCoarse[i] /= cNorm;
        const candCoarse = new Float32Array(coarseLen);
        const evalCoarseNcc = (x1, y1, x2, y2) => {
          const sw = x2 - x1, sh = y2 - y1;
          if (x1 < -0.01 || y1 < -0.01 || x2 > 1.01 || y2 > 1.01 || sw < 0.08 || sh < 0.08) return -1;
          let m = 0, q = 0;
          for (let gy = 0; gy < GC; gy++) {
            const v = y1 + ((gy + 0.5) / GC) * sh;
            for (let gx = 0; gx < GC; gx++) {
              const u = x1 + ((gx + 0.5) / GC) * sw;
              const rgb = sampleBilinearRGB(origData, origW, origH, u, v);
              candCoarse[q++] = rgb[0]; candCoarse[q++] = rgb[1]; candCoarse[q++] = rgb[2];
              m += rgb[0] + rgb[1] + rgb[2];
            }
          }
          m /= coarseLen;
          let dot = 0, sq = 0;
          for (let i = 0; i < coarseLen; i++) {
            const d = candCoarse[i] - m;
            dot += d * tplCoarse[i];
            sq += d * d;
          }
          return sq < 1e-3 ? -1 : dot / Math.sqrt(sq);
        };

        const rawCandSw = [
          expW,
          keepW,
          Math.min(keepW, expH * targetInteriorRatio),
          keepW * 0.94,
          keepW * 0.86,
          keepW * 0.78,
          keepW * 0.68,
          keepW * 0.56,
        ];
        const aspectSizes = [];
        for (let wi = 0; wi < rawCandSw.length; wi++) {
          let sw = Math.min(keepW, Math.max(0.12, rawCandSw[wi]));
          let sh = sw / Math.max(0.05, targetInteriorRatio);
          if (sh > keepH) {
            sh = keepH;
            sw = sh * targetInteriorRatio;
          }
          if (sw < 0.12 || sh < 0.12 || sw > 1.005 || sh > 1.005) continue;
          if (!aspectSizes.some((pair) => Math.abs(pair[0] - sw) < 0.025 && Math.abs(pair[1] - sh) < 0.025)) {
            aspectSizes.push([sw, sh]);
          }
        }

        const topCoarse = [];
        const pushTop = (score, x1, y1, x2, y2) => {
          if (score <= 0.45) return;
          for (let i = 0; i < topCoarse.length; i++) {
            const t = topCoarse[i];
            if (Math.abs(t.x1 - x1) < 0.03 && Math.abs(t.y1 - y1) < 0.03 && Math.abs((t.x2 - t.x1) - (x2 - x1)) < 0.04) {
              if (score > t.score) topCoarse[i] = { score, x1, y1, x2, y2 };
              return;
            }
          }
          topCoarse.push({ score, x1, y1, x2, y2 });
          topCoarse.sort((a, b) => b.score - a.score);
          if (topCoarse.length > 4) topCoarse.length = 4;
        };

        const scanStep = 0.02;
        for (let ai = 0; ai < aspectSizes.length; ai++) {
          const sw = aspectSizes[ai][0];
          const sh = aspectSizes[ai][1];
          const minX = allowAspectChange ? 0 : Math.max(0, expX1 - maxSearchMargin);
          const maxX = allowAspectChange ? Math.max(0, 1 - sw) : Math.min(Math.max(0, 1 - sw), expX1 + maxSearchMargin);
          const minY = allowAspectChange ? 0 : Math.max(0, expY1 - maxSearchMargin);
          const maxY = allowAspectChange ? Math.max(0, 1 - sh) : Math.min(Math.max(0, 1 - sh), expY1 + maxSearchMargin);

          const yStops = [];
          for (let y = minY; y <= maxY + 1e-6; y += scanStep) yStops.push(Math.min(maxY, y));
          if (yStops.length === 0 || Math.abs(yStops[yStops.length - 1] - maxY) > 0.004) yStops.push(maxY);
          const xStops = [];
          for (let x = minX; x <= maxX + 1e-6; x += scanStep) xStops.push(Math.min(maxX, x));
          if (xStops.length === 0 || Math.abs(xStops[xStops.length - 1] - maxX) > 0.004) xStops.push(maxX);
          const anchorX = il * (sw / keepW);
          if (anchorX >= minX && anchorX <= maxX && !xStops.some((v) => Math.abs(v - anchorX) < 0.005)) {
            xStops.push(anchorX);
          }

          for (let yi = 0; yi < yStops.length; yi++) {
            const y1 = yStops[yi];
            const y2 = y1 + sh;
            for (let xi = 0; xi < xStops.length; xi++) {
              const x1 = xStops[xi];
              const x2 = x1 + sw;
              pushTop(evalCoarseNcc(x1, y1, x2, y2), x1, y1, x2, y2);
            }
          }
        }

        for (let ti = 0; ti < topCoarse.length; ti++) {
          const cand = topCoarse[ti];
          const fullScore = evalNcc(cand.x1, cand.y1, cand.x2, cand.y2);
          if (fullScore > bestNcc) {
            bestNcc = fullScore; bestX1 = cand.x1; bestY1 = cand.y1; bestX2 = cand.x2; bestY2 = cand.y2;
          }
        }
      }
    }

    const scaleFactors = [1.0, 0.94, 1.06];
    const localMargin = Math.min(0.24, maxSearchMargin);
    for (let si = 0; si < scaleFactors.length; si++) {
      const sc = scaleFactors[si];
      const sw = expW * sc, sh = expH * sc;
      const step = sc === 1.0 ? 0.018 : 0.032;
      const cx0 = expX1 + (expW - sw) * 0.5;
      const cy0 = expY1 + (expH - sh) * 0.5;
      for (let dy = -localMargin; dy <= localMargin + 1e-6; dy += step) {
        const y1 = cy0 + dy, y2 = y1 + sh;
        if (y1 < -0.005 || y2 > 1.005) continue;
        for (let dx = -localMargin; dx <= localMargin + 1e-6; dx += step) {
          const x1 = cx0 + dx, x2 = x1 + sw;
          if (x1 < -0.005 || x2 > 1.005) continue;
          const score = evalNcc(x1, y1, x2, y2);
          if (score > bestNcc) {
            bestNcc = score; bestX1 = x1; bestY1 = y1; bestX2 = x2; bestY2 = y2;
          }
        }
      }
    }

    const fineSteps = allowAspectChange ? [0.02, 0.01, 0.004, 0.0015] : [0.014, 0.006, 0.0025, 0.001];
    for (let fi = 0; fi < fineSteps.length; fi++) {
      const s = fineSteps[fi];
      let improved = true, iter = 0;
      while (improved && iter < 8) {
        improved = false;
        iter++;
        const curW = bestX2 - bestX1;
        const curH = bestY2 - bestY1;
        const scaleDx = s * 0.5;
        const scaleDy = scaleDx * (curH / Math.max(0.05, curW));
        const cands = [
          [bestX1, bestY1 - s, bestX2, bestY2 - s],
          [bestX1, bestY1 + s, bestX2, bestY2 + s],
          [bestX1 - s, bestY1, bestX2 - s, bestY2],
          [bestX1 + s, bestY1, bestX2 + s, bestY2],
          [bestX1 - scaleDx, bestY1 - scaleDy, bestX2 + scaleDx, bestY2 + scaleDy],
          [bestX1 + scaleDx, bestY1 + scaleDy, bestX2 - scaleDx, bestY2 - scaleDy],
          [bestX1 - s, bestY1, bestX2, bestY2],
          [bestX1 + s, bestY1, bestX2, bestY2],
          [bestX1, bestY1 - s, bestX2, bestY2],
          [bestX1, bestY1 + s, bestX2, bestY2],
          [bestX1, bestY1, bestX2 - s, bestY2],
          [bestX1, bestY1, bestX2 + s, bestY2],
          [bestX1, bestY1, bestX2, bestY2 - s],
          [bestX1, bestY1, bestX2, bestY2 + s],
        ];
        for (let ci = 0; ci < cands.length; ci++) {
          const c = cands[ci];
          const score = evalNcc(c[0], c[1], c[2], c[3]);
          if (score > bestNcc + 1e-5) {
            bestNcc = score; bestX1 = c[0]; bestY1 = c[1]; bestX2 = c[2]; bestY2 = c[3];
            improved = true;
          }
        }
      }
    }

    if (!allowAspectChange && intendedNcc >= minNcc && bestNcc - intendedNcc < 0.006) {
      bestX1 = expX1; bestY1 = expY1; bestX2 = expX2; bestY2 = expY2; bestNcc = intendedNcc;
    }

    if (bestNcc < minNcc) {
      return failResult('Korelasi NCC terhadap foto asli rendah (' + bestNcc.toFixed(3) + ' < ' + minNcc + '); gunakan verifikasi cadangan.', bestNcc);
    }

    const actualW = Math.max(0.08, Math.min(1, (bestX2 - bestX1) / keepW));
    const actualH = Math.max(0.08, Math.min(1, (bestY2 - bestY1) / keepH));
    const actualX = Math.max(0, Math.min(1 - actualW, bestX1 - il * actualW));
    const actualY = Math.max(0, Math.min(1 - actualH, bestY1 - it * actualH));
    const actualBox = {
      x: Number(actualX.toFixed(4)),
      y: Number(actualY.toFixed(4)),
      width: Number(actualW.toFixed(4)),
      height: Number(actualH.toFixed(4)),
    };

    const rawLeft = (intendedBox.x - actualBox.x) / actualBox.width;
    const rawTop = (intendedBox.y - actualBox.y) / actualBox.height;
    const rawRight = (actualBox.x + actualBox.width - (intendedBox.x + intendedBox.width)) / actualBox.width;
    const rawBottom = (actualBox.y + actualBox.height - (intendedBox.y + intendedBox.height)) / actualBox.height;
    const maxEdgeDrift = Number(Math.max(Math.abs(rawLeft), Math.abs(rawTop), Math.abs(rawRight), Math.abs(rawBottom)).toFixed(4));
    const vpHeight = typeof opts.viewportHeightPx === 'number' && opts.viewportHeightPx > 120 ? opts.viewportHeightPx : 0;
    const pureShiftTol =
      bestNcc >= 0.97
        ? vpHeight > 0
          ? Math.max(0.0038, Math.min(0.007, 2.4 / Math.max(80, vpHeight * actualBox.height)))
          : 0.0042
        : 0.0075;
    const hasPureShiftY =
      rawTop * rawBottom < 0 &&
      Math.min(Math.abs(rawTop), Math.abs(rawBottom)) >= pureShiftTol &&
      Math.abs(rawTop + rawBottom) <= 0.006 &&
      Math.abs(rawLeft) <= 0.008 &&
      Math.abs(rawRight) <= 0.008;
    const hasPureShiftX =
      rawLeft * rawRight < 0 &&
      Math.min(Math.abs(rawLeft), Math.abs(rawRight)) >= pureShiftTol &&
      Math.abs(rawLeft + rawRight) <= 0.006 &&
      Math.abs(rawTop) <= 0.008 &&
      Math.abs(rawBottom) <= 0.008;
    const highConfPureShift = bestNcc >= 0.95 && (hasPureShiftY || hasPureShiftX);
    const aligned = maxEdgeDrift <= alignTolerance && !highConfPureShift;

    const minKeepDrift = highConfPureShift
      ? Math.min(0.006, Number((pureShiftTol * 0.85).toFixed(4)))
      : 0.008;
    const clampDrift = (v) => (!Number.isFinite(v) || Math.abs(v) < minKeepDrift ? 0 : Number(Math.max(-0.18, Math.min(0.20, v)).toFixed(4)));
    const edgeAdjustments = aligned
      ? { left: 0, top: 0, right: 0, bottom: 0 }
      : { left: clampDrift(rawLeft), top: clampDrift(rawTop), right: clampDrift(rawRight), bottom: clampDrift(rawBottom) };
    const shiftPlan = decomposeEdgeAdjustmentsToShiftAndResize(edgeAdjustments, minKeepDrift);

    return {
      matched: true,
      aligned,
      ncc: Number(bestNcc.toFixed(4)),
      actualBox,
      edgeAdjustments,
      maxEdgeDrift,
      shiftPlan,
      reasoning: aligned
        ? 'Registrasi NCC cocok kuat (' + (bestNcc * 100).toFixed(1) + '%), deviasi maks ' + (maxEdgeDrift * 100).toFixed(1) + '% — crop Tahap 1 sudah akurat, langsung selesai tanpa ubahan.'
        : 'Registrasi NCC cocok (' + (bestNcc * 100).toFixed(1) + '%), terukur deviasi nyata ' + (maxEdgeDrift * 100).toFixed(1) + '% (L:' + (edgeAdjustments.left * 100).toFixed(1) + '%, T:' + (edgeAdjustments.top * 100).toFixed(1) + '%, R:' + (edgeAdjustments.right * 100).toFixed(1) + '%, B:' + (edgeAdjustments.bottom * 100).toFixed(1) + '%).',
    };
  }

  function computeVerticalFrameOffsetCompensation(geomTop, frameRectTop) {
    if (!Number.isFinite(geomTop) || typeof frameRectTop !== 'number' || !Number.isFinite(frameRectTop)) return 0;
    const offset = geomTop - frameRectTop;
    if (offset < 1 || offset > 10) return 0;
    return Math.max(0, Math.min(4, Math.round(offset * 0.75)));
  }

  /**
   * Computes exact per-edge deltas, IoU, error patterns, stage blame, and changed-strip pixel forensics
   * comparing the extension's crop against the user's manually corrected crop.
   */
  function computeCropFeedbackAnalysis(params) {
    const clamp01 = (v) => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
    const round4 = (v) => Number(v.toFixed(4));
    const round1 = (v) => Number(v.toFixed(1));
    const normBox = (b) => {
      const x = clamp01(b && b.x);
      const y = clamp01(b && b.y);
      const right = Math.max(x + 0.01, clamp01((b ? b.x : 0) + (b ? b.width : 1)));
      const bottom = Math.max(y + 0.01, clamp01((b ? b.y : 0) + (b ? b.height : 1)));
      return {
        x: round4(x),
        y: round4(y),
        width: round4(Math.min(1 - x, right - x)),
        height: round4(Math.min(1 - y, bottom - y)),
      };
    };
    const boxIoU = (a, b) => {
      const iw = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
      const ih = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
      const inter = iw * ih;
      const union = Math.max(0, a.width * a.height) + Math.max(0, b.width * b.height) - inter;
      return union <= 1e-6 ? 0 : round4(inter / union);
    };
    const maxErrPct = (a, b) => {
      const dL = Math.abs(a.x - b.x);
      const dT = Math.abs(a.y - b.y);
      const dR = Math.abs(a.x + a.width - (b.x + b.width));
      const dB = Math.abs(a.y + a.height - (b.y + b.height));
      return round1(Math.max(dL, dT, dR, dB) * 100);
    };

    const ext = normBox(params.extensionBox);
    const usr = normBox(params.userBox);
    const extRight = ext.x + ext.width;
    const extBottom = ext.y + ext.height;
    const usrRight = usr.x + usr.width;
    const usrBottom = usr.y + usr.height;

    const left = round4(usr.x - ext.x);
    const top = round4(usr.y - ext.y);
    const right = round4(extRight - usrRight);
    const bottom = round4(extBottom - usrBottom);

    const leftPct = round1(left * 100);
    const topPct = round1(top * 100);
    const rightPct = round1(right * 100);
    const bottomPct = round1(bottom * 100);

    const centerShiftXPct = round1(((usr.x + usr.width / 2) - (ext.x + ext.width / 2)) * 100);
    const centerShiftYPct = round1(((usr.y + usr.height / 2) - (ext.y + ext.height / 2)) * 100);
    const widthDeltaPct = round1((usr.width - ext.width) * 100);
    const heightDeltaPct = round1((usr.height - ext.height) * 100);
    const maxEdgeDeltaPct = round1(Math.max(Math.abs(left), Math.abs(top), Math.abs(right), Math.abs(bottom)) * 100);

    const ctxObj = params.context || {};
    const origW = params.origWidth || ctxObj.imageWidth || 0;
    const origH = params.origHeight || ctxObj.imageHeight || 0;

    const deltas = {
      left,
      top,
      right,
      bottom,
      leftPct,
      topPct,
      rightPct,
      bottomPct,
      centerShiftXPct,
      centerShiftYPct,
      widthDeltaPct,
      heightDeltaPct,
      maxEdgeDeltaPct,
    };
    if (origW > 0) {
      deltas.leftPx = Math.round(left * origW);
      deltas.rightPx = Math.round(right * origW);
    }
    if (origH > 0) {
      deltas.topPx = Math.round(top * origH);
      deltas.bottomPx = Math.round(bottom * origH);
    }

    const iou = boxIoU(ext, usr);
    const patterns = [];
    const thresh = 0.8;
    if (maxEdgeDeltaPct < thresh) {
      patterns.push('minimal_change');
    } else {
      if (topPct >= thresh && bottomPct <= -thresh) patterns.push('vertical_shift_down');
      else if (topPct <= -thresh && bottomPct >= thresh) patterns.push('vertical_shift_up');
      if (leftPct >= thresh && rightPct <= -thresh) patterns.push('horizontal_shift_right');
      else if (leftPct <= -thresh && rightPct >= thresh) patterns.push('horizontal_shift_left');
      if (topPct >= thresh) patterns.push('ui_leaked_top');
      if (topPct <= -thresh) patterns.push('photo_cut_top');
      if (bottomPct >= thresh) patterns.push('ui_leaked_bottom');
      if (bottomPct <= -thresh) patterns.push('photo_cut_bottom');
      if (leftPct >= thresh) patterns.push('ui_leaked_left');
      if (leftPct <= -thresh) patterns.push('photo_cut_left');
      if (rightPct >= thresh) patterns.push('ui_leaked_right');
      if (rightPct <= -thresh) patterns.push('photo_cut_right');
    }

    const trace = params.stageTrace || null;
    const stageErrorsPct = { extensionFinal: maxErrPct(ext, usr) };
    let stageBlame = {
      culprit: 'unknown',
      reason: 'Selisih maksimum ' + maxEdgeDeltaPct + '% terhadap crop akhir ekstensi.',
      stageErrorsPct,
    };

    if (maxEdgeDeltaPct < thresh) {
      stageBlame = {
        culprit: 'minimal_change',
        reason: 'Perubahan user sangat kecil (< 0.8%); posisi crop ekstensi sudah hampir identik.',
        stageErrorsPct,
      };
    } else if (trace) {
      const rawBox = trace.rawDetectionBox || trace.rawGeminiBox || trace.rawLocalBox || null;
      const ordered = [
        { key: 'rawDetection', label: 'deteksi awal', box: rawBox, blameKey: 'initial_detection' },
        { key: 'afterRatioSnap', label: 'snap rasio standar', box: trace.afterRatioSnapBox, blameKey: 'ratio_snap' },
        { key: 'afterPreSnap', label: 'pre-drag snap gambar asli', box: trace.afterPreSnapBox, blameKey: 'pre_drag_snap' },
        { key: 'pass1Actual', label: 'drag Pass 1 Google Photos', box: trace.pass1ActualBox, blameKey: 'drag_calibration' },
        { key: 'pass2Actual', label: 'verifikasi/koreksi Pass 2', box: trace.pass2ActualBox, blameKey: 'pass2_verification' },
      ];
      let prevErr = null;
      let prevLabel = '';
      let worstJump = 0;
      let worstBlame = null;
      let worstReason = '';
      for (let i = 0; i < ordered.length; i++) {
        const st = ordered[i];
        if (!st.box) continue;
        const err = maxErrPct(normBox(st.box), usr);
        stageErrorsPct[st.key] = err;
        if (prevErr !== null) {
          const jump = err - prevErr;
          if (jump >= 1.2 && jump > worstJump) {
            worstJump = jump;
            worstBlame = st.blameKey;
            worstReason = 'Tahap "' + st.label + '" memperbesar selisih dari ' + prevErr + '% menjadi ' + err + '% (dibanding ' + prevLabel + ').';
          }
        }
        prevErr = err;
        prevLabel = st.label;
      }
      if (worstBlame) {
        stageBlame = { culprit: worstBlame, reason: worstReason, stageErrorsPct };
      } else if (trace.finalTargetBox && trace.pass1ActualBox) {
        const targetErr = maxErrPct(normBox(trace.finalTargetBox), usr);
        const p1Err = maxErrPct(normBox(trace.pass1ActualBox), usr);
        stageErrorsPct.finalTarget = targetErr;
        if (p1Err - targetErr >= 1.2) {
          stageBlame = {
            culprit: 'drag_calibration',
            reason: 'Target koordinat sudah cukup dekat (' + targetErr + '%), tetapi hasil drag Pass 1 meleset menjadi ' + p1Err + '%.',
            stageErrorsPct,
          };
        } else if (rawBox) {
          stageBlame = {
            culprit: 'initial_detection',
            reason: 'Selisih sudah muncul sejak deteksi awal (' + (stageErrorsPct.rawDetection || maxErrPct(normBox(rawBox), usr)) + '% dibanding koreksi user).',
            stageErrorsPct,
          };
        }
      } else if (rawBox) {
        stageBlame = {
          culprit: 'initial_detection',
          reason: 'Selisih sudah muncul sejak deteksi awal (' + (stageErrorsPct.rawDetection || maxErrPct(normBox(rawBox), usr)) + '% dibanding koreksi user).',
          stageErrorsPct,
        };
      }
    }

    const changedStripStats = [];
    const rgba = params.origRgba;
    if (rgba && origW >= 32 && origH >= 32 && rgba.length >= origW * origH * 4) {
      const sampleStrip = (strip, edge, action, deltaPct) => {
        const x0 = Math.max(0, Math.min(origW - 1, Math.floor(strip.x * origW)));
        const y0 = Math.max(0, Math.min(origH - 1, Math.floor(strip.y * origH)));
        const x1 = Math.max(x0 + 1, Math.min(origW, Math.ceil((strip.x + strip.width) * origW)));
        const y1 = Math.max(y0 + 1, Math.min(origH, Math.ceil((strip.y + strip.height) * origH)));
        const sw = x1 - x0;
        const sh = y1 - y0;
        if (sw < 1 || sh < 1) return null;
        const stepX = Math.max(1, Math.floor(sw / 48));
        const stepY = Math.max(1, Math.floor(sh / 24));
        let sumR = 0, sumG = 0, sumB = 0, sumL = 0, sumL2 = 0, sumSat = 0, sumGrad = 0, whiteCnt = 0, cnt = 0;
        for (let y = y0; y < y1; y += stepY) {
          for (let x = x0; x < x1; x += stepX) {
            const idx = (y * origW + x) * 4;
            const r = rgba[idx], g = rgba[idx + 1], b = rgba[idx + 2];
            const luma = 0.299 * r + 0.587 * g + 0.114 * b;
            const sat = Math.max(r, g, b) - Math.min(r, g, b);
            let grad = 0;
            if (x + 1 < x1) {
              const iR = (y * origW + x + 1) * 4;
              grad += Math.abs(luma - (0.299 * rgba[iR] + 0.587 * rgba[iR + 1] + 0.114 * rgba[iR + 2]));
            }
            if (y + 1 < y1) {
              const iD = ((y + 1) * origW + x) * 4;
              grad += Math.abs(luma - (0.299 * rgba[iD] + 0.587 * rgba[iD + 1] + 0.114 * rgba[iD + 2]));
            }
            sumR += r; sumG += g; sumB += b;
            sumL += luma; sumL2 += luma * luma;
            sumSat += sat; sumGrad += grad * 0.5;
            if (luma >= 205 && sat <= 24) whiteCnt++;
            cnt++;
          }
        }
        if (cnt === 0) return null;
        const meanLuma = sumL / cnt;
        return {
          edge,
          action,
          deltaPct: round1(deltaPct),
          stripRectNorm: { x: round4(strip.x), y: round4(strip.y), width: round4(strip.width), height: round4(strip.height) },
          meanRgb: [Math.round(sumR / cnt), Math.round(sumG / cnt), Math.round(sumB / cnt)],
          meanLuma: round1(meanLuma),
          lumaStd: round1(Math.sqrt(Math.max(0, sumL2 / cnt - meanLuma * meanLuma))),
          meanSaturation: round1(sumSat / cnt),
          meanGradient: round1(sumGrad / cnt),
          brightWhiteRatio: round4(whiteCnt / cnt),
          sampleCount: cnt,
        };
      };

      const minStrip = 0.006;
      const xSpanStart = Math.min(ext.x, usr.x);
      const xSpanEnd = Math.max(extRight, usrRight);
      const ySpanStart = Math.min(ext.y, usr.y);
      const ySpanEnd = Math.max(extBottom, usrBottom);
      if (Math.abs(top) >= minStrip) {
        const s = sampleStrip({ x: xSpanStart, y: Math.min(ext.y, usr.y), width: Math.max(0.02, xSpanEnd - xSpanStart), height: Math.abs(top) }, 'top', top > 0 ? 'user_removed_ui' : 'user_restored_photo', topPct);
        if (s) changedStripStats.push(s);
      }
      if (Math.abs(bottom) >= minStrip) {
        const s = sampleStrip({ x: xSpanStart, y: Math.min(extBottom, usrBottom), width: Math.max(0.02, xSpanEnd - xSpanStart), height: Math.abs(bottom) }, 'bottom', bottom > 0 ? 'user_removed_ui' : 'user_restored_photo', bottomPct);
        if (s) changedStripStats.push(s);
      }
      if (Math.abs(left) >= minStrip) {
        const s = sampleStrip({ x: Math.min(ext.x, usr.x), y: ySpanStart, width: Math.abs(left), height: Math.max(0.02, ySpanEnd - ySpanStart) }, 'left', left > 0 ? 'user_removed_ui' : 'user_restored_photo', leftPct);
        if (s) changedStripStats.push(s);
      }
      if (Math.abs(right) >= minStrip) {
        const s = sampleStrip({ x: Math.min(extRight, usrRight), y: ySpanStart, width: Math.abs(right), height: Math.max(0.02, ySpanEnd - ySpanStart) }, 'right', right > 0 ? 'user_removed_ui' : 'user_restored_photo', rightPct);
        if (s) changedStripStats.push(s);
      }
    }

    const edgeParts = [];
    if (Math.abs(topPct) >= thresh) edgeParts.push(topPct > 0 ? 'atas buang UI +' + topPct + '%' : 'atas pulihkan foto ' + topPct + '%');
    if (Math.abs(bottomPct) >= thresh) edgeParts.push(bottomPct > 0 ? 'bawah buang UI +' + bottomPct + '%' : 'bawah pulihkan foto ' + bottomPct + '%');
    if (Math.abs(leftPct) >= thresh) edgeParts.push(leftPct > 0 ? 'kiri buang UI +' + leftPct + '%' : 'kiri pulihkan foto ' + leftPct + '%');
    if (Math.abs(rightPct) >= thresh) edgeParts.push(rightPct > 0 ? 'kanan buang UI +' + rightPct + '%' : 'kanan pulihkan foto ' + rightPct + '%');
    const shiftLabel = (patterns.includes('vertical_shift_down') || patterns.includes('vertical_shift_up'))
      ? ' · pola: pergeseran vertikal'
      : (patterns.includes('horizontal_shift_left') || patterns.includes('horizontal_shift_right'))
        ? ' · pola: pergeseran horizontal'
        : '';
    const blameNames = {
      minimal_change: 'hampir identik',
      initial_detection: 'deteksi awal',
      ratio_snap: 'snap rasio',
      pre_drag_snap: 'pre-drag snap',
      drag_calibration: 'kalibrasi drag',
      pass2_verification: 'verifikasi Pass 2',
      unknown: 'crop akhir',
    };
    const summary = edgeParts.length > 0
      ? 'Koreksi user (IoU ' + (iou * 100).toFixed(1) + '%): ' + edgeParts.join(', ') + shiftLabel + ' · sumber: ' + (blameNames[stageBlame.culprit] || 'crop akhir') + '.'
      : 'Umpan balik user dicatat (IoU ' + (iou * 100).toFixed(1) + '%, perubahan tepi < 0.8%).';

    return {
      extensionBox: ext,
      userBox: usr,
      deltas,
      iou,
      patterns,
      stageBlame,
      stageTrace: trace || undefined,
      changedStripStats,
      userTags: Array.isArray(params.userTags) ? params.userTags : [],
      userNote: String(params.userNote || '').trim().slice(0, 300),
      userNccScore: typeof params.userNccScore === 'number' ? params.userNccScore : null,
      context: Object.assign({}, ctxObj, origW > 0 ? { imageWidth: origW } : {}, origH > 0 ? { imageHeight: origH } : {}),
      summary,
    };
  }

  function renderComparisonThumbnailDataUrl(sourceCanvas, extensionBox, userBox, maxWidth) {
    if (typeof document === 'undefined' || !sourceCanvas || sourceCanvas.width < 16 || sourceCanvas.height < 16) {
      return null;
    }
    try {
      const limitW = maxWidth || 220;
      const scale = Math.min(1, limitW / sourceCanvas.width);
      const tw = Math.max(40, Math.round(sourceCanvas.width * scale));
      const th = Math.max(40, Math.round(sourceCanvas.height * scale));
      const headerH = 18;
      const thumb = document.createElement('canvas');
      thumb.width = tw;
      thumb.height = th + headerH;
      const ctx = thumb.getContext('2d');
      if (!ctx) return null;
      ctx.fillStyle = '#0F172A';
      ctx.fillRect(0, 0, tw, headerH);
      ctx.font = 'bold 9px system-ui, -apple-system, sans-serif';
      ctx.fillStyle = '#F87171';
      ctx.fillText('--- Ekstensi', 6, 12);
      ctx.fillStyle = '#34D399';
      ctx.fillText('— User', Math.min(tw - 46, 78), 12);
      ctx.drawImage(sourceCanvas, 0, headerH, tw, th);
      ctx.save();
      ctx.strokeStyle = '#EF4444';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(
        Math.round(extensionBox.x * tw) + 1,
        headerH + Math.round(extensionBox.y * th) + 1,
        Math.max(4, Math.round(extensionBox.width * tw) - 2),
        Math.max(4, Math.round(extensionBox.height * th) - 2)
      );
      ctx.restore();
      ctx.save();
      ctx.strokeStyle = '#10B981';
      ctx.lineWidth = 2;
      ctx.strokeRect(
        Math.round(userBox.x * tw) + 1,
        headerH + Math.round(userBox.y * th) + 1,
        Math.max(4, Math.round(userBox.width * tw) - 2),
        Math.max(4, Math.round(userBox.height * th) - 2)
      );
      ctx.restore();
      return thumb.toDataURL('image/jpeg', 0.72);
    } catch (_err) {
      return null;
    }
  }

  function renderBlurredComparisonThumbnailDataUrl(sourceCanvas, extensionBox, userBox, maxWidth) {
    if (typeof document === 'undefined' || !sourceCanvas || sourceCanvas.width < 16 || sourceCanvas.height < 16) {
      return null;
    }
    try {
      const limitW = maxWidth || 360;
      const scale = Math.min(1, limitW / sourceCanvas.width);
      const tw = Math.max(80, Math.round(sourceCanvas.width * scale));
      const th = Math.max(80, Math.round(sourceCanvas.height * scale));
      const headerH = 22;

      const pixW = Math.max(12, Math.min(26, Math.round(tw / 14)));
      const pixH = Math.max(12, Math.round((pixW * th) / tw));
      const pixCanvas = document.createElement('canvas');
      pixCanvas.width = pixW;
      pixCanvas.height = pixH;
      const pCtx = pixCanvas.getContext('2d');
      if (!pCtx) return null;
      pCtx.imageSmoothingEnabled = true;
      pCtx.drawImage(sourceCanvas, 0, 0, pixW, pixH);

      const out = document.createElement('canvas');
      out.width = tw;
      out.height = th + headerH;
      const ctx = out.getContext('2d');
      if (!ctx) return null;

      ctx.fillStyle = '#0F172A';
      ctx.fillRect(0, 0, tw, headerH);
      ctx.font = 'bold 10px system-ui, -apple-system, sans-serif';
      ctx.fillStyle = '#94A3B8';
      ctx.fillText('Buram (Privasi)', 6, 14);
      ctx.fillStyle = '#F87171';
      ctx.fillText('--- Ekstensi', Math.min(tw - 120, 96), 14);
      ctx.fillStyle = '#34D399';
      ctx.fillText('— Koreksi', Math.min(tw - 58, 168), 14);

      ctx.save();
      ctx.beginPath();
      ctx.rect(0, headerH, tw, th);
      ctx.clip();
      try { ctx.filter = 'blur(7px)'; } catch (_e) {}
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(pixCanvas, -8, headerH - 8, tw + 16, th + 16);
      ctx.filter = 'none';
      ctx.restore();

      const extX = Math.round(extensionBox.x * tw);
      const extY = headerH + Math.round(extensionBox.y * th);
      const extW = Math.max(4, Math.round(extensionBox.width * tw));
      const extH = Math.max(4, Math.round(extensionBox.height * th));

      const usrX = Math.round(userBox.x * tw);
      const usrY = headerH + Math.round(userBox.y * th);
      const usrW = Math.max(4, Math.round(userBox.width * tw));
      const usrH = Math.max(4, Math.round(userBox.height * th));

      if (usrY > extY + 2) {
        ctx.fillStyle = 'rgba(245, 158, 11, 0.34)';
        ctx.fillRect(extX, extY, extW, usrY - extY);
      } else if (extY > usrY + 2) {
        ctx.fillStyle = 'rgba(56, 189, 248, 0.34)';
        ctx.fillRect(usrX, usrY, usrW, extY - usrY);
      }
      const extB = extY + extH;
      const usrB = usrY + usrH;
      if (extB > usrB + 2) {
        ctx.fillStyle = 'rgba(245, 158, 11, 0.34)';
        ctx.fillRect(extX, usrB, extW, extB - usrB);
      } else if (usrB > extB + 2) {
        ctx.fillStyle = 'rgba(56, 189, 248, 0.34)';
        ctx.fillRect(usrX, extB, usrW, usrB - extB);
      }

      ctx.save();
      ctx.strokeStyle = '#EF4444';
      ctx.lineWidth = 2.2;
      ctx.setLineDash([5, 3]);
      ctx.strokeRect(extX + 1, extY + 1, Math.max(2, extW - 2), Math.max(2, extH - 2));
      ctx.restore();

      ctx.save();
      ctx.strokeStyle = '#10B981';
      ctx.lineWidth = 2.2;
      ctx.strokeRect(usrX + 1, usrY + 1, Math.max(2, usrW - 2), Math.max(2, usrH - 2));
      ctx.restore();

      const dTop = ((userBox.y - extensionBox.y) * 100).toFixed(1);
      const dBot = (((extensionBox.y + extensionBox.height) - (userBox.y + userBox.height)) * 100).toFixed(1);
      const badgeText = 'T:' + (Number(dTop) >= 0 ? '+' : '') + dTop + '%  B:' + (Number(dBot) >= 0 ? '+' : '') + dBot + '%';
      ctx.font = 'bold 10px ui-monospace, SFMono-Regular, monospace';
      const textW = Math.min(tw - 12, Math.ceil(ctx.measureText(badgeText).width) + 10);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.82)';
      ctx.fillRect(tw - textW - 4, headerH + th - 18, textW, 15);
      ctx.fillStyle = '#F8FAFC';
      ctx.fillText(badgeText, tw - textW + 1, headerH + th - 7);

      let dataUrl = out.toDataURL('image/jpeg', 0.7);
      if (dataUrl.length > 65000) dataUrl = out.toDataURL('image/jpeg', 0.52);
      return dataUrl.length <= 85000 ? dataUrl : null;
    } catch (_err) {
      return null;
    }
  }

  globalScope.PhotoClipperEngine = {
    STANDARD_ASPECT_RATIOS,
    detectPhotoBoundsFromRGBA,
    detectRenderedFrameInViewportRGBA,
    snapCropBoxToStandardAspectRatio,
    inspectCroppedFrameEdgesRGBA,
    computeSignedEdgeAdjustmentsFromDualZone,
    measureEffectiveOriginFromAspect,
    computeBidirectionalBRTargetFractions,
    measureEffectiveBottomRightFromAspect,
    computeBidirectionalTLTargetFractions,
    decomposeEdgeAdjustmentsToShiftAndResize,
    inspectCropInsideAndOutsideRGBA,
    fuseDualZoneEvaluations,
    refineCropBoxOnOriginalRGBA,
    measureActualCropAgainstOriginalRGBA,
    computeVerticalFrameOffsetCompensation,
    computeCropFeedbackAnalysis,
    renderComparisonThumbnailDataUrl,
    renderBlurredComparisonThumbnailDataUrl,
    planLocalUsernameRois,
    detectStoriesTrayInStripRGBA,
    parseLocalUsernameFromOcr,
    parsePlatformHintFromFileName,
    extractFileNameHintFromInfoText,
    formatDescription,
  };
})(typeof self !== 'undefined' ? self : window);
`;

  const backgroundJs = `// PhotoClipper v${EXTENSION_VERSION} — MV3 Background Service Worker
// Mengelola badge status ikon ekstensi, auto-inject content script, capture tab, & diagnosa API penuh.

const EXTENSION_VERSION = ${JSON.stringify(EXTENSION_VERSION)};
// Disisipkan otomatis dari secret server (PHOTOCLIPPER_LOG_TOKEN) saat mengunduh paket ZIP
const DEFAULT_LOG_INGEST_TOKEN = ${JSON.stringify(bakedLogToken)};
const LOG_SYNC_QUEUE_KEY = 'photoclipper_log_sync_queue_v1';
const LOG_SYNC_STATUS_KEY = 'photoclipper_log_sync_status_v1';
const INSTALL_HASH_KEY = 'photoclipper_install_hash_v1';

const DEFAULT_SETTINGS = {
  apiBaseUrl: ${JSON.stringify(apiBaseUrl)},
  detectionEngine: 'auto',
  autoCopyDescription: true,
  snapStandardRatio: true,
  visualVerifyCrop: true,
  autoSyncLogs: true,
  shortcuts: ${JSON.stringify(defaultShortcutMap, null, 2)},
};

const BADGE_PRESETS = {
  idle: { text: '', color: '#1A73E8', title: 'PhotoClipper v' + EXTENSION_VERSION + ' — Siap di Google Photos' },
  scanning: { text: '...', color: '#D97706', title: 'Memindai screenshot & membaca nama akun...' },
  running: { text: 'RUN', color: '#1A73E8', title: 'Menulis deskripsi & menggeser bingkai crop...' },
  success: { text: 'OK', color: '#16A34A', title: 'Berhasil: Crop & deskripsi diterapkan.' },
  error: { text: 'ERR', color: '#DC2626', title: 'Gagal memproses foto. Klik ikon ekstensi untuk detail.' },
  unsupported: { text: 'OFF', color: '#64748B', title: 'Buka satu foto di photos.google.com terlebih dahulu.' },
};

async function setBadge(tabId, status, customTitle) {
  const preset = BADGE_PRESETS[status] || BADGE_PRESETS.idle;
  try {
    await chrome.action.setBadgeText({ tabId, text: preset.text });
    await chrome.action.setBadgeBackgroundColor({ tabId, color: preset.color });
    await chrome.action.setTitle({ tabId, title: customTitle || preset.title });
  } catch (err) {
    console.warn('[PhotoClipper] Badge update skipped:', err);
  }
}

async function appendBgLog(entry) {
  const key = 'photocropper_gp_logs';
  const store = await chrome.storage.local.get(key);
  const logs = Array.isArray(store[key]) ? store[key] : [];
  logs.unshift({
    id: 'log_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
    timestamp: new Date().toISOString(),
    ...entry,
  });
  await chrome.storage.local.set({ [key]: logs.slice(0, 800) });
}

async function getSettings() {
  const stored = await chrome.storage.local.get('photocropper_gp_settings');
  const saved = stored && stored.photocropper_gp_settings;
  const engine =
    saved && (saved.detectionEngine === 'local' || saved.detectionEngine === 'gemini' || saved.detectionEngine === 'auto')
      ? saved.detectionEngine
      : DEFAULT_SETTINGS.detectionEngine;
  return {
    apiBaseUrl: (saved && typeof saved.apiBaseUrl === 'string' && saved.apiBaseUrl.trim())
      ? saved.apiBaseUrl.trim()
      : DEFAULT_SETTINGS.apiBaseUrl,
    detectionEngine: engine,
    autoCopyDescription: saved && typeof saved.autoCopyDescription === 'boolean'
      ? saved.autoCopyDescription
      : DEFAULT_SETTINGS.autoCopyDescription,
    snapStandardRatio: saved && typeof saved.snapStandardRatio === 'boolean'
      ? saved.snapStandardRatio
      : DEFAULT_SETTINGS.snapStandardRatio,
    visualVerifyCrop: saved && typeof saved.visualVerifyCrop === 'boolean'
      ? saved.visualVerifyCrop
      : DEFAULT_SETTINGS.visualVerifyCrop,
    autoSyncLogs: saved && typeof saved.autoSyncLogs === 'boolean'
      ? saved.autoSyncLogs
      : DEFAULT_SETTINGS.autoSyncLogs,
    shortcuts: { ...DEFAULT_SETTINGS.shortcuts, ...((saved && saved.shortcuts) || {}) },
  };
}

async function getOrCreateInstallHash() {
  const store = await chrome.storage.local.get(INSTALL_HASH_KEY);
  if (typeof store[INSTALL_HASH_KEY] === 'string' && store[INSTALL_HASH_KEY].length >= 8) {
    return store[INSTALL_HASH_KEY];
  }
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  const hash = 'inst_' + Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
  await chrome.storage.local.set({ [INSTALL_HASH_KEY]: hash });
  return hash;
}

async function getLogSyncStatus() {
  const [settings, qStore, sStore] = await Promise.all([
    getSettings(),
    chrome.storage.local.get(LOG_SYNC_QUEUE_KEY),
    chrome.storage.local.get(LOG_SYNC_STATUS_KEY),
  ]);
  const queue = Array.isArray(qStore[LOG_SYNC_QUEUE_KEY]) ? qStore[LOG_SYNC_QUEUE_KEY] : [];
  const status = (sStore && sStore[LOG_SYNC_STATUS_KEY]) || {};
  return {
    enabled: settings.autoSyncLogs !== false,
    pendingCount: queue.length,
    lastSyncedAt: status.lastSyncedAt || null,
    lastSyncError: status.lastSyncError || null,
    totalSynced: Number(status.totalSynced || 0),
    tokenEmbedded: Boolean(DEFAULT_LOG_INGEST_TOKEN),
    apiBaseUrl: settings.apiBaseUrl,
  };
}

let flushInFlight = false;
async function flushServerLogQueue() {
  if (flushInFlight) return { ok: true, skipped: true };
  flushInFlight = true;
  try {
    const settings = await getSettings();
    const urlCheck = validateEndpointUrl(settings.apiBaseUrl);
    if (!urlCheck.ok) {
      return { ok: false, error: urlCheck.error };
    }
    const qStore = await chrome.storage.local.get(LOG_SYNC_QUEUE_KEY);
    const queue = Array.isArray(qStore[LOG_SYNC_QUEUE_KEY]) ? qStore[LOG_SYNC_QUEUE_KEY] : [];
    if (queue.length === 0) {
      return { ok: true, accepted: 0, remaining: 0 };
    }

    const batch = queue.slice(0, 15);
    const headers = { 'Content-Type': 'application/json' };
    if (DEFAULT_LOG_INGEST_TOKEN) {
      headers['X-PhotoClipper-Token'] = DEFAULT_LOG_INGEST_TOKEN;
    }

    const resp = await fetchJsonWithDiagnostics(
      urlCheck.origin + '/api/logs/ingest',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ entries: batch }),
      },
      15000
    );

    const prevStatusStore = await chrome.storage.local.get(LOG_SYNC_STATUS_KEY);
    const prevStatus = (prevStatusStore && prevStatusStore[LOG_SYNC_STATUS_KEY]) || {};

    if (resp.ok) {
      const remaining = queue.slice(batch.length);
      await chrome.storage.local.set({
        [LOG_SYNC_QUEUE_KEY]: remaining,
        [LOG_SYNC_STATUS_KEY]: {
          lastSyncedAt: new Date().toISOString(),
          lastSyncError: null,
          totalSynced: Number(prevStatus.totalSynced || 0) + batch.length,
        },
      });
      return {
        ok: true,
        accepted: (resp.data && resp.data.accepted) || batch.length,
        duplicates: (resp.data && resp.data.duplicates) || 0,
        remaining: remaining.length,
      };
    }

    await chrome.storage.local.set({
      [LOG_SYNC_STATUS_KEY]: {
        ...prevStatus,
        lastSyncError: resp.error || 'Gagal mengirim log ke server.',
      },
    });
    return { ok: false, error: resp.error || 'Gagal mengirim log ke server.', remaining: queue.length };
  } finally {
    flushInFlight = false;
  }
}

async function enqueueServerLog(rawEntry) {
  const settings = await getSettings();
  if (settings.autoSyncLogs === false) {
    return { ok: true, skipped: true };
  }
  const installHash = await getOrCreateInstallHash();
  const item = Object.assign({}, rawEntry || {}, {
    extensionVersion: EXTENSION_VERSION,
    installHash,
  });
  const qStore = await chrome.storage.local.get(LOG_SYNC_QUEUE_KEY);
  const queue = Array.isArray(qStore[LOG_SYNC_QUEUE_KEY]) ? qStore[LOG_SYNC_QUEUE_KEY] : [];
  queue.push(item);
  const capped = queue.slice(-50);
  await chrome.storage.local.set({ [LOG_SYNC_QUEUE_KEY]: capped });
  return await flushServerLogQueue();
}

/**
 * Sends a message to content.js; if the tab was already open before install/reload
 * ("Receiving end does not exist"), automatically injects logger.js, crop-engine.js,
 * and content.js via chrome.scripting.executeScript and retries cleanly.
 */
async function sendMessageWithAutoInject(tabId, payload) {
  try {
    return await chrome.tabs.sendMessage(tabId, payload);
  } catch (err) {
    const errText = String(err && err.message ? err.message : err);
    if (!errText.includes('Receiving end does not exist') && !errText.includes('Could not establish connection')) {
      throw err;
    }
    await appendBgLog({
      level: 'WARN',
      stage: 'INIT',
      message: 'Content script belum terpasang di tab aktif. Menyuntikkan skrip secara otomatis...',
      details: { tabId, originalError: errText },
    });
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['logger.js', 'crop-engine.js', 'content.js'],
    });
    await new Promise((r) => setTimeout(r, 180));
    return await chrome.tabs.sendMessage(tabId, payload);
  }
}

function validateEndpointUrl(rawBase) {
  const base = String(rawBase || '').trim().replace(/\\/+$/, '');
  if (!base) {
    return { ok: false, skipped: true, error: 'URL endpoint layanan analisis Vision kosong di pengaturan ekstensi.' };
  }
  try {
    const parsed = new URL(base);
    const validScheme =
      parsed.protocol === 'https:' ||
      (parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1'));
    if (!validScheme) {
      return { ok: false, error: 'URL endpoint analisis harus menggunakan HTTPS atau http://localhost.', base };
    }
    return { ok: true, origin: parsed.origin };
  } catch (e) {
    return { ok: false, error: 'Format URL endpoint analisis tidak valid: ' + base };
  }
}

async function fetchJsonWithDiagnostics(url, fetchOptions, timeoutMs = 22000) {
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { ...fetchOptions, signal: controller.signal });
    clearTimeout(timer);
    const durationMs = Date.now() - startedAt;
    const contentType = resp.headers.get('content-type') || '';
    const rawBody = await resp.text();
    const bodySnippet = rawBody.slice(0, 320);

    const diagnostics = {
      requestUrl: url,
      finalUrl: resp.url,
      redirected: resp.redirected,
      httpStatus: resp.status,
      statusText: resp.statusText,
      contentType,
      durationMs,
      bodyLength: rawBody.length,
    };

    const looksLikeHtmlAuthWall =
      contentType.includes('text/html') ||
      rawBody.trimStart().startsWith('<!doctype') ||
      rawBody.trimStart().startsWith('<html') ||
      (resp.redirected && /accounts\\.google\\.com|signin|login/i.test(resp.url));

    if (looksLikeHtmlAuthWall) {
      return {
        ok: false,
        authBlocked: true,
        error:
          'Endpoint mengembalikan halaman HTML/login (HTTP ' +
          resp.status +
          ', redirected=' +
          resp.redirected +
          '). Pastikan URL endpoint menunjuk ke layanan Cloud Run publik.',
        diagnostics: { ...diagnostics, bodySnippet },
      };
    }

    let parsed = null;
    try {
      parsed = JSON.parse(rawBody);
    } catch (parseErr) {
      return {
        ok: false,
        error: 'Respons server bukan JSON valid (HTTP ' + resp.status + '): ' + String(parseErr.message || parseErr),
        diagnostics: { ...diagnostics, bodySnippet },
      };
    }

    if (!resp.ok) {
      return {
        ok: false,
        error: (parsed && parsed.error) || 'Server analisis mengembalikan HTTP ' + resp.status,
        code: parsed && parsed.code,
        diagnostics: {
          ...diagnostics,
          serverTiming: parsed && parsed.serverTiming,
          bodySnippet,
        },
      };
    }

    return { ok: true, data: parsed, diagnostics: { ...diagnostics, serverTiming: parsed && parsed.serverTiming } };
  } catch (err) {
    clearTimeout(timer);
    const isTimeout = err && err.name === 'AbortError';
    return {
      ok: false,
      timeout: isTimeout,
      error: isTimeout
        ? 'Permintaan ke layanan Vision melewati batas waktu (' + Math.round(timeoutMs / 1000) + ' detik). Server mungkin sedang cold-start atau sibuk—coba ulang sebentar lagi.'
        : 'Gagal terhubung ke ' + url + ': ' + String(err && err.message ? err.message : err),
      diagnostics: {
        requestUrl: url,
        timeoutMs,
        durationMs: Date.now() - startedAt,
        timedOut: isTimeout,
        networkError: String(err && err.stack ? err.stack : err),
      },
    };
  }
}

chrome.runtime.onInstalled.addListener(async (details) => {
  const existing = await chrome.storage.local.get('photocropper_gp_settings');
  const prev = existing.photocropper_gp_settings;
  const prevApiUrl = prev && prev.apiBaseUrl;
  const isLegacyPreviewUrl = typeof prevApiUrl === 'string' && /https:\\/\\/ais-(dev|pre)-/i.test(prevApiUrl);
  const LEGACY_DEFAULTS = {
    crop_and_describe: 'Alt+Shift+C',
    crop_only: 'Alt+Shift+P',
    describe_only: 'Alt+Shift+D',
    reset_crop: 'Alt+Shift+R',
    export_logs: 'Alt+Shift+L',
  };
  if (!prev) {
    await chrome.storage.local.set({ photocropper_gp_settings: DEFAULT_SETTINGS });
  } else {
    const prevShortcuts = prev.shortcuts || {};
    const mergedShortcuts = { ...DEFAULT_SETTINGS.shortcuts };
    for (const [k, v] of Object.entries(prevShortcuts)) {
      if (typeof v !== 'string' || !v.trim()) continue;
      // Upgrade untouched legacy 3-key defaults automatically to the new easy 1-key defaults
      if (LEGACY_DEFAULTS[k] && v.toLowerCase() === LEGACY_DEFAULTS[k].toLowerCase()) {
        continue;
      }
      mergedShortcuts[k] = v;
    }
    const nextApiUrl = (!prevApiUrl || isLegacyPreviewUrl) && DEFAULT_SETTINGS.apiBaseUrl
      ? DEFAULT_SETTINGS.apiBaseUrl
      : prevApiUrl;
    await chrome.storage.local.set({
      photocropper_gp_settings: {
        ...prev,
        apiBaseUrl: nextApiUrl,
        detectionEngine:
          prev.detectionEngine === 'local' || prev.detectionEngine === 'gemini' || prev.detectionEngine === 'auto'
            ? prev.detectionEngine
            : DEFAULT_SETTINGS.detectionEngine,
        autoCopyDescription:
          typeof prev.autoCopyDescription === 'boolean'
            ? prev.autoCopyDescription
            : DEFAULT_SETTINGS.autoCopyDescription,
        snapStandardRatio:
          typeof prev.snapStandardRatio === 'boolean'
            ? prev.snapStandardRatio
            : DEFAULT_SETTINGS.snapStandardRatio,
        visualVerifyCrop:
          typeof prev.visualVerifyCrop === 'boolean'
            ? prev.visualVerifyCrop
            : DEFAULT_SETTINGS.visualVerifyCrop,
        shortcuts: mergedShortcuts,
      },
    });
  }
  const settings = await getSettings();
  await appendBgLog({
    level: 'INFO',
    stage: 'INIT',
    message: 'Ekstensi PhotoClipper v' + EXTENSION_VERSION + ' terpasang (' + details.reason + ').',
    details: {
      apiBaseUrl: settings.apiBaseUrl || '(kosong)',
      detectionEngine: settings.detectionEngine,
      autoCopyDescription: settings.autoCopyDescription,
      snapStandardRatio: settings.snapStandardRatio,
      visualVerifyCrop: settings.visualVerifyCrop,
      shortcuts: settings.shortcuts,
    },
  });
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== 'complete' || !tab.url) return;
  if (tab.url.startsWith('https://photos.google.com/')) {
    setBadge(tabId, 'idle');
  } else {
    setBadge(tabId, 'unsupported');
  }
});

// Native Chrome/Brave keyboard shortcuts (chrome://extensions/shortcuts)
chrome.commands.onCommand.addListener(async (command) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.id) return;

  if (!tab.url || !tab.url.startsWith('https://photos.google.com/')) {
    await setBadge(tab.id, 'unsupported');
    await appendBgLog({
      level: 'WARN',
      stage: 'SHORTCUT',
      errorCode: 'ERR_NOT_GOOGLE_PHOTOS',
      message: 'Pintasan ' + command + ' ditekan di luar halaman photos.google.com.',
      details: { tabUrl: tab.url || '(kosong)' },
    });
    return;
  }

  await appendBgLog({
    level: 'INFO',
    stage: 'SHORTCUT',
    message: 'Pintasan native browser terpicu: ' + command,
    details: { tabId: tab.id, tabUrl: tab.url },
  });

  try {
    await sendMessageWithAutoInject(tab.id, { type: 'RUN_WORKFLOW', mode: command });
  } catch (err) {
    await setBadge(tab.id, 'error', 'Gagal terhubung ke tab Google Photos.');
    await appendBgLog({
      level: 'ERROR',
      stage: 'SHORTCUT',
      errorCode: 'ERR_NO_PHOTO_ELEMENT',
      message: 'Content script gagal disuntikkan ke tab Google Photos.',
      details: { error: String(err), tabUrl: tab.url },
    });
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const tabId = msg.tabId || (sender.tab && sender.tab.id);

  if (msg.type === 'SET_BADGE' && tabId) {
    setBadge(tabId, msg.status, msg.title).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === 'SEND_TO_TAB' && msg.tabId) {
    sendMessageWithAutoInject(msg.tabId, msg.payload)
      .then((res) => sendResponse({ ok: true, response: res }))
      .catch((err) => sendResponse({ ok: false, error: String(err && err.message ? err.message : err) }));
    return true;
  }

  if (msg.type === 'CAPTURE_VISIBLE_PHOTO') {
    const windowId = sender.tab ? sender.tab.windowId : undefined;
    chrome.tabs.captureVisibleTab(windowId, { format: 'png' }, (dataUrl) => {
      if (chrome.runtime.lastError || !dataUrl) {
        sendResponse({
          ok: false,
          error: chrome.runtime.lastError ? chrome.runtime.lastError.message : 'Gagal menangkap tampilan tab.',
        });
      } else {
        sendResponse({ ok: true, dataUrl });
      }
    });
    return true;
  }

  if (msg.type === 'TEST_API_HEALTH') {
    (async () => {
      const settings = await getSettings();
      const targetBase = typeof msg.apiBaseUrl === 'string' ? msg.apiBaseUrl : settings.apiBaseUrl;
      const check = validateEndpointUrl(targetBase);
      if (!check.ok) {
        await appendBgLog({
          level: 'WARN',
          stage: 'DETECT',
          message: 'Uji koneksi API dilewati: ' + check.error,
          details: { apiBaseUrl: targetBase || '(kosong)' },
        });
        sendResponse(check);
        return;
      }
      const result = await fetchJsonWithDiagnostics(check.origin + '/api/health', {
        method: 'GET',
        credentials: 'omit',
      }, 12000);
      await appendBgLog({
        level: result.ok ? 'SUCCESS' : 'ERROR',
        stage: 'DETECT',
        durationMs: result.diagnostics && result.diagnostics.durationMs,
        message: result.ok
          ? 'Uji koneksi API berhasil (' + check.origin + '/api/health, server v' + ((result.data && result.data.version) || '?') + ').'
          : 'Uji koneksi API gagal: ' + result.error,
        details: { ...result.diagnostics, data: result.data },
      });
      sendResponse(result);
    })();
    return true;
  }

  if (msg.type === 'ANALYZE_SCREENSHOT_API') {
    (async () => {
      const settings = await getSettings();
      const check = validateEndpointUrl(settings.apiBaseUrl);
      const reqMode = msg.mode || 'crop_and_describe';
      const reqRunId = msg.runId || undefined;
      if (!check.ok) {
        await appendBgLog({
          runId: reqRunId,
          level: 'WARN',
          stage: 'DETECT',
          message: 'Analisis Vision API dilewati: ' + check.error,
          details: { apiBaseUrl: settings.apiBaseUrl || '(kosong)' },
        });
        sendResponse(check);
        return;
      }

      const targetUrl = check.origin + '/api/analyze-screenshot';
      const reqTimeoutMs =
        typeof msg.timeoutMs === 'number' && msg.timeoutMs >= 5000 && msg.timeoutMs <= 45000
          ? msg.timeoutMs
          : reqMode === 'verify_crop'
            ? 11000
            : reqMode === 'crop_only'
              ? 14000
              : 28000;
      const base64Chars = msg.imageBase64 ? msg.imageBase64.length : 0;
      const payloadKB = Math.round(((base64Chars * 3) / 4) / 1024 * 10) / 10;

      await appendBgLog({
        runId: reqRunId,
        level: 'STEP',
        stage: 'DETECT',
        message: 'Mengirim screenshot (' + payloadKB + ' KB) ke Gemini Vision API (mode=' + reqMode + ', timeout=' + Math.round(reqTimeoutMs / 1000) + 's)...',
        details: {
          targetUrl,
          mode: reqMode,
          mimeType: msg.mimeType || 'image/jpeg',
          base64Chars,
          payloadKB,
          timeoutMs: reqTimeoutMs,
        },
      });

      const reqBody = {
        imageBase64: msg.imageBase64,
        mimeType: msg.mimeType || 'image/jpeg',
        mode: reqMode,
      };
      if (msg.frameBox && typeof msg.frameBox === 'object') {
        reqBody.frameBox = msg.frameBox;
      }
      if (msg.fileNameHint && typeof msg.fileNameHint === 'object' && msg.fileNameHint.fileName) {
        reqBody.fileNameHint = msg.fileNameHint;
      }

      const result = await fetchJsonWithDiagnostics(targetUrl, {
        method: 'POST',
        credentials: 'omit',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(reqBody),
      }, reqTimeoutMs);

      await appendBgLog({
        runId: reqRunId,
        level: result.ok ? 'SUCCESS' : 'ERROR',
        stage: 'DETECT',
        durationMs: result.diagnostics && result.diagnostics.durationMs,
        errorCode: result.ok ? undefined : (result.code || 'ERR_NETWORK_API'),
        message: result.ok
          ? reqMode === 'verify_crop'
            ? 'Verifikasi visual Gemini diterima (' + ((result.data && result.data.modelUsed) || 'api') + ', ' + (result.diagnostics && result.diagnostics.durationMs) + 'ms): cropClean=' + (result.data && result.data.cropClean) + ', needsTrim=' + (result.data && result.data.cropBoxValid)
            : 'Respons Gemini Vision diterima (' + ((result.data && result.data.modelUsed) || 'api') + ', ' + (result.diagnostics && result.diagnostics.durationMs) + 'ms): platform=' + (result.data && result.data.platform) + ', cropValid=' + (result.data && result.data.cropBoxValid) + ', desc=' + ((result.data && result.data.formattedDescription) || '(kosong)')
          : 'Gemini Vision API gagal (' + (result.diagnostics && result.diagnostics.durationMs) + 'ms): ' + result.error,
        details: { ...result.diagnostics, responseData: result.data },
      });

      sendResponse(result);
    })();
    return true;
  }

  let creatingOffscreenPromise = null;
  async function ensureOffscreenOcrDocument() {
    if (!chrome.offscreen) {
      throw new Error('Browser tidak mendukung chrome.offscreen API (perlu Chrome 109+ / Brave terbaru).');
    }
    if (chrome.runtime.getContexts) {
      const contexts = await chrome.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT'],
        documentUrls: [chrome.runtime.getURL('ocr-offscreen.html')],
      });
      if (contexts && contexts.length > 0) return;
    }
    if (!creatingOffscreenPromise) {
      creatingOffscreenPromise = chrome.offscreen
        .createDocument({
          url: 'ocr-offscreen.html',
          reasons: ['WORKERS'],
          justification: 'Offline local Tesseract.js OCR to read social media usernames from screenshot headers without external APIs.',
        })
        .catch((err) => {
          const msg = String(err && err.message || err);
          if (!/single offscreen document|already exists/i.test(msg)) {
            throw err;
          }
        })
        .finally(() => {
          creatingOffscreenPromise = null;
        });
    }
    await creatingOffscreenPromise;
  }

  if (msg.type === 'RUN_LOCAL_OCR') {
    (async () => {
      const startedAt = Date.now();
      const reqRunId = msg.runId || undefined;
      try {
        await ensureOffscreenOcrDocument();
        const ocrResp = await chrome.runtime.sendMessage({
          type: 'OFFSCREEN_RUN_LOCAL_OCR',
          runId: reqRunId,
          regions: Array.isArray(msg.regions) ? msg.regions : [],
        });
        const elapsed = Date.now() - startedAt;
        await appendBgLog({
          runId: reqRunId,
          level: ocrResp && ocrResp.ok ? 'STEP' : 'WARN',
          stage: 'DETECT',
          durationMs: elapsed,
          message: ocrResp && ocrResp.ok
            ? 'OCR lokal offline selesai (' + elapsed + 'ms, ' + ((ocrResp.results && ocrResp.results.length) || 0) + ' zona).'
            : 'OCR lokal offline gagal: ' + ((ocrResp && ocrResp.error) || 'tidak ada respons offscreen'),
          details: ocrResp && ocrResp.ok
            ? { regions: (ocrResp.results || []).map((r) => ({ zone: r.zone, text: (r.text || '').slice(0, 120), confidence: r.confidence })) }
            : { error: ocrResp && ocrResp.error },
        });
        sendResponse(ocrResp || { ok: false, error: 'Offscreen OCR tidak merespons.' });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        await appendBgLog({
          runId: reqRunId,
          level: 'WARN',
          stage: 'DETECT',
          durationMs: Date.now() - startedAt,
          message: 'Gagal menjalankan OCR lokal offline: ' + errMsg,
        });
        sendResponse({ ok: false, error: errMsg });
      }
    })();
    return true;
  }

  if (msg.type === 'PHOTOCLIPPER_QUEUE_SERVER_LOG') {
    enqueueServerLog(msg.entry)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: String(err && err.message ? err.message : err) }));
    return true;
  }

  if (msg.type === 'PHOTOCLIPPER_FLUSH_SERVER_LOGS') {
    flushServerLogQueue()
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: String(err && err.message ? err.message : err) }));
    return true;
  }

  if (msg.type === 'PHOTOCLIPPER_GET_LOG_SYNC_STATUS') {
    getLogSyncStatus()
      .then((status) => sendResponse({ ok: true, status }))
      .catch((err) => sendResponse({ ok: false, error: String(err && err.message ? err.message : err) }));
    return true;
  }

  if (msg.type === 'PHOTOCLIPPER_TEST_LOG_SYNC') {
    (async () => {
      const settings = await getSettings();
      const targetUrl = (typeof msg.apiBaseUrl === 'string' && msg.apiBaseUrl.trim()) || settings.apiBaseUrl;
      const urlCheck = validateEndpointUrl(targetUrl);
      if (!urlCheck.ok) {
        sendResponse({ ok: false, error: urlCheck.error });
        return;
      }
      const headers = { 'Content-Type': 'application/json' };
      if (DEFAULT_LOG_INGEST_TOKEN) {
        headers['X-PhotoClipper-Token'] = DEFAULT_LOG_INGEST_TOKEN;
      }
      const res = await fetchJsonWithDiagnostics(
        urlCheck.origin + '/api/logs/test-connection',
        { method: 'POST', headers, body: '{}' },
        12000
      );
      sendResponse(res);
    })();
    return true;
  }

  if (msg.type === 'OPEN_OPTIONS_PAGE') {
    chrome.runtime.openOptionsPage();
    sendResponse({ ok: true });
    return false;
  }

  return false;
});
`;

  const contentJs = `// PhotoClipper v${EXTENSION_VERSION} — Google Photos In-Place DOM Automation & Deep Diagnostics
(function initGooglePhotosAutomation() {
  if (window.__photoClipperInitializedVersion === ${JSON.stringify(EXTENSION_VERSION)}) return;
  window.__photoClipperInitializedVersion = ${JSON.stringify(EXTENSION_VERSION)};

  const DEFAULT_SHORTCUTS = ${JSON.stringify(defaultShortcutMap)};
  const BACKUP_SHORTCUTS = {
    crop_and_describe: ${JSON.stringify(manifestCropShortcut)},
    crop_only: ${JSON.stringify(manifestCropOnlyShortcut)},
    describe_only: ${JSON.stringify(manifestDescShortcut)},
  };
  let isRunning = false;
  let activeShortcuts = { ...DEFAULT_SHORTCUTS };
  let activeEngine = 'auto';
  let autoCopyDescription = true;
  let snapStandardRatio = true;
  let visualVerifyCrop = true;
  let syncFloatingBadgeShortcuts = () => {};
  let syncFloatingBadgeEngine = () => {};

  // Capture unexpected runtime errors originating from PhotoClipper into debug logs
  window.addEventListener('error', (ev) => {
    const src = String((ev && ev.filename) || '');
    const msg = String((ev && ev.message) || '');
    if (src.includes('chrome-extension://') || /PhotoClipper/i.test(msg)) {
      window.PhotoClipperLogger && window.PhotoClipperLogger.appendLog({
        level: 'ERROR',
        stage: 'INIT',
        message: 'Unhandled error di skrip ekstensi: ' + msg,
        details: { filename: src, lineno: ev.lineno, colno: ev.colno },
      });
    }
  });

  window.addEventListener('unhandledrejection', (ev) => {
    const reason = ev && ev.reason;
    const text = reason && reason.stack ? String(reason.stack) : String(reason || '');
    if (text.includes('chrome-extension://') || /PhotoClipper/i.test(text)) {
      window.PhotoClipperLogger && window.PhotoClipperLogger.appendLog({
        level: 'ERROR',
        stage: 'INIT',
        message: 'Unhandled promise rejection di ekstensi: ' + text.slice(0, 220),
        details: { reason: text.slice(0, 600) },
      });
    }
  });

  function applyStoredSettings(saved) {
    if (!saved || typeof saved !== 'object') return;
    if (saved.shortcuts) activeShortcuts = { ...DEFAULT_SHORTCUTS, ...saved.shortcuts };
    if (saved.detectionEngine === 'local' || saved.detectionEngine === 'gemini' || saved.detectionEngine === 'auto') {
      activeEngine = saved.detectionEngine;
    }
    if (typeof saved.autoCopyDescription === 'boolean') {
      autoCopyDescription = saved.autoCopyDescription;
    }
    if (typeof saved.snapStandardRatio === 'boolean') {
      snapStandardRatio = saved.snapStandardRatio;
    }
    if (typeof saved.visualVerifyCrop === 'boolean') {
      visualVerifyCrop = saved.visualVerifyCrop;
    }
    syncFloatingBadgeShortcuts();
    syncFloatingBadgeEngine();
  }

  chrome.storage.local.get('photocropper_gp_settings').then((res) => {
    applyStoredSettings(res && res.photocropper_gp_settings);
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.photocropper_gp_settings && changes.photocropper_gp_settings.newValue) {
      applyStoredSettings(changes.photocropper_gp_settings.newValue);
    }
  });

  async function copyTextToClipboard(text) {
    const value = String(text || '').trim();
    if (!value) return false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(value);
        return true;
      }
    } catch {}
    try {
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0;pointer-events:none;';
      document.body.appendChild(ta);
      ta.select();
      const copied = document.execCommand('copy');
      ta.remove();
      return Boolean(copied);
    } catch {
      return false;
    }
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function roundRect(r) {
    return {
      x: Math.round(r.left),
      y: Math.round(r.top),
      w: Math.round(r.width),
      h: Math.round(r.height),
    };
  }

  function describeEl(el) {
    if (!el) return null;
    const cs = window.getComputedStyle(el);
    return {
      tag: el.tagName,
      id: el.id || undefined,
      role: el.getAttribute('role') || undefined,
      ariaLabel: el.getAttribute('aria-label') || undefined,
      dataTooltip: el.getAttribute('data-tooltip') || undefined,
      jsname: el.getAttribute('jsname') || undefined,
      className: typeof el.className === 'string' ? el.className.slice(0, 80) : undefined,
      cursor: cs ? cs.cursor : undefined,
      pointerEvents: cs ? cs.pointerEvents : undefined,
      rect: roundRect(el.getBoundingClientRect()),
      text: (el.textContent || '').trim().slice(0, 50) || undefined,
    };
  }

  let lastCropSession = null;

  function showToast(type, title, detail, recovery, options) {
    const existing = document.getElementById('pcgp-toast-root');
    if (existing) existing.remove();

    const opts = options || {};
    const actions = Array.isArray(opts.actions) ? opts.actions : [];

    const root = document.createElement('div');
    root.id = 'pcgp-toast-root';
    root.setAttribute('role', 'status');
    root.style.cssText =
      'position:fixed;bottom:24px;right:24px;z-index:2147483647;max-width:410px;' +
      'background:#0F172A;color:#F8FAFC;border:1px solid ' +
      (type === 'error' ? '#DC2626' : type === 'warn' ? '#D97706' : type === 'success' ? '#16A34A' : '#334155') +
      ';border-radius:10px;padding:14px 16px;font-family:system-ui,-apple-system,sans-serif;' +
      'font-size:13px;line-height:1.45;box-shadow:0 12px 32px rgba(0,0,0,0.4);';

    const headerRow = document.createElement('div');
    headerRow.style.cssText = 'display:flex;align-items:flex-start;justify-content:space-between;gap:10px;margin-bottom:4px;';

    const titleEl = document.createElement('div');
    titleEl.style.cssText =
      'font-weight:600;color:' +
      (type === 'error' ? '#FCA5A5' : type === 'warn' ? '#FCD34D' : type === 'success' ? '#86EFAC' : '#93C5FD');
    titleEl.textContent = title;
    headerRow.appendChild(titleEl);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = '×';
    closeBtn.setAttribute('aria-label', 'Tutup notifikasi');
    closeBtn.style.cssText =
      'background:transparent;border:none;color:#94A3B8;cursor:pointer;font-size:16px;line-height:1;padding:0 2px;';
    closeBtn.addEventListener('click', () => {
      if (root.parentNode) root.remove();
    });
    headerRow.appendChild(closeBtn);
    root.appendChild(headerRow);

    if (detail) {
      const detailEl = document.createElement('div');
      detailEl.style.cssText = 'color:#E2E8F0;margin-bottom:4px;';
      detailEl.textContent = detail;
      root.appendChild(detailEl);
    }

    if (recovery) {
      const recEl = document.createElement('div');
      recEl.style.cssText = 'color:#94A3B8;font-size:12px;margin-top:6px;';
      recEl.textContent = 'Solusi: ' + recovery;
      root.appendChild(recEl);
    }

    if (actions.length > 0) {
      const actionRow = document.createElement('div');
      actionRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;margin-top:10px;padding-top:8px;border-top:1px solid #1E293B;';
      actions.forEach((act) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = act.label;
        const isDanger = act.variant === 'danger';
        const isPrimary = act.variant === 'primary';
        btn.style.cssText =
          'border-radius:6px;padding:5px 10px;font-size:12px;font-weight:600;cursor:pointer;' +
          (isDanger
            ? 'background:#3B0D16;color:#FDA4AF;border:1px solid #9F1239;'
            : isPrimary
              ? 'background:#1A73E8;color:#FFFFFF;border:1px solid #1A73E8;'
              : 'background:#1E293B;color:#E2E8F0;border:1px solid #334155;');
        btn.addEventListener('click', () => {
          if (root.parentNode) root.remove();
          if (typeof act.onClick === 'function') act.onClick();
        });
        actionRow.appendChild(btn);
      });
      root.appendChild(actionRow);
    }

    document.body.appendChild(root);
    const defaultDuration = actions.length > 0 ? 16000 : type === 'error' || type === 'warn' ? 10000 : 5500;
    const duration = typeof opts.durationMs === 'number' ? opts.durationMs : defaultDuration;
    let hovered = false;
    root.addEventListener('mouseenter', () => { hovered = true; });
    root.addEventListener('mouseleave', () => { hovered = false; });
    const scheduleClose = () => {
      setTimeout(() => {
        if (!root.parentNode) return;
        if (hovered) {
          scheduleClose();
          return;
        }
        root.remove();
      }, duration);
    };
    scheduleClose();
  }

  /**
   * Measures the user's manually adjusted crop frame in Google Photos Edit mode by matching
   * the live bright interior of the crop box against the pre-edit original photoCanvas via NCC.
   */
  async function measureUserCorrectedCropInGooglePhotos(session) {
    if (!session || !session.origPhotoCanvas) {
      return { ok: false, error: 'Referensi foto asli sesi ini sudah tidak tersedia.' };
    }
    const visualFrame = getCropFrameRect() || session.lastFrameRect;
    if (!visualFrame || visualFrame.width < 32 || visualFrame.height < 32) {
      return { ok: false, error: 'Bingkai crop Google Photos tidak terlihat di layar (pastikan editor masih terbuka sebelum klik Simpan).' };
    }

    const insetPx = Math.max(5, Math.min(10, Math.round(Math.min(visualFrame.width, visualFrame.height) * 0.025)));
    const innerRect = {
      left: visualFrame.left + insetPx,
      top: visualFrame.top + insetPx,
      width: Math.max(24, visualFrame.width - insetPx * 2),
      height: Math.max(24, visualFrame.height - insetPx * 2),
    };
    const insetNorm = {
      left: insetPx / Math.max(1, visualFrame.width),
      top: insetPx / Math.max(1, visualFrame.height),
      right: insetPx / Math.max(1, visualFrame.width),
      bottom: insetPx / Math.max(1, visualFrame.height),
    };

    const postCap = await captureRectCanvas(innerRect);
    const postCtx = postCap.canvas.getContext('2d', { willReadFrequently: true });
    const origCtx = session.origPhotoCanvas.getContext('2d', { willReadFrequently: true });
    const postImgData = postCtx.getImageData(0, 0, postCap.canvas.width, postCap.canvas.height);
    const origImgData = origCtx.getImageData(0, 0, session.origPhotoCanvas.width, session.origPhotoCanvas.height);

    const reg = window.PhotoClipperEngine.measureActualCropAgainstOriginalRGBA(
      origImgData.data,
      session.origPhotoCanvas.width,
      session.origPhotoCanvas.height,
      postImgData.data,
      postCap.canvas.width,
      postCap.canvas.height,
      session.extensionActualBox,
      {
        insetNorm,
        alignTolerance: 0.014,
        minNcc: 0.72,
        maxSearchMargin: 0.48,
        allowAspectChange: true,
      }
    );

    if (!reg || !reg.matched || !reg.actualBox) {
      return {
        ok: false,
        error: 'Posisi crop manual tidak dapat dicocokkan ke gambar asli (NCC ' + (reg && reg.ncc ? (reg.ncc * 100).toFixed(1) + '%' : 'rendah') + '). Pastikan editor crop masih terbuka.',
        reg,
      };
    }

    return {
      ok: true,
      userBox: reg.actualBox,
      ncc: reg.ncc,
      origImgData,
      visualFrame,
    };
  }

  /**
   * Opens a compact, non-blocking bottom-right bar after user clicks "👎 Kurang Pas",
   * guiding them to fix the crop in Google Photos and then measuring & logging the exact diff.
   */
  function openFeedbackCorrectionBar(session) {
    const existing = document.getElementById('pcgp-feedback-bar');
    if (existing) existing.remove();
    const toast = document.getElementById('pcgp-toast-root');
    if (toast) toast.remove();

    if (!session || !session.origPhotoCanvas) {
      showToast('warn', 'Sesi Crop Tidak Tersedia', 'Jalankan ulang crop terlebih dahulu agar referensi gambar asli tersedia untuk analisis koreksi.');
      return;
    }

    const FEEDBACK_TAG_LIST = [
      { id: 'ui_leaked_top', label: 'UI atas masuk' },
      { id: 'ui_leaked_bottom', label: 'UI bawah masuk' },
      { id: 'ui_leaked_sides', label: 'UI samping masuk' },
      { id: 'photo_cut_top', label: 'Foto atas terpotong' },
      { id: 'photo_cut_bottom', label: 'Foto bawah terpotong' },
      { id: 'vertical_shift', label: 'Posisi tergeser' },
      { id: 'comment_overlay', label: 'Kotak komentar masuk' },
    ];
    const selectedTags = new Set();

    const bar = document.createElement('div');
    bar.id = 'pcgp-feedback-bar';
    bar.setAttribute('role', 'dialog');
    bar.setAttribute('aria-label', 'Perbaikan Crop PhotoClipper');
    bar.style.cssText =
      'position:fixed;bottom:20px;right:20px;z-index:2147483647;width:360px;max-width:calc(100vw - 32px);' +
      'background:#0F172A;color:#F8FAFC;border:1px solid #10B981;border-radius:12px;padding:14px 16px;' +
      'font-family:system-ui,-apple-system,sans-serif;font-size:12px;line-height:1.45;box-shadow:0 16px 38px rgba(0,0,0,0.55);';

    const topRow = document.createElement('div');
    topRow.style.cssText = 'display:flex;align-items:flex-start;justify-content:space-between;gap:8px;margin-bottom:6px;';
    const heading = document.createElement('div');
    heading.style.cssText = 'font-weight:700;font-size:13px;color:#6EE7B7;';
    heading.textContent = 'Perbaiki Crop di Layar Google Photos';
    topRow.appendChild(heading);

    const closeX = document.createElement('button');
    closeX.type = 'button';
    closeX.textContent = '×';
    closeX.style.cssText = 'background:transparent;border:none;color:#94A3B8;font-size:16px;cursor:pointer;line-height:1;';
    closeX.addEventListener('click', () => bar.remove());
    topRow.appendChild(closeX);
    bar.appendChild(topRow);

    const desc = document.createElement('div');
    desc.style.cssText = 'color:#CBD5E1;margin-bottom:10px;';
    desc.textContent = 'Geser sudut/bingkai crop sampai sesuai (jangan klik Simpan dulu), pilih catatan bila perlu, lalu klik Selesai & Catat.';
    bar.appendChild(desc);

    const tagWrap = document.createElement('div');
    tagWrap.style.cssText = 'display:flex;flex-wrap:wrap;gap:5px;margin-bottom:10px;';
    FEEDBACK_TAG_LIST.forEach((tag) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.textContent = tag.label;
      chip.style.cssText =
        'border-radius:5px;padding:4px 7px;font-size:11px;font-weight:500;cursor:pointer;' +
        'background:#1E293B;color:#CBD5E1;border:1px solid #334155;';
      chip.addEventListener('click', () => {
        if (selectedTags.has(tag.id)) {
          selectedTags.delete(tag.id);
          chip.style.background = '#1E293B';
          chip.style.color = '#CBD5E1';
          chip.style.borderColor = '#334155';
        } else {
          selectedTags.add(tag.id);
          chip.style.background = '#3B0D16';
          chip.style.color = '#FDA4AF';
          chip.style.borderColor = '#F43F5E';
        }
      });
      tagWrap.appendChild(chip);
    });
    bar.appendChild(tagWrap);

    const noteInput = document.createElement('input');
    noteInput.type = 'text';
    noteInput.placeholder = 'Catatan singkat (opsional)...';
    noteInput.style.cssText =
      'width:100%;box-sizing:border-box;border-radius:6px;border:1px solid #334155;background:#020617;' +
      'color:#F8FAFC;padding:6px 9px;font-size:12px;margin-bottom:10px;outline:none;';
    bar.appendChild(noteInput);

    const statusLine = document.createElement('div');
    statusLine.style.cssText = 'color:#FCA5A5;font-size:11px;margin-bottom:8px;display:none;';
    bar.appendChild(statusLine);

    const btnRow = document.createElement('div');
    btnRow.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.textContent = 'Batal';
    cancelBtn.style.cssText =
      'border-radius:6px;padding:6px 11px;font-size:12px;font-weight:500;cursor:pointer;' +
      'background:#1E293B;color:#CBD5E1;border:1px solid #334155;';
    cancelBtn.addEventListener('click', () => bar.remove());

    const submitBtn = document.createElement('button');
    submitBtn.type = 'button';
    submitBtn.textContent = 'Selesai & Catat Koreksi';
    submitBtn.style.cssText =
      'border-radius:6px;padding:6px 12px;font-size:12px;font-weight:600;cursor:pointer;' +
      'background:#059669;color:#FFFFFF;border:1px solid #10B981;';

    submitBtn.addEventListener('click', async () => {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Menganalisis...';
      statusLine.style.display = 'none';
      try {
        const measured = await measureUserCorrectedCropInGooglePhotos(session);
        if (!measured.ok) {
          statusLine.textContent = measured.error;
          statusLine.style.display = 'block';
          submitBtn.disabled = false;
          submitBtn.textContent = 'Selesai & Catat Koreksi';
          return;
        }

        const report = window.PhotoClipperEngine.computeCropFeedbackAnalysis({
          extensionBox: session.extensionActualBox,
          userBox: measured.userBox,
          stageTrace: session.stageTrace,
          origRgba: measured.origImgData.data,
          origWidth: session.origPhotoCanvas.width,
          origHeight: session.origPhotoCanvas.height,
          userTags: Array.from(selectedTags),
          userNote: noteInput.value || '',
          userNccScore: measured.ncc,
          context: session.meta,
        });

        const blurredPreviewDataUrl = window.PhotoClipperEngine.renderBlurredComparisonThumbnailDataUrl
          ? window.PhotoClipperEngine.renderBlurredComparisonThumbnailDataUrl(
              session.origPhotoCanvas,
              session.extensionActualBox,
              measured.userBox,
              360
            )
          : null;

        await window.PhotoClipperLogger.appendLog({
          runId: session.runId,
          level: 'WARN',
          stage: 'FEEDBACK',
          message: report.summary,
          details: Object.assign(
            { logMode: 'full_feedback', feedback: report },
            blurredPreviewDataUrl
              ? { blurredPreviewDataUrl, comparisonThumbDataUrl: blurredPreviewDataUrl }
              : {},
            session.fullDiagnostics ? { fullRunDiagnostics: session.fullDiagnostics } : {}
          ),
        });

        bar.remove();
        showToast(
          'success',
          'Koreksi Dicatat & Dikirim ke Server (NCC ' + (measured.ncc * 100).toFixed(1) + '%)',
          report.summary,
          'Data sensitif disamarkan & isi foto diburamkan otomatis sebelum dikirim ke server analisis.',
          {
            actions: [
              { label: 'Ekspor Log (.json)', variant: 'primary', onClick: () => exportLogsDirectly() },
            ],
          }
        );
      } catch (err) {
        statusLine.textContent = 'Gagal menganalisis koreksi: ' + String(err && (err.message || err));
        statusLine.style.display = 'block';
        submitBtn.disabled = false;
        submitBtn.textContent = 'Selesai & Catat Koreksi';
      }
    });

    btnRow.appendChild(cancelBtn);
    btnRow.appendChild(submitBtn);
    bar.appendChild(btnRow);
    document.body.appendChild(bar);
  }

  function isSinglePhotoPage() {
    return /\\/photo\\//.test(window.location.pathname);
  }

  /**
   * Checks whether an element or any ancestor (up to 10 levels) is hidden/invisible/aria-hidden.
   */
  function getVisibilityInfo(el) {
    let cur = el;
    let depth = 0;
    let minOpacity = 1;
    let ariaHidden = false;
    let hiddenReason = null;
    while (cur && cur.nodeType === 1 && depth < 10) {
      if (cur.getAttribute && cur.getAttribute('aria-hidden') === 'true') {
        ariaHidden = true;
      }
      const cs = window.getComputedStyle(cur);
      if (cs) {
        if (cs.display === 'none') {
          hiddenReason = 'display:none@depth' + depth;
          break;
        }
        if (cs.visibility === 'hidden' || cs.visibility === 'collapse') {
          hiddenReason = 'visibility:' + cs.visibility + '@depth' + depth;
          break;
        }
        const op = parseFloat(cs.opacity);
        if (!Number.isNaN(op)) {
          minOpacity = Math.min(minOpacity, op);
          if (op < 0.15) {
            hiddenReason = 'opacity:' + op + '@depth' + depth;
            break;
          }
        }
      }
      cur = cur.parentElement;
      depth++;
    }
    return {
      visible: !hiddenReason && !ariaHidden,
      ariaHidden,
      minOpacity: Number(minOpacity.toFixed(2)),
      hiddenReason,
    };
  }

  /**
   * Finds ALL visible large photo surfaces (<img> in viewer mode and <canvas> in Edit mode)
   * and returns the best ACTIVE centered slide (filtering out preloaded hidden carousel slides).
   */
  function inspectMediaTargets() {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    // If Google Photos Info sidebar is open on the right (~360px), the photo stage center shifts left
    const hasOpenInfoPanel = Boolean(
      document.querySelector('button[aria-label*="Tutup info" i], button[aria-label*="Close info" i]')
    );
    const stageCenterX = (hasOpenInfoPanel ? vw - 360 : vw) / 2;
    const stageCenterY = vh / 2;

    const imgCandidates = [];
    const canvasCandidates = [];

    for (const img of Array.from(document.querySelectorAll('img'))) {
      const rect = img.getBoundingClientRect();
      if (rect.width < 120 || rect.height < 120) continue;
      if (rect.right <= 8 || rect.left >= vw - 8 || rect.bottom <= 8 || rect.top >= vh - 8) continue;

      const vis = getVisibilityInfo(img);
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const centerDist = Math.round(Math.hypot(cx - stageCenterX, cy - stageCenterY));

      // Probe the DOM stack at the image center to see if this slide is actually on top
      let inTopStack = false;
      try {
        const stack = document.elementsFromPoint(
          Math.max(1, Math.min(vw - 2, cx)),
          Math.max(1, Math.min(vh - 2, cy))
        );
        inTopStack = stack.slice(0, 8).some((node) => node === img || node.contains(img));
      } catch {}

      let srcHost = '';
      try { srcHost = new URL(img.currentSrc || img.src || '').host; } catch {}

      const area = rect.width * rect.height;
      // Score strongly prefers visible, non-aria-hidden, topmost, centered active lightbox photo
      let score = area;
      if (!vis.visible) score -= 10_000_000;
      if (vis.ariaHidden) score -= 5_000_000;
      if (!img.complete || img.naturalWidth < 120) score -= 2_000_000;
      if (inTopStack) score += 2_000_000;
      score -= centerDist * 3500;

      imgCandidates.push({
        el: img,
        kind: 'img',
        score: Math.round(score),
        visible: vis.visible,
        ariaHidden: vis.ariaHidden,
        minOpacity: vis.minOpacity,
        hiddenReason: vis.hiddenReason || undefined,
        inTopStack,
        centerDist,
        area: Math.round(area),
        complete: img.complete,
        naturalWidth: img.naturalWidth,
        naturalHeight: img.naturalHeight,
        rect: roundRect(rect),
        srcHost,
        ariaLabel: img.getAttribute('aria-label') || undefined,
      });
    }

    for (const cv of Array.from(document.querySelectorAll('canvas'))) {
      const rect = cv.getBoundingClientRect();
      if (rect.width < 140 || rect.height < 140) continue;
      if (rect.right <= 8 || rect.left >= vw - 8 || rect.bottom <= 8 || rect.top >= vh - 8) continue;
      const vis = getVisibilityInfo(cv);
      if (!vis.visible) continue;
      canvasCandidates.push({
        el: cv,
        kind: 'canvas',
        area: Math.round(rect.width * rect.height),
        canvasSize: { w: cv.width, h: cv.height },
        rect: roundRect(rect),
        ariaLabel: cv.getAttribute('aria-label') || undefined,
        jsname: cv.getAttribute('jsname') || undefined,
      });
    }

    imgCandidates.sort((a, b) => b.score - a.score);
    canvasCandidates.sort((a, b) => b.area - a.area);

    const bestCanvas = canvasCandidates[0] || null;
    const bestImg = imgCandidates.find((c) => c.visible && c.complete && c.naturalWidth >= 140) || imgCandidates[0] || null;
    // In Google Photos Edit mode, a full-stage <canvas> is visible over/instead of <img>
    const best = bestCanvas || bestImg;

    return {
      best,
      isInEditCanvas: Boolean(bestCanvas),
      stageCenterX: Math.round(stageCenterX),
      imgSummary: imgCandidates.slice(0, 6).map(({ el, ...rest }) => rest),
      canvasSummary: canvasCandidates.slice(0, 6).map(({ el, ...rest }) => rest),
    };
  }

  /**
   * Collects a safe, structured DOM snapshot of Google Photos buttons, inputs, media elements,
   * and any crop handles/sliders so real-world selector changes are immediately visible in debug logs.
   */
  function collectDomDiagnosticSnapshot(label) {
    const media = inspectMediaTargets();
    const isSensitiveAccountButton = (ariaLabel, text) => {
      const combined = (ariaLabel || '') + ' ' + (text || '');
      return /akun google|google account|[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}/i.test(combined);
    };
    const visibleButtons = Array.from(document.querySelectorAll('button, [role="button"], [role="tab"]'))
      .map((el) => {
        const r = el.getBoundingClientRect();
        if (r.width < 8 || r.height < 8) return null;
        if (r.right < 0 || r.left > window.innerWidth || r.bottom < 0 || r.top > window.innerHeight) return null;
        const ariaLabel = el.getAttribute('aria-label') || undefined;
        const text = (el.textContent || '').trim().slice(0, 40) || undefined;
        if (isSensitiveAccountButton(ariaLabel, text)) return null;
        return {
          tag: el.tagName,
          role: el.getAttribute('role') || undefined,
          ariaLabel,
          dataTooltip: el.getAttribute('data-tooltip') || undefined,
          text,
          ariaPressed: el.getAttribute('aria-pressed') || undefined,
          ariaSelected: el.getAttribute('aria-selected') || undefined,
          rect: roundRect(r),
        };
      })
      .filter(Boolean)
      .slice(0, 45);

    const textInputs = Array.from(document.querySelectorAll('textarea, input[type="text"], [contenteditable="true"], [role="textbox"]'))
      .map((el) => {
        const r = el.getBoundingClientRect();
        return {
          tag: el.tagName,
          ariaLabel: el.getAttribute('aria-label') || undefined,
          placeholder: el.getAttribute('placeholder') || undefined,
          visible: r.width > 0 && r.height > 0,
          rect: roundRect(r),
        };
      })
      .slice(0, 12);

    const cropHandleCandidates = findCropHandleElements().map((h) => ({
      reason: h.reason,
      ...describeEl(h.el),
    }));

    return {
      label,
      version: ${JSON.stringify(EXTENSION_VERSION)},
      pathname: window.location.pathname,
      isSinglePhotoPage: isSinglePhotoPage(),
      viewport: { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio },
      isInEditCanvas: media.isInEditCanvas,
      images: media.imgSummary,
      canvases: media.canvasSummary,
      textInputs,
      cropHandleCandidates: cropHandleCandidates.slice(0, 20),
      visibleButtonsCount: visibleButtons.length,
      visibleButtons,
    };
  }

  /**
   * Searches the DOM for real Google Photos crop handles (resize cursors, aria-labels, sliders, SVG overlay corners).
   */
  function findCropHandleElements() {
    const found = [];
    const seen = new Set();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    const add = (el, reason) => {
      if (!el || seen.has(el)) return;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return;
      if (r.right < 0 || r.left > vw || r.bottom < 0 || r.top > vh) return;
      seen.add(el);
      found.push({ el, reason, rect: r });
    };

    // 1. Explicit aria-label / role selectors
    const explicit = document.querySelectorAll(
      '[role="slider"], [aria-label*="crop" i], [aria-label*="pangkas" i], [aria-label*="potong" i], [aria-label*="corner" i], [aria-label*="sudut" i], [aria-label*="edge" i], [aria-label*="tepi" i]'
    );
    for (const el of explicit) {
      add(el, 'aria/role');
    }

    // 2. Any visible element over the stage using CSS resize cursors
    const stageNodes = document.querySelectorAll('div, span, button, svg, rect, circle, g');
    for (const el of stageNodes) {
      if (seen.has(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4 || r.width > 120 || r.height > 120) continue;
      const cs = window.getComputedStyle(el);
      if (cs && /(nwse|nesw|ew|ns|nw|ne|sw|se|col|row)-resize|grab/i.test(cs.cursor)) {
        add(el, 'cursor:' + cs.cursor);
      }
    }

    return found;
  }

  function waitForElement(finderFn, timeoutMs = 4500, intervalMs = 120) {
    return new Promise((resolve) => {
      const start = Date.now();
      const check = () => {
        const el = finderFn();
        if (el) return resolve(el);
        if (Date.now() - start >= timeoutMs) return resolve(null);
        setTimeout(check, intervalMs);
      };
      check();
    });
  }

  function findButtonByLabels(patterns) {
    const candidates = Array.from(document.querySelectorAll('button, [role="button"], [role="tab"]'));
    return candidates.find((el) => {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return false;
      const label = [
        el.getAttribute('aria-label') || '',
        el.getAttribute('data-tooltip') || '',
        el.textContent || '',
      ].join(' ').trim();
      return patterns.some((re) => re.test(label));
    }) || null;
  }

  async function captureRectCanvas(rect) {
    // Temporarily hide PhotoClipper floating UI & toast so they never contaminate the screenshot or visual diff
    const badgeHost = document.getElementById('photoclipper-floating-host');
    const toastHost = document.getElementById('pcgp-toast-root');
    const prevBadgeVis = badgeHost ? badgeHost.style.visibility : '';
    const prevToastVis = toastHost ? toastHost.style.visibility : '';
    if (badgeHost) badgeHost.style.visibility = 'hidden';
    if (toastHost) toastHost.style.visibility = 'hidden';

    let resp;
    try {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      resp = await chrome.runtime.sendMessage({ type: 'CAPTURE_VISIBLE_PHOTO' });
    } finally {
      if (badgeHost) badgeHost.style.visibility = prevBadgeVis;
      if (toastHost) toastHost.style.visibility = prevToastVis;
    }

    if (!resp || !resp.ok || !resp.dataUrl) {
      const errMsg = (resp && resp.error) || 'Capture tab tidak mengembalikan gambar.';
      const isPermErr = /all_urls|activeTab|permission/i.test(errMsg);
      throw {
        code: 'ERR_NO_PHOTO_ELEMENT',
        title: isPermErr ? 'Izin Tangkap Layar Ekstensi Belum Aktif' : 'Gagal Mengambil Gambar Viewport',
        detail: errMsg,
        recovery: isPermErr
          ? 'Buka chrome://extensions → PhotoClipper → aktifkan izin akses situs (atau muat ulang ekstensi v' + ${JSON.stringify(EXTENSION_VERSION)} + '), lalu coba lagi.'
          : 'Pastikan jendela Chrome/Brave aktif dan foto tampil penuh di layar.',
      };
    }

    return new Promise((resolve, reject) => {
      const screenshot = new Image();
      screenshot.onload = () => {
        const dpr = screenshot.width / Math.max(1, window.innerWidth);
        const sx = Math.max(0, Math.round(rect.left * dpr));
        const sy = Math.max(0, Math.round(rect.top * dpr));
        const sw = Math.min(screenshot.width - sx, Math.round(rect.width * dpr));
        const sh = Math.min(screenshot.height - sy, Math.round(rect.height * dpr));

        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, sw);
        canvas.height = Math.max(1, sh);
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(screenshot, sx, sy, sw, sh, 0, 0, sw, sh);
        resolve({ canvas, dpr, sourceRect: { sx, sy, sw, sh } });
      };
      screenshot.onerror = () => reject({
        code: 'ERR_NO_PHOTO_ELEMENT',
        title: 'Gagal Memproses Tangkap Layar',
        detail: 'Data PNG dari tab aktif tidak dapat didekode.',
        recovery: 'Muat ulang Google Photos dan jalankan kembali.',
      });
      screenshot.src = resp.dataUrl;
    });
  }

  /**
   * Extracts a clean sub-canvas if the captured element is a dark pillarboxed editor canvas.
   */
  function stripEditorPillarboxIfPresent(capturedCanvas) {
    const ctx = capturedCanvas.getContext('2d', { willReadFrequently: true });
    const imgData = ctx.getImageData(0, 0, capturedCanvas.width, capturedCanvas.height);
    const frame = window.PhotoClipperEngine.detectRenderedFrameInViewportRGBA(
      imgData.data,
      capturedCanvas.width,
      capturedCanvas.height
    );

    if (!frame.found) {
      return {
        photoCanvas: capturedCanvas,
        stripped: false,
        frameInfo: frame,
      };
    }

    const sub = document.createElement('canvas');
    sub.width = frame.rect.width;
    sub.height = frame.rect.height;
    const subCtx = sub.getContext('2d', { willReadFrequently: true });
    subCtx.drawImage(
      capturedCanvas,
      frame.rect.x,
      frame.rect.y,
      frame.rect.width,
      frame.rect.height,
      0,
      0,
      frame.rect.width,
      frame.rect.height
    );
    return {
      photoCanvas: sub,
      stripped: true,
      frameInfo: frame,
    };
  }

  function isElementVisibleInViewport(el) {
    if (!el || typeof el.getBoundingClientRect !== 'function') return false;
    const r = el.getBoundingClientRect();
    if (r.width < 6 || r.height < 6) return false;
    if (r.right <= 0 || r.left >= window.innerWidth || r.bottom <= 0 || r.top >= window.innerHeight) return false;
    const cs = window.getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity || '1') > 0.1;
  }

  function findVisibleInfoPanelContainer() {
    const descTa = Array.from(
      document.querySelectorAll(
        'textarea[aria-label*="deskripsi" i], textarea[aria-label*="description" i], textarea[placeholder*="deskripsi" i], textarea[placeholder*="description" i]'
      )
    ).find((el) => isElementVisibleInViewport(el));

    if (descTa) {
      let node = descTa.parentElement;
      for (let depth = 0; depth < 8 && node && node !== document.body; depth++) {
        const r = node.getBoundingClientRect();
        if (r.width >= 240 && r.width <= 540 && r.height >= 260 && r.left >= window.innerWidth * 0.4) {
          return node;
        }
        node = node.parentElement;
      }
      if (descTa.parentElement && descTa.parentElement.parentElement) {
        return descTa.parentElement.parentElement;
      }
    }

    const closeInfoBtn = findButtonByLabels([/tutup info/i, /close info/i]);
    if (closeInfoBtn && isElementVisibleInViewport(closeInfoBtn)) {
      let node = closeInfoBtn.parentElement;
      for (let depth = 0; depth < 8 && node && node !== document.body; depth++) {
        const r = node.getBoundingClientRect();
        if (r.width >= 240 && r.width <= 540 && r.height >= 260 && r.left >= window.innerWidth * 0.4) {
          return node;
        }
        node = node.parentElement;
      }
    }

    return null;
  }

  function extractFileNameHintFromInfoPanelDom() {
    const engine = window.PhotoClipperEngine;
    if (!engine || !engine.extractFileNameHintFromInfoText || !engine.parsePlatformHintFromFileName) {
      return null;
    }

    // 1. Highest-precision: visible aria-label containing Filename / Nama file (never broken by CSS line wrap)
    const ariaNodes = Array.from(
      document.querySelectorAll(
        '[aria-label*="Nama file" i], [aria-label*="Filename" i], [aria-label*="File name" i], [aria-label*=".jpg" i], [aria-label*=".jpeg" i], [aria-label*=".png" i], [aria-label*=".webp" i]'
      )
    );
    for (let i = 0; i < ariaNodes.length; i++) {
      const el = ariaNodes[i];
      if (!isElementVisibleInViewport(el)) continue;
      const aria = el.getAttribute('aria-label') || '';
      const hint = engine.extractFileNameHintFromInfoText(aria, 'info_panel_aria');
      if (hint) return hint;
    }

    // 2. Visible Info panel DOM: inspect leaf textContent first (ignores CSS mid-word wraps like "Instag\\nram.jpg")
    const infoPanel = findVisibleInfoPanelContainer();
    if (infoPanel) {
      const textNodes = Array.from(infoPanel.querySelectorAll('span, div, p, dd, a'));
      for (let i = 0; i < textNodes.length; i++) {
        const el = textNodes[i];
        if (!isElementVisibleInViewport(el)) continue;
        if (el.children.length > 2) continue;
        const txt = (el.textContent || '').trim();
        if (txt.length < 6 || txt.length > 160) continue;
        if (!/\\.(png|jpe?g|webp|heic|heif|avif|gif)\\b/i.test(txt)) continue;
        const hint = engine.parsePlatformHintFromFileName(txt, 'info_panel_text') ||
          engine.extractFileNameHintFromInfoText(txt, 'info_panel_text');
        if (hint) return hint;
      }

      // 3. Stitched Info panel innerText fallback (handles multi-line wrapped filenames cleanly)
      const panelText = infoPanel.innerText || '';
      const stitched = engine.extractFileNameHintFromInfoText(panelText, 'info_panel_text');
      if (stitched) return stitched;
    }

    return null;
  }

  async function readFileNameHintWithAutoInfoPanel(inEditPath, needsDesc, runId) {
    const immediate = extractFileNameHintFromInfoPanelDom();
    if (immediate) {
      return { hint: immediate, openedInfoPanelForHint: false };
    }

    if (inEditPath) {
      return { hint: null, openedInfoPanelForHint: false };
    }

    // Open Google Photos Info panel automatically (after photoCanvas was already captured at full width)
    // so we can read the real filename clue (e.g. Screenshot_20261126_140058_Instagram.jpg) before OCR/Vision!
    const wasAlreadyOpen = Boolean(findVisibleInfoPanelContainer());
    if (!wasAlreadyOpen) {
      const infoBtn = findButtonByLabels([/^info$/i, /buka info/i, /open info/i, /lihat info/i]);
      if (infoBtn) {
        clickElementReliably(infoBtn);
      } else {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'i', code: 'KeyI', bubbles: true }));
      }
    }

    let hint = null;
    const deadline = Date.now() + 1250;
    while (Date.now() < deadline) {
      await sleep(90);
      hint = extractFileNameHintFromInfoPanelDom();
      if (hint) break;
    }

    if (hint) {
      await window.PhotoClipperLogger.appendLog({
        runId,
        level: 'STEP',
        stage: 'INFO_PANEL',
        message:
          'Clue nama file dari panel Info: "' +
          hint.fileName +
          '" → ' +
          (hint.appLabel || hint.platformHint || 'umum') +
          (hint.isScreenshot ? ' (Screenshot)' : hint.isCameraPhoto ? ' (Foto Kamera)' : ''),
        details: { hint, openedInfoPanelForHint: !wasAlreadyOpen },
      });
    }

    // In crop_only mode, close Info panel cleanly if we were the ones who opened it to peek at the filename
    if (!wasAlreadyOpen && !needsDesc) {
      const closeBtn = findButtonByLabels([/tutup info/i, /close info/i]) ||
        findButtonByLabels([/^info$/i, /buka info/i, /open info/i, /lihat info/i]);
      if (closeBtn && isElementVisibleInViewport(closeBtn)) {
        clickElementReliably(closeBtn);
        await sleep(90);
      }
    }

    return { hint, openedInfoPanelForHint: !wasAlreadyOpen };
  }

  function clickElementReliably(el) {
    if (!el) return false;
    try {
      const r = el.getBoundingClientRect();
      const cx = Math.max(1, Math.min(window.innerWidth - 2, r.left + r.width / 2));
      const cy = Math.max(1, Math.min(window.innerHeight - 2, r.top + r.height / 2));
      const coords = {
        clientX: cx,
        clientY: cy,
        pageX: cx + window.scrollX,
        pageY: cy + window.scrollY,
        screenX: window.screenX + cx,
        screenY: window.screenY + cy,
      };
      const ptrCommon = {
        bubbles: true,
        cancelable: true,
        composed: true,
        view: window,
        pointerId: 1,
        pointerType: 'mouse',
        isPrimary: true,
        button: 0,
        ...coords,
      };
      el.dispatchEvent(new PointerEvent('pointerover', { ...ptrCommon, buttons: 0, pressure: 0 }));
      el.dispatchEvent(new PointerEvent('pointerdown', { ...ptrCommon, buttons: 1, pressure: 0.5 }));
      el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, composed: true, view: window, button: 0, buttons: 1, ...coords }));
      el.dispatchEvent(new PointerEvent('pointerup', { ...ptrCommon, buttons: 0, pressure: 0 }));
      el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, composed: true, view: window, button: 0, buttons: 0, ...coords }));
      if (typeof el.click === 'function') {
        el.click();
      } else {
        el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, view: window, button: 0, buttons: 0, ...coords }));
      }
      return true;
    } catch {
      try { el.click(); return true; } catch { return false; }
    }
  }

  /**
   * Downscales screenshot canvas to max 720px longest side (JPEG 0.78) so upload & Gemini Vision
   * latency stay fast (~2-4s) while keeping account usernames & UI borders crystal clear.
   */
  function prepareImageForVisionApi(photoCanvas, maxSide = 720, quality = 0.78) {
    const ow = photoCanvas.width;
    const oh = photoCanvas.height;
    const longest = Math.max(ow, oh);
    let targetCanvas = photoCanvas;
    if (longest > maxSide) {
      const scale = maxSide / longest;
      const nw = Math.max(40, Math.round(ow * scale));
      const nh = Math.max(40, Math.round(oh * scale));
      const resized = document.createElement('canvas');
      resized.width = nw;
      resized.height = nh;
      const rCtx = resized.getContext('2d');
      rCtx.imageSmoothingEnabled = true;
      rCtx.imageSmoothingQuality = 'high';
      rCtx.drawImage(photoCanvas, 0, 0, ow, oh, 0, 0, nw, nh);
      targetCanvas = resized;
    }
    const dataUrl = targetCanvas.toDataURL('image/jpeg', quality);
    const base64 = dataUrl.split(',')[1] || '';
    const payloadKB = Math.round(((base64.length * 3) / 4) / 1024 * 10) / 10;
    return {
      base64,
      originalSize: { w: ow, h: oh },
      visionSize: { w: targetCanvas.width, h: targetCanvas.height },
      payloadKB,
    };
  }

  async function fillGooglePhotosDescription(descriptionText, runId) {
    // Google Photos keeps multiple hidden 0x0 description textareas for cached carousel slides;
    // strictly select the currently visible textarea on screen.
    const findTextarea = () => {
      const all = Array.from(
        document.querySelectorAll(
          'textarea[aria-label*="deskripsi" i], textarea[aria-label*="description" i], textarea[placeholder*="deskripsi" i], textarea[placeholder*="description" i]'
        )
      );
      return all.find((el) => {
        const r = el.getBoundingClientRect();
        if (r.width < 20 || r.height < 12) return false;
        const cs = window.getComputedStyle(el);
        return cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity || '1') > 0.1;
      }) || null;
    };

    let textarea = findTextarea();
    if (!textarea) {
      const infoBtn = findButtonByLabels([/^info$/i, /buka info/i, /open info/i, /lihat info/i]);
      await window.PhotoClipperLogger.appendLog({
        runId,
        level: 'STEP',
        stage: 'INFO_PANEL',
        message: infoBtn ? 'Mengklik tombol Info Google Photos...' : 'Tombol Info tidak ketemu, mengirim pintasan "i"...',
        details: { infoBtn: describeEl(infoBtn) },
      });
      if (infoBtn) {
        clickElementReliably(infoBtn);
      } else {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'i', code: 'KeyI', bubbles: true }));
      }
      textarea = await waitForElement(findTextarea, 3800);
      if (!textarea) {
        // Second attempt via keyboard 'i' on body
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'i', code: 'KeyI', bubbles: true }));
        textarea = await waitForElement(findTextarea, 2000);
      }
    }

    if (!textarea) {
      const snap = collectDomDiagnosticSnapshot('after_info_panel_timeout');
      await window.PhotoClipperLogger.appendLog({
        runId,
        level: 'ERROR',
        stage: 'INFO_PANEL',
        errorCode: 'ERR_DESCRIPTION_INPUT_MISSING',
        message: 'Kolom textarea deskripsi tidak muncul setelah membuka panel Info.',
        details: { pathname: window.location.pathname, textInputs: snap.textInputs, visibleButtons: snap.visibleButtons.slice(0, 15) },
      });
      throw {
        code: 'ERR_DESCRIPTION_INPUT_MISSING',
        title: 'Kolom "Tambahkan deskripsi" Tidak Ditemukan',
        detail: 'Panel Info terbuka namun kolom textarea deskripsi tidak muncul.',
        recovery: 'Pastikan foto tidak sedang di mode Edit, milik akun Anda (bukan hanya-baca), lalu tekan "i" secara manual.',
      };
    }

    textarea.focus();
    const nativeSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    nativeSetter.call(textarea, descriptionText);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    textarea.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep(220);
    textarea.blur();

    await window.PhotoClipperLogger.appendLog({
      runId,
      level: 'SUCCESS',
      stage: 'DESCRIPTION',
      message: 'Deskripsi berhasil ditulis ke kolom Tambahkan deskripsi: "' + descriptionText + '"',
      details: { textarea: describeEl(textarea), writtenValue: textarea.value },
    });
  }

  function probePointStack(x, y) {
    try {
      const cx = Math.max(1, Math.min(window.innerWidth - 2, x));
      const cy = Math.max(1, Math.min(window.innerHeight - 2, y));
      return document.elementsFromPoint(cx, cy).slice(0, 6).map((el) => describeEl(el));
    } catch {
      return [];
    }
  }

  function inspectGrabHandles() {
    const findOne = (jsname, ariaPatterns) => {
      const byJs = document.querySelector('[jsname="' + jsname + '"]');
      if (byJs) return byJs;
      const sliders = Array.from(document.querySelectorAll('[role="slider"], .q6t6Se'));
      return sliders.find((el) => {
        const lbl = (el.getAttribute('aria-label') || '').trim();
        return ariaPatterns.some((re) => re.test(lbl));
      }) || null;
    };

    const tl = findOne('GSHKke', [/kiri atas/i, /top[- ]?left/i]);
    const tr = findOne('yr37Fe', [/kanan atas/i, /top[- ]?right/i]);
    const bl = findOne('cYB6Fd', [/kiri bawah/i, /bottom[- ]?left/i]);
    const br = findOne('ZESFgd', [/kanan bawah/i, /bottom[- ]?right/i]);

    const detail = (el) => {
      if (!el) return null;
      const cs = window.getComputedStyle(el);
      const r = el.getBoundingClientRect();
      const pr = el.parentElement ? el.parentElement.getBoundingClientRect() : null;
      return {
        ...describeEl(el),
        ariaValueNow: el.getAttribute('aria-valuenow'),
        ariaValueMin: el.getAttribute('aria-valuemin'),
        ariaValueMax: el.getAttribute('aria-valuemax'),
        tabIndex: el.tabIndex,
        transform: cs ? cs.transform : undefined,
        position: cs ? cs.position : undefined,
        offsetLeft: el.offsetLeft,
        offsetTop: el.offsetTop,
        parentRect: pr ? roundRect(pr) : undefined,
        center: { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) },
      };
    };

    return {
      elements: { tl, tr, bl, br },
      info: {
        tl: detail(tl),
        tr: detail(tr),
        bl: detail(bl),
        br: detail(br),
      },
    };
  }

  async function simulatePointerDrag(startX, startY, endX, endY, explicitTarget, steps = 18) {
    const clampedStartX = Math.max(1, Math.min(window.innerWidth - 2, startX));
    const clampedStartY = Math.max(1, Math.min(window.innerHeight - 2, startY));
    const clampedEndX = Math.max(1, Math.min(window.innerWidth - 2, endX));
    const clampedEndY = Math.max(1, Math.min(window.innerHeight - 2, endY));

    const stack = probePointStack(clampedStartX, clampedStartY);
    const hitEl = explicitTarget || document.elementFromPoint(clampedStartX, clampedStartY) || document.body;
    const hitInfo = describeEl(hitEl);

    const makeCoords = (x, y) => ({
      clientX: x,
      clientY: y,
      pageX: x + window.scrollX,
      pageY: y + window.scrollY,
      screenX: window.screenX + x,
      screenY: window.screenY + y,
    });

    const common = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true,
      width: 1,
      height: 1,
      button: 0,
      pressure: 0.5,
    };

    const startCoords = makeCoords(clampedStartX, clampedStartY);
    hitEl.dispatchEvent(new PointerEvent('pointerover', { ...common, ...startCoords, buttons: 0, pressure: 0 }));
    hitEl.dispatchEvent(new PointerEvent('pointerenter', { ...common, bubbles: false, ...startCoords, buttons: 0, pressure: 0 }));
    hitEl.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true, view: window, ...startCoords }));
    hitEl.dispatchEvent(new PointerEvent('pointermove', { ...common, ...startCoords, buttons: 0, pressure: 0 }));
    await sleep(40);

    hitEl.dispatchEvent(new PointerEvent('pointerdown', { ...common, ...startCoords, buttons: 1 }));
    hitEl.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, composed: true, view: window, ...startCoords, button: 0, buttons: 1 }));
    await sleep(30);

    let prevX = clampedStartX;
    let prevY = clampedStartY;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const cx = clampedStartX + (clampedEndX - clampedStartX) * t;
      const cy = clampedStartY + (clampedEndY - clampedStartY) * t;
      const coords = makeCoords(cx, cy);
      const moveExtras = {
        movementX: Math.round(cx - prevX),
        movementY: Math.round(cy - prevY),
      };
      prevX = cx;
      prevY = cy;
      hitEl.dispatchEvent(new PointerEvent('pointermove', { ...common, ...coords, ...moveExtras, buttons: 1 }));
      document.dispatchEvent(new PointerEvent('pointermove', { ...common, ...coords, ...moveExtras, buttons: 1 }));
      window.dispatchEvent(new PointerEvent('pointermove', { ...common, ...coords, ...moveExtras, buttons: 1 }));
      hitEl.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, composed: true, view: window, ...coords, ...moveExtras, button: 0, buttons: 1 }));
      document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, composed: true, view: window, ...coords, ...moveExtras, button: 0, buttons: 1 }));
      await sleep(24);
    }

    const endCoords = makeCoords(clampedEndX, clampedEndY);
    hitEl.dispatchEvent(new PointerEvent('pointerup', { ...common, ...endCoords, buttons: 0, pressure: 0 }));
    document.dispatchEvent(new PointerEvent('pointerup', { ...common, ...endCoords, buttons: 0, pressure: 0 }));
    window.dispatchEvent(new PointerEvent('pointerup', { ...common, ...endCoords, buttons: 0, pressure: 0 }));
    hitEl.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, composed: true, view: window, ...endCoords, button: 0, buttons: 0 }));
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, composed: true, view: window, ...endCoords, button: 0, buttons: 0 }));

    return {
      targetElement: hitInfo,
      pointStack: stack,
      from: { x: Math.round(clampedStartX), y: Math.round(clampedStartY) },
      to: { x: Math.round(clampedEndX), y: Math.round(clampedEndY) },
    };
  }

  function computeCanvasSampleDiff(canvasA, canvasB, maxRowRatio = 1) {
    if (!canvasA || !canvasB || canvasA.width !== canvasB.width || canvasA.height !== canvasB.height) {
      return -1;
    }
    const maxY = Math.max(1, Math.floor(canvasA.height * Math.min(1, Math.max(0.1, maxRowRatio))));
    const ctxA = canvasA.getContext('2d', { willReadFrequently: true });
    const ctxB = canvasB.getContext('2d', { willReadFrequently: true });
    const a = ctxA.getImageData(0, 0, canvasA.width, maxY).data;
    const b = ctxB.getImageData(0, 0, canvasB.width, maxY).data;
    let changed = 0;
    let sampled = 0;
    const step = Math.max(4, Math.floor((canvasA.width * maxY) / 5000)) * 4;
    for (let i = 0; i < a.length; i += step) {
      const diff = Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
      if (diff > 20) changed++;
      sampled++;
    }
    return Number((changed / Math.max(1, sampled)).toFixed(4));
  }

  function getRotationSliderRect() {
    // Only match the actual bottom rotation dial (.SyBlvb / aria-label rotasi), NEVER full-stage wrappers like .wWyyKd
    const candidates = Array.from(
      document.querySelectorAll('[aria-label*="rotasi" i], [aria-label*="rotation" i], .SyBlvb')
    );
    for (const el of candidates) {
      const r = el.getBoundingClientRect();
      if (r.width >= 40 && r.height >= 12 && r.height < window.innerHeight * 0.35 && r.top > window.innerHeight * 0.45) {
        return r;
      }
    }
    return null;
  }

  function getCropFrameRect() {
    const el = document.querySelector(
      '[jsname="YGQqMe"], [aria-label*="bingkai pangkas" i], [aria-label*="crop frame" i]'
    );
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width < 40 || r.height < 40) return null;
    return r;
  }

  function getHandleFrameGeometry(handles) {
    const tl = handles && handles.info && handles.info.tl;
    const tr = handles && handles.info && handles.info.tr;
    const bl = handles && handles.info && handles.info.bl;
    const br = handles && handles.info && handles.info.br;
    if (!tl || !br) {
      return { valid: false, left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, aspect: 0 };
    }
    const left = tl.center.x;
    const top = tl.center.y;
    const right = br.center.x;
    const bottom = br.center.y;
    const width = right - left;
    const height = bottom - top;
    const valid = width >= 80 && height >= 80 && left >= 0 && top >= 0;
    return {
      valid,
      left,
      top,
      right,
      bottom,
      width,
      height,
      aspect: valid ? Number((width / Math.max(1, height)).toFixed(4)) : 0,
      hasAllFour: Boolean(tl && tr && bl && br),
    };
  }

  function handlesDeltaPx(gA, gB) {
    if (!gA || !gB || !gA.valid || !gB.valid) return 9999;
    return Math.max(
      Math.abs(gA.left - gB.left),
      Math.abs(gA.top - gB.top),
      Math.abs(gA.right - gB.right),
      Math.abs(gA.bottom - gB.bottom)
    );
  }

  function findSiblingEditorTab() {
    const preferredIds = ['editor-tab-id--1', 'editor-tab-id--3', 'editor-tab-id--4'];
    for (const id of preferredIds) {
      const el = document.getElementById(id);
      if (el) {
        const r = el.getBoundingClientRect();
        if (r.width > 8 && r.height > 8) return el;
      }
    }
    const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
    return tabs.find((el) => {
      if (el.id === 'editor-tab-id--2') return false;
      const r = el.getBoundingClientRect();
      return r.width > 8 && r.height > 8 && el.getAttribute('aria-selected') !== 'true';
    }) || null;
  }

  /**
   * Waits until Google Photos crop grab handles (GSHKke..ZESFgd) have finished animating/layout:
   * - All corners spread >= 80x80
   * - Positioned cleanly above the rotation slider (when slider is rendered)
   * - Stable within <= 1.5px across 2 consecutive ticks
   * - Automatically recovers if Google Photos freezes handles at (150,65) 0x1px by toggling a sibling tab & returning to Pangkas!
   */
  async function waitForSettledGrabHandles(maxWaitMs = 8000, intervalMs = 150, runId = null) {
    const startedAt = Date.now();
    let prevGeom = null;
    let stableTicks = 0;
    let pollCount = 0;
    let collapsedSince = null;
    let recoveryCount = 0;
    const samples = [];

    while (Date.now() - startedAt < maxWaitMs) {
      pollCount++;
      const handles = inspectGrabHandles();
      const geom = getHandleFrameGeometry(handles);
      const rotRect = getRotationSliderRect();
      const frameRect = getCropFrameRect();
      const rotTop = rotRect ? rotRect.top : null;
      const aboveSlider = !rotTop || !geom.valid || geom.bottom <= rotTop + 10;

      if (pollCount === 1 || pollCount % 6 === 0) {
        samples.push({
          t: Date.now() - startedAt,
          valid: geom.valid,
          aboveSlider,
          w: Math.round(geom.width),
          h: Math.round(geom.height),
          tl: handles.info.tl ? handles.info.tl.center : null,
          br: handles.info.br ? handles.info.br.center : null,
          rotTop: rotTop ? Math.round(rotTop) : null,
          recoveryCount,
        });
      }

      if (geom.valid && aboveSlider) {
        collapsedSince = null;
        const delta = handlesDeltaPx(prevGeom, geom);
        if (delta <= 1.5) {
          stableTicks++;
          if (stableTicks >= 2) {
            return {
              settled: true,
              reason: recoveryCount > 0 ? 'recovered_via_tab_toggle' : 'stable_above_slider',
              elapsedMs: Date.now() - startedAt,
              pollCount,
              recoveryCount,
              samples,
              handles,
              geom,
              frameRect: frameRect ? roundRect(frameRect) : null,
              rotRect: rotRect ? roundRect(rotRect) : null,
            };
          }
        } else {
          stableTicks = 0;
        }
        prevGeom = geom;
      } else {
        stableTicks = 0;
        prevGeom = geom.valid ? geom : null;
        if (!geom.valid) {
          if (collapsedSince === null) collapsedSince = Date.now();
          // Automatic recovery when Google Photos freezes handles at (150,65) 0x1px on first load
          if (recoveryCount < 2 && Date.now() - collapsedSince >= 1750) {
            recoveryCount++;
            collapsedSince = Date.now();
            const siblingTab = findSiblingEditorTab();
            const cropTab = findCropTabButton();
            if (runId && window.PhotoClipperLogger) {
              await window.PhotoClipperLogger.appendLog({
                runId,
                level: 'WARN',
                stage: 'CROP_EDITOR',
                message: 'Bingkai crop belum muncul (' + Math.round(geom.width) + 'x' + Math.round(geom.height) + ') — memulihkan otomatis via toggle tab editor (' + recoveryCount + '/2)...',
                details: { siblingTab: describeEl(siblingTab), cropTab: describeEl(cropTab), elapsedMs: Date.now() - startedAt },
              });
            }
            if (siblingTab) {
              clickElementReliably(siblingTab);
              await sleep(550);
            }
            const freshCropTab = findCropTabButton() || cropTab;
            if (freshCropTab) {
              clickElementReliably(freshCropTab);
              await sleep(550);
            }
            continue;
          }
        }
      }
      await sleep(intervalMs);
    }

    const finalHandles = inspectGrabHandles();
    const finalGeom = getHandleFrameGeometry(finalHandles);
    const finalRot = getRotationSliderRect();
    const finalFrame = getCropFrameRect();
    return {
      settled: finalGeom.valid,
      reason: finalGeom.valid ? 'timeout_but_valid' : 'timeout_handles_uninitialized',
      elapsedMs: Date.now() - startedAt,
      pollCount,
      recoveryCount,
      samples,
      handles: finalHandles,
      geom: finalGeom,
      frameRect: finalFrame ? roundRect(finalFrame) : null,
      rotRect: finalRot ? roundRect(finalRot) : null,
    };
  }

  /**
   * After a pointerup on a Google Photos crop handle, Google Photos auto-zooms/widens the frame.
   * This helper waits for the zoom animation to finish completely and returns the fresh settled geometry.
   */
  async function waitForHandlesStable(maxWaitMs = 2200, intervalMs = 125) {
    const startedAt = Date.now();
    await sleep(300); // Allow Google Photos auto-zoom/reflow animation to start
    let prevGeom = getHandleFrameGeometry(inspectGrabHandles());
    let stableTicks = 0;
    while (Date.now() - startedAt < maxWaitMs) {
      await sleep(intervalMs);
      const handles = inspectGrabHandles();
      const geom = getHandleFrameGeometry(handles);
      if (geom.valid && handlesDeltaPx(prevGeom, geom) <= 1.2) {
        stableTicks++;
        if (stableTicks >= 2) {
          return {
            settled: true,
            elapsedMs: Date.now() - startedAt,
            handles,
            geom,
            frameRect: getCropFrameRect() ? roundRect(getCropFrameRect()) : null,
          };
        }
      } else {
        stableTicks = 0;
      }
      prevGeom = geom;
    }
    const handles = inspectGrabHandles();
    return {
      settled: false,
      elapsedMs: Date.now() - startedAt,
      handles,
      geom: getHandleFrameGeometry(handles),
      frameRect: getCropFrameRect() ? roundRect(getCropFrameRect()) : null,
    };
  }

  /**
   * Computes a guaranteed exposed hit point on a 40x40 Google Photos crop handle (GSHKke/ZESFgd/yr37Fe/cYB6Fd)
   * OUTSIDE the inner YGQqMe ("Posisi bingkai pangkas") box and strictly ABOVE the wWyyKd rotation slider.
   */
  function getSafeHandleGrabPoint(corner, handleInfo, rotTop, useCenter = false) {
    if (!handleInfo || !handleInfo.rect) return null;
    const r = handleInfo.rect; // { x, y, w, h }
    let gx = handleInfo.center.x;
    let gy = handleInfo.center.y;
    if (!useCenter) {
      if (corner === 'tl') {
        gx = r.x + Math.min(9, Math.max(4, r.w * 0.22));
        gy = r.y + Math.min(9, Math.max(4, r.h * 0.22));
      } else if (corner === 'tr') {
        gx = r.x + r.w - Math.min(9, Math.max(4, r.w * 0.22));
        gy = r.y + Math.min(9, Math.max(4, r.h * 0.22));
      } else if (corner === 'bl') {
        gx = r.x + Math.min(9, Math.max(4, r.w * 0.22));
        gy = r.y + r.h - Math.min(9, Math.max(4, r.h * 0.22));
      } else if (corner === 'br') {
        gx = r.x + r.w - Math.min(9, Math.max(4, r.w * 0.22));
        gy = r.y + r.h - Math.min(9, Math.max(4, r.h * 0.22));
      }
    }
    // Never start a pointerdown inside the bottom rotation slider overlay (wWyyKd)
    if (typeof rotTop === 'number' && rotTop > 120 && gy >= rotTop - 5) {
      gy = Math.max(r.y + 4, rotTop - 6);
    }
    return { x: Math.round(gx), y: Math.round(gy) };
  }

  function findCropTabButton() {
    const byId = document.getElementById('editor-tab-id--2');
    if (byId) {
      const r = byId.getBoundingClientRect();
      if (r.width > 8 && r.height > 8) return byId;
    }
    return findButtonByLabels([
      /^crop$/i,
      /^pangkas$/i,
      /crop & rotate/i,
      /potong & putar/i,
      /pangkas & putar/i,
      /pangkas/i,
      /crop/i,
    ]);
  }

  async function activateGooglePhotosEditMode(runId) {
    const isAlreadyInEdit = () =>
      /\\/edit(\\/|$)/.test(window.location.pathname) ||
      Boolean(findCropTabButton()) ||
      inspectMediaTargets().isInEditCanvas;

    if (isAlreadyInEdit()) {
      await window.PhotoClipperLogger.appendLog({
        runId,
        level: 'INFO',
        stage: 'CROP_EDITOR',
        message: 'Halaman sudah berada di mode Edit Google Photos; langsung membuka tab Pangkas.',
        details: { pathname: window.location.pathname },
      });
      return { alreadyInEdit: true, attempts: [] };
    }

    const attempts = [];
    const editPatterns = [/^edit$/i, /^sunting$/i, /^ubah$/i, /edit foto/i, /edit photo/i];

    // Attempt 1: Full pointer+mouse+click sequence on the visible Edit button
    const editBtn1 = findButtonByLabels(editPatterns);
    const t1 = Date.now();
    await window.PhotoClipperLogger.appendLog({
      runId,
      level: 'STEP',
      stage: 'CROP_EDITOR',
      message: editBtn1 ? 'Mengklik tombol Edit Google Photos (percobaan 1)...' : 'Tombol Edit tidak ketemu; mencoba pintasan keyboard "e"...',
      details: { editBtn: describeEl(editBtn1), pathnameBefore: window.location.pathname },
    });

    if (editBtn1) {
      clickElementReliably(editBtn1);
    } else {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', code: 'KeyE', keyCode: 69, which: 69, bubbles: true, cancelable: true }));
    }

    let entered = await waitForElement(() => (isAlreadyInEdit() ? document.body : null), 2800, 120);
    attempts.push({
      attempt: 1,
      method: editBtn1 ? 'pointer_click_edit_btn' : 'keyboard_e',
      elapsedMs: Date.now() - t1,
      entered: Boolean(entered),
      pathnameAfter: window.location.pathname,
    });

    // Attempt 2: Retry via keyboard 'e' + second click on Edit button if still in lightbox
    if (!entered) {
      const t2 = Date.now();
      const editBtn2 = findButtonByLabels(editPatterns);
      await window.PhotoClipperLogger.appendLog({
        runId,
        level: 'WARN',
        stage: 'CROP_EDITOR',
        message: 'Mode Edit belum terbuka pada percobaan 1; mengulangi dengan pintasan "e" + klik ulang...',
        details: { pathname: window.location.pathname, editBtnFound: Boolean(editBtn2) },
      });
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', code: 'KeyE', keyCode: 69, which: 69, bubbles: true, cancelable: true }));
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', code: 'KeyE', keyCode: 69, which: 69, bubbles: true, cancelable: true }));
      await sleep(300);
      if (!isAlreadyInEdit() && editBtn2) {
        clickElementReliably(editBtn2);
      }
      entered = await waitForElement(() => (isAlreadyInEdit() ? document.body : null), 3600, 120);
      attempts.push({
        attempt: 2,
        method: 'keyboard_e_plus_reclick',
        elapsedMs: Date.now() - t2,
        entered: Boolean(entered),
        pathnameAfter: window.location.pathname,
      });
    }

    if (!entered) {
      const snap = collectDomDiagnosticSnapshot('edit_mode_failed');
      await window.PhotoClipperLogger.appendLog({
        runId,
        level: 'ERROR',
        stage: 'CROP_EDITOR',
        errorCode: 'ERR_CROP_EDITOR_UNAVAILABLE',
        message: 'Gagal masuk ke mode Edit Google Photos setelah 2 percobaan.',
        details: { attempts, pathname: window.location.pathname, visibleButtons: snap.visibleButtons.slice(0, 20) },
      });
      throw {
        code: 'ERR_CROP_EDITOR_UNAVAILABLE',
        title: 'Mode Edit Google Photos Gagal Dibuka',
        detail: 'Tombol Edit tidak merespons setelah 2 percobaan (halaman tetap di ' + window.location.pathname + ').',
        recovery: 'Klik tombol Edit secara manual di Google Photos (atau tekan tombol "e"), lalu jalankan ulang PhotoClipper.',
      };
    }

    return { alreadyInEdit: false, attempts };
  }

  /**
   * Waits for the Google Photos WebGL editor <canvas> to mount AND finish painting actual photo pixels
   * BEFORE clicking the Pangkas (Crop) tab — prevents the first-visit (150,65) 0x1px frozen handle bug!
   */
  async function waitForEditorCanvasReady(runId, maxWaitMs = 4500) {
    const startedAt = Date.now();
    const canvasEl = await waitForElement(() => {
      const m = inspectMediaTargets();
      if (!m.isInEditCanvas || !m.best || !m.best.el) return null;
      const cv = m.best.el;
      const r = cv.getBoundingClientRect();
      return r.width >= 200 && r.height >= 200 && cv.width >= 200 && cv.height >= 200 ? cv : null;
    }, Math.min(2600, maxWaitMs), 120);

    if (!canvasEl) {
      await sleep(750);
      return { ready: false, reason: 'canvas_not_found_fallback_delay', elapsedMs: Date.now() - startedAt };
    }

    // Give WebGL initial decode/upload a moment before first pixel check
    await sleep(420);
    let checks = 0;
    while (Date.now() - startedAt < maxWaitMs) {
      checks++;
      try {
        const r = canvasEl.getBoundingClientRect();
        if (r.width >= 200 && r.height >= 200) {
          const cap = await captureRectCanvas(r);
          const ctx = cap.canvas.getContext('2d', { willReadFrequently: true });
          const data = ctx.getImageData(0, 0, cap.canvas.width, cap.canvas.height).data;
          const frame = window.PhotoClipperEngine.detectRenderedFrameInViewportRGBA(
            data,
            cap.canvas.width,
            cap.canvas.height
          );
          // Also check central pixel contrast in case photo fills the whole editor canvas
          let nonUniform = 0;
          const midX = Math.floor(cap.canvas.width / 2);
          const stepY = Math.max(4, Math.floor(cap.canvas.height / 40));
          const c0 = (Math.floor(cap.canvas.height * 0.15) * cap.canvas.width + midX) * 4;
          for (let y = Math.floor(cap.canvas.height * 0.2); y < Math.floor(cap.canvas.height * 0.8); y += stepY) {
            const idx = (y * cap.canvas.width + midX) * 4;
            if (Math.abs(data[idx] - data[c0]) + Math.abs(data[idx + 1] - data[c0 + 1]) + Math.abs(data[idx + 2] - data[c0 + 2]) > 24) {
              nonUniform++;
            }
          }
          if (frame.found || nonUniform >= 4) {
            await sleep(520); // Let Google Photos finish initializing editor controller after texture paints
            await window.PhotoClipperLogger.appendLog({
              runId,
              level: 'STEP',
              stage: 'CROP_EDITOR',
              message: 'Kanvas WebGL editor siap (' + (Date.now() - startedAt) + 'ms, cek=' + checks + ', frameFound=' + frame.found + ').',
              details: { elapsedMs: Date.now() - startedAt, checks, frameFound: frame.found, nonUniform },
            });
            return { ready: true, reason: frame.found ? 'photo_frame_painted' : 'canvas_pixels_painted', elapsedMs: Date.now() - startedAt };
          }
        }
      } catch {}
      await sleep(320);
    }

    await sleep(500);
    return { ready: false, reason: 'canvas_paint_timeout', elapsedMs: Date.now() - startedAt };
  }

  async function openCropTabReliably(runId, justEnteredEdit = false) {
    if (justEnteredEdit) {
      await waitForEditorCanvasReady(runId, 6500);
    }

    const cropTabBtn = await waitForElement(findCropTabButton, 5500, 120);
    await window.PhotoClipperLogger.appendLog({
      runId,
      level: 'STEP',
      stage: 'CROP_EDITOR',
      message: cropTabBtn ? 'Mengaktifkan tab Pangkas / Crop...' : 'Tab Pangkas / Crop tidak ditemukan.',
      details: { cropTabBtn: describeEl(cropTabBtn), ariaSelected: cropTabBtn && cropTabBtn.getAttribute('aria-selected'), justEnteredEdit },
    });

    if (!cropTabBtn) {
      const snap = collectDomDiagnosticSnapshot('crop_tab_missing');
      await window.PhotoClipperLogger.appendLog({
        runId,
        level: 'ERROR',
        stage: 'CROP_EDITOR',
        errorCode: 'ERR_CROP_EDITOR_UNAVAILABLE',
        message: 'Dump tombol yang terlihat saat tab Pangkas tidak ditemukan.',
        details: { pathname: window.location.pathname, visibleButtons: snap.visibleButtons },
      });
      throw {
        code: 'ERR_CROP_EDITOR_UNAVAILABLE',
        title: 'Alat Pangkas (Crop) Tidak Ditemukan',
        detail: 'Tab Crop & Rotate tidak muncul dalam 5.5 detik setelah membuka Edit.',
        recovery: 'Klik tombol Edit secara manual lalu buka tab Pangkas (Crop) untuk memverifikasi akses.',
      };
    }

    if (cropTabBtn.getAttribute('aria-selected') !== 'true') {
      clickElementReliably(cropTabBtn);
      const selected = await waitForElement(
        () => {
          const btn = findCropTabButton();
          return btn && btn.getAttribute('aria-selected') === 'true' ? btn : null;
        },
        2200,
        120
      );
      if (!selected) {
        clickElementReliably(cropTabBtn);
        await sleep(380);
      }
      // Give crop overlay controller time to mount bounding box
      await sleep(360);
    }
    return cropTabBtn;
  }

  async function applyInPlaceGooglePhotosCrop(cropBox, preEditAspectRatio, runId, cropOptions = {}) {
    const engine = cropOptions.engine || activeEngine || 'auto';
    const snappedRatioInfo = cropOptions.snappedRatioInfo || null;
    const origBgRgb = Array.isArray(cropOptions.origBgRgb) ? cropOptions.origBgRgb : null;
    const origPhotoCanvas = cropOptions.origPhotoCanvas || null;
    const enableVisualVerify = cropOptions.visualVerifyCrop !== false && visualVerifyCrop !== false;

    const editActivation = await activateGooglePhotosEditMode(runId);
    await openCropTabReliably(runId, !editActivation.alreadyInEdit);

    // Wait up to 8s for Google Photos crop handles (GSHKke..ZESFgd) with automatic tab-toggle recovery if frozen
    const settleInit = await waitForSettledGrabHandles(8000, 150, runId);
    const mediaAfterCropTab = inspectMediaTargets();
    const stageEl = mediaAfterCropTab.best && mediaAfterCropTab.best.el;
    if (!stageEl) {
      throw {
        code: 'ERR_CROP_EDITOR_UNAVAILABLE',
        title: 'Kanvas Editor Crop Tidak Terdeteksi',
        detail: 'Area kanvas pratinjau Google Photos tidak ditemukan di mode Pangkas.',
        recovery: 'Tunggu editor selesai memuat sepenuhnya lalu ulangi proses.',
      };
    }

    const stageRect = stageEl.getBoundingClientRect();
    const rotRect = getRotationSliderRect();
    const rotTop = rotRect ? rotRect.top : null;
    const safeBottomLimitY =
      rotRect && rotRect.top > stageRect.top + 180
        ? rotRect.top - 10
        : stageRect.top + stageRect.height * 0.80;
    const safeHeightRatio = Math.max(
      0.45,
      Math.min(0.95, (safeBottomLimitY - stageRect.top) / Math.max(1, stageRect.height))
    );

    const beforeCapture = await captureRectCanvas(stageRect);
    const h1 = settleInit.handles;
    const g1 = settleInit.geom;

    if (!g1.valid || !h1.elements.tl || !h1.elements.br) {
      await window.PhotoClipperLogger.appendLog({
        runId,
        level: 'ERROR',
        stage: 'CROP_DRAG',
        errorCode: 'ERR_CROP_EDITOR_UNAVAILABLE',
        message: 'Tuas pangkas (grab handles) Google Photos belum siap setelah menunggu ' + settleInit.elapsedMs + 'ms.',
        details: {
          settleReason: settleInit.reason,
          pollCount: settleInit.pollCount,
          recoveryCount: settleInit.recoveryCount,
          samples: settleInit.samples,
          grabHandlesBefore: h1.info,
          frameRectBefore: settleInit.frameRect,
          rotRect: settleInit.rotRect,
          stageRect: roundRect(stageRect),
        },
      });
      throw {
        code: 'ERR_CROP_EDITOR_UNAVAILABLE',
        title: 'Tuas Pangkas Google Photos Belum Siap',
        detail: 'Bingkai tuas sudut belum muncul pada posisi valid setelah ' + Math.round(settleInit.elapsedMs / 100) / 10 + ' detik (' + settleInit.reason + ').',
        recovery: 'Tunggu gambar editor tampil penuh di tab Pangkas, lalu klik ulang PhotoClipper.',
      };
    }

    const expectedAspect = Number(((cropBox.width * g1.width) / Math.max(1, cropBox.height * g1.height)).toFixed(4));

    await window.PhotoClipperLogger.appendLog({
      runId,
      level: 'STEP',
      stage: 'CROP_DRAG',
      message:
        'Tuas pangkas siap (' + settleInit.reason + ', ' + settleInit.elapsedMs + 'ms, ' +
        Math.round(g1.width) + 'x' + Math.round(g1.height) + ', rasio=' + g1.aspect +
        ' → target=' + expectedAspect + (snappedRatioInfo && snappedRatioInfo.snapped ? ' [' + snappedRatioInfo.matchedLabel + ']' : '') +
        '). Memulai geser koordinat absolut + kalibrasi auto-zoom...',
      details: {
        settleElapsedMs: settleInit.elapsedMs,
        settleReason: settleInit.reason,
        pollCount: settleInit.pollCount,
        recoveryCount: settleInit.recoveryCount,
        pollSamples: settleInit.samples,
        preEditAspectRatio: Number((preEditAspectRatio || 0).toFixed(4)),
        geomBefore: g1,
        frameRectBefore: settleInit.frameRect,
        rotRect: settleInit.rotRect,
        cropBox,
        snappedRatioInfo,
        expectedAspect,
        grabHandlesBefore: h1.info,
      },
    });

    const didGeometryChange = (a, b) => {
      if (!a || !b || !a.valid || !b.valid) return false;
      const wDiff = Math.abs(b.width - a.width);
      const hDiff = Math.abs(b.height - a.height);
      const posDiff = handlesDeltaPx(a, b);
      const aspectDiff = Math.abs(b.aspect - a.aspect);
      return wDiff >= 3 || hDiff >= 3 || posDiff >= 3 || aspectDiff >= 0.01;
    };

    /**
     * Reusable BIDIRECTIONAL + ZERO-PINCH 2-handle crop pass (TL -> closed-loop auto-zoom measurement -> BR).
     * Accepts either a normalized cropBox ({ x, y, width, height }) for Pass 1 OR signed edgeAdjustments
     * ({ left, top, right, bottom }, where >0 trims inward and <0 expands outward) for Pass 2.
     *
     * Zero-pinch anchoring: when an edge sits at the uncropped outer boundary (0% / 100%) and is NOT
     * being adjusted on that axis, keep the drag endpoint on that axis at the outer grab coordinate
     * instead of curGeom.left/right (+4px inset handle center), preventing accidental 2-4px horizontal
     * pinching and Google Photos auto-zoom!
     */
    async function performTwoHandleCropPass(boxOrAdj, startHandles, startGeom, initialRotTop, passPrefix, passOptions = {}) {
      const minEdgeRatio = typeof passOptions.minEdgeRatio === 'number' ? passOptions.minEdgeRatio : 0.012;
      const uncroppedEdges = passOptions.uncroppedEdges || { left: false, top: false, right: false, bottom: false };
      const yCompPx = typeof passOptions.verticalOffsetCompPx === 'number' && Number.isFinite(passOptions.verticalOffsetCompPx)
        ? passOptions.verticalOffsetCompPx
        : 0;
      const yCompNorm = yCompPx > 0 && startGeom && startGeom.height > 40 ? yCompPx / startGeom.height : 0;
      const adj = boxOrAdj && boxOrAdj.edgeAdjustments
        ? {
            left: Number(boxOrAdj.edgeAdjustments.left || 0),
            top: Number(boxOrAdj.edgeAdjustments.top || 0),
            right: Number(boxOrAdj.edgeAdjustments.right || 0),
            bottom: Number(boxOrAdj.edgeAdjustments.bottom || 0),
          }
        : {
            left: Number((boxOrAdj.x || 0).toFixed(4)),
            top: Number((boxOrAdj.y || 0).toFixed(4)),
            right: Number(Math.max(0, 1 - ((boxOrAdj.x || 0) + (boxOrAdj.width || 1))).toFixed(4)),
            bottom: Number(Math.max(0, 1 - ((boxOrAdj.y || 0) + (boxOrAdj.height || 1))).toFixed(4)),
          };

      const passSteps = [];
      let curHandles = startHandles;
      let curGeom = startGeom;
      let tlMoved = false;
      let brMoved = false;

      const tlNeededX = Math.abs(adj.left) > minEdgeRatio;
      const tlNeededY = Math.abs(adj.top) > minEdgeRatio;
      const tlNeeded = tlNeededX || tlNeededY;
      const brNeededX = Math.abs(adj.right) > minEdgeRatio;
      const brNeededY = Math.abs(adj.bottom) > minEdgeRatio;
      let brActuallyNeeded = brNeededX || brNeededY;

      const clampX = (val, minX, maxX) => Math.max(minX, Math.min(maxX, val));
      const clampY = (val, minY, maxY) => Math.max(minY, Math.min(maxY, val));

      // Expand-Before-Trim ordering: when BR needs outward expansion (< 0) while TL needs inward trim (> 0)
      // (e.g. top has black UI strip + bottom cuts off photo), drag BR outward FIRST into the visible dimmed
      // space before TL trims inward and causes Google Photos to auto-zoom and clamp BR against the stage edge!
      const brHasExpand = (brNeededX && adj.right < -minEdgeRatio) || (brNeededY && adj.bottom < -minEdgeRatio);
      const tlHasExpand = (tlNeededX && adj.left < -minEdgeRatio) || (tlNeededY && adj.top < -minEdgeRatio);
      if (tlNeeded && brActuallyNeeded && brHasExpand && !tlHasExpand) {
        const freshRotBr = getRotationSliderRect();
        const rotTopBr = freshRotBr ? freshRotBr.top : initialRotTop;
        const maxBottomYBr = rotTopBr ? Math.min(stageRect.bottom - 4, rotTopBr - 6) : stageRect.bottom - 4;
        const grabBr1 = getSafeHandleGrabPoint('br', curHandles.info.br, rotTopBr, false);
        const targetXBr1 = brNeededX
          ? clampX(curGeom.right - adj.right * curGeom.width, curGeom.left + 36, stageRect.right - 4)
          : uncroppedEdges.right
            ? Math.min(stageRect.right - 4, Math.max(grabBr1.x, curGeom.right + 16))
            : curGeom.right;
        const targetYBr1 = brNeededY
          ? clampY(curGeom.bottom - adj.bottom * curGeom.height, curGeom.top + 36, maxBottomYBr)
          : uncroppedEdges.bottom
            ? Math.min(maxBottomYBr, Math.max(grabBr1.y, curGeom.bottom + 6))
            : curGeom.bottom;
        const dxBr1 = brNeededX ? targetXBr1 - curGeom.right : 0;
        const dyBr1 = brNeededY ? targetYBr1 - curGeom.bottom : 0;

        const traceBr1 = await simulatePointerDrag(
          grabBr1.x,
          grabBr1.y,
          targetXBr1,
          targetYBr1,
          curHandles.elements.br,
          22
        );
        const afterBr1 = await waitForHandlesStable(2200, 125);
        brMoved = didGeometryChange(curGeom, afterBr1.geom);
        passSteps.push({
          step: passPrefix + '_1A_br_expand_first',
          signedAdj: { right: adj.right, bottom: adj.bottom },
          requestedDelta: { dx: Math.round(dxBr1), dy: Math.round(dyBr1) },
          absoluteTarget: { x: Math.round(targetXBr1), y: Math.round(targetYBr1) },
          grabPoint: grabBr1,
          trace: traceBr1,
          settleMs: afterBr1.elapsedMs,
          geomBefore: curGeom,
          geomAfter: afterBr1.geom,
          frameRectAfter: afterBr1.frameRect,
          moved: brMoved,
        });
        if (afterBr1.geom.valid) {
          curHandles = afterBr1.handles;
          curGeom = afterBr1.geom;
        }

        let effRight = brNeededX && brMoved ? adj.right : 0;
        let effBottom = brNeededY && brMoved ? adj.bottom : 0;
        let closedLoopSourceBr = 'nominal_br_first';
        if (brMoved && startGeom.aspect > 0 && curGeom.aspect > 0 && window.PhotoClipperEngine.measureEffectiveBottomRightFromAspect) {
          const measuredBr = window.PhotoClipperEngine.measureEffectiveBottomRightFromAspect(
            startGeom.aspect,
            curGeom.aspect,
            { right: effRight, bottom: effBottom }
          );
          if (measuredBr.calibrated) {
            effRight = measuredBr.effRight;
            effBottom = measuredBr.effBottom;
            closedLoopSourceBr = !brNeededX && brNeededY ? 'aspect_ratio_vertical_br_first' : 'aspect_ratio_horizontal_br_first';
          }
        }

        const tlFracs = window.PhotoClipperEngine.computeBidirectionalTLTargetFractions
          ? window.PhotoClipperEngine.computeBidirectionalTLTargetFractions(adj, { effRight, effBottom })
          : {
              tlTargetFracX: adj.left / Math.max(0.15, 1 - effRight),
              tlTargetFracY: adj.top / Math.max(0.15, 1 - effBottom),
            };
        const grabTl2 = getSafeHandleGrabPoint('tl', curHandles.info.tl, rotTopBr, false);
        const targetXTl2 = tlNeededX
          ? clampX(curGeom.left + tlFracs.tlTargetFracX * curGeom.width, stageRect.left + 4, curGeom.right - 36)
          : uncroppedEdges.left
            ? Math.max(stageRect.left + 4, Math.min(grabTl2.x, curGeom.left - 16))
            : curGeom.left;
        const targetYTl2 = tlNeededY
          ? clampY(curGeom.top + tlFracs.tlTargetFracY * curGeom.height, stageRect.top + 4, curGeom.bottom - 36)
          : uncroppedEdges.top
            ? Math.min(grabTl2.y, curGeom.top - 8)
            : curGeom.top;
        const dxTl2 = tlNeededX ? targetXTl2 - curGeom.left : 0;
        const dyTl2 = tlNeededY ? targetYTl2 - curGeom.top : 0;

        if (Math.abs(dxTl2) >= 4 || Math.abs(dyTl2) >= 4) {
          const traceTl2 = await simulatePointerDrag(
            grabTl2.x,
            grabTl2.y,
            targetXTl2,
            targetYTl2,
            curHandles.elements.tl,
            22
          );
          const afterTl2 = await waitForHandlesStable(2200, 125);
          tlMoved = didGeometryChange(curGeom, afterTl2.geom);
          passSteps.push({
            step: passPrefix + '_2A_tl_trim_after_br_expand',
            signedAdj: { left: adj.left, top: adj.top },
            closedLoopSource: closedLoopSourceBr,
            effBR: { effRight: Number(effRight.toFixed(4)), effBottom: Number(effBottom.toFixed(4)) },
            tlFracs,
            requestedDelta: { dx: Math.round(dxTl2), dy: Math.round(dyTl2) },
            absoluteTarget: { x: Math.round(targetXTl2), y: Math.round(targetYTl2) },
            grabPoint: grabTl2,
            trace: traceTl2,
            settleMs: afterTl2.elapsedMs,
            geomBefore: curGeom,
            geomAfter: afterTl2.geom,
            frameRectAfter: afterTl2.frameRect,
            moved: tlMoved,
          });
          if (afterTl2.geom.valid) {
            curHandles = afterTl2.handles;
            curGeom = afterTl2.geom;
          }
        }

        return {
          handles: curHandles,
          geom: curGeom,
          geomAfterTL: curGeom,
          handlesAfterTL: curHandles.info,
          tlNeeded,
          brNeeded: brActuallyNeeded,
          tlMoved,
          brMoved,
          closedLoopSource: closedLoopSourceBr,
          order: 'br_expand_first',
          steps: passSteps,
        };
      }

      if (tlNeeded) {
        const grab1 = getSafeHandleGrabPoint('tl', curHandles.info.tl, initialRotTop, false);
        const targetX1 = tlNeededX
          ? clampX(curGeom.left + adj.left * curGeom.width, stageRect.left + 4, curGeom.right - 36)
          : uncroppedEdges.left
            ? Math.max(stageRect.left + 4, Math.min(grab1.x, curGeom.left - 16))
            : curGeom.left;
        const targetY1 = tlNeededY
          ? clampY(curGeom.top + adj.top * curGeom.height + yCompPx, stageRect.top + 4, curGeom.bottom - 36)
          : uncroppedEdges.top
            ? Math.min(grab1.y, curGeom.top - 8)
            : curGeom.top;
        const dx1 = tlNeededX ? targetX1 - curGeom.left : 0;
        const dy1 = tlNeededY ? targetY1 - curGeom.top : 0;

        const trace1 = await simulatePointerDrag(
          grab1.x,
          grab1.y,
          targetX1,
          targetY1,
          curHandles.elements.tl,
          22
        );
        const after1 = await waitForHandlesStable(2200, 125);
        tlMoved = didGeometryChange(curGeom, after1.geom);
        passSteps.push({
          step: passPrefix + '_1A_tl_absolute_target',
          signedAdj: { left: adj.left, top: adj.top },
          verticalOffsetCompPx: tlNeededY ? yCompPx : 0,
          zeroPinchAnchored: { x: !tlNeededX && uncroppedEdges.left, y: !tlNeededY && uncroppedEdges.top },
          requestedDelta: { dx: Math.round(dx1), dy: Math.round(dy1) },
          absoluteTarget: { x: Math.round(targetX1), y: Math.round(targetY1) },
          grabPoint: grab1,
          trace: trace1,
          settleMs: after1.elapsedMs,
          geomBefore: curGeom,
          geomAfter: after1.geom,
          frameRectAfter: after1.frameRect,
          moved: tlMoved,
        });

        if (!tlMoved && Math.hypot(dx1, dy1) >= 10) {
          const freshH = after1.handles;
          const freshG = after1.geom.valid ? after1.geom : curGeom;
          const grab1Retry = getSafeHandleGrabPoint('tl', freshH.info.tl, initialRotTop, true);
          if (grab1Retry && freshH.elements.tl) {
            const retryTargetX1 = tlNeededX
              ? clampX(freshG.left + adj.left * freshG.width, stageRect.left + 4, freshG.right - 36)
              : uncroppedEdges.left
                ? Math.max(stageRect.left + 4, Math.min(grab1Retry.x, freshG.left - 16))
                : freshG.left;
            const retryTargetY1 = tlNeededY
              ? clampY(freshG.top + adj.top * freshG.height + yCompPx, stageRect.top + 4, freshG.bottom - 36)
              : uncroppedEdges.top
                ? Math.min(grab1Retry.y, freshG.top - 8)
                : freshG.top;
            const trace1R = await simulatePointerDrag(
              grab1Retry.x,
              grab1Retry.y,
              retryTargetX1,
              retryTargetY1,
              freshH.elements.tl,
              24
            );
            const after1R = await waitForHandlesStable(2200, 125);
            tlMoved = didGeometryChange(freshG, after1R.geom);
            passSteps.push({
              step: passPrefix + '_1B_tl_center_retry',
              requestedDelta: { dx: Math.round(tlNeededX ? retryTargetX1 - freshG.left : 0), dy: Math.round(tlNeededY ? retryTargetY1 - freshG.top : 0) },
              absoluteTarget: { x: Math.round(retryTargetX1), y: Math.round(retryTargetY1) },
              grabPoint: grab1Retry,
              trace: trace1R,
              settleMs: after1R.elapsedMs,
              geomAfter: after1R.geom,
              frameRectAfter: after1R.frameRect,
              moved: tlMoved,
            });
            if (after1R.geom.valid) {
              curHandles = after1R.handles;
              curGeom = after1R.geom;
            }
          }
        } else if (after1.geom.valid) {
          curHandles = after1.handles;
          curGeom = after1.geom;
        }
      }

      const geomAfterTL = { ...curGeom };
      const handlesAfterTL = curHandles.info;

      // Bidirectional closed-loop auto-zoom calibration from actual post-TL aspect shift
      let effLeft = tlNeededX && tlMoved ? adj.left : 0;
      let effTop = tlNeededY && tlMoved ? adj.top : 0;
      let closedLoopSource = 'nominal';

      if (tlNeeded && tlMoved && startGeom.aspect > 0 && curGeom.aspect > 0 && window.PhotoClipperEngine.measureEffectiveOriginFromAspect) {
        const measured = window.PhotoClipperEngine.measureEffectiveOriginFromAspect(
          startGeom.aspect,
          curGeom.aspect,
          { left: effLeft, top: effTop }
        );
        if (measured.calibrated) {
          effLeft = measured.effLeft;
          effTop = measured.effTop;
          closedLoopSource = !tlNeededX && tlNeededY ? 'aspect_ratio_vertical' : 'aspect_ratio_horizontal';
        }
      }

      if (brActuallyNeeded && curGeom.valid) {
        // When Pass-1 vertical offset compensation shifted TL downward by +yCompPx (+yCompNorm),
        // subtract yCompNorm from adj.bottom so total cropped height stays 100% invariant while
        // both top and bottom shift downward together onto the true photo boundaries.
        const adjForBR = yCompNorm > 0 && brNeededY
          ? { ...adj, bottom: Math.max(0, Number((adj.bottom - yCompNorm).toFixed(4))) }
          : adj;
        const brFracs = window.PhotoClipperEngine.computeBidirectionalBRTargetFractions
          ? window.PhotoClipperEngine.computeBidirectionalBRTargetFractions(adjForBR, { effLeft, effTop })
          : {
              brTargetFracX: (1 - effLeft - adjForBR.right) / Math.max(0.15, 1 - effLeft),
              brTargetFracY: (1 - effTop - adjForBR.bottom) / Math.max(0.15, 1 - effTop),
            };
        const freshRot = getRotationSliderRect();
        const freshRotTop = freshRot ? freshRot.top : initialRotTop;
        const maxBottomY = freshRotTop ? Math.min(stageRect.bottom - 4, freshRotTop - 6) : stageRect.bottom - 4;
        const grab2 = getSafeHandleGrabPoint('br', curHandles.info.br, freshRotTop, false);

        const targetX2 = brNeededX
          ? clampX(curGeom.left + brFracs.brTargetFracX * curGeom.width, curGeom.left + 36, stageRect.right - 4)
          : uncroppedEdges.right
            ? Math.min(stageRect.right - 4, Math.max(grab2.x, curGeom.right + 16))
            : curGeom.right;
        const targetY2 = brNeededY
          ? clampY(curGeom.top + brFracs.brTargetFracY * curGeom.height, curGeom.top + 36, maxBottomY)
          : uncroppedEdges.bottom
            ? Math.min(maxBottomY, Math.max(grab2.y, curGeom.bottom + 6))
            : curGeom.bottom;
        const dx2 = brNeededX ? targetX2 - curGeom.right : 0;
        const dy2 = brNeededY ? targetY2 - curGeom.bottom : 0;

        if (Math.abs(dx2) < 5 && Math.abs(dy2) < 5) {
          brActuallyNeeded = false;
        } else {
          const trace2 = await simulatePointerDrag(
            grab2.x,
            grab2.y,
            targetX2,
            targetY2,
            curHandles.elements.br,
            22
          );
          const after2 = await waitForHandlesStable(2200, 125);
          brMoved = didGeometryChange(curGeom, after2.geom);
          passSteps.push({
            step: passPrefix + '_2A_br_absolute_post_zoom',
            signedAdj: { right: adj.right, bottom: adj.bottom },
            zeroPinchAnchored: { x: !brNeededX && uncroppedEdges.right, y: !brNeededY && uncroppedEdges.bottom },
            closedLoopSource,
            effOrigin: { effLeft: Number(effLeft.toFixed(4)), effTop: Number(effTop.toFixed(4)) },
            remainingFrac: { right: brFracs.brTargetFracX, bottom: brFracs.brTargetFracY },
            requestedDelta: { dx: Math.round(dx2), dy: Math.round(dy2) },
            absoluteTarget: { x: Math.round(targetX2), y: Math.round(targetY2) },
            grabPoint: grab2,
            rotTop: freshRotTop ? Math.round(freshRotTop) : null,
            trace: trace2,
            settleMs: after2.elapsedMs,
            geomBefore: curGeom,
            geomAfter: after2.geom,
            frameRectAfter: after2.frameRect,
            moved: brMoved,
          });

          if (!brMoved && Math.hypot(dx2, dy2) >= 10) {
            const freshH2 = after2.handles;
            const freshG2 = after2.geom.valid ? after2.geom : curGeom;
            const grab2Retry = getSafeHandleGrabPoint('br', freshH2.info.br, freshRotTop, true);
            if (grab2Retry && freshH2.elements.br) {
              const retryTargetX2 = brNeededX
                ? clampX(freshG2.left + brFracs.brTargetFracX * freshG2.width, freshG2.left + 36, stageRect.right - 4)
                : uncroppedEdges.right
                  ? Math.min(stageRect.right - 4, Math.max(grab2Retry.x, freshG2.right + 16))
                  : freshG2.right;
              const retryTargetY2 = brNeededY
                ? clampY(freshG2.top + brFracs.brTargetFracY * freshG2.height, freshG2.top + 36, maxBottomY)
                : uncroppedEdges.bottom
                  ? Math.min(maxBottomY, Math.max(grab2Retry.y, freshG2.bottom + 6))
                  : freshG2.bottom;
              const trace2R = await simulatePointerDrag(
                grab2Retry.x,
                grab2Retry.y,
                retryTargetX2,
                retryTargetY2,
                freshH2.elements.br,
                24
              );
              const after2R = await waitForHandlesStable(2200, 125);
              brMoved = didGeometryChange(freshG2, after2R.geom);
              passSteps.push({
                step: passPrefix + '_2B_br_center_retry',
                requestedDelta: { dx: Math.round(brNeededX ? retryTargetX2 - freshG2.right : 0), dy: Math.round(brNeededY ? retryTargetY2 - freshG2.bottom : 0) },
                absoluteTarget: { x: Math.round(retryTargetX2), y: Math.round(retryTargetY2) },
                grabPoint: grab2Retry,
                trace: trace2R,
                settleMs: after2R.elapsedMs,
                geomAfter: after2R.geom,
                frameRectAfter: after2R.frameRect,
                moved: brMoved,
              });
              if (after2R.geom.valid) {
                curHandles = after2R.handles;
                curGeom = after2R.geom;
              }
            }
          } else if (after2.geom.valid) {
            curHandles = after2.handles;
            curGeom = after2.geom;
          }

          if (!brMoved && Math.abs(dy2) >= 10 && Math.abs(dx2) <= 18 && curHandles.elements.bl) {
            const grabBl = getSafeHandleGrabPoint('bl', curHandles.info.bl, freshRotTop, false);
            const blTargetY = clampY(curGeom.top + brFracs.brTargetFracY * curGeom.height, curGeom.top + 36, maxBottomY);
            const blTargetX = uncroppedEdges.left ? Math.min(grabBl ? grabBl.x : curGeom.left, curGeom.left - 8) : curGeom.left;
            if (grabBl) {
              const traceBl = await simulatePointerDrag(
                grabBl.x,
                grabBl.y,
                blTargetX,
                blTargetY,
                curHandles.elements.bl,
                22
              );
              const afterBl = await waitForHandlesStable(2200, 125);
              brMoved = didGeometryChange(curGeom, afterBl.geom);
              passSteps.push({
                step: passPrefix + '_2C_bl_bottom_fallback',
                requestedDelta: { dx: 0, dy: Math.round(blTargetY - curGeom.bottom) },
                absoluteTarget: { x: Math.round(blTargetX), y: Math.round(blTargetY) },
                grabPoint: grabBl,
                trace: traceBl,
                settleMs: afterBl.elapsedMs,
                geomAfter: afterBl.geom,
                frameRectAfter: afterBl.frameRect,
                moved: brMoved,
              });
              if (afterBl.geom.valid) {
                curHandles = afterBl.handles;
                curGeom = afterBl.geom;
              }
            }
          }
        }
      }

      return {
        handles: curHandles,
        geom: curGeom,
        geomAfterTL,
        handlesAfterTL,
        tlNeeded,
        brNeeded: brActuallyNeeded,
        tlMoved,
        brMoved,
        closedLoopSource,
        steps: passSteps,
      };
    }

    /**
     * Dual-zone post-crop visual inspector:
     * Captures BOTH the bright interior INSIDE the active Google Photos white crop border AND
     * a generous dimmed band (~16% on all 4 sides, clamped above the rotation slider) OUTSIDE
     * the crop border so we can detect BOTH over-cropped photo edges (expand outward) AND
     * leftover UI bars inside the frame (trim inward).
     */
    async function captureAndInspectCropDualZone(geom, currentRotTop) {
      const liveFrame = getCropFrameRect();
      const useLiveFrame =
        liveFrame &&
        liveFrame.width >= 40 &&
        liveFrame.height >= 40 &&
        Math.abs(liveFrame.width - geom.width) <= 24 &&
        Math.abs(liveFrame.height - geom.height) <= 24;
      const visualFrame = useLiveFrame
        ? { left: liveFrame.left, top: liveFrame.top, width: liveFrame.width, height: liveFrame.height }
        : { left: geom.left, top: geom.top, width: geom.width, height: geom.height };

      const padX = Math.round(Math.max(28, Math.min(96, visualFrame.width * 0.16)));
      const padY = Math.round(Math.max(28, Math.min(96, visualFrame.height * 0.16)));
      const maxCapBottom = currentRotTop
        ? Math.min(stageRect.bottom - 2, currentRotTop - 8)
        : stageRect.bottom - 2;

      const capLeft = Math.max(stageRect.left + 2, visualFrame.left - padX);
      const capTop = Math.max(stageRect.top + 2, visualFrame.top - padY);
      const capRight = Math.min(stageRect.right - 2, visualFrame.left + visualFrame.width + padX);
      const capBottom = Math.min(maxCapBottom, visualFrame.top + visualFrame.height + padY);
      const capRect = {
        left: capLeft,
        top: capTop,
        width: Math.max(60, capRight - capLeft),
        height: Math.max(60, capBottom - capTop),
      };

      const cap = await captureRectCanvas(capRect);
      const scaleX = cap.canvas.width / Math.max(1, capRect.width);
      const scaleY = cap.canvas.height / Math.max(1, capRect.height);

      const frameBoxPx = {
        x: Math.max(0, (visualFrame.left - capRect.left) * scaleX),
        y: Math.max(0, (visualFrame.top - capRect.top) * scaleY),
        width: Math.min(cap.canvas.width, visualFrame.width * scaleX),
        height: Math.min(cap.canvas.height, visualFrame.height * scaleY),
      };
      const frameBoxNorm = {
        x: Number(Math.max(0, Math.min(1, frameBoxPx.x / Math.max(1, cap.canvas.width))).toFixed(4)),
        y: Number(Math.max(0, Math.min(1, frameBoxPx.y / Math.max(1, cap.canvas.height))).toFixed(4)),
        width: Number(Math.max(0.1, Math.min(1, frameBoxPx.width / Math.max(1, cap.canvas.width))).toFixed(4)),
        height: Number(Math.max(0.1, Math.min(1, frameBoxPx.height / Math.max(1, cap.canvas.height))).toFixed(4)),
      };

      const ctx = cap.canvas.getContext('2d', { willReadFrequently: true });
      const imgData = ctx.getImageData(0, 0, cap.canvas.width, cap.canvas.height);
      const edgeCheck = window.PhotoClipperEngine.inspectCropInsideAndOutsideRGBA(
        imgData.data,
        cap.canvas.width,
        cap.canvas.height,
        frameBoxPx,
        { origBgRgb }
      );

      return {
        canvas: cap.canvas,
        captureRect: roundRect(capRect),
        visualFrameRect: roundRect(visualFrame),
        frameBoxPx: {
          x: Math.round(frameBoxPx.x),
          y: Math.round(frameBoxPx.y),
          width: Math.round(frameBoxPx.width),
          height: Math.round(frameBoxPx.height),
        },
        frameBoxNorm,
        edgeCheck,
      };
    }

    // =========================================================================
    // PASS 1: Initial 2-handle crop (with zero-pinch anchoring + vertical frame offset calibration)
    // =========================================================================
    const pass1VerticalCompPx =
      window.PhotoClipperEngine && window.PhotoClipperEngine.computeVerticalFrameOffsetCompensation
        ? window.PhotoClipperEngine.computeVerticalFrameOffsetCompensation(
            g1.top,
            settleInit.frameRect ? settleInit.frameRect.y : null
          )
        : 0;
    const pass1 = await performTwoHandleCropPass(cropBox, h1, g1, rotTop, 'pass1', {
      minEdgeRatio: 0.012,
      uncroppedEdges: { left: true, top: true, right: true, bottom: true },
      verticalOffsetCompPx: pass1VerticalCompPx,
    });
    const stepsLog = [...pass1.steps];
    let currentHandles = pass1.handles;
    let currentGeom = pass1.geom;
    const tlNeeded = pass1.tlNeeded;
    const brActuallyNeeded = pass1.brNeeded;
    const tlMoved = pass1.tlMoved;
    const brMoved = pass1.brMoved;
    const anyHandleMoved = tlMoved || brMoved;
    const allNeededHandlesMoved = (!tlNeeded || tlMoved) && (!brActuallyNeeded || brMoved);
    const partialCrop = anyHandleMoved && !allNeededHandlesMoved;

    const pass1AspectErrorPct =
      expectedAspect > 0 && currentGeom.aspect > 0
        ? Number(((Math.abs(currentGeom.aspect - expectedAspect) / expectedAspect) * 100).toFixed(1))
        : null;

    // Track which outer edges were NOT touched in Pass 1 (still sitting at 0% / 100% of original photo)
    const pass2UncroppedEdges = {
      left: cropBox.x <= 0.012,
      top: cropBox.y <= 0.012,
      right: Math.max(0, 1 - (cropBox.x + cropBox.width)) <= 0.012,
      bottom: Math.max(0, 1 - (cropBox.y + cropBox.height)) <= 0.012,
    };

    /**
     * PILLAR 2 — Deterministic Post-Drag Reference Registration helper:
     * Captures ONLY the clean bright interior of the current crop frame (inset by ~6px on all 4 sides
     * so white borders and L-handles are completely excluded) and registers it via RGB NCC against
     * the pre-edit original photoCanvas to mathematically verify where Google Photos actually landed.
     */
    async function measurePostCropRegistration(geom) {
      if (
        !origPhotoCanvas ||
        origPhotoCanvas.width < 48 ||
        origPhotoCanvas.height < 48 ||
        !window.PhotoClipperEngine ||
        !window.PhotoClipperEngine.measureActualCropAgainstOriginalRGBA
      ) {
        return null;
      }
      const visualFrame = getCropFrameRect() || {
        left: geom.left,
        top: geom.top,
        width: geom.width,
        height: geom.height,
      };
      const insetPx = Math.max(5, Math.min(10, Math.round(Math.min(visualFrame.width, visualFrame.height) * 0.025)));
      const innerRect = {
        left: visualFrame.left + insetPx,
        top: visualFrame.top + insetPx,
        width: Math.max(24, visualFrame.width - insetPx * 2),
        height: Math.max(24, visualFrame.height - insetPx * 2),
      };
      const insetNorm = {
        left: insetPx / Math.max(1, visualFrame.width),
        top: insetPx / Math.max(1, visualFrame.height),
        right: insetPx / Math.max(1, visualFrame.width),
        bottom: insetPx / Math.max(1, visualFrame.height),
      };
      const postCap = await captureRectCanvas(innerRect);
      const postCtx = postCap.canvas.getContext('2d', { willReadFrequently: true });
      const origCtx = origPhotoCanvas.getContext('2d', { willReadFrequently: true });
      const postImgData = postCtx.getImageData(0, 0, postCap.canvas.width, postCap.canvas.height);
      const origImgData = origCtx.getImageData(0, 0, origPhotoCanvas.width, origPhotoCanvas.height);

      return window.PhotoClipperEngine.measureActualCropAgainstOriginalRGBA(
        origImgData.data,
        origPhotoCanvas.width,
        origPhotoCanvas.height,
        postImgData.data,
        postCap.canvas.width,
        postCap.canvas.height,
        cropBox,
        {
          insetNorm,
          alignTolerance: 0.014,
          minNcc: 0.86,
          maxSearchMargin: 0.14,
          viewportHeightPx: visualFrame.height,
        }
      );
    }

    /**
     * Attempts a direct photo pan inside the fixed crop frame (e.g. shifting the photo UP when
     * the top has a thin black/white UI bar and the bottom cuts off a slice of photo).
     * Verifies via interior pixel diff whether Google Photos actually panned the image!
     */
    async function tryDirectPhotoPanInsideFrame(geom, shiftX, shiftY) {
      const panDx = -shiftX * geom.width;
      const panDy = -shiftY * geom.height;
      if (Math.max(Math.abs(panDx), Math.abs(panDy)) < 2.2) {
        return { applied: false, panVisualDiff: 0, reason: 'below_threshold' };
      }
      const inset = Math.max(8, Math.round(Math.min(geom.width, geom.height) * 0.08));
      const innerRect = {
        left: geom.left + inset,
        top: geom.top + inset,
        width: Math.max(24, geom.width - inset * 2),
        height: Math.max(24, geom.height - inset * 2),
      };
      const beforePan = await captureRectCanvas(innerRect);
      const cx = geom.left + geom.width / 2;
      const cy = geom.top + geom.height / 2;
      const targetEl = document.elementFromPoint(cx, cy) || stageEl;
      const tracePan = await simulatePointerDrag(cx, cy, cx + panDx, cy + panDy, targetEl, 18);
      await sleep(320);
      const settled = await waitForHandlesStable(1200, 120);
      const nextGeom = settled.geom && settled.geom.valid ? settled.geom : geom;
      const afterPan = await captureRectCanvas(innerRect);
      const panVisualDiff = computeCanvasSampleDiff(beforePan.canvas, afterPan.canvas, 1);
      const applied = panVisualDiff >= 0.015;
      return {
        applied,
        panVisualDiff: Number(panVisualDiff.toFixed(4)),
        panDx: Math.round(panDx),
        panDy: Math.round(panDy),
        handles: settled.handles,
        geom: nextGeom,
        trace: tracePan,
      };
    }

    // =========================================================================
    // STAGE 2: DETERMINISTIC NCC REFERENCE REGISTRATION (PRIMARY)
    //        + CONSERVATIVE DO-NO-HARM DUAL-ZONE FALLBACK (ONLY IF NCC < 0.86)
    // =========================================================================
    let pass1Registration = null;
    let pass2Registration = null;
    let pass1VisualCheck = null;
    let visionVerifyResult = null;
    let fusedEvalResult = null;
    let panShiftResult = null;
    let refineAdjUsed = null;
    let refineReason = null;
    let pass2Applied = false;
    let pass2VisualCheck = null;

    if (enableVisualVerify && anyHandleMoved && currentGeom.valid && currentGeom.width >= 80 && currentGeom.height >= 80) {
      try {
        updateFloatingBadgeState('running', 'Memverifikasi akurasi posisi crop terhadap foto asli...');
        pass1Registration = await measurePostCropRegistration(currentGeom);

        let candidateAdj = null;

        if (pass1Registration && pass1Registration.matched) {
          if (pass1Registration.aligned) {
            // MATHEMATICALLY VERIFIED ALIGNED: STOP IMMEDIATELY — ZERO PASS 2 EDITS, ZERO FALSE CORRECTIONS!
            refineReason = 'ncc_aligned_stop';
          } else {
            // MATHEMATICALLY MEASURED REAL DRIFT: correct ONLY the exact measured drift!
            candidateAdj = pass1Registration.edgeAdjustments;
            refineReason =
              'ncc_registration_drift' +
              (pass1Registration.shiftPlan && pass1Registration.shiftPlan.hasShift ? '_shift' : '');
          }
        } else {
          // Conservative Do-No-Harm Fallback ONLY when NCC could not lock (e.g. blank/flat photo)
          updateFloatingBadgeState('running', 'Memeriksa tepi bingkai (verifikasi cadangan)...');
          const rotForVerify = getRotationSliderRect();
          const rotTopForVerify = rotForVerify ? rotForVerify.top : rotTop;
          const v1 = await captureAndInspectCropDualZone(currentGeom, rotTopForVerify);
          pass1VisualCheck = {
            captureRect: v1.captureRect,
            visualFrameRect: v1.visualFrameRect,
            frameBoxNorm: v1.frameBoxNorm,
            ...v1.edgeCheck,
          };

          if (engine !== 'local') {
            // Send NATURAL un-boosted capture to Vision (no 1.78x gamma boost that lights up dimmed UI icons!)
            const verifyPayload = prepareImageForVisionApi(v1.canvas, 960, 0.88);
            const vResp = await chrome.runtime.sendMessage({
              type: 'ANALYZE_SCREENSHOT_API',
              runId,
              imageBase64: verifyPayload.base64,
              mimeType: 'image/jpeg',
              mode: 'verify_crop',
              frameBox: v1.frameBoxNorm,
              timeoutMs: 12000,
            });
            if (vResp && vResp.ok && vResp.data) {
              visionVerifyResult = {
                ok: true,
                cropClean: Boolean(vResp.data.cropClean),
                overcropped: Boolean(vResp.data.overcropped),
                undercropped: Boolean(vResp.data.undercropped),
                hasAdjustment: Boolean(vResp.data.hasAdjustment),
                edgeAdjustments: vResp.data.edgeAdjustments || { left: 0, top: 0, right: 0, bottom: 0 },
                cropBox: vResp.data.cropBox,
                rawVisionBox: vResp.data.rawVisionBox,
                confidence: vResp.data.confidence,
                modelUsed: vResp.data.modelUsed,
                reasoning: vResp.data.reasoning,
              };
            } else {
              visionVerifyResult = {
                ok: false,
                error: (vResp && vResp.error) || 'Verifikasi Vision dilewati/gagal.',
              };
            }
          }

          fusedEvalResult = window.PhotoClipperEngine.fuseDualZoneEvaluations
            ? window.PhotoClipperEngine.fuseDualZoneEvaluations(visionVerifyResult, v1.edgeCheck, {
                maxTrim: 0.18,
                maxExpand: 0.14,
                deadzone: 0.012,
              })
            : null;

          if (fusedEvalResult && fusedEvalResult.hasAdjustment) {
            candidateAdj = fusedEvalResult.edgeAdjustments;
            refineReason =
              fusedEvalResult.source +
              (fusedEvalResult.shiftPlan && fusedEvalResult.shiftPlan.hasShift
                ? '_shift'
                : fusedEvalResult.overcropped
                  ? (fusedEvalResult.undercropped ? '_expand_and_trim' : '_expand_overcrop')
                  : '_trim_ui');
          }
        }

        if (candidateAdj) {
          const leftPx = candidateAdj.left * currentGeom.width;
          const topPx = candidateAdj.top * currentGeom.height;
          const rightPx = candidateAdj.right * currentGeom.width;
          const bottomPx = candidateAdj.bottom * currentGeom.height;
          const maxDeltaPx = Math.max(Math.abs(leftPx), Math.abs(topPx), Math.abs(rightPx), Math.abs(bottomPx));
          const preShiftPlan = window.PhotoClipperEngine.decomposeEdgeAdjustmentsToShiftAndResize
            ? window.PhotoClipperEngine.decomposeEdgeAdjustmentsToShiftAndResize(candidateAdj, 0.0035)
            : { shiftX: 0, shiftY: 0, remainingAdj: candidateAdj, hasShift: false, hasResize: true, isPureShift: false };
          const minTriggerPx = preShiftPlan.isPureShift ? 2.4 : 4;

          if (maxDeltaPx >= minTriggerPx) {
            refineAdjUsed = candidateAdj;
            const shiftPlan = preShiftPlan;

            const hasExpansion = candidateAdj.left < 0 || candidateAdj.top < 0 || candidateAdj.right < 0 || candidateAdj.bottom < 0;
            updateFloatingBadgeState(
              'running',
              shiftPlan.hasShift
                ? 'Menggeser posisi foto di dalam bingkai (tahap 2)...'
                : hasExpansion
                  ? 'Melebarkan bingkai agar foto tidak terpotong (tahap 2)...'
                  : 'Merapikan tepi bingkai (tahap 2)...'
            );
            await window.PhotoClipperLogger.appendLog({
              runId,
              level: 'STEP',
              stage: 'CROP_DRAG',
              message:
                'Verifikasi tahap 2 mengukur deviasi nyata (' + refineReason + ', maks ' + Math.round(maxDeltaPx) + 'px' +
                (shiftPlan.hasShift ? ', geser=(' + Math.round(shiftPlan.shiftX * 100) + '%,' + Math.round(shiftPlan.shiftY * 100) + '%)' : '') +
                '). Menjalankan koreksi tahap 2...',
              details: {
                refineReason,
                edgeAdjustments: refineAdjUsed,
                shiftPlan,
                pass1Registration,
                fusedEvalResult,
                deltaPx: { left: Math.round(leftPx), top: Math.round(topPx), right: Math.round(rightPx), bottom: Math.round(bottomPx) },
                pass1VisualCheck,
                visionVerifyResult,
              },
            });

            let remainingHandleAdj = refineAdjUsed;

            // Step 2A: If opposing edges indicate a position shift, try direct photo pan inside crop frame first
            if (shiftPlan.hasShift) {
              panShiftResult = await tryDirectPhotoPanInsideFrame(currentGeom, shiftPlan.shiftX, shiftPlan.shiftY);
              stepsLog.push({
                step: 'pass2_0_direct_photo_pan',
                shiftX: shiftPlan.shiftX,
                shiftY: shiftPlan.shiftY,
                ...panShiftResult,
              });
              if (panShiftResult.applied) {
                pass2Applied = true;
                if (panShiftResult.geom && panShiftResult.geom.valid) {
                  currentHandles = panShiftResult.handles;
                  currentGeom = panShiftResult.geom;
                }
                // Re-verify mathematically via NCC right after pan!
                const afterPanReg = await measurePostCropRegistration(currentGeom);
                if (afterPanReg && afterPanReg.matched) {
                  pass2Registration = afterPanReg;
                  remainingHandleAdj = afterPanReg.aligned ? null : afterPanReg.edgeAdjustments;
                } else {
                  remainingHandleAdj = shiftPlan.hasResize ? shiftPlan.remainingAdj : null;
                }
              }
            }

            // Step 2B: Apply any remaining handle adjustments (Expand-Before-Trim when BR expands & TL trims)
            if (remainingHandleAdj) {
              const remMaxPx = Math.max(
                Math.abs(remainingHandleAdj.left * currentGeom.width),
                Math.abs(remainingHandleAdj.top * currentGeom.height),
                Math.abs(remainingHandleAdj.right * currentGeom.width),
                Math.abs(remainingHandleAdj.bottom * currentGeom.height)
              );
              if (remMaxPx >= 4) {
                const freshRot2 = getRotationSliderRect();
                const freshRotTop2 = freshRot2 ? freshRot2.top : rotTop;
                const pass2 = await performTwoHandleCropPass(
                  { edgeAdjustments: remainingHandleAdj },
                  currentHandles,
                  currentGeom,
                  freshRotTop2,
                  'pass2',
                  { minEdgeRatio: 0.008, uncroppedEdges: pass2UncroppedEdges }
                );
                stepsLog.push(...pass2.steps);
                if (pass2.geom && pass2.geom.valid) {
                  currentHandles = pass2.handles;
                  currentGeom = pass2.geom;
                  pass2Applied = pass2Applied || pass2.tlMoved || pass2.brMoved;
                }
              }
            }

            // Final post-Pass-2 NCC re-verification
            if (currentGeom.valid) {
              pass2Registration = await measurePostCropRegistration(currentGeom);
              if (!pass2Registration || !pass2Registration.matched) {
                const rotAfter2 = getRotationSliderRect();
                const v2 = await captureAndInspectCropDualZone(currentGeom, rotAfter2 ? rotAfter2.top : rotTop);
                pass2VisualCheck = {
                  captureRect: v2.captureRect,
                  visualFrameRect: v2.visualFrameRect,
                  frameBoxNorm: v2.frameBoxNorm,
                  ...v2.edgeCheck,
                };
              }
            }
          }
        }

        const stage2IsClean = pass2Registration && pass2Registration.matched
          ? pass2Registration.aligned
          : pass1Registration && pass1Registration.matched && !pass2Applied
            ? pass1Registration.aligned
            : pass2VisualCheck
              ? pass2VisualCheck.clean
              : fusedEvalResult
                ? fusedEvalResult.clean
                : Boolean(!pass1VisualCheck || pass1VisualCheck.clean);

        await window.PhotoClipperLogger.appendLog({
          runId,
          level: stage2IsClean ? 'SUCCESS' : 'INFO',
          stage: 'CROP_DRAG',
          message: pass2Applied
            ? 'Verifikasi tahap 2 selesai (bersih=' + stage2IsClean +
              (pass2Registration && pass2Registration.matched ? ', NCC=' + (pass2Registration.ncc * 100).toFixed(1) + '%, deviasi=' + (pass2Registration.maxEdgeDrift * 100).toFixed(1) + '%' : '') +
              (panShiftResult && panShiftResult.applied ? ', pan=ya' : '') + ', rasio akhir=' + currentGeom.aspect + ').'
            : (pass1Registration && pass1Registration.matched
                ? pass1Registration.reasoning
                : 'Verifikasi pasca-crop tahap 1 selesai: ' + (fusedEvalResult ? fusedEvalResult.reasoning : (pass1VisualCheck ? pass1VisualCheck.reasoning : 'bersih.'))),
          details: {
            pass1AspectErrorPct,
            pass1Registration,
            pass2Registration,
            pass1VisualCheck,
            visionVerifyResult,
            fusedEvalResult,
            panShiftResult,
            refineReason,
            refineAdjUsed,
            pass2Applied,
            pass2VisualCheck,
          },
        });
      } catch (verifyErr) {
        await window.PhotoClipperLogger.appendLog({
          runId,
          level: 'WARN',
          stage: 'CROP_DRAG',
          message: 'Verifikasi pasca-crop dilewati karena galat ringan: ' + String(verifyErr && (verifyErr.detail || verifyErr.message || verifyErr)),
        });
      }
    }

    const afterCapture = await captureRectCanvas(stageRect);
    const visualChangeRatio = computeCanvasSampleDiff(beforeCapture.canvas, afterCapture.canvas, safeHeightRatio);
    const finalGeom = currentGeom;
    const finalFrameRect = getCropFrameRect() ? roundRect(getCropFrameRect()) : null;
    const aspectErrorPct =
      expectedAspect > 0 && finalGeom.aspect > 0
        ? Number(((Math.abs(finalGeom.aspect - expectedAspect) / expectedAspect) * 100).toFixed(1))
        : null;

    const finalVisualClean = pass2Applied
      ? (pass2Registration && pass2Registration.matched
          ? pass2Registration.aligned
          : Boolean(!pass2VisualCheck || pass2VisualCheck.clean))
      : pass1Registration && pass1Registration.matched
        ? pass1Registration.aligned
        : visionVerifyResult && visionVerifyResult.ok
          ? Boolean(visionVerifyResult.cropClean)
          : Boolean(!pass1VisualCheck || pass1VisualCheck.clean);

    await window.PhotoClipperLogger.appendLog({
      runId,
      level: allNeededHandlesMoved ? 'SUCCESS' : anyHandleMoved ? 'WARN' : 'ERROR',
      stage: 'CROP_DRAG',
      errorCode: !anyHandleMoved && (tlNeeded || brActuallyNeeded) ? 'ERR_CROP_DRAG_NO_EFFECT' : undefined,
      message: allNeededHandlesMoved
        ? 'Bingkai crop terverifikasi DOM & NCC (rasio ' + g1.aspect + ' → ' + finalGeom.aspect + ', target ' + expectedAspect +
          (snappedRatioInfo && snappedRatioInfo.snapped ? ' [' + snappedRatioInfo.matchedLabel + ']' : '') +
          ', selisih ' + aspectErrorPct + '%, tahap=' + (pass2Applied ? 2 : 1) + ', bersih=' + finalVisualClean + ').'
        : partialCrop
          ? 'Sebagian tuas crop bergeser (atas=' + tlMoved + ', bawah=' + brMoved + '; rasio ' + g1.aspect + ' → ' + finalGeom.aspect + ').'
          : 'Tidak ada tuas crop Google Photos yang bergeser secara terukur (atas=' + tlMoved + ', bawah=' + brMoved + ').',
      details: {
        tlNeeded,
        brNeeded: brActuallyNeeded,
        tlMoved,
        brMoved,
        allNeededHandlesMoved,
        partialCrop,
        closedLoopSource: pass1.closedLoopSource,
        snappedRatioInfo,
        pass1Registration,
        pass2Registration,
        pass2Applied,
        finalVisualClean,
        pass1VisualCheck,
        visionVerifyResult,
        pass2VisualCheck,
        aspectProgression: {
          before: g1.aspect,
          afterTL: pass1.geomAfterTL.aspect,
          afterPass1: pass1.geom.aspect,
          afterFinal: finalGeom.aspect,
          expected: expectedAspect,
          pass1AspectErrorPct,
          aspectErrorPct,
        },
        visualChangeRatio,
        frameRectAfter: finalFrameRect,
        handlesAfterTL: pass1.handlesAfterTL,
        grabHandlesAfter: currentHandles.info,
        stepsLog,
      },
    });

    if ((tlNeeded || brActuallyNeeded) && !anyHandleMoved) {
      throw {
        code: 'ERR_CROP_DRAG_NO_EFFECT',
        title: 'Bingkai Crop Tidak Bergeser di Editor',
        detail: 'Tuas pangkas Google Photos tidak berubah posisi setelah percobaan geser (rasio tetap ' + g1.aspect + ').',
        recovery: 'Pastikan tab Google Photos sedang aktif/fokus lalu coba ulang, atau ekspor log debug (.json) untuk dianalisis.',
      };
    }

    return {
      visualChangeRatio,
      tlNeeded,
      brNeeded: brActuallyNeeded,
      tlMoved,
      brMoved,
      allNeededHandlesMoved,
      partialCrop,
      closedLoopSource: pass1.closedLoopSource,
      aspectBefore: g1.aspect,
      aspectAfter: finalGeom.aspect,
      expectedAspect,
      aspectErrorPct,
      snappedRatioInfo,
      pass1Registration,
      pass2Registration,
      finalFrameRect,
      pass2Applied,
      finalVisualClean,
      pass1VisualCheck,
      visionVerifyResult,
      pass2VisualCheck,
      stepsLog,
      grabHandlesAfter: currentHandles.info,
    };
  }

  // References to floating badge updaters (set when badge mounts)
  let updateFloatingBadgeState = () => {};
  let updateFloatingBadgeCopiedDesc = () => {};

  async function runWorkflow(mode = 'crop_and_describe') {
    if (isRunning) {
      return {
        ok: false,
        error: {
          code: 'ERR_ABORTED',
          title: 'Proses Sedang Berjalan',
          detail: 'Tunggu proses PhotoClipper sebelumnya selesai terlebih dahulu.',
        },
      };
    }
    isRunning = true;
    const startedAt = Date.now();
    const runId = 'run_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 5);
    const timeline = [];
    const markStep = (step, detail) => {
      timeline.push({ step, atMs: Date.now() - startedAt, detail });
    };

    const isCropOnly = mode === 'crop_only';
    const isDescribeOnly = mode === 'describe_only';
    const needsCrop = mode === 'crop_and_describe' || isCropOnly;
    const needsDesc = mode === 'crop_and_describe' || isDescribeOnly;
    const engine = activeEngine || 'auto';

    try {
      const preSnap = collectDomDiagnosticSnapshot('workflow_start_' + mode);
      markStep('start', { mode, engine, autoCopyDescription, pathname: window.location.pathname, isInEditCanvas: preSnap.isInEditCanvas });
      await window.PhotoClipperLogger.appendLog({
        runId,
        level: 'INFO',
        stage: 'CAPTURE',
        message: 'Memulai alur "' + mode + '" (mesin=' + engine + ') [' + runId + '] pada ' + window.location.pathname,
        details: { engine, autoCopyDescription, ...preSnap },
      });

      if (!isSinglePhotoPage()) {
        throw {
          code: 'ERR_NOT_GOOGLE_PHOTOS',
          title: 'Bukan Halaman Foto Google Photos',
          detail: 'Buka satu foto screenshot secara penuh di photos.google.com/photo/... (saat ini: ' + window.location.pathname + ')',
          recovery: 'Klik salah satu foto screenshot di galeri Google Photos terlebih dahulu.',
        };
      }

      const buildPreprocessedOcrStripDataUrl = (canvasEl, roi, theme) => {
        const sw = Math.max(12, Math.round(roi.width * canvasEl.width));
        const sh = Math.max(10, Math.round(roi.height * canvasEl.height));
        const sx = Math.max(0, Math.min(canvasEl.width - sw, Math.round(roi.x * canvasEl.width)));
        const sy = Math.max(0, Math.min(canvasEl.height - sh, Math.round(roi.y * canvasEl.height)));
        const scale = sh < 45 ? 3 : 2.2;
        const pad = 14;
        const dw = Math.round(sw * scale);
        const dh = Math.round(sh * scale);

        const out = document.createElement('canvas');
        out.width = dw + pad * 2;
        out.height = dh + pad * 2;
        const octx = out.getContext('2d', { willReadFrequently: true });
        octx.fillStyle = '#ffffff';
        octx.fillRect(0, 0, out.width, out.height);
        octx.imageSmoothingEnabled = true;
        octx.imageSmoothingQuality = 'high';
        octx.drawImage(canvasEl, sx, sy, sw, sh, pad, pad, dw, dh);

        const img = octx.getImageData(pad, pad, dw, dh);
        const d = img.data;
        let lumaSum = 0;
        const pxCount = dw * dh;
        for (let i = 0; i < d.length; i += 16) {
          lumaSum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        }
        const meanLuma = lumaSum / Math.max(1, pxCount / 4);
        const shouldInvert = theme === 'dark' || meanLuma < 115;

        for (let i = 0; i < d.length; i += 4) {
          let luma = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
          if (shouldInvert) luma = 255 - luma;
          const stretched = Math.max(0, Math.min(255, (luma - 128) * 1.45 + 135));
          d[i] = stretched;
          d[i + 1] = stretched;
          d[i + 2] = stretched;
          d[i + 3] = 255;
        }
        octx.putImageData(img, pad, pad);
        return { dataUrl: out.toDataURL('image/png'), stripWidth: out.width };
      };

      const runLocalUsernameOcr = async (canvasEl, boxForRoi, localScanInfo, hintObj, currentRunId) => {
        if (!window.PhotoClipperEngine || !window.PhotoClipperEngine.planLocalUsernameRois) {
          return { found: false, platform: 'unknown', accountName: '', formattedDescription: '', source: 'none', rejectedStoriesTray: false, reasoning: 'Engine OCR lokal tidak tersedia.' };
        }
        const rois = window.PhotoClipperEngine.planLocalUsernameRois(boxForRoi);
        if (!rois.length) {
          return { found: false, platform: 'unknown', accountName: '', formattedDescription: '', source: 'none', rejectedStoriesTray: false, reasoning: 'Tidak ada strip header/caption di sekitar foto.' };
        }

        const srcCtx = canvasEl.getContext('2d', { willReadFrequently: true });
        const regionsToSend = [];
        const preRejected = [];

        for (let i = 0; i < rois.length; i++) {
          const roi = rois[i];
          if ((roi.zone === 'post_header' || roi.zone === 'tweet_header') && srcCtx && roi.fullStripY != null && roi.fullStripHeight != null) {
            const sy = Math.max(0, Math.round(roi.fullStripY * canvasEl.height));
            const sh = Math.max(10, Math.min(canvasEl.height - sy, Math.round(roi.fullStripHeight * canvasEl.height)));
            if (sh >= 10 && canvasEl.width >= 60) {
              const stripImg = srcCtx.getImageData(0, sy, canvasEl.width, sh);
              const trayCheck = window.PhotoClipperEngine.detectStoriesTrayInStripRGBA(
                stripImg.data,
                canvasEl.width,
                sh,
                localScanInfo && localScanInfo.bgRgb
              );
              if (trayCheck && trayCheck.isStoriesTray) {
                preRejected.push({ zone: roi.zone, text: '', storiesTrayDetected: true });
                await window.PhotoClipperLogger.appendLog({
                  runId: currentRunId,
                  level: 'INFO',
                  stage: 'DETECT',
                  message: 'Pelindung baris Stories (Lokal): ' + trayCheck.reason,
                  details: trayCheck,
                });
                continue;
              }
            }
          }
          const roiTheme = roi.zone === 'card_overlay_bottom' ? 'dark' : ((localScanInfo && localScanInfo.theme) || 'dark');
          const prep = buildPreprocessedOcrStripDataUrl(canvasEl, roi, roiTheme);
          regionsToSend.push({ zone: roi.zone, dataUrl: prep.dataUrl, stripWidth: prep.stripWidth });
        }

        let ocrResults = [];
        if (regionsToSend.length > 0) {
          const resp = await chrome.runtime.sendMessage({
            type: 'RUN_LOCAL_OCR',
            runId: currentRunId,
            regions: regionsToSend,
          });
          if (resp && resp.ok && Array.isArray(resp.results)) {
            ocrResults = resp.results;
          }
        }

        const parsed = window.PhotoClipperEngine.parseLocalUsernameFromOcr(
          preRejected.concat(ocrResults),
          { platformHint: (hintObj && hintObj.platformHint) || 'unknown' }
        );
        await window.PhotoClipperLogger.appendLog({
          runId: currentRunId,
          level: parsed.found ? 'SUCCESS' : 'INFO',
          stage: 'DETECT',
          message: 'OCR Lokal Username: ' + parsed.reasoning,
          details: {
            found: parsed.found,
            platform: parsed.platform,
            accountName: parsed.accountName,
            formattedDescription: parsed.formattedDescription,
            source: parsed.source,
            rejectedStoriesTray: parsed.rejectedStoriesTray,
            confidence: parsed.confidence,
            rawZones: ocrResults.map((r) => ({ zone: r.zone, text: (r.text || '').trim().slice(0, 120) })),
          },
        });
        return parsed;
      };

      const media = inspectMediaTargets();
      const inEditPath = /\\/edit(\\/|$)/.test(window.location.pathname) || media.isInEditCanvas;

      await chrome.runtime.sendMessage({ type: 'SET_BADGE', status: 'scanning' });
      updateFloatingBadgeState(
        'scanning',
        engine === 'local'
          ? 'Memindai lokal (cepat)...'
          : isCropOnly
            ? 'Memindai area foto...'
            : 'Memindai screenshot...'
      );
      showToast(
        'info',
        'PhotoClipper — Menganalisis...',
        engine === 'local'
          ? 'Mendeteksi batas foto memakai Mesin Lokal (offline)...'
          : isCropOnly
            ? 'Mendeteksi batas foto utama (mode Crop Saja)...'
            : isDescribeOnly
              ? 'Membaca platform & nama akun dari screenshot...'
              : 'Memindai area foto & membaca nama akun...'
      );

      if (!media.best) {
        throw {
          code: 'ERR_NO_PHOTO_ELEMENT',
          title: 'Elemen Foto Tidak Ditemukan',
          detail: 'Tidak ditemukan elemen <img> atau <canvas> foto yang terlihat di layar.',
          recovery: 'Tunggu foto selesai dimuat lalu coba lagi, atau ekspor log debug.',
        };
      }

      // Compute clean capture rect: if already inside /edit, bound tightly by settled grab handles
      // or crop frame (clamped above rotation slider) so the -90..90 rotation dial NEVER corrupts detection!
      let captureSource = 'media_rect';
      let targetRect = media.best.el.getBoundingClientRect();
      if (media.isInEditCanvas) {
        const editHandles = inspectGrabHandles();
        const editGeom = getHandleFrameGeometry(editHandles);
        const editRot = getRotationSliderRect();
        const editFrame = getCropFrameRect();
        if (editGeom.valid) {
          const safeBottom = editRot && editRot.top > editGeom.top + 80 ? Math.min(editGeom.bottom, editRot.top - 4) : editGeom.bottom;
          targetRect = {
            left: editGeom.left,
            top: editGeom.top,
            width: editGeom.width,
            height: Math.max(80, safeBottom - editGeom.top),
          };
          captureSource = 'edit_grab_handles_exact';
        } else if (editFrame) {
          const safeBottom = editRot && editRot.top > editFrame.top + 80 ? Math.min(editFrame.bottom, editRot.top - 4) : editFrame.bottom;
          targetRect = {
            left: editFrame.left,
            top: editFrame.top,
            width: editFrame.width,
            height: Math.max(80, safeBottom - editFrame.top),
          };
          captureSource = 'edit_crop_frame_exact';
        } else if (editRot && editRot.top > targetRect.top + 160) {
          targetRect = {
            left: targetRect.left,
            top: targetRect.top,
            width: targetRect.width,
            height: Math.max(120, editRot.top - targetRect.top - 8),
          };
          captureSource = 'edit_canvas_above_rotation_slider';
        }
      }

      const rawCapture = await captureRectCanvas(targetRect);
      const isDirectLightboxImg = captureSource === 'media_rect' && media.best && media.best.kind === 'img';
      const { photoCanvas, stripped, frameInfo } =
        isDirectLightboxImg || captureSource === 'edit_grab_handles_exact' || captureSource === 'edit_crop_frame_exact'
          ? { photoCanvas: rawCapture.canvas, stripped: false, frameInfo: { found: false, normalized: null } }
          : stripEditorPillarboxIfPresent(rawCapture.canvas);
      const preEditAspectRatio = photoCanvas.width / Math.max(1, photoCanvas.height);

      const ctx = photoCanvas.getContext('2d', { willReadFrequently: true });
      const imgData = ctx.getImageData(0, 0, photoCanvas.width, photoCanvas.height);

      const localResult = window.PhotoClipperEngine.detectPhotoBoundsFromRGBA(
        imgData.data,
        photoCanvas.width,
        photoCanvas.height
      );
      const infoHintRead = await readFileNameHintWithAutoInfoPanel(inEditPath, needsDesc, runId);
      const pageHint = infoHintRead && infoHintRead.hint ? infoHintRead.hint : null;
      markStep('local_detect', {
        captureSource,
        isSocial: localResult.isSocialScreenshot,
        cropBox: localResult.cropBox,
        fileNameHint: pageHint ? { fileName: pageHint.fileName, platformHint: pageHint.platformHint, appLabel: pageHint.appLabel } : null,
      });

      await window.PhotoClipperLogger.appendLog({
        runId,
        level: 'STEP',
        stage: 'DETECT',
        message: 'Pemindaian lokal selesai (' + captureSource + ', isSocial=' + localResult.isSocialScreenshot + ', tema=' + localResult.theme + ', rasio=' + preEditAspectRatio.toFixed(3) + ').',
        details: {
          engine,
          captureSource,
          selectedMedia: {
            kind: media.best.kind,
            ariaLabel: media.best.ariaLabel,
            rect: media.best.rect,
            score: media.best.score,
            inTopStack: media.best.inTopStack,
            centerDist: media.best.centerDist,
          },
          capturedSize: { w: rawCapture.canvas.width, h: rawCapture.canvas.height },
          pillarboxStripped: stripped,
          editorFrameRect: frameInfo.normalized,
          analyzedPhotoSize: { w: photoCanvas.width, h: photoCanvas.height },
          localResult,
          pageHint,
        },
      });

      let finalPlatform = (pageHint && pageHint.platformHint) || 'unknown';
      let sourceApp = 'unknown';
      let finalDescription = null;
      let finalCropBox = localResult.cropBox;
      let cropBoxSource = 'local_pixel_detector';
      let apiErrorSummary = null;
      let isApiServerOrNetworkErr = false;
      let alreadyCleanPhoto = false;
      let plainPhotoFallback = false;

      const hasUsableLocalBox = Boolean(
        localResult &&
        localResult.cropBox &&
        localResult.cropBox.width >= 0.2 &&
        localResult.cropBox.height >= 0.2 &&
        (localResult.hasTrimmableBorder ||
          (localResult.cropBox.width * localResult.cropBox.height <= 0.975 &&
            ((localResult.topBarRatio || 0) + (localResult.bottomBarRatio || 0) >= 0.03 ||
              (1 - localResult.cropBox.width) >= 0.03)))
      );

      if (engine === 'local') {
        markStep('vision_api', { skipped: true, reason: 'local_engine_selected' });
        await window.PhotoClipperLogger.appendLog({
          runId,
          level: 'INFO',
          stage: 'DETECT',
          message: 'Mesin deteksi diatur ke Lokal (offline) — memindai batas foto & OCR username lokal tanpa API.',
          details: { hasUsableLocalBox, hasTrimmableBorder: Boolean(localResult.hasTrimmableBorder), localCropBox: localResult.cropBox },
        });
        if (needsCrop && !hasUsableLocalBox) {
          alreadyCleanPhoto = true;
          plainPhotoFallback = true;
          finalCropBox = { x: 0, y: 0, width: 1, height: 1 };
          cropBoxSource = 'local_plain_photo_clean';
          await window.PhotoClipperLogger.appendLog({
            runId,
            level: 'INFO',
            stage: 'DETECT',
            message: 'Pemindai lokal tidak menemukan bilah UI/tepi yang perlu dipotong; melanjutkan dengan prosedur foto biasa yang sudah utuh.',
            details: { reasoning: localResult.reasoning },
          });
        }
        if (needsDesc) {
          updateFloatingBadgeState('scanning', 'OCR username lokal (offline)...');
          const boxForOcr = hasUsableLocalBox ? localResult.cropBox : { x: 0, y: 0, width: 1, height: 1 };
          const localOcr = await runLocalUsernameOcr(photoCanvas, boxForOcr, localResult, pageHint, runId);
          markStep('local_ocr', {
            found: localOcr.found,
            source: localOcr.source,
            rejectedStoriesTray: localOcr.rejectedStoriesTray,
            description: localOcr.formattedDescription,
          });
          if (localOcr.found && localOcr.formattedDescription) {
            finalPlatform = localOcr.platform || finalPlatform;
            sourceApp = 'local_ocr_' + (localOcr.source || 'header');
            finalDescription = localOcr.formattedDescription;
            plainPhotoFallback = false;
          } else {
            plainPhotoFallback = true;
          }
        }
      } else {
        // Downscale image to max 720px JPEG 0.78 for fast Vision API response (~18-28KB)
        const visionPayload = prepareImageForVisionApi(photoCanvas, 720, 0.78);
        const apiTimeoutMs = isCropOnly ? 14000 : 28000;
        const apiResp = await chrome.runtime.sendMessage({
          type: 'ANALYZE_SCREENSHOT_API',
          runId,
          imageBase64: visionPayload.base64,
          mimeType: 'image/jpeg',
          mode,
          fileNameHint: pageHint || undefined,
          timeoutMs: apiTimeoutMs,
        });
        markStep('vision_api', {
          ok: Boolean(apiResp && apiResp.ok),
          payloadKB: visionPayload.payloadKB,
          visionSize: visionPayload.visionSize,
          model: apiResp && apiResp.data && apiResp.data.modelUsed,
          sourceApp: apiResp && apiResp.data && apiResp.data.sourceApp,
          usernameSource: apiResp && apiResp.data && apiResp.data.usernameSource,
          alreadyClean: Boolean(apiResp && apiResp.data && apiResp.data.alreadyClean),
          plainPhotoFallback: Boolean(apiResp && apiResp.data && apiResp.data.plainPhotoFallback),
          error: apiResp && !apiResp.ok ? apiResp.error : undefined,
        });

        if (apiResp && apiResp.ok && apiResp.data) {
          finalPlatform = apiResp.data.platform || finalPlatform;
          sourceApp = apiResp.data.sourceApp || finalPlatform || 'unknown';
          if (needsDesc && apiResp.data.formattedDescription) {
            finalDescription = apiResp.data.formattedDescription;
          }
          alreadyCleanPhoto = Boolean(apiResp.data.alreadyClean);
          plainPhotoFallback = Boolean(
            apiResp.data.plainPhotoFallback ||
            apiResp.data.platform === 'unknown' ||
            (needsDesc && !finalDescription)
          );

          if (apiResp.data.cropBox && apiResp.data.cropBoxValid !== false) {
            finalCropBox = apiResp.data.cropBox;
            cropBoxSource = 'gemini_vision_' + (apiResp.data.modelUsed || 'api');
          } else if (alreadyCleanPhoto) {
            finalCropBox = { x: 0, y: 0, width: 1, height: 1 };
            cropBoxSource = 'vision_already_clean';
          } else if (hasUsableLocalBox) {
            finalCropBox = localResult.cropBox;
            cropBoxSource = 'local_pixel_detector';
            await window.PhotoClipperLogger.appendLog({
              runId,
              level: 'WARN',
              stage: 'DETECT',
              message: 'Koordinat crop dari Vision tidak valid (' + (apiResp.data.cropBoxError || 'unknown') + '); memakai deteksi piksel lokal.',
              details: { rawVisionBox: apiResp.data.rawVisionBox, fallbackCropBox: localResult.cropBox },
            });
          } else if (needsCrop) {
            alreadyCleanPhoto = true;
            plainPhotoFallback = true;
            finalCropBox = { x: 0, y: 0, width: 1, height: 1 };
            cropBoxSource = 'plain_photo_clean_fallback';
            await window.PhotoClipperLogger.appendLog({
              runId,
              level: 'INFO',
              stage: 'DETECT',
              message: 'Tidak terdeteksi bilah UI yang perlu dipotong (foto biasa / mode clear); tidak ada area yang perlu digeser.',
              details: { sourceApp, platform: finalPlatform, cropBoxError: apiResp.data.cropBoxError },
            });
          }
        } else {
          apiErrorSummary = (apiResp && apiResp.error) || 'API Vision tidak mengembalikan data.';
          const httpStatus = apiResp && apiResp.diagnostics && apiResp.diagnostics.httpStatus;
          isApiServerOrNetworkErr = Boolean(
            !apiResp ||
            apiResp.authBlocked ||
            apiResp.timeout ||
            (typeof httpStatus === 'number' && httpStatus >= 500) ||
            (apiResp.diagnostics && apiResp.diagnostics.networkError)
          );

          if (engine === 'gemini') {
            throw {
              code: 'ERR_NETWORK_API',
              title: apiResp && apiResp.authBlocked
                ? 'Layanan Analisis Vision Memerlukan Akses'
                : 'Gemini Vision API Gagal / Sibuk',
              detail: apiErrorSummary,
              recovery: 'Coba ulang sebentar lagi, atau ubah Mesin Deteksi ke "Auto" / "Lokal" di badge melayang.',
            };
          }

          // Engine === 'auto': offline OCR username fallback whenever Vision API is unreachable!
          if (needsDesc) {
            updateFloatingBadgeState('scanning', 'Vision sibuk · OCR username lokal...');
            const boxForOcr = hasUsableLocalBox ? localResult.cropBox : { x: 0, y: 0, width: 1, height: 1 };
            const localOcr = await runLocalUsernameOcr(photoCanvas, boxForOcr, localResult, pageHint, runId);
            markStep('local_ocr_fallback', {
              found: localOcr.found,
              source: localOcr.source,
              rejectedStoriesTray: localOcr.rejectedStoriesTray,
              description: localOcr.formattedDescription,
            });
            if (localOcr.found && localOcr.formattedDescription) {
              finalPlatform = localOcr.platform || finalPlatform;
              sourceApp = 'local_ocr_fallback_' + (localOcr.source || 'header');
              finalDescription = localOcr.formattedDescription;
            }
          }

          if (needsCrop && hasUsableLocalBox) {
            cropBoxSource = 'local_fallback_after_api_error';
            plainPhotoFallback = !finalDescription;
            await window.PhotoClipperLogger.appendLog({
              runId,
              level: 'WARN',
              stage: 'DETECT',
              message: 'Vision API gagal (' + apiErrorSummary + '); beralih otomatis ke deteksi batas piksel & OCR lokal.',
              details: { localCropBox: localResult.cropBox, finalDescription, httpStatus },
            });
          } else if (needsCrop && !isApiServerOrNetworkErr) {
            alreadyCleanPhoto = true;
            plainPhotoFallback = !finalDescription;
            finalCropBox = { x: 0, y: 0, width: 1, height: 1 };
            cropBoxSource = 'plain_photo_fallback_after_api';
            await window.PhotoClipperLogger.appendLog({
              runId,
              level: 'INFO',
              stage: 'DETECT',
              message: 'Tidak ada teks/bingkai sosmed terdeteksi; melanjutkan dengan prosedur foto biasa yang sudah utuh.',
              details: { apiErrorSummary, localReasoning: localResult.reasoning },
            });
          } else if (isDescribeOnly) {
            if (!finalDescription) {
              throw {
                code: isApiServerOrNetworkErr ? 'ERR_NETWORK_API' : 'ERR_NOT_SOCIAL_SCREENSHOT',
                title: apiResp && apiResp.authBlocked
                  ? 'Layanan Analisis Vision Memerlukan Akses'
                  : apiResp && apiResp.timeout
                    ? 'Server Vision Tidak Merespons Tepat Waktu'
                    : isApiServerOrNetworkErr
                      ? 'Server Gemini Vision Sedang Sibuk & OCR Lokal Tidak Menemukan Username'
                      : 'Username / Nama Akun Tidak Terdeteksi',
                detail: apiErrorSummary + ' | Lokal: ' + localResult.reasoning,
                recovery: isApiServerOrNetworkErr
                  ? 'Coba ulang sebentar lagi atau periksa koneksi endpoint di Opsi.'
                  : 'Pastikan teks username Instagram, TikTok, atau nama akun Facebook terlihat pada header postingan utama.',
              };
            }
          } else {
            throw {
              code: 'ERR_NETWORK_API',
              title: apiResp && apiResp.authBlocked
                ? 'Layanan Analisis Vision Memerlukan Akses'
                : apiResp && apiResp.timeout
                  ? 'Server Vision Tidak Merespons Tepat Waktu'
                  : 'Server Gemini Vision Sedang Sibuk (HTTP ' + (httpStatus || 'ERR') + ')',
              detail: apiErrorSummary + ' | Lokal: ' + localResult.reasoning,
              recovery: 'Coba ulang sebentar lagi atau ubah Mesin ke "Lokal" di badge melayang untuk crop & OCR offline.',
            };
          }
        }
      }

      if (needsCrop && !alreadyCleanPhoto && (!finalCropBox || finalCropBox.width < 0.15 || finalCropBox.height < 0.15)) {
        throw {
          code: 'ERR_CROP_BOUNDS_INVALID',
          title: 'Area Foto Terlalu Kecil atau Tidak Valid',
          detail: 'Koordinat crop yang terdeteksi berada di luar batas aman.',
          recovery: 'Coba lagi pada screenshot yang menampilkan foto utama secara jelas.',
        };
      }

      // Full-bleed horizontal guard: prevent minor Vision left/right jitter (<=3%) from pinching
      // edge-to-edge mobile screenshots and triggering unwanted slight zoom in Google Photos.
      if (
        needsCrop &&
        !alreadyCleanPhoto &&
        hasUsableLocalBox &&
        localResult.cropBox.x <= 0.005 &&
        localResult.cropBox.width >= 0.99
      ) {
        const rightMarginGuard = Math.max(0, 1 - (finalCropBox.x + finalCropBox.width));
        if (finalCropBox.x <= 0.03 && rightMarginGuard <= 0.03 && (finalCropBox.x > 0 || finalCropBox.width < 1)) {
          finalCropBox = {
            ...finalCropBox,
            x: 0,
            width: 1,
          };
          markStep('full_bleed_horizontal_guard', { clampedToFullWidth: true });
        }
      }

      // Capture raw detection box before ratio-snap & Pillar 1 pre-drag snap for stage-blame telemetry
      const rawDetectionBoxForTrace = finalCropBox ? { ...finalCropBox } : null;

      // Snap detected crop box cleanly to standard Google Photos aspect ratio (16:9, 9:16, 5:4, 4:5, 4:3, 3:4, 3:2, 2:3, 1:1)
      let snappedRatioInfo = null;
      let afterRatioSnapBoxForTrace = null;
      if (needsCrop && !alreadyCleanPhoto && snapStandardRatio && window.PhotoClipperEngine.snapCropBoxToStandardAspectRatio) {
        const beforeSnapBox = { ...finalCropBox };
        snappedRatioInfo = window.PhotoClipperEngine.snapCropBoxToStandardAspectRatio(
          finalCropBox,
          preEditAspectRatio,
          { localCropBox: hasUsableLocalBox ? localResult.cropBox : null }
        );
        if (snappedRatioInfo.snapped) {
          finalCropBox = snappedRatioInfo.cropBox;
          afterRatioSnapBoxForTrace = { ...finalCropBox };
          markStep('snap_standard_ratio', {
            matched: snappedRatioInfo.matchedLabel,
            rawAspect: snappedRatioInfo.rawAspect,
            finalAspect: snappedRatioInfo.finalAspect,
            errorBeforePct: snappedRatioInfo.errorBeforePct,
          });
          await window.PhotoClipperLogger.appendLog({
            runId,
            level: 'STEP',
            stage: 'DETECT',
            message:
              'Rasio foto mendekati standar ' + snappedRatioInfo.matchedLabel +
              ' (mentah ' + snappedRatioInfo.rawAspect + ' → ' + snappedRatioInfo.finalAspect +
              ', selisih awal ' + snappedRatioInfo.errorBeforePct + '%). Menyesuaikan bingkai ke rasio standar.',
            details: { beforeSnapBox, snappedRatioInfo },
          });
        }
      }

      // PILLAR 1: Pre-Drag Clean-Image Boundary Snapping directly on un-dimmed photoCanvas BEFORE Edit mode!
      let preDragRefinement = null;
      let afterPreSnapBoxForTrace = null;
      if (needsCrop && !alreadyCleanPhoto && window.PhotoClipperEngine.refineCropBoxOnOriginalRGBA) {
        const beforePreRefine = { ...finalCropBox };
        preDragRefinement = window.PhotoClipperEngine.refineCropBoxOnOriginalRGBA(
          imgData.data,
          photoCanvas.width,
          photoCanvas.height,
          finalCropBox,
          {
            origBgRgb: localResult && localResult.bgRgb,
            localCropBox: hasUsableLocalBox ? localResult.cropBox : null,
          }
        );
        if (preDragRefinement && preDragRefinement.refined) {
          finalCropBox = preDragRefinement.cropBox;
          afterPreSnapBoxForTrace = { ...finalCropBox };
          markStep('pre_drag_boundary_snap', {
            snappedEdges: preDragRefinement.snappedEdges,
            commentPillSnapped: preDragRefinement.commentPillSnapped,
            deltas: preDragRefinement.deltas,
          });
          await window.PhotoClipperLogger.appendLog({
            runId,
            level: 'STEP',
            stage: 'DETECT',
            message: preDragRefinement.reasoning,
            details: { beforePreRefine, preDragRefinement },
          });
        }
      }

      await chrome.runtime.sendMessage({ type: 'SET_BADGE', status: 'running' });
      updateFloatingBadgeState(
        'running',
        alreadyCleanPhoto
          ? 'Foto sudah utuh (prosedur foto biasa)...'
          : snappedRatioInfo && snappedRatioInfo.snapped
            ? 'Menggeser bingkai (' + snappedRatioInfo.matchedLabel + ')...'
            : isCropOnly || plainPhotoFallback
              ? 'Menggeser bingkai crop...'
              : 'Menerapkan ke Google Photos...'
      );

      let copiedToClipboard = false;
      let wroteDescription = false;

      if (needsDesc) {
        if (finalDescription) {
          updateFloatingBadgeCopiedDesc(finalDescription);
          if (autoCopyDescription) {
            copiedToClipboard = await copyTextToClipboard(finalDescription);
            markStep('clipboard_copy', { copied: copiedToClipboard, description: finalDescription });
          }

          if (inEditPath) {
            // In Google Photos /edit mode, the Info/Description field is hidden — clipboard copy IS the primary delivery!
            if (!copiedToClipboard) {
              copiedToClipboard = await copyTextToClipboard(finalDescription);
            }
            await window.PhotoClipperLogger.appendLog({
              runId,
              level: 'SUCCESS',
              stage: 'DESCRIPTION',
              message: copiedToClipboard
                ? 'Mode Edit aktif: deskripsi "' + finalDescription + '" otomatis disalin ke clipboard (tempel Ctrl+V setelah Simpan).'
                : 'Mode Edit aktif: deskripsi "' + finalDescription + '" terdeteksi (klik tombol Salin di badge melayang).',
              details: { detectedDescription: finalDescription, copiedToClipboard, inEditPath: true },
            });
          } else {
            try {
              await fillGooglePhotosDescription(finalDescription, runId);
              wroteDescription = true;
              markStep('fill_description', { description: finalDescription });
            } catch (descErr) {
              if (!copiedToClipboard) {
                copiedToClipboard = await copyTextToClipboard(finalDescription);
              }
              await window.PhotoClipperLogger.appendLog({
                runId,
                level: 'WARN',
                stage: 'DESCRIPTION',
                message: 'Kolom deskripsi tidak dapat ditulis langsung; teks "' + finalDescription + '" sudah disalin ke clipboard (copied=' + copiedToClipboard + ').',
                details: { error: descErr && (descErr.detail || descErr.message || String(descErr)), copiedToClipboard },
              });
              if (isDescribeOnly && !copiedToClipboard) {
                throw descErr;
              }
            }
          }
        } else if (isDescribeOnly) {
          throw {
            code: isApiServerOrNetworkErr ? 'ERR_NETWORK_API' : 'ERR_USERNAME_NOT_FOUND',
            title: isApiServerOrNetworkErr ? 'Server Vision Sedang Sibuk' : 'Username / Nama Akun Tidak Terbaca',
            detail: apiErrorSummary || 'Gambar ini tidak menampilkan username Instagram, TikTok, atau nama akun Facebook yang jelas.',
            recovery: isApiServerOrNetworkErr
              ? 'Coba ulang beberapa detik lagi.'
              : 'Untuk screenshot tanpa teks/username (misalnya TikTok Clear Mode atau foto biasa), gunakan Crop & Deskripsi atau Crop Saja.',
          };
        } else {
          // Graceful plain-photo fallback: NEVER fail crop workflows when text/username is absent!
          plainPhotoFallback = true;
          await window.PhotoClipperLogger.appendLog({
            runId,
            level: 'INFO',
            stage: 'DESCRIPTION',
            message: 'Tidak ada teks/username sosmed terdeteksi; melanjutkan crop dengan prosedur foto biasa.',
            details: { platform: finalPlatform, sourceApp, engine, apiErrorSummary },
          });
        }
      }

      let dragResult = null;
      if (needsCrop) {
        const maxTrimMargin = Math.max(
          finalCropBox.x,
          finalCropBox.y,
          Math.max(0, 1 - (finalCropBox.x + finalCropBox.width)),
          Math.max(0, 1 - (finalCropBox.y + finalCropBox.height))
        );
        if (alreadyCleanPhoto || maxTrimMargin < 0.012) {
          dragResult = {
            skippedAlreadyClean: true,
            tlNeeded: false,
            brNeeded: false,
            tlMoved: false,
            brMoved: false,
            partialCrop: false,
            finalVisualClean: true,
            pass2Applied: false,
            aspectErrorPct: null,
          };
          markStep('crop_drag', { skippedAlreadyClean: true, maxTrimMargin: Number(maxTrimMargin.toFixed(4)) });
          await window.PhotoClipperLogger.appendLog({
            runId,
            level: 'INFO',
            stage: 'CROP_DRAG',
            message: 'Foto sudah utuh tanpa bilah UI yang perlu dipotong (prosedur foto biasa).',
            details: { finalCropBox, maxTrimMargin: Number(maxTrimMargin.toFixed(4)), sourceApp },
          });
        } else {
          dragResult = await applyInPlaceGooglePhotosCrop(finalCropBox, preEditAspectRatio, runId, {
            engine,
            snappedRatioInfo,
            origBgRgb: localResult && localResult.bgRgb,
            origPhotoCanvas: photoCanvas,
            visualVerifyCrop,
          });
          markStep('crop_drag', {
            tlMoved: dragResult.tlMoved,
            brMoved: dragResult.brMoved,
            partialCrop: dragResult.partialCrop,
            aspectAfter: dragResult.aspectAfter,
            expectedAspect: dragResult.expectedAspect,
            aspectErrorPct: dragResult.aspectErrorPct,
            pass2Applied: dragResult.pass2Applied,
            finalVisualClean: dragResult.finalVisualClean,
          });
        }
      }

      const elapsed = Date.now() - startedAt;
      const hadPartialCrop = Boolean(needsCrop && dragResult && dragResult.partialCrop);

      const stageTraceForFeedback = {
        rawLocalBox: hasUsableLocalBox ? localResult.cropBox : null,
        rawDetectionBox: rawDetectionBoxForTrace,
        afterRatioSnapBox: afterRatioSnapBoxForTrace,
        afterPreSnapBox: afterPreSnapBoxForTrace,
        finalTargetBox: finalCropBox ? { ...finalCropBox } : null,
        pass1ActualBox: dragResult && dragResult.pass1Registration && dragResult.pass1Registration.matched
          ? dragResult.pass1Registration.actualBox
          : null,
        pass2ActualBox: dragResult && dragResult.pass2Registration && dragResult.pass2Registration.matched
          ? dragResult.pass2Registration.actualBox
          : null,
      };
      const extensionActualBox =
        stageTraceForFeedback.pass2ActualBox ||
        stageTraceForFeedback.pass1ActualBox ||
        stageTraceForFeedback.finalTargetBox ||
        { x: 0, y: 0, width: 1, height: 1 };

      if (needsCrop && dragResult && !dragResult.skippedAlreadyClean && photoCanvas) {
        lastCropSession = {
          runId,
          origPhotoCanvas: photoCanvas,
          stageTrace: stageTraceForFeedback,
          extensionActualBox,
          lastFrameRect: dragResult.finalFrameRect || null,
          meta: {
            fileName: pageHint && pageHint.fileName ? pageHint.fileName : undefined,
            sourceApp,
            platform: finalPlatform,
            engine,
            mode,
            cropBoxSource,
            theme: localResult && localResult.theme,
            origBgRgb: localResult && localResult.bgRgb,
            imageWidth: photoCanvas.width,
            imageHeight: photoCanvas.height,
          },
        };
      }

      const dislikeActions =
        needsCrop && dragResult && !dragResult.skippedAlreadyClean && lastCropSession
          ? [
              {
                label: '👎 Kurang Pas',
                variant: 'danger',
                onClick: () => openFeedbackCorrectionBar(lastCropSession),
              },
            ]
          : [];

      if (hadPartialCrop) {
        const warnSummary =
          'Sebagian sisi bingkai crop belum bergeser penuh (atas=' +
          (dragResult.tlMoved ? 'OK' : 'belum') +
          ', bawah=' +
          (dragResult.brMoved ? 'OK' : 'belum') +
          ')';

        await chrome.runtime.sendMessage({ type: 'SET_BADGE', status: 'error', title: 'Perhatian: ' + warnSummary });
        updateFloatingBadgeState('error', warnSummary);
        await window.PhotoClipperLogger.appendLog({
          runId,
          level: 'WARN',
          stage: 'BADGE',
          durationMs: elapsed,
          message: 'Proses selesai dengan peringatan (' + elapsed + 'ms): ' + warnSummary,
          details: { logMode: 'full_warning', mode, engine, cropBoxSource, sourceApp, plainPhotoFallback, snappedRatioInfo, platform: finalPlatform, description: finalDescription, copiedToClipboard, wroteDescription, cropBox: finalCropBox, stageTrace: stageTraceForFeedback, dragResult, timeline },
        });
        showToast(
          'warn',
          'PhotoClipper — Perlu Pemeriksaan',
          warnSummary,
          'Periksa bingkai di layar atau klik Kurang Pas untuk mencatat koreksi manual.',
          { actions: dislikeActions }
        );
        return {
          ok: false,
          warning: true,
          description: finalDescription,
          copiedToClipboard,
          error: {
            code: 'ERR_CROP_DRAG_NO_EFFECT',
            title: 'Selesai dengan Peringatan',
            detail: warnSummary,
          },
        };
      }

      const ratioTag = snappedRatioInfo && snappedRatioInfo.snapped ? 'Rasio ' + snappedRatioInfo.matchedLabel : '';
      const verifyTag =
        dragResult && !dragResult.skippedAlreadyClean && visualVerifyCrop
          ? dragResult.pass2Applied
            ? 'Verifikasi visual rapi (2 tahap)'
            : dragResult.finalVisualClean
              ? 'Verifikasi visual bersih'
              : 'Verifikasi visual selesai'
          : '';
      const accTag = dragResult && dragResult.aspectErrorPct != null ? 'selisih ' + dragResult.aspectErrorPct + '%' : '';
      const cropMetaParts = [ratioTag, verifyTag, accTag].filter(Boolean);
      const cropMetaStr = cropMetaParts.length ? ' (' + cropMetaParts.join(' · ') + ')' : '';

      let successSummary = '';
      if (dragResult && dragResult.skippedAlreadyClean) {
        successSummary = finalDescription
          ? 'Foto sudah utuh tanpa bilah UI · ' +
            (wroteDescription ? 'Deskripsi "' + finalDescription + '" ditulis.' : 'Disalin ke clipboard: "' + finalDescription + '".')
          : 'Foto sudah utuh tanpa bilah UI yang perlu dipotong (prosedur foto biasa).';
      } else if (isCropOnly) {
        successSummary = 'Bingkai crop terverifikasi' + cropMetaStr + '.';
      } else if (isDescribeOnly) {
        successSummary = wroteDescription
          ? 'Deskripsi "' + finalDescription + '" ditulis' + (copiedToClipboard ? ' & disalin ke clipboard.' : '.')
          : 'Disalin ke clipboard: "' + finalDescription + '" — tekan Ctrl+V di kolom Deskripsi setelah keluar dari Edit.';
      } else if (engine === 'local' && !finalDescription) {
        successSummary = 'Bingkai crop terverifikasi via Mesin Lokal (tanpa username)' + cropMetaStr + '.';
      } else if (!finalDescription || plainPhotoFallback) {
        successSummary = 'Bingkai crop terverifikasi (prosedur foto biasa · tanpa username)' + cropMetaStr + '.';
      } else if (wroteDescription) {
        successSummary = 'Deskripsi "' + finalDescription + '" ditulis' + (copiedToClipboard ? ' & disalin' : '') + ' · Crop terverifikasi' + (engine === 'local' ? ' (Lokal)' : '') + cropMetaStr + '.';
      } else {
        successSummary = 'Crop terverifikasi' + (engine === 'local' ? ' (Lokal)' : '') + cropMetaStr + ' · Disalin ke clipboard: "' + finalDescription + '" (Ctrl+V setelah Simpan).';
      }

      await chrome.runtime.sendMessage({
        type: 'SET_BADGE',
        status: 'success',
        title: 'Selesai: ' + successSummary,
      });
      updateFloatingBadgeState('success', successSummary);

      // Preserve the complete forensic bundle in memory on lastCropSession so if the user
      // clicks "👎 Kurang Pas" after a clean run, 100% of unique diagnostics are saved with FEEDBACK
      // (deduplicating fields already held on dragResult so exported feedback JSON stays clean & lean).
      const fullRunLogsBeforeCompact = window.PhotoClipperLogger.getRunLogs
        ? await window.PhotoClipperLogger.getRunLogs(runId)
        : [];
      const dedupedStepLogs = fullRunLogsBeforeCompact.map((entry) => {
        if (!entry || !entry.details || typeof entry.details !== 'object') return entry;
        const d = { ...entry.details };
        if (dragResult) {
          if (d.stepsLog && dragResult.stepsLog) delete d.stepsLog;
          if (d.grabHandlesAfter && dragResult.grabHandlesAfter) delete d.grabHandlesAfter;
          if (d.pass1Registration && dragResult.pass1Registration) delete d.pass1Registration;
          if (d.pass2Registration && dragResult.pass2Registration) delete d.pass2Registration;
          if (d.snappedRatioInfo && snappedRatioInfo) delete d.snappedRatioInfo;
        }
        if (entry.level !== 'ERROR' && Array.isArray(d.visibleButtons) && d.visibleButtons.length > 12) {
          d.visibleButtons = d.visibleButtons.slice(0, 12);
        }
        return { ...entry, details: d };
      });
      if (lastCropSession && lastCropSession.runId === runId) {
        lastCropSession.fullDiagnostics = {
          mode,
          engine,
          cropBoxSource,
          sourceApp,
          platform: finalPlatform,
          description: finalDescription,
          snappedRatioInfo,
          stageTrace: stageTraceForFeedback,
          dragResult,
          timeline,
          stepLogs: dedupedStepLogs,
        };
      }

      const finalReg = (dragResult && (dragResult.pass2Registration || dragResult.pass1Registration)) || null;
      const compactDetails = {
        logMode: 'compact_success',
        mode,
        engine,
        fileName: pageHint && pageHint.fileName ? pageHint.fileName : undefined,
        platform: finalPlatform,
        sourceApp,
        cropBoxSource,
        description: finalDescription || undefined,
        wroteDescription: Boolean(wroteDescription),
        copiedToClipboard: Boolean(copiedToClipboard),
        alreadyCleanPhoto: Boolean(alreadyCleanPhoto),
        snappedRatio: snappedRatioInfo && snappedRatioInfo.snapped ? snappedRatioInfo.matchedLabel : undefined,
        cropBox: finalCropBox,
        actualBox: extensionActualBox,
        aspectErrorPct: dragResult && dragResult.aspectErrorPct != null ? dragResult.aspectErrorPct : undefined,
        ncc: finalReg && finalReg.matched ? finalReg.ncc : undefined,
        maxEdgeDrift: finalReg && finalReg.matched ? finalReg.maxEdgeDrift : undefined,
        pass2Applied: Boolean(dragResult && dragResult.pass2Applied),
      };

      const compactOutcome = window.PhotoClipperLogger.compactRunLogs
        ? await window.PhotoClipperLogger.compactRunLogs(runId, {
            level: 'SUCCESS',
            stage: 'BADGE',
            durationMs: elapsed,
            message: 'Alur "' + mode + '" berhasil & terverifikasi (' + elapsed + 'ms).',
            details: compactDetails,
          })
        : { compacted: false };

      if (!compactOutcome || !compactOutcome.compacted) {
        // Run had a WARN/ERROR intermediate entry (e.g., API retry or handle recovery) — keep full detail!
        await window.PhotoClipperLogger.appendLog({
          runId,
          level: 'SUCCESS',
          stage: 'BADGE',
          durationMs: elapsed,
          message: 'Alur "' + mode + '" berhasil setelah pemulihan (' + elapsed + 'ms).',
          details: { logMode: 'full_recovered', mode, engine, cropBoxSource, sourceApp, plainPhotoFallback, alreadyCleanPhoto, snappedRatioInfo, platform: finalPlatform, description: finalDescription, copiedToClipboard, wroteDescription, cropBox: finalCropBox, stageTrace: stageTraceForFeedback, dragResult, timeline },
        });
      }

      showToast('success', 'PhotoClipper — Selesai', successSummary, undefined, { actions: dislikeActions });

      setTimeout(() => {
        chrome.runtime.sendMessage({ type: 'SET_BADGE', status: 'idle' });
        updateFloatingBadgeState('idle', 'Siap di Google Photos');
      }, 6500);

      return { ok: true, mode, engine, cropBoxSource, sourceApp, plainPhotoFallback, alreadyCleanPhoto, snappedRatioInfo, description: finalDescription, copiedToClipboard, wroteDescription, cropBox: finalCropBox };
    } catch (err) {
      const code = (err && err.code) || 'ERR_CROP_EDITOR_UNAVAILABLE';
      const title = (err && err.title) || 'Proses Gagal';
      const detail = (err && err.detail) || (err && err.message) || String(err);
      const recovery = (err && err.recovery) || 'Ekspor log debug untuk melihat rincian kegagalan.';

      await chrome.runtime.sendMessage({ type: 'SET_BADGE', status: 'error', title: '[' + code + '] ' + title });
      updateFloatingBadgeState('error', '[' + code + '] ' + title + ' — ' + detail);
      await window.PhotoClipperLogger.appendLog({
        runId,
        level: 'ERROR',
        stage: 'CROP_EDITOR',
        errorCode: code,
        durationMs: Date.now() - startedAt,
        message: title + ' — ' + detail,
        details: { mode, engine, recovery, pathname: window.location.pathname, timeline },
      });
      showToast('error', 'Gagal [' + code + '] — ' + title, detail, recovery);
      return { ok: false, error: { code, title, detail, recovery } };
    } finally {
      isRunning = false;
    }
  }

  async function exportLogsDirectly() {
    const store = await chrome.storage.local.get(['photocropper_gp_logs', 'photocropper_gp_settings']);
    const logs = store.photocropper_gp_logs || [];
    const settings = store.photocropper_gp_settings || {};
    const payload = {
      extension: 'PhotoClipper',
      version: ${JSON.stringify(EXTENSION_VERSION)},
      exportedAt: new Date().toISOString(),
      userAgent: navigator.userAgent,
      settings,
      totalEntries: logs.length,
      summary: {
        errors: logs.filter((l) => l && l.level === 'ERROR').length,
        warnings: logs.filter((l) => l && l.level === 'WARN').length,
        successes: logs.filter((l) => l && l.level === 'SUCCESS').length,
        feedbacks: logs.filter((l) => l && l.stage === 'FEEDBACK').length,
      },
      logs,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'photoclipper-debug-logs.json';
    a.click();
    URL.revokeObjectURL(url);
    showToast('info', 'PhotoClipper — Log Diekspor', logs.length + ' entri log debug diunduh ke photoclipper-debug-logs.json.');
  }

  /**
   * Draggable Floating Lightbox Badge (Shadow DOM)
   * Automatically visible whenever Google Photos photo lightbox (/photo/...) is open.
   * Hover reveals action options (Crop & Deskripsi, Crop Saja, Deskripsi Saja, Diagnosa, Log, Opsi).
   * Drag anywhere on the badge pill to reposition (persisted in chrome.storage.local).
   */
  function initFloatingLightboxBadge() {
    const HOST_ID = 'photoclipper-floating-host';
    const POS_KEY = 'photoclipper_floating_badge_pos';
    let host = document.getElementById(HOST_ID);
    if (host) host.remove();

    host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText = 'position:fixed;z-index:2147483646;top:76px;left:auto;right:20px;display:none;user-select:none;touch-action:none;';
    document.documentElement.appendChild(host);

    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = [
      ':host { all: initial; font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }',
      '.wrap { position: relative; display: inline-flex; flex-direction: column; align-items: flex-end; }',
      '.wrap.align-left { align-items: flex-start; }',
      '.pill {',
      '  display: inline-flex; align-items: center; gap: 8px; padding: 7px 12px 7px 9px;',
      '  background: rgba(15, 23, 42, 0.92); color: #f8fafc; border: 1px solid rgba(148, 163, 184, 0.32);',
      '  border-radius: 999px; cursor: grab; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.42);',
      '  backdrop-filter: blur(10px); transition: border-color 140ms ease, background 140ms ease, transform 120ms ease;',
      '  font-size: 12px; font-weight: 600; letter-spacing: -0.01em; white-space: nowrap;',
      '}',
      '.pill:hover { border-color: rgba(59, 130, 246, 0.75); background: rgba(15, 23, 42, 0.98); }',
      '.pill.dragging { cursor: grabbing; transform: scale(1.03); border-color: #3b82f6; }',
      '.emblem {',
      '  width: 22px; height: 22px; border-radius: 6px; background: #1a73e8; color: #fff;',
      '  display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0;',
      '}',
      '.dot { width: 7px; height: 7px; border-radius: 999px; background: #38bdf8; flex-shrink: 0; }',
      '.dot.scanning, .dot.running { background: #f59e0b; box-shadow: 0 0 0 3px rgba(245, 158, 11, 0.25); }',
      '.dot.success { background: #22c55e; box-shadow: 0 0 0 3px rgba(34, 197, 94, 0.25); }',
      '.dot.error { background: #ef4444; box-shadow: 0 0 0 3px rgba(239, 68, 68, 0.28); }',
      '.status-tag { font-size: 11px; font-weight: 500; color: #cbd5e1; max-width: 110px; overflow: hidden; text-overflow: ellipsis; }',
      '.menu {',
      '  position: absolute; top: calc(100% + 8px); right: 0; width: 256px;',
      '  background: rgba(15, 23, 42, 0.97); color: #f8fafc; border: 1px solid rgba(148, 163, 184, 0.26);',
      '  border-radius: 12px; padding: 8px; box-shadow: 0 16px 40px rgba(0, 0, 0, 0.52);',
      '  backdrop-filter: blur(12px); opacity: 0; pointer-events: none; transform: translateY(-4px);',
      '  transition: opacity 150ms ease, transform 150ms ease;',
      '}',
      '.wrap.align-left .menu { right: auto; left: 0; }',
      '.wrap.open-up .menu { top: auto; bottom: calc(100% + 8px); transform: translateY(4px); }',
      '.wrap.open .menu { opacity: 1; pointer-events: auto; transform: translateY(0); }',
      '.menu-head {',
      '  display: flex; align-items: center; justify-content: space-between; padding: 4px 6px 8px;',
      '  border-bottom: 1px solid rgba(148, 163, 184, 0.16); margin-bottom: 6px; font-size: 11px; color: #94a3b8;',
      '}',
      '.action-btn {',
      '  width: 100%; display: flex; flex-direction: column; align-items: flex-start; gap: 2px;',
      '  padding: 8px 10px; border: 1px solid transparent; border-radius: 8px; background: transparent;',
      '  color: #f8fafc; cursor: pointer; text-align: left; transition: background 120ms ease, border-color 120ms ease;',
      '}',
      '.action-btn:hover { background: rgba(59, 130, 246, 0.16); border-color: rgba(59, 130, 246, 0.35); }',
      '.action-btn.primary { background: #1a73e8; margin-bottom: 4px; }',
      '.action-btn.primary:hover { background: #1558b0; border-color: #60a5fa; }',
      '.action-btn:disabled { opacity: 0.5; cursor: not-allowed; }',
      '.action-row { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 8px; }',
      '.action-title { font-size: 12px; font-weight: 600; color: #fff; }',
      '.action-kbd { font-size: 10px; font-family: ui-monospace, SFMono-Regular, monospace; color: rgba(255,255,255,0.75); background: rgba(255,255,255,0.12); padding: 1px 5px; border-radius: 4px; }',
      '.action-sub { font-size: 11px; color: #cbd5e1; line-height: 1.3; }',
      '.action-btn.primary .action-sub { color: rgba(255,255,255,0.85); }',
      '.msg-box {',
      '  margin-top: 6px; padding: 7px 9px; border-radius: 8px; font-size: 11px; line-height: 1.4;',
      '  display: none; word-break: break-word;',
      '}',
      '.msg-box.show { display: block; }',
      '.msg-box.error { background: rgba(220, 38, 38, 0.18); border: 1px solid rgba(248, 113, 113, 0.45); color: #fecaca; }',
      '.msg-box.success { background: rgba(22, 163, 74, 0.18); border: 1px solid rgba(74, 222, 128, 0.45); color: #bbf7d0; }',
      '.msg-box.info { background: rgba(59, 130, 246, 0.16); border: 1px solid rgba(96, 165, 250, 0.4); color: #bfdbfe; }',
      '.tools {',
      '  display: flex; align-items: center; justify-content: space-between; gap: 4px;',
      '  margin-top: 8px; padding-top: 7px; border-top: 1px solid rgba(148, 163, 184, 0.16);',
      '}',
      '.tool-link {',
      '  background: none; border: none; color: #94a3b8; font-size: 11px; cursor: pointer;',
      '  padding: 3px 6px; border-radius: 5px; transition: color 120ms ease, background 120ms ease;',
      '}',
      '.tool-link:hover { color: #f8fafc; background: rgba(148, 163, 184, 0.14); }',
      '.engine-bar {',
      '  display: flex; align-items: center; justify-content: space-between; gap: 6px;',
      '  padding: 4px 4px 8px; margin-bottom: 6px; border-bottom: 1px solid rgba(148, 163, 184, 0.14);',
      '  font-size: 10px; color: #94a3b8;',
      '}',
      '.engine-group { display: inline-flex; gap: 3px; background: rgba(30, 41, 59, 0.9); padding: 2px; border-radius: 6px; border: 1px solid rgba(148, 163, 184, 0.18); }',
      '.eng-btn {',
      '  background: transparent; border: none; color: #94a3b8; font-size: 10px; font-weight: 600;',
      '  padding: 3px 7px; border-radius: 4px; cursor: pointer; transition: background 120ms ease, color 120ms ease;',
      '}',
      '.eng-btn:hover { color: #f8fafc; }',
      '.eng-btn.active { background: #1a73e8; color: #ffffff; }',
      '.copy-chip {',
      '  display: none; width: 100%; margin-top: 6px; padding: 6px 9px; border-radius: 7px;',
      '  background: rgba(22, 163, 74, 0.16); border: 1px solid rgba(74, 222, 128, 0.42);',
      '  color: #bbf7d0; font-size: 11px; font-weight: 500; cursor: pointer; text-align: left;',
      '  align-items: center; justify-content: space-between; gap: 6px;',
      '}',
      '.copy-chip.show { display: flex; }',
      '.copy-chip:hover { background: rgba(22, 163, 74, 0.26); }',
      '.copy-chip-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.copy-chip-tag { font-size: 10px; font-weight: 700; color: #86efac; flex-shrink: 0; }',
    ].join('\\n');
    shadow.appendChild(style);

    const wrap = document.createElement('div');
    wrap.className = 'wrap';

    const pill = document.createElement('div');
    pill.className = 'pill';
    pill.title = 'PhotoClipper — Arahkan kursor untuk opsi, seret untuk memindahkan posisi';

    const emblem = document.createElement('span');
    emblem.className = 'emblem';
    emblem.textContent = '✂';
    const labelSpan = document.createElement('span');
    labelSpan.textContent = 'PhotoClipper';
    const dot = document.createElement('span');
    dot.className = 'dot';
    const statusTag = document.createElement('span');
    statusTag.className = 'status-tag';
    statusTag.textContent = 'Siap';

    pill.append(emblem, labelSpan, dot, statusTag);

    const menu = document.createElement('div');
    menu.className = 'menu';

    const head = document.createElement('div');
    head.className = 'menu-head';
    const headLeft = document.createElement('span');
    headLeft.textContent = 'PhotoClipper v' + ${JSON.stringify(EXTENSION_VERSION)};
    const headRight = document.createElement('span');
    headRight.textContent = 'Geser untuk pindah';
    head.append(headLeft, headRight);
    menu.appendChild(head);

    // Quick Detection Engine switcher (Auto / Lokal / Vision)
    const engineBar = document.createElement('div');
    engineBar.className = 'engine-bar';
    const engineLabel = document.createElement('span');
    engineLabel.textContent = 'Mesin Deteksi:';
    const engineGroup = document.createElement('div');
    engineGroup.className = 'engine-group';
    const engineButtons = {};
    const engineDefs = [
      { id: 'auto', label: 'Auto' },
      { id: 'local', label: 'Lokal' },
      { id: 'gemini', label: 'Vision' },
    ];
    for (const def of engineDefs) {
      const eb = document.createElement('button');
      eb.type = 'button';
      eb.className = 'eng-btn' + (activeEngine === def.id ? ' active' : '');
      eb.textContent = def.label;
      eb.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        activeEngine = def.id;
        syncFloatingBadgeEngine();
        const stored = await chrome.storage.local.get('photocropper_gp_settings');
        const prev = (stored && stored.photocropper_gp_settings) || {};
        await chrome.storage.local.set({
          photocropper_gp_settings: { ...prev, detectionEngine: def.id },
        });
        showToast(
          'info',
          'Mesin Deteksi: ' + (def.id === 'local' ? 'Lokal (Offline · Cepat)' : def.id === 'gemini' ? 'Gemini Vision Saja' : 'Otomatis (Vision + Lokal)'),
          def.id === 'local'
            ? 'Crop berjalan instan di browser tanpa memanggil server Vision.'
            : 'Siap memindai screenshot pada foto Google Photos ini.'
        );
      });
      engineButtons[def.id] = eb;
      engineGroup.appendChild(eb);
    }
    engineBar.append(engineLabel, engineGroup);
    menu.appendChild(engineBar);

    syncFloatingBadgeEngine = () => {
      for (const [id, btn] of Object.entries(engineButtons)) {
        btn.classList.toggle('active', activeEngine === id);
      }
    };
    syncFloatingBadgeEngine();

    const createActionBtn = (title, sub, kbd, isPrimary, onClick) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = isPrimary ? 'action-btn primary' : 'action-btn';
      const row = document.createElement('div');
      row.className = 'action-row';
      const t = document.createElement('span');
      t.className = 'action-title';
      t.textContent = title;
      const k = document.createElement('span');
      k.className = 'action-kbd';
      k.textContent = kbd;
      row.append(t, k);
      const s = document.createElement('span');
      s.className = 'action-sub';
      s.textContent = sub;
      btn.append(row, s);
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        onClick();
      });
      return btn;
    };

    const formatKbdLabel = (actionId, fallbackPrimary) => {
      const primary = activeShortcuts[actionId] || fallbackPrimary;
      const backup = BACKUP_SHORTCUTS[actionId];
      if (backup && backup.toLowerCase() !== String(primary).toLowerCase()) {
        return primary + ' · ' + backup;
      }
      return primary;
    };

    const btnFull = createActionBtn(
      'Crop & Deskripsi / Salin',
      'Crop otomatis + tulis/salin IG @user / FB',
      formatKbdLabel('crop_and_describe', '1'),
      true,
      () => runWorkflow('crop_and_describe')
    );
    const btnCropOnly = createActionBtn(
      'Crop Saja (Semua Aplikasi)',
      'TikTok, Story, IG, FB, X — tanpa deskripsi',
      formatKbdLabel('crop_only', '2'),
      false,
      () => runWorkflow('crop_only')
    );
    const btnDescOnly = createActionBtn(
      'Deteksi & Salin Deskripsi',
      'Tulis ke Info atau salin ke clipboard',
      formatKbdLabel('describe_only', '3'),
      false,
      () => runWorkflow('describe_only')
    );

    syncFloatingBadgeShortcuts = () => {
      const k1 = btnFull.querySelector('.action-kbd');
      const k2 = btnCropOnly.querySelector('.action-kbd');
      const k3 = btnDescOnly.querySelector('.action-kbd');
      if (k1) k1.textContent = formatKbdLabel('crop_and_describe', '1');
      if (k2) k2.textContent = formatKbdLabel('crop_only', '2');
      if (k3) k3.textContent = formatKbdLabel('describe_only', '3');
    };

    // Quick copy chip for the last detected Instagram/Facebook description
    let lastDetectedDesc = '';
    const copyChip = document.createElement('button');
    copyChip.type = 'button';
    copyChip.className = 'copy-chip';
    const copyChipText = document.createElement('span');
    copyChipText.className = 'copy-chip-text';
    const copyChipTag = document.createElement('span');
    copyChipTag.className = 'copy-chip-tag';
    copyChipTag.textContent = 'Salin';
    copyChip.append(copyChipText, copyChipTag);
    copyChip.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      if (!lastDetectedDesc) return;
      const ok = await copyTextToClipboard(lastDetectedDesc);
      copyChipTag.textContent = ok ? 'Tersalin!' : 'Gagal';
      if (ok) {
        showToast('success', 'Disalin ke Clipboard', '"' + lastDetectedDesc + '" siap ditempel (Ctrl+V) di kolom Deskripsi.');
      }
      setTimeout(() => {
        copyChipTag.textContent = 'Salin';
      }, 2200);
    });

    updateFloatingBadgeCopiedDesc = (desc) => {
      lastDetectedDesc = desc || '';
      if (lastDetectedDesc) {
        copyChipText.textContent = '📋 ' + lastDetectedDesc;
        copyChipTag.textContent = 'Salin';
        copyChip.classList.add('show');
      } else {
        copyChip.classList.remove('show');
      }
    };

    const msgBox = document.createElement('div');
    msgBox.className = 'msg-box';

    const tools = document.createElement('div');
    tools.className = 'tools';
    const makeTool = (text, fn) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tool-link';
      b.textContent = text;
      b.addEventListener('click', (ev) => {
        ev.stopPropagation();
        fn();
      });
      return b;
    };

    tools.append(
      makeTool('Diagnosa', async () => {
        updateFloatingBadgeState('scanning', 'Merekam diagnosa...');
        const apiHealth = await chrome.runtime.sendMessage({ type: 'TEST_API_HEALTH' });
        const snap = collectDomDiagnosticSnapshot('floating_badge_diagnostic');
        await window.PhotoClipperLogger.appendLog({
          level: 'INFO',
          stage: 'INIT',
          message: 'Diagnosa dari badge melayang: ' + snap.images.length + ' img, ' + snap.canvases.length + ' canvas, ' + snap.cropHandleCandidates.length + ' handle (mesin=' + activeEngine + ').',
          details: { engine: activeEngine, ...snap },
        });
        if (apiHealth && apiHealth.ok) {
          updateFloatingBadgeState('success', 'API OK (v' + ((apiHealth.data && apiHealth.data.version) || '?') + ') · Mesin: ' + activeEngine);
        } else {
          updateFloatingBadgeState('error', 'API gagal: ' + ((apiHealth && apiHealth.error) || 'tidak terjangkau'));
        }
      }),
      makeTool('Ekspor Log', () => exportLogsDirectly()),
      makeTool('Opsi', () => chrome.runtime.sendMessage({ type: 'OPEN_OPTIONS_PAGE' }))
    );

    menu.append(btnFull, btnCropOnly, btnDescOnly, copyChip, msgBox, tools);
    wrap.append(pill, menu);
    shadow.appendChild(wrap);

    // Smart menu orientation based on badge screen position
    const syncMenuAlignment = () => {
      const r = host.getBoundingClientRect();
      wrap.classList.toggle('align-left', r.left < window.innerWidth / 2);
      wrap.classList.toggle('open-up', r.top > window.innerHeight - 310);
    };

    // Hover open/close with forgiving 210ms bridge so cursor never drops the menu
    let closeTimer = null;
    let isDragging = false;
    const openMenu = () => {
      if (isDragging) return;
      if (closeTimer) {
        clearTimeout(closeTimer);
        closeTimer = null;
      }
      syncMenuAlignment();
      wrap.classList.add('open');
    };
    const scheduleClose = () => {
      if (closeTimer) clearTimeout(closeTimer);
      closeTimer = setTimeout(() => {
        wrap.classList.remove('open');
      }, 210);
    };

    wrap.addEventListener('mouseenter', openMenu);
    wrap.addEventListener('mouseleave', scheduleClose);

    // Draggable badge behavior with viewport clamping & persistent coordinates
    let dragStartX = 0;
    let dragStartY = 0;
    let origLeft = 0;
    let origTop = 0;
    let moved = false;

    const applyClampedPosition = (left, top) => {
      const w = host.offsetWidth || 168;
      const h = host.offsetHeight || 38;
      const clampedLeft = Math.max(10, Math.min(window.innerWidth - w - 10, left));
      const clampedTop = Math.max(10, Math.min(window.innerHeight - h - 10, top));
      host.style.left = Math.round(clampedLeft) + 'px';
      host.style.top = Math.round(clampedTop) + 'px';
      host.style.right = 'auto';
      return { left: Math.round(clampedLeft), top: Math.round(clampedTop) };
    };

    chrome.storage.local.get(POS_KEY).then((res) => {
      const savedPos = res && res[POS_KEY];
      if (savedPos && typeof savedPos.left === 'number' && typeof savedPos.top === 'number') {
        applyClampedPosition(savedPos.left, savedPos.top);
      }
    });

    pill.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      isDragging = true;
      moved = false;
      const r = host.getBoundingClientRect();
      origLeft = r.left;
      origTop = r.top;
      dragStartX = e.clientX;
      dragStartY = e.clientY;
      pill.classList.add('dragging');
      wrap.classList.remove('open');
      try { pill.setPointerCapture(e.pointerId); } catch {}
      e.preventDefault();
    });

    pill.addEventListener('pointermove', (e) => {
      if (!isDragging) return;
      const dx = e.clientX - dragStartX;
      const dy = e.clientY - dragStartY;
      if (!moved && Math.hypot(dx, dy) > 4) moved = true;
      if (moved) {
        applyClampedPosition(origLeft + dx, origTop + dy);
      }
    });

    const finishDrag = (e) => {
      if (!isDragging) return;
      isDragging = false;
      pill.classList.remove('dragging');
      try { pill.releasePointerCapture(e.pointerId); } catch {}
      if (moved) {
        const r = host.getBoundingClientRect();
        const saved = applyClampedPosition(r.left, r.top);
        chrome.storage.local.set({ [POS_KEY]: saved });
      } else {
        // Click toggles menu on touch/trackpad too
        syncMenuAlignment();
        wrap.classList.toggle('open');
      }
    };
    pill.addEventListener('pointerup', finishDrag);
    pill.addEventListener('pointercancel', finishDrag);

    window.addEventListener('resize', () => {
      if (host.style.display !== 'none' && host.style.left !== 'auto') {
        const r = host.getBoundingClientRect();
        applyClampedPosition(r.left, r.top);
      }
    });

    updateFloatingBadgeState = (status, detailText) => {
      const statusLabels = {
        idle: 'Siap',
        scanning: 'Pindai...',
        running: 'Proses...',
        success: 'Selesai',
        error: 'Gagal',
      };
      dot.className = 'dot ' + (status || 'idle');
      statusTag.textContent = statusLabels[status] || 'Siap';
      const busy = status === 'scanning' || status === 'running';
      btnFull.disabled = busy;
      btnCropOnly.disabled = busy;
      btnDescOnly.disabled = busy;

      if (detailText && status !== 'idle') {
        msgBox.textContent = detailText;
        msgBox.className = 'msg-box show ' + (status === 'error' ? 'error' : status === 'success' ? 'success' : 'info');
      } else if (status === 'idle') {
        msgBox.className = 'msg-box';
      }
    };

    const syncVisibility = () => {
      const show = isSinglePhotoPage();
      host.style.display = show ? 'block' : 'none';
      if (!show) {
        wrap.classList.remove('open');
      } else if (host.style.left !== 'auto') {
        const r = host.getBoundingClientRect();
        if (r.width > 0) applyClampedPosition(r.left, r.top);
      }
    };

    syncVisibility();
    window.addEventListener('popstate', syncVisibility);
    const getBasePhotoKey = (p) => String(p || '').replace(/\\/edit(\\/.*)?$/, '');
    let lastPath = window.location.pathname;
    let lastPhotoKey = getBasePhotoKey(lastPath);
    setInterval(() => {
      if (window.location.pathname !== lastPath) {
        lastPath = window.location.pathname;
        const nextPhotoKey = getBasePhotoKey(lastPath);
        syncVisibility();
        updateFloatingBadgeState('idle', '');
        // Keep the quick-copy description chip when entering/exiting /edit on the SAME photo!
        if (nextPhotoKey !== lastPhotoKey) {
          lastPhotoKey = nextPhotoKey;
          updateFloatingBadgeCopiedDesc('');
        }
      }
    }, 550);
  }

  initFloatingLightboxBadge();

  window.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    const target = e.target;
    const tag = (target && target.tagName) || '';
    if (
      tag === 'INPUT' ||
      tag === 'TEXTAREA' ||
      tag === 'SELECT' ||
      (target && target.isContentEditable) ||
      (target && typeof target.closest === 'function' && target.closest('input, textarea, select, [contenteditable="true"], [role="textbox"], [role="combobox"]'))
    ) {
      return;
    }

    const parts = [];
    if (e.ctrlKey) parts.push('Ctrl');
    if (e.altKey) parts.push('Alt');
    if (e.shiftKey) parts.push('Shift');
    if (e.metaKey) parts.push('Meta');
    const key = e.key && e.key.length === 1 ? e.key.toUpperCase() : e.key;
    if (!key || ['Control', 'Alt', 'Shift', 'Meta'].includes(key)) return;
    parts.push(key);
    const combo = parts.join('+').toLowerCase();
    const isSingleKey = parts.length === 1;

    // Single-key shortcuts (e.g. 1, 2, 3) only fire while viewing a single photo lightbox
    if (isSingleKey && !isSinglePhotoPage()) return;

    const triggerMatchedAction = (actionId) => {
      e.preventDefault();
      if (actionId === 'crop_and_describe' || actionId === 'crop_only' || actionId === 'describe_only') {
        runWorkflow(actionId);
      } else if (actionId === 'export_logs') {
        exportLogsDirectly();
      }
    };

    for (const [actionId, bound] of Object.entries(activeShortcuts)) {
      if (String(bound).toLowerCase() === combo) {
        triggerMatchedAction(actionId);
        return;
      }
    }

    // Also accept 2-key backup shortcuts (Alt+Q / Alt+W / Alt+S) directly in page
    for (const [actionId, backup] of Object.entries(BACKUP_SHORTCUTS)) {
      if (backup && String(backup).toLowerCase() === combo) {
        triggerMatchedAction(actionId);
        return;
      }
    }
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'RUN_WORKFLOW') {
      runWorkflow(msg.mode || 'crop_and_describe').then(sendResponse);
      return true;
    }
    if (msg.type === 'RUN_DIAGNOSTICS') {
      (async () => {
        const snap = collectDomDiagnosticSnapshot('manual_diagnostic_dump');
        await window.PhotoClipperLogger.appendLog({
          level: 'INFO',
          stage: 'INIT',
          message: 'Diagnosa DOM Google Photos berhasil direkam (' + snap.visibleButtonsCount + ' tombol, ' + snap.cropHandleCandidates.length + ' kandidat handle crop).',
          details: snap,
        });
        sendResponse({ ok: true, snapshot: snap });
      })();
      return true;
    }
    return false;
  });
})();
`;

  const popupHtml = `<!doctype html>
<html lang="id">
  <head>
    <meta charset="UTF-8" />
    <title>PhotoClipper</title>
    <link rel="stylesheet" href="popup.css" />
  </head>
  <body>
    <header class="header">
      <div class="title">PhotoClipper <span class="ver">v${EXTENSION_VERSION}</span></div>
      <span id="status-label" class="status">Siap</span>
    </header>
    <main class="main">
      <p id="tab-info" class="meta">Memeriksa tab Google Photos aktif...</p>
      <div class="engine-row">
        <label for="popup-engine" class="engine-label">Mesin Deteksi</label>
        <select id="popup-engine" class="engine-select">
          <option value="auto">Otomatis (Vision + Lokal)</option>
          <option value="local">Lokal Cepat (Offline)</option>
          <option value="gemini">Gemini Vision Saja</option>
        </select>
      </div>
      <div class="actions">
        <button id="btn-run-full" class="btn-primary">Crop &amp; Deskripsi / Salin (IG / FB)</button>
        <button id="btn-run-crop-only" class="btn-secondary">Crop Saja (Semua Aplikasi · TikTok/Story/dll)</button>
        <button id="btn-run-desc" class="btn-secondary">Deteksi &amp; Salin Deskripsi Saja</button>
        <button id="btn-run-diag" class="btn-secondary">Diagnosa DOM &amp; Uji Koneksi API</button>
      </div>
      <div id="result-box" class="result hidden"></div>
      <div id="error-box" class="error hidden"></div>
      <div class="footer-links">
        <button id="btn-export-log" class="link-btn">Ekspor Log Debug (.json)</button>
        <button id="btn-clear-log" class="link-btn">Bersihkan Log</button>
        <button id="btn-open-options" class="link-btn">Opsi</button>
      </div>
    </main>
    <script src="popup.js"></script>
  </body>
</html>
`;

  const popupCss = `:root {
  color-scheme: light;
  --bg: #ffffff;
  --surface-muted: #f8fafc;
  --border: #e2e8f0;
  --border-subtle: #f1f5f9;
  --input-border: #cbd5e1;
  --input-bg: #ffffff;
  --text: #0f172a;
  --text-secondary: #475569;
  --text-muted: #64748b;
  --label: #334155;
  --accent: #1a73e8;
  --accent-hover: #1558b0;
  --btn-bg: #ffffff;
  --btn-hover: #f8fafc;
  --btn-text: #1e293b;
  --ok-text: #16a34a;
  --ok-bg: #f0fdf4;
  --ok-border: #bbf7d0;
  --ok-box-text: #166534;
  --warn-text: #d97706;
  --err-text: #dc2626;
  --err-bg: #fef2f2;
  --err-border: #fecaca;
  --err-box-text: #991b1b;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    color-scheme: dark;
    --bg: #0f172a;
    --surface-muted: #1e293b;
    --border: #1e293b;
    --border-subtle: #1e293b;
    --input-border: #334155;
    --input-bg: #0b1120;
    --text: #f1f5f9;
    --text-secondary: #cbd5e1;
    --text-muted: #94a3b8;
    --label: #cbd5e1;
    --accent: #3b82f6;
    --accent-hover: #2563eb;
    --btn-bg: #1e293b;
    --btn-hover: #293548;
    --btn-text: #e2e8f0;
    --ok-text: #4ade80;
    --ok-bg: #052e16;
    --ok-border: #14532d;
    --ok-box-text: #bbf7d0;
    --warn-text: #fbbf24;
    --err-text: #f87171;
    --err-bg: #450a0a;
    --err-border: #7f1d1d;
    --err-box-text: #fecaca;
  }
}
:root[data-theme="dark"] {
  color-scheme: dark;
  --bg: #0f172a;
  --surface-muted: #1e293b;
  --border: #1e293b;
  --border-subtle: #1e293b;
  --input-border: #334155;
  --input-bg: #0b1120;
  --text: #f1f5f9;
  --text-secondary: #cbd5e1;
  --text-muted: #94a3b8;
  --label: #cbd5e1;
  --accent: #3b82f6;
  --accent-hover: #2563eb;
  --btn-bg: #1e293b;
  --btn-hover: #293548;
  --btn-text: #e2e8f0;
  --ok-text: #4ade80;
  --ok-bg: #052e16;
  --ok-border: #14532d;
  --ok-box-text: #bbf7d0;
  --warn-text: #fbbf24;
  --err-text: #f87171;
  --err-bg: #450a0a;
  --err-border: #7f1d1d;
  --err-box-text: #fecaca;
}
* { box-sizing: border-box; margin: 0; padding: 0; }
body {
  width: 348px;
  font-family: system-ui, -apple-system, sans-serif;
  background: var(--bg);
  color: var(--text);
  font-size: 13px;
}
.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border);
}
.title { font-weight: 700; font-size: 14px; }
.ver { font-weight: 500; font-size: 11px; color: var(--text-muted); font-family: monospace; }
.status { font-size: 12px; font-weight: 600; color: var(--accent); }
.status.tone-ok { color: var(--ok-text); }
.status.tone-warn { color: var(--warn-text); }
.status.tone-err { color: var(--err-text); }
.status.tone-muted { color: var(--text-muted); }
.main { padding: 14px 16px; display: flex; flex-direction: column; gap: 11px; }
.meta { font-size: 12px; color: var(--text-secondary); line-height: 1.45; }
.engine-row {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding: 7px 10px; border-radius: 8px; background: var(--surface-muted); border: 1px solid var(--border);
}
.engine-label { font-size: 12px; font-weight: 600; color: var(--label); }
.engine-select {
  padding: 5px 8px; border-radius: 6px; border: 1px solid var(--input-border);
  background: var(--input-bg); color: var(--text); font-size: 12px; font-weight: 500; cursor: pointer;
}
.actions { display: flex; flex-direction: column; gap: 8px; }
.btn-primary {
  width: 100%; padding: 9px 14px; border: none; border-radius: 8px;
  background: var(--accent); color: #fff; font-weight: 600; cursor: pointer;
}
.btn-primary:hover { background: var(--accent-hover); }
.btn-primary:disabled { opacity: 0.55; cursor: not-allowed; }
.btn-secondary {
  width: 100%; padding: 8px 14px; border: 1px solid var(--input-border); border-radius: 8px;
  background: var(--btn-bg); color: var(--btn-text); font-weight: 500; cursor: pointer;
}
.btn-secondary:hover { background: var(--btn-hover); }
.btn-secondary:disabled { opacity: 0.55; cursor: not-allowed; }
.result {
  padding: 10px 12px; border-radius: 8px; background: var(--ok-bg);
  border: 1px solid var(--ok-border); color: var(--ok-box-text); font-size: 12px; line-height: 1.45;
  white-space: pre-wrap;
}
.error {
  padding: 10px 12px; border-radius: 8px; background: var(--err-bg);
  border: 1px solid var(--err-border); color: var(--err-box-text); font-size: 12px; line-height: 1.45;
  white-space: pre-wrap;
}
.hidden { display: none; }
.footer-links {
  display: flex; justify-content: space-between; padding-top: 8px;
  border-top: 1px solid var(--border-subtle);
}
.link-btn {
  background: none; border: none; color: var(--text-secondary); font-size: 12px;
  cursor: pointer; text-decoration: underline;
}
.link-btn:hover { color: var(--text); }
`;

  const popupJs = `const statusEl = document.getElementById('status-label');
const tabInfoEl = document.getElementById('tab-info');
const engineSelect = document.getElementById('popup-engine');
const btnFull = document.getElementById('btn-run-full');
const btnCropOnly = document.getElementById('btn-run-crop-only');
const btnDesc = document.getElementById('btn-run-desc');
const btnDiag = document.getElementById('btn-run-diag');
const resultBox = document.getElementById('result-box');
const errorBox = document.getElementById('error-box');

function applyThemeMode(mode) {
  const safe = mode === 'light' || mode === 'dark' ? mode : 'system';
  if (safe === 'system') {
    document.documentElement.removeAttribute('data-theme');
  } else {
    document.documentElement.setAttribute('data-theme', safe);
  }
}

function setStatusTone(text, tone) {
  statusEl.textContent = text;
  statusEl.className = 'status' + (tone ? ' tone-' + tone : '');
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

function showError(title, detail, recovery, code) {
  resultBox.classList.add('hidden');
  errorBox.classList.remove('hidden');
  const lines = [title + (code ? ' [' + code + ']' : '')];
  if (detail) lines.push(detail);
  if (recovery) lines.push('Solusi: ' + recovery);
  errorBox.textContent = lines.join('\\n');
  setStatusTone('Gagal', 'err');
}

function showSuccess(msg) {
  errorBox.classList.add('hidden');
  resultBox.classList.remove('hidden');
  resultBox.textContent = msg;
  setStatusTone('Selesai', 'ok');
}

function setBusy(busy) {
  btnFull.disabled = busy;
  btnCropOnly.disabled = busy;
  btnDesc.disabled = busy;
  btnDiag.disabled = busy;
  if (engineSelect) engineSelect.disabled = busy;
}

async function init() {
  const store = await chrome.storage.local.get('photocropper_gp_settings');
  const saved = (store && store.photocropper_gp_settings) || {};
  applyThemeMode(saved.themeMode || 'system');
  if (engineSelect) {
    engineSelect.value = saved.detectionEngine || 'auto';
    engineSelect.addEventListener('change', async () => {
      const latest = await chrome.storage.local.get('photocropper_gp_settings');
      const prev = (latest && latest.photocropper_gp_settings) || {};
      await chrome.storage.local.set({
        photocropper_gp_settings: { ...prev, detectionEngine: engineSelect.value },
      });
      showSuccess(
        'Mesin deteksi diubah ke: ' +
          (engineSelect.value === 'local'
            ? 'Lokal Cepat (Offline)'
            : engineSelect.value === 'gemini'
              ? 'Gemini Vision Saja'
              : 'Otomatis (Vision + Lokal)')
      );
    });
  }

  const tab = await getActiveTab();
  const isPhotos = tab && tab.url && tab.url.startsWith('https://photos.google.com/');
  if (!isPhotos) {
    tabInfoEl.textContent = 'Tab aktif bukan Google Photos. Buka foto screenshot di photos.google.com terlebih dahulu.';
    setStatusTone('Nonaktif', 'muted');
    btnFull.disabled = true;
    btnCropOnly.disabled = true;
    btnDesc.disabled = true;
  } else {
    tabInfoEl.textContent = 'Terhubung ke Google Photos. Badge melayang juga tampil otomatis di halaman foto (arahkan kursor untuk opsi).';
  }
}

async function trigger(mode) {
  const tab = await getActiveTab();
  if (!tab || !tab.id) return;
  setStatusTone('Memproses...', 'warn');
  setBusy(true);
  try {
    const wrapped = await chrome.runtime.sendMessage({
      type: 'SEND_TO_TAB',
      tabId: tab.id,
      payload: { type: 'RUN_WORKFLOW', mode },
    });
    if (!wrapped || !wrapped.ok) {
      showError(
        'Gagal terhubung ke tab',
        (wrapped && wrapped.error) || 'Content script belum siap di tab Google Photos ini.',
        'Muat ulang tab Google Photos (F5) lalu coba kembali.'
      );
      return;
    }
    const resp = wrapped.response;
    if (resp && resp.ok) {
      if (mode === 'crop_only') {
        showSuccess('Crop selesai (' + (resp.cropBoxSource || 'ok') + '). Periksa bingkai lalu klik Selesai/Simpan di Google Photos.');
      } else if (resp.description && resp.copiedToClipboard && !resp.wroteDescription) {
        showSuccess('Disalin ke clipboard: "' + resp.description + '"\\nTempel (Ctrl+V) di kolom Deskripsi setelah Simpan/Tutup Edit.');
      } else if (resp.description) {
        showSuccess('Selesai: "' + resp.description + '"' + (resp.copiedToClipboard ? ' (juga disalin ke clipboard).' : '.'));
      } else {
        showSuccess('Bingkai crop berhasil disesuaikan (' + (resp.cropBoxSource || 'lokal') + ').');
      }
    } else {
      const err = (resp && resp.error) || {};
      showError(
        err.title || 'Proses gagal',
        err.detail || 'Ekspor log debug untuk detail lengkap.',
        err.recovery || 'Klik "Ekspor Log Debug (.json)" agar detail kegagalan dapat diperiksa.',
        err.code || ''
      );
    }
  } catch (e) {
    showError('Tidak dapat terhubung ke halaman', String(e), 'Muat ulang tab Google Photos lalu coba lagi.');
  } finally {
    setBusy(false);
  }
}

async function runDiagnostics() {
  const tab = await getActiveTab();
  setStatusTone('Mendiagnosa...', 'warn');
  setBusy(true);
  try {
    const apiHealth = await chrome.runtime.sendMessage({ type: 'TEST_API_HEALTH' });
    let domSummary = 'Tab bukan Google Photos (DOM dilewati).';
    if (tab && tab.id && tab.url && tab.url.startsWith('https://photos.google.com/')) {
      const domRes = await chrome.runtime.sendMessage({
        type: 'SEND_TO_TAB',
        tabId: tab.id,
        payload: { type: 'RUN_DIAGNOSTICS' },
      });
      if (domRes && domRes.ok && domRes.response && domRes.response.snapshot) {
        const s = domRes.response.snapshot;
        domSummary =
          'DOM Google Photos terekam: ' +
          s.images.length + ' <img>, ' +
          s.canvases.length + ' <canvas>, ' +
          s.visibleButtonsCount + ' tombol, ' +
          s.cropHandleCandidates.length + ' kandidat handle crop.';
      } else {
        domSummary = 'Diagnosa DOM gagal: ' + ((domRes && domRes.error) || 'tidak ada respons');
      }
    }

    const apiText = apiHealth && apiHealth.ok
      ? 'API Vision: TERHUBUNG (HTTP ' + (apiHealth.diagnostics && apiHealth.diagnostics.httpStatus) + ', server v' + ((apiHealth.data && apiHealth.data.version) || '?') + ')'
      : 'API Vision: GAGAL — ' + ((apiHealth && apiHealth.error) || 'tidak terjangkau');

    if (apiHealth && apiHealth.ok) {
      showSuccess(apiText + '\\n' + domSummary + '\\nKlik "Ekspor Log Debug (.json)" untuk melihat detail penuh.');
    } else {
      showError(apiText, domSummary, 'Periksa koneksi internet, URL Endpoint di menu Opsi, atau gunakan Mesin Lokal.');
    }
  } finally {
    setBusy(false);
  }
}

btnFull.addEventListener('click', () => trigger('crop_and_describe'));
btnCropOnly.addEventListener('click', () => trigger('crop_only'));
btnDesc.addEventListener('click', () => trigger('describe_only'));
btnDiag.addEventListener('click', runDiagnostics);

document.getElementById('btn-export-log').addEventListener('click', async () => {
  const store = await chrome.storage.local.get(['photocropper_gp_logs', 'photocropper_gp_settings']);
  const logs = store.photocropper_gp_logs || [];
  const settings = store.photocropper_gp_settings || {};
  const payload = {
    extension: 'PhotoClipper',
    version: ${JSON.stringify(EXTENSION_VERSION)},
    exportedAt: new Date().toISOString(),
    userAgent: navigator.userAgent,
    settings,
    totalEntries: logs.length,
    logs,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'photoclipper-debug-logs.json';
  a.click();
  URL.revokeObjectURL(url);
});

document.getElementById('btn-clear-log').addEventListener('click', async () => {
  await chrome.storage.local.set({ photocropper_gp_logs: [] });
  showSuccess('Log aktivitas berhasil dibersihkan.');
});

document.getElementById('btn-open-options').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

init();
`;

  const optionsHtml = `<!doctype html>
<html lang="id">
  <head>
    <meta charset="UTF-8" />
    <title>Pengaturan Pintasan, Mesin Deteksi &amp; Debug — PhotoClipper</title>
    <style>
      :root {
        color-scheme: light;
        --bg: #f8fafc;
        --surface: #ffffff;
        --surface-subtle: #f1f5f9;
        --border: #e2e8f0;
        --border-subtle: #f1f5f9;
        --input-border: #cbd5e1;
        --input-bg: #ffffff;
        --text: #0f172a;
        --text-secondary: #475569;
        --text-muted: #64748b;
        --accent: #1a73e8;
        --accent-hover: #1558b0;
        --btn-bg: #ffffff;
        --btn-hover: #f8fafc;
        --btn-text: #0f172a;
        --seg-active-bg: #ffffff;
        --seg-active-text: #0f172a;
        --ok: #16a34a;
        --warn: #d97706;
        --err: #dc2626;
        --danger-border: #fecaca;
        --danger-hover: #fef2f2;
      }
      @media (prefers-color-scheme: dark) {
        :root:not([data-theme="light"]) {
          color-scheme: dark;
          --bg: #0b1120;
          --surface: #111827;
          --surface-subtle: #1e293b;
          --border: #1e293b;
          --border-subtle: #1f2937;
          --input-border: #334155;
          --input-bg: #0f172a;
          --text: #f1f5f9;
          --text-secondary: #cbd5e1;
          --text-muted: #94a3b8;
          --accent: #3b82f6;
          --accent-hover: #2563eb;
          --btn-bg: #1e293b;
          --btn-hover: #293548;
          --btn-text: #e2e8f0;
          --seg-active-bg: #0f172a;
          --seg-active-text: #f8fafc;
          --ok: #4ade80;
          --warn: #fbbf24;
          --err: #f87171;
          --danger-border: #7f1d1d;
          --danger-hover: #450a0a;
        }
      }
      :root[data-theme="dark"] {
        color-scheme: dark;
        --bg: #0b1120;
        --surface: #111827;
        --surface-subtle: #1e293b;
        --border: #1e293b;
        --border-subtle: #1f2937;
        --input-border: #334155;
        --input-bg: #0f172a;
        --text: #f1f5f9;
        --text-secondary: #cbd5e1;
        --text-muted: #94a3b8;
        --accent: #3b82f6;
        --accent-hover: #2563eb;
        --btn-bg: #1e293b;
        --btn-hover: #293548;
        --btn-text: #e2e8f0;
        --seg-active-bg: #0f172a;
        --seg-active-text: #f8fafc;
        --ok: #4ade80;
        --warn: #fbbf24;
        --err: #f87171;
        --danger-border: #7f1d1d;
        --danger-hover: #450a0a;
      }
      * { box-sizing: border-box; }
      body { font-family: system-ui, -apple-system, sans-serif; max-width: 740px; margin: 32px auto; padding: 0 20px 36px; color: var(--text); background: var(--bg); }
      .page-header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-start; gap: 12px; margin-bottom: 22px; }
      h1 { font-size: 22px; margin: 0 0 6px; letter-spacing: -0.01em; }
      p.sub { color: var(--text-secondary); font-size: 14px; margin: 0; line-height: 1.45; }
      .theme-group { display: inline-flex; align-items: center; gap: 2px; padding: 3px; border-radius: 8px; background: var(--surface-subtle); border: 1px solid var(--border); }
      .theme-btn { padding: 6px 11px; border: none; border-radius: 6px; background: transparent; color: var(--text-secondary); font-size: 12px; font-weight: 500; cursor: pointer; }
      .theme-btn:hover { color: var(--text); }
      .theme-btn[aria-pressed="true"] { background: var(--seg-active-bg); color: var(--seg-active-text); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.14); font-weight: 600; }
      .panel { background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 20px; margin-bottom: 20px; }
      .row { display: flex; justify-content: space-between; align-items: center; padding: 12px 0; border-bottom: 1px solid var(--border-subtle); gap: 16px; }
      .row:last-child { border-bottom: none; }
      .row-top-divider { border-top: 1px solid var(--border-subtle); padding-top: 14px; }
      .hint { color: var(--text-muted); font-size: 12px; line-height: 1.45; }
      .hint-block { display: block; margin-bottom: 3px; }
      .meta-line { color: var(--text-secondary); font-size: 12px; }
      input[type="text"], input[type="url"], select { padding: 8px 10px; border: 1px solid var(--input-border); border-radius: 6px; font-family: inherit; font-size: 13px; background: var(--input-bg); color: var(--text); }
      input[type="text"], input[type="url"] { font-family: monospace; }
      input[type="checkbox"] { width: 18px; height: 18px; accent-color: var(--accent); cursor: pointer; flex-shrink: 0; }
      button { padding: 8px 14px; border-radius: 6px; border: 1px solid var(--input-border); background: var(--btn-bg); color: var(--btn-text); cursor: pointer; font-weight: 500; font-size: 13px; }
      button:hover { background: var(--btn-hover); }
      button.primary { background: var(--accent); color: #fff; border-color: var(--accent); }
      button.primary:hover { background: var(--accent-hover); border-color: var(--accent-hover); }
      button.danger { color: var(--err); border-color: var(--danger-border); }
      button.danger:hover { background: var(--danger-hover); }
      .btn-row { margin-top: 14px; display: flex; flex-wrap: wrap; gap: 10px; }
      .status-msg { font-size: 13px; margin-top: 12px; min-height: 18px; white-space: pre-wrap; line-height: 1.45; color: var(--text-secondary); }
      .status-msg.tone-ok { color: var(--ok); }
      .status-msg.tone-warn { color: var(--warn); }
      .status-msg.tone-err { color: var(--err); }
      .status-msg.tone-muted { color: var(--text-secondary); }
    </style>
  </head>
  <body>
    <header class="page-header">
      <div>
        <h1>Pengaturan PhotoClipper v${EXTENSION_VERSION}</h1>
        <p class="sub">Atur mesin deteksi (Lokal/Vision), salin otomatis deskripsi, pintasan keyboard, dan sinkronisasi log.</p>
      </div>
      <div class="theme-group" role="group" aria-label="Pilih tema tampilan">
        <button type="button" class="theme-btn" data-theme-option="light" aria-pressed="false">Terang</button>
        <button type="button" class="theme-btn" data-theme-option="dark" aria-pressed="false">Gelap</button>
        <button type="button" class="theme-btn" data-theme-option="system" aria-pressed="true">Sistem</button>
      </div>
    </header>
    <div class="panel">
      <div class="row">
        <div>
          <strong>Mesin Deteksi Screenshot</strong><br />
          <small class="hint">Pilih <b>Lokal</b> untuk crop instan offline tanpa API, atau <b>Otomatis</b> untuk Vision + cadangan Lokal.</small>
        </div>
        <select id="detection-engine" style="width:280px">
          <option value="auto">Otomatis (Gemini Vision + cadangan Lokal)</option>
          <option value="local">Mesin Deteksi Lokal (Cepat · Offline · Tanpa API)</option>
          <option value="gemini">Gemini Vision API Saja (Akurasi Tinggi)</option>
        </select>
      </div>
      <div class="row">
        <div>
          <strong>Salin Otomatis Deskripsi Akun ke Clipboard</strong><br />
          <small class="hint">Setiap kali akun IG/FB terdeteksi, teks otomatis tersalin agar mudah ditempel (Ctrl+V) setelah Simpan/Tutup Edit.</small>
        </div>
        <input id="auto-copy-desc" type="checkbox" checked />
      </div>
      <div class="row">
        <div>
          <strong>Ikuti Rasio Foto Standar Otomatis</strong><br />
          <small class="hint">Jika hasil deteksi mendekati rasio standar Google Photos (16:9, 9:16, 5:4, 4:5, 4:3, 3:4, 3:2, 2:3, 1:1 Persegi), rapikan tepat ke rasio tersebut.</small>
        </div>
        <input id="snap-standard-ratio" type="checkbox" checked />
      </div>
      <div class="row">
        <div>
          <strong>Verifikasi Visual Dalam &amp; Luar Bingkai (Tahap 2)</strong><br />
          <small class="hint">Setelah crop pertama, periksa area dalam dan luar keempat tepi bingkai secara visual — melebarkan kembali jika bagian foto terpotong dan merapikan jika masih ada sisa UI.</small>
        </div>
        <input id="visual-verify-crop" type="checkbox" checked />
      </div>
      <div class="row">
        <div>
          <strong>Crop &amp; Deskripsi / Salin Otomatis (IG / FB)</strong><br />
          <small class="hint">Boleh 1 tombol (bawaan: 1) atau kombinasi Alt+huruf · Cadangan: ${manifestCropShortcut}</small>
        </div>
        <input id="sc-crop" type="text" readonly />
      </div>
      <div class="row">
        <div>
          <strong>Crop Saja (Semua Aplikasi · TikTok/Story/X/dll)</strong><br />
          <small class="hint">Boleh 1 tombol (bawaan: 2) · Cadangan: ${manifestCropOnlyShortcut}</small>
        </div>
        <input id="sc-crop-only" type="text" readonly />
      </div>
      <div class="row">
        <div>
          <strong>Deteksi &amp; Salin Deskripsi Saja</strong><br />
          <small class="hint">Boleh 1 tombol (bawaan: 3) · Cadangan: ${manifestDescShortcut}</small>
        </div>
        <input id="sc-desc" type="text" readonly />
      </div>
      <div class="row">
        <div>
          <strong>Endpoint Layanan Analisis Vision</strong><br />
          <small class="hint">URL server pendamping PhotoClipper (HTTPS / localhost)</small>
        </div>
        <input id="api-url" type="url" style="width:280px" placeholder="${DEFAULT_EXTENSION_API_URL}" />
      </div>
      <div class="btn-row">
        <button id="btn-save" class="primary">Simpan Pengaturan</button>
        <button id="btn-test-api">Uji Koneksi Endpoint</button>
        <button id="btn-chrome-shortcuts">Buka Pintasan Bawaan Chrome/Brave</button>
      </div>
      <div id="msg" class="status-msg"></div>
    </div>
    <div class="panel">
      <div class="row" style="padding-top:0">
        <div>
          <strong>Sinkronisasi Log Otomatis ke Server</strong><br />
          <small class="hint hint-block">Mengirim ringkasan saat sukses dan bundel penuh + pratinjau terburam saat gagal/koreksi. Data pribadi disamarkan otomatis &amp; token sudah tertanam.</small>
          <small id="sync-status-line" class="meta-line">Memeriksa status sinkronisasi...</small>
        </div>
        <input id="auto-sync-logs" type="checkbox" checked />
      </div>
      <div class="btn-row" style="margin-bottom:14px;">
        <button id="btn-flush-sync" class="primary">Kirim Antrean Sekarang</button>
        <button id="btn-test-sync">Uji Koneksi Log API</button>
      </div>
      <div id="sync-msg" class="status-msg" style="margin-top:0;margin-bottom:14px;"></div>
      <div class="row row-top-divider">
        <div>
          <strong>Log Aktivitas Lokal &amp; Cadangan Offline</strong><br />
          <small id="log-summary" class="meta-line">Memuat ringkasan log tersimpan...</small>
        </div>
      </div>
      <div class="btn-row">
        <button id="btn-export-logs">Ekspor Semua Log (.json)</button>
        <button id="btn-export-feedback-logs">Ekspor Khusus Umpan Balik (.json)</button>
        <button id="btn-clear-logs" class="danger">Hapus Log Lokal</button>
      </div>
      <div id="log-msg" class="status-msg"></div>
    </div>
    <script src="options.js"></script>
  </body>
</html>
`;

  const optionsJs = `const DEFAULT_SETTINGS = {
  apiBaseUrl: ${JSON.stringify(apiBaseUrl)},
  detectionEngine: 'auto',
  autoCopyDescription: true,
  snapStandardRatio: true,
  visualVerifyCrop: true,
  autoSyncLogs: true,
  themeMode: 'system',
  shortcuts: ${JSON.stringify(defaultShortcutMap)},
};

const engineSelect = document.getElementById('detection-engine');
const autoCopyCheckbox = document.getElementById('auto-copy-desc');
const snapRatioCheckbox = document.getElementById('snap-standard-ratio');
const visualVerifyCheckbox = document.getElementById('visual-verify-crop');
const autoSyncCheckbox = document.getElementById('auto-sync-logs');
const cropInput = document.getElementById('sc-crop');
const cropOnlyInput = document.getElementById('sc-crop-only');
const descInput = document.getElementById('sc-desc');
const apiInput = document.getElementById('api-url');
const msgEl = document.getElementById('msg');
const themeButtons = Array.from(document.querySelectorAll('[data-theme-option]'));
let currentThemeMode = 'system';

function setMessage(el, text, tone) {
  if (!el) return;
  el.textContent = text;
  el.className = 'status-msg' + (tone ? ' tone-' + tone : '');
}

function applyThemeMode(mode) {
  const safe = mode === 'light' || mode === 'dark' ? mode : 'system';
  currentThemeMode = safe;
  if (safe === 'system') {
    document.documentElement.removeAttribute('data-theme');
  } else {
    document.documentElement.setAttribute('data-theme', safe);
  }
  themeButtons.forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.getAttribute('data-theme-option') === safe));
  });
}

themeButtons.forEach((btn) => {
  btn.addEventListener('click', async () => {
    const nextMode = btn.getAttribute('data-theme-option') || 'system';
    applyThemeMode(nextMode);
    const stored = await chrome.storage.local.get('photocropper_gp_settings');
    const prev = (stored && stored.photocropper_gp_settings) || DEFAULT_SETTINGS;
    await chrome.storage.local.set({
      photocropper_gp_settings: { ...prev, themeMode: currentThemeMode },
    });
  });
});

const BLOCKED_SINGLE = new Set([
  ' ', 'Space', 'Enter', 'Tab', 'Escape', 'Backspace', 'Delete',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown',
  'F1', 'F5', 'F11', 'F12'
]);
const GP_NATIVE_KEYS = new Set(['I', 'E', 'F', 'Z']);
const RESERVED_COMBOS = new Set(['Ctrl+W', 'Ctrl+T', 'Ctrl+N', 'Ctrl+R', 'Ctrl+Q', 'Alt+F4', 'Alt+D', 'Alt+E', 'Alt+F']);

function attachRecorder(inputEl) {
  inputEl.addEventListener('keydown', (e) => {
    e.preventDefault();
    if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return;

    const primary = e.key.length === 1 ? e.key.toUpperCase() : e.key;
    const hasPrimaryMod = e.altKey || e.ctrlKey || e.metaKey;

    if (!hasPrimaryMod) {
      if (e.shiftKey) {
        setMessage(msgEl, 'Shift saja tidak diizinkan. Tekan 1 tombol langsung (mis. 1, 2, 3) atau tambahkan Alt/Ctrl.', 'err');
        return;
      }
      if (BLOCKED_SINGLE.has(e.key) || BLOCKED_SINGLE.has(primary)) {
        setMessage(msgEl, 'Tombol navigasi ini tidak dapat dipakai. Gunakan angka 1-9, huruf lain, atau Alt+tombol.', 'err');
        return;
      }
      if (GP_NATIVE_KEYS.has(primary)) {
        setMessage(msgEl, 'Tombol "' + primary + '" sudah dipakai Google Photos. Pilih angka 1-9, huruf lain, atau Alt+' + primary + '.', 'err');
        return;
      }
      if (!/^[0-9A-Z]$/.test(primary) && !/^F([2-9]|10)$/i.test(primary)) {
        setMessage(msgEl, 'Tombol tunggal yang didukung: angka 0-9, huruf A-Z (selain I/E/F/Z), atau F2-F10.', 'err');
        return;
      }
      inputEl.value = primary;
      setMessage(msgEl, 'Pintasan 1 tombol direkam: ' + inputEl.value + ' (otomatis nonaktif saat mengetik). Klik Simpan Pengaturan.', 'ok');
      return;
    }

    const parts = [];
    if (e.ctrlKey) parts.push('Ctrl');
    if (e.altKey) parts.push('Alt');
    if (e.shiftKey) parts.push('Shift');
    if (e.metaKey) parts.push('Meta');
    parts.push(primary);
    const combo = parts.join('+');
    if (RESERVED_COMBOS.has(combo)) {
      setMessage(msgEl, 'Pintasan ' + combo + ' dipakai bawaan browser. Pilih tombol lain.', 'err');
      return;
    }
    inputEl.value = combo;
    setMessage(msgEl, 'Pintasan direkam: ' + inputEl.value + '. Klik Simpan Pengaturan.', 'ok');
  });
}

attachRecorder(cropInput);
attachRecorder(cropOnlyInput);
attachRecorder(descInput);

chrome.storage.local.get('photocropper_gp_settings').then((res) => {
  const s = (res && res.photocropper_gp_settings) || DEFAULT_SETTINGS;
  applyThemeMode(s.themeMode || 'system');
  engineSelect.value = s.detectionEngine || DEFAULT_SETTINGS.detectionEngine;
  autoCopyCheckbox.checked = s.autoCopyDescription !== false;
  snapRatioCheckbox.checked = s.snapStandardRatio !== false;
  visualVerifyCheckbox.checked = s.visualVerifyCrop !== false;
  if (autoSyncCheckbox) autoSyncCheckbox.checked = s.autoSyncLogs !== false;
  cropInput.value = (s.shortcuts && s.shortcuts.crop_and_describe) || DEFAULT_SETTINGS.shortcuts.crop_and_describe || '1';
  cropOnlyInput.value = (s.shortcuts && s.shortcuts.crop_only) || DEFAULT_SETTINGS.shortcuts.crop_only || '2';
  descInput.value = (s.shortcuts && s.shortcuts.describe_only) || DEFAULT_SETTINGS.shortcuts.describe_only || '3';
  apiInput.value = (s.apiBaseUrl && s.apiBaseUrl.trim()) || DEFAULT_SETTINGS.apiBaseUrl || '';
});

document.getElementById('btn-save').addEventListener('click', async () => {
  const settings = {
    apiBaseUrl: apiInput.value.trim(),
    detectionEngine: engineSelect.value || 'auto',
    autoCopyDescription: Boolean(autoCopyCheckbox.checked),
    snapStandardRatio: Boolean(snapRatioCheckbox.checked),
    visualVerifyCrop: Boolean(visualVerifyCheckbox.checked),
    autoSyncLogs: autoSyncCheckbox ? Boolean(autoSyncCheckbox.checked) : true,
    themeMode: currentThemeMode,
    shortcuts: {
      crop_and_describe: cropInput.value.trim() || '1',
      crop_only: cropOnlyInput.value.trim() || '2',
      describe_only: descInput.value.trim() || '3',
    },
  };
  await chrome.storage.local.set({ photocropper_gp_settings: settings });
  setMessage(
    msgEl,
    'Pengaturan berhasil disimpan ke browser (Mesin: ' + settings.detectionEngine + ', Sinkronisasi log: ' + (settings.autoSyncLogs ? 'Aktif' : 'Nonaktif') + ').',
    'ok'
  );
  if (typeof refreshSyncStatus === 'function') refreshSyncStatus();
});

document.getElementById('btn-test-api').addEventListener('click', async () => {
  setMessage(msgEl, 'Menguji koneksi ke ' + (apiInput.value.trim() || '(kosong)') + ' ...', 'warn');
  const res = await chrome.runtime.sendMessage({
    type: 'TEST_API_HEALTH',
    apiBaseUrl: apiInput.value.trim(),
  });
  if (res && res.ok) {
    setMessage(
      msgEl,
      'Terhubung! HTTP ' + (res.diagnostics && res.diagnostics.httpStatus) + ' · Server v' + ((res.data && res.data.version) || '?') + ' · Gemini siap: ' + (res.data && res.data.geminiConfigured),
      'ok'
    );
  } else {
    setMessage(msgEl, 'Gagal terhubung: ' + ((res && res.error) || 'Kesalahan tidak diketahui'), 'err');
  }
});

document.getElementById('btn-chrome-shortcuts').addEventListener('click', () => {
  chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
});

const logSummaryEl = document.getElementById('log-summary');
const logMsgEl = document.getElementById('log-msg');

async function refreshLogSummary() {
  const store = await chrome.storage.local.get('photocropper_gp_logs');
  const logs = Array.isArray(store.photocropper_gp_logs) ? store.photocropper_gp_logs : [];
  const errors = logs.filter((l) => l && l.level === 'ERROR').length;
  const feedbacks = logs.filter((l) => l && l.stage === 'FEEDBACK').length;
  const approxKB = Math.round(JSON.stringify(logs).length / 1024);
  if (logSummaryEl) {
    logSummaryEl.textContent =
      logs.length + ' entri tersimpan (~' + approxKB + ' KB) · ' +
      feedbacks + ' umpan balik · ' + errors + ' error.';
  }
  return logs;
}

async function downloadLogsFromOptions(feedbackOnly) {
  const store = await chrome.storage.local.get(['photocropper_gp_logs', 'photocropper_gp_settings']);
  const allLogs = Array.isArray(store.photocropper_gp_logs) ? store.photocropper_gp_logs : [];
  let selectedLogs = allLogs;
  if (feedbackOnly) {
    const fbRunIds = new Set(
      allLogs
        .filter((l) => l && l.stage === 'FEEDBACK' && l.runId)
        .map((l) => l.runId)
    );
    selectedLogs = allLogs.filter(
      (l) => l && (l.stage === 'FEEDBACK' || (l.runId && fbRunIds.has(l.runId)))
    );
  }
  if (selectedLogs.length === 0) {
    setMessage(
      logMsgEl,
      feedbackOnly
        ? 'Belum ada log umpan balik (Kurang Pas) yang tersimpan.'
        : 'Belum ada entri log yang tersimpan.',
      'warn'
    );
    return;
  }
  const payload = {
    extension: 'PhotoClipper',
    version: ${JSON.stringify(EXTENSION_VERSION)},
    exportedAt: new Date().toISOString(),
    exportScope: feedbackOnly ? 'feedback_runs_only' : 'all',
    userAgent: navigator.userAgent,
    settings: store.photocropper_gp_settings || DEFAULT_SETTINGS,
    totalEntries: selectedLogs.length,
    summary: {
      errors: selectedLogs.filter((l) => l && l.level === 'ERROR').length,
      warnings: selectedLogs.filter((l) => l && l.level === 'WARN').length,
      successes: selectedLogs.filter((l) => l && l.level === 'SUCCESS').length,
      feedbacks: selectedLogs.filter((l) => l && l.stage === 'FEEDBACK').length,
    },
    logs: selectedLogs,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = feedbackOnly ? 'photoclipper-feedback-logs.json' : 'photoclipper-debug-logs.json';
  a.click();
  URL.revokeObjectURL(url);
  setMessage(logMsgEl, selectedLogs.length + ' entri log berhasil diekspor ke ' + a.download + '.', 'ok');
}

document.getElementById('btn-export-logs').addEventListener('click', () => {
  downloadLogsFromOptions(false);
});

document.getElementById('btn-export-feedback-logs').addEventListener('click', () => {
  downloadLogsFromOptions(true);
});

document.getElementById('btn-clear-logs').addEventListener('click', async () => {
  await chrome.storage.local.set({ photocropper_gp_logs: [] });
  await refreshLogSummary();
  setMessage(logMsgEl, 'Semua log lokal berhasil dibersihkan.', 'muted');
});

const syncStatusEl = document.getElementById('sync-status-line');
const syncMsgEl = document.getElementById('sync-msg');

async function refreshSyncStatus() {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'PHOTOCLIPPER_GET_LOG_SYNC_STATUS' });
    if (res && res.ok && res.status && syncStatusEl) {
      const st = res.status;
      const lastStr = st.lastSyncedAt ? new Date(st.lastSyncedAt).toLocaleString('id-ID') : 'belum pernah';
      const tokenStr = st.tokenEmbedded ? 'Token tertanam otomatis' : 'Mode preview';
      syncStatusEl.textContent =
        tokenStr + ' · Antrean: ' + st.pendingCount + ' · Terkirim: ' + st.totalSynced + ' · Terakhir: ' + lastStr +
        (st.lastSyncError ? ' · Catatan: ' + st.lastSyncError : '');
    }
  } catch (_err) {
    if (syncStatusEl) syncStatusEl.textContent = 'Status sinkronisasi tidak tersedia.';
  }
}

if (autoSyncCheckbox) {
  autoSyncCheckbox.addEventListener('change', async () => {
    const stored = await chrome.storage.local.get('photocropper_gp_settings');
    const prev = (stored && stored.photocropper_gp_settings) || DEFAULT_SETTINGS;
    await chrome.storage.local.set({
      photocropper_gp_settings: { ...prev, autoSyncLogs: Boolean(autoSyncCheckbox.checked) },
    });
    setMessage(
      syncMsgEl,
      autoSyncCheckbox.checked
        ? 'Sinkronisasi log otomatis ke server diaktifkan.'
        : 'Sinkronisasi log otomatis dijeda (log tetap tersimpan lokal).',
      'ok'
    );
    refreshSyncStatus();
  });
}

document.getElementById('btn-flush-sync').addEventListener('click', async () => {
  setMessage(syncMsgEl, 'Mengirim antrean log ke server...', 'warn');
  const res = await chrome.runtime.sendMessage({ type: 'PHOTOCLIPPER_FLUSH_SERVER_LOGS' });
  if (res && res.ok) {
    setMessage(
      syncMsgEl,
      (res.accepted || 0) > 0
        ? 'Berhasil mengirim ' + res.accepted + ' log ke server (sisa antrean: ' + (res.remaining || 0) + ').'
        : 'Tidak ada antrean tertunda — semua log sudah tersinkron.',
      'ok'
    );
  } else {
    setMessage(syncMsgEl, 'Gagal mengirim antrean: ' + ((res && res.error) || 'Kesalahan jaringan'), 'err');
  }
  refreshSyncStatus();
});

document.getElementById('btn-test-sync').addEventListener('click', async () => {
  setMessage(syncMsgEl, 'Menguji koneksi Log API...', 'warn');
  const res = await chrome.runtime.sendMessage({
    type: 'PHOTOCLIPPER_TEST_LOG_SYNC',
    apiBaseUrl: apiInput.value.trim(),
  });
  if (res && res.ok) {
    setMessage(
      syncMsgEl,
      'Log API siap! Server v' + ((res.data && res.data.version) || '?') + ' · Autentikasi token: ' + ((res.data && res.data.tokenEnforced) ? 'Aktif & Cocok' : 'Mode Preview'),
      'ok'
    );
  } else {
    setMessage(syncMsgEl, 'Uji Log API gagal: ' + ((res && res.error) || 'Kesalahan tidak diketahui'), 'err');
  }
});

refreshLogSummary();
refreshSyncStatus();
`;

  const readmeTxt = `PhotoClipper v${EXTENSION_VERSION} — Panduan Instalasi & Debugging Chrome/Brave
=======================================================================

1. Ekstrak file ZIP ini — seluruh berkas sudah tersimpan rapi di dalam satu
   folder tunggal bernama "photoclipper-extension/" (tidak berserakan).

2. Buka chrome://extensions (Chrome) atau brave://extensions (Brave):
   - Jika baru pertama kali: aktifkan "Developer mode" → klik "Load unpacked" → pilih folder "photoclipper-extension".
   - Jika memperbarui dari versi lama: timpa folder lama lalu klik Reload (↻) pada kartu PhotoClipper.

3. Buka satu foto screenshot di https://photos.google.com/photo/...
   - Badge melayang PhotoClipper akan otomatis muncul di halaman lightbox foto.
   - Seret badge untuk memindahkan posisinya (tersimpan otomatis).
   - Pilih Mesin Deteksi langsung di badge melayang, popup, atau Opsi:
     * Auto   : Gemini Vision + cadangan Mesin Lokal & OCR Offline otomatis
     * Lokal  : 100% offline di browser (crop + OCR username header postingan) tanpa API
     * Vision : Khusus Gemini Vision API
   - Pintasan cepat 1 tombol (otomatis mati saat mengetik):
     * Crop & Deskripsi / Salin (IG/FB/TikTok) : ${cropShortcut} (cadangan: ${manifestCropShortcut})
     * Crop Saja (Semua Aplikasi / Foto Biasa) : ${cropOnlyShortcut} (cadangan: ${manifestCropOnlyShortcut})
     * Deteksi & Salin Deskripsi Saja          : ${descShortcut} (cadangan: ${manifestDescShortcut})

4. OCR Username Lokal Offline + Pelindung Baris Stories & Foto Zoom (Baru di v${EXTENSION_VERSION}):
   - Mesin Lokal kini dilengkapi OCR offline (Tesseract.js WASM lokal, 100% tanpa internet) yang membaca zona sempit header/caption tepat menempel pada foto utama.
   - Pelindung anti salah akun (baik di Gemini Vision maupun Mesin Lokal): secara tegas mengabaikan deretan lingkaran Stories ("Cerita Anda" / Stories tray) dan mengosongkan username jika foto sedang di-zoom sehingga menutupi header akun aslinya.
   - Tetap mendukung penuh Instagram Story (berhenti rapi di atas "Kirim pesan"), TikTok (biasa, LIVE, mode Clear tanpa teks), prosedur foto biasa tanpa gagal, verifikasi visual 2 tahap (dalam & luar bingkai), anti-zoom, dan snap rasio standar Google Photos.

5. Auto-Copy Deskripsi ke Clipboard:
   - Setiap kali akun Instagram (@username), TikTok (@username), atau Facebook (Nama Akun) terdeteksi (baik lewat Vision maupun OCR Lokal),
     teks otomatis disalin ke clipboard (dan tombol cepat "📋 Salin" muncul di badge).
   - Saat foto sedang di mode Edit (/edit), Anda cukup klik Simpan lalu tempel (Ctrl+V)
     di kolom "Tambahkan deskripsi" Google Photos.

6. Untuk debugging lebih lanjut, klik "Ekspor Log" di badge melayang atau popup.
   File JSON mencatat status API, hasil OCR lokal & pelindung baris Stories, rasio standar,
   verifikasi visual tahap 1 & 2, koordinat absolut 4 tuas, dan kalibrasi auto-zoom.
`;

  const ocrOffscreenHtml = `<!doctype html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <title>PhotoClipper Offline OCR Worker</title>
</head>
<body>
  <script src="ocr/tesseract.min.js"></script>
  <script src="ocr-offscreen.js"></script>
</body>
</html>
`;

  const ocrOffscreenJs = `// PhotoClipper v${EXTENSION_VERSION} — Offline Local OCR Offscreen Worker (Tesseract.js WASM)
// Berjalan 100% lokal menggunakan berkas di folder ocr/ tanpa koneksi internet atau CDN eksternal.

let workerPromise = null;
let idleTimer = null;
const IDLE_TERMINATE_MS = 90000;

function resetIdleTimer() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(async () => {
    if (workerPromise) {
      try {
        const w = await workerPromise;
        await w.terminate();
      } catch {}
      workerPromise = null;
    }
  }, IDLE_TERMINATE_MS);
}

async function getOcrWorker() {
  resetIdleTimer();
  if (!workerPromise) {
    workerPromise = (async () => {
      if (typeof Tesseract === 'undefined' || !Tesseract.createWorker) {
        throw new Error('Tesseract.js lokal tidak termuat di dokumen offscreen.');
      }
      const worker = await Tesseract.createWorker('eng', 1, {
        workerPath: chrome.runtime.getURL('ocr/worker.min.js'),
        corePath: chrome.runtime.getURL('ocr/tesseract-core-lstm.wasm.js'),
        langPath: chrome.runtime.getURL('ocr'),
        workerBlobURL: false,
        gzip: true,
        cacheMethod: 'none',
      });
      await worker.setParameters({
        tessedit_pageseg_mode: '6',
      });
      return worker;
    })().catch((err) => {
      workerPromise = null;
      throw err;
    });
  }
  return workerPromise;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.type !== 'OFFSCREEN_RUN_LOCAL_OCR') return false;

  (async () => {
    const startedAt = Date.now();
    try {
      const worker = await getOcrWorker();
      const regions = Array.isArray(msg.regions) ? msg.regions : [];
      const results = [];

      for (let i = 0; i < regions.length; i++) {
        const reg = regions[i];
        if (!reg || !reg.dataUrl) continue;
        const out = await worker.recognize(reg.dataUrl);
        const data = (out && out.data) || {};
        results.push({
          zone: reg.zone,
          text: data.text || '',
          confidence: typeof data.confidence === 'number' ? data.confidence : 0,
          stripWidth: reg.stripWidth || 0,
          lines: Array.isArray(data.lines)
            ? data.lines.map((l) => ({
                text: l.text || '',
                words: Array.isArray(l.words)
                  ? l.words.map((w) => ({ text: w.text || '', bbox: w.bbox || null }))
                  : [],
              }))
            : [],
        });
      }

      resetIdleTimer();
      sendResponse({ ok: true, results, durationMs: Date.now() - startedAt });
    } catch (err) {
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        durationMs: Date.now() - startedAt,
      });
    }
  })();

  return true;
});
`;

  return [
    {
      path: 'manifest.json',
      language: 'json',
      summary: `Konfigurasi Manifest V3 v${EXTENSION_VERSION}, izin scripting + offscreen OCR WASM, & pintasan keyboard.`,
      content: JSON.stringify(manifestObj, null, 2),
    },
    {
      path: 'background.js',
      language: 'javascript',
      summary: 'Service worker: badge status, auto-inject, offscreen OCR lokal offline, timeout API, & log HTTP detail.',
      content: backgroundJs,
    },
    {
      path: 'content.js',
      language: 'javascript',
      summary: 'Otomasi In-Place Google Photos + badge melayang + OCR username lokal & anti-Stories-tray.',
      content: contentJs,
    },
    {
      path: 'crop-engine.js',
      language: 'javascript',
      summary: 'Detektor batas foto lokal + pelindung baris Stories + parser OCR username post-anchored.',
      content: cropEngineJs,
    },
    {
      path: 'ocr-offscreen.html',
      language: 'html',
      summary: 'Dokumen Offscreen MV3 untuk menjalankan Tesseract.js OCR 100% offline.',
      content: ocrOffscreenHtml,
    },
    {
      path: 'ocr-offscreen.js',
      language: 'javascript',
      summary: 'Worker Tesseract.js WASM lokal (tanpa CDN) untuk membaca username header/caption postingan.',
      content: ocrOffscreenJs,
    },
    {
      path: 'logger.js',
      language: 'javascript',
      summary: 'Pencatat log aktivitas terstruktur (chrome.storage.local + console) hingga 800 entri.',
      content: loggerJs,
    },
    {
      path: 'popup.html',
      language: 'html',
      summary: 'Popup ekstensi dengan Crop & Deskripsi, Crop Saja (Semua Aplikasi), Diagnosa DOM, dan ekspor log.',
      content: popupHtml,
    },
    {
      path: 'popup.css',
      language: 'css',
      summary: 'Gaya antarmuka popup Chrome/Brave.',
      content: popupCss,
    },
    {
      path: 'popup.js',
      language: 'javascript',
      summary: 'Kontrol popup, pemicu auto-inject, error handling terstruktur, diagnosa DOM/API, & ekspor JSON.',
      content: popupJs,
    },
    {
      path: 'options.html',
      language: 'html',
      summary: 'Halaman opsi pintasan keyboard kustom (termasuk Crop Saja) dan Uji Koneksi Endpoint.',
      content: optionsHtml,
    },
    {
      path: 'options.js',
      language: 'javascript',
      summary: 'Perekam pintasan kustom dan penguji koneksi server Vision dari browser.',
      content: optionsJs,
    },
    {
      path: 'README-INSTALASI.txt',
      language: 'text',
      summary: 'Panduan instalasi, OCR lokal offline, pelindung baris Stories, dan debugging di Chrome/Brave.',
      content: readmeTxt,
    },
  ];
}
