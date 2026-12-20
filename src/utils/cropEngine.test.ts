import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STANDARD_ASPECT_RATIOS,
  computeBidirectionalBRTargetFractions,
  computeBidirectionalTLTargetFractions,
  computeSignedEdgeAdjustmentsFromDualZone,
  decomposeEdgeAdjustmentsToShiftAndResize,
  detectPhotoBoundsFromRGBA,
  fuseDualZoneEvaluations,
  inspectCropInsideAndOutsideRGBA,
  inspectCroppedFrameEdgesRGBA,
  measureEffectiveBottomRightFromAspect,
  measureEffectiveOriginFromAspect,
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

