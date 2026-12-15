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

test('validateShortcutCombo requires Alt/Ctrl/Meta modifier and catches duplicate conflicts', () => {
  const noMod = validateShortcutCombo('C', 'crop_and_describe', DEFAULT_SHORTCUTS);
  assert.equal(noMod.valid, false);

  const shiftOnly = validateShortcutCombo('Shift+C', 'crop_and_describe', DEFAULT_SHORTCUTS);
  assert.equal(shiftOnly.valid, false);

  const conflict = validateShortcutCombo('Alt+Shift+D', 'crop_and_describe', DEFAULT_SHORTCUTS);
  assert.equal(conflict.valid, false);

  const reserved = validateShortcutCombo('Ctrl+W', 'crop_and_describe', DEFAULT_SHORTCUTS);
  assert.equal(reserved.valid, false);

  const validNew = validateShortcutCombo('Alt+Shift+K', 'crop_and_describe', DEFAULT_SHORTCUTS);
  assert.equal(validNew.valid, true);
});

test('matchShortcutEvent triggers matching action and ignores keystrokes inside textareas', () => {
  const hit = matchShortcutEvent(
    {
      key: 'c',
      ctrlKey: false,
      altKey: true,
      shiftKey: true,
      metaKey: false,
      targetTagName: 'BODY',
    },
    DEFAULT_SHORTCUTS,
  );
  assert.equal(hit?.id, 'crop_and_describe');

  const ignoredInInput = matchShortcutEvent(
    {
      key: 'c',
      ctrlKey: false,
      altKey: true,
      shiftKey: true,
      metaKey: false,
      targetTagName: 'TEXTAREA',
    },
    DEFAULT_SHORTCUTS,
  );
  assert.equal(ignoredInInput, null);
});

test('toChromeManifestShortcut normalizes combos for MV3 manifest commands', () => {
  assert.equal(toChromeManifestShortcut('Alt+Shift+K'), 'Alt+Shift+K');
  assert.equal(toChromeManifestShortcut('Meta+Shift+P'), 'Ctrl+Shift+P');
});
