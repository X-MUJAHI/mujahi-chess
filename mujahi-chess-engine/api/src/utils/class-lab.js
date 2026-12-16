'use strict';

const {
  applyUciMoveToFen,
  generateLegalMoves,
  findGreedyOpponentCapture,
  getMoverScoreFromSnapshot,
  findBoardSacrificeCandidates,
  analyzePvTradeoff,
} = require('./sacrifices');
const { formatEvalLabel } = require('./move-lab');

function computeWinPercentFromWhiteCp(whiteCp) {
  if (!Number.isFinite(whiteCp)) return null;
  const clamped = Math.max(-4000, Math.min(4000, whiteCp));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * clamped)) - 1);
}

function getMoverWinPercent(score) {
  if (!score) return null;
  if (score.type === 'mate') {
    if (score.mate > 0) return 100;
    if (score.mate < 0) return 0;
    return 50;
  }
  if (!Number.isFinite(score.cp)) return null;
  return computeWinPercentFromWhiteCp(score.cp);
}

function getScoreEffectiveCp(score) {
  if (!score) return null;
  if (score.type === 'cp') return score.cp;
  if (score.mate > 0) return 9900 - Math.min(90, score.mate) * 25;
  if (score.mate < 0) return -9900 + Math.min(90, Math.abs(score.mate)) * 25;
  return 0;
}

function scoreToEvalFields(score) {
  if (!score) {
    return { evalCp: null, evalPawns: null, mate: null, evalLabel: '—' };
  }
  if (score.type === 'mate') {
    return {
      evalCp: null,
      evalPawns: score.whiteMate > 0 ? 99 : -99,
      mate: score.whiteMate,
      evalLabel: formatEvalLabel({ whiteMate: score.whiteMate }),
    };
  }
  const whiteCp = score.whiteCp;
  const evalPawns = Number((whiteCp / 100).toFixed(2));
  return {
    evalCp: whiteCp,
    evalPawns,
    mate: null,
    evalLabel: formatEvalLabel({ whiteCp }),
  };
}

function evaluateOpponentLineFromOurPov(line, ourSideToMove) {
  const score = getMoverScoreFromSnapshot(line, ourSideToMove);
  if (!score) return null;
  return {
    score,
    winPct: getMoverWinPercent(score),
    effCp: getScoreEffectiveCp(score),
  };
}

/**
 * ClassLab [BETA] 4-stage move classification pipeline:
 * 1) Root MultiPV 4 @ depth -> Great (!) detection & baseline
 * 2) Shallow (D4) + Deep (depth) sac verification -> Brilliant (!!) detection
 * 3) Opponent MultiPV 3 + greedy/shallow natural reply trap check -> Tricky detection
 * 4) Rank & merge into unified Beta chips
 */
async function runClassLabScan({
  fen,
  sideToMove,
  depth = 15,
  maxResults = 4,
  runMultiPv,
}) {
  const effectiveDepth = Math.max(6, Math.min(20, Number.parseInt(depth, 10) || 15));
  const shallowDepth = Math.min(4, Math.max(2, effectiveDepth - 6));
  const oppDepth = Math.min(12, Math.max(7, effectiveDepth - 4));

  const legalPos = generateLegalMoves(fen);
  if (!legalPos || !legalPos.moves.length) {
    return {
      effectiveDepth,
      bestMove: null,
      preEvalLabel: '—',
      candidates: [],
      reason: 'terminal',
    };
  }
  if (legalPos.moves.length <= 1) {
    return {
      effectiveDepth,
      bestMove: legalPos.moves[0].uci,
      preEvalLabel: '—',
      candidates: [],
      reason: 'only_move',
    };
  }

  // Stage 1: Root baseline @ effectiveDepth (MultiPV 4)
  const rootRes = await runMultiPv({
    fen,
    sideToMove,
    targetDepth: effectiveDepth,
    multiPv: Math.min(4, legalPos.moves.length),
    searchMoves: null,
  });
  if (rootRes?.terminal) {
    return {
      effectiveDepth,
      bestMove: null,
      preEvalLabel: '—',
      candidates: [],
      reason: 'terminal',
    };
  }

  const rootLines = (Array.isArray(rootRes?.lines) ? rootRes.lines : [])
    .filter((l) => l && l.bestmove)
    .sort((a, b) => (a.multipv || 999) - (b.multipv || 999));

  if (!rootLines.length) {
    return {
      effectiveDepth,
      bestMove: rootRes?.bestmove || null,
      preEvalLabel: '—',
      candidates: [],
      reason: 'no_score',
    };
  }

  const bestLine = rootLines[0];
  const bestScore = getMoverScoreFromSnapshot(bestLine, sideToMove);
  if (!bestScore) {
    return {
      effectiveDepth,
      bestMove: bestLine.bestmove,
      preEvalLabel: '—',
      candidates: [],
      reason: 'no_score',
    };
  }

  const bestWinPct = getMoverWinPercent(bestScore);
  const bestEffCp = getScoreEffectiveCp(bestScore);
  const preEvalFields = scoreToEvalFields(bestScore);
  const rootByMove = new Map(rootLines.map((l) => [l.bestmove, l]));

  // Check Great (!) from #1 vs #2 root line
  let greatCandidate = null;
  if (rootLines.length >= 2) {
    const secondLine = rootLines[1];
    const secondScore = getMoverScoreFromSnapshot(secondLine, sideToMove);
    if (secondScore) {
      const secondWinPct = getMoverWinPercent(secondScore);
      const secondEffCp = getScoreEffectiveCp(secondScore);
      const winGap = bestWinPct - secondWinPct;
      const cpGap = bestEffCp - secondEffCp;
      const onlyMate =
        bestScore.type === 'mate' &&
        bestScore.mate > 0 &&
        (secondScore.type !== 'mate' || secondScore.mate <= 0);
      const sharpOnlyMove = (winGap >= 10.0 && cpGap >= 95) || onlyMate;

      if (sharpOnlyMove && (bestScore.type === 'mate' || bestScore.cp >= -75)) {
        const pv = Array.isArray(bestLine.pv) ? bestLine.pv.slice(0, 8) : [bestLine.bestmove];
        greatCandidate = {
          move: bestLine.bestmove,
          classification: 'great',
          badge: '!',
          ...preEvalFields,
          moverWinPercent: Math.round(bestWinPct),
          winDropPct: 0,
          secondWinGap: Number(winGap.toFixed(1)),
          depth: Number(bestLine.depth) || effectiveDepth,
          opponentReply: pv[1] || null,
          punishMove: '',
          trapGainCp: 0,
          sacPawns: 0,
          sacPiece: '',
          pv,
          reasonText: onlyMate
            ? `Only winning move — #2 loses mate`
            : `Only strong move — #2 drops ${winGap.toFixed(1)}% Win`,
        };
      }
    }
  }

  // Stage 2: Board Sacrifice Scan + Shallow vs Deep Horizon Check
  const { sacMoves, sacMap } = findBoardSacrificeCandidates(fen, { limit: 14 });
  const sacTargetMoves = sacMoves.filter((m) => !rootByMove.has(m));

  const shallowByMove = new Map();
  if (sacMoves.length && effectiveDepth >= 8) {
    const shallowPool = [bestLine.bestmove, ...sacMoves.filter((m) => m !== bestLine.bestmove)].slice(0, 14);
    const shallowRes = await runMultiPv({
      fen,
      sideToMove,
      targetDepth: shallowDepth,
      multiPv: shallowPool.length,
      searchMoves: shallowPool,
    });
    for (const l of shallowRes?.lines || []) {
      if (l?.bestmove) shallowByMove.set(l.bestmove, l);
    }
  }

  const verifiedSacLines = [];
  for (const m of sacMoves) {
    if (rootByMove.has(m)) verifiedSacLines.push(rootByMove.get(m));
  }
  if (sacTargetMoves.length) {
    const sacRes = await runMultiPv({
      fen,
      sideToMove,
      targetDepth: effectiveDepth,
      multiPv: sacTargetMoves.length,
      searchMoves: sacTargetMoves,
    });
    for (const l of sacRes?.lines || []) {
      if (l?.bestmove && sacMap.has(l.bestmove)) verifiedSacLines.push(l);
    }
  }

  const brilliantCandidates = [];
  const trapSacPool = [];
  const alreadyTrivialWin = bestScore.type === 'cp' && bestScore.cp > 500;
  const alreadyShortMate = bestScore.type === 'mate' && bestScore.mate > 0 && bestScore.mate <= 3;

  for (const line of verifiedSacLines) {
    const sacInfo = sacMap.get(line.bestmove);
    if (!sacInfo) continue;
    const score = getMoverScoreFromSnapshot(line, sideToMove);
    if (!score) continue;

    const moveWinPct = getMoverWinPercent(score);
    const moveEffCp = getScoreEffectiveCp(score);
    const winDrop = Math.max(0, bestWinPct - moveWinPct);
    const pv = Array.isArray(line.pv) && line.pv.length ? line.pv.slice(0, 8) : [line.bestmove];
    const tradeoff = analyzePvTradeoff(fen, pv, sacInfo);

    const shallowLine = shallowByMove.get(line.bestmove);
    const shallowScore = shallowLine ? getMoverScoreFromSnapshot(shallowLine, sideToMove) : null;
    const shallowEffCp = shallowScore ? getScoreEffectiveCp(shallowScore) : moveEffCp;
    const horizonGainCp = shallowScore ? moveEffCp - shallowEffCp : 0;

    // Collect sound/sharp sacrifices for Tricky check even if not strictly Brilliant
    if (winDrop <= 12.0 && (score.type === 'mate' ? score.mate > 0 : score.cp >= -150)) {
      trapSacPool.push({
        move: line.bestmove,
        line,
        score,
        winPct: moveWinPct,
        winDrop,
        effCp: moveEffCp,
        pv,
        sacInfo,
        tradeoff,
      });
    }

    // Brilliant (!!) eligibility
    if (alreadyShortMate) continue;
    if (alreadyTrivialWin && score.type !== 'mate') continue;
    if (winDrop > 4.5) continue;

    const holdsOrWins =
      score.type === 'mate'
        ? score.mate > 0
        : bestScore.type === 'cp' && bestScore.cp >= 50
          ? score.cp >= 20
          : score.cp >= -35;
    if (!holdsOrWins) continue;

    // Avoid over-marking plain non-tactical pawn pushes unless it's a tactic/regain/horizon find
    const realSacrifice =
      sacInfo.sacPiece !== 'p' ||
      sacInfo.sacPawns >= 2 ||
      tradeoff.regainedPawns >= 1 ||
      score.type === 'mate' ||
      horizonGainCp >= 40;
    if (!realSacrifice) continue;

    // Require either piece/exchange sacrifice, forced mate, or clear depth horizon discovery
    const isHorizonFind = horizonGainCp >= 35 || (shallowScore && shallowScore.type !== 'mate' && score.type === 'mate');
    if (alreadyTrivialWin && !isHorizonFind) continue;

    const evalFields = scoreToEvalFields(score);
    const pieceTag = String(sacInfo.sacPiece || '').toUpperCase();
    const horizonText = isHorizonFind ? ` · D${effectiveDepth} find` : '';
    const regainText = tradeoff.regainedPawns >= 1 ? ` · wins ${tradeoff.regainedPawns} back` : '';
    brilliantCandidates.push({
      move: line.bestmove,
      classification: 'brilliant',
      badge: '!!',
      ...evalFields,
      moverWinPercent: Math.round(moveWinPct),
      winDropPct: Number(winDrop.toFixed(1)),
      depth: Number(line.depth) || effectiveDepth,
      opponentReply: pv[1] || null,
      punishMove: '',
      trapGainCp: 0,
      horizonGainCp,
      sacPawns: sacInfo.sacPawns,
      sacPiece: sacInfo.sacPiece,
      pv,
      reasonText: `Sac ${sacInfo.sacPawns}${pieceTag} · ${winDrop <= 0.6 ? 'Best move' : `-${winDrop.toFixed(1)}% Win`}${regainText}${horizonText}`,
    });
  }

  // Stage 3: Opponent Refutation & Trap Check (Tricky)
  const trapPoolMap = new Map();
  for (const line of rootLines.slice(0, 3)) {
    const score = getMoverScoreFromSnapshot(line, sideToMove);
    if (!score) continue;
    const winPct = getMoverWinPercent(score);
    const winDrop = Math.max(0, bestWinPct - winPct);
    if (winDrop > 12.0) continue;
    if (score.type === 'cp' && score.cp < -180) continue;
    if (score.type === 'mate' && score.mate <= 0) continue;
    trapPoolMap.set(line.bestmove, {
      move: line.bestmove,
      line,
      score,
      winPct,
      winDrop,
      effCp: getScoreEffectiveCp(score),
      pv: Array.isArray(line.pv) && line.pv.length ? line.pv.slice(0, 8) : [line.bestmove],
      sacInfo: sacMap.get(line.bestmove) || null,
    });
  }
  for (const sacEntry of trapSacPool) {
    if (trapPoolMap.size >= 5) break;
    if (!trapPoolMap.has(sacEntry.move)) {
      trapPoolMap.set(sacEntry.move, sacEntry);
    }
  }

  const oppSide = sideToMove === 'black' || sideToMove === 'b' ? 'white' : 'black';
  const trickyCandidates = [];

  for (const cand of trapPoolMap.values()) {
    const afterFen = applyUciMoveToFen(fen, cand.move);
    if (!afterFen) continue;
    const afterPos = generateLegalMoves(afterFen);
    if (!afterPos || afterPos.moves.length <= 1) continue;

    const oppRes = await runMultiPv({
      fen: afterFen,
      sideToMove: oppSide,
      targetDepth: oppDepth,
      multiPv: Math.min(3, afterPos.moves.length),
      searchMoves: null,
    });
    if (!oppRes || oppRes.terminal) continue;

    const oppLines = (Array.isArray(oppRes.lines) ? oppRes.lines : [])
      .filter((l) => l && l.bestmove)
      .sort((a, b) => (a.multipv || 999) - (b.multipv || 999));
    if (!oppLines.length) continue;

    const oppBestLine = oppLines[0];
    const oppBestEval = evaluateOpponentLineFromOurPov(oppBestLine, sideToMove);
    if (!oppBestEval) continue;

    let narrowGapWin = 0;
    let narrowGapCp = 0;
    let narrowAltMove = null;
    let narrowAltPunish = '';

    if (oppLines.length >= 2) {
      const oppSecondLine = oppLines[1];
      const oppSecondEval = evaluateOpponentLineFromOurPov(oppSecondLine, sideToMove);
      if (oppSecondEval) {
        narrowGapWin = oppSecondEval.winPct - oppBestEval.winPct;
        narrowGapCp = oppSecondEval.effCp - oppBestEval.effCp;
        narrowAltMove = oppSecondLine.bestmove;
        narrowAltPunish = oppSecondLine.pv?.[1] || '';
      }
    }

    // Check greedy hanging-piece capture or shallow D3 natural opponent reply
    const greedyCap = findGreedyOpponentCapture(afterFen, cand.sacInfo);
    let naturalCandidateMove = greedyCap?.uci || null;
    if (!naturalCandidateMove || naturalCandidateMove === oppBestLine.bestmove) {
      const shallowOppRes = await runMultiPv({
        fen: afterFen,
        sideToMove: oppSide,
        targetDepth: 3,
        multiPv: 1,
        searchMoves: null,
      });
      const d3Move = shallowOppRes?.lines?.[0]?.bestmove || shallowOppRes?.bestmove || null;
      if (d3Move && d3Move !== oppBestLine.bestmove) {
        naturalCandidateMove = d3Move;
      }
    }

    let trapOppMove = null;
    let trapSwingCp = 0;
    let trapSwingWin = 0;
    let punishMove = '';

    if (naturalCandidateMove && naturalCandidateMove !== oppBestLine.bestmove) {
      let naturalLine = oppLines.find((l) => l.bestmove === naturalCandidateMove) || null;
      if (!naturalLine) {
        const verifyTrapRes = await runMultiPv({
          fen: afterFen,
          sideToMove: oppSide,
          targetDepth: Math.min(10, oppDepth),
          multiPv: 1,
          searchMoves: [naturalCandidateMove],
        });
        naturalLine = verifyTrapRes?.lines?.[0] || null;
      }
      const natEval = naturalLine ? evaluateOpponentLineFromOurPov(naturalLine, sideToMove) : null;
      if (natEval) {
        const swingCp = natEval.effCp - oppBestEval.effCp;
        const swingWin = natEval.winPct - oppBestEval.winPct;
        if (swingCp >= 100 && swingWin >= 9.0 && natEval.effCp >= 40) {
          trapOppMove = naturalCandidateMove;
          trapSwingCp = Math.round(swingCp);
          trapSwingWin = Number(swingWin.toFixed(1));
          punishMove = naturalLine.pv?.[1] || '';
        }
      }
    }

    const hasNarrowTrap = narrowGapWin >= 12.0 && narrowGapCp >= 120;
    if (!trapOppMove && !hasNarrowTrap) continue;

    const evalFields = scoreToEvalFields(cand.score);
    const chosenOppArrow = trapOppMove || oppBestLine.bestmove;
    const chosenSwingCp = trapOppMove ? trapSwingCp : Math.round(narrowGapCp);
    const reasonText = trapOppMove
      ? `Trap: if ${trapOppMove}${punishMove ? ` → ${punishMove}` : ''} (+${(trapSwingCp / 100).toFixed(2)})`
      : `Narrow defense: only ${oppBestLine.bestmove} holds (${narrowGapWin.toFixed(0)}% trap vs ${narrowAltMove || 'alt'})`;

    trickyCandidates.push({
      move: cand.move,
      classification: 'tricky',
      badge: '🎭',
      ...evalFields,
      moverWinPercent: Math.round(cand.winPct),
      winDropPct: Number(cand.winDrop.toFixed(1)),
      depth: Number(cand.line.depth) || effectiveDepth,
      opponentReply: chosenOppArrow,
      punishMove: trapOppMove ? punishMove : narrowAltPunish,
      trapGainCp: chosenSwingCp,
      trapSwingWin: trapOppMove ? trapSwingWin : Number(narrowGapWin.toFixed(1)),
      sacPawns: cand.sacInfo?.sacPawns || 0,
      sacPiece: cand.sacInfo?.sacPiece || '',
      pv: cand.pv,
      reasonText,
    });
  }

  // Stage 4: Rank, Merge & Deduplicate (Brilliant > Great > Tricky)
  const mergedByMove = new Map();
  const tierPriority = { brilliant: 3, great: 2, tricky: 1 };

  const upsert = (item) => {
    const existing = mergedByMove.get(item.move);
    if (!existing) {
      mergedByMove.set(item.move, item);
      return;
    }
    const existingTier = tierPriority[existing.classification] || 0;
    const incomingTier = tierPriority[item.classification] || 0;
    if (incomingTier > existingTier) {
      mergedByMove.set(item.move, {
        ...item,
        trapGainCp: Math.max(item.trapGainCp || 0, existing.trapGainCp || 0),
        punishMove: item.punishMove || existing.punishMove || '',
        reasonText:
          existing.classification === 'tricky' && item.classification === 'brilliant'
            ? `${item.reasonText} · ${existing.reasonText}`
            : item.reasonText,
      });
    } else if (existing.classification === 'great' && item.classification === 'tricky') {
      existing.trapGainCp = Math.max(existing.trapGainCp || 0, item.trapGainCp || 0);
      existing.opponentReply = item.opponentReply || existing.opponentReply;
      existing.punishMove = item.punishMove || existing.punishMove || '';
      existing.reasonText = `${existing.reasonText} · ${item.reasonText}`;
    }
  };

  for (const b of brilliantCandidates) upsert(b);
  if (greatCandidate) upsert(greatCandidate);
  for (const t of trickyCandidates) upsert(t);

  const finalList = [...mergedByMove.values()];
  finalList.sort((a, b) => {
    const pa = tierPriority[a.classification] || 0;
    const pb = tierPriority[b.classification] || 0;
    if (pa !== pb) return pb - pa;
    if (a.winDropPct !== b.winDropPct) return a.winDropPct - b.winDropPct;
    if ((b.trapGainCp || 0) !== (a.trapGainCp || 0)) return (b.trapGainCp || 0) - (a.trapGainCp || 0);
    return (b.moverWinPercent || 0) - (a.moverWinPercent || 0);
  });

  const candidates = finalList.slice(0, maxResults);
  let reason = 'ok';
  if (!candidates.length) {
    if (alreadyTrivialWin || alreadyShortMate) reason = 'already_crushing';
    else reason = 'no_classification_match';
  }

  return {
    effectiveDepth,
    bestMove: bestLine.bestmove,
    preEvalLabel: preEvalFields.evalLabel,
    candidates,
    reason,
  };
}

module.exports = {
  computeWinPercentFromWhiteCp,
  getMoverWinPercent,
  runClassLabScan,
};
