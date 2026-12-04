/** Web First: exact edit receipt over real loopback HTTP/JWT/PG17.
 * Run only by the fresh disposable cluster runner. No server startup/cron. */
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
 const tag='webfirst-edit-'+randomUUID(),password='synthetic-'+randomUUID();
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
 if(kind==='historical'){
  // The existing workbench entry is intentionally not started; it is restricted
  // to its own dedicated database. Exercise the identical readback registrar
  // and actual historical writer under the existing disposable writer guard.
  registerStage10EditReadback(app,'/finance/events/stage10-historical-edit-operation/:operationId','historical',()=>{
   try{assertIsolatedHistoricalWriteDestination();return process.env.MEG_STAGE10_HISTORICAL_DISPOSABLE_WRITE_TEST==='1';}catch{return false;}
  });
  const schema=z.object({operationId:z.string().uuid(),expectedRevision:z.number().int().nonnegative(),
   expectedUpdatedAt:z.string().datetime({offset:true}),description:z.string().trim().min(1).max(160),
   notes:z.string().max(1000),amount:z.number().finite().positive().optional()}).strict();
  app.patch('/finance/events/:id/stage10-historical-edit',{preHandler:app.authorize(['ADMIN','MANAGER'])},async(req,reply)=>{
   const body=schema.safeParse(req.body);if(!body.success)return reply.code(400).send({error:'INVALID_HISTORICAL_EDIT_PAYLOAD'});
   return updateHistoricalExpenseInIsolatedQa(req.user.sub,(req.params as {id:string}).id,body.data);
  });
 }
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

 const gatePath='/app-state/stage10-qa-write-gate';
 const incomeCategory=await prisma.category.create({data:{userId:user.id,name:'Synthetic income',group:'RECEITAS',type:'income',isActive:true}});
 const input={description:'Synthetic income',type:'income',status:'planned',date:'2026-12-03',amount:123.45,
  accountId:account.id,categoryId:incomeCategory.id,paymentMethodId:method.id,operationId:randomUUID()};
 assert.equal((await request(gatePath)).body.incomeSupported,false);
 assert.equal((await request('/finance/events','POST',input)).status,400);
 const cash=await prisma.paymentMethod.create({data:{userId:user.id,name:'DINHEIRO',type:'cash',isActive:true}});
 const deposit=await prisma.paymentMethod.create({data:{userId:user.id,name:'DEPÓSITO BANCÁRIO',type:'transfer',isActive:true}});
 const gate=await request(gatePath);
 assert.equal(gate.status,200);assert.equal(gate.body.incomeSupported,true);
 assert.deepEqual(new Set(gate.body.incomePaymentMethodIds),new Set([method.id,cash.id,deposit.id]));
 assert.equal(gate.body.workspaceId,workspace.id);
 const invalid=await prisma.paymentMethod.create({data:{userId:user.id,name:'VEROCARD',type:'credit',isActive:true}});
 for(const patch of [{amount:-1},{amount:1.001},{categoryId:category.id},{paymentMethodId:invalid.id},{date:'2026-02-30'}]){
  const result=await request('/finance/events','POST',{...input,...patch,operationId:randomUUID()});
  assert.ok(result.status>=400&&result.status<500,JSON.stringify({patch,status:result.status,body:result.body}));
 }
 assert.equal((await request('/finance/events','POST',input,token,'')).status,400);
 assert.ok((await request('/finance/events','POST',input,token,randomUUID())).status>=400);
 assert.equal(await prisma.financialEvent.count(),0);
 let total=0;
 for(const [index,m] of [method,cash,deposit].entries()){
  const body={...input,description:'Synthetic income '+index,paymentMethodId:m.id,operationId:randomUUID()};
  const created=await request('/finance/events','POST',body);
  assert.equal(created.status,201,JSON.stringify(created.body));
  const e=await prisma.financialEvent.findUniqueOrThrow({where:{id:created.body.id},include:{ledgerEntries:true}});
  assert.equal(e.type,'income');assert.equal(e.status,'paid');assert.equal(e.legacyTransactionId,e.id);
  assert.equal(Number(e.amount),123.45);assert.equal(e.accountId,account.id);assert.equal(e.paymentMethodId,m.id);
  assert.equal(e.ledgerEntries.length,1);assert.equal(Number(e.ledgerEntries[0].debit),123.45);assert.equal(Number(e.ledgerEntries[0].credit),0);
  const receipt=await prisma.cloudMutationReceipt.findUniqueOrThrow({where:{workspaceId_operationId:{workspaceId:workspace.id,operationId:body.operationId}}});
  assert.equal((receipt.response as any).id,e.id);assert.equal((receipt.response as any).type,'income');
  const count=await prisma.financialEvent.count();
  const replay=await request('/finance/events','POST',body);assert.equal(replay.status,201);assert.equal(replay.body.id,e.id);
  assert.equal(await prisma.financialEvent.count(),count);
  const changed=await request('/finance/events','POST',{...body,amount:99});assert.equal(changed.status,409);
  const path='/finance/events/stage10-qa-operation/'+body.operationId+'?month=2026-12&workspaceId='+workspace.id;
  const read=await request(path);assert.equal(read.status,200);assert.equal(read.body.status,'found',JSON.stringify(read.body));assert.equal(read.body.eventId,e.id);
  assert.equal((await request(path,'GET',undefined,otherToken)).body.status,'blocked');
  total+=123.45;
 }
 assert.equal(await prisma.financialEvent.count(),3);assert.equal(await prisma.ledgerEntry.count(),3);
 const state=await prisma.appState.findUniqueOrThrow({where:{workspaceId:workspace.id}});
 assert.equal(state.revision,4);
 const rows=(state.state as any).transactions;assert.equal(rows.length,3);
 for(const row of rows){assert.equal(row.type,'income');assert.equal(row.situation,'RECEBIDO');assert.equal(row.incomeAmount,123.45);}
 const summary=await request('/finance/summary?month=2026-12');
 assert.equal(summary.status,200);
 assert.equal(summary.body.realizedIncome,370.35);assert.equal(summary.body.realizedResult,370.35);assert.equal(summary.body.pendingCount,0);
 const flow=await request('/finance/cashflow?month=2026-12');assert.equal(flow.status,200);assert.equal(flow.body.realizedClosing,870.35);
 console.log('WEB_FIRST_INCOME_SUMMARY_AND_CASHFLOW=PASS');
 console.log('WEB_FIRST_INCOME_HTTP_JWT_PG17=PASS total='+total.toFixed(2));
}finally{await app.close();await prisma.$disconnect();}
