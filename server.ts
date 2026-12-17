import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type, ThinkingLevel } from '@google/genai';
import { DEFAULT_EXTENSION_API_URL, EXTENSION_VERSION } from './src/utils/extensionBuilder.ts';
import { buildExtensionZipBuffer } from './src/utils/extensionZip.ts';
import { computeSignedEdgeAdjustmentsFromDualZone } from './src/utils/cropEngine.ts';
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
      const { imageBase64, mimeType, mode, frameBox } = req.body ?? {};
      safeMode =
        mode === 'crop_only' || mode === 'describe_only' || mode === 'verify_crop'
          ? mode
          : 'crop_and_describe';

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
          ? 'Gambar ini adalah tangkapan layar editor crop Google Photos SETELAH CROP TAHAP 1, yang sengaja menampilkan DUA ZONA sekaligus:\n' +
            `1. AREA DALAM BINGKAI CROP (terang, dibatasi garis putih dengan sudut L) yang saat ini berada di koordinat [ymin=${frameYmin1000}, xmin=${frameXmin1000}, ymax=${frameYmax1000}, xmax=${frameXmax1000}] dalam skala 0..1000.\n` +
            '2. AREA LUAR BINGKAI CROP (lebih redup/gelap di luar keempat garis putih: atas, bawah, kiri, kanan).\n\n' +
            'Tugas Anda: VERIFIKASI VISUAL KETAT pada KEEMPAT TEPI (atas, bawah, kiri, kanan) dengan membandingkan area dalam DAN area luar bingkai putih!\n' +
            '- CEK OVER-CROP / TERPOTONG / ZOOM (PRIORITAS TINGGI): Lihat area redup tepat di luar garis putih atas, bawah, kiri, dan kanan. Apakah ada bagian FOTO ASLI yang terpotong keluar dari garis putih (misalnya ujung rambut/objek/latar foto yang masih berlanjut di area redup, bagian bawah foto Instagram Story / TikTok yang terpotong terlalu tinggi, atau tepi kiri/kanan foto ikut terjepit ke dalam sehingga gambar terlihat sedikit ter-zoom)? Jika YA, set overcropped=true, cropClean=false, dan PERLEBAR kotak [ymin, xmin, ymax, xmax] keluar hingga mencakup SELURUH foto utuh tanpa memotong gambar!\n' +
            '- CEK SISA UI DI DALAM BINGKAI: Lihat area terang tepat di dalam garis putih atas, bawah, kiri, dan kanan. Apakah masih ada strip hitam/putih tipis, sisa header/username, garis kotak komentar "Kirim pesan" / "Send message" (Instagram Story) atau "Tambahkan komentar" (TikTok LIVE), ikon like/komentar, teks caption, bilah navigasi TikTok, atau status bar HP di dalam bingkai? Jika YA, set undercropped=true, cropClean=false, dan PERSEMPIT sisi tersebut ke dalam agar bersih tepat di atas garis komentar/UI.\n' +
            '- JIKA SUDAH PAS & BERSIH: Keempat garis putih sudah tepat berada di batas foto asli (tidak ada foto yang terpotong di area redup luar DAN tidak ada sisa UI/garis komentar di area terang dalam). Set cropClean=true, overcropped=false, undercropped=false, dan kembalikan koordinat bingkai saat ini ' +
            `[ymin=${frameYmin1000}, xmin=${frameXmin1000}, ymax=${frameYmax1000}, xmax=${frameXmax1000}].\n` +
            'Berikan koordinat ideal FOTO UTUH [ymin, xmin, ymax, xmax] dalam skala 0..1000 relatif terhadap seluruh gambar ini, platform="other", accountName="", confidence (0..1), dan reasoning singkat Bahasa Indonesia.'
          : safeMode === 'verify_crop'
            ? 'Gambar ini adalah HASIL CROP TAHAP 1 dari sebuah screenshot. Tugas Anda adalah VERIFIKASI VISUAL ketat pada keempat tepi gambar (atas, bawah, kiri, kanan).\n' +
              'Periksa apakah MASIH ADA sisa antarmuka aplikasi (strip hitam/putih tipis, sisa header/username, garis kotak "Kirim pesan" Instagram Story / "Tambahkan komentar" TikTok LIVE, ikon like/komentar, bilah navigasi bawah, teks caption, atau bilah hitam letterbox) yang tertinggal di tepi gambar.\n' +
              '- Jika keempat tepi SUDAH BERSIH berisi foto utuh (jangan memotong objek atau latar alami foto!), isi cropClean=true, overcropped=false, undercropped=false dan ymin=0, xmin=0, ymax=1000, xmax=1000.\n' +
              '- Jika MASIH ADA sisa bilah/UI di satu atau lebih tepi, isi cropClean=false, undercropped=true dan berikan kotak batas ketat [ymin, xmin, ymax, xmax] dalam skala 0..1000 yang hanya menyisakan foto murni tanpa sisa UI.\n' +
              'Isi platform="other", accountName="", confidence (0..1), dan reasoning singkat Bahasa Indonesia.'
            : safeMode === 'crop_only'
              ? 'Analisis gambar/screenshot ini (bisa dari Instagram Feed, Instagram Story, Facebook, TikTok biasa, TikTok LIVE, TikTok mode Clear tanpa teks, Reels, X/Twitter, WhatsApp, Pinterest, galeri, maupun foto biasa).\n' +
                'ATURAN KHUSUS PER JENIS TAMPILAN:\n' +
                '- INSTAGRAM STORY: Hentikan ymax BERSIH TEPAT DI ATAS garis/kotak kolom balasan "Kirim pesan" / "Send message" + ikon hati/pesawat + bilah navigasi bawah (JANGAN pernah menyisakan garis atas kotak komentar di dalam crop, dan jangan memotong naik ke dalam foto Story!). Buang status bar HP/strip hitam tipis di atas. Jika Story menampilkan kartu foto lebih kecil di tengah latar polos/gradien, crop ketat ke kartu foto tersebut.\n' +
                '- TIKTOK (BIASA, LIVE, & MODE CLEAR TANPA TEKS):\n' +
                '  * TikTok Biasa: buang status bar HP di atas dan bilah navigasi hitam bawah (Beranda/Teman/+/Kotak Masuk/Profil) + bilah sistem bawah. Jika konten berupa foto/video di tengah bilah hitam letterbox (3:4, 4:5, 1:1, 16:9), crop ketat ke bingkai foto/videonya saja.\n' +
                '  * TikTok LIVE: buang status bar HP di atas dan kolom input "Tambahkan komentar..." / "Add comment..." + baris ikon hadiah/bagikan + bilah sistem bawah (hentikan ymax bersih di atas garis kotak komentar!). Jika video LIVE berada di tengah bilah gelap, crop ketat ke area videonya.\n' +
                '  * TikTok Mode Clear (tanpa teks/username) & FOTO BIASA: meski tidak ada teks/username sama sekali, tetap buang status bar HP di atas, bilah gestur/navigasi bawah, atau margin hitam/putih jika ada. Jika seluruh gambar sudah merupakan foto penuh yang bersih tanpa bilah/margin apa pun, kembalikan ymin=0, xmin=0, ymax=1000, xmax=1000.\n' +
                '- JANGAN memotong bagian foto asli sedikit pun; jika foto melebar penuh dari kiri ke kanan layar, pastikan xmin=0 dan xmax=1000.\n' +
                'PENTING: Berikan koordinat dalam skala bilangan bulat 0 sampai 1000 (0 = tepi paling kiri/atas, 1000 = tepi paling kanan/bawah):\n' +
                '- ymin (tepi atas foto, 0..1000)\n' +
                '- xmin (tepi kiri foto, 0..1000)\n' +
                '- ymax (tepi bawah foto, 0..1000, HARUS lebih besar dari ymin minimal 150)\n' +
                '- xmax (tepi kanan foto, 0..1000, HARUS lebih besar dari xmin minimal 150)\n' +
                'Isi platform ("instagram", "facebook", "tiktok", atau "unknown"), sourceApp ("instagram_feed", "instagram_story", "facebook", "tiktok", "tiktok_live", "tiktok_clear", "plain_photo", dll), accountName jika terlihat (boleh kosong ""), dan alasan singkat dalam Bahasa Indonesia.'
              : 'Analisis gambar ini — bisa berupa screenshot Instagram Feed, Instagram Story, Facebook, TikTok (tampilan biasa, LIVE, atau mode Clear tanpa teks), aplikasi lain, maupun FOTO BIASA tanpa teks/username.\n' +
                '1. Identifikasi platform ("instagram", "facebook", "tiktok", atau "unknown") dan sourceApp ("instagram_feed", "instagram_story", "facebook", "tiktok", "tiktok_live", "tiktok_clear", "plain_photo", dll). Jika tidak ada teks/UI sosmed (misal TikTok mode Clear atau foto biasa), isi platform="unknown" dan accountName="" — TETAP tentukan batas crop foto dengan akurat!\n' +
                '2. Jika terlihat jelas, baca persis username (untuk Instagram/Instagram Story/TikTok, tanpa @) atau nama akun/halaman (untuk Facebook). Jika tidak ada teks atau username, biarkan accountName="".\n' +
                '3. Deteksi kotak batas (bounding box) tepat di sekeliling area FOTO/GAMBAR utama saja:\n' +
                '   - INSTAGRAM FEED / FACEBOOK: buang status bar, header akun, tombol like/komentar, caption, dan bilah navigasi bawah.\n' +
                '   - INSTAGRAM STORY: Hentikan ymax BERSIH TEPAT DI ATAS garis atas kotak balasan "Kirim pesan" / "Send message" + ikon hati/pesawat + bilah sistem bawah (JANGAN pernah menyisakan garis kotak komentar di dalam crop, dan jangan memotong naik ke dalam foto!). Buang status bar HP/strip hitam tipis di atas. Jika Story membungkus foto lebih kecil di tengah latar polos/gradien, crop tepat pada foto tersebut.\n' +
                '   - TIKTOK BIASA / TIKTOK LIVE: buang status bar HP di atas serta bilah navigasi hitam bawah TikTok atau kolom "Tambahkan komentar..." + ikon hadiah/bagikan pada TikTok LIVE (hentikan ymax bersih di atas garis kotak komentar!). Jika video/foto berada di tengah bilah gelap letterbox, crop ketat ke area fotonya.\n' +
                '   - TIKTOK MODE CLEAR (TANPA TEKS) / FOTO BIASA: meski tanpa username/teks, tetap buang status bar HP, bilah gestur/navigasi bawah, atau margin letterbox/pillarbox jika ada. Jika seluruh gambar sudah bersih penuh tanpa bilah/margin apa pun, kembalikan ymin=0, xmin=0, ymax=1000, xmax=1000.\n' +
                '   - JANGAN memotong bagian foto asli; jika foto melebar penuh dari kiri ke kanan layar, pastikan xmin=0 dan xmax=1000. Jangan sisakan strip hitam/putih tipis di tepi foto.\n' +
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
            description: 'instagram, facebook, tiktok, or unknown',
          },
          sourceApp: {
            type: Type.STRING,
            description: 'Detected app/layout e.g. instagram_feed, instagram_story, facebook, tiktok, tiktok_live, tiktok_clear, plain_photo, gallery',
          },
          accountName: {
            type: Type.STRING,
            description: 'Instagram/TikTok username (without @) or Facebook account/page name; empty string if not visible or clear mode',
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
      const platform: Platform =
        rawPlatform === 'instagram' || rawSourceApp.startsWith('instagram')
          ? 'instagram'
          : rawPlatform === 'facebook' || rawSourceApp.startsWith('facebook')
            ? 'facebook'
            : rawPlatform === 'tiktok' || rawSourceApp.startsWith('tiktok')
              ? 'tiktok'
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
            deadzone: 0.009,
            maxTrim: 0.2,
            maxExpand: 0.16,
          });
          const explicitClean =
            parsed.cropClean === true && !parsed.overcropped && !parsed.undercropped;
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

      const descCheck = formatPhotoDescription(platform, parsed.accountName ?? '');

      // Never discard a valid cropBox or username: if username is absent (e.g. TikTok Clear Mode / cropped Story),
      // plainPhotoFallback=true signals the client to proceed cleanly with cropping without failing!
      res.status(200).json({
        platform,
        sourceApp: parsed.sourceApp || platform,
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
