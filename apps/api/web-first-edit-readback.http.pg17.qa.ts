/** Web First: exact edit receipt over real loopback HTTP/JWT/PG17.
 * Run only by the fresh disposable cluster runner. No server startup/cron. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
const kind=process.env.MEG_WEB_FIRST_EDIT_PROBE_KIND;
assert.ok(kind==='monetary'||kind==='historical');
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
 async function request(path:string,methodName='GET',body?:unknown,jwt=token){
  const response=await fetch(base+path,{method:methodName,headers:{Authorization:'Bearer '+jwt,'Content-Type':'application/json'},
   ...(body===undefined?{}:{body:JSON.stringify(body)})});
  return {status:response.status,cache:response.headers.get('cache-control'),body:await response.json() as any};
 }
 let event;
 if(kind==='monetary'){
  const created=await request('/finance/events','POST',{description:'Synthetic expense',type:'expense',status:'paid',
   date:'2026-11-28',amount:12.34,accountId:account.id,categoryId:category.id,paymentMethodId:method.id,operationId:randomUUID()});
  assert.equal(created.status,201,'MONETARY_FIXTURE_CREATE_'+created.status+'_'+String(created.body.error||''));
  event=await prisma.financialEvent.findUniqueOrThrow({where:{id:created.body.id}});
 }else{
  const legacyId='legacy-'+randomUUID();
  const created=await request('/app-state/transactions','PATCH',{operationId:randomUUID(),expectedRevision:1,
   upserts:[{id:legacyId,date:'2026-11-28',description:'Synthetic historical expense',type:'expense',
    status:'planned',situation:'PENDENTE',amount:12.34,expenseAmount:12.34,financialAccountId:account.id,
    category:'Mercado',group:'Mercado',expenseClass:'CONTAS GERAIS',paymentMethod:'PIX',modality:'À VISTA',notes:''}],
   deletes:[],activities:[]});
  assert.equal(created.status,200,'HISTORICAL_FIXTURE_CREATE_'+created.status+'_'+String(created.body.error||''));
  event=await prisma.financialEvent.findFirstOrThrow({where:{workspaceId:workspace.id,legacyTransactionId:legacyId}});
 }
 assert.ok(event.legacyTransactionId);const state=await prisma.appState.findUniqueOrThrow({where:{workspaceId:workspace.id}});
 const operationId=randomUUID();
 const editRequest={operationId,description:'Synthetic expense edited',notes:'confirmed by readback',
  expectedRevision:state.revision,expectedUpdatedAt:event.updatedAt.toISOString(),
  ...(kind==='monetary'?{date:event.date.toISOString().slice(0,10),status:event.status,amount:13.25,
   accountId:event.accountId,categoryId:event.categoryId,paymentMethodId:event.paymentMethodId}:{})};
 const identity=await buildEditReadbackIdentity(event.id,editRequest,{kind,legacyTransactionId:event.legacyTransactionId});
 const path=editReadbackPath(event.id,operationId,identity);
 const missing=await request(path);assert.equal(missing.status,200);assert.equal(missing.body.status,'pending');
 const noAuth=await fetch(base+path);assert.equal(noAuth.status,401);
 const map=new Map<string,string>(),storage={getItem:(k:string)=>map.get(k)??null,setItem:(k:string,v:string)=>{map.set(k,v);},removeItem:(k:string)=>{map.delete(k);}};
 const key='meg-stage10-qa-edit-durable-v1:'+user.id;let patches=0;
 const intent={userId:user.id,eventId:event.id,operationId,payloadFingerprint:'a'.repeat(64),readback:identity};
 await assert.rejects(runQaDurableEditLocked(storage,intent,()=>true,async()=>{
  patches++;
  const saved=await request('/finance/events/'+event.id+(kind==='monetary'?'/stage10-qa-edit':'/stage10-historical-edit'),'PATCH',editRequest);
  assert.equal(saved.status,200,'ACTUAL_EDIT_'+saved.status+'_'+String(saved.body.error||''));
  assert.equal(saved.body.revision,state.revision+1);
  throw new Error('ACK_INTENTIONALLY_NOT_DELIVERED_TO_CLIENT');
 },()=>true),/ACK_INTENTIONALLY_NOT_DELIVERED_TO_CLIENT/);
 assert.ok(storage.getItem(key));
 const receipt=await prisma.cloudMutationReceipt.findUniqueOrThrow({where:{workspaceId_operationId:{workspaceId:workspace.id,operationId}}});
 assert.equal(receipt.requestHash,identity.requestHash,'CLIENT_SERVER_CANONICAL_HASH');
 const snapshot=async()=>({
  events:await prisma.financialEvent.count(),ledgers:await prisma.ledgerEntry.count(),
  receipts:await prisma.cloudMutationReceipt.count(),audits:await prisma.auditLog.count(),
  revision:(await prisma.appState.findUniqueOrThrow({where:{workspaceId:workspace.id}})).revision,
  event:await prisma.financialEvent.findUniqueOrThrow({where:{id:event.id}})
 });
 const before=await snapshot();
 const audit=await prisma.auditLog.findFirstOrThrow({where:{userId:user.id,entityId:event.id,action:'FINANCIAL_EVENT_UPDATED'}});
 const meta=JSON.parse(audit.metadata||'{}'),replyProof=receipt.response as any;
 console.log('WEB_FIRST_RECEIPT_PROOF_DIAGNOSTIC_'+kind.toUpperCase()+'='+JSON.stringify({
  receiptFinalEvent:replyProof.updatedAt===before.event.updatedAt.toISOString(),
  auditFinalEvent:meta.after?.updatedAt===before.event.updatedAt.toISOString(),
  auditReceipt:meta.after?.updatedAt===replyProof.updatedAt,
  auditBefore:meta.before?.updatedAt===editRequest.expectedUpdatedAt,
  auditContextOperation:meta.context?.operationId===operationId,
  auditContextWorkspace:meta.context?.workspaceId===workspace.id,
  auditLegacy:meta.after?.legacyTransactionId===event.legacyTransactionId,
  finalSourceRevision:before.event.sourceRevision===receipt.revision,
 }));
 const mismatched=await request(editReadbackPath(event.id,operationId,{...identity,requestHash:'0'.repeat(64)}));
 assert.equal(mismatched.status,200);assert.equal(mismatched.body.status,'blocked');
 const otherActor=await request(path,'GET',undefined,otherToken);
 assert.equal(otherActor.status,200);assert.equal(otherActor.body.status,'blocked');
 let reads=0;
 const recovered=await recoverQaDurableEditLocked(storage,user.id,()=>true,async()=>{reads++;
  const result=await request(path);assert.equal(result.status,200);assert.equal(result.cache,'private, no-store');return result.body;});
 assert.equal(recovered,'confirmed');assert.equal(patches,1);assert.equal(reads,1);assert.equal(storage.getItem(key),null);
 assert.deepEqual(await snapshot(),before,'READBACK_MUST_NOT_WRITE');
 assert.equal(before.event.description,editRequest.description);
 assert.equal(before.event.legacyTransactionId,event.legacyTransactionId);
 console.log('WEB_FIRST_EDIT_READBACK_HTTP_JWT_PG17_'+kind.toUpperCase()+'=PASS');
 console.log('WEB_FIRST_REAL_RECEIPT_HASH_ACTOR_AND_NO_READBACK_WRITES_'+kind.toUpperCase()+'=PASS');
}finally{await app.close();await prisma.$disconnect();}
