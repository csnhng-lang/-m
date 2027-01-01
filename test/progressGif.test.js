/**
 * Test thanh tiến trình ĐỘNG (GIF).
 *
 * Vì sao có file này: GIF là định dạng nhị phân tự dựng (bảng màu + LZW) — sai một bit là ảnh
 * không hiện hoặc hiện sai. Test ở đây **giải mã ngược** file GIF ra từng khung rồi kiểm tra:
 * đúng số khung, phần đã phát rộng dần theo thời gian, nền trong suốt, kích thước hợp lý.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { encodeAnimatedGif, renderProgressFrames, renderProgressGif } from '../src/progressGif.js';

// ---------------------------------------------------------------------------
// Bộ giải mã GIF tối giản (chỉ đọc được file do bot tạo: 1 bảng màu, không xen kẽ)
// ---------------------------------------------------------------------------
function lzwDecode(data, minCodeSize, pixelCount) {
  const clearCode = 1 << minCodeSize;
  const endCode = clearCode + 1;
  let codeSize = minCodeSize + 1;
  let dict = [];
  const reset = () => {
    dict = [];
    for (let i = 0; i < clearCode; i += 1) dict[i] = [i];
    dict[clearCode] = [];
    dict[endCode] = [];
    codeSize = minCodeSize + 1;
  };
  reset();

  const out = [];
  let bitBuffer = 0;
  let bitCount = 0;
  let pos = 0;
  let prev = null;

  const readCode = () => {
    while (bitCount < codeSize) {
      if (pos >= data.length) return endCode;
      bitBuffer |= data[pos] << bitCount;
      pos += 1;
      bitCount += 8;
    }
    const code = bitBuffer & ((1 << codeSize) - 1);
    bitBuffer >>= codeSize;
    bitCount -= codeSize;
    return code;
  };

  let code = readCode();
  if (code === clearCode) code = readCode();
  while (code !== endCode && out.length < pixelCount + 4096) {
    let entry;
    if (code === clearCode) {
      reset();
      code = readCode();
      if (code === endCode) break;
      entry = dict[code];
      out.push(...entry);
      prev = entry;
      code = readCode();
      continue;
    }
    if (dict[code]) {
      entry = dict[code];
    } else if (prev) {
      entry = [...prev, prev[0]];
    } else {
      throw new Error('GIF hỏng: mã LZW không hợp lệ');
    }
    out.push(...entry);
    if (prev) {
      dict.push([...prev, entry[0]]);
      if (dict.length === 1 << codeSize && codeSize < 12) codeSize += 1;
    }
    prev = entry;
    code = readCode();
  }
  return out;
}

function parseGif(buffer) {
  assert.equal(buffer.subarray(0, 6).toString('ascii'), 'GIF89a', 'phải là GIF89a');
  const width = buffer.readUInt16LE(6);
  const height = buffer.readUInt16LE(8);
  const packed = buffer[10];
  const tableSize = 2 ** ((packed & 0x07) + 1);
  let offset = 13;
  const palette = [];
  for (let i = 0; i < tableSize; i += 1) {
    palette.push([buffer[offset + i * 3], buffer[offset + i * 3 + 1], buffer[offset + i * 3 + 2]]);
  }
  offset += tableSize * 3;

  const frames = [];
  let delays = [];
  let pending = null;

  while (offset < buffer.length) {
    const block = buffer[offset];
    if (block === 0x3b) break; // trailer
    if (block === 0x21) {
      const label = buffer[offset + 1];
      offset += 2;
      if (label === 0xf9) {
        const size = buffer[offset];
        pending = {
          delay: buffer.readUInt16LE(offset + 2),
          transparent: buffer[offset + size] & 0x01 ? buffer[offset + 4] : null,
        };
        offset += 1 + size;
      }
      // bỏ qua các khối con tới byte 0
      while (buffer[offset] !== 0x00) offset += buffer[offset] + 1;
      offset += 1;
      if (label === 0xf9) delays.push(pending.delay);
      continue;
    }
    if (block === 0x2c) {
      const w = buffer.readUInt16LE(offset + 5);
      const h = buffer.readUInt16LE(offset + 7);
      const localPacked = buffer[offset + 9];
      offset += 10;
      if (localPacked & 0x80) offset += 3 * 2 ** ((localPacked & 0x07) + 1);
      const minCodeSize = buffer[offset];
      offset += 1;
      const chunks = [];
      while (buffer[offset] !== 0x00) {
        const size = buffer[offset];
        chunks.push(buffer.subarray(offset + 1, offset + 1 + size));
        offset += 1 + size;
      }
      offset += 1;
      const indices = lzwDecode(Buffer.concat(chunks), minCodeSize, w * h);
      frames.push({ width: w, height: h, indices });
      continue;
    }
    offset += 1; // byte lạ: bỏ qua cho lành
  }

  return { width, height, palette, frames, delays };
}

/** Đếm số điểm ảnh KHÔNG trong suốt ở hàng giữa của một khung (tức độ dài thanh đã vẽ). */
function barWidth(frame, palette, transparentIndex = 0) {
  const row = Math.floor(frame.height / 2);
  let count = 0;
  for (let x = 0; x < frame.width; x += 1) {
    const index = frame.indices[row * frame.width + x];
    if (index !== transparentIndex && palette[index]) count += 1;
  }
  return count;
}

/**
 * Điểm ảnh CUỐI của phần đã phát ở hàng giữa (tính cả núm tròn) — tức "núm đang ở đâu".
 * Bỏ qua nền trong suốt và màu nền thanh (xám).
 */
function fillEdge(frame, palette) {
  const row = Math.floor(frame.height / 2);
  let edge = 0;
  for (let x = 0; x < frame.width; x += 1) {
    const [r, g, b] = palette[frame.indices[row * frame.width + x]] ?? [0, 0, 0];
    const isEmpty = r === 0 && g === 0 && b === 0; // trong suốt (index 0)
    const isTrack = Math.abs(r - 43) < 12 && Math.abs(g - 47) < 12 && Math.abs(b - 58) < 12;
    if (!isEmpty && !isTrack) edge = x;
  }
  return edge;
}

describe('encodeAnimatedGif — file GIF hợp lệ', () => {
  it('đọc lại được: đúng kích thước, đúng số khung, có độ trễ', () => {
    const width = 40;
    const height = 10;
    // khung thứ n: 10 + 10n điểm ảnh vàng, phần còn lại TRONG SUỐT (index 0)
    const frames = [0, 1, 2].map((step) =>
      Array.from({ length: width * height }, (_, i) => (i % width < 10 + step * 10 ? 2 : 0)),
    );
    const gif = encodeAnimatedGif({ width, height, frames, delayMs: 120 });
    const parsed = parseGif(gif);

    assert.equal(parsed.width, width);
    assert.equal(parsed.height, height);
    assert.equal(parsed.frames.length, 3, 'phải có đủ 3 khung');
    assert.deepEqual(parsed.delays, [12, 12, 12], 'độ trễ 120ms = 12 (đơn vị 1/100 giây)');
    assert.equal(barWidth(parsed.frames[0], parsed.palette), 10);
    assert.equal(barWidth(parsed.frames[2], parsed.palette), 30);
  });

  it('không nhận khung sai kích thước / danh sách rỗng', () => {
    assert.throws(() => encodeAnimatedGif({ width: 10, height: 10, frames: [] }), /ít nhất 1 khung/);
    assert.throws(
      () => encodeAnimatedGif({ width: 10, height: 10, frames: [new Uint8Array(5)] }),
      /sai kích thước/,
    );
  });
});

describe('renderProgressGif — thanh chạy đúng thời lượng', () => {
  it('bài 200 giây, cửa sổ 4 giây @8fps: 32 khung, phần đã phát rộng dần', () => {
    const { gif, frames } = renderProgressGif({
      position: 100,
      duration: 200,
      seconds: 4,
      fps: 8,
      width: 300,
      height: 20,
      barHeight: 10,
    });
    assert.equal(frames, 32, '4 giây × 8 hình/giây');

    const parsed = parseGif(gif);
    assert.equal(parsed.frames.length, 32);

    const first = fillEdge(parsed.frames[0], parsed.palette);
    const last = fillEdge(parsed.frames[parsed.frames.length - 1], parsed.palette);
    // 100/200 giây = 50% của 300px = 150px (núm nằm ngay mốc đó, sai số vài điểm ảnh)
    assert.ok(Math.abs(first - 150) < 12, `khung đầu phải ở ~150px (nhận ${first})`);
    assert.ok(last > first, 'khung cuối phải xa hơn khung đầu');
    // 4 giây của bài 200 giây = 2% bề rộng = ~6 điểm ảnh
    assert.ok(Math.abs(last - (first + 6)) < 6, `khung cuối phải nhích thêm ~6px (nhận ${last - first})`);

    // Nền ngoài thanh phải trong suốt (để hợp cả nền sáng/tối của Discord)
    assert.equal(parsed.frames[0].indices[0], 0, 'góc ảnh trong suốt');
  });

  it('bài 3 tiếng vẫn nhích đều trong 4 giây', () => {
    // Ảnh rộng (4000px) mới thấy được bước nhích của bài dài: 4 giây / 3 tiếng ≈ 1,4 điểm ảnh
    const parsed = parseGif(
      renderProgressGif({ position: 3600, duration: 11065, seconds: 4, fps: 8, width: 4000, height: 12, barHeight: 8 }).gif,
    );
    const widths = parsed.frames.map((frame) => fillEdge(frame, parsed.palette));
    for (let i = 1; i < widths.length; i += 1) {
      assert.ok(widths[i] >= widths[i - 1], 'không được giật lùi');
    }
    assert.ok(widths.at(-1) > widths[0], 'phải tiến lên');
  });

  it('ảnh gửi kèm không quá nặng (dưới 200 KB với cửa sổ 10 giây)', () => {
    const { gif } = renderProgressGif({ position: 30, duration: 280, seconds: 10, fps: 8 });
    assert.ok(gif.length < 200 * 1024, `GIF ${(gif.length / 1024).toFixed(0)} KB — quá nặng để gửi mỗi 10 giây`);
    assert.ok(gif.length > 1000, 'file phải có dữ liệu thật');
  });

  it('vẽ khung không ném lỗi khi chưa biết thời lượng bài', () => {
    const frames = renderProgressFrames({ position: 0, duration: 0, seconds: 1, fps: 5, width: 20, height: 10 });
    assert.equal(frames.length, 5);
  });
});
