import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STANDARD_ASPECT_RATIOS,
  detectPhotoBoundsFromRGBA,
  inspectCroppedFrameEdgesRGBA,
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

