import type { CropBox, Platform } from '../types';
import { formatPhotoDescription } from './formatter';

export type UsernameOcrZone =
  | 'post_header'
  | 'tweet_header'
  | 'post_caption'
  | 'story_header'
  | 'card_overlay_bottom';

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
  'twitter',
  'tinder',
  'post',
  'posts',
  'repost',
  'reposted',
  'retweet',
  'reply',
  'replies',
  'bookmark',
  'views',
  'tayangan',
  'grok',
  'subscribe',
  'berlangganan',
  'matches',
  'match',
  'super',
  'boost',
  'rewind',
  'nope',
  'verified',
  'terverifikasi',
  'about',
  'tentang',
  'passions',
  'minat',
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
  /^recently active/i,
  /^aktif baru-baru ini/i,
  /^active today/i,
  /^lives in\b/i,
  /^tinggal di\b/i,
  /^reposted$/i,
  /^diposting ulang/i,
  /^show more$/i,
  /^tampilkan lebih banyak/i,
  /^translate post/i,
  /^terjemahkan postingan/i,
  /^\d+\s*(km|kilometer|miles?|mi)\s*(away|dari sini)?\b/i,
  /^\d[\d.,\s]*(k|m|rb|jt)?\s*(suka|likes?|komentar|comments?|tayangan|views?|reposts?|replies?)\b/i,
  /^\d{1,2}[:.]\d{2}\b/, // phone clock e.g. 09:41
];

const CALENDAR_NON_NAMES = new Set([
  'jan', 'feb', 'mar', 'apr', 'may', 'mei', 'jun', 'jul', 'aug', 'agu', 'sep', 'oct', 'okt', 'nov', 'dec', 'des',
  'january', 'february', 'march', 'april', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
  'januari', 'februari', 'maret', 'agustus', 'oktober', 'desember',
  'mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun',
  'senin', 'selasa', 'rabu', 'kamis', 'jumat', 'sabtu', 'minggu',
  'part', 'day', 'hari', 'episode', 'chapter', 'page', 'room', 'floor', 'level', 'no', 'top',
]);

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

  // Zone 1: Post Header immediately above the photo top edge (IG Feed / FB Feed / compact X post)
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

  // Zone 1b: Extended Upper Author Header above multi-line tweet text (Twitter/X & long FB posts)
  if (topBar >= 0.16) {
    const upperTop = Math.max(0.042, topBar - 0.23);
    const upperBottom = Math.max(upperTop + 0.04, topBar - 0.072);
    const upperHeight = upperBottom - upperTop;
    if (upperHeight >= 0.04) {
      rois.push({
        zone: 'tweet_header',
        x: 0.04,
        y: Number(upperTop.toFixed(4)),
        width: 0.9,
        height: Number(upperHeight.toFixed(4)),
        fullStripY: Number(upperTop.toFixed(4)),
        fullStripHeight: Number(upperHeight.toFixed(4)),
      });
    }
  }

  // Zone 2: Caption / Profile Bio directly below the photo (Instagram Feed / Tinder Expanded Profile)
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

  // Zone 3: Bottom-left overlay inside tall photo card (Tinder Swipe Deck "Nadia 24" / TikTok "@creator")
  if (cropBox.height >= 0.52 && bottomBar >= 0.08) {
    const ovTop = Math.max(cropBox.y + 0.3, bottomEdge - 0.175);
    const ovHeight = Math.max(0.06, bottomEdge - ovTop - 0.01);
    if (ovHeight >= 0.055 && ovTop + ovHeight <= 1) {
      rois.push({
        zone: 'card_overlay_bottom',
        x: Number(Math.max(0, cropBox.x + 0.015).toFixed(4)),
        y: Number(ovTop.toFixed(4)),
        width: Number(Math.min(0.75, Math.max(0.25, cropBox.width * 0.78)).toFixed(4)),
        height: Number(ovHeight.toFixed(4)),
      });
    }
  }

  // Zone 4: Top-left overlay inside tall Story / TikTok LIVE frame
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

  // Count distinct circular avatar-like clusters (2..7 bins wide, separated by clean UI background gaps).
  // Wide photo objects (>= 8 bins = 33%+ of width, e.g. a person's hair/face/mirror inside the top of a dark photo)
  // are rejected as oversized blobs rather than Stories avatar circles.
  let clusters = 0;
  let oversizedClusters = 0;
  let bgGapBins = 0;
  let inCluster = false;
  let clusterWidthBins = 0;
  let clusterHasChroma = false;

  for (let b = 0; b < bins; b++) {
    if (binNonBg[b] < 0.28) bgGapBins++;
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
      if (clusterWidthBins >= 8) {
        oversizedClusters++;
      } else if (clusterWidthBins >= 2 && clusterHasChroma) {
        clusters++;
      }
      inCluster = false;
      clusterWidthBins = 0;
      clusterHasChroma = false;
    }
  }
  if (inCluster) {
    if (clusterWidthBins >= 8) {
      oversizedClusters++;
    } else if (clusterWidthBins >= 2 && clusterHasChroma) {
      clusters++;
    }
  }

  const midChromaRatio = Number((midChromaHits / Math.max(1, midSamples)).toFixed(3));
  // Stories tray has >= 3 distinct circular avatars across the width with clean background gaps,
  // OR 2 compact circular avatars with zero oversized photo blobs, clear background gaps, and strong mid-strip chroma.
  const isStoriesTray =
    (clusters >= 3 && bgGapBins >= 3) ||
    (clusters >= 2 && oversizedClusters === 0 && bgGapBins >= 4 && midChromaRatio >= 0.3);

  return {
    isStoriesTray,
    avatarClusterCount: clusters,
    midChromaRatio,
    reason: isStoriesTray
      ? `Terdeteksi ${clusters} lingkaran avatar berwarna sejajar (baris Stories) di atas foto — diabaikan agar tidak salah ambil username.`
      : oversizedClusters > 0
        ? 'Strip berisi objek lebar (bukan lingkaran avatar Stories).'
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

function isLikelyTwitterHandle(token: string): boolean {
  const clean = token.replace(/^@+/, '').replace(/[,:;!?·•]+$/, '');
  if (clean.length < 2 || clean.length > 15) return false;
  if (!/^[a-zA-Z0-9_]+$/.test(clean)) return false;
  const letters = clean.replace(/[^a-zA-Z]/g, '');
  if (letters.length < 2) return false;
  if (UI_NOISE_EXACT.has(clean.toLowerCase())) return false;
  return true;
}

function extractTwitterHeaderCandidate(
  region: OcrRegionInput,
  platformHint: Platform,
): { platform: Platform; accountName: string; confidence: number } | null {
  if (platformHint === 'instagram' || platformHint === 'facebook' || platformHint === 'tinder') {
    return null;
  }

  const rawLines =
    region.lines && region.lines.length > 0
      ? region.lines.map((l) => l.text)
      : region.text.split(/\r?\n/);

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i].trim();
    if (!line) continue;
    // Match explicit @handle (Twitter/X header: "Display Name @handle · 2h" or "@handle" on line 2)
    const match = line.match(/(?:^|\s)@([a-zA-Z0-9_]{2,15})(?=\s|[·•|]|$)/);
    if (!match) continue;
    const handle = match[1];
    if (!isLikelyTwitterHandle(handle)) continue;

    // Avoid mistaking a TikTok handle when platformHint is explicitly tiktok
    if (platformHint === 'tiktok') continue;

    // Require strong Twitter header structure when scanning broad upper tweet_header:
    // either "@handle" is at start of its own line (Detail view), or followed by "· 2h" / timestamp,
    // or preceded by a Display Name on the same line (Timeline feed), or platformHint === 'twitter'.
    const isLineStartHandle = /^@[a-zA-Z0-9_]{2,15}(\s*[·•|]\s*.*)?$/.test(line);
    const hasDisplayPrefix = /^[A-Za-z0-9][^\n@]{1,36}\s+@[a-zA-Z0-9_]{2,15}/.test(line);
    const hasTimeCue = /[·•]\s*\d+\s*(s|m|h|j|d|w|hr|jam|mnt)\b/i.test(line);
    if (platformHint === 'twitter' || isLineStartHandle || hasDisplayPrefix || hasTimeCue) {
      return {
        platform: 'twitter',
        accountName: handle,
        confidence: platformHint === 'twitter' || hasTimeCue || isLineStartHandle ? 0.9 : 0.84,
      };
    }
  }

  return null;
}

function hasTinderContextCue(text: string): boolean {
  return /\b(tinder|recently active|aktif baru-baru ini|active today|km away|kilometer|miles? away|lives in|tinggal di|about me|tentang saya|passions|verified|terverifikasi)\b/i.test(
    text,
  );
}

function extractTinderProfileCandidate(
  region: OcrRegionInput,
  platformHint: Platform,
  allowStandaloneNameWithHint: boolean,
): { platform: Platform; accountName: string; confidence: number } | null {
  if (
    platformHint === 'instagram' ||
    platformHint === 'facebook' ||
    platformHint === 'tiktok' ||
    platformHint === 'twitter'
  ) {
    return null;
  }

  const rawLines =
    region.lines && region.lines.length > 0
      ? region.lines.map((l) => l.text)
      : region.text.split(/\r?\n/);

  const fullText = rawLines.join('\n');
  const hasCue = hasTinderContextCue(fullText) || platformHint === 'tinder';

  for (const rawLine of rawLines) {
    const cleaned = rawLine
      .replace(/[✓✔✔︎☑️✅🔥✨|•·]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned || isNoiseLine(cleaned)) continue;

    // Classic Tinder Name + Age pattern: "Nadia 24", "Clarissa Putri 26", "Alya, 23"
    const ageMatch = cleaned.match(
      /^([A-Z][a-zA-Z'’-]{1,20}(?:\s+[A-Z][a-zA-Z'’-]{1,18})?)\s*,?\s+(1[89]|[2-7]\d)(?:\s|$)/,
    );
    if (ageMatch) {
      const candidateName = ageMatch[1].trim();
      const firstWordLower = candidateName.split(/\s+/)[0].toLowerCase();
      if (
        !UI_NOISE_EXACT.has(firstWordLower) &&
        !CALENDAR_NON_NAMES.has(firstWordLower) &&
        !COMMON_CAPTION_NON_HANDLES.has(firstWordLower)
      ) {
        return {
          platform: 'tinder',
          accountName: candidateName,
          confidence: hasCue ? 0.9 : 0.84,
        };
      }
    }
  }

  // Fallback when Android filename / UI already confirmed Tinder, even if age was cut off
  if (allowStandaloneNameWithHint && platformHint === 'tinder') {
    for (const rawLine of rawLines) {
      const cleaned = rawLine
        .replace(/[✓✔✔︎☑️✅🔥✨|•·]+/g, ' ')
        .replace(/[^a-zA-Z\s'’-]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (!cleaned || isNoiseLine(cleaned)) continue;
      const words = cleaned.split(/\s+/).filter(Boolean);
      const firstLower = (words[0] ?? '').toLowerCase();
      if (
        words.length >= 1 &&
        words.length <= 2 &&
        cleaned.length >= 2 &&
        cleaned.length <= 26 &&
        /^[A-Z]/.test(cleaned) &&
        !UI_NOISE_EXACT.has(firstLower) &&
        !CALENDAR_NON_NAMES.has(firstLower)
      ) {
        return {
          platform: 'tinder',
          accountName: cleaned,
          confidence: 0.78,
        };
      }
    }
  }

  return null;
}

function extractHeaderCandidate(
  region: OcrRegionInput,
  platformHint: Platform,
): { platform: Platform; accountName: string; confidence: number } | null {
  // Check Twitter/X header first if an explicit @handle appears in the header strip
  const twitterHit = extractTwitterHeaderCandidate(region, platformHint);
  if (twitterHit) return twitterHit;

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

  if (hasLowercaseHandleShape && platformHint !== 'facebook' && platformHint !== 'tinder') {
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

  if (
    looksLikeDisplayName &&
    platformHint !== 'tinder' &&
    platformHint !== 'twitter' &&
    (platformHint === 'facebook' || (fbWords.length >= 2 && /[A-Z]/.test(fbCandidate[0])))
  ) {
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
  // Check Tinder Expanded Profile bio card directly under the photo ("Clarissa 26 · 4 km away")
  const tinderExpanded = extractTinderProfileCandidate(region, platformHint, false);
  if (tinderExpanded && (platformHint === 'tinder' || hasTinderContextCue(region.text))) {
    return tinderExpanded;
  }

  if (platformHint === 'facebook' || platformHint === 'tinder' || platformHint === 'twitter') {
    return null;
  }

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

function extractCardOverlayBottomCandidate(
  region: OcrRegionInput,
  platformHint: Platform,
): { platform: Platform; accountName: string; confidence: number } | null {
  // 1. Tinder Swipe Deck Name + Age overlay ("Nadia 24", "Recently Active", "3 km away")
  const tinderHit = extractTinderProfileCandidate(region, platformHint, true);
  if (tinderHit) return tinderHit;

  // 2. TikTok bottom-left @creator_handle overlay
  if (platformHint !== 'tinder' && platformHint !== 'facebook') {
    const rawLines =
      region.lines && region.lines.length > 0
        ? region.lines.map((l) => l.text)
        : region.text.split(/\r?\n/);
    for (const rawLine of rawLines) {
      const line = rawLine.trim();
      const match = line.match(/^@([a-zA-Z0-9._]{3,30})\b/);
      if (match) {
        const handle = match[1].toLowerCase();
        if (isLikelyInstagramHandle(handle) && !COMMON_CAPTION_NON_HANDLES.has(handle)) {
          return {
            platform: 'tiktok',
            accountName: handle,
            confidence: 0.84,
          };
        }
      }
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
 * Parses recognized OCR text from post-anchored ROIs (`post_header`, `tweet_header`, `post_caption`,
 * `card_overlay_bottom`, `story_header`) while strictly rejecting Stories circles trays,
 * zoomed-occluded screenshots, and unrelated UI text.
 */
export function parseLocalUsernameFromOcr(
  regions: OcrRegionInput[],
  options: { platformHint?: Platform } = {},
): LocalUsernameParseResult {
  const platformHint: Platform = options.platformHint ?? 'unknown';
  let rejectedStoriesTray = false;

  const headerRegion = regions.find((r) => r.zone === 'post_header');
  const tweetHeaderRegion = regions.find((r) => r.zone === 'tweet_header');
  const captionRegion = regions.find((r) => r.zone === 'post_caption');
  const cardOverlayRegion = regions.find((r) => r.zone === 'card_overlay_bottom');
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

  let tweetHeaderCandidate: { platform: Platform; accountName: string; confidence: number } | null = null;
  if (tweetHeaderRegion) {
    const tweetLines =
      tweetHeaderRegion.lines && tweetHeaderRegion.lines.length > 0
        ? tweetHeaderRegion.lines
        : tweetHeaderRegion.text.split(/\r?\n/).map((text) => ({ text }));

    if (tweetHeaderRegion.storiesTrayDetected || hasStoriesTrayTextCue(tweetHeaderRegion.text, tweetLines)) {
      rejectedStoriesTray = true;
    } else {
      tweetHeaderCandidate = extractTwitterHeaderCandidate(tweetHeaderRegion, platformHint);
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

  // If upper tweet_header found an explicit Twitter/X @handle, prefer it over ambiguous display-name guesses
  if (tweetHeaderCandidate && (!headerCandidate || headerCandidate.confidence < tweetHeaderCandidate.confidence)) {
    const formatted = formatPhotoDescription(
      tweetHeaderCandidate.platform,
      tweetHeaderCandidate.accountName,
    );
    if (formatted.ok) {
      return {
        found: true,
        platform: tweetHeaderCandidate.platform,
        accountName: formatted.cleanAccount,
        formattedDescription: formatted.text,
        source: 'tweet_header',
        rejectedStoriesTray,
        confidence: tweetHeaderCandidate.confidence,
        reasoning: `Username "${formatted.text}" terdeteksi lokal dari header postingan X/Twitter di atas foto.`,
      };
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

  // Secondary: caption author line directly under the photo (Instagram Feed / Tinder Expanded Profile)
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
          ? `Baris Stories di atas diabaikan; identitas "${formatted.text}" diambil dari area tepat di bawah foto.`
          : captionCandidate.platform === 'tinder'
            ? `Profil "${formatted.text}" terdeteksi lokal dari kartu bio Tinder tepat di bawah foto.`
            : `Username "${formatted.text}" terdeteksi lokal dari awal caption tepat di bawah foto.`,
      };
    }
  }

  // Tertiary: Bottom-left overlay inside tall photo card (Tinder Swipe Deck / TikTok bottom-left @handle)
  if (cardOverlayRegion) {
    const cardCandidate = extractCardOverlayBottomCandidate(cardOverlayRegion, platformHint);
    if (cardCandidate) {
      const formatted = formatPhotoDescription(cardCandidate.platform, cardCandidate.accountName);
      if (formatted.ok) {
        return {
          found: true,
          platform: cardCandidate.platform,
          accountName: formatted.cleanAccount,
          formattedDescription: formatted.text,
          source: 'card_overlay_bottom',
          rejectedStoriesTray,
          confidence: cardCandidate.confidence,
          reasoning:
            cardCandidate.platform === 'tinder'
              ? `Nama profil "${formatted.text}" terdeteksi lokal dari overlay kartu Tinder di bagian bawah foto.`
              : `Username "${formatted.text}" terdeteksi lokal dari overlay kiri bawah video.`,
        };
      }
    }
  }

  // Quaternary: Instagram Story / TikTok top-left overlay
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
      : 'OCR lokal tidak menemukan username atau nama profil yang menempel langsung pada foto utama.',
  };
}
