/** Web First: card purchase and exact receipt over HTTP/JWT/PG17, fresh fixtures only. */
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
const {cardRoutes}=await import('./src/modules/cards/routes');
const {appStateRoutes}=await import('./src/modules/app-state/routes');
const app=Fastify({logger:false});
try{
 const [target]=await prisma.$queryRaw<Array<{db:string;role:string;version:string;port:string}>>`SELECT current_database()::text AS db,current_user::text AS role,current_setting('server_version_num') AS version,current_setting('port') AS port`;
 assert.equal(target.db,uri.pathname.slice(1));assert.equal(target.role,uri.username);
 assert.equal(target.port,'55459');assert.equal(Math.floor(Number(target.version)/10000),17);
 assert.equal(await prisma.user.count(),0);assert.equal(await prisma.financialEvent.count(),0);
 const tag='webfirst-credit-create-'+randomUUID(),password='synthetic-'+randomUUID();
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
 await registerAuth(app);await app.register(authRoutes,{prefix:'/auth'});await app.register(cardRoutes,{prefix:'/cards'});
 await app.register(appStateRoutes,{prefix:'/app-state'});
 const base=await app.listen({host:'127.0.0.1',port:0});
 async function login(email:string){
  const result=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password})});
  assert.equal(result.status,200);const payload=await result.json() as any;
  assert.ok(payload.accessToken);return payload.accessToken as string;
 }
 const token=await login(user.email),otherToken=await login(other.email);
 async function request(path:string,methodName='GET',body?:unknown,jwt=token,workspaceHeader=workspace.id,extraHeaders:Record<string,string>={}){
  const response=await fetch(base+path,{method:methodName,headers:{Authorization:'Bearer '+jwt,'Content-Type':'application/json',...(workspaceHeader?{'X-MEG-Expected-Workspace-Id':workspaceHeader}:{}),...extraHeaders},
   ...(body===undefined?{}:{body:JSON.stringify(body)})});
  return {status:response.status,cache:response.headers.get('cache-control'),body:await response.json() as any};
 }



 const card=await prisma.creditCard.create({data:{
  userId:user.id,name:'Synthetic credit',creditLimit:500,closingDay:25,dueDay:5,isActive:true,
 }});

 const create=await request('/cards/stage10-qa-purchases','POST',{workspaceId:workspace.id,operationId:randomUUID(),cardId:card.id,categoryId:category.id,description:'Synthetic original purchase',purchaseDate:'2026-08-26',amountDecimal:'120.00',installments:3});
 assert.equal(create.status,201,JSON.stringify(create.body));const id=create.body.id;
 const original=()=>prisma.cardPurchase.findUniqueOrThrow({where:{id},include:{entries:{orderBy:{number:'asc'}}}});
 const pay=(month:string,paidAt:string,amount:number)=>request('/cards/'+card.id+'/statements/'+month+'/pay','POST',{accountId:account.id,paymentMethodId:method.id,paidAt,amount,operationId:randomUUID()});
 const firstPayment=await pay('2026-09','2026-09-07',40);
 assert.equal(firstPayment.status,201,JSON.stringify(firstPayment.body));assert.equal(firstPayment.body.paid,true);
 const originalPaid=await original();
 const path='/cards/stage10-qa-purchases/'+id;
 async function snapshot(reversedDecimal:string,remainingDecimal:string){
  const r=await request(path+'/reversal-snapshot?workspaceId='+workspace.id);
  assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.cache,'private, no-store');
  assert.equal(r.body.originalDecimal,'120.00');assert.equal(r.body.reversedDecimal,reversedDecimal);assert.equal(r.body.remainingDecimal,remainingDecimal);assert.equal(r.body.eligible,remainingDecimal!=='0.00');return r.body;
 }
 async function cardView(month:string){const r=await request('/cards?month='+month);assert.equal(r.status,200);return r.body.find((x:any)=>x.id===card.id);}
 const initial=await snapshot('0.00','120.00');
 const gate=(await request('/app-state/stage10-qa-write-gate')).body;assert.equal(gate.creditReversalSupported,true);assert.equal(gate.creditReversalReadbackSupported,true);
 assert.equal((await cardView('2026-10')).usedLimit,80);
 assert.equal((await request(path+'/reversal-snapshot?workspaceId='+randomUUID())).status,403);
 const baselineLedger=await prisma.ledgerEntry.findMany({orderBy:{id:'asc'}}),baselineEvents=await prisma.financialEvent.findMany({orderBy:{id:'asc'}});
 const reversal={workspaceId:workspace.id,operationId:randomUUID(),expectedSnapshot:initial.expectedSnapshot,date:'2026-09-08',statementMonth:'2026-10',amountDecimal:'30.01',reason:'Synthetic partial refund'};
 const first=await request(path+'/reversal','POST',reversal);assert.equal(first.status,201,JSON.stringify(first.body));
 const credit=await prisma.cardPurchase.findUniqueOrThrow({where:{id:first.body.reversalPurchaseId},include:{entries:true}});
 assert.equal(credit.reversalOfPurchaseId,id);assert.equal(credit.totalAmount.toFixed(2),'-30.01');assert.equal(credit.entries[0].statementMonth,'2026-10');assert.equal(credit.entries[0].amount.toFixed(2),'-30.01');
 assert.deepEqual(await original(),originalPaid);
 assert.deepEqual(await prisma.ledgerEntry.findMany({orderBy:{id:'asc'}}),baselineLedger);assert.deepEqual(await prisma.financialEvent.findMany({orderBy:{id:'asc'}}),baselineEvents);
 const readPath='/cards/stage10-qa-purchases/reversal-operation/'+reversal.operationId+'?'+new URLSearchParams({workspaceId:workspace.id,sourcePurchaseId:id,requestHash:first.body.requestHash});
 assert.equal((await request(readPath)).body.status,'found');assert.equal((await request(readPath,'GET',undefined,otherToken)).body.status,'blocked');
 assert.equal((await request(readPath.replace(first.body.requestHash,'f'.repeat(64)))).body.status,'blocked');
 assert.equal((await request(path+'/reversal','POST',reversal)).body.idempotentReplay,true);
 assert.equal((await request(path+'/reversal','POST',{...reversal,amountDecimal:'30.02'})).body.error,'OPERATION_ID_REUSED');
 const jan=await cardView('2026-10');assert.equal(jan.statement.charges,40);assert.equal(jan.statement.credits,30.01);assert.equal(jan.statement.payableAmount,9.99);assert.equal(jan.usedLimit,49.99);assert.equal(jan.availableLimit,450.01);
 const next=await snapshot('30.01','89.99');
 const beforeRejected=await prisma.cardPurchase.count();
 for(const [changes,error] of [[{expectedSnapshot:initial.expectedSnapshot},'QA_CREDIT_REVERSAL_STALE'],[{amountDecimal:'90.00'},'QA_CREDIT_REVERSAL_EXCEEDS_SOURCE'],[{},'QA_CREDIT_REVERSAL_DUPLICATE'],[{date:'2026-08-25'},'QA_CREDIT_REVERSAL_DATE_INVALID']] as const){
  const r=await request(path+'/reversal','POST',{...reversal,expectedSnapshot:next.expectedSnapshot,operationId:randomUUID(),...changes});assert.equal(r.status,409,JSON.stringify(r.body));assert.equal(r.body.error,error);assert.equal(r.body.disposition,'rejected-before-commit');
 }
 assert.equal(await prisma.cardPurchase.count(),beforeRejected);
 assert.equal((await request('/cards/stage10-qa-purchases/'+credit.id+'/reversal-snapshot?workspaceId='+workspace.id)).status,409);
 const originalEdit=await request('/cards/stage10-qa-edit-snapshot/'+id+'?workspaceId='+workspace.id);assert.equal(originalEdit.body.purchase.editable,false);assert.ok(originalEdit.body.purchase.entries.every((e:any)=>!e.editable));
 for(const target of [id,credit.id]){
  assert.equal((await request('/cards/purchases/'+target,'DELETE',{operationId:randomUUID()})).status,409);
  assert.equal((await request('/cards/purchases/'+target,'PATCH',{description:'Forbidden',operationId:randomUUID()})).status,409);
 }
 const suggestions=await request('/cards/stage10-qa-purchase-suggestions?'+new URLSearchParams({workspaceId:workspace.id,query:'Estorno'}));
 assert.equal(suggestions.status,200);assert.deepEqual(suggestions.body.items,[]);
 const paidJan=await pay('2026-10','2026-11-05',9.99);assert.equal(paidJan.status,201,JSON.stringify(paidJan.body));assert.equal(paidJan.body.paid,true);
 const afterJan=await cardView('2026-10');assert.equal(afterJan.statement.payableAmount,0);assert.equal(afterJan.statement.openNetAmount,0);
 const originalAfterPayment=await original();
 const concurrencySnapshot=await snapshot('30.01','89.99');
 const common={...reversal,expectedSnapshot:concurrencySnapshot.expectedSnapshot,date:'2026-10-10',statementMonth:'2026-11',amountDecimal:'60.00'};
 const concurrent=await Promise.all(['A','B'].map(reason=>request(path+'/reversal','POST',{...common,operationId:randomUUID(),reason:'Synthetic concurrent '+reason})));
 assert.deepEqual(concurrent.map(r=>r.status).sort(),[201,409],JSON.stringify(concurrent));assert.equal(concurrent.find(r=>r.status===409)?.body.error,'QA_CREDIT_REVERSAL_STALE');
 const remainder=await snapshot('90.01','29.99');
 const {validateReversalSnapshot,reversalFormRequest,reversalIdentity,reversalReceiptPath}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-credit-reversal-contract');
 const {submitQaCreditReversalLocked,recoverQaCreditReversalLocked}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-credit-durable-reversal');
 const {qaEditReservationKey}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-mutation-reservation');
 const validated=validateReversalSnapshot(remainder,workspace.id,id,card.id);
 const finalForm=reversalFormRequest(validated,{date:'2026-10-11',statementMonth:'2026-11',amountInput:validated.remainingDecimal.replace('.',','),reason:'Synthetic final refund'});
 const map=new Map<string,string>();const storage={getItem:(k:string)=>map.get(k)??null,setItem:(k:string,v:string)=>{map.set(k,v);},removeItem:(k:string)=>{map.delete(k);}};
 let posts=0,refundId='';const op=randomUUID();
 const pending=await submitQaCreditReversalLocked({storage,sessionMatches:()=>true,submit:async(sourceId,body)=>{
  posts++;assert.equal(sourceId,id);const response=await request(path+'/reversal','POST',body);
  assert.equal(response.status,201,JSON.stringify(response.body));refundId=response.body.reversalPurchaseId;
  const {operationId,...payload}=body;assert.equal(response.body.requestHash,(await reversalIdentity(user.id,id,payload)).requestHash);
  throw Error('Simulated ACK loss after actual HTTP commit');
 },lookup:async()=>{throw Error('Simulated receipt unavailable');}},user.id,finalForm.target,finalForm.fields,op);
 assert.equal(pending.phase,'pending');assert.ok(refundId);assert.equal(posts,1);assert.ok(map.has(qaEditReservationKey(user.id)));
 const recovered=await recoverQaCreditReversalLocked({storage,sessionMatches:()=>true,lookup:async i=>(await request(reversalReceiptPath(i.operationId,i))).body},user.id);
 assert.deepEqual(recovered,{phase:'confirmed',purchaseId:refundId});assert.equal(map.size,0);assert.equal(posts,1);
 const exhausted=await snapshot('120.00','0.00');
 const rejected=await submitQaCreditReversalLocked({storage,sessionMatches:()=>true,submit:async(sourceId,body)=>{
  const response=await request(path+'/reversal','POST',body);assert.equal(response.status,409);throw {...response.body,status:response.status,code:response.body.error};
 },lookup:async()=>{throw Error('Unexpected GET');}},user.id,{...finalForm.target,expectedSnapshot:exhausted.expectedSnapshot},{...finalForm.fields,amountDecimal:'0.01'},randomUUID());
 assert.deepEqual(rejected,{phase:'rejected',code:'QA_CREDIT_REVERSAL_EXCEEDS_SOURCE'});assert.equal(map.size,0);
 console.log('WEB_FIRST_CREDIT_REVERSAL_DURABLE_HTTP_JWT_PG17=PASS exact_snapshot one_POST lost_ACK exact_GET exact_rejection');
 const excess=await request(path+'/reversal','POST',{...common,expectedSnapshot:exhausted.expectedSnapshot,operationId:randomUUID(),amountDecimal:'0.01'});assert.equal(excess.body.error,'QA_CREDIT_REVERSAL_EXCEEDS_SOURCE');
 const feb=await cardView('2026-11');assert.equal(feb.statement.charges,40);assert.equal(feb.statement.credits,89.99);assert.equal(feb.statement.payableAmount,0);assert.equal(feb.statement.creditBalance,49.99);assert.equal(feb.usedLimit,0);assert.equal(feb.availableLimit,500);
 const nonPayable=await pay('2026-11','2026-12-05',0.01);assert.equal(nonPayable.status,400,JSON.stringify(nonPayable.body));assert.equal(nonPayable.body.error,'CARD_STATEMENT_NOT_PAYABLE');
 assert.deepEqual(await original(),originalAfterPayment);assert.equal(await prisma.financialEvent.count(),baselineEvents.length+1);assert.equal(await prisma.ledgerEntry.count(),baselineLedger.length+1);
 assert.equal((await request(readPath)).body.status,'found');
 const history=await request('/cards/stage10-qa-installment-history?workspaceId='+workspace.id);assert.equal(history.body.kind,'complete');
 assert.equal(history.body.items.filter((r:any)=>r.purchaseId===credit.id&&r.amountDecimal==='-30.01'&&r.monetaryMovement===false).length,1);
 process.env.MEG_STAGE10_WEB_FIRST_CREDIT_REVERSAL_QA='0';
 const disabledGate=(await request('/app-state/stage10-qa-write-gate')).body;assert.equal(disabledGate.creditReversalSupported,false);assert.equal(disabledGate.creditReversalReadbackSupported,false);
 assert.equal((await request(path+'/reversal-snapshot?workspaceId='+workspace.id)).status,403);
 assert.equal((await request(readPath)).status,403);
 console.log('WEB_FIRST_CREDIT_REVERSAL_HTTP_JWT_PG17=PASS linked_partial_full paid_original invoice_net credit_balance limit cap stale concurrent receipt actor history autocomplete no_bank_mutation gate_off');
}finally{await app.close();await prisma.$disconnect();}
