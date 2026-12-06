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

 const {validateCardEditSnapshot,cardEditDraft,buildCardEditRequest}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-credit-editor-contract');
 const {submitQaCardEditLocked}=await import('../web/src/meg-web-evolution/integrated-qa/stage10-qa-credit-durable-edit');
 const catalogs={categories:[{id:category.id,active:true}],creditCards:[{id:card.id,active:true}],accounts:[],paymentMethods:[]};
 const headers={'x-meg-stage10-qa-card-edit':'v1'};
 const state=async()=>({purchases:await prisma.cardPurchase.findMany({orderBy:{id:'asc'},include:{entries:{orderBy:{number:'asc'}}}}),audits:await prisma.auditLog.count(),receipts:await prisma.cloudMutationReceipt.count(),events:await prisma.financialEvent.count(),ledger:await prisma.ledgerEntry.count()});
 for(const [label,amounts,total] of [['credit',['-50.00','-50.00'],'-100.00'],['mixed',['50.00','-10.00'],'40.00'],['zero',['50.00','0.00'],'50.00'],['ordinary',['50.00','50.00'],'100.00']] as const){
  const p=await prisma.cardPurchase.create({data:{userId:user.id,cardId:card.id,categoryId:category.id,description:'Synthetic '+label,totalAmount:new Prisma.Decimal(total),purchaseDate:new Date('2026-11-26T12:00:00Z'),installments:2,entries:{create:amounts.map((v,i)=>({number:i+1,amount:new Prisma.Decimal(v),statementMonth:'2026-12'}))}},include:{entries:{orderBy:{number:'asc'}}}});
  const select={purchaseId:p.id,installmentId:p.entries[1].id};
  const r=await request('/cards/stage10-qa-edit-snapshot/'+p.id+'?workspaceId='+workspace.id);
  assert.equal(r.status,200,JSON.stringify(r.body));const snapshot=validateCardEditSnapshot(r.body,workspace.id,select);
  const before=await state(),draft=cardEditDraft(snapshot,select);
  const common={workspaceId:workspace.id,purchaseId:p.id,expectedSnapshot:snapshot.snapshot};
  if(label==='ordinary'){
   assert.equal(snapshot.purchase.editable,true);assert.ok(snapshot.purchase.entries.every(e=>e.editable));
   const edited=await request('/cards/installments/'+select.installmentId,'PATCH',{...common,operationId:randomUUID(),amountDecimal:'49.99'},token,workspace.id,headers);
   assert.equal(edited.status,200,JSON.stringify(edited.body));assert.equal(edited.body.purchase.totalAmount,'99.99');
   continue;
  }
  assert.equal(snapshot.purchase.editable,false);assert.ok(snapshot.purchase.entries.every(e=>!e.editable));
  assert.throws(()=>buildCardEditRequest(snapshot,select,'installment',{...draft,amountInput:'20,00'},catalogs));
  for(const entry of p.entries){
   const denied=await request('/cards/installments/'+entry.id,'PATCH',{...common,operationId:randomUUID(),amountDecimal:'20.00'},token,workspace.id,headers);
   assert.equal(denied.status,409,JSON.stringify(denied.body));assert.equal(denied.body.error,'QA_CARD_EDIT_REVERSAL_PROTECTED');
   assert.equal(denied.body.disposition,'rejected-before-commit');
  }
  const op=randomUUID();
  const denied=await request('/cards/purchases/'+p.id,'PATCH',{...common,operationId:op,notes:'Forbidden'},token,workspace.id,headers);
  assert.equal(denied.status,409);assert.equal(denied.body.error,'QA_CARD_EDIT_REVERSAL_PROTECTED');assert.equal(denied.body.operationId,op);
  assert.deepEqual(await state(),before);
  console.log('WEB_FIRST_CREDIT_REVERSAL_PROTECTION=PASS '+label+' snapshot purchase installment original_unchanged');
 }
 console.log('WEB_FIRST_CREDIT_REVERSAL_PROTECTION_HTTP_JWT_PG17=PASS credit mixed zero ordinary_regression');
}finally{await app.close();await prisma.$disconnect();}
