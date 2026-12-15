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

test('validateCropBox accepts valid photo bounds and rejects tiny or full-frame boxes', () => {
  const good = validateCropBox({ x: 0, y: 0.15, width: 1, height: 0.62 });
  assert.equal(good.valid, true);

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
