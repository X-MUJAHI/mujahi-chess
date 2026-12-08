'use strict';

const VALID_UCI_RE = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
const VALID_SQ_RE = /^[a-h][1-8]$/;
const ARROW_KEYS = ['d15', 'd10', 'd5', 'database', 'softMistake', 'sacFinder'];

function sanitizeSquareList(list, limit = 16) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const sq of list) {
    const clean = typeof sq === 'string' ? sq.trim().toLowerCase() : '';
    if (VALID_SQ_RE.test(clean)) {
      out.push(clean);
      if (out.length >= limit) break;
    }
  }
  return out;
}

function sanitizeArrows(rawArrows) {
  const out = {};
  if (!rawArrows || typeof rawArrows !== 'object') return out;
  for (const key of ARROW_KEYS) {
    const val = typeof rawArrows[key] === 'string' ? rawArrows[key].trim().toLowerCase() : '';
    if (VALID_UCI_RE.test(val)) {
      out[key] = val;
    }
  }
  return out;
}

function sanitizeBoardBounds(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const x = Number(raw.x);
  const y = Number(raw.y);
  const width = Number(raw.width);
  const height = Number(raw.height);
  if (![x, y, width, height].every(Number.isFinite)) return null;
  if (width < 40 || height < 40 || width > 8000 || height > 8000) return null;
  if (x < -16000 || x > 16000 || y < -16000 || y > 16000) return null;
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
  };
}

function sanitizeSuperMode(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const pv = Array.isArray(raw.pv)
    ? raw.pv
        .map((m) => (typeof m === 'string' ? m.trim().toLowerCase() : ''))
        .filter((m) => VALID_UCI_RE.test(m))
        .slice(0, 6)
    : [];

  const ponder =
    typeof raw.ponder === 'string' && VALID_UCI_RE.test(raw.ponder.trim().toLowerCase())
      ? raw.ponder.trim().toLowerCase()
      : '';

  const opponentBest =
    typeof raw.opponentBest === 'string' && VALID_UCI_RE.test(raw.opponentBest.trim().toLowerCase())
      ? raw.opponentBest.trim().toLowerCase()
      : '';

  let blunder = null;
  if (raw.blunder && typeof raw.blunder === 'object') {
    const from =
      typeof raw.blunder.from === 'string' && VALID_SQ_RE.test(raw.blunder.from.trim().toLowerCase())
        ? raw.blunder.from.trim().toLowerCase()
        : null;
    const to =
      typeof raw.blunder.to === 'string' && VALID_SQ_RE.test(raw.blunder.to.trim().toLowerCase())
        ? raw.blunder.to.trim().toLowerCase()
        : null;
    const loss = Number.isFinite(Number(raw.blunder.loss)) ? Number(raw.blunder.loss) : null;
    if (from || to || loss !== null) {
      blunder = { from, to, loss };
    }
  }

  return {
    hudCorner: raw.hudCorner === 'bottom-left' ? 'bottom-left' : 'top-left',
    hudCompact: Boolean(raw.hudCompact),
    evalBar: Boolean(raw.evalBar),
    evaluation: Number.isFinite(Number(raw.evaluation)) ? Number(raw.evaluation) : null,
    depth: Number.isFinite(Number(raw.depth)) ? Math.max(0, Math.min(99, Math.round(Number(raw.depth)))) : null,
    mate: Number.isFinite(Number(raw.mate)) ? Math.round(Number(raw.mate)) : null,
    winPercent: Number.isFinite(Number(raw.winPercent))
      ? Math.max(0, Math.min(100, Math.round(Number(raw.winPercent))))
      : null,
    ponder,
    pv,
    hanging: sanitizeSquareList(raw.hanging, 16),
    attacked: sanitizeSquareList(raw.attacked, 16),
    center: sanitizeSquareList(raw.center, 4),
    opponentBest,
    blunder,
    materialDiff: Number.isFinite(Number(raw.materialDiff)) ? Math.round(Number(raw.materialDiff)) : null,
  };
}

function sanitizeSoftMistakes(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const candidates = Array.isArray(raw.candidates)
    ? raw.candidates
        .slice(0, 4)
        .map((c) => {
          const move = typeof c?.move === 'string' ? c.move.trim().toLowerCase() : '';
          if (!VALID_UCI_RE.test(move)) return null;
          return {
            move,
            dropPawns: Number.isFinite(Number(c.dropPawns)) ? Number(c.dropPawns) : 0,
            evalPawns: Number.isFinite(Number(c.evalPawns)) ? Number(c.evalPawns) : 0,
          };
        })
        .filter(Boolean)
    : [];

  return {
    loading: Boolean(raw.loading),
    status: typeof raw.status === 'string' ? raw.status.slice(0, 80) : '',
    candidates,
  };
}

function sanitizeSacFinder(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const candidates = Array.isArray(raw.candidates)
    ? raw.candidates
        .slice(0, 4)
        .map((c) => {
          const move = typeof c?.move === 'string' ? c.move.trim().toLowerCase() : '';
          if (!VALID_UCI_RE.test(move)) return null;
          return {
            move,
            sacPawns: Number.isFinite(Number(c.sacPawns)) ? Number(c.sacPawns) : 0,
            sacPiece: typeof c.sacPiece === 'string' ? c.sacPiece.slice(0, 2) : '',
            evalLabel: typeof c.evalLabel === 'string' ? c.evalLabel.slice(0, 12) : '',
          };
        })
        .filter(Boolean)
    : [];

  return {
    loading: Boolean(raw.loading),
    status: typeof raw.status === 'string' ? raw.status.slice(0, 80) : '',
    candidates,
  };
}

function sanitizeStreamerState(raw) {
  if (!raw || typeof raw !== 'object') {
    return {
      enabled: false,
      visible: false,
      tabHidden: false,
      masterToggle: false,
      fen: '',
      myColor: 'w',
      flipped: false,
      boardBounds: null,
      arrows: {},
      arrowShow: { d15: true, d10: true, d5: true },
      superMode: null,
      softMistakes: null,
      sacFinder: null,
      updatedAt: Date.now(),
    };
  }

  const enabled = Boolean(raw.enabled);
  const tabHidden = Boolean(raw.tabHidden);
  const masterToggle = raw.masterToggle !== false;
  const boardBounds = sanitizeBoardBounds(raw.boardBounds);
  const fen =
    typeof raw.fen === 'string' && raw.fen.trim().length <= 128 && /^[prnbqkPRNBQK1-8/]+\s+[wb]/.test(raw.fen.trim())
      ? raw.fen.trim()
      : '';

  return {
    enabled,
    visible: Boolean(raw.visible) && enabled && !tabHidden && masterToggle,
    tabHidden,
    masterToggle,
    fen,
    myColor: raw.myColor === 'b' ? 'b' : 'w',
    flipped: Boolean(raw.flipped),
    boardBounds,
    arrows: sanitizeArrows(raw.arrows),
    arrowShow: {
      d15: raw.arrowShow?.d15 !== false,
      d10: raw.arrowShow?.d10 !== false,
      d5: raw.arrowShow?.d5 !== false,
    },
    superMode: sanitizeSuperMode(raw.superMode),
    softMistakes: sanitizeSoftMistakes(raw.softMistakes),
    sacFinder: sanitizeSacFinder(raw.sacFinder),
    updatedAt: Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : Date.now(),
  };
}

module.exports = {
  ARROW_KEYS,
  sanitizeStreamerState,
  sanitizeArrows,
  sanitizeBoardBounds,
};
