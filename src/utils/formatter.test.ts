import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatPhotoDescription,
  getBadgeState,
  sanitizeAccountName,
  validateCropBox,
} from './formatter';

test('formats Instagram username strictly as "Instagram @username"', () => {
  const res = formatPhotoDescription('instagram', '@kopisenja.jkt · Ikuti');
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.text, 'Instagram @kopisenja.jkt');
    assert.equal(res.cleanAccount, 'kopisenja.jkt');
  }
});

test('formats Facebook account name strictly as "Facebook: Nama Akun"', () => {
  const res = formatPhotoDescription('facebook', 'Kuliner Nusantara Asli · Follow');
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.text, 'Facebook: Kuliner Nusantara Asli');
    assert.equal(res.cleanAccount, 'Kuliner Nusantara Asli');
  }
});

test('returns clear structured error when platform is unknown or username is empty', () => {
  const unknownRes = formatPhotoDescription('unknown', 'something');
  assert.equal(unknownRes.ok, false);
  if (!unknownRes.ok) {
    assert.equal(unknownRes.error.code, 'ERR_NOT_SOCIAL_SCREENSHOT');
  }

  const emptyUser = formatPhotoDescription('instagram', '   @  ');
  assert.equal(emptyUser.ok, false);
  if (!emptyUser.ok) {
    assert.equal(emptyUser.error.code, 'ERR_USERNAME_NOT_FOUND');
  }
});

test('sanitizeAccountName strips duplicate @ and whitespace', () => {
  assert.equal(sanitizeAccountName('instagram', '@@ruang_teduh.arch'), 'ruang_teduh.arch');
  assert.equal(sanitizeAccountName('facebook', 'Komunitas   Fotografi  · Ikuti'), 'Komunitas Fotografi');
});

test('formats TikTok username strictly as "TikTok @username"', () => {
  const res = formatPhotoDescription('tiktok', '@kreator.harian · Ikuti');
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.text, 'TikTok @kreator.harian');
    assert.equal(res.cleanAccount, 'kreator.harian');
  }
  assert.equal(sanitizeAccountName('tiktok', '@@studio_malam'), 'studio_malam');
});

test('formats Twitter/X handle strictly as "X @username"', () => {
  const res = formatPhotoDescription('twitter', '@ruang_kopi · 2h');
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.text, 'X @ruang_kopi');
    assert.equal(res.cleanAccount, 'ruang_kopi');
  }
  assert.equal(sanitizeAccountName('twitter', '@@dev_id · Follow'), 'dev_id');
});

test('formats Tinder profile name strictly as "Tinder: Nama" and strips age/badges/distance', () => {
  const res = formatPhotoDescription('tinder', 'Nadia 24 ✓ · 3 km away');
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.text, 'Tinder: Nadia');
    assert.equal(res.cleanAccount, 'Nadia');
  }
  const multi = formatPhotoDescription('tinder', 'Clarissa Putri, 26 Recently Active');
  assert.equal(multi.ok, true);
  if (multi.ok) {
    assert.equal(multi.text, 'Tinder: Clarissa Putri');
  }
});

test('validateCropBox accepts valid photo bounds including thin Clear Mode status bars and rejects tiny or full-frame boxes', () => {
  const good = validateCropBox({ x: 0, y: 0.15, width: 1, height: 0.62 });
  assert.equal(good.valid, true);

  // TikTok Clear Mode / IG Story with thin 3.5% status bar trim
  const thinBar = validateCropBox({ x: 0, y: 0.035, width: 1, height: 0.965 });
  assert.equal(thinBar.valid, true);

  const tooSmall = validateCropBox({ x: 0.2, y: 0.2, width: 0.08, height: 0.1 });
  assert.equal(tooSmall.valid, false);
  if (!tooSmall.valid) {
    assert.equal(tooSmall.error.code, 'ERR_CROP_BOUNDS_INVALID');
  }

  const fullFrame = validateCropBox({ x: 0, y: 0, width: 1, height: 1 });
  assert.equal(fullFrame.valid, false);
  if (!fullFrame.valid) {
    assert.equal(fullFrame.error.code, 'ERR_NOT_SOCIAL_SCREENSHOT');
  }
});

test('getBadgeState returns distinct badge text and semantic color for every status', () => {
  assert.equal(getBadgeState('success').text, 'OK');
  assert.equal(getBadgeState('error').text, 'ERR');
  assert.equal(getBadgeState('scanning').text, '...');
  assert.equal(getBadgeState('unsupported').text, 'OFF');
});
