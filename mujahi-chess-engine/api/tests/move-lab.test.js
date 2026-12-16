'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { runMoveLabAnalysis, formatEvalLabel } = require('../src/utils/move-lab');
const { validateMoveLabBody } = require('../src/middleware/validation');

test('formatEvalLabel formats positive, negative, zero, and mate evaluations cleanly', () => {
  assert.equal(formatEvalLabel({ whiteCp: 1 }), '+0.01');
  assert.equal(formatEvalLabel({ whiteCp: -53 }), '-0.53');
  assert.equal(formatEvalLabel({ whiteCp: 0 }), '+0.00');
  assert.equal(formatEvalLabel({ whiteMate: 3 }), '+M3');
  assert.equal(formatEvalLabel({ whiteMate: -2 }), '-M2');
});

test('runMoveLabAnalysis evaluates target move with searchmoves and extracts opponent reply', async () => {
  const seenCalls = [];
  const res = await runMoveLabAnalysis({
    fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    sideToMove: 'white',
    move: 'e2e4',
    depth: 18,
    runMultiPv: async (args) => {
      seenCalls.push(args);
      return {
        bestmove: 'e2e4',
        terminal: false,
        lines: [
          {
            multipv: 1,
            depth: 18,
            seldepth: 24,
            bestmove: 'e2e4',
            evaluation: { type: 'cp', rawCp: 28, value: 0.28 },
            pv: ['e2e4', 'c7c5', 'g1f3', 'd7d6'],
          },
        ],
      };
    },
  });

  assert.equal(seenCalls.length, 1);
  assert.deepEqual(seenCalls[0].searchMoves, ['e2e4']);
  assert.equal(seenCalls[0].targetDepth, 18);
  assert.equal(res.found, true);
  assert.equal(res.move, 'e2e4');
  assert.equal(res.opponentReply, 'c7c5');
  assert.equal(res.evalLabel, '+0.28');
  assert.equal(res.evaluation, 0.28);
  assert.equal(res.depth, 18);
});

test('runMoveLabAnalysis handles negative Black advantage and missing PV reply via post-move fallback', async () => {
  let callNum = 0;
  const res = await runMoveLabAnalysis({
    fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1',
    sideToMove: 'black',
    move: 'f7f6',
    depth: 15,
    runMultiPv: async (args) => {
      callNum++;
      if (callNum === 1) {
        return {
          bestmove: 'f7f6',
          terminal: false,
          lines: [
            {
              multipv: 1,
              depth: 15,
              bestmove: 'f7f6',
              evaluation: { type: 'cp', rawCp: 165, value: 1.65 },
              pv: ['f7f6'],
            },
          ],
        };
      }
      return {
        bestmove: 'd2d4',
        terminal: false,
        lines: [
          {
            multipv: 1,
            depth: 8,
            bestmove: 'd2d4',
            evaluation: { type: 'cp', rawCp: 165, value: 1.65 },
            pv: ['d2d4', 'g7g5'],
          },
        ],
      };
    },
  });

  assert.equal(callNum, 2);
  assert.equal(res.found, true);
  assert.equal(res.opponentReply, 'd2d4');
  assert.equal(res.evalLabel, '+1.65');
});

test('validateMoveLabBody validates fen, uci move, and depth up to server maxDepth', () => {
  const cfg = { engine: { defaultDepth: 15, maxDepth: 20, timeoutMs: 15000, maxTimeoutMs: 30000 } };
  const middleware = validateMoveLabBody(cfg);
  const req = {
    body: {
      fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      move: 'G1F3',
      depth: 19,
    },
  };
  let nextErr = null;
  middleware(req, {}, (e) => { nextErr = e; });
  assert.equal(nextErr, undefined);
  assert.equal(req.validatedMoveLab.move, 'g1f3');
  assert.equal(req.validatedMoveLab.depth, 19);

  const badReq = {
    body: {
      fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      move: 'Nf3',
      depth: 15,
    },
  };
  let badErr = null;
  middleware(badReq, {}, (e) => { badErr = e; });
  assert.equal(badErr?.code, 'INVALID_MOVE');
});
