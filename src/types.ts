export type Platform = 'instagram' | 'facebook' | 'tiktok' | 'twitter' | 'tinder' | 'unknown';

export interface CropBox {
  /** Normalized 0..1 from left edge */
  x: number;
  /** Normalized 0..1 from top edge */
  y: number;
  /** Normalized 0..1 width */
  width: number;
  /** Normalized 0..1 height */
  height: number;
}

export type DetectionEngine = 'gemini' | 'local';

export interface DetectionResult {
  platform: Platform;
  accountName: string;
  formattedDescription: string;
  cropBox: CropBox;
  confidence: number;
  engineUsed: DetectionEngine;
  theme?: 'dark' | 'light';
  reasoning: string;
}

export type ErrorCode =
  | 'ERR_NOT_GOOGLE_PHOTOS'
  | 'ERR_NO_PHOTO_ELEMENT'
  | 'ERR_NOT_SOCIAL_SCREENSHOT'
  | 'ERR_USERNAME_NOT_FOUND'
  | 'ERR_INFO_PANEL_TIMEOUT'
  | 'ERR_DESCRIPTION_INPUT_MISSING'
  | 'ERR_CROP_EDITOR_UNAVAILABLE'
  | 'ERR_CROP_BOUNDS_INVALID'
  | 'ERR_CROP_DRAG_NO_EFFECT'
  | 'ERR_NETWORK_API'
  | 'ERR_ABORTED';

export interface StructuredError {
  code: ErrorCode;
  title: string;
  detail: string;
  recovery: string;
}

export type BadgeStatus = 'idle' | 'scanning' | 'running' | 'success' | 'error' | 'unsupported';

export interface ExtensionBadgeState {
  status: BadgeStatus;
  text: string;
  color: string;
  tooltip: string;
}

export type LogLevel = 'INFO' | 'STEP' | 'SUCCESS' | 'WARN' | 'ERROR';

export type LogStage =
  | 'INIT'
  | 'CAPTURE'
  | 'DETECT'
  | 'INFO_PANEL'
  | 'DESCRIPTION'
  | 'CROP_EDITOR'
  | 'CROP_DRAG'
  | 'FEEDBACK'
  | 'SHORTCUT'
  | 'BADGE'
  | 'EXPORT';

export interface ActivityLogEntry {
  id: string;
  timestamp: string;
  level: LogLevel;
  stage: LogStage;
  message: string;
  durationMs?: number;
  errorCode?: ErrorCode;
  details?: Record<string, unknown>;
}

export type WorkflowMode = 'crop_and_describe' | 'crop_only' | 'describe_only';

export type ShortcutActionId =
  | 'crop_and_describe'
  | 'crop_only'
  | 'describe_only'
  | 'reset_crop'
  | 'export_logs';

export interface ShortcutBinding {
  id: ShortcutActionId;
  label: string;
  description: string;
  combo: string; // e.g. "Alt+Shift+C"
}

export type SimulationPhase =
  | 'idle'
  | 'capturing'
  | 'detecting'
  | 'opening_info'
  | 'typing_description'
  | 'opening_edit'
  | 'dragging_crop'
  | 'completed'
  | 'failed';

export interface SampleScreenshot {
  id: string;
  label: string;
  platform: Platform;
  theme: 'dark' | 'light';
  accountName: string;
  caption: string;
  likes: string;
  timeAgo: string;
  imageUrl: string;
  isSocialScreenshot: boolean;
  /** Expected photo region inside rendered 540x960 mock screenshot */
  expectedCropBox: CropBox;
  fileName: string;
  resolutionLabel: string;
  layoutVariant?: 'feed' | 'low_contrast_dark' | 'ig_story_comment_overlap' | 'inset_floating_card';
}
