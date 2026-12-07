/**
 * Test health endpoint — panel coi tiến trình là "chết" nếu không mở cổng trong ~10s.
 */

import assert from 'node:assert/strict';
import { request } from 'node:http';
import { after, describe, it } from 'node:test';

import { startHealthServer } from '../src/index.js';

const logger = { info() {}, warning() {}, error() {}, critical() {}, debug() {} };

function fetchJson(port) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: '/', method: 'GET' }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(body) }));
    });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('timeout')));
    req.end();
  });
}

describe('startHealthServer', () => {
  const original = { ...process.env };
  after(() => {
    for (const key of ['HEALTH_PORT', 'SERVER_PORT', 'PORT']) delete process.env[key];
    Object.assign(process.env, original);
  });

  it('trả null khi panel không cấp cổng', () => {
    delete process.env.HEALTH_PORT;
    delete process.env.SERVER_PORT;
    delete process.env.PORT;
    assert.equal(startHealthServer(logger), null);
  });

  it('dùng SERVER_PORT của Pterodactyl và trả {"ok":true}', async () => {
    const port = 45000 + Math.floor(Math.random() * 2000);
    delete process.env.HEALTH_PORT;
    delete process.env.PORT;
    process.env.SERVER_PORT = String(port);
    const server = startHealthServer(logger);
    assert.ok(server, 'phải mở được health server');
    await new Promise((resolve) => server.once('listening', resolve));
    const response = await fetchJson(port);
    assert.equal(response.status, 200);
    assert.equal(response.json.ok, true);
    assert.ok(Number.isInteger(response.json.uptimeSeconds));
    await new Promise((resolve) => server.close(resolve));
  });
});
