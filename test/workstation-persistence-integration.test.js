import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const [app, worker, state] = await Promise.all([
  readFile(new URL('../public/app.js', import.meta.url), 'utf8'),
  readFile(new URL('../public/sw.js', import.meta.url), 'utf8'),
  readFile(new URL('../public/workstation-state.js', import.meta.url), 'utf8')
]);

test('refresh restores the selected NSE symbol even without a valid candle snapshot', () => {
  assert.match(app, /snapshot\?\.symbol \|\| workstationState\?\.symbol/);
  assert.match(app, /void selectSymbol\(symbol\)/);
  assert.match(app, /Cached candles are display-only/);
});

test('chart timeframe and research overlays are restored and persisted', () => {
  assert.match(app, /let chartInterval = workstationState\?\.chartInterval/);
  assert.match(app, /chartIndicatorVisibility = \{[\s\S]*workstationState\?\.indicators/);
  assert.match(app, /input\.checked = Boolean\(chartIndicatorVisibility\[key\]\)/);
  assert.match(app, /saveWorkstationState\(\)/);
  assert.match(state, /VALID_INTERVALS/);
});

test('chart viewport state is saved after wheel, pinch, drag and reset gestures', () => {
  assert.match(app, /zoomAt\(chartZoom\*factor,event\.clientX\); saveWorkstationState\(\)/);
  assert.match(app, /zoomAt\(requested,centerX\);\s*saveWorkstationState\(\)/);
  assert.match(app, /renderChartViewport\(true\); saveWorkstationState\(\)/);
  assert.match(app, /resetChartViewport\(\);chartGestureActive=false;renderChartViewport\(true\);saveWorkstationState\(\)/);
});

test('service worker fetches the versioned preference module in its shell cache', () => {
  assert.match(worker, /upgrade-ai-pro-shell-v66/);
  assert.ok(worker.includes('/workstation-state.js'));
  assert.ok(worker.includes('/entry-alerts.js'));
});
