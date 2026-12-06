import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
const kind=process.env.MEG_WEB_FIRST_EDIT_PROBE_KIND;
assert.equal(kind,'monetary');
assert.equal(process.env.MEG_WEB_FIRST_EDIT_PROBE_DISPOSABLE,'1');
assert.equal(process.env.NODE_ENV,'test');
const uri=new URL(process.env.DATABASE_URL||'https://invalid.invalid');
assert.equal(uri.protocol,'postgresql:');assert.equal(uri.hostname,'127.0.0.1');assert.equal(uri.port,'55459');
assert.equal(uri.pathname,kind==='monetary'?'/meg_stage10_sandbox':'/meg_stage10_pt63_disposable');
assert.equal(uri.username,kind==='monetary'?'meg_stage10_ci':'meg_stage10_pt63_writer');
assert.ok(uri.password.length>=30);
const {default:Fastify}=await import('fastify');
const {default:bcrypt}=await import('bcryptjs');
const {prisma,Prisma,LicenseStatus,UserRole,UserStatus}=await import('@meg/database');
const {registerAuth}=await import('./src/plugins/auth');
const {authRoutes}=await import('./src/modules/auth/routes');
const {financeRoutes}=await import('./src/modules/finance/routes');
const {financeBenefitEventRoutes}=await import('./src/modules/finance/benefit-event-routes');
const {appStateRoutes}=await import('./src/modules/app-state/routes');
const {benefitCreateReadbackIdentity,benefitReadbackPath,benefitReadbackConfirmed}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-benefit-readback-contract');
const {createQaBenefitLocked,recoverQaBenefitLocked,isQaBenefitReservation}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-benefit-durable-create');
const {qaCreateReservationKey}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-create-reservation-key');
const {benefitDraftPatch,toQaBenefitConsumption,submitBenefitWithConfirmation}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-benefit-form-contract');
const {mutationRequestHash}=await import('./src/modules/app-state/mutation-receipt');
const {validateBenefitEditSnapshot,benefitEditReadbackPath}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-benefit-edit-contract');
const {submitQaBenefitEditLocked,recoverQaBenefitEditLocked}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-benefit-durable-edit');
const {qaEditReservationKey}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-mutation-reservation');
const {benefitEditorDraft,benefitEditorRequest}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-benefit-editor-contract');
const {filterEventsForPeriod,periodForMonth}=await import('../web/src/meg-web-evolution/launches/period-scope');
const {readSmartAuthorizedHistory}=await import('../web/src/meg-web-evolution/launches/authorized-history');
const app=Fastify({logger:false});
const observedErrors:string[]=[];
app.addHook('onError',async(_req,_reply,error)=>{observedErrors.push(error.message);});
try{
 const [target]=await prisma.$queryRaw<Array<{db:string;role:string;version:string;port:string}>>`SELECT current_database()::text AS db,current_user::text AS role,current_setting('server_version_num') AS version,current_setting('port') AS port`;
 assert.equal(target.db,uri.pathname.slice(1));assert.equal(target.role,uri.username);
 assert.equal(target.port,'55459');assert.equal(Math.floor(Number(target.version)/10000),17);
 assert.equal(await prisma.user.count(),0);assert.equal(await prisma.financialEvent.count(),0);
 const tag='webfirst-benefit-reversal-'+randomUUID(),password='synthetic-'+randomUUID();
 const user=await prisma.user.create({data:{email:tag+'@example.invalid',name:'Synthetic owner',passwordHash:await bcrypt.hash(password,10),
  role:UserRole.ADMIN,status:UserStatus.ACTIVE,isActive:true,approvedAt:new Date()}});
 const other=await prisma.user.create({data:{email:tag+'-other@example.invalid',name:'Synthetic second admin',
  passwordHash:await bcrypt.hash(password,10),role:UserRole.ADMIN,status:UserStatus.ACTIVE,isActive:true,approvedAt:new Date()}});
 const plan=await prisma.plan.create({data:{code:tag,name:'Synthetic plan',monthlyPrice:0,maxMembers:2,features:[]}});
 const workspace=await prisma.workspace.create({data:{ownerId:user.id,name:'Synthetic workspace',slug:tag,
  members:{create:[{userId:user.id,role:UserRole.ADMIN,status:UserStatus.ACTIVE,isActive:true},{userId:other.id,role:UserRole.ADMIN,status:UserStatus.ACTIVE,isActive:true}]},
  appState:{create:{userId:user.id,revision:1,state:{transactions:[],budgets:{},__megNormalization:{mode:'normalized-primary'}} as Prisma.InputJsonValue}},
  subscription:{create:{planId:plan.id,status:LicenseStatus.ACTIVE}}}});
 const account=await prisma.account.create({data:{userId:user.id,name:'Synthetic checking',type:'checking',openingBalance:500,isActive:true}});
 const category=await prisma.category.create({data:{userId:user.id,name:'Mercado',group:'CONTAS GERAIS',type:'expense',isActive:true}});
 const method=await prisma.paymentMethod.create({data:{userId:user.id,name:'PIX',type:'instant',isActive:true}});
 await registerAuth(app);await app.register(authRoutes,{prefix:'/auth'});await app.register(financeRoutes,{prefix:'/finance'});
 await app.register(appStateRoutes,{prefix:'/app-state'});
 await app.register(financeBenefitEventRoutes,{prefix:'/finance'});
 const {financeBulkMutationRoutes}=await import('./src/modules/finance/event-bulk-routes');await app.register(financeBulkMutationRoutes,{prefix:'/finance'});
 const base=await app.listen({host:'127.0.0.1',port:0});
 async function login(email:string){
  const result=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password})});
  assert.equal(result.status,200);const payload=await result.json() as any;
  assert.ok(payload.accessToken);return payload.accessToken as string;
 }
 const token=await login(user.email),otherToken=await login(other.email);
 async function request(path:string,methodName='GET',body?:unknown,jwt=token,workspaceHeader=workspace.id){
  const response=await fetch(base+path,{method:methodName,headers:{Authorization:'Bearer '+jwt,'Content-Type':'application/json',...(workspaceHeader?{'X-MEG-Expected-Workspace-Id':workspaceHeader}:{})},
   ...(body===undefined?{}:{body:JSON.stringify(body)})});
  return {status:response.status,cache:response.headers.get('cache-control'),body:await response.json() as any};
 }

 const benefit=await prisma.account.create({data:{userId:user.id,name:'Synthetic benefit',type:'benefit',openingBalance:0,isActive:true}});
 const verocard=await prisma.paymentMethod.create({data:{userId:user.id,name:'VEROCARD',type:'benefit',isActive:true}});
 const food=await prisma.category.create({data:{userId:user.id,name:'Alimentação',group:'ALIMENTAÇÃO',type:'expense',isActive:true}});
 const endpoint='/finance/stage10-qa-benefit-events';
 const recharge={workspaceId:workspace.id,operationId:randomUUID(),description:'Synthetic recharge',type:'income',date:'2026-12-01',amountDecimal:'300.03',accountId:benefit.id,paymentMethodId:verocard.id};
 const debit={...recharge,operationId:randomUUID(),description:'Synthetic food',type:'expense',categoryId:food.id,date:'2026-12-02',amountDecimal:'75.01'};
 const funded=await request(endpoint,'POST',{...recharge,amountDecimal:'200.03'});
 assert.equal(funded.status,201,JSON.stringify(funded.body));
 const spent=await request(endpoint,'POST',debit);
 assert.equal(spent.status,201,JSON.stringify(spent.body));
 const later=await request(endpoint,'POST',{...debit,operationId:randomUUID(),description:'Later food',date:'2026-12-05',amountDecimal:'100.00'});
 assert.equal(later.status,201,JSON.stringify(later.body));
 const id=spent.body.id,path=endpoint+'/'+id;
 const snapshotPath=path+'/edit-snapshot?workspaceId='+workspace.id;
 const snap=await request(snapshotPath);
 assert.equal(snap.status,200,JSON.stringify(snap.body));assert.equal(snap.cache,'private, no-store');
 assert.equal(snap.body.eventId,id);assert.equal(snap.body.amountDecimal,'75.01');
 const gate=(await request('/app-state/stage10-qa-write-gate')).body;
 assert.equal(gate.benefitEditSupported,true);assert.equal(gate.benefitEditReadbackSupported,true);
 assert.equal(gate.benefitReversalSupported,true);assert.equal(gate.benefitReversalReadbackSupported,true);
 const snapshot=validateBenefitEditSnapshot(snap.body,workspace.id,id,gate.benefitBinding);

 const original=await prisma.financialEvent.findUniqueOrThrow({where:{id},include:{ledgerEntries:true}});

 const {reversalIdentity,reversalReceiptPath}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-benefit-reversal-contract');
 const rpath=path+'/reversal',snapshotUrl=path+'/reversal-snapshot?workspaceId='+workspace.id;
 const state=async()=>({
  events:await prisma.financialEvent.findMany({orderBy:{id:'asc'}}),
  ledger:await prisma.ledgerEntry.findMany({orderBy:{id:'asc'}}),
  audit:await prisma.auditLog.findMany({orderBy:{id:'asc'}}),
  receipts:await prisma.cloudMutationReceipt.findMany({orderBy:{id:'asc'}}),
  identities:await prisma.consumedOperationIdentity.findMany({orderBy:{id:'asc'}}),
  appState:await prisma.appState.findMany({orderBy:{workspaceId:'asc'}}),
  benefit:(await request('/finance/benefit-summary?month=2026-12')).body,
  monetary:(await request('/finance/cashflow?month=2026-12')).body.realizedClosing,
  snapshot:(await request(snapshotUrl)).body,
 });
 const baseline=await state();
 assert.equal(baseline.snapshot.remainingDecimal,'75.01');
 assert.equal(baseline.benefit.balance,25.02);assert.equal(baseline.monetary,500);
 const cases=[
  {table:'FinancialEvent',deferred:false},
  {table:'LedgerEntry',deferred:false},
  {table:'AuditLog',deferred:false},
  {table:'CloudMutationReceipt',deferred:true},
 ] as const;
 const operationIds:string[]=[];
 for(const [index,c] of cases.entries()){
  const operationId=randomUUID();operationIds.push(operationId);
  const payload={workspaceId:workspace.id,expectedUpdatedAt:original.updatedAt.toISOString(),date:'2026-12-03',amountDecimal:'10.01',reason:'Synthetic rollback '+index};
  const identity=await reversalIdentity(user.id,id,payload),readPath=reversalReceiptPath(operationId,identity);
  const marker='QA_REVERSAL_ROLLBACK_'+index;
  // Only in fresh, identity-verified fixture database. Static table identifiers.
  await prisma.$executeRawUnsafe("CREATE FUNCTION qa_reversal_atomicity_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '"+marker+"'; END; $$");
  try{
   const ddl=c.deferred?
    'CREATE CONSTRAINT TRIGGER qa_reversal_atomicity_trigger AFTER INSERT ON "'+c.table+'" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION qa_reversal_atomicity_fail()':
    'CREATE TRIGGER qa_reversal_atomicity_trigger AFTER INSERT ON "'+c.table+'" FOR EACH ROW EXECUTE FUNCTION qa_reversal_atomicity_fail()';
   await prisma.$executeRawUnsafe(ddl);
   try{
    observedErrors.length=0;
    const rejected=await request(rpath,'POST',{...payload,operationId});
    assert.equal(rejected.status,500,'Expected injected failure '+c.table);
    assert.ok(observedErrors.some(e=>e.includes(marker)),'Injected failure not observed for '+c.table);
    assert.equal((await request(readPath)).body.status,'pending');
    assert.deepEqual(await state(),baseline,'Atomic state diverged after '+c.table);
    console.log('WEB_FIRST_BENEFIT_REVERSAL_ROLLBACK=PASS after='+c.table+' deferred='+c.deferred+' event_ledger_audit_receipt_identity_revision_balances');
   }finally{await prisma.$executeRawUnsafe('DROP TRIGGER qa_reversal_atomicity_trigger ON "'+c.table+'"');}
  }finally{await prisma.$executeRawUnsafe('DROP FUNCTION qa_reversal_atomicity_fail()');}
 }
 // Once the injected DB fault is removed, the final uncommitted identity can
 // be retried by this test directly: no production/UI automatic re-send.
 const operationId=operationIds[3],payload={workspaceId:workspace.id,expectedUpdatedAt:original.updatedAt.toISOString(),date:'2026-12-03',amountDecimal:'10.01',reason:'Synthetic rollback 3'};
 const committed=await request(rpath,'POST',{...payload,operationId});
 assert.equal(committed.status,201,JSON.stringify(committed.body));
 assert.equal((await request(rpath,'POST',{...payload,operationId})).body.idempotentReplay,true);
 const identity=await reversalIdentity(user.id,id,payload),found=await request(reversalReceiptPath(operationId,identity));
 assert.equal(found.body.status,'found');assert.equal(found.body.eventId,committed.body.eventId);
 const final=await state();
 assert.equal(final.events.length,baseline.events.length+1);
 assert.equal(final.ledger.length,baseline.ledger.length+1);
 assert.equal(final.audit.length,baseline.audit.length+1);
 assert.equal(final.receipts.length,baseline.receipts.length+1);
 assert.equal(final.snapshot.remainingDecimal,'65.00');assert.equal(final.benefit.balance,35.03);assert.equal(final.monetary,500);
 assert.deepEqual(await prisma.financialEvent.findUniqueOrThrow({where:{id},include:{ledgerEntries:true}}),original);
 console.log('WEB_FIRST_BENEFIT_REVERSAL_ATOMICITY_HTTP_JWT_PG17=PASS four_rollback_points deferred_commit exact_replay original_immutable benefit=35.03 monetary=500.00');
}finally{await app.close();await prisma.$disconnect();}
