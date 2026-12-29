/**
 * Thanh tiến trình vẽ bằng ảnh PNG — nhìn như thanh phát của trình video thật.
 *
 * Vì sao: thanh bằng ký tự (`▰▰🔘▱▱`) chỉ có ~18 nấc, bài 3 phút thì mỗi nấc ~10 giây nên nhìn
 * như đứng yên; bài 2 tiếng thì gần như không nhích. Vẽ ảnh rộng 640 điểm ảnh thì mỗi lần cập nhật
 * thanh nhích rất mịn, đúng cảm giác "đang chạy theo bài".
 *
 * Ảnh nhỏ (~1–2 KB) nên gửi lại mỗi 5 giây không tốn gì. Không dùng thư viện ngoài: tự dựng PNG
 * (RGBA + zlib) để bot không phải cài thêm gói nào.
 */

import { deflateSync } from 'node:zlib';

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let crc = -1;
  for (let i = 0; i < buffer.length; i += 1) crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuffer = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

/** Ghép buffer RGBA thành file PNG hợp lệ. */
export function encodePng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  // Mỗi hàng có 1 byte filter (0 = không lọc) đứng trước.
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const DEFAULTS = {
  // 900 x 30: đủ mịn để thanh nhích rõ trên điện thoại, ảnh vẫn chỉ ~1 KB.
  width: 900,
  height: 30,
  barHeight: 10,
  track: [43, 47, 58],
  fillFrom: [139, 92, 246],
  fillTo: [183, 148, 246],
  knob: [255, 255, 255],
};

/**
 * Vẽ thanh tiến trình ra buffer RGBA (tách riêng để test không cần giải mã PNG).
 *
 * @param {number} position giây đã phát
 * @param {number} duration tổng số giây của bài
 * @param {object} [options]
 * @returns {{width:number, height:number, pixels:Buffer, ratio:number}}
 */
export function drawProgressBar(position, duration, options = {}) {
  const opts = { ...DEFAULTS, ...options };
  const { width, height, barHeight } = opts;
  const total = Math.max(0, Number(duration) || 0);
  const played = Math.max(0, Math.min(total || Infinity, Number(position) || 0));
  const ratio = total > 0 ? played / total : 0;

  const pixels = Buffer.alloc(width * height * 4); // trong suốt
  const radius = barHeight / 2;
  const top = Math.round((height - barHeight) / 2);
  const fillWidth = Math.round((width - 2) * ratio);
  const knobRadius = radius + 2.5;
  const knobX = Math.min(width - knobRadius, Math.max(knobRadius, 1 + fillWidth));

  const set = (x, y, [r, g, b]) => {
    const index = (y * width + x) * 4;
    pixels[index] = r;
    pixels[index + 1] = g;
    pixels[index + 2] = b;
    pixels[index + 3] = 255;
  };

  for (let x = 0; x < width; x += 1) {
    for (let y = top; y < top + barHeight; y += 1) {
      // bo tròn hai đầu thanh
      if (x < radius && (x - radius) ** 2 + (y - top - radius + 0.5) ** 2 > radius ** 2) continue;
      if (x >= width - radius && (x - (width - radius - 1)) ** 2 + (y - top - radius + 0.5) ** 2 > radius ** 2) {
        continue;
      }
      if (x < fillWidth) {
        const mix = width > 1 ? x / (width - 1) : 0;
        set(x, y, [
          Math.round(opts.fillFrom[0] + (opts.fillTo[0] - opts.fillFrom[0]) * mix),
          Math.round(opts.fillFrom[1] + (opts.fillTo[1] - opts.fillFrom[1]) * mix),
          Math.round(opts.fillFrom[2] + (opts.fillTo[2] - opts.fillFrom[2]) * mix),
        ]);
      } else {
        set(x, y, opts.track);
      }
    }
  }

  // núm tròn ở vị trí đang phát
  for (let dx = -knobRadius; dx <= knobRadius; dx += 1) {
    for (let dy = -knobRadius; dy <= knobRadius; dy += 1) {
      if (dx * dx + dy * dy > knobRadius * knobRadius) continue;
      const x = Math.round(knobX + dx);
      const y = Math.round(height / 2 + dy);
      if (x < 0 || x >= width || y < 0 || y >= height) continue;
      set(x, y, opts.knob);
    }
  }

  return { width, height, pixels, ratio };
}

/** Vẽ + đóng gói thành PNG. */
export function renderProgressBarPng(position, duration, options = {}) {
  const { width, height, pixels, ratio } = drawProgressBar(position, duration, options);
  return { png: encodePng(width, height, pixels), width, height, ratio };
}
