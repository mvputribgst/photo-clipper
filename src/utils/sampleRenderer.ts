import type { SampleScreenshot } from '../types';

/**
 * Renders a crisp, authentic 540x960 mobile Instagram or Facebook screenshot
 * (or full-bleed camera photo for failure testing) onto an HTMLCanvasElement.
 *
 * Because the screenshot is rendered to real pixels on a canvas, both our deterministic
 * pixel-band crop detector (`detectPhotoBoundsFromRGBA`) and Gemini Vision analyze
 * genuine visual pixels identical to a real screenshot stored in Google Photos.
 */
export async function renderSampleToCanvas(
  sample: SampleScreenshot,
  canvas: HTMLCanvasElement,
): Promise<{ width: number; height: number }> {
  const img = await loadImage(sample.imageUrl);

  if (!sample.isSocialScreenshot) {
    // Full-bleed camera photograph with zero social media UI chrome
    const W = 540;
    const H = 540;
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    drawCover(ctx, img, 0, 0, W, H);
    return { width: W, height: H };
  }

  const W = 540;
  const H = 960;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;

  const isDark = sample.theme === 'dark';
  const bg = isDark ? '#0B0C0E' : '#FFFFFF';
  const textPrimary = isDark ? '#F8FAFC' : '#0F172A';
  const textMuted = isDark ? '#94A3B8' : '#64748B';
  const divider = isDark ? '#1F242D' : '#E2E8F0';

  // Full background fill
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Mobile status bar (top 44px)
  ctx.fillStyle = textPrimary;
  ctx.font = '600 15px system-ui, -apple-system, sans-serif';
  ctx.fillText('09:41', 24, 28);
  ctx.fillText('5G   94%', W - 92, 28);

  const photoY = Math.round(sample.expectedCropBox.y * H);
  const photoH = Math.round(sample.expectedCropBox.height * H);

  if (sample.platform === 'instagram') {
    // Instagram top nav bar
    ctx.fillStyle = textPrimary;
    ctx.font = '700 22px system-ui, -apple-system, sans-serif';
    ctx.fillText('Instagram', 22, 76);

    // Subtle divider
    ctx.fillStyle = divider;
    ctx.fillRect(0, 88, W, 1);

    // Post header (avatar + @username + location + menu dots)
    const headerY = 96;
    const grad = ctx.createLinearGradient(22, headerY, 58, headerY + 36);
    grad.addColorStop(0, '#F59E0B');
    grad.addColorStop(0.5, '#EC4899');
    grad.addColorStop(1, '#7C3AED');
    ctx.beginPath();
    ctx.arc(38, headerY + 18, 17, 0, Math.PI * 2);
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(38, headerY + 18, 14, 0, Math.PI * 2);
    ctx.fillStyle = isDark ? '#1E293B' : '#E2E8F0';
    ctx.fill();
    ctx.fillStyle = textPrimary;
    ctx.font = '700 13px system-ui, sans-serif';
    ctx.fillText(sample.accountName.slice(0, 2).toUpperCase(), 29, headerY + 23);

    ctx.fillStyle = textPrimary;
    ctx.font = '700 16px system-ui, -apple-system, sans-serif';
    ctx.fillText(sample.accountName, 66, headerY + 16);

    ctx.fillStyle = textMuted;
    ctx.font = '400 12px system-ui, -apple-system, sans-serif';
    ctx.fillText('Jakarta, Indonesia', 66, headerY + 32);

    // Three dots icon on right
    for (let i = 0; i < 3; i++) {
      ctx.beginPath();
      ctx.arc(W - 38 + i * 7, headerY + 18, 2, 0, Math.PI * 2);
      ctx.fillStyle = textPrimary;
      ctx.fill();
    }

    // Embedded Photo
    drawCover(ctx, img, 0, photoY, W, photoH);

    // Below photo: Action bar + likes + caption
    const afterY = photoY + photoH + 26;
    ctx.strokeStyle = textPrimary;
    ctx.lineWidth = 2;
    // Heart outline
    ctx.beginPath();
    ctx.arc(28, afterY - 4, 8, 0, Math.PI * 2);
    ctx.stroke();
    // Comment circle
    ctx.beginPath();
    ctx.arc(62, afterY - 4, 8, 0, Math.PI * 2);
    ctx.stroke();
    // Share triangle
    ctx.beginPath();
    ctx.moveTo(88, afterY - 11);
    ctx.lineTo(106, afterY - 4);
    ctx.lineTo(88, afterY + 3);
    ctx.closePath();
    ctx.stroke();

    // Likes
    ctx.fillStyle = textPrimary;
    ctx.font = '700 15px system-ui, -apple-system, sans-serif';
    ctx.fillText(sample.likes, 20, afterY + 28);

    // Caption line
    ctx.font = '700 14px system-ui, -apple-system, sans-serif';
    ctx.fillText(sample.accountName, 20, afterY + 52);
    const unameW = ctx.measureText(sample.accountName).width;
    ctx.font = '400 14px system-ui, -apple-system, sans-serif';
    ctx.fillText(' ' + sample.caption.slice(0, 44), 24 + unameW, afterY + 52);
    if (sample.caption.length > 44) {
      ctx.fillText(sample.caption.slice(44), 20, afterY + 72);
    }

    ctx.fillStyle = textMuted;
    ctx.font = '500 11px system-ui, -apple-system, sans-serif';
    ctx.fillText(sample.timeAgo, 20, afterY + 96);

    // Bottom navigation bar
    ctx.fillStyle = divider;
    ctx.fillRect(0, H - 64, W, 1);
    const navItems = ['Beranda', 'Cari', 'Reels', 'Profil'];
    ctx.fillStyle = textMuted;
    ctx.font = '500 12px system-ui, sans-serif';
    navItems.forEach((label, idx) => {
      ctx.fillText(label, 48 + idx * 124, H - 26);
    });
  } else if (sample.platform === 'facebook') {
    // Facebook header bar
    ctx.fillStyle = '#1877F2';
    ctx.font = '700 26px system-ui, -apple-system, sans-serif';
    ctx.fillText('facebook', 20, 82);

    ctx.fillStyle = divider;
    ctx.fillRect(0, 96, W, 8);

    // Post author row
    const headerY = 122;
    ctx.beginPath();
    ctx.arc(40, headerY + 20, 20, 0, Math.PI * 2);
    ctx.fillStyle = '#1877F2';
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 15px system-ui, sans-serif';
    ctx.fillText('KN', 29, headerY + 25);

    ctx.fillStyle = textPrimary;
    ctx.font = '700 17px system-ui, -apple-system, sans-serif';
    ctx.fillText(sample.accountName, 72, headerY + 16);

    ctx.fillStyle = '#1877F2';
    ctx.font = '600 14px system-ui, -apple-system, sans-serif';
    const nameW = ctx.measureText(sample.accountName).width;
    ctx.fillText(' · Ikuti', 82 + nameW, headerY + 16);

    ctx.fillStyle = textMuted;
    ctx.font = '400 13px system-ui, -apple-system, sans-serif';
    ctx.fillText(sample.timeAgo, 72, headerY + 36);

    // Post caption above photo (typical Facebook feed layout)
    ctx.fillStyle = textPrimary;
    ctx.font = '400 15px system-ui, -apple-system, sans-serif';
    ctx.fillText(sample.caption.slice(0, 52), 20, headerY + 72);
    if (sample.caption.length > 52) {
      ctx.fillText(sample.caption.slice(52), 20, headerY + 94);
    }

    // Embedded Photo
    drawCover(ctx, img, 0, photoY, W, photoH);

    // Reactions + Action buttons below photo
    const afterY = photoY + photoH + 28;
    ctx.fillStyle = textMuted;
    ctx.font = '500 14px system-ui, -apple-system, sans-serif';
    ctx.fillText(sample.likes, 20, afterY);

    ctx.fillStyle = divider;
    ctx.fillRect(20, afterY + 16, W - 40, 1);

    ctx.fillStyle = textMuted;
    ctx.font = '600 14px system-ui, -apple-system, sans-serif';
    ctx.fillText('Suka', 64, afterY + 46);
    ctx.fillText('Komentari', 228, afterY + 46);
    ctx.fillText('Bagikan', 410, afterY + 46);

    // Bottom gray card separator
    ctx.fillStyle = divider;
    ctx.fillRect(0, afterY + 66, W, 10);
  }

  return { width: W, height: H };
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = src;
  });
}

function drawCover(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
): void {
  const imgRatio = img.naturalWidth / Math.max(1, img.naturalHeight);
  const boxRatio = dw / Math.max(1, dh);
  let sx = 0;
  let sy = 0;
  let sw = img.naturalWidth;
  let sh = img.naturalHeight;

  if (imgRatio > boxRatio) {
    sw = img.naturalHeight * boxRatio;
    sx = (img.naturalWidth - sw) / 2;
  } else {
    sh = img.naturalWidth / boxRatio;
    sy = (img.naturalHeight - sh) / 2;
  }

  ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
}
