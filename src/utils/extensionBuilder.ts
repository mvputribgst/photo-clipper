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

export const EXTENSION_VERSION = '1.5.0';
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
  const MAX_LOGS = 800;

  async function appendLog(entry) {
    const record = {
      id: 'log_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
      timestamp: new Date().toISOString(),
      runId: entry.runId || undefined,
      level: entry.level || 'INFO',
      stage: entry.stage || 'INIT',
      message: String(entry.message || ''),
      durationMs: typeof entry.durationMs === 'number' ? entry.durationMs : undefined,
      errorCode: entry.errorCode || undefined,
      details: entry.details || undefined,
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

    const topSamples = [];
    const botSamples = [];
    const sampleBand = Math.max(2, Math.floor(height * 0.04));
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
    const colStep = Math.max(1, Math.floor(width / 120));

    for (let y = 0; y < height; y++) {
      let bgHits = 0, sampled = 0, gradSum = 0, prevLuma = -1;
      for (let x = 0; x < width; x += colStep) {
        const i = (y * width + x) * 4;
        const r = data[i], g = data[i + 1], b = data[i + 2];
        if (matchesBg(r, g, b, 42)) bgHits++;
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
        if (matchesBg(data[i], data[i + 1], data[i + 2], 40)) hits++;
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
      (topBar + bottomBar >= 0.16 && borderUniformity >= 0.55) ||
      (borderUniformity >= 0.72 && (topBar >= 0.08 || bottomBar >= 0.08));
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
        : 'Tidak ditemukan bilah UI screenshot yang cukup jelas.',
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

    if (adjustAxis === 'height') {
      const deltaH = targetH - cropBox.height;
      if (deltaH < 0) {
        const trim = -deltaH;
        let topFrac = 0.5;
        if (local && local.height >= 0.15) {
          const topOverhang = Math.max(0, local.y - cropBox.y);
          const bottomOverhang = Math.max(0, (cropBox.y + cropBox.height) - (local.y + local.height));
          const totalOverhang = topOverhang + bottomOverhang;
          if (totalOverhang >= 0.002) topFrac = topOverhang / totalOverhang;
        }
        nextY = cropBox.y + trim * topFrac;
        nextH = targetH;
      } else {
        nextY = cropBox.y - deltaH / 2;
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
          if (totalOverhang >= 0.002) leftFrac = leftOverhang / totalOverhang;
        }
        nextX = cropBox.x + trim * leftFrac;
        nextW = targetW;
      } else {
        nextX = cropBox.x - deltaW / 2;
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
    STANDARD_ASPECT_RATIOS,
    detectPhotoBoundsFromRGBA,
    detectRenderedFrameInViewportRGBA,
    snapCropBoxToStandardAspectRatio,
    inspectCroppedFrameEdgesRGBA,
    formatDescription,
  };
})(typeof self !== 'undefined' ? self : window);
`;

  const backgroundJs = `// PhotoClipper v${EXTENSION_VERSION} — MV3 Background Service Worker
// Mengelola badge status ikon ekstensi, auto-inject content script, capture tab, & diagnosa API penuh.

const EXTENSION_VERSION = ${JSON.stringify(EXTENSION_VERSION)};
const DEFAULT_SETTINGS = {
  apiBaseUrl: ${JSON.stringify(apiBaseUrl)},
  detectionEngine: 'auto',
  autoCopyDescription: true,
  snapStandardRatio: true,
  visualVerifyCrop: true,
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

      const result = await fetchJsonWithDiagnostics(targetUrl, {
        method: 'POST',
        credentials: 'omit',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: msg.imageBase64,
          mimeType: msg.mimeType || 'image/jpeg',
          mode: reqMode,
        }),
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

  function detectPlatformHintFromPageText() {
    const text = (document.body && document.body.innerText) || '';
    const match = text.match(/Screenshot[_\\-0-9A-Za-z]+(Instagram|Facebook)[_\\-0-9A-Za-z]*\\.(png|jpg|jpeg|webp)/i);
    if (!match) return null;
    return {
      fileName: match[0],
      platformHint: match[1].toLowerCase(),
    };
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
      await waitForEditorCanvasReady(runId, 4500);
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
     * Reusable 2-handle crop pass (TL -> closed-loop auto-zoom measurement -> BR)
     * Used for Pass 1 (initial crop) and Pass 2 (post-crop visual refinement if needed).
     */
    async function performTwoHandleCropPass(box, startHandles, startGeom, initialRotTop, passPrefix, minEdgeRatio = 0.012) {
      const passSteps = [];
      let curHandles = startHandles;
      let curGeom = startGeom;
      let tlMoved = false;
      let brMoved = false;

      const tlNeededX = box.x > minEdgeRatio;
      const tlNeededY = box.y > minEdgeRatio;
      const tlNeeded = tlNeededX || tlNeededY;
      const rightMargin = Math.max(0, 1 - (box.x + box.width));
      const bottomMargin = Math.max(0, 1 - (box.y + box.height));
      const brNeededX = rightMargin > minEdgeRatio;
      const brNeededY = bottomMargin > minEdgeRatio;
      let brActuallyNeeded = brNeededX || brNeededY;

      if (tlNeeded) {
        const targetX1 = tlNeededX ? curGeom.left + box.x * curGeom.width : curGeom.left;
        const targetY1 = tlNeededY ? curGeom.top + box.y * curGeom.height : curGeom.top;
        const dx1 = targetX1 - curGeom.left;
        const dy1 = targetY1 - curGeom.top;
        const grab1 = getSafeHandleGrabPoint('tl', curHandles.info.tl, initialRotTop, false);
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

        if (!tlMoved && Math.hypot(dx1, dy1) >= 12) {
          const freshH = after1.handles;
          const freshG = after1.geom.valid ? after1.geom : curGeom;
          const retryTargetX1 = tlNeededX ? freshG.left + box.x * freshG.width : freshG.left;
          const retryTargetY1 = tlNeededY ? freshG.top + box.y * freshG.height : freshG.top;
          const grab1Retry = getSafeHandleGrabPoint('tl', freshH.info.tl, initialRotTop, true);
          if (grab1Retry && freshH.elements.tl) {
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
              requestedDelta: { dx: Math.round(retryTargetX1 - freshG.left), dy: Math.round(retryTargetY1 - freshG.top) },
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

      // Closed-loop auto-zoom calibration from actual post-TL aspect shift
      let effX = tlNeeded && tlMoved ? box.x : 0;
      let effY = tlNeeded && tlMoved ? box.y : 0;
      let closedLoopSource = 'nominal';

      if (tlNeeded && tlMoved && startGeom.aspect > 0 && curGeom.aspect > 0) {
        if (!tlNeededX && tlNeededY && curGeom.aspect > startGeom.aspect) {
          const measuredRemY = startGeom.aspect / curGeom.aspect;
          const measuredCutY = 1 - measuredRemY;
          if (measuredCutY >= 0 && measuredCutY <= 0.85 && Math.abs(measuredCutY - box.y) <= 0.18) {
            effY = measuredCutY;
            closedLoopSource = 'aspect_ratio_vertical';
          }
        } else if (tlNeededX && !tlNeededY && curGeom.aspect < startGeom.aspect) {
          const measuredRemX = curGeom.aspect / startGeom.aspect;
          const measuredCutX = 1 - measuredRemX;
          if (measuredCutX >= 0 && measuredCutX <= 0.85 && Math.abs(measuredCutX - box.x) <= 0.18) {
            effX = measuredCutX;
            closedLoopSource = 'aspect_ratio_horizontal';
          }
        }
      }

      if (brActuallyNeeded && curGeom.valid) {
        const remRightFrac = Math.min(1, box.width / Math.max(0.05, 1 - effX));
        const remBottomFrac = Math.min(1, box.height / Math.max(0.05, 1 - effY));
        const targetX2 = brNeededX ? curGeom.left + remRightFrac * curGeom.width : curGeom.right;
        const targetY2 = brNeededY ? curGeom.top + remBottomFrac * curGeom.height : curGeom.bottom;
        const dx2 = targetX2 - curGeom.right;
        const dy2 = targetY2 - curGeom.bottom;

        if (Math.abs(dx2) < 5 && Math.abs(dy2) < 5) {
          brActuallyNeeded = false;
        } else {
          const freshRot = getRotationSliderRect();
          const freshRotTop = freshRot ? freshRot.top : initialRotTop;
          const grab2 = getSafeHandleGrabPoint('br', curHandles.info.br, freshRotTop, false);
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
            closedLoopSource,
            effOrigin: { effX: Number(effX.toFixed(4)), effY: Number(effY.toFixed(4)) },
            remainingFrac: { right: Number(remRightFrac.toFixed(4)), bottom: Number(remBottomFrac.toFixed(4)) },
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

          if (!brMoved && Math.hypot(dx2, dy2) >= 12) {
            const freshH2 = after2.handles;
            const freshG2 = after2.geom.valid ? after2.geom : curGeom;
            const retryTargetX2 = brNeededX ? freshG2.left + remRightFrac * freshG2.width : freshG2.right;
            const retryTargetY2 = brNeededY ? freshG2.top + remBottomFrac * freshG2.height : freshG2.bottom;
            const grab2Retry = getSafeHandleGrabPoint('br', freshH2.info.br, freshRotTop, true);
            if (grab2Retry && freshH2.elements.br) {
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
                requestedDelta: { dx: Math.round(retryTargetX2 - freshG2.right), dy: Math.round(retryTargetY2 - freshG2.bottom) },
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

          if (!brMoved && Math.abs(dy2) >= 12 && Math.abs(dx2) <= 18 && curHandles.elements.bl) {
            const grabBl = getSafeHandleGrabPoint('bl', curHandles.info.bl, freshRotTop, false);
            const blTargetY = curGeom.top + remBottomFrac * curGeom.height;
            if (grabBl) {
              const traceBl = await simulatePointerDrag(
                grabBl.x,
                grabBl.y,
                curGeom.left,
                blTargetY,
                curHandles.elements.bl,
                22
              );
              const afterBl = await waitForHandlesStable(2200, 125);
              brMoved = didGeometryChange(curGeom, afterBl.geom);
              passSteps.push({
                step: passPrefix + '_2C_bl_bottom_fallback',
                requestedDelta: { dx: 0, dy: Math.round(blTargetY - curGeom.bottom) },
                absoluteTarget: { x: Math.round(curGeom.left), y: Math.round(blTargetY) },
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
     * Captures the interior of the current Google Photos crop frame (inset 4px on all sides to exclude
     * the 2px white crop border & corner L-brackets) and runs local pixel-edge inspection.
     */
    async function captureAndInspectCroppedInset(geom) {
      const inset = 4;
      const rect = {
        left: geom.left + inset,
        top: geom.top + inset,
        width: Math.max(40, geom.width - inset * 2),
        height: Math.max(40, geom.height - inset * 2),
      };
      const cap = await captureRectCanvas(rect);
      const ctx = cap.canvas.getContext('2d', { willReadFrequently: true });
      const imgData = ctx.getImageData(0, 0, cap.canvas.width, cap.canvas.height);
      const edgeCheck = window.PhotoClipperEngine.inspectCroppedFrameEdgesRGBA(
        imgData.data,
        cap.canvas.width,
        cap.canvas.height,
        { origBgRgb }
      );
      return { canvas: cap.canvas, rect: roundRect(rect), edgeCheck };
    }

    // =========================================================================
    // PASS 1: Initial 2-handle crop
    // =========================================================================
    const pass1 = await performTwoHandleCropPass(cropBox, h1, g1, rotTop, 'pass1', 0.012);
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

    // =========================================================================
    // POST-CROP VISUAL VERIFICATION & AUTO-REFINEMENT (PASS 2)
    // =========================================================================
    let pass1VisualCheck = null;
    let visionVerifyResult = null;
    let refineBoxUsed = null;
    let refineReason = null;
    let pass2Applied = false;
    let pass2VisualCheck = null;

    if (enableVisualVerify && anyHandleMoved && currentGeom.valid && currentGeom.width >= 90 && currentGeom.height >= 90) {
      try {
        updateFloatingBadgeState('running', 'Memverifikasi hasil crop secara visual...');
        const v1 = await captureAndInspectCroppedInset(currentGeom);
        pass1VisualCheck = {
          rect: v1.rect,
          ...v1.edgeCheck,
        };

        // Call Gemini Vision visual check when edges are suspicious, local found residual bars, or aspect drifted > 1.8%
        const shouldCallVisionVerify =
          engine !== 'local' &&
          (v1.edgeCheck.needsRefine ||
            v1.edgeCheck.suspicious ||
            (pass1AspectErrorPct !== null && pass1AspectErrorPct > 1.8));

        if (shouldCallVisionVerify) {
          const verifyPayload = prepareImageForVisionApi(v1.canvas, 640, 0.78);
          const vResp = await chrome.runtime.sendMessage({
            type: 'ANALYZE_SCREENSHOT_API',
            runId,
            imageBase64: verifyPayload.base64,
            mimeType: 'image/jpeg',
            mode: 'verify_crop',
            timeoutMs: 11000,
          });
          if (vResp && vResp.ok && vResp.data) {
            visionVerifyResult = {
              ok: true,
              cropClean: Boolean(vResp.data.cropClean),
              cropBox: vResp.data.cropBox,
              cropBoxValid: Boolean(vResp.data.cropBoxValid),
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

        // Clamp any side trim to at most 18% of Pass 1 frame so Pass 2 never over-cuts actual photo content
        const clampTrimBox = (rawBox, maxPerSide = 0.18) => {
          const l = Math.min(maxPerSide, Math.max(0, rawBox.x || 0));
          const t = Math.min(maxPerSide, Math.max(0, rawBox.y || 0));
          const r = Math.min(maxPerSide, Math.max(0, 1 - ((rawBox.x || 0) + (rawBox.width || 1))));
          const b = Math.min(maxPerSide, Math.max(0, 1 - ((rawBox.y || 0) + (rawBox.height || 1))));
          return {
            x: Number(l.toFixed(4)),
            y: Number(t.toFixed(4)),
            width: Number(Math.max(0.55, 1 - l - r).toFixed(4)),
            height: Number(Math.max(0.55, 1 - t - b).toFixed(4)),
          };
        };

        let candidateRefine = null;

        if (visionVerifyResult && visionVerifyResult.ok && !visionVerifyResult.cropClean && visionVerifyResult.cropBoxValid && visionVerifyResult.cropBox) {
          candidateRefine = clampTrimBox(visionVerifyResult.cropBox, 0.18);
          refineReason = 'vision_visual_residual_trim';
        } else if (v1.edgeCheck.needsRefine && !(visionVerifyResult && visionVerifyResult.ok && visionVerifyResult.cropClean)) {
          candidateRefine = clampTrimBox(v1.edgeCheck.trimBox, 0.18);
          refineReason = 'local_visual_residual_trim';
        } else if (
          snappedRatioInfo &&
          snappedRatioInfo.snapped &&
          snappedRatioInfo.targetAspect &&
          pass1AspectErrorPct !== null &&
          pass1AspectErrorPct > 1.8 &&
          pass1AspectErrorPct <= 7.5
        ) {
          // Edges are clean, but auto-zoom caused slight aspect drift vs snapped standard ratio — converge inward cleanly!
          const curA = currentGeom.aspect;
          const tgtA = snappedRatioInfo.targetAspect;
          if (curA < tgtA) {
            // Frame is slightly too tall → trim top/bottom symmetrically (max 6% per side)
            const targetHFrac = curA / tgtA;
            const trimEach = Math.min(0.06, Math.max(0, (1 - targetHFrac) / 2));
            if (trimEach >= 0.008) {
              candidateRefine = {
                x: 0,
                y: Number(trimEach.toFixed(4)),
                width: 1,
                height: Number((1 - trimEach * 2).toFixed(4)),
              };
              refineReason = 'standard_ratio_aspect_convergence_vertical';
            }
          } else if (curA > tgtA) {
            // Frame is slightly too wide → trim left/right symmetrically (max 6% per side)
            const targetWFrac = tgtA / curA;
            const trimEach = Math.min(0.06, Math.max(0, (1 - targetWFrac) / 2));
            if (trimEach >= 0.008) {
              candidateRefine = {
                x: Number(trimEach.toFixed(4)),
                y: 0,
                width: Number((1 - trimEach * 2).toFixed(4)),
                height: 1,
              };
              refineReason = 'standard_ratio_aspect_convergence_horizontal';
            }
          }
        }

        // If edge-trim candidate lands close to a standard ratio, snap the Pass 2 refinement gently too!
        if (candidateRefine && snapStandardRatio && window.PhotoClipperEngine.snapCropBoxToStandardAspectRatio) {
          const postRefineSnap = window.PhotoClipperEngine.snapCropBoxToStandardAspectRatio(
            candidateRefine,
            currentGeom.aspect,
            { tolerancePct: 0.03 }
          );
          if (postRefineSnap.snapped && postRefineSnap.cropBox.x >= 0 && postRefineSnap.cropBox.y >= 0) {
            candidateRefine = clampTrimBox(postRefineSnap.cropBox, 0.18);
          }
        }

        if (candidateRefine) {
          const leftPx = candidateRefine.x * currentGeom.width;
          const topPx = candidateRefine.y * currentGeom.height;
          const rightPx = Math.max(0, 1 - (candidateRefine.x + candidateRefine.width)) * currentGeom.width;
          const bottomPx = Math.max(0, 1 - (candidateRefine.y + candidateRefine.height)) * currentGeom.height;
          const maxDeltaPx = Math.max(leftPx, topPx, rightPx, bottomPx);

          if (maxDeltaPx >= 5) {
            refineBoxUsed = candidateRefine;
            updateFloatingBadgeState('running', 'Menyesuaikan ulang bingkai (tahap 2)...');
            await window.PhotoClipperLogger.appendLog({
              runId,
              level: 'STEP',
              stage: 'CROP_DRAG',
              message:
                'Verifikasi visual menemukan penyesuaian (' + refineReason + ', maks ' + Math.round(maxDeltaPx) + 'px). Menjalankan crop tahap 2...',
              details: {
                refineReason,
                refineBox: refineBoxUsed,
                deltaPx: { left: Math.round(leftPx), top: Math.round(topPx), right: Math.round(rightPx), bottom: Math.round(bottomPx) },
                pass1VisualCheck,
                visionVerifyResult,
              },
            });

            const freshRot2 = getRotationSliderRect();
            const freshRotTop2 = freshRot2 ? freshRot2.top : rotTop;
            const pass2 = await performTwoHandleCropPass(
              refineBoxUsed,
              currentHandles,
              currentGeom,
              freshRotTop2,
              'pass2',
              0.008
            );
            stepsLog.push(...pass2.steps);
            if (pass2.geom && pass2.geom.valid) {
              currentHandles = pass2.handles;
              currentGeom = pass2.geom;
              pass2Applied = pass2.tlMoved || pass2.brMoved;
            }

            // Final post-Pass-2 visual verification capture
            if (currentGeom.valid) {
              const v2 = await captureAndInspectCroppedInset(currentGeom);
              pass2VisualCheck = {
                rect: v2.rect,
                ...v2.edgeCheck,
              };
            }
          }
        }

        await window.PhotoClipperLogger.appendLog({
          runId,
          level: (pass2VisualCheck ? pass2VisualCheck.clean : pass1VisualCheck.clean) ? 'SUCCESS' : 'INFO',
          stage: 'CROP_DRAG',
          message: pass2Applied
            ? 'Verifikasi visual tahap 2 selesai (bersih=' + Boolean(pass2VisualCheck && pass2VisualCheck.clean) + ', rasio akhir=' + currentGeom.aspect + ').'
            : 'Verifikasi visual tahap 1 selesai: ' + (visionVerifyResult && visionVerifyResult.ok ? visionVerifyResult.reasoning : pass1VisualCheck.reasoning),
          details: {
            pass1AspectErrorPct,
            pass1VisualCheck,
            visionVerifyResult,
            refineReason,
            refineBoxUsed,
            pass2Applied,
            pass2VisualCheck,
          },
        });
      } catch (verifyErr) {
        await window.PhotoClipperLogger.appendLog({
          runId,
          level: 'WARN',
          stage: 'CROP_DRAG',
          message: 'Verifikasi visual pasca-crop dilewati karena galat ringan: ' + String(verifyErr && (verifyErr.detail || verifyErr.message || verifyErr)),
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
      ? Boolean(pass2VisualCheck && pass2VisualCheck.clean)
      : visionVerifyResult && visionVerifyResult.ok
        ? Boolean(visionVerifyResult.cropClean)
        : Boolean(!pass1VisualCheck || pass1VisualCheck.clean);

    await window.PhotoClipperLogger.appendLog({
      runId,
      level: allNeededHandlesMoved ? 'SUCCESS' : anyHandleMoved ? 'WARN' : 'ERROR',
      stage: 'CROP_DRAG',
      errorCode: !anyHandleMoved && (tlNeeded || brActuallyNeeded) ? 'ERR_CROP_DRAG_NO_EFFECT' : undefined,
      message: allNeededHandlesMoved
        ? 'Bingkai crop terverifikasi DOM & visual (rasio ' + g1.aspect + ' → ' + finalGeom.aspect + ', target ' + expectedAspect +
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

      if (isDescribeOnly && engine === 'local') {
        throw {
          code: 'ERR_USERNAME_NOT_FOUND',
          title: 'Mode Lokal Tidak Membaca Username',
          detail: 'Mesin deteksi saat ini diatur ke Lokal (offline) yang khusus mendeteksi batas area crop tanpa OCR akun.',
          recovery: 'Klik "Auto" atau "Vision" pada pilihan Mesin di badge melayang atau menu Opsi untuk membaca username.',
        };
      }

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
      const { photoCanvas, stripped, frameInfo } =
        captureSource === 'edit_grab_handles_exact' || captureSource === 'edit_crop_frame_exact'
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
      const pageHint = detectPlatformHintFromPageText();
      markStep('local_detect', { captureSource, isSocial: localResult.isSocialScreenshot, cropBox: localResult.cropBox });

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
      let finalDescription = null;
      let finalCropBox = localResult.cropBox;
      let cropBoxSource = 'local_pixel_detector';
      let apiErrorSummary = null;
      let isApiServerOrNetworkErr = false;

      const hasUsableLocalBox = Boolean(
        localResult &&
        localResult.cropBox &&
        localResult.cropBox.width >= 0.2 &&
        localResult.cropBox.height >= 0.2 &&
        localResult.cropBox.width * localResult.cropBox.height < 0.96 &&
        ((localResult.topBarRatio || 0) + (localResult.bottomBarRatio || 0) >= 0.06 || (1 - localResult.cropBox.width) >= 0.06)
      );

      if (engine === 'local') {
        markStep('vision_api', { skipped: true, reason: 'local_engine_selected' });
        await window.PhotoClipperLogger.appendLog({
          runId,
          level: 'INFO',
          stage: 'DETECT',
          message: 'Mesin deteksi diatur ke Lokal (offline) — melewati panggilan Gemini Vision API.',
          details: { hasUsableLocalBox, localCropBox: localResult.cropBox },
        });
        if (needsCrop && !hasUsableLocalBox) {
          throw {
            code: 'ERR_CROP_BOUNDS_INVALID',
            title: 'Batas Foto Tidak Terdeteksi oleh Mesin Lokal',
            detail: localResult.reasoning || 'Pemindai lokal tidak menemukan bilah UI atas/bawah yang cukup kontras pada gambar ini.',
            recovery: 'Coba ubah mesin ke "Auto" atau "Vision" di badge melayang untuk deteksi AI pada foto dengan tepi gelap/menyatu.',
          };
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
          timeoutMs: apiTimeoutMs,
        });
        markStep('vision_api', {
          ok: Boolean(apiResp && apiResp.ok),
          payloadKB: visionPayload.payloadKB,
          visionSize: visionPayload.visionSize,
          model: apiResp && apiResp.data && apiResp.data.modelUsed,
          error: apiResp && !apiResp.ok ? apiResp.error : undefined,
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
              runId,
              level: 'WARN',
              stage: 'DETECT',
              message: 'Koordinat crop dari Vision tidak valid (' + apiResp.data.cropBoxError + '); memakai deteksi piksel lokal.',
              details: { rawVisionBox: apiResp.data.rawVisionBox, fallbackCropBox: localResult.cropBox },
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

          // Engine === 'auto': use local fallback whenever local crop box is usable
          if (needsCrop && hasUsableLocalBox) {
            cropBoxSource = 'local_fallback_after_api_error';
            await window.PhotoClipperLogger.appendLog({
              runId,
              level: 'WARN',
              stage: 'DETECT',
              message: 'Vision API gagal (' + apiErrorSummary + '); beralih otomatis ke deteksi batas piksel lokal.',
              details: { localCropBox: localResult.cropBox, httpStatus },
            });
          } else if (!isCropOnly && !localResult.isSocialScreenshot) {
            throw {
              code: isApiServerOrNetworkErr ? 'ERR_NETWORK_API' : 'ERR_NOT_SOCIAL_SCREENSHOT',
              title: apiResp && apiResp.authBlocked
                ? 'Layanan Analisis Vision Memerlukan Akses'
                : apiResp && apiResp.timeout
                  ? 'Server Vision Tidak Merespons Tepat Waktu'
                  : isApiServerOrNetworkErr
                    ? 'Server Gemini Vision Sedang Sibuk (HTTP ' + (httpStatus || 'ERR') + ')'
                    : 'Bukan Screenshot Postingan Instagram / Facebook',
              detail: apiErrorSummary + ' | Lokal: ' + localResult.reasoning,
              recovery: isApiServerOrNetworkErr
                ? 'Coba ulang sebentar lagi atau ubah Mesin ke "Lokal" di badge melayang untuk crop cepat.'
                : 'Gunakan pilihan "Crop Saja (Semua Aplikasi)" atau cek endpoint di Opsi.',
            };
          } else if (isCropOnly && !hasUsableLocalBox) {
            throw {
              code: isApiServerOrNetworkErr ? 'ERR_NETWORK_API' : 'ERR_CROP_BOUNDS_INVALID',
              title: 'Batas Foto Tidak Terdeteksi',
              detail: 'Vision API gagal (' + apiErrorSummary + ') dan pemindai lokal tidak menemukan tepi UI yang jelas.',
              recovery: 'Pastikan screenshot memiliki area bingkai/header aplikasi di sekitar foto lalu coba ulang.',
            };
          }
        }
      }

      if (needsCrop && (!finalCropBox || finalCropBox.width < 0.15 || finalCropBox.height < 0.15)) {
        throw {
          code: 'ERR_CROP_BOUNDS_INVALID',
          title: 'Area Foto Terlalu Kecil atau Tidak Valid',
          detail: 'Koordinat crop yang terdeteksi berada di luar batas aman.',
          recovery: 'Coba lagi pada screenshot yang menampilkan foto utama secara jelas.',
        };
      }

      // Snap detected crop box cleanly to standard Google Photos aspect ratio (16:9, 9:16, 5:4, 4:5, 4:3, 3:4, 3:2, 2:3, 1:1)
      let snappedRatioInfo = null;
      if (needsCrop && snapStandardRatio && window.PhotoClipperEngine.snapCropBoxToStandardAspectRatio) {
        const beforeSnapBox = { ...finalCropBox };
        snappedRatioInfo = window.PhotoClipperEngine.snapCropBoxToStandardAspectRatio(
          finalCropBox,
          preEditAspectRatio,
          { localCropBox: hasUsableLocalBox ? localResult.cropBox : null }
        );
        if (snappedRatioInfo.snapped) {
          finalCropBox = snappedRatioInfo.cropBox;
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

      await chrome.runtime.sendMessage({ type: 'SET_BADGE', status: 'running' });
      updateFloatingBadgeState(
        'running',
        snappedRatioInfo && snappedRatioInfo.snapped
          ? 'Menggeser bingkai (' + snappedRatioInfo.matchedLabel + ')...'
          : isCropOnly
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
            detail: apiErrorSummary || 'Screenshot ini tidak menampilkan username Instagram atau nama akun Facebook yang jelas.',
            recovery: isApiServerOrNetworkErr
              ? 'Coba ulang beberapa detik lagi.'
              : 'Untuk screenshot tanpa username (misalnya TikTok/Story), gunakan pilihan "Crop Saja (Semua Aplikasi)".',
          };
        } else if (engine !== 'local') {
          await window.PhotoClipperLogger.appendLog({
            runId,
            level: 'WARN',
            stage: 'DESCRIPTION',
            errorCode: 'ERR_USERNAME_NOT_FOUND',
            message: 'Deskripsi dilewati karena nama akun tidak terbaca: ' + (apiErrorSummary || 'platform=' + finalPlatform),
          });
        }
      }

      let dragResult = null;
      if (needsCrop) {
        dragResult = await applyInPlaceGooglePhotosCrop(finalCropBox, preEditAspectRatio, runId, {
          engine,
          snappedRatioInfo,
          origBgRgb: localResult && localResult.bgRgb,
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

      const elapsed = Date.now() - startedAt;
      const hadPartialCrop = Boolean(needsCrop && dragResult && dragResult.partialCrop);
      const hadDescWarning = needsDesc && engine !== 'local' && !finalDescription;

      if (hadPartialCrop || hadDescWarning) {
        const warnParts = [];
        if (hadDescWarning) {
          warnParts.push('Deskripsi belum terbaca (' + (apiErrorSummary || 'akun tidak terlihat') + ')');
        }
        if (hadPartialCrop) {
          warnParts.push(
            'Sebagian sisi bingkai crop belum bergeser penuh (atas=' +
              (dragResult.tlMoved ? 'OK' : 'belum') +
              ', bawah=' +
              (dragResult.brMoved ? 'OK' : 'belum') +
              ')'
          );
        }
        const warnSummary = warnParts.join(' · ');

        await chrome.runtime.sendMessage({ type: 'SET_BADGE', status: 'error', title: 'Perhatian: ' + warnSummary });
        updateFloatingBadgeState('error', warnSummary);
        await window.PhotoClipperLogger.appendLog({
          runId,
          level: 'WARN',
          stage: 'BADGE',
          durationMs: elapsed,
          message: 'Proses selesai dengan peringatan (' + elapsed + 'ms): ' + warnSummary,
          details: { mode, engine, cropBoxSource, snappedRatioInfo, platform: finalPlatform, description: finalDescription, copiedToClipboard, wroteDescription, cropBox: finalCropBox, dragResult, timeline },
        });
        showToast(
          'warn',
          'PhotoClipper — Perlu Pemeriksaan',
          warnSummary,
          'Periksa bingkai di layar atau klik Ekspor Log (.json) untuk diagnosa.'
        );
        return {
          ok: false,
          warning: true,
          description: finalDescription,
          copiedToClipboard,
          error: {
            code: hadPartialCrop ? 'ERR_CROP_DRAG_NO_EFFECT' : 'ERR_USERNAME_NOT_FOUND',
            title: 'Selesai dengan Peringatan',
            detail: warnSummary,
          },
        };
      }

      const ratioTag = snappedRatioInfo && snappedRatioInfo.snapped ? 'Rasio ' + snappedRatioInfo.matchedLabel : '';
      const verifyTag =
        dragResult && visualVerifyCrop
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
      if (isCropOnly) {
        successSummary = 'Bingkai crop terverifikasi' + cropMetaStr + '.';
      } else if (isDescribeOnly) {
        successSummary = wroteDescription
          ? 'Deskripsi "' + finalDescription + '" ditulis' + (copiedToClipboard ? ' & disalin ke clipboard.' : '.')
          : 'Disalin ke clipboard: "' + finalDescription + '" — tekan Ctrl+V di kolom Deskripsi setelah keluar dari Edit.';
      } else if (engine === 'local') {
        successSummary = 'Bingkai crop terverifikasi via Mesin Lokal' + cropMetaStr + '.';
      } else if (wroteDescription) {
        successSummary = 'Deskripsi "' + finalDescription + '" ditulis' + (copiedToClipboard ? ' & disalin' : '') + ' · Crop terverifikasi' + cropMetaStr + '.';
      } else {
        successSummary = 'Crop terverifikasi' + cropMetaStr + ' · Disalin ke clipboard: "' + finalDescription + '" (Ctrl+V setelah Simpan).';
      }

      await chrome.runtime.sendMessage({
        type: 'SET_BADGE',
        status: 'success',
        title: 'Selesai: ' + successSummary,
      });
      updateFloatingBadgeState('success', successSummary);
      await window.PhotoClipperLogger.appendLog({
        runId,
        level: 'SUCCESS',
        stage: 'BADGE',
        durationMs: elapsed,
        message: 'Alur "' + mode + '" berhasil & terverifikasi (' + elapsed + 'ms).',
        details: { mode, engine, cropBoxSource, snappedRatioInfo, platform: finalPlatform, description: finalDescription, copiedToClipboard, wroteDescription, cropBox: finalCropBox, dragResult, timeline },
      });

      showToast('success', 'PhotoClipper — Selesai', successSummary);

      setTimeout(() => {
        chrome.runtime.sendMessage({ type: 'SET_BADGE', status: 'idle' });
        updateFloatingBadgeState('idle', 'Siap di Google Photos');
      }, 6500);

      return { ok: true, mode, engine, cropBoxSource, snappedRatioInfo, description: finalDescription, copiedToClipboard, wroteDescription, cropBox: finalCropBox };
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
.main { padding: 14px 16px; display: flex; flex-direction: column; gap: 11px; }
.meta { font-size: 12px; color: #475569; line-height: 1.45; }
.engine-row {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding: 7px 10px; border-radius: 8px; background: #f8fafc; border: 1px solid #e2e8f0;
}
.engine-label { font-size: 12px; font-weight: 600; color: #334155; }
.engine-select {
  padding: 5px 8px; border-radius: 6px; border: 1px solid #cbd5e1;
  background: #fff; color: #0f172a; font-size: 12px; font-weight: 500; cursor: pointer;
}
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
const engineSelect = document.getElementById('popup-engine');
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
  if (engineSelect) engineSelect.disabled = busy;
}

async function init() {
  const store = await chrome.storage.local.get('photocropper_gp_settings');
  const saved = (store && store.photocropper_gp_settings) || {};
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
      body { font-family: system-ui, -apple-system, sans-serif; max-width: 720px; margin: 32px auto; padding: 0 20px; color: #0f172a; background: #f8fafc; }
      h1 { font-size: 22px; margin-bottom: 6px; }
      p.sub { color: #475569; font-size: 14px; margin-bottom: 24px; }
      .panel { background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 20px; margin-bottom: 20px; }
      .row { display: flex; justify-content: space-between; align-items: center; padding: 12px 0; border-bottom: 1px solid #f1f5f9; gap: 12px; }
      .row:last-child { border-bottom: none; }
      input[type="text"], input[type="url"], select { padding: 8px 10px; border: 1px solid #cbd5e1; border-radius: 6px; font-family: inherit; font-size: 13px; background: #fff; color: #0f172a; }
      input[type="text"], input[type="url"] { font-family: monospace; }
      input[type="checkbox"] { width: 18px; height: 18px; accent-color: #1a73e8; cursor: pointer; }
      button { padding: 8px 14px; border-radius: 6px; border: 1px solid #cbd5e1; background: #fff; cursor: pointer; font-weight: 500; }
      button.primary { background: #1a73e8; color: #fff; border-color: #1a73e8; }
      #msg { font-size: 13px; margin-top: 12px; color: #16a34a; min-height: 20px; white-space: pre-wrap; line-height: 1.45; }
    </style>
  </head>
  <body>
    <h1>Pengaturan PhotoClipper v${EXTENSION_VERSION}</h1>
    <p class="sub">Atur mesin deteksi (Lokal/Vision), salin otomatis deskripsi ke clipboard, pintasan keyboard, dan koneksi endpoint.</p>
    <div class="panel">
      <div class="row">
        <div>
          <strong>Mesin Deteksi Screenshot</strong><br />
          <small style="color:#64748b">Pilih <b>Lokal</b> untuk crop instan offline tanpa API, atau <b>Otomatis</b> untuk Vision + cadangan Lokal.</small>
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
          <small style="color:#64748b">Setiap kali akun IG/FB terdeteksi, teks otomatis tersalin agar mudah ditempel (Ctrl+V) setelah Simpan/Tutup Edit.</small>
        </div>
        <input id="auto-copy-desc" type="checkbox" checked />
      </div>
      <div class="row">
        <div>
          <strong>Ikuti Rasio Foto Standar Otomatis</strong><br />
          <small style="color:#64748b">Jika hasil deteksi mendekati rasio standar Google Photos (16:9, 9:16, 5:4, 4:5, 4:3, 3:4, 3:2, 2:3, 1:1 Persegi), rapikan tepat ke rasio tersebut.</small>
        </div>
        <input id="snap-standard-ratio" type="checkbox" checked />
      </div>
      <div class="row">
        <div>
          <strong>Verifikasi Visual &amp; Penyesuaian Tahap 2</strong><br />
          <small style="color:#64748b">Setelah crop pertama, periksa lagi keempat tepi secara visual dan rapikan otomatis jika masih ada sisa bilah UI atau selisih rasio.</small>
        </div>
        <input id="visual-verify-crop" type="checkbox" checked />
      </div>
      <div class="row">
        <div>
          <strong>Crop &amp; Deskripsi / Salin Otomatis (IG / FB)</strong><br />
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
          <strong>Deteksi &amp; Salin Deskripsi Saja</strong><br />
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
  detectionEngine: 'auto',
  autoCopyDescription: true,
  snapStandardRatio: true,
  visualVerifyCrop: true,
  shortcuts: ${JSON.stringify(defaultShortcutMap)},
};

const engineSelect = document.getElementById('detection-engine');
const autoCopyCheckbox = document.getElementById('auto-copy-desc');
const snapRatioCheckbox = document.getElementById('snap-standard-ratio');
const visualVerifyCheckbox = document.getElementById('visual-verify-crop');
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
  engineSelect.value = s.detectionEngine || DEFAULT_SETTINGS.detectionEngine;
  autoCopyCheckbox.checked = s.autoCopyDescription !== false;
  snapRatioCheckbox.checked = s.snapStandardRatio !== false;
  visualVerifyCheckbox.checked = s.visualVerifyCrop !== false;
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
    shortcuts: {
      crop_and_describe: cropInput.value.trim() || '1',
      crop_only: cropOnlyInput.value.trim() || '2',
      describe_only: descInput.value.trim() || '3',
    },
  };
  await chrome.storage.local.set({ photocropper_gp_settings: settings });
  msgEl.style.color = '#16a34a';
  msgEl.textContent = 'Pengaturan berhasil disimpan ke browser (Mesin: ' + settings.detectionEngine + ', Rasio standar: ' + (settings.snapStandardRatio ? 'Aktif' : 'Nonaktif') + ', Verifikasi visual: ' + (settings.visualVerifyCrop ? 'Aktif' : 'Nonaktif') + ').';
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
    msgEl.textContent = 'Terhubung! HTTP ' + (res.diagnostics && res.diagnostics.httpStatus) + ' · Server v' + ((res.data && res.data.version) || '?') + ' · Gemini siap: ' + (res.data && res.data.geminiConfigured);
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
   - Pilih Mesin Deteksi langsung di badge melayang, popup, atau Opsi:
     * Auto   : Gemini Vision + cadangan Mesin Lokal otomatis
     * Lokal  : 100% offline & instan di browser tanpa API
     * Vision : Khusus Gemini Vision API
   - Pintasan cepat 1 tombol (otomatis mati saat mengetik):
     * Crop & Deskripsi / Salin (IG/FB) : ${cropShortcut} (cadangan: ${manifestCropShortcut})
     * Crop Saja (Semua Aplikasi)       : ${cropOnlyShortcut} (cadangan: ${manifestCropOnlyShortcut})
     * Deteksi & Salin Deskripsi Saja   : ${descShortcut} (cadangan: ${manifestDescShortcut})

4. Rasio Standar & Verifikasi Visual Tahap 2 (Baru di v${EXTENSION_VERSION}):
   - Jika hasil deteksi mendekati rasio foto standar Google Photos (16:9, 9:16, 5:4,
     4:5, 4:3, 3:4, 3:2, 2:3, atau 1:1 Persegi), PhotoClipper otomatis merapikan
     bingkai crop agar pas mengikuti rasio standar tersebut.
   - Setelah crop tahap 1, ekstensi memeriksa ulang keempat tepi hasil crop secara
     visual (piksel + konfirmasi Gemini Vision bila perlu) dan langsung menjalankan
     penyesuaian tahap 2 jika masih ada sisa bilah UI atau selisih rasio.

5. Auto-Copy Deskripsi ke Clipboard:
   - Setiap kali akun Instagram (@username) atau Facebook (Nama Akun) terdeteksi,
     teks otomatis disalin ke clipboard (dan tombol cepat "📋 Salin" muncul di badge).
   - Saat foto sedang di mode Edit (/edit), Anda cukup klik Simpan lalu tempel (Ctrl+V)
     di kolom "Tambahkan deskripsi" Google Photos.

6. Untuk debugging lebih lanjut, klik "Ekspor Log" di badge melayang atau popup.
   File JSON mencatat status API, rasio standar, hasil verifikasi visual tahap 1 & 2,
   koordinat absolut 4 tuas, dan kalibrasi auto-zoom.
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
