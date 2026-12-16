import type { CropBox } from '../types';

export interface LocalCropAnalysis {
  isSocialScreenshot: boolean;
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
      cropBox: { x: 0, y: 0, width: 1, height: 1 },
      theme: 'light',
      confidence: 0,
      topBarRatio: 0,
      bottomBarRatio: 0,
      bgRgb: [0, 0, 0],
      reasoning: 'Resolusi gambar terlalu kecil untuk dianalisis.',
    };
  }

  // 1. Estimate dominant UI background color from top 4% and bottom 4% border strips.
  const borderSamples: Array<[number, number, number]> = [];
  const sampleBand = Math.max(2, Math.floor(height * 0.04));
  const stepX = Math.max(1, Math.floor(width / 60));

  for (let y = 0; y < sampleBand; y++) {
    for (let x = 0; x < width; x += stepX) {
      const idx = (y * width + x) * 4;
      borderSamples.push([data[idx], data[idx + 1], data[idx + 2]]);
    }
  }
  for (let y = height - sampleBand; y < height; y++) {
    for (let x = 0; x < width; x += stepX) {
      const idx = (y * width + x) * 4;
      borderSamples.push([data[idx], data[idx + 1], data[idx + 2]]);
    }
  }

  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  for (const [r, g, b] of borderSamples) {
    sumR += r;
    sumG += g;
    sumB += b;
  }
  const bgR = sumR / borderSamples.length;
  const bgG = sumG / borderSamples.length;
  const bgB = sumB / borderSamples.length;
  const bgLuminance = 0.299 * bgR + 0.587 * bgG + 0.114 * bgB;
  const theme: 'dark' | 'light' = bgLuminance < 110 ? 'dark' : 'light';

  // Check if border strips are actually uniform UI chrome (low color spread against bg color)
  let borderMatchCount = 0;
  const bgColorThreshold = 34;
  for (const [r, g, b] of borderSamples) {
    const dist = Math.abs(r - bgR) + Math.abs(g - bgG) + Math.abs(b - bgB);
    if (dist <= bgColorThreshold * 2.2) {
      borderMatchCount++;
    }
  }
  const borderUniformity = borderMatchCount / borderSamples.length;

  // 2. Compute per-row "photo-likeness" score:
  // A UI chrome row has high fraction of pixels matching the UI background (white/black/dark-gray),
  // whereas a photo row has rich pixel coverage differing from flat UI chrome AND edge/color energy.
  const rowIsPhoto = new Uint8Array(height);
  const colStep = Math.max(1, Math.floor(width / 120));

  for (let y = 0; y < height; y++) {
    let bgMatches = 0;
    let sampled = 0;
    let colorDiffSum = 0;
    let prevLuma = -1;

    for (let x = 0; x < width; x += colStep) {
      const idx = (y * width + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];

      const distToBg = Math.abs(r - bgR) + Math.abs(g - bgG) + Math.abs(b - bgB);
      if (distToBg <= 42) {
        bgMatches++;
      }

      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      if (prevLuma >= 0) {
        colorDiffSum += Math.abs(luma - prevLuma);
      }
      prevLuma = luma;
      sampled++;
    }

    const bgRatio = bgMatches / sampled;
    const avgGradient = colorDiffSum / Math.max(1, sampled - 1);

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

  // 4. Inside [bestStart..bestEnd], scan horizontal left/right bounds for sidebars or card padding
  let leftEdge = 0;
  let rightEdge = width - 1;
  const rowStep = Math.max(1, Math.floor((bestEnd - bestStart + 1) / 80));

  const isColPhoto = (x: number): boolean => {
    let bgMatches = 0;
    let sampled = 0;
    for (let y = bestStart; y <= bestEnd; y += rowStep) {
      const idx = (y * width + x) * 4;
      const distToBg =
        Math.abs(data[idx] - bgR) +
        Math.abs(data[idx + 1] - bgG) +
        Math.abs(data[idx + 2] - bgB);
      if (distToBg <= 40) bgMatches++;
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

  // Determine whether this image actually looks like a social media screenshot with UI bars
  // rather than a full-bleed camera photo.
  const hasSignificantChrome =
    (topBarRatio >= 0.07 && bottomBarRatio >= 0.08) ||
    (verticalTrimmed >= 0.16 && borderUniformity >= 0.55) ||
    (horizontalTrimmed >= 0.18 && borderUniformity >= 0.6);

  const isValidPhotoSize = cropW >= 0.25 && cropH >= 0.22 && cropW * cropH <= 0.92;
  const isSocialScreenshot = hasSignificantChrome && isValidPhotoSize && borderUniformity >= 0.52;

  const confidence = isSocialScreenshot
    ? Number(Math.min(0.96, 0.68 + borderUniformity * 0.25).toFixed(2))
    : Number(Math.max(0.08, borderUniformity * 0.35).toFixed(2));

  return {
    isSocialScreenshot,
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
      : 'Tidak ditemukan bilah header/footer seragam khas screenshot postingan media sosial.',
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

