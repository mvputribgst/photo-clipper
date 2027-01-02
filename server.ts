import 'dotenv/config';
import crypto from 'node:crypto';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type, ThinkingLevel } from '@google/genai';
import { DEFAULT_EXTENSION_API_URL, EXTENSION_VERSION } from './src/utils/extensionBuilder.ts';
import { buildExtensionZipBuffer } from './src/utils/extensionZip.ts';
import { computeSignedEdgeAdjustmentsFromDualZone } from './src/utils/cropEngine.ts';
import {
  buildVisionPromptFileNameHint,
  parsePlatformHintFromFileName,
  type FileNamePlatformHint,
} from './src/utils/filenameHint.ts';
import { formatPhotoDescription, validateCropBox } from './src/utils/formatter.ts';
import { normalizeAndScrubIngestEntry } from './src/utils/logPrivacy.ts';
import {
  computeServerLogSummary,
  getExtensionLogByIdFromFirestore,
  listExtensionLogsFromFirestore,
  writeExtensionLogToFirestore,
} from './src/utils/firestoreRestStore.ts';
import type { CropBox, Platform, ShortcutBinding } from './src/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ALLOWED_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_BASE64_LENGTH = 7_500_000; // ~5.5MB binary

function createGeminiClient(overrideKey?: string): GoogleGenAI | null {
  const apiKey = (overrideKey !== undefined ? overrideKey : process.env.GEMINI_API_KEY || '').trim();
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

export interface ServerAppOptions {
  /** Override log token lookup (defaults to process.env.PHOTOCLIPPER_LOG_TOKEN). */
  getLogToken?: () => string;
  /** Override Gemini API key lookup (defaults to process.env.GEMINI_API_KEY). */
  getGeminiApiKey?: () => string;
  /** Override Firestore log persistence for isolated tests. */
  logStore?: {
    write: typeof writeExtensionLogToFirestore;
    list: typeof listExtensionLogsFromFirestore;
    getById: typeof getExtensionLogByIdFromFirestore;
  };
  /** Mount Vite dev middleware or static dist/ (defaults to true in startServer, false in tests). */
  mountFrontend?: boolean;
}

export async function createApp(options: ServerAppOptions = {}): Promise<express.Express> {
  const app = express();
  const logStore = options.logStore ?? {
    write: writeExtensionLogToFirestore,
    list: listExtensionLogsFromFirestore,
    getById: getExtensionLogByIdFromFirestore,
  };

  app.use(express.json({ limit: '8mb' }));

  // Allow requests from installed Chrome/Brave extensions to the analysis, health, and log API routes
  // Note: Brave is Chromium-based and sends chrome-extension:// origins; brave-extension:// is included defensively.
  app.use(['/api/analyze-screenshot', '/api/health', '/api/logs'], (req, res, next) => {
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
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-PhotoClipper-Token');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  function getConfiguredLogToken(): string {
    if (options.getLogToken) return options.getLogToken().trim();
    return (process.env.PHOTOCLIPPER_LOG_TOKEN || '').trim();
  }

  function hasConfiguredGeminiKey(): boolean {
    const key = options.getGeminiApiKey
      ? options.getGeminiApiKey().trim()
      : (process.env.GEMINI_API_KEY || '').trim();
    return Boolean(key && key !== 'MY_GEMINI_API_KEY');
  }

  function verifyLogIngestAuth(req: express.Request): { ok: true } | { ok: false; status: number; error: string } {
    const configured = getConfiguredLogToken();
    if (!configured) {
      // Allow extension / localhost / same-origin calls during preview before PHOTOCLIPPER_LOG_TOKEN is configured
      const origin = String(req.headers.origin || '');
      const allowedOrigin =
        !origin ||
        origin.startsWith('chrome-extension://') ||
        origin.startsWith('brave-extension://') ||
        origin.startsWith('http://localhost:') ||
        origin.startsWith('https://');
      if (!allowedOrigin) {
        return { ok: false, status: 403, error: 'Origin tidak diizinkan.' };
      }
      return { ok: true };
    }

    const supplied = String(req.headers['x-photoclipper-token'] || '').trim();
    if (!supplied) {
      return { ok: false, status: 401, error: 'Token sinkronisasi tidak ditemukan.' };
    }
    const a = Buffer.from(configured, 'utf8');
    const b = Buffer.from(supplied, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { ok: false, status: 401, error: 'Token sinkronisasi tidak cocok.' };
    }
    return { ok: true };
  }

  // Serve local Tesseract.js offline assets for the web simulator (zero external CDN calls)
  const ocrAssetMap: Record<string, { filePath: string; contentType: string }> = {
    '/ocr/tesseract.min.js': {
      filePath: path.join(__dirname, 'node_modules/tesseract.js/dist/tesseract.min.js'),
      contentType: 'application/javascript; charset=utf-8',
    },
    '/ocr/worker.min.js': {
      filePath: path.join(__dirname, 'node_modules/tesseract.js/dist/worker.min.js'),
      contentType: 'application/javascript; charset=utf-8',
    },
    '/ocr/tesseract-core-lstm.wasm.js': {
      filePath: path.join(__dirname, 'node_modules/tesseract.js-core/tesseract-core-lstm.wasm.js'),
      contentType: 'application/javascript; charset=utf-8',
    },
    '/ocr/eng.traineddata.gz': {
      filePath: path.join(__dirname, 'node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz'),
      contentType: 'application/octet-stream',
    },
  };
  for (const [routePath, asset] of Object.entries(ocrAssetMap)) {
    app.get(routePath, (_req, res) => {
      res.setHeader('Content-Type', asset.contentType);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.sendFile(asset.filePath);
    });
  }

  app.get('/api/health', (_req, res) => {
    res.status(200).json({
      ok: true,
      service: 'PhotoClipper',
      version: EXTENSION_VERSION,
      geminiConfigured: hasConfiguredGeminiKey(),
      logTokenConfigured: Boolean(getConfiguredLogToken()),
      serverLogApiReady: true,
      timestamp: new Date().toISOString(),
    });
  });

  /**
   * POST /api/logs/test-connection
   * Lightweight check for the extension Options panel without inserting dummy logs.
   */
  app.post('/api/logs/test-connection', (req, res) => {
    const authCheck = verifyLogIngestAuth(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ ok: false, error: authCheck.error });
      return;
    }
    res.status(200).json({
      ok: true,
      service: 'PhotoClipper Log API',
      version: EXTENSION_VERSION,
      tokenEnforced: Boolean(getConfiguredLogToken()),
      timestamp: new Date().toISOString(),
    });
  });

  /**
   * POST /api/logs/ingest
   * Receives tiered, privacy-scrubbed logs from the Chrome/Brave extension, runs Layer-2
   * server-side privacy scrubbing & schema validation, and persists to Firestore.
   */
  app.post('/api/logs/ingest', async (req, res) => {
    const authCheck = verifyLogIngestAuth(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ ok: false, error: authCheck.error });
      return;
    }

    try {
      const body = req.body as { entries?: unknown[] } | Record<string, unknown> | undefined;
      const rawItems: unknown[] =
        body && Array.isArray((body as { entries?: unknown[] }).entries)
          ? (body as { entries: unknown[] }).entries
          : body && typeof body === 'object'
            ? [body]
            : [];

      if (rawItems.length === 0) {
        res.status(400).json({ ok: false, error: 'Payload tidak berisi entri log.' });
        return;
      }
      if (rawItems.length > 25) {
        res.status(400).json({ ok: false, error: 'Maksimal 25 entri log per pengiriman.' });
        return;
      }

      let accepted = 0;
      let duplicates = 0;
      const rejected: Array<{ index: number; error: string }> = [];
      const ids: string[] = [];

      for (let i = 0; i < rawItems.length; i++) {
        const normalized = normalizeAndScrubIngestEntry(rawItems[i]);
        if (!normalized.ok) {
          rejected.push({ index: i, error: normalized.error });
          continue;
        }
        const writeResult = await logStore.write(normalized.entry);
        ids.push(writeResult.id);
        if (writeResult.status === 'duplicate') {
          duplicates += 1;
        } else {
          accepted += 1;
        }
      }

      res.status(200).json({
        ok: true,
        accepted,
        duplicates,
        rejectedCount: rejected.length,
        rejected: rejected.slice(0, 5),
        ids,
      });
    } catch (err) {
      console.error('[PhotoClipper] Failed to ingest extension logs:', err);
      res.status(500).json({
        ok: false,
        error: 'Gagal menyimpan log ke server. Silakan coba lagi nanti.',
      });
    }
  });

  /**
   * GET /api/logs/summary
   * Open read-only diagnostic summary of anonymized logs for quick AI/dashboard analysis.
   */
  app.get('/api/logs/summary', async (req, res) => {
    try {
      const limit = Math.max(1, Math.min(200, Number(req.query.limit) || 150));
      const logs = await logStore.list({ limit, includePreview: true });
      const summary = computeServerLogSummary(logs);
      res.status(200).json({
        ok: true,
        sampledCount: logs.length,
        summary,
      });
    } catch (err) {
      console.error('[PhotoClipper] Failed to build log summary:', err);
      res.status(500).json({ ok: false, error: 'Gagal mengambil ringkasan log server.' });
    }
  });

  /**
   * GET /api/logs
   * Open read-only endpoint returning privacy-scrubbed anonymized extension logs.
   */
  app.get('/api/logs', async (req, res) => {
    try {
      const limit = Math.max(1, Math.min(200, Number(req.query.limit) || 60));
      const category = typeof req.query.category === 'string' ? req.query.category : undefined;
      const level = typeof req.query.level === 'string' ? req.query.level : undefined;
      const platform = typeof req.query.platform === 'string' ? req.query.platform : undefined;
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const includePreview = req.query.includePreview !== 'false';

      const logs = await logStore.list({
        limit,
        category,
        level,
        platform,
        search,
        includePreview,
      });
      res.status(200).json({
        ok: true,
        count: logs.length,
        logs,
      });
    } catch (err) {
      console.error('[PhotoClipper] Failed to list server logs:', err);
      res.status(500).json({ ok: false, error: 'Gagal memuat daftar log dari server.' });
    }
  });

  /**
   * GET /api/logs/:id
   * Open read-only single log entry inspector (includes full details & blurred preview).
   */
  app.get('/api/logs/:id', async (req, res) => {
    try {
      const id = String(req.params.id || '').trim();
      const log = await logStore.getById(id);
      if (!log) {
        res.status(404).json({ ok: false, error: 'Entri log tidak ditemukan.' });
        return;
      }
      res.status(200).json({ ok: true, log });
    } catch (err) {
      console.error('[PhotoClipper] Failed to fetch single log:', err);
      res.status(500).json({ ok: false, error: 'Gagal memuat detail log dari server.' });
    }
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
      const { imageBase64, mimeType, mode, frameBox, fileNameHint, fileName } = req.body ?? {};
      safeMode =
        mode === 'crop_only' || mode === 'describe_only' || mode === 'verify_crop'
          ? mode
          : 'crop_and_describe';

      const rawHintFileName =
        typeof fileName === 'string' && fileName.trim()
          ? fileName.trim()
          : fileNameHint && typeof fileNameHint === 'object' && typeof fileNameHint.fileName === 'string'
            ? fileNameHint.fileName.trim()
            : '';
      const resolvedFileHint: FileNamePlatformHint | null = rawHintFileName
        ? parsePlatformHintFromFileName(rawHintFileName.slice(0, 180), 'info_panel_text')
        : null;
      const fileNamePromptPrefix = buildVisionPromptFileNameHint(resolvedFileHint);

      const parsedFrameBox: CropBox | null =
        frameBox &&
        typeof frameBox === 'object' &&
        Number.isFinite(Number(frameBox.x)) &&
        Number.isFinite(Number(frameBox.y)) &&
        Number.isFinite(Number(frameBox.width)) &&
        Number.isFinite(Number(frameBox.height)) &&
        Number(frameBox.width) >= 0.25 &&
        Number(frameBox.height) >= 0.25 &&
        Number(frameBox.x) >= 0 &&
        Number(frameBox.y) >= 0 &&
        Number(frameBox.x) + Number(frameBox.width) <= 1.01 &&
        Number(frameBox.y) + Number(frameBox.height) <= 1.01
          ? {
              x: Math.max(0, Math.min(1, Number(frameBox.x))),
              y: Math.max(0, Math.min(1, Number(frameBox.y))),
              width: Math.max(0.25, Math.min(1, Number(frameBox.width))),
              height: Math.max(0.25, Math.min(1, Number(frameBox.height))),
            }
          : null;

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

      const ai = createGeminiClient(options.getGeminiApiKey ? options.getGeminiApiKey() : undefined);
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

      const frameYmin1000 = parsedFrameBox ? Math.round(parsedFrameBox.y * 1000) : 0;
      const frameXmin1000 = parsedFrameBox ? Math.round(parsedFrameBox.x * 1000) : 0;
      const frameYmax1000 = parsedFrameBox
        ? Math.round(Math.min(1, parsedFrameBox.y + parsedFrameBox.height) * 1000)
        : 1000;
      const frameXmax1000 = parsedFrameBox
        ? Math.round(Math.min(1, parsedFrameBox.x + parsedFrameBox.width) * 1000)
        : 1000;

      const promptText =
        safeMode === 'verify_crop' && parsedFrameBox
          ? 'Gambar ini adalah tangkapan layar editor crop Google Photos SETELAH CROP TAHAP 1, menampilkan DUA ZONA alami tanpa modifikasi warna:\n' +
            `1. AREA DALAM BINGKAI CROP (dibatasi garis putih dengan sudut L) yang saat ini berada di koordinat [ymin=${frameYmin1000}, xmin=${frameXmin1000}, ymax=${frameYmax1000}, xmax=${frameXmax1000}] dalam skala 0..1000.\n` +
            '2. AREA LUAR BINGKAI CROP (area gelap/diredupkan di luar keempat garis putih: atas, bawah, kiri, kanan).\n\n' +
            'PRINSIP UTAMA — KONSERVATIF (DO NO HARM): Hanya minta koreksi jika terdapat kesalahan yang SANGAT JELAS dan TIDAK MERAGUKAN (>= 2% dari tinggi/lebar bingkai). Jika hasil crop sudah rapi atau Anda ragu-ragu, WAJIB set cropClean=true dan kembalikan koordinat bingkai saat ini!\n' +
            '- HINDARI KESALAHAN PALSU (SANGAT PENTING!): JANGAN pernah mengira tepi foto yang gelap/malam/vignette atau latar putih foto sebagai strip UI di dalam bingkai. JANGAN pernah mengira ikon/teks/tombol UI yang diredupkan di luar bingkai sebagai bagian foto yang terpotong.\n' +
            '- KAPAN SET cropClean=false:\n' +
            '  1. PERGESERAN NYATA (SHIFT): Tepi satu sisi jelas memasukkan strip polos UI / header / tombol / garis kotak komentar "Kirim pesan" (>= 2%) DAN sisi berlawanannya jelas memotong bagian foto asli yang terlihat berlanjut di luar garis putih.\n' +
            '  2. OVER-CROP NYATA: Objek/latar foto asli secara jelas dan kontinyu terpotong keluar di luar garis putih (>= 2%).\n' +
            '  3. UNDER-CROP NYATA: Strip polos UI, garis kotak komentar "Kirim pesan", status bar, ikon like/komentar, atau bilah navigasi jelas tersisa di dalam bingkai (>= 2%).\n' +
            '- JIKA SUDAH PAS / TIDAK ADA KESALAHAN NYATA: Set cropClean=true, overcropped=false, undercropped=false, dan kembalikan persis koordinat bingkai saat ini ' +
            `[ymin=${frameYmin1000}, xmin=${frameXmin1000}, ymax=${frameYmax1000}, xmax=${frameXmax1000}].\n` +
            'Berikan koordinat ideal FOTO UTUH [ymin, xmin, ymax, xmax] dalam skala 0..1000 relatif terhadap seluruh gambar ini, platform="other", accountName="", confidence (0..1), dan reasoning singkat Bahasa Indonesia.'
          : safeMode === 'verify_crop'
            ? 'Gambar ini adalah HASIL CROP TAHAP 1 dari sebuah screenshot. Tugas Anda adalah VERIFIKASI VISUAL konservatif pada keempat tepi gambar (atas, bawah, kiri, kanan).\n' +
              'Periksa apakah MASIH ADA sisa antarmuka aplikasi yang SANGAT JELAS (>= 2%): strip polos UI, sisa header/username, garis kotak "Kirim pesan" Instagram Story / "Tambahkan komentar" TikTok LIVE, ikon like/komentar, bilah navigasi bawah, atau teks caption. JANGAN mengira tepi foto gelap/malam/vignette atau dinding putih sebagai strip UI!\n' +
              '- Jika keempat tepi SUDAH BERSIH atau Anda ragu, isi cropClean=true, overcropped=false, undercropped=false dan ymin=0, xmin=0, ymax=1000, xmax=1000.\n' +
              '- Jika MASIH ADA sisa UI yang jelas di satu atau lebih tepi, isi cropClean=false, undercropped=true dan berikan kotak batas ketat [ymin, xmin, ymax, xmax] dalam skala 0..1000.\n' +
              'Isi platform="other", accountName="", confidence (0..1), dan reasoning singkat Bahasa Indonesia.'
            : safeMode === 'crop_only'
              ? `${fileNamePromptPrefix}Analisis gambar/screenshot ini (bisa dari Instagram Feed, Instagram Story, Facebook, TikTok biasa/LIVE/Clear, X/Twitter, Tinder, Reels, WhatsApp, Pinterest, galeri, maupun foto biasa).\n` +
                'ATURAN KHUSUS PER JENIS TAMPILAN:\n' +
                '- INSTAGRAM STORY: Hentikan ymax BERSIH TEPAT DI ATAS garis/kotak kolom balasan "Kirim pesan" / "Send message" + ikon hati/pesawat + bilah navigasi bawah — BAHKAN jika garis putih atas kotak komentar tersebut sedikit menimpa area bawah foto (JANGAN pernah menyisakan garis putih kotak komentar di dalam crop!). Buang status bar HP/strip hitam tipis di atas. Jika Story menampilkan kartu foto lebih kecil di tengah latar polos/gradien, crop ketat ke keempat sisi kartu foto tersebut.\n' +
                '- KASUS SULIT (WAJIB TELITI):\n' +
                '  * WARNA TEPI FOTO MIRIP UI (mis. foto malam/gelap ber-vignette di mode gelap, atau foto berlatar putih di mode terang): Telusuri batas geometris asli bingkai foto, JANGAN memotong masuk ke area gelap/terang foto yang masih bagian dari gambar.\n' +
                '  * FOTO TIDAK MEMENUHI LEBAR LAYAR (kartu mengambang / repost Story / pratinjau dengan margin UI di keempat sisi): Tentukan xmin dan xmax KETAT tepat di tepi kiri dan kanan kartu foto (jangan paksa xmin=0, xmax=1000 jika ada margin UI di kiri/kanan!).\n' +
                '- TIKTOK (BIASA, LIVE, & MODE CLEAR TANPA TEKS):\n' +
                '  * TikTok Biasa: buang status bar HP di atas dan bilah navigasi hitam bawah (Beranda/Teman/+/Kotak Masuk/Profil) + bilah sistem bawah. Jika konten berupa foto/video di tengah bilah hitam letterbox (3:4, 4:5, 1:1, 16:9), crop ketat ke bingkai foto/videonya saja.\n' +
                '  * TikTok LIVE: buang status bar HP di atas dan kolom input "Tambahkan komentar..." / "Add comment..." + baris ikon hadiah/bagikan + bilah sistem bawah (hentikan ymax bersih di atas garis kotak komentar!). Jika video LIVE berada di tengah bilah gelap, crop ketat ke area videonya.\n' +
                '  * TikTok Mode Clear (tanpa teks/username) & FOTO BIASA: meski tidak ada teks/username sama sekali, tetap buang status bar HP di atas, bilah gestur/navigasi bawah, atau margin hitam/putih jika ada. Jika seluruh gambar sudah merupakan foto penuh yang bersih tanpa bilah/margin apa pun, kembalikan ymin=0, xmin=0, ymax=1000, xmax=1000.\n' +
                '- X / TWITTER (FEED, DETAIL POST, & LIGHTBOX FOTO):\n' +
                '  * Buang status bar HP, bilah header X / "Post", avatar & nama akun & @handle, teks tweet di atas foto, serta baris ikon reply/repost/like/bookmark & navigasi bawah.\n' +
                '  * Perhatikan margin kiri/kanan kartu foto tweet (misalnya indentasi kolom avatar di kiri pada tampilan timeline X): crop ketat ke tepi foto di dalam kartu (xmin/xmax pas di pinggir gambar).\n' +
                '- TINDER (KARTU SWIPE DECK & PROFIL LENGKAP):\n' +
                '  * Pada kartu swipe Tinder: buang status bar HP + bilah logo api "tinder" di atas, margin tipis kiri/kanan kartu, deretan 5 tombol aksi bulat warna-warni di bawah (Rewind/Nope/Super Like/Like/Boost), dan bilah navigasi bawah. Pertahankan seluruh area foto profil utuh di dalam kartu.\n' +
                '  * Pada tampilan profil Tinder yang diperluas (foto di atas, kartu bio putih/gelap di bawah): crop ketat ke area foto profil di atas kartu bio.\n' +
                '- JANGAN memotong bagian foto asli sedikit pun; jika foto benar-benar melebar penuh dari kiri ke kanan layar tanpa margin, pastikan xmin=0 dan xmax=1000.\n' +
                'PENTING: Berikan koordinat dalam skala bilangan bulat 0 sampai 1000 (0 = tepi paling kiri/atas, 1000 = tepi paling kanan/bawah):\n' +
                '- ymin (tepi atas foto, 0..1000)\n' +
                '- xmin (tepi kiri foto, 0..1000)\n' +
                '- ymax (tepi bawah foto, 0..1000, HARUS lebih besar dari ymin minimal 150)\n' +
                '- xmax (tepi kanan foto, 0..1000, HARUS lebih besar dari xmin minimal 150)\n' +
                'Isi platform ("instagram", "facebook", "tiktok", "twitter", "tinder", atau "unknown"), sourceApp ("instagram_feed", "instagram_story", "facebook", "tiktok", "tiktok_live", "tiktok_clear", "twitter_feed", "twitter_post", "twitter_lightbox", "tinder_card", "tinder_profile", "plain_photo", dll), accountName="", usernameSource="none", dan alasan singkat dalam Bahasa Indonesia.'
              : `${fileNamePromptPrefix}Analisis gambar ini — bisa berupa screenshot Instagram Feed, Instagram Story, Facebook, TikTok (tampilan biasa, LIVE, atau mode Clear tanpa teks), X / Twitter (feed, detail post, atau lightbox foto), Tinder (kartu swipe atau profil lengkap), aplikasi lain, maupun FOTO BIASA tanpa teks/username.\n` +
                '1. Identifikasi platform ("instagram", "facebook", "tiktok", "twitter", "tinder", atau "unknown") dan sourceApp ("instagram_feed", "instagram_story", "facebook", "tiktok", "tiktok_live", "tiktok_clear", "twitter_feed", "twitter_post", "twitter_lightbox", "tinder_card", "tinder_profile", "plain_photo", dll). Jika tidak ada teks/UI sosmed (misal TikTok mode Clear, X lightbox tanpa handle, atau foto biasa), isi accountName="", usernameSource="none" — TETAP tentukan batas crop foto dengan akurat!\n' +
                '2. ATURAN SANGAT KETAT DETEKSI USERNAME / NAMA PROFIL (WAJIB DIPATUHI):\n' +
                '   - HANYA baca username/nama akun PEMILIK FOTO UTAMA dari lokasi yang MENEMPEL LANGSUNG pada postingan/kartu foto utama:\n' +
                '     * Instagram Feed: HANYA dari baris header satu-avatar yang berada TEPAT di atas tepi atas foto utama (sebelah avatar bulat kecil di kiri), ATAU dari kata pertama berhuruf tebal pada awal caption tepat di bawah tombol Like/Komentar/Bagikan milik foto tersebut.\n' +
                '     * Instagram Story: HANYA dari pojok kiri atas di dalam kartu Story utama (sebelah avatar + waktu seperti "2j", "5m").\n' +
                '     * Facebook: HANYA dari nama akun/halaman yang menempel langsung di kiri atas kartu postingan foto utama.\n' +
                '     * TikTok / TikTok LIVE: HANYA dari nama akun/@username pembuat video utama (pojok kiri bawah TikTok biasa atau pil kiri atas TikTok LIVE).\n' +
                '     * X / Twitter: HANYA baca @handle (tanpa simbol @) milik penulis tweet utama di header atas tweet yang melampirkan foto utama (biasanya di sebelah kanan atau tepat di bawah Display Name, contoh "Kopi Senja @kopisenja_id · 2j" -> accountName="kopisenja_id", platform="twitter", usernameSource="tweet_header"). JANGAN mengambil @mention di isi teks tweet atau balasan orang lain! Jika tampilan lightbox foto X tanpa header @handle, kosongkan accountName="" dan set usernameSource="none".\n' +
                '     * Tinder: HANYA baca nama pemilik profil pada kartu foto utama (di pojok kiri bawah kartu swipe seperti "Nadia 24 ✓" -> accountName="Nadia", ATAU di bagian atas kartu bio tepat di bawah foto pada profil lengkap). Buang angka umur, ikon centang biru, jarak ("3 km away"), dan status ("Recently Active"). Set platform="tinder", usernameSource="tinder_card".\n' +
                '   - LARANGAN KERAS — JANGAN PERNAH mengambil username dari:\n' +
                '     * BARIS LINGKARAN STORIES (Stories tray: deretan horizontal 3–5 avatar bulat dengan cincin warna-warni / "Cerita Anda" / "Your story" di bagian atas Beranda Instagram atau kartu Stories di atas Facebook)! Nama di bawah lingkaran Stories adalah akun ORANG LAIN, BUKAN pemilik foto utama!\n' +
                '     * FOTO YANG DIPERBESAR (PINCH-ZOOM / OVERLAY): Jika foto utama sedang diperbesar/di-zoom sehingga menutupi baris header akun aslinya (sementara baris lingkaran Stories atau nama orang lain masih mengintip di atas/belakang layar), WAJIB kosongkan accountName="" dan set usernameSource="zoomed_occluded"! Jangan pernah menebak atau mencomot username dari baris Stories!\n' +
                '     * Baris "Disukai oleh ..." / "Liked by ...", nama pemberi komentar/balasan, atau postingan lain yang terpotong di atas/bawah.\n' +
                '   - Isi usernameSource dengan salah satu: "post_header", "tweet_header", "post_caption", "story_header", "tiktok_overlay", "tinder_card", "zoomed_occluded", "stories_tray", atau "none". Jika tidak yakin 100% bahwa identitas itu milik foto utama, set accountName="" dan usernameSource="none".\n' +
                '3. Deteksi kotak batas (bounding box) tepat di sekeliling area FOTO/GAMBAR utama saja:\n' +
                '   - INSTAGRAM FEED / FACEBOOK: buang status bar, baris lingkaran Stories, header akun, tombol like/komentar, caption, dan bilah navigasi bawah.\n' +
                '   - INSTAGRAM STORY: Hentikan ymax BERSIH TEPAT DI ATAS garis atas kotak balasan "Kirim pesan" / "Send message" + ikon hati/pesawat + bilah sistem bawah — BAHKAN jika garis putih kotak komentar sedikit menimpa bagian bawah foto (JANGAN pernah menyisakan garis kotak komentar di dalam crop!). Buang status bar HP/strip hitam tipis di atas. Jika Story membungkus foto lebih kecil di tengah latar polos/gradien, crop ketat ke keempat sisi kartu foto tersebut.\n' +
                '   - KASUS SULIT: (a) Jika warna tepi foto mirip warna UI (mis. foto malam/gelap ber-vignette di mode gelap atau foto berlatar putih di mode terang), pertahankan batas geometris foto asli dan JANGAN memotong masuk ke foto; (b) Jika foto berupa kartu mengambang yang tidak memenuhi seluruh lebar layar (ada margin UI di keempat sisi), set xmin dan xmax ketat tepat di tepi kiri/kanan foto!\n' +
                '   - TIKTOK BIASA / TIKTOK LIVE: buang status bar HP di atas serta bilah navigasi hitam bawah TikTok atau kolom "Tambahkan komentar..." + ikon hadiah/bagikan pada TikTok LIVE (hentikan ymax bersih di atas garis kotak komentar!). Jika video/foto berada di tengah bilah gelap letterbox, crop ketat ke area fotonya.\n' +
                '   - X / TWITTER: buang status bar HP, bilah header X/"Post", avatar & nama akun & @handle, teks tweet di atas foto, serta baris ikon reply/repost/like/bookmark & navigasi bawah. Crop ketat ke bingkai foto yang terlampir (termasuk buang margin kiri kolom avatar jika ada).\n' +
                '   - TINDER: buang status bar HP, bilah header logo api "tinder" di atas, margin tipis kiri/kanan kartu, 5 tombol aksi bulat di bawah (Rewind/Nope/Super Like/Like/Boost), dan bilah navigasi bawah (atau kartu bio di bawah pada profil lengkap). Pertahankan foto profil utuh di dalam kartu.\n' +
                '   - TIKTOK MODE CLEAR (TANPA TEKS) / FOTO BIASA: meski tanpa username/teks, tetap buang status bar HP, bilah gestur/navigasi bawah, atau margin letterbox/pillarbox jika ada. Jika seluruh gambar sudah bersih penuh tanpa bilah/margin apa pun, kembalikan ymin=0, xmin=0, ymax=1000, xmax=1000.\n' +
                '   - JANGAN memotong bagian foto asli; jika foto benar-benar melebar penuh dari kiri ke kanan layar tanpa margin, pastikan xmin=0 dan xmax=1000. Jangan sisakan strip hitam/putih tipis di tepi foto.\n' +
                'PENTING: Berikan koordinat dalam skala bilangan bulat 0 sampai 1000 (0 = tepi paling kiri/atas, 1000 = tepi paling kanan/bawah):\n' +
                '- ymin (tepi atas foto, 0..1000)\n' +
                '- xmin (tepi kiri foto, 0..1000)\n' +
                '- ymax (tepi bawah foto, 0..1000, HARUS lebih besar dari ymin minimal 150)\n' +
                '- xmax (tepi kanan foto, 0..1000, HARUS lebih besar dari xmin minimal 150)\n' +
                'Berikan alasan singkat dalam Bahasa Indonesia.';

      const responseSchema = {
        type: Type.OBJECT,
        properties: {
          platform: {
            type: Type.STRING,
            description: 'instagram, facebook, tiktok, twitter, tinder, or unknown',
          },
          sourceApp: {
            type: Type.STRING,
            description: 'Detected app/layout e.g. instagram_feed, instagram_story, facebook, tiktok, tiktok_live, tiktok_clear, twitter_feed, twitter_post, twitter_lightbox, tinder_card, tinder_profile, plain_photo, gallery',
          },
          accountName: {
            type: Type.STRING,
            description: 'Main post author username (Instagram/TikTok/Twitter without @), Facebook account/page name, or Tinder profile first name (without age/distance); MUST be empty string if header is occluded by zoom or only Stories-tray usernames are visible',
          },
          usernameSource: {
            type: Type.STRING,
            description: 'Exact provenance of accountName: post_header, tweet_header, post_caption, story_header, tiktok_overlay, tinder_card, zoomed_occluded, stories_tray, or none',
          },
          cropClean: {
            type: Type.BOOLEAN,
            description: 'Only for verify_crop mode: true if all 4 edges sit accurately on the photo boundary (neither over-cropped nor leaving UI inside)',
          },
          overcropped: {
            type: Type.BOOLEAN,
            description: 'Only for verify_crop mode: true if real photo pixels are cut off outside the white crop frame on any edge',
          },
          undercropped: {
            type: Type.BOOLEAN,
            description: 'Only for verify_crop mode: true if leftover app UI bars/margins remain inside the white crop frame',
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
        usernameSource?: string;
        cropClean?: boolean;
        overcropped?: boolean;
        undercropped?: boolean;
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

      const rawPlatform = String(parsed.platform || '').toLowerCase().trim();
      const rawSourceApp = String(parsed.sourceApp || '').toLowerCase().trim();
      const visionPlatform: Platform =
        rawPlatform === 'instagram' || rawSourceApp.startsWith('instagram')
          ? 'instagram'
          : rawPlatform === 'facebook' || rawSourceApp.startsWith('facebook')
            ? 'facebook'
            : rawPlatform === 'tiktok' || rawSourceApp.startsWith('tiktok')
              ? 'tiktok'
              : rawPlatform === 'twitter' ||
                  rawPlatform === 'x' ||
                  rawPlatform === 'x.com' ||
                  rawSourceApp.startsWith('twitter') ||
                  rawSourceApp.startsWith('x_')
                ? 'twitter'
                : rawPlatform === 'tinder' || rawSourceApp.startsWith('tinder')
                  ? 'tinder'
                  : 'unknown';
      // Authoritative Android/OS screenshot filename clue from Google Photos Info panel
      // rescues platform classification when UI logos are absent (e.g., Instagram Story, TikTok Clear, Tinder photo card, X lightbox)
      const platform: Platform =
        visionPlatform !== 'unknown'
          ? visionPlatform
          : resolvedFileHint && resolvedFileHint.isScreenshot && resolvedFileHint.platformHint !== 'unknown'
            ? resolvedFileHint.platformHint
            : 'unknown';

      const boxCheck = validateCropBox(cropBox);
      const alreadyClean = cropBox.width >= 0.985 && cropBox.height >= 0.985;

      // Post-crop visual verification mode:
      // - Dual-zone mode (when frameBox is provided): inspects BOTH inside & outside the white crop border
      //   and returns signed bidirectional edgeAdjustments (>0 trim inward, <0 expand outward).
      // - Legacy inside-only mode (when frameBox is omitted): trims leftover UI bars inward.
      if (safeMode === 'verify_crop') {
        if (parsedFrameBox) {
          const dualCalc = computeSignedEdgeAdjustmentsFromDualZone(cropBox, parsedFrameBox, {
            deadzone: 0.015,
            maxTrim: 0.2,
            maxExpand: 0.16,
          });
          const maxComputedAdj = Math.max(
            Math.abs(dualCalc.edgeAdjustments.left),
            Math.abs(dualCalc.edgeAdjustments.top),
            Math.abs(dualCalc.edgeAdjustments.right),
            Math.abs(dualCalc.edgeAdjustments.bottom),
          );
          // Conservative Do-No-Harm guard: honor Vision's explicit cropClean=true unless its box disagrees by >= 4%
          const explicitClean =
            parsed.cropClean === true && !parsed.overcropped && !parsed.undercropped && maxComputedAdj < 0.04;
          const isVisuallyClean = explicitClean || !dualCalc.hasAdjustment || !boxCheck.valid;
          const finalEdgeAdjustments = isVisuallyClean
            ? { left: 0, top: 0, right: 0, bottom: 0 }
            : dualCalc.edgeAdjustments;

          res.status(200).json({
            platform: 'unknown',
            sourceApp: 'verify_crop_dual_zone',
            accountName: '',
            formattedDescription: '',
            cropClean: isVisuallyClean,
            overcropped: !isVisuallyClean && (Boolean(parsed.overcropped) || dualCalc.overcropped),
            undercropped: !isVisuallyClean && (Boolean(parsed.undercropped) || dualCalc.undercropped),
            edgeAdjustments: finalEdgeAdjustments,
            hasAdjustment: !isVisuallyClean && dualCalc.hasAdjustment,
            frameBox: parsedFrameBox,
            cropBox: boxCheck.valid ? boxCheck.clamped : parsedFrameBox,
            cropBoxValid: !isVisuallyClean && dualCalc.hasAdjustment && boxCheck.valid,
            rawVisionBox,
            confidence: Math.max(0, Math.min(1, Number(parsed.confidence ?? 0.88))),
            engineUsed: 'gemini',
            modelUsed,
            serverTiming: buildServerTiming(),
            reasoning:
              parsed.reasoning ||
              (isVisuallyClean
                ? 'Verifikasi visual dalam & luar bingkai: keempat tepi foto sudah pas dan bersih.'
                : dualCalc.overcropped
                  ? 'Verifikasi visual dalam & luar bingkai: sebagian tepi foto terpotong keluar, perlu dilebarkan.'
                  : 'Verifikasi visual dalam & luar bingkai: ditemukan sisa tepi UI di dalam bingkai.'),
          });
          return;
        }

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
          overcropped: false,
          undercropped: safeRefinement,
          edgeAdjustments: safeRefinement
            ? {
                left: Number(boxCheck.clamped.x.toFixed(4)),
                top: Number(boxCheck.clamped.y.toFixed(4)),
                right: Number(Math.max(0, 1 - (boxCheck.clamped.x + boxCheck.clamped.width)).toFixed(4)),
                bottom: Number(Math.max(0, 1 - (boxCheck.clamped.y + boxCheck.clamped.height)).toFixed(4)),
              }
            : { left: 0, top: 0, right: 0, bottom: 0 },
          hasAdjustment: safeRefinement,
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

      // In crop_only mode, ANY app screenshot or plain photo is accepted
      if (safeMode === 'crop_only') {
        if (!boxCheck.valid) {
          res.status(200).json({
            platform,
            sourceApp: parsed.sourceApp || parsed.platform || 'plain_photo',
            accountName: '',
            formattedDescription: '',
            cropBox: alreadyClean ? { x: 0, y: 0, width: 1, height: 1 } : null,
            cropBoxValid: alreadyClean,
            alreadyClean,
            plainPhotoFallback: platform === 'unknown',
            cropBoxError: alreadyClean ? undefined : boxCheck.error.detail,
            rawVisionBox,
            confidence: Math.max(0, Math.min(1, Number(parsed.confidence ?? (alreadyClean ? 0.88 : 0.5)))),
            engineUsed: 'gemini',
            modelUsed,
            serverTiming: buildServerTiming(),
            reasoning:
              parsed.reasoning ||
              (alreadyClean
                ? 'Foto sudah bersih penuh tanpa bilah UI yang perlu dipotong.'
                : 'Batas foto tidak valid dari Vision; akan memakai deteksi lokal.'),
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
          alreadyClean: false,
          plainPhotoFallback: platform === 'unknown',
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
          sourceApp: parsed.sourceApp || 'plain_photo',
          accountName: '',
          formattedDescription: '',
          cropBox: boxCheck.valid ? boxCheck.clamped : alreadyClean ? { x: 0, y: 0, width: 1, height: 1 } : null,
          cropBoxValid: boxCheck.valid || alreadyClean,
          alreadyClean,
          plainPhotoFallback: true,
          rawVisionBox,
          confidence: Math.max(0, Math.min(1, Number(parsed.confidence ?? 0.78))),
          engineUsed: 'gemini',
          modelUsed,
          serverTiming: buildServerTiming(),
          reasoning:
            parsed.reasoning ||
            (alreadyClean
              ? 'Tidak ada teks/username sosmed dan foto sudah bersih penuh (prosedur foto biasa).'
              : 'Tidak ada teks/username sosmed terdeteksi; batas crop tetap dihitung memakai prosedur foto biasa.'),
        });
        return;
      }

      const rawUsernameSource = String(parsed.usernameSource || '').toLowerCase().trim();
      const disallowedUsernameSource =
        rawUsernameSource === 'none' ||
        rawUsernameSource === 'stories_tray' ||
        rawUsernameSource === 'zoomed_occluded' ||
        rawUsernameSource === 'comment';

      const safeRawAccount = disallowedUsernameSource ? '' : (parsed.accountName ?? '');
      const descCheck = formatPhotoDescription(platform, safeRawAccount);

      // Never discard a valid cropBox or username: if username is absent or occluded by zoom/Stories tray,
      // plainPhotoFallback=true signals the client to proceed cleanly with cropping without failing!
      res.status(200).json({
        platform,
        sourceApp: parsed.sourceApp || platform,
        fileNameHint: resolvedFileHint,
        usernameSource: rawUsernameSource || (descCheck.ok ? 'post_header' : 'none'),
        accountName: descCheck.ok ? descCheck.cleanAccount : '',
        formattedDescription: descCheck.ok ? descCheck.text : '',
        cropBox: boxCheck.valid ? boxCheck.clamped : alreadyClean ? { x: 0, y: 0, width: 1, height: 1 } : null,
        cropBoxValid: boxCheck.valid || alreadyClean,
        alreadyClean,
        plainPhotoFallback: !descCheck.ok,
        cropBoxError: boxCheck.valid || alreadyClean ? undefined : boxCheck.error.detail,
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
        logIngestToken: getConfiguredLogToken(),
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
  if (options.mountFrontend !== false) {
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
  }

  return app;
}

async function startServer() {
  const PORT = Number(process.env.PORT) || 3000;
  const app = await createApp({ mountFrontend: true });
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`PhotoClipper server running on http://localhost:${PORT}`);
  });
}

const isMainModule =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isMainModule) {
  startServer();
}
