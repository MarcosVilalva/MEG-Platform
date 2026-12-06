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
 const tag='webfirst-archive-'+randomUUID(),password='synthetic-'+randomUUID();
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

 const endpoint='/finance/events';
 const incomeCategory=await prisma.category.create({data:{userId:user.id,name:'Synthetic income',group:'RECEITAS',type:'income',isActive:true}});
 await prisma.paymentMethod.create({data:{userId:user.id,name:'DINHEIRO',type:'cash',isActive:true}});
 await prisma.paymentMethod.create({data:{userId:user.id,name:'DEPÓSITO BANCÁRIO',type:'transfer',isActive:true}});
 const baseInput={description:'Synthetic receipt',type:'income',status:'paid',date:'2026-12-03',amount:200.03,accountId:account.id,categoryId:incomeCategory.id,paymentMethodId:method.id,operationId:randomUUID()};
 const received=await request(endpoint,'POST',baseInput);assert.equal(received.status,201,JSON.stringify(received.body));
 const expense=await request(endpoint,'POST',{...baseInput,type:'expense',description:'Synthetic later expense',date:'2026-12-05',amount:650,categoryId:category.id,operationId:randomUUID()});assert.equal(expense.status,201,JSON.stringify(expense.body));
 const gate=()=>request('/app-state/stage10-qa-write-gate');
 assert.equal((await gate()).body.archiveSupported,true);
 const incomeEvent=await prisma.financialEvent.findUniqueOrThrow({where:{id:received.body.id}});
 const revision=(await gate()).body.revision;
 const bad={workspaceId:workspace.id,expectedRevision:revision,expectedUpdatedAt:incomeEvent.updatedAt.toISOString(),operationId:randomUUID()};
 const result=await request(endpoint+'/'+incomeEvent.id+'/stage10-qa-archive','POST',bad);
 assert.equal(result.status,409,JSON.stringify(result.body));assert.equal(result.body.error,'INSUFFICIENT_ACCOUNT_BALANCE');
 const before=await prisma.financialEvent.findUniqueOrThrow({where:{id:expense.body.id},include:{ledgerEntries:true}});
 const payload={...bad,expectedUpdatedAt:before.updatedAt.toISOString(),operationId:randomUUID()};
 const path=endpoint+'/'+before.id+'/stage10-qa-archive';
 assert.equal((await request(path,'POST',{...payload,workspaceId:randomUUID()})).status,403);
 assert.equal((await request(path,'POST',{...payload,expectedRevision:revision-1})).status,409);
 const {submitArchiveLocked}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-archive-contract');
 const {recoverQaDurableEditLocked}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-durable-edit');
 const {editReadbackPath}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-edit-readback-contract');
 const {qaEditReservationKey}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-mutation-reservation');
 const m=new Map<string,string>(),storage={getItem:(k:string)=>m.get(k)??null,setItem:(k:string,v:string)=>{m.set(k,v);},removeItem:(k:string)=>{m.delete(k);}};
 let posts=0,offline=true;
 const ports={storage,sessionMatches:()=>true,submit:async(body:any)=>{posts++;const saved=await request(path,'POST',body);assert.equal(saved.status,200,JSON.stringify(saved.body));assert.equal(saved.body.id,before.id);throw Error('ACK_LOST_AFTER_COMMIT');},
  lookup:async(i:any)=>{if(offline)throw Error('GET_UNAVAILABLE');return (await request(editReadbackPath(before.id,payload.operationId,i))).body;}};
 await assert.rejects(()=>submitArchiveLocked(ports,user.id,before.id,payload));
 assert.ok(m.get(qaEditReservationKey(user.id)));assert.equal(posts,1);
 await assert.rejects(()=>submitArchiveLocked(ports,user.id,before.id,payload));assert.equal(posts,1);
 offline=false;
 assert.equal(await recoverQaDurableEditLocked(storage,user.id,()=>true,async i=>ports.lookup(i.readback)),'confirmed');assert.equal(m.size,0);assert.equal(posts,1);
 console.log('WEB_FIRST_ARCHIVE_DURABLE_HTTP_JWT_PG17=PASS lost_ack no_second_post exact_receipt');
 const archived=await prisma.financialEvent.findUniqueOrThrow({where:{id:before.id},include:{ledgerEntries:true}});
 assert.equal(archived.status,'archived');assert.ok(archived.archivedAt);assert.equal(archived.ledgerEntries.length,0);assert.equal(String(archived.amount),'650');
 const receipt=await prisma.cloudMutationReceipt.findUniqueOrThrow({where:{workspaceId_operationId:{workspaceId:workspace.id,operationId:payload.operationId}}});
 const query=new URLSearchParams({workspaceId:workspace.id,eventId:before.id,expectedRevision:String(revision),expectedUpdatedAt:payload.expectedUpdatedAt,requestHash:receipt.requestHash});
 const read=endpoint+'/stage10-qa-archive-operation/'+payload.operationId+'?'+query;
 assert.equal((await request(read)).body.status,'found');assert.equal((await request(read,'GET',undefined,otherToken)).body.status,'blocked');
 assert.equal((await request(path,'POST',payload)).body.idempotentReplay,true);
 assert.equal((await request(path,'POST',payload,otherToken)).status,409);
 assert.equal(await prisma.financialEvent.count(),2);assert.equal(await prisma.ledgerEntry.count(),1);
 assert.equal((await request('/finance/events/month?month=2026-12')).body.total,1);
 const finalState=await prisma.appState.findUniqueOrThrow({where:{workspaceId:workspace.id}});
 assert.equal((finalState.state as any).transactions.length,1);assert.equal(finalState.revision,revision+1);
 assert.equal((await request('/finance/cashflow?month=2026-12')).body.realizedClosing,700.03);
 console.log('WEB_FIRST_ARCHIVE_HTTP_JWT_PG17=PASS archived_preserved future_income_block ledger mirror actor exact_receipt balance=700.03');

 const {qaArchiveHash}=await import('./src/modules/finance/stage10-qa-archive');
 const incomePath=endpoint+'/'+incomeEvent.id+'/stage10-qa-archive';
 const good={...bad,expectedRevision:finalState.revision,operationId:randomUUID()};
 const missingQuery=new URLSearchParams({workspaceId:workspace.id,eventId:incomeEvent.id,expectedRevision:String(good.expectedRevision),expectedUpdatedAt:good.expectedUpdatedAt,requestHash:qaArchiveHash(incomeEvent.id,good)});
 assert.equal((await request(endpoint+'/stage10-qa-archive-operation/'+good.operationId+'?'+missingQuery)).body.status,'pending');
 process.env.MEG_STAGE10_WEB_FIRST_ARCHIVE_QA='0';
 assert.equal((await gate()).body.archiveSupported,false);
 assert.equal((await request(incomePath,'POST',good)).status,403);
 assert.equal((await request(read)).status,403);
 assert.equal((await prisma.financialEvent.findUniqueOrThrow({where:{id:incomeEvent.id}})).status,'paid');
 assert.equal((await prisma.appState.findUniqueOrThrow({where:{workspaceId:workspace.id}})).revision,finalState.revision);
 process.env.MEG_STAGE10_WEB_FIRST_ARCHIVE_QA='1';
 const archivedIncome=await request(incomePath,'POST',good);assert.equal(archivedIncome.status,200,JSON.stringify(archivedIncome.body));
 assert.equal((await prisma.financialEvent.findUniqueOrThrow({where:{id:incomeEvent.id}})).status,'archived');
 assert.equal(await prisma.ledgerEntry.count(),0);
 assert.equal((await request('/finance/cashflow?month=2026-12')).body.realizedClosing,500);
 const pending=await request(endpoint,'POST',{...baseInput,type:'expense',status:'planned',description:'Synthetic planned expense',date:'2026-12-07',amount:30.01,categoryId:category.id,operationId:randomUUID()});
 assert.equal(pending.status,201,JSON.stringify(pending.body));
 const planned=await prisma.financialEvent.findUniqueOrThrow({where:{id:pending.body.id},include:{ledgerEntries:true}});assert.equal(planned.status,'planned');assert.equal(planned.ledgerEntries.length,0);
 const plannedRevision=(await gate()).body.revision;
 const plannedPayload={workspaceId:workspace.id,expectedRevision:plannedRevision,expectedUpdatedAt:planned.updatedAt.toISOString(),operationId:randomUUID()};
 const archivedPlanned=await request(endpoint+'/'+planned.id+'/stage10-qa-archive','POST',plannedPayload);
 assert.equal(archivedPlanned.status,200,JSON.stringify(archivedPlanned.body));
 assert.equal((await prisma.financialEvent.findUniqueOrThrow({where:{id:planned.id}})).status,'archived');
 assert.equal(await prisma.financialEvent.count(),3);assert.equal(await prisma.ledgerEntry.count(),0);
 assert.equal((await request('/finance/events/month?month=2026-12')).body.total,0);
 assert.equal((await request('/finance/cashflow?month=2026-12')).body.realizedClosing,500);
 console.log('WEB_FIRST_ARCHIVE_ADDITIONAL_SCOPES=PASS income_safe planned missing_receipt disabled_gate preserved_history balance=500');

}finally{await app.close();await prisma.$disconnect();}
