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

export const EXTENSION_VERSION = '1.1.1';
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
    shortcuts.find((s) => s.id === 'crop_and_describe')?.combo ?? 'Alt+Shift+C';
  const descShortcut =
    shortcuts.find((s) => s.id === 'describe_only')?.combo ?? 'Alt+Shift+D';

  const manifestObj = {
    manifest_version: 3,
    name: 'PhotoClipper — Auto Crop Google Photos',
    version: EXTENSION_VERSION,
    description:
      'Potong otomatis hasil screenshot Instagram/Facebook langsung di Google Photos dan tulis deskripsi akun secara otomatis.',
    permissions: ['activeTab', 'storage', 'scripting'],
    host_permissions: [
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
          default: toChromeManifestShortcut(cropShortcut),
        },
        description: 'Crop screenshot & isi deskripsi akun otomatis di Google Photos',
      },
      describe_only: {
        suggested_key: {
          default: toChromeManifestShortcut(descShortcut),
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

async function fetchJsonWithDiagnostics(url, fetchOptions) {
  const startedAt = Date.now();
  try {
    const resp = await fetch(url, fetchOptions);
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
          '). URL dev AI Studio memerlukan sesi login browser atau diblokir IAP.',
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
    return {
      ok: false,
      error: 'Gagal terhubung ke ' + url + ': ' + String(err && err.message ? err.message : err),
      diagnostics: {
        requestUrl: url,
        durationMs: Date.now() - startedAt,
        networkError: String(err && err.stack ? err.stack : err),
      },
    };
  }
}

chrome.runtime.onInstalled.addListener(async (details) => {
  const existing = await chrome.storage.local.get('photocropper_gp_settings');
  const prevApiUrl = existing.photocropper_gp_settings && existing.photocropper_gp_settings.apiBaseUrl;
  const isLegacyPreviewUrl = typeof prevApiUrl === 'string' && /https:\\/\\/ais-(dev|pre)-/i.test(prevApiUrl);
  if (!existing.photocropper_gp_settings) {
    await chrome.storage.local.set({ photocropper_gp_settings: DEFAULT_SETTINGS });
  } else if ((!prevApiUrl || isLegacyPreviewUrl) && DEFAULT_SETTINGS.apiBaseUrl) {
    await chrome.storage.local.set({
      photocropper_gp_settings: {
        ...existing.photocropper_gp_settings,
        apiBaseUrl: DEFAULT_SETTINGS.apiBaseUrl,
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
      await appendBgLog({
        level: 'STEP',
        stage: 'DETECT',
        message: 'Mengirim screenshot ke Gemini Vision API...',
        details: {
          targetUrl,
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
        }),
      });

      await appendBgLog({
        level: result.ok ? 'SUCCESS' : 'ERROR',
        stage: 'DETECT',
        durationMs: result.diagnostics && result.diagnostics.durationMs,
        errorCode: result.ok ? undefined : (result.code || 'ERR_NETWORK_API'),
        message: result.ok
          ? 'Respons Gemini Vision diterima: platform=' + (result.data && result.data.platform) + ', desc=' + (result.data && result.data.formattedDescription)
          : 'Gemini Vision API gagal: ' + result.error,
        details: { ...result.diagnostics, responseData: result.data },
      });

      sendResponse(result);
    })();
    return true;
  }

  return false;
});
`;

  const contentJs = `// PhotoClipper v${EXTENSION_VERSION} — Google Photos In-Place DOM Automation & Deep Diagnostics
(function initGooglePhotosAutomation() {
  if (window.__photoClipperInitializedVersion === ${JSON.stringify(EXTENSION_VERSION)}) return;
  window.__photoClipperInitializedVersion = ${JSON.stringify(EXTENSION_VERSION)};

  const DEFAULT_SHORTCUTS = ${JSON.stringify(defaultShortcutMap)};
  let isRunning = false;
  let activeShortcuts = { ...DEFAULT_SHORTCUTS };

  chrome.storage.local.get('photocropper_gp_settings').then((res) => {
    const saved = res && res.photocropper_gp_settings && res.photocropper_gp_settings.shortcuts;
    if (saved) activeShortcuts = { ...DEFAULT_SHORTCUTS, ...saved };
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.photocropper_gp_settings && changes.photocropper_gp_settings.newValue) {
      const next = changes.photocropper_gp_settings.newValue.shortcuts;
      if (next) activeShortcuts = { ...DEFAULT_SHORTCUTS, ...next };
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
   * Finds ALL visible large photo surfaces (<img> in viewer mode and <canvas> in Edit mode)
   * and returns the best active target along with full diagnostic candidates.
   */
  function inspectMediaTargets() {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const imgCandidates = [];
    const canvasCandidates = [];

    for (const img of Array.from(document.querySelectorAll('img'))) {
      const rect = img.getBoundingClientRect();
      if (rect.width < 120 || rect.height < 120) continue;
      if (rect.right < 0 || rect.left > vw || rect.bottom < 0 || rect.top > vh) continue;
      let srcHost = '';
      try { srcHost = new URL(img.currentSrc || img.src || '').host; } catch {}
      imgCandidates.push({
        el: img,
        kind: 'img',
        area: rect.width * rect.height,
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
      if (rect.right < 0 || rect.left > vw || rect.bottom < 0 || rect.top > vh) continue;
      canvasCandidates.push({
        el: cv,
        kind: 'canvas',
        area: rect.width * rect.height,
        canvasSize: { w: cv.width, h: cv.height },
        rect: roundRect(rect),
        ariaLabel: cv.getAttribute('aria-label') || undefined,
        jsname: cv.getAttribute('jsname') || undefined,
      });
    }

    imgCandidates.sort((a, b) => b.area - a.area);
    canvasCandidates.sort((a, b) => b.area - a.area);

    const bestCanvas = canvasCandidates[0] || null;
    const bestImg = imgCandidates.find((c) => c.complete && c.naturalWidth >= 180) || imgCandidates[0] || null;
    // In Google Photos Edit mode, a full-stage <canvas> is visible over/instead of <img>
    const best = bestCanvas || bestImg;

    return {
      best,
      isInEditCanvas: Boolean(bestCanvas),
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
    const resp = await chrome.runtime.sendMessage({ type: 'CAPTURE_VISIBLE_PHOTO' });
    if (!resp || !resp.ok || !resp.dataUrl) {
      throw {
        code: 'ERR_NO_PHOTO_ELEMENT',
        title: 'Gagal Mengambil Gambar Viewport',
        detail: (resp && resp.error) || 'Capture tab tidak mengembalikan gambar.',
        recovery: 'Pastikan jendela Chrome/Brave aktif dan foto tampil penuh di layar.',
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
    const findTextarea = () =>
      document.querySelector(
        'textarea[aria-label*="deskripsi" i], textarea[aria-label*="description" i], textarea[placeholder*="deskripsi" i], textarea[placeholder*="description" i]'
      );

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

  async function simulatePointerDrag(startX, startY, endX, endY, explicitTarget, steps = 16) {
    const hitEl = explicitTarget || document.elementFromPoint(startX, startY) || document.body;
    const hitInfo = describeEl(hitEl);
    const common = {
      bubbles: true,
      cancelable: true,
      composed: true,
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true,
      button: 0,
      pressure: 0.5,
    };

    hitEl.dispatchEvent(new PointerEvent('pointerover', { ...common, clientX: startX, clientY: startY, buttons: 0 }));
    hitEl.dispatchEvent(new PointerEvent('pointerenter', { ...common, bubbles: false, clientX: startX, clientY: startY, buttons: 0 }));
    hitEl.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: startX, clientY: startY }));
    hitEl.dispatchEvent(new PointerEvent('pointermove', { ...common, clientX: startX, clientY: startY, buttons: 0 }));
    await sleep(30);

    hitEl.dispatchEvent(new PointerEvent('pointerdown', { ...common, clientX: startX, clientY: startY, buttons: 1 }));
    hitEl.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: startX, clientY: startY, button: 0, buttons: 1 }));

    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const cx = startX + (endX - startX) * t;
      const cy = startY + (endY - startY) * t;
      hitEl.dispatchEvent(new PointerEvent('pointermove', { ...common, clientX: cx, clientY: cy, buttons: 1 }));
      document.dispatchEvent(new PointerEvent('pointermove', { ...common, clientX: cx, clientY: cy, buttons: 1 }));
      window.dispatchEvent(new PointerEvent('pointermove', { ...common, clientX: cx, clientY: cy, buttons: 1 }));
      document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, button: 0, buttons: 1 }));
      await sleep(22);
    }

    hitEl.dispatchEvent(new PointerEvent('pointerup', { ...common, clientX: endX, clientY: endY, buttons: 0, pressure: 0 }));
    document.dispatchEvent(new PointerEvent('pointerup', { ...common, clientX: endX, clientY: endY, buttons: 0, pressure: 0 }));
    window.dispatchEvent(new PointerEvent('pointerup', { ...common, clientX: endX, clientY: endY, buttons: 0, pressure: 0 }));
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: endX, clientY: endY, button: 0, buttons: 0 }));

    return {
      targetElement: hitInfo,
      from: { x: Math.round(startX), y: Math.round(startY) },
      to: { x: Math.round(endX), y: Math.round(endY) },
    };
  }

  function computeCanvasSampleDiff(canvasA, canvasB) {
    if (!canvasA || !canvasB || canvasA.width !== canvasB.width || canvasA.height !== canvasB.height) {
      return -1;
    }
    const ctxA = canvasA.getContext('2d', { willReadFrequently: true });
    const ctxB = canvasB.getContext('2d', { willReadFrequently: true });
    const a = ctxA.getImageData(0, 0, canvasA.width, canvasA.height).data;
    const b = ctxB.getImageData(0, 0, canvasB.width, canvasB.height).data;
    let changed = 0;
    let sampled = 0;
    const step = Math.max(4, Math.floor((canvasA.width * canvasA.height) / 4000)) * 4;
    for (let i = 0; i < a.length; i += step) {
      const diff = Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
      if (diff > 24) changed++;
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
      await sleep(450);
    } else {
      await window.PhotoClipperLogger.appendLog({
        level: 'INFO',
        stage: 'CROP_EDITOR',
        message: 'Halaman sudah berada di mode Edit Google Photos; langsung membuka tab Pangkas (Crop).',
      });
    }

    const cropTabBtn = await waitForElement(
      () => findButtonByLabels([/^crop$/i, /^pangkas$/i, /crop & rotate/i, /potong & putar/i, /pangkas & putar/i, /pangkas/i, /crop/i]),
      4500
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
        detail: 'Tab Crop & Rotate tidak muncul dalam 4.5 detik setelah membuka Edit.',
        recovery: 'Klik tombol Edit secara manual lalu buka tab Pangkas (Crop) untuk memverifikasi akses.',
      };
    }

    cropTabBtn.click();
    await sleep(750);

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

    // Capture editor stage BEFORE drag to:
    // (1) Find the EXACT inner rendered photo rect inside the pillarboxed 1006x623 editor canvas!
    // (2) Verify visually after dragging whether the crop frame actually moved!
    const beforeCapture = await captureRectCanvas(stageRect);
    const beforeCtx = beforeCapture.canvas.getContext('2d', { willReadFrequently: true });
    const beforeData = beforeCtx.getImageData(0, 0, beforeCapture.canvas.width, beforeCapture.canvas.height);
    const innerFrame = window.PhotoClipperEngine.detectRenderedFrameInViewportRGBA(
      beforeData.data,
      beforeCapture.canvas.width,
      beforeCapture.canvas.height
    );

    // Compute exact screen-pixel bounding box of the rendered photo inside the editor stage
    let photoScreenRect;
    let rectMethod = 'stage_full';
    if (innerFrame.found) {
      rectMethod = 'pixel_pillarbox_scan';
      photoScreenRect = {
        left: stageRect.left + innerFrame.normalized.x * stageRect.width,
        top: stageRect.top + innerFrame.normalized.y * stageRect.height,
        width: innerFrame.normalized.width * stageRect.width,
        height: innerFrame.normalized.height * stageRect.height,
      };
    } else if (preEditAspectRatio && preEditAspectRatio > 0.2 && preEditAspectRatio < 5) {
      rectMethod = 'aspect_ratio_fit';
      const stageRatio = stageRect.width / Math.max(1, stageRect.height);
      if (preEditAspectRatio < stageRatio) {
        const pw = stageRect.height * preEditAspectRatio;
        photoScreenRect = {
          left: stageRect.left + (stageRect.width - pw) / 2,
          top: stageRect.top,
          width: pw,
          height: stageRect.height,
        };
      } else {
        const ph = stageRect.width / preEditAspectRatio;
        photoScreenRect = {
          left: stageRect.left,
          top: stageRect.top + (stageRect.height - ph) / 2,
          width: stageRect.width,
          height: ph,
        };
      }
    } else {
      photoScreenRect = {
        left: stageRect.left,
        top: stageRect.top,
        width: stageRect.width,
        height: stageRect.height,
      };
    }

    const photoRight = photoScreenRect.left + photoScreenRect.width;
    const photoBottom = photoScreenRect.top + photoScreenRect.height;

    const targetLeft = photoScreenRect.left + cropBox.x * photoScreenRect.width;
    const targetTop = photoScreenRect.top + cropBox.y * photoScreenRect.height;
    const targetRight = photoScreenRect.left + (cropBox.x + cropBox.width) * photoScreenRect.width;
    const targetBottom = photoScreenRect.top + (cropBox.y + cropBox.height) * photoScreenRect.height;

    // Inspect DOM handles & what element sits at each photo corner right now
    const domHandles = findCropHandleElements();
    const cornerProbes = {
      topLeft: describeEl(document.elementFromPoint(photoScreenRect.left + 2, photoScreenRect.top + 2)),
      topRight: describeEl(document.elementFromPoint(photoRight - 2, photoScreenRect.top + 2)),
      bottomLeft: describeEl(document.elementFromPoint(photoScreenRect.left + 2, photoBottom - 2)),
      bottomRight: describeEl(document.elementFromPoint(photoRight - 2, photoBottom - 2)),
      topEdgeCenter: describeEl(document.elementFromPoint((photoScreenRect.left + photoRight) / 2, photoScreenRect.top + 2)),
      bottomEdgeCenter: describeEl(document.elementFromPoint((photoScreenRect.left + photoRight) / 2, photoBottom - 2)),
    };

    await window.PhotoClipperLogger.appendLog({
      level: 'STEP',
      stage: 'CROP_DRAG',
      message: 'Koordinat bingkai foto dalam editor terdeteksi (' + rectMethod + '). Menggeser handle crop...',
      details: {
        rectMethod,
        stageRect: roundRect(stageRect),
        innerFrameNormalized: innerFrame.normalized,
        photoScreenRect: {
          left: Math.round(photoScreenRect.left),
          top: Math.round(photoScreenRect.top),
          width: Math.round(photoScreenRect.width),
          height: Math.round(photoScreenRect.height),
        },
        cropBox,
        domHandlesFound: domHandles.length,
        domHandlesSample: domHandles.slice(0, 10).map((h) => ({ reason: h.reason, ...describeEl(h.el) })),
        cornerProbes,
      },
    });

    // Helper: pick closest real DOM handle near a corner if Google Photos exposed one
    const findClosestHandle = (cx, cy) => {
      let best = null;
      let bestDist = 48;
      for (const h of domHandles) {
        const hx = h.rect.left + h.rect.width / 2;
        const hy = h.rect.top + h.rect.height / 2;
        const d = Math.hypot(hx - cx, hy - cy);
        if (d < bestDist) {
          bestDist = d;
          best = { el: h.el, x: hx, y: hy };
        }
      }
      return best;
    };

    const tlHandle = findClosestHandle(photoScreenRect.left, photoScreenRect.top);
    const brHandle = findClosestHandle(photoRight, photoBottom);

    const tlTrace = await simulatePointerDrag(
      tlHandle ? tlHandle.x : photoScreenRect.left + 2,
      tlHandle ? tlHandle.y : photoScreenRect.top + 2,
      targetLeft,
      targetTop,
      tlHandle ? tlHandle.el : null
    );
    await sleep(220);

    const brTrace = await simulatePointerDrag(
      brHandle ? brHandle.x : photoRight - 2,
      brHandle ? brHandle.y : photoBottom - 2,
      targetRight,
      targetBottom,
      brHandle ? brHandle.el : null
    );
    await sleep(260);

    // Visual verification: compare editor canvas before vs after dragging!
    const afterCapture = await captureRectCanvas(stageRect);
    const visualChangeRatio = computeCanvasSampleDiff(beforeCapture.canvas, afterCapture.canvas);

    await window.PhotoClipperLogger.appendLog({
      level: visualChangeRatio >= 0.002 ? 'SUCCESS' : 'WARN',
      stage: 'CROP_DRAG',
      message:
        visualChangeRatio >= 0.002
          ? 'Pergeseran bingkai crop terverifikasi secara visual (perubahan piksel ' + Math.round(visualChangeRatio * 100) + '%).'
          : 'Drag selesai dijalankan tetapi perubahan visual editor sangat kecil (' + Math.round(visualChangeRatio * 1000) / 10 + '%). Ekspor log ini agar selector handle Google Photos bisa disesuaikan.',
      details: {
        visualChangeRatio,
        tlTrace,
        brTrace,
      },
    });

    return { visualChangeRatio, tlTrace, brTrace };
  }

  async function runWorkflow(mode = 'crop_and_describe') {
    if (isRunning) return { ok: false, error: { code: 'ERR_ABORTED', title: 'Proses Sedang Berjalan', detail: 'Tunggu proses sebelumnya selesai.' } };
    isRunning = true;
    const startedAt = Date.now();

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
      showToast('info', 'PhotoClipper — Menganalisis...', 'Memindai screenshot & membaca nama akun...');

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
        message: 'Hasil pemindaian lokal selesai (isSocial=' + localResult.isSocialScreenshot + ', tema=' + localResult.theme + ').',
        details: {
          mediaKind: media.best.kind,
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
      let apiErrorSummary = null;

      const base64 = photoCanvas.toDataURL('image/jpeg', 0.88).split(',')[1];
      const apiResp = await chrome.runtime.sendMessage({
        type: 'ANALYZE_SCREENSHOT_API',
        imageBase64: base64,
        mimeType: 'image/jpeg',
      });

      if (apiResp && apiResp.ok && apiResp.data) {
        finalPlatform = apiResp.data.platform || finalPlatform;
        finalDescription = apiResp.data.formattedDescription || null;
        if (apiResp.data.cropBox && apiResp.data.platform !== 'unknown') {
          finalCropBox = apiResp.data.cropBox;
        }
      } else {
        apiErrorSummary = (apiResp && apiResp.error) || 'API Vision tidak mengembalikan data.';
        if (!localResult.isSocialScreenshot) {
          throw {
            code: apiResp && apiResp.authBlocked ? 'ERR_NETWORK_API' : 'ERR_NOT_SOCIAL_SCREENSHOT',
            title: apiResp && apiResp.authBlocked
              ? 'Layanan Analisis Vision Memerlukan Akses'
              : 'Bukan Screenshot Postingan Instagram / Facebook',
            detail: apiErrorSummary + ' | Lokal: ' + localResult.reasoning,
            recovery: 'Periksa URL endpoint di Opsi Ekstensi (klik Uji Koneksi) atau pastikan foto adalah screenshot penuh IG/FB.',
          };
        }
      }

      await chrome.runtime.sendMessage({ type: 'SET_BADGE', status: 'running' });

      if (finalDescription) {
        await fillGooglePhotosDescription(finalDescription);
      } else if (mode === 'describe_only') {
        throw {
          code: 'ERR_USERNAME_NOT_FOUND',
          title: 'Username / Nama Akun Tidak Terbaca',
          detail: apiErrorSummary || 'Layanan analisis Vision tidak mengembalikan username/nama akun.',
          recovery: 'Buka Opsi Ekstensi lalu klik "Uji Koneksi Endpoint" dan ekspor log debug untuk melihat penyebab koneksi API.',
        };
      } else {
        await window.PhotoClipperLogger.appendLog({
          level: 'WARN',
          stage: 'DESCRIPTION',
          errorCode: 'ERR_USERNAME_NOT_FOUND',
          message: 'Deskripsi dilewati karena Vision API gagal membaca nama akun: ' + (apiErrorSummary || 'tidak diketahui'),
        });
      }

      let dragResult = null;
      if (mode === 'crop_and_describe') {
        dragResult = await applyInPlaceGooglePhotosCrop(finalCropBox, preEditAspectRatio);
      }

      const elapsed = Date.now() - startedAt;
      const hadCropWarning = dragResult && dragResult.visualChangeRatio < 0.002;
      const hadDescWarning = !finalDescription;

      if (hadCropWarning || hadDescWarning) {
        const warnParts = [];
        if (hadDescWarning) warnParts.push('Deskripsi gagal dibaca (' + (apiErrorSummary || 'Vision API tidak aktif') + ')');
        if (hadCropWarning) warnParts.push('Bingkai crop belum terdeteksi bergeser di kanvas Google Photos');
        const warnSummary = warnParts.join(' · ');

        await chrome.runtime.sendMessage({ type: 'SET_BADGE', status: 'error', title: 'Perhatian: ' + warnSummary });
        await window.PhotoClipperLogger.appendLog({
          level: 'WARN',
          stage: 'BADGE',
          durationMs: elapsed,
          message: 'Proses selesai dengan peringatan (' + elapsed + 'ms): ' + warnSummary,
          details: { platform: finalPlatform, description: finalDescription, cropBox: finalCropBox, dragResult },
        });
        showToast(
          'warn',
          'PhotoClipper — Perlu Pemeriksaan',
          warnSummary,
          'Klik ikon ekstensi → Ekspor Log Debug (.json) untuk melihat detail DOM & API lengkap.'
        );
        return { ok: false, warning: true, error: { code: 'ERR_CROP_EDITOR_UNAVAILABLE', title: 'Selesai dengan Peringatan', detail: warnSummary } };
      }

      await chrome.runtime.sendMessage({
        type: 'SET_BADGE',
        status: 'success',
        title: 'Selesai: ' + finalDescription,
      });
      await window.PhotoClipperLogger.appendLog({
        level: 'SUCCESS',
        stage: 'BADGE',
        durationMs: elapsed,
        message: 'Alur In-Place Google Photos berhasil penuh (' + elapsed + 'ms).',
        details: { platform: finalPlatform, description: finalDescription, cropBox: finalCropBox, dragResult },
      });

      showToast(
        'success',
        'PhotoClipper — Selesai',
        'Deskripsi "' + finalDescription + '" ditulis & bingkai crop telah disesuaikan.'
      );

      setTimeout(() => {
        chrome.runtime.sendMessage({ type: 'SET_BADGE', status: 'idle' });
      }, 6500);

      return { ok: true, description: finalDescription, cropBox: finalCropBox };
    } catch (err) {
      const code = (err && err.code) || 'ERR_CROP_EDITOR_UNAVAILABLE';
      const title = (err && err.title) || 'Proses Gagal';
      const detail = (err && err.detail) || String(err);
      const recovery = (err && err.recovery) || 'Ekspor log debug di popup ekstensi untuk analisis detail.';

      await chrome.runtime.sendMessage({ type: 'SET_BADGE', status: 'error', title: title + ': ' + detail });
      await window.PhotoClipperLogger.appendLog({
        level: 'ERROR',
        stage: 'CROP_EDITOR',
        errorCode: code,
        durationMs: Date.now() - startedAt,
        message: title + ' — ' + detail,
        details: { recovery },
      });
      showToast('error', 'Gagal [' + code + '] — ' + title, detail, recovery);
      return { ok: false, error: { code, title, detail, recovery } };
    } finally {
      isRunning = false;
    }
  }

  window.addEventListener('keydown', (e) => {
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || (e.target && e.target.isContentEditable)) return;

    const parts = [];
    if (e.ctrlKey) parts.push('Ctrl');
    if (e.altKey) parts.push('Alt');
    if (e.shiftKey) parts.push('Shift');
    if (e.metaKey) parts.push('Meta');
    const key = e.key && e.key.length === 1 ? e.key.toUpperCase() : e.key;
    if (!key || ['Control', 'Alt', 'Shift', 'Meta'].includes(key)) return;
    parts.push(key);
    const combo = parts.join('+').toLowerCase();

    for (const [actionId, bound] of Object.entries(activeShortcuts)) {
      if (String(bound).toLowerCase() === combo) {
        e.preventDefault();
        if (actionId === 'crop_and_describe' || actionId === 'describe_only') {
          runWorkflow(actionId);
        }
        break;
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
        <button id="btn-run-full" class="btn-primary">Crop &amp; Isi Deskripsi</button>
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
  width: 340px;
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
const btnDesc = document.getElementById('btn-run-desc');
const btnDiag = document.getElementById('btn-run-diag');
const resultBox = document.getElementById('result-box');
const errorBox = document.getElementById('error-box');

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

function showError(title, detail) {
  resultBox.classList.add('hidden');
  errorBox.classList.remove('hidden');
  errorBox.textContent = title + (detail ? '\\n' + detail : '');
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
    btnDesc.disabled = true;
  } else {
    tabInfoEl.textContent = 'Terhubung ke Google Photos. Anda dapat menjalankan crop atau mengambil Diagnosa DOM + Uji API untuk debugging.';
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
      showError('Gagal terhubung ke tab', (wrapped && wrapped.error) || 'Muat ulang tab Google Photos lalu coba lagi.');
      return;
    }
    const resp = wrapped.response;
    if (resp && resp.ok) {
      showSuccess(resp.description ? 'Selesai: ' + resp.description : 'Bingkai crop berhasil disesuaikan.');
    } else {
      const err = (resp && resp.error) || {};
      showError(err.title || 'Proses gagal', err.detail || 'Ekspor log debug untuk detail lengkap.');
    }
  } catch (e) {
    showError('Tidak dapat terhubung ke halaman', String(e));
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
      showError(apiText, domSummary + '\\nKlik "Ekspor Log Debug (.json)" untuk menyertakan detail lengkap.');
    }
  } finally {
    setBusy(false);
  }
}

btnFull.addEventListener('click', () => trigger('crop_and_describe'));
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
          <strong>Crop &amp; Isi Deskripsi Otomatis</strong><br />
          <small style="color:#64748b">Gunakan kombinasi Alt/Ctrl + Shift + Huruf</small>
        </div>
        <input id="sc-crop" type="text" readonly />
      </div>
      <div class="row">
        <div>
          <strong>Isi Deskripsi Akun Saja</strong><br />
          <small style="color:#64748b">Ketik Instagram @username / Facebook: Nama Akun</small>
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
const descInput = document.getElementById('sc-desc');
const apiInput = document.getElementById('api-url');
const msgEl = document.getElementById('msg');

function attachRecorder(inputEl) {
  inputEl.addEventListener('keydown', (e) => {
    e.preventDefault();
    if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return;
    if (!e.altKey && !e.ctrlKey && !e.metaKey) {
      msgEl.style.color = '#dc2626';
      msgEl.textContent = 'Gunakan minimal Alt atau Ctrl agar tidak mengganggu pengetikan deskripsi.';
      return;
    }
    const parts = [];
    if (e.ctrlKey) parts.push('Ctrl');
    if (e.altKey) parts.push('Alt');
    if (e.shiftKey) parts.push('Shift');
    if (e.metaKey) parts.push('Meta');
    parts.push(e.key.length === 1 ? e.key.toUpperCase() : e.key);
    inputEl.value = parts.join('+');
    msgEl.style.color = '#16a34a';
    msgEl.textContent = 'Pintasan direkam: ' + inputEl.value + '. Klik Simpan Pengaturan.';
  });
}

attachRecorder(cropInput);
attachRecorder(descInput);

chrome.storage.local.get('photocropper_gp_settings').then((res) => {
  const s = (res && res.photocropper_gp_settings) || DEFAULT_SETTINGS;
  cropInput.value = (s.shortcuts && s.shortcuts.crop_and_describe) || DEFAULT_SETTINGS.shortcuts.crop_and_describe;
  descInput.value = (s.shortcuts && s.shortcuts.describe_only) || DEFAULT_SETTINGS.shortcuts.describe_only;
  apiInput.value = (s.apiBaseUrl && s.apiBaseUrl.trim()) || DEFAULT_SETTINGS.apiBaseUrl || '';
});

document.getElementById('btn-save').addEventListener('click', async () => {
  const settings = {
    apiBaseUrl: apiInput.value.trim(),
    shortcuts: {
      crop_and_describe: cropInput.value.trim() || 'Alt+Shift+C',
      describe_only: descInput.value.trim() || 'Alt+Shift+D',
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

3. Buka satu foto screenshot Instagram/Facebook di https://photos.google.com/photo/...
   lalu klik ikon PhotoClipper di toolbar:
   - Klik "Diagnosa DOM & Uji Koneksi API" untuk memeriksa koneksi server & merekam struktur DOM Google Photos.
   - Klik "Crop & Isi Deskripsi" atau tekan pintasan Anda:
     * Crop & Isi Deskripsi : ${cropShortcut}
     * Isi Deskripsi Saja   : ${descShortcut}

4. Untuk debugging lebih lanjut, klik "Ekspor Log Debug (.json)" di popup ekstensi.
   File JSON kini mencatat: status HTTP & redirect API, dimensi kanvas editor,
   batas foto di dalam kanvas, elemen DOM di keempat sudut crop, dan rasio perubahan visual.
`;

  return [
    {
      path: 'manifest.json',
      language: 'json',
      summary: `Konfigurasi Manifest V3 v${EXTENSION_VERSION}, izin scripting auto-inject, & pintasan keyboard.`,
      content: JSON.stringify(manifestObj, null, 2),
    },
    {
      path: 'background.js',
      language: 'javascript',
      summary: 'Service worker: badge status, auto-inject content script, uji koneksi /api/health, & log HTTP API detail.',
      content: backgroundJs,
    },
    {
      path: 'content.js',
      language: 'javascript',
      summary: 'Otomasi In-Place Google Photos: deteksi frame foto di kanvas editor, probe sudut DOM, & verifikasi drag visual.',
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
      summary: 'Popup ekstensi dengan tombol Diagnosa DOM & Uji Koneksi API serta ekspor log lengkap.',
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
      summary: 'Kontrol popup, pemicu auto-inject, diagnosa DOM/API, dan ekspor paket debug JSON.',
      content: popupJs,
    },
    {
      path: 'options.html',
      language: 'html',
      summary: 'Halaman opsi pintasan keyboard kustom dan tombol Uji Koneksi Endpoint.',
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
      summary: 'Panduan instalasi, pembaruan ekstensi, dan debugging di Chrome/Brave.',
      content: readmeTxt,
    },
  ];
}
