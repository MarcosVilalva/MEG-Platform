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
 const tag='webfirst-unassigned-pending-'+randomUUID(),password='synthetic-'+randomUUID();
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


 const {toQaMonetaryExpense}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-monetary-create');
 const {buildEditReadbackIdentity,editReadbackPath,editReadbackConfirmed}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-edit-readback-contract');
 const {eligibleQaArchive,submitArchiveLocked}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-archive-contract');
 const {recoverQaDurableEditLocked}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-durable-edit');
 const {qaEditReservationKey}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-mutation-reservation');
 const paidAt=new Date().toISOString().slice(0,7)+'-01',month=paidAt.slice(0,7),date=month+'-15';
 const fixed=await prisma.category.create({data:{userId:user.id,name:'Synthetic fixed',group:'FIXO',type:'expense',isActive:true}});
 const catalogs={categories:[{id:category.id,name:category.name,group:category.group??undefined,active:true},{id:fixed.id,name:fixed.name,group:'FIXO',active:true}],accounts:[{id:account.id,name:account.name,kind:'monetary' as const,active:true}],paymentMethods:[{id:method.id,name:method.name,kind:'ordinary' as const,active:true}]};
 const draft={description:'Synthetic pending without account',categoryId:category.id,accountId:'',paymentMethodId:method.id,date,amountInput:'50.01',requestedStatus:'planned' as const,modality:'cash' as const,creditCardId:'',installmentsInput:'1',firstInstallmentDate:'',notes:''};
 const payload=toQaMonetaryExpense(draft,catalogs);
 assert.equal(Object.hasOwn(payload,'accountId'),false);
 assert.throws(()=>toQaMonetaryExpense({...draft,requestedStatus:'paid'},catalogs));
 assert.throws(()=>toQaMonetaryExpense({...draft,categoryId:fixed.id},catalogs));
 assert.throws(()=>toQaMonetaryExpense({...draft,amountInput:'-1.00'},catalogs));
 const gate=()=>request('/app-state/stage10-qa-write-gate');
 const currentState=()=>prisma.appState.findUniqueOrThrow({where:{workspaceId:workspace.id}});
 const row=async(id:string)=>prisma.financialEvent.findUniqueOrThrow({where:{id},include:{ledgerEntries:true,account:true,paymentMethod:true}});
 const balance=async()=>Number((await request('/finance/cashflow?month='+month)).body.realizedClosing);
 const summary=async()=> (await request('/finance/summary?month='+month)).body;
 const ledgerCount=()=>prisma.ledgerEntry.count();
 const receiptCount=()=>prisma.cloudMutationReceipt.count();
 const snapshot=async()=>JSON.stringify({state:await currentState(),events:await prisma.financialEvent.findMany({orderBy:{id:'asc'}}),ledger:await prisma.ledgerEntry.findMany({orderBy:{id:'asc'}}),receipts:await prisma.cloudMutationReceipt.findMany({orderBy:{id:'asc'}}),audits:await prisma.auditLog.findMany({where:{entity:'FinancialEvent'},orderBy:{id:'asc'}})});
 const initial=await snapshot();
 assert.equal((await request('/finance/events','POST',{...payload,operationId:randomUUID()},token,'')).status,400);
 assert.equal(await snapshot(),initial);
 const rejected=await request('/finance/events','POST',{...payload,categoryId:fixed.id,operationId:randomUUID()});
 assert.equal(rejected.status,400,JSON.stringify(rejected.body));assert.equal(rejected.body.error,'STAGE10_QA_MONETARY_ACCOUNT_REQUIRED');
 assert.equal(await snapshot(),initial);
 const create={...payload,operationId:randomUUID()};
 const created=await request('/finance/events','POST',create);
 assert.equal(created.status,201,JSON.stringify(created.body));const id=created.body.id;
 const p=await row(id);
 assert.equal(p.accountId,null);assert.equal(p.status,'planned');assert.equal(p.legacyTransactionId,id);assert.equal(p.ledgerEntries.length,0);
 assert.equal((p.sourcePayload as any).financialAccountId,null);
 assert.equal((await currentState()).revision,2);assert.equal(await balance(),500);
 assert.equal(Number((await summary()).pendingAmount),50.01);
 const lookup=await request('/finance/events/stage10-qa-operation/'+create.operationId+'?month='+month+'&workspaceId='+workspace.id);
 assert.equal(lookup.body.status,'found');assert.equal(lookup.body.eventId,id);
 assert.equal((await request('/finance/events','POST',create)).body.idempotentReplay,true);
 assert.equal(await prisma.financialEvent.count(),1);assert.equal(await ledgerCount(),0);assert.equal(await receiptCount(),1);
 const edit={description:'Synthetic pending edited',date,status:'planned',amount:60.02,accountId:null,categoryId:category.id,paymentMethodId:method.id,notes:'Synthetic edit',expectedRevision:2,expectedUpdatedAt:p.updatedAt.toISOString(),operationId:randomUUID()};
 const editPath='/finance/events/'+id+'/stage10-qa-edit';
 const beforeEdit=await snapshot();
 assert.equal((await request(editPath,'PATCH',{...edit,accountId:account.id,operationId:randomUUID()})).status,409);
 assert.equal((await request(editPath,'PATCH',{...edit,categoryId:fixed.id,operationId:randomUUID()})).status,409);
 assert.equal(await snapshot(),beforeEdit);
 const saved=await request(editPath,'PATCH',edit);assert.equal(saved.status,200,JSON.stringify(saved.body));
 const identity=await buildEditReadbackIdentity(id,edit,{kind:'monetary',legacyTransactionId:id});
 const read=await request(editReadbackPath(id,edit.operationId,identity));
 assert.ok(editReadbackConfirmed(read.body,id,edit.operationId,identity),JSON.stringify(read.body));
 assert.equal((await request(editPath,'PATCH',edit)).body.idempotentReplay,true);
 const edited=await row(id);assert.equal(edited.accountId,null);assert.equal(Number(edited.amount),60.02);assert.equal(edited.ledgerEntries.length,0);assert.equal(await balance(),500);
 assert.equal(Number((await summary()).pendingAmount),60.02);
 const poor=await prisma.account.create({data:{userId:user.id,name:'Synthetic insufficient',type:'checking',openingBalance:0,isActive:true}});
 const settlement={paidAt,accountId:account.id,paymentMethodId:method.id,operationId:randomUUID()};
 const settlePath='/finance/events/'+id+'/settle';
 const preSettle=await snapshot();
 const insuff=await request(settlePath,'POST',{...settlement,accountId:poor.id,operationId:randomUUID()});
 assert.equal(insuff.status,400,JSON.stringify(insuff.body));assert.equal(insuff.body.error,'INSUFFICIENT_MONETARY_BALANCE');
 assert.equal(await snapshot(),preSettle);
 const settled=await request(settlePath,'POST',settlement);assert.equal(settled.status,201,JSON.stringify(settled.body));
 assert.equal(settled.body.originalDueDate,date);assert.equal(settled.body.accountBalanceBefore,500);assert.equal(settled.body.accountBalanceAfter,439.98);
 const paid=await row(id);assert.equal(paid.status,'paid');assert.equal(paid.date.toISOString().slice(0,10),paidAt);assert.equal(paid.accountId,account.id);assert.equal(paid.ledgerEntries.length,1);assert.equal(Number(paid.ledgerEntries[0].credit),60.02);assert.equal(Number(paid.ledgerEntries[0].debit),0);
 const state=await currentState();assert.equal(state.revision,4);assert.equal((state.state as any).transactions.find((x:any)=>x.id===id).financialAccountId,account.id);
 assert.equal((state.state as any).transactions.find((x:any)=>x.id===id).status,'paid');
 assert.equal(await balance(),439.98);assert.equal(Number((await summary()).pendingAmount),0);
 assert.equal((await request(settlePath,'POST',settlement)).body.idempotentReplay,true);
 assert.equal((await request(settlePath,'POST',{...settlement,operationId:randomUUID()})).status,400);
 assert.equal(await ledgerCount(),1);assert.equal(await receiptCount(),3);
 const second=await request('/finance/events','POST',{...payload,description:'Synthetic pending to archive',amount:23.45,operationId:randomUUID()});
 assert.equal(second.status,201,JSON.stringify(second.body));
 const archiveTarget=await row(second.body.id);
 const history=(await request('/finance/events/month?month='+month)).body.items;
 assert.ok(eligibleQaArchive(history.find((x:any)=>x.id===archiveTarget.id)));
 const archive={workspaceId:workspace.id,expectedRevision:(await gate()).body.revision,expectedUpdatedAt:archiveTarget.updatedAt.toISOString(),operationId:randomUUID()};
 const archivePath='/finance/events/'+archiveTarget.id+'/stage10-qa-archive';
 const m=new Map<string,string>(),storage={getItem:(k:string)=>m.get(k)??null,setItem:(k:string,v:string)=>{m.set(k,v);},removeItem:(k:string)=>{m.delete(k);}};
 let posts=0,offline=true;
 const ports={storage,sessionMatches:()=>true,submit:async(body:any)=>{posts++;const a=await request(archivePath,'POST',body);assert.equal(a.status,200,JSON.stringify(a.body));throw Error('ACK_LOST_AFTER_COMMIT');},lookup:async(i:any)=>{if(offline)throw Error('GET_UNAVAILABLE');return (await request(editReadbackPath(archiveTarget.id,archive.operationId,i))).body;}};
 await assert.rejects(()=>submitArchiveLocked(ports,user.id,archiveTarget.id,archive));
 assert.ok(m.get(qaEditReservationKey(user.id)));assert.equal(posts,1);
 offline=false;
 assert.equal(await recoverQaDurableEditLocked(storage,user.id,()=>true,async i=>ports.lookup(i.readback)),'confirmed');
 assert.equal(m.size,0);assert.equal(posts,1);
 const archived=await row(archiveTarget.id);assert.equal(archived.status,'archived');assert.ok(archived.archivedAt);assert.equal(archived.accountId,null);assert.equal(archived.ledgerEntries.length,0);
 assert.equal(await prisma.financialEvent.count(),2);assert.equal(await ledgerCount(),1);assert.equal(await receiptCount(),5);
 assert.equal(await balance(),439.98);assert.equal(Number((await summary()).pendingAmount),0);
 assert.equal((await currentState()).revision,6);assert.equal((await request('/finance/events/month?month='+month)).body.total,1);
 console.log('WEB_FIRST_UNASSIGNED_PENDING_HTTP_JWT_PG17=PASS create edit receipt settlement archive no_second_post ledger balance=439.98');
}finally{await app.close();await prisma.$disconnect();}
