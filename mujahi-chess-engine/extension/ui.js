// --- CONFIG & STATE ---
const _savedD15 = parseInt(localStorage.getItem('ch_depth_d15') || '15');
const _savedD10 = parseInt(localStorage.getItem('ch_depth_d10') || '10');
const _savedD5  = parseInt(localStorage.getItem('ch_depth_d5')  || '5');
const _savedShowD15 = localStorage.getItem('ch_show_d15') !== 'false';
const _savedShowD10 = localStorage.getItem('ch_show_d10') !== 'false';
const _savedShowD5  = localStorage.getItem('ch_show_d5')  !== 'false';
const _savedAutoplayArrowRaw = localStorage.getItem('ch_autoplay_arrow') || 'd15';
const _savedAutoplayArrow = ['d15', 'd10', 'd5', 'random-blue-teal'].includes(_savedAutoplayArrowRaw)
    ? _savedAutoplayArrowRaw
    : 'd15';
function readAutoplayDelay(key, fallback) {
    const parsed = Number.parseInt(localStorage.getItem(key) || '', 10);
    return Number.isFinite(parsed) ? Math.max(0, Math.min(10000, parsed)) : fallback;
}
const _savedAutoplayRandomizerEnabled = localStorage.getItem('ch_autoplay_randomizer_enabled') === 'true';
const _savedAutoplayDelayMin = readAutoplayDelay('ch_autoplay_delay_min', 350);
const _savedAutoplayDelayMax = Math.max(_savedAutoplayDelayMin, readAutoplayDelay('ch_autoplay_delay_max', 1400));
function readIntRange(key, fallback, min, max) {
    const parsed = Number.parseInt(localStorage.getItem(key) || '', 10);
    return Number.isFinite(parsed) ? Math.max(min, Math.min(max, parsed)) : fallback;
}
const _savedSoftMistakesMinCp = readIntRange('ch_soft_mistakes_min_cp', 25, 0, 300);
const _savedSoftMistakesMaxCp = Math.max(_savedSoftMistakesMinCp, readIntRange('ch_soft_mistakes_max_cp', 85, 20, 400));
const _savedSoftMistakesCount = readIntRange('ch_soft_mistakes_count', 3, 1, 4);
const _savedSacFinderModeRaw = localStorage.getItem('ch_sac_finder_mode') || 'balanced';
const _savedSacFinderMode = ['strict', 'balanced', 'pure'].includes(_savedSacFinderModeRaw) ? _savedSacFinderModeRaw : 'balanced';
const _savedSacFinderTrapCheck = localStorage.getItem('ch_sac_finder_trap_check') === 'true';
const _savedClassLabDepthPresetRaw = localStorage.getItem('ch_class_lab_depth_preset') || 'green';
const _savedClassLabDepthPreset = ['green', '12', '15', '18', '20', '22', '24', '26', '28'].includes(_savedClassLabDepthPresetRaw) ? _savedClassLabDepthPresetRaw : 'green';
const _savedMaxPotentialEnabled = localStorage.getItem('ch_max_potential_enabled') === 'true';
const _savedLocalHashMbRaw = Number.parseInt(localStorage.getItem('ch_local_hash_mb') || '32', 10);
const _savedLocalHashMb = [16, 32, 64, 128, 256].includes(_savedLocalHashMbRaw) ? _savedLocalHashMbRaw : 32;
const _initialDepthInputMax = _savedMaxPotentialEnabled ? 245 : 20;
function normalizeEngineProvider(provider) {
    if (provider === 'wasm') return 'wasm';
    if (provider === 'mujahi') return 'mujahi';
    return 'api';
}
const _savedEngineProvider = normalizeEngineProvider(localStorage.getItem('ch_engine_provider'));
const CLOUD_FEATURES = [
    { key: 'arrows', label: 'Main Arrows & Eval' },
    { key: 'softMistakes', label: 'Soft Mistakes' },
    { key: 'sacFinder', label: 'SAC FINDER' },
    { key: 'moveLab', label: 'MoveLab' },
    { key: 'classLab', label: 'ClassLab BETA' }
];
const _savedCloudEnabled = localStorage.getItem('ch_cloud_enabled') === 'true';
const _savedCloudFeatures = Object.fromEntries(
    CLOUD_FEATURES.map(f => [f.key, localStorage.getItem(`ch_cloud_${f.key}`) === 'true'])
);

const SUPER_MODE_FEATURES = [
    { key: 'material', label: 'Material advantage', group: 'On-board overlays' },
    { key: 'captured', label: 'Material balance', group: 'On-board overlays' },
    { key: 'hanging', label: 'Hanging pieces', group: 'On-board overlays' },
    { key: 'threats', label: 'Attack markers', group: 'On-board overlays' },
    { key: 'activity', label: 'Center control', group: 'On-board overlays' },
    { key: 'evaluation', label: 'Evaluation bar', group: 'Engine insights' },
    { key: 'mate', label: 'Mate alert', group: 'Engine insights' },
    { key: 'ponderArrow', label: 'Expected reply (Ponder)', group: 'Engine insights' },
    { key: 'pvLine', label: 'PV continuation line', group: 'Engine insights' },
    { key: 'depthConsensus', label: 'Depth consensus / Trap', group: 'Engine insights' },
    { key: 'winChance', label: 'Win % chance', group: 'Engine insights' },
    { key: 'moveQuality', label: 'Last-move quality', group: 'Engine insights' },
    { key: 'blunders', label: 'Blunder move alerts', group: 'Engine insights' },
    { key: 'evalDrop', label: 'Small evaluation-drop alerts', group: 'Engine insights' },
    { key: 'softMistakes', label: 'Soft mistake finder', group: 'Engine insights' },
    { key: 'sacFinder', label: 'SAC FINDER', group: 'Engine insights' },
    { key: 'moveLab', label: 'MoveLab', group: 'Engine insights' },
    { key: 'classLab', label: 'ClassLab BETA', group: 'Engine insights' },
    { key: 'opponentBestMove', label: 'Opponent best move', group: 'Engine insights' },
    { key: 'engineTelemetry', label: 'Engine telemetry (NPS)', group: 'Position lookups' },
    { key: 'evalGraph', label: 'Eval sparkline', group: 'Position lookups' },
    { key: 'alternatives', label: 'Alternative lines', group: 'Position lookups' },
    { key: 'openingExplorer', label: 'Opening Explorer', group: 'Position lookups' },
    { key: 'tablebase', label: 'Endgame tablebase', group: 'Position lookups' },
    { key: 'review', label: 'Session review', group: 'Position lookups' }
];
// One-time v2 migration: begin with a clean, uncluttered board after upgrading from 1.9.
if (localStorage.getItem('ch_supermode_v2_defaults') !== 'true') {
    localStorage.setItem('ch_supermode_enabled', 'false');
    for (const feature of SUPER_MODE_FEATURES) localStorage.setItem(`ch_super_${feature.key}`, 'false');
    localStorage.setItem('ch_supermode_v2_defaults', 'true');
}
const _savedSuperModeFeatures = Object.fromEntries(SUPER_MODE_FEATURES.map(f => [f.key, localStorage.getItem(`ch_super_${f.key}`) === 'true']));

const _savedSuperPvPliesRaw = Number.parseInt(localStorage.getItem('ch_super_pv_plies') || '3', 10);
const _savedSuperPvPlies = Number.isFinite(_savedSuperPvPliesRaw) ? Math.max(2, Math.min(5, _savedSuperPvPliesRaw)) : 3;
const _savedSuperHudCorner = localStorage.getItem('ch_super_hud_corner') === 'bottom-left' ? 'bottom-left' : 'top-left';
const _savedSuperHudCompact = localStorage.getItem('ch_super_hud_compact') === 'true';
const _savedStreamerProof = localStorage.getItem('ch_streamer_proof') === 'true';

window.chessHelper = {
    masterToggle: true,
    autoPlay: false,
    useEngine: true,
    accessBlocked: localStorage.getItem('ch_access_blocked') === 'true',
    streamerProof: _savedStreamerProof,
    engineProvider: _savedEngineProvider,
    cloud: {
        enabled: _savedCloudEnabled,
        features: { ..._savedCloudFeatures }
    },
    superModeEnabled: localStorage.getItem('ch_supermode_enabled') === 'true',
    superModeFeatures: { ..._savedSuperModeFeatures },
    superModeOptions: {
        pvPlies: _savedSuperPvPlies,
        hudCorner: _savedSuperHudCorner,
        hudCompact: _savedSuperHudCompact
    },
    autoplayArrow: _savedAutoplayArrow,
    autoplayRandomizer: {
        enabled: _savedAutoplayRandomizerEnabled,
        minMs: _savedAutoplayDelayMin,
        maxMs: _savedAutoplayDelayMax
    },
    softMistakes: {
        minDropCp: _savedSoftMistakesMinCp,
        maxDropCp: _savedSoftMistakesMaxCp,
        maxResults: _savedSoftMistakesCount
    },
    sacFinder: {
        mode: _savedSacFinderMode,
        trapCheck: _savedSacFinderTrapCheck
    },
    classLab: {
        depthPreset: _savedClassLabDepthPreset
    },
    maxPotential: {
        enabled: _savedMaxPotentialEnabled,
        hashMb: _savedLocalHashMb
    },
    arrows: {
        d15: { depth: _savedD15, show: _savedShowD15, color: '#4ade80' },
        d10: { depth: _savedD10, show: _savedShowD10, color: '#2dd4bf' },
        d5:  { depth: _savedD5,  show: _savedShowD5,  color: '#38bdf8' },
    },
    debug: false
};

function log(msg) { if (window.chessHelper.debug) console.log(`[ChessHelper] ${msg}`); }
window.chessHelperLog = log;

// --- ENCAPSULATED SHADOW STYLES ---
const UI_SHADOW_CSS = `
:host {
  all: initial;
  --ch-accent-color: #81b64c;
  --ch-accent-hover: #a3d160;
  --ch-bg-glass: rgba(20, 20, 23, 0.75);
  --ch-border-glass: rgba(255, 255, 255, 0.1);
  --ch-text-primary: #ffffff;
  --ch-text-secondary: #a1a1aa;
  --ch-radius-lg: 20px;
  --ch-radius-md: 12px;
  --ch-radius-sm: 8px;
  --ch-shadow-lg: 0 10px 40px -10px rgba(0, 0, 0, 0.5);
  --ch-shadow-sm: 0 4px 12px -2px rgba(0, 0, 0, 0.3);
  --ch-font: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
  --ch-transition: all 0.3s cubic-bezier(0.25, 0.8, 0.25, 1);
  --ch-spring: cubic-bezier(0.34, 1.56, 0.64, 1);
}

#chess-helper-root {
  position: fixed;
  top: 0;
  left: 0;
  width: 100vw;
  height: 100vh;
  pointer-events: none;
  z-index: 99999;
  font-family: var(--ch-font);
}

#chess-helper-bubble {
  position: fixed;
  width: 52px;
  height: 52px;
  background: var(--ch-bg-glass);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
  border: 1px solid var(--ch-border-glass);
  border-radius: 50%;
  box-shadow: var(--ch-shadow-lg);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: grab;
  color: var(--ch-text-primary);
  pointer-events: auto;
  transition: transform 0.2s var(--ch-spring), box-shadow 0.2s ease;
  z-index: 100000;
  user-select: none;
}

#chess-helper-bubble:hover {
  transform: scale(1.1);
  box-shadow: 0 12px 30px rgba(129, 182, 76, 0.3);
  border-color: rgba(255, 255, 255, 0.3);
}

#chess-helper-bubble:active {
  cursor: grabbing;
  transform: scale(0.92);
}

#chess-helper-bubble svg {
  width: 26px;
  height: 26px;
  fill: currentColor;
  pointer-events: none;
}

#chess-helper-panel {
  position: fixed;
  width: 280px;
  background: rgba(18, 18, 20, 0.85);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  border: 1px solid var(--ch-border-glass);
  border-radius: var(--ch-radius-lg);
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.6);
  pointer-events: auto;
  opacity: 0;
  transform: scale(0.9);
  transition: opacity 0.2s ease, transform 0.2s ease, visibility 0s linear 0.2s;
  visibility: hidden;
  content-visibility: auto;
  max-height: calc(100vh - 20px);
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  pointer-events: none;
  transform-origin: center center;
}

#chess-helper-panel.visible {
  visibility: visible;
  transition-delay: 0s;
  opacity: 1;
  transform: scale(1);
  pointer-events: auto;
}

.ch-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 4px;
}

.ch-title {
  font-size: 16px;
  font-weight: 700;
  color: var(--ch-text-primary);
  letter-spacing: -0.02em;
}

.ch-subtitle {
  font-size: 11px;
  color: var(--ch-text-secondary);
  font-weight: 500;
  display: flex;
  align-items: center;
  gap: 6px;
}

.ch-indicator {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background-color: #555;
  transition: background-color 0.3s ease;
}

.ch-indicator.white {
  background-color: #fff;
  box-shadow: 0 0 8px #fff;
}

.ch-indicator.black {
  background-color: #000;
  border: 1px solid #444;
}

.ch-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.ch-label {
  font-size: 13px;
  color: var(--ch-text-primary);
  font-weight: 500;
}

.ch-switch {
  position: relative;
  display: inline-block;
  width: 44px;
  height: 24px;
}

.ch-switch input {
  opacity: 0;
  width: 0;
  height: 0;
}

.ch-slider {
  position: absolute;
  cursor: pointer;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background-color: rgba(255, 255, 255, 0.1);
  transition: .3s;
  border-radius: 24px;
}

.ch-slider:before {
  position: absolute;
  content: "";
  height: 18px;
  width: 18px;
  left: 3px;
  bottom: 3px;
  background-color: #e4e4e7;
  transition: .3s cubic-bezier(0.175, 0.885, 0.32, 1.275);
  border-radius: 50%;
}

input:checked+.ch-slider {
  background-color: var(--ch-accent-color);
}

input:checked+.ch-slider:before {
  transform: translateX(20px);
  background: #fff;
}

.ch-btn-group {
  display: flex;
  gap: 8px;
}

.ch-btn {
  flex: 1;
  padding: 12px;
  border-radius: var(--ch-radius-md);
  border: 1px solid rgba(255, 255, 255, 0.05);
  background: rgba(255, 255, 255, 0.05);
  color: var(--ch-text-primary);
  font-family: var(--ch-font);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: var(--ch-transition);
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  position: relative;
  overflow: hidden;
}

.ch-btn:hover {
  background: rgba(255, 255, 255, 0.1);
  transform: translateY(-2px);
}

.ch-btn:active {
  transform: translateY(0);
}

.ch-btn-primary {
  background: var(--ch-accent-color);
  color: #121212;
  border: none;
  box-shadow: 0 4px 15px rgba(129, 182, 76, 0.4);
}

.ch-btn-primary:hover {
  background: var(--ch-accent-hover);
  box-shadow: 0 6px 20px rgba(129, 182, 76, 0.6);
}

.ch-icon {
  font-size: 16px;
}

.ch-blocked-banner {
  display: none;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border-radius: 12px;
  border: 1px solid rgba(248, 113, 113, 0.4);
  background: rgba(127, 29, 29, 0.35);
  color: #fecaca;
  font-size: 12px;
  line-height: 1.45;
}
.ch-blocked-banner.visible { display: flex; }
.ch-blocked-banner strong { color: #fca5a5; font-size: 13px; }
.ch-blocked-id-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 6px 8px;
  border-radius: 8px;
  background: rgba(0, 0, 0, 0.35);
  border: 1px solid rgba(255, 255, 255, 0.1);
}
.ch-blocked-id-row code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 10px;
  color: #f4f4f5;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ch-blocked-copy-btn {
  padding: 3px 8px;
  border-radius: 6px;
  border: 1px solid rgba(255, 255, 255, 0.2);
  background: rgba(255, 255, 255, 0.1);
  color: #fff;
  font-size: 10px;
  font-weight: 600;
  cursor: pointer;
  flex-shrink: 0;
}

.ch-expandable {
  display: none;
  flex-direction: column;
  gap: 10px;
  background: rgba(0, 0, 0, 0.2);
  padding: 12px;
  border-radius: var(--ch-radius-md);
  margin-bottom: 12px;
  border: 1px solid rgba(255, 255, 255, 0.05);
}

.ch-expandable.open {
  display: flex;
}

.ch-input {
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid rgba(255, 255, 255, 0.1);
  color: white;
  padding: 8px 12px;
  border-radius: 6px;
  font-family: var(--ch-font);
  font-size: 12px;
  width: 100%;
  box-sizing: border-box;
}

.ch-input:focus {
  outline: none;
  border-color: var(--ch-accent-color);
}

.ch-input[type="number"]::-webkit-inner-spin-button,
.ch-input[type="number"]::-webkit-outer-spin-button {
  -webkit-appearance: none;
  margin: 0;
}
.ch-input[type="number"] { -moz-appearance: textfield; }

.ch-btn-secondary {
  background: transparent;
  color: var(--ch-text-primary);
  border: 1px solid var(--ch-border-glass);
}

.ch-btn-secondary:hover {
  background: rgba(255, 255, 255, 0.1);
}

.ch-modal-overlay {
  position: fixed;
  top: 0; left: 0; width: 100vw; height: 100vh;
  background: rgba(0, 0, 0, 0.6);
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 999999;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.2s ease;
}

.ch-modal-overlay.visible {
  opacity: 1;
  pointer-events: auto;
}

.ch-modal-box {
  background: rgba(20, 20, 23, 0.95);
  border: 1px solid var(--ch-border-glass);
  border-radius: var(--ch-radius-lg);
  padding: 24px;
  width: 300px;
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.8);
  transform: scale(0.9);
  transition: transform 0.3s var(--ch-spring);
  position: relative;
}

.ch-modal-overlay.visible .ch-modal-box {
  transform: scale(1);
}

.ch-modal-close {
  position: absolute;
  top: 12px; right: 12px;
  background: none; border: none;
  color: var(--ch-text-secondary);
  font-size: 16px; font-weight: bold;
  cursor: pointer;
  padding: 4px 8px;
  border-radius: 4px;
}

.ch-modal-close:hover {
  background: rgba(255,255,255,0.1);
  color: white;
}

.ch-info-btn {
  background: rgba(255,255,255,0.1);
  border: none;
  color: var(--ch-text-secondary);
  border-radius: 50%;
  width: 18px; height: 18px;
  font-size: 11px; font-weight: bold;
  display: inline-flex; align-items: center; justify-content: center;
  cursor: pointer;
  margin-left: 6px;
}
.ch-info-btn:hover { background: rgba(255,255,255,0.2); color: white; }

@media (prefers-reduced-motion: reduce) {
  #chess-helper-root * { animation: none !important; transition-duration: 0.01ms !important; }
}
@media (max-width: 700px) {
  #chess-helper-bubble, #chess-helper-panel { backdrop-filter: blur(4px); -webkit-backdrop-filter: blur(4px); }
}

.ch-supermode-controls { margin: -4px 0 12px; }
.ch-supermode-toolbar { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:8px 10px; border:1px solid rgba(130,174,245,.24); border-radius:10px; background:rgba(90,130,210,.08); }
.ch-supermode-toolbar span { display:flex; flex-direction:column; gap:2px; min-width:0; }
.ch-supermode-toolbar strong { color:#dbeafe; font-size:11px; font-weight:700; }
.ch-supermode-toolbar small { color:var(--ch-text-secondary); font-size:9px; }
.ch-supermode-settings-btn { width:30px; height:30px; border-radius:8px; border:1px solid rgba(255,255,255,.12); background:rgba(255,255,255,.07); color:#dbeafe; font-size:17px; cursor:pointer; }

.ch-super-settings-overlay { position:fixed; inset:0; z-index:100020; display:flex; align-items:flex-end; justify-content:center; padding:12px; background:rgba(0,0,0,.55); opacity:0; visibility:hidden; pointer-events:none; transition:opacity .16s ease, visibility .16s ease; }
.ch-super-settings-overlay.visible { opacity:1; visibility:visible; pointer-events:auto; }
.ch-super-settings-sheet { width:min(390px,100%); max-height:min(78vh,660px); overflow:auto; padding:14px; border:1px solid rgba(255,255,255,.14); border-radius:18px; background:#17191f; box-shadow:0 14px 44px rgba(0,0,0,.48); color:var(--ch-text-primary); }
.ch-super-settings-head { display:flex; align-items:center; justify-content:space-between; gap:12px; margin-bottom:13px; }
.ch-super-settings-head div { display:flex; flex-direction:column; gap:3px; }
.ch-super-settings-head strong { font-size:14px; }
.ch-super-settings-head small { font-size:10px; color:var(--ch-text-secondary); }
.ch-super-settings-head button { border:0; background:rgba(255,255,255,.08); color:white; border-radius:8px; width:30px; height:30px; font-size:15px; cursor:pointer; }
.ch-super-settings-group { margin:10px 0 13px; }
.ch-super-settings-group-title { color:#9dbcf0; font-size:9px; font-weight:800; letter-spacing:.08em; text-transform:uppercase; margin-bottom:7px; }
.ch-super-settings-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:6px; }
.ch-super-feature-chip { min-width:0; display:flex; align-items:center; gap:7px; padding:8px 8px; border:1px solid rgba(255,255,255,.09); border-radius:9px; background:rgba(255,255,255,.035); color:#e5e7eb; font-size:10px; cursor:pointer; }
.ch-super-feature-chip input { width:14px; height:14px; margin:0; accent-color:#82aef5; flex:0 0 auto; }

.ch-super-options-group { padding-top:10px; border-top:1px solid rgba(255,255,255,.09); display:flex; flex-direction:column; gap:6px; }
.ch-super-settings-actions { display:flex; gap:8px; margin-top:8px; }
.ch-super-settings-actions .ch-btn { padding:9px 10px; font-size:11px; border-radius:10px; }
#ch-supermode-clear { flex:0 0 auto; color:#fca5a5; border-color:rgba(248,113,113,.28); }
#ch-supermode-clear:hover { background:rgba(248,113,113,.12); }

.ch-engine-provider-option { display:flex; align-items:flex-start; gap:10px; padding:10px; margin:7px 0; border:1px solid rgba(255,255,255,.10); border-radius:11px; background:rgba(255,255,255,.035); cursor:pointer; }
.ch-engine-provider-option input { margin:3px 0 0; accent-color:var(--ch-accent-color); flex-shrink:0; }
.ch-engine-provider-option span { display:flex; flex-direction:column; gap:4px; min-width:0; }
.ch-engine-provider-option strong { color:var(--ch-text-primary); font-size:12px; }
.ch-engine-provider-option small { color:var(--ch-text-secondary); font-size:10px; line-height:1.45; }
.ch-engine-provider-note { margin:10px 2px 2px; color:var(--ch-text-secondary); font-size:10px; line-height:1.5; }
.ch-engine-provider-note code { color:#9dbcf0; font-size:10px; }

.ch-cloud-options { margin-top:8px; }
.ch-cloud-options[data-disabled="true"] { opacity:0.46; pointer-events:none; }
.ch-cloud-status-row { display:flex; align-items:center; justify-content:space-between; gap:8px; margin:8px 2px 4px; }
.ch-cloud-status-text { font-size:10px; color:var(--ch-text-secondary); min-width:0; }

.ch-autoplay-source-group { padding-top:10px; border-top:1px solid rgba(255,255,255,.09); }
.ch-autoplay-source-field { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:9px 10px; border:1px solid rgba(130,174,245,.18); border-radius:10px; background:rgba(90,130,210,.07); color:var(--ch-text-primary); font-size:11px; }
.ch-autoplay-source-select { max-width:62%; min-width:0; padding:6px 8px; border:1px solid rgba(255,255,255,.13); border-radius:7px; outline:none; background:#20232b; color:#f8fafc; font:600 10px/1.35 var(--ch-font); }
.ch-autoplay-source-select option { background:#20232b; color:#f8fafc; }
.ch-autoplay-source-note { margin:7px 2px 0; color:var(--ch-text-secondary); font-size:9px; line-height:1.4; }

.ch-autoplay-timing-group { padding-top:10px; border-top:1px solid rgba(255,255,255,.09); }
.ch-autoplay-randomizer-toggle { display:flex; align-items:center; gap:9px; padding:9px 10px; border:1px solid rgba(130,174,245,.18); border-radius:10px; background:rgba(90,130,210,.07); cursor:pointer; }
.ch-autoplay-randomizer-toggle input { width:15px; height:15px; margin:0; accent-color:#82aef5; flex:0 0 auto; }
.ch-autoplay-randomizer-toggle span { display:flex; flex-direction:column; gap:3px; min-width:0; }
.ch-autoplay-randomizer-toggle strong { color:var(--ch-text-primary); font-size:11px; font-weight:700; }
.ch-autoplay-randomizer-toggle small { color:var(--ch-text-secondary); font-size:9px; line-height:1.35; }
.ch-autoplay-delay-fields { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px; margin-top:8px; }
.ch-autoplay-delay-fields[data-disabled="true"] { opacity:.72; }
.ch-autoplay-delay-field { display:flex; flex-direction:column; gap:5px; color:var(--ch-text-secondary); font-size:10px; }
.ch-autoplay-delay-input-wrap { display:flex; align-items:center; gap:6px; padding:5px 7px; border:1px solid rgba(255,255,255,.11); border-radius:8px; background:rgba(255,255,255,.045); }
.ch-autoplay-delay-input-wrap input { min-width:0; width:100%; padding:0; border:0; outline:0; background:transparent; color:var(--ch-text-primary); font:600 12px/1.3 var(--ch-font); }
.ch-autoplay-delay-input-wrap input::-webkit-inner-spin-button,.ch-autoplay-delay-input-wrap input::-webkit-outer-spin-button { opacity:.6; }
.ch-autoplay-delay-input-wrap small { color:var(--ch-text-secondary); font-size:9px; }
.ch-autoplay-delay-note { margin:7px 2px 0; color:var(--ch-text-secondary); font-size:9px; line-height:1.4; }
.ch-autoplay-delay-note.is-error { color:#fca5a5; }

.ch-soft-mistakes-card {
  margin: -4px 0 12px;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid rgba(245, 158, 11, 0.24);
  background: rgba(245, 158, 11, 0.06);
}
.ch-soft-mistakes-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
  color: var(--ch-text-secondary);
  font-size: 10px;
}
.ch-soft-mistakes-head strong {
  color: #fde68a;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.ch-soft-mistakes-head strong span {
  color: var(--ch-text-secondary);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0;
  text-transform: none;
}
.ch-soft-mistakes-find-btn {
  padding: 3px 9px;
  border: 1px solid rgba(245, 158, 11, 0.45);
  border-radius: 6px;
  background: rgba(245, 158, 11, 0.16);
  color: #fef3c7;
  font: 700 10px/1.2 var(--ch-font);
  cursor: pointer;
  transition: background 0.15s ease, transform 0.15s ease;
}
.ch-soft-mistakes-find-btn:hover:not(:disabled) {
  background: rgba(245, 158, 11, 0.28);
}
.ch-soft-mistakes-find-btn:disabled {
  opacity: 0.6;
  cursor: wait;
}
.ch-soft-mistakes-list {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.ch-soft-mistake-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 7px;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(245, 158, 11, 0.22);
  color: var(--ch-text-primary);
  font: 600 10px/1.25 var(--ch-font);
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease;
}
.ch-soft-mistake-chip:hover {
  background: rgba(245, 158, 11, 0.16);
  border-color: rgba(245, 158, 11, 0.5);
}
.ch-soft-mistake-chip.is-active {
  background: rgba(245, 158, 11, 0.24);
  border-color: #f59e0b;
}
.ch-soft-mistake-chip strong {
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.01em;
}
.ch-soft-mistake-chip .ch-sm-drop {
  color: #fbbf24;
  font-size: 9px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.ch-soft-mistake-chip .ch-sm-eval {
  color: var(--ch-text-secondary);
  font-size: 9px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.ch-soft-mistakes-status {
  color: var(--ch-text-secondary);
  font-size: 10px;
  line-height: 1.35;
}
.ch-soft-mistakes-settings-options[data-disabled="true"] {
  opacity: 0.45;
  pointer-events: none;
}

.ch-insights-docks {
  position: fixed;
  top: 8px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 100001;
  pointer-events: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 6px;
  max-width: calc(100vw - 16px);
}
.ch-soft-mistakes-dock,
.ch-sac-finder-dock,
.ch-move-lab-dock,
.ch-class-lab-dock {
  pointer-events: auto;
  max-width: 100%;
}
.ch-sm-dock-bar {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: center;
  gap: 6px;
  padding: 5px 8px;
  border-radius: 9px;
  border: 1px solid rgba(245, 158, 11, 0.38);
  background: rgba(16, 17, 21, 0.9);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);
}
.ch-sac-finder-card {
  margin: -4px 0 12px;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid rgba(244, 63, 94, 0.28);
  background: rgba(244, 63, 94, 0.06);
}
.ch-sac-finder-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
  color: var(--ch-text-secondary);
  font-size: 10px;
}
.ch-sac-finder-head strong {
  color: #fecdd3;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.ch-sac-finder-head strong span {
  color: var(--ch-text-secondary);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0;
  text-transform: none;
}
.ch-sac-finder-find-btn {
  padding: 3px 9px;
  border: 1px solid rgba(244, 63, 94, 0.5);
  border-radius: 6px;
  background: rgba(244, 63, 94, 0.18);
  color: #ffe4e6;
  font: 700 10px/1.2 var(--ch-font);
  cursor: pointer;
  transition: background 0.15s ease, transform 0.15s ease;
}
.ch-sac-finder-find-btn:hover:not(:disabled) {
  background: rgba(244, 63, 94, 0.3);
}
.ch-sac-finder-find-btn:disabled {
  opacity: 0.6;
  cursor: wait;
}
.ch-sac-finder-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 7px;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(244, 63, 94, 0.26);
  color: var(--ch-text-primary);
  font: 600 10px/1.25 var(--ch-font);
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease;
}
.ch-sac-finder-chip:hover {
  background: rgba(244, 63, 94, 0.16);
  border-color: rgba(244, 63, 94, 0.55);
}
.ch-sac-finder-chip.is-active {
  background: rgba(244, 63, 94, 0.24);
  border-color: #fb7185;
}
.ch-sac-finder-chip strong {
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.01em;
}
.ch-sac-finder-chip .ch-sac-mat {
  color: #fda4af;
  font-size: 9px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.ch-sac-finder-chip .ch-sm-eval {
  color: var(--ch-text-secondary);
  font-size: 9px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.ch-sac-dock-bar {
  border-color: rgba(244, 63, 94, 0.42);
}
.ch-sm-dock-range {
  color: var(--ch-text-secondary);
  font-size: 9px;
  font-weight: 600;
  white-space: nowrap;
}
.ch-sm-dock-list:empty {
  display: none;
}
.ch-sm-dock-list {
  flex-wrap: wrap;
  align-items: center;
}
.ch-sm-dock-close {
  background: none;
  border: 0;
  color: var(--ch-text-secondary);
  font: 700 11px/1 var(--ch-font);
  padding: 2px 4px;
  cursor: pointer;
  border-radius: 4px;
}
.ch-sm-dock-close:hover {
  color: var(--ch-text-primary);
  background: rgba(255, 255, 255, 0.08);
}
.ch-move-lab-card {
  margin: -4px 0 12px;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid rgba(129, 140, 248, 0.30);
  background: rgba(129, 140, 248, 0.07);
}
.ch-move-lab-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
  color: var(--ch-text-secondary);
  font-size: 10px;
}
.ch-move-lab-head strong {
  color: #c7d2fe;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.ch-move-lab-head strong span {
  color: var(--ch-text-secondary);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0;
  text-transform: none;
}
.ch-move-lab-form {
  display: flex;
  align-items: center;
  gap: 5px;
}
.ch-move-lab-input {
  min-width: 0;
  flex: 1;
  padding: 4px 7px;
  border-radius: 6px;
  border: 1px solid rgba(129, 140, 248, 0.35);
  background: rgba(0, 0, 0, 0.35);
  color: var(--ch-text-primary);
  font: 600 11px/1.25 ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  outline: none;
}
.ch-move-lab-input:focus {
  border-color: #818cf8;
  background: rgba(0, 0, 0, 0.52);
}
.ch-move-lab-dock-input {
  width: 78px;
  flex: 0 0 auto;
  padding: 3px 6px;
  font-size: 10px;
}
.ch-move-lab-go-btn {
  padding: 4px 9px;
  border: 1px solid rgba(129, 140, 248, 0.55);
  border-radius: 6px;
  background: rgba(129, 140, 248, 0.22);
  color: #e0e7ff;
  font: 700 10px/1.2 var(--ch-font);
  cursor: pointer;
  flex-shrink: 0;
  transition: background 0.15s ease;
}
.ch-move-lab-go-btn:hover:not(:disabled) {
  background: rgba(129, 140, 248, 0.35);
}
.ch-move-lab-go-btn:disabled {
  opacity: 0.6;
  cursor: wait;
}
.ch-move-lab-dock-bar {
  border-color: rgba(129, 140, 248, 0.44);
}
.ch-move-lab-result {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  margin-top: 6px;
}
.ch-move-lab-dock-result {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
}
.ch-move-lab-dock-result:empty {
  display: none;
}
.ch-move-lab-eval-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 7px;
  border-radius: 6px;
  background: rgba(129, 140, 248, 0.16);
  border: 1px solid rgba(129, 140, 248, 0.42);
  color: #e0e7ff;
  font: 700 10px/1.25 var(--ch-font);
  font-variant-numeric: tabular-nums;
}
.ch-move-lab-eval-pill.is-positive {
  border-color: rgba(74, 222, 128, 0.5);
  background: rgba(74, 222, 128, 0.14);
  color: #bbf7d0;
}
.ch-move-lab-eval-pill.is-negative {
  border-color: rgba(248, 113, 113, 0.5);
  background: rgba(248, 113, 113, 0.14);
  color: #fecaca;
}
.ch-move-lab-reply-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 7px;
  border-radius: 6px;
  background: rgba(251, 146, 60, 0.14);
  border: 1px solid rgba(251, 146, 60, 0.42);
  color: #fed7aa;
  font: 600 10px/1.25 var(--ch-font);
  font-variant-numeric: tabular-nums;
}
.ch-move-lab-error {
  color: #fca5a5;
  font-size: 10px;
  line-height: 1.3;
}
.ch-class-lab-card {
  margin: -4px 0 12px;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid rgba(34, 211, 238, 0.30);
  background: rgba(34, 211, 238, 0.06);
}
.ch-class-lab-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
  color: var(--ch-text-secondary);
  font-size: 10px;
}
.ch-class-lab-head strong {
  color: #a5f3fc;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.ch-class-lab-head strong span:not(.ch-class-lab-beta-tag) {
  color: var(--ch-text-secondary);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0;
  text-transform: none;
}
.ch-class-lab-beta-tag {
  padding: 1px 4px;
  border-radius: 4px;
  background: rgba(34, 211, 238, 0.18);
  border: 1px solid rgba(34, 211, 238, 0.45);
  color: #67e8f9;
  font-size: 8px;
  font-weight: 800;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}
.ch-class-lab-scan-btn {
  padding: 3px 9px;
  border: 1px solid rgba(34, 211, 238, 0.5);
  border-radius: 6px;
  background: rgba(34, 211, 238, 0.18);
  color: #cffafe;
  font: 700 10px/1.2 var(--ch-font);
  cursor: pointer;
  transition: background 0.15s ease, transform 0.15s ease;
}
.ch-class-lab-scan-btn:hover:not(:disabled) {
  background: rgba(34, 211, 238, 0.3);
}
.ch-class-lab-scan-btn:disabled {
  opacity: 0.6;
  cursor: wait;
}
.ch-class-lab-dock-bar {
  border-color: rgba(34, 211, 238, 0.42);
}
.ch-class-lab-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 7px;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(34, 211, 238, 0.28);
  color: var(--ch-text-primary);
  font: 600 10px/1.25 var(--ch-font);
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease;
}
.ch-class-lab-chip:hover {
  background: rgba(34, 211, 238, 0.16);
  border-color: rgba(34, 211, 238, 0.58);
}
.ch-class-lab-chip.is-active {
  background: rgba(34, 211, 238, 0.24);
  border-color: #22d3ee;
}
.ch-class-lab-chip .ch-cl-badge {
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.01em;
}
.ch-class-lab-chip.is-brilliant { border-color: rgba(34, 211, 238, 0.48); }
.ch-class-lab-chip.is-brilliant .ch-cl-badge { color: #22d3ee; }
.ch-class-lab-chip.is-great { border-color: rgba(56, 189, 248, 0.48); }
.ch-class-lab-chip.is-great .ch-cl-badge { color: #38bdf8; }
.ch-class-lab-chip.is-tricky { border-color: rgba(192, 132, 252, 0.48); }
.ch-class-lab-chip.is-tricky .ch-cl-badge { color: #c084fc; }
.ch-class-lab-chip strong {
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.01em;
}
.ch-class-lab-chip .ch-cl-sub {
  color: var(--ch-text-secondary);
  font-size: 9px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
`;

const BOARD_SHADOW_CSS = `
:host {
  all: initial;
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  z-index: 1004;
  overflow: visible;
  display: block;
}
.ch-board-overlay-inner {
  position: relative;
  width: 100%;
  height: 100%;
  pointer-events: none;
  overflow: visible;
}
.ch-arrows-layer {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  overflow: visible;
  z-index: 1000;
}
.ch-highlight {
  position: absolute;
  width: 12.5%;
  height: 12.5%;
  pointer-events: none;
  z-index: 990;
  opacity: 0.6;
}
.ch-arrow-svg {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  z-index: 1000;
  filter: none;
}
.ch-arrow-line {
  stroke-width: 1.5;
  stroke-dasharray: 6 4;
  stroke-linecap: round;
}
@keyframes dash {
  to { stroke-dashoffset: -10; }
}
.ch-arrow-svg-d5  { z-index: 1000; }
.ch-arrow-svg-d10 { z-index: 1001; }
.ch-arrow-svg-d15 { z-index: 1002; }
.ch-arrow-svg-database { z-index: 999; }
.ch-arrow-svg-softMistake { z-index: 998; }
.ch-arrow-svg-sacFinder { z-index: 998; }
.ch-arrow-svg-moveLab { z-index: 999; }
.ch-arrow-svg-moveLabReply { z-index: 998; }
.ch-arrow-svg-classLab { z-index: 999; }
.ch-arrow-svg-classLabReply { z-index: 998; }

.ch-board-overlay-inner.tab-hidden .ch-arrow-line { animation-play-state: paused !important; }
@media (prefers-reduced-motion: reduce) {
  .ch-arrow-line { animation: none !important; }
}

.ch-super-board-overlay { position:absolute; inset:0; width:100%; height:100%; z-index:1004; pointer-events:none; overflow:visible; }
.ch-sm-board-cell { position:absolute; width:12.5%; height:12.5%; pointer-events:none; box-sizing:border-box; }
.ch-sm-square-mark { position:absolute; top:3px; right:3px; width:19px; height:19px; display:flex; align-items:center; justify-content:center; border-radius:50%; color:#fff; font:800 12px/1 system-ui,sans-serif; background:#d94848; border:1px solid rgba(255,255,255,.8); box-shadow:0 1px 4px rgba(0,0,0,.4); }
.ch-sm-board-cell.is-attacked .ch-sm-square-mark { background:#d88b24; }
.ch-sm-board-cell.is-center { border:2px solid rgba(80,180,255,.8); background:rgba(80,180,255,.08); }
.ch-sm-board-cell.is-blunder-from { border:2px dashed rgba(248,75,75,.9); background:rgba(248,75,75,.10); }
.ch-sm-board-cell.is-blunder-to { border:2px solid rgba(255,55,55,.95); background:rgba(255,55,55,.18); }
.ch-sm-board-cell.is-blunder-to .ch-sm-square-mark { background:#e11d48; }

.ch-sm-opponent-arrow { position:absolute; inset:0; width:100%; height:100%; overflow:visible; pointer-events:none; z-index:2; }
.ch-sm-opponent-arrow line { stroke:#c084fc; stroke-width:1.35; stroke-linecap:round; opacity:.96; }

.ch-sm-ponder-arrow { position:absolute; inset:0; width:100%; height:100%; overflow:visible; pointer-events:none; z-index:2; }
.ch-sm-ponder-arrow line { stroke:#f59e0b; stroke-width:1.25; stroke-dasharray:2.4 2; stroke-linecap:round; opacity:.92; }

.ch-sm-pv-svg { position:absolute; inset:0; width:100%; height:100%; overflow:visible; pointer-events:none; z-index:1; }
.ch-sm-pv-svg line { stroke-width:0.95; stroke-dasharray:1.6 1.8; stroke-linecap:round; opacity:.82; }
.ch-sm-pv-cell { z-index:2; }
.ch-sm-pv-step {
  position:absolute;
  left:2px;
  bottom:2px;
  min-width:14px;
  height:14px;
  padding:0 3px;
  display:inline-flex;
  align-items:center;
  justify-content:center;
  border-radius:4px;
  font:800 9px/1 system-ui,sans-serif;
  color:#f8fafc;
  background:rgba(15,23,42,.86);
  border:1px solid rgba(56,189,248,.75);
  box-shadow:0 1px 3px rgba(0,0,0,.45);
}
.ch-sm-pv-cell.is-opp-ply .ch-sm-pv-step { border-color:rgba(245,158,11,.8); color:#fef3c7; }

.ch-sm-board-hud { position:absolute; left:5px; top:5px; max-width:calc(100% - 18px); display:flex; flex-wrap:wrap; align-items:flex-start; gap:4px; pointer-events:none; z-index:3; }
.ch-sm-board-hud.is-bottom-left { top:auto; bottom:5px; align-items:flex-end; }
.ch-sm-board-hud.is-compact { gap:3px; }
.ch-sm-board-hud.is-compact .ch-sm-hud-item { padding:2px 5px; font-size:8px; border-radius:4px; }
.ch-sm-board-hud.is-compact .ch-sm-hud-sparkline { padding:1px 4px; }

.ch-sm-hud-item { max-width:100%; padding:3px 6px; border-radius:5px; background:rgba(12,16,23,.84); border:1px solid rgba(255,255,255,.16); color:#f3f4f6; font:700 9px/1.2 system-ui,sans-serif; text-shadow:0 1px 1px rgba(0,0,0,.4); overflow-wrap:anywhere; }
.ch-sm-hud-item.is-positive { color:#c9f7d5; border-color:rgba(74,222,128,.55); }
.ch-sm-hud-item.is-negative,.ch-sm-hud-item.is-warning,.ch-sm-hud-item.is-mate { color:#ffd2d2; border-color:rgba(248,113,113,.62); }
.ch-sm-hud-item.is-muted { color:#d1d5db; }
.ch-sm-hud-item.is-eval { color:#fff; background:rgba(20,30,48,.9); }
.ch-sm-hud-item.is-eval-drop { color:#fde68a; border-color:rgba(245,158,11,.65); background:rgba(70,45,10,.88); }
.ch-sm-hud-item.is-opponent-best { color:#f3e8ff; border-color:rgba(192,132,252,.7); background:rgba(55,28,78,.9); }
.ch-sm-hud-item.is-ponder { color:#fef3c7; border-color:rgba(245,158,11,.65); background:rgba(68,42,10,.88); }
.ch-sm-hud-item.is-pv { color:#e0f2fe; border-color:rgba(56,189,248,.58); background:rgba(12,44,68,.88); font-variant-numeric:tabular-nums; }
.ch-sm-hud-item.is-consensus-locked { color:#dcfce7; border-color:rgba(74,222,128,.62); background:rgba(16,52,32,.88); }
.ch-sm-hud-item.is-telemetry { color:#cbd5e1; border-color:rgba(148,163,184,.42); background:rgba(15,23,42,.88); font-variant-numeric:tabular-nums; }
.ch-sm-hud-item.is-lookup { color:#d5e7ff; border-color:rgba(96,165,250,.5); }
.ch-sm-hud-item.is-review { max-width:240px; white-space:normal; }
.ch-sm-hud-sparkline { padding:2px 5px; display:inline-flex; align-items:center; background:rgba(15,23,42,.88); border-color:rgba(148,163,184,.4); }
.ch-sm-hud-sparkline svg { display:block; }

.ch-sm-eval-track { position:absolute; right:3px; top:3px; bottom:3px; width:5px; overflow:hidden; border-radius:5px; background:#202633; border:1px solid rgba(255,255,255,.4); }
.ch-sm-eval-fill { position:absolute; left:0; right:0; bottom:0; background:#f4f4f4; border-radius:4px; }
`;

let uiHost = null;
let uiShadow = null;
let rootEl, bubbleEl, panelEl, modalOverlay;
let uiAbortController = null;
let drag = { active: false, currentX: 0, currentY: 0, initialX: 0, initialY: 0, xOffset: window.innerWidth - 80, yOffset: 80, velocityX: 0, velocityY: 0, lastTime: 0 };

let boardOverlayHost = null;
let boardOverlayShadow = null;
let boardOverlayBoard = null;
let boardOverlayInner = null;
let boardArrowsLayer = null;
let boardSuperLayer = null;

function uiEl(id) {
    return uiShadow ? uiShadow.getElementById(id) : null;
}

function uiQueryAll(selector) {
    return uiShadow ? Array.from(uiShadow.querySelectorAll(selector)) : [];
}

function ensureBoardOverlay(board) {
    if (!board) return null;
    if (boardOverlayBoard !== board || !boardOverlayHost?.isConnected) {
        if (boardOverlayHost?.isConnected) boardOverlayHost.remove();
        if (getComputedStyle(board).position === 'static') board.style.position = 'relative';

        boardOverlayHost = document.createElement('div');
        boardOverlayHost.setAttribute('aria-hidden', 'true');
        boardOverlayHost.style.cssText = 'all: initial; position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; z-index: 1004; overflow: visible;';

        boardOverlayShadow = boardOverlayHost.attachShadow({ mode: 'closed' });
        const styleEl = document.createElement('style');
        styleEl.textContent = BOARD_SHADOW_CSS;

        boardOverlayInner = document.createElement('div');
        boardOverlayInner.className = `ch-board-overlay-inner${document.hidden ? ' tab-hidden' : ''}`;

        boardArrowsLayer = document.createElement('div');
        boardArrowsLayer.className = 'ch-arrows-layer';

        boardSuperLayer = document.createElement('div');
        boardSuperLayer.className = 'ch-super-board-overlay';

        boardOverlayInner.appendChild(boardArrowsLayer);
        boardOverlayInner.appendChild(boardSuperLayer);
        boardOverlayShadow.appendChild(styleEl);
        boardOverlayShadow.appendChild(boardOverlayInner);

        board.appendChild(boardOverlayHost);
        boardOverlayBoard = board;
    }
    return {
        host: boardOverlayHost,
        shadow: boardOverlayShadow,
        inner: boardOverlayInner,
        arrowsLayer: boardArrowsLayer,
        superLayer: boardSuperLayer,
    };
}

function applyAccessBlockedUI(blocked, installId = '', reason = '') {
    if (window.chessHelper) window.chessHelper.accessBlocked = Boolean(blocked);
    const banner = uiEl('ch-blocked-banner');
    const controlsBody = uiEl('ch-controls-body');
    const headerControls = uiEl('ch-header-controls');
    const dock = uiEl('ch-soft-mistakes-dock');
    const sacDock = uiEl('ch-sac-finder-dock');
    const moveLabDock = uiEl('ch-move-lab-dock');
    const classLabDock = uiEl('ch-class-lab-dock');
    const idCode = uiEl('ch-blocked-install-id');
    const reasonText = uiEl('ch-blocked-reason');
    if (idCode) {
        idCode.textContent = installId || localStorage.getItem('ch_install_id') || 'pending';
    }
    if (reasonText) {
        reasonText.textContent = reason || 'An administrator has disabled access for this extension installation.';
    }
    if (banner) {
        banner.classList.toggle('visible', Boolean(blocked));
    }
    if (controlsBody) {
        controlsBody.style.display = blocked ? 'none' : '';
    }
    if (headerControls) {
        headerControls.style.display = blocked ? 'none' : 'flex';
    }
    if (dock && blocked) {
        dock.style.display = 'none';
    }
    if (sacDock && blocked) {
        sacDock.style.display = 'none';
    }
    if (moveLabDock && blocked) {
        moveLabDock.style.display = 'none';
    }
    if (classLabDock && blocked) {
        classLabDock.style.display = 'none';
    }
    if (blocked) {
        clearAllArrowsDomOnly();
        if (boardSuperLayer) boardSuperLayer.replaceChildren();
    }
}

window.chessHelperUi = {
    getEl: uiEl,
    queryAll: uiQueryAll,
    isUiHost: (el) => Boolean(el && uiHost && (el === uiHost || uiHost.contains(el))),
    isBoardOverlayHost: (el) => Boolean(el && boardOverlayHost && (el === boardOverlayHost || boardOverlayHost.contains(el))),
    openGetMoves: () => {
        uiEl('ch-expandable-section')?.classList.add('open');
        openPanel();
        updatePanelPosition();
    },
    setAccessBlocked: applyAccessBlockedUI,
    getSuperModeLayer: (board) => ensureBoardOverlay(board)?.superLayer || null,
    clearSuperModeLayer: () => { if (boardSuperLayer) boardSuperLayer.replaceChildren(); },
    setTabHidden: (hidden) => { if (boardOverlayInner) boardOverlayInner.classList.toggle('tab-hidden', Boolean(hidden)); },
};

// --- INITIALIZATION ---
function initUI() {
    if (uiAbortController) uiAbortController.abort();
    uiAbortController = new AbortController();
    if (uiHost?.isConnected) uiHost.remove();

    uiHost = document.createElement('div');
    uiHost.style.cssText = 'all: initial; position: fixed; top: 0; left: 0; width: 0; height: 0; overflow: visible; z-index: 2147483640; pointer-events: none;';
    uiShadow = uiHost.attachShadow({ mode: 'closed' });

    const shadowStyle = document.createElement('style');
    shadowStyle.textContent = UI_SHADOW_CSS;
    uiShadow.appendChild(shadowStyle);

    rootEl = document.createElement('div');
    rootEl.id = 'chess-helper-root';

    bubbleEl = document.createElement('div');
    bubbleEl.id = 'chess-helper-bubble';
    bubbleEl.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 22H5v-2h14v2M17.16 8.26A4.96 4.96 0 0 0 19 4.5C19 3.67 18.33 3 17.5 3h-1.8c-.43 0-.84.18-1.13.49L13.5 4.63A6.96 6.96 0 0 0 9.8 3.5c-2.6 0-4.92 1.44-6.11 3.75-.49.94-.69 2-.69 3.07 0 1.49.49 2.94 1.38 4.12l.82 1.06c.29.37.45.83.45 1.3V18h11v-2.18c0-1.18.35-2.34 1-3.32l.67-.99c.65-.97 1-2.1 1-3.25h-2.16Z"/></svg>`;
    updateBubbleTransform();

    panelEl = document.createElement('div');
    panelEl.id = 'chess-helper-panel';

    const savedEngineSource = localStorage.getItem('ch_use_engine');
    const useEngine = savedEngineSource === null ? true : savedEngineSource === 'true';
    window.chessHelper.useEngine = useEngine;
    if (savedEngineSource === null) localStorage.setItem('ch_use_engine', 'true');
    const savedProvider = normalizeEngineProvider(localStorage.getItem('ch_engine_provider'));
    window.chessHelper.engineProvider = savedProvider;
    if (localStorage.getItem('ch_engine_provider') === null) localStorage.setItem('ch_engine_provider', 'api');

    panelEl.innerHTML = `
        <div class="ch-header" style="display: flex; justify-content: space-between; align-items: center; width: 100%;">
            <div class="ch-title">Chess Assist <span style="font-size: 11px; font-weight: normal; color: var(--ch-text-secondary);">by Mujahi 💝</span></div>
            <div id="ch-header-controls" style="display: flex; align-items: center; gap: 8px;">
                <button id="ch-btn-force-refresh" style="background:none; border:none; color:var(--ch-text-secondary); cursor:pointer; padding: 2px; display:flex;" title="Force Engine Refresh">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 21v-5h5"/></svg>
                </button>
                <button id="ch-btn-engine-settings" style="background:none; border:none; color:var(--ch-text-secondary); cursor:pointer; padding:2px 4px; display:flex; font-size:15px; line-height:1;" title="Settings" aria-label="Settings">⚙</button>
                <label class="ch-switch" style="transform: scale(0.7); margin: 0; transform-origin: right;" title="Master Power Switch">
                    <input type="checkbox" id="ch-master-toggle" checked>
                    <span class="ch-slider"></span>
                </label>
            </div>
        </div>

        <div id="ch-blocked-banner" class="ch-blocked-banner">
            <strong>Access Disabled</strong>
            <span id="ch-blocked-reason">An administrator has disabled access for this extension installation.</span>
            <div class="ch-blocked-id-row">
                <code id="ch-blocked-install-id">${localStorage.getItem('ch_install_id') || 'pending'}</code>
                <button type="button" id="ch-btn-copy-install-id" class="ch-blocked-copy-btn">Copy ID</button>
            </div>
        </div>

        <div id="ch-controls-body">
            <div class="ch-row" style="margin-bottom: 12px; margin-top: 10px;">
                <span class="ch-label">Auto-play move</span>
                <label class="ch-switch">
                    <input type="checkbox" id="ch-toggle-autoplay">
                    <span class="ch-slider"></span>
                </label>
            </div>

            <div class="ch-row" style="margin-bottom: 12px; gap: 10px; align-items: center;">
                <span class="ch-label">Source</span>
                <div style="display: flex; gap: 12px; align-items: center; justify-content: flex-end;">
                    <label style="display: inline-flex; align-items: center; gap: 6px; color: var(--ch-text-primary); font-size: 12px; cursor: pointer; user-select: none;">
                        <input type="checkbox" id="ch-toggle-engine" style="margin: 0;">
                        <span>Engine</span>
                    </label>
                    <label style="display: inline-flex; align-items: center; gap: 6px; color: var(--ch-text-primary); font-size: 12px; cursor: pointer; user-select: none;">
                        <input type="checkbox" id="ch-supermode-toggle" style="margin: 0;">
                        <span style="font-weight:700; color:#a5c7ff;">SuperMode</span>
                    </label>
                </div>
            </div>

            <div id="ch-supermode-controls" class="ch-supermode-controls" style="display:none;">
                <div class="ch-supermode-toolbar">
                    <span><strong>Live board overlays</strong><small>Insights appear on the chessboard</small></span>
                    <button type="button" id="ch-supermode-settings" class="ch-supermode-settings-btn" title="Configure SuperMode overlays" aria-label="Configure SuperMode overlays">⚙</button>
                </div>
            </div>

            <div style="background:rgba(0,0,0,0.22); border-radius:12px; padding:10px 12px; border:1px solid rgba(255,255,255,0.06); margin-bottom:14px;">
                <div style="font-size:10px; color:var(--ch-text-secondary); margin-bottom:8px; font-weight:600; letter-spacing:0.06em; text-transform:uppercase;">Arrows</div>

                <div class="ch-row" style="margin-bottom:7px;">
                    <div style="display:flex; align-items:center; gap:7px; flex:1;">
                        <span style="width:9px; height:9px; border-radius:50%; flex-shrink:0; background:#4ade80; box-shadow:0 0 5px #4ade8088;"></span>
                        <span style="font-size:11px; color:var(--ch-text-secondary); width:26px;">D</span>
                        <input type="number" id="ch-depth-d15" min="1" max="${_initialDepthInputMax}" value="${_savedD15}" class="ch-input" style="width:52px; padding:4px 6px; font-size:12px; text-align:center;">
                    </div>
                    <label class="ch-switch" style="transform:scale(0.72); transform-origin:right; margin:0; flex-shrink:0;">
                        <input type="checkbox" id="ch-show-d15" ${_savedShowD15 ? 'checked' : ''}>
                        <span class="ch-slider"></span>
                    </label>
                </div>

                <div class="ch-row" style="margin-bottom:7px;">
                    <div style="display:flex; align-items:center; gap:7px; flex:1;">
                        <span style="width:9px; height:9px; border-radius:50%; flex-shrink:0; background:#2dd4bf; box-shadow:0 0 5px #2dd4bf88;"></span>
                        <span style="font-size:11px; color:var(--ch-text-secondary); width:26px;">D</span>
                        <input type="number" id="ch-depth-d10" min="1" max="${_initialDepthInputMax}" value="${_savedD10}" class="ch-input" style="width:52px; padding:4px 6px; font-size:12px; text-align:center;">
                    </div>
                    <label class="ch-switch" style="transform:scale(0.72); transform-origin:right; margin:0; flex-shrink:0;">
                        <input type="checkbox" id="ch-show-d10" ${_savedShowD10 ? 'checked' : ''}>
                        <span class="ch-slider"></span>
                    </label>
                </div>

                <div class="ch-row" style="margin-bottom:2px;">
                    <div style="display:flex; align-items:center; gap:7px; flex:1;">
                        <span style="width:9px; height:9px; border-radius:50%; flex-shrink:0; background:#38bdf8; box-shadow:0 0 5px #38bdf888;"></span>
                        <span style="font-size:11px; color:var(--ch-text-secondary); width:26px;">D</span>
                        <input type="number" id="ch-depth-d5" min="1" max="${_initialDepthInputMax}" value="${_savedD5}" class="ch-input" style="width:52px; padding:4px 6px; font-size:12px; text-align:center;">
                    </div>
                    <label class="ch-switch" style="transform:scale(0.72); transform-origin:right; margin:0; flex-shrink:0;">
                        <input type="checkbox" id="ch-show-d5" ${_savedShowD5 ? 'checked' : ''}>
                        <span class="ch-slider"></span>
                    </label>
                </div>
            </div>

            <section id="ch-soft-mistakes-card" class="ch-soft-mistakes-card" style="display:none;" title="On-demand slight inaccuracy finder">
                <div class="ch-soft-mistakes-head">
                    <strong>Soft mistakes <span id="ch-soft-mistakes-range-label"></span></strong>
                    <button type="button" id="ch-btn-find-soft-mistakes" class="ch-soft-mistakes-find-btn" title="Scan on-demand for mild mistakes causing a small evaluation-bar drop">Find</button>
                </div>
                <div id="ch-soft-mistakes-list" class="ch-soft-mistakes-list"><span class="ch-soft-mistakes-status">Click Find when you want mild mistakes</span></div>
            </section>

            <section id="ch-sac-finder-card" class="ch-sac-finder-card" style="display:none;" title="On-demand sacrifice finder">
                <div class="ch-sac-finder-head">
                    <strong>SAC FINDER <span id="ch-sac-finder-source-label"></span></strong>
                    <button type="button" id="ch-btn-find-sacs" class="ch-sac-finder-find-btn" title="Find sacrifice moves that hang a piece while keeping a better evaluation">Find</button>
                </div>
                <div id="ch-sac-finder-list" class="ch-soft-mistakes-list"><span class="ch-soft-mistakes-status">Click Find to scan sacrifice moves</span></div>
            </section>

            <section id="ch-move-lab-card" class="ch-move-lab-card" style="display:none;" title="Analyze a specific move at the green arrow depth">
                <div class="ch-move-lab-head">
                    <strong>MOVELAB <span id="ch-move-lab-depth-label">D${_savedD15}</span></strong>
                    <button type="button" id="ch-btn-clear-move-lab" class="ch-sm-dock-close" style="display:none;" title="Clear MoveLab analysis" aria-label="Clear MoveLab analysis">✕</button>
                </div>
                <form id="ch-move-lab-form" class="ch-move-lab-form" autocomplete="off">
                    <input type="text" id="ch-move-lab-input" class="ch-move-lab-input" placeholder="Nf3 or g1f3" maxlength="10" spellcheck="false" autocomplete="off">
                    <button type="submit" id="ch-btn-move-lab-run" class="ch-move-lab-go-btn" title="Analyze entered move at green arrow depth">Go</button>
                </form>
                <div id="ch-move-lab-result" class="ch-move-lab-result"><span class="ch-soft-mistakes-status">Enter a move (e.g. Nf3, exd5, O-O, g1f3)</span></div>
            </section>

            <section id="ch-class-lab-card" class="ch-class-lab-card" style="display:none;" title="BETA Chess.com-style classifier for Brilliant (!!), Great (!), and Tricky moves">
                <div class="ch-class-lab-head">
                    <strong>CLASSLAB <span class="ch-class-lab-beta-tag">BETA</span> <span id="ch-class-lab-depth-label">D${_savedClassLabDepthPreset === 'green' ? _savedD15 : _savedClassLabDepthPreset}</span></strong>
                    <button type="button" id="ch-btn-class-lab-scan" class="ch-class-lab-scan-btn" title="Scan on-demand for Brilliant (!!), Great (!), and Tricky moves">Scan</button>
                </div>
                <div id="ch-class-lab-list" class="ch-soft-mistakes-list"><span class="ch-soft-mistakes-status">Click Scan to find !! / ! / 🎭 moves (BETA)</span></div>
            </section>

            <div class="ch-row" style="margin-bottom: 12px;" id="ch-premium-block">
                <span class="ch-label" style="color: #FFD700; display:flex; align-items:center;">
                    Human Style 👑 <button class="ch-info-btn" id="ch-human-info">i</button>
                </span>
                <label class="ch-switch">
                    <input type="checkbox" id="ch-human-toggle">
                    <span class="ch-slider" style="background-color: rgba(255,255,255,0.05); cursor: pointer;"></span>
                </label>
            </div>

            <div class="ch-row" style="margin-bottom: 12px;">
                <span class="ch-label" id="ch-move-counter-text" style="font-size: 12px; color: var(--ch-text-secondary);">Moves: 0/200</span>
                <button class="ch-btn ch-btn-primary" id="ch-btn-get-moves" style="padding: 6px 10px; font-size: 11px; flex: 0 1 auto;">Get Moves</button>
            </div>

            <div id="ch-expandable-section" class="ch-expandable" style="position: relative; padding-top: 24px;">
                <button id="ch-btn-shrink" style="position: absolute; top: 6px; right: 6px; background:none; border:none; color:var(--ch-text-secondary); cursor:pointer; font-size: 14px; padding: 4px; line-height: 1;">✕</button>

                <div id="ch-active-key-display" style="font-size: 11px; color: var(--ch-accent-color); display: none; align-items: center; justify-content: space-between; margin-bottom: 4px;">
                    <div style="display: flex; align-items: center;">
                        <span style="color:var(--ch-text-primary);">Key:</span>&nbsp;<span id="ch-active-key-name" style="font-weight:bold;"></span>&nbsp;(<span id="ch-active-key-moves"></span>)
                        <button class="ch-info-btn" id="ch-active-key-info" style="margin-left: 6px; padding:0; height:16px; width:16px; font-size:10px;">i</button>
                    </div>
                    <button id="ch-active-key-remove" style="background:none; border:none; color: #ff4444; cursor:pointer; font-size: 14px; font-weight: bold; padding: 0 4px;" title="Remove Key">✕</button>
                </div>

                <button class="ch-btn ch-btn-secondary" id="ch-btn-get-key" style="padding: 8px;">1. Get Ad Key (60 Moves)</button>

                <div style="display: flex; gap: 6px;">
                    <input type="text" id="ch-key-input" class="ch-input" placeholder="Enter key">
                    <button class="ch-btn ch-btn-primary" id="ch-btn-submit-key" style="padding: 0 12px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; font-size: 11px;">
                        Activate
                    </button>
                </div>
                <button class="ch-btn ch-btn-primary" id="ch-btn-buy-premium" style="padding: 8px; background: #FFD700; color: #000; font-weight: 800;">BUY PREMIUM</button>
            </div>
        </div>

        <hr style="border: none; border-top: 1px solid rgba(255,255,255,0.08); margin: 8px 0 16px 0;">

        <div style="text-align: center; font-size: 13px;">
            <p style="margin: 0 0 10px 0; color: var(--ch-text-secondary); font-weight: 500;">Want more pro tools?</p>
            <a href="https://mujahi-chess.vercel.app" target="_blank" style="display: block; background: var(--ch-accent-color); color: #121212; padding: 10px; border-radius: 8px; text-decoration: none; font-weight: 700; margin-bottom: 10px; transition: opacity 0.2s;">🚀 Visit mujahi-chess.vercel.app</a>
            <a href="https://instagram.com/im_mujahi" target="_blank" style="color: var(--ch-accent-hover); text-decoration: none; font-weight: 500; font-size: 12px;">Follow @im_mujahi on Instagram</a>
        </div>
    `;

    modalOverlay = document.createElement('div');
    modalOverlay.className = 'ch-modal-overlay';
    modalOverlay.id = 'ch-modal-overlay';
    modalOverlay.innerHTML = `
        <div class="ch-modal-box">
            <button class="ch-modal-close" id="ch-modal-close">✕</button>
            <h3 id="ch-modal-title" style="margin-top:0; color: white; font-size: 16px;">Title</h3>
            <p id="ch-modal-text" style="color: var(--ch-text-secondary); font-size: 13px; line-height: 1.5;"></p>
            <button class="ch-btn ch-btn-primary" id="ch-modal-action-btn" style="width: 100%; margin-top: 16px; display: none;">Action</button>
        </div>
    `;

    const superSettingsOverlay = document.createElement('div');
    superSettingsOverlay.className = 'ch-super-settings-overlay';
    superSettingsOverlay.id = 'ch-super-settings-overlay';
    const groupedFeatures = [...new Set(SUPER_MODE_FEATURES.map(feature => feature.group))];
    superSettingsOverlay.innerHTML = `
        <div class="ch-super-settings-sheet" role="dialog" aria-modal="true" aria-labelledby="ch-super-settings-title">
            <div class="ch-super-settings-head">
                <div><strong id="ch-super-settings-title">SuperMode overlays</strong><small>Choose what appears on the board (pointer-events pass through)</small></div>
                <button type="button" id="ch-super-settings-close" aria-label="Close settings">✕</button>
            </div>
            ${groupedFeatures.map(group => `
                <section class="ch-super-settings-group">
                    <div class="ch-super-settings-group-title">${group}</div>
                    <div class="ch-super-settings-grid">
                        ${SUPER_MODE_FEATURES.filter(feature => feature.group === group).map(feature => `
                            <label class="ch-super-feature-chip">
                                <input type="checkbox" data-super-feature="${feature.key}" ${window.chessHelper.superModeFeatures[feature.key] ? 'checked' : ''}>
                                <span>${feature.label}</span>
                            </label>
                        `).join('')}
                    </div>
                </section>
            `).join('')}
            <section class="ch-super-settings-group ch-super-options-group">
                <div class="ch-super-settings-group-title">Display options</div>
                <label class="ch-autoplay-source-field" for="ch-super-pv-plies">
                    <span>PV line length</span>
                    <select id="ch-super-pv-plies" class="ch-autoplay-source-select">
                        ${[2,3,4,5].map(n => `<option value="${n}" ${_savedSuperPvPlies === n ? 'selected' : ''}>${n} plies</option>`).join('')}
                    </select>
                </label>
                <label class="ch-autoplay-source-field" for="ch-super-hud-corner">
                    <span>HUD corner</span>
                    <select id="ch-super-hud-corner" class="ch-autoplay-source-select">
                        <option value="top-left" ${_savedSuperHudCorner === 'top-left' ? 'selected' : ''}>Top-left</option>
                        <option value="bottom-left" ${_savedSuperHudCorner === 'bottom-left' ? 'selected' : ''}>Bottom-left</option>
                    </select>
                </label>
                <label class="ch-autoplay-randomizer-toggle" for="ch-super-hud-compact">
                    <input type="checkbox" id="ch-super-hud-compact" ${_savedSuperHudCompact ? 'checked' : ''}>
                    <span><strong>Compact HUD pills</strong><small>Smaller text and padding to keep board squares clear</small></span>
                </label>
            </section>
            <section class="ch-super-settings-group ch-super-options-group ch-soft-mistakes-settings-group">
                <div class="ch-super-settings-group-title">Soft mistake finder (on-demand)</div>
                <div class="ch-soft-mistakes-settings-options" id="ch-soft-mistakes-settings-options" data-disabled="${window.chessHelper.superModeFeatures.softMistakes ? 'false' : 'true'}">
                    <div class="ch-autoplay-delay-fields" style="margin-top:0; margin-bottom:6px;">
                        <label class="ch-autoplay-delay-field" for="ch-soft-mistakes-min-drop">
                            <span>Min eval drop</span>
                            <span class="ch-autoplay-delay-input-wrap"><input type="number" id="ch-soft-mistakes-min-drop" min="0.00" max="3.00" step="0.05" value="${(_savedSoftMistakesMinCp / 100).toFixed(2)}"><small>pwns</small></span>
                        </label>
                        <label class="ch-autoplay-delay-field" for="ch-soft-mistakes-max-drop">
                            <span>Max eval drop</span>
                            <span class="ch-autoplay-delay-input-wrap"><input type="number" id="ch-soft-mistakes-max-drop" min="0.20" max="4.00" step="0.05" value="${(_savedSoftMistakesMaxCp / 100).toFixed(2)}"><small>pwns</small></span>
                        </label>
                    </div>
                    <label class="ch-autoplay-source-field" for="ch-soft-mistakes-count">
                        <span>Max moves listed</span>
                        <select id="ch-soft-mistakes-count" class="ch-autoplay-source-select">
                            ${[1,2,3,4].map(n => `<option value="${n}" ${_savedSoftMistakesCount === n ? 'selected' : ''}>${n}</option>`).join('')}
                        </select>
                    </label>
                </div>
                <p class="ch-autoplay-delay-note" id="ch-soft-mistakes-settings-note">Enable "Soft mistake finder" above, then click Find on the main panel whenever you want mild mistakes.</p>
            </section>
            <section class="ch-super-settings-group ch-super-options-group ch-soft-mistakes-settings-group">
                <div class="ch-super-settings-group-title">SAC FINDER (on-demand)</div>
                <div class="ch-soft-mistakes-settings-options" id="ch-sac-finder-settings-options" data-disabled="${window.chessHelper.superModeFeatures.sacFinder ? 'false' : 'true'}">
                    <label class="ch-autoplay-source-field" for="ch-sac-finder-mode">
                        <span>Evaluation rule</span>
                        <select id="ch-sac-finder-mode" class="ch-autoplay-source-select">
                            <option value="strict" ${_savedSacFinderMode === 'strict' ? 'selected' : ''}>Strict (eval &gt; 0, drop &le; 0.15)</option>
                            <option value="balanced" ${_savedSacFinderMode === 'balanced' ? 'selected' : ''}>Balanced (eval &gt; 0, drop &le; 0.35)</option>
                            <option value="pure" ${_savedSacFinderMode === 'pure' ? 'selected' : ''}>Pure &gt; 0 (any trade-off &gt; +0.00)</option>
                        </select>
                    </label>
                    <label class="ch-autoplay-randomizer-toggle" for="ch-sac-finder-trap-check" style="margin-top:6px;">
                        <input type="checkbox" id="ch-sac-finder-trap-check" ${_savedSacFinderTrapCheck ? 'checked' : ''}>
                        <span><strong>1-step trap check</strong><small>Checks if opponent taking the hung piece is a mistake &amp; sorts traps first</small></span>
                    </label>
                </div>
                <p class="ch-autoplay-delay-note" id="ch-sac-finder-settings-note">Finds pawn-to-queen direct or indirect hangs keeping eval &gt; 0 (Depth 12 scan).</p>
            </section>
            <section class="ch-super-settings-group ch-super-options-group ch-soft-mistakes-settings-group">
                <div class="ch-super-settings-group-title">MoveLab (on-demand)</div>
                <p class="ch-autoplay-delay-note" id="ch-move-lab-settings-note" style="margin-top:0;">Enter any move (SAN like Nf3, O-O, exd5 or UCI like g1f3) to see its eval (+0.01 / -0.53) and opponent reply arrow. Uses green arrow depth (currently D${_savedD15}).</p>
            </section>
            <section class="ch-super-settings-group ch-super-options-group ch-soft-mistakes-settings-group">
                <div class="ch-super-settings-group-title">ClassLab (Beta · on-demand)</div>
                <div class="ch-soft-mistakes-settings-options" id="ch-class-lab-settings-options" data-disabled="${window.chessHelper.superModeFeatures.classLab ? 'false' : 'true'}">
                    <label class="ch-autoplay-source-field" for="ch-class-lab-depth-preset">
                        <span>Scan depth</span>
                        <select id="ch-class-lab-depth-preset" class="ch-autoplay-source-select">
                            <option value="green" ${_savedClassLabDepthPreset === 'green' ? 'selected' : ''}>Follow Green (D${_savedD15})</option>
                            <option value="12" ${_savedClassLabDepthPreset === '12' ? 'selected' : ''}>Depth 12 (Fast)</option>
                            <option value="15" ${_savedClassLabDepthPreset === '15' ? 'selected' : ''}>Depth 15 (Balanced)</option>
                            <option value="18" ${_savedClassLabDepthPreset === '18' ? 'selected' : ''}>Depth 18 (Deep)</option>
                            <option value="20" ${_savedClassLabDepthPreset === '20' ? 'selected' : ''}>Depth 20</option>
                            <option value="22" ${_savedClassLabDepthPreset === '22' ? 'selected' : ''} ${_savedMaxPotentialEnabled ? '' : 'disabled'}>Depth 22 (Max Potential)</option>
                            <option value="24" ${_savedClassLabDepthPreset === '24' ? 'selected' : ''} ${_savedMaxPotentialEnabled ? '' : 'disabled'}>Depth 24 (Max Potential)</option>
                            <option value="26" ${_savedClassLabDepthPreset === '26' ? 'selected' : ''} ${_savedMaxPotentialEnabled ? '' : 'disabled'}>Depth 26 (Max Potential)</option>
                            <option value="28" ${_savedClassLabDepthPreset === '28' ? 'selected' : ''} ${_savedMaxPotentialEnabled ? '' : 'disabled'}>Depth 28 (Max Potential)</option>
                        </select>
                    </label>
                </div>
                <p class="ch-autoplay-delay-note" id="ch-class-lab-settings-note">Experimental Chess.com-style classifier for Brilliant (!!), Great (!), and Tricky (🎭) moves. Uses ${_savedClassLabDepthPreset === 'green' ? `green arrow depth (currently D${_savedD15})` : `preset depth D${_savedClassLabDepthPreset}`}.</p>
            </section>
            <div class="ch-super-settings-actions">
                <button type="button" class="ch-btn ch-btn-secondary" id="ch-supermode-review">Review this session</button>
                <button type="button" class="ch-btn ch-btn-secondary" id="ch-supermode-clear" title="Turn off all SuperMode overlays">Clear all</button>
            </div>
        </div>`;

    const engineSettingsOverlay = document.createElement('div');
    engineSettingsOverlay.className = 'ch-super-settings-overlay';
    engineSettingsOverlay.id = 'ch-engine-settings-overlay';
    engineSettingsOverlay.innerHTML = `
        <div class="ch-super-settings-sheet" role="dialog" aria-modal="true" aria-labelledby="ch-engine-settings-title">
            <div class="ch-super-settings-head">
                <div><strong id="ch-engine-settings-title">Settings</strong><small>Engine and auto-play preferences</small></div>
                <button type="button" id="ch-engine-settings-close" aria-label="Close engine settings">✕</button>
            </div>
            <section class="ch-super-settings-group">
                <div class="ch-super-settings-group-title">Analysis engine</div>
                <label class="ch-engine-provider-option">
                    <input type="radio" name="ch-engine-provider" value="api" ${savedProvider === 'api' ? 'checked' : ''}>
                    <span><strong>Hosted API</strong><small>StockfishOnline · Requires internet · Keeps current behaviour</small></span>
                </label>
                <label class="ch-engine-provider-option">
                    <input type="radio" name="ch-engine-provider" value="mujahi" ${savedProvider === 'mujahi' ? 'checked' : ''}>
                    <span><strong>MUJAHI API</strong><small>MUJAHI Stockfish 19 · Progressive SSE streaming · Dedicated Render host</small></span>
                </label>
                <label class="ch-engine-provider-option">
                    <input type="radio" name="ch-engine-provider" value="wasm" ${savedProvider === 'wasm' ? 'checked' : ''}>
                    <span><strong>Local WASM</strong><small>Stockfish 19 Lite · Runs on this device · Engine files ~1.87 MB</small></span>
                </label>
            </section>
            <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin:8px 2px 6px;">
                <span id="ch-mujahi-status" style="font-size:10px; color:var(--ch-text-secondary);">MUJAHI status: ready to test</span>
                <button type="button" id="ch-btn-test-mujahi" class="ch-btn ch-btn-secondary" style="flex:0 0 auto; padding:5px 10px; font-size:10px; border-radius:8px;">Test MUJAHI</button>
            </div>
            <p class="ch-engine-provider-note">Switch anytime between Hosted API, MUJAHI API (progressive D5/D10/D15 SSE stream), or Local WASM (requires the two Stockfish files in <code>engine/</code>).</p>
            <section class="ch-super-settings-group ch-autoplay-timing-group">
                <div class="ch-super-settings-group-title">Full Potential / Compute Limits</div>
                <label class="ch-autoplay-randomizer-toggle" for="ch-max-potential-enabled">
                    <input type="checkbox" id="ch-max-potential-enabled" ${_savedMaxPotentialEnabled ? 'checked' : ''}>
                    <span><strong>Max Potential Mode (Unlimited)</strong><small>Removes depth-20 &amp; timeout limits on Local Stockfish (up to D245, Skill 20, no limiter)</small></span>
                </label>
                <label class="ch-autoplay-source-field" for="ch-local-hash-mb" style="margin-top:8px;">
                    <span>Local WASM Hash (Memory)</span>
                    <select id="ch-local-hash-mb" class="ch-autoplay-source-select">
                        <option value="16" ${_savedLocalHashMb === 16 ? 'selected' : ''}>16 MB (Default)</option>
                        <option value="32" ${_savedLocalHashMb === 32 ? 'selected' : ''}>32 MB (Recommended)</option>
                        <option value="64" ${_savedLocalHashMb === 64 ? 'selected' : ''}>64 MB (Deep)</option>
                        <option value="128" ${_savedLocalHashMb === 128 ? 'selected' : ''}>128 MB (Heavy)</option>
                        <option value="256" ${_savedLocalHashMb === 256 ? 'selected' : ''}>256 MB (Max Desktop)</option>
                    </select>
                </label>
                <p class="ch-autoplay-delay-note" id="ch-max-potential-note">Runs Stockfish at full strength (Skill Level 20, UCI_LimitStrength off) and reuses Hash across moves until a new game starts.</p>
            </section>
            <section class="ch-super-settings-group ch-autoplay-timing-group">
                <div class="ch-super-settings-group-title">Cloud (MUJAHI Server)</div>
                <label class="ch-autoplay-randomizer-toggle" for="ch-cloud-enabled">
                    <input type="checkbox" id="ch-cloud-enabled" ${_savedCloudEnabled ? 'checked' : ''}>
                    <span><strong>Enable Cloud routing</strong><small>Runs checked tools on MUJAHI Stockfish 19 · 3× retry then Local fallback</small></span>
                </label>
                <div class="ch-cloud-status-row">
                    <span id="ch-cloud-status" class="ch-cloud-status-text">Cloud: checking tier…</span>
                    <button type="button" id="ch-btn-test-cloud" class="ch-btn ch-btn-secondary" style="flex:0 0 auto; padding:4px 9px; font-size:10px; border-radius:8px;">Check Cloud</button>
                </div>
                <div class="ch-cloud-options" id="ch-cloud-options" data-disabled="${_savedCloudEnabled ? 'false' : 'true'}">
                    <div class="ch-super-settings-grid">
                        ${CLOUD_FEATURES.map(feature => `
                            <label class="ch-super-feature-chip">
                                <input type="checkbox" data-cloud-feature="${feature.key}" ${window.chessHelper.cloud.features[feature.key] ? 'checked' : ''}>
                                <span>${feature.label}</span>
                            </label>
                        `).join('')}
                    </div>
                </div>
                <p class="ch-autoplay-delay-note" id="ch-cloud-note">No extra key required (supports free 200-move pool up to D15 &amp; active keys). Counts 1 move per Cloud scan.</p>
            </section>
            <section class="ch-super-settings-group ch-autoplay-source-group">
                <div class="ch-super-settings-group-title">Auto-play move source</div>
                <label class="ch-autoplay-source-field" for="ch-autoplay-arrow">
                    <span>Play the move from</span>
                    <select id="ch-autoplay-arrow" class="ch-autoplay-source-select">
                        <option value="d15" ${_savedAutoplayArrow === 'd15' ? 'selected' : ''}>● Green (D15)</option>
                        <option value="d10" ${_savedAutoplayArrow === 'd10' ? 'selected' : ''}>● Teal (D10)</option>
                        <option value="d5" ${_savedAutoplayArrow === 'd5' ? 'selected' : ''}>● Blue (D5)</option>
                        <option value="random-blue-teal" ${_savedAutoplayArrow === 'random-blue-teal' ? 'selected' : ''}>Random — Blue / Teal</option>
                    </select>
                </label>
                <p class="ch-autoplay-source-note">Random mode chooses Blue (D5) or Teal (D10) independently for each turn. Enable both arrows in the main panel to use both choices.</p>
            </section>
            <section class="ch-super-settings-group ch-autoplay-timing-group">
                <div class="ch-super-settings-group-title">Auto-play timing</div>
                <label class="ch-autoplay-randomizer-toggle" for="ch-autoplay-randomizer-enabled">
                    <input type="checkbox" id="ch-autoplay-randomizer-enabled" ${_savedAutoplayRandomizerEnabled ? 'checked' : ''}>
                    <span><strong>Randomize move delay</strong><small>Choose a fresh delay before each auto-play move</small></span>
                </label>
                <div class="ch-autoplay-delay-fields" id="ch-autoplay-delay-fields" ${_savedAutoplayRandomizerEnabled ? '' : 'data-disabled="true"'}>
                    <label class="ch-autoplay-delay-field" for="ch-autoplay-delay-min">
                        <span>Minimum</span>
                        <span class="ch-autoplay-delay-input-wrap"><input type="number" id="ch-autoplay-delay-min" min="0" max="10000" step="50" value="${_savedAutoplayDelayMin}"><small>ms</small></span>
                    </label>
                    <label class="ch-autoplay-delay-field" for="ch-autoplay-delay-max">
                        <span>Maximum</span>
                        <span class="ch-autoplay-delay-input-wrap"><input type="number" id="ch-autoplay-delay-max" min="0" max="10000" step="50" value="${_savedAutoplayDelayMax}"><small>ms</small></span>
                    </label>
                </div>
                <p class="ch-autoplay-delay-note" id="ch-autoplay-delay-note" aria-live="polite">A new random delay is picked independently for every move.</p>
            </section>
            <section class="ch-super-settings-group ch-autoplay-timing-group">
                <div class="ch-super-settings-group-title">Privacy</div>
                <label class="ch-autoplay-randomizer-toggle" for="ch-streamer-proof-toggle" title="Shortcut: Alt+Shift+H toggles the floating button">
                    <input type="checkbox" id="ch-streamer-proof-toggle" ${_savedStreamerProof ? 'checked' : ''}>
                    <span>
                        <strong>StreamerProof <span id="ch-streamer-bridge-badge" style="font-weight:600; font-size:9px; margin-left:4px;"></span></strong>
                        <small>No arrows or boxes on page; mirrors live overlay to the OBS-invisible companion app</small>
                    </span>
                </label>
            </section>
        </div>`;

    const insightsDocksEl = document.createElement('div');
    insightsDocksEl.id = 'ch-insights-docks';
    insightsDocksEl.className = 'ch-insights-docks';

    const softMistakesDockEl = document.createElement('div');
    softMistakesDockEl.id = 'ch-soft-mistakes-dock';
    softMistakesDockEl.className = 'ch-soft-mistakes-dock';
    softMistakesDockEl.style.display = 'none';
    softMistakesDockEl.setAttribute('role', 'region');
    softMistakesDockEl.setAttribute('aria-label', 'Soft mistake finder');
    softMistakesDockEl.innerHTML = `
        <div class="ch-sm-dock-bar">
            <button type="button" id="ch-dock-find-soft-mistakes" class="ch-soft-mistakes-find-btn" title="Scan on-demand for mild mistakes causing a small evaluation-bar drop">Find</button>
            <span id="ch-dock-soft-mistakes-range" class="ch-sm-dock-range"></span>
            <div id="ch-dock-soft-mistakes-list" class="ch-soft-mistakes-list ch-sm-dock-list"></div>
            <button type="button" id="ch-dock-clear-soft-mistakes" class="ch-sm-dock-close" style="display:none;" title="Clear soft mistake results" aria-label="Clear soft mistake results">✕</button>
        </div>`;

    const sacFinderDockEl = document.createElement('div');
    sacFinderDockEl.id = 'ch-sac-finder-dock';
    sacFinderDockEl.className = 'ch-sac-finder-dock';
    sacFinderDockEl.style.display = 'none';
    sacFinderDockEl.setAttribute('role', 'region');
    sacFinderDockEl.setAttribute('aria-label', 'Sacrifice finder');
    sacFinderDockEl.innerHTML = `
        <div class="ch-sm-dock-bar ch-sac-dock-bar">
            <button type="button" id="ch-dock-find-sacs" class="ch-sac-finder-find-btn" title="Find moves that hang a piece while keeping a better evaluation">Find Sac</button>
            <span id="ch-dock-sac-finder-range" class="ch-sm-dock-range">SAC</span>
            <div id="ch-dock-sac-finder-list" class="ch-soft-mistakes-list ch-sm-dock-list"></div>
            <button type="button" id="ch-dock-clear-sacs" class="ch-sm-dock-close" style="display:none;" title="Clear sacrifice finder results" aria-label="Clear sacrifice finder results">✕</button>
        </div>`;

    const moveLabDockEl = document.createElement('div');
    moveLabDockEl.id = 'ch-move-lab-dock';
    moveLabDockEl.className = 'ch-move-lab-dock';
    moveLabDockEl.style.display = 'none';
    moveLabDockEl.setAttribute('role', 'region');
    moveLabDockEl.setAttribute('aria-label', 'MoveLab');
    moveLabDockEl.innerHTML = `
        <form id="ch-dock-move-lab-form" class="ch-sm-dock-bar ch-move-lab-dock-bar" autocomplete="off">
            <span id="ch-dock-move-lab-range" class="ch-sm-dock-range">MOVELAB · D${_savedD15}</span>
            <input type="text" id="ch-dock-move-lab-input" class="ch-move-lab-input ch-move-lab-dock-input" placeholder="Nf3 / g1f3" maxlength="10" spellcheck="false" autocomplete="off">
            <button type="submit" id="ch-dock-move-lab-run" class="ch-move-lab-go-btn" title="Analyze entered move at green arrow depth">Go</button>
            <div id="ch-dock-move-lab-result" class="ch-move-lab-dock-result"></div>
            <button type="button" id="ch-dock-clear-move-lab" class="ch-sm-dock-close" style="display:none;" title="Clear MoveLab result" aria-label="Clear MoveLab result">✕</button>
        </form>`;

    const classLabDockEl = document.createElement('div');
    classLabDockEl.id = 'ch-class-lab-dock';
    classLabDockEl.className = 'ch-class-lab-dock';
    classLabDockEl.style.display = 'none';
    classLabDockEl.setAttribute('role', 'region');
    classLabDockEl.setAttribute('aria-label', 'ClassLab Beta');
    classLabDockEl.innerHTML = `
        <div class="ch-sm-dock-bar ch-class-lab-dock-bar">
            <button type="button" id="ch-dock-class-lab-scan" class="ch-class-lab-scan-btn" title="Scan on-demand for Brilliant (!!), Great (!), and Tricky (🎭) moves (BETA)">Scan</button>
            <span id="ch-dock-class-lab-range" class="ch-sm-dock-range">CLASSLAB BETA · D${_savedClassLabDepthPreset === 'green' ? _savedD15 : _savedClassLabDepthPreset}</span>
            <div id="ch-dock-class-lab-list" class="ch-soft-mistakes-list ch-sm-dock-list"></div>
            <button type="button" id="ch-dock-clear-class-lab" class="ch-sm-dock-close" style="display:none;" title="Clear ClassLab Beta results" aria-label="Clear ClassLab Beta results">✕</button>
        </div>`;

    insightsDocksEl.appendChild(softMistakesDockEl);
    insightsDocksEl.appendChild(sacFinderDockEl);
    insightsDocksEl.appendChild(moveLabDockEl);
    insightsDocksEl.appendChild(classLabDockEl);

    rootEl.appendChild(bubbleEl);
    rootEl.appendChild(insightsDocksEl);
    rootEl.appendChild(panelEl);
    rootEl.appendChild(modalOverlay);
    rootEl.appendChild(superSettingsOverlay);
    rootEl.appendChild(engineSettingsOverlay);

    uiShadow.appendChild(rootEl);
    (document.body || document.documentElement).appendChild(uiHost);

    uiEl('ch-toggle-engine').checked = useEngine;
    uiEl('ch-supermode-toggle').checked = window.chessHelper.superModeEnabled;
    uiEl('ch-supermode-controls').style.display = window.chessHelper.superModeEnabled ? 'block' : 'none';

    setupDragEvents();
    setupButtonEvents();
    applyAccessBlockedUI(window.chessHelper.accessBlocked, localStorage.getItem('ch_install_id') || '');

    if (window.chessHelper.streamerProof && !window.chessHelper.accessBlocked) {
        startStreamerProofWatcher();
    }

    if (window.chessHelperEngine?.updateMoveUI) window.chessHelperEngine.updateMoveUI();
    if (window.chessHelperEngine?.refreshSoftMistakesCard) window.chessHelperEngine.refreshSoftMistakesCard();
    if (window.chessHelperEngine?.refreshSacFinderCard) window.chessHelperEngine.refreshSacFinderCard();
    if (window.chessHelperEngine?.refreshMoveLabCard) window.chessHelperEngine.refreshMoveLabCard();
    if (window.chessHelperEngine?.refreshClassLabCard) window.chessHelperEngine.refreshClassLabCard();
}

// --- DRAG LOGIC ---
function setupDragEvents() {
    const signal = uiAbortController?.signal;
    bubbleEl.addEventListener('mousedown', dragStart, { signal });
    document.addEventListener('mouseup', dragEnd, { signal });
    document.addEventListener('mousemove', dragMove, { signal, passive: true });
    bubbleEl.addEventListener('touchstart', dragStart, { passive: false, signal });
    document.addEventListener('touchend', dragEnd, { signal });
    document.addEventListener('touchmove', dragMove, { passive: false, signal });
}
function dragStart(e) {
    const path = e.composedPath ? e.composedPath() : [];
    if (path.some(n => n === panelEl || n?.id === 'ch-insights-docks' || n?.id === 'ch-soft-mistakes-dock' || n?.id === 'ch-sac-finder-dock' || n?.id === 'ch-move-lab-dock' || n?.id === 'ch-class-lab-dock')) return;
    drag.active = true;
    drag.lastTime = Date.now();
    if (e.type === 'touchstart') {
        drag.initialX = e.touches[0].clientX - drag.xOffset;
        drag.initialY = e.touches[0].clientY - drag.yOffset;
    } else {
        drag.initialX = e.clientX - drag.xOffset;
        drag.initialY = e.clientY - drag.yOffset;
    }
}
function dragEnd() { if (!drag.active) return; drag.active = false; startInertia(); }
function dragMove(e) {
    if (!drag.active) return;
    e.preventDefault();
    const cx = e.type === 'touchmove' ? e.touches[0].clientX : e.clientX;
    const cy = e.type === 'touchmove' ? e.touches[0].clientY : e.clientY;
    drag.currentX = cx - drag.initialX;
    drag.currentY = cy - drag.initialY;
    const now = Date.now();
    const dt = now - drag.lastTime;
    if (dt > 0) {
        drag.velocityX = (drag.currentX - drag.xOffset) / dt;
        drag.velocityY = (drag.currentY - drag.yOffset) / dt;
    }
    drag.lastTime = now;
    drag.xOffset = drag.currentX;
    drag.yOffset = drag.currentY;
    updateBubbleTransform();
    if (panelEl.classList.contains('visible')) closePanel();
}
function updateBubbleTransform() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const size = 52;
    if (drag.xOffset < 0) drag.xOffset = 0;
    if (drag.yOffset < 0) drag.yOffset = 0;
    if (drag.xOffset > w - size) drag.xOffset = w - size;
    if (drag.yOffset > h - size) drag.yOffset = h - size;
    bubbleEl.style.transform = `translate3d(${drag.xOffset}px, ${drag.yOffset}px, 0)`;
}
function startInertia() {
    const speed = Math.sqrt(drag.velocityX * drag.velocityX + drag.velocityY * drag.velocityY);
    if (speed < 0.15) { togglePanel(); return; }
    function step() {
        if (drag.active) return;
        drag.velocityX *= 0.92;
        drag.velocityY *= 0.92;
        drag.xOffset += drag.velocityX * 16;
        drag.yOffset += drag.velocityY * 16;
        updateBubbleTransform();
        if (Math.abs(drag.velocityX) > 0.05 || Math.abs(drag.velocityY) > 0.05) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
}

function togglePanel() { panelEl.classList.contains('visible') ? closePanel() : openPanel(); }
function openPanel() { updatePanelPosition(); panelEl.classList.add('visible'); }
function closePanel() { panelEl.classList.remove('visible'); }

function updatePanelPosition() {
    const bubbleRect = bubbleEl.getBoundingClientRect();
    const w = window.innerWidth;
    const h = window.innerHeight;
    const isExpanded = Boolean(uiEl('ch-expandable-section')?.classList.contains('open'));
    const panelW = 280;
    const panelH = isExpanded ? 560 : 460;
    const margin = 16;
    let top, left, originX, originY;
    if (bubbleRect.left > w / 2) { left = bubbleRect.left - panelW - margin; originX = 'right'; }
    else { left = bubbleRect.right + margin; originX = 'left'; }
    if (bubbleRect.top > h / 2) { top = bubbleRect.bottom - panelH; originY = 'bottom'; }
    else { top = bubbleRect.top; originY = 'top'; }
    if (left < margin) left = margin;
    if (left + panelW > w - margin) left = w - panelW - margin;
    if (top < margin) top = margin;
    if (top + panelH > h - margin) top = h - panelH - margin;
    panelEl.style.top = `${top}px`;
    panelEl.style.left = `${left}px`;
    panelEl.style.transformOrigin = `${originX} ${originY}`;
}

window.showCustomModal = function (title, text, btnText = null, btnCallback = null) {
    const titleEl = uiEl('ch-modal-title');
    const textEl = uiEl('ch-modal-text');
    const btn = uiEl('ch-modal-action-btn');
    if (!titleEl || !textEl || !btn || !modalOverlay) return;
    titleEl.innerText = title;
    textEl.innerText = text;
    if (btnText) {
        btn.style.display = 'block';
        btn.innerText = btnText;
        btn.onclick = () => { if (btnCallback) btnCallback(); modalOverlay.classList.remove('visible'); };
    } else {
        btn.style.display = 'none';
    }
    modalOverlay.classList.add('visible');
};

// --- BUTTON EVENTS ---
function setupButtonEvents() {
    const signal = uiAbortController?.signal;
    uiEl('ch-modal-close').addEventListener('click', () => modalOverlay.classList.remove('visible'), { signal });

    const copyIdBtn = uiEl('ch-btn-copy-install-id');
    if (copyIdBtn) {
        copyIdBtn.addEventListener('click', async () => {
            const id = uiEl('ch-blocked-install-id')?.textContent || localStorage.getItem('ch_install_id') || '';
            if (!id) return;
            try {
                await navigator.clipboard.writeText(id);
                copyIdBtn.textContent = 'Copied';
                setTimeout(() => { copyIdBtn.textContent = 'Copy ID'; }, 1400);
            } catch (_) {}
        }, { signal });
    }

    uiEl('ch-btn-force-refresh').addEventListener('click', (e) => {
        e.preventDefault();
        const btn = e.currentTarget;
        btn.style.transform = 'rotate(180deg)';
        btn.style.transition = 'transform 0.3s';
        setTimeout(() => { btn.style.transform = 'rotate(0deg)'; }, 300);
        if (window.chessHelperEngine?.syncInstallProfile) window.chessHelperEngine.syncInstallProfile(0, true);
        if (window.chessHelperEngine?.triggerAutoPlay) window.chessHelperEngine.triggerAutoPlay();
    }, { signal });

    const engineSettingsOverlay = uiEl('ch-engine-settings-overlay');
    const closeEngineSettings = () => engineSettingsOverlay.classList.remove('visible');
    const mujahiStatusEl = uiEl('ch-mujahi-status');
    const mujahiTestBtn = uiEl('ch-btn-test-mujahi');
    const runMujahiHealthCheck = async () => {
        if (!mujahiStatusEl) return;
        mujahiStatusEl.style.color = 'var(--ch-text-secondary)';
        mujahiStatusEl.textContent = 'MUJAHI status: checking...';
        if (mujahiTestBtn) mujahiTestBtn.disabled = true;
        try {
            const res = window.chessHelperEngine?.testMujahiHealth
                ? await window.chessHelperEngine.testMujahiHealth()
                : { ok: false, error: 'Engine helper not ready.' };
            const eng = res?.payload?.engine;
            const engState = String(eng?.status || res?.payload?.status || '').toLowerCase();
            if (res?.ok && (eng?.ready || res.payload?.status === 'ok')) {
                mujahiStatusEl.style.color = '#4ade80';
                mujahiStatusEl.textContent = `MUJAHI online · ${eng?.version || 'Stockfish 19'} (${eng?.tag || 'sf_19'})`;
            } else if (res?.ok && ['starting', 'restarting', 'initializing'].includes(engState)) {
                mujahiStatusEl.style.color = '#fbbf24';
                mujahiStatusEl.textContent = 'MUJAHI waking up Stockfish… retry in a few seconds';
            } else {
                mujahiStatusEl.style.color = '#f87171';
                mujahiStatusEl.textContent = `MUJAHI error: ${res?.error || res?.payload?.error?.message || `HTTP ${res?.status || 0}`}`;
            }
        } catch (err) {
            mujahiStatusEl.style.color = '#f87171';
            mujahiStatusEl.textContent = `MUJAHI error: ${err?.message || 'Check failed'}`;
        } finally {
            if (mujahiTestBtn) mujahiTestBtn.disabled = false;
        }
    };
    if (mujahiTestBtn) {
        mujahiTestBtn.addEventListener('click', runMujahiHealthCheck, { signal });
    }
    const updateStreamerBridgeBadge = (res) => {
        const badge = uiEl('ch-streamer-bridge-badge');
        if (!badge) return;
        if (!window.chessHelper.streamerProof) {
            badge.textContent = '';
            return;
        }
        if (res?.connected || res?.ok) {
            badge.style.color = '#4ade80';
            badge.textContent = '· Connected';
        } else {
            badge.style.color = '#f59e0b';
            badge.textContent = '· Companion offline';
        }
    };
    const pingStreamerCompanion = () => {
        if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
            updateStreamerBridgeBadge({ ok: false });
            return;
        }
        chrome.runtime.sendMessage({ type: 'STREAMER_PING' }, (res) => {
            void chrome.runtime.lastError;
            updateStreamerBridgeBadge(res);
        });
    };
    const cloudEnabledToggle = uiEl('ch-cloud-enabled');
    const cloudOptionsEl = uiEl('ch-cloud-options');
    const cloudStatusEl = uiEl('ch-cloud-status');
    const cloudNoteEl = uiEl('ch-cloud-note');
    const cloudTestBtn = uiEl('ch-btn-test-cloud');
    const getCloudTierLabel = () => {
        const isPremium = localStorage.getItem('ch_is_premium') === 'true' || localStorage.getItem('ch_active_key') === 'UNLIMITED';
        const activeKey = String(localStorage.getItem('ch_active_key') || '').trim();
        if (isPremium) return 'Premium · Max D20';
        if (activeKey) {
            const bonus = parseInt(localStorage.getItem('ch_bonus_moves') || '0', 10);
            return `Temp Key (${bonus} moves) · Max D7`;
        }
        const used = parseInt(localStorage.getItem('ch_move_count') || '0', 10);
        const remain = Math.max(0, 200 - used);
        return `Free 200-move pool (${remain} left) · Max D15`;
    };
    const refreshCloudSettingsUI = () => {
        const enabled = Boolean(window.chessHelper.cloud?.enabled);
        if (cloudOptionsEl) cloudOptionsEl.dataset.disabled = String(!enabled);
        if (cloudEnabledToggle) cloudEnabledToggle.checked = enabled;
        const selectedCount = CLOUD_FEATURES.filter(f => Boolean(window.chessHelper.cloud?.features?.[f.key])).length;
        if (cloudStatusEl && !cloudStatusEl.dataset.liveChecked) {
            cloudStatusEl.style.color = enabled ? '#9dbcf0' : 'var(--ch-text-secondary)';
            cloudStatusEl.textContent = enabled
                ? `Cloud ON (${selectedCount} tool${selectedCount === 1 ? '' : 's'}) · ${getCloudTierLabel()}`
                : `Cloud OFF · ${getCloudTierLabel()}`;
        }
        if (cloudNoteEl) {
            cloudNoteEl.textContent = enabled && selectedCount === 0
                ? 'Cloud is ON — check at least one tool above to route it to MUJAHI Stockfish 19.'
                : 'No extra key required (supports free 200-move pool up to D15 & active keys). Counts 1 move per Cloud scan; retries 3× then falls back to Local WASM.';
        }
    };
    const runCloudCapabilitiesCheck = async () => {
        if (!cloudStatusEl) return;
        cloudStatusEl.dataset.liveChecked = '1';
        cloudStatusEl.style.color = 'var(--ch-text-secondary)';
        cloudStatusEl.textContent = 'Checking MUJAHI Cloud...';
        if (cloudTestBtn) cloudTestBtn.disabled = true;
        try {
            const res = window.chessHelperEngine?.testMujahiCloudCapabilities
                ? await window.chessHelperEngine.testMujahiCloudCapabilities()
                : await window.chessHelperEngine?.testMujahiHealth?.();
            const engineState = String(
                res?.payload?.engineStatus || res?.payload?.engine?.status || res?.payload?.status || ''
            ).toLowerCase();
            if (res?.ok && (res.payload?.ready || res.payload?.engine?.ready || res.payload?.status === 'ok')) {
                const maxFree = res.payload?.maxDepths?.free ?? 15;
                const maxPrem = res.payload?.maxDepths?.premium ?? 20;
                cloudStatusEl.style.color = res.payload?.legacyServer ? '#fbbf24' : '#4ade80';
                cloudStatusEl.textContent = res.payload?.legacyServer
                    ? `Cloud online (update Render for keyless/ClassLab)`
                    : `Cloud online · ${getCloudTierLabel()} (Free D${maxFree} / Prem D${maxPrem})`;
            } else if (res?.ok && ['starting', 'restarting', 'initializing'].includes(engineState)) {
                cloudStatusEl.style.color = '#fbbf24';
                cloudStatusEl.textContent = 'Cloud waking up Stockfish… retry in a few seconds';
            } else {
                const detail = res?.error || res?.payload?.error?.message || (res?.status === 200 ? 'Stockfish not ready yet' : `HTTP ${res?.status || 0}`);
                cloudStatusEl.style.color = '#f87171';
                cloudStatusEl.textContent = `Cloud offline (${detail}) · Local fallback ready`;
            }
        } catch (err) {
            cloudStatusEl.style.color = '#f87171';
            cloudStatusEl.textContent = `Cloud check failed · Local fallback ready`;
        } finally {
            if (cloudTestBtn) cloudTestBtn.disabled = false;
        }
    };
    if (cloudTestBtn) {
        cloudTestBtn.addEventListener('click', runCloudCapabilitiesCheck, { signal });
    }
    if (cloudEnabledToggle) {
        cloudEnabledToggle.addEventListener('change', (e) => {
            const enabled = Boolean(e.target.checked);
            window.chessHelper.cloud.enabled = enabled;
            localStorage.setItem('ch_cloud_enabled', String(enabled));
            if (cloudStatusEl) delete cloudStatusEl.dataset.liveChecked;
            refreshCloudSettingsUI();
            if (window.chessHelperEngine?.onCloudConfigChanged) {
                window.chessHelperEngine.onCloudConfigChanged();
            }
            if (enabled) runCloudCapabilitiesCheck();
        }, { signal });
    }
    engineSettingsOverlay.querySelectorAll('[data-cloud-feature]').forEach(input => {
        input.addEventListener('change', (e) => {
            const key = e.target.dataset.cloudFeature;
            if (!key || !Object.prototype.hasOwnProperty.call(window.chessHelper.cloud.features, key)) return;
            window.chessHelper.cloud.features[key] = Boolean(e.target.checked);
            localStorage.setItem(`ch_cloud_${key}`, String(Boolean(e.target.checked)));
            if (cloudStatusEl) delete cloudStatusEl.dataset.liveChecked;
            refreshCloudSettingsUI();
            if (window.chessHelperEngine?.onCloudConfigChanged) {
                window.chessHelperEngine.onCloudConfigChanged();
            }
        }, { signal });
    });
    refreshCloudSettingsUI();

    const classLabSettingsOptions = uiEl('ch-class-lab-settings-options');
    const classLabDepthSelect = uiEl('ch-class-lab-depth-preset');
    const classLabSettingsNote = uiEl('ch-class-lab-settings-note');
    const syncClassLabSettingsAvailability = () => {
        if (classLabSettingsOptions) {
            classLabSettingsOptions.dataset.disabled = String(!window.chessHelper.superModeFeatures.classLab);
        }
        const preset = window.chessHelper.classLab?.depthPreset || 'green';
        const greenDepth = window.chessHelper.arrows?.d15?.depth || _savedD15;
        if (classLabDepthSelect) {
            const greenOpt = classLabDepthSelect.querySelector('option[value="green"]');
            if (greenOpt) greenOpt.textContent = `Follow Green (D${greenDepth})`;
        }
        if (classLabSettingsNote) {
            const depthDesc = preset === 'green' ? `green arrow depth (currently D${greenDepth})` : `preset depth D${preset}`;
            classLabSettingsNote.textContent = `Experimental Chess.com-style classifier for Brilliant (!!), Great (!), and Tricky (🎭) moves. Uses ${depthDesc}.`;
        }
    };

    const maxPotentialToggle = uiEl('ch-max-potential-enabled');
    const localHashSelect = uiEl('ch-local-hash-mb');
    const maxPotentialNote = uiEl('ch-max-potential-note');
    const syncMaxPotentialUI = () => {
        const enabled = Boolean(window.chessHelper.maxPotential?.enabled);
        const hashMb = Number(window.chessHelper.maxPotential?.hashMb) || 32;
        const maxDepth = enabled ? 245 : 20;
        for (const key of ['d5', 'd10', 'd15']) {
            const input = uiEl(`ch-depth-${key}`);
            if (!input) continue;
            input.max = String(maxDepth);
            const cur = parseInt(input.value, 10) || 1;
            if (cur > maxDepth) {
                input.value = String(maxDepth);
                window.chessHelper.arrows[key].depth = maxDepth;
                localStorage.setItem(`ch_depth_${key}`, String(maxDepth));
            }
        }
        const clSelect = uiEl('ch-class-lab-depth-preset');
        if (clSelect) {
            for (const d of ['22', '24', '26', '28']) {
                const opt = clSelect.querySelector(`option[value="${d}"]`);
                if (opt) opt.disabled = !enabled;
            }
            if (!enabled && ['22', '24', '26', '28'].includes(clSelect.value)) {
                clSelect.value = '20';
                window.chessHelper.classLab = { depthPreset: '20' };
                localStorage.setItem('ch_class_lab_depth_preset', '20');
            }
        }
        if (maxPotentialNote) {
            maxPotentialNote.textContent = enabled
                ? `UNLIMITED active: Local WASM allows up to D245 with NO search timeout (Hash ${hashMb} MB, Skill 20, limiter off). Deep depths (D24+) may take 10–60s+; Cloud keeps server limits.`
                : `Standard limits active (max D20, Hash ${hashMb} MB, Skill 20, limiter off). Enable Max Potential Mode to remove depth & time limits on Local Stockfish.`;
        }
        syncClassLabSettingsAvailability();
    };
    if (maxPotentialToggle) {
        maxPotentialToggle.addEventListener('change', (e) => {
            const enabled = Boolean(e.target.checked);
            window.chessHelper.maxPotential = {
                enabled,
                hashMb: Number(window.chessHelper.maxPotential?.hashMb) || 32
            };
            localStorage.setItem('ch_max_potential_enabled', String(enabled));
            syncMaxPotentialUI();
            if (window.chessHelperEngine?.onMaxPotentialConfigChanged) {
                window.chessHelperEngine.onMaxPotentialConfigChanged();
            }
            if (window.chessHelperEngine?.refreshMoveLabCard) window.chessHelperEngine.refreshMoveLabCard();
            if (window.chessHelperEngine?.refreshClassLabCard) window.chessHelperEngine.refreshClassLabCard();
        }, { signal });
    }
    if (localHashSelect) {
        localHashSelect.addEventListener('change', (e) => {
            const parsed = Number.parseInt(e.target.value, 10);
            const hashMb = [16, 32, 64, 128, 256].includes(parsed) ? parsed : 32;
            e.target.value = String(hashMb);
            window.chessHelper.maxPotential = {
                enabled: Boolean(window.chessHelper.maxPotential?.enabled),
                hashMb
            };
            localStorage.setItem('ch_local_hash_mb', String(hashMb));
            syncMaxPotentialUI();
            if (window.chessHelperEngine?.onMaxPotentialConfigChanged) {
                window.chessHelperEngine.onMaxPotentialConfigChanged();
            }
        }, { signal });
    }
    syncMaxPotentialUI();

    uiEl('ch-btn-engine-settings').addEventListener('click', () => {
        engineSettingsOverlay.classList.add('visible');
        if (cloudStatusEl) delete cloudStatusEl.dataset.liveChecked;
        refreshCloudSettingsUI();
        syncMaxPotentialUI();
        if (normalizeEngineProvider(window.chessHelper.engineProvider) === 'mujahi') {
            runMujahiHealthCheck();
        }
        if (window.chessHelper.cloud?.enabled) {
            runCloudCapabilitiesCheck();
        }
        if (window.chessHelper.streamerProof) pingStreamerCompanion();
    }, { signal });
    uiEl('ch-engine-settings-close').addEventListener('click', closeEngineSettings, { signal });
    engineSettingsOverlay.addEventListener('click', (e) => { if (e.target === engineSettingsOverlay) closeEngineSettings(); }, { signal });

    const streamerProofToggle = uiEl('ch-streamer-proof-toggle');
    if (streamerProofToggle) {
        streamerProofToggle.addEventListener('change', (e) => {
            const enabled = Boolean(e.target.checked);
            window.chessHelper.streamerProof = enabled;
            localStorage.setItem('ch_streamer_proof', String(enabled));
            if (enabled) {
                clearAllArrowsDomOnly();
                startStreamerProofWatcher();
                if (window.chessHelperEngine?.refreshSuperMode) window.chessHelperEngine.refreshSuperMode();
                if (window.chessHelperEngine?.refreshSoftMistakesCard) window.chessHelperEngine.refreshSoftMistakesCard();
                if (window.chessHelperEngine?.refreshSacFinderCard) window.chessHelperEngine.refreshSacFinderCard();
                if (window.chessHelperEngine?.refreshMoveLabCard) window.chessHelperEngine.refreshMoveLabCard();
                if (window.chessHelperEngine?.refreshClassLabCard) window.chessHelperEngine.refreshClassLabCard();
                window.syncStreamerCompanion(true);
                pingStreamerCompanion();
            } else {
                stopStreamerProofWatcher();
                updateStreamerBridgeBadge({ ok: false });
                if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
                    chrome.runtime.sendMessage({ type: 'STREAMER_SYNC', state: { enabled: false, visible: false } }, () => {
                        void chrome.runtime.lastError;
                    });
                }
                if (window.chessHelperEngine?.refreshSuperMode) window.chessHelperEngine.refreshSuperMode();
                if (window.chessHelperEngine?.refreshSoftMistakesCard) window.chessHelperEngine.refreshSoftMistakesCard();
                if (window.chessHelperEngine?.refreshSacFinderCard) window.chessHelperEngine.refreshSacFinderCard();
                if (window.chessHelperEngine?.refreshMoveLabCard) window.chessHelperEngine.refreshMoveLabCard();
                if (window.chessHelperEngine?.refreshClassLabCard) window.chessHelperEngine.refreshClassLabCard();
                if (window.chessHelperEngine?.triggerAutoPlay) window.chessHelperEngine.triggerAutoPlay();
            }
        }, { signal });
    }

    const randomizerToggle = uiEl('ch-autoplay-randomizer-enabled');
    const randomizerFields = uiEl('ch-autoplay-delay-fields');
    const randomizerMin = uiEl('ch-autoplay-delay-min');
    const randomizerMax = uiEl('ch-autoplay-delay-max');
    const randomizerNote = uiEl('ch-autoplay-delay-note');
    randomizerNote.textContent = _savedAutoplayRandomizerEnabled
        ? `Each move will wait a random ${_savedAutoplayDelayMin}–${_savedAutoplayDelayMax} ms before playing.`
        : 'Random delay is off. Auto-play uses its normal timing.';
    const saveAutoplayRandomizer = () => {
        const minMs = randomizerMin.value.trim() === '' ? NaN : Number(randomizerMin.value);
        const maxMs = randomizerMax.value.trim() === '' ? NaN : Number(randomizerMax.value);
        if (!Number.isInteger(minMs) || !Number.isInteger(maxMs) || minMs < 0 || minMs > 10000 || maxMs < 0 || maxMs > 10000 || minMs > maxMs) {
            randomizerNote.textContent = minMs > maxMs ? 'Minimum must be less than or equal to maximum.' : 'Enter whole-number delays from 0 to 10000 ms.';
            randomizerNote.classList.add('is-error');
            return false;
        }
        const enabled = randomizerToggle.checked;
        window.chessHelper.autoplayRandomizer = { enabled, minMs, maxMs };
        localStorage.setItem('ch_autoplay_randomizer_enabled', String(enabled));
        localStorage.setItem('ch_autoplay_delay_min', String(minMs));
        localStorage.setItem('ch_autoplay_delay_max', String(maxMs));
        randomizerFields.dataset.disabled = String(!enabled);
        randomizerNote.textContent = enabled
            ? `Each move will wait a random ${minMs}–${maxMs} ms before playing.`
            : 'Random delay is off. Auto-play uses its normal timing.';
        randomizerNote.classList.remove('is-error');
        return true;
    };
    randomizerToggle.addEventListener('change', saveAutoplayRandomizer, { signal });
    randomizerMin.addEventListener('change', saveAutoplayRandomizer, { signal });
    randomizerMax.addEventListener('change', saveAutoplayRandomizer, { signal });

    const softMistakesFindBtn = uiEl('ch-btn-find-soft-mistakes');
    if (softMistakesFindBtn) {
        softMistakesFindBtn.addEventListener('click', () => {
            if (window.chessHelperEngine?.findSoftMistakes) window.chessHelperEngine.findSoftMistakes();
        }, { signal });
    }
    const softMistakesDockFindBtn = uiEl('ch-dock-find-soft-mistakes');
    if (softMistakesDockFindBtn) {
        softMistakesDockFindBtn.addEventListener('click', () => {
            if (window.chessHelperEngine?.findSoftMistakes) window.chessHelperEngine.findSoftMistakes();
        }, { signal });
    }
    const softMistakesDockClearBtn = uiEl('ch-dock-clear-soft-mistakes');
    if (softMistakesDockClearBtn) {
        softMistakesDockClearBtn.addEventListener('click', () => {
            if (window.chessHelperEngine?.clearSoftMistakes) window.chessHelperEngine.clearSoftMistakes();
        }, { signal });
    }

    const sacFinderFindBtn = uiEl('ch-btn-find-sacs');
    if (sacFinderFindBtn) {
        sacFinderFindBtn.addEventListener('click', () => {
            if (window.chessHelperEngine?.findSacFinder) window.chessHelperEngine.findSacFinder();
        }, { signal });
    }
    const sacFinderDockFindBtn = uiEl('ch-dock-find-sacs');
    if (sacFinderDockFindBtn) {
        sacFinderDockFindBtn.addEventListener('click', () => {
            if (window.chessHelperEngine?.findSacFinder) window.chessHelperEngine.findSacFinder();
        }, { signal });
    }
    const sacFinderDockClearBtn = uiEl('ch-dock-clear-sacs');
    if (sacFinderDockClearBtn) {
        sacFinderDockClearBtn.addEventListener('click', () => {
            if (window.chessHelperEngine?.clearSacFinder) window.chessHelperEngine.clearSacFinder();
        }, { signal });
    }

    const moveLabForm = uiEl('ch-move-lab-form');
    const moveLabInput = uiEl('ch-move-lab-input');
    const moveLabClearBtn = uiEl('ch-btn-clear-move-lab');
    const moveLabDockForm = uiEl('ch-dock-move-lab-form');
    const moveLabDockInput = uiEl('ch-dock-move-lab-input');
    const moveLabDockClearBtn = uiEl('ch-dock-clear-move-lab');

    const bindMoveLabInputGuards = (inputEl, twinEl) => {
        if (!inputEl) return;
        for (const evtName of ['keydown', 'keyup', 'keypress']) {
            inputEl.addEventListener(evtName, (e) => {
                e.stopPropagation();
                if (evtName === 'keydown' && e.key === 'Escape') {
                    inputEl.blur();
                }
            }, { signal });
        }
        inputEl.addEventListener('input', () => {
            if (twinEl && twinEl.value !== inputEl.value) {
                twinEl.value = inputEl.value;
            }
        }, { signal });
    };
    bindMoveLabInputGuards(moveLabInput, moveLabDockInput);
    bindMoveLabInputGuards(moveLabDockInput, moveLabInput);

    if (moveLabForm) {
        moveLabForm.addEventListener('submit', (e) => {
            e.preventDefault();
            if (window.chessHelperEngine?.analyzeMoveLab) {
                window.chessHelperEngine.analyzeMoveLab(moveLabInput?.value || '');
            }
        }, { signal });
    }
    if (moveLabDockForm) {
        moveLabDockForm.addEventListener('submit', (e) => {
            e.preventDefault();
            if (window.chessHelperEngine?.analyzeMoveLab) {
                window.chessHelperEngine.analyzeMoveLab(moveLabDockInput?.value || '');
            }
        }, { signal });
    }
    if (moveLabClearBtn) {
        moveLabClearBtn.addEventListener('click', () => {
            if (window.chessHelperEngine?.clearMoveLab) window.chessHelperEngine.clearMoveLab(true);
        }, { signal });
    }
    if (moveLabDockClearBtn) {
        moveLabDockClearBtn.addEventListener('click', () => {
            if (window.chessHelperEngine?.clearMoveLab) window.chessHelperEngine.clearMoveLab(true);
        }, { signal });
    }

    engineSettingsOverlay.querySelectorAll('input[name="ch-engine-provider"]').forEach(input => {
        input.addEventListener('change', (e) => {
            const provider = normalizeEngineProvider(e.target.value);
            const previous = normalizeEngineProvider(window.chessHelper.engineProvider);
            if (provider === previous) { closeEngineSettings(); return; }
            if (window.chessHelperEngine?.setEngineProvider) window.chessHelperEngine.setEngineProvider(provider);
            else {
                window.chessHelper.engineProvider = provider;
                localStorage.setItem('ch_engine_provider', provider);
            }
            closeEngineSettings();
            const message = provider === 'wasm'
                ? 'Local Stockfish 19 Lite is selected. The engine will load when the next position is analysed. Make sure both Stockfish files are in the extension/engine folder.'
                : provider === 'mujahi'
                    ? (window.chessHelper.cloud?.enabled
                        ? 'MUJAHI Stockfish 19 API is selected. Checked tools in the Cloud section will route to your MUJAHI Render backend; unchecked tools use Local WASM.'
                        : 'MUJAHI Stockfish 19 API is selected, but Cloud routing is currently OFF. Turn on "Enable Cloud routing" (and check the tools you want) in Settings to use Cloud; otherwise Local WASM is used.')
                    : 'StockfishOnline Hosted API is selected. Analysis will use the existing online engine service.';
            window.showCustomModal('Analysis engine changed', message);
        }, { signal });
    });

    uiEl('ch-master-toggle').addEventListener('change', (e) => {
        window.chessHelper.masterToggle = e.target.checked;
        if (!e.target.checked) {
            window.clearAllArrows();
            if (window.chessHelperEngine?.refreshSuperMode) window.chessHelperEngine.refreshSuperMode();
        } else if (window.chessHelperEngine?.triggerAutoPlay) window.chessHelperEngine.triggerAutoPlay();
        if (window.chessHelperEngine?.refreshSoftMistakesCard) window.chessHelperEngine.refreshSoftMistakesCard();
        if (window.chessHelperEngine?.refreshSacFinderCard) window.chessHelperEngine.refreshSacFinderCard();
        if (window.chessHelperEngine?.refreshMoveLabCard) window.chessHelperEngine.refreshMoveLabCard();
        if (window.chessHelperEngine?.refreshClassLabCard) window.chessHelperEngine.refreshClassLabCard();
    }, { signal });

    uiEl('ch-toggle-autoplay').addEventListener('change', (e) => {
        if (window.chessHelperEngine?.setAutoPlay) window.chessHelperEngine.setAutoPlay(e.target.checked);
        else {
            window.chessHelper.autoPlay = e.target.checked;
            if (window.chessHelper.autoPlay && window.chessHelperEngine?.triggerAutoPlay) window.chessHelperEngine.triggerAutoPlay();
        }
    }, { signal });

    uiEl('ch-toggle-engine').addEventListener('change', (e) => {
        window.chessHelper.useEngine = e.target.checked;
        localStorage.setItem('ch_use_engine', String(e.target.checked));
        if (window.chessHelperEngine?.triggerAutoPlay) window.chessHelperEngine.triggerAutoPlay();
    }, { signal });

    const superModeToggle = uiEl('ch-supermode-toggle');
    const superModeControls = uiEl('ch-supermode-controls');
    const superSettingsOverlay = uiEl('ch-super-settings-overlay');
    const closeSuperSettings = () => superSettingsOverlay.classList.remove('visible');
    superModeToggle.addEventListener('change', (e) => {
        window.chessHelper.superModeEnabled = e.target.checked;
        localStorage.setItem('ch_supermode_enabled', String(e.target.checked));
        superModeControls.style.display = e.target.checked ? 'block' : 'none';
        if (!e.target.checked) {
            window.clearArrow('softMistake');
            window.clearArrow('sacFinder');
            window.clearArrow('moveLab');
            window.clearArrow('moveLabReply');
            window.clearArrow('classLab');
            window.clearArrow('classLabReply');
        }
        if (window.chessHelperEngine?.refreshSuperMode) window.chessHelperEngine.refreshSuperMode();
        if (window.chessHelperEngine?.refreshSoftMistakesCard) window.chessHelperEngine.refreshSoftMistakesCard();
        if (window.chessHelperEngine?.refreshSacFinderCard) window.chessHelperEngine.refreshSacFinderCard();
        if (window.chessHelperEngine?.refreshMoveLabCard) window.chessHelperEngine.refreshMoveLabCard();
        if (window.chessHelperEngine?.refreshClassLabCard) window.chessHelperEngine.refreshClassLabCard();
    }, { signal });

    uiEl('ch-supermode-settings').addEventListener('click', () => superSettingsOverlay.classList.add('visible'), { signal });
    uiEl('ch-super-settings-close').addEventListener('click', closeSuperSettings, { signal });
    superSettingsOverlay.addEventListener('click', (e) => { if (e.target === superSettingsOverlay) closeSuperSettings(); }, { signal });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { closeSuperSettings(); closeEngineSettings(); }
        if (e.altKey && e.shiftKey && (e.key === 'H' || e.key === 'h')) {
            if (uiHost) uiHost.style.display = uiHost.style.display === 'none' ? '' : 'none';
        }
    }, { signal });

    const softMistakesSettingsOptions = uiEl('ch-soft-mistakes-settings-options');
    const softMistakesMinInput = uiEl('ch-soft-mistakes-min-drop');
    const softMistakesMaxInput = uiEl('ch-soft-mistakes-max-drop');
    const softMistakesCountSelect = uiEl('ch-soft-mistakes-count');
    const softMistakesSettingsNote = uiEl('ch-soft-mistakes-settings-note');
    const syncSoftMistakesSettingsAvailability = () => {
        if (softMistakesSettingsOptions) {
            softMistakesSettingsOptions.dataset.disabled = String(!window.chessHelper.superModeFeatures.softMistakes);
        }
    };
    const saveSoftMistakesConfig = () => {
        const minPawns = Number.parseFloat(softMistakesMinInput.value);
        const maxPawns = Number.parseFloat(softMistakesMaxInput.value);
        const minDropCp = Math.round(minPawns * 100);
        const maxDropCp = Math.round(maxPawns * 100);
        if (!Number.isFinite(minPawns) || !Number.isFinite(maxPawns) || minDropCp < 0 || minDropCp > 300 || maxDropCp < 20 || maxDropCp > 400 || minDropCp > maxDropCp) {
            softMistakesSettingsNote.textContent = minDropCp > maxDropCp
                ? 'Min drop must be <= Max drop.'
                : 'Enter drops from 0.00 to 3.00 (min) and 0.20 to 4.00 (max) pawns.';
            softMistakesSettingsNote.classList.add('is-error');
            return false;
        }
        const maxResults = Math.max(1, Math.min(4, Number.parseInt(softMistakesCountSelect.value, 10) || 3));
        softMistakesCountSelect.value = String(maxResults);
        window.chessHelper.softMistakes = { minDropCp, maxDropCp, maxResults };
        localStorage.setItem('ch_soft_mistakes_min_cp', String(minDropCp));
        localStorage.setItem('ch_soft_mistakes_max_cp', String(maxDropCp));
        localStorage.setItem('ch_soft_mistakes_count', String(maxResults));
        softMistakesSettingsNote.textContent = `Finds up to ${maxResults} move(s) dropping ${(minDropCp / 100).toFixed(2)}–${(maxDropCp / 100).toFixed(2)} pawns when you click Find.`;
        softMistakesSettingsNote.classList.remove('is-error');
        if (window.chessHelperEngine?.refreshSoftMistakesCard) window.chessHelperEngine.refreshSoftMistakesCard();
        return true;
    };
    softMistakesMinInput.addEventListener('change', saveSoftMistakesConfig, { signal });
    softMistakesMaxInput.addEventListener('change', saveSoftMistakesConfig, { signal });
    softMistakesCountSelect.addEventListener('change', saveSoftMistakesConfig, { signal });

    const sacFinderSettingsOptions = uiEl('ch-sac-finder-settings-options');
    const sacFinderModeSelect = uiEl('ch-sac-finder-mode');
    const sacFinderTrapCheckInput = uiEl('ch-sac-finder-trap-check');
    const sacFinderSettingsNote = uiEl('ch-sac-finder-settings-note');
    const sacModeDescription = (mode, trapCheck) => {
        const base = mode === 'strict'
            ? 'Strict: eval > 0.00, max 0.15 pawn drop.'
            : mode === 'pure'
                ? 'Pure > 0: any pawn-to-queen sac/bait keeping eval > +0.00.'
                : 'Balanced: eval > 0.00 (up to 0.35 drop), prioritizes piece-regain.';
        return trapCheck ? `${base} + 1-step trap check ON (traps sorted first).` : base;
    };
    const syncSacFinderSettingsAvailability = () => {
        if (sacFinderSettingsOptions) {
            sacFinderSettingsOptions.dataset.disabled = String(!window.chessHelper.superModeFeatures.sacFinder);
        }
        if (sacFinderSettingsNote) {
            const curMode = window.chessHelper.sacFinder?.mode || 'balanced';
            const curTrap = Boolean(window.chessHelper.sacFinder?.trapCheck);
            sacFinderSettingsNote.textContent = sacModeDescription(curMode, curTrap);
        }
    };
    syncSacFinderSettingsAvailability();
    const saveSacFinderConfig = () => {
        const mode = sacFinderModeSelect && ['strict', 'balanced', 'pure'].includes(sacFinderModeSelect.value)
            ? sacFinderModeSelect.value
            : 'balanced';
        if (sacFinderModeSelect) sacFinderModeSelect.value = mode;
        const trapCheck = Boolean(sacFinderTrapCheckInput?.checked);
        window.chessHelper.sacFinder = { mode, trapCheck };
        localStorage.setItem('ch_sac_finder_mode', mode);
        localStorage.setItem('ch_sac_finder_trap_check', String(trapCheck));
        syncSacFinderSettingsAvailability();
        if (window.chessHelperEngine?.refreshSacFinderCard) window.chessHelperEngine.refreshSacFinderCard();
    };
    if (sacFinderModeSelect) sacFinderModeSelect.addEventListener('change', saveSacFinderConfig, { signal });
    if (sacFinderTrapCheckInput) sacFinderTrapCheckInput.addEventListener('change', saveSacFinderConfig, { signal });

    const classLabScanBtn = uiEl('ch-btn-class-lab-scan');
    if (classLabScanBtn) {
        classLabScanBtn.addEventListener('click', () => {
            if (window.chessHelperEngine?.findClassLab) window.chessHelperEngine.findClassLab();
        }, { signal });
    }
    const classLabDockScanBtn = uiEl('ch-dock-class-lab-scan');
    if (classLabDockScanBtn) {
        classLabDockScanBtn.addEventListener('click', () => {
            if (window.chessHelperEngine?.findClassLab) window.chessHelperEngine.findClassLab();
        }, { signal });
    }
    const classLabDockClearBtn = uiEl('ch-dock-clear-class-lab');
    if (classLabDockClearBtn) {
        classLabDockClearBtn.addEventListener('click', () => {
            if (window.chessHelperEngine?.clearClassLab) window.chessHelperEngine.clearClassLab();
        }, { signal });
    }

    syncClassLabSettingsAvailability();
    if (classLabDepthSelect) {
        classLabDepthSelect.addEventListener('change', (e) => {
            const allowedPresets = window.chessHelper.maxPotential?.enabled
                ? ['green', '12', '15', '18', '20', '22', '24', '26', '28']
                : ['green', '12', '15', '18', '20'];
            const preset = allowedPresets.includes(e.target.value) ? e.target.value : 'green';
            e.target.value = preset;
            window.chessHelper.classLab = { depthPreset: preset };
            localStorage.setItem('ch_class_lab_depth_preset', preset);
            syncClassLabSettingsAvailability();
            if (window.chessHelperEngine?.refreshClassLabCard) window.chessHelperEngine.refreshClassLabCard();
        }, { signal });
    }

    superSettingsOverlay.querySelectorAll('[data-super-feature]').forEach(input => {
        input.addEventListener('change', (e) => {
            const key = e.target.dataset.superFeature;
            if (!key || !Object.prototype.hasOwnProperty.call(window.chessHelper.superModeFeatures, key)) return;
            window.chessHelper.superModeFeatures[key] = e.target.checked;
            localStorage.setItem(`ch_super_${key}`, String(e.target.checked));
            if (key === 'softMistakes') {
                syncSoftMistakesSettingsAvailability();
                if (!e.target.checked) window.clearArrow('softMistake');
                if (window.chessHelperEngine?.refreshSoftMistakesCard) window.chessHelperEngine.refreshSoftMistakesCard();
            }
            if (key === 'sacFinder') {
                syncSacFinderSettingsAvailability();
                if (!e.target.checked) window.clearArrow('sacFinder');
                if (window.chessHelperEngine?.refreshSacFinderCard) window.chessHelperEngine.refreshSacFinderCard();
            }
            if (key === 'moveLab') {
                if (!e.target.checked) {
                    window.clearArrow('moveLab');
                    window.clearArrow('moveLabReply');
                }
                if (window.chessHelperEngine?.refreshMoveLabCard) window.chessHelperEngine.refreshMoveLabCard();
            }
            if (key === 'classLab') {
                syncClassLabSettingsAvailability();
                if (!e.target.checked) {
                    window.clearArrow('classLab');
                    window.clearArrow('classLabReply');
                }
                if (window.chessHelperEngine?.refreshClassLabCard) window.chessHelperEngine.refreshClassLabCard();
            }
            if (window.chessHelperEngine?.refreshSuperMode) window.chessHelperEngine.refreshSuperMode();
        }, { signal });
    });

    const pvPliesSelect = uiEl('ch-super-pv-plies');
    const hudCornerSelect = uiEl('ch-super-hud-corner');
    const hudCompactCheckbox = uiEl('ch-super-hud-compact');
    pvPliesSelect.addEventListener('change', (e) => {
        const val = Math.max(2, Math.min(5, Number.parseInt(e.target.value, 10) || 3));
        e.target.value = String(val);
        window.chessHelper.superModeOptions.pvPlies = val;
        localStorage.setItem('ch_super_pv_plies', String(val));
        if (window.chessHelperEngine?.refreshSuperMode) window.chessHelperEngine.refreshSuperMode();
    }, { signal });
    hudCornerSelect.addEventListener('change', (e) => {
        const corner = e.target.value === 'bottom-left' ? 'bottom-left' : 'top-left';
        e.target.value = corner;
        window.chessHelper.superModeOptions.hudCorner = corner;
        localStorage.setItem('ch_super_hud_corner', corner);
        if (window.chessHelperEngine?.refreshSuperMode) window.chessHelperEngine.refreshSuperMode();
    }, { signal });
    hudCompactCheckbox.addEventListener('change', (e) => {
        const compact = Boolean(e.target.checked);
        window.chessHelper.superModeOptions.hudCompact = compact;
        localStorage.setItem('ch_super_hud_compact', String(compact));
        if (window.chessHelperEngine?.refreshSuperMode) window.chessHelperEngine.refreshSuperMode();
    }, { signal });

    uiEl('ch-supermode-review').addEventListener('click', () => {
        if (window.chessHelperEngine?.reviewSuperModeSession) window.chessHelperEngine.reviewSuperModeSession();
        closeSuperSettings();
    }, { signal });

    uiEl('ch-supermode-clear').addEventListener('click', () => {
        for (const feature of SUPER_MODE_FEATURES) {
            window.chessHelper.superModeFeatures[feature.key] = false;
            localStorage.setItem(`ch_super_${feature.key}`, 'false');
        }
        superSettingsOverlay.querySelectorAll('[data-super-feature]').forEach(input => {
            input.checked = false;
        });
        syncSoftMistakesSettingsAvailability();
        syncSacFinderSettingsAvailability();
        syncClassLabSettingsAvailability();
        window.clearArrow('softMistake');
        window.clearArrow('sacFinder');
        window.clearArrow('moveLab');
        window.clearArrow('moveLabReply');
        window.clearArrow('classLab');
        window.clearArrow('classLabReply');
        if (window.chessHelperEngine?.refreshSoftMistakesCard) window.chessHelperEngine.refreshSoftMistakesCard();
        if (window.chessHelperEngine?.refreshSacFinderCard) window.chessHelperEngine.refreshSacFinderCard();
        if (window.chessHelperEngine?.refreshMoveLabCard) window.chessHelperEngine.refreshMoveLabCard();
        if (window.chessHelperEngine?.refreshClassLabCard) window.chessHelperEngine.refreshClassLabCard();
        if (window.chessHelperEngine?.refreshSuperMode) window.chessHelperEngine.refreshSuperMode();
    }, { signal });

    for (const key of ['d5', 'd10', 'd15']) {
        const lsDepthKey = `ch_depth_${key}`;
        const lsShowKey  = `ch_show_${key}`;

        uiEl(`ch-depth-${key}`).addEventListener('change', (e) => {
            const maxDepth = window.chessHelper.maxPotential?.enabled ? 245 : 20;
            const val = Math.max(1, Math.min(maxDepth, parseInt(e.target.value) || 1));
            e.target.value = val;
            window.chessHelper.arrows[key].depth = val;
            localStorage.setItem(lsDepthKey, val);
            if (key === 'd15') {
                const mlNote = uiEl('ch-move-lab-settings-note');
                if (mlNote) {
                    mlNote.textContent = `Enter any move (SAN like Nf3, O-O, exd5 or UCI like g1f3) to see its eval (+0.01 / -0.53) and opponent reply arrow. Uses green arrow depth (currently D${val}).`;
                }
                syncClassLabSettingsAvailability();
                if (window.chessHelperEngine?.refreshMoveLabCard) window.chessHelperEngine.refreshMoveLabCard();
                if (window.chessHelperEngine?.refreshClassLabCard) window.chessHelperEngine.refreshClassLabCard();
            }
            if (window.chessHelperEngine?.triggerAutoPlay) window.chessHelperEngine.triggerAutoPlay();
        }, { signal });

        uiEl(`ch-show-${key}`).addEventListener('change', (e) => {
            window.chessHelper.arrows[key].show = e.target.checked;
            localStorage.setItem(lsShowKey, String(e.target.checked));
            if (!e.target.checked) window.clearArrow(key);
            else if (window.chessHelperEngine?.triggerAutoPlay) window.chessHelperEngine.triggerAutoPlay();
        }, { signal });
    }

    uiEl('ch-autoplay-arrow').addEventListener('change', (e) => {
        const value = ['d15', 'd10', 'd5', 'random-blue-teal'].includes(e.target.value) ? e.target.value : 'd15';
        window.chessHelper.autoplayArrow = value;
        e.target.value = value;
        localStorage.setItem('ch_autoplay_arrow', value);
        if (window.chessHelperEngine?.triggerAutoPlay) window.chessHelperEngine.triggerAutoPlay();
    }, { signal });

    uiEl('ch-human-info').addEventListener('click', (e) => {
        e.preventDefault();
        window.showCustomModal('Human Style 👑', 'Plays exactly like a human grandmaster. It makes moves that look natural to avoid detection, without compromising your win chance.');
    }, { signal });

    uiEl('ch-human-toggle').addEventListener('click', (e) => {
        const isPremium = localStorage.getItem('ch_is_premium') === 'true' || localStorage.getItem('ch_active_key') === 'UNLIMITED';
        if (!isPremium) { e.preventDefault(); window.showCustomModal('Premium Feature', 'Human Style is reserved for Premium users. Get your key to unlock stealth mode.'); }
    }, { signal });

    const expandSection = uiEl('ch-expandable-section');
    uiEl('ch-btn-get-moves').addEventListener('click', () => { expandSection.classList.add('open'); updatePanelPosition(); }, { signal });
    uiEl('ch-btn-shrink').addEventListener('click', () => { expandSection.classList.remove('open'); updatePanelPosition(); }, { signal });

    uiEl('ch-active-key-info').addEventListener('click', (e) => {
        e.preventDefault();
        const activeKey = localStorage.getItem('ch_active_key');
        const isPremium = localStorage.getItem('ch_is_premium') === 'true' || activeKey === 'UNLIMITED';
        if (activeKey === 'UNLIMITED') {
            window.showCustomModal('Key Info', 'Master key UNLIMITED is active with unlimited moves and full engine depth.');
        } else if (isPremium) {
            window.showCustomModal('Key Info', 'This Premium key provides unlimited moves and full engine depth.');
        } else {
            window.showCustomModal('Key Info', 'This temporary key is for moves 60 and depth 7. You can get temporary keys or buy Premium keys from our website.');
        }
    }, { signal });

    uiEl('ch-active-key-remove').addEventListener('click', (e) => {
        e.preventDefault();
        const activeKey = localStorage.getItem('ch_active_key');
        const currentBonus = parseInt(localStorage.getItem('ch_bonus_moves') || '0');
        const isPremium = localStorage.getItem('ch_is_premium') === 'true';
        let savedKeys = JSON.parse(localStorage.getItem('ch_saved_keys') || '{}');
        if (activeKey) {
            if (isPremium) savedKeys[activeKey] = 'UNLIMITED';
            else if (currentBonus > 0) savedKeys[activeKey] = currentBonus;
            localStorage.setItem('ch_saved_keys', JSON.stringify(savedKeys));
        }
        localStorage.removeItem('ch_active_key');
        localStorage.removeItem('ch_is_premium');
        localStorage.setItem('ch_bonus_moves', '0');
        if (window.chessHelperEngine?.updateMoveUI) window.chessHelperEngine.updateMoveUI();
        if (window.chessHelperEngine?.syncInstallProfile) window.chessHelperEngine.syncInstallProfile(0, true);
    }, { signal });

    uiEl('ch-btn-get-key').addEventListener('click', () => window.open('https://mujahi-chess.vercel.app', '_blank'), { signal });
    uiEl('ch-btn-buy-premium').addEventListener('click', () => window.open('https://mujahi-chess.vercel.app', '_blank'), { signal });

    uiEl('ch-btn-submit-key').addEventListener('click', async () => {
        const keyInputEl = uiEl('ch-key-input');
        const input = (keyInputEl?.value || '').trim().toUpperCase();
        if (!input) return;
        const currentBonus = parseInt(localStorage.getItem('ch_bonus_moves') || '0');
        const activeKey = localStorage.getItem('ch_active_key');
        const isPremium = localStorage.getItem('ch_is_premium') === 'true' || activeKey === 'UNLIMITED';
        let savedKeys = JSON.parse(localStorage.getItem('ch_saved_keys') || '{}');
        if (input === activeKey) { window.showCustomModal('Key Active', `Key ${input} is already active.`); return; }
        const isHardcodedUnlimited = input === 'UNLIMITED';
        const installId = window.chessHelperEngine?.getInstallId?.() || localStorage.getItem('ch_install_id') || '';
        if (window.chessHelper?.accessBlocked) {
            window.showCustomModal('Access Disabled', `Extension access has been disabled by the administrator.\n\nInstall ID: ${installId}`);
            return;
        }
        const activateVerifiedKey = (activatingPremium, newBonus) => {
            if (activeKey) {
                if (isPremium) { savedKeys[activeKey] = 'UNLIMITED'; localStorage.removeItem('ch_is_premium'); }
                else if (currentBonus > 0) savedKeys[activeKey] = currentBonus;
            }
            if (activatingPremium) {
                localStorage.setItem('ch_is_premium', 'true');
                window.showCustomModal('Premium Activated 💎', `Key ${input} is active. You have unlimited moves and max depth.`);
            } else {
                window.showCustomModal('Success!', `${newBonus} Moves have been loaded from your key.`);
            }
            if (savedKeys[input]) delete savedKeys[input];
            localStorage.setItem('ch_saved_keys', JSON.stringify(savedKeys));
            localStorage.setItem('ch_active_key', input);
            if (!activatingPremium) localStorage.setItem('ch_bonus_moves', newBonus.toString());
            if (window.chessHelperEngine?.updateMoveUI) window.chessHelperEngine.updateMoveUI();
            if (window.chessHelperEngine?.warmMujahiKey) window.chessHelperEngine.warmMujahiKey(input, true);
            if (window.chessHelperEngine?.syncInstallProfile) window.chessHelperEngine.syncInstallProfile(0, true);
            if (keyInputEl) keyInputEl.value = '';
        };
        const btnSubmit = uiEl('ch-btn-submit-key');
        const originalContent = btnSubmit.innerHTML;
        btnSubmit.innerHTML = `<span style="font-size: 10px;">...</span>`;
        btnSubmit.disabled = true;
        try {
            const keyServerUrl = 'https://mujahi-chess.vercel.app';
            let status = 0;
            let data = {};
            let offline = false;
            let networkError = '';
            if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
                const bgRes = await new Promise((resolve) => {
                    chrome.runtime.sendMessage({
                        type: 'EXTENSION_VERIFY_KEY',
                        keyServerUrl,
                        key: input,
                        installId,
                    }, (res) => {
                        const lastErr = chrome.runtime.lastError;
                        if (lastErr) {
                            resolve({ ok: false, status: 0, offline: true, error: lastErr.message });
                            return;
                        }
                        resolve(res || { ok: false, status: 0, offline: true, error: 'No response from extension service worker.' });
                    });
                });
                status = Number(bgRes?.status) || 0;
                data = bgRes?.data && typeof bgRes.data === 'object' ? bgRes.data : {};
                offline = Boolean(bgRes?.offline) || status === 0;
                networkError = bgRes?.error || '';
            } else {
                const res = await fetch(`${keyServerUrl}/api/verify-key`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        ...(installId ? { 'X-Install-Id': installId } : {}),
                    },
                    body: JSON.stringify({ key: input, ...(installId ? { installId } : {}) }),
                });
                status = res.status;
                data = await res.json().catch(() => ({}));
            }
            if (status === 403 || data.accessBlocked) {
                window.chessHelperEngine?.setAccessBlocked?.(true, data.error || 'Access disabled by administrator.');
                window.showCustomModal('Access Disabled', `${data.error || 'Access disabled by administrator.'}\n\nInstall ID: ${installId}`);
                btnSubmit.innerHTML = originalContent;
                btnSubmit.disabled = false;
                return;
            }
            if (isHardcodedUnlimited) {
                activateVerifiedKey(true, 0);
            } else if (offline) {
                window.showCustomModal('Network Error', networkError || 'Could not connect to https://mujahi-chess.vercel.app.');
                btnSubmit.innerHTML = originalContent;
                btnSubmit.disabled = false;
                return;
            } else if (!data.valid) {
                window.showCustomModal('Invalid Key', data.error || 'The key you entered is not valid or has expired.');
                btnSubmit.innerHTML = originalContent;
                btnSubmit.disabled = false;
                return;
            } else {
                activateVerifiedKey(Boolean(data.isPremium), data.moves_remain || 0);
            }
        } catch (error) {
            if (isHardcodedUnlimited) {
                activateVerifiedKey(true, 0);
            } else {
                window.showCustomModal('Network Error', 'Could not connect to https://mujahi-chess.vercel.app.');
            }
        }
        btnSubmit.innerHTML = originalContent;
        btnSubmit.disabled = false;
    }, { signal });
}

// --- VISUALIZATION ---
const ARROW_CONFIG = {
    d15:          { stroke: '#4ade80', hlStart: 'rgba(74,222,128,0.35)',  hlEnd: 'rgba(74,222,128,0.55)',  speed: 1.0   },
    d10:          { stroke: '#2dd4bf', hlStart: 'rgba(45,212,191,0.35)',  hlEnd: 'rgba(45,212,191,0.55)',  speed: 1.3   },
    d5:           { stroke: '#38bdf8', hlStart: 'rgba(56,189,248,0.35)',  hlEnd: 'rgba(56,189,248,0.55)',  speed: 0.75  },
    database:     { stroke: '#5aa4ff', hlStart: 'rgba(67,126,255,0.35)',  hlEnd: 'rgba(90,164,255,0.55)',  speed: 0.9   },
    softMistake:  { stroke: '#f59e0b', hlStart: 'rgba(245,158,11,0.28)',  hlEnd: 'rgba(245,158,11,0.48)',  speed: 1.15  },
    sacFinder:    { stroke: '#fb7185', hlStart: 'rgba(244,63,94,0.28)',   hlEnd: 'rgba(244,63,94,0.50)',   speed: 0.95  },
    moveLab:      { stroke: '#818cf8', hlStart: 'rgba(129,140,248,0.32)', hlEnd: 'rgba(129,140,248,0.54)', speed: 1.05  },
    moveLabReply: { stroke: '#fb923c', hlStart: 'rgba(251,146,60,0.28)',  hlEnd: 'rgba(251,146,60,0.48)',  speed: 0.85  },
    classLab:     { stroke: '#22d3ee', hlStart: 'rgba(34,211,238,0.32)',  hlEnd: 'rgba(34,211,238,0.55)',  speed: 1.0   },
    classLabReply:{ stroke: '#f472b6', hlStart: 'rgba(244,114,182,0.28)', hlEnd: 'rgba(244,114,182,0.48)', speed: 0.85  },
};

const _colToNum = { 'a': 1, 'b': 2, 'c': 3, 'd': 4, 'e': 5, 'f': 6, 'g': 7, 'h': 8 };

function _getBoard() { return document.querySelector('wc-chess-board') || document.querySelector('.board') || document.querySelector('chess-board'); }

window.chessHelperStreamerState = {
    arrows: {},
    superMode: null,
    softMistakes: null,
    sacFinder: null,
    moveLab: null,
    classLab: null,
    fen: '',
};

let _streamerSyncTimer = null;
let _streamerPollTimer = null;
let _streamerResizeObserver = null;
let _streamerLastGeomSig = '';
let _streamerGeomHandler = null;

function getBoardScreenMetrics() {
    const board = _getBoard();
    if (!board || !board.isConnected) return null;
    const rect = board.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return null;
    const borderX = Math.max(0, (window.outerWidth - window.innerWidth) / 2);
    const chromeTop = Math.max(0, window.outerHeight - window.innerHeight - borderX);
    return {
        x: Math.round(window.screenX + borderX + rect.left),
        y: Math.round(window.screenY + chromeTop + rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        flipped: board.classList.contains('flipped'),
    };
}

function sendStreamerPayload() {
    if (!window.chessHelper?.streamerProof || window.chessHelper?.accessBlocked) return;
    if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;
    const metrics = getBoardScreenMetrics();
    const fen = window.chessHelperEngine?.getFEN ? (window.chessHelperEngine.getFEN() || '') : (window.chessHelperStreamerState.fen || '');
    window.chessHelperStreamerState.fen = fen;
    const visible = !document.hidden && window.chessHelper.masterToggle !== false && Boolean(metrics);
    const payload = {
        enabled: true,
        visible,
        tabHidden: Boolean(document.hidden),
        masterToggle: window.chessHelper.masterToggle !== false,
        fen,
        myColor: window.chessHelperEngine?.getMyColor ? window.chessHelperEngine.getMyColor() : (metrics?.flipped ? 'b' : 'w'),
        flipped: Boolean(metrics?.flipped),
        boardBounds: metrics ? { x: metrics.x, y: metrics.y, width: metrics.width, height: metrics.height } : null,
        arrows: { ...window.chessHelperStreamerState.arrows },
        arrowShow: {
            d15: Boolean(window.chessHelper.arrows?.d15?.show),
            d10: Boolean(window.chessHelper.arrows?.d10?.show),
            d5: Boolean(window.chessHelper.arrows?.d5?.show),
        },
        superMode: window.chessHelperStreamerState.superMode || null,
        softMistakes: window.chessHelperStreamerState.softMistakes || null,
        sacFinder: window.chessHelperStreamerState.sacFinder || null,
        moveLab: window.chessHelperStreamerState.moveLab || null,
        classLab: window.chessHelperStreamerState.classLab || null,
        updatedAt: Date.now(),
    };
    try {
        chrome.runtime.sendMessage({ type: 'STREAMER_SYNC', state: payload }, (res) => {
            void chrome.runtime.lastError;
            const badge = uiEl('ch-streamer-bridge-badge');
            if (badge && window.chessHelper?.streamerProof) {
                badge.style.color = (res?.connected || res?.ok) ? '#4ade80' : '#f59e0b';
                badge.textContent = (res?.connected || res?.ok) ? '· Connected' : '· Companion offline';
            }
        });
    } catch (_) {}
}

window.syncStreamerCompanion = function (immediate = false) {
    if (!window.chessHelper?.streamerProof || window.chessHelper?.accessBlocked) return;
    if (immediate) {
        if (_streamerSyncTimer) { clearTimeout(_streamerSyncTimer); _streamerSyncTimer = null; }
        sendStreamerPayload();
        return;
    }
    if (_streamerSyncTimer) return;
    _streamerSyncTimer = setTimeout(() => {
        _streamerSyncTimer = null;
        sendStreamerPayload();
    }, 35);
};

function startStreamerProofWatcher() {
    stopStreamerProofWatcher();
    const checkGeom = () => {
        if (!window.chessHelper?.streamerProof || window.chessHelper?.accessBlocked || document.hidden) return;
        const m = getBoardScreenMetrics();
        const sig = m ? `${m.x},${m.y},${m.width},${m.height},${m.flipped}` : 'none';
        if (sig !== _streamerLastGeomSig) {
            _streamerLastGeomSig = sig;
            window.syncStreamerCompanion(true);
        }
    };
    _streamerGeomHandler = checkGeom;
    _streamerPollTimer = setInterval(checkGeom, 250);
    const board = _getBoard();
    if (board && typeof ResizeObserver === 'function') {
        _streamerResizeObserver = new ResizeObserver(() => window.syncStreamerCompanion(false));
        _streamerResizeObserver.observe(board);
    }
    window.addEventListener('resize', checkGeom);
    window.addEventListener('scroll', checkGeom, { passive: true });
}

function stopStreamerProofWatcher() {
    if (_streamerSyncTimer) { clearTimeout(_streamerSyncTimer); _streamerSyncTimer = null; }
    if (_streamerPollTimer) { clearInterval(_streamerPollTimer); _streamerPollTimer = null; }
    if (_streamerResizeObserver) { _streamerResizeObserver.disconnect(); _streamerResizeObserver = null; }
    if (_streamerGeomHandler) {
        window.removeEventListener('resize', _streamerGeomHandler);
        window.removeEventListener('scroll', _streamerGeomHandler);
        _streamerGeomHandler = null;
    }
    _streamerLastGeomSig = '';
}

function clearAllArrowsDomOnly() {
    if (boardArrowsLayer) boardArrowsLayer.replaceChildren();
}

window.clearArrow = function (key) {
    if (window.chessHelperStreamerState?.arrows?.[key]) {
        delete window.chessHelperStreamerState.arrows[key];
        window.syncStreamerCompanion();
    }
    if (boardArrowsLayer) {
        boardArrowsLayer.querySelectorAll(`.ch-arrow-svg-${key}, .ch-highlight-${key}`).forEach(el => el.remove());
    }
};

window.clearAllArrows = function () {
    if (window.chessHelperStreamerState && Object.keys(window.chessHelperStreamerState.arrows).length) {
        window.chessHelperStreamerState.arrows = {};
        window.syncStreamerCompanion();
    }
    clearAllArrowsDomOnly();
};

window.drawArrow = function (key, move) {
    if (boardArrowsLayer) {
        boardArrowsLayer.querySelectorAll(`.ch-arrow-svg-${key}, .ch-highlight-${key}`).forEach(el => el.remove());
    }
    if (!move || window.chessHelper?.accessBlocked) {
        if (window.chessHelperStreamerState?.arrows?.[key]) {
            delete window.chessHelperStreamerState.arrows[key];
            window.syncStreamerCompanion();
        }
        return;
    }
    if (window.chessHelperStreamerState) {
        window.chessHelperStreamerState.arrows[key] = move;
        window.syncStreamerCompanion();
    }
    if (window.chessHelper?.streamerProof) {
        clearAllArrowsDomOnly();
        return;
    }
    const board = _getBoard();
    if (!board) return;
    const overlay = ensureBoardOverlay(board);
    if (!overlay?.arrowsLayer) return;

    const cfg = ARROW_CONFIG[key] || ARROW_CONFIG.d15;
    const startSq = move.substring(0, 2);
    const endSq = move.substring(2, 4);
    const isFlipped = board.classList.contains('flipped');

    const mkHL = (sq, color) => {
        const col = _colToNum[sq[0]];
        const row = parseInt(sq[1], 10);
        if (!col || Number.isNaN(row)) return;
        const leftPct = (isFlipped ? 8 - col : col - 1) * 12.5;
        const topPct = (isFlipped ? row - 1 : 8 - row) * 12.5;
        const div = document.createElement('div');
        div.className = `ch-highlight ch-highlight-${key}`;
        div.style.left = `${leftPct}%`;
        div.style.top = `${topPct}%`;
        div.style.backgroundColor = color;
        overlay.arrowsLayer.appendChild(div);
    };
    mkHL(startSq, cfg.hlStart);
    mkHL(endSq, cfg.hlEnd);

    const getCenter = (sq) => {
        const col = _colToNum[sq[0]];
        const row = parseInt(sq[1], 10);
        if (!col || Number.isNaN(row)) return null;
        const size = 12.5, half = 6.25;
        let x, y;
        if (!isFlipped) { x = (col - 1) * size + half; y = (8 - row) * size + half; }
        else { x = (8 - col) * size + half; y = (row - 1) * size + half; }
        return { x, y };
    };

    const s = getCenter(startSq);
    const e = getCenter(endSq);
    if (!s || !e) return;

    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 100 100');
    svg.classList.add('ch-arrow-svg', `ch-arrow-svg-${key}`);

    const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    line.setAttribute('x1', s.x); line.setAttribute('y1', s.y);
    line.setAttribute('x2', e.x); line.setAttribute('y2', e.y);
    line.classList.add('ch-arrow-line');
    line.setAttribute('stroke', cfg.stroke);
    line.style.animation = `dash ${cfg.speed}s linear infinite`;

    const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    circle.setAttribute('cx', e.x); circle.setAttribute('cy', e.y);
    circle.setAttribute('r', '2.2');
    circle.setAttribute('fill', cfg.stroke);

    svg.appendChild(line);
    svg.appendChild(circle);
    overlay.arrowsLayer.appendChild(svg);
};

window.drawDottedMove = function (move, source = 'engine') {
    const key = source === 'database' ? 'database' : 'd15';
    window.drawArrow(key, move);
};
window.clearDottedMove = function () { window.clearAllArrows(); };

if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', initUI); } else { initUI(); }
