'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createBridgeServer } = require('../src/bridge-server');
const { sanitizeStreamerState } = require('../src/state-validator');

test('sanitizeStreamerState keeps valid UCI arrows, FEN, and bounds while rejecting malformed inputs', () => {
  const clean = sanitizeStreamerState({
    enabled: true,
    visible: true,
    tabHidden: false,
    masterToggle: true,
    fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
    myColor: 'b',
    flipped: true,
    boardBounds: { x: 100.4, y: 200.6, width: 512, height: 512 },
    arrows: {
      d15: 'E7E5',
      d10: 'not-a-move',
      d5: 'c7c5',
      softMistake: 'g8f6',
    },
    superMode: {
      evalBar: true,
      evaluation: -0.35,
      hanging: ['e4', 'INVALID'],
      pv: ['e7e5', 'g1f3', 'bad'],
    },
  });

  assert.equal(clean.enabled, true);
  assert.equal(clean.visible, true);
  assert.equal(clean.flipped, true);
  assert.deepEqual(clean.boardBounds, { x: 100, y: 201, width: 512, height: 512 });
  assert.deepEqual(clean.arrows, { d15: 'e7e5', d5: 'c7c5', softMistake: 'g8f6' });
  assert.deepEqual(clean.superMode.hanging, ['e4']);
  assert.deepEqual(clean.superMode.pv, ['e7e5', 'g1f3']);
});

test('sanitizeStreamerState forces visible=false when tabHidden or masterToggle is false', () => {
  const hidden = sanitizeStreamerState({
    enabled: true,
    visible: true,
    tabHidden: true,
    boardBounds: { x: 10, y: 10, width: 400, height: 400 },
  });
  assert.equal(hidden.visible, false);

  const masterOff = sanitizeStreamerState({
    enabled: true,
    visible: true,
    masterToggle: false,
    boardBounds: { x: 10, y: 10, width: 400, height: 400 },
  });
  assert.equal(masterOff.visible, false);
});

test('createBridgeServer handles /health, /state, and blocks untrusted web origins', async (t) => {
  let received = null;
  const bridge = createBridgeServer({
    port: 0,
    host: '127.0.0.1',
    getStatus: () => ({ mode: 'overlay', visible: Boolean(received?.visible) }),
    onStateUpdate: (next) => {
      received = next;
    },
  });

  const addr = await bridge.start();
  t.after(() => bridge.stop());

  const baseUrl = `http://127.0.0.1:${addr.port}`;

  // Untrusted external origin is rejected
  const evilRes = await fetch(`${baseUrl}/state`, {
    method: 'POST',
    headers: {
      Origin: 'https://evil.example',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ enabled: true }),
  });
  assert.equal(evilRes.status, 403);

  // Extension origin is accepted
  const postRes = await fetch(`${baseUrl}/state`, {
    method: 'POST',
    headers: {
      Origin: 'chrome-extension://abcdefghijklmnop',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      enabled: true,
      visible: true,
      fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      boardBounds: { x: 250, y: 120, width: 480, height: 480 },
      arrows: { d15: 'e2e4', d10: 'd2d4' },
    }),
  });
  assert.equal(postRes.status, 200);
  const postJson = await postRes.json();
  assert.equal(postJson.ok, true);
  assert.equal(received?.arrows?.d15, 'e2e4');

  const healthRes = await fetch(`${baseUrl}/health`);
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.ok, true);
  assert.equal(health.service, 'mujahi-streamer-companion');
  assert.equal(health.visible, true);
});
