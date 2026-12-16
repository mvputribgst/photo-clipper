import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SHORTCUTS,
  keyboardEventToCombo,
  matchShortcutEvent,
  toChromeManifestShortcut,
  validateShortcutCombo,
} from './shortcuts';

test('keyboardEventToCombo formats modifier + key cleanly', () => {
  assert.equal(
    keyboardEventToCombo({ key: 'c', ctrlKey: false, altKey: true, shiftKey: true, metaKey: false }),
    'Alt+Shift+C',
  );
  assert.equal(
    keyboardEventToCombo({ key: 'Shift', ctrlKey: false, altKey: true, shiftKey: true, metaKey: false }),
    null,
  );
});

test('validateShortcutCombo allows safe single keys and Alt/Ctrl combos while blocking reserved keys and duplicates', () => {
  const safeSingle = validateShortcutCombo('4', 'crop_and_describe', DEFAULT_SHORTCUTS);
  assert.equal(safeSingle.valid, true);

  const safeLetter = validateShortcutCombo('Q', 'crop_and_describe', DEFAULT_SHORTCUTS);
  assert.equal(safeLetter.valid, true);

  const gpNative = validateShortcutCombo('I', 'crop_and_describe', DEFAULT_SHORTCUTS);
  assert.equal(gpNative.valid, false);

  const navKey = validateShortcutCombo('Space', 'crop_and_describe', DEFAULT_SHORTCUTS);
  assert.equal(navKey.valid, false);

  const shiftOnly = validateShortcutCombo('Shift+C', 'crop_and_describe', DEFAULT_SHORTCUTS);
  assert.equal(shiftOnly.valid, false);

  const conflict = validateShortcutCombo('2', 'crop_and_describe', DEFAULT_SHORTCUTS);
  assert.equal(conflict.valid, false);

  const reserved = validateShortcutCombo('Alt+D', 'crop_and_describe', DEFAULT_SHORTCUTS);
  assert.equal(reserved.valid, false);

  const validMod = validateShortcutCombo('Alt+C', 'crop_and_describe', DEFAULT_SHORTCUTS);
  assert.equal(validMod.valid, true);
});

test('matchShortcutEvent triggers matching single-key action and ignores keystrokes inside textareas', () => {
  const hit = matchShortcutEvent(
    {
      key: '1',
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      metaKey: false,
      targetTagName: 'BODY',
    },
    DEFAULT_SHORTCUTS,
  );
  assert.equal(hit?.id, 'crop_and_describe');

  const hitCropOnly = matchShortcutEvent(
    {
      key: '2',
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      metaKey: false,
      targetTagName: 'BODY',
    },
    DEFAULT_SHORTCUTS,
  );
  assert.equal(hitCropOnly?.id, 'crop_only');

  const ignoredInInput = matchShortcutEvent(
    {
      key: '1',
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      metaKey: false,
      targetTagName: 'TEXTAREA',
    },
    DEFAULT_SHORTCUTS,
  );
  assert.equal(ignoredInInput, null);
});

test('toChromeManifestShortcut maps single-key defaults to Alt+Q/W/S backups and preserves modifier combos', () => {
  assert.equal(toChromeManifestShortcut('1', 'crop_and_describe'), 'Alt+Q');
  assert.equal(toChromeManifestShortcut('2', 'crop_only'), 'Alt+W');
  assert.equal(toChromeManifestShortcut('3', 'describe_only'), 'Alt+S');
  assert.equal(toChromeManifestShortcut('Alt+Shift+K'), 'Alt+Shift+K');
  assert.equal(toChromeManifestShortcut('Meta+Shift+P'), 'Ctrl+Shift+P');
});
