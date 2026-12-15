import test from 'node:test';
import assert from 'node:assert/strict';
import { detectPhotoBoundsFromRGBA } from './cropEngine';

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
