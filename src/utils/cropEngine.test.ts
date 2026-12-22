import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STANDARD_ASPECT_RATIOS,
  computeBidirectionalBRTargetFractions,
  computeBidirectionalTLTargetFractions,
  computeSignedEdgeAdjustmentsFromDualZone,
  computeVerticalFrameOffsetCompensation,
  decomposeEdgeAdjustmentsToShiftAndResize,
  detectPhotoBoundsFromRGBA,
  fuseDualZoneEvaluations,
  inspectCropInsideAndOutsideRGBA,
  inspectCroppedFrameEdgesRGBA,
  measureActualCropAgainstOriginalRGBA,
  measureEffectiveBottomRightFromAspect,
  measureEffectiveOriginFromAspect,
  refineCropBoxOnOriginalRGBA,
  snapCropBoxToStandardAspectRatio,
} from './cropEngine';

/**
 * Helper to synthesize a realistic screenshot RGBA buffer with uniform top/bottom UI chrome
 * and a rich photographic color gradient + texture block inside [yStart..yEnd].
 */
function buildMockScreenshotBuffer(
  width: number,
  height: number,
  bgColor: [number, number, number],
  photoRect: { yStart: number; yEnd: number; xStart?: number; xEnd?: number },
): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  const xStart = photoRect.xStart ?? 0;
  const xEnd = photoRect.xEnd ?? width - 1;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const inPhoto =
        y >= photoRect.yStart &&
        y <= photoRect.yEnd &&
        x >= xStart &&
        x <= xEnd;

      if (inPhoto) {
        // High-detail varied photo pixels (warm hues + diagonal waves)
        data[idx] = (80 + ((x * 3 + y * 2) % 160)) & 0xff;
        data[idx + 1] = (60 + ((x * 5 + y) % 150)) & 0xff;
        data[idx + 2] = (45 + ((x * 2 + y * 4) % 170)) & 0xff;
        data[idx + 3] = 255;
      } else {
        // Flat UI chrome background with small simulated text bar in header
        const isHeaderText = y === Math.floor(photoRect.yStart * 0.5) && x > 20 && x < 70;
        data[idx] = isHeaderText ? (bgColor[0] > 128 ? 40 : 220) : bgColor[0];
        data[idx + 1] = isHeaderText ? (bgColor[1] > 128 ? 40 : 220) : bgColor[1];
        data[idx + 2] = isHeaderText ? (bgColor[2] > 128 ? 40 : 220) : bgColor[2];
        data[idx + 3] = 255;
      }
    }
  }
  return data;
}

test('detects photo bounds accurately on Instagram Dark Mode screenshot', () => {
  const width = 200;
  const height = 400;
  // Photo occupies y = 60..300 (y=0.15, height=0.60)
  const buf = buildMockScreenshotBuffer(width, height, [12, 12, 14], {
    yStart: 60,
    yEnd: 299,
  });

  const res = detectPhotoBoundsFromRGBA(buf, width, height);
  assert.equal(res.isSocialScreenshot, true);
  assert.equal(res.theme, 'dark');
  assert.ok(Math.abs(res.cropBox.y - 0.15) < 0.02, `expected y ~0.15, got ${res.cropBox.y}`);
  assert.ok(Math.abs(res.cropBox.height - 0.6) < 0.02, `expected h ~0.60, got ${res.cropBox.height}`);
  assert.ok(res.cropBox.width > 0.95);
  assert.equal(res.bgRgb.length, 3);
});

test('detects photo bounds accurately on Facebook Light Mode screenshot', () => {
  const width = 200;
  const height = 400;
  // Photo occupies y = 100..270 (y=0.25, height=0.425)
  const buf = buildMockScreenshotBuffer(width, height, [255, 255, 255], {
    yStart: 100,
    yEnd: 269,
  });

  const res = detectPhotoBoundsFromRGBA(buf, width, height);
  assert.equal(res.isSocialScreenshot, true);
  assert.equal(res.theme, 'light');
  assert.ok(Math.abs(res.cropBox.y - 0.25) < 0.02, `expected y ~0.25, got ${res.cropBox.y}`);
  assert.ok(Math.abs(res.cropBox.height - 0.425) < 0.02, `expected h ~0.425, got ${res.cropBox.height}`);
});

test('rejects full-bleed non-screenshot camera photograph', () => {
  const width = 200;
  const height = 200;
  const buf = buildMockScreenshotBuffer(width, height, [20, 20, 20], {
    yStart: 0,
    yEnd: height - 1,
  });

  const res = detectPhotoBoundsFromRGBA(buf, width, height);
  assert.equal(res.isSocialScreenshot, false);
  assert.equal(res.hasTrimmableBorder, false);
});

test('STANDARD_ASPECT_RATIOS includes all 9 Google Photos standard ratios', () => {
  const ids = STANDARD_ASPECT_RATIOS.map((r) => r.id);
  for (const expected of ['16:9', '9:16', '5:4', '4:5', '4:3', '3:4', '3:2', '2:3', '1:1']) {
    assert.ok(ids.includes(expected), `missing standard ratio ${expected}`);
  }
});

test('snapCropBoxToStandardAspectRatio snaps real log case (0.7331 -> 3:4) biased toward bottom overhang', () => {
  // Real log run_mxq7s44u_l5c: Vision over-included ~1.4% dark bottom bar (y=0.16, h=0.616) while local found (y=0.1621, h=0.6019)
  const res = snapCropBoxToStandardAspectRatio(
    { x: 0, y: 0.16, width: 1, height: 0.616 },
    0.4516,
    { localCropBox: { x: 0, y: 0.1621, width: 1, height: 0.6019 } },
  );
  assert.equal(res.snapped, true);
  assert.equal(res.matchedId, '3:4');
  assert.ok(Math.abs(res.finalAspect - 0.75) < 0.002, `expected finalAspect ~0.75, got ${res.finalAspect}`);
  // Trimmed mostly from the bottom overhang so top y stays close to 0.162
  assert.ok(res.cropBox.y >= 0.161 && res.cropBox.y <= 0.164, `expected y ~0.162, got ${res.cropBox.y}`);
  assert.ok(Math.abs(res.cropBox.height - 0.6021) < 0.003, `expected h ~0.6021, got ${res.cropBox.height}`);
});

test('snapCropBoxToStandardAspectRatio snaps 4:5 and 1:1 Persegi, and ignores non-standard ratios', () => {
  // Real log run_mxq7r59u_ao9: 4:5 photo
  const r45 = snapCropBoxToStandardAspectRatio(
    { x: 0.003, y: 0.208, width: 0.997, height: 0.563 },
    0.4516,
  );
  assert.equal(r45.snapped, true);
  assert.equal(r45.matchedId, '4:5');
  assert.ok(Math.abs(r45.finalAspect - 0.8) < 0.002);

  // Near-square 1:1 photo (raw aspect ~0.98)
  const r11 = snapCropBoxToStandardAspectRatio(
    { x: 0, y: 0.25, width: 1, height: 0.4608 },
    0.4516,
  );
  assert.equal(r11.snapped, true);
  assert.equal(r11.matchedId, '1:1');
  assert.ok(Math.abs(r11.finalAspect - 1.0) < 0.003);

  // Non-standard collage ratio ~0.88 (far from both 4:5=0.80 and 1:1=1.00) must NOT snap
  const nonStd = snapCropBoxToStandardAspectRatio(
    { x: 0, y: 0.22, width: 1, height: 0.513 },
    0.4516,
  );
  assert.equal(nonStd.snapped, false);
  assert.equal(nonStd.matchedId, null);
});

test('inspectCroppedFrameEdgesRGBA detects residual dark UI bar on bottom and confirms clean full-bleed crops', () => {
  // 1. Cropped frame (200x260) with a 14px (~5.4%) leftover dark bar at the bottom
  const w = 200;
  const h = 260;
  const dirtyBuf = buildMockScreenshotBuffer(w, h, [14, 14, 16], {
    yStart: 0,
    yEnd: 245,
  });
  const dirtyRes = inspectCroppedFrameEdgesRGBA(dirtyBuf, w, h, { origBgRgb: [14, 14, 16] });
  assert.equal(dirtyRes.clean, false);
  assert.equal(dirtyRes.needsRefine, true);
  assert.equal(dirtyRes.residual.top, 0);
  assert.ok(dirtyRes.residual.bottom >= 0.045 && dirtyRes.residual.bottom <= 0.07, `got bottom=${dirtyRes.residual.bottom}`);
  assert.ok(dirtyRes.trimBox.height < 0.96);

  // 2. Clean edge-to-edge photo (no residual UI bars on any edge)
  const cleanBuf = buildMockScreenshotBuffer(w, h, [14, 14, 16], {
    yStart: 0,
    yEnd: h - 1,
  });
  const cleanRes = inspectCroppedFrameEdgesRGBA(cleanBuf, w, h, { origBgRgb: [14, 14, 16] });
  assert.equal(cleanRes.clean, true);
  assert.equal(cleanRes.needsRefine, false);
  assert.equal(cleanRes.residual.top, 0);
  assert.equal(cleanRes.residual.bottom, 0);
  assert.equal(cleanRes.residual.left, 0);
  assert.equal(cleanRes.residual.right, 0);
});

/**
 * Helper to synthesize an expanded Google Photos crop editor capture containing:
 * - A white 2px crop border around `frameBox`
 * - Bright pixels INSIDE `frameBox`
 * - Dimmed (~45% brightness) pixels OUTSIDE `frameBox` (matching Google Photos' crop scrim)
 * - Actual rich photo content occupying `photoRect` (which can extend outside `frameBox` to simulate over-cropping,
 *   or sit inside `frameBox` to simulate under-cropping / residual UI).
 */
function buildMockDualZoneEditorBuffer(
  width: number,
  height: number,
  frameBox: { x: number; y: number; width: number; height: number },
  photoRect: { xStart: number; xEnd: number; yStart: number; yEnd: number },
  uiBg: [number, number, number],
): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  const fLeft = frameBox.x;
  const fTop = frameBox.y;
  const fRight = frameBox.x + frameBox.width - 1;
  const fBottom = frameBox.y + frameBox.height - 1;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const inFrame = x >= fLeft && x <= fRight && y >= fTop && y <= fBottom;
      const onWhiteBorder =
        inFrame &&
        (x <= fLeft + 1 || x >= fRight - 1 || y <= fTop + 1 || y >= fBottom - 1);

      if (onWhiteBorder) {
        data[idx] = 250;
        data[idx + 1] = 250;
        data[idx + 2] = 250;
        data[idx + 3] = 255;
        continue;
      }

      const inPhoto =
        x >= photoRect.xStart &&
        x <= photoRect.xEnd &&
        y >= photoRect.yStart &&
        y <= photoRect.yEnd;

      let r = uiBg[0];
      let g = uiBg[1];
      let b = uiBg[2];
      if (inPhoto) {
        r = (75 + ((x * 5 + y * 3) % 165)) & 0xff;
        g = (55 + ((x * 3 + y * 7) % 155)) & 0xff;
        b = (45 + ((x * 6 + y * 2) % 175)) & 0xff;
      }

      if (!inFrame) {
        // Google Photos dark scrim dims outside area to ~45%
        r = Math.round(r * 0.45);
        g = Math.round(g * 0.45);
        b = Math.round(b * 0.45);
      }

      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = 255;
    }
  }
  return data;
}

test('inspectCropInsideAndOutsideRGBA detects over-cropped dimmed photo pixels outside the white border (negative expansion)', () => {
  const W = 280;
  const H = 340;
  const frameBox = { x: 40, y: 50, width: 200, height: 240 };
  // Actual photo extends 18px ABOVE top border (y=32..49) and 16px BELOW bottom border (y=290..305)
  const overcroppedBuf = buildMockDualZoneEditorBuffer(
    W,
    H,
    frameBox,
    { xStart: 40, xEnd: 239, yStart: 32, yEnd: 305 },
    [14, 14, 16],
  );

  const res = inspectCropInsideAndOutsideRGBA(overcroppedBuf, W, H, frameBox, { origBgRgb: [14, 14, 16] });
  assert.equal(res.clean, false);
  assert.equal(res.overcropped, true);
  assert.equal(res.undercropped, false);
  assert.ok(res.edgeAdjustments.top < -0.04, `expected negative top expand, got ${res.edgeAdjustments.top}`);
  assert.ok(res.edgeAdjustments.bottom < -0.04, `expected negative bottom expand, got ${res.edgeAdjustments.bottom}`);
  assert.equal(res.edgeAdjustments.left, 0);
  assert.equal(res.edgeAdjustments.right, 0);
});

test('inspectCropInsideAndOutsideRGBA detects residual UI inside AND confirms clean dual-zone frame', () => {
  const W = 280;
  const H = 340;
  const frameBox = { x: 40, y: 50, width: 200, height: 240 };

  // 1. Under-cropped: 16px flat UI strip remains inside bottom of frame
  const underBuf = buildMockDualZoneEditorBuffer(
    W,
    H,
    frameBox,
    { xStart: 40, xEnd: 239, yStart: 50, yEnd: 273 },
    [14, 14, 16],
  );
  const underRes = inspectCropInsideAndOutsideRGBA(underBuf, W, H, frameBox, { origBgRgb: [14, 14, 16] });
  assert.equal(underRes.clean, false);
  assert.equal(underRes.undercropped, true);
  assert.equal(underRes.overcropped, false);
  assert.ok(underRes.edgeAdjustments.bottom > 0.04, `expected positive bottom trim, got ${underRes.edgeAdjustments.bottom}`);
  assert.equal(underRes.edgeAdjustments.top, 0);

  // 2. Exact clean crop: photo aligns exactly with frameBox, flat dimmed UI outside all 4 sides
  const cleanBuf = buildMockDualZoneEditorBuffer(
    W,
    H,
    frameBox,
    { xStart: 40, xEnd: 239, yStart: 50, yEnd: 289 },
    [14, 14, 16],
  );
  const cleanRes = inspectCropInsideAndOutsideRGBA(cleanBuf, W, H, frameBox, { origBgRgb: [14, 14, 16] });
  assert.equal(cleanRes.clean, true);
  assert.equal(cleanRes.overcropped, false);
  assert.equal(cleanRes.undercropped, false);
  assert.deepEqual(cleanRes.edgeAdjustments, { left: 0, top: 0, right: 0, bottom: 0 });
});

test('computeSignedEdgeAdjustmentsFromDualZone maps Vision expanded idealBox into signed trim (+) and expand (-)', () => {
  const frameInCap = { x: 0.15, y: 0.15, width: 0.70, height: 0.70 };
  // Ideal photo is wider on left (x=0.115 -> expand left -5%), taller on top (y=0.115 -> expand top -5%),
  // and slightly shorter on bottom (bottom=0.815 vs 0.85 -> trim bottom +5%)
  const idealInCap = { x: 0.115, y: 0.115, width: 0.735, height: 0.70 };
  const res = computeSignedEdgeAdjustmentsFromDualZone(idealInCap, frameInCap);
  assert.equal(res.clean, false);
  assert.equal(res.overcropped, true);
  assert.equal(res.undercropped, true);
  assert.ok(Math.abs(res.edgeAdjustments.left - -0.05) < 0.002, `got left=${res.edgeAdjustments.left}`);
  assert.ok(Math.abs(res.edgeAdjustments.top - -0.05) < 0.002, `got top=${res.edgeAdjustments.top}`);
  assert.equal(res.edgeAdjustments.right, 0);
  assert.ok(Math.abs(res.edgeAdjustments.bottom - 0.05) < 0.002, `got bottom=${res.edgeAdjustments.bottom}`);
});

test('bidirectional closed-loop calibration & BR target fractions work for both inward trim and outward expansion', () => {
  // Outward vertical expansion case: startAspect = 0.80, expanding top by -0.05 reduces aspect to 0.80 / 1.05 = 0.7619
  const expandCal = measureEffectiveOriginFromAspect(0.8, 0.8 / 1.05, { left: 0, top: -0.05 });
  assert.equal(expandCal.calibrated, true);
  assert.ok(Math.abs(expandCal.effTop - -0.05) < 0.002, `expected effTop -0.05, got ${expandCal.effTop}`);

  // Want to also expand bottom by -0.05 -> BR target frac should be (1 - (-0.05) - (-0.05)) / 1.05 = 1.10 / 1.05 = 1.0476 (> 1.0 expands downward!)
  const expandBr = computeBidirectionalBRTargetFractions(
    { left: 0, top: -0.05, right: 0, bottom: -0.05 },
    { effLeft: 0, effTop: expandCal.effTop },
  );
  assert.equal(expandBr.brTargetFracX, 1);
  assert.ok(Math.abs(expandBr.brTargetFracY - 1.1 / 1.05) < 0.002, `got brTargetFracY=${expandBr.brTargetFracY}`);

  // Inward vertical trim case: startAspect = 0.50, trimming top by +0.10 increases aspect to 0.50 / 0.90 = 0.5556
  const trimCal = measureEffectiveOriginFromAspect(0.5, 0.5 / 0.9, { left: 0, top: 0.1 });
  assert.equal(trimCal.calibrated, true);
  assert.ok(Math.abs(trimCal.effTop - 0.1) < 0.002);
  const trimBr = computeBidirectionalBRTargetFractions(
    { left: 0, top: 0.1, right: 0, bottom: 0.1 },
    { effLeft: 0, effTop: trimCal.effTop },
  );
  assert.ok(Math.abs(trimBr.brTargetFracY - 0.8 / 0.9) < 0.002);
});

test('Instagram Story with "Kirim pesan" comment pill stops cleanly ABOVE the comment pill line', () => {
  const width = 200;
  const height = 400;
  // Top status bar: y = 0..15 (4%)
  // Story photo: y = 16..347 (4%..87%)
  // Narrow 3px dark gap: y = 348..350 (small enough that maxAllowedGap would bridge without Section 3b!)
  // "Kirim pesan" comment pill border + icons: y = 351..378 (bright gray rounded outline + white text on dark bg)
  // Bottom gesture bar: y = 379..399
  const buf = buildMockScreenshotBuffer(width, height, [10, 10, 12], {
    yStart: 16,
    yEnd: 347,
  });

  // Paint bright gray horizontal pill border lines & placeholder text at y = 351..376
  for (let y = 351; y <= 376; y++) {
    const isTopOrBottomBorder = y === 351 || y === 352 || y === 375 || y === 376;
    for (let x = 14; x < 186; x++) {
      const idx = (y * width + x) * 4;
      if (isTopOrBottomBorder || (y >= 361 && y <= 365 && x >= 28 && x <= 115 && (x % 3 !== 0))) {
        // Low-saturation gray/white outline & text of "Kirim pesan" pill
        buf[idx] = 175;
        buf[idx + 1] = 175;
        buf[idx + 2] = 178;
        buf[idx + 3] = 255;
      }
    }
  }

  const res = detectPhotoBoundsFromRGBA(buf, width, height);
  assert.equal(res.isSocialScreenshot, true);
  assert.equal(res.hasTrimmableBorder, true);
  assert.ok(Math.abs(res.cropBox.y - 0.04) <= 0.015, `expected y ~0.04, got ${res.cropBox.y}`);
  const bottomEdge = res.cropBox.y + res.cropBox.height;
  assert.ok(
    bottomEdge >= 0.855 && bottomEdge <= 0.88,
    `expected bottom edge cleanly ABOVE comment pill (~0.87), got ${bottomEdge}`,
  );
});

test('TikTok LIVE with bottom "Tambahkan komentar" bar stops cleanly ABOVE comment bar', () => {
  const width = 200;
  const height = 400;
  // Status bar y=0..15, LIVE video y=16..343 (86%), 3px dark gap y=344..346, comment bar y=347..374
  const buf = buildMockScreenshotBuffer(width, height, [12, 12, 14], {
    yStart: 16,
    yEnd: 343,
  });

  // Paint translucent dark-gray comment input pill with white text & gift icon outlines
  for (let y = 347; y <= 372; y++) {
    for (let x = 10; x < 190; x++) {
      const idx = (y * width + x) * 4;
      const isPill = (y >= 347 && y <= 349) || (y >= 370 && y <= 372) || (x < 130 && y >= 357 && y <= 362);
      if (isPill) {
        buf[idx] = 120;
        buf[idx + 1] = 120;
        buf[idx + 2] = 124;
        buf[idx + 3] = 255;
      }
    }
  }

  const res = detectPhotoBoundsFromRGBA(buf, width, height);
  assert.equal(res.isSocialScreenshot, true);
  const bottomEdge = res.cropBox.y + res.cropBox.height;
  assert.ok(
    bottomEdge >= 0.845 && bottomEdge <= 0.87,
    `expected TikTok LIVE bottom edge cleanly ABOVE comment bar (~0.86), got ${bottomEdge}`,
  );
});

test('TikTok Clear Mode (no text/username, thin top status bar + bottom gesture bar) sets hasTrimmableBorder=true', () => {
  const width = 200;
  const height = 400;
  // Thin 4% top status bar (y=0..15) + full video (y=16..383) + thin 4% bottom gesture bar (y=384..399)
  const buf = buildMockScreenshotBuffer(width, height, [8, 8, 10], {
    yStart: 16,
    yEnd: 383,
  });

  const res = detectPhotoBoundsFromRGBA(buf, width, height);
  assert.equal(res.hasTrimmableBorder, true);
  assert.ok(Math.abs(res.cropBox.y - 0.04) <= 0.015, `expected y ~0.04, got ${res.cropBox.y}`);
  assert.ok(Math.abs(res.cropBox.height - 0.92) <= 0.02, `expected h ~0.92, got ${res.cropBox.height}`);
});

test('Twitter/X dark feed screenshot with indented photo card isolates exact photo bounds', () => {
  const width = 200;
  const height = 400;
  // Indented X timeline photo card: x=16..191 (8%..96%), y=114..282 (28.5%..70.5%)
  const buf = buildMockScreenshotBuffer(width, height, [10, 11, 13], {
    xStart: 16,
    xEnd: 191,
    yStart: 114,
    yEnd: 282,
  });

  const res = detectPhotoBoundsFromRGBA(buf, width, height);
  assert.equal(res.isSocialScreenshot, true);
  assert.equal(res.theme, 'dark');
  assert.ok(Math.abs(res.cropBox.x - 0.08) <= 0.02, `expected x ~0.08, got ${res.cropBox.x}`);
  assert.ok(Math.abs(res.cropBox.width - 0.88) <= 0.03, `expected w ~0.88, got ${res.cropBox.width}`);
  assert.ok(Math.abs(res.cropBox.y - 0.285) <= 0.02, `expected y ~0.285, got ${res.cropBox.y}`);
  assert.ok(Math.abs(res.cropBox.height - 0.42) <= 0.03, `expected h ~0.42, got ${res.cropBox.height}`);
});

test('Tinder swipe deck screenshot isolates profile card above bottom action buttons', () => {
  const width = 200;
  const height = 400;
  // Tinder card: x=6..193 (3%..97%), y=46..315 (11.5%..79%), bottom action buttons below y=316
  const buf = buildMockScreenshotBuffer(width, height, [16, 18, 22], {
    xStart: 6,
    xEnd: 193,
    yStart: 46,
    yEnd: 315,
  });

  const res = detectPhotoBoundsFromRGBA(buf, width, height);
  assert.equal(res.isSocialScreenshot, true);
  assert.ok(Math.abs(res.cropBox.y - 0.115) <= 0.02, `expected y ~0.115, got ${res.cropBox.y}`);
  assert.ok(Math.abs(res.cropBox.height - 0.675) <= 0.03, `expected h ~0.675, got ${res.cropBox.height}`);
  assert.ok(res.cropBox.x >= 0.02 && res.cropBox.x <= 0.05, `expected x ~0.03, got ${res.cropBox.x}`);
});

test('inspectCropInsideAndOutsideRGBA detects thin solid black UI at top + over-cropped photo at bottom as vertical shift', () => {
  const W = 280;
  const H = 360;
  const frameBox = { x: 40, y: 50, width: 200, height: 260 };
  // Photo is shifted DOWN by 10px relative to crop frame:
  // - Top inside has a thin 10px (~3.8%) solid black UI strip (y=50..59)
  // - Bottom outside has 10px (~3.8%) of real photo cut off below frame (y=310..319)
  const shiftedBuf = buildMockDualZoneEditorBuffer(
    W,
    H,
    frameBox,
    { xStart: 40, xEnd: 239, yStart: 60, yEnd: 319 },
    [8, 8, 10],
  );

  const res = inspectCropInsideAndOutsideRGBA(shiftedBuf, W, H, frameBox, { origBgRgb: [8, 8, 10] });
  assert.equal(res.clean, false);
  assert.equal(res.undercropped, true);
  assert.equal(res.overcropped, true);
  assert.ok(res.edgeAdjustments.top >= 0.025 && res.edgeAdjustments.top <= 0.055, `got top=${res.edgeAdjustments.top}`);
  assert.ok(res.edgeAdjustments.bottom <= -0.025 && res.edgeAdjustments.bottom >= -0.055, `got bottom=${res.edgeAdjustments.bottom}`);
  assert.ok(res.edgeConfidence.top >= 0.85, `expected high top confidence, got ${res.edgeConfidence.top}`);
  assert.ok(res.edgeConfidence.bottom >= 0.80, `expected high bottom confidence, got ${res.edgeConfidence.bottom}`);
  assert.equal(res.shiftSuggestion.hasShift, true);
  assert.ok(res.shiftSuggestion.shiftY >= 0.025, `expected positive shiftY (pan photo up), got ${res.shiftSuggestion.shiftY}`);
});

test('inspectCropInsideAndOutsideRGBA uses scrim-compensated continuity to catch smooth over-cropped photo + white UI top bar without false positives', () => {
  const W = 280;
  const H = 360;
  const frameBox = { x: 40, y: 50, width: 200, height: 260 };

  const buildSmoothSkyDualBuf = (photoStartY: number, photoEndY: number, uiBg: [number, number, number]) => {
    const data = new Uint8ClampedArray(W * H * 4);
    const fLeft = frameBox.x;
    const fTop = frameBox.y;
    const fRight = frameBox.x + frameBox.width - 1;
    const fBottom = frameBox.y + frameBox.height - 1;

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const idx = (y * W + x) * 4;
        const inFrame = x >= fLeft && x <= fRight && y >= fTop && y <= fBottom;
        const onBorder = inFrame && (x <= fLeft + 1 || x >= fRight - 1 || y <= fTop + 1 || y >= fBottom - 1);
        if (onBorder) {
          data[idx] = 250; data[idx + 1] = 250; data[idx + 2] = 250; data[idx + 3] = 255;
          continue;
        }
        const inPhoto = x >= fLeft && x <= fRight && y >= photoStartY && y <= photoEndY;
        // Very smooth pastel blue sky gradient (almost zero horizontal gradient — old texture-only detector missed this!)
        let r = uiBg[0], g = uiBg[1], b = uiBg[2];
        if (inPhoto) {
          r = Math.min(255, Math.round(115 + (x - fLeft) * 0.05));
          g = Math.min(255, Math.round(165 + (y - photoStartY) * 0.04));
          b = Math.min(255, Math.round(225 - (x - fLeft) * 0.03));
        }
        if (!inFrame) {
          r = Math.round(r * 0.42);
          g = Math.round(g * 0.42);
          b = Math.round(b * 0.42);
        }
        data[idx] = r; data[idx + 1] = g; data[idx + 2] = b; data[idx + 3] = 255;
      }
    }
    return data;
  };

  // 1. Shifted smooth photo: 9px solid WHITE UI at top inside frame + 11px smooth sky cut off outside bottom
  const shiftedSmooth = buildSmoothSkyDualBuf(59, 320, [248, 248, 250]);
  const res = inspectCropInsideAndOutsideRGBA(shiftedSmooth, W, H, frameBox, { origBgRgb: [248, 248, 250] });
  assert.equal(res.clean, false);
  assert.equal(res.undercropped, true);
  assert.equal(res.overcropped, true);
  assert.ok(res.edgeAdjustments.top > 0.02, `expected white top bar trim, got ${res.edgeAdjustments.top}`);
  assert.ok(res.edgeAdjustments.bottom < -0.02, `expected smooth sky bottom expand, got ${res.edgeAdjustments.bottom}`);
  assert.equal(res.shiftSuggestion.hasShift, true);

  // 2. Clean aligned smooth photo directly next to white UI -> MUST stay clean (zero false positive!)
  const cleanSmooth = buildSmoothSkyDualBuf(50, 309, [248, 248, 250]);
  const cleanRes = inspectCropInsideAndOutsideRGBA(cleanSmooth, W, H, frameBox, { origBgRgb: [248, 248, 250] });
  assert.equal(cleanRes.clean, true);
  assert.deepEqual(cleanRes.edgeAdjustments, { left: 0, top: 0, right: 0, bottom: 0 });
});

test('fuseDualZoneEvaluations rescues thin paired shift errors missed when Vision reports cropClean=true', () => {
  const mockLocalShift = {
    clean: false,
    needsRefine: true,
    overcropped: true,
    undercropped: true,
    suspicious: false,
    residualInside: { top: 0.028, bottom: 0, left: 0, right: 0 },
    overcroppedOutside: { top: 0, bottom: 0.028, left: 0, right: 0 },
    edgeAdjustments: { left: 0, top: 0.028, right: 0, bottom: -0.028 },
    edgeConfidence: { left: 0, top: 0.92, right: 0, bottom: 0.86 },
    edgeUniformity: { top: 0.98, bottom: 0.25, left: 0.2, right: 0.2 },
    outsidePaddingPx: { top: 45, bottom: 45, left: 30, right: 30 },
    shiftSuggestion: decomposeEdgeAdjustmentsToShiftAndResize({ left: 0, top: 0.028, right: 0, bottom: -0.028 }),
    reasoning: 'Pergeseran vertikal terdeteksi.',
  };

  // Case 1: Vision wrongly says cropClean=true -> local high-confidence paired shift rescues BOTH edges!
  const rescued = fuseDualZoneEvaluations(
    { ok: true, cropClean: true, hasAdjustment: false, edgeAdjustments: { left: 0, top: 0, right: 0, bottom: 0 } },
    mockLocalShift,
  );
  assert.equal(rescued.clean, false);
  assert.equal(rescued.source, 'fused_local_shift_rescue');
  assert.deepEqual(rescued.rescuedEdges, ['top', 'bottom']);
  assert.equal(rescued.shiftPlan.isPureShift, true);
  assert.ok(Math.abs(rescued.shiftPlan.shiftY - 0.028) < 0.001);

  // Case 2: Vision catches top trim (+0.032) but misses dimmed bottom over-crop -> fusion blends top + rescues bottom!
  const partialRescue = fuseDualZoneEvaluations(
    {
      ok: true,
      cropClean: false,
      undercropped: true,
      overcropped: false,
      hasAdjustment: true,
      edgeAdjustments: { left: 0, top: 0.032, right: 0, bottom: 0 },
    },
    mockLocalShift,
  );
  assert.equal(partialRescue.clean, false);
  assert.equal(partialRescue.source, 'fused_vision_plus_local');
  assert.deepEqual(partialRescue.rescuedEdges, ['bottom']);
  assert.ok(partialRescue.edgeAdjustments.top > 0.027 && partialRescue.edgeAdjustments.top < 0.033);
  assert.equal(partialRescue.edgeAdjustments.bottom, -0.028);
  assert.equal(partialRescue.shiftPlan.hasShift, true);
});

test('decomposeEdgeAdjustmentsToShiftAndResize & expand-first BR calibration math are exact', () => {
  const pure = decomposeEdgeAdjustmentsToShiftAndResize({ left: 0, top: 0.035, right: 0, bottom: -0.035 });
  assert.equal(pure.isPureShift, true);
  assert.equal(pure.shiftY, 0.035);
  assert.deepEqual(pure.remainingAdj, { left: 0, top: 0, right: 0, bottom: 0 });

  const mixed = decomposeEdgeAdjustmentsToShiftAndResize({ left: 0, top: 0.05, right: 0, bottom: -0.03 });
  assert.equal(mixed.hasShift, true);
  assert.equal(mixed.hasResize, true);
  assert.equal(mixed.shiftY, 0.03);
  assert.equal(mixed.remainingAdj.top, 0.02);
  assert.equal(mixed.remainingAdj.bottom, 0);

  // Expand-before-trim calibration: BR expands bottom by -0.04 first (aspect drops from 0.80 to 0.80 / 1.04)
  const brCal = measureEffectiveBottomRightFromAspect(0.8, 0.8 / 1.04, { right: 0, bottom: -0.04 });
  assert.equal(brCal.calibrated, true);
  assert.ok(Math.abs(brCal.effBottom - -0.04) < 0.002);

  // Then TL trims +0.04 inside the 1.04-tall post-BR frame -> exact fraction 0.04 / 1.04
  const tlFracs = computeBidirectionalTLTargetFractions(
    { left: 0, top: 0.04, right: 0, bottom: -0.04 },
    { effRight: 0, effBottom: brCal.effBottom },
  );
  assert.equal(tlFracs.tlTargetFracX, 0);
  assert.ok(Math.abs(tlFracs.tlTargetFracY - 0.04 / 1.04) < 0.002, `got ${tlFracs.tlTargetFracY}`);
});

test('Pillar 1 (refineCropBoxOnOriginalRGBA) snaps shifted top/bottom boundaries to exact photo pixels', () => {
  const W = 200;
  const H = 400;
  // Exact photo sits at y=60..309 (0.15..0.775), full width
  const buf = buildMockScreenshotBuffer(W, H, [11, 12, 14], { yStart: 60, yEnd: 309 });

  // Simulate a shifted Vision candidate box: 10px too high (includes black UI at top, cuts off 10px photo at bottom)
  const shiftedCandidate = { x: 0, y: 50 / H, width: 1, height: 250 / H };
  const refined = refineCropBoxOnOriginalRGBA(buf, W, H, shiftedCandidate, { origBgRgb: [11, 12, 14] });

  assert.equal(refined.refined, true);
  assert.ok(refined.snappedEdges.includes('top'));
  assert.ok(refined.snappedEdges.includes('bottom'));
  assert.ok(Math.abs(refined.cropBox.y - 60 / H) <= 0.006, `expected y ~0.15, got ${refined.cropBox.y}`);
  const refinedBottom = refined.cropBox.y + refined.cropBox.height;
  assert.ok(Math.abs(refinedBottom - 310 / H) <= 0.008, `expected bottom ~0.775, got ${refinedBottom}`);
});

test('Pillar 1 (refineCropBoxOnOriginalRGBA) preserves dark vignette photo borders near dark UI (Do No Harm)', () => {
  const W = 200;
  const H = 400;
  const data = new Uint8ClampedArray(W * H * 4);
  const bg = [11, 12, 14];
  const yStart = 60;
  const yEnd = 309;

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const idx = (y * W + x) * 4;
      if (y >= yStart && y <= yEnd) {
        // Dark moody night photo whose top/bottom 18px vignette is RGB ~18..28 (very close to #0B0C0E UI!)
        const distFromEdge = Math.min(y - yStart, yEnd - y);
        const vig = Math.min(1, distFromEdge / 22);
        const wave = Math.sin(x * 0.27 + y * 0.19) * 5;
        data[idx] = Math.max(15, Math.min(255, Math.round(20 + vig * 95 + wave)));
        data[idx + 1] = Math.max(17, Math.min(255, Math.round(23 + vig * 85 + wave)));
        data[idx + 2] = Math.max(22, Math.min(255, Math.round(30 + vig * 105 - wave)));
      } else {
        data[idx] = bg[0];
        data[idx + 1] = bg[1];
        data[idx + 2] = bg[2];
      }
      data[idx + 3] = 255;
    }
  }

  // Exact candidate around dark photo -> MUST NOT trim into the dark vignette!
  const exactCandidate = { x: 0, y: yStart / H, width: 1, height: (yEnd - yStart + 1) / H };
  const refined = refineCropBoxOnOriginalRGBA(data, W, H, exactCandidate, { origBgRgb: [11, 12, 14] });
  assert.equal(refined.refined, false, `dark vignette edge must not be falsely trimmed: ${refined.reasoning}`);

  // Also test detectPhotoBoundsFromRGBA on the same low-contrast dark vignette screenshot
  const local = detectPhotoBoundsFromRGBA(data, W, H);
  assert.equal(local.isSocialScreenshot, true);
  assert.ok(Math.abs(local.cropBox.y - yStart / H) <= 0.02, `expected y ~${yStart / H}, got ${local.cropBox.y}`);
  const localBottom = local.cropBox.y + local.cropBox.height;
  assert.ok(Math.abs(localBottom - (yEnd + 1) / H) <= 0.02, `expected bottom ~${(yEnd + 1) / H}, got ${localBottom}`);
});

test('Hard Case 2: IG Story with overlapping white-outlined comment pill stops cleanly above white stroke', () => {
  const W = 200;
  const H = 400;
  // Tall IG Story photo from y=16..356 (0.04..0.89), with white-outlined "Kirim pesan" pill at y=342..372 overlapping bottom 14px of photo!
  const data = buildMockScreenshotBuffer(W, H, [10, 10, 12], { yStart: 16, yEnd: 356 });
  const pillTopY = 342;
  const pillBottomY = 372;
  const pillLeftX = 14;
  const pillRightX = 148;

  for (let y = pillTopY; y <= pillBottomY; y++) {
    for (let x = pillLeftX; x <= pillRightX; x++) {
      const idx = (y * W + x) * 4;
      const isBorder = y === pillTopY || y === pillTopY + 1 || y === pillBottomY || x === pillLeftX || x === pillRightX;
      if (isBorder) {
        data[idx] = 236;
        data[idx + 1] = 238;
        data[idx + 2] = 242;
      } else {
        // Semi-dark translucent pill interior
        data[idx] = Math.round(data[idx] * 0.45);
        data[idx + 1] = Math.round(data[idx + 1] * 0.45);
        data[idx + 2] = Math.round(data[idx + 2] * 0.45);
      }
      data[idx + 3] = 255;
    }
  }

  // 1. Pre-drag refinement catches the overlapping white pill border when Vision's box extends to y=356
  const visionWithPill = { x: 0, y: 16 / H, width: 1, height: 341 / H };
  const refined = refineCropBoxOnOriginalRGBA(data, W, H, visionWithPill, { origBgRgb: [10, 10, 12] });
  assert.equal(refined.refined, true);
  assert.equal(refined.commentPillSnapped, true);
  const refinedBottomPx = Math.round((refined.cropBox.y + refined.cropBox.height) * H);
  assert.ok(refinedBottomPx <= pillTopY, `expected bottom <= ${pillTopY}, got ${refinedBottomPx}`);
  assert.ok(refinedBottomPx >= pillTopY - 6, `expected tight snap right above pill, got ${refinedBottomPx}`);

  // 2. Local CV detector also stops cleanly above the overlapping white pill border
  const local = detectPhotoBoundsFromRGBA(data, W, H);
  const localBottomPx = Math.round((local.cropBox.y + local.cropBox.height) * H);
  assert.ok(localBottomPx <= pillTopY + 1, `local detector must stop above white pill (${pillTopY}), got ${localBottomPx}`);
});

test('Hard Case 3: Inset floating photo card not filling full screen width isolates all 4 sides cleanly', () => {
  const W = 200;
  const H = 400;
  // Floating card: x=26..173 (0.13..0.87 => w=0.74), y=84..299 (0.21..0.75 => h=0.54)
  const data = buildMockScreenshotBuffer(W, H, [15, 17, 21], {
    xStart: 26,
    xEnd: 173,
    yStart: 84,
    yEnd: 299,
  });

  const local = detectPhotoBoundsFromRGBA(data, W, H);
  assert.equal(local.isSocialScreenshot, true);
  assert.ok(Math.abs(local.cropBox.x - 0.13) <= 0.025, `expected x ~0.13, got ${local.cropBox.x}`);
  assert.ok(Math.abs(local.cropBox.width - 0.74) <= 0.035, `expected width ~0.74, got ${local.cropBox.width}`);
  assert.ok(Math.abs(local.cropBox.y - 0.21) <= 0.025, `expected y ~0.21, got ${local.cropBox.y}`);
  assert.ok(Math.abs(local.cropBox.height - 0.54) <= 0.035, `expected height ~0.54, got ${local.cropBox.height}`);
});

test('Pillar 2 (measureActualCropAgainstOriginalRGBA) confirms aligned crop (zero edits) and measures exact real shift drift', () => {
  const W = 220;
  const H = 400;
  const orig = buildMockScreenshotBuffer(W, H, [11, 12, 14], { yStart: 60, yEnd: 309 });

  // Helper to extract a sub-region of orig (simulating Google Photos' clean post-crop interior)
  const extractRegion = (
    box: { x: number; y: number; width: number; height: number },
    inset: { left: number; top: number; right: number; bottom: number },
    outW: number,
    outH: number,
  ): Uint8ClampedArray => {
    const out = new Uint8ClampedArray(outW * outH * 4);
    const sx = box.x + inset.left * box.width;
    const sy = box.y + inset.top * box.height;
    const sw = box.width * (1 - inset.left - inset.right);
    const sh = box.height * (1 - inset.top - inset.bottom);
    for (let y = 0; y < outH; y++) {
      const oy = Math.min(H - 1, Math.max(0, Math.round((sy + ((y + 0.5) / outH) * sh) * (H - 1))));
      for (let x = 0; x < outW; x++) {
        const ox = Math.min(W - 1, Math.max(0, Math.round((sx + ((x + 0.5) / outW) * sw) * (W - 1))));
        const oi = (oy * W + ox) * 4;
        const di = (y * outW + x) * 4;
        out[di] = orig[oi];
        out[di + 1] = orig[oi + 1];
        out[di + 2] = orig[oi + 2];
        out[di + 3] = 255;
      }
    }
    return out;
  };

  const intended = { x: 0, y: 0.15, width: 1, height: 0.625 };
  const insetNorm = { left: 0.03, top: 0.025, right: 0.03, bottom: 0.025 };

  // Case 1: Stage 1 landed cleanly within 0.5% -> aligned=true, ZERO edgeAdjustments!
  const alignedBox = { x: 0, y: 0.148, width: 1, height: 0.625 };
  const postAligned = extractRegion(alignedBox, insetNorm, 160, 200);
  const resAligned = measureActualCropAgainstOriginalRGBA(orig, W, H, postAligned, 160, 200, intended, { insetNorm });
  assert.equal(resAligned.matched, true);
  assert.equal(resAligned.aligned, true);
  assert.ok(resAligned.ncc >= 0.95, `expected high NCC, got ${resAligned.ncc}`);
  assert.deepEqual(resAligned.edgeAdjustments, { left: 0, top: 0, right: 0, bottom: 0 });

  // Case 2: Stage 1 shifted UP by 3.6% of crop height (y=0.1275 instead of 0.15 -> includes black UI at top & cuts off bottom!)
  const driftedBox = { x: 0, y: 0.1275, width: 1, height: 0.625 };
  const postDrifted = extractRegion(driftedBox, insetNorm, 160, 200);
  const resDrifted = measureActualCropAgainstOriginalRGBA(orig, W, H, postDrifted, 160, 200, intended, { insetNorm });
  assert.equal(resDrifted.matched, true);
  assert.equal(resDrifted.aligned, false);
  assert.ok(resDrifted.ncc >= 0.94, `expected high NCC on shifted match, got ${resDrifted.ncc}`);
  // Expected adjTop = (0.15 - 0.1275) / 0.625 = +0.036; adjBottom = -0.036
  assert.ok(Math.abs(resDrifted.edgeAdjustments.top - 0.036) <= 0.01, `expected top ~+0.036, got ${resDrifted.edgeAdjustments.top}`);
  assert.ok(Math.abs(resDrifted.edgeAdjustments.bottom - -0.036) <= 0.01, `expected bottom ~-0.036, got ${resDrifted.edgeAdjustments.bottom}`);
  assert.equal(resDrifted.shiftPlan.hasShift, true);
  assert.ok(resDrifted.shiftPlan.shiftY >= 0.025, `expected positive shiftY, got ${resDrifted.shiftPlan.shiftY}`);
});

test('Pillar 3 (Do No Harm): fuseDualZoneEvaluations never overrides Vision cropClean=true for a single noisy local edge', () => {
  const singleNoisyLocal = {
    clean: false,
    needsRefine: true,
    overcropped: false,
    undercropped: true,
    suspicious: false,
    residualInside: { top: 0.024, bottom: 0, left: 0, right: 0 },
    overcroppedOutside: { top: 0, bottom: 0, left: 0, right: 0 },
    edgeAdjustments: { left: 0, top: 0.024, right: 0, bottom: 0 },
    edgeConfidence: { left: 0, top: 0.92, right: 0, bottom: 0 },
    edgeUniformity: { top: 0.96, bottom: 0.2, left: 0.2, right: 0.2 },
    outsidePaddingPx: { top: 40, bottom: 40, left: 30, right: 30 },
    shiftSuggestion: decomposeEdgeAdjustmentsToShiftAndResize({ left: 0, top: 0.024, right: 0, bottom: 0 }),
    reasoning: 'Tepi atas seragam.',
  };

  const fused = fuseDualZoneEvaluations(
    { ok: true, cropClean: true, hasAdjustment: false, edgeAdjustments: { left: 0, top: 0, right: 0, bottom: 0 } },
    singleNoisyLocal,
  );
  assert.equal(fused.clean, true);
  assert.equal(fused.hasAdjustment, false);
  assert.deepEqual(fused.edgeAdjustments, { left: 0, top: 0, right: 0, bottom: 0 });
});

test('Regression (real log): detectPhotoBoundsFromRGBA recovers dark indoor photo top (~9% tall) without crossing into header UI', () => {
  const W = 280;
  const H = 623;
  const bg: [number, number, number] = [8, 8, 8];
  const data = new Uint8ClampedArray(W * H * 4);

  // Fill entire dark Instagram UI background
  for (let i = 0; i < W * H; i++) {
    data[i * 4] = bg[0];
    data[i * 4 + 1] = bg[1];
    data[i * 4 + 2] = bg[2];
    data[i * 4 + 3] = 255;
  }

  // Simulated "← Post" header bar at y=42..56, followed by pure flat dark padding at y=57..68
  for (let y = 44; y <= 54; y++) {
    for (let x = 14; x <= 90; x++) {
      const idx = (y * W + x) * 4;
      data[idx] = 210;
      data[idx + 1] = 210;
      data[idx + 2] = 210;
    }
  }

  // Real photo spans y = 69..462 (0.1108 .. 0.7416)
  // Upper dark indoor band y = 69..125 (~9% of height): 78% very dark wall near RGB(12,11,10),
  // plus a blue mirror reflection on the left (x=28..72) and subtle warm hair/head on the right (x=180..248)
  for (let y = 69; y <= 462; y++) {
    for (let x = 0; x < W; x++) {
      const idx = (y * W + x) * 4;
      if (y <= 125) {
        if (x >= 28 && x <= 72) {
          // Blue screen reflection in dark mirror
          data[idx] = 45;
          data[idx + 1] = 85;
          data[idx + 2] = 165;
        } else if (x >= 180 && x <= 248 && y >= 82) {
          // Warm dark hair/head
          data[idx] = 68;
          data[idx + 1] = 44;
          data[idx + 2] = 30;
        } else {
          // Very dark wall/mirror background (close to RGB 8,8,8!)
          const grain = ((x * 7 + y * 5) % 9);
          data[idx] = 11 + grain;
          data[idx + 1] = 10 + (grain >> 1);
          data[idx + 2] = 9 + (grain >> 1);
        }
      } else {
        // Brighter main body of photo
        data[idx] = (70 + ((x * 3 + y * 2) % 150)) & 0xff;
        data[idx + 1] = (55 + ((x * 5 + y) % 140)) & 0xff;
        data[idx + 2] = (45 + ((x * 2 + y * 4) % 155)) & 0xff;
      }
    }
  }

  // Caption text below photo at y=476..505 (after 13px pure flat black UI gap)
  for (let y = 478; y <= 496; y++) {
    for (let x = 14; x <= 140; x++) {
      const idx = (y * W + x) * 4;
      data[idx] = 175;
      data[idx + 1] = 175;
      data[idx + 2] = 175;
    }
  }

  const res = detectPhotoBoundsFromRGBA(data, W, H);
  assert.equal(res.isSocialScreenshot, true);
  assert.ok(res.cropBox.y >= 0.105 && res.cropBox.y <= 0.125, `expected recovered top ~0.111 (not 0.20), got ${res.cropBox.y}`);
  const bottom = res.cropBox.y + res.cropBox.height;
  assert.ok(Math.abs(bottom - 463 / H) <= 0.015, `expected bottom ~0.743, got ${bottom}`);
});

test('Regression (real log): measureActualCropAgainstOriginalRGBA with allowAspectChange accurately measures large single-edge user expansion', () => {
  const W = 280;
  const H = 623;
  // Build textured original photo spanning y=69..462
  const orig = buildMockScreenshotBuffer(W, H, [8, 8, 8], { yStart: 69, yEnd: 462 });

  // Extension initially cropped too low at top (y=0.1951, h=0.5446 => bottom=0.7397)
  const extensionBox = { x: 0, y: 0.1951, width: 1, height: 0.5446 };
  // User manually drags ONLY the top handle up to y=0.111 (height grows +15.4% to 0.6287, bottom & sides unchanged!)
  const trueUserBox = { x: 0, y: 0.111, width: 1, height: 0.6287 };

  // Google Photos renders the user's new crop box at its new aspect ratio (wider height -> aspect 0.715 instead of 0.824)
  const frameW = 288;
  const frameH = 403;
  const insetPx = 7;
  const postW = frameW - insetPx * 2;
  const postH = frameH - insetPx * 2;
  const insetNorm = {
    left: insetPx / frameW,
    top: insetPx / frameH,
    right: insetPx / frameW,
    bottom: insetPx / frameH,
  };

  const post = new Uint8ClampedArray(postW * postH * 4);
  const sx = trueUserBox.x + insetNorm.left * trueUserBox.width;
  const sy = trueUserBox.y + insetNorm.top * trueUserBox.height;
  const sw = trueUserBox.width * (1 - insetNorm.left - insetNorm.right);
  const sh = trueUserBox.height * (1 - insetNorm.top - insetNorm.bottom);
  for (let y = 0; y < postH; y++) {
    const oy = Math.min(H - 1, Math.max(0, Math.round((sy + ((y + 0.5) / postH) * sh) * (H - 1))));
    for (let x = 0; x < postW; x++) {
      const ox = Math.min(W - 1, Math.max(0, Math.round((sx + ((x + 0.5) / postW) * sw) * (W - 1))));
      const oi = (oy * W + ox) * 4;
      const di = (y * postW + x) * 4;
      post[di] = orig[oi];
      post[di + 1] = orig[oi + 1];
      post[di + 2] = orig[oi + 2];
      post[di + 3] = 255;
    }
  }

  const measured = measureActualCropAgainstOriginalRGBA(orig, W, H, post, postW, postH, extensionBox, {
    insetNorm,
    minNcc: 0.72,
    maxSearchMargin: 0.48,
    allowAspectChange: true,
  });

  assert.equal(measured.matched, true);
  assert.ok(measured.ncc >= 0.95, `expected high aspect-aware NCC >= 0.95 (was 0.725 before fix), got ${measured.ncc}`);
  assert.ok(Math.abs(measured.actualBox.y - trueUserBox.y) <= 0.012, `expected user y ~0.111, got ${measured.actualBox.y}`);
  const measuredBottom = measured.actualBox.y + measured.actualBox.height;
  const trueBottom = trueUserBox.y + trueUserBox.height;
  assert.ok(Math.abs(measuredBottom - trueBottom) <= 0.012, `expected user bottom ~${trueBottom.toFixed(3)}, got ${measuredBottom.toFixed(3)}`);
  assert.ok(measured.actualBox.width >= 0.98, `expected full width ~1.0, got ${measured.actualBox.width}`);
});

test('Regression (real log fb_0/fb_1): high-confidence pure vertical shift (~0.85% on IG Story) triggers Stage 2 pan instead of being ignored', () => {
  const W = 280;
  const H = 623;
  // Simulate 9:16 Instagram Story photo spanning y=46..543 (0.0738 .. 0.8716, height=0.799)
  const orig = buildMockScreenshotBuffer(W, H, [0, 0, 0], { yStart: 46, yEnd: 543 });
  const intended = { x: 0, y: 0.073, width: 1, height: 0.799 };
  // Real Pass 1 landed -0.85% too high (y=0.0645, h=0.7995 -> black sliver at top + photo cut at bottom)
  const shiftedPass1 = { x: 0, y: 0.0645, width: 1, height: 0.7995 };
  const insetNorm = { left: 0.025, top: 0.017, right: 0.025, bottom: 0.017 };

  const postW = 216;
  const postH = 389;
  const post = new Uint8ClampedArray(postW * postH * 4);
  const sx = shiftedPass1.x + insetNorm.left * shiftedPass1.width;
  const sy = shiftedPass1.y + insetNorm.top * shiftedPass1.height;
  const sw = shiftedPass1.width * (1 - insetNorm.left - insetNorm.right);
  const sh = shiftedPass1.height * (1 - insetNorm.top - insetNorm.bottom);
  for (let y = 0; y < postH; y++) {
    const oy = Math.min(H - 1, Math.max(0, Math.round((sy + ((y + 0.5) / postH) * sh) * (H - 1))));
    for (let x = 0; x < postW; x++) {
      const ox = Math.min(W - 1, Math.max(0, Math.round((sx + ((x + 0.5) / postW) * sw) * (W - 1))));
      const oi = (oy * W + ox) * 4;
      const di = (y * postW + x) * 4;
      post[di] = orig[oi];
      post[di + 1] = orig[oi + 1];
      post[di + 2] = orig[oi + 2];
      post[di + 3] = 255;
    }
  }

  const res = measureActualCropAgainstOriginalRGBA(orig, W, H, post, postW, postH, intended, {
    insetNorm,
    alignTolerance: 0.014,
    minNcc: 0.86,
  });

  assert.equal(res.matched, true);
  assert.ok(res.ncc >= 0.95, `expected high NCC >= 0.95, got ${res.ncc}`);
  assert.equal(res.aligned, false, '0.85% pure vertical shift with NCC >= 0.95 must trigger Stage 2 pan correction');
  assert.equal(res.shiftPlan.isPureShift, true);
  assert.ok(res.edgeAdjustments.top > 0.006, `expected positive top trim, got ${res.edgeAdjustments.top}`);
  assert.ok(res.edgeAdjustments.bottom < -0.006, `expected negative bottom expand, got ${res.edgeAdjustments.bottom}`);
});

test('Regression v1.16 (fb_1 TikTok 135553): snapCropBoxToStandardAspectRatio refuses to over-crop inside local photo bounds', () => {
  // Exact real values from v1.15.0 log run_mxy4rada_p9i (426x946, aspect 0.4503):
  // Local CV found true photo y=0.0497..0.7780 (aspect 0.618, NOT 2:3),
  // while Vision cut top to y=0.0790..0.7760 (aspect 0.646, within 3.1% of 2:3).
  const visionBox = { x: 0, y: 0.079, width: 1, height: 0.697 };
  const localBox = { x: 0, y: 0.0497, width: 1, height: 0.7283 };
  const snapped = snapCropBoxToStandardAspectRatio(visionBox, 426 / 946, { localCropBox: localBox });

  assert.equal(snapped.snapped, false, 'must NOT shrink inside local photo bounds to chase 2:3');
  assert.equal(snapped.cropBox.y, visionBox.y);
  assert.equal(snapped.cropBox.height, visionBox.height);
});

test('Regression v1.16 (fb_1 TikTok 135553): refineCropBoxOnOriginalRGBA recovers 38px wooden pelmet cut off by Vision on 946px image', () => {
  const W = 213;
  const H = 946;
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (y < 44 || y > 735) {
        // Pure black TikTok status bar / bottom bar (RGB 4,4,4)
        data[i] = 4; data[i + 1] = 4; data[i + 2] = 4;
      } else if (y < 82) {
        // Warm brown wooden pelmet strip above curtains (RGB ~139,89,59 with grain)
        const grain = ((x * 5 + y * 3) % 18) - 9;
        data[i] = Math.min(255, Math.max(0, 139 + grain));
        data[i + 1] = Math.min(255, Math.max(0, 89 + grain));
        data[i + 2] = Math.min(255, Math.max(0, 59 + grain));
      } else {
        // Main interior photo (curtains + window + room)
        data[i] = (65 + ((x * 3 + y * 2) % 160)) & 0xff;
        data[i + 1] = (55 + ((x * 5 + y) % 150)) & 0xff;
        data[i + 2] = (45 + ((x * 2 + y * 4) % 140)) & 0xff;
      }
      data[i + 3] = 255;
    }
  }

  // Vision landed below the wooden pelmet at y=0.079 (row 75); local CV found true top at y=0.0497 (row 47)
  const refined = refineCropBoxOnOriginalRGBA(
    data,
    W,
    H,
    { x: 0, y: 0.079, width: 1, height: 0.697 },
    { origBgRgb: [4, 4, 4], localCropBox: { x: 0, y: 0.0497, width: 1, height: 0.7283 } },
  );

  assert.equal(refined.refined, true);
  assert.ok(refined.snappedEdges.includes('top'), 'top edge must recover the cut-off wooden pelmet');
  assert.ok(
    Math.abs(refined.cropBox.y - 44 / H) <= 0.006,
    `expected top recovered to ~0.0465 (row 44), got ${refined.cropBox.y}`,
  );
});

test('Regression v1.16 (fb_0 TikTok 135307): refineCropBoxOnOriginalRGBA trims thin 2-3px pure-black UI sliver on 946px image', () => {
  const W = 200;
  const H = 946;
  const data = buildMockScreenshotBuffer(W, H, [17, 17, 17], { yStart: 62, yEnd: 699 });
  // Candidate starts 3px too high (row 59 -> inside pure-black status bar) and ends 3px too low (row 702)
  const refined = refineCropBoxOnOriginalRGBA(
    data,
    W,
    H,
    { x: 0, y: 59 / H, width: 1, height: (702 - 59 + 1) / H },
    { origBgRgb: [17, 17, 17] },
  );

  assert.equal(refined.refined, true);
  assert.ok(refined.snappedEdges.includes('top'), '3px pure-black top sliver must be trimmed');
  assert.ok(refined.snappedEdges.includes('bottom'), '3px pure-black bottom sliver must be trimmed');
  assert.ok(Math.abs(refined.cropBox.y - 62 / H) <= 0.002);
  assert.ok(Math.abs(refined.cropBox.y + refined.cropBox.height - 700 / H) <= 0.002);
});

test('Regression v1.16 (fb_2/fb_3 726px viewport): ultra-high-NCC pure shift (~0.55% / 3.5px) triggers Stage 2 pan while <0.3% stays aligned', () => {
  const W = 280;
  const H = 946;
  const orig = buildMockScreenshotBuffer(W, H, [14, 14, 18], { yStart: 75, yEnd: 831 });
  const intended = { x: 0, y: 0.079, width: 1, height: 0.8 };
  const insetNorm = { left: 0.024, top: 0.014, right: 0.024, bottom: 0.014 };

  const samplePost = (box: { x: number; y: number; width: number; height: number }) => {
    const postW = 240;
    const postH = 420;
    const post = new Uint8ClampedArray(postW * postH * 4);
    const sx = box.x + insetNorm.left * box.width;
    const sy = box.y + insetNorm.top * box.height;
    const sw = box.width * (1 - insetNorm.left - insetNorm.right);
    const sh = box.height * (1 - insetNorm.top - insetNorm.bottom);
    for (let y = 0; y < postH; y++) {
      const oy = Math.min(H - 1, Math.max(0, Math.round((sy + ((y + 0.5) / postH) * sh) * (H - 1))));
      for (let x = 0; x < postW; x++) {
        const ox = Math.min(W - 1, Math.max(0, Math.round((sx + ((x + 0.5) / postW) * sw) * (W - 1))));
        const oi = (oy * W + ox) * 4;
        const di = (y * postW + x) * 4;
        post[di] = orig[oi];
        post[di + 1] = orig[oi + 1];
        post[di + 2] = orig[oi + 2];
        post[di + 3] = 255;
      }
    }
    return { post, postW, postH };
  };

  // Case A: Exact fb_2 shift (-0.47% of image = ~0.59% of crop height = 3.5px on 726px viewport!)
  const shifted = samplePost({ x: 0, y: 0.0743, width: 1, height: 0.8 });
  const resShifted = measureActualCropAgainstOriginalRGBA(
    orig,
    W,
    H,
    shifted.post,
    shifted.postW,
    shifted.postH,
    intended,
    { insetNorm, alignTolerance: 0.014, minNcc: 0.86, viewportHeightPx: 726 },
  );
  assert.equal(resShifted.matched, true);
  assert.ok(resShifted.ncc >= 0.97, `expected NCC >= 0.97, got ${resShifted.ncc}`);
  assert.equal(resShifted.aligned, false, '0.59% pure shift on 726px viewport must trigger Stage 2 pan');
  assert.equal(resShifted.shiftPlan.isPureShift, true);
  assert.ok(resShifted.edgeAdjustments.top > 0.004);
  assert.ok(resShifted.edgeAdjustments.bottom < -0.004);

  // Case B: Already aligned within ~1px (0.15%) stays aligned=true with zero edits
  const clean = samplePost({ x: 0, y: 0.078, width: 1, height: 0.8 });
  const resClean = measureActualCropAgainstOriginalRGBA(
    orig,
    W,
    H,
    clean.post,
    clean.postW,
    clean.postH,
    intended,
    { insetNorm, alignTolerance: 0.014, minNcc: 0.86, viewportHeightPx: 726 },
  );
  assert.equal(resClean.matched, true);
  assert.equal(resClean.aligned, true);
  assert.deepEqual(resClean.edgeAdjustments, { left: 0, top: 0, right: 0, bottom: 0 });
});

test('computeVerticalFrameOffsetCompensation calibrates +4px Google Photos handle-vs-frame offset to +3px safely', () => {
  assert.equal(computeVerticalFrameOffsetCompensation(100, 96), 3);
  assert.equal(computeVerticalFrameOffsetCompensation(96, 96), 0);
  assert.equal(computeVerticalFrameOffsetCompensation(106, 100), 4);
  assert.equal(computeVerticalFrameOffsetCompensation(100, null), 0);
  assert.equal(computeVerticalFrameOffsetCompensation(120, 96), 0);
});



