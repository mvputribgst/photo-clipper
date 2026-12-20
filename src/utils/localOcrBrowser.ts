import type { CropBox, Platform } from '../types';
import {
  detectStoriesTrayInStripRGBA,
  parseLocalUsernameFromOcr,
  planLocalUsernameRois,
  type LocalUsernameParseResult,
  type OcrRegionInput,
} from './localUsernameOcr';

interface TesseractWorkerLike {
  setParameters: (params: Record<string, string>) => Promise<unknown>;
  recognize: (image: string | HTMLCanvasElement) => Promise<{
    data: {
      text: string;
      confidence?: number;
      lines?: Array<{
        text: string;
        words?: Array<{ text: string; bbox?: { x0: number; y0: number; x1: number; y1: number } }>;
      }>;
    };
  }>;
  terminate: () => Promise<unknown>;
}

let cachedWorkerPromise: Promise<TesseractWorkerLike> | null = null;

async function getBrowserOcrWorker(): Promise<TesseractWorkerLike> {
  if (!cachedWorkerPromise) {
    cachedWorkerPromise = (async () => {
      const { createWorker, PSM } = await import('tesseract.js');
      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      const worker = await createWorker('eng', 1, {
        workerPath: `${origin}/ocr/worker.min.js`,
        corePath: `${origin}/ocr/tesseract-core-lstm.wasm.js`,
        langPath: `${origin}/ocr`,
        workerBlobURL: false,
        gzip: true,
      });
      await worker.setParameters({
        tessedit_pageseg_mode: PSM.SINGLE_BLOCK,
      });
      return worker as unknown as TesseractWorkerLike;
    })().catch((err) => {
      cachedWorkerPromise = null;
      throw err;
    });
  }
  return cachedWorkerPromise;
}

/**
 * Crops a normalized ROI from `sourceCanvas`, upscales 2.5x, normalizes to crisp
 * dark-text-on-white grayscale (inverting dark-mode headers automatically), and adds padding
 * for high-accuracy offline Tesseract LSTM recognition.
 */
export function buildPreprocessedOcrStripCanvas(
  sourceCanvas: HTMLCanvasElement,
  roi: { x: number; y: number; width: number; height: number },
  theme: 'dark' | 'light',
): HTMLCanvasElement {
  const sw = Math.max(12, Math.round(roi.width * sourceCanvas.width));
  const sh = Math.max(10, Math.round(roi.height * sourceCanvas.height));
  const sx = Math.max(0, Math.min(sourceCanvas.width - sw, Math.round(roi.x * sourceCanvas.width)));
  const sy = Math.max(0, Math.min(sourceCanvas.height - sh, Math.round(roi.y * sourceCanvas.height)));

  const scale = sh < 45 ? 3 : 2.2;
  const pad = 14;
  const dw = Math.round(sw * scale);
  const dh = Math.round(sh * scale);

  const out = document.createElement('canvas');
  out.width = dw + pad * 2;
  out.height = dh + pad * 2;
  const ctx = out.getContext('2d', { willReadFrequently: true });
  if (!ctx) return out;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(sourceCanvas, sx, sy, sw, sh, pad, pad, dw, dh);

  const imgData = ctx.getImageData(pad, pad, dw, dh);
  const d = imgData.data;

  // Measure actual strip background brightness to auto-invert dark headers cleanly
  let lumaSum = 0;
  const pxCount = dw * dh;
  for (let i = 0; i < d.length; i += 16) {
    lumaSum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  }
  const meanLuma = lumaSum / Math.max(1, pxCount / 4);
  const shouldInvert = theme === 'dark' || meanLuma < 125;

  for (let i = 0; i < d.length; i += 4) {
    let luma = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    if (shouldInvert) luma = 255 - luma;
    // Gentle contrast boost so grey/white mobile usernames become crisp dark ink on white
    const stretched = Math.max(0, Math.min(255, (luma - 128) * 1.45 + 135));
    d[i] = stretched;
    d[i + 1] = stretched;
    d[i + 2] = stretched;
    d[i + 3] = 255;
  }
  ctx.putImageData(imgData, pad, pad);
  return out;
}

/**
 * Runs 100% offline post-anchored username OCR directly in the browser on the simulator canvas.
 */
export async function detectUsernameLocallyFromCanvas(
  canvas: HTMLCanvasElement,
  cropBox: CropBox,
  options: {
    theme: 'dark' | 'light';
    bgRgb: [number, number, number];
    platformHint?: Platform;
  },
): Promise<LocalUsernameParseResult & { durationMs: number }> {
  const startedAt = performance.now();
  const rois = planLocalUsernameRois(cropBox);
  if (rois.length === 0) {
    return {
      found: false,
      platform: 'unknown',
      accountName: '',
      formattedDescription: '',
      source: 'none',
      rejectedStoriesTray: false,
      confidence: 0,
      reasoning: 'Tidak ada zona header atau caption di sekitar foto (foto penuh / mode Clear).',
      durationMs: Math.round(performance.now() - startedAt),
    };
  }

  const worker = await getBrowserOcrWorker();
  const srcCtx = canvas.getContext('2d', { willReadFrequently: true });
  const regionInputs: OcrRegionInput[] = [];

  for (const roi of rois) {
    let storiesTrayDetected = false;
    if (
      (roi.zone === 'post_header' || roi.zone === 'tweet_header') &&
      srcCtx &&
      roi.fullStripY != null &&
      roi.fullStripHeight != null
    ) {
      const sy = Math.max(0, Math.round(roi.fullStripY * canvas.height));
      const sh = Math.max(10, Math.min(canvas.height - sy, Math.round(roi.fullStripHeight * canvas.height)));
      if (sh >= 10 && canvas.width >= 60) {
        const stripData = srcCtx.getImageData(0, sy, canvas.width, sh);
        const trayCheck = detectStoriesTrayInStripRGBA(
          stripData.data,
          canvas.width,
          sh,
          options.bgRgb,
        );
        storiesTrayDetected = trayCheck.isStoriesTray;
      }
    }

    if (storiesTrayDetected) {
      regionInputs.push({
        zone: roi.zone,
        text: '',
        storiesTrayDetected: true,
      });
      continue;
    }

    // Tinder & TikTok bottom-left card overlays draw white text over a dark gradient scrim
    const effectiveTheme = roi.zone === 'card_overlay_bottom' ? 'dark' : options.theme;
    const prepCanvas = buildPreprocessedOcrStripCanvas(canvas, roi, effectiveTheme);
    const ocrRes = await worker.recognize(prepCanvas);
    regionInputs.push({
      zone: roi.zone,
      text: ocrRes.data.text || '',
      lines: ocrRes.data.lines?.map((l) => ({
        text: l.text,
        words: l.words?.map((w) => ({ text: w.text, bbox: w.bbox })),
      })),
      stripWidth: prepCanvas.width,
      confidence: ocrRes.data.confidence,
    });

    // Early exit when post_header or tweet_header already yields a confident result!
    if (roi.zone === 'post_header' || roi.zone === 'tweet_header') {
      const probe = parseLocalUsernameFromOcr(regionInputs, { platformHint: options.platformHint });
      if (probe.found && probe.confidence >= 0.84) {
        return {
          ...probe,
          durationMs: Math.round(performance.now() - startedAt),
        };
      }
    }
  }

  const parsed = parseLocalUsernameFromOcr(regionInputs, { platformHint: options.platformHint });
  return {
    ...parsed,
    durationMs: Math.round(performance.now() - startedAt),
  };
}
