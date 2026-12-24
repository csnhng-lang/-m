/**
 * Kho nhạc đã lưu: giữ file Opus trên đĩa để phát lại nhanh, khỏi tải lại từ TikTok
 * (kể cả khi TikTok chặn IP máy chủ).
 *
 * Cấu trúc:
 *   data/music-library/library.json   — danh mục bài đã lưu
 *   data/music-library/<id>.ogg       — file âm thanh
 *
 * Ghi atomic giống các store khác; file hỏng => MusicLibraryError, không ghi đè dữ liệu cũ.
 */

import { copyFile, mkdir, open, readdir, readFile, rename, stat, unlink } from 'node:fs/promises';
import path from 'node:path';

export const MUSIC_LIBRARY_VERSION = 1;

export class MusicLibraryError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MusicLibraryError';
  }
}

/** Bỏ dấu tiếng Việt + ký tự lạ để tạo tên bài dễ đọc. */
export function slugify(text, maxLength = 60) {
  return String(text ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, maxLength) || 'bai-hat';
}

/** "90 MB" / "1.2 MB" */
export function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(0)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

export class MusicLibrary {
  #items = [];
  #seq = 0;
  #loaded = false;
  #queue = Promise.resolve();

  constructor({ dir = 'data/music-library', now = () => new Date(), fs = null, maxItems = 200 } = {}) {
    this.dir = dir;
    this.path = path.join(dir, 'library.json');
    this.now = now;
    this.maxItems = maxItems;
    this.fs = fs ?? { mkdir, open, readFile, rename, unlink, copyFile, readdir, stat };
  }

  get size() {
    return this.#items.length;
  }

  get loaded() {
    return this.#loaded;
  }

  async load({ createIfMissing = true } = {}) {
    let raw = null;
    try {
      raw = await this.fs.readFile(this.path, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') {
        throw new MusicLibraryError(`Không đọc được ${this.path}: ${error.message}`);
      }
    }

    if (raw === null) {
      this.#items = [];
      this.#loaded = true;
      if (createIfMissing) await this.persist();
      return this;
    }

    let document;
    try {
      document = JSON.parse(raw);
    } catch (error) {
      throw new MusicLibraryError(`${this.path} không phải JSON hợp lệ: ${error.message}`);
    }
    const items = document?.items;
    if (!Array.isArray(items)) {
      throw new MusicLibraryError(`${this.path} sai cấu trúc (thiếu mảng items)`);
    }
    this.#items = items.filter((item) => item && typeof item.id === 'string');
    this.#loaded = true;
    return this;
  }

  /** Danh sách bài đã lưu, mới nhất trước. */
  list({ limit = null } = {}) {
    const items = [...this.#items].sort(
      (a, b) =>
        String(b.savedAt).localeCompare(String(a.savedAt)) || Number(b.seq ?? 0) - Number(a.seq ?? 0),
    );
    return limit ? items.slice(0, limit) : items;
  }

  get(id) {
    const key = String(id ?? '').trim().toLowerCase();
    if (!key) return null;
    return (
      this.#items.find((item) => item.id === key) ??
      this.#items.find((item) => item.slug === key) ??
      this.#items.find((item) => item.id.startsWith(key)) ??
      null
    );
  }

  /** Đường dẫn file âm thanh của một bài đã lưu. */
  filePath(item) {
    return path.join(this.dir, item.fileName);
  }

  /**
   * Lưu một file Opus vào kho.
   * @returns {Promise<object>} bản ghi bài hát
   */
  async save({ oggPath, title, uploader = null, duration = 0, sourceUrl = null, savedBy = null }) {
    if (!oggPath) throw new MusicLibraryError('Thiếu file âm thanh để lưu.');
    await this.fs.mkdir(this.dir, { recursive: true });

    const stamp = this.now();
    const id = `${stamp.getTime().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    const slug = slugify(title);
    const fileName = `${slug}-${id}.ogg`;
    const target = path.join(this.dir, fileName);

    await this.fs.copyFile(oggPath, target);
    const info = await this.fs.stat(target).catch(() => null);

    // seq giúp giữ đúng thứ tự khi nhiều bài được lưu trong cùng một giây.
    this.#seq = Math.max(this.#seq, ...[0, ...this.#items.map((entry) => Number(entry.seq ?? 0))]) + 1;

    const item = {
      id,
      slug,
      seq: this.#seq,
      title: String(title ?? 'Không rõ tên').slice(0, 200),
      uploader: uploader ? String(uploader).slice(0, 100) : null,
      duration: Math.max(0, Math.round(Number(duration) || 0)),
      sourceUrl: sourceUrl ? String(sourceUrl).slice(0, 500) : null,
      savedBy,
      savedAt: stamp.toISOString(),
      fileName,
      sizeBytes: info?.size ?? 0,
    };

    this.#items.push(item);
    await this.#enforceLimit();
    await this.persist();
    return item;
  }

  /** Xoá một bài khỏi kho (kèm file). */
  async remove(id) {
    const item = this.get(id);
    if (!item) return null;
    this.#items = this.#items.filter((entry) => entry.id !== item.id);
    await this.fs.unlink(this.filePath(item)).catch(() => {});
    await this.persist();
    return item;
  }

  async #enforceLimit() {
    if (this.#items.length <= this.maxItems) return;
    const sorted = this.list();
    const drop = sorted.slice(this.maxItems);
    this.#items = sorted.slice(0, this.maxItems);
    for (const item of drop) {
      await this.fs.unlink(this.filePath(item)).catch(() => {});
    }
  }

  toJSON() {
    return { version: MUSIC_LIBRARY_VERSION, items: this.list() };
  }

  /** Ghi danh mục xuống đĩa (atomic). */
  async persist() {
    this.#queue = this.#queue.then(() => this.#write());
    return this.#queue;
  }

  async #write() {
    const document = { version: MUSIC_LIBRARY_VERSION, updated_at: this.now().toISOString(), items: this.list() };
    const payload = `${JSON.stringify(document, null, 2)}\n`;
    await this.fs.mkdir(this.dir, { recursive: true });
    const tmpPath = `${this.path}.${process.pid}.${Date.now()}.tmp`;
    let handle = null;
    try {
      handle = await this.fs.open(tmpPath, 'w');
      await handle.writeFile(payload, 'utf8');
      await handle.sync();
      await handle.close();
      handle = null;
      await this.fs.rename(tmpPath, this.path);
    } catch (error) {
      if (handle) await handle.close().catch(() => {});
      await this.fs.unlink(tmpPath).catch(() => {});
      throw new MusicLibraryError(`Không ghi được ${this.path}: ${error.message}`);
    }
  }
}
