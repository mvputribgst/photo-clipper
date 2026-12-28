import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hashAnonymousHandle,
  normalizeAndScrubIngestEntry,
  sanitizeScreenshotFileName,
  scrubLogObject,
  scrubLogText,
} from './logPrivacy.ts';
import { computeServerLogSummary, fromFirestoreValue, toFirestoreValue } from './firestoreRestStore.ts';
import type { StoredServerLog } from './logPrivacy.ts';

test('hashAnonymousHandle is deterministic, anonymized, and idempotent', () => {
  const first = hashAnonymousHandle('@budi.santoso');
  const second = hashAnonymousHandle('budi.santoso');
  assert.equal(first, second);
  assert.match(first, /^@user_[0-9a-f]{6} \(12ch\)$/);
  assert.equal(hashAnonymousHandle(first), first);
  assert.notEqual(first, hashAnonymousHandle('@siti.rahma'));
});

test('sanitizeScreenshotFileName preserves app hints while masking timestamps and personal names', () => {
  assert.equal(
    sanitizeScreenshotFileName('Screenshot_20251220_140123_Instagram.jpg'),
    'Screenshot_[TS]_Instagram.jpg',
  );
  assert.equal(
    sanitizeScreenshotFileName('Screenshot_2025-12-20-14-01-23-45_com.instagram.android.jpg'),
    'Screenshot_[TS]_com.instagram.android.jpg',
  );
  assert.equal(
    sanitizeScreenshotFileName('IMG_20251220_140123_BudiSantoso_TikTok.png'),
    'IMG_[TS]_[NAME]_TikTok.png',
  );
});

test('scrubLogText masks Google accounts, emails, Google Photos IDs, and social handles', () => {
  const raw =
    'Akun Google: Putri Rahayu (mvputri@gmail.com) buka https://photos.google.com/photo/AF1QipN1234567890abcdef untuk @budi_real di Screenshot_20251220_140123_Instagram.jpg';
  const scrubbed = scrubLogText(raw);

  assert.ok(!scrubbed.includes('mvputri@gmail.com'));
  assert.ok(!scrubbed.includes('Putri Rahayu'));
  assert.ok(!scrubbed.includes('AF1QipN1234567890abcdef'));
  assert.ok(!scrubbed.includes('@budi_real'));
  assert.ok(scrubbed.includes('[AKUN_DISENSOR]'));
  assert.ok(scrubbed.includes('https://photos.google.com/photo/[PHOTO_ID]'));
  assert.ok(scrubbed.includes('Screenshot_[TS]_Instagram.jpg'));
  assert.match(scrubbed, /@user_[0-9a-f]{6} \(9ch\)/);
  // Idempotent on second pass
  assert.equal(scrubLogText(scrubbed), scrubbed);
});

test('scrubLogObject preserves diagnostic crop coordinates and strips secrets/PII', () => {
  const input = {
    platform: 'instagram',
    accountName: 'rahasia_akun',
    fileName: 'Screenshot_20251220_180000_Instagram.jpg',
    cropBox: { x: 0.01, y: 0.145, width: 0.98, height: 0.62 },
    iou: 0.9123,
    secretToken: 'should-never-survive',
    imageBase64: 'raw-unblurred-image',
  };
  const out = scrubLogObject(input) as Record<string, unknown>;
  assert.equal(out.platform, 'instagram');
  assert.match(String(out.accountName), /^@user_[0-9a-f]{6} \(12ch\)$/);
  assert.equal(out.fileName, 'Screenshot_[TS]_Instagram.jpg');
  assert.deepEqual(out.cropBox, { x: 0.01, y: 0.145, width: 0.98, height: 0.62 });
  assert.equal(out.iou, 0.9123);
  assert.equal(out.secretToken, undefined);
  assert.equal(out.imageBase64, undefined);
});

test('normalizeAndScrubIngestEntry enforces schema, redacts PII, and rejects non-JPEG preview', () => {
  const res = normalizeAndScrubIngestEntry({
    id: 'log_1700000000_abc12',
    category: 'feedback_bundle',
    level: 'WARN',
    stage: 'FEEDBACK',
    message: 'Koreksi crop Instagram: @akun_pribadi pada Screenshot_20251220_140123_Instagram.jpg',
    platform: 'instagram',
    sourceApp: 'Instagram',
    engine: 'local',
    mode: 'crop_and_describe',
    durationMs: 420,
    details: {
      iou: 0.84,
      stageBlame: { culprit: 'pre_drag_snap', reason: 'top drifted' },
      comparisonThumbDataUrl: 'javascript:alert(1)',
    },
  });

  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.entry.privacyScrubbed, true);
  assert.equal(res.entry.schemaVersion, 1);
  assert.equal(res.entry.blurredPreviewDataUrl, '');
  assert.ok(!res.entry.message.includes('@akun_pribadi'));
  assert.equal(res.entry.summaryMetrics.iou, 0.84);
});

test('Firestore Value round-trip & computeServerLogSummary aggregate accurately', () => {
  const sampleMap = { a: 1, b: 0.5, c: 'ok', d: true, e: [1, 'x'] };
  assert.deepEqual(fromFirestoreValue(toFirestoreValue(sampleMap)), sampleMap);

  const logs: StoredServerLog[] = [
    {
      id: 'log_1',
      clientLogId: 'log_1',
      schemaVersion: 1,
      privacyScrubbed: true,
      category: 'feedback_bundle',
      level: 'WARN',
      stage: 'FEEDBACK',
      message: 'Feedback 1',
      platform: 'instagram',
      sourceApp: 'Instagram',
      engine: 'local',
      mode: 'crop_only',
      extensionVersion: '1.17.0',
      installHash: 'inst_abc1',
      errorCode: '',
      durationMs: 320,
      summaryMetrics: { iou: 0.8, maxEdgeDeltaPct: 4.5, stageBlame: { culprit: 'initial_detection' } },
      details: {},
      blurredPreviewDataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
      clientTimestamp: '2026-12-22T10:00:00.000Z',
      createdAt: '2026-12-22T10:00:01.000Z',
    },
    {
      id: 'log_2',
      clientLogId: 'log_2',
      schemaVersion: 1,
      privacyScrubbed: true,
      category: 'compact_success',
      level: 'SUCCESS',
      stage: 'SUMMARY',
      message: 'Sukses',
      platform: 'tiktok',
      sourceApp: 'TikTok',
      engine: 'local',
      mode: 'crop_only',
      extensionVersion: '1.17.0',
      installHash: 'inst_abc1',
      errorCode: '',
      durationMs: 180,
      summaryMetrics: {},
      details: {},
      blurredPreviewDataUrl: '',
      clientTimestamp: '2026-12-22T09:59:00.000Z',
      createdAt: '2026-12-22T09:59:01.000Z',
    },
  ];

  const summary = computeServerLogSummary(logs);
  assert.equal(summary.total, 2);
  assert.equal(summary.byCategory.feedback_bundle, 1);
  assert.equal(summary.byCategory.compact_success, 1);
  assert.equal(summary.feedbackStats.avgIoU, 0.8);
  assert.equal(summary.feedbackStats.withBlurredPreview, 1);
  assert.deepEqual(summary.topStageBlames, [{ culprit: 'initial_detection', count: 1 }]);
});
