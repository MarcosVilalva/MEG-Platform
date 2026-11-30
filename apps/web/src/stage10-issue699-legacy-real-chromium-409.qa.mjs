/**
 * Issue #699 / Etapa 10. Chromium REAL + IndexedDB nativo:
 * HTTP 409 permanente => marcador durável => reinício completo =>
 * localStorage perdido => recuperação do IDB => zero PATCH automático.
 *
 * Rede apenas loopback e servidor HTTP inteiramente sintético.
 * Não acessa API, banco de dados, Android instalado ou produção.
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
const { chromium } = await import('playwright').catch(() =>
  import('/opt/nitromeg-browser/node_modules/playwright/index.mjs'));
import { build } from 'esbuild';

assert.equal(process.env.NODE_ENV, 'test', 'G699_BROWSER_QA_ONLY');
assert.equal(process.env.MEG_STAGE10_ISOLATED_PG, '1', 'G699_NO_REAL_DATABASE');
assert.ok(process.cwd().startsWith('/work/') || process.cwd().startsWith('/home/runner/work/'),
  'G699_QA_WORKTREE_REQUIRED');
assert.equal(process.env.G699_LEGACY_BROWSER_QA_ONLY, '1', 'G699_EXPLICIT_QA_APPROVAL_FLAG');

const key = 'meg-financas-state-v4-paid-fixes';
const outboxKey = 'meg-cloud-transaction-outbox-v1';
const markerKey = 'meg-cloud-transaction-outbox-conflict-v1';
const base = { transactions: [], budgets: {}, activityLog: [] };
const testEvent = {
  id: 'g699-browser-legacy-fictitious-event',
  description: 'QA fixture only', amount: 19.62, type: 'expense',
};
const requests = [];
const observedRoutes = [];
const browserMessages = [];
const server = createServer((_request, response) => {
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  response.end('<!doctype html><html lang="pt-BR"><head><title>G699 QA</title></head><body></body></html>');
});
const profile = await mkdtemp(path.join('/tmp', 'g699-legacy-chromium-qa-'));
let browser;
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  const js = await build({
    entryPoints: ['apps/web/src/instant-persistence.js'],
    bundle: true, write: false, format: 'iife', platform: 'browser',
    define: { 'import.meta.env': JSON.stringify({ VITE_API_URL: url }) },
    logLevel: 'silent',
  });
  const bundle = js.outputFiles[0].text;
  assert.match(bundle, /TRANSACTION_CONFLICT_STORES_DIVERGED/);
  assert.match(bundle, /OPERATION_ID_REUSED/);
  const route = async handler => {
    const req = handler.request();
    const target = new URL(req.url());
    observedRoutes.push(req.method() + " " + target.pathname);
    if (target.pathname === '/app-state' && req.method() === 'GET') {
      return handler.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ revision: 1, state: base }),
      });
    }
    if (target.pathname === '/app-state/transactions' && req.method() === 'PATCH') {
      const body = req.postDataJSON();
      requests.push({ operationId: body.operationId, body });
      return handler.fulfill({
        status: 409, contentType: 'application/json',
        body: JSON.stringify({ error: 'OPERATION_ID_REUSED', retryable: false }),
      });
    }
    throw new Error('G699_QA_UNEXPECTED_NETWORK ' + req.method() + ' ' + target.pathname);
  };
  async function openBrowser() {
    browser = await chromium.launchPersistentContext(profile, {
      headless: true, timeout: 20000,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
    await browser.addInitScript(({ storageKey, initial, baseUrl }) => {
      // The isolated Chromium runner has no default network and reports offline,
      // although the local HTTP test server is reachable. Test the HTTP 409
      // path explicitly, not the offline path.
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
      if (localStorage.getItem(storageKey) === null) {
        localStorage.setItem(storageKey, JSON.stringify(initial));
      }
      sessionStorage.setItem('meg-access-token', 'g699-qa-browser-fake-session');
      window.__qaState = JSON.parse(localStorage.getItem(storageKey));
      window.MEG_APP = {
        getStateRef: () => window.__qaState,
        showToast() {},
        replaceState() {},
      };
      window.MEG_CLOUD = {
        apiUrl: baseUrl, user: { id: 'g699-qa-fictitious' },
        async saveNow() {},
        acceptConfirmedState() {},
      };
    }, { storageKey: key, initial: base, baseUrl: url });
    const page = browser.pages()[0] || await browser.newPage();
    page.on("console", msg => browserMessages.push("console:" + msg.text()));
    page.on("pageerror", err => browserMessages.push("pageerror:" + err.message));
    await page.route('**/app-state*', route);
    await page.route('**/app-state/**', route);
    await page.goto(url);
    await page.addScriptTag({ content: bundle });
    assert.equal(await page.evaluate(() => window.__MEG_INSTANT_PERSISTENCE_INSTALLED__), true);
    return page;
  }
  async function idb(kind) {
    return browser.pages()[0].evaluate(async kind => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('meg-financas-durable-sync', 1);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        return await new Promise((resolve, reject) => {
          const request = db.transaction('pending-outboxes', 'readonly')
            .objectStore('pending-outboxes').get(kind);
          request.onsuccess = () => resolve(request.result?.payload ?? null);
          request.onerror = () => reject(request.error);
        });
      } finally { db.close(); }
    }, kind);
  }
  async function waitForMarker(page, code) {
    await page.waitForFunction(expected =>
      window.MEG_INSTANT_PERSISTENCE?.conflict()?.code === expected, code,
      { timeout: 13000 });
  }

  let page = await openBrowser();
  await page.evaluate(({ storageKey, event }) => {
    const changed = { ...window.__qaState, transactions: [event] };
    window.__qaState = changed;
    localStorage.setItem(storageKey, JSON.stringify(changed));
  }, { storageKey: key, event: testEvent });

  try { await waitForMarker(page, 'OPERATION_ID_REUSED'); } catch (error) {
    console.error('G699_BROWSER_INITIAL_DIAGNOSTIC',JSON.stringify({
      requests, observedRoutes, browserMessages: browserMessages.slice(-10), state: await page.evaluate(() => ({
        outbox: window.MEG_INSTANT_PERSISTENCE?.outbox(),
        conflict: window.MEG_INSTANT_PERSISTENCE?.conflict(),
        pending: window.MEG_INSTANT_PERSISTENCE?.pending(),
        localKeys: Object.keys(localStorage),
        session: sessionStorage.getItem('meg-access-token') ? 'present' : 'absent',
        cloud: { apiUrl: window.MEG_CLOUD?.apiUrl, saveNow: typeof window.MEG_CLOUD?.saveNow },
        online: navigator.onLine,
        storage: window.MEG_INSTANT_PERSISTENCE?.durableStorage?.(),
      })),
    }));
    throw error;
  }
  const pending = await page.evaluate(storageKey =>
    JSON.parse(localStorage.getItem(storageKey)), outboxKey);
  const marker = await page.evaluate(storageKey =>
    JSON.parse(localStorage.getItem(storageKey)), markerKey);
  assert.equal(requests.length, 1);
  assert.equal(marker.operationId, requests[0].operationId);
  assert.equal(marker.operationId, pending.operationId);
  assert.equal(marker.generation, pending.generation);
  assert.deepEqual(await idb('transactions-conflict'), marker);
  assert.equal((await idb('transactions')).operationId, pending.operationId);
  console.log('G699_LEGACY_CHROMIUM_HTTP409_MARKER_INDEXEDDB_COMMIT=PASS');

  await browser.close();
  browser = undefined;
  page = await openBrowser();
  await waitForMarker(page, 'OPERATION_ID_REUSED');
  await page.waitForTimeout(2600);
  assert.equal(requests.length, 1, 'G699_RESTART_AUTOMATIC_REPLAY_NOT_ALLOWED');
  assert.equal((await idb('transactions-conflict')).operationId, pending.operationId);
  console.log('G699_LEGACY_CHROMIUM_PROCESS_RESTART_ZERO_AUTO_PATCH=PASS');

  await page.evaluate(storageKey => localStorage.removeItem(storageKey), markerKey);
  await browser.close();
  browser = undefined;
  page = await openBrowser();
  await waitForMarker(page, 'OPERATION_ID_REUSED');
  const restored = await page.evaluate(storageKey =>
    JSON.parse(localStorage.getItem(storageKey)), markerKey);
  assert.equal(restored.operationId, pending.operationId);
  await page.waitForTimeout(2600);
  assert.equal(requests.length, 1, 'G699_LOST_LOCAL_MARKER_REPLAYED');
  console.log('G699_LEGACY_CHROMIUM_RECOVERS_MARKER_FROM_REAL_INDEXEDDB=PASS');

  // Only an explicit human-triggered retry may send another PATCH.
  const manualResult = await page.evaluate(() =>
    window.MEG_INSTANT_PERSISTENCE.retryBlocked());
  assert.equal(manualResult, false);
  assert.equal(requests.length, 2, 'G699_EXPLICIT_RETRY_NOT_SINGLE');
  assert.equal(requests[1].operationId, pending.operationId);
  assert.equal((await idb('transactions-conflict')).operationId, pending.operationId);
  console.log('G699_LEGACY_CHROMIUM_EXPLICIT_RETRY_ONLY_SAME_ID_AND_REPARK=PASS');

  await page.evaluate(storageKey => {
    const marker = JSON.parse(localStorage.getItem(storageKey));
    localStorage.setItem(storageKey, JSON.stringify({
      ...marker, code: 'OPERATION_ID_REUSED_TAMPERED_QA',
    }));
  }, markerKey);
  await browser.close();
  browser = undefined;
  page = await openBrowser();
  await waitForMarker(page, 'TRANSACTION_CONFLICT_STORES_DIVERGED');
  await page.waitForTimeout(2600);
  assert.equal(requests.length, 2);
  assert.equal((await idb('transactions-conflict')).code, 'OPERATION_ID_REUSED');
  console.log('G699_LEGACY_CHROMIUM_DIVERGENT_MARKERS_FAIL_CLOSED=PASS');

  console.log('G699_LEGACY_CHROMIUM_REAL_INDEXEDDB_CONFLICT_GATE=PASS');
} finally {
  try { await browser?.close(); } catch {}
  await new Promise(resolve => server.close(resolve));
  await rm(profile, { recursive: true, force: true });
}
