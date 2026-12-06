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
 const tag='webfirst-income-edit-'+randomUUID(),password='synthetic-'+randomUUID();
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
 const created=await request('/finance/events','POST',{...input,status:'paid',amount:200.03,operationId:randomUUID()});
 assert.equal(created.status,201,JSON.stringify(created.body));
 const id=created.body.id;
 const spent=await request('/finance/events','POST',{description:'Later expense',type:'expense',status:'paid',date:'2026-12-05',amount:650,accountId:account.id,categoryId:category.id,paymentMethodId:method.id,operationId:randomUUID()});
 assert.equal(spent.status,201,JSON.stringify(spent.body));
 const before=await prisma.financialEvent.findUniqueOrThrow({where:{id},include:{ledgerEntries:true}});
 const revision=(await prisma.appState.findUniqueOrThrow({where:{workspaceId:workspace.id}})).revision;
 const income2=await prisma.category.create({data:{userId:user.id,name:'Other income',group:'RECEITAS',type:'income',isActive:true}});
 const edit={workspaceId:workspace.id,operationId:randomUUID(),expectedUpdatedAt:before.updatedAt.toISOString(),expectedRevision:revision,description:'Edited receipt',date:'2026-12-03',status:'paid',amount:175.01,accountId:account.id,categoryId:income2.id,paymentMethodId:deposit.id,notes:'Edited income'};
 const path='/finance/events/'+id+'/stage10-qa-income-edit';
 const baseline={events:await prisma.financialEvent.count(),ledger:await prisma.ledgerEntry.count(),receipts:await prisma.cloudMutationReceipt.count(),audit:await prisma.auditLog.count()};
 for(const patch of [{workspaceId:randomUUID()},{amount:100},{amount:-1},{amount:1.001},{date:'2026-12-04'},{status:'planned'},{categoryId:category.id},{paymentMethodId:invalid.id}]){
  const q=await request(path,'PATCH',{...edit,...patch,operationId:randomUUID()});assert.ok(q.status>=400&&q.status<500,JSON.stringify({patch,q}));
 }
 assert.deepEqual(await prisma.financialEvent.findUniqueOrThrow({where:{id},include:{ledgerEntries:true}}),before);
 assert.equal(await prisma.cloudMutationReceipt.count(),baseline.receipts);assert.equal(await prisma.auditLog.count(),baseline.audit);
 const saved=await request(path,'PATCH',edit);assert.equal(saved.status,200,JSON.stringify(saved.body));assert.equal(saved.body.id,id);assert.equal(saved.body.revision,revision+1);
 const actual=await prisma.financialEvent.findUniqueOrThrow({where:{id},include:{ledgerEntries:true}});
 assert.equal(actual.type,'income');assert.equal(actual.status,'paid');assert.equal(actual.categoryId,income2.id);assert.equal(actual.paymentMethodId,deposit.id);assert.equal(String(actual.signedAmount),'175.01');assert.equal(String(actual.ledgerEntries[0].debit),'175.01');assert.equal(Number(actual.ledgerEntries[0].credit),0);
 const state=await prisma.appState.findUniqueOrThrow({where:{workspaceId:workspace.id}});
 const row=(state.state as any).transactions.find((x:any)=>x.id===id);assert.equal(row.incomeAmount,175.01);assert.equal(row.situation,'RECEBIDO');assert.equal(row.expenseAmount,undefined);
 const receipt=await prisma.cloudMutationReceipt.findUniqueOrThrow({where:{workspaceId_operationId:{workspaceId:workspace.id,operationId:edit.operationId}}});
 const query=new URLSearchParams({workspaceId:workspace.id,eventId:id,legacyTransactionId:id,requestHash:receipt.requestHash,expectedRevision:String(revision),expectedUpdatedAt:edit.expectedUpdatedAt});
 const read='/finance/events/stage10-qa-income-edit-operation/'+edit.operationId+'?'+query;
 assert.equal((await request(read)).body.status,'found');assert.equal((await request(read,'GET',undefined,otherToken)).body.status,'blocked');
 assert.equal((await request(path,'PATCH',edit)).body.idempotentReplay,true);
 assert.equal((await request(path,'PATCH',edit,otherToken)).status,409);
 assert.equal((await request(path,'PATCH',{...edit,operationId:randomUUID()})).status,409);
 assert.equal(await prisma.financialEvent.count(),baseline.events);assert.equal(await prisma.ledgerEntry.count(),baseline.ledger);assert.equal(await prisma.cloudMutationReceipt.count(),baseline.receipts+1);
 assert.equal((await request('/finance/cashflow?month=2026-12')).body.realizedClosing,25.01);
 const {incomeEditDraft,incomeEditFields,submitIncomeEditLocked}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-income-edit-contract');
 const {qaEditReservationKey}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-mutation-reservation');
 const {recoverQaDurableEditLocked}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-durable-edit');
 const {editReadbackPath}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-edit-readback-contract');
 const history=(await request('/finance/events/month?month=2026-12')).body.items;
 const event=history.find((x:any)=>x.id===id);
 const catalogs={accounts:[{id:account.id,name:'Checking',active:true,kind:'monetary' as const}],categories:[{id:income2.id,name:'Other income',active:true}],paymentMethods:[{id:deposit.id,name:'DEPÓSITO BANCÁRIO',active:true,kind:'ordinary' as const}]};
 const draft=incomeEditDraft(event,catalogs);assert.ok(draft);
 const fields=incomeEditFields(event,{...draft,amountInput:'180.01'},catalogs);
 const edit2={...fields,workspaceId:workspace.id,operationId:randomUUID(),expectedUpdatedAt:event.updatedAt,expectedRevision:state.revision};
 let patches=0,loseRead=true;
 const map=new Map<string,string>(),storage={getItem:(k:string)=>map.get(k)??null,setItem:(k:string,v:string)=>{map.set(k,v);},removeItem:(k:string)=>{map.delete(k);}};
 const ports={storage,sessionMatches:()=>true,submit:async(body:any)=>{patches++;const x=await request(path,'PATCH',body);assert.equal(x.status,200,JSON.stringify(x.body));throw Error('ACK_LOST_AFTER_COMMIT');},lookup:async(i:any)=>{if(loseRead)throw Error('GET_UNAVAILABLE');return (await request(editReadbackPath(id,edit2.operationId,i))).body;}};
 await assert.rejects(()=>submitIncomeEditLocked(ports,user.id,id,edit2));
 assert.ok(map.get(qaEditReservationKey(user.id)));assert.equal(patches,1);
 await assert.rejects(()=>submitIncomeEditLocked(ports,user.id,id,edit2));assert.equal(patches,1);
 loseRead=false;
 const recovered=await recoverQaDurableEditLocked(storage,user.id,()=>true,async i=>ports.lookup(i.readback));
 assert.equal(recovered,'confirmed');assert.equal(map.size,0);assert.equal(patches,1);
 assert.equal((await request('/finance/cashflow?month=2026-12')).body.realizedClosing,30.01);
 console.log('WEB_FIRST_INCOME_EDIT_DURABLE_HTTP_JWT_PG17=PASS lost_ack no_repatch exact_workspace readback monetary=30.01');
 console.log('WEB_FIRST_INCOME_EDIT_HTTP_JWT_PG17=PASS income_mirror ledger future_balance stale actor exact_receipt monetary=25.01');
}finally{await app.close();await prisma.$disconnect();}
