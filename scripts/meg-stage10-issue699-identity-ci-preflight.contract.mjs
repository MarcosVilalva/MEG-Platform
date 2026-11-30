/** QA-only deterministic negative assertions for Android identity-v1 CI preflight.
 * Does not connect to Android, production, network, GitHub or PostgreSQL.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import YAML from 'yaml';

const script = new URL('./meg-stage10-issue699-identity-ci-preflight.mjs', import.meta.url).pathname;
const workflowText = readFileSync(new URL('../.github/workflows/meg-stage10-issue699-identity-v1-android-qa.yml', import.meta.url), 'utf8');
const legacyText = readFileSync(new URL('../.github/workflows/meg-stage10-android-confirmacao-qa.yml', import.meta.url), 'utf8');
const parsed=YAML.parseDocument(workflowText, {uniqueKeys:true});
assert.equal(parsed.errors.length,0, parsed.errors.map(x=>x.message).join('; '));
const workflow = parsed.toJS();
const qaBranch='stage10/issue699-idempotency-v1-android-qa-20261130';
assert.deepEqual(workflow.on.push.branches,[qaBranch]);
assert.ok(Object.hasOwn(workflow.on,'workflow_dispatch'));
assert.deepEqual(workflow.permissions,{contents:'read'});
assert.equal(Object.keys(workflow.jobs).length,1);
const job = workflow.jobs['phoenix-idempotency-v1-android-qa'];
assert.ok(job);
assert.equal(job.services.postgres.image,'postgres:17');
assert.equal(job.env.MEG_OPERATION_IDENTITY_ENFORCE_QA,'1');
assert.equal(job.env.MEG_STAGE10_WEB_WRITE_QA,'0');
assert.equal(job.env.NODE_ENV,'test');
const preflightStep=job.steps.find(x=>x.name?.startsWith('Fail closed on unsafe branch'));
const installStep=job.steps.find(x=>x.name?.startsWith('Install frozen dependencies'));
assert.ok(preflightStep&&installStep,'Preflight and installation steps are both required');
assert.ok(preflightStep.run.includes('node scripts/meg-stage10-issue699-identity-ci-preflight.mjs'));
assert.ok(!preflightStep.run.includes('meg-stage10-issue699-identity-ci-preflight.contract.mjs'),
  'The dependency-backed YAML contract must run only AFTER npm ci');
assert.ok(installStep.run.indexOf('npm ci --no-audit --no-fund')>=0);
assert.ok(installStep.run.indexOf('node scripts/meg-stage10-issue699-identity-ci-preflight.contract.mjs')
  > installStep.run.indexOf('npm ci --no-audit --no-fund'));

assert.ok(workflowText.includes('app-stage10Qa.apk'));
assert.ok(workflowText.includes("adb shell 'iptables -A OUTPUT -j REJECT'"));
assert.ok(workflowText.includes('node scripts/npm-security-audit.mjs --audit-level=high'));
assert.ok(!workflowText.includes('stage10-issue699-receipt-purge-guard.disposable.sql'));
assert.ok(workflowText.includes('node scripts/meg-stage10-issue699-android-phoenix-http-jwt-pg17.qa.mjs'));
assert.ok(workflowText.includes('adb reverse tcp:3333 tcp:55523'));
assert.ok(workflowText.includes('G699_END_TO_END_PHOENIX_WEBVIEW_JWT_PG17=PASS'));
assert.ok(workflowText.includes("CORS_ORIGINS: 'https://localhost,http://127.0.0.1:55524'"));
assert.ok(legacyText.includes('stage10-issue699-receipt-purge-guard.disposable.sql'));
console.log('G699_NEW_ANDROID_CI_WORKFLOW_NOT_LEGACY_TOMBSTONE_HARNESS=PASS');

const baseline = {
  ...process.env,
  GITHUB_ACTIONS:'true',
  GITHUB_REPOSITORY:'MarcosVilalva/MEG-Platform',
  GITHUB_REF:'refs/heads/'+qaBranch,
  GITHUB_EVENT_NAME:'push',
  G699_IDENTITY_ANDROID_QA_ONLY:'1',
  MEG_STAGE10_ISOLATED_PG:'1',
  MEG_STAGE10_WEB_WRITE_QA:'0',
  MEG_OPERATION_IDENTITY_ENFORCE_QA:'1',
  NODE_ENV:'test',
  DATABASE_URL:'postgresql://meg_stage10_ci:qa-test-only@127.0.0.1:55522/meg_stage10_sandbox?schema=public',
  JWT_SECRET:'G699_QA_JWT_ONLY_DISTINCT_SECRET_2026_X',
  MEG_OPERATION_ID_HMAC_KEY:'G699_QA_OPERATION_ID_HMAC_ONLY_2026_Y',
};
function run(changes={}){
  return spawnSync(process.execPath,[script],{
    encoding:'utf8',timeout:8000,env:{...baseline,...changes},
  });
}
let success=run();
assert.equal(success.status,0,success.stderr);
assert.match(success.stdout,/G699_ANDROID_QA_NEW_IDENTITY_POLICY_REQUIRED=PASS/);
const scenarios=[
  ['production ref',{GITHUB_REF:'refs/heads/main'}],
  ['unexpected repository',{GITHUB_REPOSITORY:'untrusted/MEG-Platform'}],
  ['production database',{DATABASE_URL:'postgresql://meg_stage10_ci@db-prod.example.org:5432/meg_prod'}],
  ['wrong database name',{DATABASE_URL:'postgresql://meg_stage10_ci@127.0.0.1:55522/meg_prod'}],
  ['missing QA flag',{G699_IDENTITY_ANDROID_QA_ONLY:'0'}],
  ['unprotected financial write',{MEG_OPERATION_IDENTITY_ENFORCE_QA:'0'}],
  ['not test',{NODE_ENV:'production'}],
  ['shared HMAC/JWT key',{MEG_OPERATION_ID_HMAC_KEY:baseline.JWT_SECRET}],
  ['event outside allowlist',{GITHUB_EVENT_NAME:'pull_request'}],
];
for(const [title,changes] of scenarios){
  const result=run(changes);
  assert.notEqual(result.status,0,title+' should fail preflight');
  assert.match(result.stderr,/G699_ANDROID_IDENTITY_QA_PRECHECK_/,title+' should explain refusal');
}
console.log('G699_ANDROID_CI_FAIL_CLOSED_NINE_NEGATIVE_SCENARIOS=PASS');
console.log('G699_ANDROID_CI_SAFE_TEST_ENV_PREFLIGHT=PASS');
