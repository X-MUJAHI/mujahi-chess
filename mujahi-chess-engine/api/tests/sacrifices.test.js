'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  analyzePvTradeoff,
  findBoardSacrificeCandidates,
  evaluateSacFinderCandidates,
  runSacFinderScan,
} = require('../src/utils/sacrifices');

test('findBoardSacrificeCandidates detects pawn sacs, indirect exposed pieces, and prevents queen blunders from crowding out pawns/minors', () => {
  // Position where White has an open Queen, Bishop, Knight, and can push e4-e5 hanging a pawn or play Bxf7+ / Ng5
  const fen = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQK2R w KQkq - 0 6';
  const { sacMoves, sacMap } = findBoardSacrificeCandidates(fen, { limit: 16 });

  assert.ok(sacMoves.length > 0, 'Expected candidate sacrifices');
  // Has pawn sacrifice candidates (sacPawns === 1, sacPiece === 'p')
  const pawnSacs = [...sacMap.values()].filter((s) => s.sacPiece === 'p');
  assert.ok(pawnSacs.length > 0, 'Expected at least one pawn sacrifice candidate');
  // Has minor piece sacrifice candidates (e.g. Bxf7+, Ng5, Nd5, etc.)
  const minorSacs = [...sacMap.values()].filter((s) => s.sacPiece === 'b' || s.sacPiece === 'n');
  assert.ok(minorSacs.length > 0, 'Expected minor piece sacrifice candidates');
});

test('findBoardSacrificeCandidates detects indirectly exposed friendly pieces when defender moves', () => {
  // White has Rook on d1 defending Knight on d4 which is attacked by Black Rook on d8
  // If White moves Rd1-e1, d4 Knight becomes newly hung (indirect sac)
  const fen = '3r2k1/5ppp/8/8/3N4/8/5PPP/3R2K1 w - - 0 1';
  const { sacMap } = findBoardSacrificeCandidates(fen, { limit: 16 });
  const exposed = sacMap.get('d1e1');
  assert.ok(exposed, 'Expected moving defender d1e1 to be detected as exposed sacrifice');
  assert.equal(exposed.sacKind, 'exposed');
  assert.equal(exposed.sacPiece, 'n');
  assert.equal(exposed.sacPawns, 3);
});

test('analyzePvTradeoff detects accepted sacrifice followed by winning pieces back', () => {
  // Legal Fried Liver-like Bxf7+ Kxf7 Nxe5+ Kg8 Nxc6
  const fen = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
  const res = analyzePvTradeoff(
    fen,
    ['c4f7', 'e8f7', 'f3e5', 'c6e5'],
    { sacPawns: 2, sacPiece: 'b', sacKind: 'direct' }
  );
  assert.equal(res.pvAccepted, true);
  assert.ok(res.dipPawns >= 2);
  assert.ok(res.regainedPawns >= 1);
  assert.ok(res.tradeKind === 'regain' || res.tradeKind === 'regain+');
});

test('evaluateSacFinderCandidates respects strict, balanced, and pure (>0) modes', () => {
  const fen = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
  const sacMap = new Map([
    ['c4f7', { move: 'c4f7', sacPawns: 2, sacPiece: 'b', sacKind: 'direct' }],
    ['f3g5', { move: 'f3g5', sacPawns: 3, sacPiece: 'n', sacKind: 'direct' }],
    ['d2d4', { move: 'd2d4', sacPawns: 1, sacPiece: 'p', sacKind: 'direct' }],
  ]);

  const lines = [
    { multipv: 1, bestmove: 'b1c3', depth: 12, evaluation: { type: 'cp', value: 1.5, rawCp: 150 }, pv: ['b1c3'] },
    { multipv: 2, bestmove: 'd2d4', depth: 12, evaluation: { type: 'cp', value: 1.4, rawCp: 140 }, pv: ['d2d4', 'e5d4'] }, // drop 10cp
    { multipv: 3, bestmove: 'c4f7', depth: 12, evaluation: { type: 'cp', value: 1.2, rawCp: 120 }, pv: ['c4f7', 'e8f7', 'f3e5', 'c6e5'] }, // drop 30cp, regains piece
    { multipv: 4, bestmove: 'f3g5', depth: 12, evaluation: { type: 'cp', value: 0.25, rawCp: 25 }, pv: ['f3g5', 'e8g8'] }, // drop 125cp, still > 0
  ];

  // Strict: only <= 15cp drop -> only d2d4
  const strictRes = evaluateSacFinderCandidates({
    fen,
    lines,
    bestMoveHint: 'b1c3',
    sideToMove: 'w',
    sacMap,
    mode: 'strict',
  });
  assert.deepEqual(strictRes.candidates.map((c) => c.move), ['d2d4']);

  // Balanced: <= 35cp drop -> both d2d4 and c4f7, and c4f7 gets regain ranking priority boost
  const balancedRes = evaluateSacFinderCandidates({
    fen,
    lines,
    bestMoveHint: 'b1c3',
    sideToMove: 'w',
    sacMap,
    mode: 'balanced',
  });
  assert.equal(balancedRes.candidates.length, 2);
  assert.ok(balancedRes.candidates.some((c) => c.move === 'c4f7'));
  assert.ok(balancedRes.candidates.some((c) => c.move === 'd2d4'));

  // Pure > 0: all 3 moves with eval > 0 pass
  const pureRes = evaluateSacFinderCandidates({
    fen,
    lines,
    bestMoveHint: 'b1c3',
    sideToMove: 'w',
    sacMap,
    mode: 'pure',
  });
  assert.equal(pureRes.candidates.length, 3);
  assert.ok(pureRes.candidates.some((c) => c.move === 'f3g5'));
});

test('runSacFinderScan uses depth 12 by default and allows >0 positions (e.g. +0.12)', async () => {
  const fen = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
  const depthsRequested = [];

  const scan = await runSacFinderScan({
    fen,
    sideToMove: 'w',
    mode: 'balanced',
    runMultiPv: async ({ targetDepth, searchMoves }) => {
      depthsRequested.push(targetDepth);
      if (!searchMoves) {
        return {
          terminal: false,
          bestmove: 'e1g1',
          lines: [{ multipv: 1, bestmove: 'e1g1', depth: targetDepth, evaluation: { type: 'cp', value: 0.12, rawCp: 12 }, pv: ['e1g1'] }],
        };
      }
      return {
        terminal: false,
        bestmove: 'e1g1',
        lines: [
          { multipv: 1, bestmove: 'e1g1', depth: targetDepth, evaluation: { type: 'cp', value: 0.12, rawCp: 12 }, pv: ['e1g1'] },
          { multipv: 2, bestmove: 'c4f7', depth: targetDepth, evaluation: { type: 'cp', value: 0.08, rawCp: 8 }, pv: ['c4f7', 'e8f7', 'f3e5'] },
        ],
      };
    },
  });

  assert.deepEqual(depthsRequested, [8, 12]);
  assert.equal(scan.reason, 'ok');
  assert.equal(scan.candidates[0].move, 'c4f7');
  assert.equal(scan.candidates[0].evalPawns, 0.08);
});
