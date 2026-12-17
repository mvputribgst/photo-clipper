import type { CropBox } from '../types';

export interface LocalCropAnalysis {
  isSocialScreenshot: boolean;
  hasTrimmableBorder: boolean;
  cropBox: CropBox;
  theme: 'dark' | 'light';
  confidence: number;
  topBarRatio: number;
  bottomBarRatio: number;
  bgRgb: [number, number, number];
  reasoning: string;
}

export interface StandardAspectRatioDef {
  id: string;
  label: string;
  ratio: number;
}

/**
 * Exact 9 standard photo aspect ratios offered by Google Photos Crop editor:
 * 16:9, 3:2, 4:3, 5:4, 1:1 (Persegi), 4:5, 3:4, 2:3, 9:16.
 */
export const STANDARD_ASPECT_RATIOS: readonly StandardAspectRatioDef[] = [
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

export interface AspectRatioSnapResult {
  snapped: boolean;
  cropBox: CropBox;
  matchedLabel: string | null;
  matchedId: string | null;
  targetAspect: number | null;
  rawAspect: number;
  finalAspect: number;
  errorBeforePct: number | null;
  adjustedAxis: 'height' | 'width' | 'none';
}

export interface PostCropEdgeInspection {
  clean: boolean;
  needsRefine: boolean;
  suspicious: boolean;
  residual: { top: number; bottom: number; left: number; right: number };
  edgeUniformity: { top: number; bottom: number; left: number; right: number };
  trimBox: CropBox;
  reasoning: string;
}

/**
 * Signed per-edge crop adjustments relative to the current Pass 1 crop frame:
 * - positive (> 0): trim INWARD (remove leftover UI bar / margin inside the frame)
 * - negative (< 0): expand OUTWARD (recover photo pixels over-cropped outside the frame)
 * - zero (0): edge is already clean
 */
export interface EdgeAdjustments {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface DualZoneEdgeInspection {
  clean: boolean;
  needsRefine: boolean;
  overcropped: boolean;
  undercropped: boolean;
  suspicious: boolean;
  residualInside: { top: number; bottom: number; left: number; right: number };
  overcroppedOutside: { top: number; bottom: number; left: number; right: number };
  edgeAdjustments: EdgeAdjustments;
  edgeUniformity: { top: number; bottom: number; left: number; right: number };
  outsidePaddingPx: { top: number; bottom: number; left: number; right: number };
  reasoning: string;
}

/**
 * Deterministic local computer-vision detector for mobile/web Instagram & Facebook screenshots.
 *
 * Scans horizontal pixel rows to distinguish uniform UI chrome bands (status bar, app header,
 * username row, action icons, caption area, bottom navigation bar) from the high-variance
 * continuous rectangular photograph in the center of the screenshot.
 *
 * Works identically in Node.js unit tests (raw RGBA buffer) and in the browser / Chrome extension
 * (`ctx.getImageData(...).data`).
 */
export function detectPhotoBoundsFromRGBA(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): LocalCropAnalysis {
  if (width < 40 || height < 40 || data.length < width * height * 4) {
    return {
      isSocialScreenshot: false,
      hasTrimmableBorder: false,
      cropBox: { x: 0, y: 0, width: 1, height: 1 },
      theme: 'light',
      confidence: 0,
      topBarRatio: 0,
      bottomBarRatio: 0,
      bgRgb: [0, 0, 0],
      reasoning: 'Resolusi gambar terlalu kecil untuk dianalisis.',
    };
  }

  // 1. Estimate dominant UI background color from top 3.5% and bottom 3.5% border strips (supports mixed light/dark top & bottom like TikTok/IG Story).
  const topSamples: Array<[number, number, number]> = [];
  const botSamples: Array<[number, number, number]> = [];
  const sampleBand = Math.max(2, Math.floor(height * 0.035));
  const stepX = Math.max(1, Math.floor(width / 60));

  for (let y = 0; y < sampleBand; y++) {
    for (let x = 0; x < width; x += stepX) {
      const idx = (y * width + x) * 4;
      topSamples.push([data[idx], data[idx + 1], data[idx + 2]]);
    }
  }
  for (let y = height - sampleBand; y < height; y++) {
    for (let x = 0; x < width; x += stepX) {
      const idx = (y * width + x) * 4;
      botSamples.push([data[idx], data[idx + 1], data[idx + 2]]);
    }
  }

  const avgBand = (arr: Array<[number, number, number]>): [number, number, number] => {
    let sr = 0, sg = 0, sb = 0;
    for (const [r, g, b] of arr) {
      sr += r; sg += g; sb += b;
    }
    const n = Math.max(1, arr.length);
    return [sr / n, sg / n, sb / n];
  };
  const bandUniformity = (arr: Array<[number, number, number]>, ref: [number, number, number]): number => {
    let hits = 0;
    for (const [r, g, b] of arr) {
      if (Math.abs(r - ref[0]) + Math.abs(g - ref[1]) + Math.abs(b - ref[2]) <= 75) hits++;
    }
    return hits / Math.max(1, arr.length);
  };

  const topBg = avgBand(topSamples);
  const botBg = avgBand(botSamples);
  const topUnif = bandUniformity(topSamples, topBg);
  const botUnif = bandUniformity(botSamples, botBg);
  const splitBands =
    Math.abs(topBg[0] - botBg[0]) + Math.abs(topBg[1] - botBg[1]) + Math.abs(topBg[2] - botBg[2]) > 72;

  const borderSamples = topSamples.concat(botSamples);
  const combinedBg = avgBand(borderSamples);
  const bgR = splitBands ? (topUnif >= botUnif ? topBg[0] : botBg[0]) : combinedBg[0];
  const bgG = splitBands ? (topUnif >= botUnif ? topBg[1] : botBg[1]) : combinedBg[1];
  const bgB = splitBands ? (topUnif >= botUnif ? topBg[2] : botBg[2]) : combinedBg[2];
  const bgLuminance = 0.299 * bgR + 0.587 * bgG + 0.114 * bgB;
  const theme: 'dark' | 'light' = bgLuminance < 110 ? 'dark' : 'light';

  const combinedUnif = bandUniformity(borderSamples, combinedBg);
  const borderUniformity = splitBands ? Math.max(combinedUnif, topUnif, botUnif) : combinedUnif;

  const matchesBg = (r: number, g: number, b: number, tol: number): boolean => {
    if (Math.abs(r - bgR) + Math.abs(g - bgG) + Math.abs(b - bgB) <= tol) return true;
    if (splitBands && topUnif >= 0.65 && Math.abs(r - topBg[0]) + Math.abs(g - topBg[1]) + Math.abs(b - topBg[2]) <= tol) {
      return true;
    }
    if (splitBands && botUnif >= 0.65 && Math.abs(r - botBg[0]) + Math.abs(g - botBg[1]) + Math.abs(b - botBg[2]) <= tol) {
      return true;
    }
    return false;
  };

  // 2. Compute per-row "photo-likeness" + background coverage + saturation arrays
  const rowIsPhoto = new Uint8Array(height);
  const rowBgRatio = new Float32Array(height);
  const rowAvgSat = new Float32Array(height);
  const colStep = Math.max(1, Math.floor(width / 120));

  for (let y = 0; y < height; y++) {
    let bgMatches = 0;
    let sampled = 0;
    let colorDiffSum = 0;
    let satSum = 0;
    let prevLuma = -1;

    for (let x = 0; x < width; x += colStep) {
      const idx = (y * width + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];

      if (matchesBg(r, g, b, 42)) {
        bgMatches++;
      }

      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      satSum += Math.max(r, g, b) - Math.min(r, g, b);
      if (prevLuma >= 0) {
        colorDiffSum += Math.abs(luma - prevLuma);
      }
      prevLuma = luma;
      sampled++;
    }

    const bgRatio = bgMatches / Math.max(1, sampled);
    const avgGradient = colorDiffSum / Math.max(1, sampled - 1);
    const avgSat = satSum / Math.max(1, sampled);
    rowBgRatio[y] = bgRatio;
    rowAvgSat[y] = avgSat;

    // A row belongs to the photo if less than 58% of its width is flat UI background
    // OR it has sustained horizontal tonal variation across the frame.
    if (bgRatio < 0.58 || (bgRatio < 0.72 && avgGradient > 9)) {
      rowIsPhoto[y] = 1;
    }
  }

  // 3. Find the largest contiguous vertical run of photo rows (allowing tiny 1-2px gaps)
  let bestStart = 0;
  let bestEnd = 0;
  let curStart = -1;
  let gapCount = 0;
  const maxAllowedGap = Math.max(2, Math.floor(height * 0.008));

  for (let y = 0; y < height; y++) {
    if (rowIsPhoto[y] === 1) {
      if (curStart === -1) curStart = y;
      gapCount = 0;
    } else if (curStart !== -1) {
      gapCount++;
      if (gapCount > maxAllowedGap) {
        const curEnd = y - gapCount;
        if (curEnd - curStart > bestEnd - bestStart) {
          bestStart = curStart;
          bestEnd = curEnd;
        }
        curStart = -1;
        gapCount = 0;
      }
    }
  }
  if (curStart !== -1) {
    const curEnd = height - 1 - gapCount;
    if (curEnd - curStart > bestEnd - bestStart) {
      bestStart = curStart;
      bestEnd = curEnd;
    }
  }

  // Trim exact top/bottom edge rows if they are thin 1-2px divider lines
  while (bestStart < bestEnd && rowIsPhoto[bestStart] === 0) bestStart++;
  while (bestEnd > bestStart && rowIsPhoto[bestEnd] === 0) bestEnd--;

  // 3b. Instagram Story & TikTok LIVE bottom comment/reply pill guard:
  // If bestEnd reaches into the bottom 20% of the screen, check if a narrow dark/bg separator band
  // (>=2px with bgRatio >= 0.78) sits just above a thin low-saturation comment pill/outline cluster
  // (like "Kirim pesan" / "Send message" / "Tambahkan komentar..." box border). If so, stop cleanly ABOVE it!
  if (bestEnd >= Math.floor(height * 0.8) && bestEnd - bestStart >= Math.floor(height * 0.35)) {
    const scanUpLimit = Math.max(bestStart + 20, bestEnd - Math.floor(height * 0.14));
    let sepRun = 0;
    let sepTopY = -1;
    for (let y = bestEnd; y >= scanUpLimit; y--) {
      if (rowBgRatio[y] >= 0.78) {
        sepRun++;
        if (sepRun >= 2) {
          sepTopY = y;
        }
      } else if (sepTopY !== -1) {
        // Found a clean >=2px background separator at [sepTopY .. sepTopY + sepRun - 1]
        // Verify that everything below sepTopY up to bestEnd is a sparse/thin UI pill cluster
        // (average bgRatio >= 0.42 OR low chroma saturation <= 18) and real photo exists above sepTopY!
        let belowBgSum = 0;
        let belowSatSum = 0;
        let belowCount = 0;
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
    while (bestEnd > bestStart && rowIsPhoto[bestEnd] === 0) bestEnd--;
  }

  // 4. Inside [bestStart..bestEnd], scan horizontal left/right bounds for sidebars or card padding
  let leftEdge = 0;
  let rightEdge = width - 1;
  const rowStep = Math.max(1, Math.floor((bestEnd - bestStart + 1) / 80));

  const isColPhoto = (x: number): boolean => {
    let bgMatches = 0;
    let sampled = 0;
    for (let y = bestStart; y <= bestEnd; y += rowStep) {
      const idx = (y * width + x) * 4;
      if (matchesBg(data[idx], data[idx + 1], data[idx + 2], 40)) bgMatches++;
      sampled++;
    }
    return bgMatches / Math.max(1, sampled) < 0.72;
  };

  while (leftEdge < width * 0.4 && !isColPhoto(leftEdge)) {
    leftEdge++;
  }
  while (rightEdge > width * 0.6 && !isColPhoto(rightEdge)) {
    rightEdge--;
  }

  const cropX = leftEdge / width;
  const cropY = bestStart / height;
  const cropW = Math.max(0, (rightEdge - leftEdge + 1) / width);
  const cropH = Math.max(0, (bestEnd - bestStart + 1) / height);

  const topBarRatio = cropY;
  const bottomBarRatio = Math.max(0, 1 - (cropY + cropH));
  const verticalTrimmed = topBarRatio + bottomBarRatio;
  const horizontalTrimmed = cropX + Math.max(0, 1 - (cropX + cropW));
  const areaRatio = cropW * cropH;

  // Social screenshots include IG/FB feed, IG Story (thin top status bar + bottom comment bar), and TikTok / TikTok LIVE
  const hasSignificantChrome =
    (topBarRatio >= 0.07 && bottomBarRatio >= 0.08) ||
    (topBarRatio >= 0.025 && bottomBarRatio >= 0.07) ||
    (verticalTrimmed >= 0.11 && borderUniformity >= 0.52) ||
    (horizontalTrimmed >= 0.12 && borderUniformity >= 0.58);

  const isValidPhotoSize = cropW >= 0.25 && cropH >= 0.22 && areaRatio <= 0.96;
  const isSocialScreenshot = hasSignificantChrome && isValidPhotoSize && borderUniformity >= 0.5;

  // Also detect thin trimmable borders on TikTok Clear Mode or plain photos (e.g., 3-5% phone status/gesture bar or thin letterbox)
  const trimmedBandUniform =
    (topBarRatio >= 0.02 && topUnif >= 0.74) ||
    (bottomBarRatio >= 0.02 && botUnif >= 0.74) ||
    (horizontalTrimmed >= 0.03 && borderUniformity >= 0.68);
  const hasTrimmableBorder =
    isSocialScreenshot ||
    (cropW >= 0.25 &&
      cropH >= 0.22 &&
      areaRatio <= 0.975 &&
      (verticalTrimmed >= 0.03 || horizontalTrimmed >= 0.03) &&
      trimmedBandUniform);

  const confidence = isSocialScreenshot
    ? Number(Math.min(0.96, 0.68 + borderUniformity * 0.25).toFixed(2))
    : hasTrimmableBorder
      ? Number(Math.min(0.86, 0.55 + Math.max(topUnif, botUnif, borderUniformity) * 0.25).toFixed(2))
      : Number(Math.max(0.08, borderUniformity * 0.35).toFixed(2));

  return {
    isSocialScreenshot,
    hasTrimmableBorder,
    cropBox: {
      x: Number(cropX.toFixed(4)),
      y: Number(cropY.toFixed(4)),
      width: Number(cropW.toFixed(4)),
      height: Number(cropH.toFixed(4)),
    },
    theme,
    confidence,
    topBarRatio: Number(topBarRatio.toFixed(4)),
    bottomBarRatio: Number(bottomBarRatio.toFixed(4)),
    bgRgb: [Math.round(bgR), Math.round(bgG), Math.round(bgB)],
    reasoning: isSocialScreenshot
      ? `Terdeteksi bingkai UI tema ${theme === 'dark' ? 'gelap' : 'terang'} (atas ${Math.round(topBarRatio * 100)}%, bawah ${Math.round(bottomBarRatio * 100)}%) dengan area foto utuh di tengah.`
      : hasTrimmableBorder
        ? `Terdeteksi tepi/bilah tipis (atas ${Math.round(topBarRatio * 100)}%, bawah ${Math.round(bottomBarRatio * 100)}%) yang dapat dipotong rapi (mode foto biasa / Clear Mode).`
        : 'Tidak ditemukan bilah header/footer seragam yang perlu dipotong (foto penuh).',
  };
}

/**
 * Snaps a detected normalized cropBox cleanly to the closest Google Photos standard aspect ratio
 * when the crop's real rendered aspect ratio is within `tolerancePct` (default 3.5%) of a standard ratio
 * and unambiguously closer than the next-nearest standard ratio.
 *
 * When trimming height/width to hit the standard ratio and a `localCropBox` is provided,
 * trims are weighted toward whichever edge overhangs the local pixel border (preventing accidental
 * slicing of actual photo content while removing leftover dark/light UI strips).
 */
export function snapCropBoxToStandardAspectRatio(
  cropBox: CropBox,
  imageAspect: number,
  options: { localCropBox?: CropBox | null; tolerancePct?: number } = {},
): AspectRatioSnapResult {
  const tolerancePct = options.tolerancePct ?? 0.035;
  const safeAspect = Number.isFinite(imageAspect) && imageAspect > 0.1 ? imageAspect : 1;
  const rawAspect = Number(((cropBox.width / Math.max(0.01, cropBox.height)) * safeAspect).toFixed(4));

  const ranked = STANDARD_ASPECT_RATIOS.map((def) => ({
    def,
    relErr: Math.abs(rawAspect - def.ratio) / def.ratio,
  })).sort((a, b) => a.relErr - b.relErr);

  const best = ranked[0];
  const second = ranked[1];
  const errorBeforePct = Number((best.relErr * 100).toFixed(2));

  // Disambiguation guard: prevent snapping ambiguous midpoints between tight pairs (e.g. 3:4 vs 4:5)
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
  // Already essentially exact (< 0.15%) — mark as matched standard ratio without shifting edges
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

  const local = options.localCropBox;
  const isFullWidth = cropBox.width >= 0.96;
  const targetH = (cropBox.width * safeAspect) / targetAspect;
  const targetW = (cropBox.height * targetAspect) / safeAspect;

  const canAdjustHeight = targetH >= 0.15 && targetH <= 1;
  const canAdjustWidth = !isFullWidth && targetW >= 0.15 && targetW <= 1;

  // Prefer adjusting height for full-width phone screenshots; otherwise choose smaller relative delta
  let adjustAxis: 'height' | 'width' = 'height';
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
    const deltaH = targetH - cropBox.height; // negative => trim height, positive => expand height
    if (deltaH < 0) {
      const trim = -deltaH;
      let topFrac = 0.5;
      if (local && local.height >= 0.15) {
        const topOverhang = Math.max(0, local.y - cropBox.y);
        const curBottom = cropBox.y + cropBox.height;
        const localBottom = local.y + local.height;
        const bottomOverhang = Math.max(0, curBottom - localBottom);
        const totalOverhang = topOverhang + bottomOverhang;
        if (totalOverhang >= 0.002) {
          topFrac = topOverhang / totalOverhang;
        }
      }
      nextY = cropBox.y + trim * topFrac;
      nextH = targetH;
    } else {
      // Expand symmetrically while staying clamped inside [0, 1]
      const expand = deltaH;
      nextY = cropBox.y - expand / 2;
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
        if (totalOverhang >= 0.002) {
          leftFrac = leftOverhang / totalOverhang;
        }
      }
      nextX = cropBox.x + trim * leftFrac;
      nextW = targetW;
    } else {
      const expand = deltaW;
      nextX = cropBox.x - expand / 2;
      nextW = targetW;
      if (nextX < 0) nextX = 0;
      if (nextX + nextW > 1) nextX = Math.max(0, 1 - nextW);
    }
  }

  // Final strict clamping to [0, 1]
  nextX = Math.max(0, Math.min(1 - nextW, nextX));
  nextY = Math.max(0, Math.min(1 - nextH, nextY));

  const snappedBox: CropBox = {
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

/**
 * Visually inspects an ALREADY-CROPPED image buffer (captured inset by ~4px from Google Photos
 * crop frame handles so white border lines and corner L-brackets are excluded) to detect whether
 * any residual uniform UI bar or letterbox strip remains on any of the 4 edges.
 */
export function inspectCroppedFrameEdgesRGBA(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  options: { origBgRgb?: [number, number, number] | null; maxScanRatio?: number } = {},
): PostCropEdgeInspection {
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

  const maxScanRatio = Math.min(0.22, Math.max(0.06, options.maxScanRatio ?? 0.18));
  const origBg = options.origBgRgb ?? null;

  const spanXStart = Math.floor(width * 0.15);
  const spanXEnd = Math.ceil(width * 0.85);
  const spanYStart = Math.floor(height * 0.15);
  const spanYEnd = Math.ceil(height * 0.85);
  const stepX = Math.max(1, Math.floor((spanXEnd - spanXStart) / 70));
  const stepY = Math.max(1, Math.floor((spanYEnd - spanYStart) / 70));

  const analyzeRow = (y: number) => {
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

    let uniformHits = 0;
    let origBgHits = 0;
    let gradSum = 0;
    let prevL = -1;
    for (let x = spanXStart; x < spanXEnd; x += stepX) {
      const i = (y * width + x) * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      if (Math.abs(r - mr) + Math.abs(g - mg) + Math.abs(b - mb) <= 32) uniformHits++;
      if (origBg && Math.abs(r - origBg[0]) + Math.abs(g - origBg[1]) + Math.abs(b - origBg[2]) <= 58) {
        origBgHits++;
      }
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

    return { uniformity, origBgRatio, meanLuma, avgGrad, isStrongBar, isModerateBar, mr, mg, mb };
  };

  const analyzeCol = (x: number) => {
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

    let uniformHits = 0;
    let origBgHits = 0;
    let gradSum = 0;
    let prevL = -1;
    for (let y = spanYStart; y < spanYEnd; y += stepY) {
      const i = (y * width + x) * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      if (Math.abs(r - mr) + Math.abs(g - mg) + Math.abs(b - mb) <= 32) uniformHits++;
      if (origBg && Math.abs(r - origBg[0]) + Math.abs(g - origBg[1]) + Math.abs(b - origBg[2]) <= 58) {
        origBgHits++;
      }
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

    return { uniformity, origBgRatio, meanLuma, avgGrad, isStrongBar, isModerateBar, mr, mg, mb };
  };

  const scanEdge = (
    maxPx: number,
    totalLen: number,
    sampler: (idx: number) => ReturnType<typeof analyzeRow>,
    idxAt: (offset: number) => number,
  ) => {
    let strongRun = 0;
    let moderateRun = 0;
    let firstEdgeUnif = 0;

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

    // Confirm there is an actual photo transition right past the residual bar
    // (if the entire maxScanRatio depth is solid dark/white, it's likely a dark/white photo background, not a thin UI bar)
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

  const needsRefine =
    residual.top > 0 || residual.bottom > 0 || residual.left > 0 || residual.right > 0;
  const suspicious =
    topScan.suspicious || bottomScan.suspicious || leftScan.suspicious || rightScan.suspicious;

  const trimX = residual.left;
  const trimY = residual.top;
  const trimW = Math.max(0.5, Number((1 - residual.left - residual.right).toFixed(4)));
  const trimH = Math.max(0.5, Number((1 - residual.top - residual.bottom).toFixed(4)));

  const residualParts: string[] = [];
  if (residual.top > 0) residualParts.push(`atas ${Math.round(residual.top * 100)}%`);
  if (residual.bottom > 0) residualParts.push(`bawah ${Math.round(residual.bottom * 100)}%`);
  if (residual.left > 0) residualParts.push(`kiri ${Math.round(residual.left * 100)}%`);
  if (residual.right > 0) residualParts.push(`kanan ${Math.round(residual.right * 100)}%`);

  return {
    clean: !needsRefine,
    needsRefine,
    suspicious,
    residual,
    edgeUniformity,
    trimBox: {
      x: Number(trimX.toFixed(4)),
      y: Number(trimY.toFixed(4)),
      width: trimW,
      height: trimH,
    },
    reasoning: needsRefine
      ? `Terdeteksi sisa tepi UI/bilah pada hasil crop (${residualParts.join(', ')}).`
      : suspicious
        ? 'Tepi hasil crop cukup seragam; disarankan konfirmasi visual Vision jika aktif.'
        : 'Keempat sisi hasil crop bersih tanpa sisa bilah UI.',
  };
}

/**
 * Converts an ideal photo box (detected inside an expanded inside+outside capture, 0..1)
 * and the active white crop frame box (inside that same expanded capture, 0..1)
 * into signed per-edge adjustments relative to the current crop frame:
 *   > 0 : trim INWARD (leftover UI inside the frame)
 *   < 0 : expand OUTWARD (over-cropped photo visible outside the white border)
 *   = 0 : clean edge within deadzone
 */
export function computeSignedEdgeAdjustmentsFromDualZone(
  idealBoxInCapture: CropBox,
  frameBoxInCapture: CropBox,
  options: { deadzone?: number; maxTrim?: number; maxExpand?: number } = {},
): {
  edgeAdjustments: EdgeAdjustments;
  hasAdjustment: boolean;
  overcropped: boolean;
  undercropped: boolean;
  clean: boolean;
} {
  const deadzone = options.deadzone ?? 0.009;
  const maxTrim = options.maxTrim ?? 0.2;
  const maxExpand = options.maxExpand ?? 0.16;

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

  const clampSigned = (raw: number): number => {
    if (!Number.isFinite(raw) || Math.abs(raw) < deadzone) return 0;
    const clamped = Math.max(-maxExpand, Math.min(maxTrim, raw));
    return Number(clamped.toFixed(4));
  };

  let left = clampSigned((idealLeft - frameLeft) / fw);
  let right = clampSigned((frameRight - idealRight) / fw);
  let top = clampSigned((idealTop - frameTop) / fh);
  let bottom = clampSigned((frameBottom - idealBottom) / fh);

  // Sanity guard: never allow net frame collapse below 65% of Pass 1 dimensions
  if (1 - left - right < 0.65) {
    left = 0;
    right = 0;
  }
  if (1 - top - bottom < 0.65) {
    top = 0;
    bottom = 0;
  }

  const edgeAdjustments: EdgeAdjustments = { left, top, right, bottom };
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

/**
 * Closed-loop auto-zoom calibration after dragging the Top-Left (TL) handle in Google Photos.
 * Works identically for BOTH inward trim (adj > 0 -> aspect increases on vertical trim)
 * AND outward expansion (adj < 0 -> aspect decreases on vertical expand).
 */
export function measureEffectiveOriginFromAspect(
  startAspect: number,
  afterTLAspect: number,
  adj: Pick<EdgeAdjustments, 'left' | 'top'>,
): { effLeft: number; effTop: number; calibrated: boolean } {
  let effLeft = adj.left;
  let effTop = adj.top;
  let calibrated = false;

  if (
    !Number.isFinite(startAspect) ||
    !Number.isFinite(afterTLAspect) ||
    startAspect <= 0.05 ||
    afterTLAspect <= 0.05
  ) {
    return { effLeft, effTop, calibrated };
  }

  const changedTopOnly = Math.abs(adj.top) >= 0.008 && Math.abs(adj.left) < 0.008;
  const changedLeftOnly = Math.abs(adj.left) >= 0.008 && Math.abs(adj.top) < 0.008;

  if (changedTopOnly) {
    // aspect = W / (H * (1 - effTop)) => 1 - effTop = startAspect / afterTLAspect
    const measuredRemY = startAspect / afterTLAspect;
    const measuredTop = 1 - measuredRemY;
    const sameDirection = (adj.top > 0 && measuredTop > 0.003) || (adj.top < 0 && measuredTop < -0.003);
    if (sameDirection && Math.abs(measuredTop) <= 0.65) {
      effTop = Number(measuredTop.toFixed(4));
      calibrated = true;
    }
  } else if (changedLeftOnly) {
    // aspect = (W * (1 - effLeft)) / H => 1 - effLeft = afterTLAspect / startAspect
    const measuredRemX = afterTLAspect / startAspect;
    const measuredLeft = 1 - measuredRemX;
    const sameDirection = (adj.left > 0 && measuredLeft > 0.003) || (adj.left < 0 && measuredLeft < -0.003);
    if (sameDirection && Math.abs(measuredLeft) <= 0.65) {
      effLeft = Number(measuredLeft.toFixed(4));
      calibrated = true;
    }
  }

  return { effLeft, effTop, calibrated };
}

/**
 * Computes the Bottom-Right (BR) handle target position as fractions of the POST-TL crop frame
 * dimensions. Values < 1.0 trim BR inward; values > 1.0 expand BR outward; 1.0 keeps BR unchanged.
 */
export function computeBidirectionalBRTargetFractions(
  adj: EdgeAdjustments,
  effOrigin: { effLeft: number; effTop: number },
): { brTargetFracX: number; brTargetFracY: number } {
  const remW = Math.max(0.15, 1 - effOrigin.effLeft);
  const remH = Math.max(0.15, 1 - effOrigin.effTop);
  const brTargetFracX = Number(((1 - effOrigin.effLeft - adj.right) / remW).toFixed(4));
  const brTargetFracY = Number(((1 - effOrigin.effTop - adj.bottom) / remH).toFixed(4));
  return { brTargetFracX, brTargetFracY };
}

/**
 * Dual-zone visual edge inspector for an expanded capture that contains BOTH:
 * - the bright area INSIDE the active Google Photos white crop frame (`frameBoxPx`)
 * - the dimmed area OUTSIDE all 4 edges of the white crop frame (where Google Photos dims
 *   the cropped-away portions of the screenshot).
 *
 * Detects:
 * 1. Under-cropping (residual uniform UI/letterbox strip INSIDE the frame) -> positive adjustment
 * 2. Over-cropping (textured/chromatic dimmed photo pixels immediately OUTSIDE the white border) -> negative adjustment
 */
export function inspectCropInsideAndOutsideRGBA(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  frameBoxPx: { x: number; y: number; width: number; height: number },
  options: {
    origBgRgb?: [number, number, number] | null;
    maxInsideRatio?: number;
    maxOutsideRatio?: number;
    insetPx?: number;
    outsetPx?: number;
  } = {},
): DualZoneEdgeInspection {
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
    return {
      clean: true,
      needsRefine: false,
      overcropped: false,
      undercropped: false,
      suspicious: false,
      residualInside: { top: 0, bottom: 0, left: 0, right: 0 },
      overcroppedOutside: { top: 0, bottom: 0, left: 0, right: 0 },
      edgeAdjustments: { left: 0, top: 0, right: 0, bottom: 0 },
      edgeUniformity: { top: 0, bottom: 0, left: 0, right: 0 },
      outsidePaddingPx,
      reasoning: 'Ukuran bingkai terlalu kecil untuk pemeriksaan dalam & luar.',
    };
  }

  const origBg = options.origBgRgb ?? null;
  const maxInsideRatio = Math.min(0.22, Math.max(0.06, options.maxInsideRatio ?? 0.18));
  const maxOutsideRatio = Math.min(0.18, Math.max(0.05, options.maxOutsideRatio ?? 0.14));
  const insetPx = Math.max(2, Math.min(8, options.insetPx ?? 4));
  const outsetPx = Math.max(3, Math.min(9, options.outsetPx ?? 5));

  // Sample central 70% of the frame span (excludes white corner L-handles completely)
  const spanXStart = fx + Math.floor(fw * 0.15);
  const spanXEnd = fx + Math.ceil(fw * 0.85);
  const spanYStart = fy + Math.floor(fh * 0.15);
  const spanYEnd = fy + Math.ceil(fh * 0.85);
  const stepX = Math.max(1, Math.floor((spanXEnd - spanXStart) / 70));
  const stepY = Math.max(1, Math.floor((spanYEnd - spanYStart) / 70));

  const analyzeSpan = (isRow: boolean, coord: number) => {
    const start = isRow ? spanXStart : spanYStart;
    const end = isRow ? spanXEnd : spanYEnd;
    const step = isRow ? stepX : stepY;

    let sumR = 0, sumG = 0, sumB = 0, n = 0;
    let satSum = 0;
    for (let p = start; p < end; p += step) {
      const i = isRow ? (coord * width + p) * 4 : (p * width + coord) * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      sumR += r; sumG += g; sumB += b;
      satSum += Math.max(r, g, b) - Math.min(r, g, b);
      n++;
    }
    const mr = sumR / Math.max(1, n);
    const mg = sumG / Math.max(1, n);
    const mb = sumB / Math.max(1, n);
    const meanLuma = 0.299 * mr + 0.587 * mg + 0.114 * mb;
    const avgSat = satSum / Math.max(1, n);

    let uniformHits = 0;
    let origBgHits = 0;
    let dimmedBgHits = 0;
    let gradSum = 0;
    let prevL = -1;
    // Google Photos scrim dims outside pixels to roughly ~35%-55% brightness
    const dimBgR = origBg ? origBg[0] * 0.45 : 0;
    const dimBgG = origBg ? origBg[1] * 0.45 : 0;
    const dimBgB = origBg ? origBg[2] * 0.45 : 0;

    for (let p = start; p < end; p += step) {
      const i = isRow ? (coord * width + p) * 4 : (p * width + coord) * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      if (Math.abs(r - mr) + Math.abs(g - mg) + Math.abs(b - mb) <= 32) uniformHits++;
      if (origBg) {
        if (Math.abs(r - origBg[0]) + Math.abs(g - origBg[1]) + Math.abs(b - origBg[2]) <= 58) {
          origBgHits++;
        }
        if (Math.abs(r - dimBgR) + Math.abs(g - dimBgG) + Math.abs(b - dimBgB) <= 52) {
          dimmedBgHits++;
        }
      }
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      if (prevL >= 0) gradSum += Math.abs(l - prevL);
      prevL = l;
    }

    const uniformity = uniformHits / Math.max(1, n);
    const origBgRatio = origBgHits / Math.max(1, n);
    const dimmedBgRatio = dimmedBgHits / Math.max(1, n);
    const avgGrad = gradSum / Math.max(1, n - 1);

    // Inside bar classifier (bright interior)
    const isSolidDarkOrLight = meanLuma < 28 || meanLuma > 235;
    const isStrongInsideBar =
      (origBg && origBgRatio >= 0.74 && avgGrad < 12) ||
      (isSolidDarkOrLight && uniformity >= 0.86 && avgGrad < 8);
    const isModerateInsideBar =
      !isStrongInsideBar &&
      ((origBg && origBgRatio >= 0.58 && avgGrad < 16) ||
        (isSolidDarkOrLight && uniformity >= 0.72 && avgGrad < 11));

    // Outside dimmed-photo classifier:
    // Flat dimmed UI bar or dark Google Photos canvas backdrop has high uniformity & low gradient/saturation.
    // Real dimmed photo pixels right outside the crop border carry texture/gradient or chroma variance.
    const isPureDarkBackdrop = meanLuma < 15 && avgGrad < 3.8 && avgSat < 10;
    const isFlatDimmedUiBar =
      (uniformity >= 0.82 && avgGrad < 4.2 && avgSat < 14) ||
      (origBg !== null && dimmedBgRatio >= 0.74 && avgGrad < 5.0 && avgSat < 14);
    const isDimmedPhotoLine =
      !isPureDarkBackdrop &&
      !isFlatDimmedUiBar &&
      (avgGrad >= 5.5 ||
        (uniformity < 0.68 && avgGrad >= 3.0) ||
        (avgSat >= 18 && uniformity < 0.82));

    return {
      uniformity,
      origBgRatio,
      dimmedBgRatio,
      meanLuma,
      avgGrad,
      avgSat,
      isStrongInsideBar,
      isModerateInsideBar,
      isDimmedPhotoLine,
    };
  };

  // --- ZONE A: Inspect INSIDE the crop frame (leftover UI bars) ---
  const scanInsideEdge = (
    isRow: boolean,
    maxPx: number,
    totalLen: number,
    coordAt: (d: number) => number,
  ) => {
    let strongRun = 0;
    let moderateRun = 0;
    let firstEdgeUnif = 0;
    const safeMax = Math.max(0, maxPx);

    for (let d = 0; d < safeMax; d++) {
      const c = coordAt(d);
      if (c < 0 || c >= (isRow ? height : width)) break;
      const info = analyzeSpan(isRow, c);
      if (d === 0) firstEdgeUnif = info.uniformity;
      if (info.isStrongInsideBar) {
        strongRun = d + 1;
        moderateRun = d + 1;
      } else if (info.isModerateInsideBar && d - strongRun <= 2) {
        moderateRun = d + 1;
      } else {
        break;
      }
    }

    if (strongRun >= safeMax - 1 && safeMax >= 6) {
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

  // --- ZONE B: Inspect OUTSIDE the crop frame (over-cropped dimmed photo pixels) ---
  const scanOutsideEdge = (
    isRow: boolean,
    availablePadPx: number,
    totalLen: number,
    coordAt: (d: number) => number,
    insideHasResidual: boolean,
  ) => {
    if (insideHasResidual || availablePadPx < outsetPx + 6) {
      return { ratio: 0, suspicious: false };
    }
    const maxScan = Math.min(availablePadPx - outsetPx, Math.max(8, Math.floor(totalLen * maxOutsideRatio)));
    if (maxScan < 6) {
      return { ratio: 0, suspicious: false };
    }

    let photoRun = 0;
    let gap = 0;
    let startedNearBorder = false;

    for (let d = 0; d < maxScan; d++) {
      const c = coordAt(d);
      if (c < 0 || c >= (isRow ? height : width)) break;
      const info = analyzeSpan(isRow, c);
      if (info.isDimmedPhotoLine) {
        if (d <= 2) startedNearBorder = true;
        if (!startedNearBorder) break; // Must be contiguous right from the crop border!
        photoRun = d + 1;
        gap = 0;
      } else if (startedNearBorder) {
        gap++;
        if (gap > 2) break;
      } else if (d >= 2) {
        // First 3 lines outside the border are flat UI/backdrop -> not over-cropped
        break;
      }
    }

    if (!startedNearBorder || photoRun < 4) {
      return { ratio: 0, suspicious: false };
    }

    // Account slightly for the white border skip (outsetPx) without overshooting into UI
    const effectivePx = photoRun + Math.min(3, Math.floor(outsetPx / 2));
    const ratio = Math.min(maxOutsideRatio, effectivePx / Math.max(1, totalLen));
    const hitLimit = photoRun >= maxScan - 1;
    if (ratio < 0.015) {
      return { ratio: 0, suspicious: false };
    }
    return {
      ratio: Number(ratio.toFixed(4)),
      suspicious: hitLimit,
    };
  };

  const maxInY = Math.max(6, Math.min(Math.floor(fh / 2) - insetPx, Math.floor(fh * maxInsideRatio)));
  const maxInX = Math.max(6, Math.min(Math.floor(fw / 2) - insetPx, Math.floor(fw * maxInsideRatio)));

  const topIn = scanInsideEdge(true, maxInY, fh, (d) => fy + insetPx + d);
  const bottomIn = scanInsideEdge(true, maxInY, fh, (d) => fBottom - insetPx - d);
  const leftIn = scanInsideEdge(false, maxInX, fw, (d) => fx + insetPx + d);
  const rightIn = scanInsideEdge(false, maxInX, fw, (d) => fRight - insetPx - d);

  const topOut = scanOutsideEdge(true, outsidePaddingPx.top, fh, (d) => fy - outsetPx - d, topIn.ratio > 0);
  const bottomOut = scanOutsideEdge(true, outsidePaddingPx.bottom, fh, (d) => fBottom + outsetPx + d, bottomIn.ratio > 0);
  const leftOut = scanOutsideEdge(false, outsidePaddingPx.left, fw, (d) => fx - outsetPx - d, leftIn.ratio > 0);
  const rightOut = scanOutsideEdge(false, outsidePaddingPx.right, fw, (d) => fRight + outsetPx + d, rightIn.ratio > 0);

  const residualInside = {
    top: topIn.ratio,
    bottom: bottomIn.ratio,
    left: leftIn.ratio,
    right: rightIn.ratio,
  };
  const overcroppedOutside = {
    top: topOut.ratio,
    bottom: bottomOut.ratio,
    left: leftOut.ratio,
    right: rightOut.ratio,
  };
  const edgeAdjustments: EdgeAdjustments = {
    left: residualInside.left > 0 ? residualInside.left : overcroppedOutside.left > 0 ? -overcroppedOutside.left : 0,
    top: residualInside.top > 0 ? residualInside.top : overcroppedOutside.top > 0 ? -overcroppedOutside.top : 0,
    right: residualInside.right > 0 ? residualInside.right : overcroppedOutside.right > 0 ? -overcroppedOutside.right : 0,
    bottom: residualInside.bottom > 0 ? residualInside.bottom : overcroppedOutside.bottom > 0 ? -overcroppedOutside.bottom : 0,
  };
  const edgeUniformity = {
    top: topIn.edgeUniformity,
    bottom: bottomIn.edgeUniformity,
    left: leftIn.edgeUniformity,
    right: rightIn.edgeUniformity,
  };

  const undercropped =
    residualInside.top > 0 || residualInside.bottom > 0 || residualInside.left > 0 || residualInside.right > 0;
  const overcropped =
    overcroppedOutside.top > 0 || overcroppedOutside.bottom > 0 || overcroppedOutside.left > 0 || overcroppedOutside.right > 0;
  const needsRefine = undercropped || overcropped;
  const suspicious =
    topIn.suspicious || bottomIn.suspicious || leftIn.suspicious || rightIn.suspicious ||
    topOut.suspicious || bottomOut.suspicious || leftOut.suspicious || rightOut.suspicious;

  const notes: string[] = [];
  if (overcropped) {
    const parts: string[] = [];
    if (overcroppedOutside.top > 0) parts.push(`atas -${Math.round(overcroppedOutside.top * 100)}%`);
    if (overcroppedOutside.bottom > 0) parts.push(`bawah -${Math.round(overcroppedOutside.bottom * 100)}%`);
    if (overcroppedOutside.left > 0) parts.push(`kiri -${Math.round(overcroppedOutside.left * 100)}%`);
    if (overcroppedOutside.right > 0) parts.push(`kanan -${Math.round(overcroppedOutside.right * 100)}%`);
    notes.push(`foto terpotong di luar bingkai (${parts.join(', ')})`);
  }
  if (undercropped) {
    const parts: string[] = [];
    if (residualInside.top > 0) parts.push(`atas +${Math.round(residualInside.top * 100)}%`);
    if (residualInside.bottom > 0) parts.push(`bawah +${Math.round(residualInside.bottom * 100)}%`);
    if (residualInside.left > 0) parts.push(`kiri +${Math.round(residualInside.left * 100)}%`);
    if (residualInside.right > 0) parts.push(`kanan +${Math.round(residualInside.right * 100)}%`);
    notes.push(`sisa tepi UI di dalam bingkai (${parts.join(', ')})`);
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
    edgeUniformity,
    outsidePaddingPx,
    reasoning: needsRefine
      ? `Pemeriksaan dalam & luar bingkai mendeteksi: ${notes.join('; ')}.`
      : suspicious
        ? 'Tepi bingkai cukup seragam atau dekat batas; disarankan konfirmasi visual Vision.'
        : 'Area dalam dan luar keempat tepi bingkai sudah pas tanpa foto terpotong maupun sisa UI.',
  };
}


