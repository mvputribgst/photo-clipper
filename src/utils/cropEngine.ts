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

export interface ShiftDecomposition {
  shiftX: number;
  shiftY: number;
  remainingAdj: EdgeAdjustments;
  hasShift: boolean;
  hasResize: boolean;
  isPureShift: boolean;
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
  edgeConfidence: { top: number; bottom: number; left: number; right: number };
  edgeUniformity: { top: number; bottom: number; left: number; right: number };
  outsidePaddingPx: { top: number; bottom: number; left: number; right: number };
  shiftSuggestion: ShiftDecomposition;
  reasoning: string;
}

export interface VisionDualZoneEvalInput {
  ok: boolean;
  cropClean?: boolean;
  overcropped?: boolean;
  undercropped?: boolean;
  hasAdjustment?: boolean;
  edgeAdjustments?: Partial<EdgeAdjustments>;
  confidence?: number;
  reasoning?: string;
}

export interface FusedDualZoneEvaluation {
  clean: boolean;
  hasAdjustment: boolean;
  overcropped: boolean;
  undercropped: boolean;
  edgeAdjustments: EdgeAdjustments;
  shiftPlan: ShiftDecomposition;
  source: 'vision' | 'local' | 'fused_vision_plus_local' | 'fused_local_shift_rescue' | 'clean';
  rescuedEdges: Array<'left' | 'top' | 'right' | 'bottom'>;
  reasoning: string;
}

export interface PreDragRefinementResult {
  refined: boolean;
  cropBox: CropBox;
  deltas: EdgeAdjustments;
  snappedEdges: Array<'left' | 'top' | 'right' | 'bottom'>;
  commentPillSnapped: boolean;
  reasoning: string;
}

export interface TemplateRegistrationResult {
  matched: boolean;
  aligned: boolean;
  ncc: number;
  actualBox: CropBox;
  edgeAdjustments: EdgeAdjustments;
  maxEdgeDrift: number;
  shiftPlan: ShiftDecomposition;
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

  // 2. Compute per-row "photo-likeness" + background coverage (full-width & center-band for inset cards) + saturation/chroma
  const rowIsPhoto = new Uint8Array(height);
  const rowBgRatio = new Float32Array(height);
  const rowTightBgRatio = new Float32Array(height);
  const rowAvgGrad = new Float32Array(height);
  const rowAvgSat = new Float32Array(height);
  const rowChromaRatio = new Float32Array(height);
  const rowMidToneRatio = new Float32Array(height);
  const colStep = Math.max(1, Math.floor(width / 120));
  const centerMinX = Math.floor(width * 0.18);
  const centerMaxX = Math.ceil(width * 0.82);

  for (let y = 0; y < height; y++) {
    let bgMatches = 0;
    let tightBgMatches = 0;
    let chromaMatches = 0;
    let midToneMatches = 0;
    let centerBgMatches = 0;
    let centerSampled = 0;
    let centerGradSum = 0;
    let prevCenterLuma = -1;
    let sampled = 0;
    let colorDiffSum = 0;
    let satSum = 0;
    let prevLuma = -1;

    for (let x = 0; x < width; x += colStep) {
      const idx = (y * width + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];

      const isBg = matchesBg(r, g, b, 42);
      const isTightBg = matchesBg(r, g, b, 15);
      if (isBg) bgMatches++;
      else midToneMatches++;
      if (isTightBg) tightBgMatches++;

      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      satSum += sat;
      if (!isTightBg && sat >= 16) chromaMatches++;
      if (prevLuma >= 0) {
        colorDiffSum += Math.abs(luma - prevLuma);
      }
      prevLuma = luma;
      sampled++;

      if (x >= centerMinX && x <= centerMaxX) {
        if (isBg) centerBgMatches++;
        if (prevCenterLuma >= 0) centerGradSum += Math.abs(luma - prevCenterLuma);
        prevCenterLuma = luma;
        centerSampled++;
      }
    }

    const bgRatio = bgMatches / Math.max(1, sampled);
    const tightBgRatio = tightBgMatches / Math.max(1, sampled);
    const chromaRatio = chromaMatches / Math.max(1, sampled);
    const midToneRatio = midToneMatches / Math.max(1, sampled);
    const avgGradient = colorDiffSum / Math.max(1, sampled - 1);
    const avgSat = satSum / Math.max(1, sampled);
    const centerBgRatio = centerBgMatches / Math.max(1, centerSampled);
    const centerGrad = centerGradSum / Math.max(1, centerSampled - 1);

    rowBgRatio[y] = bgRatio;
    rowTightBgRatio[y] = tightBgRatio;
    rowAvgGrad[y] = avgGradient;
    rowAvgSat[y] = avgSat;
    rowChromaRatio[y] = chromaRatio;
    rowMidToneRatio[y] = midToneRatio;

    // A row belongs to the photo if:
    // - less than 58% of its width is flat UI background, OR
    // - moderate bg with strong horizontal tonal variation, OR
    // - centered inset/floating photo card whose middle 64% span is clearly photo content!
    if (
      bgRatio < 0.58 ||
      (bgRatio < 0.72 && avgGradient > 9) ||
      (centerBgRatio < 0.36 && (centerGrad > 2.2 || avgSat > 12))
    ) {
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

  // 3a. Low-contrast similar-color photo edge recovery (e.g. dark indoor/night/vignette photo on dark UI):
  // Walk outward up to 14.5% of height while rows carry real dark-photo texture, subtle chroma, or midtone features
  // (never pure flat UI background), stopping immediately at the first solid flat UI padding strip.
  const maxRecoverPx = Math.max(8, Math.floor(height * 0.145));
  const isPureFlatUiRow = (y: number): boolean =>
    y < 0 ||
    y >= height ||
    (rowTightBgRatio[y] >= 0.86 && rowAvgGrad[y] < 2.2 && rowChromaRatio[y] < 0.05);
  const isFlatDividerRow = (y: number): boolean =>
    y >= 0 && y < height && rowAvgGrad[y] < 0.45 && rowAvgSat[y] < 3.5 && rowChromaRatio[y] < 0.02;
  const isSubtlePhotoEdgeRow = (y: number): boolean =>
    y >= 0 &&
    y < height &&
    !isPureFlatUiRow(y) &&
    !isFlatDividerRow(y) &&
    (
      (rowTightBgRatio[y] < 0.78 && (rowAvgGrad[y] >= 1.4 || rowAvgSat[y] >= 5.5 || rowBgRatio[y] < 0.86)) ||
      (rowTightBgRatio[y] < 0.86 && (rowChromaRatio[y] >= 0.08 || (rowMidToneRatio[y] >= 0.12 && rowAvgGrad[y] >= 1.8)))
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

  // 3b. Instagram Story & TikTok LIVE bottom comment/reply pill guard:
  // Handles BOTH separated comment pills (dark gap above pill) AND overlapping white comment-box strokes
  // (where the white rounded "Kirim pesan" / "Send message" pill outline slightly overlaps the bottom of the photo).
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
    while (bestEnd > bestStart && rowIsPhoto[bestEnd] === 0 && !isSubtlePhotoEdgeRow(bestEnd)) bestEnd--;

    // Overlapping bright horizontal pill-stroke detector (e.g. IG Story white "Kirim pesan" pill straddling or overlapping bottom photo)
    if (bestEnd >= Math.floor(height * 0.83)) {
      const pillYMin = Math.max(bestStart + 30, Math.floor(height * 0.79));
      const pillYMax = Math.min(bestEnd - 4, Math.floor(height * 0.94));
      const pillXStart = Math.floor(width * 0.06);
      const pillXEnd = Math.floor(width * 0.76);
      const pillScanStep = Math.max(1, Math.floor((pillXEnd - pillXStart) / 90));
      const requiredRunSamples = Math.max(10, Math.floor(((width * 0.34) / pillScanStep)));

      const rowHasBrightThinStroke = (y: number): boolean => {
        if (y < 3 || y >= height - 3) return false;
        let curRun = 0;
        let maxRun = 0;
        for (let x = pillXStart; x <= pillXEnd; x += pillScanStep) {
          const i = (y * width + x) * 4;
          const r = data[i], g = data[i + 1], b = data[i + 2];
          const luma = 0.299 * r + 0.587 * g + 0.114 * b;
          const sat = Math.max(r, g, b) - Math.min(r, g, b);
          const iUp = ((y - 3) * width + x) * 4;
          const iDn = ((y + 3) * width + x) * 4;
          const rUp = data[iUp], gUp = data[iUp + 1], bUp = data[iUp + 2];
          const rDn = data[iDn], gDn = data[iDn + 1], bDn = data[iDn + 2];
          const lUp = 0.299 * rUp + 0.587 * gUp + 0.114 * bUp;
          const lDn = 0.299 * rDn + 0.587 * gDn + 0.114 * bDn;
          const rgbDiffUp = Math.abs(r - rUp) + Math.abs(g - gUp) + Math.abs(b - bUp);
          const rgbDiffDn = Math.abs(r - rDn) + Math.abs(g - gDn) + Math.abs(b - bDn);
          // Crisp thin neutral-white stroke line contrasting against pixels both above (y-3) and below (y+3)
          const isStrokePx =
            luma >= 155 &&
            sat <= 40 &&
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

      for (let y = pillYMin; y <= pillYMax; y++) {
        if (rowHasBrightThinStroke(y)) {
          // Confirm it is a comment pill (either a matching lower stroke 18..68px below, or dark bottom nav below)
          let hasBottomPillEvidence = false;
          const lowMin = Math.min(height - 4, y + Math.max(14, Math.floor(height * 0.03)));
          const lowMax = Math.min(height - 4, y + Math.max(36, Math.floor(height * 0.09)));
          for (let ly = lowMin; ly <= lowMax; ly++) {
            if (rowHasBrightThinStroke(ly)) {
              hasBottomPillEvidence = true;
              break;
            }
          }
          if (!hasBottomPillEvidence) {
            let darkNavHits = 0;
            let navCount = 0;
            for (let ny = Math.min(height - 1, y + Math.floor(height * 0.05)); ny < height; ny++) {
              if (rowBgRatio[ny] >= 0.55) darkNavHits++;
              navCount++;
            }
            if (navCount > 0 && darkNavHits / navCount >= 0.55) {
              hasBottomPillEvidence = true;
            }
          }
          if (hasBottomPillEvidence) {
            bestEnd = Math.max(bestStart + 30, y - 2);
            break;
          }
        }
      }
    }
  }

  // 4. Inside [bestStart..bestEnd], scan horizontal left/right bounds for sidebars or inset floating cards
  let leftEdge = 0;
  let rightEdge = width - 1;
  const rowStep = Math.max(1, Math.floor((bestEnd - bestStart + 1) / 80));

  const isColPhoto = (x: number): boolean => {
    let bgMatches = 0;
    let tightBgMatches = 0;
    let sampled = 0;
    for (let y = bestStart; y <= bestEnd; y += rowStep) {
      const idx = (y * width + x) * 4;
      if (matchesBg(data[idx], data[idx + 1], data[idx + 2], 38)) bgMatches++;
      if (matchesBg(data[idx], data[idx + 1], data[idx + 2], 15)) tightBgMatches++;
      sampled++;
    }
    return bgMatches / Math.max(1, sampled) < 0.74 && tightBgMatches / Math.max(1, sampled) < 0.84;
  };

  while (leftEdge < width * 0.42 && !isColPhoto(leftEdge)) {
    leftEdge++;
  }
  while (rightEdge > width * 0.58 && !isColPhoto(rightEdge)) {
    rightEdge--;
  }

  // 4b. If horizontal margins were detected (inset/floating card), refine top/bottom tightly INSIDE [leftEdge..rightEdge]
  // so distant full-width header/caption rows don't stretch the inset card's vertical bounds!
  if (leftEdge >= width * 0.04 || width - 1 - rightEdge >= width * 0.04) {
    const cardSpanStep = Math.max(1, Math.floor((rightEdge - leftEdge + 1) / 70));
    const isCardRowPhoto = (y: number): boolean => {
      let tightBg = 0;
      let n = 0;
      for (let x = leftEdge; x <= rightEdge; x += cardSpanStep) {
        const idx = (y * width + x) * 4;
        if (matchesBg(data[idx], data[idx + 1], data[idx + 2], 24)) tightBg++;
        n++;
      }
      return tightBg / Math.max(1, n) < 0.78;
    };
    while (bestStart < bestEnd - 20 && !isCardRowPhoto(bestStart)) bestStart++;
    while (bestEnd > bestStart + 20 && !isCardRowPhoto(bestEnd)) bestEnd--;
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

  const noSnapResult = (): AspectRatioSnapResult => ({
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
        const localAspect = (local.width / Math.max(0.01, local.height)) * safeAspect;
        const localRelErr = Math.abs(localAspect - targetAspect) / targetAspect;
        // Over-crop guard: if cropBox is already strictly inside/flush with the local pixel photo box
        // (zero UI overhang on both edges), never slice real photo content just to chase a standard ratio!
        if (totalOverhang < 0.002 && (localRelErr > 0.045 || trim > 0.012)) {
          return noSnapResult();
        }
        if (totalOverhang >= 0.002) {
          topFrac = topOverhang / totalOverhang;
        }
      }
      nextY = cropBox.y + trim * topFrac;
      nextH = targetH;
    } else {
      // Expand weighted toward whichever side still has local photo room (never spill blindly into UI!)
      const expand = deltaH;
      let topExpFrac = 0.5;
      if (local && local.height >= 0.15) {
        const topRoom = Math.max(0, cropBox.y - local.y);
        const botRoom = Math.max(0, (local.y + local.height) - (cropBox.y + cropBox.height));
        const totalRoom = topRoom + botRoom;
        if (totalRoom >= 0.002) {
          topExpFrac = topRoom / totalRoom;
        }
      }
      nextY = cropBox.y - expand * topExpFrac;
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
        if (totalOverhang >= 0.002) {
          leftFrac = leftOverhang / totalOverhang;
        }
      }
      nextX = cropBox.x + trim * leftFrac;
      nextW = targetW;
    } else {
      const expand = deltaW;
      let leftExpFrac = 0.5;
      if (local && local.width >= 0.15) {
        const leftRoom = Math.max(0, cropBox.x - local.x);
        const rightRoom = Math.max(0, (local.x + local.width) - (cropBox.x + cropBox.width));
        const totalRoom = leftRoom + rightRoom;
        if (totalRoom >= 0.002) {
          leftExpFrac = leftRoom / totalRoom;
        }
      }
      nextX = cropBox.x - expand * leftExpFrac;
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
  const deadzone = options.deadzone ?? 0.006;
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
 * Symmetric closed-loop auto-zoom calibration when dragging Bottom-Right (BR) FIRST
 * (used in expand-before-trim order when BR needs outward expansion while TL needs inward trim).
 */
export function measureEffectiveBottomRightFromAspect(
  startAspect: number,
  afterBRAspect: number,
  adj: Pick<EdgeAdjustments, 'right' | 'bottom'>,
): { effRight: number; effBottom: number; calibrated: boolean } {
  let effRight = adj.right;
  let effBottom = adj.bottom;
  let calibrated = false;

  if (
    !Number.isFinite(startAspect) ||
    !Number.isFinite(afterBRAspect) ||
    startAspect <= 0.05 ||
    afterBRAspect <= 0.05
  ) {
    return { effRight, effBottom, calibrated };
  }

  const changedBottomOnly = Math.abs(adj.bottom) >= 0.006 && Math.abs(adj.right) < 0.006;
  const changedRightOnly = Math.abs(adj.right) >= 0.006 && Math.abs(adj.bottom) < 0.006;

  if (changedBottomOnly) {
    const measuredRemY = startAspect / afterBRAspect;
    const measuredBottom = 1 - measuredRemY;
    const sameDirection =
      (adj.bottom > 0 && measuredBottom > 0.003) || (adj.bottom < 0 && measuredBottom < -0.003);
    if (sameDirection && Math.abs(measuredBottom) <= 0.65) {
      effBottom = Number(measuredBottom.toFixed(4));
      calibrated = true;
    }
  } else if (changedRightOnly) {
    const measuredRemX = afterBRAspect / startAspect;
    const measuredRight = 1 - measuredRemX;
    const sameDirection =
      (adj.right > 0 && measuredRight > 0.003) || (adj.right < 0 && measuredRight < -0.003);
    if (sameDirection && Math.abs(measuredRight) <= 0.65) {
      effRight = Number(measuredRight.toFixed(4));
      calibrated = true;
    }
  }

  return { effRight, effBottom, calibrated };
}

/**
 * Computes Top-Left (TL) target fractions inside the POST-BR crop frame when BR was moved first.
 * Values > 0 trim TL inward; values < 0 expand TL outward; 0 keeps TL unchanged.
 */
export function computeBidirectionalTLTargetFractions(
  adj: EdgeAdjustments,
  effBR: { effRight: number; effBottom: number },
): { tlTargetFracX: number; tlTargetFracY: number } {
  const remW = Math.max(0.15, 1 - effBR.effRight);
  const remH = Math.max(0.15, 1 - effBR.effBottom);
  const tlTargetFracX = Number((adj.left / remW).toFixed(4));
  const tlTargetFracY = Number((adj.top / remH).toFixed(4));
  return { tlTargetFracX, tlTargetFracY };
}

/**
 * Decomposes signed edge adjustments into:
 * 1. A pure translation shift (`shiftX`, `shiftY`) where opposite edges move in the same spatial direction
 *    (e.g., `top > 0` trim + `bottom < 0` expand => `shiftY > 0`: crop frame moves DOWN / photo pans UP),
 * 2. Residual resize adjustments (`remainingAdj`) after that shift is applied.
 */
export function decomposeEdgeAdjustmentsToShiftAndResize(
  adj: EdgeAdjustments,
  deadzone = 0.006,
): ShiftDecomposition {
  const cleanVal = (v: number): number =>
    !Number.isFinite(v) || Math.abs(v) < deadzone ? 0 : Number(v.toFixed(4));

  let shiftX = 0;
  if (adj.left > deadzone && adj.right < -deadzone) {
    shiftX = Number(Math.min(adj.left, -adj.right).toFixed(4));
  } else if (adj.left < -deadzone && adj.right > deadzone) {
    shiftX = -Number(Math.min(-adj.left, adj.right).toFixed(4));
  }

  let shiftY = 0;
  if (adj.top > deadzone && adj.bottom < -deadzone) {
    shiftY = Number(Math.min(adj.top, -adj.bottom).toFixed(4));
  } else if (adj.top < -deadzone && adj.bottom > deadzone) {
    shiftY = -Number(Math.min(-adj.top, adj.bottom).toFixed(4));
  }

  const remainingAdj: EdgeAdjustments = {
    left: cleanVal(adj.left - shiftX),
    top: cleanVal(adj.top - shiftY),
    right: cleanVal(adj.right + shiftX),
    bottom: cleanVal(adj.bottom + shiftY),
  };

  const hasShift = Math.abs(shiftX) >= deadzone || Math.abs(shiftY) >= deadzone;
  const hasResize =
    Math.abs(remainingAdj.left) >= deadzone ||
    Math.abs(remainingAdj.top) >= deadzone ||
    Math.abs(remainingAdj.right) >= deadzone ||
    Math.abs(remainingAdj.bottom) >= deadzone;

  return {
    shiftX,
    shiftY,
    remainingAdj,
    hasShift,
    hasResize,
    isPureShift: hasShift && !hasResize,
  };
}

/**
 * Dual-zone visual edge inspector for an expanded capture that contains BOTH:
 * - the bright area INSIDE the active Google Photos white crop frame (`frameBoxPx`)
 * - the dimmed area OUTSIDE all 4 edges of the white crop frame (where Google Photos dims
 *   the cropped-away portions of the screenshot).
 *
 * Detects:
 * 1. Under-cropping (residual uniform dark/light/UI strip INSIDE the frame with sharp step into photo) -> positive adjustment
 * 2. Over-cropping (dimmed photo pixels OUTSIDE the white border — via BOTH texture/chroma AND
 *    scrim-compensated cross-border color/luminance continuity against the adjacent inside photo row) -> negative adjustment
 * 3. Paired shift errors (e.g. solid UI inside top + over-cropped photo outside bottom -> vertical shift suggestion).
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

  const zeroEdges = { top: 0, bottom: 0, left: 0, right: 0 };
  const zeroAdj: EdgeAdjustments = { left: 0, top: 0, right: 0, bottom: 0 };

  if (fw < 32 || fh < 32 || data.length < width * height * 4) {
    return {
      clean: true,
      needsRefine: false,
      overcropped: false,
      undercropped: false,
      suspicious: false,
      residualInside: { ...zeroEdges },
      overcroppedOutside: { ...zeroEdges },
      edgeAdjustments: { ...zeroAdj },
      edgeConfidence: { ...zeroEdges },
      edgeUniformity: { ...zeroEdges },
      outsidePaddingPx,
      shiftSuggestion: decomposeEdgeAdjustmentsToShiftAndResize(zeroAdj),
      reasoning: 'Ukuran bingkai terlalu kecil untuk pemeriksaan dalam & luar.',
    };
  }

  const origBg = options.origBgRgb ?? null;
  const maxInsideRatio = Math.min(0.22, Math.max(0.06, options.maxInsideRatio ?? 0.18));
  const maxOutsideRatio = Math.min(0.18, Math.max(0.05, options.maxOutsideRatio ?? 0.14));
  const insetPx = Math.max(2, Math.min(8, options.insetPx ?? 3));
  const outsetPx = Math.max(2, Math.min(9, options.outsetPx ?? 3));

  // Sample central 70% of the frame span (excludes white corner L-handles completely)
  const spanXStart = fx + Math.floor(fw * 0.15);
  const spanXEnd = fx + Math.ceil(fw * 0.85);
  const spanYStart = fy + Math.floor(fh * 0.15);
  const spanYEnd = fy + Math.ceil(fh * 0.85);
  const stepX = Math.max(1, Math.floor((spanXEnd - spanXStart) / 70));
  const stepY = Math.max(1, Math.floor((spanYEnd - spanYStart) / 70));

  interface SpanProfile {
    rs: number[];
    gs: number[];
    bs: number[];
    lumas: number[];
    mr: number;
    mg: number;
    mb: number;
    meanLuma: number;
    lumaStd: number;
    avgSat: number;
    uniformity: number;
    origBgRatio: number;
    dimmedBgRatio: number;
    avgGrad: number;
    isSolidDarkOrLight: boolean;
    isStrongInsideBar: boolean;
    isModerateInsideBar: boolean;
    isPureDarkBackdrop: boolean;
    isFlatDimmedUiBar: boolean;
    isDimmedPhotoByTexture: boolean;
  }

  const analyzeSpan = (isRow: boolean, coord: number): SpanProfile => {
    const start = isRow ? spanXStart : spanYStart;
    const end = isRow ? spanXEnd : spanYEnd;
    const step = isRow ? stepX : stepY;

    const rs: number[] = [];
    const gs: number[] = [];
    const bs: number[] = [];
    const lumas: number[] = [];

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
    // Google Photos scrim dims outside pixels to roughly ~35%-55% brightness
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

    // Inside bar classifier (bright interior): conservative Do-No-Harm check so dark night photos /
    // white studio walls are NOT falsely trimmed as UI chrome. When origBg is known, require exact UI color match.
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

    // Outside dimmed-photo texture classifier (rejects sparse dimmed UI headers/icons sitting on UI backdrop!)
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
  };

  /**
   * Compares a dimmed outside span against the bright inside reference photo span just across
   * the white crop border, compensating for Google Photos' ~30-60% dimming scrim (`alpha`).
   * Detects smooth over-cropped photos (sky, skin, walls, bokeh) that low-gradient texture checks miss!
   */
  const evaluateCrossBorderContinuity = (refIn: SpanProfile, out: SpanProfile): {
    matches: boolean;
    strong: boolean;
    alpha: number;
    meanRgbErr: number;
    lumaCorr: number;
  } => {
    const fail = { matches: false, strong: false, alpha: 0, meanRgbErr: 999, lumaCorr: 0 };
    if (refIn.isStrongInsideBar || refIn.meanLuma < 18) return fail;
    if (out.isPureDarkBackdrop) return fail;
    if (origBg !== null && out.dimmedBgRatio >= 0.80 && out.avgGrad < 4.0 && out.avgSat < 12) {
      return fail;
    }

    const n = Math.min(refIn.lumas.length, out.lumas.length);
    if (n < 6) return fail;

    const alpha = out.meanLuma / Math.max(12, refIn.meanLuma);
    // Google Photos dark scrim dims outside photo rows to ~22%-76% of interior brightness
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

    // Case A: Textured photo profile continues across the border (high spatial correlation + low color error)
    if (refIn.lumaStd >= 6 && out.lumaStd >= 2.2) {
      const strong = lumaCorr >= 0.58 && meanRgbErr <= 30;
      const matches = strong || (lumaCorr >= 0.45 && meanRgbErr <= 38);
      return { matches, strong, alpha, meanRgbErr, lumaCorr };
    }

    // Case B: Smooth photo region (sky, pastel wall, bokeh, skin) continues across the border.
    // Guard against neutral flat UI (e.g. neutral gray photo sitting next to white dimmed UI when origBg is unknown).
    const isSyntheticNeutralUi =
      out.uniformity >= 0.94 && out.avgGrad < 2.0 && out.avgSat < 5 && refIn.avgSat < 10;
    if (isSyntheticNeutralUi && origBg === null) return fail;

    const hueMatches = refIn.avgSat < 10 || out.avgSat >= Math.max(3.5, refIn.avgSat * alpha * 0.45);
    const nonUiInterior = origBg !== null || (refIn.meanLuma >= 30 && refIn.meanLuma <= 228);
    const strong = nonUiInterior && hueMatches && out.meanLuma >= 14 && meanRgbErr <= 16;
    const matches = nonUiInterior && hueMatches && out.meanLuma >= 13 && meanRgbErr <= 23;
    return { matches, strong, alpha, meanRgbErr, lumaCorr };
  };

  /**
   * Checks whether two adjacent dimmed outside spans belong to the same continuous photo region
   * (so a smooth photo whose color shifts gently as we move further outside still tracks cleanly
   * until hitting the sharp drop-off into the UI bar).
   */
  const isAdjacentOutsideSimilar = (prevOut: SpanProfile, curOut: SpanProfile): boolean => {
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
  };

  // --- ZONE A: Inspect INSIDE the crop frame (leftover UI bars, including thin crisp black/white strips) ---
  const scanInsideEdge = (
    isRow: boolean,
    maxPx: number,
    totalLen: number,
    coordAt: (d: number) => number,
  ) => {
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

    // Verify sharp step transition right past the uniform bar into actual photo pixels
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

    // Account for skipped insetPx (minus 1px safety buffer) when strong bar starts right at the border
    const effectivePx = strongRun >= 3 ? strongRun + Math.max(0, insetPx - 1) : 0;
    const ratio = effectivePx / Math.max(1, totalLen);
    const modRatio = (moderateRun >= 3 ? moderateRun + Math.max(0, insetPx - 1) : 0) / Math.max(1, totalLen);

    // Conservative Do-No-Harm trigger: require >= 3 strong UI lines AND sharp step into photo (or >= 5 lines)
    const hasResidual =
      ((strongRun >= 5 && effectivePx >= 6) || (strongRun >= 3 && hasSharpStep && effectivePx >= 5)) &&
      ratio >= 0.012;
    const isSuspicious = !hasResidual && modRatio >= 0.016;

    let confidence = 0;
    if (hasResidual) {
      const strongTypeMatch = barOrigBgHits >= Math.ceil(strongRun * 0.7) || (origBg === null && barSolidHits >= Math.ceil(strongRun * 0.7));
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
  };

  // --- ZONE B: Inspect OUTSIDE the crop frame (over-cropped dimmed photo pixels) ---
  const scanOutsideEdge = (
    isRow: boolean,
    availablePadPx: number,
    totalLen: number,
    outCoordAt: (d: number) => number,
    inRefCoord: number,
    insideHasResidual: boolean,
  ) => {
    if (insideHasResidual || availablePadPx < outsetPx + 4) {
      return { ratio: 0, suspicious: false, confidence: 0 };
    }
    const maxScan = Math.min(availablePadPx - outsetPx, Math.max(6, Math.floor(totalLen * maxOutsideRatio)));
    if (maxScan < 4) {
      return { ratio: 0, suspicious: false, confidence: 0 };
    }

    const maxCoord = (isRow ? height : width) - 1;
    const refIn =
      inRefCoord >= 0 && inRefCoord <= maxCoord ? analyzeSpan(isRow, inRefCoord) : null;

    let photoRun = 0;
    let gap = 0;
    let startedNearBorder = false;
    let continuityHits = 0;
    let strongContinuityHits = 0;
    let textureHits = 0;
    let prevPhotoOut: SpanProfile | null = null;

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
        // Continue tracking smooth photo continuation until hitting a sharp boundary / UI backdrop
        if (isAdjacentOutsideSimilar(prevPhotoOut, info)) {
          isPhotoLine = true;
          matchedCont = true;
        }
      }

      if (isPhotoLine) {
        if (d <= 2) startedNearBorder = true;
        if (!startedNearBorder) break; // Must be contiguous right from the crop border!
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
        // First 3 lines outside the border are flat UI/backdrop -> not over-cropped
        break;
      }
    }

    if (!startedNearBorder || photoRun < 3) {
      return { ratio: 0, suspicious: false, confidence: 0 };
    }

    // Account for skipped outsetPx (white border + 1px AA halo) without overshooting into UI
    const effectivePx = photoRun + Math.max(1, outsetPx - 1);
    const ratio = Math.min(maxOutsideRatio, effectivePx / Math.max(1, totalLen));
    const hitLimit = photoRun >= maxScan - 1;
    if (ratio < 0.008 || effectivePx < 4) {
      return { ratio: 0, suspicious: false, confidence: 0 };
    }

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
  };

  const maxInY = Math.max(6, Math.min(Math.floor(fh / 2) - insetPx, Math.floor(fh * maxInsideRatio)));
  const maxInX = Math.max(6, Math.min(Math.floor(fw / 2) - insetPx, Math.floor(fw * maxInsideRatio)));

  const topIn = scanInsideEdge(true, maxInY, fh, (d) => fy + insetPx + d);
  const bottomIn = scanInsideEdge(true, maxInY, fh, (d) => fBottom - insetPx - d);
  const leftIn = scanInsideEdge(false, maxInX, fw, (d) => fx + insetPx + d);
  const rightIn = scanInsideEdge(false, maxInX, fw, (d) => fRight - insetPx - d);

  const topOut = scanOutsideEdge(
    true,
    outsidePaddingPx.top,
    fh,
    (d) => fy - outsetPx - d,
    fy + insetPx + 1,
    topIn.ratio > 0,
  );
  const bottomOut = scanOutsideEdge(
    true,
    outsidePaddingPx.bottom,
    fh,
    (d) => fBottom + outsetPx + d,
    fBottom - insetPx - 1,
    bottomIn.ratio > 0,
  );
  const leftOut = scanOutsideEdge(
    false,
    outsidePaddingPx.left,
    fw,
    (d) => fx - outsetPx - d,
    fx + insetPx + 1,
    leftIn.ratio > 0,
  );
  const rightOut = scanOutsideEdge(
    false,
    outsidePaddingPx.right,
    fw,
    (d) => fRight + outsetPx + d,
    fRight - insetPx - 1,
    rightIn.ratio > 0,
  );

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
  const edgeConfidence = {
    top: residualInside.top > 0 ? topIn.confidence : overcroppedOutside.top > 0 ? topOut.confidence : 0,
    bottom: residualInside.bottom > 0 ? bottomIn.confidence : overcroppedOutside.bottom > 0 ? bottomOut.confidence : 0,
    left: residualInside.left > 0 ? leftIn.confidence : overcroppedOutside.left > 0 ? leftOut.confidence : 0,
    right: residualInside.right > 0 ? rightIn.confidence : overcroppedOutside.right > 0 ? rightOut.confidence : 0,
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

  const shiftSuggestion = decomposeEdgeAdjustmentsToShiftAndResize(edgeAdjustments);

  const notes: string[] = [];
  if (shiftSuggestion.hasShift) {
    const dirNotes: string[] = [];
    if (shiftSuggestion.shiftY > 0) dirNotes.push(`geser foto ke atas ~${Math.round(shiftSuggestion.shiftY * 100)}%`);
    if (shiftSuggestion.shiftY < 0) dirNotes.push(`geser foto ke bawah ~${Math.round(-shiftSuggestion.shiftY * 100)}%`);
    if (shiftSuggestion.shiftX > 0) dirNotes.push(`geser foto ke kiri ~${Math.round(shiftSuggestion.shiftX * 100)}%`);
    if (shiftSuggestion.shiftX < 0) dirNotes.push(`geser foto ke kanan ~${Math.round(-shiftSuggestion.shiftX * 100)}%`);
    notes.push(`pergeseran posisi (${dirNotes.join(', ')})`);
  }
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
    edgeConfidence,
    edgeUniformity,
    outsidePaddingPx,
    shiftSuggestion,
    reasoning: needsRefine
      ? `Pemeriksaan dalam & luar bingkai mendeteksi: ${notes.join('; ')}.`
      : suspicious
        ? 'Tepi bingkai cukup seragam atau dekat batas; disarankan konfirmasi visual Vision.'
        : 'Area dalam dan luar keempat tepi bingkai sudah pas tanpa foto terpotong maupun sisa UI.',
  };
}

/**
 * Fuses Gemini Vision dual-zone evaluation with deterministic Local Pixel dual-zone inspection.
 * Prevents Vision from overlooking thin 1-3% black/white UI strips or dimmed cut-off photo slices
 * (especially paired shift errors like "top has thin black UI + bottom cuts off photo").
 */
export function fuseDualZoneEvaluations(
  visionEval: VisionDualZoneEvalInput | null,
  localEval: DualZoneEdgeInspection | null,
  options: { maxTrim?: number; maxExpand?: number; deadzone?: number } = {},
): FusedDualZoneEvaluation {
  const maxTrim = options.maxTrim ?? 0.18;
  const maxExpand = options.maxExpand ?? 0.14;
  const deadzone = options.deadzone ?? 0.006;

  const clampOne = (val: unknown): number => {
    const n = Number(val ?? 0);
    if (!Number.isFinite(n) || Math.abs(n) < deadzone) return 0;
    return Number(Math.max(-maxExpand, Math.min(maxTrim, n)).toFixed(4));
  };
  const clampBoxAdj = (raw: Partial<EdgeAdjustments> | undefined | null): EdgeAdjustments => {
    const out: EdgeAdjustments = {
      left: clampOne(raw?.left),
      top: clampOne(raw?.top),
      right: clampOne(raw?.right),
      bottom: clampOne(raw?.bottom),
    };
    if (1 - out.left - out.right < 0.65) {
      out.left = 0;
      out.right = 0;
    }
    if (1 - out.top - out.bottom < 0.65) {
      out.top = 0;
      out.bottom = 0;
    }
    return out;
  };

  const localAdj = localEval ? clampBoxAdj(localEval.edgeAdjustments) : { left: 0, top: 0, right: 0, bottom: 0 };
  const localConf = localEval?.edgeConfidence ?? { left: 0, top: 0, right: 0, bottom: 0 };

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
      reasoning: localEval?.reasoning || 'Pemeriksaan piksel lokal selesai.',
    };
  }

  const visionHasRawAdj = !visionEval.cropClean && Boolean(visionEval.hasAdjustment);
  const visionAdj = visionHasRawAdj
    ? clampBoxAdj(visionEval.edgeAdjustments)
    : { left: 0, top: 0, right: 0, bottom: 0 };
  const visionConf = Number.isFinite(Number(visionEval.confidence)) ? Number(visionEval.confidence) : 0.85;

  // Detect whether local pixel inspection found a VERY strong opposite-edge shift pair (Do No Harm)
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

  const edges: Array<'left' | 'top' | 'right' | 'bottom'> = ['left', 'top', 'right', 'bottom'];
  const fused: EdgeAdjustments = { left: 0, top: 0, right: 0, bottom: 0 };
  const rescuedEdges: Array<'left' | 'top' | 'right' | 'bottom'> = [];
  let usedVision = false;
  let usedLocal = false;

  for (const edge of edges) {
    const v = visionAdj[edge];
    const l = localAdj[edge];
    const lc = localConf[edge];
    const isPartOfLocalShiftPair =
      ((edge === 'top' || edge === 'bottom') && localVerticalShiftPair) ||
      ((edge === 'left' || edge === 'right') && localHorizontalShiftPair);

    if (v !== 0 && l !== 0) {
      if (v * l > 0) {
        // Agreement between Vision and Local: highest reliability!
        const weightLocal = lc >= 0.86 && Math.abs(l - v) <= 0.035 ? 0.55 : 0.4;
        fused[edge] = clampOne(v * (1 - weightLocal) + l * weightLocal);
        usedVision = true;
        usedLocal = true;
      } else {
        // Direct sign conflict: Do No Harm — only act if one signal is overwhelming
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
      // Only accept Vision-only edge adjustment when substantial (>= 1.8%) & confident (>= 0.82)
      if (Math.abs(v) >= 0.018 && visionConf >= 0.82) {
        fused[edge] = v;
        usedVision = true;
      }
    } else if (v === 0 && l !== 0) {
      // Conservative Do-No-Harm rescue: when Vision explicitly says cropClean=true, NEVER override with a single noisy edge.
      // Only rescue a very-high-confidence paired shift, OR when Vision already flagged an error on the frame!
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

  let source: FusedDualZoneEvaluation['source'] = 'clean';
  if (hasAdjustment) {
    if (rescuedEdges.length > 0 && !usedVision && shiftPlan.hasShift) {
      source = 'fused_local_shift_rescue';
    } else if (usedVision && usedLocal) {
      source = 'fused_vision_plus_local';
    } else if (usedLocal) {
      source = 'fused_vision_plus_local';
    } else {
      source = 'vision';
    }
  }

  const reasoning = !hasAdjustment
    ? visionEval.reasoning || localEval?.reasoning || 'Verifikasi gabungan Vision + piksel lokal: keempat tepi sudah bersih.'
    : rescuedEdges.length > 0
      ? `Fusi Vision + piksel lokal mendeteksi koreksi tepi (${rescuedEdges.join(', ')})${shiftPlan.hasShift ? ' — posisi bingkai perlu digeser' : ''}.`
      : visionEval.reasoning || localEval?.reasoning || 'Ditemukan penyesuaian tepi bingkai.';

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

/**
 * PILLAR 1 — Pre-Drag Clean-Image Boundary Snapping.
 *
 * Refines a candidate cropBox (from Gemini Vision or local CV) directly on the clean,
 * un-dimmed, border-free original screenshot RGBA BEFORE entering Google Photos Edit mode.
 *
 * Capabilities:
 * 1. Snaps residual pure UI strips (black/white/theme bars) INWARD to exact 1px photo edge.
 * 2. Snaps thin cut-off photo slices OUTWARD up to the true UI boundary (within ±maxWindowRatio).
 * 3. Detects overlapping white-outlined IG Story comment pills ("Kirim pesan" / "Send message")
 *    slightly encroaching on the bottom edge of the photo and snaps ymax cleanly above the white stroke.
 * 4. Strict Do-No-Harm guard: dark night-photo borders or bright studio walls that lack a flat
 *    pure-UI profile + sharp step are NEVER falsely trimmed.
 */
export function refineCropBoxOnOriginalRGBA(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  candidateBox: CropBox,
  options: {
    origBgRgb?: [number, number, number] | null;
    localCropBox?: CropBox | null;
    maxWindowRatio?: number;
    checkStoryCommentPill?: boolean;
  } = {},
): PreDragRefinementResult {
  const zeroDeltas: EdgeAdjustments = { left: 0, top: 0, right: 0, bottom: 0 };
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

  // Determine exact UI background color if not supplied (sample margins outside candidateBox)
  let origBg: [number, number, number] | null = options.origBgRgb ?? null;
  if (!origBg) {
    const bgRs: number[] = [];
    const bgGs: number[] = [];
    const bgBs: number[] = [];
    const sampleMarginRow = (ry: number) => {
      if (ry < 0 || ry >= height) return;
      for (let x = 2; x < width - 2; x += Math.max(2, Math.floor(width / 24))) {
        const idx = (ry * width + x) * 4;
        bgRs.push(data[idx]);
        bgGs.push(data[idx + 1]);
        bgBs.push(data[idx + 2]);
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
      bgRs.sort((a, b) => a - b);
      bgGs.sort((a, b) => a - b);
      bgBs.sort((a, b) => a - b);
      const mid = Math.floor(bgRs.length / 2);
      const mr = bgRs[mid], mg = bgGs[mid], mb = bgBs[mid];
      let closeHits = 0;
      for (let i = 0; i < bgRs.length; i++) {
        if (Math.abs(bgRs[i] - mr) + Math.abs(bgGs[i] - mg) + Math.abs(bgBs[i] - mb) <= 24) closeHits++;
      }
      if (closeHits / bgRs.length >= 0.65) {
        origBg = [mr, mg, mb];
      }
    }
  }

  const maxWinRatio = Math.min(0.085, Math.max(0.02, options.maxWindowRatio ?? 0.055));
  const winY = Math.max(6, Math.min(72, Math.round(height * maxWinRatio)));
  const winX = Math.max(6, Math.min(72, Math.round(width * maxWinRatio)));

  // When high-confidence local pixel bounds extend outward past Vision's box (e.g., Vision mistook
  // a bright wooden beam or textured photo header for a UI bar), allow that edge's outward scan
  // window to reach the local boundary + 12px so continuous photo pixels are cleanly recovered up
  // to the true pure-UI wall.
  const localBox = options.localCropBox;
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

  // Sample central 72% of candidate span so rounded corners / status icons don't interfere
  const spanXStart = x0 + Math.floor(boxW * 0.14);
  const spanXEnd = x0 + Math.ceil(boxW * 0.86);
  const spanYStart = y0 + Math.floor(boxH * 0.14);
  const spanYEnd = y0 + Math.ceil(boxH * 0.86);
  const stepX = Math.max(1, Math.floor((spanXEnd - spanXStart) / 64));
  const stepY = Math.max(1, Math.floor((spanYEnd - spanYStart) / 64));

  interface CleanSpanStats {
    rs: number[];
    gs: number[];
    bs: number[];
    meanLuma: number;
    lumaStd: number;
    avgSat: number;
    avgGrad: number;
    uniformity: number;
    origBgRatio: number;
    isPureUi: boolean;
    isDefinitelyPhoto: boolean;
  }

  const analyzeCleanSpan = (isRow: boolean, coord: number): CleanSpanStats => {
    const start = isRow ? spanXStart : spanYStart;
    const end = isRow ? spanXEnd : spanYEnd;
    const step = isRow ? stepX : stepY;

    const rs: number[] = [];
    const gs: number[] = [];
    const bs: number[] = [];
    const lumas: number[] = [];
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
    const mr = sumR / safeN;
    const mg = sumG / safeN;
    const mb = sumB / safeN;
    const meanLuma = 0.299 * mr + 0.587 * mg + 0.114 * mb;
    const avgSat = satSum / safeN;

    let unifHits = 0;
    let bgHits = 0;
    let gradSum = 0;
    let varSum = 0;
    for (let k = 0; k < n; k++) {
      const r = rs[k], g = gs[k], b = bs[k], l = lumas[k];
      if (Math.abs(r - mr) + Math.abs(g - mg) + Math.abs(b - mb) <= 18) unifHits++;
      if (origBg) {
        // Strict tolerance (<= 22 Manhattan) protects dark night-photo edges close to dark UI!
        if (Math.abs(r - origBg[0]) + Math.abs(g - origBg[1]) + Math.abs(b - origBg[2]) <= 22) {
          bgHits++;
        }
      }
      if (k > 0) gradSum += Math.abs(l - lumas[k - 1]);
      const dl = l - meanLuma;
      varSum += dl * dl;
    }

    const uniformity = unifHits / safeN;
    const origBgRatio = bgHits / safeN;
    const avgGrad = gradSum / Math.max(1, n - 1);
    const lumaStd = Math.sqrt(varSum / safeN);

    const isPureUi =
      origBg !== null
        ? origBgRatio >= 0.86 && uniformity >= 0.90 && avgGrad < 3.2 && lumaStd < 5.0
        : (meanLuma < 18 || meanLuma > 242) && avgSat < 8 && uniformity >= 0.94 && avgGrad < 2.5 && lumaStd < 4.0;

    const isDefinitelyPhoto =
      !isPureUi &&
      (origBg === null || origBgRatio < 0.45) &&
      (avgGrad >= 3.2 || lumaStd >= 6.0 || avgSat >= 14);

    return {
      rs,
      gs,
      bs,
      meanLuma,
      lumaStd,
      avgSat,
      avgGrad,
      uniformity,
      origBgRatio,
      isPureUi,
      isDefinitelyPhoto,
    };
  };

  const spanMeanRgbDiff = (a: CleanSpanStats, b: CleanSpanStats): number => {
    const n = Math.min(a.rs.length, b.rs.length);
    if (n === 0) return 999;
    let s = 0;
    for (let k = 0; k < n; k++) {
      s += (Math.abs(a.rs[k] - b.rs[k]) + Math.abs(a.gs[k] - b.gs[k]) + Math.abs(a.bs[k] - b.bs[k])) / 3;
    }
    return s / n;
  };

  /**
   * Refines a single edge:
   * - If the edge starts inside pure UI, walks INWARD until hitting real photo pixels with a clear transition.
   * - Else if the edge is already photo AND pixels immediately outside are continuous photo ending at a pure UI wall
   *   within `maxWinPx`, walks OUTWARD to recover the cut-off slice.
   */
  const snapSingleEdge = (
    isRow: boolean,
    edgeCoord: number,
    inwardSign: 1 | -1,
    maxInWinPx: number,
    maxOutWinPx: number,
    minValidCoord: number,
    maxValidCoord: number,
  ): { coord: number; trimmedPureUi: boolean } => {
    const maxCoord = (isRow ? height : width) - 1;
    const atEdge = analyzeCleanSpan(isRow, edgeCoord);

    // Case A: Candidate edge starts on pure UI -> walk INWARD to exact photo start
    if (atEdge.isPureUi) {
      let uiRun = 1;
      for (let d = 1; d <= maxInWinPx; d++) {
        const c = edgeCoord + inwardSign * d;
        if (c < minValidCoord || c > maxValidCoord) return { coord: edgeCoord, trimmedPureUi: false };
        const info = analyzeCleanSpan(isRow, c);
        if (info.isPureUi) {
          uiRun = d + 1;
        } else {
          // Verify real photo transition (not a single noisy UI hairline inside a UI bar!)
          let photoConfirm = 0;
          for (let k = 0; k < 3; k++) {
            const nc = edgeCoord + inwardSign * (d + k);
            if (nc < minValidCoord || nc > maxValidCoord) break;
            const nInfo = analyzeCleanSpan(isRow, nc);
            if (!nInfo.isPureUi && (nInfo.isDefinitelyPhoto || spanMeanRgbDiff(atEdge, nInfo) >= 12)) {
              photoConfirm++;
            }
          }
          if (photoConfirm >= 2 && uiRun >= 2) {
            return { coord: edgeCoord + inwardSign * d, trimmedPureUi: true };
          }
          return { coord: edgeCoord, trimmedPureUi: false };
        }
      }
      return { coord: edgeCoord, trimmedPureUi: false };
    }

    // Case B: Candidate edge is already photo -> check if a photo slice was cut off just OUTSIDE
    const firstOutCoord = edgeCoord - inwardSign;
    if (firstOutCoord < 0 || firstOutCoord > maxCoord) return { coord: edgeCoord, trimmedPureUi: false };
    const firstOut = analyzeCleanSpan(isRow, firstOutCoord);
    if (firstOut.isPureUi) return { coord: edgeCoord, trimmedPureUi: false };

    const firstContinuous =
      firstOut.isDefinitelyPhoto ||
      (!firstOut.isPureUi &&
        (origBg === null || firstOut.origBgRatio < 0.50) &&
        spanMeanRgbDiff(atEdge, firstOut) <= 22);
    if (!firstContinuous) return { coord: edgeCoord, trimmedPureUi: false };

    let photoOutRun = 1;
    let prevOut = firstOut;
    let hitUiWall = false;
    for (let d = 2; d <= maxOutWinPx; d++) {
      const c = edgeCoord - inwardSign * d;
      if (c < 0 || c > maxCoord) {
        // Reached outer screenshot border while still continuous photo (e.g. full-width photo slightly trimmed!)
        photoOutRun = d;
        hitUiWall = true;
        break;
      }
      const info = analyzeCleanSpan(isRow, c);
      if (info.isPureUi) {
        // Confirm at least 2 pure UI lines (true UI wall, not a 1px dark line inside photo)
        const nextC = edgeCoord - inwardSign * (d + 1);
        if (nextC < 0 || nextC > maxCoord || analyzeCleanSpan(isRow, nextC).isPureUi) {
          hitUiWall = true;
          break;
        }
      }
      const cont =
        info.isDefinitelyPhoto ||
        (!info.isPureUi &&
          (origBg === null || info.origBgRatio < 0.50) &&
          spanMeanRgbDiff(prevOut, info) <= 22);
      if (cont) {
        photoOutRun = d;
        prevOut = info;
      } else {
        break;
      }
    }

    // Only snap outward if we cleanly hit the UI wall (or image edge) within the window
    if (hitUiWall && photoOutRun >= 2) {
      return {
        coord: Math.max(0, Math.min(maxCoord, edgeCoord - inwardSign * photoOutRun)),
        trimmedPureUi: false,
      };
    }
    return { coord: edgeCoord, trimmedPureUi: false };
  };

  const snapLeft = snapSingleEdge(false, x0, 1, winX, outWinLeft, 0, x1 - 24);
  const snapRight = snapSingleEdge(false, x1, -1, winX, outWinRight, snapLeft.coord + 24, width - 1);
  const snapTop = snapSingleEdge(true, y0, 1, winY, outWinTop, 0, y1 - 24);
  const snapBottom = snapSingleEdge(true, y1, -1, winY, outWinBottom, snapTop.coord + 24, height - 1);
  let newX0 = snapLeft.coord;
  let newX1 = snapRight.coord;
  let newY0 = snapTop.coord;
  let newY1 = snapBottom.coord;

  // Special Hard-Case Handler: Instagram Story overlapping white-outlined comment pill ("Kirim pesan")
  // sitting slightly on top of the bottom edge of the photo.
  let commentPillSnapped = false;
  if (options.checkStoryCommentPill !== false && boxH / height >= 0.55) {
    const pillScanDepth = Math.max(6, Math.min(48, Math.round(boxH * 0.085)));
    const pStart = newX0 + Math.floor((newX1 - newX0) * 0.06);
    const pEnd = newX0 + Math.ceil((newX1 - newX0) * 0.78);
    const pSpanLen = Math.max(1, pEnd - pStart);

    const measureWhiteStrokeRatio = (ry: number): { maxContiguousFrac: number; brightFrac: number } => {
      if (ry < 0 || ry >= height) return { maxContiguousFrac: 0, brightFrac: 0 };
      let curRun = 0;
      let maxRun = 0;
      let brightCount = 0;
      let totalCount = 0;
      for (let x = pStart; x < pEnd; x++) {
        const idx = (ry * width + x) * 4;
        const r = data[idx], g = data[idx + 1], b = data[idx + 2];
        const luma = 0.299 * r + 0.587 * g + 0.114 * b;
        const sat = Math.max(r, g, b) - Math.min(r, g, b);
        const isBrightNeutral = luma >= 180 && sat <= 42;
        if (isBrightNeutral) {
          brightCount++;
          curRun++;
          if (curRun > maxRun) maxRun = curRun;
        } else {
          curRun = 0;
        }
        totalCount++;
      }
      return {
        maxContiguousFrac: maxRun / Math.max(1, totalCount),
        brightFrac: brightCount / Math.max(1, totalCount),
      };
    };

    // Search from top of bottom zone downward so we find the TOP border of the white rounded pill first
    const scanTop = Math.max(newY0 + 24, newY1 - pillScanDepth);
    for (let y = scanTop; y <= newY1; y++) {
      const cur = measureWhiteStrokeRatio(y);
      // A crisp white rounded comment pill has a continuous horizontal top border spanning >= 36% of pill zone
      if (cur.maxContiguousFrac >= 0.36 && pSpanLen >= 40) {
        const above2 = measureWhiteStrokeRatio(y - 3);
        const below3 = measureWhiteStrokeRatio(y + 4);
        // Must be a THIN stroke (not a solid bright snow/wall photo region!)
        if (above2.maxContiguousFrac < 0.18 && below3.maxContiguousFrac < 0.22) {
          const snappedY1 = Math.max(newY0 + 24, y - 2);
          if (newY1 - snappedY1 >= 2) {
            newY1 = snappedY1;
            commentPillSnapped = true;
          }
          break;
        }
      }
    }
  }

  // Apply minimum pixel/ratio deadzone so sub-pixel rounding never mutates already-exact boxes.
  // Allow >= 2px when trimming genuine pure-UI black/white slivers inward (e.g. 2-3px status/letterbox bar).
  const minDeltaX = Math.max(2, Math.round(width * 0.004));
  const minDeltaY = Math.max(2, Math.round(height * 0.004));
  if (Math.abs(newX0 - x0) < (snapLeft.trimmedPureUi ? 2 : minDeltaX)) newX0 = x0;
  if (Math.abs(newX1 - x1) < (snapRight.trimmedPureUi ? 2 : minDeltaX)) newX1 = x1;
  if (Math.abs(newY0 - y0) < (snapTop.trimmedPureUi ? 2 : minDeltaY)) newY0 = y0;
  if (!commentPillSnapped && Math.abs(newY1 - y1) < (snapBottom.trimmedPureUi ? 2 : minDeltaY)) newY1 = y1;

  const snappedEdges: Array<'left' | 'top' | 'right' | 'bottom'> = [];
  if (newX0 !== x0) snappedEdges.push('left');
  if (newY0 !== y0) snappedEdges.push('top');
  if (newX1 !== x1) snappedEdges.push('right');
  if (newY1 !== y1) snappedEdges.push('bottom');

  const refinedBox: CropBox = {
    x: Number((newX0 / width).toFixed(4)),
    y: Number((newY0 / height).toFixed(4)),
    width: Number(((newX1 - newX0 + 1) / width).toFixed(4)),
    height: Number(((newY1 - newY0 + 1) / height).toFixed(4)),
  };

  const deltas: EdgeAdjustments = {
    left: Number(((newX0 - x0) / Math.max(1, boxW)).toFixed(4)),
    top: Number(((newY0 - y0) / Math.max(1, boxH)).toFixed(4)),
    right: Number(((x1 - newX1) / Math.max(1, boxW)).toFixed(4)),
    bottom: Number(((y1 - newY1) / Math.max(1, boxH)).toFixed(4)),
  };

  const refined = snappedEdges.length > 0;
  const reasoning = !refined
    ? 'Batas pra-crop sudah menempel akurat pada foto asli (tidak perlu geser).'
    : commentPillSnapped
      ? `Pra-crop menyempurnakan tepi (${snappedEdges.join(', ')}) dan memotong bersih di atas garis kotak komentar Story.`
      : `Pra-crop menyempurnakan tepi (${snappedEdges.join(', ')}) tepat ke batas piksel foto asli.`;

  return {
    refined,
    cropBox: refined ? refinedBox : candidateBox,
    deltas,
    snappedEdges,
    commentPillSnapped,
    reasoning,
  };
}

/**
 * PILLAR 2 — Deterministic Post-Drag Reference Registration (Template Matching via RGB NCC).
 *
 * Mathematically verifies WHERE Google Photos actually landed after Stage 1 handle drags
 * by matching the clean interior of the post-crop frame (`postInteriorData`) directly against
 * the clean pre-edit original screenshot (`origData`).
 *
 * Why this eliminates Stage 2 false corrections:
 * - Immune to Google Photos dark scrim dimming, white crop borders, and L-handles.
 * - If `ncc >= minNcc` (0.86) and `maxEdgeDrift <= alignTolerance` (1.4%), returns `aligned: true`
 *   with ZERO adjustments -> Stage 2 stops immediately without risking a false Vision/local edit!
 * - If Google Photos genuinely drifted (e.g., +3.5% black UI at top & -3.5% photo cut off at bottom),
 *   returns the EXACT measured signed `edgeAdjustments` and `shiftPlan` to correct only the real error.
 */
export function measureActualCropAgainstOriginalRGBA(
  origData: Uint8ClampedArray,
  origW: number,
  origH: number,
  postInteriorData: Uint8ClampedArray,
  postW: number,
  postH: number,
  intendedBox: CropBox,
  options: {
    insetNorm?: { left: number; top: number; right: number; bottom: number };
    alignTolerance?: number;
    minNcc?: number;
    maxSearchMargin?: number;
    allowAspectChange?: boolean;
    viewportHeightPx?: number;
  } = {},
): TemplateRegistrationResult {
  const zeroAdj: EdgeAdjustments = { left: 0, top: 0, right: 0, bottom: 0 };
  const failResult = (reason: string, ncc = 0): TemplateRegistrationResult => ({
    matched: false,
    aligned: false,
    ncc: Number(ncc.toFixed(4)),
    actualBox: intendedBox,
    edgeAdjustments: { ...zeroAdj },
    maxEdgeDrift: 0,
    shiftPlan: decomposeEdgeAdjustmentsToShiftAndResize(zeroAdj),
    reasoning: reason,
  });

  if (
    origW < 40 ||
    origH < 40 ||
    postW < 24 ||
    postH < 24 ||
    origData.length < origW * origH * 4 ||
    postInteriorData.length < postW * postH * 4
  ) {
    return failResult('Resolusi referensi atau hasil crop terlalu kecil untuk registrasi NCC.');
  }

  const inset = options.insetNorm ?? { left: 0, top: 0, right: 0, bottom: 0 };
  const il = Math.max(0, Math.min(0.18, inset.left || 0));
  const it = Math.max(0, Math.min(0.18, inset.top || 0));
  const ir = Math.max(0, Math.min(0.18, inset.right || 0));
  const ib = Math.max(0, Math.min(0.18, inset.bottom || 0));
  const keepW = Math.max(0.5, 1 - il - ir);
  const keepH = Math.max(0.5, 1 - it - ib);

  const allowAspectChange = Boolean(options.allowAspectChange);
  const alignTolerance = options.alignTolerance ?? 0.014;
  const minNcc = options.minNcc ?? 0.86;
  const maxSearchMargin = allowAspectChange
    ? Math.min(0.55, Math.max(0.28, options.maxSearchMargin ?? 0.45))
    : Math.min(0.24, Math.max(0.06, options.maxSearchMargin ?? 0.14));

  // Build normalized 20x20x3 RGB feature vector from the clean post-crop interior
  const G = 20;
  const vecLen = G * G * 3;
  const tplVec = new Float32Array(vecLen);

  // Bilinear sampler helper on an RGBA buffer at normalized coordinates (u, v) in [0, 1]
  const sampleBilinearRGB = (
    buf: Uint8ClampedArray,
    bw: number,
    bh: number,
    u: number,
    v: number,
  ): [number, number, number] => {
    const fx = Math.max(0, Math.min(bw - 1.001, u * (bw - 1)));
    const fy = Math.max(0, Math.min(bh - 1.001, v * (bh - 1)));
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const x1 = Math.min(bw - 1, x0 + 1);
    const y1 = Math.min(bh - 1, y0 + 1);
    const tx = fx - x0;
    const ty = fy - y0;
    const w00 = (1 - tx) * (1 - ty);
    const w10 = tx * (1 - ty);
    const w01 = (1 - tx) * ty;
    const w11 = tx * ty;

    const i00 = (y0 * bw + x0) * 4;
    const i10 = (y0 * bw + x1) * 4;
    const i01 = (y1 * bw + x0) * 4;
    const i11 = (y1 * bw + x1) * 4;

    return [
      buf[i00] * w00 + buf[i10] * w10 + buf[i01] * w01 + buf[i11] * w11,
      buf[i00 + 1] * w00 + buf[i10 + 1] * w10 + buf[i01 + 1] * w01 + buf[i11 + 1] * w11,
      buf[i00 + 2] * w00 + buf[i10 + 2] * w10 + buf[i01 + 2] * w01 + buf[i11 + 2] * w11,
    ];
  };

  let tplMean = 0;
  let ptr = 0;
  for (let gy = 0; gy < G; gy++) {
    const v = (gy + 0.5) / G;
    for (let gx = 0; gx < G; gx++) {
      const u = (gx + 0.5) / G;
      const [r, g, b] = sampleBilinearRGB(postInteriorData, postW, postH, u, v);
      tplVec[ptr++] = r;
      tplVec[ptr++] = g;
      tplVec[ptr++] = b;
      tplMean += r + g + b;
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
  for (let i = 0; i < vecLen; i++) {
    tplVec[i] /= tplNorm;
  }

  // Evaluate RGB Pearson NCC of candidate sub-rectangle [x1, y1, x2, y2] in orig normalized coords
  const candVec = new Float32Array(vecLen);
  const evalNcc = (x1: number, y1: number, x2: number, y2: number): number => {
    const sw = x2 - x1;
    const sh = y2 - y1;
    if (x1 < -0.01 || y1 < -0.01 || x2 > 1.01 || y2 > 1.01 || sw < 0.08 || sh < 0.08) {
      return -1;
    }
    let cMean = 0;
    let p = 0;
    for (let gy = 0; gy < G; gy++) {
      const v = y1 + ((gy + 0.5) / G) * sh;
      for (let gx = 0; gx < G; gx++) {
        const u = x1 + ((gx + 0.5) / G) * sw;
        const [r, g, b] = sampleBilinearRGB(origData, origW, origH, u, v);
        candVec[p++] = r;
        candVec[p++] = g;
        candVec[p++] = b;
        cMean += r + g + b;
      }
    }
    cMean /= vecLen;
    let dot = 0;
    let cSqSum = 0;
    for (let i = 0; i < vecLen; i++) {
      const d = candVec[i] - cMean;
      dot += d * tplVec[i];
      cSqSum += d * d;
    }
    if (cSqSum < 1e-3) return -1;
    return dot / Math.sqrt(cSqSum);
  };

  // Expected sub-rectangle on orig if Stage 1 landed with 0.00% drift
  const expX1 = intendedBox.x + il * intendedBox.width;
  const expY1 = intendedBox.y + it * intendedBox.height;
  const expW = intendedBox.width * keepW;
  const expH = intendedBox.height * keepH;
  const expX2 = expX1 + expW;
  const expY2 = expY1 + expH;

  const intendedNcc = evalNcc(expX1, expY1, expX2, expY2);
  let bestX1 = expX1;
  let bestY1 = expY1;
  let bestX2 = expX2;
  let bestY2 = expY2;
  let bestNcc = intendedNcc;

  // Exact normalized aspect ratio implied by the live captured interior (postW / postH) vs original image (origW / origH)
  const targetInteriorRatio = (postW / Math.max(1, postH)) / Math.max(0.05, origW / Math.max(1, origH));
  const intendedInteriorRatio = expW / Math.max(0.05, expH);
  const aspectDiverged = Math.abs(targetInteriorRatio / Math.max(0.05, intendedInteriorRatio) - 1) > 0.04;

  // Stage A1: Aspect-aware global/wide search when user resized aspect ratio (or allowAspectChange is enabled)
  if (allowAspectChange || aspectDiverged) {
    const GC = 10;
    const coarseLen = GC * GC * 3;
    const tplCoarse = new Float32Array(coarseLen);
    let cm = 0;
    let cp = 0;
    for (let gy = 0; gy < GC; gy++) {
      const v = (gy + 0.5) / GC;
      for (let gx = 0; gx < GC; gx++) {
        const u = (gx + 0.5) / GC;
        const [r, g, b] = sampleBilinearRGB(postInteriorData, postW, postH, u, v);
        tplCoarse[cp++] = r;
        tplCoarse[cp++] = g;
        tplCoarse[cp++] = b;
        cm += r + g + b;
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
      const evalCoarseNcc = (x1: number, y1: number, x2: number, y2: number): number => {
        const sw = x2 - x1;
        const sh = y2 - y1;
        if (x1 < -0.01 || y1 < -0.01 || x2 > 1.01 || y2 > 1.01 || sw < 0.08 || sh < 0.08) return -1;
        let m = 0;
        let q = 0;
        for (let gy = 0; gy < GC; gy++) {
          const v = y1 + ((gy + 0.5) / GC) * sh;
          for (let gx = 0; gx < GC; gx++) {
            const u = x1 + ((gx + 0.5) / GC) * sw;
            const [r, g, b] = sampleBilinearRGB(origData, origW, origH, u, v);
            candCoarse[q++] = r;
            candCoarse[q++] = g;
            candCoarse[q++] = b;
            m += r + g + b;
          }
        }
        m /= coarseLen;
        let dot = 0;
        let sq = 0;
        for (let i = 0; i < coarseLen; i++) {
          const d = candCoarse[i] - m;
          dot += d * tplCoarse[i];
          sq += d * d;
        }
        return sq < 1e-3 ? -1 : dot / Math.sqrt(sq);
      };

      // Generate candidate (sw, sh) pairs honoring the exact captured postW/postH aspect ratio
      const rawCandSw: number[] = [
        expW,
        keepW,
        Math.min(keepW, expH * targetInteriorRatio),
        keepW * 0.94,
        keepW * 0.86,
        keepW * 0.78,
        keepW * 0.68,
        keepW * 0.56,
      ];
      const aspectSizes: Array<[number, number]> = [];
      for (const wCand of rawCandSw) {
        let sw = Math.min(keepW, Math.max(0.12, wCand));
        let sh = sw / Math.max(0.05, targetInteriorRatio);
        if (sh > keepH) {
          sh = keepH;
          sw = sh * targetInteriorRatio;
        }
        if (sw < 0.12 || sh < 0.12 || sw > 1.005 || sh > 1.005) continue;
        if (!aspectSizes.some(([pw, ph]) => Math.abs(pw - sw) < 0.025 && Math.abs(ph - sh) < 0.025)) {
          aspectSizes.push([sw, sh]);
        }
      }

      const topCoarse: Array<{ score: number; x1: number; y1: number; x2: number; y2: number }> = [];
      const pushTop = (score: number, x1: number, y1: number, x2: number, y2: number) => {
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
      for (const [sw, sh] of aspectSizes) {
        const minX = allowAspectChange ? 0 : Math.max(0, expX1 - maxSearchMargin);
        const maxX = allowAspectChange ? Math.max(0, 1 - sw) : Math.min(Math.max(0, 1 - sw), expX1 + maxSearchMargin);
        const minY = allowAspectChange ? 0 : Math.max(0, expY1 - maxSearchMargin);
        const maxY = allowAspectChange ? Math.max(0, 1 - sh) : Math.min(Math.max(0, 1 - sh), expY1 + maxSearchMargin);

        const yStops: number[] = [];
        for (let y = minY; y <= maxY + 1e-6; y += scanStep) yStops.push(Math.min(maxY, y));
        if (yStops.length === 0 || Math.abs(yStops[yStops.length - 1] - maxY) > 0.004) yStops.push(maxY);
        const xStops: number[] = [];
        for (let x = minX; x <= maxX + 1e-6; x += scanStep) xStops.push(Math.min(maxX, x));
        if (xStops.length === 0 || Math.abs(xStops[xStops.length - 1] - maxX) > 0.004) xStops.push(maxX);
        // Always include exact left-inset anchor (il * actualW) for full-width crops
        const anchorX = il * (sw / keepW);
        if (anchorX >= minX && anchorX <= maxX && !xStops.some((v) => Math.abs(v - anchorX) < 0.005)) {
          xStops.push(anchorX);
        }

        for (const y1 of yStops) {
          const y2 = y1 + sh;
          for (const x1 of xStops) {
            const x2 = x1 + sw;
            const sc = evalCoarseNcc(x1, y1, x2, y2);
            pushTop(sc, x1, y1, x2, y2);
          }
        }
      }

      for (const cand of topCoarse) {
        const fullScore = evalNcc(cand.x1, cand.y1, cand.x2, cand.y2);
        if (fullScore > bestNcc) {
          bestNcc = fullScore;
          bestX1 = cand.x1;
          bestY1 = cand.y1;
          bestX2 = cand.x2;
          bestY2 = cand.y2;
        }
      }
    }
  }

  // Stage A2: Coarse translation + uniform scale search around intended position
  const scaleFactors = [1.0, 0.94, 1.06];
  for (const sc of scaleFactors) {
    const sw = expW * sc;
    const sh = expH * sc;
    const step = sc === 1.0 ? 0.018 : 0.032;
    const cx0 = expX1 + (expW - sw) * 0.5;
    const cy0 = expY1 + (expH - sh) * 0.5;
    const localMargin = Math.min(0.24, maxSearchMargin);
    for (let dy = -localMargin; dy <= localMargin + 1e-6; dy += step) {
      const y1 = cy0 + dy;
      const y2 = y1 + sh;
      if (y1 < -0.005 || y2 > 1.005) continue;
      for (let dx = -localMargin; dx <= localMargin + 1e-6; dx += step) {
        const x1 = cx0 + dx;
        const x2 = x1 + sw;
        if (x1 < -0.005 || x2 > 1.005) continue;
        const score = evalNcc(x1, y1, x2, y2);
        if (score > bestNcc) {
          bestNcc = score;
          bestX1 = x1;
          bestY1 = y1;
          bestX2 = x2;
          bestY2 = y2;
        }
      }
    }
  }

  // Stage B: Fine multi-scale coordinate descent on translation, uniform scale, and all 4 independent edges
  const fineSteps = allowAspectChange ? [0.02, 0.01, 0.004, 0.0015] : [0.014, 0.006, 0.0025, 0.001];
  for (const s of fineSteps) {
    let improved = true;
    let iter = 0;
    while (improved && iter < 8) {
      improved = false;
      iter++;
      const curW = bestX2 - bestX1;
      const curH = bestY2 - bestY1;
      const scaleDx = s * 0.5;
      const scaleDy = scaleDx * (curH / Math.max(0.05, curW));
      const candidates: Array<[number, number, number, number]> = [
        // Pure shifts (handles paired top/bottom or left/right offsets cleanly!)
        [bestX1, bestY1 - s, bestX2, bestY2 - s],
        [bestX1, bestY1 + s, bestX2, bestY2 + s],
        [bestX1 - s, bestY1, bestX2 - s, bestY2],
        [bestX1 + s, bestY1, bestX2 + s, bestY2],
        // Aspect-locked zoom in/out
        [bestX1 - scaleDx, bestY1 - scaleDy, bestX2 + scaleDx, bestY2 + scaleDy],
        [bestX1 + scaleDx, bestY1 + scaleDy, bestX2 - scaleDx, bestY2 - scaleDy],
        // Independent 4-edge refinements
        [bestX1 - s, bestY1, bestX2, bestY2],
        [bestX1 + s, bestY1, bestX2, bestY2],
        [bestX1, bestY1 - s, bestX2, bestY2],
        [bestX1, bestY1 + s, bestX2, bestY2],
        [bestX1, bestY1, bestX2 - s, bestY2],
        [bestX1, bestY1, bestX2 + s, bestY2],
        [bestX1, bestY1, bestX2, bestY2 - s],
        [bestX1, bestY1, bestX2, bestY2 + s],
      ];
      for (const [cx1, cy1, cx2, cy2] of candidates) {
        const score = evalNcc(cx1, cy1, cx2, cy2);
        if (score > bestNcc + 1e-5) {
          bestNcc = score;
          bestX1 = cx1;
          bestY1 = cy1;
          bestX2 = cx2;
          bestY2 = cy2;
          improved = true;
        }
      }
    }
  }

  // Do-No-Harm tie-breaker (for automated Stage 2 verification only, never when measuring manual user feedback)
  if (!allowAspectChange && intendedNcc >= minNcc && bestNcc - intendedNcc < 0.006) {
    bestX1 = expX1;
    bestY1 = expY1;
    bestX2 = expX2;
    bestY2 = expY2;
    bestNcc = intendedNcc;
  }

  if (bestNcc < minNcc) {
    return failResult(
      `Korelasi NCC terhadap foto asli rendah (${bestNcc.toFixed(3)} < ${minNcc}); gunakan verifikasi cadangan.`,
      bestNcc,
    );
  }

  // Recover full actualBox (undoing the interior inset)
  const actualW = Math.max(0.08, Math.min(1, (bestX2 - bestX1) / keepW));
  const actualH = Math.max(0.08, Math.min(1, (bestY2 - bestY1) / keepH));
  const actualX = Math.max(0, Math.min(1 - actualW, bestX1 - il * actualW));
  const actualY = Math.max(0, Math.min(1 - actualH, bestY1 - it * actualH));
  const actualBox: CropBox = {
    x: Number(actualX.toFixed(4)),
    y: Number(actualY.toFixed(4)),
    width: Number(actualW.toFixed(4)),
    height: Number(actualH.toFixed(4)),
  };

  // Compute exact signed adjustments relative to actualBox (>0 trim inward, <0 expand outward)
  const rawLeft = (intendedBox.x - actualBox.x) / actualBox.width;
  const rawTop = (intendedBox.y - actualBox.y) / actualBox.height;
  const rawRight = (actualBox.x + actualBox.width - (intendedBox.x + intendedBox.width)) / actualBox.width;
  const rawBottom = (actualBox.y + actualBox.height - (intendedBox.y + intendedBox.height)) / actualBox.height;

  const maxEdgeDrift = Number(
    Math.max(Math.abs(rawLeft), Math.abs(rawTop), Math.abs(rawRight), Math.abs(rawBottom)).toFixed(4),
  );

  // High-confidence pure-shift detection: when NCC >= 0.95 and opposing edges show a clean
  // uniform translation (e.g. +0.55% top & -0.55% bottom on IG Stories), even 3-4px is visually
  // noticeable as a black UI sliver on one side and photo cut on the opposite side.
  // On large desktop viewports (726px+), scale pureShiftTol by real rendered pixel height (~2.4px)
  // whenever NCC >= 0.97 so 3-4px shifts never slip under a fixed percentage threshold.
  const vpHeight = typeof options.viewportHeightPx === 'number' && options.viewportHeightPx > 120
    ? options.viewportHeightPx
    : 0;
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
  const clampDrift = (v: number): number => {
    if (!Number.isFinite(v) || Math.abs(v) < minKeepDrift) return 0;
    return Number(Math.max(-0.18, Math.min(0.20, v)).toFixed(4));
  };

  const edgeAdjustments: EdgeAdjustments = aligned
    ? { ...zeroAdj }
    : {
        left: clampDrift(rawLeft),
        top: clampDrift(rawTop),
        right: clampDrift(rawRight),
        bottom: clampDrift(rawBottom),
      };

  const shiftPlan = decomposeEdgeAdjustmentsToShiftAndResize(edgeAdjustments, minKeepDrift);

  const reasoning = aligned
    ? `Registrasi NCC cocok kuat (${(bestNcc * 100).toFixed(1)}%), deviasi tepi maksimal ${(maxEdgeDrift * 100).toFixed(1)}% <= ${(alignTolerance * 100).toFixed(1)}% — crop Tahap 1 sudah akurat, langsung selesai tanpa ubahan.`
    : `Registrasi NCC cocok (${(bestNcc * 100).toFixed(1)}%), terukur deviasi nyata ${(maxEdgeDrift * 100).toFixed(1)}% (L:${(edgeAdjustments.left * 100).toFixed(1)}%, T:${(edgeAdjustments.top * 100).toFixed(1)}%, R:${(edgeAdjustments.right * 100).toFixed(1)}%, B:${(edgeAdjustments.bottom * 100).toFixed(1)}%)${shiftPlan.hasShift ? ' — perlu geser posisi' : ''}.`;

  return {
    matched: true,
    aligned,
    ncc: Number(bestNcc.toFixed(4)),
    actualBox,
    edgeAdjustments,
    maxEdgeDrift,
    shiftPlan,
    reasoning,
  };
}

/**
 * Computes Pass-1 Google Photos vertical handle-vs-frame offset compensation (in CSS px).
 * In Google Photos' crop editor, the 40x40 corner handle centers (`geom.top`) sit ~4px below
 * the visual crop frame box (`YGQqMe` `frameRect.y`), causing Pass-1 absolute handle drags to
 * systematically land ~3-4px too high. Compensating by 75% of that measured offset (clamped to
 * 0..4px) centers Pass-1 landings within ~1px across both small and large desktop viewports.
 */
export function computeVerticalFrameOffsetCompensation(
  geomTop: number,
  frameRectTop: number | null | undefined,
): number {
  if (!Number.isFinite(geomTop) || typeof frameRectTop !== 'number' || !Number.isFinite(frameRectTop)) {
    return 0;
  }
  const offset = geomTop - frameRectTop;
  if (offset < 1 || offset > 10) return 0;
  return Math.max(0, Math.min(4, Math.round(offset * 0.75)));
}




