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
  assert.equal(EXTENSION_VERSION, '1.17.1');
  assert.ok(manifest.permissions.includes('scripting'), 'scripting permission required for auto-inject');
  assert.ok(manifest.permissions.includes('offscreen'), 'offscreen permission required for MV3 offline OCR worker');
  assert.ok(
    manifest.content_security_policy?.extension_pages?.includes('wasm-unsafe-eval'),
    'MV3 CSP must allow wasm-unsafe-eval for offline Tesseract WASM',
  );
  assert.equal(manifest.commands.crop_and_describe.suggested_key.default, 'Alt+Shift+X');
  assert.equal(manifest.commands.crop_only.suggested_key.default, 'Alt+W');
  assert.equal(manifest.commands.describe_only.suggested_key.default, 'Alt+S');
  assert.ok(manifest.host_permissions.includes('<all_urls>'), '<all_urls> required for captureVisibleTab from floating badge');
  assert.ok(manifest.host_permissions.includes('https://photos.google.com/*'));
  assert.ok(manifest.host_permissions.includes('https://example.run.app/*'));

  const contentJs = files.find((f) => f.path === 'content.js')?.content ?? '';
  const backgroundJs = files.find((f) => f.path === 'background.js')?.content ?? '';
  const cropEngineJs = files.find((f) => f.path === 'crop-engine.js')?.content ?? '';
  const offscreenJs = files.find((f) => f.path === 'ocr-offscreen.js')?.content ?? '';
  assert.ok(contentJs.includes('initFloatingLightboxBadge'), 'content.js must include floating lightbox badge');
  assert.ok(contentJs.includes('inspectGrabHandles'), 'content.js must inspect Google Photos grab handles');
  assert.ok(contentJs.includes('waitForEditorCanvasReady'), 'content.js must wait for WebGL canvas paint before clicking Pangkas');
  assert.ok(contentJs.includes('waitForSettledGrabHandles'), 'content.js must wait for settled grab handles');
  assert.ok(contentJs.includes('findSiblingEditorTab'), 'content.js must recover frozen 0x1px crop handles via tab toggle');
  assert.ok(contentJs.includes('waitForHandlesStable'), 'content.js must wait for auto-zoom reflow between drags');
  assert.ok(contentJs.includes('closedLoopSource'), 'content.js must perform closed-loop auto-zoom calibration');
  assert.ok(contentJs.includes('snapCropBoxToStandardAspectRatio'), 'content.js must snap crop boxes to standard ratios');
  assert.ok(contentJs.includes('refineCropBoxOnOriginalRGBA'), 'content.js must run Pillar 1 pre-drag clean-image boundary snapping');
  assert.ok(contentJs.includes('measureActualCropAgainstOriginalRGBA'), 'content.js must run Pillar 2 NCC post-drag reference registration');
  assert.ok(contentJs.includes('ncc_aligned_stop'), 'content.js must stop immediately without Pass 2 when NCC confirms alignment');
  assert.ok(contentJs.includes('openFeedbackCorrectionBar'), 'content.js must include Dislike manual crop correction bar');
  assert.ok(contentJs.includes('measureUserCorrectedCropInGooglePhotos'), 'content.js must measure user-corrected crop via NCC');
  assert.ok(contentJs.includes('allowAspectChange: true'), 'content.js must enable aspect-aware NCC for user-corrected crop measurement');
  assert.ok(contentJs.includes('isDirectLightboxImg'), 'content.js must skip editor pillarbox stripping on direct lightbox <img> captures');
  assert.ok(contentJs.includes('fullRunDiagnostics'), 'content.js must attach fullRunDiagnostics to FEEDBACK entries');
  assert.ok(contentJs.includes('compactRunLogs'), 'content.js must compact clean successful runs into 1 concise log entry');
  assert.ok(contentJs.includes('isSensitiveAccountButton'), 'content.js must exclude Google Account PII buttons from DOM snapshots');
  assert.ok(contentJs.includes('pass1VerticalCompPx'), 'content.js must calibrate Pass-1 Google Photos vertical frame offset');
  assert.ok(contentJs.includes('viewportHeightPx'), 'content.js must pass viewportHeightPx to NCC registration for pixel-aware pure shifts');
  assert.ok(contentJs.includes('dedupedStepLogs'), 'content.js must deduplicate fullRunDiagnostics stepLogs');
  assert.ok(cropEngineJs.includes('computeVerticalFrameOffsetCompensation'), 'crop-engine.js must export computeVerticalFrameOffsetCompensation');
  assert.ok(cropEngineJs.includes('computeCropFeedbackAnalysis'), 'crop-engine.js must export computeCropFeedbackAnalysis');
  assert.ok(cropEngineJs.includes('renderComparisonThumbnailDataUrl'), 'crop-engine.js must export renderComparisonThumbnailDataUrl');
  assert.ok(!contentJs.includes('buildOutsideBoostedVisionCanvas'), 'content.js must NOT use the 1.78x gamma outside booster that caused Stage 2 false positives');
  assert.ok(contentJs.includes('inspectCropInsideAndOutsideRGBA'), 'content.js must retain conservative dual-zone fallback');
  assert.ok(contentJs.includes('captureAndInspectCropDualZone'), 'content.js must capture expanded inside+outside region when NCC falls back');
  assert.ok(contentJs.includes('fuseDualZoneEvaluations'), 'content.js must fuse Vision and Local Pixel dual-zone evaluations');
  assert.ok(contentJs.includes('tryDirectPhotoPanInsideFrame'), 'content.js must attempt direct photo pan-shift for opposing edge offsets');
  assert.ok(contentJs.includes('br_expand_first'), 'content.js must expand BR outward before trimming TL inward to prevent auto-zoom clamping');
  assert.ok(contentJs.includes('zeroPinchAnchored'), 'content.js must anchor uncropped edges outside handle center to prevent horizontal pinch/zoom');
  assert.ok(contentJs.includes('full_bleed_horizontal_guard'), 'content.js must guard full-bleed horizontal mobile screenshots against jitter');
  assert.ok(contentJs.includes('plainPhotoFallback'), 'content.js must support non-failing plain-photo fallback when username/text is absent');
  assert.ok(contentJs.includes('alreadyCleanPhoto'), 'content.js must finish cleanly on already-clean plain photos without error');
  assert.ok(!contentJs.includes('hadDescWarning'), 'content.js must NOT fail crop workflows with hadDescWarning when username is absent');
  assert.ok(contentJs.includes('runLocalUsernameOcr'), 'content.js must run offline local username OCR');
  assert.ok(backgroundJs.includes('RUN_LOCAL_OCR'), 'background.js must route RUN_LOCAL_OCR to offscreen document');
  assert.ok(backgroundJs.includes('ensureOffscreenOcrDocument'), 'background.js must manage offscreen OCR document');
  assert.ok(offscreenJs.includes('tesseract-core-lstm.wasm.js'), 'ocr-offscreen.js must load local bundled Tesseract WASM core');
  assert.ok(cropEngineJs.includes('hasTrimmableBorder'), 'crop-engine.js must detect thin Clear Mode / plain-photo trimmable borders');
  assert.ok(cropEngineJs.includes('TikTok @'), 'crop-engine.js must support TikTok @username formatting');
  assert.ok(cropEngineJs.includes('X @'), 'crop-engine.js must support Twitter/X @username formatting');
  assert.ok(cropEngineJs.includes('Tinder: '), 'crop-engine.js must support Tinder profile name formatting');
  assert.ok(cropEngineJs.includes('extractFileNameHintFromInfoText'), 'crop-engine.js must stitch & parse Info panel filenames');
  assert.ok(contentJs.includes('readFileNameHintWithAutoInfoPanel'), 'content.js must auto-read Info panel filename before OCR/Vision');
  assert.ok(backgroundJs.includes('reqBody.fileNameHint'), 'background.js must forward fileNameHint to Vision API');
  assert.ok(cropEngineJs.includes('detectStoriesTrayInStripRGBA'), 'crop-engine.js must reject Stories circles tray');
  assert.ok(cropEngineJs.includes('parseLocalUsernameFromOcr'), 'crop-engine.js must parse post-anchored local OCR usernames');
  assert.ok(contentJs.includes('verify_crop'), 'content.js must support Vision post-crop visual verification');
  assert.ok(backgroundJs.includes('reqBody.frameBox'), 'background.js must forward frameBox for dual-zone verify_crop');
  assert.ok(contentJs.includes('performTwoHandleCropPass'), 'content.js must run Pass 1 and Pass 2 via reusable two-handle pass');
  assert.ok(contentJs.includes('copyTextToClipboard'), 'content.js must auto-copy detected description to clipboard');
  assert.ok(contentJs.includes('getSafeHandleGrabPoint'), 'content.js must grab exposed outer handle corner');
  assert.ok(contentJs.includes('activateGooglePhotosEditMode'), 'content.js must retry opening Edit mode');
  assert.ok(contentJs.includes('ERR_CROP_DRAG_NO_EFFECT'), 'content.js must throw on zero-movement drags');
  assert.ok(contentJs.includes('prepareImageForVisionApi'), 'content.js must downscale payload before Vision API');
  assert.ok(contentJs.includes('crop_only'), 'content.js must support crop_only mode');
  assert.ok(!contentJs.includes('.SyBlvb, .wWyyKd'), 'getRotationSliderRect must not match full-stage .wWyyKd wrapper');

  const popupHtml = files.find((f) => f.path === 'popup.html')?.content ?? '';
  assert.ok(popupHtml.includes('btn-run-crop-only'), 'popup.html must include Crop Saja button');
  assert.ok(popupHtml.includes('popup-engine'), 'popup.html must include Detection Engine selector');

  const optionsHtml = files.find((f) => f.path === 'options.html')?.content ?? '';
  assert.ok(optionsHtml.includes('sc-crop-only'), 'options.html must include Crop Saja shortcut input');
  assert.ok(optionsHtml.includes('detection-engine'), 'options.html must include Detection Engine selector');
  assert.ok(optionsHtml.includes('auto-copy-desc'), 'options.html must include auto-copy description toggle');
  assert.ok(optionsHtml.includes('snap-standard-ratio'), 'options.html must include standard ratio snap toggle');
  assert.ok(optionsHtml.includes('visual-verify-crop'), 'options.html must include post-crop visual verify toggle');
  assert.ok(cropEngineJs.includes('renderBlurredComparisonThumbnailDataUrl'), 'crop-engine.js must export renderBlurredComparisonThumbnailDataUrl');
  assert.ok(backgroundJs.includes('PHOTOCLIPPER_QUEUE_SERVER_LOG'), 'background.js must handle server log auto-sync queue');
  assert.ok(backgroundJs.includes('DEFAULT_LOG_INGEST_TOKEN = ""'), 'client preview build must keep log ingest token empty');
  const popupCss = files.find((f) => f.path === 'popup.css')?.content ?? '';
  const optionsJs = files.find((f) => f.path === 'options.js')?.content ?? '';
  assert.ok(popupCss.includes('prefers-color-scheme: dark'), 'popup.css must support automatic dark mode');
  assert.ok(popupCss.includes(':root[data-theme="dark"]'), 'popup.css must support explicit dark theme override');
  assert.ok(optionsHtml.includes('prefers-color-scheme: dark'), 'options.html must support automatic dark mode');
  assert.ok(optionsHtml.includes('data-theme-option="dark"'), 'options.html must include Terang/Gelap/Sistem theme selector');
  assert.ok(optionsJs.includes('themeMode'), 'options.js must persist themeMode in extension storage');
  assert.ok(optionsHtml.includes('auto-sync-logs'), 'options.html must include automatic server log sync toggle');
  assert.ok(optionsHtml.includes('btn-export-logs'), 'options.html must include Export Logs button');
  assert.ok(optionsHtml.includes('btn-export-feedback-logs'), 'options.html must include Export Feedback Logs button');
  assert.ok(optionsHtml.includes('btn-clear-logs'), 'options.html must include Clear Logs button');

  const requiredPaths = [
    'background.js',
    'content.js',
    'crop-engine.js',
    'logger.js',
    'ocr-offscreen.html',
    'ocr-offscreen.js',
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

test('generated crop-engine.js strips dark pillarboxed editor canvas, snaps standard ratios, and inspects cropped edges', () => {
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
    detectPhotoBoundsFromRGBA: (
      data: Uint8ClampedArray,
      w: number,
      h: number,
    ) => { isSocialScreenshot: boolean; hasTrimmableBorder: boolean; cropBox: { x: number; y: number; width: number; height: number } };
    formatDescription: (platform: string, rawAccount: string) => string | null;
    snapCropBoxToStandardAspectRatio: (
      box: { x: number; y: number; width: number; height: number },
      imageAspect: number,
      opts?: { localCropBox?: { x: number; y: number; width: number; height: number } },
    ) => { snapped: boolean; matchedId: string | null; finalAspect: number; cropBox: { x: number; y: number; width: number; height: number } };
    inspectCroppedFrameEdgesRGBA: (
      data: Uint8ClampedArray,
      w: number,
      h: number,
      opts?: { origBgRgb?: [number, number, number] },
    ) => { clean: boolean; needsRefine: boolean; residual: { top: number; bottom: number; left: number; right: number } };
    inspectCropInsideAndOutsideRGBA: (
      data: Uint8ClampedArray,
      w: number,
      h: number,
      frameBoxPx: { x: number; y: number; width: number; height: number },
      opts?: { origBgRgb?: [number, number, number] },
    ) => {
      clean: boolean;
      overcropped: boolean;
      undercropped: boolean;
      edgeAdjustments: { left: number; top: number; right: number; bottom: number };
      edgeConfidence: { left: number; top: number; right: number; bottom: number };
      shiftSuggestion: { hasShift: boolean; shiftX: number; shiftY: number; isPureShift: boolean };
    };
    fuseDualZoneEvaluations: (
      visionEval: { ok: boolean; cropClean?: boolean; hasAdjustment?: boolean; edgeAdjustments?: { left?: number; top?: number; right?: number; bottom?: number } } | null,
      localEval: unknown,
    ) => {
      clean: boolean;
      source: string;
      edgeAdjustments: { left: number; top: number; right: number; bottom: number };
      shiftPlan: { hasShift: boolean; shiftY: number };
    };
    decomposeEdgeAdjustmentsToShiftAndResize: (
      adj: { left: number; top: number; right: number; bottom: number },
    ) => { hasShift: boolean; shiftX: number; shiftY: number; isPureShift: boolean };
    detectStoriesTrayInStripRGBA: (
      data: Uint8ClampedArray,
      w: number,
      h: number,
      bgRgb: [number, number, number],
    ) => { isStoriesTray: boolean; avatarClusterCount: number; reason: string };
    parseLocalUsernameFromOcr: (
      regions: Array<{ zone: string; text: string; storiesTrayDetected?: boolean }>,
      opts?: { platformHint?: string },
    ) => {
      found: boolean;
      formattedDescription: string;
      rejectedStoriesTray: boolean;
    };
    parsePlatformHintFromFileName: (
      fileName: string,
      source?: string,
    ) => { fileName: string; platformHint: string; appLabel: string; isScreenshot: boolean; isCameraPhoto: boolean } | null;
    extractFileNameHintFromInfoText: (
      rawText: string,
      source?: string,
    ) => { fileName: string; platformHint: string; appLabel: string; isScreenshot: boolean } | null;
    refineCropBoxOnOriginalRGBA: (
      data: Uint8ClampedArray,
      w: number,
      h: number,
      candidateBox: { x: number; y: number; width: number; height: number },
      opts?: { origBgRgb?: [number, number, number] },
    ) => { refined: boolean; cropBox: { x: number; y: number; width: number; height: number }; snappedEdges: string[] };
    measureActualCropAgainstOriginalRGBA: (
      origData: Uint8ClampedArray,
      origW: number,
      origH: number,
      postData: Uint8ClampedArray,
      postW: number,
      postH: number,
      intendedBox: { x: number; y: number; width: number; height: number },
      opts?: { insetNorm?: { left: number; top: number; right: number; bottom: number }; viewportHeightPx?: number },
    ) => { matched: boolean; aligned: boolean; ncc: number; edgeAdjustments: { left: number; top: number; right: number; bottom: number } };
    computeVerticalFrameOffsetCompensation: (geomTop: number, frameRectTop: number | null) => number;
    computeCropFeedbackAnalysis: (params: {
      extensionBox: { x: number; y: number; width: number; height: number };
      userBox: { x: number; y: number; width: number; height: number };
      origRgba?: Uint8ClampedArray;
      origWidth?: number;
      origHeight?: number;
      stageTrace?: Record<string, unknown>;
      userTags?: string[];
      userNote?: string;
    }) => {
      deltas: { topPct: number; bottomPct: number };
      iou: number;
      patterns: string[];
      stageBlame: { culprit: string };
      changedStripStats: Array<{ edge: string; action: string }>;
      summary: string;
    };
  };

  // 1. Simulate 300x200 black Google Photos editor stage with 100x200 portrait screenshot centered at x=100..199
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

  // 2. Simulate 200x400 screenshot with light top header (0..64), colorful photo (64..304), and dark bottom bar (304..400)
  const SW = 200;
  const SH = 400;
  const shot = new Uint8ClampedArray(SW * SH * 4);
  for (let y = 0; y < SH; y++) {
    for (let x = 0; x < SW; x++) {
      const i = (y * SW + x) * 4;
      if (y < 64) {
        shot[i] = 248; shot[i + 1] = 248; shot[i + 2] = 248;
      } else if (y >= 304) {
        shot[i] = 16; shot[i + 1] = 16; shot[i + 2] = 18;
      } else {
        shot[i] = (x * 3 + y) % 200 + 30;
        shot[i + 1] = (x + y * 2) % 180 + 40;
        shot[i + 2] = 120;
      }
      shot[i + 3] = 255;
    }
  }
  const bounds = engine.detectPhotoBoundsFromRGBA(shot, SW, SH);
  assert.equal(bounds.isSocialScreenshot, true);
  assert.ok(Math.abs(bounds.cropBox.y - 0.16) <= 0.03, `expected y ~0.16, got ${bounds.cropBox.y}`);
  assert.ok(Math.abs(bounds.cropBox.height - 0.6) <= 0.04, `expected h ~0.60, got ${bounds.cropBox.height}`);

  // 3. Snap near-3:4 crop box inside generated crop-engine.js
  const snapped = engine.snapCropBoxToStandardAspectRatio(
    { x: 0, y: 0.16, width: 1, height: 0.616 },
    0.4516,
    { localCropBox: { x: 0, y: 0.1621, width: 1, height: 0.6019 } },
  );
  assert.equal(snapped.snapped, true);
  assert.equal(snapped.matchedId, '3:4');
  assert.ok(Math.abs(snapped.finalAspect - 0.75) < 0.002);

  // 3b. Refuse to over-crop inside local photo bounds (v1.16 fb_1 guard) & verify vertical offset calibration
  const guardedSnap = engine.snapCropBoxToStandardAspectRatio(
    { x: 0, y: 0.079, width: 1, height: 0.697 },
    426 / 946,
    { localCropBox: { x: 0, y: 0.0497, width: 1, height: 0.7283 } },
  );
  assert.equal(guardedSnap.snapped, false);
  assert.equal(engine.computeVerticalFrameOffsetCompensation(100, 96), 3);

  // 4. Inspect post-crop frame with leftover 12px dark top strip
  const CW = 200;
  const CH = 240;
  const postCrop = new Uint8ClampedArray(CW * CH * 4);
  for (let y = 0; y < CH; y++) {
    for (let x = 0; x < CW; x++) {
      const i = (y * CW + x) * 4;
      if (y < 12) {
        postCrop[i] = 14; postCrop[i + 1] = 14; postCrop[i + 2] = 16;
      } else {
        postCrop[i] = (x * 4 + y * 3) % 180 + 40;
        postCrop[i + 1] = (x * 2 + y * 5) % 170 + 35;
        postCrop[i + 2] = 130;
      }
      postCrop[i + 3] = 255;
    }
  }
  const edgeRes = engine.inspectCroppedFrameEdgesRGBA(postCrop, CW, CH, { origBgRgb: [14, 14, 16] });
  assert.equal(edgeRes.clean, false);
  assert.equal(edgeRes.needsRefine, true);
  assert.ok(edgeRes.residual.top >= 0.04 && edgeRes.residual.top <= 0.06);

  // 5. Dual-zone inside+outside check in generated crop-engine.js (detects dimmed over-cropped photo above top border)
  const DW = 240;
  const DH = 300;
  const dual = new Uint8ClampedArray(DW * DH * 4);
  const fBox = { x: 30, y: 40, width: 180, height: 220 };
  for (let y = 0; y < DH; y++) {
    for (let x = 0; x < DW; x++) {
      const i = (y * DW + x) * 4;
      const inFrame = x >= fBox.x && x < fBox.x + fBox.width && y >= fBox.y && y < fBox.y + fBox.height;
      const inPhoto = x >= fBox.x && x < fBox.x + fBox.width && y >= 22 && y < fBox.y + fBox.height;
      let r = 14, g = 14, b = 16;
      if (inPhoto) {
        r = (80 + ((x * 5 + y * 3) % 150)) & 0xff;
        g = (60 + ((x * 3 + y * 6) % 150)) & 0xff;
        b = (50 + ((x * 4 + y * 2) % 160)) & 0xff;
      }
      if (!inFrame) {
        r = Math.round(r * 0.45);
        g = Math.round(g * 0.45);
        b = Math.round(b * 0.45);
      }
      dual[i] = r; dual[i + 1] = g; dual[i + 2] = b; dual[i + 3] = 255;
    }
  }
  const dualRes = engine.inspectCropInsideAndOutsideRGBA(dual, DW, DH, fBox, { origBgRgb: [14, 14, 16] });
  assert.equal(dualRes.clean, false);
  assert.equal(dualRes.overcropped, true);
  assert.ok(dualRes.edgeAdjustments.top < -0.04, `expected negative top expand, got ${dualRes.edgeAdjustments.top}`);

  // 5b. Verify VM fuseDualZoneEvaluations + shift decomposition rescue when Vision falsely reports clean
  const vmShiftedLocal = {
    edgeAdjustments: { left: 0, top: 0.03, right: 0, bottom: -0.03 },
    edgeConfidence: { left: 0, top: 0.91, right: 0, bottom: 0.87 },
    reasoning: 'Pergeseran vertikal.',
  };
  const vmFused = engine.fuseDualZoneEvaluations(
    { ok: true, cropClean: true, hasAdjustment: false, edgeAdjustments: { left: 0, top: 0, right: 0, bottom: 0 } },
    vmShiftedLocal,
  );
  assert.equal(vmFused.clean, false);
  assert.equal(vmFused.source, 'fused_local_shift_rescue');
  assert.equal(vmFused.shiftPlan.hasShift, true);
  assert.ok(Math.abs(vmFused.shiftPlan.shiftY - 0.03) < 0.001);

  // 6. Verify TikTok formatDescription & IG Story comment-pill boundary inside generated crop-engine.js
  assert.equal(engine.formatDescription('tiktok', '@creator.id · Follow'), 'TikTok @creator.id');

  const IGW = 200;
  const IGH = 400;
  const story = new Uint8ClampedArray(IGW * IGH * 4);
  for (let y = 0; y < IGH; y++) {
    for (let x = 0; x < IGW; x++) {
      const i = (y * IGW + x) * 4;
      if (y >= 16 && y <= 347) {
        story[i] = (80 + ((x * 3 + y * 2) % 160)) & 0xff;
        story[i + 1] = (60 + ((x * 5 + y) % 150)) & 0xff;
        story[i + 2] = (45 + ((x * 2 + y * 4) % 170)) & 0xff;
      } else if ((y === 351 || y === 352 || y === 375 || y === 376) && x >= 14 && x < 186) {
        story[i] = 175; story[i + 1] = 175; story[i + 2] = 178;
      } else {
        story[i] = 10; story[i + 1] = 10; story[i + 2] = 12;
      }
      story[i + 3] = 255;
    }
  }
  const storyBounds = engine.detectPhotoBoundsFromRGBA(story, IGW, IGH);
  assert.equal(storyBounds.isSocialScreenshot, true);
  assert.equal(storyBounds.hasTrimmableBorder, true);
  const storyBottom = storyBounds.cropBox.y + storyBounds.cropBox.height;
  assert.ok(storyBottom >= 0.855 && storyBottom <= 0.88, `expected VM IG Story bottom ~0.87, got ${storyBottom}`);

  // 7. Verify offline local OCR parsing & Stories circles tray rejection inside generated crop-engine.js
  const TW = 320;
  const TH = 64;
  const trayBuf = new Uint8ClampedArray(TW * TH * 4);
  for (let i = 0; i < trayBuf.length; i += 4) {
    trayBuf[i] = 14; trayBuf[i + 1] = 14; trayBuf[i + 2] = 16; trayBuf[i + 3] = 255;
  }
  [40, 120, 200, 280].forEach((cx, idx) => {
    const r = idx % 2 === 0 ? 230 : 60;
    const g = idx % 2 === 0 ? 70 : 175;
    const b = idx % 2 === 0 ? 130 : 235;
    for (let y = 6; y < 44; y++) {
      for (let x = cx - 19; x <= cx + 19; x++) {
        if ((x - cx) * (x - cx) + (y - 25) * (y - 25) <= 19 * 19 && x >= 0 && x < TW) {
          const p = (y * TW + x) * 4;
          trayBuf[p] = r; trayBuf[p + 1] = g; trayBuf[p + 2] = b; trayBuf[p + 3] = 255;
        }
      }
    }
  });
  const vmTrayCheck = engine.detectStoriesTrayInStripRGBA(trayBuf, TW, TH, [14, 14, 16]);
  assert.equal(vmTrayCheck.isStoriesTray, true, 'VM crop-engine.js must flag 4 colorful Stories avatars');

  const vmRejected = engine.parseLocalUsernameFromOcr([
    { zone: 'post_header', text: 'Cerita Anda  budi_99  siti.k' },
  ]);
  assert.equal(vmRejected.found, false);
  assert.equal(vmRejected.rejectedStoriesTray, true);

  const vmParsed = engine.parseLocalUsernameFromOcr([
    { zone: 'post_header', text: 'kopisenja.jkt · Ikuti\nKemang, Jakarta Selatan' },
  ]);
  assert.equal(vmParsed.found, true);
  assert.equal(vmParsed.formattedDescription, 'Instagram @kopisenja.jkt');

  // 8. Verify Twitter/X and Tinder formatting & offline OCR inside generated crop-engine.js
  assert.equal(engine.formatDescription('twitter', '@ruang_kopi · 2h'), 'X @ruang_kopi');
  assert.equal(engine.formatDescription('tinder', 'Nadia 24 ✓ · 3 km away'), 'Tinder: Nadia');

  const vmTwitter = engine.parseLocalUsernameFromOcr([
    { zone: 'tweet_header', text: 'Ruang Kopi ID\n@ruang_kopi' },
  ]);
  assert.equal(vmTwitter.found, true);
  assert.equal(vmTwitter.formattedDescription, 'X @ruang_kopi');

  const vmTinder = engine.parseLocalUsernameFromOcr([
    { zone: 'card_overlay_bottom', text: 'Recently Active\nNadia 24\n3 km away' },
  ]);
  assert.equal(vmTinder.found, true);
  assert.equal(vmTinder.formattedDescription, 'Tinder: Nadia');

  // 9. Verify wrapped Info panel filename & package-name parsing inside VM crop-engine.js
  const vmWrappedIg = engine.extractFileNameHintFromInfoText(
    'Detail\n26 Nov\nScreenshot_20261126_140058_Instag\nram.jpg\n1,6 MP 1080 × 1438',
  );
  assert.ok(vmWrappedIg);
  assert.equal(vmWrappedIg.fileName, 'Screenshot_20261126_140058_Instagram.jpg');
  assert.equal(vmWrappedIg.platformHint, 'instagram');

  const vmX = engine.parsePlatformHintFromFileName('Screenshot_20261126_140058_X.jpg');
  assert.equal(vmX?.platformHint, 'twitter');

  const vmFirefox = engine.parsePlatformHintFromFileName('Screenshot_20261126_140058_Firefox.jpg');
  assert.equal(vmFirefox?.platformHint, 'unknown');
  assert.equal(vmFirefox?.appLabel, 'Firefox');

  const vmXiaomiTikTok = engine.parsePlatformHintFromFileName('Screenshot_2026-11-26-14-00-58_com.ss.android.ugc.trill.jpg');
  assert.equal(vmXiaomiTikTok?.platformHint, 'tiktok');

  // 10. Verify Pillar 1 (pre-drag snap) & Pillar 2 (NCC registration) inside VM crop-engine.js
  const vmRefined = engine.refineCropBoxOnOriginalRGBA(
    shot,
    SW,
    SH,
    { x: 0, y: 54 / SH, width: 1, height: 240 / SH },
    { origBgRgb: [248, 248, 248] },
  );
  assert.equal(vmRefined.refined, true);
  assert.ok(Math.abs(vmRefined.cropBox.y - 64 / SH) <= 0.01, `expected VM refined y ~0.16, got ${vmRefined.cropBox.y}`);

  // Extract exact aligned crop region (y=64..303) and confirm VM NCC returns aligned=true with zero edits
  const postW = 100;
  const postH = 120;
  const alignedPost = new Uint8ClampedArray(postW * postH * 4);
  for (let py = 0; py < postH; py++) {
    const oy = 64 + Math.floor(((py + 0.5) / postH) * 240);
    for (let px = 0; px < postW; px++) {
      const ox = Math.floor(((px + 0.5) / postW) * SW);
      const oi = (oy * SW + ox) * 4;
      const di = (py * postW + px) * 4;
      alignedPost[di] = shot[oi];
      alignedPost[di + 1] = shot[oi + 1];
      alignedPost[di + 2] = shot[oi + 2];
      alignedPost[di + 3] = 255;
    }
  }
  const vmNcc = engine.measureActualCropAgainstOriginalRGBA(
    shot,
    SW,
    SH,
    alignedPost,
    postW,
    postH,
    { x: 0, y: 64 / SH, width: 1, height: 240 / SH },
  );
  assert.equal(vmNcc.matched, true);
  assert.equal(vmNcc.aligned, true);
  assert.ok(vmNcc.ncc >= 0.95);
  assert.deepEqual({ ...vmNcc.edgeAdjustments }, { left: 0, top: 0, right: 0, bottom: 0 });

  // 11. Verify computeCropFeedbackAnalysis inside VM crop-engine.js
  const vmFeedback = engine.computeCropFeedbackAnalysis({
    extensionBox: { x: 0, y: 52 / SH, width: 1, height: 240 / SH },
    userBox: { x: 0, y: 64 / SH, width: 1, height: 240 / SH },
    origRgba: shot,
    origWidth: SW,
    origHeight: SH,
    stageTrace: {
      rawDetectionBox: { x: 0, y: 52 / SH, width: 1, height: 240 / SH },
      pass1ActualBox: { x: 0, y: 52 / SH, width: 1, height: 240 / SH },
    },
    userTags: ['vertical_shift'],
    userNote: 'Atas masih putih, bawah sedikit kepotong',
  });
  assert.equal(vmFeedback.deltas.topPct, 3);
  assert.equal(vmFeedback.deltas.bottomPct, -3);
  assert.ok(vmFeedback.patterns.includes('vertical_shift_down'));
  assert.equal(vmFeedback.stageBlame.culprit, 'initial_detection');
  assert.equal(vmFeedback.changedStripStats.length, 2);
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
  assert.ok(loaded.files[`${EXTENSION_ZIP_ROOT_FOLDER}/ocr-offscreen.html`]);
  assert.ok(loaded.files[`${EXTENSION_ZIP_ROOT_FOLDER}/ocr-offscreen.js`]);
  assert.ok(loaded.files[`${EXTENSION_ZIP_ROOT_FOLDER}/ocr/tesseract.min.js`]);
  assert.ok(loaded.files[`${EXTENSION_ZIP_ROOT_FOLDER}/ocr/worker.min.js`]);
  assert.ok(loaded.files[`${EXTENSION_ZIP_ROOT_FOLDER}/ocr/tesseract-core-lstm.wasm.js`]);
  assert.ok(loaded.files[`${EXTENSION_ZIP_ROOT_FOLDER}/ocr/eng.traineddata.gz`]);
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

test('generated logger.js scrubs Google Account PII, compacts clean SUCCESS runs, and preserves full logs for ERROR/WARN/FEEDBACK', async () => {
  const files = generateExtensionFiles();
  const loggerFile = files.find((f) => f.path === 'logger.js');
  assert.ok(loggerFile);

  const backingStore: Record<string, unknown> = {};
  const sandbox: Record<string, unknown> = {
    window: {},
    console: { log: () => {}, warn: () => {}, error: () => {} },
    chrome: {
      storage: {
        local: {
          get: async (key: string) => ({ [key]: backingStore[key] }),
          set: async (obj: Record<string, unknown>) => {
            Object.assign(backingStore, obj);
          },
        },
      },
    },
  };
  vm.runInNewContext(loggerFile.content, sandbox);

  const logger = (sandbox.window as Record<string, unknown>).PhotoClipperLogger as {
    appendLog: (e: Record<string, unknown>) => Promise<Record<string, unknown>>;
    getLogs: () => Promise<Array<Record<string, unknown>>>;
    getRunLogs: (runId: string) => Promise<Array<Record<string, unknown>>>;
    compactRunLogs: (runId: string, summary: Record<string, unknown>) => Promise<{ compacted: boolean; removedCount: number }>;
  };

  // 1. Clean successful run with 4 intermediate steps (including PII in CAPTURE details)
  await logger.appendLog({
    runId: 'run_clean',
    level: 'INFO',
    stage: 'CAPTURE',
    message: 'Start run_clean',
    details: {
      visibleButtons: [{ ariaLabel: 'Akun Google: Budi Santoso (budi.santoso@gmail.com), Langganan Google' }],
    },
  });
  await logger.appendLog({ runId: 'run_clean', level: 'STEP', stage: 'DETECT', message: 'Local scan ok' });
  await logger.appendLog({ runId: 'run_clean', level: 'STEP', stage: 'CROP_EDITOR', message: 'Edit opened' });
  await logger.appendLog({ runId: 'run_clean', level: 'STEP', stage: 'CROP_DRAG', message: 'Drag complete' });

  // Verify PII was scrubbed immediately even before compaction
  const preCompact = await logger.getRunLogs('run_clean');
  assert.equal(preCompact.length, 4);
  const preCompactJson = JSON.stringify(preCompact);
  assert.ok(!preCompactJson.includes('budi.santoso@gmail.com'), 'email must be scrubbed from stored logs');
  assert.ok(!preCompactJson.includes('Budi Santoso'), 'Google Account name must be scrubbed from stored logs');

  // Compact the clean successful run into 1 concise summary entry
  const compactRes = await logger.compactRunLogs('run_clean', {
    level: 'SUCCESS',
    stage: 'BADGE',
    durationMs: 4200,
    message: 'Alur berhasil (4200ms).',
    details: { logMode: 'compact_success', mode: 'crop_and_describe', ncc: 0.996 },
  });
  assert.equal(compactRes.compacted, true);
  assert.equal(compactRes.removedCount, 4);

  const cleanAfter = await logger.getRunLogs('run_clean');
  assert.equal(cleanAfter.length, 1);
  assert.equal(cleanAfter[0].level, 'SUCCESS');
  assert.equal((cleanAfter[0].details as Record<string, unknown>).logMode, 'compact_success');

  // 2. Run with WARN or ERROR must NEVER be compacted (keeps 100% full detail)
  await logger.appendLog({ runId: 'run_err', level: 'INFO', stage: 'CAPTURE', message: 'Start run_err' });
  await logger.appendLog({ runId: 'run_err', level: 'ERROR', stage: 'CROP_EDITOR', message: 'Canvas timeout' });
  const errCompact = await logger.compactRunLogs('run_err', {
    level: 'SUCCESS',
    stage: 'BADGE',
    message: 'Should not compact',
  });
  assert.equal(errCompact.compacted, false);
  assert.equal((await logger.getRunLogs('run_err')).length, 2);

  // 3. Feedback entry keeps full comparisonThumbDataUrl untouched by scrubber
  const thumb = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
  await logger.appendLog({
    runId: 'run_clean',
    level: 'WARN',
    stage: 'FEEDBACK',
    message: 'User corrected crop',
    details: {
      logMode: 'full_feedback',
      comparisonThumbDataUrl: thumb,
      fullRunDiagnostics: { stepLogs: preCompact },
    },
  });
  const afterFb = await logger.getRunLogs('run_clean');
  const fbEntry = afterFb.find((e) => e.stage === 'FEEDBACK');
  assert.ok(fbEntry);
  assert.equal((fbEntry.details as Record<string, unknown>).comparisonThumbDataUrl, thumb);
});

test('buildExtensionZipBuffer embeds logIngestToken into background.js only when provided by server', async () => {
  const withoutToken = await buildExtensionZipBuffer({ apiBaseUrl: 'https://example.run.app' });
  const loadedNoTok = await JSZip.loadAsync(withoutToken.buffer);
  const bgNoTok = await loadedNoTok.files[`${EXTENSION_ZIP_ROOT_FOLDER}/background.js`].async('string');
  assert.ok(bgNoTok.includes('const DEFAULT_LOG_INGEST_TOKEN = "";'));

  const withToken = await buildExtensionZipBuffer({
    apiBaseUrl: 'https://example.run.app',
    logIngestToken: 'pc_secret_tok_test_12345',
  });
  const loadedWithTok = await JSZip.loadAsync(withToken.buffer);
  const bgWithTok = await loadedWithTok.files[`${EXTENSION_ZIP_ROOT_FOLDER}/background.js`].async('string');
  assert.ok(bgWithTok.includes('const DEFAULT_LOG_INGEST_TOKEN = "pc_secret_tok_test_12345";'));
  assert.doesNotThrow(() => new vm.Script(bgWithTok, { filename: 'background.js' }));
});


