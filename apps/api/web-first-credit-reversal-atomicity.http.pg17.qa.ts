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
const observedErrors:string[]=[];
app.addHook('onError',async(_req,_reply,error)=>{observedErrors.push(error.message);});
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

 // Independent writer atomicity gate: NO official #699 activation, which remains blocked.
 const {reversalIdentity,reversalReceiptPath}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-credit-reversal-contract');
 const state=async()=>({
  purchases:await prisma.cardPurchase.findMany({orderBy:{id:'asc'}}),
  installments:await prisma.cardInstallment.findMany({orderBy:{id:'asc'}}),
  cards:await prisma.creditCard.findMany({orderBy:{id:'asc'}}),
  controls:await prisma.cardLimitControl.findMany({orderBy:{id:'asc'}}),
  events:await prisma.financialEvent.findMany({orderBy:{id:'asc'}}),
  ledger:await prisma.ledgerEntry.findMany({orderBy:{id:'asc'}}),
  audit:await prisma.auditLog.findMany({orderBy:{id:'asc'}}),
  receipts:await prisma.cloudMutationReceipt.findMany({orderBy:{id:'asc'}}),
  identities:await prisma.consumedOperationIdentity.findMany({orderBy:{id:'asc'}}),
  appState:await prisma.appState.findMany({orderBy:{workspaceId:'asc'}}),
  accounts:await prisma.account.findMany({orderBy:{id:'asc'}}),
  snapshot:(await request(path+'/reversal-snapshot?workspaceId='+workspace.id)).body,
  invoice:await cardView('2026-10'),
 });
 const baseline=await state();
 const activeTriggers=await prisma.$queryRaw<Array<{name:string}>>`SELECT tgname::text AS name FROM pg_trigger WHERE NOT tgisinternal`;
 assert.equal(activeTriggers.length,0,'This gate requires fresh plain schema, NOT identity activation');
 assert.equal(baseline.snapshot.remainingDecimal,'120.00');
 assert.equal(baseline.invoice.usedLimit,80);
 const cases=[
  {table:'CardPurchase',deferred:false},
  {table:'CardInstallment',deferred:false},
  {table:'AuditLog',deferred:false},
  {table:'CloudMutationReceipt',deferred:true},
 ] as const;
 const operationIds:string[]=[];
 for(const [index,c] of cases.entries()){
  const operationId=randomUUID();operationIds.push(operationId);
  const payload={workspaceId:workspace.id,expectedSnapshot:initial.expectedSnapshot,date:'2026-09-08',statementMonth:'2026-10',amountDecimal:'10.01',reason:'Synthetic credit rollback '+index};
  const identity=await reversalIdentity(user.id,id,payload),readPath=reversalReceiptPath(operationId,identity);
  const marker='QA_CREDIT_REVERSAL_ROLLBACK_'+index;
  await prisma.$executeRawUnsafe("CREATE FUNCTION qa_credit_reversal_atomicity_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '"+marker+"'; END; $$");
  try{
   const ddl=c.deferred?
    'CREATE CONSTRAINT TRIGGER qa_credit_reversal_atomicity_trigger AFTER INSERT ON "'+c.table+'" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION qa_credit_reversal_atomicity_fail()':
    'CREATE TRIGGER qa_credit_reversal_atomicity_trigger AFTER INSERT ON "'+c.table+'" FOR EACH ROW EXECUTE FUNCTION qa_credit_reversal_atomicity_fail()';
   await prisma.$executeRawUnsafe(ddl);
   try{
    observedErrors.length=0;
    const rejected=await request(path+'/reversal','POST',{...payload,operationId});
    assert.equal(rejected.status,500,'Expected injected failure '+c.table);
    assert.ok(observedErrors.some(e=>e.includes(marker)),'Injected failure not observed for '+c.table);
    const readback=await request(readPath);
    assert.equal(readback.status,200);assert.equal(readback.body.status,'pending');
    assert.deepEqual(await state(),baseline,'Atomic state diverged after '+c.table);
    console.log('WEB_FIRST_CREDIT_REVERSAL_ROLLBACK=PASS after='+c.table+' deferred='+c.deferred+' purchase_installment_audit_receipt_identity_revision_invoice_limit_bank');
   }finally{await prisma.$executeRawUnsafe('DROP TRIGGER qa_credit_reversal_atomicity_trigger ON "'+c.table+'"');}
  }finally{await prisma.$executeRawUnsafe('DROP FUNCTION qa_credit_reversal_atomicity_fail()');}
 }
 // Explicit test retry of the uncommitted identity only. No automatic UI resend.
 const operationId=operationIds[3],payload={workspaceId:workspace.id,expectedSnapshot:initial.expectedSnapshot,date:'2026-09-08',statementMonth:'2026-10',amountDecimal:'10.01',reason:'Synthetic credit rollback 3'};
 const identity=await reversalIdentity(user.id,id,payload);
 const committed=await request(path+'/reversal','POST',{...payload,operationId});
 assert.equal(committed.status,201,JSON.stringify(committed.body));
 const replay=await request(path+'/reversal','POST',{...payload,operationId});
 assert.equal(replay.status,201);assert.equal(replay.body.idempotentReplay,true);assert.equal(replay.body.reversalPurchaseId,committed.body.reversalPurchaseId);
 const found=await request(reversalReceiptPath(operationId,identity));assert.equal(found.status,200);assert.equal(found.body.status,'found');assert.equal(found.body.reversalPurchaseId,committed.body.reversalPurchaseId);
 const final=await state();
 assert.equal(final.purchases.length,baseline.purchases.length+1);
 assert.equal(final.installments.length,baseline.installments.length+1);
 assert.equal(final.audit.length,baseline.audit.length+1);
 assert.equal(final.receipts.length,baseline.receipts.length+1);
 assert.deepEqual(final.ledger,baseline.ledger);assert.deepEqual(final.events,baseline.events);assert.deepEqual(final.accounts,baseline.accounts);assert.deepEqual(final.appState,baseline.appState);
 assert.deepEqual(final.controls,baseline.controls);assert.deepEqual(final.cards,baseline.cards);
 assert.deepEqual(await original(),originalPaid);
 const reverse=await prisma.cardPurchase.findUniqueOrThrow({where:{id:committed.body.reversalPurchaseId},include:{entries:true}});
 assert.equal(reverse.reversalOfPurchaseId,id);assert.equal(reverse.totalAmount.toFixed(2),'-10.01');assert.equal(reverse.entries.length,1);assert.equal(reverse.entries[0].amount.toFixed(2),'-10.01');assert.equal(reverse.entries[0].statementMonth,'2026-10');
 assert.equal(final.snapshot.remainingDecimal,'109.99');assert.equal(final.invoice.usedLimit,69.99);assert.equal(final.invoice.statement.payableAmount,29.99);assert.equal(final.invoice.availableLimit,430.01);
 assert.deepEqual(final.identities,baseline.identities); // No official claim triggers in this gate.
 console.log('WEB_FIRST_CREDIT_REVERSAL_ATOMICITY_HTTP_JWT_PG17=PASS four_rollback_points deferred_commit exact_replay original_immutable invoice=29.99 used_limit=69.99 no_bank_mutation IDENTITY_ACTIVATION_NOT_TESTED');
}finally{await app.close();await prisma.$disconnect();}
