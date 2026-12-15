import JSZip from 'jszip';
import {
  EXTENSION_VERSION,
  generateExtensionFiles,
  type ExtensionBuildOptions,
} from './extensionBuilder.ts';
import { generateExtensionIconPng } from './pngIcon.ts';

/**
 * Single root folder inside the generated ZIP archive so extracting it
 * never scatters loose files across the user's download directory.
 */
export const EXTENSION_ZIP_ROOT_FOLDER = 'photoclipper-extension';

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

  const buffer = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 9 },
  });

  return {
    buffer,
    fileName: `photoclipper-extension-v${EXTENSION_VERSION}.zip`,
    rootFolder: EXTENSION_ZIP_ROOT_FOLDER,
    fileCount: files.length + 3,
  };
}
