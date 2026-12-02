'use strict';

const http = require('node:http');
const { sanitizeStreamerState } = require('./state-validator');

const DEFAULT_PORT = 47821;
const MAX_BODY_BYTES = 64 * 1024;

function isAllowedOrigin(origin) {
  if (!origin) return true; // Service worker fetch / local CLI health probes may omit Origin
  return (
    origin.startsWith('chrome-extension://') ||
    origin.startsWith('moz-extension://') ||
    origin.startsWith('http://127.0.0.1') ||
    origin.startsWith('http://localhost')
  );
}

function sendJson(res, statusCode, body) {
  const json = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(json),
  });
  res.end(json);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let bytes = 0;
    const chunks = [];

    req.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > MAX_BODY_BYTES) {
        const err = new Error('Payload too large');
        err.statusCode = 413;
        req.destroy(err);
        reject(err);
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        const err = new Error('Invalid JSON');
        err.statusCode = 400;
        reject(err);
      }
    });

    req.on('error', (err) => reject(err));
  });
}

function createBridgeServer({ port = DEFAULT_PORT, host = '127.0.0.1', getStatus, onStateUpdate } = {}) {
  let latestState = sanitizeStreamerState(null);

  const server = http.createServer(async (req, res) => {
    const origin = String(req.headers.origin || '');
    if (!isAllowedOrigin(origin)) {
      sendJson(res, 403, { ok: false, error: 'Origin not allowed' });
      return;
    }

    const reqUrl = String(req.url || '/').split('?')[0];

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': origin || '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      });
      res.end();
      return;
    }

    if (req.method === 'GET' && reqUrl === '/health') {
      const status = typeof getStatus === 'function' ? getStatus() : {};
      sendJson(res, 200, {
        ok: true,
        service: 'mujahi-streamer-companion',
        version: '1.0.0',
        ...status,
      });
      return;
    }

    if (req.method === 'POST' && reqUrl === '/state') {
      try {
        const parsed = await readJsonBody(req);
        latestState = sanitizeStreamerState(parsed);
        if (typeof onStateUpdate === 'function') {
          onStateUpdate(latestState);
        }
        sendJson(res, 200, { ok: true });
      } catch (err) {
        sendJson(res, err?.statusCode || 400, {
          ok: false,
          error: err?.message || 'Bad request',
        });
      }
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not found' });
  });

  return {
    server,
    getLatestState: () => latestState,
    start: () =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.removeListener('error', reject);
          resolve(server.address());
        });
      }),
    stop: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
      }),
  };
}

module.exports = {
  DEFAULT_PORT,
  createBridgeServer,
  isAllowedOrigin,
};
