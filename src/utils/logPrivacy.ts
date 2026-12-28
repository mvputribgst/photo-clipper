/**
 * Dual-layer privacy redaction & blueprint-synchronized log normalization.
 * Masks PII (emails, Google Account labels, real social handles, Google Photos IDs,
 * raw timestamps in filenames) while preserving 100% of diagnostic signals
 * (platform, sourceApp, geometry, crop stageTrace, strip stats, stageBlame, errors).
 */

export type ServerLogCategory = 'compact_success' | 'error_bundle' | 'feedback_bundle';
export type ServerLogLevel = 'INFO' | 'STEP' | 'SUCCESS' | 'WARN' | 'ERROR';

export interface NormalizedServerLog {
  schemaVersion: 1;
  clientLogId: string;
  privacyScrubbed: true;
  category: ServerLogCategory;
  level: ServerLogLevel;
  stage: string;
  message: string;
  platform: string;
  sourceApp: string;
  engine: string;
  mode: string;
  extensionVersion: string;
  installHash: string;
  errorCode: string;
  durationMs: number;
  summaryMetrics: Record<string, unknown>;
  details: Record<string, unknown>;
  blurredPreviewDataUrl: string;
  clientTimestamp: string;
}

export interface StoredServerLog extends NormalizedServerLog {
  id: string;
  createdAt: string;
}

const VALID_ID_REGEX = /^[a-zA-Z0-9_-]{4,128}$/;
const VALID_INSTALL_HASH_REGEX = /^[a-zA-Z0-9_-]{4,64}$/;
const VALID_STAGE_REGEX = /^[A-Z0-9_]{1,32}$/;
const VALID_JPEG_DATA_URL_REGEX = /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/;
const ALREADY_ANON_HANDLE_REGEX = /^@?user_[0-9a-f]{4,8}(?:\s*\(\d+ch\))?$/i;

const VALID_CATEGORIES = new Set<ServerLogCategory>([
  'compact_success',
  'error_bundle',
  'feedback_bundle',
]);
const VALID_LEVELS = new Set<ServerLogLevel>(['INFO', 'STEP', 'SUCCESS', 'WARN', 'ERROR']);

const KNOWN_APP_TOKENS = new Set([
  'screenshot',
  'screenshots',
  'img',
  'pxl',
  'photo',
  'pic',
  'capture',
  'screen',
  'instagram',
  'ig',
  'facebook',
  'fb',
  'katana',
  'lite',
  'tiktok',
  'musically',
  'trill',
  'twitter',
  'x',
  'tinder',
  'threads',
  'barcelona',
  'pinterest',
  'whatsapp',
  'telegram',
  'chrome',
  'brave',
  'android',
  'ios',
  'com',
  'app',
  'lite',
  'feed',
  'story',
  'reels',
  'post',
  'dark',
  'light',
  'crop',
  'cropped',
  'edited',
  'original',
]);

/**
 * Deterministic 32-bit FNV-1a hex hash (no external deps; identical in browser, extension, & Node).
 */
export function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0').slice(0, 6);
}

/**
 * Converts a real social handle or account name into an anonymous deterministic token
 * that preserves length & equality across logs without revealing identity.
 * Example: "@budi.santoso" -> "@user_7f3a12 (12ch)"
 */
export function hashAnonymousHandle(raw: string): string {
  const cleaned = String(raw || '').trim();
  if (!cleaned) return '';
  if (ALREADY_ANON_HANDLE_REGEX.test(cleaned)) {
    return cleaned.startsWith('@') ? cleaned : `@${cleaned}`;
  }
  const withoutAt = cleaned.replace(/^@+/, '');
  if (!withoutAt) return '';
  const h = fnv1aHex(withoutAt.toLowerCase());
  return `@user_${h} (${withoutAt.length}ch)`;
}

/**
 * Masks raw dates, timestamps, random IDs, and personal tokens inside a screenshot filename
 * while keeping app/platform clues intact (e.g., "Screenshot_20251220_140123_Instagram.jpg"
 * -> "Screenshot_[TS]_Instagram.jpg").
 */
export function sanitizeScreenshotFileName(fileName: string): string {
  const raw = String(fileName || '').trim();
  if (!raw) return '';

  // Strip any directory paths
  const base = raw.split(/[\\/]/).pop() || raw;
  const dotIdx = base.lastIndexOf('.');
  const ext =
    dotIdx > 0 && dotIdx >= base.length - 6
      ? base.slice(dotIdx).toLowerCase().replace(/[^.a-z0-9]/g, '')
      : '';
  const stem = dotIdx > 0 && ext ? base.slice(0, dotIdx) : base;

  // Mask emails first
  let masked = stem.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[EMAIL]');
  // Mask Google Photos IDs
  masked = masked.replace(/(?<![A-Za-z0-9])AF1Qip[A-Za-z0-9_-]{8,}(?![A-Za-z0-9])/g, '[PHOTO_ID]');
  // Mask ISO/compact date-time sequences (e.g. 2025-12-20-14-01-23-456, 20251220_140123, 1703123456789)
  masked = masked.replace(
    /(?<![A-Za-z0-9])20\d{2}[-_.]?\d{2}[-_.]?\d{2}(?:[-_.T ]?\d{2}[-_.]?\d{2}[-_.]?\d{2}(?:[-_.]?\d{1,4})?)?(?![A-Za-z0-9])/g,
    '[TS]',
  );
  masked = masked.replace(/(?<![A-Za-z0-9])\d{6,}(?![A-Za-z0-9])/g, '[TS]');
  // Mask UUID-like strings
  masked = masked.replace(
    /(?<![A-Za-z0-9])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![A-Za-z0-9])/gi,
    '[ID]',
  );

  // Check remaining non-known segments that may look like personal names or handles
  const parts = masked.split(/([_\-\s]+)/);
  const safeParts = parts.map((part) => {
    if (!part || /^[_\-\s]+$/.test(part)) return part;
    if (/^\[(TS|ID|EMAIL|PHOTO_ID|NAME)\]$/.test(part)) return part;
    if (/^\d{1,5}$/.test(part)) return '[N]';

    // Preserve Android package names like com.instagram.android or com.zhiliaoapp.musically
    if (part.includes('.')) {
      const dotTokens = part.split('.');
      const hasKnown = dotTokens.some((t) => KNOWN_APP_TOKENS.has(t.toLowerCase()));
      if (hasKnown) return part;
      return '[TOKEN]';
    }

    if (KNOWN_APP_TOKENS.has(part.toLowerCase())) {
      return part;
    }

    // Preserve short diagnostic tags like v1, hdr, etc., mask longer unknown words that could be names
    if (part.length <= 3 && /^[a-zA-Z0-9]+$/.test(part)) return part;
    return '[NAME]';
  });

  const joined = safeParts
    .join('')
    .replace(/\[TS\](?:[_\-\s]+\[TS\])+/g, '[TS]')
    .replace(/_+$/g, '')
    .slice(0, 110);

  return `${joined || 'file'}${ext}`;
}

/**
 * Privacy scrubber for free-form log strings. Idempotent.
 */
export function scrubLogText(input: string): string {
  if (typeof input !== 'string' || !input) return '';
  let out = input;

  // 1. Google Account labels (non-greedy: stops after "(email)" or before URLs, strictly idempotent)
  out = out.replace(
    /(Akun Google|Google Account)[ \t]*:[ \t]*(?:\[AKUN_DISENSOR\]|[^,\n|;()]{1,80}\([^)\n]{1,80}\)|(?:(?!https?:\/\/)[^,\n|;]){1,80})/gi,
    '$1: [AKUN_DISENSOR]',
  );

  // 2. Email addresses
  out = out.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[EMAIL_DISENSOR]');

  // 3. Google Photos URLs & photo/album IDs
  out = out.replace(
    /https?:\/\/photos\.google\.com\/[^\s"'<>)]+/gi,
    'https://photos.google.com/photo/[PHOTO_ID]',
  );
  out = out.replace(/(?<![A-Za-z0-9])AF1Qip[A-Za-z0-9_-]{8,}(?![A-Za-z0-9])/g, '[PHOTO_ID]');

  // 4. Other http/https URLs (preserve photos.google.com redacted marker and PhotoClipper API path info)
  out = out.replace(/https?:\/\/[^\s"'<>)]+/gi, (match) => {
    if (/^https?:\/\/photos\.google\.com\/photo\/\[PHOTO_ID\]/i.test(match)) return match;
    if (/\/api\/(analyze-screenshot|health|logs)/i.test(match)) {
      const apiPart = match.match(/\/api\/[a-z0-9/_-]+/i)?.[0] || '/api/[ENDPOINT]';
      return `[API_HOST]${apiPart}`;
    }
    return '[URL_DISENSOR]';
  });

  // 5. Formatted PhotoClipper descriptions ("Instagram: John Doe", "Facebook: Nama Akun")
  out = out.replace(
    /\b(Instagram|Facebook|TikTok|Threads|Tinder)\s*:\s*([^\n|;,()[\]{}]{2,48})/gi,
    (_m, plat: string, acct: string) => {
      const trimmed = acct.trim();
      if (/^@?user_[0-9a-f]{4,8}/i.test(trimmed) || trimmed.startsWith('[')) {
        return `${plat}: ${trimmed}`;
      }
      return `${plat}: ${hashAnonymousHandle(trimmed)}`;
    },
  );

  // 6. Social @handles (skip already-hashed @user_xxxxxx)
  out = out.replace(/(?<![A-Za-z0-9._%+-])@([A-Za-z0-9._]{2,32})/g, (full, handle: string) => {
    if (/^user_[0-9a-f]{4,8}$/i.test(handle)) return full;
    return hashAnonymousHandle(handle);
  });

  // 7. Inline screenshot filenames
  out = out.replace(
    /\b(?:Screenshot|IMG|PXL)[-_][^\s"'<>|;,]{6,90}\.(?:jpe?g|png|webp)\b/gi,
    (match) => sanitizeScreenshotFileName(match),
  );

  return out;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

export function isValidBlurredPreviewDataUrl(val: unknown): val is string {
  return (
    typeof val === 'string' &&
    val.length > 0 &&
    val.length <= 90000 &&
    VALID_JPEG_DATA_URL_REGEX.test(val)
  );
}

/**
 * Recursively scrubs objects/arrays while preserving numeric crop metrics & diagnostic telemetry.
 */
export function scrubLogObject(value: unknown, keyName = '', depth = 0): unknown {
  if (depth > 6) return '[TRUNCATED]';
  if (value === null || value === undefined) return null;

  const lowerKey = keyName.toLowerCase();

  if (typeof value === 'string') {
    if (lowerKey === 'blurredpreviewdataurl' || lowerKey === 'comparisonthumbdataurl') {
      return isValidBlurredPreviewDataUrl(value) ? value : '';
    }
    if (lowerKey === 'filename' || lowerKey === 'file_name') {
      return sanitizeScreenshotFileName(value).slice(0, 128);
    }
    if (
      lowerKey === 'accountname' ||
      lowerKey === 'username' ||
      lowerKey === 'cleanaccount' ||
      lowerKey === 'handle'
    ) {
      return value.trim() ? hashAnonymousHandle(value) : '';
    }
    if (lowerKey === 'url' || lowerKey === 'pageurl' || lowerKey === 'href') {
      return scrubLogText(value).slice(0, 180);
    }
    return scrubLogText(value).slice(0, 2000);
  }

  if (typeof value === 'number') {
    return Number.isFinite(value) ? Number(value.toFixed(4)) : 0;
  }

  if (typeof value === 'boolean') {
    return value;
  }

  if (Array.isArray(value)) {
    return value.slice(0, 60).map((item) => scrubLogObject(item, keyName, depth + 1));
  }

  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    const keys = Object.keys(value).slice(0, 40);
    for (const k of keys) {
      // Never persist raw unblurred thumbnails or auth tokens
      if (
        k.toLowerCase().includes('token') ||
        k.toLowerCase().includes('secret') ||
        k.toLowerCase().includes('cookie') ||
        k.toLowerCase().includes('authorization') ||
        k === 'imageBase64' ||
        k === 'rawImageDataUrl'
      ) {
        continue;
      }
      const v = value[k];
      if (v === undefined) continue;
      out[k] = scrubLogObject(v, k, depth + 1);
    }
    return out;
  }

  return scrubLogText(String(value)).slice(0, 500);
}

function sanitizeId(raw: unknown, prefix: string): string {
  const s = typeof raw === 'string' ? raw.trim().replace(/[^a-zA-Z0-9_-]/g, '_') : '';
  if (VALID_ID_REGEX.test(s)) return s;
  const fallback = `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  return fallback.slice(0, 128);
}

function sanitizeInstallHash(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.trim().replace(/[^a-zA-Z0-9_-]/g, '') : '';
  if (VALID_INSTALL_HASH_REGEX.test(s)) return s;
  return 'inst_anon';
}

function sanitizeStage(raw: unknown): string {
  const s =
    typeof raw === 'string'
      ? raw
          .trim()
          .toUpperCase()
          .replace(/[^A-Z0-9_]/g, '_')
          .slice(0, 32)
      : '';
  return VALID_STAGE_REGEX.test(s) ? s : 'SUMMARY';
}

function extractSummaryMetrics(
  rawSummary: unknown,
  scrubbedDetails: Record<string, unknown>,
): Record<string, unknown> {
  const base = isPlainObject(rawSummary) ? (scrubLogObject(rawSummary, 'summaryMetrics', 1) as Record<string, unknown>) : {};
  const merged: Record<string, unknown> = { ...base };

  // Promote key scalar/box metrics for fast indexing & summary aggregation
  const promoteKeys = [
    'confidence',
    'iou',
    'maxEdgeDeltaPct',
    'theme',
    'imageWidth',
    'imageHeight',
    'alreadyClean',
    'cropBox',
    'extensionBox',
    'userBox',
    'stageBlame',
    'userTags',
    'fileName',
  ];
  for (const k of promoteKeys) {
    if (merged[k] === undefined && scrubbedDetails[k] !== undefined) {
      merged[k] = scrubbedDetails[k];
    }
  }

  // Enforce blueprint max 32 keys on summaryMetrics
  const capped: Record<string, unknown> = {};
  for (const k of Object.keys(merged).slice(0, 32)) {
    capped[k] = merged[k];
  }
  return capped;
}

/**
 * Validates, scrubs, and normalizes an incoming log item into the exact 19-field
 * blueprint shape (before server adds `createdAt: REQUEST_TIME`).
 */
export function normalizeAndScrubIngestEntry(
  raw: unknown,
): { ok: true; entry: NormalizedServerLog } | { ok: false; error: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'Payload log harus berupa objek JSON.' };
  }

  const rawCategory = typeof raw.category === 'string' ? raw.category.trim() : '';
  const rawLevel = typeof raw.level === 'string' ? raw.level.trim().toUpperCase() : 'INFO';
  const stage = sanitizeStage(raw.stage);

  let category: ServerLogCategory;
  if (VALID_CATEGORIES.has(rawCategory as ServerLogCategory)) {
    category = rawCategory as ServerLogCategory;
  } else if (stage === 'FEEDBACK') {
    category = 'feedback_bundle';
  } else if (rawLevel === 'ERROR' || Boolean(raw.errorCode)) {
    category = 'error_bundle';
  } else {
    category = 'compact_success';
  }

  const level: ServerLogLevel = VALID_LEVELS.has(rawLevel as ServerLogLevel)
    ? (rawLevel as ServerLogLevel)
    : category === 'error_bundle'
      ? 'ERROR'
      : category === 'feedback_bundle'
        ? 'WARN'
        : 'SUCCESS';

  const message = scrubLogText(String(raw.message || '')).trim().slice(0, 2000);
  if (!message) {
    return { ok: false, error: 'Field message wajib diisi.' };
  }

  const rawDetailsObj = isPlainObject(raw.details) ? raw.details : {};
  const rawBlurredCandidate =
    typeof raw.blurredPreviewDataUrl === 'string' && raw.blurredPreviewDataUrl
      ? raw.blurredPreviewDataUrl
      : typeof rawDetailsObj.blurredPreviewDataUrl === 'string' && rawDetailsObj.blurredPreviewDataUrl
        ? rawDetailsObj.blurredPreviewDataUrl
        : typeof rawDetailsObj.comparisonThumbDataUrl === 'string' && rawDetailsObj.comparisonThumbDataUrl
          ? rawDetailsObj.comparisonThumbDataUrl
          : '';

  const blurredPreviewDataUrl =
    category === 'feedback_bundle' && isValidBlurredPreviewDataUrl(rawBlurredCandidate)
      ? rawBlurredCandidate
      : '';

  // Remove duplicate preview field inside details to stay compact
  const detailsWithoutPreview: Record<string, unknown> = { ...rawDetailsObj };
  delete detailsWithoutPreview.comparisonThumbDataUrl;
  delete detailsWithoutPreview.blurredPreviewDataUrl;

  const scrubbedDetails = (scrubLogObject(detailsWithoutPreview, 'details', 0) as Record<string, unknown>) || {};

  // For compact_success, strip verbose step arrays if accidentally attached
  if (category === 'compact_success') {
    delete scrubbedDetails.steps;
    delete scrubbedDetails.recentSteps;
    delete scrubbedDetails.changedStripStats;
  }

  const summaryMetrics = extractSummaryMetrics(raw.summaryMetrics, scrubbedDetails);

  const platform = scrubLogText(String(raw.platform || scrubbedDetails.platform || 'unknown'))
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 32) || 'unknown';

  const sourceApp = scrubLogText(String(raw.sourceApp || scrubbedDetails.sourceApp || platform))
    .slice(0, 64) || platform;

  const engine = scrubLogText(String(raw.engine || scrubbedDetails.engine || 'unknown'))
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 32) || 'unknown';

  const mode = scrubLogText(String(raw.mode || scrubbedDetails.mode || 'unknown'))
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 32) || 'unknown';

  const extensionVersion = String(raw.extensionVersion || '1.17.0')
    .replace(/[^0-9a-zA-Z._-]/g, '')
    .slice(0, 32) || '1.17.0';

  const errorCode = String(raw.errorCode || '')
    .replace(/[^A-Z0-9_]/gi, '')
    .slice(0, 64);

  const rawDuration = Number(raw.durationMs ?? 0);
  const durationMs =
    Number.isFinite(rawDuration) && rawDuration >= 0
      ? Math.min(600000, Math.round(rawDuration))
      : 0;

  const rawTs = typeof raw.clientTimestamp === 'string' ? raw.clientTimestamp : typeof raw.timestamp === 'string' ? raw.timestamp : '';
  const parsedTs = rawTs && !Number.isNaN(Date.parse(rawTs)) ? new Date(rawTs).toISOString() : new Date().toISOString();

  const entry: NormalizedServerLog = {
    schemaVersion: 1,
    clientLogId: sanitizeId(raw.clientLogId ?? raw.id, 'log'),
    privacyScrubbed: true,
    category,
    level,
    stage,
    message,
    platform,
    sourceApp,
    engine,
    mode,
    extensionVersion,
    installHash: sanitizeInstallHash(raw.installHash),
    errorCode,
    durationMs,
    summaryMetrics,
    details: scrubbedDetails,
    blurredPreviewDataUrl,
    clientTimestamp: parsedTs.slice(0, 40),
  };

  return { ok: true, entry };
}
