import type { ShortcutActionId, ShortcutBinding } from '../types.ts';

export const SHORTCUT_STORAGE_KEY = 'photocropper_gp_shortcuts_v1';

export const DEFAULT_SHORTCUTS: ShortcutBinding[] = [
  {
    id: 'crop_and_describe',
    label: 'Crop & Isi Deskripsi Otomatis',
    description: 'Deteksi screenshot, isi kolom Tambahkan deskripsi, lalu geser bingkai crop Google Photos.',
    combo: 'Alt+Shift+C',
  },
  {
    id: 'crop_only',
    label: 'Crop Saja (Semua Aplikasi)',
    description: 'Potong area foto dari screenshot aplikasi apa saja (TikTok, Story, IG, FB, X, dll) tanpa mengisi deskripsi.',
    combo: 'Alt+Shift+P',
  },
  {
    id: 'describe_only',
    label: 'Isi Deskripsi Akun Saja',
    description: 'Buka panel Info dan ketikkan Instagram @username atau Facebook: Nama Akun tanpa crop.',
    combo: 'Alt+Shift+D',
  },
  {
    id: 'reset_crop',
    label: 'Reset / Batalkan Crop',
    description: 'Kembalikan bingkai crop ke posisi semula dan bersihkan status error.',
    combo: 'Alt+Shift+R',
  },
  {
    id: 'export_logs',
    label: 'Ekspor Log Aktivitas Debug',
    description: 'Unduh cepat berkas JSON log aktivitas terbaru untuk kebutuhan debugging.',
    combo: 'Alt+Shift+L',
  },
];

const MODIFIER_KEYS = new Set(['Control', 'Alt', 'Shift', 'Meta', 'OS']);

export interface ShortcutValidationResult {
  valid: boolean;
  reason?: string;
}

/**
 * Normalize a KeyboardEvent into a canonical shortcut string like "Alt+Shift+C" or "Ctrl+Shift+K".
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
 * Validate a custom shortcut combo so it never hijacks normal typing inside Google Photos
 * description inputs and never conflicts with another configured action.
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
  if (tokens.length < 2) {
    return {
      valid: false,
      reason: 'Gunakan kombinasi minimal 1 tombol modifier (Alt, Ctrl, atau Meta) + 1 tombol huruf/angka.',
    };
  }

  const hasSafeModifier = tokens.some((t) => t === 'Alt' || t === 'Ctrl' || t === 'Meta');
  if (!hasSafeModifier) {
    return {
      valid: false,
      reason: 'Harus menyertakan Alt, Ctrl, atau Meta agar tidak bentrok saat mengetik deskripsi foto.',
    };
  }

  const primary = tokens[tokens.length - 1];
  if (['Alt', 'Ctrl', 'Shift', 'Meta'].includes(primary)) {
    return {
      valid: false,
      reason: 'Tambahkan tombol utama (huruf, angka, atau tombol fungsi) setelah modifier.',
    };
  }

  const reservedBrowserCombos = new Set(['Ctrl+W', 'Ctrl+T', 'Ctrl+N', 'Ctrl+R', 'Ctrl+Q', 'Alt+F4']);
  if (reservedBrowserCombos.has(cleaned)) {
    return {
      valid: false,
      reason: `Pintasan ${cleaned} dipakai bawaan browser Chrome/Brave. Pilih kombinasi lain.`,
    };
  }

  const duplicate = existingBindings.find(
    (b) => b.id !== actionId && b.combo.toLowerCase() === cleaned.toLowerCase(),
  );
  if (duplicate) {
    return {
      valid: false,
      reason: `Bentrok dengan aksi "${duplicate.label}". Pilih kombinasi tombol lain.`,
    };
  }

  return { valid: true };
}

/**
 * Match a browser KeyboardEvent against a list of configured shortcuts.
 * Automatically ignores keystrokes while typing inside inputs/textareas.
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
 * Format combo string cleanly for Chrome Manifest V3 `commands` (which uses MacCtrl/Command/Ctrl/Alt/Shift).
 */
export function toChromeManifestShortcut(combo: string): string {
  const normalized = combo
    .replace(/\bMeta\b/g, 'Ctrl')
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean);

  // Chrome MV3 manifest commands support at most 2 modifiers (Ctrl/Alt + Shift + Key)
  const mods = normalized.slice(0, -1).filter((m) => ['Ctrl', 'Alt', 'Shift'].includes(m));
  const key = normalized[normalized.length - 1] ?? 'C';
  if (mods.length === 0) return `Alt+Shift+${key}`;
  return `${mods.slice(0, 2).join('+')}+${key}`;
}

export function loadSavedShortcuts(): ShortcutBinding[] {
  if (typeof window === 'undefined') return DEFAULT_SHORTCUTS;
  try {
    const raw = window.localStorage.getItem(SHORTCUT_STORAGE_KEY);
    if (!raw) return DEFAULT_SHORTCUTS;
    const parsed = JSON.parse(raw) as ShortcutBinding[];
    if (!Array.isArray(parsed) || parsed.length === 0) return DEFAULT_SHORTCUTS;

    // Merge with defaults so newly added actions are always present
    return DEFAULT_SHORTCUTS.map((def) => {
      const saved = parsed.find((p) => p.id === def.id && typeof p.combo === 'string');
      return saved ? { ...def, combo: saved.combo } : def;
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
