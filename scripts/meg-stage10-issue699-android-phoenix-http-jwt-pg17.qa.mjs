/**
 * G699 P0, QA-only real boundary:
 * Android WebView -> Phoenix writer + real finance/auth clients -> Fastify/JWT -> PostgreSQL 17.
 * The AFTER-COMMIT ACK is discarded exactly once inside the WebView fetch
 * adapter, after receiving the HTTP 201 + JSON from the actual server.
 * Never tests live production, stable APK, or a physical user's device.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { build } from 'esbuild';

const repo = 'MarcosVilalva/MEG-Platform';
const branch = 'refs/heads/stage10/issue699-idempotency-v1-android-qa-20261130';
assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.equal(process.env.GITHUB_REPOSITORY, repo);
assert.equal(process.env.GITHUB_REF, branch);
assert.equal(process.env.NODE_ENV, 'test');
assert.equal(process.env.MEG_STAGE10_ISOLATED_PG, '1');
assert.equal(process.env.MEG_OPERATION_IDENTITY_ENFORCE_QA, '1');
assert.equal(process.env.G699_IDENTITY_ANDROID_QA_ONLY, '1');
assert.equal(process.env.MEG_STAGE10_WEB_WRITE_QA, '0');
assert.equal(process.env.ANDROID_SERIAL, 'emulator-5554');
const db = new URL(process.env.DATABASE_URL || '');
assert.equal(db.hostname, '127.0.0.1');
assert.equal(db.port, '55522');
assert.equal(db.pathname, '/meg_stage10_sandbox');
assert.equal(db.username, 'meg_stage10_ci');
const container = process.env.G699_PG17_CONTAINER_ID || '';
assert.match(container, /^[0-9a-f]{12,64}$/);
const apiUrl = 'http://127.0.0.1:3333';
const pkg = 'br.com.megfinancas.app.stage10qa';
const activity = pkg + '/br.com.megfinancas.app.MainActivity';
const journalKey = 'meg.phoenix.create.attempt.v1';
const generationKey = 'meg.phoenix.create.generation.v1';
const email = 'identity-qa@example.invalid';
const password = 'Synthetic-Idempotency-QA-Only-2026!';
const desc = 'G699 WebView JWT PG17 real ACK loss';
const amount = 19.62;
const date = '2026-11-29';

// Stub only unrelated card and UI read-model dependencies.
// Crucially, DO NOT replace auth-client, finance-client, Phoenix writer, or journal.
const stubs = new Map([
  ['../../app/cards-client', 'export const cardsClient={};'],
  ['./load-phoenix-read-model', [
    'export async function invalidatePhoenixReadModelMonth(){}',
    "export async function loadPhoenixReadModel(){throw Error('G699_NO_UI_READMODEL');}",
    'export function peekPhoenixReadModel(){return null;}',
    'export function clearPhoenixReadModelCache(){}',
  ].join('\n')],
]);
const entry = [
  "import {login,readSession,authenticatedRequest} from './apps/web/src/app/auth-client.ts';",
  "import {financeClient} from './apps/web/src/app/finance-client.ts';",
  "import {preparePhoenixSimpleEvent,runPhoenixSimpleEventWrite} from './apps/web/src/phoenix/data/phoenix-write-gateway.ts';",
  "import {withPhoenixCreateJournalLock,reservePhoenixCreate,findPhoenixCreatePending,notePhoenixCreateReceipt,finishPhoenixCreate,canExplicitlyReplayPhoenixCreate} from './apps/web/src/phoenix/data/phoenix-create-attempt-journal.ts';",
  "import {findPhoenixCanonicalEvent} from './apps/web/src/phoenix/data/phoenix-accepted-create-readback.ts';",
  "import {readDurableOutboxStrict} from './apps/web/src/durable-outbox-store.js';",
  'globalThis.__g699Real={login,readSession,authenticatedRequest,financeClient,preparePhoenixSimpleEvent,runPhoenixSimpleEventWrite,withPhoenixCreateJournalLock,reservePhoenixCreate,findPhoenixCreatePending,notePhoenixCreateReceipt,finishPhoenixCreate,canExplicitlyReplayPhoenixCreate,findPhoenixCanonicalEvent,readDurableOutboxStrict};',
].join('\n');
const compiled = await build({
  stdin: { contents: entry, resolveDir: process.cwd(), sourcefile: 'g699-real-http-entry.js', loader: 'js' },
  bundle: true, write: false, format: 'iife', platform: 'browser', target: 'es2022', logLevel: 'silent',
  define: { 'import.meta.env': JSON.stringify({
    VITE_API_URL: apiUrl,
    VITE_STAGE10_ANDROID_CONFIRMATION_QA: 'true',
    VITE_PHOENIX_SIMPLE_EVENT_WRITE: 'enabled',
    DEV: false,
  }) },
  plugins: [{ name: 'g699-unrelated-UI-stubs', setup(api) {
    api.onResolve({ filter: /.*/ }, arg => stubs.has(arg.path) ? { path: arg.path, namespace: 'g699-unrelated' } : undefined);
    api.onLoad({ filter: /.*/, namespace: 'g699-unrelated' }, arg => ({ contents: stubs.get(arg.path), loader: 'js' }));
  } }],
});
const bundle = compiled.outputFiles[0].text;
assert.ok(bundle.includes('/finance/events') && bundle.includes('/auth/login'));
assert.ok(bundle.includes('PHOENIX_CREATE_UNCONFIRMED'));
assert.ok(!bundle.includes('PT211_SYNTHETIC_ACK_LOSS_AFTER_FAKE_COMMIT'));
console.log('G699_REAL_PHOENIX_FINANCE_AUTH_CLIENT_BUNDLE=PASS');
if(process.env.G699_QA_BUNDLE_ONLY==='1'){
  console.log('G699_REAL_PHOENIX_BUNDLE_STATIC_QA_ONLY=PASS');
  process.exit(0);
}

function adb(...args) { return execFileSync('adb', args, { encoding: 'utf8', timeout: 16000 }).trim(); }
async function until(fn, label) {
  for (let i = 0; i < 55; i++) {
    try { const value = await fn(); if (value) return value; } catch { /* boot not ready */ }
    await delay(600);
  }
  throw Error('G699_TIMEOUT_' + label);
}
let ws = null, forward = null, nextId = 0;
async function disconnect() {
  try { ws?.close(); } catch {}
  ws = null;
  if (forward) { try { adb('forward', '--remove', 'tcp:' + forward); } catch {} forward = null; }
}
async function connect() {
  const pid = await until(() => adb('shell', 'pidof', pkg), 'QA_PACKAGE_PROCESS');
  forward = adb('forward', 'tcp:0', 'localabstract:webview_devtools_remote_' + pid);
  const target = await until(async () => {
    const response = await fetch('http://127.0.0.1:' + forward + '/json/list', { signal: AbortSignal.timeout(2200) });
    return (await response.json()).find(x => x.url?.startsWith('https://localhost/'));
  }, 'ANDROID_WEBVIEW_CDP_TARGET');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await once(ws, 'open');
}
async function evaluate(expression) {
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => done(Error('G699_CDP_TIMEOUT')), 45000);
    const listener = ({data}) => {
      const msg = JSON.parse(data);
      if (msg.id !== id) return;
      if (msg.error || msg.result?.exceptionDetails)
        return done(Error('G699_CDP_EVAL_FAILED:' + JSON.stringify(msg.error || msg.result.exceptionDetails).slice(0, 1000)));
      done(null, msg.result.result.value);
    };
    function done(error, value) {
      clearTimeout(timer);
      ws.removeEventListener('message', listener);
      if (error) reject(error); else resolve(value);
    }
    ws.addEventListener('message', listener);
    ws.send(JSON.stringify({
      id, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true },
    }));
  });
}
async function beginApp() {
  adb('shell', 'am', 'start', '-n', activity);
  await connect();
  await until(() => evaluate("(()=>location.origin==='https://localhost'&&document.readyState==='complete'&&!!navigator.locks&&!!indexedDB)()"), 'SECURE_ORIGIN_WEBLOCKS_IDB');
}
const inputs = {email,password,desc,amount,date,journalKey,generationKey,apiUrl};
const loginAndCatalog = [
  'const session=await r.login(c.email,c.password);',
  "if(!session?.accessToken||!session?.user?.id)throw Error('G699_REAL_LOGIN_FAILED');",
  "const revision=await r.authenticatedRequest('/app-state/revision');",
  "const workspaceId=revision?.workspace?.id;",
  "if(!workspaceId)throw Error('G699_WORKSPACE_NOT_RESOLVED');",
  'const [accounts,categories,methods]=await Promise.all([r.financeClient.listAccounts(),r.financeClient.listCategories(),r.financeClient.listPaymentMethods()]);',
  "const account=accounts.find(x=>x.name==='QA Cash Only');",
  "const category=categories.find(x=>x.name==='QA Expense');",
  "const method=methods.find(x=>x.name==='QA PIX');",
  "if(!account||!category||!method)throw Error('G699_REAL_FINANCIAL_CATALOG_MISSING');",
  "const input={type:'expense',status:'paid',description:c.desc,date:c.date,amount:c.amount,accountId:account.id,categoryId:category.id,paymentMethodId:method.id};",
  "const context={userId:session.user.id,workspaceId,apiUrl:c.apiUrl,storage:localStorage};",
].join('\n');
function phase(code, extra={}) {
  return [
    '(async()=>{',
    'const c='+JSON.stringify({...inputs,...extra})+';',
    bundle,
    'const r=globalThis.__g699Real;',
    loginAndCatalog,
    code,
    '})()',
  ].join('\n');
}
function readDb(eventId, operationId, workspaceId) {
  for (const v of [eventId, operationId, workspaceId]) assert.match(v, /^[a-zA-Z0-9._:-]{8,128}$/);
  const sql = [
    "SELECT json_build_object(",
    "'events',(SELECT count(*) FROM \"FinancialEvent\" WHERE id='"+eventId+"' AND \"workspaceId\"='"+workspaceId+"' AND description='"+desc+"'),",
    "'ledger',(SELECT count(*) FROM \"LedgerEntry\" WHERE \"eventId\"='"+eventId+"' AND debit=0 AND credit=19.62),",
    "'receipts',(SELECT count(*) FROM \"CloudMutationReceipt\" WHERE \"operationId\"='"+operationId+"' AND \"workspaceId\"='"+workspaceId+"' AND \"mutationType\"='FINANCIAL_EVENT_CREATE'),",
    "'markers',(SELECT count(*) FROM \"ConsumedOperationIdentity\" WHERE \"workspaceId\"='"+workspaceId+"' AND \"identityDigest\"=(SELECT \"identityDigest\" FROM \"CloudMutationReceipt\" WHERE \"workspaceId\"='"+workspaceId+"' AND \"operationId\"='"+operationId+"'))",
    ")::text;",
  ].join('');
  const out=execFileSync('docker',['exec',container,'psql','-U','meg_stage10_ci','-d','meg_stage10_sandbox','-Atc',sql],{encoding:'utf8',timeout:12000}).trim();
  return JSON.parse(out);
}

let first, second;
try {
  await beginApp();
  const firstScript = [
    "if(localStorage.getItem(c.journalKey))throw Error('G699_STALE_JOURNAL');",
    'const prepared=r.preparePhoenixSimpleEvent(input);',
    "const reservation=await r.withPhoenixCreateJournalLock(()=>r.reservePhoenixCreate(context,'monetary',prepared.payload,prepared.operationId));",
    "if(reservation.status!=='new')throw Error('G699_FIRST_OPERATION_NOT_NEW');",
    'const originalFetch=globalThis.fetch;',
    "let observed=0,serverId=null,observedOperationId=null,actualStatus=null;",
    'globalThis.fetch=async function(url,init){',
    "const path=String(url);if(path.endsWith('/finance/events')&&String(init?.method).toUpperCase()==='POST'){",
    "observed++;const request=JSON.parse(init.body);observedOperationId=request.operationId;",
    'const realResponse=await originalFetch.apply(this,arguments);actualStatus=realResponse.status;',
    "if(realResponse.status!==201)throw Error('G699_ACTUAL_API_REJECTED:'+realResponse.status+':'+(await realResponse.text()).slice(0,300));",
    'const body=await realResponse.clone().json();serverId=body.id;',
    "if(!serverId)throw Error('G699_COMMITTED_RESPONSE_MISSING_EVENT');",
    "throw Error('G699_ACK_DISCARDED_AFTER_ACTUAL_HTTP_201_COMMIT');",
    '}return originalFetch.apply(this,arguments);};',
    'let result;',
    'try{result=await r.runPhoenixSimpleEventWrite(prepared,c.date.slice(0,7),undefined,undefined,workspaceId);}',
    'finally{globalThis.fetch=originalFetch;}',
    "if(result?.status!=='error'||result.code!=='PHOENIX_CREATE_UNCONFIRMED')throw Error('G699_PHOENIX_DID_NOT_FAIL_CLOSED:'+JSON.stringify(result));",
    "const pending=r.findPhoenixCreatePending(localStorage);",
    "const saved=JSON.parse(localStorage.getItem(c.journalKey)||'null');",
    "if(!pending||!saved||saved.operationId!==prepared.operationId||observed!==1||observedOperationId!==saved.operationId)throw Error('G699_REAL_HTTP_ACK_LOSS_IDENTITY:'+JSON.stringify({observed,actualStatus,serverId,preparedId:prepared.operationId,savedId:saved?.operationId,sentId:observedOperationId,resultCode:result?.code,resultStatus:result?.status}));",
    "const durable=await r.readDurableOutboxStrict('phoenix-create-journal');",
    "if(durable?.operationId!==saved.operationId)throw Error('G699_REAL_POST_JOURNAL_NOT_DURABLE');",
    'return {eventId:serverId,operationId:saved.operationId,userId:session.user.id,workspaceId,observed,amount:input.amount};',
  ].join('\n');
  first = await evaluate(phase(firstScript));
  assert.equal(first.observed, 1);
  const afterFirst=readDb(first.eventId,first.operationId,first.workspaceId);
  assert.deepEqual(afterFirst,{events:1,ledger:1,receipts:1,markers:1});
  console.log('G699_ANDROID_WEBVIEW_REAL_POST_JWT_PG17_COMMITTED_ONCE_ACK_DISCARDED=PASS');
  console.log('G699_ANDROID_WEBVIEW_INDEXEDDB_PRESERVED_AFTER_REAL_COMMIT=PASS');

  await disconnect();
  adb('shell','am','force-stop',pkg);
  await delay(1200);
  await beginApp();
  const secondScript=[
    "const original=c.operationId;",
    "const durable=await r.readDurableOutboxStrict('phoenix-create-journal');",
    "if(durable?.operationId!==original)throw Error('G699_RESTART_LOST_DURABLE_JOURNAL');",
    'localStorage.removeItem(c.journalKey);',
    "const prepared=r.preparePhoenixSimpleEvent(input,'different-id-on-restart');",
    "const reserved=await r.withPhoenixCreateJournalLock(()=>r.reservePhoenixCreate(context,'monetary',prepared.payload,prepared.operationId));",
    "if(reserved.status!=='same'||reserved.record.operationId!==original)throw Error('G699_RECOVERY_DID_NOT_KEEP_ORIGINAL_ID');",
    "const diff=await r.withPhoenixCreateJournalLock(()=>r.reservePhoenixCreate(context,'monetary',{...prepared.payload,amount:99.99},'another-id'));",
    "if(diff.status!=='blocked'||diff.reason!=='DIFFERENT_INTENT')throw Error('G699_DIFFERENT_INTENT_NOT_BLOCKED');",
    "if(!r.canExplicitlyReplayPhoenixCreate(reserved.record))throw Error('G699_EXPLICIT_RETRY_WINDOW_EXPIRED');",
    'prepared.operationId=original;',
    "const replay=await r.runPhoenixSimpleEventWrite(prepared,c.date.slice(0,7),undefined,undefined,workspaceId);",
    "if(replay.status!=='accepted'||replay.event.id!==c.eventId||replay.event.idempotentReplay!==true)throw Error('G699_REAL_SERVER_IDEMPOTENT_REPLAY_FAILED:'+JSON.stringify(replay));",
    "const receipt=await r.withPhoenixCreateJournalLock(()=>r.notePhoenixCreateReceipt(context,reserved.record,replay.event));",
    "const result=await r.findPhoenixCanonicalEvent({expectedUserId:session.user.id,eventId:replay.event.id,currentUserId:()=>r.readSession()?.user.id,",
    "getHistory:signal=>r.financeClient.getHistorySnapshot(signal),listPage:(page,size,signal)=>r.financeClient.listEvents(page,size,'',signal),signal:new AbortController().signal});",
    "if(result.status!=='found'||result.event.id!==c.eventId)throw Error('G699_REAL_CANONICAL_READBACK_FAILED:'+JSON.stringify(result));",
    'await r.withPhoenixCreateJournalLock(()=>r.finishPhoenixCreate(context,receipt,result.event));',
    "if(r.findPhoenixCreatePending(localStorage)||await r.readDurableOutboxStrict('phoenix-create-journal'))throw Error('G699_CONFIRMED_JOURNAL_NOT_CLEARED');",
    "for(let i=localStorage.length-1;i>=0;i--){const key=localStorage.key(i);if(key?.startsWith('meg.phoenix.create-qa.v1.'))localStorage.removeItem(key);}",
    'localStorage.removeItem(c.generationKey);',
    'return {eventId:replay.event.id,operationId:original,confirmed:true,readback:true,idempotentReplay:true};',
  ].join('\n');
  second=await evaluate(phase(secondScript,{...first}));
  assert.equal(second.eventId,first.eventId);
  assert.equal(second.operationId,first.operationId);
  const afterReplay=readDb(first.eventId,first.operationId,first.workspaceId);
  assert.deepEqual(afterReplay,{events:1,ledger:1,receipts:1,markers:1});
  console.log('G699_ANDROID_PHOENIX_SAME_OPERATION_REAL_JWT_REPLAY_AND_CANONICAL_READBACK=PASS');
  console.log('G699_ANDROID_PHOENIX_FINANCIAL_EVENT_LEDGER_RECEIPT_MARKER_EXACTLY_ONCE=PASS');
  console.log('G699_ANDROID_PHOENIX_WEBVIEW_FASTIFY_JWT_PG17_AFTER_COMMIT_ACK_LOSS_E2E=PASS');
} finally {
  await disconnect();
}
