import type { ShortcutActionId, ShortcutBinding } from '../types.ts';

export const SHORTCUT_STORAGE_KEY = 'photocropper_gp_shortcuts_v1';

export const DEFAULT_SHORTCUTS: ShortcutBinding[] = [
  {
    id: 'crop_and_describe',
    label: 'Crop & Isi Deskripsi Otomatis',
    description: 'Deteksi screenshot, isi kolom Tambahkan deskripsi, lalu geser bingkai crop Google Photos.',
    combo: '1',
  },
  {
    id: 'crop_only',
    label: 'Crop Saja (Semua Aplikasi)',
    description: 'Potong area foto dari screenshot aplikasi apa saja (TikTok, Story, IG, FB, X, dll) tanpa mengisi deskripsi.',
    combo: '2',
  },
  {
    id: 'describe_only',
    label: 'Isi Deskripsi Akun Saja',
    description: 'Buka panel Info dan ketikkan Instagram @username atau Facebook: Nama Akun tanpa crop.',
    combo: '3',
  },
  {
    id: 'reset_crop',
    label: 'Reset / Batalkan Crop',
    description: 'Kembalikan bingkai crop ke posisi semula dan bersihkan status error.',
    combo: 'Alt+R',
  },
  {
    id: 'export_logs',
    label: 'Ekspor Log Aktivitas Debug',
    description: 'Unduh cepat berkas JSON log aktivitas terbaru untuk kebutuhan debugging.',
    combo: 'Alt+L',
  },
];

export const NATIVE_MANIFEST_FALLBACKS: Partial<Record<ShortcutActionId, string>> = {
  crop_and_describe: 'Alt+Q',
  crop_only: 'Alt+W',
  describe_only: 'Alt+S',
};

const LEGACY_DEFAULT_COMBOS: Partial<Record<ShortcutActionId, string>> = {
  crop_and_describe: 'Alt+Shift+C',
  crop_only: 'Alt+Shift+P',
  describe_only: 'Alt+Shift+D',
  reset_crop: 'Alt+Shift+R',
  export_logs: 'Alt+Shift+L',
};

const MODIFIER_KEYS = new Set(['Control', 'Alt', 'Shift', 'Meta', 'OS']);

export interface ShortcutValidationResult {
  valid: boolean;
  reason?: string;
}

/**
 * Normalize a KeyboardEvent into a canonical shortcut string like "1", "Alt+Q", or "Alt+Shift+C".
 * Returns null if only modifier keys are pressed.
 */
export function keyboardEventToCombo(event: {
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}): string | null {
  if (!event.key || MODIFIER_KEYS.has(event.key)) {
    return null;
  }

  const parts: string[] = [];
  if (event.ctrlKey) parts.push('Ctrl');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  if (event.metaKey) parts.push('Meta');

  let primaryKey = event.key;
  if (primaryKey === ' ') primaryKey = 'Space';
  else if (primaryKey.length === 1) primaryKey = primaryKey.toUpperCase();
  else if (primaryKey.startsWith('Arrow')) primaryKey = primaryKey.replace('Arrow', '');

  parts.push(primaryKey);
  return parts.join('+');
}

/**
 * Validate a custom shortcut combo: allows safe single-key shortcuts (0-9, A-Z except Google Photos
 * built-in keys, or F2-F10) as well as Alt/Ctrl/Meta combinations, while blocking reserved browser
 * shortcuts, Shift-only typing combos, and duplicate bindings.
 */
export function validateShortcutCombo(
  combo: string,
  actionId: ShortcutActionId,
  existingBindings: ShortcutBinding[],
): ShortcutValidationResult {
  const cleaned = combo.trim();
  if (!cleaned) {
    return { valid: false, reason: 'Pintasan tidak boleh kosong.' };
  }

  const tokens = cleaned.split('+').map((t) => t.trim()).filter(Boolean);
  const primary = tokens[tokens.length - 1];
  if (['Alt', 'Ctrl', 'Shift', 'Meta'].includes(primary)) {
    return {
      valid: false,
      reason: 'Tambahkan tombol utama (huruf, angka, atau tombol fungsi) setelah modifier.',
    };
  }

  if (tokens.length === 1) {
    const blockedSingle = new Set([
      'Space', 'Enter', 'Tab', 'Escape', 'Backspace', 'Delete',
      'Up', 'Down', 'Left', 'Right', 'Home', 'End', 'PageUp', 'PageDown',
      'F1', 'F5', 'F11', 'F12',
    ]);
    if (blockedSingle.has(primary)) {
      return {
        valid: false,
        reason: `Tombol "${primary}" dipakai untuk navigasi halaman/browser. Gunakan angka 1-9, huruf lain, atau kombinasi Alt+tombol.`,
      };
    }

    const gpNativeKeys = new Set(['I', 'E', 'F', 'Z']);
    if (gpNativeKeys.has(primary.toUpperCase())) {
      return {
        valid: false,
        reason: `Tombol tunggal "${primary.toUpperCase()}" sudah dipakai bawaan Google Photos (Info/Edit/Favorit/Zoom). Pilih angka 1-9, huruf lain, atau pakai Alt+${primary.toUpperCase()}.`,
      };
    }

    const isAllowedSingle = /^[0-9A-Z]$/i.test(primary) || /^F([2-9]|10)$/i.test(primary);
    if (!isAllowedSingle) {
      return {
        valid: false,
        reason: 'Tombol tunggal yang didukung: angka 0-9, huruf A-Z (selain I/E/F/Z), atau F2-F10.',
      };
    }
  } else {
    const hasSafeModifier = tokens.some((t) => t === 'Alt' || t === 'Ctrl' || t === 'Meta');
    if (!hasSafeModifier) {
      return {
        valid: false,
        reason: 'Kombinasi Shift saja tidak diizinkan. Gunakan 1 tombol langsung (mis. 1, 2, 3) atau tambahkan Alt/Ctrl.',
      };
    }
  }

  const reservedBrowserCombos = new Set([
    'Ctrl+W', 'Ctrl+T', 'Ctrl+N', 'Ctrl+R', 'Ctrl+Q',
    'Alt+F4', 'Alt+D', 'Alt+E', 'Alt+F',
  ]);
  if (reservedBrowserCombos.has(cleaned)) {
    return {
      valid: false,
      reason: `Pintasan ${cleaned} dipakai bawaan browser Chrome/Brave. Pilih tombol lain.`,
    };
  }

  const duplicate = existingBindings.find(
    (b) => b.id !== actionId && b.combo.toLowerCase() === cleaned.toLowerCase(),
  );
  if (duplicate) {
    return {
      valid: false,
      reason: `Bentrok dengan aksi "${duplicate.label}". Pilih tombol lain.`,
    };
  }

  return { valid: true };
}

/**
 * Match a browser KeyboardEvent against a list of configured shortcuts.
 * Automatically ignores keystrokes while typing inside inputs/textareas/contentEditable.
 */
export function matchShortcutEvent(
  event: {
    key: string;
    ctrlKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
    metaKey: boolean;
    targetTagName?: string;
    isContentEditable?: boolean;
  },
  bindings: ShortcutBinding[],
): ShortcutBinding | null {
  const tag = (event.targetTagName ?? '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || event.isContentEditable) {
    return null;
  }

  const pressedCombo = keyboardEventToCombo(event);
  if (!pressedCombo) return null;

  return (
    bindings.find((b) => b.combo.toLowerCase() === pressedCombo.toLowerCase()) ?? null
  );
}

/**
 * Format combo string cleanly for Chrome Manifest V3 `commands` (which requires Ctrl/Alt + Key).
 * When a user chooses a 1-key in-page shortcut (like "1", "2", "3"), maps to the conflict-free
 * 2-key left-hand MV3 backup command (Alt+Q / Alt+W / Alt+S) so BOTH work simultaneously.
 */
export function toChromeManifestShortcut(combo: string, actionId?: ShortcutActionId): string {
  const normalized = combo
    .replace(/\bMeta\b/g, 'Ctrl')
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean);

  // Chrome MV3 manifest commands require at least Ctrl or Alt (and support at most 2 modifiers)
  const mods = normalized.slice(0, -1).filter((m) => ['Ctrl', 'Alt', 'Shift'].includes(m));
  const key = normalized[normalized.length - 1] ?? 'Q';
  const hasPrimaryMod = mods.includes('Ctrl') || mods.includes('Alt');

  if (!hasPrimaryMod) {
    if (actionId && NATIVE_MANIFEST_FALLBACKS[actionId]) {
      return NATIVE_MANIFEST_FALLBACKS[actionId] as string;
    }
    return `Alt+${key}`;
  }

  return `${mods.slice(0, 2).join('+')}+${key}`;
}

export function loadSavedShortcuts(): ShortcutBinding[] {
  if (typeof window === 'undefined') return DEFAULT_SHORTCUTS;
  try {
    const raw = window.localStorage.getItem(SHORTCUT_STORAGE_KEY);
    if (!raw) return DEFAULT_SHORTCUTS;
    const parsed = JSON.parse(raw) as ShortcutBinding[];
    if (!Array.isArray(parsed) || parsed.length === 0) return DEFAULT_SHORTCUTS;

    // Merge with defaults and auto-upgrade untouched legacy 3-key defaults to new ergonomic 1-key defaults
    return DEFAULT_SHORTCUTS.map((def) => {
      const saved = parsed.find((p) => p.id === def.id && typeof p.combo === 'string');
      if (!saved) return def;
      const legacy = LEGACY_DEFAULT_COMBOS[def.id];
      if (legacy && saved.combo.toLowerCase() === legacy.toLowerCase()) {
        return def;
      }
      return { ...def, combo: saved.combo };
    });
  } catch {
    return DEFAULT_SHORTCUTS;
  }
}

export function saveShortcuts(bindings: ShortcutBinding[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SHORTCUT_STORAGE_KEY, JSON.stringify(bindings));
  } catch {
    // ignore storage quota errors
  }
}
