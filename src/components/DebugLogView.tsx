import { useRef, useState } from 'react';
import { Copy, Download, Search, Trash2, Check, FileText, Upload, ThumbsDown, Cloud, HardDrive } from 'lucide-react';
import type { ActivityLogEntry, LogLevel } from '../types';
import { filterLogs, formatLogTime, type LogFilterKey } from '../utils/logger';
import { CROP_FEEDBACK_TAGS, type CropFeedbackReport } from '../utils/cropFeedback';
import { ServerLogPanel } from './ServerLogPanel';

interface DebugLogViewProps {
  logs: ActivityLogEntry[];
  onExportJson: () => void;
  onExportText: () => void;
  onCopyLogs: () => void;
  onClearLogs: () => void;
  onImportLogsJson: (rawJson: string, fileName: string) => { ok: boolean; message: string };
}

const LEVEL_FILTERS: Array<{ value: LogFilterKey; label: string }> = [
  { value: 'ALL', label: 'Semua' },
  { value: 'FEEDBACK', label: 'Umpan Balik' },
  { value: 'STEP', label: 'Langkah' },
  { value: 'SUCCESS', label: 'Sukses' },
  { value: 'WARN', label: 'Peringatan' },
  { value: 'ERROR', label: 'Gagal' },
];

const TAG_LABEL_MAP = new Map(CROP_FEEDBACK_TAGS.map((t) => [t.id, t.label]));

const BLAME_LABEL_MAP: Record<string, string> = {
  minimal_change: 'Hampir identik',
  initial_detection: 'Deteksi awal',
  ratio_snap: 'Snap rasio standar',
  pre_drag_snap: 'Pre-drag snap',
  drag_calibration: 'Kalibrasi drag',
  pass2_verification: 'Verifikasi Pass 2',
  unknown: 'Crop akhir',
};

function formatSignedPct(val: number): string {
  const sign = val > 0 ? '+' : '';
  return `${sign}${val.toFixed(1)}%`;
}

export function DebugLogView({
  logs,
  onExportJson,
  onExportText,
  onCopyLogs,
  onClearLogs,
  onImportLogsJson,
}: DebugLogViewProps) {
  const [sourceMode, setSourceMode] = useState<'server' | 'local'>('server');
  const [levelFilter, setLevelFilter] = useState<LogFilterKey>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [copied, setCopied] = useState(false);
  const [importFeedback, setImportFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const importInputRef = useRef<HTMLInputElement>(null);

  const visibleLogs = filterLogs(logs, levelFilter, searchQuery);
  const errorCount = logs.filter((l) => l.level === 'ERROR').length;
  const successCount = logs.filter((l) => l.level === 'SUCCESS').length;
  const warnCount = logs.filter((l) => l.level === 'WARN').length;
  const feedbackCount = logs.filter((l) => l.stage === 'FEEDBACK').length;

  const levelColorClass = (level: LogLevel): string => {
    switch (level) {
      case 'SUCCESS':
        return 'text-emerald-700 dark:text-emerald-400 font-semibold';
      case 'ERROR':
        return 'text-red-700 dark:text-red-400 font-semibold';
      case 'WARN':
        return 'text-amber-700 dark:text-amber-400 font-semibold';
      case 'STEP':
        return 'text-[#1558B0] dark:text-blue-400 font-semibold';
      default:
        return 'text-slate-600 dark:text-slate-400 font-medium';
    }
  };

  return (
    <div className="space-y-5">
      {/* Source Mode Switcher: Live Server Extension Logs vs Local Simulator Logs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Sumber log aktivitas"
          className="inline-flex items-center gap-1 p-1 bg-slate-200/70 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg"
        >
          <button
            type="button"
            role="tab"
            aria-selected={sourceMode === 'server'}
            onClick={() => setSourceMode('server')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
              sourceMode === 'server'
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <Cloud className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Server (Live Ekstensi)</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={sourceMode === 'local'}
            onClick={() => setSourceMode('local')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
              sourceMode === 'local'
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <HardDrive className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Lokal (Simulator · {logs.length})</span>
          </button>
        </div>
      </div>

      {sourceMode === 'server' ? (
        <ServerLogPanel />
      ) : (
        <>
      {/* Header & Export/Import Toolbar */}
      <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-lg font-bold text-slate-900 dark:text-slate-100 tracking-tight">
              Log Aktivitas &amp; Debugging
            </h1>
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
              <span>Total: <strong className="text-slate-900 dark:text-slate-100 font-mono">{logs.length}</strong></span>
              <span aria-hidden="true">·</span>
              <span>Umpan Balik: <strong className="text-rose-600 dark:text-rose-400 font-mono">{feedbackCount}</strong></span>
              <span aria-hidden="true">·</span>
              <span>Sukses: <strong className="text-emerald-700 dark:text-emerald-400 font-mono">{successCount}</strong></span>
              <span aria-hidden="true">·</span>
              <span>Peringatan: <strong className="text-amber-700 dark:text-amber-400 font-mono">{warnCount}</strong></span>
              <span aria-hidden="true">·</span>
              <span>Gagal: <strong className="text-red-700 dark:text-red-400 font-mono">{errorCount}</strong></span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={importInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                const reader = new FileReader();
                reader.onload = () => {
                  const res = onImportLogsJson(String(reader.result || ''), file.name);
                  setImportFeedback(res);
                };
                reader.readAsText(file);
                e.target.value = '';
              }}
            />

            <button
              type="button"
              onClick={() => importInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-md transition-colors whitespace-nowrap"
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Impor Log Ekstensi</span>
            </button>

            <button
              type="button"
              onClick={onExportJson}
              disabled={logs.length === 0}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#1A73E8] hover:bg-[#1558B0] disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Ekspor JSON</span>
            </button>

            <button
              type="button"
              onClick={onExportText}
              disabled={logs.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
            >
              <FileText className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Ekspor .log</span>
            </button>

            <button
              type="button"
              onClick={() => {
                onCopyLogs();
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
              }}
              disabled={logs.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{copied ? 'Disalin' : 'Salin'}</span>
            </button>

            <button
              type="button"
              onClick={onClearLogs}
              disabled={logs.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-red-700 dark:text-red-400 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 hover:bg-red-50 dark:hover:bg-red-950/50 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Bersihkan</span>
            </button>
          </div>
        </div>

        {importFeedback && (
          <div
            role="status"
            className={`rounded-md border px-3 py-2 text-xs ${
              importFeedback.ok
                ? 'border-emerald-200 dark:border-emerald-800/80 bg-emerald-50 dark:bg-emerald-950/45 text-emerald-900 dark:text-emerald-200'
                : 'border-red-200 dark:border-red-800/80 bg-red-50 dark:bg-red-950/45 text-red-900 dark:text-red-200'
            }`}
          >
            {importFeedback.message}
          </div>
        )}

        {/* Search & Level Filter */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-100 dark:border-slate-800">
          <div
            className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800/80 rounded-lg"
            role="group"
            aria-label="Filter level log"
          >
            {LEVEL_FILTERS.map((f) => (
              <button
                key={f.value}
                type="button"
                onClick={() => setLevelFilter(f.value)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  levelFilter === f.value
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {f.label}
                {f.value === 'FEEDBACK' && feedbackCount > 0 ? ` (${feedbackCount})` : ''}
              </button>
            ))}
          </div>

          <div className="relative flex-1 min-w-[220px] max-w-xs">
            <Search className="h-3.5 w-3.5 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
            <input
              type="search"
              aria-label="Cari di log aktivitas"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari pesan, tahap, atau kode error..."
              className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#1A73E8]"
            />
          </div>
        </div>
      </div>

      {/* Log Data Table */}
      <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        {visibleLogs.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">
              {logs.length === 0 ? 'Belum ada catatan aktivitas' : 'Tidak ada log yang cocok dengan filter'}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {logs.length === 0
                ? 'Jalankan proses Crop & Deskripsi pada Simulator Google Photos untuk merekam jejak langkah secara otomatis.'
                : 'Ubah kata kunci pencarian atau pilih filter level "Semua".'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/70 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-4 whitespace-nowrap">Waktu</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Level</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Tahap</th>
                  <th className="py-2.5 px-3">Pesan &amp; Metadata</th>
                  <th className="py-2.5 px-4 text-right whitespace-nowrap">Durasi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
                {visibleLogs.map((entry) => {
                  const isFeedback = entry.stage === 'FEEDBACK';
                  const feedbackReport = isFeedback
                    ? (entry.details?.feedback as CropFeedbackReport | undefined)
                    : undefined;
                  const comparisonThumb =
                    isFeedback && typeof entry.details?.comparisonThumbDataUrl === 'string'
                      ? entry.details.comparisonThumbDataUrl
                      : null;
                  const displayDetails = entry.details
                    ? Object.fromEntries(
                        Object.entries(entry.details).filter(([k]) => k !== 'comparisonThumbDataUrl'),
                      )
                    : null;

                  return (
                    <tr
                      key={entry.id}
                      className={`hover:bg-slate-50/80 dark:hover:bg-slate-800/50 ${
                        entry.level === 'ERROR'
                          ? 'bg-red-50/40 dark:bg-red-950/30'
                          : isFeedback
                            ? 'bg-rose-50/35 dark:bg-rose-950/20'
                            : ''
                      }`}
                    >
                      <td className="py-2.5 px-4 font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap align-top">
                        {formatLogTime(entry.timestamp)}
                      </td>
                      <td className={`py-2.5 px-3 font-mono whitespace-nowrap align-top ${levelColorClass(entry.level)}`}>
                        {entry.level}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-slate-600 dark:text-slate-400 whitespace-nowrap align-top">
                        <span className="inline-flex items-center gap-1">
                          {isFeedback && <ThumbsDown className="h-3 w-3 text-rose-500" aria-hidden="true" />}
                          <span>{entry.stage}</span>
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-slate-800 dark:text-slate-200 align-top">
                        <div className="leading-relaxed">
                          {entry.errorCode && (
                            <span className="font-mono text-red-700 dark:text-red-400 font-semibold mr-1.5">
                              [{entry.errorCode}]
                            </span>
                          )}
                          <span>{entry.message}</span>
                        </div>

                        {/* Rich Visual Diff Card for User Dislike Feedback Entries */}
                        {feedbackReport && (
                          <div
                            data-testid="feedback-log-card"
                            className="mt-2.5 rounded-md border border-rose-200/80 dark:border-rose-900/70 bg-white dark:bg-slate-900/90 p-3 flex flex-col sm:flex-row gap-3.5"
                          >
                            {comparisonThumb && (
                              <div className="shrink-0">
                                <img
                                  src={comparisonThumb}
                                  alt="Perbandingan crop ekstensi (merah) vs koreksi user (hijau)"
                                  className="w-28 h-auto rounded border border-slate-200 dark:border-slate-700 bg-slate-950"
                                />
                              </div>
                            )}

                            <div className="flex-1 min-w-0 space-y-2">
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono tabular-nums">
                                <span className="font-semibold text-slate-900 dark:text-slate-100">
                                  IoU: {(feedbackReport.iou * 100).toFixed(1)}%
                                </span>
                                <span className="text-slate-600 dark:text-slate-300">
                                  Atas {formatSignedPct(feedbackReport.deltas.topPct)}
                                </span>
                                <span className="text-slate-600 dark:text-slate-300">
                                  Bawah {formatSignedPct(feedbackReport.deltas.bottomPct)}
                                </span>
                                <span className="text-slate-600 dark:text-slate-300">
                                  Kiri {formatSignedPct(feedbackReport.deltas.leftPct)}
                                </span>
                                <span className="text-slate-600 dark:text-slate-300">
                                  Kanan {formatSignedPct(feedbackReport.deltas.rightPct)}
                                </span>
                                {typeof feedbackReport.userNccScore === 'number' && (
                                  <span className="text-emerald-700 dark:text-emerald-400">
                                    NCC {(feedbackReport.userNccScore * 100).toFixed(1)}%
                                  </span>
                                )}
                              </div>

                              <div className="text-[11px] text-slate-700 dark:text-slate-300">
                                <span className="font-semibold text-slate-900 dark:text-slate-100">
                                  Sumber dugaan: {BLAME_LABEL_MAP[feedbackReport.stageBlame.culprit] ?? feedbackReport.stageBlame.culprit}
                                </span>
                                {' — '}
                                <span>{feedbackReport.stageBlame.reason}</span>
                              </div>

                              {(feedbackReport.userTags.length > 0 || feedbackReport.userNote) && (
                                <div className="text-[11px] text-slate-600 dark:text-slate-400 space-y-1">
                                  {feedbackReport.userTags.length > 0 && (
                                    <div>
                                      <span className="font-medium text-slate-700 dark:text-slate-300">Tag user: </span>
                                      {feedbackReport.userTags
                                        .map((t) => TAG_LABEL_MAP.get(t) ?? t)
                                        .join(', ')}
                                    </div>
                                  )}
                                  {feedbackReport.userNote && (
                                    <div>
                                      <span className="font-medium text-slate-700 dark:text-slate-300">Catatan: </span>
                                      &ldquo;{feedbackReport.userNote}&rdquo;
                                    </div>
                                  )}
                                </div>
                              )}

                              {feedbackReport.changedStripStats.length > 0 && (
                                <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 space-y-0.5">
                                  {feedbackReport.changedStripStats.map((st, idx) => (
                                    <div key={`${st.edge}-${idx}`}>
                                      [{st.edge}] {st.action === 'user_removed_ui' ? 'dibuang' : 'dipulihkan'} ({formatSignedPct(st.deltaPct)}) · RGB({st.meanRgb.join(',')}) · luma {st.meanLuma}±{st.lumaStd} · grad {st.meanGradient}
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          </div>
                        )}

                        {displayDetails && Object.keys(displayDetails).length > 0 && (
                          isFeedback ? (
                            <details className="mt-1.5">
                              <summary className="cursor-pointer text-[11px] text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200">
                                Tampilkan detail JSON lengkap
                              </summary>
                              <pre className="mt-1 p-2 rounded bg-slate-50 dark:bg-slate-950 font-mono text-[10px] text-slate-600 dark:text-slate-400 overflow-x-auto max-h-48">
                                {JSON.stringify(displayDetails, null, 2)}
                              </pre>
                            </details>
                          ) : (
                            <div className="mt-1 font-mono text-[11px] text-slate-500 dark:text-slate-400 break-all">
                              {JSON.stringify(displayDetails)}
                            </div>
                          )
                        )}
                      </td>
                      <td className="py-2.5 px-4 font-mono tabular-nums text-slate-500 dark:text-slate-400 text-right whitespace-nowrap align-top">
                        {typeof entry.durationMs === 'number' ? `${entry.durationMs} ms` : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
        </>
      )}
    </div>
  );
}

