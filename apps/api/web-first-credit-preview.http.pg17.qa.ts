/** Web First: read-only card preview over HTTP/JWT/PG17, fresh fixtures only. */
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
 const tag='webfirst-credit-preview-'+randomUUID(),password='synthetic-'+randomUUID();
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
 async function request(path:string,methodName='GET',body?:unknown,jwt=token,workspaceHeader=workspace.id){
  const response=await fetch(base+path,{method:methodName,headers:{Authorization:'Bearer '+jwt,'Content-Type':'application/json',...(workspaceHeader?{'X-MEG-Expected-Workspace-Id':workspaceHeader}:{})},
   ...(body===undefined?{}:{body:JSON.stringify(body)})});
  return {status:response.status,cache:response.headers.get('cache-control'),body:await response.json() as any};
 }


 const card=await prisma.creditCard.create({data:{
  userId:user.id,name:'Synthetic credit',creditLimit:500,closingDay:25,dueDay:5,isActive:true,
 }});
 const inactive=await prisma.creditCard.create({data:{
  userId:user.id,name:'Synthetic inactive',creditLimit:500,closingDay:25,dueDay:5,isActive:false,
 }});
 const foreignCard=await prisma.creditCard.create({data:{
  userId:other.id,name:'Synthetic foreign',creditLimit:500,closingDay:25,dueDay:5,isActive:true,
 }});
 const query={workspaceId:workspace.id,cardId:card.id,purchaseDate:'2026-11-26',amountDecimal:'100.00',installments:'3'};
 const path=(patch:Record<string,string>={})=>'/cards/stage10-qa-purchase-preview?'+new URLSearchParams({...query,...patch}).toString();
 const result=await request(path());
 assert.equal(result.status,200,JSON.stringify(result.body));
 assert.equal(result.cache,'no-store');
 assert.equal(result.body.source,'canonical');assert.equal(result.body.canWrite,false);
 assert.equal(result.body.workspaceId,workspace.id);assert.equal(result.body.cardId,card.id);
 assert.equal(result.body.amountDecimal,'100.00');
 assert.deepEqual(result.body.rows,[
  {sequence:1,amountDecimal:'33.34',statementMonth:'2026-12',competence:'2027-01',dueDate:'2027-01-05'},
  {sequence:2,amountDecimal:'33.33',statementMonth:'2027-01',competence:'2027-02',dueDate:'2027-02-05'},
  {sequence:3,amountDecimal:'33.33',statementMonth:'2027-02',competence:'2027-03',dueDate:'2027-03-05'},
 ]);
 for(const patch of [{amountDecimal:'0.00'},{amountDecimal:'1.001'},{amountDecimal:'-1.00'},
  {purchaseDate:'2026-02-30'},{installments:'0'},{installments:'49'},{installments:'1.5'}]){
  assert.equal((await request(path(patch))).status,400,JSON.stringify(patch));
 }
 assert.equal((await request(path({workspaceId:randomUUID()}))).status,403);
 assert.equal((await request(path({cardId:foreignCard.id}))).status,404);
 assert.equal((await request(path({cardId:inactive.id}))).status,404);
 assert.equal((await fetch(base+path())).status,401);
 process.env.MEG_STAGE10_WEB_FIRST_CREDIT_QA='0';
 assert.equal((await request(path())).status,403);
 assert.equal((await request('/cards/stage10-qa-installment-history?workspaceId='+workspace.id)).status,403);
 assert.equal(await prisma.cardPurchase.count(),0);
 assert.equal(await prisma.cardInstallment.count(),0);
 assert.equal(await prisma.financialEvent.count(),0);
 assert.equal(await prisma.ledgerEntry.count(),0);
 assert.equal(await prisma.cloudMutationReceipt.count(),0);
 assert.equal((await prisma.appState.findUniqueOrThrow({where:{workspaceId:workspace.id}})).revision,1);
 console.log('WEB_FIRST_CREDIT_PREVIEW_HTTP_JWT_PG17=PASS');
}finally{await app.close();await prisma.$disconnect();}
