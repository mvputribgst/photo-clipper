import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getThemeModeLabel,
  loadSidebarCollapsed,
  loadThemeMode,
  nextThemeMode,
  resolveEffectiveTheme,
  saveSidebarCollapsed,
  saveThemeMode,
} from './uiPreferences';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

test('resolveEffectiveTheme honors explicit light/dark and falls back to system preference', () => {
  assert.equal(resolveEffectiveTheme('dark', false), 'dark');
  assert.equal(resolveEffectiveTheme('light', true), 'light');
  assert.equal(resolveEffectiveTheme('system', true), 'dark');
  assert.equal(resolveEffectiveTheme('system', false), 'light');
});

test('nextThemeMode cycles cleanly through light -> dark -> system -> light', () => {
  assert.equal(nextThemeMode('light'), 'dark');
  assert.equal(nextThemeMode('dark'), 'system');
  assert.equal(nextThemeMode('system'), 'light');
  assert.equal(getThemeModeLabel('light'), 'Terang');
  assert.equal(getThemeModeLabel('dark'), 'Gelap');
  assert.equal(getThemeModeLabel('system'), 'Sistem');
});

test('theme mode and sidebar collapsed state persist cleanly in storage with safe defaults', () => {
  const store = createMemoryStorage();
  assert.equal(loadThemeMode(store), 'system');
  assert.equal(loadSidebarCollapsed(store), false);

  saveThemeMode('dark', store);
  saveSidebarCollapsed(true, store);

  assert.equal(loadThemeMode(store), 'dark');
  assert.equal(loadSidebarCollapsed(store), true);

  // Invalid stored value falls back safely to 'system'
  store.setItem('photoclipper_theme_v1', 'neon-invalid');
  assert.equal(loadThemeMode(store), 'system');
});
