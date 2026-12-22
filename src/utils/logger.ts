import type { ActivityLogEntry, ErrorCode, LogLevel, LogStage } from '../types';

export const LOGS_STORAGE_KEY = 'photocropper_gp_logs_v1';
const MAX_STORED_LOGS = 500;

export function createLogEntry(params: {
  level: LogLevel;
  stage: LogStage;
  message: string;
  durationMs?: number;
  errorCode?: ErrorCode;
  details?: Record<string, unknown>;
}): ActivityLogEntry {
  const randomSuffix = Math.random().toString(36).slice(2, 7);
  return {
    id: `log_${Date.now()}_${randomSuffix}`,
    timestamp: new Date().toISOString(),
    level: params.level,
    stage: params.stage,
    message: params.message,
    durationMs: params.durationMs,
    errorCode: params.errorCode,
    details: params.details,
  };
}

export function formatLogTime(isoString: string): string {
  try {
    const d = new Date(isoString);
    return d.toLocaleTimeString('id-ID', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }) + '.' + String(d.getMilliseconds()).padStart(3, '0');
  } catch {
    return isoString;
  }
}

export type LogFilterKey = LogLevel | 'ALL' | 'FEEDBACK';

export function filterLogs(
  logs: ActivityLogEntry[],
  levelFilter: LogFilterKey,
  searchQuery: string,
): ActivityLogEntry[] {
  const q = searchQuery.trim().toLowerCase();
  return logs.filter((entry) => {
    if (levelFilter === 'FEEDBACK') {
      if (entry.stage !== 'FEEDBACK') return false;
    } else if (levelFilter !== 'ALL' && entry.level !== levelFilter) {
      return false;
    }
    if (!q) return true;
    const haystack = [
      entry.message,
      entry.stage,
      entry.level,
      entry.errorCode ?? '',
      entry.details ? JSON.stringify({ ...entry.details, comparisonThumbDataUrl: undefined }) : '',
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });
}

export function scrubSensitiveText(input: string): string {
  return input
    .replace(/(Akun Google|Google Account)\s*:\s*[^,\n]+/gi, '$1: [AKUN_DISENSOR]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[EMAIL_DISENSOR]');
}

export function exportLogsAsJson(
  logs: ActivityLogEntry[],
  meta: Record<string, unknown> = {},
): string {
  const feedbackCount = logs.filter((l) => l.stage === 'FEEDBACK').length;
  return JSON.stringify(
    {
      extension: 'PhotoClipper',
      version: '1.15.0',
      exportedAt: new Date().toISOString(),
      totalEntries: logs.length,
      summary: {
        errors: logs.filter((l) => l.level === 'ERROR').length,
        warnings: logs.filter((l) => l.level === 'WARN').length,
        successes: logs.filter((l) => l.level === 'SUCCESS').length,
        feedbacks: feedbackCount,
      },
      environment: meta,
      logs,
    },
    null,
    2,
  );
}

export function exportLogsAsText(logs: ActivityLogEntry[]): string {
  const header = [
    '=== PhotoClipper — Log Aktivitas Debugging ===',
    `Diekspor pada : ${new Date().toISOString()}`,
    `Jumlah entri  : ${logs.length}`,
    '--------------------------------------------------------------------------------',
  ];

  const lines = logs.map((entry) => {
    const dur = typeof entry.durationMs === 'number' ? ` (${entry.durationMs}ms)` : '';
    const err = entry.errorCode ? ` [${entry.errorCode}]` : '';
    const sanitizedDetails = entry.details
      ? {
          ...entry.details,
          ...(typeof entry.details.comparisonThumbDataUrl === 'string'
            ? { comparisonThumbDataUrl: '[thumbnail-included-in-json]' }
            : {}),
        }
      : undefined;
    const detailStr = sanitizedDetails ? ` | ${JSON.stringify(sanitizedDetails)}` : '';
    return `[${entry.timestamp}] [${entry.level.padEnd(7)}] [${entry.stage.padEnd(11)}]${err} ${entry.message}${dur}${detailStr}`;
  });

  return [...header, ...lines].join('\n');
}

export function loadSavedLogs(): ActivityLogEntry[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(LOGS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as ActivityLogEntry[];
    return Array.isArray(parsed) ? parsed.slice(0, MAX_STORED_LOGS) : [];
  } catch {
    return [];
  }
}

export function saveLogs(logs: ActivityLogEntry[]): void {
  if (typeof window === 'undefined') return;
  try {
    // Keep at most 20 comparison thumbnails in localStorage so storage stays fast & lightweight
    let thumbCount = 0;
    const capped = logs.slice(0, MAX_STORED_LOGS).map((entry) => {
      if (entry.details && typeof entry.details.comparisonThumbDataUrl === 'string') {
        thumbCount += 1;
        if (thumbCount > 20) {
          const rest = { ...entry.details };
          delete rest.comparisonThumbDataUrl;
          return { ...entry, details: rest };
        }
      }
      return entry;
    });
    window.localStorage.setItem(LOGS_STORAGE_KEY, JSON.stringify(capped));
  } catch {
    // ignore storage errors
  }
}

export function parseImportedLogsJson(
  rawJson: string,
): { ok: true; logs: ActivityLogEntry[]; meta?: Record<string, unknown> } | { ok: false; error: string } {
  try {
    const parsed = JSON.parse(rawJson) as unknown;
    const rawList = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as { logs?: unknown }).logs)
        ? (parsed as { logs: unknown[] }).logs
        : null;

    if (!rawList) {
      return { ok: false, error: 'Format JSON tidak berisi array "logs" yang valid.' };
    }

    const validLevels = new Set(['INFO', 'STEP', 'SUCCESS', 'WARN', 'ERROR']);
    const normalized: ActivityLogEntry[] = rawList
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item, idx) => ({
        id: typeof item.id === 'string' && item.id ? item.id : `imported_${Date.now()}_${idx}`,
        timestamp: typeof item.timestamp === 'string' ? item.timestamp : new Date().toISOString(),
        level: (typeof item.level === 'string' && validLevels.has(item.level) ? item.level : 'INFO') as LogLevel,
        stage: (typeof item.stage === 'string' ? item.stage : 'INIT') as LogStage,
        message: typeof item.message === 'string' ? item.message : '(tanpa pesan)',
        durationMs: typeof item.durationMs === 'number' ? item.durationMs : undefined,
        errorCode: typeof item.errorCode === 'string' ? (item.errorCode as ErrorCode) : undefined,
        details: item.details && typeof item.details === 'object' ? (item.details as Record<string, unknown>) : undefined,
      }));

    const meta =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? {
            version: (parsed as Record<string, unknown>).version,
            exportedAt: (parsed as Record<string, unknown>).exportedAt,
            settings: (parsed as Record<string, unknown>).settings,
          }
        : undefined;

    return { ok: true, logs: normalized.slice(0, MAX_STORED_LOGS), meta };
  } catch (err) {
    return {
      ok: false,
      error: 'Berkas JSON tidak dapat dibaca: ' + (err instanceof Error ? err.message : String(err)),
    };
  }
}

