'use strict';

/**
 * Pure 2-stage sacrifice finder & Static Exchange Evaluation (SEE) analyzer.
 *
 * Identifies legal moves that hang/sacrifice a minor or major piece (>= 2 net
 * material pawns via SEE) while keeping the mover in a better position and
 * without decreasing the evaluation bar.
 */

const PIECE_VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const SEE_VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 99 };

function isBlackSide(sideToMove) {
  return sideToMove === 'black' || sideToMove === 'b';
}

function indexToSquare(idx) {
  return `${'abcdefgh'[idx % 8]}${Math.floor(idx / 8) + 1}`;
}

function squareToIndex(sq) {
  if (!sq || sq.length < 2) return -1;
  const f = 'abcdefgh'.indexOf(sq[0]);
  const r = Number(sq[1]) - 1;
  if (f < 0 || f > 7 || r < 0 || r > 7) return -1;
  return r * 8 + f;
}

function fenToPieceBoard(fen) {
  const placement = String(fen || '').trim().split(/\s+/)[0] || '';
  const rows = placement.split('/');
  if (rows.length !== 8) return null;
  const board = Array(64).fill(null);
  for (let row = 0; row < 8; row++) {
    let file = 0;
    for (const ch of rows[row]) {
      if (/^[1-8]$/.test(ch)) {
        file += Number(ch);
        continue;
      }
      if (!/[pnbrqkPNBRQK]/.test(ch) || file > 7) return null;
      const rank = 7 - row;
      board[rank * 8 + file] = {
        type: ch.toLowerCase(),
        color: ch === ch.toUpperCase() ? 'w' : 'b',
        square: indexToSquare(rank * 8 + file),
      };
      file++;
    }
    if (file !== 8) return null;
  }
  return board;
}

function attackersOf(board, targetIndex, color) {
  const tf = targetIndex % 8;
  const tr = Math.floor(targetIndex / 8);
  const found = [];
  for (let i = 0; i < 64; i++) {
    const piece = board[i];
    if (!piece || piece.color !== color || i === targetIndex) continue;
    const ff = i % 8;
    const fr = Math.floor(i / 8);
    const dx = tf - ff;
    const dy = tr - fr;
    const ax = Math.abs(dx);
    const ay = Math.abs(dy);
    let attacks = false;
    if (piece.type === 'p') attacks = ax === 1 && dy === (color === 'w' ? 1 : -1);
    else if (piece.type === 'n') attacks = (ax === 1 && ay === 2) || (ax === 2 && ay === 1);
    else if (piece.type === 'k') attacks = Math.max(ax, ay) === 1;
    else {
      const diagonal = ax === ay && ax > 0;
      const straight = (dx === 0) !== (dy === 0);
      const canLine =
        piece.type === 'q'
          ? diagonal || straight
          : piece.type === 'b'
            ? diagonal
            : piece.type === 'r'
              ? straight
              : false;
      if (canLine) {
        const sx = Math.sign(dx);
        const sy = Math.sign(dy);
        let x = ff + sx;
        let y = fr + sy;
        let clear = true;
        while (x !== tf || y !== tr) {
          if (board[y * 8 + x]) {
            clear = false;
            break;
          }
          x += sx;
          y += sy;
        }
        attacks = clear;
      }
    }
    if (attacks) found.push({ piece, index: i });
  }
  return found;
}

function isKingInCheckOnBoard(board, color) {
  let kingIdx = -1;
  for (let i = 0; i < 64; i++) {
    if (board[i]?.color === color && board[i]?.type === 'k') {
      kingIdx = i;
      break;
    }
  }
  if (kingIdx < 0) return false;
  return attackersOf(board, kingIdx, color === 'w' ? 'b' : 'w').length > 0;
}

function applyMove(board, fromIdx, toIdx, { promo = null, epCaptureIdx = -1, rookFromIdx = -1, rookToIdx = -1 } = {}) {
  const next = board.slice();
  const moving = next[fromIdx];
  if (!moving) return next;
  next[fromIdx] = null;
  if (epCaptureIdx >= 0) next[epCaptureIdx] = null;
  if (rookFromIdx >= 0 && rookToIdx >= 0 && next[rookFromIdx]) {
    next[rookToIdx] = { ...next[rookFromIdx], square: indexToSquare(rookToIdx) };
    next[rookFromIdx] = null;
  }
  next[toIdx] = {
    type: promo || moving.type,
    color: moving.color,
    square: indexToSquare(toIdx),
  };
  return next;
}

function generateLegalMovesFromFen(fen) {
  const parts = String(fen || '').trim().split(/\s+/);
  const board = fenToPieceBoard(fen);
  if (!board) return null;
  const activeColor = parts[1] === 'b' ? 'b' : 'w';
  const enemyColor = activeColor === 'w' ? 'b' : 'w';
  const castling = parts[2] || '-';
  const epIdx = parts[3] && parts[3] !== '-' ? squareToIndex(parts[3]) : -1;
  const moves = [];

  const pushIfLegal = (fromIdx, toIdx, extra = {}) => {
    const moving = board[fromIdx];
    const target = board[toIdx];
    const afterBoard = applyMove(board, fromIdx, toIdx, extra);
    if (isKingInCheckOnBoard(afterBoard, activeColor)) return;
    const capturedValue =
      extra.epCaptureIdx >= 0
        ? 1
        : target && target.color === enemyColor
          ? PIECE_VALUES[target.type] || 0
          : 0;
    moves.push({
      uci: `${indexToSquare(fromIdx)}${indexToSquare(toIdx)}${extra.promo || ''}`,
      fromIdx,
      toIdx,
      movedPiece: moving,
      promo: extra.promo || null,
      capturedValue,
      afterBoard,
    });
  };

  const knightOffsets = [[-2,-1],[-2,1],[-1,-2],[-1,2],[1,-2],[1,2],[2,-1],[2,1]];
  const diagDirs = [[-1,-1],[-1,1],[1,-1],[1,1]];
  const orthDirs = [[-1,0],[1,0],[0,-1],[0,1]];

  for (let idx = 0; idx < 64; idx++) {
    const piece = board[idx];
    if (!piece || piece.color !== activeColor) continue;
    const f = idx % 8;
    const r = Math.floor(idx / 8);

    if (piece.type === 'p') {
      const dir = activeColor === 'w' ? 1 : -1;
      const startRank = activeColor === 'w' ? 1 : 6;
      const promoRank = activeColor === 'w' ? 7 : 0;
      const oneR = r + dir;
      if (oneR >= 0 && oneR <= 7) {
        const oneIdx = oneR * 8 + f;
        if (!board[oneIdx]) {
          if (oneR === promoRank) {
            for (const promo of ['q', 'r', 'b', 'n']) pushIfLegal(idx, oneIdx, { promo });
          } else {
            pushIfLegal(idx, oneIdx);
            if (r === startRank) {
              const twoIdx = (r + dir * 2) * 8 + f;
              if (!board[twoIdx]) pushIfLegal(idx, twoIdx);
            }
          }
        }
        for (const df of [-1, 1]) {
          const cf = f + df;
          if (cf < 0 || cf > 7) continue;
          const capIdx = oneR * 8 + cf;
          const target = board[capIdx];
          if (target && target.color === enemyColor) {
            if (oneR === promoRank) {
              for (const promo of ['q', 'r', 'b', 'n']) pushIfLegal(idx, capIdx, { promo });
            } else {
              pushIfLegal(idx, capIdx);
            }
          } else if (capIdx === epIdx) {
            const epCapIdx = r * 8 + cf;
            const epPawn = board[epCapIdx];
            if (epPawn && epPawn.color === enemyColor && epPawn.type === 'p') {
              pushIfLegal(idx, capIdx, { epCaptureIdx: epCapIdx });
            }
          }
        }
      }
      continue;
    }

    if (piece.type === 'n') {
      for (const [df, dr] of knightOffsets) {
        const nf = f + df;
        const nr = r + dr;
        if (nf < 0 || nf > 7 || nr < 0 || nr > 7) continue;
        const toIdx = nr * 8 + nf;
        if (board[toIdx]?.color === activeColor) continue;
        pushIfLegal(idx, toIdx);
      }
      continue;
    }

    if (piece.type === 'k') {
      for (let df = -1; df <= 1; df++) {
        for (let dr = -1; dr <= 1; dr++) {
          if (!df && !dr) continue;
          const nf = f + df;
          const nr = r + dr;
          if (nf < 0 || nf > 7 || nr < 0 || nr > 7) continue;
          const toIdx = nr * 8 + nf;
          if (board[toIdx]?.color === activeColor) continue;
          pushIfLegal(idx, toIdx);
        }
      }
      if (activeColor === 'w' && idx === 4 && !isKingInCheckOnBoard(board, 'w')) {
        if (castling.includes('K') && !board[5] && !board[6] && board[7]?.color === 'w' && board[7]?.type === 'r' &&
            !attackersOf(board, 5, 'b').length && !attackersOf(board, 6, 'b').length) {
          pushIfLegal(4, 6, { rookFromIdx: 7, rookToIdx: 5 });
        }
        if (castling.includes('Q') && !board[3] && !board[2] && !board[1] && board[0]?.color === 'w' && board[0]?.type === 'r' &&
            !attackersOf(board, 3, 'b').length && !attackersOf(board, 2, 'b').length) {
          pushIfLegal(4, 2, { rookFromIdx: 0, rookToIdx: 3 });
        }
      } else if (activeColor === 'b' && idx === 60 && !isKingInCheckOnBoard(board, 'b')) {
        if (castling.includes('k') && !board[61] && !board[62] && board[63]?.color === 'b' && board[63]?.type === 'r' &&
            !attackersOf(board, 61, 'w').length && !attackersOf(board, 62, 'w').length) {
          pushIfLegal(60, 62, { rookFromIdx: 63, rookToIdx: 61 });
        }
        if (castling.includes('q') && !board[59] && !board[58] && !board[57] && board[56]?.color === 'b' && board[56]?.type === 'r' &&
            !attackersOf(board, 59, 'w').length && !attackersOf(board, 58, 'w').length) {
          pushIfLegal(60, 58, { rookFromIdx: 56, rookToIdx: 59 });
        }
      }
      continue;
    }

    const dirs = piece.type === 'b' ? diagDirs : piece.type === 'r' ? orthDirs : [...diagDirs, ...orthDirs];
    for (const [df, dr] of dirs) {
      let nf = f + df;
      let nr = r + dr;
      while (nf >= 0 && nf <= 7 && nr >= 0 && nr <= 7) {
        const toIdx = nr * 8 + nf;
        const occupant = board[toIdx];
        if (!occupant) {
          pushIfLegal(idx, toIdx);
        } else {
          if (occupant.color === enemyColor) pushIfLegal(idx, toIdx);
          break;
        }
        nf += df;
        nr += dr;
      }
    }
  }

  return { board, activeColor, moves };
}

function findLeastValuableLegalAttacker(simBoard, targetIdx, side) {
  const attackers = attackersOf(simBoard, targetIdx, side)
    .map((a) => ({ ...a, val: SEE_VALUES[a.piece.type] || 99 }))
    .sort((a, b) => a.val - b.val);
  for (const candidate of attackers) {
    const nextSim = simBoard.slice();
    nextSim[targetIdx] = { ...candidate.piece, square: indexToSquare(targetIdx) };
    nextSim[candidate.index] = null;
    if (!isKingInCheckOnBoard(nextSim, side)) {
      return candidate;
    }
  }
  return null;
}

function seeGainBySide(board, targetIdx, firstColor) {
  const target = board[targetIdx];
  if (!target || target.color === firstColor) return 0;
  const sim = board.slice();
  const gains = [];
  let side = firstColor;
  let current = target;
  let guard = 0;

  while (guard++ < 32) {
    const atk = findLeastValuableLegalAttacker(sim, targetIdx, side);
    if (!atk) break;
    gains.push(SEE_VALUES[current.type] || 0);
    sim[targetIdx] = { ...atk.piece, square: indexToSquare(targetIdx) };
    sim[atk.index] = null;
    current = sim[targetIdx];
    side = side === 'w' ? 'b' : 'w';
  }

  if (!gains.length) return 0;
  let best = 0;
  for (let i = gains.length - 1; i >= 0; i--) {
    best = Math.max(0, gains[i] - best);
  }
  return best;
}

function findBoardSacrificeCandidates(fen) {
  const pos = generateLegalMovesFromFen(fen);
  if (!pos || !pos.moves.length) {
    return { activeColor: pos?.activeColor || 'w', sacMoves: [], sacMap: new Map() };
  }

  const { board, activeColor, moves } = pos;
  const enemyColor = activeColor === 'w' ? 'b' : 'w';
  const beforeSeeCache = new Map();
  const getBeforeSee = (idx) => {
    if (!beforeSeeCache.has(idx)) beforeSeeCache.set(idx, seeGainBySide(board, idx, enemyColor));
    return beforeSeeCache.get(idx);
  };

  const sacEntries = [];
  for (const move of moves) {
    const movedType = move.promo || move.movedPiece.type;
    const landingLoss = seeGainBySide(move.afterBoard, move.toIdx, enemyColor);
    const directNetSac = ['n', 'b', 'r', 'q'].includes(movedType)
      ? Math.max(0, landingLoss - move.capturedValue)
      : 0;

    let bestExposedSac = 0;
    let exposedType = null;
    let exposedNewlyHung = false;
    for (let idx = 0; idx < 64; idx++) {
      if (idx === move.toIdx) continue;
      const p = move.afterBoard[idx];
      if (!p || p.color !== activeColor || !['n', 'b', 'r', 'q'].includes(p.type)) continue;
      const afterSee = seeGainBySide(move.afterBoard, idx, enemyColor);
      const net = afterSee - move.capturedValue;
      if (net < 2) continue;
      const beforePiece = board[idx];
      const beforeSee =
        beforePiece && beforePiece.color === activeColor && beforePiece.type === p.type
          ? getBeforeSee(idx)
          : 0;
      if (net > bestExposedSac || (net === bestExposedSac && afterSee > beforeSee && !exposedNewlyHung)) {
        bestExposedSac = net;
        exposedType = p.type;
        exposedNewlyHung = afterSee > beforeSee;
      }
    }

    if (directNetSac >= 2) {
      sacEntries.push({
        move: move.uci,
        sacPawns: directNetSac,
        sacPiece: movedType,
        sacKind: 'direct',
        priority: 300 + directNetSac * 10,
      });
    } else if (bestExposedSac >= 2 && exposedNewlyHung) {
      sacEntries.push({
        move: move.uci,
        sacPawns: bestExposedSac,
        sacPiece: exposedType,
        sacKind: 'exposed',
        priority: 200 + bestExposedSac * 10,
      });
    } else if (bestExposedSac >= 3) {
      sacEntries.push({
        move: move.uci,
        sacPawns: bestExposedSac,
        sacPiece: exposedType,
        sacKind: 'hanging',
        priority: 100 + bestExposedSac * 10,
      });
    }
  }

  sacEntries.sort((a, b) => b.priority - a.priority || b.sacPawns - a.sacPawns);
  const trimmed = sacEntries.slice(0, 10);
  const sacMap = new Map(trimmed.map((item) => [item.move, item]));
  return { activeColor, sacMoves: trimmed.map((item) => item.move), sacMap };
}

function getMoverScoreFromSnapshot(snap, sideToMove) {
  if (!snap || !snap.evaluation) return null;
  const povFactor = isBlackSide(sideToMove) ? -1 : 1;
  if (snap.evaluation.type === 'cp') {
    const rawWhiteCp = Number.isFinite(Number(snap.evaluation.rawCp))
      ? Number(snap.evaluation.rawCp)
      : Math.round(Number(snap.evaluation.value) * 100);
    if (!Number.isFinite(rawWhiteCp)) return null;
    return { type: 'cp', cp: rawWhiteCp * povFactor, whiteCp: rawWhiteCp, mate: null, whiteMate: null };
  }
  if (snap.evaluation.type === 'mate') {
    const whiteMate = Number(snap.evaluation.value);
    if (!Number.isFinite(whiteMate)) return null;
    return {
      type: 'mate',
      mate: whiteMate === 0 ? 0 : whiteMate * povFactor,
      whiteMate,
      cp: null,
      whiteCp: null,
    };
  }
  return null;
}

function evaluateSacFinderCandidates({
  lines,
  bestMoveHint = null,
  sideToMove,
  sacMap,
  maxDropCp = 15,
  minAdvantageCp = 35,
  maxResults = 4,
}) {
  const valid = (Array.isArray(lines) ? lines : [])
    .filter((l) => l && l.bestmove)
    .sort((a, b) => (a.multipv || 999) - (b.multipv || 999));

  if (!valid.length) {
    return { bestMove: bestMoveHint, candidates: [], reason: 'no_moves' };
  }

  let anchorLine = valid[0];
  let anchorScore = getMoverScoreFromSnapshot(anchorLine, sideToMove);
  if (bestMoveHint) {
    const hinted = valid.find((l) => l.bestmove === bestMoveHint);
    const hintedScore = getMoverScoreFromSnapshot(hinted, sideToMove);
    const hintedBetter =
      hintedScore &&
      (!anchorScore ||
        (hintedScore.type === 'mate' &&
          hintedScore.mate > 0 &&
          (anchorScore.type !== 'mate' || anchorScore.mate <= 0 || hintedScore.mate < anchorScore.mate)) ||
        (hintedScore.type === 'cp' && anchorScore.type === 'cp' && hintedScore.cp > anchorScore.cp));
    if (hinted && hintedBetter) {
      anchorLine = hinted;
      anchorScore = hintedScore;
    }
  }

  if (!anchorScore) {
    return { bestMove: anchorLine.bestmove || bestMoveHint, candidates: [], reason: 'no_score' };
  }
  if (
    (anchorScore.type === 'cp' && anchorScore.cp < minAdvantageCp) ||
    (anchorScore.type === 'mate' && anchorScore.mate <= 0)
  ) {
    return { bestMove: anchorLine.bestmove, candidates: [], reason: 'not_better_position' };
  }

  const matches = [];
  const seen = new Set();
  for (const line of valid) {
    if (!line.bestmove || seen.has(line.bestmove)) continue;
    const sacInfo = sacMap.get(line.bestmove);
    if (!sacInfo) continue;
    seen.add(line.bestmove);

    const score = getMoverScoreFromSnapshot(line, sideToMove);
    if (!score) continue;

    let dropCp = 0;
    let evalPawns = 0;
    let evalLabel = '';
    if (score.type === 'mate') {
      if (score.mate <= 0) continue;
      if (anchorScore.type === 'mate' && anchorScore.mate > 0 && score.mate > anchorScore.mate + 2) continue;
      evalPawns = score.whiteMate > 0 ? 99 : -99;
      evalLabel = `#${Math.abs(score.mate)}`;
      dropCp = -500;
    } else {
      if (score.cp < minAdvantageCp) continue;
      if (anchorScore.type === 'mate' && anchorScore.mate > 0) continue;
      dropCp = Math.round(anchorScore.cp - score.cp);
      if (dropCp > maxDropCp) continue;
      evalPawns = Number((score.whiteCp / 100).toFixed(2));
      evalLabel = `${evalPawns >= 0 ? '+' : ''}${evalPawns.toFixed(2)}`;
    }

    matches.push({
      move: line.bestmove,
      sacPawns: sacInfo.sacPawns,
      sacPiece: sacInfo.sacPiece,
      sacKind: sacInfo.sacKind,
      dropCp,
      evalCp: score.whiteCp ?? null,
      evalPawns,
      mate: score.type === 'mate' ? score.mate : null,
      evalLabel,
      depth: line.depth || 0,
      pv: Array.isArray(line.pv) ? line.pv.slice(0, 6) : [line.bestmove],
    });
  }

  matches.sort((a, b) => {
    if (a.dropCp !== b.dropCp) return a.dropCp - b.dropCp;
    return b.sacPawns - a.sacPawns;
  });

  return {
    bestMove: anchorLine.bestmove,
    candidates: matches.slice(0, maxResults),
    reason: matches.length ? 'ok' : 'no_sac_keeps_eval',
  };
}

async function runSacFinderScan({
  fen,
  sideToMove,
  maxDropCp = 15,
  minAdvantageCp = 35,
  maxResults = 4,
  stage1Depth = 8,
  stage2Depth = 10,
  runMultiPv,
}) {
  const { sacMoves, sacMap } = findBoardSacrificeCandidates(fen);
  if (!sacMoves.length) {
    return {
      bestMove: null,
      candidates: [],
      candidateCount: 0,
      reason: 'no_board_sacs',
    };
  }

  const baseline = await runMultiPv({
    fen,
    sideToMove,
    targetDepth: stage1Depth,
    multiPv: 1,
    searchMoves: null,
  });

  if (baseline?.terminal) {
    return {
      bestMove: null,
      candidates: [],
      candidateCount: sacMoves.length,
      reason: 'terminal',
    };
  }

  const bestLine = baseline?.lines?.[0] || null;
  const bestScore = getMoverScoreFromSnapshot(bestLine, sideToMove);
  const bestMoveHint = bestLine?.bestmove || baseline?.bestmove || null;

  if (
    bestScore &&
    ((bestScore.type === 'cp' && bestScore.cp < minAdvantageCp - 25) ||
      (bestScore.type === 'mate' && bestScore.mate <= 0))
  ) {
    return {
      bestMove: bestMoveHint,
      candidates: [],
      candidateCount: sacMoves.length,
      reason: 'not_better_position',
    };
  }

  const searchMoves = bestMoveHint && !sacMap.has(bestMoveHint)
    ? [bestMoveHint, ...sacMoves]
    : [...sacMoves];

  const stage2 = await runMultiPv({
    fen,
    sideToMove,
    targetDepth: stage2Depth,
    multiPv: searchMoves.length,
    searchMoves,
  });

  if (stage2?.terminal) {
    return {
      bestMove: bestMoveHint,
      candidates: [],
      candidateCount: sacMoves.length,
      reason: 'terminal',
    };
  }

  const evaluated = evaluateSacFinderCandidates({
    lines: stage2?.lines || [],
    bestMoveHint,
    sideToMove,
    sacMap,
    maxDropCp,
    minAdvantageCp,
    maxResults,
  });

  return {
    ...evaluated,
    candidateCount: sacMoves.length,
  };
}

module.exports = {
  findBoardSacrificeCandidates,
  evaluateSacFinderCandidates,
  runSacFinderScan,
};
