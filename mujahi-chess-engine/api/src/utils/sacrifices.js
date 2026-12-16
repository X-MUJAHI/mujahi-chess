'use strict';

/**
 * Pure 2-stage (+ optional 1-step-ahead trap check) sacrifice finder & SEE analyzer.
 *
 * Identifies legal moves that directly or indirectly hang material (pawn to queen,
 * >= 1 net pawn via SEE, plus overloaded-defender / soft-pin baits) while keeping
 * the mover's evaluation strictly positive (> 0), obeying strict / balanced / pure modes,
 * summarizing PV piece-regain trade-offs, and optionally evaluating whether capturing the
 * hanging piece is a mistake for the opponent (1 step ahead).
 */

const PIECE_VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const SEE_VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 99 };
const SAC_PIECE_TYPES = ['p', 'n', 'b', 'r', 'q'];

const SAC_FINDER_MODES = {
  strict: { mode: 'strict', maxDropCp: 15, minAdvantageCp: 1 },
  balanced: { mode: 'balanced', maxDropCp: 35, minAdvantageCp: 1 },
  pure: { mode: 'pure', maxDropCp: null, minAdvantageCp: 1 },
};

function normalizeSacFinderMode(rawMode) {
  if (rawMode === 'strict' || rawMode === 'balanced' || rawMode === 'pure') {
    return rawMode;
  }
  return 'balanced';
}

function resolveSacFinderPolicy({ mode, maxDropCp, minAdvantageCp, maxResults, trapCheck } = {}) {
  const normalizedMode = normalizeSacFinderMode(mode);
  const preset = SAC_FINDER_MODES[normalizedMode];
  const resolvedMinAdvantageCp =
    Number.isFinite(Number(minAdvantageCp)) && Number(minAdvantageCp) >= 0
      ? Number(minAdvantageCp)
      : preset.minAdvantageCp;
  let resolvedMaxDropCp = preset.maxDropCp;
  if (normalizedMode !== 'pure') {
    if (maxDropCp === null) {
      resolvedMaxDropCp = preset.maxDropCp;
    } else if (Number.isFinite(Number(maxDropCp)) && Number(maxDropCp) >= 0) {
      resolvedMaxDropCp = Number(maxDropCp);
    }
  } else {
    resolvedMaxDropCp = null;
  }
  const resolvedMaxResults =
    Number.isInteger(Number(maxResults)) && Number(maxResults) >= 1
      ? Math.min(6, Number(maxResults))
      : 4;
  return {
    mode: normalizedMode,
    maxDropCp: resolvedMaxDropCp,
    minAdvantageCp: resolvedMinAdvantageCp,
    maxResults: resolvedMaxResults,
    trapCheck: Boolean(trapCheck),
  };
}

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

function pieceBoardToPlacement(board) {
  const rows = [];
  for (let rank = 7; rank >= 0; rank--) {
    let rowStr = '';
    let empty = 0;
    for (let file = 0; file < 8; file++) {
      const p = board[rank * 8 + file];
      if (!p) {
        empty++;
      } else {
        if (empty > 0) {
          rowStr += String(empty);
          empty = 0;
        }
        rowStr += p.color === 'w' ? p.type.toUpperCase() : p.type.toLowerCase();
      }
    }
    if (empty > 0) rowStr += String(empty);
    rows.push(rowStr);
  }
  return rows.join('/');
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

function applyUciMoveToBoard(board, uci) {
  if (!board || !uci || uci.length < 4) return null;
  const fromIdx = squareToIndex(uci.slice(0, 2));
  const toIdx = squareToIndex(uci.slice(2, 4));
  const promo = uci.length >= 5 && 'qrbn'.includes(uci[4]) ? uci[4] : null;
  if (fromIdx < 0 || toIdx < 0) return null;
  const moving = board[fromIdx];
  if (!moving) return null;

  let epCaptureIdx = -1;
  if (moving.type === 'p' && fromIdx % 8 !== toIdx % 8 && !board[toIdx]) {
    const capIdx = Math.floor(fromIdx / 8) * 8 + (toIdx % 8);
    if (board[capIdx]?.type === 'p' && board[capIdx]?.color !== moving.color) {
      epCaptureIdx = capIdx;
    }
  }

  let rookFromIdx = -1;
  let rookToIdx = -1;
  if (moving.type === 'k' && Math.abs((toIdx % 8) - (fromIdx % 8)) === 2) {
    const rankBase = Math.floor(fromIdx / 8) * 8;
    if ((toIdx % 8) === 6) {
      rookFromIdx = rankBase + 7;
      rookToIdx = rankBase + 5;
    } else if ((toIdx % 8) === 2) {
      rookFromIdx = rankBase;
      rookToIdx = rankBase + 3;
    }
  }

  return applyMove(board, fromIdx, toIdx, { promo, epCaptureIdx, rookFromIdx, rookToIdx });
}

function applyUciMoveToFen(fen, uci) {
  const parts = String(fen || '').trim().split(/\s+/);
  const board = fenToPieceBoard(fen);
  if (!board || !uci || uci.length < 4) return null;
  const fromIdx = squareToIndex(uci.slice(0, 2));
  const toIdx = squareToIndex(uci.slice(2, 4));
  const promo = uci.length >= 5 && 'qrbn'.includes(uci[4]) ? uci[4] : null;
  if (fromIdx < 0 || toIdx < 0) return null;
  const moving = board[fromIdx];
  if (!moving) return null;

  const active = parts[1] === 'b' ? 'b' : 'w';
  const nextActive = active === 'w' ? 'b' : 'w';
  const target = board[toIdx];

  let epCaptureIdx = -1;
  if (moving.type === 'p' && fromIdx % 8 !== toIdx % 8 && !target) {
    const capIdx = Math.floor(fromIdx / 8) * 8 + (toIdx % 8);
    if (board[capIdx]?.type === 'p' && board[capIdx]?.color !== moving.color) {
      epCaptureIdx = capIdx;
    }
  }

  let rookFromIdx = -1;
  let rookToIdx = -1;
  if (moving.type === 'k' && Math.abs((toIdx % 8) - (fromIdx % 8)) === 2) {
    const rankBase = Math.floor(fromIdx / 8) * 8;
    if ((toIdx % 8) === 6) {
      rookFromIdx = rankBase + 7;
      rookToIdx = rankBase + 5;
    } else if ((toIdx % 8) === 2) {
      rookFromIdx = rankBase;
      rookToIdx = rankBase + 3;
    }
  }

  const nextBoard = applyMove(board, fromIdx, toIdx, { promo, epCaptureIdx, rookFromIdx, rookToIdx });

  let castling = parts[2] && parts[2] !== '-' ? parts[2] : '';
  if (castling) {
    if (moving.type === 'k') {
      castling = active === 'w' ? castling.replace(/[KQ]/g, '') : castling.replace(/[kq]/g, '');
    }
    if (fromIdx === 7 || toIdx === 7) castling = castling.replace('K', '');
    if (fromIdx === 0 || toIdx === 0) castling = castling.replace('Q', '');
    if (fromIdx === 63 || toIdx === 63) castling = castling.replace('k', '');
    if (fromIdx === 56 || toIdx === 56) castling = castling.replace('q', '');
  }
  const castlingStr = castling || '-';

  let epStr = '-';
  if (moving.type === 'p' && Math.abs(Math.floor(toIdx / 8) - Math.floor(fromIdx / 8)) === 2) {
    const midRank = (Math.floor(fromIdx / 8) + Math.floor(toIdx / 8)) / 2;
    epStr = indexToSquare(midRank * 8 + (fromIdx % 8));
  }

  const prevHalf = Number.parseInt(parts[4] || '0', 10) || 0;
  const prevFull = Number.parseInt(parts[5] || '1', 10) || 1;
  const resetHalf = moving.type === 'p' || Boolean(target) || epCaptureIdx >= 0;
  const nextHalf = resetHalf ? 0 : prevHalf + 1;
  const nextFull = active === 'b' ? prevFull + 1 : prevFull;

  return `${pieceBoardToPlacement(nextBoard)} ${nextActive} ${castlingStr} ${epStr} ${nextHalf} ${nextFull}`;
}

function computeMaterialDiff(board, moverColor) {
  let diff = 0;
  for (let i = 0; i < 64; i++) {
    const p = board[i];
    if (!p) continue;
    const val = PIECE_VALUES[p.type] || 0;
    diff += p.color === moverColor ? val : -val;
  }
  return diff;
}

function analyzePvTradeoff(fen, pv, sacInfo = null) {
  const board = fenToPieceBoard(fen);
  const activeColor = (String(fen || '').trim().split(/\s+/)[1] || 'w') === 'b' ? 'b' : 'w';
  if (!board || !Array.isArray(pv) || !pv.length) {
    return {
      pvAccepted: false,
      dipPawns: 0,
      regainedPawns: 0,
      netTradePawns: 0,
      tradeKind: sacInfo ? 'bait' : 'attack',
    };
  }

  const startDiff = computeMaterialDiff(board, activeColor);
  let sim = board;
  let afterMoveDiff = startDiff;
  let prevDiff = startDiff;
  let minDuringTrade = startDiff;
  let tradeCapturedByEnemy = false;
  let regainedAfterTrade = 0;
  let firstEnemyCaptured = false;

  for (let ply = 0; ply < pv.length && ply < 12; ply++) {
    const next = applyUciMoveToBoard(sim, pv[ply]);
    if (!next) break;
    sim = next;
    const diff = computeMaterialDiff(sim, activeColor);

    if (ply === 0) {
      afterMoveDiff = diff;
      minDuringTrade = diff;
      prevDiff = diff;
      continue;
    }

    if (ply % 2 === 1) {
      if (diff < prevDiff) {
        if (ply === 1) firstEnemyCaptured = true;
        tradeCapturedByEnemy = true;
        minDuringTrade = Math.min(minDuringTrade, diff);
      }
    } else if (tradeCapturedByEnemy) {
      regainedAfterTrade = Math.max(regainedAfterTrade, diff - minDuringTrade);
    }

    prevDiff = diff;
  }

  const finalDiff = prevDiff;
  const dipFromStart = tradeCapturedByEnemy ? Math.max(0, startDiff - minDuringTrade) : 0;
  const dipFromAfterMove = tradeCapturedByEnemy ? Math.max(0, afterMoveDiff - minDuringTrade) : 0;
  const dipPawns = Math.max(dipFromStart, dipFromAfterMove);
  const regainedPawns = tradeCapturedByEnemy ? Math.max(0, regainedAfterTrade) : 0;
  const netTradePawns = finalDiff - startDiff;

  let tradeKind = 'attack';
  if (regainedPawns >= 1 && netTradePawns >= 0) {
    tradeKind = 'regain+';
  } else if (regainedPawns >= 1) {
    tradeKind = 'regain';
  } else if (!tradeCapturedByEnemy && sacInfo) {
    tradeKind = 'bait';
  }

  return {
    pvAccepted: firstEnemyCaptured || tradeCapturedByEnemy,
    dipPawns,
    regainedPawns,
    netTradePawns,
    tradeKind,
  };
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

function findOverloadOrPinSac(afterBoard, activeColor, enemyColor, excludeIdx, capturedValue) {
  let best = null;
  const attackedFriendly = [];
  for (let idx = 0; idx < 64; idx++) {
    const p = afterBoard[idx];
    if (!p || p.color !== activeColor || !SAC_PIECE_TYPES.includes(p.type)) continue;
    const enemyAtks = attackersOf(afterBoard, idx, enemyColor);
    if (enemyAtks.length) {
      attackedFriendly.push({ idx, piece: p, enemyAtks });
    }
  }

  for (const target of attackedFriendly) {
    if (target.idx === excludeIdx) continue;
    const targetVal = PIECE_VALUES[target.piece.type] || 0;
    if (targetVal - capturedValue < 1) continue;
    if (seeGainBySide(afterBoard, target.idx, enemyColor) > 0) continue;

    const defs = attackersOf(afterBoard, target.idx, activeColor);
    if (defs.length !== 1 || defs[0].piece.type === 'k') continue;
    const def = defs[0];

    const sim = afterBoard.slice();
    sim[def.index] = null;

    // 1) Soft-pin check: removing the sole defender exposes a Queen/Rook (or >=4 mat piece) to enemy capture
    for (let hIdx = 0; hIdx < 64; hIdx++) {
      if (hIdx === target.idx || hIdx === def.index) continue;
      const hp = sim[hIdx];
      if (!hp || hp.color !== activeColor || (hp.type !== 'q' && hp.type !== 'r')) continue;
      if (seeGainBySide(afterBoard, hIdx, enemyColor) === 0 && seeGainBySide(sim, hIdx, enemyColor) >= 4) {
        const net = targetVal - capturedValue;
        if (!best || net > best.sacPawns) {
          best = { sacPawns: net, sacPiece: target.piece.type, sacKind: 'pin', hungSquare: indexToSquare(target.idx) };
        }
      }
    }

    // 2) Overloaded defender check: removing the sole defender leaves another attacked friendly piece hanging
    for (const other of attackedFriendly) {
      if (other.idx === target.idx || other.idx === def.index) continue;
      const otherNet = seeGainBySide(sim, other.idx, enemyColor) - capturedValue;
      if (otherNet >= 1) {
        const net = Math.max(1, Math.min(targetVal - capturedValue, otherNet));
        if (!best || net > best.sacPawns) {
          best = { sacPawns: net, sacPiece: target.piece.type, sacKind: 'overload', hungSquare: indexToSquare(target.idx) };
        }
      }
    }
  }
  return best;
}

function selectBalancedSacCandidates(entries, limit = 22) {
  const byScoreDesc = [...entries].sort((a, b) => b.priority - a.priority || b.sacPawns - a.sacPawns);
  const pawns = byScoreDesc.filter((e) => e.sacPawns === 1);
  const minors = byScoreDesc.filter((e) => e.sacPawns >= 2 && e.sacPawns <= 3);
  const majors = byScoreDesc.filter((e) => e.sacPawns >= 4);

  const picked = [];
  const seen = new Set();
  const addFrom = (arr, cap) => {
    let added = 0;
    for (const item of arr) {
      if (picked.length >= limit || added >= cap) break;
      if (seen.has(item.move)) continue;
      seen.add(item.move);
      picked.push(item);
      added++;
    }
  };

  addFrom(pawns, 8);
  addFrom(minors, 8);
  addFrom(majors, 6);
  addFrom(byScoreDesc, limit);
  return picked;
}

function findBoardSacrificeCandidates(fen, { limit = 22 } = {}) {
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
    const isCheck = isKingInCheckOnBoard(move.afterBoard, enemyColor);
    const landingLoss = seeGainBySide(move.afterBoard, move.toIdx, enemyColor);
    const directNetSac = SAC_PIECE_TYPES.includes(movedType)
      ? Math.max(0, landingLoss - move.capturedValue)
      : 0;

    let bestExposedSac = 0;
    let exposedType = null;
    let exposedIdx = -1;
    let exposedNewlyHung = false;
    for (let idx = 0; idx < 64; idx++) {
      if (idx === move.toIdx) continue;
      const p = move.afterBoard[idx];
      if (!p || p.color !== activeColor || !SAC_PIECE_TYPES.includes(p.type)) continue;
      const afterSee = seeGainBySide(move.afterBoard, idx, enemyColor);
      const net = afterSee - move.capturedValue;
      if (net < 1) continue;
      const beforePiece = board[idx];
      const beforeSee =
        beforePiece && beforePiece.color === activeColor && beforePiece.type === p.type
          ? getBeforeSee(idx)
          : 0;
      const newlyHung = afterSee > beforeSee;
      if (net === 1 && !newlyHung) continue;
      if (net > bestExposedSac || (net === bestExposedSac && newlyHung && !exposedNewlyHung)) {
        bestExposedSac = net;
        exposedType = p.type;
        exposedIdx = idx;
        exposedNewlyHung = newlyHung;
      }
    }

    const tacticalBonus =
      (isCheck ? 55 : 0) +
      (move.capturedValue > 0 ? 30 + move.capturedValue * 4 : 0) +
      (move.promo ? 20 : 0);

    if (directNetSac >= 1) {
      const oversizePenalty = Math.max(0, directNetSac - 3) * 4;
      sacEntries.push({
        move: move.uci,
        sacPawns: directNetSac,
        sacPiece: movedType,
        sacKind: 'direct',
        hungSquare: indexToSquare(move.toIdx),
        priority: 300 + tacticalBonus + Math.min(directNetSac, 3) * 8 - oversizePenalty,
      });
    } else if (bestExposedSac >= 1 && exposedNewlyHung && exposedIdx >= 0) {
      const oversizePenalty = Math.max(0, bestExposedSac - 3) * 4;
      sacEntries.push({
        move: move.uci,
        sacPawns: bestExposedSac,
        sacPiece: exposedType,
        sacKind: 'exposed',
        hungSquare: indexToSquare(exposedIdx),
        priority: 220 + tacticalBonus + Math.min(bestExposedSac, 3) * 8 - oversizePenalty,
      });
    } else if (bestExposedSac >= 2 && exposedIdx >= 0) {
      const oversizePenalty = Math.max(0, bestExposedSac - 3) * 4;
      sacEntries.push({
        move: move.uci,
        sacPawns: bestExposedSac,
        sacPiece: exposedType,
        sacKind: 'hanging',
        hungSquare: indexToSquare(exposedIdx),
        priority: 120 + tacticalBonus + Math.min(bestExposedSac, 3) * 6 - oversizePenalty,
      });
    } else {
      const overloadOrPin = findOverloadOrPinSac(
        move.afterBoard,
        activeColor,
        enemyColor,
        move.toIdx,
        move.capturedValue
      );
      if (overloadOrPin) {
        sacEntries.push({
          move: move.uci,
          sacPawns: overloadOrPin.sacPawns,
          sacPiece: overloadOrPin.sacPiece,
          sacKind: overloadOrPin.sacKind,
          hungSquare: overloadOrPin.hungSquare,
          priority: 165 + tacticalBonus + Math.min(overloadOrPin.sacPawns, 3) * 6,
        });
      }
    }
  }

  const trimmed = selectBalancedSacCandidates(sacEntries, limit);
  const sacMap = new Map(trimmed.map((item) => [item.move, item]));
  return { activeColor, sacMoves: trimmed.map((item) => item.move), sacMap };
}

function findGreedyOpponentCapture(afterMoveFen, sacInfo) {
  const pos = generateLegalMovesFromFen(afterMoveFen);
  if (!pos || !pos.moves.length) return null;
  const captures = pos.moves.filter((m) => m.capturedValue >= 1);
  if (!captures.length) return null;

  const targetSq = sacInfo?.hungSquare || '';
  const hungCaptures = targetSq
    ? captures.filter((m) => indexToSquare(m.toIdx) === targetSq)
    : [];

  if (hungCaptures.length) {
    hungCaptures.sort(
      (a, b) =>
        (PIECE_VALUES[a.movedPiece.type] || 9) - (PIECE_VALUES[b.movedPiece.type] || 9)
    );
    return hungCaptures[0];
  }

  captures.sort((a, b) => {
    const aGain = a.capturedValue - (PIECE_VALUES[a.movedPiece.type] || 0) * 0.1;
    const bGain = b.capturedValue - (PIECE_VALUES[b.movedPiece.type] || 0) * 0.1;
    return bGain - aGain;
  });
  return captures[0];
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

function sortSacMatches(matches, policy) {
  matches.sort((a, b) => {
    if (policy.trapCheck) {
      const aTrap = a.trapMistake ? 1 : 0;
      const bTrap = b.trapMistake ? 1 : 0;
      if (aTrap !== bTrap) return bTrap - aTrap;
      if (aTrap && bTrap && b.trapGainCp !== a.trapGainCp) {
        return b.trapGainCp - a.trapGainCp;
      }
    }

    const aMate = a.mate !== null && a.mate > 0 ? 1 : 0;
    const bMate = b.mate !== null && b.mate > 0 ? 1 : 0;
    if (aMate !== bMate) return bMate - aMate;

    if (policy.mode === 'pure') {
      const aRegainTier = a.regainedPawns >= a.sacPawns ? 0 : a.regainedPawns > 0 ? 1 : 2;
      const bRegainTier = b.regainedPawns >= b.sacPawns ? 0 : b.regainedPawns > 0 ? 1 : 2;
      if (aRegainTier !== bRegainTier) return aRegainTier - bRegainTier;
      if (b.moverEvalCp !== a.moverEvalCp) return b.moverEvalCp - a.moverEvalCp;
      return b.sacPawns - a.sacPawns;
    }

    if (policy.mode === 'balanced') {
      const aScore = a.dropCp - (a.regainedPawns >= a.sacPawns ? 12 : a.regainedPawns > 0 ? 6 : 0);
      const bScore = b.dropCp - (b.regainedPawns >= b.sacPawns ? 12 : b.regainedPawns > 0 ? 6 : 0);
      if (aScore !== bScore) return aScore - bScore;
    }

    if (a.dropCp !== b.dropCp) return a.dropCp - b.dropCp;
    if (b.regainedPawns !== a.regainedPawns) return b.regainedPawns - a.regainedPawns;
    return b.sacPawns - a.sacPawns;
  });
}

function evaluateSacFinderCandidates({
  fen = '',
  lines,
  bestMoveHint = null,
  sideToMove,
  sacMap,
  mode = 'balanced',
  maxDropCp,
  minAdvantageCp,
  maxResults = 4,
  trapCheck = false,
  skipSlice = false,
}) {
  const policy = resolveSacFinderPolicy({ mode, maxDropCp, minAdvantageCp, maxResults, trapCheck });
  const valid = (Array.isArray(lines) ? lines : [])
    .filter((l) => l && l.bestmove)
    .sort((a, b) => (a.multipv || 999) - (b.multipv || 999));

  if (!valid.length) {
    return { bestMove: bestMoveHint, candidates: [], reason: 'no_moves', mode: policy.mode, trapCheck: policy.trapCheck };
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
    return { bestMove: anchorLine.bestmove || bestMoveHint, candidates: [], reason: 'no_score', mode: policy.mode, trapCheck: policy.trapCheck };
  }
  if (
    (anchorScore.type === 'cp' && anchorScore.cp < policy.minAdvantageCp) ||
    (anchorScore.type === 'mate' && anchorScore.mate <= 0)
  ) {
    return { bestMove: anchorLine.bestmove, candidates: [], reason: 'not_better_position', mode: policy.mode, trapCheck: policy.trapCheck };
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
      if (
        policy.mode !== 'pure' &&
        anchorScore.type === 'mate' &&
        anchorScore.mate > 0 &&
        score.mate > anchorScore.mate + (policy.mode === 'strict' ? 1 : 3)
      ) {
        continue;
      }
      evalPawns = score.whiteMate > 0 ? 99 : -99;
      evalLabel = `#${Math.abs(score.mate)}`;
      dropCp = -500;
    } else {
      if (score.cp < policy.minAdvantageCp) continue;
      if (anchorScore.type === 'mate' && anchorScore.mate > 0) {
        if (policy.mode !== 'pure' || score.cp < 300) continue;
        dropCp = Math.max(0, 9900 - score.cp);
      } else {
        dropCp = Math.round(anchorScore.cp - score.cp);
        if (policy.maxDropCp !== null && dropCp > policy.maxDropCp) continue;
      }
      evalPawns = Number((score.whiteCp / 100).toFixed(2));
      evalLabel = `${evalPawns >= 0 ? '+' : ''}${evalPawns.toFixed(2)}`;
    }

    const pvList = Array.isArray(line.pv) ? line.pv.slice(0, 10) : [line.bestmove];
    const tradeoff = fen
      ? analyzePvTradeoff(fen, pvList, sacInfo)
      : { pvAccepted: false, dipPawns: 0, regainedPawns: 0, netTradePawns: 0, tradeKind: 'attack' };

    matches.push({
      move: line.bestmove,
      sacPawns: sacInfo.sacPawns,
      sacPiece: sacInfo.sacPiece,
      sacKind: sacInfo.sacKind,
      hungSquare: sacInfo.hungSquare || '',
      dropCp,
      moverEvalCp: score.type === 'cp' ? score.cp : 9900 - score.mate * 10,
      evalCp: score.whiteCp ?? null,
      evalPawns,
      mate: score.type === 'mate' ? score.mate : null,
      evalLabel,
      depth: line.depth || 0,
      pv: pvList.slice(0, 8),
      pvAccepted: tradeoff.pvAccepted,
      dipPawns: tradeoff.dipPawns,
      regainedPawns: tradeoff.regainedPawns,
      netTradePawns: tradeoff.netTradePawns,
      tradeKind: tradeoff.tradeKind,
      trapMistake: false,
      trapGainCp: 0,
      trapOppCapture: '',
      trapAfterEvalLabel: '',
      trapPunishMove: '',
    });
  }

  sortSacMatches(matches, policy);

  return {
    bestMove: anchorLine.bestmove,
    candidates: skipSlice ? matches : matches.slice(0, policy.maxResults),
    reason: matches.length ? 'ok' : 'no_sac_keeps_eval',
    mode: policy.mode,
    trapCheck: policy.trapCheck,
  };
}

async function applyTrapCheckToCandidates({
  fen,
  sideToMove,
  candidates,
  sacMap,
  trapDepth = 10,
  runMultiPv,
}) {
  const limit = Math.min(6, candidates.length);
  for (let i = 0; i < limit; i++) {
    const cand = candidates[i];
    const sacInfo = sacMap.get(cand.move);
    const afterOurFen = applyUciMoveToFen(fen, cand.move);
    if (!afterOurFen) continue;

    const oppCap = findGreedyOpponentCapture(afterOurFen, sacInfo);
    if (!oppCap) continue;

    const afterOppCapFen = applyUciMoveToFen(afterOurFen, oppCap.uci);
    if (!afterOppCapFen) continue;

    const res = await runMultiPv({
      fen: afterOppCapFen,
      sideToMove,
      targetDepth: trapDepth,
      multiPv: 1,
      searchMoves: null,
    });
    if (!res || res.terminal) continue;

    const line = res.lines?.[0];
    const afterScore = getMoverScoreFromSnapshot(line, sideToMove);
    if (!afterScore) continue;

    const punishMove = line?.bestmove || res.bestmove || '';
    let trapGainCp = 0;
    let trapAfterEvalLabel = '';
    let clearlyWinningAfterTake = false;

    if (afterScore.type === 'mate') {
      if (afterScore.mate > 0) {
        clearlyWinningAfterTake = true;
        trapAfterEvalLabel = `#${Math.abs(afterScore.mate)}`;
        if (cand.mate !== null && cand.mate > 0) {
          trapGainCp = Math.max(0, (cand.mate - afterScore.mate) * 150);
        } else {
          trapGainCp = Math.max(200, 9900 - (cand.moverEvalCp || 0));
        }
      } else {
        trapAfterEvalLabel = `-#${Math.abs(afterScore.mate)}`;
      }
    } else {
      const whitePawns = Number((afterScore.whiteCp / 100).toFixed(2));
      trapAfterEvalLabel = `${whitePawns >= 0 ? '+' : ''}${whitePawns.toFixed(2)}`;
      clearlyWinningAfterTake = afterScore.cp >= 50;
      if (cand.mate === null || cand.mate <= 0) {
        trapGainCp = Math.round(afterScore.cp - cand.moverEvalCp);
      }
    }

    cand.trapOppCapture = oppCap.uci;
    cand.trapGainCp = Math.max(0, trapGainCp);
    cand.trapAfterEvalLabel = trapAfterEvalLabel;
    cand.trapPunishMove = punishMove;
    cand.trapMistake = clearlyWinningAfterTake && cand.trapGainCp >= 50;
  }
  return candidates;
}

async function runSacFinderScan({
  fen,
  sideToMove,
  mode = 'balanced',
  maxDropCp,
  minAdvantageCp,
  maxResults = 4,
  trapCheck = false,
  stage1Depth = 8,
  stage2Depth = 12,
  runMultiPv,
}) {
  const policy = resolveSacFinderPolicy({ mode, maxDropCp, minAdvantageCp, maxResults, trapCheck });
  const { sacMoves, sacMap } = findBoardSacrificeCandidates(fen, { limit: 22 });
  if (!sacMoves.length) {
    return {
      bestMove: null,
      candidates: [],
      candidateCount: 0,
      reason: 'no_board_sacs',
      mode: policy.mode,
      trapCheck: policy.trapCheck,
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
      mode: policy.mode,
      trapCheck: policy.trapCheck,
    };
  }

  const bestLine = baseline?.lines?.[0] || null;
  const bestScore = getMoverScoreFromSnapshot(bestLine, sideToMove);
  const bestMoveHint = bestLine?.bestmove || baseline?.bestmove || null;

  if (
    bestScore &&
    ((bestScore.type === 'cp' && bestScore.cp < policy.minAdvantageCp - 30) ||
      (bestScore.type === 'mate' && bestScore.mate <= 0))
  ) {
    return {
      bestMove: bestMoveHint,
      candidates: [],
      candidateCount: sacMoves.length,
      reason: 'not_better_position',
      mode: policy.mode,
      trapCheck: policy.trapCheck,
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
      mode: policy.mode,
      trapCheck: policy.trapCheck,
    };
  }

  const evaluated = evaluateSacFinderCandidates({
    fen,
    lines: stage2?.lines || [],
    bestMoveHint,
    sideToMove,
    sacMap,
    mode: policy.mode,
    maxDropCp: policy.maxDropCp,
    minAdvantageCp: policy.minAdvantageCp,
    maxResults: policy.maxResults,
    trapCheck: policy.trapCheck,
    skipSlice: policy.trapCheck,
  });

  if (policy.trapCheck && evaluated.candidates.length) {
    await applyTrapCheckToCandidates({
      fen,
      sideToMove,
      candidates: evaluated.candidates,
      sacMap,
      trapDepth: Math.min(10, stage2Depth),
      runMultiPv,
    });
    sortSacMatches(evaluated.candidates, policy);
    evaluated.candidates = evaluated.candidates.slice(0, policy.maxResults);
  }

  return {
    ...evaluated,
    candidateCount: sacMoves.length,
  };
}

module.exports = {
  normalizeSacFinderMode,
  resolveSacFinderPolicy,
  applyUciMoveToFen,
  generateLegalMoves: generateLegalMovesFromFen,
  findGreedyOpponentCapture,
  getMoverScoreFromSnapshot,
  analyzePvTradeoff,
  findBoardSacrificeCandidates,
  evaluateSacFinderCandidates,
  runSacFinderScan,
};
