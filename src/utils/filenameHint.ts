import type { Platform } from '../types';

export interface FileNamePlatformHint {
  fileName: string;
  platformHint: Platform;
  appLabel: string;
  isScreenshot: boolean;
  isCameraPhoto: boolean;
  confidence: number;
  source: 'info_panel_aria' | 'info_panel_text' | 'filename_direct';
}

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|heic|heif|avif|gif)$/i;

const SCREENSHOT_PREFIX_RE =
  /^(?:screenshot|screen[_ -]?shot|ss[_ -]|tangkapan[_ -]?layar|captura|bildschirmfoto|schermafbeelding|capture[_ -]?d[_ -]?ecran)/i;

const CAMERA_FILENAME_RE =
  /^(?:(?:IMG|PXL|MVIMG|VID)[_ -]?\d{4,}(?:[_ -](?:\d+|HDR|MP|PORTRAIT|NIGHT|BURST|COVER|EDIT))*|(?:DSC|DCIM)[_ -]?\d{3,}(?:[_ -]\d+)*|20\d{6}[_ -]\d{6}(?:[_ -]\d+)*)$/i;

interface PackageRule {
  pattern: RegExp;
  platform: Platform;
  appLabel: string;
}

const PACKAGE_RULES: PackageRule[] = [
  // Threads must be checked before generic Instagram
  { pattern: /com\.instagram\.barcelona/i, platform: 'unknown', appLabel: 'Threads' },
  { pattern: /com\.instagram\.(?:android|lite)/i, platform: 'instagram', appLabel: 'Instagram' },
  {
    pattern: /com\.(?:zhiliaoapp\.musically(?:\.go)?|ss\.android\.ugc\.(?:trill|aweme)|tiktok(?:\.[a-z0-9_]+)?)/i,
    platform: 'tiktok',
    appLabel: 'TikTok',
  },
  { pattern: /com\.twitter\.android(?:\.lite)?/i, platform: 'twitter', appLabel: 'X / Twitter' },
  { pattern: /com\.tinder(?:\.tinderlite)?/i, platform: 'tinder', appLabel: 'Tinder' },
  { pattern: /com\.facebook\.(?:orca|mlite)/i, platform: 'unknown', appLabel: 'Messenger' },
  { pattern: /com\.facebook\.(?:katana|lite|wakizashi)/i, platform: 'facebook', appLabel: 'Facebook' },
  { pattern: /com\.whatsapp(?:\.w4b)?/i, platform: 'unknown', appLabel: 'WhatsApp' },
  { pattern: /org\.telegram\.messenger/i, platform: 'unknown', appLabel: 'Telegram' },
  { pattern: /com\.bumble\.app/i, platform: 'unknown', appLabel: 'Bumble' },
  { pattern: /com\.snapchat\.android/i, platform: 'unknown', appLabel: 'Snapchat' },
  { pattern: /com\.google\.android\.youtube/i, platform: 'unknown', appLabel: 'YouTube' },
  { pattern: /com\.pinterest/i, platform: 'unknown', appLabel: 'Pinterest' },
  { pattern: /com\.reddit\.frontpage/i, platform: 'unknown', appLabel: 'Reddit' },
  { pattern: /com\.android\.chrome/i, platform: 'unknown', appLabel: 'Chrome' },
  { pattern: /com\.brave\.browser/i, platform: 'unknown', appLabel: 'Brave' },
  { pattern: /com\.sec\.android\.app\.sbrowser/i, platform: 'unknown', appLabel: 'Samsung Internet' },
  { pattern: /org\.mozilla\.firefox/i, platform: 'unknown', appLabel: 'Firefox' },
  { pattern: /com\.sec\.android\.gallery3d/i, platform: 'unknown', appLabel: 'Gallery' },
  { pattern: /com\.google\.android\.apps\.photos/i, platform: 'unknown', appLabel: 'Google Photos' },
];

const OTHER_APP_TOKENS: Array<{ tokens: Set<string>; appLabel: string }> = [
  { tokens: new Set(['threads']), appLabel: 'Threads' },
  { tokens: new Set(['whatsapp', 'wa']), appLabel: 'WhatsApp' },
  { tokens: new Set(['telegram']), appLabel: 'Telegram' },
  { tokens: new Set(['messenger']), appLabel: 'Messenger' },
  { tokens: new Set(['bumble']), appLabel: 'Bumble' },
  { tokens: new Set(['snapchat']), appLabel: 'Snapchat' },
  { tokens: new Set(['youtube']), appLabel: 'YouTube' },
  { tokens: new Set(['pinterest']), appLabel: 'Pinterest' },
  { tokens: new Set(['reddit']), appLabel: 'Reddit' },
  { tokens: new Set(['chrome']), appLabel: 'Chrome' },
  { tokens: new Set(['brave']), appLabel: 'Brave' },
  { tokens: new Set(['firefox']), appLabel: 'Firefox' },
  { tokens: new Set(['gallery', 'galeri']), appLabel: 'Gallery' },
];

function cleanCandidateFileName(raw: string): string {
  return String(raw || '')
    .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, '')
    .replace(/\s*\r?\n\s*/g, '')
    .trim()
    .replace(/^["'`]+|["'`]+$/g, '');
}

/**
 * Parses a single photo filename (e.g. `Screenshot_20261126_140058_Instagram.jpg`,
 * `Screenshot_2026-11-26-14-00-58_com.twitter.android.png`, `Screenshot_20261126_140058_X.jpg`,
 * `IMG_20261126_140058.jpg`) into a structured app/platform clue without false-matching
 * substrings like "Firefox" or "1080x1920" as X/Twitter.
 */
export function parsePlatformHintFromFileName(
  rawFileName: string,
  source: FileNamePlatformHint['source'] = 'filename_direct',
): FileNamePlatformHint | null {
  const fileName = cleanCandidateFileName(rawFileName);
  if (!fileName || !IMAGE_EXT_RE.test(fileName)) return null;

  const stem = fileName.replace(IMAGE_EXT_RE, '');
  if (!stem) return null;

  const isScreenshot = SCREENSHOT_PREFIX_RE.test(stem);
  const isCameraPhoto = !isScreenshot && CAMERA_FILENAME_RE.test(stem);

  // 1. Check explicit Android package names first (highest precision)
  for (const rule of PACKAGE_RULES) {
    if (rule.pattern.test(stem)) {
      return {
        fileName,
        platformHint: rule.platform,
        appLabel: rule.appLabel,
        isScreenshot,
        isCameraPhoto: false,
        confidence: rule.platform !== 'unknown' ? (isScreenshot ? 0.98 : 0.88) : 0.9,
        source,
      };
    }
  }

  // 2. Tokenize stem safely by separators (keeps "Firefox", "1080x1920", "Pixel" intact as single tokens)
  const rawTokens = stem
    .split(/[_\-\s()[\]]+/)
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  const tokenSet = new Set(rawTokens);

  // Exclude Threads before checking Instagram
  if (tokenSet.has('threads')) {
    return {
      fileName,
      platformHint: 'unknown',
      appLabel: 'Threads',
      isScreenshot,
      isCameraPhoto: false,
      confidence: 0.92,
      source,
    };
  }

  // Instagram
  if (
    tokenSet.has('instagram') ||
    tokenSet.has('instagr') ||
    tokenSet.has('insta') ||
    (isScreenshot && tokenSet.has('ig'))
  ) {
    return {
      fileName,
      platformHint: 'instagram',
      appLabel: 'Instagram',
      isScreenshot,
      isCameraPhoto: false,
      confidence: isScreenshot ? 0.96 : 0.82,
      source,
    };
  }

  // TikTok
  if (
    tokenSet.has('tiktok') ||
    tokenSet.has('tiktoklite') ||
    tokenSet.has('musically') ||
    (tokenSet.has('tik') && tokenSet.has('tok'))
  ) {
    return {
      fileName,
      platformHint: 'tiktok',
      appLabel: 'TikTok',
      isScreenshot,
      isCameraPhoto: false,
      confidence: isScreenshot ? 0.96 : 0.82,
      source,
    };
  }

  // Tinder
  if (tokenSet.has('tinder') || tokenSet.has('tinderlite')) {
    return {
      fileName,
      platformHint: 'tinder',
      appLabel: 'Tinder',
      isScreenshot,
      isCameraPhoto: false,
      confidence: isScreenshot ? 0.96 : 0.82,
      source,
    };
  }

  // Facebook (avoid misclassifying Messenger or FB_IMG downloaded photos as screenshot)
  if (tokenSet.has('facebook') || tokenSet.has('fblite') || (isScreenshot && tokenSet.has('fb'))) {
    return {
      fileName,
      platformHint: 'facebook',
      appLabel: 'Facebook',
      isScreenshot,
      isCameraPhoto: false,
      confidence: isScreenshot ? 0.96 : 0.8,
      source,
    };
  }

  // Twitter / X
  // Standalone token "x" ONLY counts when it is a screenshot AND "x" is the app-name token
  // (last non-numeric token, e.g. Screenshot_20261126_140058_X.jpg or Screenshot_20261126_140058_X_1.jpg)
  const nonNumericTokens = rawTokens.filter((t) => !/^\d+$/.test(t));
  const lastNonNumericToken = nonNumericTokens[nonNumericTokens.length - 1] ?? '';
  if (
    tokenSet.has('twitter') ||
    tokenSet.has('tweetdeck') ||
    (isScreenshot && lastNonNumericToken === 'x' && nonNumericTokens.length >= 2)
  ) {
    return {
      fileName,
      platformHint: 'twitter',
      appLabel: 'X / Twitter',
      isScreenshot,
      isCameraPhoto: false,
      confidence: isScreenshot ? 0.95 : 0.82,
      source,
    };
  }

  // Other known non-target apps (WhatsApp, Chrome, Gallery, Firefox, etc.)
  for (const other of OTHER_APP_TOKENS) {
    for (const tok of other.tokens) {
      if (tokenSet.has(tok) && (tok.length >= 3 || isScreenshot)) {
        return {
          fileName,
          platformHint: 'unknown',
          appLabel: other.appLabel,
          isScreenshot,
          isCameraPhoto: false,
          confidence: 0.85,
          source,
        };
      }
    }
  }

  // Generic screenshot without app name in filename (e.g. Pixel `Screenshot_20261126-140058.png`)
  if (isScreenshot) {
    return {
      fileName,
      platformHint: 'unknown',
      appLabel: 'Screenshot',
      isScreenshot: true,
      isCameraPhoto: false,
      confidence: 0.65,
      source,
    };
  }

  // Standard camera photo filename (e.g. `IMG_20261126_140058.jpg`, `PXL_...`, `20261126_140058.jpg`)
  if (isCameraPhoto) {
    return {
      fileName,
      platformHint: 'unknown',
      appLabel: 'Kamera',
      isScreenshot: false,
      isCameraPhoto: true,
      confidence: 0.8,
      source,
    };
  }

  return {
    fileName,
    platformHint: 'unknown',
    appLabel: '',
    isScreenshot: false,
    isCameraPhoto: false,
    confidence: 0.3,
    source,
  };
}

/**
 * Extracts and parses a photo filename from Google Photos Info panel text or aria-labels,
 * automatically stitching mid-word line wraps (such as
 * `"Screenshot_20261126_140058_Instag\nram.jpg"` in the narrow Info sidebar).
 */
export function extractFileNameHintFromInfoText(
  rawText: string,
  source: FileNamePlatformHint['source'] = 'info_panel_text',
): FileNamePlatformHint | null {
  if (!rawText || typeof rawText !== 'string') return null;

  const cleaned = rawText.replace(/[\u200B-\u200D\uFEFF\u00AD]/g, '');

  // 1. Direct aria-label prefix match: "Nama file: Screenshot_...jpg" / "Filename: ..."
  const ariaPrefixMatch = cleaned.match(
    /(?:nama\s*file|filename|file\s*name)\s*[:：]\s*([^\r\n]+?\.(?:png|jpe?g|webp|heic|heif|avif|gif))/i,
  );
  if (ariaPrefixMatch?.[1]) {
    const parsed = parsePlatformHintFromFileName(ariaPrefixMatch[1].trim(), 'info_panel_aria');
    if (parsed) return parsed;
  }

  // 2. Stitch wrapped filename lines inside the narrow Info sidebar
  // Example:
  //   "Screenshot_20261126_140058_Instag"
  //   "ram.jpg"
  //   "1,6 MP 1080 × 1438"
  const rawLines = cleaned
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const candidates: string[] = [];

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    if (IMAGE_EXT_RE.test(line)) {
      // Single-line filename (may have trailing metadata separated by spaces only if none inside filename)
      const directMatch = line.match(
        /([A-Za-z0-9][A-Za-z0-9_.\-() ]{1,120}\.(?:png|jpe?g|webp|heic|heif|avif|gif))$/i,
      );
      if (directMatch?.[1]) {
        candidates.push(directMatch[1].trim());
      }
      continue;
    }

    // Check if this line is the start of a wrapped filename (no spaces, contains _ or - or . or starts like Screenshot/IMG)
    const looksLikeWrappedStem =
      /^[A-Za-z0-9][A-Za-z0-9_.\-()]{5,90}$/.test(line) &&
      (/[_\-.]/.test(line) || SCREENSHOT_PREFIX_RE.test(line));

    if (looksLikeWrappedStem) {
      let stitched = line;
      for (let j = i + 1; j < Math.min(rawLines.length, i + 4); j++) {
        const nextLine = rawLines[j];
        if (!/^[A-Za-z0-9_.\-()]{1,60}$/.test(nextLine)) break;
        stitched += nextLine;
        if (IMAGE_EXT_RE.test(stitched)) {
          candidates.push(stitched);
          i = j;
          break;
        }
      }
    }
  }

  // Also scan raw text with a single-line regex as fallback
  const inlineMatches = cleaned.match(
    /\b(?:Screenshot|Screen[_ -]?Shot|Tangkapan|IMG|PXL|MVIMG|DSC)[A-Za-z0-9_.\-()]*\.(?:png|jpe?g|webp|heic|heif|avif|gif)\b/gi,
  );
  if (inlineMatches) {
    for (const m of inlineMatches) {
      candidates.push(m);
    }
  }

  // Score candidates: prefer recognized social platform > screenshot > camera > generic image filename
  let best: FileNamePlatformHint | null = null;
  let bestScore = -1;

  for (const cand of candidates) {
    const parsed = parsePlatformHintFromFileName(cand, source);
    if (!parsed) continue;
    const score =
      (parsed.platformHint !== 'unknown' ? 100 : 0) +
      (parsed.isScreenshot ? 40 : 0) +
      (parsed.appLabel ? 15 : 0) +
      parsed.confidence * 10;
    if (score > bestScore) {
      bestScore = score;
      best = parsed;
    }
  }

  return best;
}

/**
 * Formats a concise Indonesian prompt hint block for Gemini Vision from the parsed Info panel filename.
 */
export function buildVisionPromptFileNameHint(
  hint: Pick<FileNamePlatformHint, 'fileName' | 'platformHint' | 'appLabel' | 'isScreenshot' | 'isCameraPhoto'> | null | undefined,
): string {
  if (!hint || !hint.fileName) return '';

  const safeName = String(hint.fileName).replace(/[\r\n]+/g, '').slice(0, 120);
  if (!safeName) return '';

  if (hint.platformHint !== 'unknown') {
    const platformUpper =
      hint.platformHint === 'twitter'
        ? 'X / TWITTER (platform="twitter")'
        : `${hint.platformHint.toUpperCase()} (platform="${hint.platformHint}")`;
    return (
      `PETUNJUK KUAT DARI NAMA FILE PANEL INFO GOOGLE PHOTOS: "${safeName}" → ` +
      `Teridentifikasi berasal dari aplikasi ${platformUpper}` +
      `${hint.isScreenshot ? ' (screenshot aplikasi)' : ''}. ` +
      `Gunakan petunjuk platform ini untuk menerapkan aturan crop khusus ${hint.appLabel || hint.platformHint} dan menentukan field "platform" secara akurat, ` +
      `NAMUN TETAP patuhi aturan ketat username (jika foto di-zoom/tertutup header atau tidak ada username milik foto utama, tetap kosongkan accountName="").\n`
    );
  }

  if (hint.isScreenshot && hint.appLabel && hint.appLabel !== 'Screenshot') {
    return (
      `PETUNJUK NAMA FILE PANEL INFO GOOGLE PHOTOS: "${safeName}" (screenshot dari ${hint.appLabel}). ` +
      'Periksa visual gambar secara langsung: jika tidak menampilkan UI Instagram/Facebook/TikTok/X/Tinder, perlakukan sebagai screenshot umum/foto biasa.\n'
    );
  }

  if (hint.isCameraPhoto) {
    return (
      `PETUNJUK NAMA FILE PANEL INFO GOOGLE PHOTOS: "${safeName}" (pola nama file foto kamera biasa, bukan screenshot aplikasi). ` +
      'Kecuali benar-benar terlihat jelas bingkai UI media sosial di dalam gambar, perlakukan sebagai foto biasa (plain_photo) tanpa memotong bagian foto.\n'
    );
  }

  return '';
}
