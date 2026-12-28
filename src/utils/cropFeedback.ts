import type { CropBox, DetectionEngine, Platform, WorkflowMode } from '../types';

export type CropFeedbackTag =
  | 'ui_leaked_top'
  | 'ui_leaked_bottom'
  | 'ui_leaked_sides'
  | 'photo_cut_top'
  | 'photo_cut_bottom'
  | 'photo_cut_sides'
  | 'vertical_shift'
  | 'comment_overlay'
  | 'other';

export interface CropFeedbackTagOption {
  id: CropFeedbackTag;
  label: string;
}

export const CROP_FEEDBACK_TAGS: CropFeedbackTagOption[] = [
  { id: 'ui_leaked_top', label: 'UI atas masuk' },
  { id: 'ui_leaked_bottom', label: 'UI bawah masuk' },
  { id: 'ui_leaked_sides', label: 'UI samping masuk' },
  { id: 'photo_cut_top', label: 'Foto atas terpotong' },
  { id: 'photo_cut_bottom', label: 'Foto bawah terpotong' },
  { id: 'vertical_shift', label: 'Posisi tergeser' },
  { id: 'comment_overlay', label: 'Kotak komentar masuk' },
];

export interface CropStageTrace {
  rawLocalBox?: CropBox | null;
  rawGeminiBox?: CropBox | null;
  rawDetectionBox?: CropBox | null;
  afterRatioSnapBox?: CropBox | null;
  afterPreSnapBox?: CropBox | null;
  finalTargetBox?: CropBox | null;
  pass1ActualBox?: CropBox | null;
  pass2ActualBox?: CropBox | null;
}

export interface EdgeStripPixelStats {
  edge: 'left' | 'top' | 'right' | 'bottom';
  action: 'user_removed_ui' | 'user_restored_photo';
  deltaPct: number;
  stripRectNorm: CropBox;
  meanRgb: [number, number, number];
  meanLuma: number;
  lumaStd: number;
  meanSaturation: number;
  meanGradient: number;
  brightWhiteRatio: number;
  sampleCount: number;
}

export interface CropFeedbackStageBlame {
  culprit:
    | 'minimal_change'
    | 'initial_detection'
    | 'ratio_snap'
    | 'pre_drag_snap'
    | 'drag_calibration'
    | 'pass2_verification'
    | 'unknown';
  reason: string;
  stageErrorsPct: Record<string, number>;
}

export interface CropFeedbackDeltas {
  /** Positive = user moved top edge DOWN (trimmed residual top UI). Negative = moved UP (restored photo). */
  top: number;
  /** Positive = user moved bottom edge UP (trimmed residual bottom UI). Negative = moved DOWN (restored photo). */
  bottom: number;
  /** Positive = user moved left edge RIGHT (trimmed residual left UI). Negative = moved LEFT (restored photo). */
  left: number;
  /** Positive = user moved right edge LEFT (trimmed residual right UI). Negative = moved RIGHT (restored photo). */
  right: number;
  topPct: number;
  bottomPct: number;
  leftPct: number;
  rightPct: number;
  centerShiftXPct: number;
  centerShiftYPct: number;
  widthDeltaPct: number;
  heightDeltaPct: number;
  maxEdgeDeltaPct: number;
  topPx?: number;
  bottomPx?: number;
  leftPx?: number;
  rightPx?: number;
}

export interface CropFeedbackReport {
  extensionBox: CropBox;
  userBox: CropBox;
  deltas: CropFeedbackDeltas;
  iou: number;
  patterns: string[];
  stageBlame: CropFeedbackStageBlame;
  stageTrace?: CropStageTrace;
  changedStripStats: EdgeStripPixelStats[];
  userTags: CropFeedbackTag[];
  userNote: string;
  userNccScore?: number | null;
  context: {
    fileName?: string;
    sourceApp?: string;
    platform?: Platform | string;
    engine?: DetectionEngine | string;
    mode?: WorkflowMode | string;
    confidence?: number;
    theme?: 'dark' | 'light' | string;
    origBgRgb?: [number, number, number];
    imageWidth?: number;
    imageHeight?: number;
  };
  summary: string;
}

export interface ComputeCropFeedbackParams {
  extensionBox: CropBox;
  userBox: CropBox;
  stageTrace?: CropStageTrace;
  origRgba?: Uint8ClampedArray | Uint8Array | null;
  origWidth?: number;
  origHeight?: number;
  userTags?: CropFeedbackTag[];
  userNote?: string;
  userNccScore?: number | null;
  context?: CropFeedbackReport['context'];
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
}

function round4(v: number): number {
  return Number(v.toFixed(4));
}

function round1(v: number): number {
  return Number(v.toFixed(1));
}

export function normalizeCropBox(box: CropBox): CropBox {
  const x = clamp01(box.x);
  const y = clamp01(box.y);
  const right = Math.max(x + 0.01, clamp01(box.x + box.width));
  const bottom = Math.max(y + 0.01, clamp01(box.y + box.height));
  return {
    x: round4(x),
    y: round4(y),
    width: round4(Math.min(1 - x, right - x)),
    height: round4(Math.min(1 - y, bottom - y)),
  };
}

export function computeBoxIoU(a: CropBox, b: CropBox): number {
  const aL = a.x;
  const aT = a.y;
  const aR = a.x + a.width;
  const aB = a.y + a.height;
  const bL = b.x;
  const bT = b.y;
  const bR = b.x + b.width;
  const bB = b.y + b.height;

  const interW = Math.max(0, Math.min(aR, bR) - Math.max(aL, bL));
  const interH = Math.max(0, Math.min(aB, bB) - Math.max(aT, bT));
  const interArea = interW * interH;
  const unionArea = Math.max(0, a.width * a.height) + Math.max(0, b.width * b.height) - interArea;
  if (unionArea <= 1e-6) return 0;
  return Number((interArea / unionArea).toFixed(4));
}

export function maxEdgeErrorPct(a: CropBox, b: CropBox): number {
  const dL = Math.abs(a.x - b.x);
  const dT = Math.abs(a.y - b.y);
  const dR = Math.abs(a.x + a.width - (b.x + b.width));
  const dB = Math.abs(a.y + a.height - (b.y + b.height));
  return round1(Math.max(dL, dT, dR, dB) * 100);
}

function sampleStripPixelStats(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  strip: CropBox,
  edge: EdgeStripPixelStats['edge'],
  action: EdgeStripPixelStats['action'],
  deltaPct: number,
): EdgeStripPixelStats | null {
  const x0 = Math.max(0, Math.min(width - 1, Math.floor(strip.x * width)));
  const y0 = Math.max(0, Math.min(height - 1, Math.floor(strip.y * height)));
  const x1 = Math.max(x0 + 1, Math.min(width, Math.ceil((strip.x + strip.width) * width)));
  const y1 = Math.max(y0 + 1, Math.min(height, Math.ceil((strip.y + strip.height) * height)));
  const sw = x1 - x0;
  const sh = y1 - y0;
  if (sw < 1 || sh < 1) return null;

  const stepX = Math.max(1, Math.floor(sw / 48));
  const stepY = Math.max(1, Math.floor(sh / 24));
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let sumLuma = 0;
  let sumLumaSq = 0;
  let sumSat = 0;
  let sumGrad = 0;
  let brightWhiteCount = 0;
  let count = 0;

  for (let y = y0; y < y1; y += stepY) {
    for (let x = x0; x < x1; x += stepX) {
      const idx = (y * width + x) * 4;
      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);

      let grad = 0;
      if (x + 1 < x1) {
        const idxR = (y * width + (x + 1)) * 4;
        const lR = 0.299 * rgba[idxR] + 0.587 * rgba[idxR + 1] + 0.114 * rgba[idxR + 2];
        grad += Math.abs(luma - lR);
      }
      if (y + 1 < y1) {
        const idxD = ((y + 1) * width + x) * 4;
        const lD = 0.299 * rgba[idxD] + 0.587 * rgba[idxD + 1] + 0.114 * rgba[idxD + 2];
        grad += Math.abs(luma - lD);
      }

      sumR += r;
      sumG += g;
      sumB += b;
      sumLuma += luma;
      sumLumaSq += luma * luma;
      sumSat += sat;
      sumGrad += grad * 0.5;
      if (luma >= 205 && sat <= 24) brightWhiteCount++;
      count++;
    }
  }

  if (count === 0) return null;
  const meanLuma = sumLuma / count;
  const variance = Math.max(0, sumLumaSq / count - meanLuma * meanLuma);

  return {
    edge,
    action,
    deltaPct: round1(deltaPct),
    stripRectNorm: {
      x: round4(strip.x),
      y: round4(strip.y),
      width: round4(strip.width),
      height: round4(strip.height),
    },
    meanRgb: [Math.round(sumR / count), Math.round(sumG / count), Math.round(sumB / count)],
    meanLuma: round1(meanLuma),
    lumaStd: round1(Math.sqrt(variance)),
    meanSaturation: round1(sumSat / count),
    meanGradient: round1(sumGrad / count),
    brightWhiteRatio: round4(brightWhiteCount / count),
    sampleCount: count,
  };
}

function diagnoseStageBlame(
  userBox: CropBox,
  extensionBox: CropBox,
  maxDeltaPct: number,
  trace?: CropStageTrace,
): CropFeedbackStageBlame {
  const stageErrorsPct: Record<string, number> = {
    extensionFinal: maxEdgeErrorPct(extensionBox, userBox),
  };

  if (maxDeltaPct < 0.8) {
    return {
      culprit: 'minimal_change',
      reason: 'Perubahan user sangat kecil (< 0.8%); posisi crop ekstensi sudah hampir identik.',
      stageErrorsPct,
    };
  }

  if (!trace) {
    return {
      culprit: 'unknown',
      reason: 'Jejak tahap antara tidak tersedia; selisih diukur langsung terhadap crop akhir ekstensi.',
      stageErrorsPct,
    };
  }

  const rawBox = trace.rawDetectionBox || trace.rawGeminiBox || trace.rawLocalBox || null;
  const ordered: Array<{ key: string; label: string; box: CropBox | null | undefined; blameKey: CropFeedbackStageBlame['culprit'] }> = [
    { key: 'rawDetection', label: 'deteksi awal', box: rawBox, blameKey: 'initial_detection' },
    { key: 'afterRatioSnap', label: 'snap rasio standar', box: trace.afterRatioSnapBox, blameKey: 'ratio_snap' },
    { key: 'afterPreSnap', label: 'pre-drag snap gambar asli', box: trace.afterPreSnapBox, blameKey: 'pre_drag_snap' },
    { key: 'pass1Actual', label: 'drag Pass 1 Google Photos', box: trace.pass1ActualBox, blameKey: 'drag_calibration' },
    { key: 'pass2Actual', label: 'verifikasi/koreksi Pass 2', box: trace.pass2ActualBox, blameKey: 'pass2_verification' },
  ];

  let prevErr: number | null = null;
  let prevLabel = '';
  let worstJump = 0;
  let worstBlame: CropFeedbackStageBlame['culprit'] | null = null;
  let worstReason = '';

  for (const stage of ordered) {
    if (!stage.box) continue;
    const err = maxEdgeErrorPct(normalizeCropBox(stage.box), userBox);
    stageErrorsPct[stage.key] = err;
    if (prevErr !== null) {
      const jump = err - prevErr;
      if (jump >= 1.2 && jump > worstJump) {
        worstJump = jump;
        worstBlame = stage.blameKey;
        worstReason = `Tahap "${stage.label}" memperbesar selisih dari ${prevErr}% menjadi ${err}% (dibanding ${prevLabel}).`;
      }
    }
    prevErr = err;
    prevLabel = stage.label;
  }

  if (worstBlame) {
    return {
      culprit: worstBlame,
      reason: worstReason,
      stageErrorsPct,
    };
  }

  if (trace.finalTargetBox && trace.pass1ActualBox) {
    const targetErr = maxEdgeErrorPct(normalizeCropBox(trace.finalTargetBox), userBox);
    const p1Err = maxEdgeErrorPct(normalizeCropBox(trace.pass1ActualBox), userBox);
    stageErrorsPct.finalTarget = targetErr;
    if (p1Err - targetErr >= 1.2) {
      return {
        culprit: 'drag_calibration',
        reason: `Target koordinat sudah cukup dekat (${targetErr}%), tetapi hasil drag Pass 1 meleset menjadi ${p1Err}%.`,
        stageErrorsPct,
      };
    }
  }

  if (rawBox) {
    const rawErr = stageErrorsPct.rawDetection ?? maxEdgeErrorPct(normalizeCropBox(rawBox), userBox);
    return {
      culprit: 'initial_detection',
      reason: `Selisih sudah muncul sejak deteksi awal (${rawErr}% dibanding koreksi user).`,
      stageErrorsPct,
    };
  }

  return {
    culprit: 'unknown',
    reason: `Selisih maksimum ${maxDeltaPct}% terhadap crop akhir ekstensi.`,
    stageErrorsPct,
  };
}

export function computeCropFeedbackAnalysis(params: ComputeCropFeedbackParams): CropFeedbackReport {
  const ext = normalizeCropBox(params.extensionBox);
  const usr = normalizeCropBox(params.userBox);

  const extRight = ext.x + ext.width;
  const extBottom = ext.y + ext.height;
  const usrRight = usr.x + usr.width;
  const usrBottom = usr.y + usr.height;

  // Positive = user moved edge INWARD (trimmed residual UI); Negative = user moved edge OUTWARD (restored cut photo)
  const left = round4(usr.x - ext.x);
  const top = round4(usr.y - ext.y);
  const right = round4(extRight - usrRight);
  const bottom = round4(extBottom - usrBottom);

  const leftPct = round1(left * 100);
  const topPct = round1(top * 100);
  const rightPct = round1(right * 100);
  const bottomPct = round1(bottom * 100);

  const extCx = ext.x + ext.width / 2;
  const extCy = ext.y + ext.height / 2;
  const usrCx = usr.x + usr.width / 2;
  const usrCy = usr.y + usr.height / 2;
  const centerShiftXPct = round1((usrCx - extCx) * 100);
  const centerShiftYPct = round1((usrCy - extCy) * 100);

  const widthDeltaPct = round1((usr.width - ext.width) * 100);
  const heightDeltaPct = round1((usr.height - ext.height) * 100);
  const maxEdgeDeltaPct = round1(Math.max(Math.abs(left), Math.abs(top), Math.abs(right), Math.abs(bottom)) * 100);

  const origW = params.origWidth || params.context?.imageWidth || 0;
  const origH = params.origHeight || params.context?.imageHeight || 0;

  const deltas: CropFeedbackDeltas = {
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
    ...(origW > 0
      ? {
          leftPx: Math.round(left * origW),
          rightPx: Math.round(right * origW),
        }
      : {}),
    ...(origH > 0
      ? {
          topPx: Math.round(top * origH),
          bottomPx: Math.round(bottom * origH),
        }
      : {}),
  };

  const iou = computeBoxIoU(ext, usr);
  const patterns: string[] = [];
  const thresh = 0.8; // 0.8% edge delta threshold

  if (maxEdgeDeltaPct < thresh) {
    patterns.push('minimal_change');
  } else {
    // Vertical shift: top moved down (>0, trimmed UI) AND bottom moved down (<0, restored photo), or vice versa
    if (topPct >= thresh && bottomPct <= -thresh) {
      patterns.push('vertical_shift_down');
    } else if (topPct <= -thresh && bottomPct >= thresh) {
      patterns.push('vertical_shift_up');
    }

    if (leftPct >= thresh && rightPct <= -thresh) {
      patterns.push('horizontal_shift_right');
    } else if (leftPct <= -thresh && rightPct >= thresh) {
      patterns.push('horizontal_shift_left');
    }

    if (topPct >= thresh) patterns.push('ui_leaked_top');
    if (topPct <= -thresh) patterns.push('photo_cut_top');
    if (bottomPct >= thresh) patterns.push('ui_leaked_bottom');
    if (bottomPct <= -thresh) patterns.push('photo_cut_bottom');
    if (leftPct >= thresh) patterns.push('ui_leaked_left');
    if (leftPct <= -thresh) patterns.push('photo_cut_left');
    if (rightPct >= thresh) patterns.push('ui_leaked_right');
    if (rightPct <= -thresh) patterns.push('photo_cut_right');
  }

  const stageBlame = diagnoseStageBlame(usr, ext, maxEdgeDeltaPct, params.stageTrace);

  // Sample pixel statistics on every changed strip >= 0.6%
  const changedStripStats: EdgeStripPixelStats[] = [];
  if (params.origRgba && origW >= 32 && origH >= 32 && params.origRgba.length >= origW * origH * 4) {
    const minStrip = 0.006;
    const xSpanStart = Math.min(ext.x, usr.x);
    const xSpanEnd = Math.max(extRight, usrRight);
    const ySpanStart = Math.min(ext.y, usr.y);
    const ySpanEnd = Math.max(extBottom, usrBottom);

    if (Math.abs(top) >= minStrip) {
      const strip: CropBox = {
        x: xSpanStart,
        y: Math.min(ext.y, usr.y),
        width: Math.max(0.02, xSpanEnd - xSpanStart),
        height: Math.abs(top),
      };
      const stat = sampleStripPixelStats(
        params.origRgba,
        origW,
        origH,
        strip,
        'top',
        top > 0 ? 'user_removed_ui' : 'user_restored_photo',
        topPct,
      );
      if (stat) changedStripStats.push(stat);
    }

    if (Math.abs(bottom) >= minStrip) {
      const strip: CropBox = {
        x: xSpanStart,
        y: Math.min(extBottom, usrBottom),
        width: Math.max(0.02, xSpanEnd - xSpanStart),
        height: Math.abs(bottom),
      };
      const stat = sampleStripPixelStats(
        params.origRgba,
        origW,
        origH,
        strip,
        'bottom',
        bottom > 0 ? 'user_removed_ui' : 'user_restored_photo',
        bottomPct,
      );
      if (stat) changedStripStats.push(stat);
    }

    if (Math.abs(left) >= minStrip) {
      const strip: CropBox = {
        x: Math.min(ext.x, usr.x),
        y: ySpanStart,
        width: Math.abs(left),
        height: Math.max(0.02, ySpanEnd - ySpanStart),
      };
      const stat = sampleStripPixelStats(
        params.origRgba,
        origW,
        origH,
        strip,
        'left',
        left > 0 ? 'user_removed_ui' : 'user_restored_photo',
        leftPct,
      );
      if (stat) changedStripStats.push(stat);
    }

    if (Math.abs(right) >= minStrip) {
      const strip: CropBox = {
        x: Math.min(extRight, usrRight),
        y: ySpanStart,
        width: Math.abs(right),
        height: Math.max(0.02, ySpanEnd - ySpanStart),
      };
      const stat = sampleStripPixelStats(
        params.origRgba,
        origW,
        origH,
        strip,
        'right',
        right > 0 ? 'user_removed_ui' : 'user_restored_photo',
        rightPct,
      );
      if (stat) changedStripStats.push(stat);
    }
  }

  // Build concise, informative Indonesian summary
  const edgeParts: string[] = [];
  if (Math.abs(topPct) >= thresh) {
    edgeParts.push(topPct > 0 ? `atas buang UI +${topPct}%` : `atas pulihkan foto ${topPct}%`);
  }
  if (Math.abs(bottomPct) >= thresh) {
    edgeParts.push(bottomPct > 0 ? `bawah buang UI +${bottomPct}%` : `bawah pulihkan foto ${bottomPct}%`);
  }
  if (Math.abs(leftPct) >= thresh) {
    edgeParts.push(leftPct > 0 ? `kiri buang UI +${leftPct}%` : `kiri pulihkan foto ${leftPct}%`);
  }
  if (Math.abs(rightPct) >= thresh) {
    edgeParts.push(rightPct > 0 ? `kanan buang UI +${rightPct}%` : `kanan pulihkan foto ${rightPct}%`);
  }

  const shiftLabel = patterns.includes('vertical_shift_down') || patterns.includes('vertical_shift_up')
    ? ' · pola: pergeseran vertikal'
    : patterns.includes('horizontal_shift_left') || patterns.includes('horizontal_shift_right')
      ? ' · pola: pergeseran horizontal'
      : '';

  const blameLabelMap: Record<CropFeedbackStageBlame['culprit'], string> = {
    minimal_change: 'hampir identik',
    initial_detection: 'deteksi awal',
    ratio_snap: 'snap rasio',
    pre_drag_snap: 'pre-drag snap',
    drag_calibration: 'kalibrasi drag',
    pass2_verification: 'verifikasi Pass 2',
    unknown: 'crop akhir',
  };

  const summary =
    edgeParts.length > 0
      ? `Koreksi user (IoU ${(iou * 100).toFixed(1)}%): ${edgeParts.join(', ')}${shiftLabel} · sumber: ${blameLabelMap[stageBlame.culprit]}.`
      : `Umpan balik user dicatat (IoU ${(iou * 100).toFixed(1)}%, perubahan tepi < 0.8%).`;

  return {
    extensionBox: ext,
    userBox: usr,
    deltas,
    iou,
    patterns,
    stageBlame,
    stageTrace: params.stageTrace,
    changedStripStats,
    userTags: Array.isArray(params.userTags) ? params.userTags : [],
    userNote: (params.userNote || '').trim().slice(0, 300),
    userNccScore: params.userNccScore ?? null,
    context: {
      ...(params.context || {}),
      ...(origW > 0 ? { imageWidth: origW } : {}),
      ...(origH > 0 ? { imageHeight: origH } : {}),
    },
    summary,
  };
}

/**
 * Generates a lightweight (~12-18 KB) JPEG comparison thumbnail highlighting:
 *   - Red dashed rectangle = extension's crop box
 *   - Green solid rectangle = user's corrected crop box
 */
export function renderComparisonThumbnailDataUrl(
  sourceCanvas: HTMLCanvasElement,
  extensionBox: CropBox,
  userBox: CropBox,
  maxWidth = 220,
): string | null {
  if (typeof document === 'undefined' || !sourceCanvas || sourceCanvas.width < 16 || sourceCanvas.height < 16) {
    return null;
  }
  try {
    const scale = Math.min(1, maxWidth / sourceCanvas.width);
    const tw = Math.max(40, Math.round(sourceCanvas.width * scale));
    const th = Math.max(40, Math.round(sourceCanvas.height * scale));
    const headerH = 18;

    const thumb = document.createElement('canvas');
    thumb.width = tw;
    thumb.height = th + headerH;
    const ctx = thumb.getContext('2d');
    if (!ctx) return null;

    // Compact legend header
    ctx.fillStyle = '#0F172A';
    ctx.fillRect(0, 0, tw, headerH);
    ctx.font = 'bold 9px system-ui, -apple-system, sans-serif';
    ctx.fillStyle = '#F87171';
    ctx.fillText('--- Ekstensi', 6, 12);
    ctx.fillStyle = '#34D399';
    ctx.fillText('— User', Math.min(tw - 46, 78), 12);

    // Draw scaled original screenshot
    ctx.drawImage(sourceCanvas, 0, headerH, tw, th);

    // Draw extension crop box (red dashed)
    ctx.save();
    ctx.strokeStyle = '#EF4444';
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(
      Math.round(extensionBox.x * tw) + 1,
      headerH + Math.round(extensionBox.y * th) + 1,
      Math.max(4, Math.round(extensionBox.width * tw) - 2),
      Math.max(4, Math.round(extensionBox.height * th) - 2),
    );
    ctx.restore();

    // Draw user corrected crop box (emerald green solid)
    ctx.save();
    ctx.strokeStyle = '#10B981';
    ctx.lineWidth = 2;
    ctx.strokeRect(
      Math.round(userBox.x * tw) + 1,
      headerH + Math.round(userBox.y * th) + 1,
      Math.max(4, Math.round(userBox.width * tw) - 2),
      Math.max(4, Math.round(userBox.height * th) - 2),
    );
    ctx.restore();

    return thumb.toDataURL('image/jpeg', 0.72);
  } catch {
    return null;
  }
}

/**
 * Generates a privacy-safe blurred comparison JPEG preview (~15-45 KB):
 *   1. Downscales & pixelates + blurs the underlying screenshot strongly so faces/personal content are unrecognizable.
 *   2. Draws razor-sharp diagnostic overlays on top:
 *      - Translucent edge-delta zones (amber = UI removed by user, cyan = photo restored)
 *      - Red dashed rectangle = extension's crop box
 *      - Emerald green solid rectangle = user's corrected crop box
 *      - Crisp header legend & edge delta summary
 */
export function renderBlurredComparisonThumbnailDataUrl(
  sourceCanvas: HTMLCanvasElement,
  extensionBox: CropBox,
  userBox: CropBox,
  maxWidth = 360,
): string | null {
  if (typeof document === 'undefined' || !sourceCanvas || sourceCanvas.width < 16 || sourceCanvas.height < 16) {
    return null;
  }
  try {
    const scale = Math.min(1, maxWidth / sourceCanvas.width);
    const tw = Math.max(80, Math.round(sourceCanvas.width * scale));
    const th = Math.max(80, Math.round(sourceCanvas.height * scale));
    const headerH = 22;

    // Step 1: Heavy pixelation downscale (~22px wide) so faces & private text are irreversibly scrubbed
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

    // Compact legend header
    ctx.fillStyle = '#0F172A';
    ctx.fillRect(0, 0, tw, headerH);
    ctx.font = 'bold 10px system-ui, -apple-system, sans-serif';
    ctx.fillStyle = '#94A3B8';
    ctx.fillText('Buram (Privasi)', 6, 14);
    ctx.fillStyle = '#F87171';
    ctx.fillText('--- Ekstensi', Math.min(tw - 120, 96), 14);
    ctx.fillStyle = '#34D399';
    ctx.fillText('— Koreksi', Math.min(tw - 58, 168), 14);

    // Draw heavily blurred & pixelated background
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, headerH, tw, th);
    ctx.clip();
    try {
      ctx.filter = 'blur(7px)';
    } catch {
      // Fallback if Canvas filter unsupported: tiny pixel grid already hides all details
    }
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

    // Translucent top/bottom/side delta bands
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

    // Crisp extension crop box (red dashed)
    ctx.save();
    ctx.strokeStyle = '#EF4444';
    ctx.lineWidth = 2.2;
    ctx.setLineDash([5, 3]);
    ctx.strokeRect(extX + 1, extY + 1, Math.max(2, extW - 2), Math.max(2, extH - 2));
    ctx.restore();

    // Crisp user corrected crop box (emerald green solid)
    ctx.save();
    ctx.strokeStyle = '#10B981';
    ctx.lineWidth = 2.2;
    ctx.strokeRect(usrX + 1, usrY + 1, Math.max(2, usrW - 2), Math.max(2, usrH - 2));
    ctx.restore();

    // Crisp delta badge at bottom-right if space permits
    const dTop = ((userBox.y - extensionBox.y) * 100).toFixed(1);
    const dBot = (((extensionBox.y + extensionBox.height) - (userBox.y + userBox.height)) * 100).toFixed(1);
    const badgeText = `T:${Number(dTop) >= 0 ? '+' : ''}${dTop}%  B:${Number(dBot) >= 0 ? '+' : ''}${dBot}%`;
    ctx.font = 'bold 10px ui-monospace, SFMono-Regular, monospace';
    const textW = Math.min(tw - 12, Math.ceil(ctx.measureText(badgeText).width) + 10);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.82)';
    ctx.fillRect(tw - textW - 4, headerH + th - 18, textW, 15);
    ctx.fillStyle = '#F8FAFC';
    ctx.fillText(badgeText, tw - textW + 1, headerH + th - 7);

    let dataUrl = out.toDataURL('image/jpeg', 0.7);
    if (dataUrl.length > 65000) {
      dataUrl = out.toDataURL('image/jpeg', 0.52);
    }
    return dataUrl.length <= 85000 ? dataUrl : null;
  } catch {
    return null;
  }
}

