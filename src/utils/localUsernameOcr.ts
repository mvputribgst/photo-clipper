import type { CropBox, Platform } from '../types';
import { formatPhotoDescription } from './formatter';

export type UsernameOcrZone = 'post_header' | 'post_caption' | 'story_header';

export interface NormalizedRoi {
  zone: UsernameOcrZone;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Full-width strip above photo used to visually detect Stories avatar circles before OCR */
  fullStripY?: number;
  fullStripHeight?: number;
}

export interface StoriesTrayCheckResult {
  isStoriesTray: boolean;
  avatarClusterCount: number;
  midChromaRatio: number;
  reason: string;
}

export interface OcrWordBox {
  text: string;
  bbox?: { x0: number; y0: number; x1: number; y1: number };
}

export interface OcrLineInput {
  text: string;
  words?: OcrWordBox[];
}

export interface OcrRegionInput {
  zone: UsernameOcrZone;
  text: string;
  lines?: OcrLineInput[];
  stripWidth?: number;
  storiesTrayDetected?: boolean;
  confidence?: number;
}

export interface LocalUsernameParseResult {
  found: boolean;
  platform: Platform;
  accountName: string;
  formattedDescription: string;
  source: UsernameOcrZone | 'none';
  rejectedStoriesTray: boolean;
  confidence: number;
  reasoning: string;
}

const STORIES_TRAY_KEYWORDS = [
  'cerita anda',
  'your story',
  'buat cerita',
  'create story',
  'tambah ke cerita',
  'add to story',
  'cerita lainnya',
  'close friends',
];

const UI_NOISE_EXACT = new Set([
  'instagram',
  'facebook',
  'tiktok',
  'reels',
  'stories',
  'story',
  'beranda',
  'home',
  'explore',
  'jelajahi',
  'cari',
  'search',
  'profil',
  'profile',
  'sponsored',
  'bersponsor',
  'iklan',
  'ad',
  'ads',
  'ikuti',
  'follow',
  'mengikuti',
  'following',
  'disarankan',
  'suggested',
  'original',
  'audio',
  'live',
  'suka',
  'likes',
  'like',
  'komentar',
  'comments',
  'bagikan',
  'share',
  'teman',
  'friends',
  'untuk',
  'for',
  'you',
  'inbox',
  'kotak',
  'masuk',
  'kirim',
  'pesan',
  'send',
  'message',
]);

const UI_NOISE_PHRASES = [
  /^sponsored$/i,
  /^bersponsor$/i,
  /^disarankan untuk anda/i,
  /^suggested for you/i,
  /^paid partnership/i,
  /^kemitraan berbayar/i,
  /^original audio/i,
  /^audio asli/i,
  /^disukai oleh/i,
  /^liked by/i,
  /^lihat semua/i,
  /^view all/i,
  /^lihat terjemahan/i,
  /^see translation/i,
  /^kirim pesan/i,
  /^send message/i,
  /^tambahkan komentar/i,
  /^add a? ?comment/i,
  /^for you$/i,
  /^untuk anda$/i,
  /^\d[\d.,\s]*(k|m|rb|jt)?\s*(suka|likes?|komentar|comments?|tayangan|views?)\b/i,
  /^\d{1,2}[:.]\d{2}\b/, // phone clock e.g. 09:41
];

const COMMON_CAPTION_NON_HANDLES = new Set([
  'the',
  'this',
  'that',
  'with',
  'from',
  'just',
  'when',
  'what',
  'your',
  'have',
  'more',
  'today',
  'photo',
  'video',
  'good',
  'morning',
  'night',
  'yang',
  'dan',
  'ini',
  'itu',
  'dari',
  'untuk',
  'dengan',
  'pada',
  'hari',
  'pagi',
  'siang',
  'sore',
  'malam',
  'selamat',
  'cahaya',
  'foto',
  'kali',
  'baru',
  'lagi',
  'bisa',
  'tidak',
  'sudah',
  'kalau',
  'ketika',
  'saat',
  'disukai',
  'liked',
]);

/**
 * Computes tightly anchored normalized ROI strips directly relative to the detected photo cropBox.
 * Never scans the top status bar or distant feed areas.
 */
export function planLocalUsernameRois(cropBox: CropBox): NormalizedRoi[] {
  const rois: NormalizedRoi[] = [];
  const topBar = Math.max(0, cropBox.y);
  const bottomEdge = Math.min(1, cropBox.y + cropBox.height);
  const bottomBar = Math.max(0, 1 - bottomEdge);

  // Zone 1: Post Header immediately above the photo top edge (IG Feed / FB Feed)
  if (topBar >= 0.065) {
    const stripTop = Math.max(0.032, topBar - 0.088);
    const stripHeight = Math.max(0.035, topBar - stripTop - 0.004);
    if (stripHeight >= 0.03) {
      rois.push({
        zone: 'post_header',
        // Skip left circular avatar (~11% width) and right menu/Follow buttons (~17% width)
        x: 0.11,
        y: Number(stripTop.toFixed(4)),
        width: 0.72,
        height: Number(stripHeight.toFixed(4)),
        fullStripY: Number(stripTop.toFixed(4)),
        fullStripHeight: Number(stripHeight.toFixed(4)),
      });
    }
  }

  // Zone 2: Caption author line below the Like/Comment/Share row (Instagram Feed fallback & cross-check)
  if (bottomBar >= 0.095 && bottomEdge <= 0.905) {
    const capTop = Math.min(0.875, bottomEdge + 0.042);
    const capHeight = Math.min(0.11, Math.max(0, 0.945 - capTop));
    if (capHeight >= 0.04) {
      rois.push({
        zone: 'post_caption',
        x: 0.015,
        y: Number(capTop.toFixed(4)),
        width: 0.72,
        height: Number(capHeight.toFixed(4)),
      });
    }
  }

  // Zone 3: Top-left overlay inside tall Story / TikTok LIVE frame
  if (topBar <= 0.085 && cropBox.height >= 0.7) {
    const storyTop = Math.min(0.14, cropBox.y + 0.016);
    rois.push({
      zone: 'story_header',
      x: 0.11,
      y: Number(storyTop.toFixed(4)),
      width: 0.62,
      height: 0.072,
    });
  }

  return rois;
}

/**
 * Visually inspects the full-width RGBA strip immediately above `cropBox.y` to detect
 * whether it is an Instagram/Facebook Stories circles tray (3+ colorful circular avatars
 * spread horizontally across the screen, which appears right above a pinch-zoomed photo)
 * rather than a single-avatar post header.
 */
export function detectStoriesTrayInStripRGBA(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  bgRgb: [number, number, number],
): StoriesTrayCheckResult {
  if (width < 60 || height < 10 || data.length < width * height * 4) {
    return {
      isStoriesTray: false,
      avatarClusterCount: 0,
      midChromaRatio: 0,
      reason: 'Strip terlalu kecil untuk pemeriksaan baris Stories.',
    };
  }

  const bins = 24;
  const binWidth = width / bins;
  // Upper 68% of the strip is where circular avatars live (below are the small username labels)
  const avatarYEnd = Math.max(4, Math.floor(height * 0.68));
  const stepY = Math.max(1, Math.floor(avatarYEnd / 18));

  const binNonBg = new Float32Array(bins);
  const binChroma = new Float32Array(bins);

  let midSamples = 0;
  let midChromaHits = 0;

  for (let b = 0; b < bins; b++) {
    const x0 = Math.floor(b * binWidth);
    const x1 = Math.min(width, Math.floor((b + 1) * binWidth));
    const stepX = Math.max(1, Math.floor((x1 - x0) / 6));
    let n = 0;
    let nonBg = 0;
    let chroma = 0;

    for (let y = 1; y < avatarYEnd; y += stepY) {
      for (let x = x0; x < x1; x += stepX) {
        const idx = (y * width + x) * 4;
        const r = data[idx];
        const g = data[idx + 1];
        const bCh = data[idx + 2];
        const diff = Math.abs(r - bgRgb[0]) + Math.abs(g - bgRgb[1]) + Math.abs(bCh - bgRgb[2]);
        const sat = Math.max(r, g, bCh) - Math.min(r, g, bCh);
        if (diff > 55) nonBg++;
        if (sat >= 34 && diff > 45) chroma++;
        if (b >= 6 && b <= 19) {
          midSamples++;
          if (sat >= 34 && diff > 45) midChromaHits++;
        }
        n++;
      }
    }

    binNonBg[b] = nonBg / Math.max(1, n);
    binChroma[b] = chroma / Math.max(1, n);
  }

  // Count distinct avatar-like clusters (bins with high chromatic/photo content separated by bg gaps)
  let clusters = 0;
  let inCluster = false;
  let clusterWidthBins = 0;
  let clusterHasChroma = false;

  for (let b = 0; b < bins; b++) {
    const isAvatarBin = binNonBg[b] >= 0.34 && binChroma[b] >= 0.16;
    if (isAvatarBin) {
      if (!inCluster) {
        inCluster = true;
        clusterWidthBins = 1;
        clusterHasChroma = binChroma[b] >= 0.18;
      } else {
        clusterWidthBins++;
        if (binChroma[b] >= 0.18) clusterHasChroma = true;
      }
    } else if (inCluster) {
      if (clusterWidthBins >= 2 && clusterHasChroma) {
        clusters++;
      }
      inCluster = false;
      clusterWidthBins = 0;
      clusterHasChroma = false;
    }
  }
  if (inCluster && clusterWidthBins >= 2 && clusterHasChroma) {
    clusters++;
  }

  const midChromaRatio = Number((midChromaHits / Math.max(1, midSamples)).toFixed(3));
  // Stories tray has >= 3 distinct colorful circular avatars across the width, OR heavy avatar chroma spread across middle bins
  const isStoriesTray = clusters >= 3 || (clusters >= 2 && midChromaRatio >= 0.28);

  return {
    isStoriesTray,
    avatarClusterCount: clusters,
    midChromaRatio,
    reason: isStoriesTray
      ? `Terdeteksi ${clusters} lingkaran avatar berwarna sejajar (baris Stories) di atas foto — diabaikan agar tidak salah ambil username.`
      : 'Strip header sesuai pola avatar tunggal milik postingan.',
  };
}

function isNoiseLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length < 2) return true;
  const lower = trimmed.toLowerCase();
  if (UI_NOISE_EXACT.has(lower)) return true;
  for (const rx of UI_NOISE_PHRASES) {
    if (rx.test(trimmed)) return true;
  }
  return false;
}

function isLikelyInstagramHandle(token: string): boolean {
  const clean = token.replace(/^@+/, '').replace(/[,:;!?]+$/, '');
  if (clean.length < 3 || clean.length > 30) return false;
  if (!/^[a-z0-9][a-z0-9._]*[a-z0-9_]$/.test(clean)) return false;
  if (/\.\./.test(clean)) return false;
  // Must contain at least 2 letters (avoid pure timestamps/numbers like "09.41" or "12.00")
  const letters = clean.replace(/[^a-z]/g, '');
  if (letters.length < 2) return false;
  if (UI_NOISE_EXACT.has(clean)) return false;
  return true;
}

function hasStoriesTrayTextCue(fullText: string, lines: OcrLineInput[]): boolean {
  const lowerAll = fullText.toLowerCase();
  for (const kw of STORIES_TRAY_KEYWORDS) {
    if (lowerAll.includes(kw)) return true;
  }

  // Check if any line looks like a horizontal row of 3+ strictly-lowercase Stories usernames
  // (e.g., "budi_99  siti.k  andi_id"), while ignoring Title Case location subtitles ("Kemang, Jakarta Selatan").
  for (const line of lines) {
    const trimmedLine = line.text.trim();
    if (!trimmedLine || trimmedLine.includes(',')) continue;
    const tokens = trimmedLine
      .split(/\s+/)
      .map((t) => t.replace(/^[^a-zA-Z0-9@_]+|[^a-zA-Z0-9._]+$/g, ''))
      .filter(Boolean);
    const handleTokens = tokens.filter(
      (t) => t === t.toLowerCase() && isLikelyInstagramHandle(t),
    );
    if (handleTokens.length >= 3) {
      return true;
    }
    // Also check word bounding boxes if available: 3+ distinct lowercase handles spanning wide horizontally
    if (line.words && line.words.length >= 3) {
      const validWords = line.words.filter((w) => w.text.trim().length >= 3 && w.bbox);
      if (validWords.length >= 3) {
        const minX = Math.min(...validWords.map((w) => w.bbox!.x0));
        const maxX = Math.max(...validWords.map((w) => w.bbox!.x1));
        const handlesInWords = validWords.filter((w) => {
          const clean = w.text.trim().replace(/^[^a-zA-Z0-9@_]+|[^a-zA-Z0-9._]+$/g, '');
          return clean === clean.toLowerCase() && isLikelyInstagramHandle(clean);
        });
        if (handlesInWords.length >= 3 && maxX - minX > 120) {
          return true;
        }
      }
    }
  }

  return false;
}

function extractHeaderCandidate(
  region: OcrRegionInput,
  platformHint: Platform,
): { platform: Platform; accountName: string; confidence: number } | null {
  const rawLines =
    region.lines && region.lines.length > 0
      ? region.lines.map((l) => l.text)
      : region.text.split(/\r?\n/);

  const cleanedLines = rawLines
    .map((l) =>
      l
        .replace(/[|•·]/g, ' · ')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter((l) => !isNoiseLine(l));

  if (cleanedLines.length === 0) return null;

  // Primary line is always the TOP-most readable line in the post header strip (second line is location/audio)
  const firstLine = cleanedLines[0]
    .replace(/\s*[·•]\s*(ikuti|follow|mengikuti|following|sponsored|bersponsor).*$/i, '')
    .replace(/\s+(ikuti|follow|mengikuti|following)\s*$/i, '')
    .replace(/\s*[·•]\s*\d+\s*(s|m|h|j|d|w|hr|jam|mnt|hari)\b.*$/i, '')
    .replace(/\s*[©®✓✔✔︎☑️]+\s*$/g, '')
    .replace(/\s+\.\.\.\s*$/g, '')
    .trim();

  if (!firstLine || isNoiseLine(firstLine)) return null;

  const words = firstLine.split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;

  const firstTokenRaw = words[0].replace(/^[^a-zA-Z0-9@_]+|[^a-zA-Z0-9._]+$/g, '');
  const firstTokenLower = firstTokenRaw.toLowerCase();

  // Case A: Explicit @handle or TikTok
  if (platformHint === 'tiktok' || firstTokenRaw.startsWith('@')) {
    const cleanHandle = firstTokenLower.replace(/^@+/, '');
    if (isLikelyInstagramHandle(cleanHandle)) {
      return {
        platform: platformHint === 'instagram' ? 'instagram' : 'tiktok',
        accountName: cleanHandle,
        confidence: 0.84,
      };
    }
  }

  // Case B: Clear lowercase Instagram handle (e.g. "kopisenja.jkt", "ruang_teduh.arch", "studio24")
  const hasLowercaseHandleShape =
    isLikelyInstagramHandle(firstTokenRaw) &&
    (firstTokenRaw === firstTokenLower || /[._]/.test(firstTokenRaw)) &&
    (words.length === 1 ||
      /^(ikuti|follow|mengikuti|following|\d+[smhjdw]|·|•|\.\.\.)$/i.test(words[1]) ||
      platformHint === 'instagram');

  if (hasLowercaseHandleShape && platformHint !== 'facebook') {
    return {
      platform: 'instagram',
      accountName: firstTokenLower,
      confidence: /[._]/.test(firstTokenLower) ? 0.88 : 0.8,
    };
  }

  // Case C: Facebook Page / Account Name (multi-word or capitalized display name)
  const fbCandidate = firstLine
    .replace(/^[^a-zA-Z0-9]+/, '')
    .replace(/\s+\d+\s*(m|h|j|d|hr|jam|mnt|hari)\b.*$/i, '')
    .replace(/[^a-zA-Z0-9\s.&'-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const fbWords = fbCandidate.split(/\s+/).filter(Boolean);
  const looksLikeDisplayName =
    fbCandidate.length >= 3 &&
    fbCandidate.length <= 45 &&
    fbWords.length >= 1 &&
    fbWords.length <= 5 &&
    /[A-Za-z]{2,}/.test(fbCandidate) &&
    !isNoiseLine(fbCandidate);

  if (looksLikeDisplayName && (platformHint === 'facebook' || (fbWords.length >= 2 && /[A-Z]/.test(fbCandidate[0])))) {
    return {
      platform: 'facebook',
      accountName: fbCandidate,
      confidence: platformHint === 'facebook' ? 0.84 : 0.74,
    };
  }

  // Case D: Single-word Instagram handle with OCR capitalization quirk (e.g. "Kopisenja.jkt" when hint is instagram)
  if (platformHint === 'instagram' && isLikelyInstagramHandle(firstTokenLower)) {
    return {
      platform: 'instagram',
      accountName: firstTokenLower,
      confidence: 0.78,
    };
  }

  return null;
}

function extractCaptionAuthorCandidate(
  region: OcrRegionInput,
  platformHint: Platform,
): { platform: Platform; accountName: string; confidence: number } | null {
  if (platformHint === 'facebook') return null;

  const rawLines =
    region.lines && region.lines.length > 0
      ? region.lines.map((l) => l.text)
      : region.text.split(/\r?\n/);

  for (const rawLine of rawLines) {
    const line = rawLine.trim();
    if (!line || isNoiseLine(line)) continue;
    // Never grab liker username from "Disukai oleh budi dan lainnya" / "Liked by ..."
    if (/^(disukai|liked)\b/i.test(line)) continue;

    const tokens = line.split(/\s+/).filter(Boolean);
    if (tokens.length < 2) continue;

    const firstToken = tokens[0].replace(/^@+/, '').replace(/[^a-zA-Z0-9._]/g, '');
    // Instagram caption author handle is strictly lowercase & typically has dot/underscore or >=4 chars and is not a common word
    if (
      firstToken === firstToken.toLowerCase() &&
      isLikelyInstagramHandle(firstToken) &&
      !COMMON_CAPTION_NON_HANDLES.has(firstToken) &&
      (/[._0-9]/.test(firstToken) || firstToken.length >= 5)
    ) {
      return {
        platform: 'instagram',
        accountName: firstToken,
        confidence: /[._]/.test(firstToken) ? 0.82 : 0.7,
      };
    }
  }

  return null;
}

function extractStoryHeaderCandidate(
  region: OcrRegionInput,
  platformHint: Platform,
): { platform: Platform; accountName: string; confidence: number } | null {
  const rawLines =
    region.lines && region.lines.length > 0
      ? region.lines.map((l) => l.text)
      : region.text.split(/\r?\n/);

  for (const rawLine of rawLines) {
    const line = rawLine.trim();
    if (!line || isNoiseLine(line)) continue;

    const hasStoryTimeCue = /\b\d{1,2}\s*(s|m|h|j|d|w|jam|mnt)\b/i.test(line);
    const hasAtPrefix = /^@[a-z0-9][a-z0-9._]{2,29}\b/i.test(line);
    if (!hasStoryTimeCue && !hasAtPrefix && platformHint === 'unknown') continue;

    const tokens = line.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    const firstToken = tokens[0].replace(/^@+/, '').replace(/[^a-zA-Z0-9._]/g, '').toLowerCase();
    if (isLikelyInstagramHandle(firstToken) && !COMMON_CAPTION_NON_HANDLES.has(firstToken)) {
      return {
        platform: platformHint === 'tiktok' ? 'tiktok' : 'instagram',
        accountName: firstToken,
        confidence: hasStoryTimeCue || hasAtPrefix ? 0.82 : 0.72,
      };
    }
  }

  return null;
}

/**
 * Parses recognized OCR text from post-anchored ROIs (`post_header`, `post_caption`, `story_header`)
 * while strictly rejecting Stories circles trays, zoomed-occluded screenshots, and unrelated UI text.
 */
export function parseLocalUsernameFromOcr(
  regions: OcrRegionInput[],
  options: { platformHint?: Platform } = {},
): LocalUsernameParseResult {
  const platformHint: Platform = options.platformHint ?? 'unknown';
  let rejectedStoriesTray = false;

  const headerRegion = regions.find((r) => r.zone === 'post_header');
  const captionRegion = regions.find((r) => r.zone === 'post_caption');
  const storyRegion = regions.find((r) => r.zone === 'story_header');

  let headerCandidate: { platform: Platform; accountName: string; confidence: number } | null = null;
  if (headerRegion) {
    const headerLines =
      headerRegion.lines && headerRegion.lines.length > 0
        ? headerRegion.lines
        : headerRegion.text.split(/\r?\n/).map((text) => ({ text }));

    if (headerRegion.storiesTrayDetected || hasStoriesTrayTextCue(headerRegion.text, headerLines)) {
      rejectedStoriesTray = true;
    } else {
      headerCandidate = extractHeaderCandidate(headerRegion, platformHint);
    }
  }

  const captionCandidate = captionRegion
    ? extractCaptionAuthorCandidate(captionRegion, platformHint)
    : null;

  // Cross-verify header & caption: if both agree on the same handle, high confidence!
  if (headerCandidate && captionCandidate) {
    if (headerCandidate.accountName.toLowerCase() === captionCandidate.accountName.toLowerCase()) {
      const formatted = formatPhotoDescription(headerCandidate.platform, headerCandidate.accountName);
      if (formatted.ok) {
        return {
          found: true,
          platform: headerCandidate.platform,
          accountName: formatted.cleanAccount,
          formattedDescription: formatted.text,
          source: 'post_header',
          rejectedStoriesTray,
          confidence: 0.95,
          reasoning: `Username "${formatted.text}" terkonfirmasi lokal di header postingan dan awal caption.`,
        };
      }
    }
  }

  // Prefer post_header when valid and NOT a Stories tray
  if (headerCandidate) {
    const formatted = formatPhotoDescription(headerCandidate.platform, headerCandidate.accountName);
    if (formatted.ok) {
      return {
        found: true,
        platform: headerCandidate.platform,
        accountName: formatted.cleanAccount,
        formattedDescription: formatted.text,
        source: 'post_header',
        rejectedStoriesTray,
        confidence: headerCandidate.confidence,
        reasoning: `Username "${formatted.text}" terdeteksi lokal dari header postingan tepat di atas foto.`,
      };
    }
  }

  // Secondary: caption author line directly under the photo (useful even when top header was scrolled off,
  // unless we detected a zoomed overlay / Stories tray with no real caption)
  if (captionCandidate) {
    const formatted = formatPhotoDescription(captionCandidate.platform, captionCandidate.accountName);
    if (formatted.ok) {
      return {
        found: true,
        platform: captionCandidate.platform,
        accountName: formatted.cleanAccount,
        formattedDescription: formatted.text,
        source: 'post_caption',
        rejectedStoriesTray,
        confidence: captionCandidate.confidence,
        reasoning: rejectedStoriesTray
          ? `Baris Stories di atas diabaikan; username "${formatted.text}" diambil dari awal caption postingan.`
          : `Username "${formatted.text}" terdeteksi lokal dari awal caption tepat di bawah foto.`,
      };
    }
  }

  // Tertiary: Instagram Story / TikTok top-left overlay
  if (storyRegion) {
    const storyCandidate = extractStoryHeaderCandidate(storyRegion, platformHint);
    if (storyCandidate) {
      const formatted = formatPhotoDescription(storyCandidate.platform, storyCandidate.accountName);
      if (formatted.ok) {
        return {
          found: true,
          platform: storyCandidate.platform,
          accountName: formatted.cleanAccount,
          formattedDescription: formatted.text,
          source: 'story_header',
          rejectedStoriesTray,
          confidence: storyCandidate.confidence,
          reasoning: `Username "${formatted.text}" terdeteksi lokal dari header Story/overlay kiri atas.`,
        };
      }
    }
  }

  return {
    found: false,
    platform: 'unknown',
    accountName: '',
    formattedDescription: '',
    source: 'none',
    rejectedStoriesTray,
    confidence: 0,
    reasoning: rejectedStoriesTray
      ? 'Baris lingkaran Stories terdeteksi di atas foto (foto kemungkinan diperbesar/zoom); username dikosongkan agar tidak salah akun.'
      : 'OCR lokal tidak menemukan username yang menempel langsung pada postingan foto utama.',
  };
}
