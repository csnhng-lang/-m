/**
 * Thanh tiến trình **động** (GIF) — mượt thật, không phụ thuộc giới hạn sửa tin nhắn của Discord.
 *
 * Vì sao: Discord chỉ cho sửa một tin nhắn vài lần trong 5 giây, nên thanh vẽ bằng ảnh tĩnh chỉ
 * "nhích" mỗi 3 giây — nhìn như đứng. Nhưng Discord **phát được GIF** trong embed: gửi một ảnh
 * chứa nhiều khung, máy người xem tự chạy 6–10 hình/giây nên thanh trượt liên tục như thanh phát
 * thật. Ta chỉ cần gửi lại GIF mới mỗi khi nó sắp chạy hết (10–15 giây một lần).
 *
 * File này tự dựng GIF (palette + LZW) nên bot không phải cài thêm thư viện nào.
 *
 * @module progressGif
 */

import { drawProgressBar } from './progressImage.js';

/** Bảng màu: 0 = trong suốt, 1 = nền thanh, 18 = núm, 2..17 = dải màu phần đã phát. */
const TRANSPARENT = 0;
const TRACK = 1;
const KNOB = 18;
const FILL_FROM = 2;
const FILL_STEPS = 16;

const DEFAULT_PALETTE = (() => {
  const colors = new Array(19).fill([0, 0, 0]);
  colors[TRANSPARENT] = [0, 0, 0];
  colors[TRACK] = [43, 47, 58];
  colors[KNOB] = [255, 255, 255];
  for (let i = 0; i < FILL_STEPS; i += 1) {
    const t = FILL_STEPS === 1 ? 0 : i / (FILL_STEPS - 1);
    colors[FILL_FROM + i] = [
      Math.round(240 + (224 - 240) * t),
      Math.round(178 + (139 - 178) * t),
      Math.round(90 + (58 - 90) * t),
    ];
  }
  return colors;
})();

// --------------------------------------------------------------------------
// LZW (chuẩn GIF)
// --------------------------------------------------------------------------
function lzwEncode(indices, minCodeSize = 8) {
  const clearCode = 1 << minCodeSize;
  const endCode = clearCode + 1;
  let codeSize = minCodeSize + 1;
  let nextCode = endCode + 1;

  let dict = new Map();
  const resetDict = () => {
    dict = new Map();
    codeSize = minCodeSize + 1;
    nextCode = endCode + 1;
  };

  const out = [];
  let bitBuffer = 0;
  let bitCount = 0;
  const pushCode = (code) => {
    bitBuffer |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      out.push(bitBuffer & 0xff);
      bitBuffer >>= 8;
      bitCount -= 8;
    }
  };

  pushCode(clearCode);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i += 1) {
    const k = indices[i];
    const key = prefix * 4096 + k;
    const found = dict.get(key);
    if (found !== undefined) {
      prefix = found;
      continue;
    }
    pushCode(prefix);
    dict.set(key, nextCode);
    nextCode += 1;
    if (nextCode > (1 << codeSize)) {
      if (codeSize < 12) {
        codeSize += 1;
      } else {
        pushCode(clearCode);
        resetDict();
      }
    }
    prefix = k;
  }
  pushCode(prefix);
  pushCode(endCode);
  if (bitCount > 0) out.push(bitBuffer & 0xff);
  return Buffer.from(out);
}

function subBlocks(buffer, blockSize = 255) {
  const parts = [];
  for (let i = 0; i < buffer.length; i += blockSize) {
    const chunk = buffer.subarray(i, i + blockSize);
    parts.push(Buffer.from([chunk.length]), chunk);
  }
  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
}

function u16(value) {
  const buffer = Buffer.alloc(2);
  buffer.writeUInt16LE(value, 0);
  return buffer;
}

/**
 * Ghép các khung (mảng chỉ số màu) thành một file GIF động.
 *
 * @param {{width:number, height:number, frames: (Uint8Array|number[])[], delayMs?:number,
 *   palette?: number[][], loop?: number}} options
 * @returns {Buffer} file GIF hoàn chỉnh
 */
export function encodeAnimatedGif({
  width,
  height,
  frames,
  delayMs = 100,
  palette = DEFAULT_PALETTE,
  loop = 0,
} = {}) {
  if (!width || !height) throw new Error('GIF cần kích thước.');
  if (!Array.isArray(frames) || !frames.length) throw new Error('GIF cần ít nhất 1 khung.');

  // Bảng màu phải là luỹ thừa của 2 (GIF yêu cầu).
  let tableSize = 2;
  while (tableSize < palette.length) tableSize *= 2;
  const tableBits = Math.log2(tableSize) - 1; // 2^(bits+1) màu

  const parts = [];
  parts.push(Buffer.from('GIF89a', 'ascii'));
  // Logical screen descriptor
  parts.push(u16(width), u16(height), Buffer.from([0x80 | (7 << 4) | tableBits, 0, 0]));
  // Global color table
  const table = Buffer.alloc(tableSize * 3);
  palette.forEach(([r, g, b], i) => {
    table[i * 3] = r;
    table[i * 3 + 1] = g;
    table[i * 3 + 2] = b;
  });
  parts.push(table);
  // Vòng lặp vô hạn (Netscape 2.0)
  parts.push(
    Buffer.from([0x21, 0xff, 0x0b]),
    Buffer.from('NETSCAPE2.0', 'ascii'),
    Buffer.from([0x03, 0x01]),
    u16(loop),
    Buffer.from([0x00]),
  );

  const delay = Math.max(2, Math.round((Number(delayMs) || 100) / 10)); // 1/100 giây
  const minCodeSize = Math.max(2, Math.ceil(Math.log2(tableSize)));

  for (const frame of frames) {
    const indices = frame instanceof Uint8Array ? frame : Uint8Array.from(frame);
    if (indices.length !== width * height) throw new Error('Khung GIF sai kích thước.');
    // Graphic control: trong suốt ở index 0, khôi phục nền sau mỗi khung
    parts.push(Buffer.from([0x21, 0xf9, 0x04, 0x08 | 0x01, ...u16(delay), TRANSPARENT, 0x00]));
    parts.push(Buffer.from([0x2c]), u16(0), u16(0), u16(width), u16(height), Buffer.from([0x00]));
    parts.push(Buffer.from([minCodeSize]), subBlocks(lzwEncode(indices, minCodeSize)));
  }
  parts.push(Buffer.from([0x3b]));
  return Buffer.concat(parts);
}

// --------------------------------------------------------------------------
// Chuyển ảnh thanh tiến trình -> khung GIF
// --------------------------------------------------------------------------

/**
 * Đổi một pixel RGBA sang chỉ số màu GẦN NHẤT trong bảng màu (có cache).
 *
 * Dùng khoảng cách màu thật thay vì đoán theo tên màu: thanh được vẽ bằng dải màu chuyển sắc nên
 * mỗi cột có thể lệch vài đơn vị — đoán theo "màu vàng" sẽ làm mất cả đoạn đã phát.
 */
function makePixelMapper(palette = DEFAULT_PALETTE) {
  const cache = new Map();
  const solid = palette.map((color, index) => ({ color, index })).filter((item) => item.index !== TRANSPARENT);
  return ([r, g, b, a]) => {
    if (a === 0) return TRANSPARENT;
    const key = (r << 16) | (g << 8) | b;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    let best = TRACK;
    let bestDistance = Infinity;
    for (const { color, index } of solid) {
      const distance = (color[0] - r) ** 2 + (color[1] - g) ** 2 + (color[2] - b) ** 2;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = index;
        if (distance === 0) break;
      }
    }
    cache.set(key, best);
    return best;
  };
}

/**
 * Vẽ `frames` khung thanh tiến trình, mỗi khung cách nhau `stepSeconds` giây thật.
 *
 * @param {{position?:number, duration:number, seconds?:number, fps?:number, width?:number,
 *   height?:number, barHeight?:number}} options
 * @returns {Uint8Array[]} danh sách khung (chỉ số màu)
 */
export function renderProgressFrames({
  position = 0,
  duration = 0,
  seconds = 12,
  fps = 8,
  width = 900,
  height = 30,
  barHeight = 12,
  palette = DEFAULT_PALETTE,
} = {}) {
  const total = Math.max(0, Number(duration) || 0);
  const start = Math.max(0, Number(position) || 0);
  const frameCount = Math.max(1, Math.round((Number(seconds) || 12) * (Number(fps) || 8)));
  const step = 1 / (Number(fps) || 8);
  const mapper = makePixelMapper(palette);
  // Vẽ bằng ĐÚNG màu trong bảng màu để GIF không phải làm tròn màu (nhìn sạch, ít nhiễu).
  const paint = {
    width,
    height,
    barHeight,
    track: palette[TRACK],
    fillFrom: palette[FILL_FROM],
    fillTo: palette[FILL_FROM + FILL_STEPS - 1],
    knob: palette[KNOB],
  };
  const frames = [];

  for (let i = 0; i < frameCount; i += 1) {
    const at = total > 0 ? Math.min(total, start + i * step) : start;
    const { pixels } = drawProgressBar(at, total, paint);
    const indices = new Uint8Array(width * height);
    for (let p = 0; p < width * height; p += 1) {
      const base = p * 4;
      indices[p] = mapper([pixels[base], pixels[base + 1], pixels[base + 2], pixels[base + 3]]);
    }
    frames.push(indices);
  }

  return frames;
}

/**
 * Tạo thẳng file GIF thanh tiến trình động.
 *
 * @returns {{gif: Buffer, frames: number, delayMs: number, width: number, height: number}}
 */
export function renderProgressGif(options = {}) {
  const { seconds = 12, fps = 8, width = 900, height = 30, palette = DEFAULT_PALETTE, ...rest } = options;
  const frames = renderProgressFrames({ seconds, fps, width, height, palette, ...rest });
  const delayMs = Math.round(1000 / (Number(fps) || 8));
  const gif = encodeAnimatedGif({ width, height, frames, delayMs, palette });
  return { gif, frames: frames.length, delayMs, width, height };
}
