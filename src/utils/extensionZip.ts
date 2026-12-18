import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import {
  EXTENSION_VERSION,
  generateExtensionFiles,
  type ExtensionBuildOptions,
} from './extensionBuilder.ts';
import { generateExtensionIconPng } from './pngIcon.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..', '..');

/**
 * Single root folder inside the generated ZIP archive so extracting it
 * never scatters loose files across the user's download directory.
 */
export const EXTENSION_ZIP_ROOT_FOLDER = 'photoclipper-extension';

/**
 * Self-contained offline Tesseract.js WASM + English LSTM quantized model assets
 * bundled directly inside `photoclipper-extension/ocr/` (zero remote CDN calls).
 */
export const BUNDLED_OCR_ASSETS: ReadonlyArray<{ zipPath: string; sourceRelPath: string }> = [
  {
    zipPath: 'ocr/tesseract.min.js',
    sourceRelPath: 'node_modules/tesseract.js/dist/tesseract.min.js',
  },
  {
    zipPath: 'ocr/worker.min.js',
    sourceRelPath: 'node_modules/tesseract.js/dist/worker.min.js',
  },
  {
    zipPath: 'ocr/tesseract-core-lstm.wasm.js',
    sourceRelPath: 'node_modules/tesseract.js-core/tesseract-core-lstm.wasm.js',
  },
  {
    zipPath: 'ocr/eng.traineddata.gz',
    sourceRelPath: 'node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',
  },
];

export interface BuiltExtensionZip {
  buffer: Buffer;
  fileName: string;
  rootFolder: string;
  fileCount: number;
}

export async function buildExtensionZipBuffer(
  options: ExtensionBuildOptions = {},
): Promise<BuiltExtensionZip> {
  const files = generateExtensionFiles(options);

  const zip = new JSZip();
  const root = zip.folder(EXTENSION_ZIP_ROOT_FOLDER);
  if (!root) {
    throw new Error('Gagal membuat folder root arsip ZIP ekstensi.');
  }

  for (const file of files) {
    root.file(file.path, file.content);
  }

  root.file('icons/icon16.png', generateExtensionIconPng(16));
  root.file('icons/icon48.png', generateExtensionIconPng(48));
  root.file('icons/icon128.png', generateExtensionIconPng(128));

  for (const asset of BUNDLED_OCR_ASSETS) {
    const absPath = path.join(PROJECT_ROOT, asset.sourceRelPath);
    if (!fs.existsSync(absPath)) {
      throw new Error(`Berkas OCR lokal tidak ditemukan: ${asset.sourceRelPath}`);
    }
    const content = fs.readFileSync(absPath);
    // eng.traineddata.gz is already gzip-compressed; STORE avoids wasting CPU re-compressing it
    const isAlreadyCompressed = asset.zipPath.endsWith('.gz');
    root.file(asset.zipPath, content, {
      compression: isAlreadyCompressed ? 'STORE' : 'DEFLATE',
      compressionOptions: isAlreadyCompressed ? undefined : { level: 6 },
    });
  }

  const buffer = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  return {
    buffer,
    fileName: `photoclipper-extension-v${EXTENSION_VERSION}.zip`,
    rootFolder: EXTENSION_ZIP_ROOT_FOLDER,
    fileCount: files.length + 3 + BUNDLED_OCR_ASSETS.length,
  };
}
