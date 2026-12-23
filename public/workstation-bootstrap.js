// Independent mobile-workstation bootstrap. This module deliberately has no imports,
// so stock discovery and journal diagnostics still run if the larger chart module fails.
const byId = id => document.getElementById(id);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
let searchTimer = null;
let searchSequence = 0;
let journalBusy = false;

function showSearchMessage(message, status = 'stale') {
  const node = byId('fno-search-results');
  const label = byId('fno-search-status');
  if (label) label.textContent = message;
  if (node) {
    node.replaceChildren();
    const note = document.createElement('div');
    note.className = 'empty-inline';
    note.textContent = message;
    node.append(note);
  }
}

function renderSearch(payload) {
  const node = byId('fno-search-results');
  const label = byId('fno-search-status');
  const input = byId('fno-search-input');
  if (!node || !label || !input) return;
  const rows = Array.isArray(payload.results) ? payload.results : [];
  node.replaceChildren();
  label.textContent = rows.length + ' MATCHES · ' + (payload.universeCount || 0) + ' OFFICIAL UNDERLYINGS';
  if (!rows.length) {
    const note = document.createElement('div');
    note.className = 'empty-inline';
    note.textContent = 'No matching active NSE F&O underlying found in the official FYERS master.';
    node.append(note);
    return;
  }
  for (const item of rows) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'fno-search-result';
    const name = document.createElement('strong');
    name.textContent = String(item.name || item.underlying || item.symbol || 'NSE STOCK');
    const symbol = document.createElement('small');
    symbol.textContent = String(item.symbol || '') + ' · OFFICIAL F&O MASTER';
    button.append(name, symbol);
    button.addEventListener('click', () => {
      const selected = String(item.symbol || item.underlying || '').trim();
      input.value = selected.replace(/^NSE:/, '').replace(/-EQ$/, '');
      const note = document.createElement('div');
      note.className = 'empty-inline';
      note.textContent = 'Selected ' + selected + ' · requesting verified chart and option chain…';
      node.replaceChildren(note);
      window.dispatchEvent(new CustomEvent('upgrade-ai-pro:select-symbol', { detail: { symbol: selected } }));
    });
    node.append(button);
  }
}

async function loadSearch() {
  const input = byId('fno-search-input');
  if (!input) return;
  const query = input.value.trim();
  const sequence = ++searchSequence;
  const node = byId('fno-search-results');
  const label = byId('fno-search-status');
  if (!query) {
    if (node) node.replaceChildren();
    if (label) label.textContent = 'TYPE A STOCK SYMBOL OR COMPANY NAME';
    return;
  }
  if (query.length === 1) {
    if (node) node.replaceChildren();
    if (label) label.textContent = 'TYPE ONE MORE CHARACTER';
    return;
  }
  if (label) label.textContent = 'SEARCHING OFFICIAL FYERS F&O MASTER…';
  try {
    const response = await fetch('/api/fno/search' + (query ? '?q=' + encodeURIComponent(query) : ''), {
      cache: 'no-store', credentials: 'same-origin', headers: { accept: 'application/json' }
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.reason || payload.status || 'F&O SEARCH HTTP ' + response.status);
    if (sequence !== searchSequence || input.value.trim() !== query) return;
    renderSearch(payload);
  } catch (error) {
    if (sequence !== searchSequence || input.value.trim() !== query) return;
    showSearchMessage(String(error.message || 'F&O search unavailable') + ' · RETRY');
  }
}

function renderJournalState(payload) {
  const panel = byId('paper-journal-panel');
  if (!panel) return;
  if (window.__upgradeAiProAppReady && payload.status === 'PAPER_JOURNAL_READY') return;
  panel.replaceChildren();
  const heading = document.createElement('strong');
  heading.textContent = 'MANUAL FYERS TRADE JOURNAL · PENDING';
  panel.append(heading);
  const line = document.createElement('div');
  line.textContent = 'STATUS · ' + String(payload.status || 'UNKNOWN');
  panel.append(line);
  const journal = payload.journal;
  if (journal?.ready) {
    const trades = Array.isArray(journal.trades) ? journal.trades : [];
    const summary = document.createElement('div');
    summary.textContent = 'LEGACY SIMULATED RECORDS ARE ARCHIVED AND HIDDEN · NO PAPER OR BROKER ORDERS';
    panel.append(summary);
  } else if (payload.status === 'AUTHENTICATION_REQUIRED') {
    const note = document.createElement('div');
    note.textContent = 'This browser needs its FYERS session cookie to view the private paper journal.';
    panel.append(note);
    const link = document.createElement('a');
    link.href = '/api/fyers/login';
    link.className = 'connect';
    link.textContent = 'CONNECT FYERS';
    panel.append(link);
  } else {
    const note = document.createElement('div');
    note.textContent = String(payload.reason || 'Only actual user-confirmed FYERS fills will be recorded. Manual journal implementation is pending.');
    panel.append(note);
  }
}

async function loadJournal() {
  if (journalBusy) return;
  journalBusy = true;
  try {
    const response = await fetch('/api/paper-journal', { cache: 'no-store', credentials: 'same-origin' });
    const payload = await response.json().catch(() => ({}));
    if (response.status === 401) payload.status = 'AUTHENTICATION_REQUIRED';
    if (!response.ok && !payload.status) payload.status = 'HTTP_' + response.status;
    renderJournalState(payload);
  } catch (error) {
    renderJournalState({ status: 'JOURNAL_CHECK_FAILED', reason: String(error.message || error) });
  } finally {
    journalBusy = false;
  }
}

function start() {
  const input = byId('fno-search-input');
  if (!input) return;
  // app.js owns search and chart selection in the normal workstation. Keep
  // this listener only as a fallback when the main application module failed.
  if (!window.__upgradeAiProAppReady) {
    input.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => { void loadSearch(); }, 250);
    });
  }
  void loadJournal();
  window.setInterval(() => { void loadJournal(); }, 10000);
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
else start();
