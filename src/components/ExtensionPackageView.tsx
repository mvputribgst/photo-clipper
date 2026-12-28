import { useEffect, useMemo, useState } from 'react';
import { Check, Copy, Download, FileCode2, FolderArchive, Loader2, ShieldCheck } from 'lucide-react';
import type { ShortcutBinding } from '../types';
import { generateExtensionFiles } from '../utils/extensionBuilder';

interface ExtensionPackageViewProps {
  shortcuts: ShortcutBinding[];
  isDownloading: boolean;
  onDownloadZip: () => void;
}

export function ExtensionPackageView({
  shortcuts,
  isDownloading,
  onDownloadZip,
}: ExtensionPackageViewProps) {
  const apiOrigin = typeof window !== 'undefined' ? window.location.origin : '';
  const files = useMemo(
    () => generateExtensionFiles({ shortcuts, apiBaseUrl: apiOrigin }),
    [shortcuts, apiOrigin],
  );

  const [selectedPath, setSelectedPath] = useState(files[0]?.path ?? 'manifest.json');
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const [logTokenConfigured, setLogTokenConfigured] = useState<boolean | null>(null);

  useEffect(() => {
    let active = true;
    fetch('/api/health')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { logTokenConfigured?: boolean } | null) => {
        if (active && data && typeof data.logTokenConfigured === 'boolean') {
          setLogTokenConfigured(data.logTokenConfigured);
        }
      })
      .catch(() => {
        // ignore transient health fetch error
      });
    return () => {
      active = false;
    };
  }, []);

  const activeFile = files.find((f) => f.path === selectedPath) ?? files[0];

  const handleCopy = () => {
    if (!activeFile) return;
    navigator.clipboard?.writeText(activeFile.content);
    setCopiedPath(activeFile.path);
    setTimeout(() => setCopiedPath(null), 2000);
  };

  return (
    <div className="space-y-5">
      {/* Download & Installation Guide */}
      <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1 max-w-2xl">
            <h1 className="text-lg font-bold text-slate-900 dark:text-slate-100 tracking-tight">
              Paket Ekstensi Chrome &amp; Brave (Manifest V3)
            </h1>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Seluruh kode sumber ekstensi siap pasang—termasuk pintasan keyboard kustom Anda, indikator badge status di ikon toolbar, pencatat log debug yang bisa diekspor, dan skrip otomasi In-Place Google Photos—dibundel ke dalam satu file ZIP siap pakai.
            </p>
          </div>

          <button
            type="button"
            disabled={isDownloading}
            onClick={onDownloadZip}
            className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-[#1A73E8] hover:bg-[#1558B0] disabled:opacity-55 rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            {isDownloading ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <FolderArchive className="h-4 w-4" aria-hidden="true" />
            )}
            <span>Unduh Ekstensi (.zip)</span>
          </button>
        </div>

        {/* Automatic Server Log Sync Secret Status */}
        <div className="flex items-start gap-2 text-xs text-slate-600 dark:text-slate-400 pt-3 border-t border-slate-200 dark:border-slate-800">
          <ShieldCheck
            className={`h-4 w-4 shrink-0 mt-0.5 ${
              logTokenConfigured === true
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-slate-400 dark:text-slate-500'
            }`}
            aria-hidden="true"
          />
          <p className="leading-relaxed">
            {logTokenConfigured === true ? (
              <>
                <strong className="text-slate-900 dark:text-slate-200">Sinkronisasi log otomatis siap:</strong>{' '}
                Token rahasia server tertanam otomatis di paket ZIP yang Anda unduh (tanpa salin-tempel manual), dengan penyamaran data pribadi dua lapis dan pratinjau koreksi terburam.
              </>
            ) : (
              <>
                <strong className="text-slate-900 dark:text-slate-200">Sinkronisasi log otomatis aktif (mode preview):</strong>{' '}
                Tambahkan secret <code className="font-mono text-slate-800 dark:text-slate-200">PHOTOCLIPPER_LOG_TOKEN</code> di Settings → Secrets sebelum deploy permanen agar token kirim tertanam otomatis di paket ZIP dan melindungi endpoint kirim.
              </>
            )}
          </p>
        </div>

        {/* 4-Step Chrome/Brave Installation Guide */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 pt-4 border-t border-slate-200 dark:border-slate-800">
          <div className="space-y-1">
            <div className="text-xs font-mono text-[#1A73E8] dark:text-blue-400 font-semibold">01. Ekstrak ZIP</div>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Unduh lalu ekstrak file ZIP — semua berkas tersimpan rapi di dalam satu folder{' '}
              <code className="font-mono text-slate-800 dark:text-slate-200">photoclipper-extension/</code>.
            </p>
          </div>
          <div className="space-y-1">
            <div className="text-xs font-mono text-[#1A73E8] dark:text-blue-400 font-semibold">02. Buka Halaman Ekstensi</div>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Buka <code className="font-mono text-slate-800 dark:text-slate-200">chrome://extensions</code> atau{' '}
              <code className="font-mono text-slate-800 dark:text-slate-200">brave://extensions</code> lalu aktifkan{' '}
              <strong className="text-slate-900 dark:text-slate-200">Developer mode</strong>.
            </p>
          </div>
          <div className="space-y-1">
            <div className="text-xs font-mono text-[#1A73E8] dark:text-blue-400 font-semibold">03. Load Unpacked</div>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Klik <strong className="text-slate-900 dark:text-slate-200">Load unpacked</strong> lalu pilih folder{' '}
              <code className="font-mono text-slate-800 dark:text-slate-200">photoclipper-extension</code> hasil ekstrak tersebut.
            </p>
          </div>
          <div className="space-y-1">
            <div className="text-xs font-mono text-[#1A73E8] dark:text-blue-400 font-semibold">04. Pin &amp; Jalankan</div>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Pin ikon ke toolbar agar badge status terlihat, buka foto di{' '}
              <code className="font-mono text-slate-800 dark:text-slate-200">photos.google.com</code>, lalu tekan pintasan Anda.
            </p>
          </div>
        </div>
      </div>

      {/* Interactive MV3 Source Code Inspector */}
      <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden grid grid-cols-1 lg:grid-cols-12">
        <div className="lg:col-span-4 border-b lg:border-b-0 lg:border-r border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center justify-between">
            <span>Daftar Berkas Ekstensi</span>
            <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">{files.length + 7} berkas</span>
          </div>
          <nav aria-label="Daftar kode sumber ekstensi" className="divide-y divide-slate-100 dark:divide-slate-800/80">
            {files.map((file) => {
              const isActive = file.path === activeFile?.path;
              return (
                <button
                  key={file.path}
                  type="button"
                  onClick={() => setSelectedPath(file.path)}
                  className={`w-full text-left px-4 py-2.5 transition-colors flex items-start gap-2.5 ${
                    isActive
                      ? 'bg-white dark:bg-slate-800 text-[#1558B0] dark:text-blue-400 font-semibold'
                      : 'text-slate-700 dark:text-slate-300 hover:bg-white/70 dark:hover:bg-slate-800/50'
                  }`}
                >
                  <FileCode2 className="h-4 w-4 shrink-0 mt-0.5 opacity-70" aria-hidden="true" />
                  <div className="min-w-0">
                    <div className="font-mono text-xs truncate">{file.path}</div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 font-normal line-clamp-1 mt-0.5">
                      {file.summary}
                    </div>
                  </div>
                </button>
              );
            })}
            <div className="px-4 py-2.5 text-[11px] text-slate-500 dark:text-slate-400 font-mono space-y-0.5">
              <div>+ icons/icon16.png, icon48.png, icon128.png</div>
              <div>+ ocr/tesseract WASM &amp; eng.traineddata.gz (offline)</div>
            </div>
          </nav>
        </div>

        <div className="lg:col-span-8 flex flex-col min-w-0">
          {activeFile && (
            <>
              <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827]">
                <div className="min-w-0">
                  <div className="font-mono text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {activeFile.path}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">{activeFile.summary}</div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={handleCopy}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
                  >
                    {copiedPath === activeFile.path ? (
                      <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>{copiedPath === activeFile.path ? 'Disalin' : 'Salin Kode'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={isDownloading}
                    onClick={onDownloadZip}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#1558B0] dark:text-blue-400 border border-blue-200 dark:border-blue-800/80 bg-blue-50/50 dark:bg-blue-950/40 rounded-md hover:bg-blue-50 dark:hover:bg-blue-950/70 transition-colors whitespace-nowrap"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>ZIP</span>
                  </button>
                </div>
              </div>
              <pre className="p-4 bg-[#0F172A] dark:bg-[#090D16] text-slate-200 text-xs font-mono leading-relaxed overflow-auto max-h-[480px] flex-1">
                <code>{activeFile.content}</code>
              </pre>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
