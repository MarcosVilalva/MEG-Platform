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
 const tag='webfirst-monetary-policy-'+randomUUID(),password='synthetic-'+randomUUID();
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

 const fixed=await prisma.category.create({data:{userId:user.id,name:'Rent',group:'Fixo',type:'expense',isActive:true}});
 const body={description:'Synthetic fixed cost',type:'expense',status:'planned',date:'2026-12-03',amount:100.03,accountId:account.id,categoryId:fixed.id,paymentMethodId:method.id,operationId:randomUUID()};
 const paid=await request('/finance/events','POST',body);assert.equal(paid.status,201,JSON.stringify(paid.body));assert.equal(paid.body.status,'paid');
 const pending=await request('/finance/events','POST',{...body,description:'Synthetic ordinary pending',amount:50.01,categoryId:category.id,operationId:randomUUID()});assert.equal(pending.status,201,JSON.stringify(pending.body));assert.equal(pending.body.status,'planned');
 const refund=await request('/finance/events','POST',{...body,description:'Synthetic existing refund',amount:-20.01,status:'paid',categoryId:category.id,operationId:randomUUID()});assert.equal(refund.status,201,JSON.stringify(refund.body));assert.equal(refund.body.status,'paid');assert.equal(String(refund.body.signedAmount),'20.01');
 const {brlFromCanonicalExpense,brlSignedDecimal}=await import('../web/src/meg-web-evolution/stage10/brl-money-mask');
 const events=(await request('/finance/events/month?month=2026-12')).body.items;
 const original=events.find((e:any)=>e.id===refund.body.id);
 assert.equal(brlSignedDecimal(brlFromCanonicalExpense(original.amount,original.signedAmount)),'-20.01');
 const revision=(await prisma.appState.findUniqueOrThrow({where:{workspaceId:workspace.id}})).revision;
 const edit={description:'Synthetic refund corrected text',amount:-20.01,date:'2026-12-03',status:'paid',accountId:account.id,categoryId:category.id,paymentMethodId:method.id,notes:'Preserve refund',expectedRevision:revision,expectedUpdatedAt:original.updatedAt,operationId:randomUUID()};
 const path='/finance/events/'+original.id+'/stage10-qa-edit';
 const wrong=await request(path,'PATCH',{...edit,amount:20.01,operationId:randomUUID()});
 assert.equal(wrong.status,409,JSON.stringify(wrong.body));assert.equal(wrong.body.error,'STAGE10_QA_SIGN_CHANGE_REQUIRES_SPECIAL_WRITER');
 const saved=await request(path,'PATCH',edit);assert.equal(saved.status,200,JSON.stringify(saved.body));
 const actual=await prisma.financialEvent.findUniqueOrThrow({where:{id:original.id},include:{ledgerEntries:true}});
 assert.equal(String(actual.signedAmount),'20.01');assert.equal(String(actual.amount),'20.01');assert.equal(actual.ledgerEntries.length,1);assert.equal(String(actual.ledgerEntries[0].debit),'20.01');assert.equal(Number(actual.ledgerEntries[0].credit),0);
 const planned=await prisma.financialEvent.findUniqueOrThrow({where:{id:pending.body.id},include:{ledgerEntries:true}});assert.equal(planned.ledgerEntries.length,0);
 const fix=await prisma.financialEvent.findUniqueOrThrow({where:{id:paid.body.id},include:{ledgerEntries:true}});assert.equal(String(fix.ledgerEntries[0].credit),'100.03');
 const state=await prisma.appState.findUniqueOrThrow({where:{workspaceId:workspace.id}});const rows=(state.state as any).transactions;
 assert.equal(rows.find((x:any)=>x.id===actual.id).amount,-20.01);assert.equal(rows.length,3);
 assert.equal(await prisma.financialEvent.count(),3);assert.equal(await prisma.ledgerEntry.count(),2);assert.equal(await prisma.cloudMutationReceipt.count(),4);
 const flow=(await request('/finance/cashflow?month=2026-12')).body;assert.equal(flow.realizedClosing,419.98);
 console.log('WEB_FIRST_MONETARY_POLICY_HTTP_JWT_PG17=PASS fixed_paid ordinary_planned refund_sign_preserved sign_flip_blocked balance=419.98');
}finally{await app.close();await prisma.$disconnect();}
