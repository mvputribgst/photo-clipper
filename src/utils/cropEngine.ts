import type { CropBox } from '../types';

export interface LocalCropAnalysis {
  isSocialScreenshot: boolean;
  cropBox: CropBox;
  theme: 'dark' | 'light';
  confidence: number;
  topBarRatio: number;
  bottomBarRatio: number;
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
    reasoning: isSocialScreenshot
      ? `Terdeteksi bingkai UI tema ${theme === 'dark' ? 'gelap' : 'terang'} (atas ${Math.round(topBarRatio * 100)}%, bawah ${Math.round(bottomBarRatio * 100)}%) dengan area foto utuh di tengah.`
      : 'Tidak ditemukan bilah header/footer seragam khas screenshot postingan media sosial.',
  };
}
