/**
 * Minimal pure-TypeScript PNG icon encoder (no native canvas/sharp dependencies).
 * Produces valid uncompressed-zlib PNG binaries for Chrome/Brave Manifest V3 icons
 * (16x16, 48x48, 128x128) depicting the PhotoClipper cobalt crop-frame emblem.
 */

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(buf: Uint8Array): number {
  let s1 = 1;
  let s2 = 0;
  for (let i = 0; i < buf.length; i++) {
    s1 = (s1 + buf[i]) % 65521;
    s2 = (s2 + s1) % 65521;
  }
  return ((s2 << 16) | s1) >>> 0;
}

function writeU32BE(arr: Uint8Array, offset: number, val: number): void {
  arr[offset] = (val >>> 24) & 0xff;
  arr[offset + 1] = (val >>> 16) & 0xff;
  arr[offset + 2] = (val >>> 8) & 0xff;
  arr[offset + 3] = val & 0xff;
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  writeU32BE(chunk, 0, data.length);
  chunk[4] = type.charCodeAt(0);
  chunk[5] = type.charCodeAt(1);
  chunk[6] = type.charCodeAt(2);
  chunk[7] = type.charCodeAt(3);
  chunk.set(data, 8);
  const crcInput = chunk.subarray(4, 8 + data.length);
  writeU32BE(chunk, 8 + data.length, crc32(crcInput));
  return chunk;
}

function zlibStore(raw: Uint8Array): Uint8Array {
  const maxBlock = 65535;
  const numBlocks = Math.ceil(raw.length / maxBlock);
  const out = new Uint8Array(2 + raw.length + numBlocks * 5 + 4);
  out[0] = 0x78;
  out[1] = 0x01;
  let pos = 2;
  let offset = 0;
  while (offset < raw.length) {
    const len = Math.min(maxBlock, raw.length - offset);
    const isLast = offset + len >= raw.length ? 1 : 0;
    out[pos++] = isLast;
    out[pos++] = len & 0xff;
    out[pos++] = (len >>> 8) & 0xff;
    const nlen = (~len) & 0xffff;
    out[pos++] = nlen & 0xff;
    out[pos++] = (nlen >>> 8) & 0xff;
    out.set(raw.subarray(offset, offset + len), pos);
    pos += len;
    offset += len;
  }
  writeU32BE(out, pos, adler32(raw));
  return out;
}

/**
 * Render a crisp rounded cobalt square icon with white crop-corner brackets.
 */
export function generateExtensionIconPng(size: number): Uint8Array {
  const stride = 1 + size * 4;
  const raw = new Uint8Array(stride * size);

  const radius = size * 0.22;
  const pad = size * 0.22;
  const stroke = Math.max(1.5, size * 0.09);
  const arm = size * 0.24;

  for (let y = 0; y < size; y++) {
    const rowOffset = y * stride;
    raw[rowOffset] = 0; // filter type 0 (None)
    for (let x = 0; x < size; x++) {
      const px = rowOffset + 1 + x * 4;

      // Rounded rect alpha check
      const dx = Math.max(radius - x, 0, x - (size - 1 - radius));
      const dy = Math.max(radius - y, 0, y - (size - 1 - radius));
      const distCorner = Math.sqrt(dx * dx + dy * dy);
      if (distCorner > radius + 0.5) {
        raw[px] = 0;
        raw[px + 1] = 0;
        raw[px + 2] = 0;
        raw[px + 3] = 0;
        continue;
      }

      // Background cobalt blue gradient (#1A73E8 -> #1558B0)
      const t = (x + y) / (2 * size);
      let r = Math.round(26 * (1 - t) + 21 * t);
      let g = Math.round(115 * (1 - t) + 88 * t);
      let b = Math.round(232 * (1 - t) + 176 * t);

      // Draw crisp white crop brackets
      const inLeft = x >= pad && x <= pad + stroke;
      const inRight = x >= size - pad - stroke && x <= size - pad;
      const inTop = y >= pad && y <= pad + stroke;
      const inBottom = y >= size - pad - stroke && y <= size - pad;

      const nearTop = y >= pad && y <= pad + arm;
      const nearBottom = y >= size - pad - arm && y <= size - pad;
      const nearLeft = x >= pad && x <= pad + arm;
      const nearRight = x >= size - pad - arm && x <= size - pad;

      const isBracket =
        (inLeft && (nearTop || nearBottom)) ||
        (inRight && (nearTop || nearBottom)) ||
        (inTop && (nearLeft || nearRight)) ||
        (inBottom && (nearLeft || nearRight));

      // Center accent dot for photo lens focus
      const cx = size / 2;
      const cy = size / 2;
      const dCenter = Math.hypot(x - cx, y - cy);
      const isCenter = dCenter <= size * 0.1;

      if (isBracket) {
        r = 255;
        g = 255;
        b = 255;
      } else if (isCenter) {
        r = 219;
        g = 234;
        b = 254;
      }

      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = 255;
    }
  }

  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdrData = new Uint8Array(13);
  writeU32BE(ihdrData, 0, size);
  writeU32BE(ihdrData, 4, size);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 6; // RGBA
  ihdrData[10] = 0;
  ihdrData[11] = 0;
  ihdrData[12] = 0;

  const ihdr = makeChunk('IHDR', ihdrData);
  const idat = makeChunk('IDAT', zlibStore(raw));
  const iend = makeChunk('IEND', new Uint8Array(0));

  const out = new Uint8Array(signature.length + ihdr.length + idat.length + iend.length);
  let pos = 0;
  out.set(signature, pos);
  pos += signature.length;
  out.set(ihdr, pos);
  pos += ihdr.length;
  out.set(idat, pos);
  pos += idat.length;
  out.set(iend, pos);
  return out;
}
