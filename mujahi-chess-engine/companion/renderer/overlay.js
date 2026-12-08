'use strict';

const ARROW_CONFIG = {
  database:    { stroke: '#5aa4ff', hlStart: 'rgba(67,126,255,0.30)', hlEnd: 'rgba(90,164,255,0.48)', speed: 0.9, z: 2 },
  softMistake: { stroke: '#f59e0b', hlStart: 'rgba(245,158,11,0.28)', hlEnd: 'rgba(245,158,11,0.48)', speed: 1.15, z: 3 },
  sacFinder:   { stroke: '#fb7185', hlStart: 'rgba(244,63,94,0.28)',  hlEnd: 'rgba(244,63,94,0.50)',  speed: 0.95, z: 3 },
  d5:          { stroke: '#38bdf8', hlStart: 'rgba(56,189,248,0.32)', hlEnd: 'rgba(56,189,248,0.50)', speed: 0.75, z: 4 },
  d10:         { stroke: '#2dd4bf', hlStart: 'rgba(45,212,191,0.32)', hlEnd: 'rgba(45,212,191,0.50)', speed: 1.3, z: 5 },
  d15:         { stroke: '#4ade80', hlStart: 'rgba(74,222,128,0.35)', hlEnd: 'rgba(74,222,128,0.55)', speed: 1.0, z: 6 },
};

const FILES = 'abcdefgh';

function squarePos(sq, flipped) {
  const file = FILES.indexOf(sq?.[0]);
  const rank = Number(sq?.[1]);
  if (file < 0 || rank < 1 || rank > 8) return null;
  return {
    x: flipped ? 7 - file : file,
    y: flipped ? rank - 1 : 8 - rank,
  };
}

function addHighlight(layer, sq, flipped, color) {
  const pos = squarePos(sq, flipped);
  if (!pos) return;
  const div = document.createElement('div');
  div.className = 'hl';
  div.style.left = `${pos.x * 12.5}%`;
  div.style.top = `${pos.y * 12.5}%`;
  div.style.backgroundColor = color;
  layer.appendChild(div);
}

function addArrow(layer, key, move, flipped) {
  const cfg = ARROW_CONFIG[key];
  if (!cfg || !move || move.length < 4) return;
  const fromSq = move.slice(0, 2);
  const toSq = move.slice(2, 4);
  addHighlight(layer, fromSq, flipped, cfg.hlStart);
  addHighlight(layer, toSq, flipped, cfg.hlEnd);

  const s = squarePos(fromSq, flipped);
  const e = squarePos(toSq, flipped);
  if (!s || !e) return;

  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.classList.add('arrow-svg');
  svg.style.zIndex = String(cfg.z);

  const line = document.createElementNS(svgNS, 'line');
  line.setAttribute('x1', String((s.x + 0.5) * 12.5));
  line.setAttribute('y1', String((s.y + 0.5) * 12.5));
  line.setAttribute('x2', String((e.x + 0.5) * 12.5));
  line.setAttribute('y2', String((e.y + 0.5) * 12.5));
  line.classList.add('arrow-line');
  line.setAttribute('stroke', cfg.stroke);
  line.style.animationDuration = `${cfg.speed}s`;

  const circle = document.createElementNS(svgNS, 'circle');
  circle.setAttribute('cx', String((e.x + 0.5) * 12.5));
  circle.setAttribute('cy', String((e.y + 0.5) * 12.5));
  circle.setAttribute('r', '2.3');
  circle.setAttribute('fill', cfg.stroke);

  svg.appendChild(line);
  svg.appendChild(circle);
  layer.appendChild(svg);
}

function addSquareBadge(layer, sq, flipped, cls, text = '') {
  const pos = squarePos(sq, flipped);
  if (!pos) return;
  const cell = document.createElement('div');
  cell.className = `sq-cell ${cls}`;
  cell.style.left = `${pos.x * 12.5}%`;
  cell.style.top = `${pos.y * 12.5}%`;
  if (text) {
    const b = document.createElement('span');
    b.className = 'sq-badge';
    b.textContent = text;
    cell.appendChild(b);
  }
  layer.appendChild(cell);
}

function renderOverlay(state) {
  const layer = document.getElementById('layer');
  if (!layer) return;
  layer.replaceChildren();
  if (!state || !state.enabled || !state.visible) return;

  const flipped = Boolean(state.flipped);
  const arrows = state.arrows || {};

  for (const key of ['database', 'softMistake', 'sacFinder', 'd5', 'd10', 'd15']) {
    if (arrows[key]) addArrow(layer, key, arrows[key], flipped);
  }

  const sm = state.superMode;
  if (!sm) return;

  for (const sq of sm.hanging || []) addSquareBadge(layer, sq, flipped, 'is-hanging', '!');
  for (const sq of sm.attacked || []) {
    if (!(sm.hanging || []).includes(sq)) addSquareBadge(layer, sq, flipped, 'is-attacked', '×');
  }
  for (const sq of sm.center || []) addSquareBadge(layer, sq, flipped, 'is-center');
  if (sm.blunder?.from) addSquareBadge(layer, sm.blunder.from, flipped, 'is-blunder-from');
  if (sm.blunder?.to) addSquareBadge(layer, sm.blunder.to, flipped, 'is-blunder-to', '!');

  if (sm.evalBar) {
    const track = document.createElement('div');
    track.className = 'eval-track';
    const fill = document.createElement('div');
    fill.className = 'eval-fill';
    const pct = sm.evaluation === null ? 50 : Math.max(4, Math.min(96, 50 + sm.evaluation * 8));
    fill.style.height = `${pct}%`;
    track.appendChild(fill);
    layer.appendChild(track);
  }

  const hud = document.createElement('div');
  hud.className = `hud ${sm.hudCorner === 'bottom-left' ? 'is-bottom-left' : ''} ${sm.hudCompact ? 'is-compact' : ''}`.trim();
  const addPill = (text, cls = '') => {
    const el = document.createElement('span');
    el.className = `hud-pill ${cls}`.trim();
    el.textContent = text;
    hud.appendChild(el);
  };

  if (sm.evaluation !== null) {
    addPill(`EVAL ${sm.evaluation > 0 ? '+' : ''}${sm.evaluation.toFixed(2)}${sm.depth ? ` · D${sm.depth}` : ''}`);
  }
  if (sm.winPercent !== null) addPill(`WIN ${sm.winPercent}%`);
  if (sm.mate !== null) addPill(`MATE ${Math.abs(sm.mate)}`, 'is-mate');
  if (sm.ponder) addPill(`REPLY ${sm.ponder.slice(0, 2)}→${sm.ponder.slice(2, 4)}`, 'is-ponder');
  if (Array.isArray(sm.pv) && sm.pv.length >= 2) addPill(`LINE ${sm.pv.join(' ')}`, 'is-pv');
  if (sm.opponentBest) addPill(`OPP ${sm.opponentBest.slice(0, 2)}→${sm.opponentBest.slice(2, 4)}`);

  if (hud.childElementCount) layer.appendChild(hud);
}

window.companionApi?.onState(renderOverlay);
