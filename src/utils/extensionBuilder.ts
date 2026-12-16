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
}

export const EXTENSION_VERSION = '1.2.2';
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
      'Potong otomatis hasil screenshot Instagram/Facebook langsung di Google Photos dan tulis deskripsi akun secara otomatis.',
    permissions: ['activeTab', 'storage', 'scripting'],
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

  const loggerJs = `// PhotoClipper v${EXTENSION_VERSION} — Detailed Debug Activity Logger (chrome.storage.local)
(function initPhotoClipperLogger(globalScope) {
  const LOG_KEY = 'photocropper_gp_logs';
  const MAX_LOGS = 600;

  async function appendLog(entry) {
    const record = {
      id: 'log_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
      timestamp: new Date().toISOString(),
      level: entry.level || 'INFO',
      stage: entry.stage || 'INIT',
      message: String(entry.message || ''),
      durationMs: typeof entry.durationMs === 'number' ? entry.durationMs : undefined,
      errorCode: entry.errorCode || undefined,
      details: entry.details || undefined,
    };
    try {
      const prefix = '[PhotoClipper][' + record.level + '][' + record.stage + ']';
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
      await chrome.storage.local.set({ [LOG_KEY]: list.slice(0, MAX_LOGS) });
    } catch (err) {
      console.warn('[PhotoClipper] Gagal menyimpan log:', err);
    }
    return record;
  }

  async function getLogs() {
    const store = await chrome.storage.local.get(LOG_KEY);
    return Array.isArray(store[LOG_KEY]) ? store[LOG_KEY] : [];
  }

  async function clearLogs() {
    await chrome.storage.local.set({ [LOG_KEY]: [] });
  }

  globalScope.PhotoClipperLogger = { appendLog, getLogs, clearLogs, LOG_KEY };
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

    const borderSamples = [];
    const sampleBand = Math.max(2, Math.floor(height * 0.04));
    const stepX = Math.max(1, Math.floor(width / 60));

    for (let y = 0; y < sampleBand; y++) {
      for (let x = 0; x < width; x += stepX) {
        const i = (y * width + x) * 4;
        borderSamples.push([data[i], data[i + 1], data[i + 2]]);
      }
    }
    for (let y = height - sampleBand; y < height; y++) {
      for (let x = 0; x < width; x += stepX) {
        const i = (y * width + x) * 4;
        borderSamples.push([data[i], data[i + 1], data[i + 2]]);
      }
    }

    let sumR = 0, sumG = 0, sumB = 0;
    for (const [r, g, b] of borderSamples) {
      sumR += r; sumG += g; sumB += b;
    }
    const bgR = sumR / borderSamples.length;
    const bgG = sumG / borderSamples.length;
    const bgB = sumB / borderSamples.length;
    const theme = (0.299 * bgR + 0.587 * bgG + 0.114 * bgB) < 110 ? 'dark' : 'light';

    let borderMatch = 0;
    for (const [r, g, b] of borderSamples) {
      if (Math.abs(r - bgR) + Math.abs(g - bgG) + Math.abs(b - bgB) <= 75) {
        borderMatch++;
      }
    }
    const borderUniformity = borderMatch / borderSamples.length;

    const rowIsPhoto = new Uint8Array(height);
    const colStep = Math.max(1, Math.floor(width / 120));

    for (let y = 0; y < height; y++) {
      let bgHits = 0, sampled = 0, gradSum = 0, prevLuma = -1;
      for (let x = 0; x < width; x += colStep) {
        const i = (y * width + x) * 4;
        const r = data[i], g = data[i + 1], b = data[i + 2];
        if (Math.abs(r - bgR) + Math.abs(g - bgG) + Math.abs(b - bgB) <= 42) bgHits++;
        const luma = 0.299 * r + 0.587 * g + 0.114 * b;
        if (prevLuma >= 0) gradSum += Math.abs(luma - prevLuma);
        prevLuma = luma;
        sampled++;
      }
      const bgRatio = bgHits / Math.max(1, sampled);
      const avgGrad = gradSum / Math.max(1, sampled - 1);
      if (bgRatio < 0.58 || (bgRatio < 0.72 && avgGrad > 9)) {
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

    let leftEdge = 0, rightEdge = width - 1;
    const rowStep = Math.max(1, Math.floor((bestEnd - bestStart + 1) / 80));
    const isColPhoto = (x) => {
      let hits = 0, sampled = 0;
      for (let y = bestStart; y <= bestEnd; y += rowStep) {
        const i = (y * width + x) * 4;
        if (Math.abs(data[i] - bgR) + Math.abs(data[i + 1] - bgG) + Math.abs(data[i + 2] - bgB) <= 40) hits++;
        sampled++;
      }
      return hits / Math.max(1, sampled) < 0.72;
    };

    while (leftEdge < width * 0.4 && !isColPhoto(leftEdge)) leftEdge++;
    while (rightEdge > width * 0.6 && !isColPhoto(rightEdge)) rightEdge--;

    const x = leftEdge / width;
    const y = bestStart / height;
    const w = Math.max(0, (rightEdge - leftEdge + 1) / width);
    const h = Math.max(0, (bestEnd - bestStart + 1) / height);

    const topBar = y;
    const bottomBar = Math.max(0, 1 - (y + h));
    const hasChrome =
      (topBar >= 0.07 && bottomBar >= 0.08) ||
      (topBar + bottomBar >= 0.16 && borderUniformity >= 0.55);
    const isSocialScreenshot = hasChrome && w >= 0.25 && h >= 0.22 && (w * h) <= 0.92 && borderUniformity >= 0.52;

    return {
      isSocialScreenshot,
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
      confidence: isSocialScreenshot ? Number(Math.min(0.95, 0.68 + borderUniformity * 0.24).toFixed(2)) : 0.2,
      reasoning: isSocialScreenshot
        ? 'Terdeteksi bingkai UI screenshot tema ' + (theme === 'dark' ? 'gelap' : 'terang') + '.'
        : 'Tidak ditemukan bilah UI screenshot Instagram atau Facebook.',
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
    if (platform === 'facebook') {
      return 'Facebook: ' + cleaned;
    }
    return null;
  }

  globalScope.PhotoClipperEngine = {
    detectPhotoBoundsFromRGBA,
    detectRenderedFrameInViewportRGBA,
    formatDescription,
  };
})(typeof self !== 'undefined' ? self : window);
`;

  const backgroundJs = `// PhotoClipper v${EXTENSION_VERSION} — MV3 Background Service Worker
// Mengelola badge status ikon ekstensi, auto-inject content script, capture tab, & diagnosa API penuh.

const EXTENSION_VERSION = ${JSON.stringify(EXTENSION_VERSION)};
const DEFAULT_SETTINGS = {
  apiBaseUrl: ${JSON.stringify(apiBaseUrl)},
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
  await chrome.storage.local.set({ [key]: logs.slice(0, 600) });
}

async function getSettings() {
  const stored = await chrome.storage.local.get('photocropper_gp_settings');
  const saved = stored && stored.photocropper_gp_settings;
  return {
    apiBaseUrl: (saved && typeof saved.apiBaseUrl === 'string' && saved.apiBaseUrl.trim())
      ? saved.apiBaseUrl.trim()
      : DEFAULT_SETTINGS.apiBaseUrl,
    shortcuts: { ...DEFAULT_SETTINGS.shortcuts, ...((saved && saved.shortcuts) || {}) },
  };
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
        diagnostics: { ...diagnostics, bodySnippet },
      };
    }

    return { ok: true, data: parsed, diagnostics };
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
        shortcuts: mergedShortcuts,
      },
    });
  }
  const settings = await getSettings();
  await appendBgLog({
    level: 'INFO',
    stage: 'INIT',
    message: 'Ekstensi PhotoClipper v' + EXTENSION_VERSION + ' terpasang (' + details.reason + ').',
    details: { apiBaseUrl: settings.apiBaseUrl || '(kosong)', shortcuts: settings.shortcuts },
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
        credentials: 'include',
      });
      await appendBgLog({
        level: result.ok ? 'SUCCESS' : 'ERROR',
        stage: 'DETECT',
        message: result.ok
          ? 'Uji koneksi API berhasil (' + check.origin + '/api/health).'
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
      if (!check.ok) {
        await appendBgLog({
          level: 'WARN',
          stage: 'DETECT',
          message: 'Analisis Vision API dilewati: ' + check.error,
          details: { apiBaseUrl: settings.apiBaseUrl || '(kosong)' },
        });
        sendResponse(check);
        return;
      }

      const targetUrl = check.origin + '/api/analyze-screenshot';
      const reqMode = msg.mode || 'crop_and_describe';
      await appendBgLog({
        level: 'STEP',
        stage: 'DETECT',
        message: 'Mengirim screenshot ke Gemini Vision API (mode=' + reqMode + ')...',
        details: {
          targetUrl,
          mode: reqMode,
          mimeType: msg.mimeType || 'image/jpeg',
          base64Chars: msg.imageBase64 ? msg.imageBase64.length : 0,
        },
      });

      const result = await fetchJsonWithDiagnostics(targetUrl, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: msg.imageBase64,
          mimeType: msg.mimeType || 'image/jpeg',
          mode: reqMode,
        }),
      }, 40000);

      await appendBgLog({
        level: result.ok ? 'SUCCESS' : 'ERROR',
        stage: 'DETECT',
        durationMs: result.diagnostics && result.diagnostics.durationMs,
        errorCode: result.ok ? undefined : (result.code || 'ERR_NETWORK_API'),
        message: result.ok
          ? 'Respons Gemini Vision diterima: platform=' + (result.data && result.data.platform) + ', cropValid=' + (result.data && result.data.cropBoxValid) + ', desc=' + ((result.data && result.data.formattedDescription) || '(kosong)')
          : 'Gemini Vision API gagal: ' + result.error,
        details: { ...result.diagnostics, responseData: result.data },
      });

      sendResponse(result);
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
  let syncFloatingBadgeShortcuts = () => {};

  chrome.storage.local.get('photocropper_gp_settings').then((res) => {
    const saved = res && res.photocropper_gp_settings && res.photocropper_gp_settings.shortcuts;
    if (saved) activeShortcuts = { ...DEFAULT_SHORTCUTS, ...saved };
    syncFloatingBadgeShortcuts();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.photocropper_gp_settings && changes.photocropper_gp_settings.newValue) {
      const next = changes.photocropper_gp_settings.newValue.shortcuts;
      if (next) activeShortcuts = { ...DEFAULT_SHORTCUTS, ...next };
      syncFloatingBadgeShortcuts();
    }
  });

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

  function showToast(type, title, detail, recovery) {
    const existing = document.getElementById('pcgp-toast-root');
    if (existing) existing.remove();

    const root = document.createElement('div');
    root.id = 'pcgp-toast-root';
    root.setAttribute('role', 'status');
    root.style.cssText =
      'position:fixed;bottom:24px;right:24px;z-index:2147483647;max-width:400px;' +
      'background:#0F172A;color:#F8FAFC;border:1px solid ' +
      (type === 'error' ? '#DC2626' : type === 'warn' ? '#D97706' : type === 'success' ? '#16A34A' : '#334155') +
      ';border-radius:10px;padding:14px 16px;font-family:system-ui,-apple-system,sans-serif;' +
      'font-size:13px;line-height:1.45;box-shadow:0 12px 32px rgba(0,0,0,0.4);';

    const titleEl = document.createElement('div');
    titleEl.style.cssText =
      'font-weight:600;margin-bottom:4px;color:' +
      (type === 'error' ? '#FCA5A5' : type === 'warn' ? '#FCD34D' : type === 'success' ? '#86EFAC' : '#93C5FD');
    titleEl.textContent = title;
    root.appendChild(titleEl);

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

    document.body.appendChild(root);
    setTimeout(() => {
      if (root.parentNode) root.remove();
    }, type === 'error' || type === 'warn' ? 10000 : 5500);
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
    const visibleButtons = Array.from(document.querySelectorAll('button, [role="button"], [role="tab"]'))
      .map((el) => {
        const r = el.getBoundingClientRect();
        if (r.width < 8 || r.height < 8) return null;
        if (r.right < 0 || r.left > window.innerWidth || r.bottom < 0 || r.top > window.innerHeight) return null;
        return {
          tag: el.tagName,
          role: el.getAttribute('role') || undefined,
          ariaLabel: el.getAttribute('aria-label') || undefined,
          dataTooltip: el.getAttribute('data-tooltip') || undefined,
          text: (el.textContent || '').trim().slice(0, 40) || undefined,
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
          ? 'Buka chrome://extensions → PhotoClipper → aktifkan izin akses situs (atau muat ulang ekstensi v1.2.1), lalu coba lagi.'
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

  function detectPlatformHintFromPageText() {
    const text = (document.body && document.body.innerText) || '';
    const match = text.match(/Screenshot[_\\-0-9A-Za-z]+(Instagram|Facebook)[_\\-0-9A-Za-z]*\\.(png|jpg|jpeg|webp)/i);
    if (!match) return null;
    return {
      fileName: match[0],
      platformHint: match[1].toLowerCase(),
    };
  }

  async function fillGooglePhotosDescription(descriptionText) {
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
        level: 'STEP',
        stage: 'INFO_PANEL',
        message: infoBtn ? 'Mengklik tombol Info Google Photos...' : 'Tombol Info tidak ketemu, mengirim pintasan "i"...',
        details: { infoBtn: describeEl(infoBtn) },
      });
      if (infoBtn) {
        infoBtn.click();
      } else {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'i', code: 'KeyI', bubbles: true }));
      }
      textarea = await waitForElement(findTextarea, 4000);
    }

    if (!textarea) {
      const snap = collectDomDiagnosticSnapshot('after_info_panel_timeout');
      await window.PhotoClipperLogger.appendLog({
        level: 'ERROR',
        stage: 'INFO_PANEL',
        errorCode: 'ERR_DESCRIPTION_INPUT_MISSING',
        message: 'Kolom textarea deskripsi tidak muncul setelah membuka panel Info.',
        details: { textInputs: snap.textInputs, visibleButtons: snap.visibleButtons.slice(0, 15) },
      });
      throw {
        code: 'ERR_DESCRIPTION_INPUT_MISSING',
        title: 'Kolom "Tambahkan deskripsi" Tidak Ditemukan',
        detail: 'Panel Info terbuka namun kolom textarea deskripsi tidak muncul.',
        recovery: 'Pastikan foto milik akun Anda (bukan hanya-baca) lalu tekan "i" secara manual.',
      };
    }

    textarea.focus();
    const nativeSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    nativeSetter.call(textarea, descriptionText);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    textarea.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep(180);
    textarea.blur();

    await window.PhotoClipperLogger.appendLog({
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

  async function applyInPlaceGooglePhotosCrop(cropBox, preEditAspectRatio) {
    // Check if we are already inside Edit mode (<canvas> visible)
    const initialMedia = inspectMediaTargets();
    if (!initialMedia.isInEditCanvas) {
      const editBtn = findButtonByLabels([/^edit$/i, /^ubah$/i, /edit foto/i, /edit photo/i]);
      await window.PhotoClipperLogger.appendLog({
        level: 'STEP',
        stage: 'CROP_EDITOR',
        message: editBtn ? 'Mengklik tombol Edit Google Photos...' : 'Tombol Edit tidak ditemukan pada toolbar.',
        details: { editBtn: describeEl(editBtn) },
      });
      if (!editBtn) {
        throw {
          code: 'ERR_CROP_EDITOR_UNAVAILABLE',
          title: 'Tombol Edit Google Photos Tidak Ditemukan',
          detail: 'Kontrol Edit tidak tersedia pada tampilan foto ini.',
          recovery: 'Pastikan item ini adalah foto (bukan video) dan tombol Edit terlihat di bilah atas.',
        };
      }
      editBtn.click();
      await sleep(500);
    } else {
      await window.PhotoClipperLogger.appendLog({
        level: 'INFO',
        stage: 'CROP_EDITOR',
        message: 'Halaman sudah berada di mode Edit Google Photos; langsung membuka tab Pangkas (Crop).',
      });
    }

    const cropTabBtn = await waitForElement(
      () => findButtonByLabels([/^crop$/i, /^pangkas$/i, /crop & rotate/i, /potong & putar/i, /pangkas & putar/i, /pangkas/i, /crop/i]),
      5000
    );
    await window.PhotoClipperLogger.appendLog({
      level: 'STEP',
      stage: 'CROP_EDITOR',
      message: cropTabBtn ? 'Mengklik tab Pangkas / Crop...' : 'Tab Pangkas / Crop tidak ditemukan.',
      details: { cropTabBtn: describeEl(cropTabBtn) },
    });
    if (!cropTabBtn) {
      const snap = collectDomDiagnosticSnapshot('crop_tab_missing');
      await window.PhotoClipperLogger.appendLog({
        level: 'ERROR',
        stage: 'CROP_EDITOR',
        errorCode: 'ERR_CROP_EDITOR_UNAVAILABLE',
        message: 'Dump tombol yang terlihat saat tab Pangkas tidak ditemukan.',
        details: { visibleButtons: snap.visibleButtons },
      });
      throw {
        code: 'ERR_CROP_EDITOR_UNAVAILABLE',
        title: 'Alat Pangkas (Crop) Tidak Ditemukan',
        detail: 'Tab Crop & Rotate tidak muncul dalam 5 detik setelah membuka Edit.',
        recovery: 'Klik tombol Edit secara manual lalu buka tab Pangkas (Crop) untuk memverifikasi akses.',
      };
    }

    cropTabBtn.click();
    // Wait up to 2.2s for crop grab handles (GSHKke/ZESFgd) to move off (0,0) or settle after tab animation
    await sleep(600);
    await waitForElement(() => {
      const h = inspectGrabHandles();
      if (h.info.tl && h.info.br) {
        const dx = h.info.br.center.x - h.info.tl.center.x;
        const dy = h.info.br.center.y - h.info.tl.center.y;
        if (dx > 80 && dy > 80) return h.elements.tl;
      }
      return null;
    }, 1800, 150);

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
    const grabHandlesBefore = inspectGrabHandles();

    // Locate the bottom rotation slider ("Sudut rotasi" / "Rotation") so pixel scan NEVER includes it!
    const rotationSliderEl = document.querySelector(
      '[aria-label*="rotasi" i], [aria-label*="rotation" i], .SyBlvb'
    );
    const rotRect = rotationSliderEl ? rotationSliderEl.getBoundingClientRect() : null;
    const safeBottomLimitY =
      rotRect && rotRect.top > stageRect.top + 180
        ? rotRect.top - 10
        : stageRect.top + stageRect.height * 0.80;
    const safeHeightRatio = Math.max(
      0.45,
      Math.min(0.95, (safeBottomLimitY - stageRect.top) / Math.max(1, stageRect.height))
    );

    // Capture full editor stage BEFORE drag
    const beforeCapture = await captureRectCanvas(stageRect);

    // Scan ONLY the safe vertical zone above the rotation dial (excluding top 8px & bottom dial!)
    const safeScanH = Math.max(40, Math.floor(beforeCapture.canvas.height * safeHeightRatio));
    const safeCanvas = document.createElement('canvas');
    safeCanvas.width = beforeCapture.canvas.width;
    safeCanvas.height = safeScanH;
    safeCanvas.getContext('2d', { willReadFrequently: true }).drawImage(
      beforeCapture.canvas,
      0,
      0,
      beforeCapture.canvas.width,
      safeScanH,
      0,
      0,
      beforeCapture.canvas.width,
      safeScanH
    );
    const safeData = safeCanvas
      .getContext('2d', { willReadFrequently: true })
      .getImageData(0, 0, safeCanvas.width, safeCanvas.height);

    const innerFrame = window.PhotoClipperEngine.detectRenderedFrameInViewportRGBA(
      safeData.data,
      safeCanvas.width,
      safeCanvas.height
    );

    // Determine exact screen bounding box of the photo inside the Crop Editor
    let photoScreenRect;
    let rectMethod = 'stage_safe_fallback';
    let rawSafeScanRect = null;

    const tlInfo = grabHandlesBefore.info.tl;
    const brInfo = grabHandlesBefore.info.br;
    const handlesHaveRealRect =
      tlInfo &&
      brInfo &&
      brInfo.center.x - tlInfo.center.x > 80 &&
      brInfo.center.y - tlInfo.center.y > 80;

    if (handlesHaveRealRect) {
      rectMethod = 'dom_handles_exact';
      photoScreenRect = {
        left: tlInfo.center.x,
        top: tlInfo.center.y,
        width: brInfo.center.x - tlInfo.center.x,
        height: brInfo.center.y - tlInfo.center.y,
      };
    } else if (innerFrame.found) {
      rectMethod = 'rotation_safe_pixel_scan';
      const safeCssHeight = safeBottomLimitY - stageRect.top;
      rawSafeScanRect = {
        left: stageRect.left + innerFrame.normalized.x * stageRect.width,
        top: stageRect.top + innerFrame.normalized.y * safeCssHeight,
        width: innerFrame.normalized.width * stageRect.width,
        height: innerFrame.normalized.height * safeCssHeight,
      };
      photoScreenRect = { ...rawSafeScanRect };

      // Cross-check scanned width against true photo aspect ratio to eliminate side toolbar/UI artifacts
      if (preEditAspectRatio && preEditAspectRatio > 0.2 && preEditAspectRatio < 4) {
        const expectedW = photoScreenRect.height * preEditAspectRatio;
        const ratioErr = Math.abs(photoScreenRect.width - expectedW) / Math.max(1, expectedW);
        if (ratioErr > 0.12 && expectedW >= 80 && expectedW <= stageRect.width * 0.96) {
          rectMethod = 'rotation_safe_aspect_refined';
          const stageCenterX = stageRect.left + stageRect.width / 2;
          const scanCenterX = photoScreenRect.left + photoScreenRect.width / 2;
          // Use scanCenterX if reasonably near stage center, otherwise stageCenterX
          const useCenterX = Math.abs(scanCenterX - stageCenterX) < stageRect.width * 0.18 ? scanCenterX : stageCenterX;
          photoScreenRect.width = expectedW;
          photoScreenRect.left = useCenterX - expectedW / 2;
        }
      }
    } else if (preEditAspectRatio && preEditAspectRatio > 0.2 && preEditAspectRatio < 4) {
      rectMethod = 'aspect_ratio_above_dial';
      const availH = Math.max(160, safeBottomLimitY - stageRect.top - 24);
      const pw = Math.min(stageRect.width * 0.92, availH * preEditAspectRatio);
      const ph = pw / preEditAspectRatio;
      photoScreenRect = {
        left: stageRect.left + (stageRect.width - pw) / 2,
        top: stageRect.top + 14 + Math.max(0, (availH - ph) / 2),
        width: pw,
        height: ph,
      };
    } else {
      photoScreenRect = {
        left: stageRect.left + stageRect.width * 0.15,
        top: stageRect.top + 16,
        width: stageRect.width * 0.7,
        height: Math.max(200, safeBottomLimitY - stageRect.top - 24),
      };
    }

    const photoRight = photoScreenRect.left + photoScreenRect.width;
    const photoBottom = photoScreenRect.top + photoScreenRect.height;

    const targetLeft = photoScreenRect.left + cropBox.x * photoScreenRect.width;
    const targetTop = photoScreenRect.top + cropBox.y * photoScreenRect.height;
    const targetRight = photoScreenRect.left + (cropBox.x + cropBox.width) * photoScreenRect.width;
    const targetBottom = photoScreenRect.top + (cropBox.y + cropBox.height) * photoScreenRect.height;

    const cornerStacks = {
      topLeft: probePointStack(photoScreenRect.left, photoScreenRect.top),
      bottomRight: probePointStack(photoRight, photoBottom),
      topEdgeCenter: probePointStack((photoScreenRect.left + photoRight) / 2, photoScreenRect.top),
      bottomEdgeCenter: probePointStack((photoScreenRect.left + photoRight) / 2, photoBottom),
    };

    await window.PhotoClipperLogger.appendLog({
      level: 'STEP',
      stage: 'CROP_DRAG',
      message: 'Koordinat foto di editor terdeteksi (' + rectMethod + '). Memulai strategi geser bingkai crop...',
      details: {
        rectMethod,
        preEditAspectRatio: Number((preEditAspectRatio || 0).toFixed(4)),
        stageRect: roundRect(stageRect),
        rotationSliderRect: rotRect ? roundRect(rotRect) : null,
        safeBottomLimitY: Math.round(safeBottomLimitY),
        rawSafeScanRect: rawSafeScanRect
          ? {
              left: Math.round(rawSafeScanRect.left),
              top: Math.round(rawSafeScanRect.top),
              width: Math.round(rawSafeScanRect.width),
              height: Math.round(rawSafeScanRect.height),
            }
          : null,
        photoScreenRect: {
          left: Math.round(photoScreenRect.left),
          top: Math.round(photoScreenRect.top),
          width: Math.round(photoScreenRect.width),
          height: Math.round(photoScreenRect.height),
        },
        targetScreenRect: {
          left: Math.round(targetLeft),
          top: Math.round(targetTop),
          right: Math.round(targetRight),
          bottom: Math.round(targetBottom),
        },
        cropBox,
        grabHandlesBefore: grabHandlesBefore.info,
        cornerStacks,
      },
    });

    const strategiesTried = [];

    // --- STRATEGY A: Exact Corner Drag (DOM handle if positioned, else gesture overlay at exact photo corners) ---
    const tlTargetEl = handlesHaveRealRect ? grabHandlesBefore.elements.tl : null;
    const brTargetEl = handlesHaveRealRect ? grabHandlesBefore.elements.br : null;

    const tlTraceA = await simulatePointerDrag(
      photoScreenRect.left,
      photoScreenRect.top,
      targetLeft,
      targetTop,
      tlTargetEl
    );
    await sleep(220);

    const brTraceA = await simulatePointerDrag(
      photoRight,
      photoBottom,
      targetRight,
      targetBottom,
      brTargetEl
    );
    await sleep(280);

    let afterCapture = await captureRectCanvas(stageRect);
    let visualChangeRatio = computeCanvasSampleDiff(beforeCapture.canvas, afterCapture.canvas, safeHeightRatio);
    strategiesTried.push({
      strategy: 'A_corner_pointer_drag',
      visualChangeRatio,
      tlTrace: tlTraceA,
      brTrace: brTraceA,
    });

    // --- STRATEGY B: Edge-Center Drag directly on <canvas> / overlay (if Strategy A didn't move the frame) ---
    if (visualChangeRatio < 0.002) {
      const midX = (photoScreenRect.left + photoRight) / 2;
      const overlayEl = document.querySelector('.IiQozc') || stageEl;

      const topEdgeTrace = await simulatePointerDrag(
        midX,
        photoScreenRect.top + 3,
        midX,
        targetTop,
        stageEl
      );
      await sleep(220);

      const bottomEdgeTrace = await simulatePointerDrag(
        midX,
        photoBottom - 3,
        midX,
        targetBottom,
        stageEl
      );
      await sleep(240);

      // Also attempt left/right inset corners on overlayEl if horizontal crop is requested
      let overlayTlTrace = null;
      let overlayBrTrace = null;
      afterCapture = await captureRectCanvas(stageRect);
      visualChangeRatio = computeCanvasSampleDiff(beforeCapture.canvas, afterCapture.canvas, safeHeightRatio);

      if (visualChangeRatio < 0.002 && overlayEl && overlayEl !== stageEl) {
        overlayTlTrace = await simulatePointerDrag(
          photoScreenRect.left + 4,
          photoScreenRect.top + 4,
          targetLeft,
          targetTop,
          overlayEl
        );
        await sleep(200);
        overlayBrTrace = await simulatePointerDrag(
          photoRight - 4,
          photoBottom - 4,
          targetRight,
          targetBottom,
          overlayEl
        );
        await sleep(260);
        afterCapture = await captureRectCanvas(stageRect);
        visualChangeRatio = computeCanvasSampleDiff(beforeCapture.canvas, afterCapture.canvas, safeHeightRatio);
      }

      strategiesTried.push({
        strategy: 'B_edge_and_canvas_drag',
        visualChangeRatio,
        topEdgeTrace,
        bottomEdgeTrace,
        overlayTlTrace,
        overlayBrTrace,
      });
    }

    // --- STRATEGY C: Accessible role="slider" keyboard nudging on GSHKke / ZESFgd ---
    if (visualChangeRatio < 0.002 && (grabHandlesBefore.elements.tl || grabHandlesBefore.elements.br)) {
      const sendKeyNudge = async (el, key, count) => {
        if (!el || count <= 0) return 0;
        el.focus();
        await sleep(40);
        const keyCodeMap = { ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, ArrowRight: 39 };
        const code = keyCodeMap[key] || 0;
        for (let i = 0; i < count; i++) {
          el.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, keyCode: code, which: code, bubbles: true, cancelable: true, shiftKey: true }));
          el.dispatchEvent(new KeyboardEvent('keyup', { key, code: key, keyCode: code, which: code, bubbles: true, cancelable: true, shiftKey: true }));
          await sleep(18);
        }
        return count;
      };

      // Probe 6 nudges first to see if Google Photos moves handles via keyboard
      const tlEl = grabHandlesBefore.elements.tl;
      const brEl = grabHandlesBefore.elements.br;
      const topRatio = Math.max(0, Math.min(0.45, cropBox.y));
      const bottomRatio = Math.max(0, Math.min(0.45, 1 - (cropBox.y + cropBox.height)));
      const tlSteps = Math.max(4, Math.min(35, Math.round(topRatio * 60)));
      const brSteps = Math.max(4, Math.min(35, Math.round(bottomRatio * 60)));

      const tlNudged = await sendKeyNudge(tlEl, 'ArrowDown', tlSteps);
      await sleep(120);
      const brNudged = await sendKeyNudge(brEl, 'ArrowUp', brSteps);
      await sleep(260);

      afterCapture = await captureRectCanvas(stageRect);
      visualChangeRatio = computeCanvasSampleDiff(beforeCapture.canvas, afterCapture.canvas, safeHeightRatio);

      strategiesTried.push({
        strategy: 'C_slider_keyboard_nudge',
        visualChangeRatio,
        tlNudged,
        brNudged,
        handlesAfterKeyboard: inspectGrabHandles().info,
      });
    }

    const grabHandlesAfter = inspectGrabHandles().info;

    await window.PhotoClipperLogger.appendLog({
      level: visualChangeRatio >= 0.002 ? 'SUCCESS' : 'WARN',
      stage: 'CROP_DRAG',
      message:
        visualChangeRatio >= 0.002
          ? 'Pergeseran bingkai crop terverifikasi secara visual (perubahan piksel ' + Math.round(visualChangeRatio * 100) + '%).'
          : 'Semua strategi drag (' + strategiesTried.length + ') telah dicoba tetapi perubahan visual editor masih kecil (' + Math.round(visualChangeRatio * 1000) / 10 + '%).',
      details: {
        visualChangeRatio,
        strategiesTried,
        grabHandlesAfter,
      },
    });

    return { visualChangeRatio, strategiesTried, grabHandlesAfter };
  }

  // Reference to floating badge updater (set when badge mounts)
  let updateFloatingBadgeState = () => {};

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
    const isCropOnly = mode === 'crop_only';
    const isDescribeOnly = mode === 'describe_only';
    const needsCrop = mode === 'crop_and_describe' || isCropOnly;
    const needsDesc = mode === 'crop_and_describe' || isDescribeOnly;

    try {
      const preSnap = collectDomDiagnosticSnapshot('workflow_start_' + mode);
      await window.PhotoClipperLogger.appendLog({
        level: 'INFO',
        stage: 'CAPTURE',
        message: 'Memulai alur "' + mode + '" pada ' + window.location.pathname,
        details: preSnap,
      });

      if (!isSinglePhotoPage()) {
        throw {
          code: 'ERR_NOT_GOOGLE_PHOTOS',
          title: 'Bukan Halaman Foto Google Photos',
          detail: 'Buka satu foto screenshot secara penuh di photos.google.com/photo/... (saat ini: ' + window.location.pathname + ')',
          recovery: 'Klik salah satu foto screenshot di galeri Google Photos terlebih dahulu.',
        };
      }

      await chrome.runtime.sendMessage({ type: 'SET_BADGE', status: 'scanning' });
      updateFloatingBadgeState('scanning', isCropOnly ? 'Memindai area foto...' : 'Memindai screenshot...');
      showToast(
        'info',
        'PhotoClipper — Menganalisis...',
        isCropOnly
          ? 'Mendeteksi batas foto utama (mode Crop Saja)...'
          : isDescribeOnly
            ? 'Membaca platform & nama akun dari screenshot...'
            : 'Memindai area foto & membaca nama akun...'
      );

      const media = inspectMediaTargets();
      if (!media.best) {
        throw {
          code: 'ERR_NO_PHOTO_ELEMENT',
          title: 'Elemen Foto Tidak Ditemukan',
          detail: 'Tidak ditemukan elemen <img> atau <canvas> foto yang terlihat di layar.',
          recovery: 'Tunggu foto selesai dimuat lalu coba lagi, atau kirim log debug.',
        };
      }

      const targetRect = media.best.el.getBoundingClientRect();
      const rawCapture = await captureRectCanvas(targetRect);
      const { photoCanvas, stripped, frameInfo } = stripEditorPillarboxIfPresent(rawCapture.canvas);
      const preEditAspectRatio = photoCanvas.width / Math.max(1, photoCanvas.height);

      const ctx = photoCanvas.getContext('2d', { willReadFrequently: true });
      const imgData = ctx.getImageData(0, 0, photoCanvas.width, photoCanvas.height);

      const localResult = window.PhotoClipperEngine.detectPhotoBoundsFromRGBA(
        imgData.data,
        photoCanvas.width,
        photoCanvas.height
      );
      const pageHint = detectPlatformHintFromPageText();

      await window.PhotoClipperLogger.appendLog({
        level: 'STEP',
        stage: 'DETECT',
        message: 'Pemindaian lokal selesai (isSocial=' + localResult.isSocialScreenshot + ', tema=' + localResult.theme + ', rasio=' + preEditAspectRatio.toFixed(3) + ').',
        details: {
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
      let finalDescription = null;
      let finalCropBox = localResult.cropBox;
      let cropBoxSource = 'local_pixel_detector';
      let apiErrorSummary = null;

      const base64 = photoCanvas.toDataURL('image/jpeg', 0.88).split(',')[1];
      const apiResp = await chrome.runtime.sendMessage({
        type: 'ANALYZE_SCREENSHOT_API',
        imageBase64: base64,
        mimeType: 'image/jpeg',
        mode,
      });

      if (apiResp && apiResp.ok && apiResp.data) {
        finalPlatform = apiResp.data.platform || finalPlatform;
        if (needsDesc && apiResp.data.formattedDescription) {
          finalDescription = apiResp.data.formattedDescription;
        }
        if (apiResp.data.cropBox && apiResp.data.cropBoxValid !== false) {
          finalCropBox = apiResp.data.cropBox;
          cropBoxSource = 'gemini_vision_' + (apiResp.data.modelUsed || 'api');
        } else if (apiResp.data.cropBoxError) {
          await window.PhotoClipperLogger.appendLog({
            level: 'WARN',
            stage: 'DETECT',
            message: 'Koordinat crop dari Vision tidak valid (' + apiResp.data.cropBoxError + '); memakai deteksi piksel lokal.',
            details: { rawVisionBox: apiResp.data.rawVisionBox, fallbackCropBox: localResult.cropBox },
          });
        }
      } else {
        apiErrorSummary = (apiResp && apiResp.error) || 'API Vision tidak mengembalikan data.';
        // In crop_only mode we allow proceeding with local border detection if it found any valid crop region
        const hasUsableLocalBox =
          localResult &&
          localResult.cropBox &&
          localResult.cropBox.width >= 0.2 &&
          localResult.cropBox.height >= 0.2 &&
          localResult.cropBox.width * localResult.cropBox.height < 0.96;

        if (!isCropOnly && !localResult.isSocialScreenshot) {
          throw {
            code: apiResp && apiResp.authBlocked ? 'ERR_NETWORK_API' : 'ERR_NOT_SOCIAL_SCREENSHOT',
            title: apiResp && apiResp.authBlocked
              ? 'Layanan Analisis Vision Memerlukan Akses'
              : 'Bukan Screenshot Postingan Instagram / Facebook',
            detail: apiErrorSummary + ' | Lokal: ' + localResult.reasoning,
            recovery: 'Gunakan pilihan "Crop Saja (Semua Aplikasi)" untuk screenshot non-IG/FB, atau cek koneksi endpoint di Opsi.',
          };
        }
        if (isCropOnly && !hasUsableLocalBox) {
          throw {
            code: 'ERR_CROP_BOUNDS_INVALID',
            title: 'Batas Foto Tidak Terdeteksi',
            detail: 'Vision API gagal (' + apiErrorSummary + ') dan pemindai lokal tidak menemukan tepi UI yang jelas.',
            recovery: 'Pastikan screenshot memiliki area bingkai/header aplikasi di sekitar foto lalu coba ulang.',
          };
        }
      }

      // Guard: in crop_only mode, ensure we actually have a cropped region (not full 100%x100%)
      if (needsCrop && (!finalCropBox || finalCropBox.width < 0.15 || finalCropBox.height < 0.15)) {
        throw {
          code: 'ERR_CROP_BOUNDS_INVALID',
          title: 'Area Foto Terlalu Kecil atau Tidak Valid',
          detail: 'Koordinat crop yang terdeteksi berada di luar batas aman.',
          recovery: 'Coba lagi pada screenshot yang menampilkan foto utama secara jelas.',
        };
      }

      await chrome.runtime.sendMessage({ type: 'SET_BADGE', status: 'running' });
      updateFloatingBadgeState('running', isCropOnly ? 'Menggeser bingkai crop...' : 'Menerapkan ke Google Photos...');

      if (needsDesc) {
        if (finalDescription) {
          await fillGooglePhotosDescription(finalDescription);
        } else if (isDescribeOnly) {
          throw {
            code: 'ERR_USERNAME_NOT_FOUND',
            title: 'Username / Nama Akun Tidak Terbaca',
            detail: apiErrorSummary || 'Screenshot ini tidak menampilkan username Instagram atau nama akun Facebook yang jelas.',
            recovery: 'Untuk screenshot tanpa username (misalnya TikTok/Story), gunakan pilihan "Crop Saja (Semua Aplikasi)".',
          };
        } else {
          await window.PhotoClipperLogger.appendLog({
            level: 'WARN',
            stage: 'DESCRIPTION',
            errorCode: 'ERR_USERNAME_NOT_FOUND',
            message: 'Deskripsi dilewati karena nama akun tidak terbaca: ' + (apiErrorSummary || 'platform=' + finalPlatform),
          });
        }
      }

      let dragResult = null;
      if (needsCrop) {
        dragResult = await applyInPlaceGooglePhotosCrop(finalCropBox, preEditAspectRatio);
      }

      const elapsed = Date.now() - startedAt;
      const hadCropWarning = needsCrop && dragResult && dragResult.visualChangeRatio < 0.002;
      const hadDescWarning = needsDesc && !finalDescription;

      if (hadCropWarning || hadDescWarning) {
        const warnParts = [];
        if (hadDescWarning) warnParts.push('Deskripsi belum terbaca (' + (apiErrorSummary || 'akun tidak terlihat') + ')');
        if (hadCropWarning) warnParts.push('Bingkai crop belum terdeteksi bergeser di kanvas Google Photos');
        const warnSummary = warnParts.join(' · ');

        await chrome.runtime.sendMessage({ type: 'SET_BADGE', status: 'error', title: 'Perhatian: ' + warnSummary });
        updateFloatingBadgeState('error', warnSummary);
        await window.PhotoClipperLogger.appendLog({
          level: 'WARN',
          stage: 'BADGE',
          durationMs: elapsed,
          message: 'Proses selesai dengan peringatan (' + elapsed + 'ms): ' + warnSummary,
          details: { mode, cropBoxSource, platform: finalPlatform, description: finalDescription, cropBox: finalCropBox, dragResult },
        });
        showToast(
          'warn',
          'PhotoClipper — Perlu Pemeriksaan',
          warnSummary,
          'Klik Ekspor Log (.json) di badge melayang atau popup untuk melihat detail diagnosa lengkap.'
        );
        return {
          ok: false,
          warning: true,
          error: {
            code: hadCropWarning ? 'ERR_CROP_EDITOR_UNAVAILABLE' : 'ERR_USERNAME_NOT_FOUND',
            title: 'Selesai dengan Peringatan',
            detail: warnSummary,
          },
        };
      }

      const successSummary = isCropOnly
        ? 'Bingkai crop berhasil disesuaikan (' + cropBoxSource + ').'
        : isDescribeOnly
          ? 'Deskripsi "' + finalDescription + '" berhasil ditulis.'
          : 'Deskripsi "' + finalDescription + '" ditulis & bingkai crop disesuaikan.';

      await chrome.runtime.sendMessage({
        type: 'SET_BADGE',
        status: 'success',
        title: 'Selesai: ' + successSummary,
      });
      updateFloatingBadgeState('success', successSummary);
      await window.PhotoClipperLogger.appendLog({
        level: 'SUCCESS',
        stage: 'BADGE',
        durationMs: elapsed,
        message: 'Alur "' + mode + '" berhasil penuh (' + elapsed + 'ms).',
        details: { mode, cropBoxSource, platform: finalPlatform, description: finalDescription, cropBox: finalCropBox, dragResult },
      });

      showToast('success', 'PhotoClipper — Selesai', successSummary);

      setTimeout(() => {
        chrome.runtime.sendMessage({ type: 'SET_BADGE', status: 'idle' });
        updateFloatingBadgeState('idle', 'Siap di Google Photos');
      }, 6500);

      return { ok: true, mode, description: finalDescription, cropBox: finalCropBox };
    } catch (err) {
      const code = (err && err.code) || 'ERR_CROP_EDITOR_UNAVAILABLE';
      const title = (err && err.title) || 'Proses Gagal';
      const detail = (err && err.detail) || (err && err.message) || String(err);
      const recovery = (err && err.recovery) || 'Ekspor log debug untuk melihat rincian kegagalan.';

      await chrome.runtime.sendMessage({ type: 'SET_BADGE', status: 'error', title: title + ': ' + detail });
      updateFloatingBadgeState('error', title + ' — ' + detail);
      await window.PhotoClipperLogger.appendLog({
        level: 'ERROR',
        stage: 'CROP_EDITOR',
        errorCode: code,
        durationMs: Date.now() - startedAt,
        message: title + ' — ' + detail,
        details: { mode, recovery },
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
      'Crop & Isi Deskripsi',
      'Instagram @username / Facebook: Nama Akun',
      formatKbdLabel('crop_and_describe', '1'),
      true,
      () => runWorkflow('crop_and_describe')
    );
    const btnCropOnly = createActionBtn(
      'Crop Saja (Semua Aplikasi)',
      'TikTok, Story, IG, FB, X — tanpa isi deskripsi',
      formatKbdLabel('crop_only', '2'),
      false,
      () => runWorkflow('crop_only')
    );
    const btnDescOnly = createActionBtn(
      'Isi Deskripsi Saja',
      'Ketik sumber akun ke panel Info tanpa crop',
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
          message: 'Diagnosa dari badge melayang: ' + snap.images.length + ' img, ' + snap.canvases.length + ' canvas, ' + snap.cropHandleCandidates.length + ' handle.',
          details: snap,
        });
        if (apiHealth && apiHealth.ok) {
          updateFloatingBadgeState('success', 'API OK (HTTP ' + (apiHealth.diagnostics && apiHealth.diagnostics.httpStatus) + ') · ' + snap.images.length + ' foto terdeteksi');
        } else {
          updateFloatingBadgeState('error', 'API gagal: ' + ((apiHealth && apiHealth.error) || 'tidak terjangkau'));
        }
      }),
      makeTool('Ekspor Log', () => exportLogsDirectly()),
      makeTool('Opsi', () => chrome.runtime.sendMessage({ type: 'OPEN_OPTIONS_PAGE' }))
    );

    menu.append(btnFull, btnCropOnly, btnDescOnly, msgBox, tools);
    wrap.append(pill, menu);
    shadow.appendChild(wrap);

    // Smart menu orientation based on badge screen position
    const syncMenuAlignment = () => {
      const r = host.getBoundingClientRect();
      wrap.classList.toggle('align-left', r.left < window.innerWidth / 2);
      wrap.classList.toggle('open-up', r.top > window.innerHeight - 280);
    };

    // Hover open/close with forgiving 200ms bridge so cursor never drops the menu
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
    let lastPath = window.location.pathname;
    setInterval(() => {
      if (window.location.pathname !== lastPath) {
        lastPath = window.location.pathname;
        syncVisibility();
        updateFloatingBadgeState('idle', '');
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
      <div class="actions">
        <button id="btn-run-full" class="btn-primary">Crop &amp; Isi Deskripsi (IG / FB)</button>
        <button id="btn-run-crop-only" class="btn-secondary">Crop Saja (Semua Aplikasi · TikTok/Story/dll)</button>
        <button id="btn-run-desc" class="btn-secondary">Isi Deskripsi Saja</button>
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

  const popupCss = `* { box-sizing: border-box; margin: 0; padding: 0; }
body {
  width: 348px;
  font-family: system-ui, -apple-system, sans-serif;
  background: #ffffff;
  color: #0f172a;
  font-size: 13px;
}
.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  border-bottom: 1px solid #e2e8f0;
}
.title { font-weight: 700; font-size: 14px; }
.ver { font-weight: 500; font-size: 11px; color: #64748b; font-family: monospace; }
.status { font-size: 12px; font-weight: 600; color: #1a73e8; }
.main { padding: 14px 16px; display: flex; flex-direction: column; gap: 12px; }
.meta { font-size: 12px; color: #475569; line-height: 1.45; }
.actions { display: flex; flex-direction: column; gap: 8px; }
.btn-primary {
  width: 100%; padding: 9px 14px; border: none; border-radius: 8px;
  background: #1a73e8; color: #fff; font-weight: 600; cursor: pointer;
}
.btn-primary:hover { background: #1558b0; }
.btn-primary:disabled { opacity: 0.55; cursor: not-allowed; }
.btn-secondary {
  width: 100%; padding: 8px 14px; border: 1px solid #cbd5e1; border-radius: 8px;
  background: #fff; color: #1e293b; font-weight: 500; cursor: pointer;
}
.btn-secondary:hover { background: #f8fafc; }
.btn-secondary:disabled { opacity: 0.55; cursor: not-allowed; }
.result {
  padding: 10px 12px; border-radius: 8px; background: #f0fdf4;
  border: 1px solid #bbf7d0; color: #166534; font-size: 12px; line-height: 1.45;
  white-space: pre-wrap;
}
.error {
  padding: 10px 12px; border-radius: 8px; background: #fef2f2;
  border: 1px solid #fecaca; color: #991b1b; font-size: 12px; line-height: 1.45;
  white-space: pre-wrap;
}
.hidden { display: none; }
.footer-links {
  display: flex; justify-content: space-between; padding-top: 8px;
  border-top: 1px solid #f1f5f9;
}
.link-btn {
  background: none; border: none; color: #475569; font-size: 12px;
  cursor: pointer; text-decoration: underline;
}
.link-btn:hover { color: #0f172a; }
`;

  const popupJs = `const statusEl = document.getElementById('status-label');
const tabInfoEl = document.getElementById('tab-info');
const btnFull = document.getElementById('btn-run-full');
const btnCropOnly = document.getElementById('btn-run-crop-only');
const btnDesc = document.getElementById('btn-run-desc');
const btnDiag = document.getElementById('btn-run-diag');
const resultBox = document.getElementById('result-box');
const errorBox = document.getElementById('error-box');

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
  statusEl.textContent = 'Gagal';
  statusEl.style.color = '#dc2626';
}

function showSuccess(msg) {
  errorBox.classList.add('hidden');
  resultBox.classList.remove('hidden');
  resultBox.textContent = msg;
  statusEl.textContent = 'Selesai';
  statusEl.style.color = '#16a34a';
}

function setBusy(busy) {
  btnFull.disabled = busy;
  btnCropOnly.disabled = busy;
  btnDesc.disabled = busy;
  btnDiag.disabled = busy;
}

async function init() {
  const tab = await getActiveTab();
  const isPhotos = tab && tab.url && tab.url.startsWith('https://photos.google.com/');
  if (!isPhotos) {
    tabInfoEl.textContent = 'Tab aktif bukan Google Photos. Buka foto screenshot di photos.google.com terlebih dahulu.';
    statusEl.textContent = 'Nonaktif';
    statusEl.style.color = '#64748b';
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
  statusEl.textContent = 'Memproses...';
  statusEl.style.color = '#d97706';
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
        showSuccess('Crop selesai (tanpa deskripsi). Periksa bingkai lalu klik Selesai/Simpan di Google Photos.');
      } else {
        showSuccess(resp.description ? 'Selesai: ' + resp.description : 'Bingkai crop berhasil disesuaikan.');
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
  statusEl.textContent = 'Mendiagnosa...';
  statusEl.style.color = '#d97706';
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
      ? 'API Vision: TERHUBUNG (HTTP ' + (apiHealth.diagnostics && apiHealth.diagnostics.httpStatus) + ')'
      : 'API Vision: GAGAL — ' + ((apiHealth && apiHealth.error) || 'tidak terjangkau');

    if (apiHealth && apiHealth.ok) {
      showSuccess(apiText + '\\n' + domSummary + '\\nKlik "Ekspor Log Debug (.json)" untuk melihat detail penuh.');
    } else {
      showError(apiText, domSummary, 'Periksa koneksi internet atau URL Endpoint di menu Opsi.');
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
    <title>Pengaturan Pintasan &amp; Debug — PhotoClipper</title>
    <style>
      body { font-family: system-ui, -apple-system, sans-serif; max-width: 720px; margin: 32px auto; padding: 0 20px; color: #0f172a; background: #f8fafc; }
      h1 { font-size: 22px; margin-bottom: 6px; }
      p.sub { color: #475569; font-size: 14px; margin-bottom: 24px; }
      .panel { background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 20px; margin-bottom: 20px; }
      .row { display: flex; justify-content: space-between; align-items: center; padding: 12px 0; border-bottom: 1px solid #f1f5f9; gap: 12px; }
      .row:last-child { border-bottom: none; }
      input[type="text"], input[type="url"] { padding: 8px 10px; border: 1px solid #cbd5e1; border-radius: 6px; font-family: monospace; font-size: 13px; }
      button { padding: 8px 14px; border-radius: 6px; border: 1px solid #cbd5e1; background: #fff; cursor: pointer; font-weight: 500; }
      button.primary { background: #1a73e8; color: #fff; border-color: #1a73e8; }
      #msg { font-size: 13px; margin-top: 12px; color: #16a34a; min-height: 20px; white-space: pre-wrap; line-height: 1.45; }
    </style>
  </head>
  <body>
    <h1>Pengaturan PhotoClipper v${EXTENSION_VERSION}</h1>
    <p class="sub">Atur pintasan keyboard kustom dan uji koneksi layanan analisis screenshot untuk Chrome &amp; Brave.</p>
    <div class="panel">
      <div class="row">
        <div>
          <strong>Crop &amp; Isi Deskripsi Otomatis (IG / FB)</strong><br />
          <small style="color:#64748b">Boleh 1 tombol (bawaan: 1) atau kombinasi Alt+huruf · Cadangan: ${manifestCropShortcut}</small>
        </div>
        <input id="sc-crop" type="text" readonly />
      </div>
      <div class="row">
        <div>
          <strong>Crop Saja (Semua Aplikasi · TikTok/Story/X/dll)</strong><br />
          <small style="color:#64748b">Boleh 1 tombol (bawaan: 2) · Cadangan: ${manifestCropOnlyShortcut}</small>
        </div>
        <input id="sc-crop-only" type="text" readonly />
      </div>
      <div class="row">
        <div>
          <strong>Isi Deskripsi Akun Saja</strong><br />
          <small style="color:#64748b">Boleh 1 tombol (bawaan: 3) · Cadangan: ${manifestDescShortcut}</small>
        </div>
        <input id="sc-desc" type="text" readonly />
      </div>
      <div class="row">
        <div>
          <strong>Endpoint Layanan Analisis Vision</strong><br />
          <small style="color:#64748b">URL server pendamping PhotoClipper (HTTPS / localhost)</small>
        </div>
        <input id="api-url" type="url" style="width:280px" placeholder="${DEFAULT_EXTENSION_API_URL}" />
      </div>
      <div style="margin-top:14px;display:flex;flex-wrap:wrap;gap:10px;">
        <button id="btn-save" class="primary">Simpan Pengaturan</button>
        <button id="btn-test-api">Uji Koneksi Endpoint</button>
        <button id="btn-chrome-shortcuts">Buka Pintasan Bawaan Chrome/Brave</button>
      </div>
      <div id="msg"></div>
    </div>
    <script src="options.js"></script>
  </body>
</html>
`;

  const optionsJs = `const DEFAULT_SETTINGS = {
  apiBaseUrl: ${JSON.stringify(apiBaseUrl)},
  shortcuts: ${JSON.stringify(defaultShortcutMap)},
};

const cropInput = document.getElementById('sc-crop');
const cropOnlyInput = document.getElementById('sc-crop-only');
const descInput = document.getElementById('sc-desc');
const apiInput = document.getElementById('api-url');
const msgEl = document.getElementById('msg');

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
        msgEl.style.color = '#dc2626';
        msgEl.textContent = 'Shift saja tidak diizinkan. Tekan 1 tombol langsung (mis. 1, 2, 3) atau tambahkan Alt/Ctrl.';
        return;
      }
      if (BLOCKED_SINGLE.has(e.key) || BLOCKED_SINGLE.has(primary)) {
        msgEl.style.color = '#dc2626';
        msgEl.textContent = 'Tombol navigasi ini tidak dapat dipakai. Gunakan angka 1-9, huruf lain, atau Alt+tombol.';
        return;
      }
      if (GP_NATIVE_KEYS.has(primary)) {
        msgEl.style.color = '#dc2626';
        msgEl.textContent = 'Tombol "' + primary + '" sudah dipakai Google Photos. Pilih angka 1-9, huruf lain, atau Alt+' + primary + '.';
        return;
      }
      if (!/^[0-9A-Z]$/.test(primary) && !/^F([2-9]|10)$/i.test(primary)) {
        msgEl.style.color = '#dc2626';
        msgEl.textContent = 'Tombol tunggal yang didukung: angka 0-9, huruf A-Z (selain I/E/F/Z), atau F2-F10.';
        return;
      }
      inputEl.value = primary;
      msgEl.style.color = '#16a34a';
      msgEl.textContent = 'Pintasan 1 tombol direkam: ' + inputEl.value + ' (otomatis nonaktif saat mengetik). Klik Simpan Pengaturan.';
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
      msgEl.style.color = '#dc2626';
      msgEl.textContent = 'Pintasan ' + combo + ' dipakai bawaan browser. Pilih tombol lain.';
      return;
    }
    inputEl.value = combo;
    msgEl.style.color = '#16a34a';
    msgEl.textContent = 'Pintasan direkam: ' + inputEl.value + '. Klik Simpan Pengaturan.';
  });
}

attachRecorder(cropInput);
attachRecorder(cropOnlyInput);
attachRecorder(descInput);

chrome.storage.local.get('photocropper_gp_settings').then((res) => {
  const s = (res && res.photocropper_gp_settings) || DEFAULT_SETTINGS;
  cropInput.value = (s.shortcuts && s.shortcuts.crop_and_describe) || DEFAULT_SETTINGS.shortcuts.crop_and_describe || '1';
  cropOnlyInput.value = (s.shortcuts && s.shortcuts.crop_only) || DEFAULT_SETTINGS.shortcuts.crop_only || '2';
  descInput.value = (s.shortcuts && s.shortcuts.describe_only) || DEFAULT_SETTINGS.shortcuts.describe_only || '3';
  apiInput.value = (s.apiBaseUrl && s.apiBaseUrl.trim()) || DEFAULT_SETTINGS.apiBaseUrl || '';
});

document.getElementById('btn-save').addEventListener('click', async () => {
  const settings = {
    apiBaseUrl: apiInput.value.trim(),
    shortcuts: {
      crop_and_describe: cropInput.value.trim() || '1',
      crop_only: cropOnlyInput.value.trim() || '2',
      describe_only: descInput.value.trim() || '3',
    },
  };
  await chrome.storage.local.set({ photocropper_gp_settings: settings });
  msgEl.style.color = '#16a34a';
  msgEl.textContent = 'Pengaturan berhasil disimpan ke browser.';
});

document.getElementById('btn-test-api').addEventListener('click', async () => {
  msgEl.style.color = '#d97706';
  msgEl.textContent = 'Menguji koneksi ke ' + (apiInput.value.trim() || '(kosong)') + ' ...';
  const res = await chrome.runtime.sendMessage({
    type: 'TEST_API_HEALTH',
    apiBaseUrl: apiInput.value.trim(),
  });
  if (res && res.ok) {
    msgEl.style.color = '#16a34a';
    msgEl.textContent = 'Terhubung! HTTP ' + (res.diagnostics && res.diagnostics.httpStatus) + ' · Gemini siap: ' + (res.data && res.data.geminiConfigured);
  } else {
    msgEl.style.color = '#dc2626';
    msgEl.textContent = 'Gagal terhubung: ' + ((res && res.error) || 'Kesalahan tidak diketahui');
  }
});

document.getElementById('btn-chrome-shortcuts').addEventListener('click', () => {
  chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
});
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
   - Arahkan kursor (hover) ke badge atau tekan pintasan cepat 1 tombol (otomatis mati saat mengetik):
     * Crop & Isi Deskripsi (IG/FB) : ${cropShortcut} (cadangan: ${manifestCropShortcut})
     * Crop Saja (Semua Aplikasi)   : ${cropOnlyShortcut} (cadangan: ${manifestCropOnlyShortcut})
     * Isi Deskripsi Saja           : ${descShortcut} (cadangan: ${manifestDescShortcut})

4. Mode "Crop Saja (Semua Aplikasi)" mendukung screenshot dari TikTok, Story,
   Reels, X, WhatsApp, maupun aplikasi lain tanpa perlu username.

5. Untuk debugging lebih lanjut, klik "Ekspor Log" di badge melayang atau popup.
   File JSON mencatat status API, pemilihan slide aktif, koordinat 4 tuas ambil
   (grab handle) Google Photos, zona aman rotasi, dan hasil verifikasi visual.
`;

  return [
    {
      path: 'manifest.json',
      language: 'json',
      summary: `Konfigurasi Manifest V3 v${EXTENSION_VERSION}, izin scripting auto-inject, & pintasan keyboard termasuk Crop Saja.`,
      content: JSON.stringify(manifestObj, null, 2),
    },
    {
      path: 'background.js',
      language: 'javascript',
      summary: 'Service worker: badge status, auto-inject content script, timeout API, & log HTTP API detail.',
      content: backgroundJs,
    },
    {
      path: 'content.js',
      language: 'javascript',
      summary: 'Otomasi In-Place Google Photos + badge melayang lightbox (drag & hover) + strategi multi-handle crop.',
      content: contentJs,
    },
    {
      path: 'crop-engine.js',
      language: 'javascript',
      summary: 'Detektor batas foto lokal + pemindai pillarbox kanvas editor Google Photos.',
      content: cropEngineJs,
    },
    {
      path: 'logger.js',
      language: 'javascript',
      summary: 'Pencatat log aktivitas terstruktur (chrome.storage.local + console) hingga 600 entri.',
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
      summary: 'Panduan instalasi, badge melayang lightbox, mode Crop Saja, dan debugging di Chrome/Brave.',
      content: readmeTxt,
    },
  ];
}
