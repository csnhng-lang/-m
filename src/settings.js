/**
 * Cấu hình nhỏ lưu trong file JSON (ví dụ: kênh nhận thông báo kênh thoại).
 * Ghi atomic giống các store khác; file hỏng => SettingsError, không ghi đè.
 */

import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';

export const SETTINGS_VERSION = 1;

export class SettingsError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SettingsError';
  }
}

export class SettingsStore {
  #data = {};
  #loaded = false;
  #queue = Promise.resolve();

  constructor({ path, now = () => new Date(), fs = null } = {}) {
    if (!path) throw new SettingsError('Thiếu đường dẫn file cấu hình');
    this.path = path;
    this.now = now;
    this.fs = fs ?? { mkdir, open, readFile, rename, unlink };
  }

  async load({ createIfMissing = true } = {}) {
    let raw = null;
    try {
      raw = await this.fs.readFile(this.path, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') throw new SettingsError(`Không đọc được ${this.path}: ${error.message}`);
    }

    if (raw === null) {
      this.#data = {};
      this.#loaded = true;
      if (createIfMissing) await this.save();
      return this;
    }

    let document;
    try {
      document = JSON.parse(raw);
    } catch (error) {
      throw new SettingsError(`${this.path} không phải JSON hợp lệ: ${error.message}`);
    }
    if (!document || typeof document !== 'object' || Array.isArray(document.data)) {
      throw new SettingsError(`${this.path} sai cấu trúc (thiếu object data)`);
    }
    this.#data = { ...document.data };
    this.#loaded = true;
    return this;
  }

  get loaded() {
    return this.#loaded;
  }

  get(key, fallback = null) {
    const value = this.#data[key];
    return value === undefined ? fallback : value;
  }

  async set(key, value) {
    if (value === null || value === undefined) delete this.#data[key];
    else this.#data[key] = value;
    await this.save();
    return this.get(key, null);
  }

  toJSON() {
    return { ...this.#data };
  }

  async save() {
    this.#queue = this.#queue.then(() => this.#write());
    return this.#queue;
  }

  async #write() {
    const document = {
      version: SETTINGS_VERSION,
      updated_at: this.now().toISOString(),
      data: this.#data,
    };
    const payload = `${JSON.stringify(document, null, 2)}\n`;
    const dir = dirname(this.path);
    await this.fs.mkdir(dir, { recursive: true });
    const tmpPath = `${dir}/.${this.path.split('/').pop()}.${process.pid}.${Date.now()}.tmp`;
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
      throw new SettingsError(`Không ghi được ${this.path}: ${error.message}`);
    }
  }
}
