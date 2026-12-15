import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_EXTENSION_API_URL, EXTENSION_VERSION } from '../src/utils/extensionBuilder.ts';
import { buildExtensionZipBuffer } from '../src/utils/extensionZip.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');
const releaseDir = path.join(projectRoot, 'release');

async function main() {
  const apiBaseUrl = process.env.EXTENSION_API_BASE_URL || DEFAULT_EXTENSION_API_URL;
  const { buffer, fileName, rootFolder, fileCount } = await buildExtensionZipBuffer({
    apiBaseUrl,
  });

  fs.mkdirSync(releaseDir, { recursive: true });

  const versionedPath = path.join(releaseDir, fileName);
  const latestPath = path.join(releaseDir, 'photoclipper-extension.zip');

  fs.writeFileSync(versionedPath, buffer);
  fs.writeFileSync(latestPath, buffer);

  console.log(
    `Built PhotoClipper v${EXTENSION_VERSION} (${fileCount} files inside "${rootFolder}/")`,
  );
  console.log(`- ${path.relative(projectRoot, versionedPath)} (${buffer.length} bytes)`);
  console.log(`- ${path.relative(projectRoot, latestPath)} (${buffer.length} bytes)`);
}

main().catch((err) => {
  console.error('Failed to build extension ZIP:', err);
  process.exit(1);
});
