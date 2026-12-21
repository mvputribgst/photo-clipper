import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Crop,
  Info,
  Loader2,
  RotateCcw,
  SlidersHorizontal,
  ThumbsDown,
  Upload,
  FileText,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  CropBox,
  DetectionEngine,
  DetectionResult,
  ExtensionBadgeState,
  SampleScreenshot,
  SimulationPhase,
  StructuredError,
  WorkflowMode,
} from '../types';
import { SAMPLE_SCREENSHOTS } from '../data/samples';
import {
  CROP_FEEDBACK_TAGS,
  type CropFeedbackTag,
} from '../utils/cropFeedback';
import { parsePlatformHintFromFileName } from '../utils/filenameHint';
import { renderSampleToCanvas } from '../utils/sampleRenderer';
import { ExtensionIconBadge } from './ExtensionIconBadge';

export type FailureInjectionMode =
  | 'none'
  | 'info_timeout'
  | 'desc_locked'
  | 'crop_unavailable';

type DragHandleKind = 'nw' | 'ne' | 'sw' | 'se' | 'n' | 's' | 'e' | 'w' | 'move';

interface GooglePhotosSimulatorProps {
  selectedSample: SampleScreenshot;
  onSelectSample: (sample: SampleScreenshot) => void;
  uploadedImageUrl: string | null;
  uploadedFileName: string | null;
  onUploadFile: (file: File) => void;
  detectionEngine: DetectionEngine;
  onChangeEngine: (engine: DetectionEngine) => void;
  failureInjection: FailureInjectionMode;
  onChangeFailureInjection: (mode: FailureInjectionMode) => void;
  phase: SimulationPhase;
  failedStepIndex: number | null;
  infoPanelOpen: boolean;
  onToggleInfoPanel: () => void;
  editModeOpen: boolean;
  onToggleEditMode: () => void;
  descriptionText: string;
  onChangeDescriptionText: (val: string) => void;
  activeCropBox: CropBox;
  onChangeCropBox: (box: CropBox) => void;
  cropApplied: boolean;
  onApplyCropPreview: () => void;
  lastDetection: DetectionResult | null;
  lastError: StructuredError | null;
  badge: ExtensionBadgeState;
  cropShortcut: string;
  cropOnlyShortcut: string;
  onRunWorkflow: (mode: WorkflowMode, canvas: HTMLCanvasElement | null) => void;
  onSubmitCropFeedback: (payload: {
    extensionBox: CropBox;
    userBox: CropBox;
    tags: CropFeedbackTag[];
    note: string;
    canvas: HTMLCanvasElement | null;
  }) => { summary: string; iouPct: number } | null;
  onReset: () => void;
  onGoToLogs: () => void;
  onGoToShortcuts: () => void;
  onExportLogs: () => void;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
}

export function GooglePhotosSimulator({
  selectedSample,
  onSelectSample,
  uploadedImageUrl,
  uploadedFileName,
  onUploadFile,
  detectionEngine,
  onChangeEngine,
  failureInjection,
  onChangeFailureInjection,
  phase,
  failedStepIndex,
  infoPanelOpen,
  onToggleInfoPanel,
  editModeOpen,
  onToggleEditMode,
  descriptionText,
  onChangeDescriptionText,
  activeCropBox,
  onChangeCropBox,
  cropApplied,
  onApplyCropPreview,
  lastDetection,
  lastError,
  badge,
  cropShortcut,
  cropOnlyShortcut,
  onRunWorkflow,
  onSubmitCropFeedback,
  onReset,
  onGoToLogs,
  onGoToShortcuts,
  onExportLogs,
  canvasRef,
}: GooglePhotosSimulatorProps) {
  const [popupOpen, setPopupOpen] = useState(false);
  const [canvasReady, setCanvasReady] = useState(false);
  const [canvasDims, setCanvasDims] = useState({ width: 540, height: 960 });
  const [feedbackMode, setFeedbackMode] = useState(false);
  const [feedbackBaseBox, setFeedbackBaseBox] = useState<CropBox | null>(null);
  const [feedbackTags, setFeedbackTags] = useState<CropFeedbackTag[]>([]);
  const [feedbackNote, setFeedbackNote] = useState('');
  const [feedbackSaved, setFeedbackSaved] = useState<{ summary: string; iouPct: number } | null>(null);
  const [activeDrag, setActiveDrag] = useState<{
    handle: DragHandleKind;
    startClientX: number;
    startClientY: number;
    startBox: CropBox;
    rectW: number;
    rectH: number;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const overlayWrapperRef = useRef<HTMLDivElement>(null);

  const isBusy =
    phase === 'capturing' ||
    phase === 'detecting' ||
    phase === 'opening_info' ||
    phase === 'typing_description' ||
    phase === 'opening_edit' ||
    phase === 'dragging_crop';

  // Reset feedback mode whenever image changes or a new run starts/resets
  useEffect(() => {
    if (phase === 'idle' || phase === 'capturing' || phase === 'failed') {
      setFeedbackMode(false);
      setFeedbackBaseBox(null);
      setFeedbackTags([]);
      setFeedbackNote('');
      setFeedbackSaved(null);
    }
  }, [phase, selectedSample.id, uploadedImageUrl]);

  // Smooth interactive pointer drag for corner handles, edge handles, and moving crop box in feedback mode
  useEffect(() => {
    if (!activeDrag) return;

    const minSize = 0.08;
    const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

    const handlePointerMove = (e: PointerEvent) => {
      const dx = (e.clientX - activeDrag.startClientX) / Math.max(1, activeDrag.rectW);
      const dy = (e.clientY - activeDrag.startClientY) / Math.max(1, activeDrag.rectH);
      const s = activeDrag.startBox;
      let left = s.x;
      let top = s.y;
      let right = s.x + s.width;
      let bottom = s.y + s.height;

      if (activeDrag.handle === 'move') {
        const w = s.width;
        const h = s.height;
        left = clamp(s.x + dx, 0, 1 - w);
        top = clamp(s.y + dy, 0, 1 - h);
        right = left + w;
        bottom = top + h;
      } else {
        if (activeDrag.handle.includes('w')) {
          left = clamp(s.x + dx, 0, right - minSize);
        }
        if (activeDrag.handle.includes('e')) {
          right = clamp(s.x + s.width + dx, left + minSize, 1);
        }
        if (activeDrag.handle.includes('n')) {
          top = clamp(s.y + dy, 0, bottom - minSize);
        }
        if (activeDrag.handle.includes('s')) {
          bottom = clamp(s.y + s.height + dy, top + minSize, 1);
        }
      }

      onChangeCropBox({
        x: Number(left.toFixed(4)),
        y: Number(top.toFixed(4)),
        width: Number((right - left).toFixed(4)),
        height: Number((bottom - top).toFixed(4)),
      });
    };

    const handlePointerUp = () => {
      setActiveDrag(null);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };
  }, [activeDrag, onChangeCropBox]);

  const startHandleDrag = (handle: DragHandleKind) => (e: React.PointerEvent) => {
    if (!feedbackMode) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = overlayWrapperRef.current?.getBoundingClientRect();
    if (!rect || rect.width < 20 || rect.height < 20) return;
    setActiveDrag({
      handle,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startBox: { ...activeCropBox },
      rectW: rect.width,
      rectH: rect.height,
    });
  };

  const handleOpenFeedbackMode = () => {
    setFeedbackBaseBox({ ...activeCropBox });
    setFeedbackTags([]);
    setFeedbackNote('');
    setFeedbackSaved(null);
    setFeedbackMode(true);
  };

  const handleCancelFeedbackMode = () => {
    if (feedbackBaseBox) {
      onChangeCropBox(feedbackBaseBox);
    }
    setFeedbackMode(false);
    setFeedbackBaseBox(null);
  };

  const handleConfirmFeedback = () => {
    const baseBox = feedbackBaseBox ?? lastDetection?.cropBox ?? activeCropBox;
    const res = onSubmitCropFeedback({
      extensionBox: baseBox,
      userBox: activeCropBox,
      tags: feedbackTags,
      note: feedbackNote,
      canvas: canvasRef.current,
    });
    setFeedbackMode(false);
    setFeedbackBaseBox(null);
    if (res) {
      setFeedbackSaved(res);
    }
  };

  const toggleFeedbackTag = (tag: CropFeedbackTag) => {
    setFeedbackTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag],
    );
  };

  // Render active screenshot (built-in sample or uploaded image) to the simulator canvas
  useEffect(() => {
    let cancelled = false;
    const canvas = canvasRef.current;
    if (!canvas) return;

    setCanvasReady(false);

    if (uploadedImageUrl) {
      const img = new Image();
      img.onload = () => {
        if (cancelled) return;
        const maxSide = 960;
        const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.max(1, Math.round(img.naturalWidth * scale));
        const h = Math.max(1, Math.round(img.naturalHeight * scale));
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (ctx) {
          ctx.clearRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
        }
        setCanvasDims({ width: w, height: h });
        setCanvasReady(true);
      };
      img.src = uploadedImageUrl;
    } else {
      renderSampleToCanvas(selectedSample, canvas)
        .then((dims) => {
          if (cancelled) return;
          setCanvasDims(dims);
          setCanvasReady(true);
        })
        .catch(() => {
          if (!cancelled) setCanvasReady(true);
        });
    }

    return () => {
      cancelled = true;
    };
  }, [selectedSample, uploadedImageUrl, canvasRef]);

  const activeFileName = uploadedFileName ?? selectedSample.fileName;
  const activeFileHint = parsePlatformHintFromFileName(activeFileName, 'info_panel_text');
  const activeResLabel = uploadedImageUrl
    ? `${canvasDims.width} × ${canvasDims.height} px`
    : selectedSample.resolutionLabel;

  const pipelineSteps = [
    {
      index: 1,
      num: '01',
      label: 'Tangkap Foto Viewport',
      active: phase === 'capturing',
      failed: phase === 'failed' && failedStepIndex === 1,
      done:
        ['detecting', 'opening_info', 'typing_description', 'opening_edit', 'dragging_crop', 'completed'].includes(phase) ||
        (phase === 'failed' && failedStepIndex !== null && failedStepIndex > 1),
    },
    {
      index: 2,
      num: '02',
      label: 'Deteksi Akun & Batas Foto',
      active: phase === 'detecting',
      failed: phase === 'failed' && failedStepIndex === 2,
      done:
        ['opening_info', 'typing_description', 'opening_edit', 'dragging_crop', 'completed'].includes(phase) ||
        (phase === 'failed' && failedStepIndex !== null && failedStepIndex > 2),
    },
    {
      index: 3,
      num: '03',
      label: 'Tulis di Panel Info',
      active: phase === 'opening_info' || phase === 'typing_description',
      failed: phase === 'failed' && failedStepIndex === 3,
      done:
        ['opening_edit', 'dragging_crop', 'completed'].includes(phase) ||
        (phase === 'failed' && failedStepIndex !== null && failedStepIndex > 3),
    },
    {
      index: 4,
      num: '04',
      label: 'Geser Bingkai Edit → Crop',
      active: phase === 'opening_edit' || phase === 'dragging_crop',
      failed: phase === 'failed' && failedStepIndex === 4,
      done: phase === 'completed',
    },
  ];

  // Calculate clip-path when user clicks "Terapkan Potongan"
  const cropClipStyle = cropApplied
    ? {
        clipPath: `inset(${(activeCropBox.y * 100).toFixed(2)}% ${((1 - activeCropBox.x - activeCropBox.width) * 100).toFixed(2)}% ${((1 - activeCropBox.y - activeCropBox.height) * 100).toFixed(2)}% ${(activeCropBox.x * 100).toFixed(2)}%)`,
      }
    : undefined;

  return (
    <div className="space-y-5">
      {/* Control Toolbar: Sample Switcher, Upload, Engine & Failure Test */}
      <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3">
        <div className="flex flex-wrap lg:flex-nowrap items-center justify-between gap-3">
          <div className="min-w-0 max-w-full">
            <h1 className="text-base font-bold text-slate-900 dark:text-slate-100 tracking-tight">
              Simulator In-Place Google Photos
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 lg:truncate max-w-xl">
              Uji deteksi screenshot IG, FB, TikTok, X/Twitter, &amp; Tinder, deskripsi otomatis di panel Info, dan crop in-place.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 max-w-full lg:shrink-0">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onUploadFile(file);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Unggah Screenshot</span>
            </button>

            <button
              type="button"
              disabled={isBusy || !canvasReady}
              onClick={() => onRunWorkflow('crop_only', canvasRef.current)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-55 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              <Crop className="h-3.5 w-3.5 text-slate-600 dark:text-slate-400" aria-hidden="true" />
              <span>Crop Saja</span>
            </button>

            <button
              type="button"
              disabled={isBusy || !canvasReady}
              onClick={() => onRunWorkflow('crop_and_describe', canvasRef.current)}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#1A73E8] hover:bg-[#1558B0] disabled:opacity-55 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              {isBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Crop className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>Jalankan Crop &amp; Deskripsi</span>
              <kbd className="hidden sm:inline font-mono text-[11px] bg-white/15 px-1.5 py-0.5 rounded">
                {cropShortcut}
              </kbd>
            </button>
          </div>
        </div>

        {/* Sample Dropdown + Engine + Scenario Row */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-100 dark:border-slate-800 text-xs">
          <div className="flex flex-wrap items-center gap-3 max-w-full">
            <label className="inline-flex flex-wrap sm:flex-nowrap items-center gap-1.5 text-slate-600 dark:text-slate-400 max-w-full">
              <span className="whitespace-nowrap">Contoh:</span>
              <select
                aria-label="Pilih contoh screenshot"
                disabled={isBusy}
                value={uploadedImageUrl ? '__uploaded__' : selectedSample.id}
                onChange={(e) => {
                  const chosen = SAMPLE_SCREENSHOTS.find((s) => s.id === e.target.value);
                  if (chosen) onSelectSample(chosen);
                }}
                className="max-w-full min-w-[200px] border border-slate-300 dark:border-slate-700 rounded-md px-2.5 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-100 bg-white dark:bg-slate-900 focus:outline-none focus:border-[#1A73E8] disabled:opacity-55"
              >
                {uploadedImageUrl && (
                  <option value="__uploaded__">
                    Unggahan: {uploadedFileName ?? 'Screenshot pengguna'}
                  </option>
                )}
                <optgroup label="Screenshot Standar">
                  {SAMPLE_SCREENSHOTS.filter(
                    (s) => s.isSocialScreenshot && (!s.layoutVariant || s.layoutVariant === 'feed'),
                  ).map((sample) => (
                    <option key={sample.id} value={sample.id}>
                      {sample.label}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Kasus Sulit & Uji Gagal">
                  {SAMPLE_SCREENSHOTS.filter(
                    (s) => !s.isSocialScreenshot || (s.layoutVariant && s.layoutVariant !== 'feed'),
                  ).map((sample) => (
                    <option key={sample.id} value={sample.id}>
                      {sample.label}
                    </option>
                  ))}
                </optgroup>
              </select>
            </label>

            <label className="inline-flex flex-wrap sm:flex-nowrap items-center gap-1.5 text-slate-600 dark:text-slate-400 max-w-full">
              <span className="whitespace-nowrap">Mesin Deteksi:</span>
              <select
                aria-label="Pilih mesin deteksi"
                value={detectionEngine}
                onChange={(e) => onChangeEngine(e.target.value as DetectionEngine)}
                className="max-w-full min-w-0 border border-slate-300 dark:border-slate-700 rounded-md px-2 py-1.5 text-xs text-slate-800 dark:text-slate-100 bg-white dark:bg-slate-900 focus:outline-none focus:border-[#1A73E8]"
              >
                <option value="local">Lokal Offline (Piksel + OCR Username)</option>
                <option value="gemini">Gemini Vision (Server AI)</option>
              </select>
            </label>

            <label className="inline-flex flex-wrap sm:flex-nowrap items-center gap-1.5 text-slate-600 dark:text-slate-400 max-w-full">
              <span className="whitespace-nowrap">Skenario Uji:</span>
              <select
                aria-label="Pilih skenario pengujian kegagalan"
                value={failureInjection}
                onChange={(e) => onChangeFailureInjection(e.target.value as FailureInjectionMode)}
                className="max-w-full min-w-0 border border-slate-300 dark:border-slate-700 rounded-md px-2 py-1.5 text-xs text-slate-800 dark:text-slate-100 bg-white dark:bg-slate-900 focus:outline-none focus:border-[#1A73E8]"
              >
                <option value="none">Normal (Stabil)</option>
                <option value="info_timeout">Simulasi: Panel Info Timeout</option>
                <option value="desc_locked">Simulasi: Kolom Deskripsi Hanya-Baca</option>
                <option value="crop_unavailable">Simulasi: Editor Crop Tidak Tersedia</option>
              </select>
            </label>
          </div>
        </div>
      </div>

      {/* Clear Structured Failure Banner */}
      {lastError && (
        <div
          role="alert"
          data-testid="error-banner"
          className="bg-red-50 dark:bg-red-950/45 border border-red-200 dark:border-red-800/80 rounded-lg p-4 flex flex-col sm:flex-row sm:items-start justify-between gap-4"
        >
          <div className="flex items-start gap-3">
            <AlertCircle className="h-5 w-5 text-red-600 dark:text-red-400 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-red-900 dark:text-red-200">
                <span>{lastError.title}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono text-xs text-red-700 dark:text-red-300">{lastError.code}</span>
              </div>
              <p className="text-xs text-red-800 dark:text-red-300 leading-relaxed">{lastError.detail}</p>
              <p className="text-xs text-red-700 dark:text-red-300">
                <span className="font-semibold">Solusi:</span> {lastError.recovery}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onGoToLogs}
              className="px-3 py-1.5 text-xs font-medium text-red-800 dark:text-red-200 bg-white dark:bg-slate-900 border border-red-300 dark:border-red-800 rounded-md hover:bg-red-100/60 dark:hover:bg-red-950/70 transition-colors whitespace-nowrap"
            >
              Lihat Log Debug
            </button>
            <button
              type="button"
              onClick={onReset}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
            >
              Reset
            </button>
          </div>
        </div>
      )}

      {/* Simulated Chrome / Brave Browser Window hosting Google Photos */}
      <div className="rounded-lg border border-slate-300 dark:border-slate-700/80 overflow-hidden bg-[#111317] shadow-sm">
        {/* Browser Chrome Bar + Extension Status Indicator */}
        <div className="flex items-center justify-between gap-3 px-4 py-2.5 bg-[#1F232B] border-b border-slate-700/80">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <div className="hidden sm:flex items-center gap-1.5 shrink-0" aria-hidden="true">
              <span className="h-2.5 w-2.5 rounded-full bg-slate-600" />
              <span className="h-2.5 w-2.5 rounded-full bg-slate-600" />
              <span className="h-2.5 w-2.5 rounded-full bg-slate-600" />
            </div>
            <div className="flex-1 max-w-xl bg-[#14171D] border border-slate-700 rounded-md px-3 py-1 text-xs font-mono text-slate-300 truncate">
              https://photos.google.com/photo/AF1QipN8x2_{selectedSample.id}
            </div>
          </div>

          <ExtensionIconBadge
            badge={badge}
            isPopupOpen={popupOpen}
            onTogglePopup={() => setPopupOpen((v) => !v)}
            onRunFull={() => onRunWorkflow('crop_and_describe', canvasRef.current)}
            onRunCropOnly={() => onRunWorkflow('crop_only', canvasRef.current)}
            onRunDescribeOnly={() => onRunWorkflow('describe_only', canvasRef.current)}
            onExportLogs={onExportLogs}
            onOpenShortcuts={onGoToShortcuts}
            isBusy={isBusy}
            lastDescription={descriptionText}
            lastError={lastError}
            cropShortcut={cropShortcut}
            cropOnlyShortcut={cropOnlyShortcut}
          />
        </div>

        {/* Google Photos In-Place Top Bar */}
        <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5 bg-[#111317] border-b border-slate-800 text-slate-200">
          <div className="flex items-center gap-2 text-xs text-slate-300 min-w-0 max-w-full">
            <span className="font-semibold text-white whitespace-nowrap shrink-0">Google Photos</span>
            <span aria-hidden="true" className="text-slate-600 shrink-0">/</span>
            <span className="font-mono text-slate-400 truncate">{activeFileName}</span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 sm:shrink-0">
            <button
              type="button"
              onClick={onToggleEditMode}
              aria-pressed={editModeOpen}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                editModeOpen
                  ? 'bg-[#1A73E8] text-white'
                  : 'text-slate-300 hover:bg-slate-800'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Edit → Pangkas</span>
            </button>

            <button
              type="button"
              onClick={onToggleInfoPanel}
              aria-pressed={infoPanelOpen}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                infoPanelOpen
                  ? 'bg-slate-700 text-white'
                  : 'text-slate-300 hover:bg-slate-800'
              }`}
            >
              <Info className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Info (i)</span>
            </button>

            <button
              type="button"
              onClick={onReset}
              aria-label="Reset posisi crop dan deskripsi"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800 transition-colors whitespace-nowrap"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden md:inline">Reset</span>
            </button>
          </div>
        </div>

        {/* Google Photos Main Split: Photo/Crop Canvas + Info Panel */}
        <div className="grid grid-cols-1 lg:grid-cols-12 min-h-[470px]">
          {/* Photo Canvas & Native Crop Overlay */}
          <div
            className={`${
              infoPanelOpen ? 'lg:col-span-8' : 'lg:col-span-12'
            } relative flex flex-col items-center justify-center p-5 bg-[#0C0E12]`}
          >
            {/* Active stage announcement */}
            {isBusy && (
              <div className="mb-3 inline-flex items-center gap-2 px-3 py-1.5 rounded-md bg-slate-900/90 border border-slate-700 text-xs text-slate-200">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#60A5FA]" aria-hidden="true" />
                <span>
                  {phase === 'capturing' && 'Menangkap elemen foto aktif dari Google Photos...'}
                  {phase === 'detecting' && 'Mendeteksi platform, nama akun, & koordinat foto...'}
                  {phase === 'opening_info' && 'Membuka panel Info Google Photos...'}
                  {phase === 'typing_description' && 'Mengetikkan deskripsi ke kolom "Tambahkan deskripsi"...'}
                  {phase === 'opening_edit' && 'Membuka menu Edit → Pangkas (Crop)...'}
                  {phase === 'dragging_crop' && 'Menggeser keempat handle bingkai crop ke koordinat foto...'}
                </span>
              </div>
            )}

            {/* Canvas Wrapper with Crop Frame Overlay */}
            <div ref={overlayWrapperRef} className="relative inline-block max-h-[420px] select-none touch-none">
              <canvas
                ref={canvasRef}
                data-testid="google-photos-canvas"
                style={cropClipStyle}
                className="block max-h-[420px] w-auto max-w-full rounded-sm shadow-2xl transition-all duration-300"
              />

              {/* Native Google Photos Crop Frame Overlay */}
              {editModeOpen && !cropApplied && (
                <div
                  data-testid="crop-frame-overlay"
                  className={`absolute inset-0 ${feedbackMode ? 'pointer-events-auto' : 'pointer-events-none'}`}
                >
                  {/* Darkened exterior masks */}
                  <div
                    className={`absolute left-0 right-0 top-0 bg-black/65 pointer-events-none ${feedbackMode ? '' : 'transition-all duration-500 ease-out'}`}
                    style={{ height: `${activeCropBox.y * 100}%` }}
                  />
                  <div
                    className={`absolute left-0 right-0 bottom-0 bg-black/65 pointer-events-none ${feedbackMode ? '' : 'transition-all duration-500 ease-out'}`}
                    style={{ height: `${Math.max(0, (1 - activeCropBox.y - activeCropBox.height) * 100)}%` }}
                  />
                  <div
                    className={`absolute left-0 bg-black/65 pointer-events-none ${feedbackMode ? '' : 'transition-all duration-500 ease-out'}`}
                    style={{
                      top: `${activeCropBox.y * 100}%`,
                      height: `${activeCropBox.height * 100}%`,
                      width: `${activeCropBox.x * 100}%`,
                    }}
                  />
                  <div
                    className={`absolute right-0 bg-black/65 pointer-events-none ${feedbackMode ? '' : 'transition-all duration-500 ease-out'}`}
                    style={{
                      top: `${activeCropBox.y * 100}%`,
                      height: `${activeCropBox.height * 100}%`,
                      width: `${Math.max(0, (1 - activeCropBox.x - activeCropBox.width) * 100)}%`,
                    }}
                  />

                  {/* Original extension crop reference outline during manual user correction */}
                  {feedbackMode && feedbackBaseBox && (
                    <div
                      aria-hidden="true"
                      style={{
                        left: `${feedbackBaseBox.x * 100}%`,
                        top: `${feedbackBaseBox.y * 100}%`,
                        width: `${feedbackBaseBox.width * 100}%`,
                        height: `${feedbackBaseBox.height * 100}%`,
                      }}
                      className="absolute border border-dashed border-rose-400/90 pointer-events-none"
                    />
                  )}

                  {/* Active White/Blue (or Emerald during correction) Crop Box + Draggable Handles */}
                  <div
                    data-testid="crop-box-active"
                    onPointerDown={feedbackMode ? startHandleDrag('move') : undefined}
                    style={{
                      left: `${activeCropBox.x * 100}%`,
                      top: `${activeCropBox.y * 100}%`,
                      width: `${activeCropBox.width * 100}%`,
                      height: `${activeCropBox.height * 100}%`,
                    }}
                    className={`absolute border-2 ${
                      feedbackMode
                        ? 'border-emerald-400 shadow-[0_0_0_1px_rgba(16,185,129,0.85)] cursor-move'
                        : 'border-white shadow-[0_0_0_1px_rgba(26,115,232,0.75)] transition-all duration-500 ease-out'
                    }`}
                  >
                    {/* Rule of thirds gridlines */}
                    <div className="absolute inset-x-0 top-1/3 h-px bg-white/35 pointer-events-none" />
                    <div className="absolute inset-x-0 top-2/3 h-px bg-white/35 pointer-events-none" />
                    <div className="absolute inset-y-0 left-1/3 w-px bg-white/35 pointer-events-none" />
                    <div className="absolute inset-y-0 left-2/3 w-px bg-white/35 pointer-events-none" />

                    {/* Interactive edge drag zones in feedback mode */}
                    {feedbackMode && (
                      <>
                        <div
                          data-testid="crop-edge-n"
                          onPointerDown={startHandleDrag('n')}
                          className="absolute -top-2 left-3 right-3 h-4 cursor-ns-resize"
                        />
                        <div
                          data-testid="crop-edge-s"
                          onPointerDown={startHandleDrag('s')}
                          className="absolute -bottom-2 left-3 right-3 h-4 cursor-ns-resize"
                        />
                        <div
                          data-testid="crop-edge-w"
                          onPointerDown={startHandleDrag('w')}
                          className="absolute -left-2 top-3 bottom-3 w-4 cursor-ew-resize"
                        />
                        <div
                          data-testid="crop-edge-e"
                          onPointerDown={startHandleDrag('e')}
                          className="absolute -right-2 top-3 bottom-3 w-4 cursor-ew-resize"
                        />
                      </>
                    )}

                    {/* 4 Corner Handles */}
                    <span
                      data-testid="crop-handle-nw"
                      onPointerDown={feedbackMode ? startHandleDrag('nw') : undefined}
                      className={`absolute -top-2 -left-2 h-4 w-4 border-t-[3px] border-l-[3px] ${
                        feedbackMode ? 'border-emerald-400 cursor-nwse-resize' : 'border-[#60A5FA]'
                      }`}
                    />
                    <span
                      data-testid="crop-handle-ne"
                      onPointerDown={feedbackMode ? startHandleDrag('ne') : undefined}
                      className={`absolute -top-2 -right-2 h-4 w-4 border-t-[3px] border-r-[3px] ${
                        feedbackMode ? 'border-emerald-400 cursor-nesw-resize' : 'border-[#60A5FA]'
                      }`}
                    />
                    <span
                      data-testid="crop-handle-sw"
                      onPointerDown={feedbackMode ? startHandleDrag('sw') : undefined}
                      className={`absolute -bottom-2 -left-2 h-4 w-4 border-b-[3px] border-l-[3px] ${
                        feedbackMode ? 'border-emerald-400 cursor-nesw-resize' : 'border-[#60A5FA]'
                      }`}
                    />
                    <span
                      data-testid="crop-handle-se"
                      onPointerDown={feedbackMode ? startHandleDrag('se') : undefined}
                      className={`absolute -bottom-2 -right-2 h-4 w-4 border-b-[3px] border-r-[3px] ${
                        feedbackMode ? 'border-emerald-400 cursor-nwse-resize' : 'border-[#60A5FA]'
                      }`}
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Google Photos Editor Bottom Action Strip */}
            {editModeOpen && !feedbackMode && (
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5 text-xs">
                <span className="font-mono tabular-nums text-slate-400">
                  x:{Math.round(activeCropBox.x * 100)}% · y:{Math.round(activeCropBox.y * 100)}% · w:{Math.round(activeCropBox.width * 100)}% · h:{Math.round(activeCropBox.height * 100)}%
                </span>
                <button
                  type="button"
                  onClick={onApplyCropPreview}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#1A73E8] hover:bg-[#1558B0] text-white font-semibold transition-colors whitespace-nowrap"
                >
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{cropApplied ? 'Tampilkan Bingkai Asli' : 'Simpan Potongan (Pratinjau)'}</span>
                </button>
                {phase === 'completed' && !cropApplied && (
                  <button
                    type="button"
                    data-testid="dislike-crop-btn"
                    onClick={handleOpenFeedbackMode}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-700 bg-slate-900 hover:bg-slate-800 hover:border-rose-500/70 text-slate-200 hover:text-rose-200 font-medium transition-colors whitespace-nowrap"
                  >
                    <ThumbsDown className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
                    <span>Kurang Pas</span>
                  </button>
                )}
              </div>
            )}

            {/* Interactive Feedback Correction Bar */}
            {editModeOpen && feedbackMode && (
              <div
                data-testid="feedback-correction-panel"
                className="mt-4 w-full max-w-lg rounded-lg border border-emerald-500/50 bg-[#141821] p-3.5 text-xs text-slate-200 space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-semibold text-emerald-300">
                      Perbaiki posisi crop yang seharusnya
                    </div>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Geser sudut, sisi, atau kotak hijau (garis merah putus-putus = hasil ekstensi).
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleCancelFeedbackMode}
                    aria-label="Batalkan mode perbaikan crop"
                    className="p-1 text-slate-400 hover:text-white rounded"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>

                {/* Live delta preview */}
                {feedbackBaseBox && (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono tabular-nums text-slate-300 bg-slate-900/80 border border-slate-800 rounded px-2.5 py-1.5">
                    <span>
                      Atas: {((activeCropBox.y - feedbackBaseBox.y) * 100 >= 0 ? '+' : '')}
                      {((activeCropBox.y - feedbackBaseBox.y) * 100).toFixed(1)}%
                    </span>
                    <span>
                      Bawah: {((feedbackBaseBox.y + feedbackBaseBox.height - (activeCropBox.y + activeCropBox.height)) * 100 >= 0 ? '+' : '')}
                      {((feedbackBaseBox.y + feedbackBaseBox.height - (activeCropBox.y + activeCropBox.height)) * 100).toFixed(1)}%
                    </span>
                    <span>
                      Kiri: {((activeCropBox.x - feedbackBaseBox.x) * 100 >= 0 ? '+' : '')}
                      {((activeCropBox.x - feedbackBaseBox.x) * 100).toFixed(1)}%
                    </span>
                    <span>
                      Kanan: {((feedbackBaseBox.x + feedbackBaseBox.width - (activeCropBox.x + activeCropBox.width)) * 100 >= 0 ? '+' : '')}
                      {((feedbackBaseBox.x + feedbackBaseBox.width - (activeCropBox.x + activeCropBox.width)) * 100).toFixed(1)}%
                    </span>
                  </div>
                )}

                {/* Quick Issue Tags */}
                <div className="flex flex-wrap gap-1.5" role="group" aria-label="Pilih alasan koreksi crop">
                  {CROP_FEEDBACK_TAGS.map((tag) => {
                    const selected = feedbackTags.includes(tag.id);
                    return (
                      <button
                        key={tag.id}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => toggleFeedbackTag(tag.id)}
                        className={`px-2 py-1 rounded text-[11px] font-medium border transition-colors ${
                          selected
                            ? 'bg-rose-500/20 border-rose-400 text-rose-200'
                            : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-slate-500'
                        }`}
                      >
                        {tag.label}
                      </button>
                    );
                  })}
                </div>

                {/* Optional note + Submit/Cancel */}
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    aria-label="Catatan koreksi crop (opsional)"
                    value={feedbackNote}
                    onChange={(e) => setFeedbackNote(e.target.value)}
                    placeholder="Catatan singkat (opsional)..."
                    className="flex-1 min-w-0 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-400"
                  />
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={handleCancelFeedbackMode}
                      className="px-3 py-1.5 rounded-md border border-slate-700 text-slate-300 hover:bg-slate-800 font-medium whitespace-nowrap"
                    >
                      Batal
                    </button>
                    <button
                      type="button"
                      data-testid="submit-feedback-btn"
                      onClick={handleConfirmFeedback}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white font-semibold whitespace-nowrap"
                    >
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Selesai &amp; Catat Koreksi</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Confirmation Strip After Feedback Saved */}
            {feedbackSaved && !feedbackMode && (
              <div
                role="status"
                data-testid="feedback-saved-banner"
                className="mt-3 w-full max-w-lg rounded-md border border-emerald-500/40 bg-emerald-950/50 px-3 py-2 text-[11px] text-emerald-200 flex flex-wrap items-center justify-between gap-2"
              >
                <span className="leading-snug">{feedbackSaved.summary}</span>
                <button
                  type="button"
                  onClick={onGoToLogs}
                  className="font-semibold text-emerald-300 hover:text-white underline whitespace-nowrap"
                >
                  Lihat di Log
                </button>
              </div>
            )}
          </div>

          {/* Google Photos Right Info Panel (In-Place Description Field) */}
          {infoPanelOpen && (
            <aside
              aria-label="Panel Info Google Photos"
              data-testid="google-photos-info-panel"
              className="lg:col-span-4 bg-white dark:bg-[#161B22] border-t lg:border-t-0 lg:border-l border-slate-200 dark:border-slate-800 p-5 flex flex-col justify-between text-slate-900 dark:text-slate-100"
            >
              <div className="space-y-5">
                <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-800">
                  <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">Info</h2>
                  <span className="text-xs text-slate-500 dark:text-slate-400">Panel Google Photos</span>
                </div>

                {/* Native "Tambahkan deskripsi" textarea */}
                <div className="space-y-1.5">
                  <label
                    htmlFor="gp-description-input"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                  >
                    Tambahkan deskripsi
                  </label>
                  <textarea
                    id="gp-description-input"
                    aria-label="Tambahkan deskripsi"
                    placeholder="Tambahkan deskripsi"
                    rows={3}
                    value={descriptionText}
                    onChange={(e) => onChangeDescriptionText(e.target.value)}
                    className={`w-full rounded-md border px-3 py-2 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none transition-colors ${
                      phase === 'typing_description'
                        ? 'border-[#1A73E8] ring-2 ring-[#1A73E8]/20 bg-blue-50/40 dark:bg-blue-950/30'
                        : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0D1117] focus:border-[#1A73E8]'
                    }`}
                  />
                  <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                    <span>
                      {phase === 'typing_description'
                        ? 'Mengetik otomatis ke Google Photos...'
                        : descriptionText
                          ? 'Tersimpan otomatis di panel Info'
                          : 'Format: Instagram @user, TikTok @user, X @user, Facebook: Nama, atau Tinder: Nama'}
                    </span>
                  </div>
                </div>

                {/* Detected Result Details */}
                {lastDetection && (
                  <div className="space-y-2.5 pt-3 border-t border-slate-200 dark:border-slate-800">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-200">
                      {lastDetection.engineUsed === 'gemini' ? (
                        <Sparkles className="h-3.5 w-3.5 text-[#1A73E8] dark:text-blue-400" aria-hidden="true" />
                      ) : (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                      )}
                      <span>Hasil Deteksi Otomatis</span>
                    </div>

                    <dl className="grid grid-cols-2 gap-y-2 text-xs">
                      <dt className="text-slate-500 dark:text-slate-400">Platform</dt>
                      <dd className="font-medium text-slate-900 dark:text-slate-100 text-right capitalize">
                        {lastDetection.platform}
                      </dd>

                      <dt className="text-slate-500 dark:text-slate-400">Akun Terbaca</dt>
                      <dd className="font-mono text-slate-900 dark:text-slate-100 text-right truncate">
                        {lastDetection.accountName}
                      </dd>

                      <dt className="text-slate-500 dark:text-slate-400">Akurasi Deteksi</dt>
                      <dd className="font-mono tabular-nums text-slate-900 dark:text-slate-100 text-right">
                        {Math.round(lastDetection.confidence * 100)}%
                      </dd>

                      <dt className="text-slate-500 dark:text-slate-400">Koordinat Foto</dt>
                      <dd className="font-mono tabular-nums text-slate-900 dark:text-slate-100 text-right">
                        {Math.round(lastDetection.cropBox.x * 100)}%, {Math.round(lastDetection.cropBox.y * 100)}% ({Math.round(lastDetection.cropBox.width * 100)}×{Math.round(lastDetection.cropBox.height * 100)}%)
                      </dd>
                    </dl>

                    <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed pt-1">
                      {lastDetection.reasoning}
                    </p>
                  </div>
                )}

                {/* Photo Technical Details */}
                <div className="space-y-2 pt-3 border-t border-slate-200 dark:border-slate-800 text-xs">
                  <div className="font-semibold text-slate-800 dark:text-slate-200">Detail Foto</div>
                  <div className="flex justify-between gap-2 text-slate-600 dark:text-slate-400">
                    <span>Nama file</span>
                    <span className="font-mono text-slate-900 dark:text-slate-200 truncate max-w-[180px]" title={activeFileName}>
                      {activeFileName}
                    </span>
                  </div>
                  {activeFileHint && (activeFileHint.platformHint !== 'unknown' || activeFileHint.appLabel) && (
                    <div className="flex justify-between gap-2 text-slate-600 dark:text-slate-400">
                      <span>Clue aplikasi</span>
                      <span
                        data-testid="filename-app-clue"
                        className="font-medium text-[#1558B0] dark:text-blue-400 text-right truncate max-w-[180px]"
                      >
                        {activeFileHint.appLabel || activeFileHint.platformHint}
                        {activeFileHint.isScreenshot ? ' (Screenshot)' : ''}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between gap-2 text-slate-600 dark:text-slate-400">
                    <span>Dimensi</span>
                    <span className="font-mono tabular-nums text-slate-900 dark:text-slate-200">{activeResLabel}</span>
                  </div>
                </div>
              </div>

              <div className="pt-4 mt-4 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <button
                  type="button"
                  onClick={onGoToLogs}
                  className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300 hover:text-[#1A73E8] dark:hover:text-blue-400 font-medium"
                >
                  <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Buka Log Aktivitas</span>
                </button>
                <span className="font-mono tabular-nums">In-Place Mode</span>
              </div>
            </aside>
          )}
        </div>
      </div>

      {/* 4-Step In-Place Pipeline Status Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {pipelineSteps.map((step) => (
          <div
            key={step.num}
            className={`rounded-lg border px-4 py-3 transition-colors ${
              step.failed
                ? 'border-red-300 dark:border-red-800/80 bg-red-50/50 dark:bg-red-950/35'
                : step.active
                  ? 'border-[#1A73E8] dark:border-blue-500 bg-blue-50/40 dark:bg-blue-950/35'
                  : step.done
                    ? 'border-emerald-200 dark:border-emerald-800/80 bg-white dark:bg-[#111827]'
                    : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827]'
            }`}
          >
            <div className="flex items-center justify-between text-xs mb-1">
              <span className="font-mono tabular-nums text-slate-400 dark:text-slate-500">{step.num}</span>
              <span
                className={`font-medium ${
                  step.failed
                    ? 'text-red-700 dark:text-red-400'
                    : step.active
                      ? 'text-[#1A73E8] dark:text-blue-400'
                      : step.done
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-slate-400 dark:text-slate-500'
                }`}
              >
                {step.failed ? 'Gagal' : step.active ? 'Berjalan' : step.done ? 'Selesai' : 'Menunggu'}
              </span>
            </div>
            <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">{step.label}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
