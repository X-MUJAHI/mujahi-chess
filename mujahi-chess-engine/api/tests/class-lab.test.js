'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { runClassLabScan } = require('../src/utils/class-lab');
const { validateClassLabBody } = require('../src/middleware/validation');

test('runClassLabScan detects Great (!) when #1 has a sharp Win% gap over #2', async () => {
  const fen = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
  const res = await runClassLabScan({
    fen,
    sideToMove: 'white',
    depth: 15,
    maxResults: 4,
    runMultiPv: async ({ fen: targetFen, targetDepth, searchMoves }) => {
      if (targetFen === fen && !searchMoves && targetDepth === 15) {
        return {
          bestmove: 'e1g1',
          terminal: false,
          lines: [
            { multipv: 1, depth: 15, bestmove: 'e1g1', evaluation: { type: 'cp', rawCp: 220, value: 2.2 }, pv: ['e1g1', 'd7d6'] },
            { multipv: 2, depth: 15, bestmove: 'd2d3', evaluation: { type: 'cp', rawCp: 10, value: 0.1 }, pv: ['d2d3', 'd7d6'] },
          ],
        };
      }
      return { bestmove: 'd7d6', terminal: false, lines: [{ multipv: 1, depth: targetDepth, bestmove: 'd7d6', evaluation: { type: 'cp', rawCp: 10, value: 0.1 }, pv: ['d7d6', 'c2c3'] }] };
    },
  });

  const great = res.candidates.find((c) => c.move === 'e1g1');
  assert.ok(great, 'Expected e1g1 to be detected');
  assert.equal(great.classification, 'great');
  assert.equal(great.badge, '!');
});

test('runClassLabScan detects Brilliant (!!) when a hanging sac keeps Win% and improves at deep depth', async () => {
  const fen = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
  const res = await runClassLabScan({
    fen,
    sideToMove: 'white',
    depth: 16,
    maxResults: 4,
    runMultiPv: async ({ fen: targetFen, targetDepth, searchMoves }) => {
      if (targetFen === fen && !searchMoves && targetDepth === 16) {
        return {
          bestmove: 'c2c3',
          terminal: false,
          lines: [
            { multipv: 1, depth: 16, bestmove: 'c2c3', evaluation: { type: 'cp', rawCp: 80, value: 0.8 }, pv: ['c2c3', 'd7d6'] },
            { multipv: 2, depth: 16, bestmove: 'd2d3', evaluation: { type: 'cp', rawCp: 65, value: 0.65 }, pv: ['d2d3', 'd7d6'] },
          ],
        };
      }
      // Shallow D4 underestimates f3e5
      if (targetFen === fen && searchMoves && targetDepth <= 4) {
        return {
          bestmove: 'c2c3',
          terminal: false,
          lines: [
            { multipv: 1, depth: 4, bestmove: 'c2c3', evaluation: { type: 'cp', rawCp: 70, value: 0.7 }, pv: ['c2c3'] },
            { multipv: 2, depth: 4, bestmove: 'f3e5', evaluation: { type: 'cp', rawCp: -90, value: -0.9 }, pv: ['f3e5', 'c6e5'] },
          ],
        };
      }
      // Deep D16 proves f3e5 is great (+0.78)
      if (targetFen === fen && searchMoves && targetDepth === 16) {
        return {
          bestmove: 'f3e5',
          terminal: false,
          lines: [
            { multipv: 1, depth: 16, bestmove: 'f3e5', evaluation: { type: 'cp', rawCp: 78, value: 0.78 }, pv: ['f3e5', 'c6e5', 'd2d4'] },
          ],
        };
      }
      return {
        bestmove: 'd7d6',
        terminal: false,
        lines: [{ multipv: 1, depth: targetDepth, bestmove: 'd7d6', evaluation: { type: 'cp', rawCp: 78, value: 0.78 }, pv: ['d7d6', 'd2d4'] }],
      };
    },
  });

  const brilliant = res.candidates.find((c) => c.move === 'f3e5');
  assert.ok(brilliant, 'Expected f3e5 sacrifice to be detected as Brilliant');
  assert.equal(brilliant.classification, 'brilliant');
  assert.equal(brilliant.badge, '!!');
});

test('runClassLabScan detects Tricky when natural opponent capture falls into a losing punish line', async () => {
  const fen = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
  const res = await runClassLabScan({
    fen,
    sideToMove: 'white',
    depth: 15,
    maxResults: 4,
    runMultiPv: async ({ fen: targetFen, targetDepth, searchMoves }) => {
      if (targetFen === fen && !searchMoves && targetDepth === 15) {
        return {
          bestmove: 'd2d3',
          terminal: false,
          lines: [
            { multipv: 1, depth: 15, bestmove: 'd2d3', evaluation: { type: 'cp', rawCp: 45, value: 0.45 }, pv: ['d2d3', 'd7d6'] },
            { multipv: 2, depth: 15, bestmove: 'c2c3', evaluation: { type: 'cp', rawCp: 35, value: 0.35 }, pv: ['c2c3', 'd7d6'] },
          ],
        };
      }
      if (targetFen === fen && searchMoves && targetDepth <= 4) {
        return {
          bestmove: 'f3e5',
          terminal: false,
          lines: [
            { multipv: 1, depth: 4, bestmove: 'f3e5', evaluation: { type: 'cp', rawCp: -20, value: -0.2 }, pv: ['f3e5'] },
          ],
        };
      }
      if (targetFen === fen && searchMoves && targetDepth === 15) {
        return {
          bestmove: 'f3e5',
          terminal: false,
          lines: [
            { multipv: 1, depth: 15, bestmove: 'f3e5', evaluation: { type: 'cp', rawCp: -15, value: -0.15 }, pv: ['f3e5', 'e8g8'] },
          ],
        };
      }
      // After f3e5, opponent best reply e8g8 keeps -0.15, while greedy c6e5 blunders +2.40 to d2d4
      if (targetFen !== fen && searchMoves && searchMoves.includes('c6e5')) {
        return {
          bestmove: 'c6e5',
          terminal: false,
          lines: [
            { multipv: 1, depth: targetDepth, bestmove: 'c6e5', evaluation: { type: 'cp', rawCp: 240, value: 2.4 }, pv: ['c6e5', 'd2d4', 'c5d6'] },
          ],
        };
      }
      if (targetFen !== fen && !searchMoves) {
        return {
          bestmove: 'e8g8',
          terminal: false,
          lines: [
            { multipv: 1, depth: targetDepth, bestmove: 'e8g8', evaluation: { type: 'cp', rawCp: -15, value: -0.15 }, pv: ['e8g8', 'd2d4'] },
            { multipv: 2, depth: targetDepth, bestmove: 'c6e5', evaluation: { type: 'cp', rawCp: 240, value: 2.4 }, pv: ['c6e5', 'd2d4', 'c5d6'] },
          ],
        };
      }
      return { bestmove: 'd7d6', terminal: false, lines: [] };
    },
  });

  const tricky = res.candidates.find((c) => c.move === 'f3e5');
  assert.ok(tricky, 'Expected f3e5 to be flagged as Tricky');
  assert.equal(tricky.classification, 'tricky');
  assert.equal(tricky.badge, '🎭');
  assert.equal(tricky.opponentReply, 'c6e5');
  assert.equal(tricky.punishMove, 'd2d4');
});

test('validateClassLabBody accepts valid fen, depth up to maxDepth, and maxResults', () => {
  const cfg = { engine: { defaultDepth: 15, maxDepth: 20, timeoutMs: 15000, maxTimeoutMs: 30000 } };
  const middleware = validateClassLabBody(cfg);
  const req = {
    body: {
      fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      depth: 18,
      maxResults: 4,
    },
  };
  let err = null;
  middleware(req, {}, (e) => { err = e; });
  assert.equal(err, undefined);
  assert.equal(req.validatedClassLab.depth, 18);
  assert.equal(req.validatedClassLab.maxResults, 4);
});
