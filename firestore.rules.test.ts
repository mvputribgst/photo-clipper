import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import blueprint from './firebase-blueprint.json' with { type: 'json' };
import { normalizeAndScrubIngestEntry } from './src/utils/logPrivacy.ts';

const rulesContent = readFileSync(new URL('./firestore.rules', import.meta.url), 'utf8');

test('firestore.rules contains global default-deny and all blueprint collections', () => {
  assert.match(rulesContent, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);
  for (const pathKey of Object.keys(blueprint.firestore)) {
    const collectionName = pathKey.split('/').filter(Boolean)[0];
    assert.ok(
      rulesContent.includes(`match /${collectionName}/`),
      `Missing match block for collection ${collectionName}`,
    );
  }
});

test('firestore.rules enforces append-only immutability, verified admin delete, and privacyScrubbed invariant', () => {
  assert.match(rulesContent, /allow update:\s*if false;/);
  assert.match(rulesContent, /email_verified == true/);
  assert.match(rulesContent, /allow list:\s*if existing\(\)\.privacyScrubbed == true;/);
  assert.match(rulesContent, /incoming\(\)\.createdAt == request\.time/);
  assert.match(rulesContent, /data\.keys\(\)\.hasOnly\(/);
  assert.match(rulesContent, /\^data:image\/jpeg;base64,/);
});

test('Dirty Dozen adversarial payloads are sanitized or rejected before Firestore write', () => {
  // 1. Non-object payload
  assert.equal(normalizeAndScrubIngestEntry(null).ok, false);
  // 2. Empty message
  assert.equal(normalizeAndScrubIngestEntry({ message: '   ' }).ok, false);
  // 3. Ghost field + XSS preview + negative duration
  const res = normalizeAndScrubIngestEntry({
    id: '../../bad/id',
    privacyScrubbed: false,
    category: 'feedback_bundle',
    level: 'SUPER_DEBUG',
    stage: 'feedback;drop',
    message: 'a'.repeat(5000),
    durationMs: -999,
    blurredPreviewDataUrl: 'data:text/html;base64,PHNjcmlwdD4=',
    isAdmin: true,
  });
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.entry.privacyScrubbed, true);
  assert.equal(res.entry.blurredPreviewDataUrl, '');
  assert.equal(res.entry.durationMs, 0);
  assert.ok(res.entry.message.length <= 2000);
  assert.match(res.entry.clientLogId, /^[a-zA-Z0-9_-]{4,128}$/);
  assert.equal((res.entry as unknown as Record<string, unknown>).isAdmin, undefined);
});
