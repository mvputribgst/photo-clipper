import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { generateExtensionFiles } from './extensionBuilder.ts';
import {
  STANDARD_ASPECT_RATIOS,
  computeSignedEdgeAdjustmentsFromDualZone,
  decomposeEdgeAdjustmentsToShiftAndResize,
  detectPhotoBoundsFromRGBA,
  fuseDualZoneEvaluations,
  snapCropBoxToStandardAspectRatio,
} from './cropEngine.ts';
import {
  detectStoriesTrayInStripRGBA,
  parseLocalUsernameFromOcr,
  planLocalUsernameRois,
} from './localUsernameOcr.ts';
import {
  extractFileNameHintFromInfoText,
  parsePlatformHintFromFileName,
} from './filenameHint.ts';
import { formatPhotoDescription } from './formatter.ts';
import {
  hashAnonymousHandle,
  sanitizeScreenshotFileName,
  scrubLogObject,
  scrubLogText,
} from './logPrivacy.ts';

interface ExtensionEngineApi {
  STANDARD_ASPECT_RATIOS: typeof STANDARD_ASPECT_RATIOS;
  detectPhotoBoundsFromRGBA: typeof detectPhotoBoundsFromRGBA;
  snapCropBoxToStandardAspectRatio: typeof snapCropBoxToStandardAspectRatio;
  computeSignedEdgeAdjustmentsFromDualZone: typeof computeSignedEdgeAdjustmentsFromDualZone;
  decomposeEdgeAdjustmentsToShiftAndResize: typeof decomposeEdgeAdjustmentsToShiftAndResize;
  fuseDualZoneEvaluations: typeof fuseDualZoneEvaluations;
  planLocalUsernameRois: typeof planLocalUsernameRois;
  detectStoriesTrayInStripRGBA: typeof detectStoriesTrayInStripRGBA;
  parseLocalUsernameFromOcr: typeof parseLocalUsernameFromOcr;
  parsePlatformHintFromFileName: typeof parsePlatformHintFromFileName;
  extractFileNameHintFromInfoText: typeof extractFileNameHintFromInfoText;
  formatDescription: (platform: string, accountName: string) => string | null;
}

interface ExtensionLoggerApi {
  scrubSensitiveText: (input: string) => string;
  scrubSensitiveData: (value: unknown) => unknown;
  sanitizeScreenshotFileName: (name: string) => string;
  hashAnonymousHandle: (handle: string) => string;
}

/** Normalize VM-realm objects/arrays into host-realm plain JSON values for assert.deepEqual. */
function toPlain<T>(val: T): T {
  return JSON.parse(JSON.stringify(val)) as T;
}

function loadExtensionSandboxedGlobals(): {
  engine: ExtensionEngineApi;
  logger: ExtensionLoggerApi;
} {
  const files = generateExtensionFiles();
  const cropEngineCode = files.find((f) => f.path === 'crop-engine.js')?.content;
  const loggerCode = files.find((f) => f.path === 'logger.js')?.content;
  assert.ok(cropEngineCode, 'crop-engine.js must be generated');
  assert.ok(loggerCode, 'logger.js must be generated');

  const sandbox: Record<string, unknown> = {
    Math,
    Date,
    RegExp,
    Array,
    Object,
    String,
    Number,
    Boolean,
    JSON,
    Set,
    Map,
    Uint8Array,
    Uint8ClampedArray,
    Int32Array,
    Float32Array,
    Float64Array,
    Error,
    console,
    chrome: {
      storage: { local: { get: async () => ({}), set: async () => {} } },
      runtime: { sendMessage: async () => ({ ok: true }) },
    },
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  const ctx = vm.createContext(sandbox);
  vm.runInContext(cropEngineCode, ctx, { filename: 'crop-engine.js' });
  vm.runInContext(loggerCode, ctx, { filename: 'logger.js' });

  const engine = sandbox.PhotoClipperEngine as ExtensionEngineApi;
  const logger = sandbox.PhotoClipperLogger as ExtensionLoggerApi;
  assert.ok(engine, 'PhotoClipperEngine global must be registered');
  assert.ok(logger, 'PhotoClipperLogger global must be registered');
  return { engine, logger };
}

function makeSyntheticScreenshotRGBA(
  width: number,
  height: number,
  bgRgb: [number, number, number],
  photoRect: { x0: number; y0: number; x1: number; y1: number },
): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const inPhoto =
        x >= photoRect.x0 && x < photoRect.x1 && y >= photoRect.y0 && y < photoRect.y1;
      if (inPhoto) {
        const rx = (x - photoRect.x0) / Math.max(1, photoRect.x1 - photoRect.x0);
        const ry = (y - photoRect.y0) / Math.max(1, photoRect.y1 - photoRect.y0);
        const wave = Math.sin(x * 0.25) * 35 + Math.cos(y * 0.2) * 30;
        data[idx] = Math.max(0, Math.min(255, Math.round(70 + rx * 145 + wave)));
        data[idx + 1] = Math.max(0, Math.min(255, Math.round(115 + ry * 95 - wave * 0.5)));
        data[idx + 2] = Math.max(0, Math.min(255, Math.round(180 - rx * 80 + wave * 0.3)));
        data[idx + 3] = 255;
      } else {
        data[idx] = bgRgb[0];
        data[idx + 1] = bgRgb[1];
        data[idx + 2] = bgRgb[2];
        data[idx + 3] = 255;
      }
    }
  }
  return data;
}

const { engine: extEngine, logger: extLogger } = loadExtensionSandboxedGlobals();

test('Parity: detectPhotoBoundsFromRGBA matches between web TS and extension crop-engine.js (dark & light feeds)', () => {
  const scenarios: Array<{
    name: string;
    bg: [number, number, number];
    rect: { x0: number; y0: number; x1: number; y1: number };
  }> = [
    {
      name: 'Instagram Dark 4:5',
      bg: [12, 12, 14],
      rect: { x0: 0, y0: 96, x1: 270, y1: 432 },
    },
    {
      name: 'Instagram Light 1:1',
      bg: [255, 255, 255],
      rect: { x0: 0, y0: 110, x1: 270, y1: 380 },
    },
    {
      name: 'Padded Card Light',
      bg: [248, 249, 250],
      rect: { x0: 18, y0: 105, x1: 252, y1: 410 },
    },
  ];

  for (const s of scenarios) {
    const rgba = makeSyntheticScreenshotRGBA(270, 540, s.bg, s.rect);
    const webRes = detectPhotoBoundsFromRGBA(rgba, 270, 540);
    const extRes = extEngine.detectPhotoBoundsFromRGBA(rgba, 270, 540);

    assert.equal(extRes.isSocialScreenshot, webRes.isSocialScreenshot, `${s.name}: isSocialScreenshot mismatch`);
    assert.equal(extRes.hasTrimmableBorder, webRes.hasTrimmableBorder, `${s.name}: hasTrimmableBorder mismatch`);
    assert.equal(extRes.theme, webRes.theme, `${s.name}: theme mismatch`);
    for (const axis of ['x', 'y', 'width', 'height'] as const) {
      assert.ok(
        Math.abs(extRes.cropBox[axis] - webRes.cropBox[axis]) <= 0.002,
        `${s.name}: cropBox.${axis} drift web=${webRes.cropBox[axis]} vs ext=${extRes.cropBox[axis]}`,
      );
    }
  }
});

test('Parity: snapCropBoxToStandardAspectRatio & dual-zone math match web TS vs extension JS', () => {
  assert.equal(extEngine.STANDARD_ASPECT_RATIOS.length, STANDARD_ASPECT_RATIOS.length);

  // Near 4:5 (0.8) portrait photo inside a 9:16 (1080/1920) screenshot
  const rawBox = { x: 0, y: 0.16, width: 1, height: 0.695 };
  const imageAspect = 1080 / 1920;
  const webSnap = snapCropBoxToStandardAspectRatio(rawBox, imageAspect);
  const extSnap = extEngine.snapCropBoxToStandardAspectRatio(rawBox, imageAspect);

  assert.equal(webSnap.snapped, true, 'near-4:5 box should snap');
  assert.equal(extSnap.snapped, webSnap.snapped);
  assert.equal(extSnap.matchedLabel, webSnap.matchedLabel);
  for (const axis of ['x', 'y', 'width', 'height'] as const) {
    assert.ok(
      Math.abs(extSnap.cropBox[axis] - webSnap.cropBox[axis]) <= 0.001,
      `snapCropBox.${axis} mismatch`,
    );
  }

  const idealBoxInCapture = { x: 0.22, y: 0.16, width: 0.56, height: 0.68 };
  const frameBoxInCapture = { x: 0.2, y: 0.2, width: 0.6, height: 0.64 };
  const webAdj = computeSignedEdgeAdjustmentsFromDualZone(idealBoxInCapture, frameBoxInCapture);
  const extAdj = extEngine.computeSignedEdgeAdjustmentsFromDualZone(idealBoxInCapture, frameBoxInCapture);
  assert.equal(webAdj.hasAdjustment, true);
  assert.deepEqual(toPlain(extAdj), toPlain(webAdj));

  const webDecomp = decomposeEdgeAdjustmentsToShiftAndResize(webAdj.edgeAdjustments);
  const extDecomp = extEngine.decomposeEdgeAdjustmentsToShiftAndResize(extAdj.edgeAdjustments);
  assert.deepEqual(toPlain(extDecomp), toPlain(webDecomp));
});

test('Parity: filename hints, OCR ROI planner, and local username parser match web TS vs extension JS', () => {
  const sampleNames = [
    'Screenshot_20261213-084210_Instagram.png',
    'Screenshot_2026-05-01-12-00-00_com.facebook.katana.jpg',
    'Screenshot_20260401_TikTok.png',
    'Screenshot_20260401_X.png',
    'Screenshot_20260401_Tinder.png',
    'IMG_20260401_140022.jpg',
  ];

  for (const name of sampleNames) {
    const webHint = parsePlatformHintFromFileName(name, 'info_panel_text');
    const extHint = extEngine.parsePlatformHintFromFileName(name, 'info_panel_text');
    assert.equal(
      extHint?.platformHint ?? null,
      webHint?.platformHint ?? null,
      `platformHint mismatch for ${name}`,
    );
    assert.equal(extHint?.isScreenshot ?? null, webHint?.isScreenshot ?? null);
    assert.equal(extHint?.isCameraPhoto ?? null, webHint?.isCameraPhoto ?? null);
  }

  const infoText = 'Detail\nScreenshot_20261213-084210_Instagram.png\n1080 × 1920\n2.1 MB';
  assert.equal(
    extEngine.extractFileNameHintFromInfoText(infoText)?.platformHint ?? null,
    extractFileNameHintFromInfoText(infoText)?.platformHint ?? null,
  );

  const cropBox = { x: 0, y: 0.19, width: 1, height: 0.56 };
  const webRois = planLocalUsernameRois(cropBox);
  const extRois = extEngine.planLocalUsernameRois(cropBox);
  assert.equal(extRois.length, webRois.length);
  assert.deepEqual(
    toPlain(extRois.map((r) => r.zone)),
    toPlain(webRois.map((r) => r.zone)),
  );

  const ocrRegions = [
    { zone: 'post_header' as const, text: 'kopi.senja_id   Ikuti\nJakarta Selatan', confidence: 91 },
    { zone: 'post_caption' as const, text: 'kopi.senja_id Pagi yang hangat di Bandung', confidence: 88 },
  ];
  const webParsed = parseLocalUsernameFromOcr(ocrRegions, { platformHint: 'instagram' });
  const extParsed = extEngine.parseLocalUsernameFromOcr(ocrRegions, { platformHint: 'instagram' });
  assert.equal(extParsed.platform, webParsed.platform);
  assert.equal(extParsed.accountName, webParsed.accountName);
  assert.equal(extParsed.source, webParsed.source);

  const blankStrip = new Uint8ClampedArray(200 * 50 * 4).fill(18);
  for (let i = 3; i < blankStrip.length; i += 4) blankStrip[i] = 255;
  assert.equal(
    extEngine.detectStoriesTrayInStripRGBA(blankStrip, 200, 50, [18, 18, 18]).isStoriesTray,
    detectStoriesTrayInStripRGBA(blankStrip, 200, 50, [18, 18, 18]).isStoriesTray,
  );
});

test('Parity: formatter description outputs match web TS vs extension JS across all 5 platforms', () => {
  const cases: Array<[Parameters<typeof formatPhotoDescription>[0], string]> = [
    ['instagram', '@kopi_senja'],
    ['facebook', 'Warung Kopi Nusantara'],
    ['tiktok', '@chef_nusantara'],
    ['twitter', '@tech_id'],
    ['tinder', 'Nadia 24'],
  ];

  for (const [platform, rawName] of cases) {
    const webFmt = formatPhotoDescription(platform, rawName);
    const extFormatted = extEngine.formatDescription(platform, rawName);
    assert.equal(webFmt.ok, true);
    if (!webFmt.ok) continue;
    assert.equal(
      extFormatted,
      webFmt.text,
      `format description mismatch for ${platform}: web=${webFmt.text} vs ext=${extFormatted}`,
    );
  }
});

test('Parity: privacy scrubber in extension logger.js matches web logPrivacy.ts redaction invariants', () => {
  const sensitiveSample =
    'Akun Google: mvputri@example.com — https://photos.google.com/photo/AF1QipN8x2SecretPhotoId999 — Instagram @rahasia_user_123';
  const webText = scrubLogText(sensitiveSample);
  const extText = extLogger.scrubSensitiveText(sensitiveSample);

  for (const out of [webText, extText]) {
    assert.ok(!out.includes('mvputri@example.com'), 'email must be redacted');
    assert.ok(!out.includes('AF1QipN8x2SecretPhotoId999'), 'Google Photos ID must be redacted');
    assert.ok(!out.includes('rahasia_user_123'), 'social handle must be redacted');
  }
  assert.equal(extText, webText, 'scrubbed text must match identically between web and extension');

  assert.equal(
    extLogger.hashAnonymousHandle('@kopi_senja_99'),
    hashAnonymousHandle('@kopi_senja_99'),
    'anonymous handle hash must match identically',
  );

  assert.equal(
    extLogger.sanitizeScreenshotFileName('Screenshot_20261230-112233_Instagram_BudiSantoso.png'),
    sanitizeScreenshotFileName('Screenshot_20261230-112233_Instagram_BudiSantoso.png'),
    'sanitized filename must match identically',
  );

  const diagPayload = {
    platform: 'instagram',
    accountName: '@rahasia_user_123',
    email: 'private@gmail.com',
    cropBox: { x: 0, y: 0.19, width: 1, height: 0.56 },
    token: 'secret-token-should-strip',
  };
  const webObj = scrubLogObject(diagPayload) as Record<string, unknown>;
  const extObj = extLogger.scrubSensitiveData(diagPayload) as Record<string, unknown>;

  assert.deepEqual(toPlain(extObj.cropBox), toPlain(webObj.cropBox), 'diagnostic cropBox must be preserved identically');
  assert.equal(extObj.platform, webObj.platform);
  assert.ok(!JSON.stringify(extObj).includes('rahasia_user_123'));
  assert.ok(!JSON.stringify(extObj).includes('private@gmail.com'));
  assert.ok(!JSON.stringify(extObj).includes('secret-token-should-strip'));
});
