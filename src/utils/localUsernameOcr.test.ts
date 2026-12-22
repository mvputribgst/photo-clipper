import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectStoriesTrayInStripRGBA,
  parseLocalUsernameFromOcr,
  planLocalUsernameRois,
} from './localUsernameOcr';

function fillRect(
  buf: Uint8ClampedArray,
  width: number,
  height: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  rgb: [number, number, number],
) {
  for (let y = Math.max(0, y0); y < Math.min(height, y1); y++) {
    for (let x = Math.max(0, x0); x < Math.min(width, x1); x++) {
      const idx = (y * width + x) * 4;
      buf[idx] = rgb[0];
      buf[idx + 1] = rgb[1];
      buf[idx + 2] = rgb[2];
      buf[idx + 3] = 255;
    }
  }
}

function paintCircle(
  buf: Uint8ClampedArray,
  width: number,
  height: number,
  cx: number,
  cy: number,
  radius: number,
  rgb: [number, number, number],
) {
  const r2 = radius * radius;
  for (let y = Math.max(0, Math.floor(cy - radius)); y < Math.min(height, Math.ceil(cy + radius)); y++) {
    for (let x = Math.max(0, Math.floor(cx - radius)); x < Math.min(width, Math.ceil(cx + radius)); x++) {
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy <= r2) {
        const idx = (y * width + x) * 4;
        buf[idx] = rgb[0];
        buf[idx + 1] = rgb[1];
        buf[idx + 2] = rgb[2];
        buf[idx + 3] = 255;
      }
    }
  }
}

test('planLocalUsernameRois anchors post_header, tweet_header, post_caption, card_overlay_bottom, and story_header cleanly', () => {
  const feedRois = planLocalUsernameRois({ x: 0, y: 0.2, width: 1, height: 0.56 });
  assert.ok(feedRois.some((r) => r.zone === 'post_header'));
  assert.ok(feedRois.some((r) => r.zone === 'tweet_header'));
  assert.ok(feedRois.some((r) => r.zone === 'post_caption'));
  assert.ok(feedRois.some((r) => r.zone === 'card_overlay_bottom'));
  const header = feedRois.find((r) => r.zone === 'post_header')!;
  assert.ok(header.y >= 0.1 && header.y + header.height < 0.2, 'post_header must sit directly above cropBox.y');

  const storyRois = planLocalUsernameRois({ x: 0, y: 0.04, width: 1, height: 0.83 });
  assert.ok(storyRois.some((r) => r.zone === 'story_header'));
  assert.ok(!storyRois.some((r) => r.zone === 'post_header'), 'tall story with topBar < 0.065 should skip post_header');

  // Zoomed full-bleed screenshot covering header & caption
  const zoomedRois = planLocalUsernameRois({ x: 0, y: 0.02, width: 1, height: 0.94 });
  assert.ok(!zoomedRois.some((r) => r.zone === 'post_header'));
  assert.ok(!zoomedRois.some((r) => r.zone === 'post_caption'));
});

test('detectStoriesTrayInStripRGBA flags 4 colorful Stories avatar circles across the strip', () => {
  const width = 360;
  const height = 72;
  const bg: [number, number, number] = [14, 14, 16];
  const buf = new Uint8ClampedArray(width * height * 4);
  fillRect(buf, width, height, 0, 0, width, height, bg);

  // Paint 4 distinct colorful Stories circles horizontally across the strip
  const centers = [45, 135, 225, 315];
  const colors: Array<[number, number, number]> = [
    [225, 55, 120],
    [245, 140, 35],
    [70, 175, 235],
    [195, 65, 210],
  ];
  centers.forEach((cx, i) => paintCircle(buf, width, height, cx, 26, 22, colors[i]));

  const res = detectStoriesTrayInStripRGBA(buf, width, height, bg);
  assert.equal(res.isStoriesTray, true);
  assert.ok(res.avatarClusterCount >= 3, `expected >= 3 clusters, got ${res.avatarClusterCount}`);
});

test('detectStoriesTrayInStripRGBA allows a normal single-avatar post header', () => {
  const width = 360;
  const height = 60;
  const bg: [number, number, number] = [14, 14, 16];
  const buf = new Uint8ClampedArray(width * height * 4);
  fillRect(buf, width, height, 0, 0, width, height, bg);

  // Single colorful circular avatar on the far left + monochrome white username text bar
  paintCircle(buf, width, height, 26, 26, 16, [215, 95, 60]);
  fillRect(buf, width, height, 56, 18, 190, 28, [235, 235, 238]);

  const res = detectStoriesTrayInStripRGBA(buf, width, height, bg);
  assert.equal(res.isStoriesTray, false);
  assert.ok(res.avatarClusterCount <= 1, `expected <= 1 cluster, got ${res.avatarClusterCount}`);
});

test('parseLocalUsernameFromOcr extracts Instagram @handle from post_header and ignores Follow/location', () => {
  const res = parseLocalUsernameFromOcr([
    {
      zone: 'post_header',
      text: 'kopisenja.jkt · Ikuti\nKemang, Jakarta Selatan',
    },
  ]);

  assert.equal(res.found, true);
  assert.equal(res.platform, 'instagram');
  assert.equal(res.accountName, 'kopisenja.jkt');
  assert.equal(res.formattedDescription, 'Instagram @kopisenja.jkt');
  assert.equal(res.source, 'post_header');
  assert.equal(res.rejectedStoriesTray, false);
});

test('parseLocalUsernameFromOcr extracts Facebook page name and TikTok @handle cleanly', () => {
  const fb = parseLocalUsernameFromOcr([
    {
      zone: 'post_header',
      text: 'Kuliner Nusantara · Ikuti\n2 jam · Publik',
    },
  ]);
  assert.equal(fb.found, true);
  assert.equal(fb.platform, 'facebook');
  assert.equal(fb.formattedDescription, 'Facebook: Kuliner Nusantara');

  const tt = parseLocalUsernameFromOcr(
    [
      {
        zone: 'post_header',
        text: '@kreator.id · Follow',
      },
    ],
    { platformHint: 'tiktok' },
  );
  assert.equal(tt.found, true);
  assert.equal(tt.platform, 'tiktok');
  assert.equal(tt.formattedDescription, 'TikTok @kreator.id');
});

test('parseLocalUsernameFromOcr rejects Stories tray (visual flag, "Cerita Anda", and 3+ horizontal handles) on zoomed photo', () => {
  const byVisualFlag = parseLocalUsernameFromOcr([
    {
      zone: 'post_header',
      text: 'akun_orang_lain',
      storiesTrayDetected: true,
    },
  ]);
  assert.equal(byVisualFlag.found, false);
  assert.equal(byVisualFlag.rejectedStoriesTray, true);
  assert.equal(byVisualFlag.formattedDescription, '');

  const byKeyword = parseLocalUsernameFromOcr([
    {
      zone: 'post_header',
      text: 'Cerita Anda   budi_99   siti.k',
    },
  ]);
  assert.equal(byKeyword.found, false);
  assert.equal(byKeyword.rejectedStoriesTray, true);

  const byMultiHandleRow = parseLocalUsernameFromOcr([
    {
      zone: 'post_header',
      text: 'budi_99   siti.k   andi.id   dina_art',
    },
  ]);
  assert.equal(byMultiHandleRow.found, false);
  assert.equal(byMultiHandleRow.rejectedStoriesTray, true);
});

test('parseLocalUsernameFromOcr falls back to post_caption when Stories tray is rejected and skips "Disukai oleh"', () => {
  const res = parseLocalUsernameFromOcr([
    {
      zone: 'post_header',
      text: 'Cerita Anda   akun_salah_1   akun_salah_2',
    },
    {
      zone: 'post_caption',
      text: 'Disukai oleh teman_random dan 1.240 lainnya\nruang_teduh.arch Cahaya sore di ruang tamu minimalis',
    },
  ]);

  assert.equal(res.found, true);
  assert.equal(res.rejectedStoriesTray, true);
  assert.equal(res.source, 'post_caption');
  assert.equal(res.formattedDescription, 'Instagram @ruang_teduh.arch');
});

test('parseLocalUsernameFromOcr boosts confidence to 0.95 when header and caption confirm the same handle', () => {
  const res = parseLocalUsernameFromOcr([
    {
      zone: 'post_header',
      text: 'kopisenja.jkt',
    },
    {
      zone: 'post_caption',
      text: 'kopisenja.jkt Racikan espresso pagi ini siap dinikmati',
    },
  ]);

  assert.equal(res.found, true);
  assert.equal(res.confidence, 0.95);
  assert.equal(res.formattedDescription, 'Instagram @kopisenja.jkt');
});

test('parseLocalUsernameFromOcr extracts Instagram Story header with timestamp cue', () => {
  const res = parseLocalUsernameFromOcr([
    {
      zone: 'story_header',
      text: 'senja.studio 4j\nAudio Asli',
    },
  ]);

  assert.equal(res.found, true);
  assert.equal(res.source, 'story_header');
  assert.equal(res.formattedDescription, 'Instagram @senja.studio');
});

test('parseLocalUsernameFromOcr extracts Twitter/X @handle from tweet_header (Post Detail & Timeline)', () => {
  const postDetail = parseLocalUsernameFromOcr([
    {
      zone: 'tweet_header',
      text: 'Ruang Kopi ID\n@ruang_kopi',
    },
    {
      zone: 'post_header',
      text: 'Sudut kerja paling tenang buat ngopi pagi.',
    },
  ]);
  assert.equal(postDetail.found, true);
  assert.equal(postDetail.platform, 'twitter');
  assert.equal(postDetail.source, 'tweet_header');
  assert.equal(postDetail.formattedDescription, 'X @ruang_kopi');

  const timeline = parseLocalUsernameFromOcr([
    {
      zone: 'tweet_header',
      text: 'Raka Pratama @rakapratama · 3h\nPagi cerah di Bandung!',
    },
  ]);
  assert.equal(timeline.found, true);
  assert.equal(timeline.platform, 'twitter');
  assert.equal(timeline.formattedDescription, 'X @rakapratama');
});

test('parseLocalUsernameFromOcr extracts Tinder profile name from Swipe Deck card_overlay_bottom and Expanded Profile post_caption', () => {
  const swipeDeck = parseLocalUsernameFromOcr([
    {
      zone: 'card_overlay_bottom',
      text: 'Recently Active\nNadia 24\n3 km away',
    },
  ]);
  assert.equal(swipeDeck.found, true);
  assert.equal(swipeDeck.platform, 'tinder');
  assert.equal(swipeDeck.source, 'card_overlay_bottom');
  assert.equal(swipeDeck.formattedDescription, 'Tinder: Nadia');

  const expandedProfile = parseLocalUsernameFromOcr([
    {
      zone: 'post_caption',
      text: 'Clarissa 26\nLives in Jakarta · 4 km away',
    },
  ]);
  assert.equal(expandedProfile.found, true);
  assert.equal(expandedProfile.platform, 'tinder');
  assert.equal(expandedProfile.source, 'post_caption');
  assert.equal(expandedProfile.formattedDescription, 'Tinder: Clarissa');
});

test('parseLocalUsernameFromOcr rejects non-Tinder calendar/random text inside card_overlay_bottom', () => {
  const dateText = parseLocalUsernameFromOcr([
    {
      zone: 'card_overlay_bottom',
      text: 'Dec 24\nCoffee Shop Promo',
    },
  ]);
  assert.equal(dateText.found, false);
});

test('Regression (real log): detectStoriesTrayInStripRGBA does not false-positive on dark photo top with wide subject blob', () => {
  const width = 280;
  const height = 56;
  const bg: [number, number, number] = [8, 8, 8];
  const buf = new Uint8ClampedArray(width * height * 4);
  fillRect(buf, width, height, 0, 0, width, height, bg);

  // Left blue mirror reflection (~16% width) + wide right hair/head subject (~42% width = 10 bins >= 8)
  fillRect(buf, width, height, 26, 2, 72, 48, [48, 92, 175]);
  fillRect(buf, width, height, 148, 4, 268, 52, [135, 86, 56]);

  const res = detectStoriesTrayInStripRGBA(buf, width, height, bg);
  assert.equal(res.isStoriesTray, false, `wide photo subject must not be flagged as Stories tray: ${res.reason}`);
});

