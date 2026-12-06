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
const {z}=await import('zod');
const {prisma,Prisma,LicenseStatus,UserRole,UserStatus}=await import('@meg/database');
const {registerAuth}=await import('./src/plugins/auth');
const {authRoutes}=await import('./src/modules/auth/routes');
const {financeRoutes}=await import('./src/modules/finance/routes');
const {financeBenefitEventRoutes}=await import('./src/modules/finance/benefit-event-routes');
const {appStateRoutes}=await import('./src/modules/app-state/routes');
const {registerStage10EditReadback}=await import('./src/modules/finance/stage10-qa-edit-readback');
const {assertIsolatedHistoricalWriteDestination,updateHistoricalExpenseInIsolatedQa}=await import('./src/modules/finance/stage10-historical-text-edit');
const {buildEditReadbackIdentity,editReadbackPath}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-edit-readback-contract');
const {runQaDurableEditLocked,recoverQaDurableEditLocked}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-durable-edit');
const app=Fastify({logger:false});
try{
 const [target]=await prisma.$queryRaw<Array<{db:string;role:string;version:string;port:string}>>`SELECT current_database()::text AS db,current_user::text AS role,current_setting('server_version_num') AS version,current_setting('port') AS port`;
 assert.equal(target.db,uri.pathname.slice(1));assert.equal(target.role,uri.username);
 assert.equal(target.port,'55459');assert.equal(Math.floor(Number(target.version)/10000),17);
 assert.equal(await prisma.user.count(),0);assert.equal(await prisma.financialEvent.count(),0);
 const tag='webfirst-benefit-'+randomUUID(),password='synthetic-'+randomUUID();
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
 const recharge={workspaceId:workspace.id,operationId:randomUUID(),description:'Synthetic recharge',type:'income',date:'2026-12-01',amountDecimal:'200.03',accountId:benefit.id,paymentMethodId:verocard.id};
 const debit={...recharge,operationId:randomUUID(),description:'Synthetic food',type:'expense',categoryId:food.id,date:'2026-12-02',amountDecimal:'75.01'};
 assert.equal((await fetch(base+endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(recharge)})).status,401);
 for(const patch of [{workspaceId:randomUUID()},{accountId:account.id},{paymentMethodId:method.id},{amountDecimal:'1.001'},{date:'2026-02-30'},{status:'planned'}]){
  const response=await request(endpoint,'POST',{...recharge,...patch,operationId:randomUUID()});
  assert.equal(response.status, ('accountId' in patch || 'paymentMethodId' in patch) ? 409 : ('workspaceId' in patch ? 403 : 400), JSON.stringify({patch,response}));
 }
 process.env.MEG_STAGE10_WEB_FIRST_BENEFIT_QA='0';
 assert.equal((await request(endpoint,'POST',recharge)).status,403);
 process.env.MEG_STAGE10_WEB_FIRST_BENEFIT_QA='1';
 assert.equal(await prisma.financialEvent.count(),0);
 assert.equal(await prisma.ledgerEntry.count(),0);
 const funded=await request(endpoint,'POST',recharge);
 assert.equal(funded.status,201,JSON.stringify(funded.body));
 const spent=await request(endpoint,'POST',debit);
 assert.equal(spent.status,201,JSON.stringify(spent.body));
 for(const [response,body,signed] of [[funded,recharge,200.03],[spent,debit,-75.01]] as const){
  const e=await prisma.financialEvent.findUniqueOrThrow({where:{id:response.body.id},include:{ledgerEntries:true}});
  assert.equal(e.status,'paid');assert.equal(e.accountId,benefit.id);assert.equal(e.paymentMethodId,verocard.id);
  assert.equal(Number(e.signedAmount),signed);assert.equal(e.ledgerEntries.length,1);assert.equal(e.ledgerEntries[0].accountId,benefit.id);
  assert.equal(Number(e.ledgerEntries[0].debit),Math.max(signed,0));assert.equal(Number(e.ledgerEntries[0].credit),Math.max(-signed,0));
  const receipt=await prisma.cloudMutationReceipt.findUniqueOrThrow({where:{workspaceId_operationId:{workspaceId:workspace.id,operationId:body.operationId}}});
  assert.equal(receipt.mutationType,'BENEFIT_EVENT_CREATE');
  assert.equal((receipt.response as any).id,e.id);
  assert.equal(await prisma.auditLog.count({where:{userId:user.id,entityId:e.id,action:'BENEFIT_EVENT_CREATED'}}),1);
 }
 const replay=await request(endpoint,'POST',debit);
 assert.equal(replay.status,201);assert.equal(replay.body.id,spent.body.id);assert.equal(replay.body.idempotentReplay,true);
 const changed=await request(endpoint,'POST',{...debit,amountDecimal:'75.02'});
 assert.equal(changed.status,409);assert.equal(changed.body.error,'OPERATION_ID_REUSED');
 assert.equal(changed.body.disposition,undefined);
 const denied=await request(endpoint,'POST',{...debit,description:'Synthetic overdraw',operationId:randomUUID(),amountDecimal:'125.03'});
 assert.equal(denied.status,409);assert.equal(denied.body.error,'INSUFFICIENT_BENEFIT_BALANCE');assert.equal(denied.body.disposition,'rejected-before-commit');
 const summary=await request('/finance/benefit-summary?month=2026-12');
 assert.equal(summary.status,200);assert.deepEqual(summary.body,{month:'2026-12',balance:125.02,credits:200.03,used:75.01});
 const monetary=await request('/finance/summary?month=2026-12');
 assert.equal(monetary.status,200);assert.equal(monetary.body.realizedIncome,0);assert.equal(monetary.body.realizedExpense,0);
 const flow=await request('/finance/cashflow?month=2026-12');assert.equal(flow.status,200);assert.equal(flow.body.realizedClosing,500);
 assert.equal(await prisma.financialEvent.count(),2);assert.equal(await prisma.ledgerEntry.count(),2);
 assert.equal(await prisma.cloudMutationReceipt.count(),2);assert.equal(await prisma.cardPurchase.count(),0);assert.equal(await prisma.cardInstallment.count(),0);
 console.log('WEB_FIRST_BENEFIT_QA_HTTP_JWT_PG17=PASS credits=200.03 used=75.01 benefit=125.02 monetary=500.00 events=2 ledger=2 receipts=2');
}finally{await app.close();await prisma.$disconnect();}
