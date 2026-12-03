/**
 * #699: integrated recovery-only legacy runtime (real Fastify, signed JWT,
 * PG17, Vite, Chromium, IndexedDB). NOT a post-purge test. Never run on
 * local/production/protected databases. Does not enable any production route.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';

const branch='refs/heads/stage10/p0-restore-security-local-20261201';
const db=new URL(process.env.DATABASE_URL||'https://invalid.invalid');
assert.ok(process.env.GITHUB_ACTIONS==='true'
  &&process.env.GITHUB_REPOSITORY==='MarcosVilalva/MEG-Platform'
  &&process.env.GITHUB_REF===branch
  &&['push','workflow_dispatch'].includes(process.env.GITHUB_EVENT_NAME||'')
  &&process.env.NODE_ENV==='test'
  &&process.env.G699_RESTORE_RUNTIME_QA_ONLY==='1'
  &&process.env.MEG_STAGE10_ISOLATED_PG==='1'
  &&process.env.MEG_STAGE10_QA_LOCAL_ONLY==='1'
  &&process.env.MEG_STAGE10_LEGACY_RESTORE_QA==='1'
  &&process.env.MEG_STAGE10_WEB_WRITE_QA==='0'
  &&db.protocol==='postgresql:'&&db.hostname==='127.0.0.1'
  &&db.port==='55522'&&db.pathname==='/meg_stage10_sandbox'
  &&db.username==='meg_stage10_ci',
  'G699_RESTORE_RUNTIME_REQUIRES_AUTHORIZED_DISPOSABLE_CI');
assert.equal(process.env.VITE_API_URL,'http://127.0.0.1:55523');
assert.equal(process.env.VITE_STAGE10_LEGACY_RESTORE_QA,'true');
assert.equal(process.env.VITE_VALIDATION_MODE,'false');

const {default:Fastify}=await import('fastify');
const {default:cors}=await import('@fastify/cors');
const {default:bcrypt}=await import('bcryptjs');
const {prisma,Prisma,LicenseStatus,UserRole,UserStatus}=await import('@meg/database');
const {registerAuth}=await import('./src/plugins/auth');
const {authRoutes}=await import('./src/modules/auth/routes');
const {appStateRoutes}=await import('./src/modules/app-state/routes');
const {createServer}=await import('vite');
const {chromium}=await import('playwright');

const base='http://127.0.0.1:55523',web='http://127.0.0.1:55524';
const stateKey='meg-financas-state-v4-paid-fixes';
const queueKey='meg-cloud-transaction-outbox-v1';
const markerKey='meg-cloud-transaction-outbox-conflict-v1';
const api=Fastify({logger:false});
let vite:any,browser:any,context:any;
let passed=false;
try{
 const [target]=await prisma.$queryRaw<Array<{db:string;version:string;actor:string}>>`SELECT current_database() AS db, current_setting('server_version_num') AS version, current_user AS actor`;
 assert.equal(target.db,'meg_stage10_sandbox');assert.equal(target.actor,'meg_stage10_ci');
 assert.equal(Math.floor(Number(target.version)/10000),17);
 assert.equal(await prisma.workspace.count(),0,'Expected fresh disposable schema');
 assert.equal(await prisma.financialEvent.count(),0);
 const stamp=randomUUID(),pass='fixture-'+stamp;
 const user=await prisma.user.create({data:{email:'g699-restore-'+stamp+'@example.invalid',
  name:'G699 RECOVERY SYNTHETIC ONLY',passwordHash:await bcrypt.hash(pass,10),
  role:UserRole.ADMIN,status:UserStatus.ACTIVE,isActive:true,approvedAt:new Date()}});
 const plan=await prisma.plan.create({data:{code:'G699-RESTORE-'+stamp,name:'Synthetic plan',monthlyPrice:0,maxMembers:2,features:[]}});
 const workspace=await prisma.workspace.create({data:{ownerId:user.id,name:'G699 SYNTHETIC WORKSPACE',slug:'g699-restore-'+stamp,
  members:{create:[{userId:user.id,role:UserRole.ADMIN,status:UserStatus.ACTIVE,isActive:true}]},
  subscription:{create:{planId:plan.id,status:LicenseStatus.ACTIVE}},
  appState:{create:{userId:user.id,revision:1,state:{transactions:[],budgets:{},__megNormalization:{mode:'normalized-primary'}} as Prisma.InputJsonValue}}}});
 const account=await prisma.account.create({data:{userId:user.id,name:'Synthetic checking',type:'checking',openingBalance:500,isActive:true}});
 await prisma.category.create({data:{userId:user.id,name:'Mercado',group:'CONTAS GERAIS',type:'expense',isActive:true}});
 await prisma.paymentMethod.create({data:{userId:user.id,name:'PIX',type:'instant',isActive:true}});
 await api.register(cors,{origin:web,methods:['GET','POST','PATCH','PUT','DELETE','OPTIONS'],allowedHeaders:['Authorization','Content-Type']});
 await registerAuth(api);
 await api.register(authRoutes,{prefix:'/auth'});
 await api.register(appStateRoutes,{prefix:'/app-state'});
 await api.listen({host:'127.0.0.1',port:55523});
 const login=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:user.email,password:pass})});
 assert.equal(login.status,200,'Synthetic login failed');
 const session=await login.json() as {accessToken:string;refreshToken:string;user:{id:string}};
 assert.equal(session.user.id,user.id);assert.ok(session.accessToken?.length>30);
 const headers={Authorization:'Bearer '+session.accessToken,'Content-Type':'application/json'};
 async function request(path:string,init:RequestInit={}){
  const response=await fetch(base+path,{...init,headers:{...headers,...init.headers}});
  return {status:response.status,body:await response.json() as any};
 }
 async function read(){
  const r=await request('/app-state?megCloudConfirmation=1');
  assert.equal(r.status,200);assert.equal(r.body.workspace.id,workspace.id);
  assert.equal(r.body.dataSource,'normalized');assert.equal(r.body.normalizedPrimary,true);assert.equal(r.body.integrity.reconciled,true);
  return r.body;
 }
 const patch=(payload:unknown)=>request('/app-state/transactions',{method:'PATCH',body:JSON.stringify(payload)});
 const legacyId='g699-restore-'+stamp,activity={id:'history-'+stamp,type:'create',transactionId:legacyId,description:'Original synthetic history'};
 const tx={id:legacyId,date:'2026-11-23',description:'Fictitious expense',type:'expense',status:'planned',
  situation:'PENDENTE',amount:12.35,expenseAmount:12.35,financialAccountId:account.id,
  category:'Mercado',group:'Mercado',expenseClass:'CONTAS GERAIS',paymentMethod:'PIX',modality:'À VISTA'};
 const created=await patch({operationId:randomUUID(),expectedRevision:1,upserts:[tx],deletes:[],activities:[activity]});
 assert.equal(created.status,200,JSON.stringify(created.body));
 const before=await read(),canonical=before.state.transactions.find((x:any)=>x.id===legacyId);
 assert.ok(canonical);assert.deepEqual(before.state.activityLog.find((x:any)=>x.id===activity.id),activity);
 const event=await prisma.financialEvent.findFirstOrThrow({where:{workspaceId:workspace.id,legacyTransactionId:legacyId}});
 assert.equal(await prisma.financialEvent.count({where:{workspaceId:workspace.id,legacyTransactionId:legacyId}}),1);
 const archived=await patch({operationId:randomUUID(),expectedRevision:before.revision,upserts:[],deletes:[legacyId]});
 assert.equal(archived.status,200,JSON.stringify(archived.body));
 const afterArchive=await read();assert.ok(!afterArchive.state.transactions.some((x:any)=>x.id===legacyId));
 assert.ok((await prisma.financialEvent.findUniqueOrThrow({where:{id:event.id}})).archivedAt);
 const staleId=randomUUID();
 const pending={generation:7,operationId:staleId,upserts:[canonical],deletes:[],activities:[activity],updatedAt:new Date().toISOString()};
 const stale=await patch({operationId:staleId,expectedRevision:afterArchive.revision,upserts:pending.upserts,deletes:pending.deletes,activities:pending.activities});
 assert.equal(stale.status,409,JSON.stringify(stale.body));
 assert.equal(stale.body.error,'NORMALIZATION_ARCHIVED_EVENT_REQUIRES_RESTORE');assert.equal(stale.body.retryable,false);
 assert.equal((await read()).revision,afterArchive.revision);
 const marker={generation:7,operationId:staleId,code:stale.body.error,detectedAt:new Date().toISOString()};
 const archiveKey='qa-transaction-resolution:'+staleId;
 const journalKey='stage10-legacy-restore:'+ [base,user.id,workspace.id].map(encodeURIComponent).join(':');

 // Serve an isolated harness entry, not a new production screen.
 // Use real legacy cloud bootstrap and snapshot protection; not the obsolete Android updater or full app entry. Do not mock MEG_CLOUD.
 const html='<!doctype html><html><head><meta charset="utf-8"></head><body><div id="cloudSyncStatus"></div><section id="settings"></section><script type="module">import "/src/instant-persistence.js";import "/src/recovery-center.js";import "/src/startup-data-protection-runtime.js";import {bootstrapCloud} from "/src/legacy-cloud.js";import {readDurableOutboxStrict} from "/src/durable-outbox-store.js";window.readDurable=readDurableOutboxStrict;try{await bootstrapCloud();await window.MEG_INSTANT_PERSISTENCE.qaRecoveryReady();window.g699Ready=true;}catch(e){window.g699BootError=String(e);}</script></body></html>';
 vite=await createServer({configFile:false,root:resolve('apps/web'),envFile:false,base:'/',
  server:{host:'127.0.0.1',port:55524,strictPort:true,proxy:{}},
  plugins:[{name:'g699-ci-isolated-entry',configureServer(server:any){
    server.middlewares.use((req:any,res:any,next:any)=>{
      const path=String(req.url||'').split('?')[0];
      if(path==='/__g699-recovery-qa.html'||path==='/__g699-seed.html'){
        res.setHeader('Content-Type','text/html; charset=utf-8');res.setHeader('Cache-Control','no-store');
        res.end(path==='/__g699-seed.html'?'<!doctype html><html><body>synthetic seed</body></html>':html);return;
      }next();
    });
  }}]});
 await vite.listen();
 browser=await chromium.launch({headless:true});
 context=await browser.newContext({serviceWorkers:'block'});
 let lost=false,restorePosts:any[]=[],otherWrites:string[]=[],dialogs=0;
 // Refuse every external browser request, including unexpected asset/network calls.
 await context.route('**/*',async(route:any)=>{
   const request=route.request(),url=new URL(request.url()),method=request.method();
   if(![web,base].includes(url.origin)){await route.abort();return;}
   if(url.origin===base&&['POST','PATCH','PUT','DELETE'].includes(method)){
     if(method==='POST'&&url.pathname==='/app-state/legacy-restore/'+encodeURIComponent(legacyId)){
       restorePosts.push(request.postDataJSON());
       if(!lost){
         lost=true;const response=await route.fetch({maxRetries:0,maxRedirects:0});
         assert.equal(response.status(),200,'Restore must really commit before losing ACK');
         await route.abort('failed');return;
       }
     }else{
       otherWrites.push(method+' '+url.pathname);await route.abort();return;
     }
   }
   await route.continue();
 });
 const page=await context.newPage();
 const pageErrors:string[]=[];
 page.on('pageerror',(e:any)=>{pageErrors.push(String(e));console.error('G699_BROWSER_PAGE_ERROR',String(e));});
 page.on('response',(r:any)=>{const u=new URL(r.url());if(u.origin===web&&r.status()>=400)console.error('G699_MODULE_HTTP_ERROR',r.status(),u.pathname);});
 page.on('dialog',async(d:any)=>{dialogs++;await d.accept();});
 await page.goto(web+'/__g699-seed.html');
 await page.evaluate(async(input:any)=>{
   const {protectDurableOutbox}=await import('/src/durable-outbox-store.js');
   for(const [k,v] of Object.entries(input.sessionKeys))sessionStorage.setItem(k,String(v));
   localStorage.setItem(input.stateKey,JSON.stringify(input.archived.state));
   localStorage.setItem('meg-cloud-revision-v1',String(input.archived.revision));
   localStorage.setItem(input.queueKey,JSON.stringify(input.pending));
   localStorage.setItem(input.markerKey,JSON.stringify(input.marker));
   if(!(await protectDurableOutbox('transactions',input.pending)).protected)throw Error('seed durable queue failed');
   if(!(await protectDurableOutbox('transactions-conflict',input.marker)).protected)throw Error('seed durable marker failed');
   const db:any=await new Promise((r,j)=>{const q=indexedDB.open('meg-financas-recovery',1);q.onupgradeneeded=()=>{const s=q.result.createObjectStore('snapshots',{keyPath:'id'});s.createIndex('createdAt','createdAt');};q.onsuccess=()=>r(q.result);q.onerror=()=>j(q.error);});
   await new Promise((r,j)=>{const t=db.transaction('snapshots','readwrite');t.objectStore('snapshots').put({id:'g699-before-archive',createdAt:new Date().toISOString(),reason:'synthetic-before-archive',state:input.before.state,revision:input.before.revision});t.oncomplete=r;t.onerror=()=>j(t.error);});db.close();
 },{sessionKeys:{'meg-access-token':session.accessToken,'meg-refresh-token':session.refreshToken,'meg-auth-user':JSON.stringify(session.user)},stateKey,queueKey,markerKey,pending,marker,archived:afterArchive,before});
 const ready=async()=>{
  try{await page.waitForFunction(()=>Boolean((window as any).g699Ready||(window as any).g699BootError));}
  catch(e){throw new Error('G699_LEGACY_CLOUD_BOOTSTRAP_TIMEOUT '+JSON.stringify(pageErrors),{cause:e});}
  assert.equal(await page.evaluate(()=> (window as any).g699BootError??null),null,'Actual legacy bootstrap failed');
 };
 const durable=(key:string)=>page.evaluate((k:string)=>(window as any).readDurable(k),key);
 const status=()=>page.locator('#megRecoveryStatus').textContent();
 await page.goto(web+'/__g699-recovery-qa.html');await ready();
 await page.locator('#megOpenRecoveryBtn').click();
 await page.locator('#megResolveArchivedOutboxQaBtn').click();
 await page.waitForFunction(()=>document.querySelector('#megRecoveryStatus')?.textContent?.includes('CONTENT_OR_HISTORY_DIFFERS'));
 assert.deepEqual(await durable('transactions'),pending);assert.equal(dialogs,0);
 await page.locator('[data-recovery-transaction="'+legacyId+'"]').check();
 await page.locator('#megRecoveryRestoreBtn').click();
 await page.waitForFunction(()=>document.querySelector('#megRecoveryStatus')?.classList.contains('error'));
 assert.equal(restorePosts.length,1);
 const journal=await durable(journalKey);assert.equal(journal.operationId,restorePosts[0].operationId);
 const operationId=journal.operationId;
 const committed=await read();assert.equal(committed.revision,afterArchive.revision+1);
 assert.equal((await prisma.financialEvent.findUniqueOrThrow({where:{id:event.id}})).archivedAt,null);
 assert.equal(await prisma.cloudMutationReceipt.count({where:{workspaceId:workspace.id,operationId,mutationType:'EXPLICIT_LEGACY_RESTORE_QA'}}),1);
 await page.reload();await ready();
 assert.equal((await durable(journalKey)).operationId,operationId);
 await page.locator('#megOpenRecoveryBtn').click();
 // waitForFunction with a Promise predicate can settle before the async
 // IndexedDB predicate is true. Observe the actual success-triggered reload,
 // then read the durable journal and exact HTTP requests in the new document.
 const reloadAfter=async(button:string)=>{
   const navigation=page.waitForEvent('framenavigated',{predicate:(frame:any)=>frame===page.mainFrame(),timeout:30000});
   try{await Promise.all([navigation,page.locator(button).click()]);}
   catch(e){throw new Error('G699_EXPECTED_SUCCESS_RELOAD_FAILED '+button+' '+String(await status()),{cause:e});}
   await page.waitForLoadState('domcontentloaded');
   await ready();
 };
 console.log('G699_REAL_RESTORE_COMMIT_AND_JOURNAL_REOPEN=PASS');
 await reloadAfter('#megResumeQaRestoreBtn');
 assert.equal(await durable(journalKey),null,'Confirmed replay must clear exact journal');
 assert.equal(restorePosts.length,2,'Expected exactly one original restore and one replay');
 assert.deepEqual(restorePosts[0],restorePosts[1]);
 console.log('G699_REAL_RESTORE_IDENTICAL_REPLAY_AND_JOURNAL_CLEAR=PASS');
 assert.equal((await read()).revision,committed.revision);
 assert.equal(await prisma.cloudMutationReceipt.count({where:{workspaceId:workspace.id,operationId,mutationType:'EXPLICIT_LEGACY_RESTORE_QA'}}),1);
 const canonicalAfter=(await read()).state.transactions.find((x:any)=>x.id===legacyId);
 // Do not weaken the equivalence test if real canonical projection differs.
 const {samePersistedValue}=await import('../web/src/cloud-write-ahead-core.js');
 const differingFields=[...new Set([...Object.keys(canonical),...Object.keys(canonicalAfter||{})])].filter(k=>!samePersistedValue(canonicalAfter?.[k],canonical[k]));
 assert.equal(samePersistedValue(canonicalAfter,canonical),true,'RESTORE_REAL_CANONICAL_ROW_DIFFERS fields='+JSON.stringify(differingFields));
 assert.deepEqual((await read()).state.activityLog.find((x:any)=>x.id===activity.id),activity);
 console.log('G699_REAL_RESTORED_ROW_AND_HISTORY_EXACT=PASS');
 await page.locator('#megOpenRecoveryBtn').click();
 await reloadAfter('#megResolveArchivedOutboxQaBtn');
 const retired=await durable(archiveKey);
 assert.equal(retired?.userConfirmed,true,'Explicit equivalence must persist confirmation');
 assert.equal(retired.kind,'explicit-equivalence-not-original-receipt');
 assert.deepEqual(retired.pending,pending);assert.deepEqual(retired.marker,marker);
 assert.equal(await durable('transactions'),null);assert.equal(await durable('transactions-conflict'),null);
 assert.equal(await page.evaluate((keys:string[])=>keys.every(k=>localStorage.getItem(k)===null),[queueKey,markerKey]),true);
 assert.equal(await prisma.cloudMutationReceipt.count({where:{workspaceId:workspace.id,operationId:staleId}}),0);
 assert.equal(await prisma.financialEvent.count({where:{workspaceId:workspace.id,legacyTransactionId:legacyId}}),1);
 assert.equal((await read()).revision,committed.revision);
 assert.deepEqual(otherWrites,[],'Unexpected legacy writer during browser recovery');
 assert.equal(dialogs,3);
 console.log('G699_REAL_ORIGINAL_QUEUE_EXPLICIT_ARCHIVE=PASS');
 console.log(JSON.stringify({gate:'G699_LEGACY_RECOVERY_UI_REAL_HTTP_JWT_PG17',result:'PASS',pg17:true,realLegacyCloudBootstrap:true,fullLegacyApplicationEntry:false,realSnapshotProtection:true,realChromium:true,realIndexedDB:true,restorePosts:2,restoreReceipts:1,identicalReplay:true,originalPatchReceiptAbsent:true,originalQueueArchived:true,otherWrites:0,canonicalRevision:committed.revision}));
 passed=true;
}finally{
 await context?.close();
 await browser?.close();
 await vite?.close();
 await api.close();
 await prisma.$disconnect();
 console.log('G699_RECOVERY_UI_DISPOSABLE_CLEANUP='+ (passed?'PASS':'TEST_FAILED_RESOURCES_CLOSED'));
}
