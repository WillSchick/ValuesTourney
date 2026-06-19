'use strict';

/* ============================================================
   GLICKO-1 RATING ALGORITHM
   ============================================================ */
const GQ = Math.log(10) / 400;

function glickoG(rd) {
  return 1 / Math.sqrt(1 + (3 * GQ * GQ * rd * rd) / (Math.PI * Math.PI));
}

function glickoE(r, rj, rdj) {
  return 1 / (1 + Math.pow(10, -glickoG(rdj) * (r - rj) / 400));
}

function glickoUpdate(player, opponent, score) {
  const g   = glickoG(opponent.rd);
  const E   = glickoE(player.rating, opponent.rating, opponent.rd);
  const d2  = 1 / (GQ * GQ * g * g * E * (1 - E));
  const rd2 = player.rd * player.rd;
  const newR  = player.rating + (GQ / (1 / rd2 + 1 / d2)) * g * (score - E);
  const newRD = Math.sqrt(1 / (1 / rd2 + 1 / d2));
  return {
    rating: Math.round(newR * 10) / 10,
    rd: Math.max(30, Math.round(newRD * 10) / 10),
  };
}

/* ============================================================
   MATCHUP GENERATION — Swiss-style
   Sorts values by current rating, shuffles within groups of 4
   so similar-rated values compete while adding some variety.
   ============================================================ */
function makeMatchups(values) {
  const sorted = [...values].sort((a, b) => b.rating - a.rating);

  // If odd count, the middle-ranked value gets a bye this round
  const active = [...sorted];
  if (active.length % 2 === 1) {
    const byeIdx = Math.floor(active.length / 2);
    active.splice(byeIdx, 1);
  }

  const pairs = [];
  for (let i = 0; i < active.length; i += 4) {
    const group = active.slice(i, Math.min(i + 4, active.length));
    // Fisher-Yates shuffle within group
    for (let j = group.length - 1; j > 0; j--) {
      const k = Math.floor(Math.random() * (j + 1));
      [group[j], group[k]] = [group[k], group[j]];
    }
    for (let j = 0; j + 1 < group.length; j += 2) {
      pairs.push([group[j].id, group[j + 1].id]);
    }
  }

  // Shuffle the matchup order for variety within the round
  for (let i = pairs.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pairs[i], pairs[j]] = [pairs[j], pairs[i]];
  }

  return pairs;
}

/* ============================================================
   STATE
   ============================================================ */
const STORAGE_KEY  = 'values-tournament-v1';
const SEED_RATINGS = [1000, 1250, 1500, 1750, 2000]; // maps score 1-5 to Glicko rating
const SEED_RD      = 260;  // tighter confidence after seeding

let state = null;
let _baseValues = null; // cached from values.json

function createFreshState(baseValues) {
  return {
    phase:    'home',
    values:   baseValues.map(v => ({ ...v, rating: 1500, rd: 350 })),
    seedIdx:  0,
    seeded:   false,
    seedMap:  {},    // valueId -> score (1-5) for displaying previous rating
    round:    0,
    matchups: [],    // [[id1, id2], ...]
    mIdx:     0,
    history:  [],    // [{ w: winnerId, l: loserId, r: round, t: timestamp }]
  };
}

function loadStoredState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

function persist() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); }
  catch (e) { console.error('Save failed:', e); }
}

function setState(updater) {
  state = typeof updater === 'function' ? updater(state) : { ...state, ...updater };
  persist();
  render();
}

/* ============================================================
   ACTIONS — SEEDING
   ============================================================ */
function doSeed(score) {
  setState(prev => {
    const value     = prev.values[prev.seedIdx];
    const newValues = prev.values.map((v, i) =>
      i === prev.seedIdx ? { ...v, rating: SEED_RATINGS[score - 1], rd: SEED_RD } : v
    );
    const newSeedMap = { ...prev.seedMap, [value.id]: score };
    const nextIdx    = prev.seedIdx + 1;

    if (nextIdx >= newValues.length) {
      const matchups = makeMatchups(newValues);
      return {
        ...prev, values: newValues, seedMap: newSeedMap,
        seedIdx: nextIdx, seeded: true,
        phase: 'tournament', round: 1, matchups, mIdx: 0,
      };
    }
    return { ...prev, values: newValues, seedMap: newSeedMap, seedIdx: nextIdx };
  });
}

function skipSeed() {
  setState(prev => {
    const nextIdx = prev.seedIdx + 1;
    if (nextIdx >= prev.values.length) {
      const matchups = makeMatchups(prev.values);
      return { ...prev, seedIdx: nextIdx, seeded: true, phase: 'tournament', round: 1, matchups, mIdx: 0 };
    }
    return { ...prev, seedIdx: nextIdx };
  });
}

function backSeed() {
  setState(prev => ({ ...prev, seedIdx: Math.max(0, prev.seedIdx - 1) }));
}

function skipAllSeeding() {
  setState(prev => ({
    ...prev, seeded: true,
    phase: 'tournament', round: 1,
    matchups: makeMatchups(prev.values), mIdx: 0,
  }));
}

/* ============================================================
   ACTIONS — TOURNAMENT
   ============================================================ */
function pickWinner(winnerId, loserId) {
  setState(prev => {
    const winner = prev.values.find(v => v.id === winnerId);
    const loser  = prev.values.find(v => v.id === loserId);
    if (!winner || !loser) return prev;

    const wu = glickoUpdate(winner, loser, 1);
    const lu = glickoUpdate(loser,  winner, 0);

    const values  = prev.values.map(v =>
      v.id === winnerId ? { ...v, ...wu } :
      v.id === loserId  ? { ...v, ...lu } : v
    );
    const nextIdx = prev.mIdx + 1;
    const done    = nextIdx >= prev.matchups.length;

    return {
      ...prev, values, mIdx: nextIdx,
      phase:   done ? 'results' : 'tournament',
      history: [...prev.history, { w: winnerId, l: loserId, r: prev.round, t: Date.now() }],
    };
  });
}

function skipTournMatch() {
  setState(prev => {
    const nextIdx = prev.mIdx + 1;
    return { ...prev, mIdx: nextIdx, phase: nextIdx >= prev.matchups.length ? 'results' : 'tournament' };
  });
}

function startNewRound() {
  setState(prev => ({
    ...prev, phase: 'tournament',
    round: prev.round + 1,
    matchups: makeMatchups(prev.values),
    mIdx: 0,
  }));
}

/* ============================================================
   ACTIONS — SETTINGS
   ============================================================ */
function addCustomValue(name, description) {
  setState(prev => ({
    ...prev,
    values: [
      ...prev.values,
      { id: `custom-${Date.now()}`, name, description, isCustom: true, rating: 1500, rd: 350 },
    ],
  }));
}

function removeValue(id) {
  setState(prev => ({
    ...prev,
    values:   prev.values.filter(v => v.id !== id),
    matchups: [],
    mIdx:     0,
  }));
}

function exportData() {
  const payload = JSON.stringify({ version: '1.0', exportDate: new Date().toISOString(), ...state }, null, 2);
  const url = URL.createObjectURL(new Blob([payload], { type: 'application/json' }));
  const a   = Object.assign(document.createElement('a'), {
    href:     url,
    download: `values-tournament-${new Date().toISOString().slice(0, 10)}.json`,
  });
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function importData(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = e => {
    try {
      const data = JSON.parse(e.target.result);
      if (!Array.isArray(data.values)) { alert('Invalid export file — could not find a values array.'); return; }
      state = { ...createFreshState([]), ...data, phase: data.phase || 'results' };
      if (!state.seedMap) state.seedMap = {};
      persist();
      render();
    } catch { alert('Could not parse file. Make sure it is a valid Values Tournament export.'); }
  };
  reader.readAsText(file);
}

async function resetAll() {
  if (!window.confirm('Reset all progress?\n\nThis will erase all ratings, match history, and custom values.\nThis cannot be undone.')) return;
  const baseValues = await fetchBaseValues();
  state = createFreshState(baseValues.length > 0 ? baseValues : state.values.filter(v => !v.isCustom).map(v => ({
    id: v.id, name: v.name, description: v.description,
  })));
  persist();
  render();
}

/* ============================================================
   RENDER HELPERS
   ============================================================ */
function setMain(html) {
  document.getElementById('main').innerHTML = html;
}

// Basic HTML escaping to prevent XSS in user-supplied content
function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/* ============================================================
   RENDER — HEADER
   ============================================================ */
function renderHeader() {
  const lbl = document.getElementById('settings-label');
  if (lbl) lbl.textContent = state.phase === 'settings' ? 'Close' : 'Settings';
}

/* ============================================================
   RENDER — HOME
   ============================================================ */
function renderHome() {
  const { seeded, round, matchups, mIdx, history, values, seedIdx } = state;
  const inProgress = seeded && matchups.length > 0 && mIdx < matchups.length;
  const roundDone  = seeded && matchups.length > 0 && mIdx >= matchups.length;
  const hasHistory = history.length > 0;

  let actions = '';

  if (!seeded) {
    actions = `
      <button class="home-btn primary" data-action="start-seeding">
        <div class="home-btn-title">🌱 Start with Seeding</div>
        <div class="home-btn-sub">Rate each of the ${values.length} values 1–5 for better starting matchups</div>
      </button>
      <button class="home-btn" data-action="skip-seeding">
        <div class="home-btn-title">⚔️ Jump to Tournament</div>
        <div class="home-btn-sub">Go straight to head-to-head matchups</div>
      </button>
    `;
  } else if (inProgress) {
    actions = `
      <button class="home-btn primary" data-action="go-tournament">
        <div class="home-btn-title">▶ Resume Round ${round}</div>
        <div class="home-btn-sub">${mIdx} of ${matchups.length} matchups complete</div>
      </button>
      ${hasHistory ? `<button class="home-btn" data-action="go-results"><div class="home-btn-title">🏆 View Current Rankings</div></button>` : ''}
    `;
  } else if (roundDone || (seeded && matchups.length === 0)) {
    actions = `
      <button class="home-btn primary" data-action="new-round">
        <div class="home-btn-title">⚔️ Start Round ${round + 1}</div>
        <div class="home-btn-sub">Another full round of head-to-head comparisons</div>
      </button>
      ${hasHistory ? `<button class="home-btn" data-action="go-results"><div class="home-btn-title">🏆 View Your Rankings</div></button>` : ''}
    `;
  }

  const hasProgress = hasHistory || seedIdx > 0;
  const badge = hasProgress
    ? `<div class="home-badge">Round ${round} · ${history.length} matches · ${values.length} values</div>`
    : '';

  const footer = !hasProgress ? `
    <p class="home-footer">
      Based on Acceptance and Commitment Therapy (ACT) values clarification.<br>
      Ratings are tracked with the Glicko algorithm — your rankings improve in accuracy with every round.
    </p>` : '';

  setMain(`
    <div class="screen fade-in">
      <div class="home-hero">
        <span class="home-icon">⚜</span>
        <h1 class="home-title">Values Tournament</h1>
        <p class="home-sub">Discover what truly matters to you through head-to-head comparisons</p>
        ${badge}
      </div>
      <div class="home-actions">${actions}</div>
      ${footer}
    </div>
  `);
}

/* ============================================================
   RENDER — SEEDING
   ============================================================ */
function renderSeeding() {
  const { values, seedIdx, seedMap } = state;

  if (seedIdx >= values.length) {
    setTimeout(() => setState({ phase: 'tournament' }), 0);
    return;
  }

  const cur       = values[seedIdx];
  const pct       = (seedIdx / values.length) * 100;
  const prevScore = seedMap[cur.id];

  const prevNote = prevScore
    ? `<div class="seed-already-rated">Prev: <span>${'★'.repeat(prevScore)}${'☆'.repeat(5 - prevScore)}</span></div>`
    : '';

  const labels = ['Not for me', 'Somewhat', 'Moderate', 'Important', 'Essential'];

  const btns = [1, 2, 3, 4, 5].map(n => `
    <button class="seed-btn seed-btn-${n}${prevScore === n ? ' active' : ''}"
      data-action="seed-rate" data-score="${n}" title="${labels[n - 1]}">${n}
    </button>
  `).join('');

  setMain(`
    <div class="screen fade-in" style="max-width:520px;margin:0 auto">
      <div class="progress-wrap">
        <div class="progress-meta">
          <strong>Seeding Phase</strong>
          <span>${seedIdx} of ${values.length}</span>
        </div>
        <div class="progress-track">
          <div class="progress-fill indigo" style="width:${pct}%"></div>
        </div>
      </div>

      <div class="card seed-card fade-in">
        <p class="seed-eyebrow">How important is this value to you?</p>
        <h2 class="seed-value-name">${esc(cur.name)}</h2>
        <p class="seed-value-desc">${esc(cur.description)}</p>
        ${prevNote}
      </div>

      <div class="seed-rating-row">${btns}</div>
      <div class="seed-scale">
        <span>Not important</span>
        <span>Very important</span>
      </div>

      <div class="seed-nav">
        <button class="btn-text" data-action="seed-back"${seedIdx === 0 ? ' disabled' : ''}>← Back</button>
        <button class="btn-text" data-action="skip-all-seeding" style="font-size:12px;color:var(--text-dim)">Skip all seeding</button>
        <button class="btn-text" data-action="seed-skip">Skip →</button>
      </div>
      <p class="seed-hint">Press 1 – 5 to rate &nbsp;·&nbsp; ← → to navigate</p>
    </div>
  `);
}

/* ============================================================
   RENDER — TOURNAMENT
   ============================================================ */
function renderTournament() {
  const { matchups, mIdx, values, round } = state;

  if (mIdx >= matchups.length) {
    setTimeout(() => setState({ phase: 'results' }), 0);
    return;
  }

  const [id1, id2] = matchups[mIdx];
  const v1 = values.find(v => v.id === id1);
  const v2 = values.find(v => v.id === id2);

  // A value may have been removed since the matchup was generated
  if (!v1 || !v2) {
    setTimeout(() => skipTournMatch(), 0);
    return;
  }

  const pct = (mIdx / matchups.length) * 100;

  setMain(`
    <div class="screen fade-in" style="max-width:680px;margin:0 auto">
      <div class="progress-wrap">
        <div class="progress-meta">
          <strong>Round ${round}</strong>
          <span>${mIdx} of ${matchups.length}</span>
        </div>
        <div class="progress-track">
          <div class="progress-fill gold" style="width:${pct}%"></div>
        </div>
      </div>

      <p class="tournament-question">Which value matters more to you right now?</p>

      <div class="match-row">
        <button class="match-card"
          data-action="pick-winner" data-winner="${id1}" data-loser="${id2}">
          <div class="match-card-key">Press 1</div>
          <div class="match-card-name">${esc(v1.name)}</div>
          <div class="match-card-desc">${esc(v1.description)}</div>
        </button>

        <div class="match-vs">
          <div class="match-vs-inner">VS</div>
        </div>

        <button class="match-card"
          data-action="pick-winner" data-winner="${id2}" data-loser="${id1}">
          <div class="match-card-key">Press 2</div>
          <div class="match-card-name">${esc(v2.name)}</div>
          <div class="match-card-desc">${esc(v2.description)}</div>
        </button>
      </div>

      <div class="tournament-footer">
        <span class="tournament-hint">← 1 &nbsp;·&nbsp; 2 →</span>
        <button class="btn btn-ghost" data-action="skip-match" style="padding:8px 18px;font-size:13px">Skip</button>
        <span class="tournament-hint">S to skip</span>
      </div>
    </div>
  `);
}

/* ============================================================
   RENDER — RESULTS
   ============================================================ */
function renderResults() {
  const { values, history, round } = state;
  const ranked = [...values].sort((a, b) => b.rating - a.rating);

  function rankClass(n) {
    if (n === 1) return 'top1';
    if (n === 2) return 'top2';
    if (n === 3) return 'top3';
    if (n <= 5)  return 'top5';
    if (n <= 10) return 'top10';
    return 'rest';
  }
  function rankIcon(n) {
    if (n === 1) return '<span class="rank-medal">🥇</span>';
    if (n === 2) return '<span class="rank-medal">🥈</span>';
    if (n === 3) return '<span class="rank-medal">🥉</span>';
    if (n <= 5)  return '<span class="rank-medal" style="font-size:20px">⭐</span>';
    return `<span class="rank-num">#${n}</span>`;
  }

  function renderItem(v, rank, showDesc = true) {
    return `
      <div class="rank-item ${rankClass(rank)}">
        ${rankIcon(rank)}
        <div class="rank-body">
          <div class="rank-name">${esc(v.name)}</div>
          ${showDesc ? `<div class="rank-desc">${esc(v.description)}</div>` : ''}
        </div>
        <div class="rank-score">
          <div class="rank-rating">${Math.round(v.rating)}</div>
          <div class="rank-rd">±${Math.round(v.rd)}</div>
        </div>
      </div>`;
  }

  const top5Items  = ranked.slice(0, 5).map((v, i) => renderItem(v, i + 1)).join('');
  const next5Items = ranked.slice(5, 10).map((v, i) => renderItem(v, i + 6)).join('');
  const restItems  = ranked.slice(10).map((v, i) => renderItem(v, i + 11, false)).join('');

  const next5Sec = next5Items ? `
    <div class="results-section">
      <div class="results-section-label silver">Important Values &mdash; 6 to 10</div>
      ${next5Items}
    </div>` : '';

  const restSec = restItems ? `
    <div class="results-section">
      <button class="show-all-btn" id="toggle-rest">
        ▾ Show all ${ranked.length} values
      </button>
      <div id="rest-list" hidden>${restItems}</div>
    </div>` : '';

  setMain(`
    <div class="screen fade-in" style="max-width:620px;margin:0 auto">
      <div class="results-header">
        <span class="results-icon">🏆</span>
        <h2 class="results-title">Your Values, Ranked</h2>
        <p class="results-meta">Round ${round} &nbsp;·&nbsp; ${history.length} total matches</p>
      </div>

      <div class="results-section">
        <div class="results-section-label gold">Core Values &mdash; Top 5</div>
        ${top5Items}
      </div>

      ${next5Sec}
      ${restSec}

      <div class="results-actions">
        <button class="btn btn-primary btn-lg" data-action="new-round">⚔️ New Round</button>
        <button class="btn btn-ghost btn-lg" data-action="go-home">🏠 Home</button>
      </div>
    </div>
  `);

  const toggleBtn = document.getElementById('toggle-rest');
  if (toggleBtn) {
    toggleBtn.addEventListener('click', () => {
      const list    = document.getElementById('rest-list');
      const visible = !list.hidden;
      list.hidden        = visible;
      toggleBtn.textContent = visible
        ? `▾ Show all ${ranked.length} values`
        : `▴ Collapse`;
    });
  }
}

/* ============================================================
   RENDER — SETTINGS
   ============================================================ */
function renderSettings() {
  const customValues = state.values.filter(v => v.isCustom);

  const customList = customValues.length
    ? customValues.map(v => `
        <div class="custom-value-item">
          <div class="custom-value-info">
            <div class="custom-value-name">${esc(v.name)}</div>
            ${v.description ? `<div class="custom-value-desc">${esc(v.description)}</div>` : ''}
          </div>
          <button class="btn-remove" data-action="remove-value" data-id="${esc(v.id)}">Remove</button>
        </div>`).join('')
    : '<p style="font-size:13px;color:var(--text-dim)">No custom values added yet.</p>';

  setMain(`
    <div class="screen fade-in" style="max-width:520px;margin:0 auto">
      <h2 class="settings-title">Settings</h2>

      <div class="settings-section">
        <div class="settings-section-title">Save &amp; Restore</div>
        <div class="btn-row">
          <button class="btn btn-ghost" data-action="export">↓ Export JSON</button>
          <button class="btn btn-ghost" data-action="import">↑ Import JSON</button>
        </div>
        <p class="settings-note">
          Export saves all ratings, match history, and custom values to a file you can keep or share.
          Import restores a previous session — works across any browser or device.
        </p>
      </div>

      <div class="settings-section">
        <div class="settings-section-title">Add Custom Value</div>
        <input class="input-field" id="new-value-name" type="text"
          placeholder="Value name (e.g. Mindfulness)" maxlength="60" autocomplete="off">
        <input class="input-field" id="new-value-desc" type="text"
          placeholder="Short description (optional)" maxlength="120" autocomplete="off">
        <button class="btn btn-primary" id="btn-add-value">+ Add Value</button>
      </div>

      <div class="settings-section">
        <div class="settings-section-title">Custom Values (${customValues.length})</div>
        <div class="custom-value-list">${customList}</div>
      </div>

      <div class="settings-section danger-section">
        <div class="settings-section-title">Danger Zone</div>
        <p class="danger-desc">
          Erase all ratings, match history, and custom values.
          The value list will reset to the 80 built-in defaults.
        </p>
        <button class="btn btn-danger" data-action="reset">🗑 Reset All Progress</button>
      </div>
    </div>
  `);

  // Settings has its own form logic — attach after render
  const addBtn    = document.getElementById('btn-add-value');
  const nameInput = document.getElementById('new-value-name');
  const descInput = document.getElementById('new-value-desc');

  function tryAdd() {
    const name = nameInput.value.trim();
    if (!name) { nameInput.focus(); return; }
    addCustomValue(name, descInput.value.trim());
    // setState called inside addCustomValue, which re-renders, clearing the inputs
  }

  addBtn.addEventListener('click', tryAdd);
  nameInput.addEventListener('keydown', e => { if (e.key === 'Enter') descInput.focus(); });
  descInput.addEventListener('keydown', e => { if (e.key === 'Enter') tryAdd(); });
}

/* ============================================================
   MAIN RENDER DISPATCHER
   ============================================================ */
function render() {
  renderHeader();
  switch (state.phase) {
    case 'home':       renderHome();       break;
    case 'seeding':    renderSeeding();    break;
    case 'tournament': renderTournament(); break;
    case 'results':    renderResults();    break;
    case 'settings':   renderSettings();   break;
    default:           renderHome();
  }
}

/* ============================================================
   EVENT WIRING
   ============================================================ */
function setupEvents() {

  // ---- Primary click delegation on #main ----
  document.getElementById('main').addEventListener('click', e => {
    const el = e.target.closest('[data-action]');
    if (!el) return;

    switch (el.dataset.action) {
      // Home
      case 'start-seeding':    setState({ phase: 'seeding' });         break;
      case 'skip-seeding':     skipAllSeeding();                        break;
      case 'go-tournament':    setState({ phase: 'tournament' });       break;
      case 'go-results':       setState({ phase: 'results' });          break;
      case 'new-round':        startNewRound();                         break;
      case 'go-home':          setState({ phase: 'home' });             break;

      // Seeding
      case 'seed-rate':        doSeed(parseInt(el.dataset.score));      break;
      case 'seed-skip':        skipSeed();                              break;
      case 'seed-back':        backSeed();                              break;
      case 'skip-all-seeding': skipAllSeeding();                        break;

      // Tournament
      case 'pick-winner':      pickWinner(el.dataset.winner, el.dataset.loser); break;
      case 'skip-match':       skipTournMatch();                        break;

      // Settings
      case 'export':           exportData();                            break;
      case 'import':           document.getElementById('import-input').click(); break;
      case 'remove-value':     removeValue(el.dataset.id);             break;
      case 'reset':            resetAll();                              break;
    }
  });

  // ---- Header ----
  document.getElementById('btn-home').addEventListener('click', () => {
    if (state.phase !== 'home') setState({ phase: 'home' });
  });

  document.getElementById('btn-settings').addEventListener('click', () => {
    setState({ phase: state.phase === 'settings' ? 'home' : 'settings' });
  });

  // ---- Import file picker ----
  document.getElementById('import-input').addEventListener('change', e => {
    importData(e.target.files[0]);
    e.target.value = '';
  });

  // ---- Keyboard shortcuts ----
  document.addEventListener('keydown', e => {
    // Never fire while typing in an input or textarea
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    if (state.phase === 'seeding') {
      if (['1','2','3','4','5'].includes(e.key)) {
        e.preventDefault();
        doSeed(parseInt(e.key));
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        backSeed();
      } else if (e.key === 'ArrowRight' || e.key === 'n') {
        e.preventDefault();
        skipSeed();
      }
    }

    if (state.phase === 'tournament' && state.mIdx < state.matchups.length) {
      const [id1, id2] = state.matchups[state.mIdx];
      if (e.key === '1' || e.key === 'ArrowLeft') {
        e.preventDefault();
        pickWinner(id1, id2);
      } else if (e.key === '2' || e.key === 'ArrowRight') {
        e.preventDefault();
        pickWinner(id2, id1);
      } else if (e.key === 's' || e.key === 'S') {
        e.preventDefault();
        skipTournMatch();
      }
    }
  });
}

/* ============================================================
   INIT — load values.json, then restore or create state
   ============================================================ */
async function fetchBaseValues() {
  if (_baseValues) return _baseValues;
  try {
    const res  = await fetch('./values.json');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    _baseValues = Array.isArray(data.values) ? data.values : [];
    return _baseValues;
  } catch (err) {
    console.error('Could not load values.json:', err);
    return [];
  }
}

async function init() {
  setupEvents();

  const baseValues = await fetchBaseValues();
  const saved      = loadStoredState();

  if (saved && Array.isArray(saved.values) && saved.values.length > 0) {
    state = saved;
    if (!state.seedMap) state.seedMap = {}; // migrate old saves
  } else {
    if (baseValues.length === 0) {
      setMain(`
        <div class="empty-state fade-in">
          <span class="empty-state-icon">⚠️</span>
          <div class="empty-state-title">Could not load values.json</div>
          <p class="empty-state-desc">
            Make sure <code>values.json</code> is in the same folder as <code>index.html</code>,
            and that you are serving the files through a web server — not opening them directly
            from the filesystem. Try: <code>npx serve .</code>
          </p>
        </div>
      `);
      return;
    }
    state = createFreshState(baseValues);
    persist();
  }

  render();
}

init();
