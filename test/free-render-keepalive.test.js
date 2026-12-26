import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { requiresFyersSession } from '../src/api-access.js';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');

test('public keepalive health endpoint is minimal and does not bypass broker auth for private routes', async () => {
  const server = await read('../server.js');
  const health = server.indexOf("url.pathname === '/healthz'");
  const authGate = server.indexOf("if (requiresFyersSession(url.pathname) && !hasFyersSession)");
  assert.ok(health >= 0 && authGate > health, 'health check must be handled before private API auth gate');
  const route = server.slice(health, authGate);
  assert.ok(route.includes("send(res,200,{status:'ok',service:'upgrade-ai-pro'}"));
  const detailedHealth = server.indexOf("url.pathname === '/health'");
  assert.ok(detailedHealth > authGate, 'detailed health route must remain behind the private-route auth gate');
  assert.equal(requiresFyersSession('/health'), true);
  assert.equal(requiresFyersSession('/healthz'), false);
  const response = "send(res,200,{status:'ok',service:'upgrade-ai-pro'})";
  assert.ok(route.includes(response), 'health endpoint must return the expected minimal response');
  assert.doesNotMatch(response, /token|secret|account|marketData|activeSetup/i,
    'keepalive response must not expose broker or account state');
});

test('NSE-session keepalive is staggered between general Render keepalive requests', async () => {
  const workflow = await read('../.github/workflows/live-workstation-keepalive.yml');
  const general = await read('../.github/workflows/render-free-keepalive.yml');
  assert.ok(workflow.includes('LIVE_URL/healthz'));
  assert.ok(workflow.includes('cron: "5,15,25,35,45,55 3-10 * * 1-5"'));
  assert.ok(general.includes('cron: "0,10,20,30,40,50 * * * *"'));
  assert.ok(!workflow.includes('LIVE_URL/health"'));
  assert.ok(workflow.includes('health.status !== "ok"'));
  assert.ok(workflow.includes('health.service !== "upgrade-ai-pro"'));
  assert.doesNotMatch(workflow, /FYERS|token|secret|orders|trade/i);
});

test('Render Free keepalive fails fast on edge 429 and bounds retries for transient server errors', async () => {
  const workflow = await read('../.github/workflows/render-free-keepalive.yml');
  assert.ok(workflow.includes('cron: "0,10,20,30,40,50 * * * *"'));
  assert.ok(workflow.includes('https://upgrade-ai-pro.onrender.com/healthz'));
  assert.ok(workflow.includes('workflow_dispatch:'));
  assert.ok(workflow.includes('timeout-minutes: 5'));
  assert.ok(workflow.includes('for attempt in 1 2 3'));
  assert.ok(workflow.includes('Retry-After'));
  assert.ok(workflow.includes('if [ "$status" = "429" ]; then'));
  assert.ok(workflow.includes('avoid amplifying throttling'));
  assert.ok(workflow.includes('500|502|503|504|000'));
  assert.doesNotMatch(workflow, /429\|500|FYERS|token|secret|orders|trade/i);
  assert.ok(workflow.includes('health.status !== "ok"'));
});

test('Verify runs when a draft PR becomes ready or its base/metadata is edited', async () => {
  const workflow = await read('../.github/workflows/verify.yml');
  const pullRequestConfig = workflow.split('pull_request:')[1]?.split('permissions:')[0] || '';
  assert.ok(pullRequestConfig.includes('branches: [main, "integration/**", "feat/**", "fix/**"]'));
  assert.ok(workflow.includes('types: [opened, synchronize, reopened, ready_for_review, edited]'));
});
