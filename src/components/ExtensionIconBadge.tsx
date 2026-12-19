import { useRef, useEffect } from 'react';
import { Crop, Download, Keyboard, AlertCircle, CheckCircle2, X } from 'lucide-react';
import type { ExtensionBadgeState, StructuredError } from '../types';

interface ExtensionIconBadgeProps {
  badge: ExtensionBadgeState;
  isPopupOpen: boolean;
  onTogglePopup: () => void;
  onRunFull: () => void;
  onRunCropOnly: () => void;
  onRunDescribeOnly: () => void;
  onExportLogs: () => void;
  onOpenShortcuts: () => void;
  isBusy: boolean;
  lastDescription: string;
  lastError: StructuredError | null;
  cropShortcut: string;
  cropOnlyShortcut: string;
}

export function ExtensionIconBadge({
  badge,
  isPopupOpen,
  onTogglePopup,
  onRunFull,
  onRunCropOnly,
  onRunDescribeOnly,
  onExportLogs,
  onOpenShortcuts,
  isBusy,
  lastDescription,
  lastError,
  cropShortcut,
  cropOnlyShortcut,
}: ExtensionIconBadgeProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isPopupOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        onTogglePopup();
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [isPopupOpen, onTogglePopup]);

  const statusTextMap: Record<ExtensionBadgeState['status'], string> = {
    idle: 'Siap',
    scanning: 'Memindai...',
    running: 'Memproses...',
    success: 'Berhasil',
    error: 'Gagal',
    unsupported: 'Nonaktif',
  };

  return (
    <div ref={containerRef} className="relative flex items-center">
      <button
        type="button"
        onClick={onTogglePopup}
        title={badge.tooltip}
        aria-label={`Ikon Ekstensi PhotoClipper — Status ${statusTextMap[badge.status]}`}
        aria-expanded={isPopupOpen}
        data-testid="extension-badge-btn"
        data-badge-status={badge.status}
        className="relative flex items-center gap-2 px-2.5 py-1.5 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-100 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1A73E8] whitespace-nowrap shrink-0"
      >
        <span className="relative flex h-6 w-6 items-center justify-center rounded bg-[#1A73E8] text-white">
          <Crop className="h-3.5 w-3.5" aria-hidden="true" />
          {badge.text && (
            <span
              data-testid="extension-badge-text"
              style={{ backgroundColor: badge.color }}
              className="absolute -bottom-1.5 -right-2 min-w-[20px] px-1 py-px text-[9px] font-mono font-bold leading-tight text-white rounded text-center shadow-sm"
            >
              {badge.text}
            </span>
          )}
        </span>
        <span className="text-xs font-medium text-slate-200 hidden sm:inline">
          Ekstensi: {statusTextMap[badge.status]}
        </span>
      </button>

      {isPopupOpen && (
        <div
          role="dialog"
          aria-label="Popup Ekstensi PhotoClipper"
          className="absolute right-0 top-full mt-2 w-80 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-slate-900 dark:text-slate-100 shadow-xl z-40"
        >
          <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 dark:border-slate-800">
            <div className="flex items-center gap-2">
              <span className="flex h-6 w-6 items-center justify-center rounded bg-[#1A73E8] text-white">
                <Crop className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
              <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">PhotoClipper</span>
            </div>
            <div className="flex items-center gap-2">
              <span
                className={`text-xs font-semibold ${
                  badge.status === 'idle' ? 'text-[#1A73E8] dark:text-blue-400' : ''
                }`}
                style={badge.status === 'idle' ? undefined : { color: badge.color }}
              >
                {statusTextMap[badge.status]}
              </span>
              <button
                type="button"
                onClick={onTogglePopup}
                aria-label="Tutup popup ekstensi"
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="p-4 space-y-3">
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              {badge.tooltip}
            </p>

            <div className="space-y-2">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => {
                  onTogglePopup();
                  onRunFull();
                }}
                className="w-full flex items-center justify-between px-3.5 py-2 rounded-md bg-[#1A73E8] hover:bg-[#1558B0] disabled:opacity-50 text-white text-xs font-semibold transition-colors whitespace-nowrap"
              >
                <span>Crop &amp; Isi Deskripsi</span>
                <kbd className="font-mono text-[11px] opacity-90">{cropShortcut}</kbd>
              </button>

              <button
                type="button"
                disabled={isBusy}
                onClick={() => {
                  onTogglePopup();
                  onRunCropOnly();
                }}
                className="w-full flex items-center justify-between px-3.5 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 text-slate-800 dark:text-slate-200 text-xs font-medium transition-colors text-left whitespace-nowrap"
              >
                <span>Crop Saja (Semua Aplikasi)</span>
                <kbd className="font-mono text-[11px] text-slate-500 dark:text-slate-400">{cropOnlyShortcut}</kbd>
              </button>

              <button
                type="button"
                disabled={isBusy}
                onClick={() => {
                  onTogglePopup();
                  onRunDescribeOnly();
                }}
                className="w-full px-3.5 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 text-slate-800 dark:text-slate-200 text-xs font-medium transition-colors text-left whitespace-nowrap"
              >
                Isi Deskripsi Akun Saja
              </button>
            </div>

            {lastDescription && !lastError && (
              <div className="flex items-start gap-2 rounded-md border border-emerald-200 dark:border-emerald-800/80 bg-emerald-50 dark:bg-emerald-950/45 p-2.5 text-xs text-emerald-900 dark:text-emerald-200">
                <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" aria-hidden="true" />
                <div className="min-w-0">
                  <div className="font-semibold">Deskripsi tersimpan</div>
                  <div className="font-mono text-[11px] truncate">{lastDescription}</div>
                </div>
              </div>
            )}

            {lastError && (
              <div className="flex items-start gap-2 rounded-md border border-red-200 dark:border-red-800/80 bg-red-50 dark:bg-red-950/45 p-2.5 text-xs text-red-900 dark:text-red-200">
                <AlertCircle className="h-4 w-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" aria-hidden="true" />
                <div className="min-w-0">
                  <div className="font-semibold">{lastError.title}</div>
                  <div className="text-red-800 dark:text-red-300 mt-0.5">{lastError.detail}</div>
                </div>
              </div>
            )}

            <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => {
                  onTogglePopup();
                  onExportLogs();
                }}
                className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 underline underline-offset-2 whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Ekspor Log</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onTogglePopup();
                  onOpenShortcuts();
                }}
                className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 underline underline-offset-2 whitespace-nowrap"
              >
                <Keyboard className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Atur Pintasan</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
