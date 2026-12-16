import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type, ThinkingLevel } from '@google/genai';
import { DEFAULT_EXTENSION_API_URL, EXTENSION_VERSION } from './src/utils/extensionBuilder.ts';
import { buildExtensionZipBuffer } from './src/utils/extensionZip.ts';
import { formatPhotoDescription, validateCropBox } from './src/utils/formatter.ts';
import type { CropBox, Platform, ShortcutBinding } from './src/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ALLOWED_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_BASE64_LENGTH = 7_500_000; // ~5.5MB binary

function createGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.use(express.json({ limit: '8mb' }));

  // Allow requests from installed Chrome/Brave extensions to the analysis & health routes
  // Note: Brave is Chromium-based and sends chrome-extension:// origins; brave-extension:// is included defensively.
  app.use(['/api/analyze-screenshot', '/api/health'], (req, res, next) => {
    const origin = req.headers.origin;
    if (
      origin &&
      (origin.startsWith('chrome-extension://') ||
        origin.startsWith('brave-extension://') ||
        origin.startsWith('http://localhost:'))
    ) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.get('/api/health', (_req, res) => {
    const hasGeminiKey = Boolean(
      process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY',
    );
    res.status(200).json({
      ok: true,
      service: 'PhotoClipper',
      version: EXTENSION_VERSION,
      geminiConfigured: hasGeminiKey,
      timestamp: new Date().toISOString(),
    });
  });

  /**
   * POST /api/analyze-screenshot
   * Server-side Gemini Vision analyzer (`gemini-4-hydrogen`) that detects:
   * - platform ('instagram' | 'facebook' | 'unknown')
   * - accountName / username
   * - normalized cropBox { x, y, width, height } tightly around the embedded photo only
   */
  app.post('/api/analyze-screenshot', async (req, res) => {
    const reqStartedAt = Date.now();
    const attemptTraces: Array<{
      model: string;
      attempt: number;
      durationMs: number;
      ok: boolean;
      error?: string;
    }> = [];
    let safeMode: 'crop_and_describe' | 'crop_only' | 'describe_only' | 'verify_crop' = 'crop_and_describe';
    let payloadBytes = 0;

    try {
      const { imageBase64, mimeType, mode } = req.body ?? {};
      safeMode =
        mode === 'crop_only' || mode === 'describe_only' || mode === 'verify_crop'
          ? mode
          : 'crop_and_describe';

      if (typeof imageBase64 !== 'string' || imageBase64.length < 64) {
        res.status(400).json({
          code: 'ERR_NO_PHOTO_ELEMENT',
          error: 'Data gambar base64 tidak valid atau kosong.',
        });
        return;
      }
      if (imageBase64.length > MAX_BASE64_LENGTH) {
        res.status(413).json({
          code: 'ERR_CROP_BOUNDS_INVALID',
          error: 'Ukuran screenshot terlalu besar (maksimal 5 MB).',
        });
        return;
      }

      const safeMime = typeof mimeType === 'string' && ALLOWED_MIME_TYPES.has(mimeType)
        ? mimeType
        : 'image/jpeg';

      const cleanBase64 = imageBase64.replace(/^data:image\/[a-z+]+;base64,/i, '');
      payloadBytes = Math.round((cleanBase64.length * 3) / 4);

      const ai = createGeminiClient();
      if (!ai) {
        res.status(503).json({
          code: 'ERR_NETWORK_API',
          error: 'GEMINI_API_KEY belum terkonfigurasi di server. Gunakan mode Deteksi Lokal Cepat atau atur Secrets.',
        });
        return;
      }

      // Fast-first strategy across all modes:
      // - gemini-3.5-flash-lite (MINIMAL) responds in ~2-4s and handles OCR + crop bounding boxes cleanly; 2 retries absorb brief 503 spikes
      // - gemini-4-hydrogen (LOW — MINIMAL returns HTTP 400 on Gemini 4) acts as secondary fallback
      const visionModels = [
        { model: 'gemini-3.5-flash-lite', thinkingLevel: ThinkingLevel.MINIMAL, retries: 2, timeoutMs: 9500 },
        { model: 'gemini-4-hydrogen', thinkingLevel: ThinkingLevel.LOW, retries: 1, timeoutMs: 14000 },
      ];

      const isAuthConfigError = (err: unknown): boolean => {
        const text = err instanceof Error ? err.message : String(err ?? '');
        const status = (err as { status?: number; code?: number })?.status ??
          (err as { status?: number; code?: number })?.code;
        return status === 401 || status === 403 || /API_KEY_INVALID|PERMISSION_DENIED/i.test(text);
      };

      const isTransientError = (err: unknown): boolean => {
        const text = err instanceof Error ? err.message : String(err ?? '');
        const status = (err as { status?: number; code?: number })?.status ??
          (err as { status?: number; code?: number })?.code;
        return (
          status === 503 ||
          status === 429 ||
          status === 500 ||
          status === 504 ||
          /503|429|504|UNAVAILABLE|RESOURCE_EXHAUSTED|DEADLINE_EXCEEDED|TIMEOUT|high demand|overloaded|try again later/i.test(text)
        );
      };

      const withTimeout = <T,>(promise: Promise<T>, ms: number, label: string): Promise<T> =>
        new Promise<T>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(`TIMEOUT: ${label} melebihi ${Math.round(ms / 1000)} detik`)), ms);
          promise.then(
            (val) => { clearTimeout(timer); resolve(val); },
            (err) => { clearTimeout(timer); reject(err); },
          );
        });

      const promptText =
        safeMode === 'verify_crop'
          ? 'Gambar ini adalah HASIL CROP TAHAP 1 dari sebuah screenshot. Tugas Anda adalah VERIFIKASI VISUAL ketat pada keempat tepi gambar (atas, bawah, kiri, kanan).\n' +
            'Periksa apakah MASIH ADA sisa antarmuka aplikasi (strip hitam/putih tipis, sisa header/username, ikon like/komentar, garis pembatas, teks caption, atau bilah hitam letterbox) yang tertinggal di tepi gambar.\n' +
            '- Jika keempat tepi SUDAH BERSIH berisi foto utuh (jangan memotong objek atau latar alami foto!), isi cropClean=true dan ymin=0, xmin=0, ymax=1000, xmax=1000.\n' +
            '- Jika MASIH ADA sisa bilah/UI di satu atau lebih tepi, isi cropClean=false dan berikan kotak batas ketat [ymin, xmin, ymax, xmax] dalam skala 0..1000 yang hanya menyisakan foto murni tanpa sisa UI.\n' +
            'Isi platform="other", accountName="", confidence (0..1), dan reasoning singkat Bahasa Indonesia.'
          : safeMode === 'crop_only'
            ? 'Analisis screenshot ini (bisa dari aplikasi apa saja: Instagram, Facebook, TikTok, Story, Reels, X/Twitter, Threads, WhatsApp, Pinterest, galeri, atau web). ' +
              'Tugas utama Anda: deteksi kotak batas (bounding box) tepat di sekeliling area FOTO/GAMBAR utama saja — buang status bar HP, header aplikasi, tombol reaksi/like/komentar, teks caption, dan bilah navigasi bawah. Jangan sisakan garis hitam/putih tipis di tepi atas atau bawah foto (foto umumnya berasio standar seperti 3:4, 4:5, 1:1, 4:3, 3:2, 16:9, atau 9:16).\n' +
              'PENTING: Berikan koordinat dalam skala bilangan bulat 0 sampai 1000 (0 = tepi paling kiri/atas, 1000 = tepi paling kanan/bawah):\n' +
              '- ymin (tepi atas foto, 0..1000)\n' +
              '- xmin (tepi kiri foto, 0..1000)\n' +
              '- ymax (tepi bawah foto, 0..1000, HARUS lebih besar dari ymin minimal 150)\n' +
              '- xmax (tepi kanan foto, 0..1000, HARUS lebih besar dari xmin minimal 150)\n' +
              'Contoh: jika foto berada di tengah layar dengan header atas 16% dan footer bawah 24%, maka ymin=160, xmin=0, ymax=760, xmax=1000.\n' +
              'Isi juga platform ("instagram", "facebook", atau "other"), sourceApp (nama aplikasi seperti "tiktok", "instagram_story", "x", "whatsapp", dll), accountName jika terlihat (boleh kosong), dan alasan singkat dalam Bahasa Indonesia.'
            : 'Analisis gambar ini. Tentukan apakah ini screenshot postingan Instagram atau Facebook (atau aplikasi lain / bukan screenshot).\n' +
              '1. Identifikasi platform ("instagram", "facebook", atau "unknown"). Jika bukan screenshot sosmed IG/FB, isi "unknown".\n' +
              '2. Baca persis username (untuk Instagram, tanpa @) atau nama akun/halaman (untuk Facebook) dari header postingan.\n' +
              '3. Deteksi kotak batas (bounding box) tepat di sekeliling area FOTO utama saja (buang status bar, header akun, tombol like/komentar, caption, dan bilah navigasi bawah). Jangan sisakan strip latar gelap/terang tipis di tepi atas atau bawah foto (foto umumnya mengikuti rasio standar seperti 3:4, 4:5, 1:1, 4:3, 3:2, 16:9, atau 9:16).\n' +
              'PENTING: Berikan koordinat dalam skala bilangan bulat 0 sampai 1000 (0 = tepi paling kiri/atas, 1000 = tepi paling kanan/bawah):\n' +
              '- ymin (tepi atas foto, 0..1000)\n' +
              '- xmin (tepi kiri foto, 0..1000)\n' +
              '- ymax (tepi bawah foto, 0..1000, HARUS lebih besar dari ymin minimal 150)\n' +
              '- xmax (tepi kanan foto, 0..1000, HARUS lebih besar dari xmin minimal 150)\n' +
              'Contoh: jika foto berada di tengah layar dengan header atas 16% dan footer bawah 24%, maka ymin=160, xmin=0, ymax=760, xmax=1000.\n' +
              'Berikan alasan singkat dalam Bahasa Indonesia.';

      const responseSchema = {
        type: Type.OBJECT,
        properties: {
          platform: {
            type: Type.STRING,
            description: 'instagram, facebook, other, or unknown',
          },
          sourceApp: {
            type: Type.STRING,
            description: 'Detected app name e.g. instagram, facebook, tiktok, instagram_story, x, whatsapp, gallery',
          },
          accountName: {
            type: Type.STRING,
            description: 'Instagram username (without @) or Facebook account/page name, empty string if none',
          },
          cropClean: {
            type: Type.BOOLEAN,
            description: 'Only for verify_crop mode: true if cropped image has zero leftover UI bars/margins on all 4 edges',
          },
          ymin: { type: Type.NUMBER, description: 'Top edge of photo in 0..1000 scale' },
          xmin: { type: Type.NUMBER, description: 'Left edge of photo in 0..1000 scale' },
          ymax: { type: Type.NUMBER, description: 'Bottom edge of photo in 0..1000 scale (must be > ymin)' },
          xmax: { type: Type.NUMBER, description: 'Right edge of photo in 0..1000 scale (must be > xmin)' },
          confidence: { type: Type.NUMBER, description: 'Confidence 0..1' },
          reasoning: { type: Type.STRING, description: 'Short explanation in Bahasa Indonesia' },
        },
        required: ['platform', 'accountName', 'ymin', 'xmin', 'ymax', 'xmax', 'confidence', 'reasoning'],
      };

      let response: Awaited<ReturnType<typeof ai.models.generateContent>> | null = null;
      let modelUsed = visionModels[0].model;
      let lastUpstreamErr: unknown = null;

      for (const candidate of visionModels) {
        for (let attempt = 1; attempt <= candidate.retries; attempt++) {
          const attemptStartedAt = Date.now();
          try {
            response = await withTimeout(
              ai.models.generateContent({
                model: candidate.model,
                contents: {
                  parts: [
                    {
                      inlineData: {
                        mimeType: safeMime,
                        data: cleanBase64,
                      },
                    },
                    { text: promptText },
                  ],
                },
                config: {
                  thinkingConfig: { thinkingLevel: candidate.thinkingLevel },
                  responseMimeType: 'application/json',
                  responseSchema,
                },
              }),
              candidate.timeoutMs,
              candidate.model,
            );
            modelUsed = candidate.model;
            attemptTraces.push({
              model: candidate.model,
              attempt,
              durationMs: Date.now() - attemptStartedAt,
              ok: true,
            });
            break;
          } catch (err) {
            lastUpstreamErr = err;
            attemptTraces.push({
              model: candidate.model,
              attempt,
              durationMs: Date.now() - attemptStartedAt,
              ok: false,
              error: err instanceof Error ? err.message.slice(0, 220) : String(err).slice(0, 220),
            });
            if (isAuthConfigError(err)) {
              throw err;
            }
            if (!isTransientError(err)) {
              // Skip remaining retries on this model, but allow fallback to the next candidate model
              break;
            }
            if (attempt < candidate.retries) {
              await new Promise((r) => setTimeout(r, 700 * attempt));
            }
          }
        }
        if (response) break;
      }

      const buildServerTiming = () => ({
        serverVersion: EXTENSION_VERSION,
        mode: safeMode,
        payloadBytes,
        totalMs: Date.now() - reqStartedAt,
        attempts: attemptTraces,
      });

      if (!response) {
        throw lastUpstreamErr ?? new Error('Model Vision sedang sibuk sementara (503).');
      }

      const rawText = (response.text ?? '').trim();
      if (!rawText) {
        res.status(502).json({
          code: 'ERR_NETWORK_API',
          error: 'Model Vision tidak mengembalikan hasil JSON.',
          serverTiming: buildServerTiming(),
        });
        return;
      }

      const parsed = JSON.parse(rawText) as {
        platform?: string;
        sourceApp?: string;
        accountName?: string;
        cropClean?: boolean;
        ymin?: number;
        xmin?: number;
        ymax?: number;
        xmax?: number;
        confidence?: number;
        reasoning?: string;
      };

      // Convert Gemini 0..1000 (or accidental 0..1) [ymin, xmin, ymax, xmax] cleanly into normalized 0..1 CropBox
      const rawYmin = Number(parsed.ymin ?? 0);
      const rawXmin = Number(parsed.xmin ?? 0);
      const rawYmax = Number(parsed.ymax ?? 1000);
      const rawXmax = Number(parsed.xmax ?? 1000);
      const isUnitScale = Math.max(rawYmin, rawXmin, rawYmax, rawXmax) <= 1.05;
      const scale = isUnitScale ? 1 : 1000;

      const y1 = Math.max(0, Math.min(1, rawYmin / scale));
      const x1 = Math.max(0, Math.min(1, rawXmin / scale));
      const y2 = Math.max(0, Math.min(1, rawYmax / scale));
      const x2 = Math.max(0, Math.min(1, rawXmax / scale));

      const cropBox: CropBox = {
        x: Number(Math.min(x1, x2).toFixed(4)),
        y: Number(Math.min(y1, y2).toFixed(4)),
        width: Number(Math.abs(x2 - x1).toFixed(4)),
        height: Number(Math.abs(y2 - y1).toFixed(4)),
      };
      const rawVisionBox = { ymin: rawYmin, xmin: rawXmin, ymax: rawYmax, xmax: rawXmax, scale };

      const platform: Platform =
        parsed.platform === 'instagram' || parsed.platform === 'facebook'
          ? parsed.platform
          : 'unknown';

      const boxCheck = validateCropBox(cropBox);

      // Post-crop visual verification mode: inspects an already-cropped image for leftover edge bars
      if (safeMode === 'verify_crop') {
        const trimLeft = cropBox.x;
        const trimTop = cropBox.y;
        const trimRight = Math.max(0, 1 - (cropBox.x + cropBox.width));
        const trimBottom = Math.max(0, 1 - (cropBox.y + cropBox.height));
        const maxSideTrim = Math.max(trimLeft, trimTop, trimRight, trimBottom);
        const isVisuallyClean =
          parsed.cropClean === true ||
          maxSideTrim < 0.012 ||
          (cropBox.width >= 0.985 && cropBox.height >= 0.985);
        const safeRefinement =
          !isVisuallyClean &&
          boxCheck.valid &&
          cropBox.width >= 0.68 &&
          cropBox.height >= 0.68 &&
          maxSideTrim <= 0.22;

        res.status(200).json({
          platform: 'unknown',
          sourceApp: 'verify_crop',
          accountName: '',
          formattedDescription: '',
          cropClean: isVisuallyClean,
          cropBox: safeRefinement ? boxCheck.clamped : { x: 0, y: 0, width: 1, height: 1 },
          cropBoxValid: safeRefinement,
          rawVisionBox,
          confidence: Math.max(0, Math.min(1, Number(parsed.confidence ?? 0.85))),
          engineUsed: 'gemini',
          modelUsed,
          serverTiming: buildServerTiming(),
          reasoning:
            parsed.reasoning ||
            (isVisuallyClean
              ? 'Verifikasi visual: hasil crop sudah bersih.'
              : 'Verifikasi visual: ditemukan sisa tepi UI yang perlu dirapikan.'),
        });
        return;
      }

      // In crop_only mode, ANY app screenshot is accepted as long as we have a valid photo cropBox
      if (safeMode === 'crop_only') {
        if (!boxCheck.valid) {
          res.status(200).json({
            platform,
            sourceApp: parsed.sourceApp || parsed.platform || 'other',
            accountName: '',
            formattedDescription: '',
            cropBox: null,
            cropBoxValid: false,
            cropBoxError: boxCheck.error.detail,
            rawVisionBox,
            confidence: Math.max(0, Math.min(1, Number(parsed.confidence ?? 0.5))),
            engineUsed: 'gemini',
            modelUsed,
            serverTiming: buildServerTiming(),
            reasoning: parsed.reasoning || 'Batas foto tidak valid dari Vision; akan memakai deteksi lokal.',
          });
          return;
        }

        res.status(200).json({
          platform,
          sourceApp: parsed.sourceApp || parsed.platform || 'other',
          accountName: '',
          formattedDescription: '',
          cropBox: boxCheck.clamped,
          cropBoxValid: true,
          rawVisionBox,
          confidence: Math.max(0, Math.min(1, Number(parsed.confidence ?? 0.9))),
          engineUsed: 'gemini',
          modelUsed,
          serverTiming: buildServerTiming(),
          reasoning: parsed.reasoning || 'Area foto berhasil dideteksi untuk mode Crop Saja.',
        });
        return;
      }

      if (platform === 'unknown') {
        res.status(200).json({
          platform: 'unknown',
          sourceApp: parsed.sourceApp || 'unknown',
          accountName: '',
          formattedDescription: '',
          cropBox: boxCheck.valid ? boxCheck.clamped : null,
          cropBoxValid: boxCheck.valid,
          rawVisionBox,
          confidence: Number(parsed.confidence ?? 0.1),
          engineUsed: 'gemini',
          modelUsed,
          serverTiming: buildServerTiming(),
          reasoning: parsed.reasoning || 'Gambar tidak terdeteksi sebagai screenshot Instagram atau Facebook.',
        });
        return;
      }

      const descCheck = formatPhotoDescription(platform, parsed.accountName ?? '');

      // Never discard a valid username/description just because the Vision cropBox was out of bounds!
      // The client will write the description AND fall back to the local pixel-border cropBox.
      res.status(200).json({
        platform,
        sourceApp: parsed.sourceApp || platform,
        accountName: descCheck.ok ? descCheck.cleanAccount : (parsed.accountName ?? ''),
        formattedDescription: descCheck.ok ? descCheck.text : '',
        cropBox: boxCheck.valid ? boxCheck.clamped : null,
        cropBoxValid: boxCheck.valid,
        cropBoxError: boxCheck.valid ? undefined : boxCheck.error.detail,
        rawVisionBox,
        confidence: Math.max(0, Math.min(1, Number(parsed.confidence ?? 0.9))),
        engineUsed: 'gemini',
        modelUsed,
        serverTiming: buildServerTiming(),
        reasoning: parsed.reasoning || 'Analisis Gemini Vision berhasil.',
      });
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : 'Terjadi kesalahan saat menganalisis screenshot.';
      const isOverloaded = /503|UNAVAILABLE|high demand|overloaded/i.test(rawMsg);
      const isRateLimited = /429|RESOURCE_EXHAUSTED/i.test(rawMsg);
      const isTimedOut = /TIMEOUT|DEADLINE_EXCEEDED/i.test(rawMsg);
      const statusCode = isOverloaded ? 503 : isRateLimited ? 429 : isTimedOut ? 504 : 500;
      const friendlyMsg = isOverloaded
        ? 'Server AI Google sedang mengalami lonjakan trafik sementara (HTTP 503). Silakan coba klik ulang dalam beberapa detik.'
        : isRateLimited
          ? 'Batas kuota permintaan AI sementara tercapai (HTTP 429). Tunggu sebentar lalu coba lagi.'
          : isTimedOut
            ? 'Model AI tidak merespons tepat waktu (HTTP 504). Silakan coba ulang.'
            : rawMsg;

      res.status(statusCode).json({
        code: 'ERR_NETWORK_API',
        error: friendlyMsg,
        serverTiming: {
          serverVersion: EXTENSION_VERSION,
          mode: safeMode,
          payloadBytes,
          totalMs: Date.now() - reqStartedAt,
          attempts: attemptTraces,
        },
      });
    }
  });

  /**
   * POST /api/extension/download
   * Packages the complete Chrome/Brave MV3 extension with the user's custom shortcuts into a .zip
   */
  app.post('/api/extension/download', async (req, res) => {
    try {
      const { shortcuts, apiBaseUrl } = (req.body ?? {}) as {
        shortcuts?: ShortcutBinding[];
        apiBaseUrl?: string;
      };

      const safeShortcuts = Array.isArray(shortcuts)
        ? shortcuts.filter(
            (s) =>
              s &&
              typeof s.id === 'string' &&
              typeof s.combo === 'string' &&
              s.combo.length <= 32,
          )
        : undefined;

      const requestedUrl = typeof apiBaseUrl === 'string' ? apiBaseUrl.trim() : '';
      const isEphemeralPreview = /https:\/\/ais-(dev|pre)-/i.test(requestedUrl);
      const effectiveApiUrl =
        requestedUrl && !isEphemeralPreview ? requestedUrl : DEFAULT_EXTENSION_API_URL;

      const { buffer, fileName } = await buildExtensionZipBuffer({
        shortcuts: safeShortcuts,
        apiBaseUrl: effectiveApiUrl,
      });

      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.setHeader('Content-Length', String(buffer.length));
      res.send(buffer);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Gagal membuat paket ZIP ekstensi.',
      });
    }
  });

  // Mount Vite middleware in development or static dist/ in production
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`PhotoClipper server running on http://localhost:${PORT}`);
  });
}

startServer();
