import firebaseConfig from '../../firebase-applet-config.json' with { type: 'json' };
import type { NormalizedServerLog, StoredServerLog } from './logPrivacy.ts';

type FirestoreValue =
  | { nullValue: null }
  | { booleanValue: boolean }
  | { integerValue: string }
  | { doubleValue: number }
  | { stringValue: string }
  | { timestampValue: string }
  | { arrayValue: { values?: FirestoreValue[] } }
  | { mapValue: { fields?: Record<string, FirestoreValue> } };

interface FirestoreDocument {
  name?: string;
  fields?: Record<string, FirestoreValue>;
  createTime?: string;
  updateTime?: string;
}

const VALID_ID_REGEX = /^[a-zA-Z0-9_-]{4,128}$/;

function getFirestoreBaseUrl(): string {
  const projectId = firebaseConfig.projectId;
  const databaseId = firebaseConfig.firestoreDatabaseId || '(default)';
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents`;
}

function getFirestoreApiKey(): string {
  return firebaseConfig.apiKey;
}

export function toFirestoreValue(val: unknown, forceInt = false): FirestoreValue {
  if (val === null || val === undefined) {
    return { nullValue: null };
  }
  if (typeof val === 'boolean') {
    return { booleanValue: val };
  }
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return { integerValue: '0' };
    if (forceInt || Number.isInteger(val)) {
      return { integerValue: String(Math.trunc(val)) };
    }
    return { doubleValue: val };
  }
  if (typeof val === 'string') {
    return { stringValue: val };
  }
  if (Array.isArray(val)) {
    return {
      arrayValue: {
        values: val.map((item) => toFirestoreValue(item)),
      },
    };
  }
  if (typeof val === 'object') {
    const fields: Record<string, FirestoreValue> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v === undefined) continue;
      fields[k] = toFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

export function fromFirestoreValue(val: FirestoreValue | undefined): unknown {
  if (!val || typeof val !== 'object') return null;
  if ('nullValue' in val) return null;
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('stringValue' in val) return val.stringValue;
  if ('timestampValue' in val) return val.timestampValue;
  if ('arrayValue' in val) {
    const arr = val.arrayValue?.values ?? [];
    return arr.map((item) => fromFirestoreValue(item));
  }
  if ('mapValue' in val) {
    const fields = val.mapValue?.fields ?? {};
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = fromFirestoreValue(v);
    }
    return out;
  }
  return null;
}

function docToStoredServerLog(doc: FirestoreDocument): StoredServerLog | null {
  if (!doc || !doc.fields) return null;
  const f = doc.fields;
  const idFromName = doc.name ? doc.name.split('/').pop() || '' : '';
  const clientLogId = String(fromFirestoreValue(f.clientLogId) || idFromName);
  if (!clientLogId) return null;

  return {
    id: idFromName || clientLogId,
    schemaVersion: 1,
    clientLogId,
    privacyScrubbed: true,
    category: (fromFirestoreValue(f.category) as StoredServerLog['category']) || 'compact_success',
    level: (fromFirestoreValue(f.level) as StoredServerLog['level']) || 'INFO',
    stage: String(fromFirestoreValue(f.stage) || 'SUMMARY'),
    message: String(fromFirestoreValue(f.message) || ''),
    platform: String(fromFirestoreValue(f.platform) || 'unknown'),
    sourceApp: String(fromFirestoreValue(f.sourceApp) || 'unknown'),
    engine: String(fromFirestoreValue(f.engine) || 'unknown'),
    mode: String(fromFirestoreValue(f.mode) || 'unknown'),
    extensionVersion: String(fromFirestoreValue(f.extensionVersion) || ''),
    installHash: String(fromFirestoreValue(f.installHash) || 'inst_anon'),
    errorCode: String(fromFirestoreValue(f.errorCode) || ''),
    durationMs: Number(fromFirestoreValue(f.durationMs) ?? 0),
    summaryMetrics:
      (fromFirestoreValue(f.summaryMetrics) as Record<string, unknown>) || {},
    details: (fromFirestoreValue(f.details) as Record<string, unknown>) || {},
    blurredPreviewDataUrl: String(fromFirestoreValue(f.blurredPreviewDataUrl) || ''),
    clientTimestamp: String(fromFirestoreValue(f.clientTimestamp) || ''),
    createdAt: String(
      fromFirestoreValue(f.createdAt) || doc.createTime || fromFirestoreValue(f.clientTimestamp) || '',
    ),
  };
}

/**
 * Writes a normalized, privacy-scrubbed log entry into Firestore `/extension_logs/{clientLogId}`
 * using the Firestore v1 REST `:commit` API with server-authoritative `REQUEST_TIME`.
 * Idempotent on duplicate `clientLogId` (HTTP 409 ALREADY_EXISTS).
 */
export async function writeExtensionLogToFirestore(
  entry: NormalizedServerLog,
): Promise<{ status: 'created' | 'duplicate'; id: string }> {
  const baseUrl = getFirestoreBaseUrl();
  const apiKey = getFirestoreApiKey();
  const docPath = `projects/${firebaseConfig.projectId}/databases/${firebaseConfig.firestoreDatabaseId || '(default)'}/documents/extension_logs/${entry.clientLogId}`;

  const fields: Record<string, FirestoreValue> = {
    schemaVersion: toFirestoreValue(entry.schemaVersion, true),
    clientLogId: toFirestoreValue(entry.clientLogId),
    privacyScrubbed: toFirestoreValue(entry.privacyScrubbed),
    category: toFirestoreValue(entry.category),
    level: toFirestoreValue(entry.level),
    stage: toFirestoreValue(entry.stage),
    message: toFirestoreValue(entry.message),
    platform: toFirestoreValue(entry.platform),
    sourceApp: toFirestoreValue(entry.sourceApp),
    engine: toFirestoreValue(entry.engine),
    mode: toFirestoreValue(entry.mode),
    extensionVersion: toFirestoreValue(entry.extensionVersion),
    installHash: toFirestoreValue(entry.installHash),
    errorCode: toFirestoreValue(entry.errorCode),
    durationMs: toFirestoreValue(entry.durationMs, true),
    summaryMetrics: toFirestoreValue(entry.summaryMetrics),
    details: toFirestoreValue(entry.details),
    blurredPreviewDataUrl: toFirestoreValue(entry.blurredPreviewDataUrl),
    clientTimestamp: toFirestoreValue(entry.clientTimestamp),
  };

  const commitBody = {
    writes: [
      {
        update: {
          name: docPath,
          fields,
        },
        updateTransforms: [
          {
            fieldPath: 'createdAt',
            setToServerValue: 'REQUEST_TIME',
          },
        ],
        currentDocument: {
          exists: false,
        },
      },
    ],
  };

  const res = await fetch(`${baseUrl}:commit?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(commitBody),
  });

  if (res.ok) {
    return { status: 'created', id: entry.clientLogId };
  }

  const errText = await res.text().catch(() => '');
  if (res.status === 409 || /ALREADY_EXISTS|document already exists/i.test(errText)) {
    return { status: 'duplicate', id: entry.clientLogId };
  }

  throw new Error(`Firestore write failed (HTTP ${res.status}): ${errText.slice(0, 300)}`);
}

export interface ListServerLogsOptions {
  limit?: number;
  category?: string;
  level?: string;
  platform?: string;
  search?: string;
  includePreview?: boolean;
}

/**
 * Lists anonymized logs from Firestore via `:runQuery` with mandatory
 * `where('privacyScrubbed', '==', true)` aligned with Firestore security rules.
 */
export async function listExtensionLogsFromFirestore(
  options: ListServerLogsOptions = {},
): Promise<StoredServerLog[]> {
  const baseUrl = getFirestoreBaseUrl();
  const apiKey = getFirestoreApiKey();
  const requestedLimit = Math.max(1, Math.min(200, Number(options.limit) || 100));
  // Fetch slightly more when client-side filtering is applied, bounded to 300 for quota efficiency
  const fetchLimit =
    options.category || options.level || options.platform || options.search
      ? Math.min(300, Math.max(requestedLimit * 2, 150))
      : requestedLimit;

  const queryBody = {
    structuredQuery: {
      from: [{ collectionId: 'extension_logs' }],
      where: {
        fieldFilter: {
          field: { fieldPath: 'privacyScrubbed' },
          op: 'EQUAL',
          value: { booleanValue: true },
        },
      },
      limit: fetchLimit,
    },
  };

  const res = await fetch(`${baseUrl}:runQuery?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(queryBody),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Firestore list failed (HTTP ${res.status}): ${errText.slice(0, 300)}`);
  }

  const rows = (await res.json()) as Array<{ document?: FirestoreDocument }>;
  const logs: StoredServerLog[] = [];
  for (const row of rows) {
    if (!row.document) continue;
    const parsed = docToStoredServerLog(row.document);
    if (parsed) logs.push(parsed);
  }

  // Sort newest-first by createdAt (fallback to clientTimestamp)
  logs.sort((a, b) => {
    const ta = Date.parse(a.createdAt || a.clientTimestamp || '') || 0;
    const tb = Date.parse(b.createdAt || b.clientTimestamp || '') || 0;
    return tb - ta;
  });

  const catFilter = (options.category || '').trim().toLowerCase();
  const levelFilter = (options.level || '').trim().toUpperCase();
  const platFilter = (options.platform || '').trim().toLowerCase();
  const q = (options.search || '').trim().toLowerCase();

  const filtered = logs.filter((item) => {
    if (catFilter && catFilter !== 'all' && item.category !== catFilter) return false;
    if (levelFilter && levelFilter !== 'ALL' && item.level !== levelFilter) return false;
    if (
      platFilter &&
      platFilter !== 'all' &&
      item.platform.toLowerCase() !== platFilter &&
      !item.sourceApp.toLowerCase().includes(platFilter)
    ) {
      return false;
    }
    if (q) {
      const hay = [
        item.message,
        item.stage,
        item.platform,
        item.sourceApp,
        item.engine,
        item.mode,
        item.errorCode,
        item.category,
        JSON.stringify(item.summaryMetrics || {}),
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const sliced = filtered.slice(0, requestedLimit);
  if (options.includePreview === false) {
    return sliced.map((item) => ({
      ...item,
      blurredPreviewDataUrl: item.blurredPreviewDataUrl ? '[preview-available-via-id]' : '',
    }));
  }
  return sliced;
}

export async function getExtensionLogByIdFromFirestore(
  logId: string,
): Promise<StoredServerLog | null> {
  if (!VALID_ID_REGEX.test(logId)) return null;
  const baseUrl = getFirestoreBaseUrl();
  const apiKey = getFirestoreApiKey();
  const res = await fetch(
    `${baseUrl}/extension_logs/${encodeURIComponent(logId)}?key=${encodeURIComponent(apiKey)}`,
  );
  if (res.status === 404) return null;
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Firestore get failed (HTTP ${res.status}): ${errText.slice(0, 300)}`);
  }
  const doc = (await res.json()) as FirestoreDocument;
  return docToStoredServerLog(doc);
}

export interface ServerLogSummary {
  total: number;
  byCategory: Record<string, number>;
  byLevel: Record<string, number>;
  byPlatform: Record<string, number>;
  byEngine: Record<string, number>;
  topStageBlames: Array<{ culprit: string; count: number }>;
  topErrorCodes: Array<{ code: string; count: number }>;
  feedbackStats: {
    count: number;
    avgIoU: number | null;
    avgMaxEdgeDeltaPct: number | null;
    withBlurredPreview: number;
  };
  latestAt: string | null;
  versions: string[];
}

export function computeServerLogSummary(logs: StoredServerLog[]): ServerLogSummary {
  const byCategory: Record<string, number> = {
    compact_success: 0,
    error_bundle: 0,
    feedback_bundle: 0,
  };
  const byLevel: Record<string, number> = {};
  const byPlatform: Record<string, number> = {};
  const byEngine: Record<string, number> = {};
  const blameCounts = new Map<string, number>();
  const errorCounts = new Map<string, number>();
  const versionSet = new Set<string>();

  let feedbackCount = 0;
  let iouSum = 0;
  let iouN = 0;
  let deltaSum = 0;
  let deltaN = 0;
  let previewCount = 0;

  for (const log of logs) {
    byCategory[log.category] = (byCategory[log.category] || 0) + 1;
    byLevel[log.level] = (byLevel[log.level] || 0) + 1;
    const plat = log.platform || 'unknown';
    byPlatform[plat] = (byPlatform[plat] || 0) + 1;
    const eng = log.engine || 'unknown';
    byEngine[eng] = (byEngine[eng] || 0) + 1;
    if (log.extensionVersion) versionSet.add(log.extensionVersion);

    if (log.errorCode) {
      errorCounts.set(log.errorCode, (errorCounts.get(log.errorCode) || 0) + 1);
    }

    if (log.category === 'feedback_bundle' || log.stage === 'FEEDBACK') {
      feedbackCount += 1;
      if (log.blurredPreviewDataUrl && log.blurredPreviewDataUrl.startsWith('data:image/jpeg')) {
        previewCount += 1;
      }
      const sm = log.summaryMetrics || {};
      const det = log.details || {};
      const iou = typeof sm.iou === 'number' ? sm.iou : typeof det.iou === 'number' ? det.iou : null;
      if (iou !== null && Number.isFinite(iou)) {
        iouSum += iou;
        iouN += 1;
      }
      const deltas = (det.deltas as Record<string, unknown> | undefined) || {};
      const maxDelta =
        typeof sm.maxEdgeDeltaPct === 'number'
          ? sm.maxEdgeDeltaPct
          : typeof deltas.maxEdgeDeltaPct === 'number'
            ? deltas.maxEdgeDeltaPct
            : null;
      if (maxDelta !== null && Number.isFinite(maxDelta)) {
        deltaSum += maxDelta;
        deltaN += 1;
      }
      const blameObj =
        (sm.stageBlame as Record<string, unknown> | undefined) ||
        (det.stageBlame as Record<string, unknown> | undefined);
      const culprit = typeof blameObj?.culprit === 'string' ? blameObj.culprit : '';
      if (culprit) {
        blameCounts.set(culprit, (blameCounts.get(culprit) || 0) + 1);
      }
    }
  }

  return {
    total: logs.length,
    byCategory,
    byLevel,
    byPlatform,
    byEngine,
    topStageBlames: Array.from(blameCounts.entries())
      .map(([culprit, count]) => ({ culprit, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 8),
    topErrorCodes: Array.from(errorCounts.entries())
      .map(([code, count]) => ({ code, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 8),
    feedbackStats: {
      count: feedbackCount,
      avgIoU: iouN > 0 ? Number((iouSum / iouN).toFixed(4)) : null,
      avgMaxEdgeDeltaPct: deltaN > 0 ? Number((deltaSum / deltaN).toFixed(1)) : null,
      withBlurredPreview: previewCount,
    },
    latestAt: logs[0]?.createdAt || logs[0]?.clientTimestamp || null,
    versions: Array.from(versionSet),
  };
}
