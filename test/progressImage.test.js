/**
 * Test thanh tiến trình dạng ảnh: PNG hợp lệ, độ dài thanh đúng theo vị trí bài,
 * và thanh "chạy" (càng phát lâu càng nhiều điểm ảnh được tô).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { drawProgressBar, encodePng, renderProgressBarPng } from '../src/progressImage.js';

function readIhdr(png) {
  // 8 byte chữ ký + 4 độ dài + 4 "IHDR" rồi tới width/height
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

function countFill(pixels) {
  // Đếm điểm ảnh màu TÍM (phần đã phát). Nền thanh màu xám nên không bị tính.
  let total = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const [r, g, b, a] = [pixels[i], pixels[i + 1], pixels[i + 2], pixels[i + 3]];
    if (a === 255 && b > 200 && r > 100 && g < 200) total += 1;
  }
  return total;
}

describe('progressImage — thanh tiến trình vẽ bằng ảnh', () => {
  it('tạo ra file PNG hợp lệ, đúng kích thước', () => {
    const { png, width, height } = renderProgressBarPng(30, 120, { width: 320, height: 20 });
    assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.deepEqual(readIhdr(png), { width: 320, height: 20 });
    assert.ok(png.length < 4000, 'ảnh phải nhẹ để gửi lại mỗi 5 giây');
  });

  it('tỉ lệ đúng theo thời lượng bài', () => {
    assert.equal(drawProgressBar(0, 200).ratio, 0);
    assert.equal(drawProgressBar(100, 200).ratio, 0.5);
    assert.equal(drawProgressBar(200, 200).ratio, 1);
  });

  it('vị trí vượt quá bài thì kẹp lại, bài chưa rõ dài thì thanh rỗng', () => {
    assert.equal(drawProgressBar(999, 200).ratio, 1, 'không vượt quá 100%');
    assert.equal(drawProgressBar(-5, 200).ratio, 0, 'không âm');
    assert.equal(drawProgressBar(30, 0).ratio, 0, 'chưa rõ thời lượng thì thanh rỗng');
  });

  it('càng phát lâu thì phần tô càng dài (thanh chạy theo bài)', () => {
    const at = (seconds) => countFill(drawProgressBar(seconds, 213).pixels);
    const early = at(0);
    const quarter = at(53);
    const half = at(106);
    const almost = at(200);
    assert.ok(quarter > early, 'qua 1/4 bài phải dài hơn lúc đầu');
    assert.ok(half > quarter, 'qua nửa bài phải dài hơn 1/4');
    assert.ok(almost > half, 'gần hết bài phải dài nhất');
    // mỗi 5 giây (nhịp cập nhật) phải thấy thanh nhích thật
    assert.ok(at(60) > at(55), 'cách nhau 5 giây là thanh đã nhích');
  });

  it('núm phát đi từ trái sang phải', () => {
    // tâm núm = trung bình vị trí các điểm ảnh trắng
    const knobX = (seconds) => {
      const { width, height, pixels } = drawProgressBar(seconds, 100, { width: 100, height: 20 });
      let sum = 0;
      let count = 0;
      for (let x = 0; x < width; x += 1) {
        for (let y = 0; y < height; y += 1) {
          const i = (y * width + x) * 4;
          if (pixels[i] === 255 && pixels[i + 1] === 255 && pixels[i + 2] === 255) {
            sum += x;
            count += 1;
          }
        }
      }
      return count ? sum / count : -1;
    };
    assert.ok(knobX(0) < 10, 'đầu bài núm ở bên trái');
    assert.ok(knobX(50) > 40 && knobX(50) < 60, 'nửa bài núm ở giữa');
    assert.ok(knobX(100) > 90, 'hết bài núm ở bên phải');
  });

  it('encodePng tạo ảnh đúng kích thước bất kể nội dung', () => {
    const png = encodePng(3, 2, Buffer.alloc(3 * 2 * 4, 255));
    assert.deepEqual(readIhdr(png), { width: 3, height: 2 });
  });
});
