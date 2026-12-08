'use strict';

const PIECE_GLYPHS = {
  P: '♙', N: '♘', B: '♗', R: '♖', Q: '♕', K: '♔',
  p: '♟', n: '♞', b: '♝', r: '♜', q: '♛', k: '♚',
};

const ARROW_COLORS = {
  d15: '#4ade80',
  d10: '#2dd4bf',
  d5: '#38bdf8',
  database: '#5aa4ff',
  softMistake: '#f59e0b',
  sacFinder: '#fb7185',
};

const FILES = 'abcdefgh';

function parseFenBoard(fen) {
  const placement = (fen || '8/8/8/8/8/8/8/8').split(' ')[0];
  const rows = placement.split('/');
  const board = Array(64).fill(null);
  if (rows.length !== 8) return board;
  for (let r = 0; r < 8; r++) {
    let f = 0;
    for (const ch of rows[r]) {
      if (/^[1-8]$/.test(ch)) {
        f += Number(ch);
      } else if (f < 8) {
        board[r * 8 + f] = ch;
        f++;
      }
    }
  }
  return board;
}

function sqCenter(sq, flipped) {
  const file = FILES.indexOf(sq?.[0]);
  const rank = Number(sq?.[1]);
  if (file < 0 || rank < 1 || rank > 8) return null;
  const x = flipped ? 7 - file : file;
  const y = flipped ? rank - 1 : 8 - rank;
  return { x: (x + 0.5) * 12.5, y: (y + 0.5) * 12.5 };
}

function renderHud(state) {
  const dot = document.getElementById('status-dot');
  const statusText = document.getElementById('status-text');
  const grid = document.getElementById('board-grid');
  const svg = document.getElementById('hud-svg');
  const meta = document.getElementById('meta');

  if (state?.demo) {
    dot.classList.add('live');
    statusText.textContent = 'Demo Active · OBS Invisible';
  } else if (state?.enabled && state?.connected) {
    dot.classList.add('live');
    statusText.textContent = 'Live · OBS Invisible';
  } else {
    dot.classList.remove('live');
    statusText.textContent = state?.enabled ? 'Tab hidden / waiting…' : 'StreamerProof ready';
  }

  const flipped = Boolean(state?.flipped);
  const board = parseFenBoard(state?.fen || '');
  grid.replaceChildren();

  for (let viewRow = 0; viewRow < 8; viewRow++) {
    for (let viewCol = 0; viewCol < 8; viewCol++) {
      const rankIdx = flipped ? 7 - viewRow : viewRow;
      const fileIdx = flipped ? 7 - viewCol : viewCol;
      const piece = board[rankIdx * 8 + fileIdx];
      const cell = document.createElement('div');
      const isLight = (viewRow + viewCol) % 2 === 0;
      const colorCls = piece ? `${piece === piece.toUpperCase() ? 'w' : 'b'}${piece.toLowerCase()}` : '';
      cell.className = `sq ${isLight ? 'light' : 'dark'} ${colorCls}`.trim();
      if (piece) cell.textContent = PIECE_GLYPHS[piece] || '';
      grid.appendChild(cell);
    }
  }

  svg.replaceChildren();
  const svgNS = 'http://www.w3.org/2000/svg';
  const arrows = state?.arrows || {};
  for (const key of ['database', 'softMistake', 'sacFinder', 'd5', 'd10', 'd15']) {
    const move = arrows[key];
    if (!move || move.length < 4) continue;
    const s = sqCenter(move.slice(0, 2), flipped);
    const e = sqCenter(move.slice(2, 4), flipped);
    if (!s || !e) continue;
    const color = ARROW_COLORS[key] || '#4ade80';

    const line = document.createElementNS(svgNS, 'line');
    line.setAttribute('x1', String(s.x));
    line.setAttribute('y1', String(s.y));
    line.setAttribute('x2', String(e.x));
    line.setAttribute('y2', String(e.y));
    line.setAttribute('stroke', color);
    line.setAttribute('stroke-width', '2.1');
    line.setAttribute('stroke-dasharray', '5 3');
    line.setAttribute('stroke-linecap', 'round');

    const dotEnd = document.createElementNS(svgNS, 'circle');
    dotEnd.setAttribute('cx', String(e.x));
    dotEnd.setAttribute('cy', String(e.y));
    dotEnd.setAttribute('r', '2.6');
    dotEnd.setAttribute('fill', color);

    svg.appendChild(line);
    svg.appendChild(dotEnd);
  }

  meta.replaceChildren();
  const addChip = (text, color = null) => {
    const el = document.createElement('span');
    el.className = 'chip';
    if (color) el.style.borderColor = color;
    el.textContent = text;
    meta.appendChild(el);
  };

  for (const key of ['d15', 'd10', 'd5']) {
    if (arrows[key]) addChip(`${key.toUpperCase()}: ${arrows[key]}`, ARROW_COLORS[key]);
  }
  const sm = state?.superMode;
  if (sm?.evaluation !== null && sm?.evaluation !== undefined) {
    addChip(`Eval ${sm.evaluation > 0 ? '+' : ''}${sm.evaluation.toFixed(2)}`);
  }
  if (sm?.winPercent !== null && sm?.winPercent !== undefined) addChip(`Win ${sm.winPercent}%`);
  if (sm?.mate !== null && sm?.mate !== undefined) addChip(`Mate ${Math.abs(sm.mate)}`, '#f87171');
  const sacFirst = state?.sacFinder?.candidates?.[0];
  if (sacFirst?.move) {
    addChip(`Sac ${sacFirst.move} −${sacFirst.sacPawns} (${sacFirst.evalLabel || ''})`.trim(), '#fb7185');
  }
}

document.getElementById('btn-overlay')?.addEventListener('click', () => window.companionApi?.setMode('overlay'));
document.getElementById('btn-demo')?.addEventListener('click', () => window.companionApi?.toggleDemo());
document.getElementById('btn-hide')?.addEventListener('click', () => window.companionApi?.hideHud());

window.companionApi?.onState(renderHud);
renderHud({});
