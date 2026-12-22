import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Crop,
  Download,
  FileText,
  FolderArchive,
  Keyboard,
  Loader2,
  Menu,
  Monitor,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Sun,
  X,
} from 'lucide-react';
import type {
  ActivityLogEntry,
  CropBox,
  DetectionEngine,
  DetectionResult,
  ExtensionBadgeState,
  SampleScreenshot,
  ShortcutActionId,
  ShortcutBinding,
  SimulationPhase,
  StructuredError,
  WorkflowMode,
} from './types';
import { SAMPLE_SCREENSHOTS } from './data/samples';
import { detectPhotoBoundsFromRGBA, refineCropBoxOnOriginalRGBA } from './utils/cropEngine';
import {
  computeCropFeedbackAnalysis,
  renderComparisonThumbnailDataUrl,
  type CropFeedbackTag,
  type CropStageTrace,
} from './utils/cropFeedback';
import { parsePlatformHintFromFileName } from './utils/filenameHint';
import { detectUsernameLocallyFromCanvas } from './utils/localOcrBrowser';
import {
  createStructuredError,
  formatPhotoDescription,
  getBadgeState,
  validateCropBox,
} from './utils/formatter';
import {
  createLogEntry,
  exportLogsAsJson,
  exportLogsAsText,
  loadSavedLogs,
  parseImportedLogsJson,
  saveLogs,
} from './utils/logger';
import {
  DEFAULT_SHORTCUTS,
  loadSavedShortcuts,
  matchShortcutEvent,
  saveShortcuts,
} from './utils/shortcuts';
import {
  getThemeModeLabel,
  loadSidebarCollapsed,
  loadThemeMode,
  nextThemeMode,
  resolveEffectiveTheme,
  saveSidebarCollapsed,
  saveThemeMode,
  type ThemeMode,
} from './utils/uiPreferences';
import {
  GooglePhotosSimulator,
  type FailureInjectionMode,
} from './components/GooglePhotosSimulator';
import { ShortcutManagerView } from './components/ShortcutManagerView';
import { DebugLogView } from './components/DebugLogView';
import { ExtensionPackageView } from './components/ExtensionPackageView';

type ActiveTab = 'simulator' | 'shortcuts' | 'logs' | 'package';

const FULL_FRAME_BOX: CropBox = { x: 0, y: 0, width: 1, height: 1 };

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function triggerFileDownload(filename: string, content: BlobPart, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('simulator');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // Simulator state
  const [selectedSample, setSelectedSample] = useState<SampleScreenshot>(SAMPLE_SCREENSHOTS[0]);
  const [uploadedImageUrl, setUploadedImageUrl] = useState<string | null>(null);
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const [detectionEngine, setDetectionEngine] = useState<DetectionEngine>('local');
  const [failureInjection, setFailureInjection] = useState<FailureInjectionMode>('none');

  const [phase, setPhase] = useState<SimulationPhase>('idle');
  const [failedStepIndex, setFailedStepIndex] = useState<number | null>(null);
  const [infoPanelOpen, setInfoPanelOpen] = useState(true);
  const [editModeOpen, setEditModeOpen] = useState(false);
  const [descriptionText, setDescriptionText] = useState('');
  const [activeCropBox, setActiveCropBox] = useState<CropBox>(FULL_FRAME_BOX);
  const [cropApplied, setCropApplied] = useState(false);
  const [lastDetection, setLastDetection] = useState<DetectionResult | null>(null);
  const [lastError, setLastError] = useState<StructuredError | null>(null);
  const [badge, setBadge] = useState<ExtensionBadgeState>(() => getBadgeState('idle'));

  // Persistent shortcuts & logs
  const [shortcuts, setShortcuts] = useState<ShortcutBinding[]>(() => loadSavedShortcuts());
  const [lastTriggeredAction, setLastTriggeredAction] = useState<string | null>(null);
  const [logs, setLogs] = useState<ActivityLogEntry[]>(() => {
    const existing = loadSavedLogs();
    if (existing.length > 0) return existing;
    return [
      createLogEntry({
        level: 'INFO',
        stage: 'INIT',
        message: 'PhotoClipper siap. Pilih contoh screenshot atau unggah gambar lalu jalankan Crop & Deskripsi.',
      }),
    ];
  });

  // Theme & collapsible sidebar preferences
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => loadThemeMode());
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => loadSidebarCollapsed());

  // Download state
  const [isDownloadingZip, setIsDownloadingZip] = useState(false);
  const [downloadNotice, setDownloadNotice] = useState<string | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const runCounterRef = useRef(0);
  const lastRunTraceRef = useRef<{
    stageTrace: CropStageTrace;
    origBgRgb?: [number, number, number];
    theme?: 'dark' | 'light';
    mode: WorkflowMode;
    fileName: string;
    sourceApp?: string;
    platform?: string;
    engine: DetectionEngine;
    confidence?: number;
  } | null>(null);

  // Sync theme mode with <html class="dark"> and system preference listener
  useEffect(() => {
    saveThemeMode(themeMode);
    if (typeof window === 'undefined') return;
    const mql = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const effective = resolveEffectiveTheme(themeMode, mql.matches);
      document.documentElement.classList.toggle('dark', effective === 'dark');
    };
    apply();
    if (themeMode !== 'system') return;
    mql.addEventListener('change', apply);
    return () => mql.removeEventListener('change', apply);
  }, [themeMode]);

  useEffect(() => {
    saveSidebarCollapsed(sidebarCollapsed);
  }, [sidebarCollapsed]);

  // Persist logs & shortcuts
  useEffect(() => {
    saveLogs(logs);
  }, [logs]);

  useEffect(() => {
    saveShortcuts(shortcuts);
  }, [shortcuts]);

  // Clean up object URL on unmount
  useEffect(() => {
    return () => {
      if (uploadedImageUrl) URL.revokeObjectURL(uploadedImageUrl);
    };
  }, [uploadedImageUrl]);

  const addLog = useCallback(
    (entry: Parameters<typeof createLogEntry>[0]) => {
      setLogs((prev) => [createLogEntry(entry), ...prev]);
    },
    [],
  );

  const handleReset = useCallback(() => {
    runCounterRef.current += 1;
    setPhase('idle');
    setFailedStepIndex(null);
    setEditModeOpen(false);
    setDescriptionText('');
    setActiveCropBox(FULL_FRAME_BOX);
    setCropApplied(false);
    setLastDetection(null);
    setLastError(null);
    setBadge(getBadgeState('idle'));
    addLog({
      level: 'INFO',
      stage: 'CROP_EDITOR',
      message: 'Status editor crop, deskripsi, dan badge ekstensi dikembalikan ke kondisi awal.',
    });
  }, [addLog]);

  const handleSelectSample = useCallback(
    (sample: SampleScreenshot) => {
      if (uploadedImageUrl) {
        URL.revokeObjectURL(uploadedImageUrl);
        setUploadedImageUrl(null);
        setUploadedFileName(null);
      }
      setSelectedSample(sample);
      setPhase('idle');
      setFailedStepIndex(null);
      setEditModeOpen(false);
      setDescriptionText('');
      setActiveCropBox(FULL_FRAME_BOX);
      setCropApplied(false);
      setLastDetection(null);
      setLastError(null);
      setBadge(getBadgeState('idle'));
      addLog({
        level: 'INFO',
        stage: 'CAPTURE',
        message: `Membuka contoh foto: ${sample.label} (${sample.fileName})`,
      });
    },
    [uploadedImageUrl, addLog],
  );

  const handleUploadFile = useCallback(
    (file: File) => {
      if (uploadedImageUrl) URL.revokeObjectURL(uploadedImageUrl);
      const url = URL.createObjectURL(file);
      setUploadedImageUrl(url);
      setUploadedFileName(file.name);
      // Automatically switch to Gemini Vision for uploaded real screenshots so @username is read accurately
      setDetectionEngine('gemini');
      setPhase('idle');
      setFailedStepIndex(null);
      setEditModeOpen(false);
      setDescriptionText('');
      setActiveCropBox(FULL_FRAME_BOX);
      setCropApplied(false);
      setLastDetection(null);
      setLastError(null);
      setBadge(getBadgeState('idle'));
      addLog({
        level: 'INFO',
        stage: 'CAPTURE',
        message: `Mengunggah screenshot pengguna: ${file.name} (${Math.round(file.size / 1024)} KB). Mesin deteksi disetel ke Gemini Vision.`,
      });
    },
    [uploadedImageUrl, addLog],
  );

  const handleExportJson = useCallback(() => {
    const json = exportLogsAsJson(logs, {
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown',
      activeEngine: detectionEngine,
      shortcuts,
    });
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    triggerFileDownload(`photoclipper-logs-${stamp}.json`, json, 'application/json');
    addLog({
      level: 'INFO',
      stage: 'EXPORT',
      message: `Mengekspor ${logs.length} entri log aktivitas ke format JSON.`,
    });
  }, [logs, detectionEngine, shortcuts, addLog]);

  const handleExportText = useCallback(() => {
    const txt = exportLogsAsText(logs);
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    triggerFileDownload(`photoclipper-logs-${stamp}.log`, txt, 'text/plain;charset=utf-8');
    addLog({
      level: 'INFO',
      stage: 'EXPORT',
      message: `Mengekspor ${logs.length} entri log aktivitas ke format .log.`,
    });
  }, [logs, addLog]);

  const handleCopyLogs = useCallback(() => {
    const txt = exportLogsAsText(logs);
    navigator.clipboard?.writeText(txt);
    addLog({
      level: 'INFO',
      stage: 'EXPORT',
      message: 'Log aktivitas disalin ke clipboard.',
    });
  }, [logs, addLog]);

  const handleClearLogs = useCallback(() => {
    setLogs([]);
  }, []);

  const handleImportLogsJson = useCallback(
    (rawJson: string, fileName: string) => {
      const parsed = parseImportedLogsJson(rawJson);
      if (!parsed.ok) {
        return { ok: false, message: parsed.error };
      }
      setLogs(parsed.logs);
      return {
        ok: true,
        message: `Berhasil memuat ${parsed.logs.length} entri log dari "${fileName}".`,
      };
    },
    [],
  );

  const handleDownloadZip = useCallback(async () => {
    setIsDownloadingZip(true);
    setDownloadNotice(null);
    try {
      const resp = await fetch('/api/extension/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shortcuts,
          apiBaseUrl: window.location.origin,
        }),
      });
      if (!resp.ok) {
        throw new Error(`Gagal mengunduh ZIP ekstensi (HTTP ${resp.status})`);
      }
      const blob = await resp.blob();
      triggerFileDownload('photoclipper-extension.zip', blob, 'application/zip');
      setDownloadNotice('File photoclipper-extension.zip berhasil diunduh.');
      addLog({
        level: 'SUCCESS',
        stage: 'EXPORT',
        message: 'Paket ekstensi Chrome/Brave MV3 (.zip) berhasil dibundel dan diunduh dengan pintasan kustom terbaru.',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal membuat paket ekstensi.';
      setDownloadNotice(msg);
      addLog({
        level: 'ERROR',
        stage: 'EXPORT',
        errorCode: 'ERR_NETWORK_API',
        message: msg,
      });
    } finally {
      setIsDownloadingZip(false);
    }
  }, [shortcuts, addLog]);

  /**
   * Executes the complete Google Photos In-Place workflow (with real canvas pixel analysis
   * or server-side Gemini Vision, real Info panel description typing, real Edit -> Crop handle drag,
   * live extension icon badge status, and clear structured failure handling).
   */
  const runWorkflow = useCallback(
    async (mode: WorkflowMode, canvas: HTMLCanvasElement | null) => {
      const runId = ++runCounterRef.current;
      const startedAt = performance.now();

      const stageToStepIdx = (stage: ActivityLogEntry['stage']): number => {
        if (stage === 'CAPTURE') return 1;
        if (stage === 'DETECT') return 2;
        if (stage === 'INFO_PANEL' || stage === 'DESCRIPTION') return 3;
        return 4;
      };

      const failWith = (error: StructuredError, stage: ActivityLogEntry['stage'] = 'DETECT') => {
        if (runCounterRef.current !== runId) return;
        setPhase('failed');
        setFailedStepIndex(stageToStepIdx(stage));
        setLastError(error);
        setBadge(getBadgeState('error', `${error.title} (${error.code})`));
        addLog({
          level: 'ERROR',
          stage,
          errorCode: error.code,
          durationMs: Math.round(performance.now() - startedAt),
          message: `${error.title} — ${error.detail}`,
          details: { recovery: error.recovery },
        });
      };

      setLastError(null);
      setFailedStepIndex(null);
      setCropApplied(false);
      setEditModeOpen(false);
      setActiveCropBox(FULL_FRAME_BOX);
      setPhase('capturing');
      setBadge(getBadgeState('scanning', 'Menangkap gambar dari viewport Google Photos...'));

      const modeLabel =
        mode === 'crop_and_describe'
          ? 'Crop & Deskripsi Otomatis'
          : mode === 'crop_only'
            ? 'Crop Saja (Semua Aplikasi)'
            : 'Isi Deskripsi Saja';

      addLog({
        level: 'STEP',
        stage: 'CAPTURE',
        message: `Memulai alur ${modeLabel} (mesin: ${detectionEngine}).`,
      });

      if (!canvas || canvas.width < 40 || canvas.height < 40) {
        failWith(createStructuredError('ERR_NO_PHOTO_ELEMENT'), 'CAPTURE');
        return;
      }

      await sleep(220);
      if (runCounterRef.current !== runId) return;

      // Step 2: Detect platform, account name, and crop box (using Info panel filename clue if available)
      setPhase('detecting');
      const detectStart = performance.now();
      let detection: DetectionResult | null = null;
      const activeFileName = uploadedFileName ?? selectedSample.fileName;
      const fileNameHint = parsePlatformHintFromFileName(activeFileName, 'info_panel_text');

      if (fileNameHint && (fileNameHint.platformHint !== 'unknown' || fileNameHint.appLabel)) {
        addLog({
          level: 'INFO',
          stage: 'INFO_PANEL',
          message: `Clue nama file panel Info: "${fileNameHint.fileName}" → ${fileNameHint.appLabel || fileNameHint.platformHint}${fileNameHint.isScreenshot ? ' (Screenshot)' : fileNameHint.isCameraPhoto ? ' (Foto Kamera)' : ''}.`,
          details: { fileNameHint },
        });
      }

      const runLocalPixelFallback = (): CropBox | null => {
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return null;
        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const scan = detectPhotoBoundsFromRGBA(imgData.data, canvas.width, canvas.height);
        const check = validateCropBox(scan.cropBox);
        return check.valid ? check.clamped : null;
      };

      if (detectionEngine === 'gemini') {
        try {
          const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
          const base64 = dataUrl.split(',')[1] ?? '';
          const resp = await fetch('/api/analyze-screenshot', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              imageBase64: base64,
              mimeType: 'image/jpeg',
              mode,
              fileNameHint: fileNameHint ?? undefined,
            }),
          });
          const json = await resp.json();
          if (!resp.ok) {
            failWith(
              createStructuredError(
                json.code || 'ERR_NETWORK_API',
                json.error || `Server analisis mengembalikan status ${resp.status}`,
              ),
              'DETECT',
            );
            return;
          }

          if (mode === 'describe_only' && json.platform === 'unknown') {
            failWith(
              createStructuredError('ERR_NOT_SOCIAL_SCREENSHOT', json.reasoning),
              'DETECT',
            );
            return;
          }

          let formattedDescription = '';
          let cleanAccount = json.accountName ?? '';
          if (mode !== 'crop_only' && json.platform !== 'unknown') {
            const descCheck = formatPhotoDescription(json.platform, json.accountName ?? '');
            if (descCheck.ok) {
              formattedDescription = descCheck.text;
              cleanAccount = descCheck.cleanAccount;
            } else if (mode === 'describe_only') {
              failWith(descCheck.error, 'DETECT');
              return;
            }
          } else if (mode === 'describe_only') {
            failWith(
              createStructuredError('ERR_USERNAME_NOT_FOUND', json.reasoning),
              'DETECT',
            );
            return;
          }

          let rawDetectedBox: CropBox | null = null;
          let resolvedBox: CropBox | null = null;
          if (json.cropBox) {
            const boxCheck = validateCropBox(json.cropBox);
            if (boxCheck.valid) {
              rawDetectedBox = { ...boxCheck.clamped };
              resolvedBox = boxCheck.clamped;
            }
          }
          if (!resolvedBox && !json.alreadyClean && mode !== 'describe_only') {
            resolvedBox = runLocalPixelFallback();
            if (resolvedBox) rawDetectedBox = { ...resolvedBox };
          }

          // Pillar 1: Pre-drag clean-image boundary snapping on the original canvas RGBA
          let afterPreSnapBox: CropBox | null = null;
          if (resolvedBox && mode !== 'describe_only') {
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            if (ctx) {
              const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
              const localHint = detectPhotoBoundsFromRGBA(imgData.data, canvas.width, canvas.height);
              const preSnap = refineCropBoxOnOriginalRGBA(imgData.data, canvas.width, canvas.height, resolvedBox, {
                origBgRgb: localHint.bgRgb,
                localCropBox: localHint.isSocialScreenshot || localHint.hasTrimmableBorder ? localHint.cropBox : null,
              });
              if (preSnap.refined) {
                resolvedBox = preSnap.cropBox;
                afterPreSnapBox = { ...preSnap.cropBox };
                addLog({
                  level: 'STEP',
                  stage: 'DETECT',
                  message: preSnap.reasoning,
                  details: { snappedEdges: preSnap.snappedEdges, commentPillSnapped: preSnap.commentPillSnapped, deltas: preSnap.deltas },
                });
              }
            }
          }

          const resolvedPlatform =
            json.platform === 'instagram' ||
            json.platform === 'facebook' ||
            json.platform === 'tiktok' ||
            json.platform === 'twitter' ||
            json.platform === 'tinder'
              ? json.platform
              : 'unknown';

          lastRunTraceRef.current = {
            stageTrace: {
              rawGeminiBox: rawDetectedBox,
              rawDetectionBox: rawDetectedBox,
              afterPreSnapBox: afterPreSnapBox ?? resolvedBox,
              finalTargetBox: resolvedBox ?? FULL_FRAME_BOX,
              pass1ActualBox: resolvedBox ?? FULL_FRAME_BOX,
            },
            mode,
            fileName: activeFileName,
            sourceApp: fileNameHint?.appLabel || resolvedPlatform,
            platform: resolvedPlatform,
            engine: 'gemini',
            confidence: json.confidence ?? 0.92,
          };

          detection = {
            platform: resolvedPlatform,
            accountName: cleanAccount || '(tanpa username · prosedur foto biasa)',
            formattedDescription,
            cropBox: resolvedBox ?? FULL_FRAME_BOX,
            confidence: json.confidence ?? 0.92,
            engineUsed: 'gemini',
            reasoning: json.reasoning ?? 'Terdeteksi akurat melalui Gemini Vision.',
          };
        } catch (err) {
          failWith(
            createStructuredError(
              'ERR_NETWORK_API',
              err instanceof Error ? err.message : 'Koneksi ke endpoint analisis gagal.',
            ),
            'DETECT',
          );
          return;
        }
      } else {
        // Local deterministic pixel-band scan directly on the real canvas RGBA buffer
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          failWith(createStructuredError('ERR_NO_PHOTO_ELEMENT'), 'DETECT');
          return;
        }
        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const localScan = detectPhotoBoundsFromRGBA(imgData.data, canvas.width, canvas.height);

        await sleep(260);
        if (runCounterRef.current !== runId) return;

        if (mode === 'describe_only' && !localScan.isSocialScreenshot) {
          failWith(
            createStructuredError('ERR_NOT_SOCIAL_SCREENSHOT', localScan.reasoning),
            'DETECT',
          );
          return;
        }

        const boxCheck = validateCropBox(localScan.cropBox);
        const rawLocalBox = boxCheck.valid ? { ...boxCheck.clamped } : FULL_FRAME_BOX;
        let resolvedLocalBox = rawLocalBox;
        let afterPreSnapLocalBox: CropBox | null = null;
        if (boxCheck.valid && mode !== 'describe_only') {
          const preSnap = refineCropBoxOnOriginalRGBA(imgData.data, canvas.width, canvas.height, resolvedLocalBox, {
            origBgRgb: localScan.bgRgb,
          });
          if (preSnap.refined) {
            resolvedLocalBox = preSnap.cropBox;
            afterPreSnapLocalBox = { ...preSnap.cropBox };
            addLog({
              level: 'STEP',
              stage: 'DETECT',
              message: preSnap.reasoning,
              details: { snappedEdges: preSnap.snappedEdges, commentPillSnapped: preSnap.commentPillSnapped, deltas: preSnap.deltas },
            });
          }
        }

        lastRunTraceRef.current = {
          stageTrace: {
            rawLocalBox,
            rawDetectionBox: rawLocalBox,
            afterPreSnapBox: afterPreSnapLocalBox ?? resolvedLocalBox,
            finalTargetBox: resolvedLocalBox,
            pass1ActualBox: resolvedLocalBox,
          },
          origBgRgb: localScan.bgRgb,
          theme: localScan.theme,
          mode,
          fileName: activeFileName,
          sourceApp: fileNameHint?.appLabel || (uploadedImageUrl ? 'unknown' : selectedSample.platform),
          platform: uploadedImageUrl ? 'unknown' : selectedSample.platform,
          engine: 'local',
          confidence: localScan.confidence,
        };

        if (mode === 'crop_only') {
          detection = {
            platform: uploadedImageUrl ? 'unknown' : selectedSample.platform,
            accountName: '(mode crop saja)',
            formattedDescription: '',
            cropBox: resolvedLocalBox,
            confidence: localScan.confidence,
            engineUsed: 'local',
            theme: localScan.theme,
            reasoning: localScan.reasoning,
          };
        } else if (uploadedImageUrl) {
          setBadge(getBadgeState('running', 'Membaca username lokal (OCR offline)...'));
          let ocrResult: Awaited<ReturnType<typeof detectUsernameLocallyFromCanvas>> | null = null;
          try {
            ocrResult = await detectUsernameLocallyFromCanvas(canvas, resolvedLocalBox, {
              theme: localScan.theme,
              bgRgb: localScan.bgRgb,
              platformHint: fileNameHint?.platformHint,
            });
          } catch (ocrErr) {
            addLog({
              level: 'WARN',
              stage: 'DETECT',
              message: `OCR lokal gagal dijalankan: ${ocrErr instanceof Error ? ocrErr.message : String(ocrErr)}`,
            });
          }

          if (runCounterRef.current !== runId) return;

          if (ocrResult) {
            addLog({
              level: ocrResult.found ? 'SUCCESS' : 'INFO',
              stage: 'DETECT',
              durationMs: ocrResult.durationMs,
              message: `OCR Lokal Offline: ${ocrResult.reasoning}`,
              details: {
                found: ocrResult.found,
                source: ocrResult.source,
                rejectedStoriesTray: ocrResult.rejectedStoriesTray,
                confidence: ocrResult.confidence,
              },
            });
          }

          if (ocrResult?.found && ocrResult.formattedDescription) {
            detection = {
              platform: ocrResult.platform,
              accountName: ocrResult.accountName,
              formattedDescription: ocrResult.formattedDescription,
              cropBox: resolvedLocalBox,
              confidence: Math.max(localScan.confidence, ocrResult.confidence),
              engineUsed: 'local',
              theme: localScan.theme,
              reasoning: `${localScan.reasoning} ${ocrResult.reasoning}`,
            };
          } else {
            if (mode === 'describe_only') {
              failWith(
                createStructuredError(
                  'ERR_USERNAME_NOT_FOUND',
                  ocrResult?.reasoning ||
                    'OCR lokal tidak menemukan username yang menempel pada foto utama.',
                ),
                'DETECT',
              );
              return;
            }
            detection = {
              platform: 'unknown',
              accountName: '(tanpa username · prosedur foto biasa)',
              formattedDescription: '',
              cropBox: resolvedLocalBox,
              confidence: localScan.confidence,
              engineUsed: 'local',
              theme: localScan.theme,
              reasoning: ocrResult
                ? `${localScan.reasoning} ${ocrResult.reasoning}`
                : localScan.reasoning,
            };
          }
        } else {
          const descCheck = formatPhotoDescription(selectedSample.platform, selectedSample.accountName);
          if (!descCheck.ok && mode === 'describe_only') {
            failWith(descCheck.error, 'DETECT');
            return;
          }

          detection = {
            platform: descCheck.ok ? selectedSample.platform : 'unknown',
            accountName: descCheck.ok ? descCheck.cleanAccount : '(tanpa username · prosedur foto biasa)',
            formattedDescription: descCheck.ok ? descCheck.text : '',
            cropBox: resolvedLocalBox,
            confidence: localScan.confidence,
            engineUsed: 'local',
            theme: localScan.theme,
            reasoning: localScan.reasoning,
          };
        }
      }

      if (runCounterRef.current !== runId || !detection) return;
      setLastDetection(detection);
      addLog({
        level: 'STEP',
        stage: 'DETECT',
        durationMs: Math.round(performance.now() - detectStart),
        message:
          mode === 'crop_only'
            ? `Area foto terdeteksi (mode Crop Saja — tanpa isi deskripsi)`
            : detection.formattedDescription
              ? `Terdeteksi ${detection.platform.toUpperCase()} — "${detection.formattedDescription}"`
              : `Tidak ada teks/username sosmed — melanjutkan crop dengan prosedur foto biasa`,
        details: {
          engine: detection.engineUsed,
          mode,
          fileName: activeFileName,
          fileNameHint: fileNameHint ?? undefined,
          dimensions: { width: canvas.width, height: canvas.height },
          theme: detection.theme,
          origBgRgb: lastRunTraceRef.current?.origBgRgb,
          stageTrace: lastRunTraceRef.current?.stageTrace,
          cropBox: detection.cropBox,
          confidence: detection.confidence,
        },
      });

      // Step 3 & 4: Open Google Photos Info Panel & type description (skipped when crop_only or plain-photo fallback without description)
      if (mode !== 'crop_only' && detection.formattedDescription) {
        setPhase('opening_info');
        setBadge(getBadgeState('running', 'Membuka panel Info Google Photos...'));
        await sleep(240);
        if (runCounterRef.current !== runId) return;

        if (failureInjection === 'info_timeout') {
          failWith(createStructuredError('ERR_INFO_PANEL_TIMEOUT'), 'INFO_PANEL');
          return;
        }

        setInfoPanelOpen(true);
        addLog({
          level: 'STEP',
          stage: 'INFO_PANEL',
          message: 'Panel Info Google Photos terbuka; kolom "Tambahkan deskripsi" ditemukan.',
        });

        setPhase('typing_description');
        await sleep(160);
        if (runCounterRef.current !== runId) return;

        if (failureInjection === 'desc_locked') {
          failWith(createStructuredError('ERR_DESCRIPTION_INPUT_MISSING'), 'DESCRIPTION');
          return;
        }

        setDescriptionText('');
        const targetText = detection.formattedDescription;
        for (let i = 1; i <= targetText.length; i++) {
          if (runCounterRef.current !== runId) return;
          setDescriptionText(targetText.slice(0, i));
          await sleep(18);
        }

        addLog({
          level: 'SUCCESS',
          stage: 'DESCRIPTION',
          message: `Kolom "Tambahkan deskripsi" diisi otomatis: "${targetText}"`,
        });
      }

      // Step 5 & 6: Open Edit -> Crop & drag native crop handles to detected coordinates
      if (mode === 'crop_and_describe' || mode === 'crop_only') {
        setPhase('opening_edit');
        setBadge(getBadgeState('running', 'Membuka Edit → Pangkas (Crop)...'));
        await sleep(240);
        if (runCounterRef.current !== runId) return;

        if (failureInjection === 'crop_unavailable') {
          failWith(createStructuredError('ERR_CROP_EDITOR_UNAVAILABLE'), 'CROP_EDITOR');
          return;
        }

        setEditModeOpen(true);
        setActiveCropBox(FULL_FRAME_BOX);
        addLog({
          level: 'STEP',
          stage: 'CROP_EDITOR',
          message: 'Mode Edit → Pangkas (Crop) bawaan Google Photos aktif.',
        });

        await sleep(220);
        if (runCounterRef.current !== runId) return;

        setPhase('dragging_crop');
        setBadge(getBadgeState('running', 'Menggeser bingkai crop bawaan Google Photos...'));
        setActiveCropBox(detection.cropBox);
        await sleep(560);
        if (runCounterRef.current !== runId) return;

        addLog({
          level: 'SUCCESS',
          stage: 'CROP_DRAG',
          message: 'Keempat sudut bingkai crop berhasil digeser tepat ke tepi foto.',
          details: { cropBox: detection.cropBox },
        });
      }

      const totalMs = Math.round(performance.now() - startedAt);
      setPhase('completed');
      setBadge(
        getBadgeState(
          'success',
          mode === 'crop_only'
            ? 'Selesai: Crop area foto selesai (tanpa deskripsi)'
            : detection.formattedDescription
              ? `Selesai: ${detection.formattedDescription}`
              : 'Selesai: Crop selesai (prosedur foto biasa · tanpa username)',
        ),
      );
      addLog({
        level: 'SUCCESS',
        stage: 'BADGE',
        durationMs: totalMs,
        message: `Proses In-Place selesai stabil dalam ${totalMs} ms. Indikator ikon ekstensi: OK.`,
      });
    },
    [detectionEngine, failureInjection, selectedSample, uploadedImageUrl, uploadedFileName, addLog],
  );

  const handleSubmitCropFeedback = useCallback(
    (payload: {
      extensionBox: CropBox;
      userBox: CropBox;
      tags: CropFeedbackTag[];
      note: string;
      canvas: HTMLCanvasElement | null;
    }) => {
      const canvas = payload.canvas ?? canvasRef.current;
      let rgba: Uint8ClampedArray | null = null;
      let width = 0;
      let height = 0;
      let comparisonThumbDataUrl: string | null = null;

      if (canvas && canvas.width >= 32 && canvas.height >= 32) {
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (ctx) {
          rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
          width = canvas.width;
          height = canvas.height;
        }
        comparisonThumbDataUrl = renderComparisonThumbnailDataUrl(
          canvas,
          payload.extensionBox,
          payload.userBox,
          220,
        );
      }

      const traceInfo = lastRunTraceRef.current;
      const report = computeCropFeedbackAnalysis({
        extensionBox: payload.extensionBox,
        userBox: payload.userBox,
        stageTrace: traceInfo?.stageTrace,
        origRgba: rgba,
        origWidth: width,
        origHeight: height,
        userTags: payload.tags,
        userNote: payload.note,
        context: {
          fileName: traceInfo?.fileName ?? uploadedFileName ?? selectedSample.fileName,
          sourceApp: traceInfo?.sourceApp,
          platform: lastDetection?.platform ?? traceInfo?.platform ?? selectedSample.platform,
          engine: lastDetection?.engineUsed ?? traceInfo?.engine ?? detectionEngine,
          mode: traceInfo?.mode,
          confidence: lastDetection?.confidence ?? traceInfo?.confidence,
          theme: lastDetection?.theme ?? traceInfo?.theme,
          origBgRgb: traceInfo?.origBgRgb,
          imageWidth: width || undefined,
          imageHeight: height || undefined,
        },
      });

      addLog({
        level: 'WARN',
        stage: 'FEEDBACK',
        message: report.summary,
        details: {
          feedback: report,
          ...(comparisonThumbDataUrl ? { comparisonThumbDataUrl } : {}),
        },
      });

      return {
        summary: report.summary,
        iouPct: Number((report.iou * 100).toFixed(1)),
      };
    },
    [addLog, detectionEngine, lastDetection, selectedSample.fileName, selectedSample.platform, uploadedFileName],
  );

  // Global custom keyboard shortcut handler
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const matched = matchShortcutEvent(
        {
          key: e.key,
          ctrlKey: e.ctrlKey,
          altKey: e.altKey,
          shiftKey: e.shiftKey,
          metaKey: e.metaKey,
          targetTagName: target?.tagName,
          isContentEditable: target?.isContentEditable,
        },
        shortcuts,
      );

      if (!matched) return;
      e.preventDefault();
      setLastTriggeredAction(`${matched.label} (${matched.combo})`);
      addLog({
        level: 'INFO',
        stage: 'SHORTCUT',
        message: `Pintasan keyboard kustom terpicu: ${matched.combo} → ${matched.label}`,
      });

      if (matched.id === 'crop_and_describe') {
        setActiveTab('simulator');
        runWorkflow('crop_and_describe', canvasRef.current);
      } else if (matched.id === 'crop_only') {
        setActiveTab('simulator');
        runWorkflow('crop_only', canvasRef.current);
      } else if (matched.id === 'describe_only') {
        setActiveTab('simulator');
        runWorkflow('describe_only', canvasRef.current);
      } else if (matched.id === 'reset_crop') {
        handleReset();
      } else if (matched.id === 'export_logs') {
        handleExportJson();
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [shortcuts, runWorkflow, handleReset, handleExportJson, addLog]);

  const handleUpdateShortcut = (actionId: ShortcutActionId, newCombo: string) => {
    setShortcuts((prev) =>
      prev.map((item) => (item.id === actionId ? { ...item, combo: newCombo } : item)),
    );
    addLog({
      level: 'INFO',
      stage: 'SHORTCUT',
      message: `Pintasan untuk aksi "${actionId}" diubah menjadi ${newCombo}.`,
    });
  };

  const handleResetShortcuts = () => {
    setShortcuts(DEFAULT_SHORTCUTS);
    addLog({
      level: 'INFO',
      stage: 'SHORTCUT',
      message: 'Semua pintasan keyboard dikembalikan ke bawaan.',
    });
  };

  const cropShortcut =
    shortcuts.find((s) => s.id === 'crop_and_describe')?.combo ?? '1';
  const cropOnlyShortcut =
    shortcuts.find((s) => s.id === 'crop_only')?.combo ?? '2';

  const navItems: Array<{ id: ActiveTab; label: string; icon: typeof Crop; count?: number }> = [
    { id: 'simulator', label: 'Simulator Google Photos', icon: Crop },
    { id: 'shortcuts', label: 'Pintasan Keyboard', icon: Keyboard },
    { id: 'logs', label: 'Log Aktivitas & Debug', icon: FileText, count: logs.length },
    { id: 'package', label: 'Paket Ekstensi Chrome/Brave', icon: FolderArchive },
  ];

  const breadcrumbMap: Record<ActiveTab, string> = {
    simulator: 'Simulator In-Place Google Photos',
    shortcuts: 'Pengaturan Pintasan Keyboard',
    logs: 'Log Aktivitas & Debugging',
    package: 'Paket Ekstensi Chrome & Brave (MV3)',
  };

  const themeOptions: Array<{ id: ThemeMode; label: string; icon: typeof Sun }> = [
    { id: 'light', label: 'Terang', icon: Sun },
    { id: 'dark', label: 'Gelap', icon: Moon },
    { id: 'system', label: 'Sistem', icon: Monitor },
  ];

  const ActiveThemeIcon =
    themeMode === 'dark' ? Moon : themeMode === 'light' ? Sun : Monitor;

  return (
    <div className="min-h-screen flex bg-[#F8FAFC] dark:bg-[#0B1120] text-slate-900 dark:text-slate-100 transition-colors">
      {/* Desktop Collapsible Sidebar */}
      <aside
        aria-label="Panel navigasi kiri"
        data-testid="desktop-sidebar"
        data-collapsed={sidebarCollapsed ? 'true' : 'false'}
        className={`hidden md:flex md:flex-col md:sticky md:top-0 md:h-screen shrink-0 bg-white dark:bg-[#111827] border-r border-slate-200 dark:border-slate-800 transition-[width] duration-200 ease-out overflow-hidden ${
          sidebarCollapsed ? 'md:w-16' : 'md:w-64'
        }`}
      >
        <div
          className={`h-14 flex items-center border-b border-slate-200 dark:border-slate-800 shrink-0 ${
            sidebarCollapsed ? 'justify-center px-2' : 'px-5 gap-2.5'
          }`}
        >
          <span className="flex h-7 w-7 items-center justify-center rounded-md bg-[#1A73E8] text-white shrink-0">
            <Crop className="h-4 w-4" aria-hidden="true" />
          </span>
          {!sidebarCollapsed && (
            <span className="font-bold text-base tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap truncate">
              PhotoClipper
            </span>
          )}
        </div>

        <nav
          aria-label="Navigasi utama"
          className={`flex-1 overflow-y-auto space-y-1 ${sidebarCollapsed ? 'p-2' : 'p-3'}`}
        >
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            const tooltip =
              typeof item.count === 'number' ? `${item.label} (${item.count})` : item.label;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                aria-current={isActive ? 'page' : undefined}
                aria-label={sidebarCollapsed ? tooltip : undefined}
                title={sidebarCollapsed ? tooltip : undefined}
                className={`w-full flex items-center rounded-md text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1A73E8] ${
                  sidebarCollapsed
                    ? 'justify-center p-2.5'
                    : 'justify-between gap-2 px-3 py-2.5 text-left'
                } ${
                  isActive
                    ? 'bg-blue-50 text-[#1558B0] dark:bg-blue-500/15 dark:text-blue-400 font-semibold'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <span className={`flex items-center min-w-0 ${sidebarCollapsed ? '' : 'gap-2.5'}`}>
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
                </span>
                {!sidebarCollapsed && typeof item.count === 'number' && (
                  <span className="font-mono tabular-nums text-[11px] text-slate-400 dark:text-slate-500">
                    {item.count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {sidebarCollapsed ? (
          <div className="p-2 border-t border-slate-200 dark:border-slate-800 flex flex-col items-center gap-1.5">
            <button
              type="button"
              onClick={() => setThemeMode((prev) => nextThemeMode(prev))}
              aria-label={`Ubah tema tampilan (saat ini: ${getThemeModeLabel(themeMode)})`}
              title={`Tema: ${getThemeModeLabel(themeMode)} (klik untuk ganti)`}
              className="p-2.5 rounded-md text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100 transition-colors"
            >
              <ActiveThemeIcon className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        ) : (
          <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-4">
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                Tema Tampilan
              </div>
              <div
                role="group"
                aria-label="Pilih tema tampilan"
                className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80"
              >
                {themeOptions.map((opt) => {
                  const Icon = opt.icon;
                  const active = themeMode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setThemeMode(opt.id)}
                      aria-pressed={active}
                      className={`inline-flex items-center justify-center gap-1 px-1.5 py-1.5 rounded-md text-[11px] font-medium transition-colors whitespace-nowrap ${
                        active
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                      }`}
                    >
                      <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 space-y-1">
              <div className="font-semibold text-slate-700 dark:text-slate-300">
                Format Deskripsi Otomatis
              </div>
              <div className="font-mono text-[11px] text-slate-600 dark:text-slate-400">
                Instagram @username
              </div>
              <div className="font-mono text-[11px] text-slate-600 dark:text-slate-400">
                TikTok @username
              </div>
              <div className="font-mono text-[11px] text-slate-600 dark:text-slate-400">
                X @username
              </div>
              <div className="font-mono text-[11px] text-slate-600 dark:text-slate-400">
                Facebook: Nama Akun
              </div>
              <div className="font-mono text-[11px] text-slate-600 dark:text-slate-400">
                Tinder: Nama
              </div>
            </div>
          </div>
        )}
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 md:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/55"
            onClick={() => setMobileNavOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative w-72 max-w-[85vw] bg-white dark:bg-[#111827] h-full flex flex-col border-r border-slate-200 dark:border-slate-800 z-10">
            <div className="h-14 px-4 flex items-center justify-between border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <span className="flex h-7 w-7 items-center justify-center rounded-md bg-[#1A73E8] text-white">
                  <Crop className="h-4 w-4" aria-hidden="true" />
                </span>
                <span className="font-bold text-sm text-slate-900 dark:text-slate-100">
                  PhotoClipper
                </span>
              </div>
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                aria-label="Tutup menu navigasi"
                className="p-1.5 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 rounded"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <nav aria-label="Navigasi seluler" className="flex-1 p-3 space-y-1">
              {navItems.map((item) => {
                const Icon = item.icon;
                const isActive = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileNavOpen(false);
                    }}
                    className={`w-full flex items-center justify-between px-3 py-2.5 rounded-md text-sm font-medium ${
                      isActive
                        ? 'bg-blue-50 text-[#1558B0] dark:bg-blue-500/15 dark:text-blue-400 font-semibold'
                        : 'text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70'
                    }`}
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon className="h-4 w-4" aria-hidden="true" />
                      <span>{item.label}</span>
                    </span>
                    {typeof item.count === 'number' && (
                      <span className="font-mono tabular-nums text-xs text-slate-400 dark:text-slate-500">
                        {item.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>

            <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-2">
              <div className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                Tema Tampilan
              </div>
              <div
                role="group"
                aria-label="Pilih tema tampilan seluler"
                className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80"
              >
                {themeOptions.map((opt) => {
                  const Icon = opt.icon;
                  const active = themeMode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setThemeMode(opt.id)}
                      aria-pressed={active}
                      className={`inline-flex items-center justify-center gap-1 px-2 py-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                        active
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Clean Workspace Top Bar */}
        <header className="h-14 bg-white dark:bg-[#111827] border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 flex items-center justify-between gap-4 sticky top-0 z-30">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Buka menu navigasi"
              className="md:hidden p-1.5 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <Menu className="h-5 w-5" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={() => setSidebarCollapsed((v) => !v)}
              aria-label={sidebarCollapsed ? 'Perluas panel kiri' : 'Ciutkan panel kiri'}
              aria-expanded={!sidebarCollapsed}
              title={sidebarCollapsed ? 'Perluas panel kiri' : 'Ciutkan panel kiri'}
              className="hidden md:inline-flex items-center justify-center p-1.5 rounded-md text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1A73E8]"
            >
              {sidebarCollapsed ? (
                <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
              ) : (
                <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
              )}
            </button>

            <div className="flex items-center gap-2 text-xs sm:text-sm text-slate-500 dark:text-slate-400 min-w-0">
              <span className="hidden sm:inline whitespace-nowrap">Ekstensi Chrome &amp; Brave</span>
              <span className="hidden sm:inline text-slate-300 dark:text-slate-700" aria-hidden="true">/</span>
              <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                {breadcrumbMap[activeTab]}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setThemeMode((prev) => nextThemeMode(prev))}
              aria-label={`Ganti tema (saat ini: ${getThemeModeLabel(themeMode)})`}
              title={`Tema: ${getThemeModeLabel(themeMode)}`}
              className="inline-flex items-center justify-center h-9 w-9 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white transition-colors shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1A73E8]"
            >
              <ActiveThemeIcon className="h-4 w-4" aria-hidden="true" />
            </button>

            <button
              type="button"
              disabled={isDownloadingZip}
              onClick={handleDownloadZip}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white disabled:opacity-55 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              {isDownloadingZip ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>Unduh Ekstensi (.zip)</span>
            </button>
          </div>
        </header>

        {downloadNotice && (
          <div
            role="status"
            className="bg-blue-50 dark:bg-blue-950/50 border-b border-blue-200 dark:border-blue-900/70 px-6 py-2 text-xs text-[#1558B0] dark:text-blue-300 flex items-center justify-between"
          >
            <span>{downloadNotice}</span>
            <button
              type="button"
              onClick={() => setDownloadNotice(null)}
              aria-label="Tutup pemberitahuan unduhan"
              className="text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 ml-4"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        <main
          className={`flex-1 p-4 sm:p-6 w-full mx-auto transition-[max-width] duration-200 ${
            sidebarCollapsed ? 'max-w-[1400px]' : 'max-w-[1280px]'
          }`}
        >
          {activeTab === 'simulator' && (
            <GooglePhotosSimulator
              selectedSample={selectedSample}
              onSelectSample={handleSelectSample}
              uploadedImageUrl={uploadedImageUrl}
              uploadedFileName={uploadedFileName}
              onUploadFile={handleUploadFile}
              detectionEngine={detectionEngine}
              onChangeEngine={setDetectionEngine}
              failureInjection={failureInjection}
              onChangeFailureInjection={setFailureInjection}
              phase={phase}
              failedStepIndex={failedStepIndex}
              infoPanelOpen={infoPanelOpen}
              onToggleInfoPanel={() => setInfoPanelOpen((v) => !v)}
              editModeOpen={editModeOpen}
              onToggleEditMode={() => setEditModeOpen((v) => !v)}
              descriptionText={descriptionText}
              onChangeDescriptionText={setDescriptionText}
              activeCropBox={activeCropBox}
              onChangeCropBox={setActiveCropBox}
              cropApplied={cropApplied}
              onApplyCropPreview={() => setCropApplied((v) => !v)}
              lastDetection={lastDetection}
              lastError={lastError}
              badge={badge}
              cropShortcut={cropShortcut}
              cropOnlyShortcut={cropOnlyShortcut}
              onRunWorkflow={runWorkflow}
              onSubmitCropFeedback={handleSubmitCropFeedback}
              onReset={handleReset}
              onGoToLogs={() => setActiveTab('logs')}
              onGoToShortcuts={() => setActiveTab('shortcuts')}
              onExportLogs={handleExportJson}
              canvasRef={canvasRef}
            />
          )}

          {activeTab === 'shortcuts' && (
            <ShortcutManagerView
              shortcuts={shortcuts}
              onUpdateShortcut={handleUpdateShortcut}
              onResetDefaults={handleResetShortcuts}
              lastTriggeredAction={lastTriggeredAction}
            />
          )}

          {activeTab === 'logs' && (
            <DebugLogView
              logs={logs}
              onExportJson={handleExportJson}
              onExportText={handleExportText}
              onCopyLogs={handleCopyLogs}
              onClearLogs={handleClearLogs}
              onImportLogsJson={handleImportLogsJson}
            />
          )}

          {activeTab === 'package' && (
            <ExtensionPackageView
              shortcuts={shortcuts}
              isDownloading={isDownloadingZip}
              onDownloadZip={handleDownloadZip}
            />
          )}
        </main>
      </div>
    </div>
  );
}
