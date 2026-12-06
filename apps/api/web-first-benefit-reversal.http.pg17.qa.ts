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
 const {validateReversalSnapshot,reversalFormRequest,reversalSnapshotPath:clientSnapshotPath}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-benefit-reversal-contract');
 const reversalSnapshotPath=clientSnapshotPath(id,workspace.id);
 async function checkReversalSnapshot(reversedDecimal:string,remainingDecimal:string){
  const r=await request(reversalSnapshotPath);
  assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.cache,'private, no-store');
  assert.deepEqual(r.body,{workspaceId:workspace.id,sourceEventId:id,expectedUpdatedAt:original.updatedAt.toISOString(),
   description:original.description,sourceDate:'2026-12-02',accountId:benefit.id,paymentMethodId:verocard.id,
   originalDecimal:'75.01',reversedDecimal,remainingDecimal,eligible:remainingDecimal!=='0.00'});
  return validateReversalSnapshot(r.body,workspace.id,id,{accountId:benefit.id,paymentMethodId:verocard.id});
 }
 await checkReversalSnapshot('0.00','75.01');
 assert.equal((await request(endpoint+'/'+funded.body.id+'/reversal-snapshot?workspaceId='+workspace.id)).status,409);
 assert.equal((await request(reversalSnapshotPath.replace(workspace.id,randomUUID()))).status,403);
 assert.equal((await request(reversalSnapshotPath+'&extra=1')).status,400);

 const op=randomUUID(),rpath=path+'/reversal';
 const reversal={workspaceId:workspace.id,operationId:op,expectedUpdatedAt:snap.body.expectedUpdatedAt,date:'2026-12-03',amountDecimal:'30.01',reason:'Synthetic return A'};
 const {linkedBenefitReversals,benefitReversalBudget}=await import('./src/modules/finance/benefit-reversal-link');
 const prev=await prisma.financialEvent.findMany({where:linkedBenefitReversals(workspace.id,id),select:{amount:true,sourcePayload:true}});
 assert.equal(original.amount.toString(),'75.01');assert.equal(original.signedAmount.toString(),'-75.01');assert.equal(original.ledgerEntries[0].credit.toString(),'75.01');
 assert.deepEqual(prev,[]);assert.equal(benefitReversalBudget(original.amount.toString(),[],reversal.amountDecimal).status,'allowed');
 const first=await request(rpath,'POST',reversal);
 assert.equal(first.status,201,JSON.stringify(first.body));assert.equal(first.body.sourceEventId,id);assert.equal(first.body.amountDecimal,'30.01');assert.equal(first.body.idempotentReplay,false);
 const receiptPath=endpoint+'/reversal-operation/'+op+'?'+new URLSearchParams({workspaceId:workspace.id,sourceEventId:id,requestHash:first.body.requestHash});
 const proof=await request(receiptPath);assert.equal(proof.body.status,'found');assert.equal(proof.body.eventId,first.body.eventId);assert.equal(proof.cache,'private, no-store');
 assert.equal((await request(receiptPath,'GET',undefined,otherToken)).body.status,'blocked');
 assert.equal((await request(receiptPath.replace(first.body.requestHash,'f'.repeat(64)))).body.status,'blocked');
 assert.equal((await request(rpath,'POST',reversal)).body.idempotentReplay,true);
 assert.equal((await request(rpath,'POST',reversal,otherToken)).body.error,'OPERATION_ID_REUSED');
 assert.equal((await request(rpath,'POST',{...reversal,amountDecimal:'30.02'})).body.error,'OPERATION_ID_REUSED');
 const returned=await prisma.financialEvent.findUniqueOrThrow({where:{id:first.body.eventId},include:{ledgerEntries:true}});
 await checkReversalSnapshot('30.01','45.00');
 assert.equal((await request(endpoint+'/'+returned.id+'/reversal-snapshot?workspaceId='+workspace.id)).status,409);

 assert.equal(returned.type,'expense');assert.equal(returned.signedAmount.toFixed(2),'30.01');assert.equal(returned.categoryId,original.categoryId);assert.equal(returned.accountId,benefit.id);
 assert.equal(returned.ledgerEntries[0].debit.toFixed(2),'30.01');assert.equal(returned.ledgerEntries[0].credit.toFixed(2),'0.00');
 assert.deepEqual(await prisma.financialEvent.findUniqueOrThrow({where:{id},include:{ledgerEntries:true}}),original);
 assert.deepEqual((await request('/finance/benefit-summary?month=2026-12')).body,{month:'2026-12',balance:55.03,credits:230.04,used:175.01});
 assert.equal((await request('/finance/cashflow?month=2026-12')).body.realizedClosing,500);
 const eventCount=await prisma.financialEvent.count(),ledgerCount=await prisma.ledgerEntry.count(),receiptCount=await prisma.cloudMutationReceipt.count();
 for(const [patch,error] of [
  [{operationId:randomUUID(),amountDecimal:'45.01'},'QA_BENEFIT_REVERSAL_EXCEEDS_SOURCE'],
  [{operationId:randomUUID()},'QA_BENEFIT_REVERSAL_DUPLICATE'],
  [{operationId:randomUUID(),date:'2026-12-01'},'QA_BENEFIT_REVERSAL_DATE_INVALID'],
  [{operationId:randomUUID(),expectedUpdatedAt:'2026-12-01T00:00:00.000Z'},'FINANCIAL_EVENT_STALE_VERSION'],
 ] as const){
  const rejected=await request(rpath,'POST',{...reversal,...patch});assert.equal(rejected.status,409,JSON.stringify(rejected.body));assert.equal(rejected.body.error,error);
 }
 assert.equal((await request(rpath,'POST',{...reversal,operationId:randomUUID(),amountDecimal:'0.001'})).status,400);
 assert.equal((await request(endpoint+'/'+first.body.eventId+'/reversal','POST',{...reversal,operationId:randomUUID(),expectedUpdatedAt:returned.updatedAt.toISOString()})).body.error,'QA_BENEFIT_REVERSAL_SOURCE_INVALID');
 for(const target of [id,first.body.eventId]){
  const edit={operationId:randomUUID(),description:'Forbidden alteration',type:'expense',date:'2026-12-02',amount:75.01,accountId:benefit.id,paymentMethodId:verocard.id,categoryId:food.id};
  const denied=await request('/finance/benefit-events/'+target,'PATCH',edit);assert.equal(denied.body.error,'QA_BENEFIT_REVERSAL_LINK_PROTECTED',JSON.stringify(denied.body));
  assert.equal((await request('/finance/events/'+target,'DELETE',{})).status,409);
 }
 assert.equal(await prisma.financialEvent.count(),eventCount);assert.equal(await prisma.ledgerEntry.count(),ledgerCount);assert.equal(await prisma.cloudMutationReceipt.count(),receiptCount);
 const concurrent=await Promise.all(['B','C'].map(reason=>request(rpath,'POST',{...reversal,operationId:randomUUID(),amountDecimal:'30.00',date:'2026-12-04',reason:'Synthetic return '+reason})));
 assert.deepEqual(concurrent.map(r=>r.status).sort(),[201,409],JSON.stringify(concurrent));
 assert.equal(concurrent.find(r=>r.status===409)?.body.error,'QA_BENEFIT_REVERSAL_EXCEEDS_SOURCE');
 const formSnapshot=await checkReversalSnapshot('60.01','15.00');
 const {submitQaBenefitReversalLocked,recoverQaBenefitReversalLocked}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-benefit-durable-reversal');
 const {reversalIdentity,reversalReceiptPath}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-benefit-reversal-contract');
 const map=new Map<string,string>();const storage={getItem:(k:string)=>map.get(k)??null,setItem:(k:string,v:string)=>{map.set(k,v);},removeItem:(k:string)=>{map.delete(k);}};
 const {target:targetReversal,fields:finalFields}=reversalFormRequest(formSnapshot,{date:'2026-12-05',amountInput:formSnapshot.remainingDecimal.replace('.',','),reason:'Synthetic final return'}),finalOp=randomUUID();
 let posts=0,finalEventId='';
 const lost=await submitQaBenefitReversalLocked({storage,sessionMatches:()=>true,submit:async(eventId,body)=>{
  posts++;assert.equal(eventId,id);const response=await request(rpath,'POST',body);
  assert.equal(response.status,201,JSON.stringify(response.body));finalEventId=response.body.eventId;
  const {operationId,...payload}=body;
  assert.equal(response.body.requestHash,(await reversalIdentity(user.id,id,payload)).requestHash);
  throw Error('Simulated ACK loss after actual HTTP commit');
 },lookup:async()=>{throw Error('Simulated readback unavailable');}},user.id,targetReversal,finalFields,finalOp);
 assert.equal(lost.phase,'pending');assert.equal(posts,1);assert.ok(finalEventId);assert.ok(map.has(qaEditReservationKey(user.id)));
 const recovered=await recoverQaBenefitReversalLocked({storage,sessionMatches:()=>true,lookup:async i=>(await request(reversalReceiptPath(i.operationId,i))).body},user.id);
 assert.deepEqual(recovered,{phase:'confirmed',eventId:finalEventId});assert.equal(posts,1);assert.equal(map.size,0);
 const rejection=await submitQaBenefitReversalLocked({storage,sessionMatches:()=>true,submit:async(eventId,body)=>{
  const response=await request(rpath,'POST',body);
  assert.equal(response.status,409);throw {...response.body,status:response.status,code:response.body.error};
 },lookup:async()=>{throw Error('Unexpected receipt query');}},user.id,targetReversal,{...finalFields,amountDecimal:'0.01'},randomUUID());
 assert.deepEqual(rejection,{phase:'rejected',code:'QA_BENEFIT_REVERSAL_EXCEEDS_SOURCE'});assert.equal(map.size,0);
 console.log('WEB_FIRST_BENEFIT_REVERSAL_DURABLE_HTTP_JWT_PG17=PASS one_POST lost_ACK exact_GET identity_release exact_rejection');
 assert.equal((await request(rpath,'POST',{...reversal,operationId:randomUUID(),amountDecimal:'0.01',date:'2026-12-05',reason:'Synthetic over-return'})).body.error,'QA_BENEFIT_REVERSAL_EXCEEDS_SOURCE');
 assert.deepEqual(await prisma.financialEvent.findUniqueOrThrow({where:{id},include:{ledgerEntries:true}}),original);
 assert.deepEqual((await request('/finance/benefit-summary?month=2026-12')).body,{month:'2026-12',balance:100.03,credits:275.04,used:175.01});
 assert.equal((await request('/finance/cashflow?month=2026-12')).body.realizedClosing,500);
 assert.equal((await request(receiptPath)).body.status,'found');
 const exhausted=await checkReversalSnapshot('75.01','0.00');
 assert.throws(()=>reversalFormRequest(exhausted,{date:'2026-12-06',amountInput:'0,01',reason:'Blocked'}));
 console.log('WEB_FIRST_BENEFIT_REVERSAL_FORM_CONTRACT_HTTP_JWT_PG17=PASS exact_snapshot user_fields use_remaining exhausted no_second_POST');
 const beforeDisable=await prisma.financialEvent.count();
 process.env.MEG_STAGE10_WEB_FIRST_BENEFIT_REVERSAL_QA='0';
 const disabledGate=(await request('/app-state/stage10-qa-write-gate')).body;assert.equal(disabledGate.benefitReversalSupported,false);assert.equal(disabledGate.benefitReversalReadbackSupported,false);
 assert.equal((await request(rpath,'POST',{...reversal,operationId:randomUUID()})).status,403);
 assert.equal((await request(receiptPath)).status,403);assert.equal(await prisma.financialEvent.count(),beforeDisable);
 assert.equal((await request(reversalSnapshotPath)).status,403);
 console.log('WEB_FIRST_BENEFIT_REVERSAL_SNAPSHOT_HTTP_JWT_PG17=PASS initial partial concurrent exhausted invalid_source workspace query no_store gate_off');
 console.log('WEB_FIRST_BENEFIT_REVERSAL_HTTP_JWT_PG17=PASS partial full cap duplicate concurrent exact_receipt actor original_immutable ledger monetary_neutral gate_off balance=100.03');
}finally{await app.close();await prisma.$disconnect();}
