import type {
  BadgeStatus,
  CropBox,
  ErrorCode,
  ExtensionBadgeState,
  Platform,
  StructuredError,
} from '../types.ts';

/**
 * Clean raw account identifier extracted from Instagram or Facebook screenshot headers.
 */
export function sanitizeAccountName(platform: Platform, rawName: string): string {
  const trimmed = rawName
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (!trimmed) return '';

  if (platform === 'instagram' || platform === 'tiktok') {
    // Strip leading @, trailing follow/verified text, keep valid handle chars
    const withoutFollow = trimmed
      .replace(/\s*[·•]\s*(ikuti|follow|mengikuti|following).*$/i, '')
      .replace(/^@+/, '')
      .trim();
    const token = withoutFollow.split(/\s+/)[0] ?? '';
    return token.replace(/[^a-zA-Z0-9._]/g, '');
  }

  if (platform === 'facebook') {
    // Strip trailing Facebook UI tokens such as "· Ikuti", "· Follow", "bersama ..."
    return trimmed
      .replace(/\s*[·•]\s*(ikuti|follow|mengikuti|following|bersponsor|sponsored).*$/i, '')
      .replace(/\s+(disarankan untuk anda|suggested for you).*$/i, '')
      .trim();
  }

  return trimmed;
}

/**
 * Format description text strictly according to the user specification:
 * - Instagram -> "Instagram @username"
 * - Facebook  -> "Facebook: Nama Akun"
 */
export function formatPhotoDescription(
  platform: Platform,
  rawAccountName: string,
): { ok: true; text: string; cleanAccount: string } | { ok: false; error: StructuredError } {
  if (platform === 'unknown') {
    return {
      ok: false,
      error: createStructuredError('ERR_NOT_SOCIAL_SCREENSHOT'),
    };
  }

  const cleanAccount = sanitizeAccountName(platform, rawAccountName);
  if (!cleanAccount || cleanAccount.length < 2) {
    return {
      ok: false,
      error: createStructuredError(
        'ERR_USERNAME_NOT_FOUND',
        platform === 'instagram'
          ? 'Username Instagram tidak dapat dibaca dari header postingan.'
          : platform === 'tiktok'
            ? 'Username TikTok tidak dapat dibaca dari layar.'
            : 'Nama akun Facebook tidak dapat dibaca dari header postingan.',
      ),
    };
  }

  if (platform === 'instagram') {
    return {
      ok: true,
      cleanAccount,
      text: `Instagram @${cleanAccount}`,
    };
  }

  if (platform === 'tiktok') {
    return {
      ok: true,
      cleanAccount,
      text: `TikTok @${cleanAccount}`,
    };
  }

  return {
    ok: true,
    cleanAccount,
    text: `Facebook: ${cleanAccount}`,
  };
}

/**
 * Validate normalized crop coordinates to guarantee safe Google Photos handle dragging.
 */
export function validateCropBox(
  box: CropBox,
): { valid: true; clamped: CropBox } | { valid: false; error: StructuredError } {
  const { x, y, width, height } = box;
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height)
  ) {
    return {
      valid: false,
      error: createStructuredError(
        'ERR_CROP_BOUNDS_INVALID',
        'Koordinat bingkai crop mengandung angka tidak valid (NaN/Infinity).',
      ),
    };
  }

  const cx = Math.max(0, Math.min(1, x));
  const cy = Math.max(0, Math.min(1, y));
  const cw = Math.max(0, Math.min(1 - cx, width));
  const ch = Math.max(0, Math.min(1 - cy, height));

  if (cw < 0.15 || ch < 0.15) {
    return {
      valid: false,
      error: createStructuredError(
        'ERR_CROP_BOUNDS_INVALID',
        `Area foto terlalu kecil (${Math.round(cw * 100)}% x ${Math.round(ch * 100)}%). Minimal 15% x 15% dari layar.`,
      ),
    };
  }

  // Allow thin status/gesture bar trims (e.g., TikTok Clear Mode or Instagram Story at 92-98% height)
  // while still rejecting full-frame no-op boxes (>98.5% area with <1.5% trim on every side).
  const maxEdgeTrim = Math.max(cx, cy, Math.max(0, 1 - (cx + cw)), Math.max(0, 1 - (cy + ch)));
  if (cw * ch > 0.985 || (cw * ch > 0.96 && maxEdgeTrim < 0.015)) {
    return {
      valid: false,
      error: createStructuredError(
        'ERR_NOT_SOCIAL_SCREENSHOT',
        'Area foto mencakup hampir seluruh gambar tanpa bilah UI yang perlu dipotong.',
      ),
    };
  }

  return {
    valid: true,
    clamped: {
      x: Number(cx.toFixed(4)),
      y: Number(cy.toFixed(4)),
      width: Number(cw.toFixed(4)),
      height: Number(ch.toFixed(4)),
    },
  };
}

const ERROR_CATALOG: Record<ErrorCode, Omit<StructuredError, 'code'>> = {
  ERR_NOT_GOOGLE_PHOTOS: {
    title: 'Bukan Halaman Foto Google Photos',
    detail: 'Tab aktif tidak berada pada tampilan satu foto di photos.google.com/photo/...',
    recovery: 'Buka satu foto screenshot secara penuh di Google Photos lalu jalankan ulang ekstensi.',
  },
  ERR_NO_PHOTO_ELEMENT: {
    title: 'Elemen Foto Tidak Ditemukan',
    detail: 'Gambar utama pada viewport Google Photos belum selesai dimuat atau tersembunyi.',
    recovery: 'Tunggu gambar tampil sempurna atau muat ulang halaman Google Photos, lalu coba lagi.',
  },
  ERR_NOT_SOCIAL_SCREENSHOT: {
    title: 'Bukan Screenshot Postingan Instagram / Facebook',
    detail: 'Tidak terdeteksi bingkai UI postingan Instagram atau Facebook yang dapat dipotong secara aman.',
    recovery: 'Pastikan gambar yang dibuka adalah screenshot utuh postingan Instagram atau Facebook, bukan foto kamera biasa.',
  },
  ERR_USERNAME_NOT_FOUND: {
    title: 'Username / Nama Akun Tidak Terbaca',
    detail: 'Area header akun terpotong, terlalu buram, atau tidak memuat nama pengunggah.',
    recovery: 'Periksa resolusi screenshot atau gunakan mode deteksi Gemini Vision agar pembacaan teks lebih akurat.',
  },
  ERR_INFO_PANEL_TIMEOUT: {
    title: 'Panel Info Google Photos Gagal Dibuka',
    detail: 'Tombol Info (i) tidak merespons dalam batas waktu 4 detik.',
    recovery: 'Tekan tombol "i" secara manual di Google Photos untuk membuka panel Info, lalu jalankan ulang.',
  },
  ERR_DESCRIPTION_INPUT_MISSING: {
    title: 'Kolom "Tambahkan deskripsi" Tidak Ditemukan',
    detail: 'Textarea deskripsi di panel Info belum tersedia atau foto bersifat hanya-baca (album bersama).',
    recovery: 'Pastikan foto tersimpan di koleksi pribadi Anda dan kolom "Tambahkan deskripsi" terlihat di panel Info.',
  },
  ERR_CROP_EDITOR_UNAVAILABLE: {
    title: 'Mode Edit → Pangkas (Crop) Tidak Tersedia',
    detail: 'Tombol Edit atau alat Pangkas bawaan Google Photos tidak dapat diakses untuk item ini.',
    recovery: 'Pastikan item berupa foto (bukan video/GIF) dan klik Edit secara manual untuk mengecek akses penyuntingan.',
  },
  ERR_CROP_BOUNDS_INVALID: {
    title: 'Koordinat Bingkai Crop Tidak Valid',
    detail: 'Batas foto yang terdeteksi berada di luar rentang aman untuk menggeser bingkai crop.',
    recovery: 'Ekspor log debug untuk melihat koordinat mentah dan coba ulang dengan screenshot yang lebih jelas.',
  },
  ERR_CROP_DRAG_NO_EFFECT: {
    title: 'Bingkai Crop Tidak Bergeser di Editor',
    detail: 'Tuas pangkas Google Photos tidak merespons gestur geser secara terukur.',
    recovery: 'Tunggu editor selesai memuat sepenuhnya lalu ulangi, atau ekspor log debug (.json) untuk diagnosa koordinat tuas.',
  },
  ERR_NETWORK_API: {
    title: 'Layanan Analisis Vision Tidak Dapat Dihubungi',
    detail: 'Permintaan ke endpoint analisis gambar gagal karena koneksi terputus atau server sedang sibuk.',
    recovery: 'Periksa koneksi internet Anda atau aktifkan mode Deteksi Lokal Cepat untuk tetap mendeteksi bingkai crop.',
  },
  ERR_ABORTED: {
    title: 'Proses Dibatalkan Pengguna',
    detail: 'Eksekusi crop & deskripsi dihentikan sebelum seluruh langkah selesai.',
    recovery: 'Klik Jalankan ulang atau tekan pintasan keyboard Anda kapan saja untuk memulai kembali.',
  },
};

export function createStructuredError(code: ErrorCode, customDetail?: string): StructuredError {
  const base = ERROR_CATALOG[code];
  return {
    code,
    title: base.title,
    detail: customDetail ? `${customDetail} (${base.detail})` : base.detail,
    recovery: base.recovery,
  };
}

export function getBadgeState(
  status: BadgeStatus,
  detail?: string,
): ExtensionBadgeState {
  switch (status) {
    case 'scanning':
      return {
        status,
        text: '...',
        color: '#D97706',
        tooltip: detail || 'Memindai screenshot & membaca nama akun...',
      };
    case 'running':
      return {
        status,
        text: 'RUN',
        color: '#1A73E8',
        tooltip: detail || 'Menulis deskripsi & menggeser bingkai crop...',
      };
    case 'success':
      return {
        status,
        text: 'OK',
        color: '#16A34A',
        tooltip: detail || 'Crop dan deskripsi berhasil diterapkan di Google Photos.',
      };
    case 'error':
      return {
        status,
        text: 'ERR',
        color: '#DC2626',
        tooltip: detail || 'Gagal memproses foto. Klik ikon ekstensi untuk melihat detail.',
      };
    case 'unsupported':
      return {
        status,
        text: 'OFF',
        color: '#64748B',
        tooltip: detail || 'Buka foto di photos.google.com terlebih dahulu.',
      };
    case 'idle':
    default:
      return {
        status: 'idle',
        text: '',
        color: '#1A73E8',
        tooltip: detail || 'PhotoClipper — Siap digunakan di Google Photos',
      };
  }
}
