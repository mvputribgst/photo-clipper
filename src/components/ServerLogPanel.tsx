import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
} from 'lucide-react';
import type { StoredServerLog } from '../utils/logPrivacy';
import type { ServerLogSummary } from '../utils/firestoreRestStore';
import { formatLogTime } from '../utils/logger';
import '../lib/firebase';

type CategoryFilter = 'all' | 'feedback_bundle' | 'error_bundle' | 'compact_success';

const CATEGORY_TABS: Array<{ value: CategoryFilter; label: string }> = [
  { value: 'all', label: 'Semua' },
  { value: 'feedback_bundle', label: 'Koreksi (Kurang Pas)' },
  { value: 'error_bundle', label: 'Gagal (Error)' },
  { value: 'compact_success', label: 'Sukses Ringkas' },
];

const PLATFORM_OPTIONS = [
  { value: 'all', label: 'Semua Platform' },
  { value: 'instagram', label: 'Instagram' },
  { value: 'facebook', label: 'Facebook' },
  { value: 'tiktok', label: 'TikTok' },
  { value: 'x', label: 'X / Twitter' },
  { value: 'tinder', label: 'Tinder' },
  { value: 'unknown', label: 'Lainnya / Tidak Diketahui' },
];

const BLAME_LABELS: Record<string, string> = {
  minimal_change: 'Hampir identik',
  initial_detection: 'Deteksi awal',
  ratio_snap: 'Snap rasio standar',
  pre_drag_snap: 'Pre-drag snap',
  drag_calibration: 'Kalibrasi drag',
  pass2_verification: 'Verifikasi Pass 2',
  unknown: 'Crop akhir',
};

function categoryLabel(cat: StoredServerLog['category']): { text: string; className: string } {
  switch (cat) {
    case 'feedback_bundle':
      return { text: 'KOREKSI', className: 'text-rose-700 dark:text-rose-400 font-semibold' };
    case 'error_bundle':
      return { text: 'ERROR', className: 'text-red-700 dark:text-red-400 font-semibold' };
    default:
      return { text: 'SUKSES', className: 'text-emerald-700 dark:text-emerald-400 font-semibold' };
  }
}

export function ServerLogPanel() {
  const [logs, setLogs] = useState<StoredServerLog[]>([]);
  const [summary, setSummary] = useState<ServerLogSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [platformFilter, setPlatformFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [copiedApi, setCopiedApi] = useState(false);
  const [sendingSample, setSendingSample] = useState(false);
  const [actionNotice, setActionNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const fetchServerLogs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ limit: '100' });
      if (categoryFilter !== 'all') params.set('category', categoryFilter);
      if (platformFilter !== 'all') params.set('platform', platformFilter);
      if (searchQuery.trim()) params.set('search', searchQuery.trim());

      const [logsRes, summaryRes] = await Promise.all([
        fetch(`/api/logs?${params.toString()}`),
        fetch('/api/logs/summary?limit=150'),
      ]);

      if (!logsRes.ok) {
        const errData = (await logsRes.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || `Gagal memuat log server (HTTP ${logsRes.status}).`);
      }

      const logsJson = (await logsRes.json()) as { ok: boolean; logs?: StoredServerLog[] };
      setLogs(Array.isArray(logsJson.logs) ? logsJson.logs : []);

      if (summaryRes.ok) {
        const sumJson = (await summaryRes.json()) as { ok: boolean; summary?: ServerLogSummary };
        setSummary(sumJson.summary ?? null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal terhubung ke API log server.');
    } finally {
      setLoading(false);
    }
  }, [categoryFilter, platformFilter, searchQuery]);

  useEffect(() => {
    void fetchServerLogs();
  }, [fetchServerLogs]);

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleCopyApiUrl = () => {
    const apiUrl = `${window.location.origin}/api/logs?limit=50`;
    navigator.clipboard?.writeText(apiUrl);
    setCopiedApi(true);
    setTimeout(() => setCopiedApi(false), 2000);
  };

  const handleExportServerJson = () => {
    const payload = {
      source: 'PhotoClipper Server Log API',
      exportedAt: new Date().toISOString(),
      privacyScrubbed: true,
      summary,
      totalEntries: logs.length,
      logs,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `photoclipper-server-logs-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleSendTestLog = async () => {
    setSendingSample(true);
    setActionNotice(null);
    try {
      const samplePayload = {
        clientLogId: `sim_test_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        category: 'compact_success',
        level: 'SUCCESS',
        stage: 'SUMMARY',
        message:
          'Uji kirim log otomatis dari Web PhotoClipper untuk Instagram: @contoh_akun_uji pada Screenshot_20261222_163000_Instagram.jpg',
        platform: 'instagram',
        sourceApp: 'Instagram',
        engine: 'local',
        mode: 'crop_and_describe',
        extensionVersion: '1.17.0',
        installHash: 'inst_websim',
        durationMs: 245,
        details: {
          platform: 'instagram',
          accountName: 'contoh_akun_uji',
          fileName: 'Screenshot_20261222_163000_Instagram.jpg',
          theme: 'dark',
          confidence: 0.94,
          cropBox: { x: 0.0, y: 0.145, width: 1.0, height: 0.635 },
        },
      };
      const res = await fetch('/api/logs/ingest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(samplePayload),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      setActionNotice({
        ok: true,
        text: 'Log uji tersimpan & otomatis disamarkan di server. Daftar diperbarui.',
      });
      await fetchServerLogs();
    } catch (err) {
      setActionNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Gagal mengirim log uji.',
      });
    } finally {
      setSendingSample(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header Summary & Actions */}
      <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
        <div className="flex flex-col xl:flex-row xl:items-start xl:justify-between gap-3">
          <div className="space-y-1 min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h2 className="text-base font-bold text-slate-900 dark:text-slate-100 tracking-tight">
                Log Server Ekstensi (Live &amp; Anonim)
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              <span>
                Total:{' '}
                <strong className="text-slate-900 dark:text-slate-100 font-mono">
                  {summary?.total ?? logs.length}
                </strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Koreksi:{' '}
                <strong className="text-rose-600 dark:text-rose-400 font-mono">
                  {summary?.byCategory?.feedback_bundle ?? 0}
                </strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Error:{' '}
                <strong className="text-red-600 dark:text-red-400 font-mono">
                  {summary?.byCategory?.error_bundle ?? 0}
                </strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Sukses:{' '}
                <strong className="text-emerald-700 dark:text-emerald-400 font-mono">
                  {summary?.byCategory?.compact_success ?? 0}
                </strong>
              </span>
              {summary?.feedbackStats?.avgIoU != null && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    Rata-rata IoU Koreksi:{' '}
                    <strong className="text-slate-900 dark:text-slate-100 font-mono">
                      {(summary.feedbackStats.avgIoU * 100).toFixed(1)}%
                    </strong>
                  </span>
                </>
              )}
              {summary?.topStageBlames?.[0] && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    Sumber Utama:{' '}
                    <strong className="text-amber-700 dark:text-amber-400">
                      {BLAME_LABELS[summary.topStageBlames[0].culprit] ||
                        summary.topStageBlames[0].culprit}
                    </strong>
                  </span>
                </>
              )}
            </div>
            <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 pt-0.5">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />
              <span>
                Penyamaran dua lapis aktif (akun Google, email, @username, ID foto disensor; foto pratinjau diburamkan). Terbuka baca-saja di{' '}
                <code className="font-mono text-slate-700 dark:text-slate-300">/api/logs</code>.
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void fetchServerLogs()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>Muat Ulang</span>
            </button>

            <button
              type="button"
              onClick={handleCopyApiUrl}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
            >
              {copiedApi ? (
                <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{copiedApi ? 'URL API Disalin' : 'Salin URL API'}</span>
            </button>

            <button
              type="button"
              onClick={handleExportServerJson}
              disabled={logs.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-[#1A73E8] hover:bg-[#1558B0] disabled:opacity-45 rounded-md transition-colors whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Ekspor JSON</span>
            </button>
          </div>
        </div>

        {/* Filters */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-200 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 rounded-lg">
            {CATEGORY_TABS.map((tab) => {
              const active = categoryFilter === tab.value;
              return (
                <button
                  key={tab.value}
                  type="button"
                  onClick={() => setCategoryFilter(tab.value)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2 flex-1 justify-end min-w-[260px]">
            <label htmlFor="server-log-platform" className="sr-only">
              Filter platform
            </label>
            <select
              id="server-log-platform"
              value={platformFilter}
              onChange={(e) => setPlatformFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-[#1A73E8]"
            >
              {PLATFORM_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>

            <div className="relative flex-1 max-w-xs">
              <Search
                className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cari pesan, error, atau metrik..."
                aria-label="Cari log server"
                className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1A73E8]"
              />
            </div>
          </div>
        </div>

        {actionNotice && (
          <div
            className={`text-xs px-3 py-2 rounded-md border ${
              actionNotice.ok
                ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300'
                : 'bg-red-50/70 dark:bg-red-950/30 border-red-200 dark:border-red-900 text-red-800 dark:text-red-300'
            }`}
          >
            {actionNotice.text}
          </div>
        )}
      </div>

      {/* Main Server Log Table */}
      <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        {loading ? (
          <div className="divide-y divide-slate-100 dark:divide-slate-800" aria-busy="true">
            {[0, 1, 2, 3].map((idx) => (
              <div key={idx} className="px-4 py-3.5 flex items-center gap-4 animate-pulse">
                <div className="h-3.5 w-20 bg-slate-200 dark:bg-slate-800 rounded" />
                <div className="h-3.5 w-16 bg-slate-200 dark:bg-slate-800 rounded" />
                <div className="h-3.5 flex-1 bg-slate-200 dark:bg-slate-800 rounded" />
                <div className="h-3.5 w-14 bg-slate-200 dark:bg-slate-800 rounded" />
              </div>
            ))}
          </div>
        ) : error ? (
          <div className="p-8 text-center space-y-3">
            <p className="text-sm font-medium text-red-700 dark:text-red-400">{error}</p>
            <button
              type="button"
              onClick={() => void fetchServerLogs()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Coba Muat Ulang</span>
            </button>
          </div>
        ) : logs.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">
              Belum ada log ekstensi yang masuk ke server
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto leading-relaxed">
              Unduh paket ekstensi v1.17.0 dari tab Paket Ekstensi lalu jalankan auto-crop di Google Photos. Log akan langsung muncul di sini secara otomatis dan siap dianalisis.
            </p>
            <button
              type="button"
              disabled={sendingSample}
              onClick={() => void handleSendTestLog()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#1A73E8] hover:bg-[#1558B0] disabled:opacity-55 rounded-md transition-colors"
            >
              <Send className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{sendingSample ? 'Mengirim Uji Coba...' : 'Kirim 1 Log Uji Anonim'}</span>
            </button>
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800/90">
            {logs.map((entry) => {
              const isExpanded = Boolean(expandedIds[entry.id]);
              const catMeta = categoryLabel(entry.category);
              const ts = entry.createdAt || entry.clientTimestamp;
              const sm = entry.summaryMetrics || {};
              const iouVal = typeof sm.iou === 'number' ? `${(sm.iou * 100).toFixed(1)}%` : null;
              const blameObj = sm.stageBlame as { culprit?: string; reason?: string } | undefined;

              return (
                <div key={entry.id} className="text-xs">
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    onClick={() => toggleExpand(entry.id)}
                    className="w-full text-left px-4 py-3 hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors flex items-start gap-3"
                  >
                    <span className="mt-0.5 text-slate-400 shrink-0">
                      {isExpanded ? (
                        <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                    </span>

                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          {formatLogTime(ts)}
                        </span>
                        <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                        <span className={`font-mono ${catMeta.className}`}>{catMeta.text}</span>
                        <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                        <span className="font-mono text-slate-700 dark:text-slate-300">{entry.platform}</span>
                        <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                        <span className="text-slate-500 dark:text-slate-400">
                          {entry.engine}/{entry.mode}
                        </span>
                        {entry.durationMs > 0 && (
                          <>
                            <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                            <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                              {entry.durationMs}ms
                            </span>
                          </>
                        )}
                        {iouVal && (
                          <>
                            <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                            <span className="font-mono tabular-nums text-rose-600 dark:text-rose-400">
                              IoU {iouVal}
                            </span>
                          </>
                        )}
                        {entry.errorCode && (
                          <>
                            <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                            <span className="font-mono text-red-600 dark:text-red-400">{entry.errorCode}</span>
                          </>
                        )}
                      </div>
                      <p className="text-slate-800 dark:text-slate-200 leading-snug break-words">
                        {entry.message}
                      </p>
                    </div>
                  </button>

                  {isExpanded && (
                    <div className="px-10 pb-4 pt-1 space-y-3 bg-slate-50/70 dark:bg-slate-900/40 border-t border-slate-100 dark:border-slate-800/70">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                        <span>ID: {entry.id}</span>
                        <span>·</span>
                        <span>Versi: v{entry.extensionVersion || '?'}</span>
                        <span>·</span>
                        <span>Instalasi: {entry.installHash}</span>
                        {blameObj?.culprit && (
                          <>
                            <span>·</span>
                            <span className="text-amber-700 dark:text-amber-400">
                              Sumber: {BLAME_LABELS[blameObj.culprit] || blameObj.culprit}
                            </span>
                          </>
                        )}
                      </div>

                      {entry.blurredPreviewDataUrl &&
                        entry.blurredPreviewDataUrl.startsWith('data:image/jpeg;base64,') && (
                          <div className="space-y-1.5">
                            <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                              Pratinjau Perbandingan Terburam (Merah putus-putus: Ekstensi · Hijau: Koreksi)
                            </div>
                            <div className="inline-flex items-center justify-center p-2 rounded border border-slate-200 dark:border-slate-700 bg-slate-900/95">
                              <img
                                src={entry.blurredPreviewDataUrl}
                                alt="Pratinjau perbandingan crop terburam untuk analisis privasi aman"
                                referrerPolicy="no-referrer"
                                className="max-h-[260px] max-w-[320px] w-auto h-auto object-contain rounded"
                              />
                            </div>
                          </div>
                        )}

                      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                        <div>
                          <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                            Ringkasan Metrik
                          </div>
                          <pre className="p-2.5 rounded bg-slate-900 text-slate-200 text-[11px] font-mono overflow-x-auto max-h-56">
                            {JSON.stringify(entry.summaryMetrics, null, 2)}
                          </pre>
                        </div>
                        <div>
                          <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                            Detail Diagnostik Anonim
                          </div>
                          <pre className="p-2.5 rounded bg-slate-900 text-slate-200 text-[11px] font-mono overflow-x-auto max-h-56">
                            {JSON.stringify(entry.details, null, 2)}
                          </pre>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
