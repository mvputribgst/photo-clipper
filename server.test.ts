import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import JSZip from 'jszip';
import { createApp, type ServerAppOptions } from './server.ts';
import { DEFAULT_EXTENSION_API_URL, EXTENSION_VERSION } from './src/utils/extensionBuilder.ts';
import type { NormalizedServerLog, StoredServerLog } from './src/utils/logPrivacy.ts';

function createInMemoryLogStore() {
  const records = new Map<string, StoredServerLog>();

  const store: NonNullable<ServerAppOptions['logStore']> = {
    async write(entry: NormalizedServerLog) {
      if (records.has(entry.clientLogId)) {
        return { id: entry.clientLogId, status: 'duplicate' as const };
      }
      const stored: StoredServerLog = {
        ...entry,
        id: entry.clientLogId,
        createdAt: new Date().toISOString(),
      };
      records.set(entry.clientLogId, stored);
      return { id: stored.id, status: 'created' as const };
    },
    async list(filters = {}) {
      let items = Array.from(records.values());
      if (filters.category && filters.category !== 'all') {
        items = items.filter((item) => item.category === filters.category);
      }
      if (filters.level && filters.level !== 'all') {
        items = items.filter((item) => item.level === filters.level);
      }
      if (filters.platform && filters.platform !== 'all') {
        items = items.filter((item) => item.platform === filters.platform);
      }
      if (filters.search) {
        const q = filters.search.toLowerCase();
        items = items.filter((item) =>
          `${item.message} ${item.stage} ${item.platform} ${item.errorCode}`.toLowerCase().includes(q),
        );
      }
      const limit = filters.limit ?? 60;
      const sliced = items.slice(0, limit);
      if (filters.includePreview === false) {
        return sliced.map((item) => ({ ...item, blurredPreviewDataUrl: '' }));
      }
      return sliced;
    },
    async getById(id: string) {
      return records.get(id) ?? null;
    },
  };

  return { store, records };
}

async function withTestServer(
  options: ServerAppOptions,
  fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const app = await createApp({ mountFrontend: false, ...options });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
}

test('GET /api/health reports version and status flags without leaking secrets, and enforces strict extension CORS', async () => {
  const secretToken = 'super-secret-ingest-token-32chars!';
  await withTestServer(
    {
      getLogToken: () => secretToken,
      getGeminiApiKey: () => '',
    },
    async (baseUrl) => {
      const extRes = await fetch(`${baseUrl}/api/health`, {
        headers: { Origin: 'chrome-extension://abcdefghijklmnop' },
      });
      assert.equal(extRes.status, 200);
      assert.equal(
        extRes.headers.get('access-control-allow-origin'),
        'chrome-extension://abcdefghijklmnop',
      );
      const text = await extRes.text();
      assert.ok(!text.includes(secretToken), 'health response must never leak raw secret token');
      const json = JSON.parse(text) as Record<string, unknown>;
      assert.equal(json.ok, true);
      assert.equal(json.service, 'PhotoClipper');
      assert.equal(json.version, EXTENSION_VERSION);
      assert.equal(json.geminiConfigured, false);
      assert.equal(json.logTokenConfigured, true);
      assert.equal(json.serverLogApiReady, true);

      const evilRes = await fetch(`${baseUrl}/api/health`, {
        headers: { Origin: 'https://evil.example.com' },
      });
      assert.equal(evilRes.status, 200);
      assert.equal(evilRes.headers.get('access-control-allow-origin'), null);
    },
  );
});

test('POST /api/logs/test-connection enforces X-PhotoClipper-Token when configured and supports preview mode when unset', async () => {
  const token = 'test-log-token-0123456789abcdef';

  await withTestServer({ getLogToken: () => token }, async (baseUrl) => {
    const missing = await fetch(`${baseUrl}/api/logs/test-connection`, { method: 'POST' });
    assert.equal(missing.status, 401);

    const wrong = await fetch(`${baseUrl}/api/logs/test-connection`, {
      method: 'POST',
      headers: { 'X-PhotoClipper-Token': 'wrong-token' },
    });
    assert.equal(wrong.status, 401);

    const valid = await fetch(`${baseUrl}/api/logs/test-connection`, {
      method: 'POST',
      headers: { 'X-PhotoClipper-Token': token },
    });
    assert.equal(valid.status, 200);
    const body = (await valid.json()) as { ok: boolean; tokenEnforced: boolean; version: string };
    assert.equal(body.ok, true);
    assert.equal(body.tokenEnforced, true);
    assert.equal(body.version, EXTENSION_VERSION);
  });

  await withTestServer({ getLogToken: () => '' }, async (baseUrl) => {
    const previewOk = await fetch(`${baseUrl}/api/logs/test-connection`, {
      method: 'POST',
      headers: { Origin: 'chrome-extension://previewid' },
    });
    assert.equal(previewOk.status, 200);
    const body = (await previewOk.json()) as { ok: boolean; tokenEnforced: boolean };
    assert.equal(body.ok, true);
    assert.equal(body.tokenEnforced, false);

    const badOrigin = await fetch(`${baseUrl}/api/logs/test-connection`, {
      method: 'POST',
      headers: { Origin: 'ftp://untrusted.local' },
    });
    assert.equal(badOrigin.status, 403);
  });
});

test('POST /api/logs/ingest validates batch limits, scrubs PII, deduplicates, and serves GET /api/logs + /summary + /:id', async () => {
  const token = 'ingest-token-valid-999999999999';
  const { store, records } = createInMemoryLogStore();

  await withTestServer({ getLogToken: () => token, logStore: store }, async (baseUrl) => {
    // Reject empty entries array
    const emptyRes = await fetch(`${baseUrl}/api/logs/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-PhotoClipper-Token': token },
      body: JSON.stringify({ entries: [] }),
    });
    assert.equal(emptyRes.status, 400);

    // Reject oversized batch (> 25)
    const tooManyRes = await fetch(`${baseUrl}/api/logs/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-PhotoClipper-Token': token },
      body: JSON.stringify({ entries: new Array(26).fill({}) }),
    });
    assert.equal(tooManyRes.status, 400);

    // Ingest valid entry containing raw PII + invalid entry in same batch
    const sampleEntry = {
      clientLogId: 'log_test_0001',
      category: 'error_bundle',
      level: 'ERROR',
      stage: 'CROP',
      message: 'Gagal crop akun @pengguna_rahasia milik user@example.com di photos.google.com/photo/AF1QipSecret12345',
      platform: 'instagram',
      sourceApp: 'Instagram',
      engine: 'local',
      mode: 'crop_and_describe',
      extensionVersion: EXTENSION_VERSION,
      installHash: 'inst_abcd1234',
      errorCode: 'ERR_CROP_BOUNDS_INVALID',
      durationMs: 420,
      details: {
        fileName: 'Screenshot_20261231-120000_Instagram_NamaPribadi.png',
        cropBox: { x: 0, y: 0.2, width: 1, height: 0.55 },
        email: 'user@example.com',
      },
      clientTimestamp: '2026-12-31T10:00:00.000Z',
    };

    const ingestRes = await fetch(`${baseUrl}/api/logs/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-PhotoClipper-Token': token },
      body: JSON.stringify({
        entries: [sampleEntry, { clientLogId: 'bad', category: 'invalid_cat' }],
      }),
    });
    assert.equal(ingestRes.status, 200);
    const ingestJson = (await ingestRes.json()) as {
      ok: boolean;
      accepted: number;
      duplicates: number;
      rejectedCount: number;
      ids: string[];
    };
    assert.equal(ingestJson.ok, true);
    assert.equal(ingestJson.accepted, 1);
    assert.equal(ingestJson.duplicates, 0);
    assert.equal(ingestJson.rejectedCount, 1);
    assert.deepEqual(ingestJson.ids, ['log_test_0001']);

    // Verify Layer-2 server-side privacy scrubbing happened before persistence
    const stored = records.get('log_test_0001');
    assert.ok(stored);
    const serialized = JSON.stringify(stored);
    assert.ok(!serialized.includes('user@example.com'), 'email must be scrubbed before storing');
    assert.ok(!serialized.includes('pengguna_rahasia'), 'handle must be scrubbed before storing');
    assert.ok(!serialized.includes('AF1QipSecret12345'), 'Google Photos ID must be scrubbed');
    assert.deepEqual(stored.details.cropBox, { x: 0, y: 0.2, width: 1, height: 0.55 });

    // Re-ingest same clientLogId -> counted as duplicate
    const dupRes = await fetch(`${baseUrl}/api/logs/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-PhotoClipper-Token': token },
      body: JSON.stringify({ entries: [sampleEntry] }),
    });
    const dupJson = (await dupRes.json()) as { accepted: number; duplicates: number };
    assert.equal(dupJson.accepted, 0);
    assert.equal(dupJson.duplicates, 1);

    // GET /api/logs
    const listRes = await fetch(`${baseUrl}/api/logs?platform=instagram&level=ERROR`);
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as { ok: boolean; count: number; logs: StoredServerLog[] };
    assert.equal(listJson.ok, true);
    assert.equal(listJson.count, 1);
    assert.equal(listJson.logs[0].id, 'log_test_0001');

    // GET /api/logs/summary
    const sumRes = await fetch(`${baseUrl}/api/logs/summary`);
    assert.equal(sumRes.status, 200);
    const sumJson = (await sumRes.json()) as {
      ok: boolean;
      sampledCount: number;
      summary: { total: number; byCategory: Record<string, number> };
    };
    assert.equal(sumJson.ok, true);
    assert.equal(sumJson.sampledCount, 1);
    assert.equal(sumJson.summary.total, 1);
    assert.equal(sumJson.summary.byCategory.error_bundle, 1);

    // GET /api/logs/:id (existing + 404)
    const detailRes = await fetch(`${baseUrl}/api/logs/log_test_0001`);
    assert.equal(detailRes.status, 200);
    const detailJson = (await detailRes.json()) as { ok: boolean; log: StoredServerLog };
    assert.equal(detailJson.log.id, 'log_test_0001');

    const notFoundRes = await fetch(`${baseUrl}/api/logs/log_does_not_exist`);
    assert.equal(notFoundRes.status, 404);
  });
});

test('POST /api/extension/download builds single-folder ZIP with custom shortcuts, baked token, and normalized API URL', async () => {
  const bakedToken = 'baked-server-log-token-1234567890';
  await withTestServer({ getLogToken: () => bakedToken }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/extension/download`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        // Ephemeral AI Studio preview URL must automatically fall back to stable DEFAULT_EXTENSION_API_URL
        apiBaseUrl: 'https://ais-dev-ephemeral1234.asia-northeast1.run.app',
        shortcuts: [
          {
            id: 'crop_and_describe',
            label: 'Crop & Deskripsi',
            description: 'Test',
            combo: 'Alt+Z',
            defaultCombo: '1',
          },
        ],
      }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/zip');
    assert.match(
      String(res.headers.get('content-disposition')),
      new RegExp(`photoclipper-extension-v${EXTENSION_VERSION.replace(/\./g, '\\.')}\\.zip`),
    );

    const buf = Buffer.from(await res.arrayBuffer());
    const zip = await JSZip.loadAsync(buf);
    const entryNames = Object.keys(zip.files);
    assert.ok(entryNames.length >= 12);
    for (const name of entryNames) {
      assert.ok(
        name.startsWith('photoclipper-extension/'),
        `every ZIP entry must stay inside photoclipper-extension/, found: ${name}`,
      );
    }

    const bgJs = await zip.file('photoclipper-extension/background.js')?.async('string');
    assert.ok(bgJs);
    assert.ok(bgJs.includes(bakedToken), 'configured server log token must be baked into downloaded background.js');
    assert.ok(
      bgJs.includes(DEFAULT_EXTENSION_API_URL),
      'ephemeral preview URL must fall back to DEFAULT_EXTENSION_API_URL',
    );

    const contentJs = await zip.file('photoclipper-extension/content.js')?.async('string');
    assert.ok(contentJs && contentJs.includes('Alt+Z'), 'custom shortcut combo must be applied');
  });
});

test('POST /api/analyze-screenshot validates empty/oversized payloads and returns clean 503 when Gemini key is unset', async () => {
  await withTestServer({ getGeminiApiKey: () => '' }, async (baseUrl) => {
    const emptyRes = await fetch(`${baseUrl}/api/analyze-screenshot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageBase64: 'short' }),
    });
    assert.equal(emptyRes.status, 400);
    const emptyJson = (await emptyRes.json()) as { code: string };
    assert.equal(emptyJson.code, 'ERR_NO_PHOTO_ELEMENT');

    const noKeyRes = await fetch(`${baseUrl}/api/analyze-screenshot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        imageBase64: 'data:image/jpeg;base64,' + 'A'.repeat(128),
        mimeType: 'image/jpeg',
      }),
    });
    assert.equal(noKeyRes.status, 503);
    const noKeyJson = (await noKeyRes.json()) as { code: string };
    assert.equal(noKeyJson.code, 'ERR_NETWORK_API');
  });
});
