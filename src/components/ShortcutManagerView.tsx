import { useEffect, useState } from 'react';
import { Keyboard, RotateCcw, CheckCircle2, AlertCircle } from 'lucide-react';
import type { ShortcutActionId, ShortcutBinding } from '../types';
import {
  DEFAULT_SHORTCUTS,
  keyboardEventToCombo,
  toChromeManifestShortcut,
  validateShortcutCombo,
} from '../utils/shortcuts';

interface ShortcutManagerViewProps {
  shortcuts: ShortcutBinding[];
  onUpdateShortcut: (actionId: ShortcutActionId, newCombo: string) => void;
  onResetDefaults: () => void;
  lastTriggeredAction: string | null;
}

export function ShortcutManagerView({
  shortcuts,
  onUpdateShortcut,
  onResetDefaults,
  lastTriggeredAction,
}: ShortcutManagerViewProps) {
  const [recordingId, setRecordingId] = useState<ShortcutActionId | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [safeTypingTest, setSafeTypingTest] = useState('');

  useEffect(() => {
    if (!recordingId) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (e.key === 'Escape') {
        setRecordingId(null);
        setFeedback(null);
        return;
      }

      const combo = keyboardEventToCombo({
        key: e.key,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        metaKey: e.metaKey,
      });

      if (!combo) return;

      const validation = validateShortcutCombo(combo, recordingId, shortcuts);
      if (!validation.valid) {
        setFeedback({
          type: 'error',
          message: validation.reason ?? 'Kombinasi tombol tidak valid.',
        });
        return;
      }

      onUpdateShortcut(recordingId, combo);
      setRecordingId(null);
      setFeedback({
        type: 'success',
        message: `Pintasan diperbarui menjadi ${combo}. Perubahan otomatis ikut terpaket ke file ZIP ekstensi Chrome/Brave.`,
      });
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [recordingId, shortcuts, onUpdateShortcut]);

  return (
    <div className="space-y-5 max-w-4xl">
      <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-lg p-5">
        <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h1 className="text-lg font-bold text-slate-900 dark:text-slate-100 tracking-tight">
              Pengaturan Pintasan Keyboard Kustom
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-2xl leading-relaxed">
              Percepat proses cropping ratusan screenshot di Google Photos tanpa menyentuh mouse. Pintasan kustom otomatis dimuat ke{' '}
              <code className="font-mono text-slate-700 dark:text-slate-300">manifest.json</code> dan{' '}
              <code className="font-mono text-slate-700 dark:text-slate-300">content.js</code> saat Anda mengunduh paket ekstensi.
            </p>
          </div>

          <button
            type="button"
            onClick={() => {
              setRecordingId(null);
              onResetDefaults();
              setFeedback({
                type: 'success',
                message: 'Semua pintasan dikembalikan ke pengaturan bawaan.',
              });
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Reset Bawaan</span>
          </button>
        </div>

        {feedback && (
          <div
            role={feedback.type === 'error' ? 'alert' : 'status'}
            className={`mt-4 flex items-center gap-2.5 rounded-md border px-3.5 py-2.5 text-xs ${
              feedback.type === 'error'
                ? 'border-red-200 dark:border-red-800/80 bg-red-50 dark:bg-red-950/45 text-red-900 dark:text-red-200'
                : 'border-emerald-200 dark:border-emerald-800/80 bg-emerald-50 dark:bg-emerald-950/45 text-emerald-900 dark:text-emerald-200'
            }`}
          >
            {feedback.type === 'error' ? (
              <AlertCircle className="h-4 w-4 text-red-600 dark:text-red-400 shrink-0" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />
            )}
            <span>{feedback.message}</span>
          </div>
        )}

        <div className="divide-y divide-slate-200 dark:divide-slate-800 mt-2">
          {shortcuts.map((item) => {
            const isRecording = recordingId === item.id;
            const defaultCombo = DEFAULT_SHORTCUTS.find((d) => d.id === item.id)?.combo ?? item.combo;
            return (
              <div
                key={item.id}
                className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
              >
                <div className="space-y-0.5">
                  <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">{item.label}</div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">{item.description}</p>
                  <div className="text-[11px] text-slate-400 dark:text-slate-500 font-mono pt-0.5">
                    Bawaan: {defaultCombo} · Cadangan Chrome MV3: {toChromeManifestShortcut(item.combo, item.id)}
                  </div>
                </div>

                <div className="flex items-center gap-2.5 shrink-0">
                  <kbd
                    data-testid={`shortcut-value-${item.id}`}
                    className={`min-w-[130px] text-center font-mono text-xs font-semibold px-3 py-2 rounded-md border ${
                      isRecording
                        ? 'border-[#1A73E8] dark:border-blue-500 bg-blue-50 dark:bg-blue-950/50 text-[#1558B0] dark:text-blue-300'
                        : 'border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 text-slate-800 dark:text-slate-100'
                    }`}
                  >
                    {isRecording ? 'Tekan tombol...' : item.combo}
                  </kbd>

                  <button
                    type="button"
                    onClick={() => {
                      setFeedback(null);
                      setRecordingId(isRecording ? null : item.id);
                    }}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
                      isRecording
                        ? 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                        : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 hover:border-[#1A73E8] dark:hover:border-blue-400 hover:text-[#1A73E8] dark:hover:text-blue-400'
                    }`}
                  >
                    <Keyboard className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{isRecording ? 'Batal (Esc)' : 'Rekam Pintasan'}</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Live Safety & Verification Box */}
      <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-lg p-5 grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="space-y-2">
          <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">Uji Keamanan Pengetikan</h2>
          <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
            Pintasan otomatis dinonaktifkan saat kursor berada di dalam kolom input teks agar Anda tetap bebas mengetik deskripsi foto secara manual tanpa memicu crop secara tidak sengaja.
          </p>
          <label htmlFor="shortcut-safe-textarea" className="sr-only">
            Kolom uji pengetikan aman
          </label>
          <textarea
            id="shortcut-safe-textarea"
            rows={2}
            value={safeTypingTest}
            onChange={(e) => setSafeTypingTest(e.target.value)}
            placeholder="Coba ketik di sini — pintasan keyboard tidak akan mengganggu..."
            className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#1A73E8]"
          />
        </div>

        <div className="space-y-2">
          <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">Sinkronisasi Chrome &amp; Brave</h2>
          <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
            Setelah memasang ekstensi, Anda dapat mengubah pintasan global kapan saja melalui halaman Opsi Ekstensi atau membuka alamat bawaan browser:
          </p>
          <div className="font-mono text-xs bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md px-3 py-2 text-slate-700 dark:text-slate-300 space-y-1">
            <div>chrome://extensions/shortcuts</div>
            <div>brave://extensions/shortcuts</div>
          </div>
          {lastTriggeredAction && (
            <div className="text-xs text-emerald-700 dark:text-emerald-400 font-medium pt-1">
              Pintasan terakhir terdeteksi: {lastTriggeredAction}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
