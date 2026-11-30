import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { prisma, Prisma, UserRole, UserStatus, LicenseStatus } from '@meg/database';

const url=new URL(process.env.DATABASE_URL||'');
assert.equal(process.env.MEG_STAGE10_ISOLATED_PG,'1');
assert.equal(process.env.NODE_ENV,'test');
assert.equal(url.hostname,'127.0.0.1');
assert.equal(url.port,'55522');
assert.equal(url.pathname,'/meg_stage10_sandbox');
const email='identity-qa@example.invalid';
const password='Synthetic-Idempotency-QA-Only-2026!';
try {
  assert.equal(await prisma.user.count(),0,'Database must be pristine');
  const user=await prisma.user.create({data:{
    name:'Idempotency QA Owner',email,passwordHash:await bcrypt.hash(password,12),
    role:UserRole.ADMIN,status:UserStatus.ACTIVE,isActive:true,approvedAt:new Date(),
  }});
  const plan=await prisma.plan.create({data:{
    code:'IDENTITY_QA',name:'Synthetic Plan',monthlyPrice:0,maxMembers:2,features:[],
  }});
  const workspace=await prisma.workspace.create({data:{
    name:'G699 Identity Test',slug:'g699-identity-qa',ownerId:user.id,
    members:{create:{userId:user.id,role:UserRole.ADMIN,status:UserStatus.ACTIVE,isActive:true}},
    appState:{create:{userId:user.id,revision:1,state:{
      transactions:[],budgets:{},activityLog:[],__megNormalization:{mode:'normalized-primary'},
    } as Prisma.InputJsonValue}},
    subscription:{create:{planId:plan.id,status:LicenseStatus.ACTIVE,startsAt:new Date()}},
  }});
  const account=await prisma.account.create({data:{
    userId:user.id,name:'QA Cash Only',type:'checking',openingBalance:1000,
  }});
  const category=await prisma.category.create({data:{
    userId:user.id,name:'QA Expense',group:'GERAL',type:'expense',
  }});
  const paymentMethod=await prisma.paymentMethod.create({data:{
    userId:user.id,name:'QA PIX',type:'instant',
  }});
  // Simulate ONE preexisting canonical receipt from before the policy schema.
  // It will exercise the additive migration/backfill before trigger activation.
  await prisma.cloudMutationReceipt.create({data:{
    workspaceId:workspace.id,
    operationId:'historic-qa-operation-0001',
    requestHash:'0'.repeat(64),
    mutationType:'HISTORIC_QA_ONLY',revision:1,
    response:{historical:true},expiresAt:new Date('2027-01-20T00:00:00Z'),
  }});
  console.log(JSON.stringify({
    status:'PASS',users:1,workspaces:1,legacyReceiptsWithoutIdentity:1,
    accounts:1,categories:1,methods:1,
  }));
}finally{await prisma.$disconnect()}
