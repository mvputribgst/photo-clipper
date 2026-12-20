import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildVisionPromptFileNameHint,
  extractFileNameHintFromInfoText,
  parsePlatformHintFromFileName,
} from './filenameHint';

test('parsePlatformHintFromFileName detects Samsung/OneUI social screenshot filenames accurately', () => {
  const ig = parsePlatformHintFromFileName('Screenshot_20261126_140058_Instagram.jpg');
  assert.ok(ig);
  assert.equal(ig.platformHint, 'instagram');
  assert.equal(ig.appLabel, 'Instagram');
  assert.equal(ig.isScreenshot, true);
  assert.ok(ig.confidence >= 0.95);

  const tt = parsePlatformHintFromFileName('Screenshot_20261126_140058_TikTok.jpg');
  assert.equal(tt?.platformHint, 'tiktok');
  assert.equal(tt?.isScreenshot, true);

  const x = parsePlatformHintFromFileName('Screenshot_20261126_140058_X.jpg');
  assert.equal(x?.platformHint, 'twitter');
  assert.equal(x?.appLabel, 'X / Twitter');
  assert.equal(x?.isScreenshot, true);

  const xDup = parsePlatformHintFromFileName('Screenshot_20261126_140058_X_1.png');
  assert.equal(xDup?.platformHint, 'twitter');

  const tw = parsePlatformHintFromFileName('Screenshot_20261126_140058_Twitter.png');
  assert.equal(tw?.platformHint, 'twitter');

  const tinder = parsePlatformHintFromFileName('Screenshot_20261126_140058_Tinder.jpg');
  assert.equal(tinder?.platformHint, 'tinder');

  const fb = parsePlatformHintFromFileName('Screenshot_20261126_140058_Facebook.jpg');
  assert.equal(fb?.platformHint, 'facebook');
});

test('parsePlatformHintFromFileName detects Xiaomi/MIUI/Oppo/Vivo Android package names', () => {
  assert.equal(
    parsePlatformHintFromFileName('Screenshot_2026-11-26-14-00-58-123_com.instagram.android.jpg')?.platformHint,
    'instagram',
  );
  assert.equal(
    parsePlatformHintFromFileName('Screenshot_2026-11-26-14-00-58-123_com.zhiliaoapp.musically.jpg')?.platformHint,
    'tiktok',
  );
  assert.equal(
    parsePlatformHintFromFileName('Screenshot_2026-11-26-14-00-58-123_com.ss.android.ugc.trill.png')?.platformHint,
    'tiktok',
  );
  assert.equal(
    parsePlatformHintFromFileName('Screenshot_2026-11-26-14-00-58-123_com.twitter.android.jpg')?.platformHint,
    'twitter',
  );
  assert.equal(
    parsePlatformHintFromFileName('Screenshot_2026-11-26-14-00-58-123_com.tinder.jpg')?.platformHint,
    'tinder',
  );
  assert.equal(
    parsePlatformHintFromFileName('Screenshot_2026-11-26-14-00-58-123_com.facebook.katana.jpg')?.platformHint,
    'facebook',
  );

  // Threads (com.instagram.barcelona) must NOT be misclassified as Instagram
  const threads = parsePlatformHintFromFileName('Screenshot_2026-11-26-14-00-58_com.instagram.barcelona.jpg');
  assert.equal(threads?.platformHint, 'unknown');
  assert.equal(threads?.appLabel, 'Threads');
});

test('parsePlatformHintFromFileName never false-matches Firefox/Pixel/resolution as X/Twitter', () => {
  const firefox = parsePlatformHintFromFileName('Screenshot_20261126_140058_Firefox.jpg');
  assert.equal(firefox?.platformHint, 'unknown');
  assert.equal(firefox?.appLabel, 'Firefox');

  const pixelRes = parsePlatformHintFromFileName('Screenshot_20261126_1080x1920.png');
  assert.equal(pixelRes?.platformHint, 'unknown');
  assert.equal(pixelRes?.isScreenshot, true);

  const camera = parsePlatformHintFromFileName('IMG_20261126_140058.jpg');
  assert.equal(camera?.platformHint, 'unknown');
  assert.equal(camera?.isCameraPhoto, true);
  assert.equal(camera?.isScreenshot, false);

  const samsungCam = parsePlatformHintFromFileName('20261126_140058.jpg');
  assert.equal(samsungCam?.isCameraPhoto, true);
  assert.equal(samsungCam?.platformHint, 'unknown');
});

test('extractFileNameHintFromInfoText stitches wrapped Google Photos Info panel filenames', () => {
  // Exact structure from Google Photos Indonesian Info panel screenshot
  const wrappedInfoText = [
    'Info',
    'Instagram @nicole_rossi_',
    'Orang',
    'Detail',
    '26 Nov',
    'Kam, 14.00   GMT+07:00',
    'Screenshot_20261126_140058_Instag',
    'ram.jpg',
    '1,6 MP   1080 × 1438',
    'Diupload dari perangkat Android',
  ].join('\n');

  const hint = extractFileNameHintFromInfoText(wrappedInfoText);
  assert.ok(hint);
  assert.equal(hint.fileName, 'Screenshot_20261126_140058_Instagram.jpg');
  assert.equal(hint.platformHint, 'instagram');
  assert.equal(hint.isScreenshot, true);

  // 3-line wrapped Android package name
  const wrappedPkg = [
    'Detail',
    'Screenshot_2026-11-26-14-00-58-123_',
    'com.ss.android.ugc.',
    'trill.jpg',
    '1080 × 2400',
  ].join('\n');
  const pkgHint = extractFileNameHintFromInfoText(wrappedPkg);
  assert.ok(pkgHint);
  assert.equal(pkgHint.fileName, 'Screenshot_2026-11-26-14-00-58-123_com.ss.android.ugc.trill.jpg');
  assert.equal(pkgHint.platformHint, 'tiktok');

  // Aria-label format
  const ariaHint = extractFileNameHintFromInfoText('Nama file: Screenshot_20261126_140058_Tinder.jpg');
  assert.ok(ariaHint);
  assert.equal(ariaHint.platformHint, 'tinder');
  assert.equal(ariaHint.source, 'info_panel_aria');
});

test('buildVisionPromptFileNameHint formats clear grounding prompt text for social & camera hints', () => {
  const igHint = parsePlatformHintFromFileName('Screenshot_20261126_140058_Instagram.jpg');
  const promptBlock = buildVisionPromptFileNameHint(igHint);
  assert.match(promptBlock, /Screenshot_20261126_140058_Instagram\.jpg/);
  assert.match(promptBlock, /INSTAGRAM/);

  const camHint = parsePlatformHintFromFileName('IMG_20261126_140058.jpg');
  const camBlock = buildVisionPromptFileNameHint(camHint);
  assert.match(camBlock, /foto kamera biasa/i);
});
