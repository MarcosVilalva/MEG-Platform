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
const app=Fastify({logger:false});
try{
 const [target]=await prisma.$queryRaw<Array<{db:string;role:string;version:string;port:string}>>`SELECT current_database()::text AS db,current_user::text AS role,current_setting('server_version_num') AS version,current_setting('port') AS port`;
 assert.equal(target.db,uri.pathname.slice(1));assert.equal(target.role,uri.username);
 assert.equal(target.port,'55459');assert.equal(Math.floor(Number(target.version)/10000),17);
 assert.equal(await prisma.user.count(),0);assert.equal(await prisma.financialEvent.count(),0);
 const tag='webfirst-benefit-edit-'+randomUUID(),password='synthetic-'+randomUUID();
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
 const {eventId, type,status,...original}=snap.body;
 const input={...original,operationId:randomUUID(),amountDecimal:'60.01',description:'Edited food',notes:'Edited note'};
 const stats=async()=>({events:await prisma.financialEvent.count(),ledger:await prisma.ledgerEntry.count(),receipts:await prisma.cloudMutationReceipt.count(),audit:await prisma.auditLog.count(),revision:(await prisma.appState.findUniqueOrThrow({where:{workspaceId:workspace.id}})).revision});
 const baseline=await stats();
 assert.equal((await request(endpoint+'/'+funded.body.id+'/edit-snapshot?workspaceId='+workspace.id)).status,404);
 assert.equal((await request(path,'PATCH',{...input,workspaceId:randomUUID()})).status,403);
 assert.equal((await request(path,'PATCH',{...input,accountId:account.id})).status,409);
 assert.equal((await request(path,'PATCH',{...input,status:'planned'})).status,400);
 assert.equal((await request(path,'PATCH',{...input,expectedUpdatedAt:undefined})).status,400);
 const overdraft=await request(path,'PATCH',{...input,operationId:randomUUID(),amountDecimal:'100.04'});
 assert.equal(overdraft.status,409,JSON.stringify(overdraft.body));assert.equal(overdraft.body.error,'INSUFFICIENT_BENEFIT_BALANCE');assert.equal(overdraft.body.insufficientDay,'2026-12-05');
 assert.deepEqual(await stats(),baseline);
 const saved=await request(path,'PATCH',input);
 assert.equal(saved.status,200,JSON.stringify(saved.body));assert.equal(saved.body.id,id);assert.equal(saved.body.status,'paid');assert.equal(saved.body.signedAmount,'-60.01');
 assert.notEqual(saved.body.updatedAt,original.expectedUpdatedAt);
 const receipt=await prisma.cloudMutationReceipt.findUniqueOrThrow({where:{workspaceId_operationId:{workspaceId:workspace.id,operationId:input.operationId}}});
 const {workspaceId,amountDecimal,operationId,...rest}=input;
 const hash=mutationRequestHash({contract:'benefit-update',eventId:id,...rest,type:'expense',amount:Number(amountDecimal),operationId:undefined});
 assert.equal(receipt.requestHash,hash);
 const read=endpoint+'/edit-operation/'+operationId+'?'+new URLSearchParams({workspaceId,month:input.date.slice(0,7),requestHash:hash,eventId:id,expectedUpdatedAt:original.expectedUpdatedAt});
 const found=await request(read);assert.equal(found.body.status,'found',JSON.stringify(found.body));assert.equal(found.body.updatedAt,saved.body.updatedAt);
 assert.equal((await request(read,'GET',undefined,otherToken)).body.status,'blocked');
 assert.equal((await request(path,'PATCH',input,otherToken)).body.error,'OPERATION_ID_REUSED');
 assert.equal((await request(path,'PATCH',input)).body.idempotentReplay,true);
 assert.equal((await request(path,'PATCH',{...input,amountDecimal:'61.01'})).body.error,'OPERATION_ID_REUSED');
 const stale=await request(path,'PATCH',{...input,operationId:randomUUID()});
 assert.equal(stale.body.error,'FINANCIAL_EVENT_STALE_VERSION');
 const after=await stats();assert.deepEqual(after,{...baseline,receipts:baseline.receipts+1,audit:baseline.audit+1});
 const summary=await request('/finance/benefit-summary?month=2026-12');
 assert.deepEqual(summary.body,{month:'2026-12',balance:40.02,credits:200.03,used:160.01});
 const fresh=(await request(snapshotPath)).body;
 const {eventId:unusedId,type:unusedType,status:unusedStatus,...freshFields}=fresh;
 const a={...freshFields,operationId:randomUUID(),description:'Concurrent A',amountDecimal:'61.01'};
 const b={...freshFields,operationId:randomUUID(),description:'Concurrent B',amountDecimal:'62.01'};
 const concurrent=await Promise.all([request(path,'PATCH',a),request(path,'PATCH',b)]);
 assert.deepEqual(concurrent.map(r=>r.status).sort(),[200,409],JSON.stringify(concurrent));
 assert.equal(concurrent.find(r=>r.status===409)?.body.error,'FINANCIAL_EVENT_STALE_VERSION');
 assert.equal((await request(read)).body.status,'blocked');
 const final=await stats();assert.deepEqual(final,{...baseline,receipts:baseline.receipts+2,audit:baseline.audit+2});
 const monetary=await request('/finance/cashflow?month=2026-12');assert.equal(monetary.body.realizedClosing,500);
 console.log('WEB_FIRST_BENEFIT_EDIT_HTTP_JWT_PG17=PASS temporal_overdraft stale concurrent exact_receipt actor ledger monetary=500.00');
}finally{await app.close();await prisma.$disconnect();}
