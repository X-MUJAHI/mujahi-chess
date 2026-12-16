'use strict';

const { applyUciMoveToFen } = require('./sacrifices');

function isBlackSide(sideToMove) {
  return sideToMove === 'black' || sideToMove === 'b';
}

function formatEvalLabel({ whiteCp = null, whiteMate = null } = {}) {
  if (whiteMate !== null && whiteMate !== undefined && Number.isFinite(Number(whiteMate))) {
    const m = Number(whiteMate);
    if (m > 0) return `+M${m}`;
    if (m < 0) return `-M${Math.abs(m)}`;
    return '0.00';
  }
  if (!Number.isFinite(Number(whiteCp))) return '—';
  const pawns = Number(whiteCp) / 100;
  const rounded = Math.abs(pawns) < 0.005 ? 0 : pawns;
  return `${rounded >= 0 ? '+' : '-'}${Math.abs(rounded).toFixed(2)}`;
}

function extractWhiteScoreFromLine(line) {
  const ev = line?.evaluation;
  if (!ev) return null;
  if (ev.type === 'mate') {
    const whiteMate = Number(ev.value);
    if (!Number.isFinite(whiteMate)) return null;
    return { type: 'mate', whiteMate, whiteCp: null };
  }
  if (ev.type === 'cp') {
    const rawCp = Number.isFinite(Number(ev.rawCp))
      ? Number(ev.rawCp)
      : Number.isFinite(Number(ev.value))
        ? Math.round(Number(ev.value) * 100)
        : null;
    if (rawCp === null || !Number.isFinite(rawCp)) return null;
    return { type: 'cp', whiteCp: rawCp, whiteMate: null };
  }
  return null;
}

function computeWhiteWinPercentFromScore(score) {
  if (!score) return null;
  if (score.type === 'mate') {
    if (score.whiteMate > 0) return 100;
    if (score.whiteMate < 0) return 0;
    return 50;
  }
  if (!Number.isFinite(score.whiteCp)) return null;
  const clamped = Math.max(-4000, Math.min(4000, score.whiteCp));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * clamped)) - 1);
}

/**
 * Evaluates one specific candidate move using Stockfish `searchmoves` at `depth`.
 * Returns White-POV evaluation (+0.01 / -0.53 / +M3), opponent's best reply, and PV continuation.
 */
async function runMoveLabAnalysis({
  fen,
  sideToMove,
  move,
  depth = 15,
  runMultiPv,
}) {
  const cleanMove = String(move || '').trim().toLowerCase();
  const res = await runMultiPv({
    fen,
    sideToMove,
    targetDepth: depth,
    multiPv: 1,
    searchMoves: [cleanMove],
  });

  if (res?.terminal) {
    return {
      found: false,
      reason: 'terminal',
      move: cleanMove,
      opponentReply: null,
      evaluation: null,
      evalCp: null,
      mate: null,
      evalLabel: '—',
      whiteWinPercent: null,
      moverWinPercent: null,
      depth: 0,
      pv: [],
    };
  }

  const lines = Array.isArray(res?.lines) ? res.lines : [];
  const line = lines.find((l) => l && l.bestmove === cleanMove) || lines[0];
  if (!line || (line.bestmove && line.bestmove !== cleanMove)) {
    return {
      found: false,
      reason: 'illegal_move',
      move: cleanMove,
      opponentReply: null,
      evaluation: null,
      evalCp: null,
      mate: null,
      evalLabel: '—',
      whiteWinPercent: null,
      moverWinPercent: null,
      depth: 0,
      pv: [],
    };
  }

  const pv = Array.isArray(line.pv) && line.pv.length ? line.pv.slice(0, 8) : [cleanMove];
  let opponentReply = pv[1] || null;

  // Fallback for depth=1 or cache cutoff when PV lacks opponent reply
  if (!opponentReply) {
    const afterFen = applyUciMoveToFen(fen, cleanMove);
    if (afterFen) {
      const oppSide = isBlackSide(sideToMove) ? 'white' : 'black';
      const replyRes = await runMultiPv({
        fen: afterFen,
        sideToMove: oppSide,
        targetDepth: Math.max(4, Math.min(8, depth)),
        multiPv: 1,
        searchMoves: null,
      });
      const replyLine = replyRes?.lines?.[0];
      const replyMove = replyLine?.bestmove || replyRes?.bestmove || null;
      if (replyMove && replyMove !== '(none)') {
        opponentReply = replyMove;
        if (Array.isArray(replyLine?.pv) && replyLine.pv.length) {
          pv.push(...replyLine.pv.slice(0, 7));
        } else {
          pv.push(replyMove);
        }
      }
    }
  }

  const score = extractWhiteScoreFromLine(line);
  const whiteWin = computeWhiteWinPercentFromScore(score);
  const moverWin =
    whiteWin !== null ? Math.round(isBlackSide(sideToMove) ? 100 - whiteWin : whiteWin) : null;

  const evalCp = score?.type === 'cp' ? score.whiteCp : null;
  const evaluation =
    evalCp !== null ? Number((Math.abs(evalCp / 100) < 0.005 ? 0 : evalCp / 100).toFixed(2)) : null;
  const mate = score?.type === 'mate' ? score.whiteMate : null;
  const evalLabel = formatEvalLabel({ whiteCp: evalCp, whiteMate: mate });

  return {
    found: true,
    reason: 'ok',
    move: cleanMove,
    opponentReply,
    evaluation,
    evalCp,
    mate,
    evalLabel,
    whiteWinPercent: whiteWin !== null ? Math.round(whiteWin) : null,
    moverWinPercent: moverWin,
    depth: Number(line.depth) || depth,
    seldepth: line.seldepth || null,
    pv: pv.slice(0, 8),
  };
}

module.exports = {
  formatEvalLabel,
  extractWhiteScoreFromLine,
  runMoveLabAnalysis,
};
