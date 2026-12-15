import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type, ThinkingLevel } from '@google/genai';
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
    try {
      const { imageBase64, mimeType } = req.body ?? {};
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

      const ai = createGeminiClient();
      if (!ai) {
        res.status(503).json({
          code: 'ERR_NETWORK_API',
          error: 'GEMINI_API_KEY belum terkonfigurasi di server. Gunakan mode Deteksi Lokal Cepat atau atur Secrets.',
        });
        return;
      }

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: {
          parts: [
            {
              inlineData: {
                mimeType: safeMime,
                data: cleanBase64,
              },
            },
            {
              text:
                'Analisis gambar ini. Tentukan apakah ini screenshot postingan Instagram atau Facebook (atau bukan keduanya). ' +
                'Jika ini screenshot postingan Instagram atau Facebook:\n' +
                '1. Identifikasi platform ("instagram" atau "facebook"). Jika bukan screenshot sosmed (misalnya foto kamera biasa tanpa UI aplikasi), isi "unknown".\n' +
                '2. Baca persis username (untuk Instagram, tanpa @) atau nama akun/halaman (untuk Facebook) dari header postingan.\n' +
                '3. Deteksi kotak batas (bounding box) tepat di sekeliling area FOTO utama saja (buang status bar, header akun, tombol like/komentar, caption, dan bilah navigasi bawah). ' +
                'Berikan koordinat ternormalisasi 0.0 sampai 1.0: x (tepi kiri), y (tepi atas), width (lebar), height (tinggi).\n' +
                'Berikan alasan singkat dalam Bahasa Indonesia.',
            },
          ],
        },
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              platform: {
                type: Type.STRING,
                description: 'instagram, facebook, or unknown',
              },
              accountName: {
                type: Type.STRING,
                description: 'Instagram username (without @) or Facebook account/page name, empty string if unknown',
              },
              x: { type: Type.NUMBER, description: 'Normalized left coordinate 0..1' },
              y: { type: Type.NUMBER, description: 'Normalized top coordinate 0..1' },
              width: { type: Type.NUMBER, description: 'Normalized width 0..1' },
              height: { type: Type.NUMBER, description: 'Normalized height 0..1' },
              confidence: { type: Type.NUMBER, description: 'Confidence 0..1' },
              reasoning: { type: Type.STRING, description: 'Short explanation in Bahasa Indonesia' },
            },
            required: ['platform', 'accountName', 'x', 'y', 'width', 'height', 'confidence', 'reasoning'],
          },
        },
      });

      const rawText = (response.text ?? '').trim();
      if (!rawText) {
        res.status(502).json({
          code: 'ERR_NETWORK_API',
          error: 'Model Vision tidak mengembalikan hasil JSON.',
        });
        return;
      }

      const parsed = JSON.parse(rawText) as {
        platform?: string;
        accountName?: string;
        x?: number;
        y?: number;
        width?: number;
        height?: number;
        confidence?: number;
        reasoning?: string;
      };

      const platform: Platform =
        parsed.platform === 'instagram' || parsed.platform === 'facebook'
          ? parsed.platform
          : 'unknown';

      const cropBox: CropBox = {
        x: Number(parsed.x ?? 0),
        y: Number(parsed.y ?? 0),
        width: Number(parsed.width ?? 1),
        height: Number(parsed.height ?? 1),
      };

      if (platform === 'unknown') {
        res.status(200).json({
          platform: 'unknown',
          accountName: '',
          formattedDescription: '',
          cropBox,
          confidence: Number(parsed.confidence ?? 0.1),
          engineUsed: 'gemini',
          reasoning: parsed.reasoning || 'Gambar tidak terdeteksi sebagai screenshot Instagram atau Facebook.',
        });
        return;
      }

      const descCheck = formatPhotoDescription(platform, parsed.accountName ?? '');
      const boxCheck = validateCropBox(cropBox);

      if (!boxCheck.valid) {
        res.status(422).json({
          code: boxCheck.error.code,
          error: boxCheck.error.detail,
        });
        return;
      }

      res.status(200).json({
        platform,
        accountName: descCheck.ok ? descCheck.cleanAccount : (parsed.accountName ?? ''),
        formattedDescription: descCheck.ok ? descCheck.text : '',
        cropBox: boxCheck.clamped,
        confidence: Math.max(0, Math.min(1, Number(parsed.confidence ?? 0.9))),
        engineUsed: 'gemini',
        reasoning: parsed.reasoning || 'Analisis Gemini Vision berhasil.',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Terjadi kesalahan saat menganalisis screenshot.';
      res.status(500).json({
        code: 'ERR_NETWORK_API',
        error: msg,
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

      const { buffer, fileName } = await buildExtensionZipBuffer({
        shortcuts: safeShortcuts,
        apiBaseUrl: typeof apiBaseUrl === 'string' ? apiBaseUrl : process.env.APP_URL,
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
