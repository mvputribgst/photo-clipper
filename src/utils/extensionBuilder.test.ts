import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import JSZip from 'jszip';
import {
  DEFAULT_EXTENSION_API_URL,
  EXTENSION_VERSION,
  generateExtensionFiles,
  sanitizeExtensionApiUrl,
} from './extensionBuilder';
import { buildExtensionZipBuffer, EXTENSION_ZIP_ROOT_FOLDER } from './extensionZip';
import { generateExtensionIconPng } from './pngIcon';
import { DEFAULT_SHORTCUTS } from './shortcuts';
import { parseImportedLogsJson } from './logger';

test('generateExtensionFiles outputs valid MV3 v1.2.0 manifest with scripting permission, crop_only, and custom shortcuts', () => {
  const customShortcuts = DEFAULT_SHORTCUTS.map((s) =>
    s.id === 'crop_and_describe' ? { ...s, combo: 'Alt+Shift+X' } : s,
  );
  const files = generateExtensionFiles({
    shortcuts: customShortcuts,
    apiBaseUrl: 'https://example.run.app/',
  });

  const manifestFile = files.find((f) => f.path === 'manifest.json');
  assert.ok(manifestFile, 'manifest.json must exist');

  const manifest = JSON.parse(manifestFile.content);
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, EXTENSION_VERSION);
  assert.equal(EXTENSION_VERSION, '1.3.0');
  assert.ok(manifest.permissions.includes('scripting'), 'scripting permission required for auto-inject');
  assert.equal(manifest.commands.crop_and_describe.suggested_key.default, 'Alt+Shift+X');
  assert.equal(manifest.commands.crop_only.suggested_key.default, 'Alt+W');
  assert.equal(manifest.commands.describe_only.suggested_key.default, 'Alt+S');
  assert.ok(manifest.host_permissions.includes('<all_urls>'), '<all_urls> required for captureVisibleTab from floating badge');
  assert.ok(manifest.host_permissions.includes('https://photos.google.com/*'));
  assert.ok(manifest.host_permissions.includes('https://example.run.app/*'));

  const contentJs = files.find((f) => f.path === 'content.js')?.content ?? '';
  assert.ok(contentJs.includes('initFloatingLightboxBadge'), 'content.js must include floating lightbox badge');
  assert.ok(contentJs.includes('inspectGrabHandles'), 'content.js must inspect Google Photos grab handles');
  assert.ok(contentJs.includes('waitForSettledGrabHandles'), 'content.js must wait for settled grab handles');
  assert.ok(contentJs.includes('waitForHandlesStable'), 'content.js must wait for auto-zoom reflow between drags');
  assert.ok(contentJs.includes('getSafeHandleGrabPoint'), 'content.js must grab exposed outer handle corner');
  assert.ok(contentJs.includes('activateGooglePhotosEditMode'), 'content.js must retry opening Edit mode');
  assert.ok(contentJs.includes('ERR_CROP_DRAG_NO_EFFECT'), 'content.js must throw on zero-movement drags');
  assert.ok(contentJs.includes('prepareImageForVisionApi'), 'content.js must downscale payload before Vision API');
  assert.ok(contentJs.includes('crop_only'), 'content.js must support crop_only mode');

  const popupHtml = files.find((f) => f.path === 'popup.html')?.content ?? '';
  assert.ok(popupHtml.includes('btn-run-crop-only'), 'popup.html must include Crop Saja button');

  const optionsHtml = files.find((f) => f.path === 'options.html')?.content ?? '';
  assert.ok(optionsHtml.includes('sc-crop-only'), 'options.html must include Crop Saja shortcut input');

  const requiredPaths = [
    'background.js',
    'content.js',
    'crop-engine.js',
    'logger.js',
    'popup.html',
    'popup.js',
    'options.html',
    'options.js',
  ];
  for (const p of requiredPaths) {
    assert.ok(files.some((f) => f.path === p), `Missing required extension file: ${p}`);
  }
});

test('every generated extension JavaScript file parses cleanly with zero syntax errors', () => {
  const files = generateExtensionFiles({
    apiBaseUrl: 'https://example.run.app',
  });
  const jsFiles = files.filter((f) => f.language === 'javascript');
  assert.ok(jsFiles.length >= 6);

  for (const file of jsFiles) {
    assert.doesNotThrow(() => {
      new vm.Script(file.content, { filename: file.path });
    }, `Syntax error in generated ${file.path}`);
  }
});

test('generated crop-engine.js strips dark pillarboxed editor canvas accurately', () => {
  const files = generateExtensionFiles();
  const cropEngineFile = files.find((f) => f.path === 'crop-engine.js');
  assert.ok(cropEngineFile);

  const sandbox: Record<string, unknown> = { window: {} };
  vm.runInNewContext(cropEngineFile.content, sandbox);
  const engine = (sandbox.window as Record<string, unknown>).PhotoClipperEngine as {
    detectRenderedFrameInViewportRGBA: (
      data: Uint8ClampedArray,
      w: number,
      h: number,
    ) => { found: boolean; rect: { x: number; y: number; width: number; height: number } };
  };

  // Simulate 300x200 black Google Photos editor stage with 100x200 portrait screenshot centered at x=100..199
  const W = 300;
  const H = 200;
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const inPortrait = x >= 100 && x < 200;
      rgba[i] = inPortrait ? 235 : 14;
      rgba[i + 1] = inPortrait ? 235 : 14;
      rgba[i + 2] = inPortrait ? 235 : 16;
      rgba[i + 3] = 255;
    }
  }

  const result = engine.detectRenderedFrameInViewportRGBA(rgba, W, H);
  assert.equal(result.found, true);
  assert.ok(Math.abs(result.rect.x - 100) <= 2, `expected x ~100, got ${result.rect.x}`);
  assert.ok(Math.abs(result.rect.width - 100) <= 4, `expected width ~100, got ${result.rect.width}`);
});

test('sanitizeExtensionApiUrl blocks unsafe protocols and accepts https or localhost', () => {
  assert.equal(sanitizeExtensionApiUrl('javascript:alert(1)'), '');
  assert.equal(sanitizeExtensionApiUrl('http://evil.example.com'), '');
  assert.equal(sanitizeExtensionApiUrl('http://localhost:3000/api'), 'http://localhost:3000');
  assert.equal(sanitizeExtensionApiUrl('https://my-app.run.app/foo'), 'https://my-app.run.app');
});

test('generateExtensionIconPng emits valid PNG magic header', () => {
  const png = generateExtensionIconPng(48);
  assert.equal(png[0], 137);
  assert.equal(png[1], 80);
  assert.equal(png[2], 78);
  assert.equal(png[3], 71);
  assert.ok(png.length > 200);
});

test('parseImportedLogsJson imports Chrome extension exported debug JSON cleanly', () => {
  const sampleExport = JSON.stringify({
    exportedAt: '2026-12-14T11:19:51.051Z',
    logs: [
      {
        id: 'log_1',
        timestamp: '2026-12-14T11:19:43.429Z',
        level: 'ERROR',
        stage: 'CROP_EDITOR',
        errorCode: 'ERR_USERNAME_NOT_FOUND',
        message: 'Username tidak terbaca',
      },
    ],
  });
  const res = parseImportedLogsJson(sampleExport);
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.logs.length, 1);
    assert.equal(res.logs[0].errorCode, 'ERR_USERNAME_NOT_FOUND');
  }

  const bad = parseImportedLogsJson('{not valid json');
  assert.equal(bad.ok, false);
});

test('buildExtensionZipBuffer stores every file inside a single photoclipper-extension/ folder with zero loose root files', async () => {
  const { buffer, fileName, rootFolder } = await buildExtensionZipBuffer({
    apiBaseUrl: 'https://example.run.app',
  });
  assert.equal(rootFolder, EXTENSION_ZIP_ROOT_FOLDER);
  assert.match(fileName, /^photoclipper-extension-v\d+\.\d+\.\d+\.zip$/);

  const loaded = await JSZip.loadAsync(buffer);
  const entryNames = Object.keys(loaded.files);
  assert.ok(entryNames.length >= 15);

  for (const name of entryNames) {
    assert.ok(
      name.startsWith(`${EXTENSION_ZIP_ROOT_FOLDER}/`),
      `Unexpected root-level entry outside folder: ${name}`,
    );
  }

  assert.ok(loaded.files[`${EXTENSION_ZIP_ROOT_FOLDER}/manifest.json`]);
  assert.ok(loaded.files[`${EXTENSION_ZIP_ROOT_FOLDER}/icons/icon16.png`]);
  assert.ok(loaded.files[`${EXTENSION_ZIP_ROOT_FOLDER}/icons/icon48.png`]);
  assert.ok(loaded.files[`${EXTENSION_ZIP_ROOT_FOLDER}/icons/icon128.png`]);
});

test('generateExtensionFiles bakes DEFAULT_EXTENSION_API_URL into manifest and background by default', () => {
  const files = generateExtensionFiles();
  const manifest = JSON.parse(files.find((f) => f.path === 'manifest.json')!.content);
  const bg = files.find((f) => f.path === 'background.js')!.content;
  assert.ok(manifest.host_permissions.includes(`${DEFAULT_EXTENSION_API_URL}/*`));
  assert.ok(bg.includes(DEFAULT_EXTENSION_API_URL));
});
