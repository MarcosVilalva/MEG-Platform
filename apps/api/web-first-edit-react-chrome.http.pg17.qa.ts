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
const {default:cors}=await import('@fastify/cors');
const {createServer}=await import('vite');
const {spawn}=await import('node:child_process');
const {resolve}=await import('node:path');
const app=Fastify({logger:false});
let vite:any;
const apiPort=Number(process.env.MEG_WEB_FIRST_BROWSER_API_PORT),webPort=Number(process.env.MEG_WEB_FIRST_BROWSER_WEB_PORT);
assert.ok(Number.isInteger(apiPort)&&apiPort>1024&&apiPort<65536);
assert.ok(Number.isInteger(webPort)&&webPort>1024&&webPort<65536);
assert.notEqual(apiPort,webPort);
const web='http://127.0.0.1:'+webPort;
const api='http://127.0.0.1:'+apiPort;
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
 await app.register(cors,{origin:web,methods:['GET','POST','PATCH','PUT','DELETE','OPTIONS'],allowedHeaders:['Authorization','Content-Type','X-Meg-Expected-Workspace-Id']});
 app.get('/health',async()=>({status:'ok',dataRepair:{status:'completed',scanned:0,repaired:0,issues:0},normalization:{status:'completed',primary:true,reconciled:true,count:0,reason:null}}));
 app.get('/ready',async()=>({status:'ready'}));
 await registerAuth(app);await app.register(authRoutes,{prefix:'/auth'});await app.register(financeRoutes,{prefix:'/finance'});
 await app.register(appStateRoutes,{prefix:'/app-state'});
 const {cardRoutes}=await import('./src/modules/cards/routes');
 const {payableRoutes}=await import('./src/modules/payables/routes');
 const {financeCommitmentForecastRoutes}=await import('./src/modules/finance/commitment-forecast-routes');
 const {financeBenefitEventRoutes}=await import('./src/modules/finance/benefit-event-routes');
 await app.register(cardRoutes,{prefix:'/cards'});await app.register(payableRoutes,{prefix:'/payables'});
 await app.register(financeCommitmentForecastRoutes,{prefix:'/finance'});await app.register(financeBenefitEventRoutes,{prefix:'/finance'});
 if(kind==='historical'){
  app.get('/finance/stage10-historical-write-gate',{preHandler:app.authorize(['ADMIN','MANAGER'])},async(req,reply)=>{
   assertIsolatedHistoricalWriteDestination();
   const {resolveWorkspaceContext}=await import('./src/modules/workspaces/service');
   const ctx=await resolveWorkspaceContext(req.user.sub,{allowLegacyBootstrap:false});
   const state=await prisma.appState.findUniqueOrThrow({where:{workspaceId:ctx.workspaceId}});
   return {allowed:true,protocol:'stage10-historical-monetary-edit-v1',revision:state.revision,scope:'expense-monetary-historical'};
  });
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
 const base=await app.listen({host:'127.0.0.1',port:apiPort});
 async function login(email:string){
  const result=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password})});
  assert.equal(result.status,200);const payload=await result.json() as any;
  assert.ok(payload.accessToken);return payload.accessToken as string;
 }
 const token=await login(user.email);
 const loginResponse=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:user.email,password})});
 assert.equal(loginResponse.status,200);const session=await loginResponse.json() as any;
 assert.equal(session.user.id,user.id);
 async function request(path:string,methodName='GET',body?:unknown,jwt=token){
  const response=await fetch(base+path,{method:methodName,headers:{Authorization:'Bearer '+jwt,'Content-Type':'application/json'},
   ...(body===undefined?{}:{body:JSON.stringify(body)})});
  return {status:response.status,cache:response.headers.get('cache-control'),body:await response.json() as any};
 }
 let event;
 if(kind==='monetary'){
  const created=await request('/finance/events','POST',{description:'WEB FIRST FIXTURE',type:'expense',status:'paid',
   date:new Date().toISOString().slice(0,7)+'-01',amount:12.34,accountId:account.id,categoryId:category.id,paymentMethodId:method.id,operationId:randomUUID()});
  assert.equal(created.status,201,'MONETARY_FIXTURE_CREATE_'+created.status+'_'+String(created.body.error||''));
  event=await prisma.financialEvent.findUniqueOrThrow({where:{id:created.body.id}});
 }else{
  const legacyId='legacy-'+randomUUID();
  const created=await request('/app-state/transactions','PATCH',{operationId:randomUUID(),expectedRevision:1,
   upserts:[{id:legacyId,date:new Date().toISOString().slice(0,7)+'-01',description:'WEB FIRST FIXTURE',type:'expense',
    status:'paid',situation:'PAGO',amount:12.34,expenseAmount:12.34,financialAccountId:account.id,
    category:'Mercado',group:'Mercado',expenseClass:'CONTAS GERAIS',paymentMethod:'PIX',modality:'À VISTA',notes:''}],
   deletes:[],activities:[]});
  assert.equal(created.status,200,'HISTORICAL_FIXTURE_CREATE_'+created.status+'_'+String(created.body.error||''));
  event=await prisma.financialEvent.findFirstOrThrow({where:{workspaceId:workspace.id,legacyTransactionId:legacyId}});
 }
 assert.ok(event.legacyTransactionId);const state=await prisma.appState.findUniqueOrThrow({where:{workspaceId:workspace.id}});

 const before={revision:state.revision,events:await prisma.financialEvent.count(),receipts:await prisma.cloudMutationReceipt.count(),audits:await prisma.auditLog.count({where:{entityId:event.id,action:'FINANCIAL_EVENT_UPDATED'}}),ledgers:await prisma.ledgerEntry.count({where:{eventId:event.id}})};
 process.env.VITE_API_URL=api;process.env.VITE_VALIDATION_MODE='false';process.env.VITE_PRISM_LAYOUT='true';
 process.env.VITE_STAGE10_QA_WEB_WRITE=kind==='monetary'?'true':'false';
 process.env.VITE_STAGE10_EDIT_WORKBENCH=kind==='historical'?'true':'false';
 vite=await createServer({root:resolve('apps/web'),configFile:resolve('apps/web/vite.config.ts'),envFile:false,server:{host:'127.0.0.1',port:webPort,strictPort:true,proxy:{'/api':{target:api,changeOrigin:true,rewrite:(p:string)=>p.replace(/^\/api/,'')}}}});
 await vite.listen();
 const browserScript='C:/Users/m_vil/OneDrive/Documentos/ChatGPT/MEG Finanças Web Evolution/meg-web-first-edit-react-chrome-20261203.mjs';
 const screenshot='C:/Users/m_vil/OneDrive/Documentos/ChatGPT/MEG Finanças Web Evolution/MEG-WEB-FIRST-EDIT-CHROME-'+kind+'-20261203.png';
 console.log('WEB_FIRST_BROWSER_START='+kind);
 await new Promise<void>((done,fail)=>{
  const child=spawn('/mnt/c/Program Files/nodejs/node.exe',[browserScript],{stdio:['pipe','inherit','inherit']});
  child.once('error',fail);child.once('exit',code=>code===0?done():fail(Error('WINDOWS_CHROME_EXIT_'+code)));
  child.stdin.end(JSON.stringify({kind,web,api,session,eventId:event.id,initialDescription:event.description,screenshot}));
 });
 const final=await prisma.financialEvent.findUniqueOrThrow({where:{id:event.id}});
 assert.equal(final.description,'WEB FIRST EDIT TWO');
 assert.equal(final.legacyTransactionId,event.legacyTransactionId);
 assert.equal(await prisma.financialEvent.count(),before.events);
 assert.equal(await prisma.cloudMutationReceipt.count(),before.receipts+2);
 assert.equal(await prisma.auditLog.count({where:{entityId:event.id,action:'FINANCIAL_EVENT_UPDATED'}}),before.audits+2);
 assert.equal(await prisma.ledgerEntry.count({where:{eventId:event.id}}),before.ledgers);
 assert.equal((await prisma.appState.findUniqueOrThrow({where:{workspaceId:workspace.id}})).revision,before.revision+2);
 console.log('WEB_FIRST_REACT_CHROME_REAL_PG17_'+kind.toUpperCase()+'=PASS');
}finally{if(vite)await vite.close();await app.close();await prisma.$disconnect();}
