/**
 * #699 QA runner preflight. No network/database side effects.
 * Rejects production, main, stable APK, incompatible tombstone policy and
 * non-disposable PostgreSQL targets BEFORE any npm/db/Android commands.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const expectedBranch = 'refs/heads/stage10/issue699-idempotency-v1-android-qa-20261130';
function requireGate(flag, reason) {
  assert.ok(flag, 'G699_ANDROID_IDENTITY_QA_PRECHECK_' + reason);
}
const source = readFileSync(
  new URL('../.github/workflows/meg-stage10-issue699-identity-v1-android-qa.yml', import.meta.url),
  'utf8',
);
const gradle = readFileSync(new URL('../android/app/build.gradle', import.meta.url), 'utf8');
const buildScript = readFileSync(new URL('./meg-stage10-build-android-qa.sh', import.meta.url), 'utf8');
const u = new URL(process.env.DATABASE_URL || 'http://not-configured.invalid');

requireGate(process.env.GITHUB_ACTIONS === 'true', 'NOT_GITHUB_ACTIONS');
requireGate(process.env.GITHUB_REPOSITORY === 'MarcosVilalva/MEG-Platform', 'WRONG_REPOSITORY');
requireGate(process.env.GITHUB_REF === expectedBranch, 'PROTECTED_OR_WRONG_BRANCH');
requireGate(['push', 'workflow_dispatch'].includes(process.env.GITHUB_EVENT_NAME || ''),
  'UNEXPECTED_EVENT');
requireGate(process.env.G699_IDENTITY_ANDROID_QA_ONLY === '1', 'QA_FLAG_MISSING');
requireGate(process.env.NODE_ENV === 'test', 'NOT_TEST');
requireGate(process.env.MEG_STAGE10_ISOLATED_PG === '1', 'NOT_ISOLATED');
requireGate(process.env.MEG_STAGE10_WEB_WRITE_QA === '0', 'UNAUTHORIZED_WEB_WRITES');
requireGate(process.env.MEG_OPERATION_IDENTITY_ENFORCE_QA === '1', 'IDENTITY_PROTECTION_NOT_REQUIRED');
requireGate(
  u.protocol === 'postgresql:' &&
  u.hostname === '127.0.0.1' && u.port === '55522' &&
  u.pathname === '/meg_stage10_sandbox' && u.username === 'meg_stage10_ci',
  'POSTGRES_NOT_DISPOSABLE',
);
requireGate(
  typeof process.env.JWT_SECRET === 'string' && process.env.JWT_SECRET.length >= 32 &&
  typeof process.env.MEG_OPERATION_ID_HMAC_KEY === 'string' &&
  process.env.MEG_OPERATION_ID_HMAC_KEY.length >= 32 &&
  process.env.MEG_OPERATION_ID_HMAC_KEY !== process.env.JWT_SECRET,
  'JWT_AND_HMAC_MUST_BE_INDEPENDENT',
);
requireGate(/stage10Qa\s*\{[\s\S]*?applicationIdSuffix\s+"\.stage10qa"/.test(gradle),
  'QA_PACKAGE_NOT_SEPARATE_FROM_STABLE');
requireGate(source.includes('stage10-issue699-operation-identity-v1.activation.qa.sql'),
  'PERMANENT_IDENTITY_SQL_NOT_APPLIED');
requireGate(!source.includes('stage10-issue699-receipt-purge-guard.disposable.sql'),
  'OLD_TOMBSTONE_POLICY_INCOMPATIBLE');
requireGate(/VITE_API_URL=http:\/\/127\.0\.0\.1:3333/.test(buildScript),
  'QA_APK_MUST_USE_ONLY_LOOPBACK_API');
requireGate(source.includes("adb shell 'iptables -A OUTPUT -j REJECT'"),
  'QA_EMULATOR_OUTBOUND_MUST_BE_BLOCKED');
requireGate(source.includes('node scripts/npm-security-audit.mjs --audit-level=high'),
  'SECURITY_AUDIT_MISSING');
requireGate(source.includes('meg-stage10-build-android-qa.sh') &&
  source.includes('app-stage10Qa.apk'), 'QA_ONLY_APK_NOT_SELECTED');
requireGate(!/adb\s+(?:install|uninstall)\s+.*MEG-Financas-708\.apk/.test(source),
  'INSTALLED_STABLE_APK_MUST_REMAIN_UNTOUCHED');
requireGate(source.includes('g699-appstate-post-purge.http.qa.ts') &&
  source.includes('meg-stage10-android-webview-phoenix-financial-qa.mjs'),
  'FINANCIAL_OR_WEBVIEW_GATES_MISSING');
requireGate(source.includes('node scripts/meg-stage10-issue699-android-phoenix-http-jwt-pg17.qa.mjs'),
  'REAL_WEBVIEW_JWT_PG17_CROSS_BOUNDARY_GATE_MISSING');
requireGate(source.includes('adb reverse tcp:3333 tcp:55523'),
  'WEBVIEW_API_PROXY_MISSING');

console.log('G699_ANDROID_QA_DISPOSABLE_REPOSITORY_BRANCH_AND_DB=PASS');
console.log('G699_ANDROID_QA_STABLE_PACKAGE_NOT_TARGETED=PASS');
console.log('G699_ANDROID_QA_OLD_TOMBSTONE_POLICY_REJECTED=PASS');
console.log('G699_ANDROID_QA_NEW_IDENTITY_POLICY_REQUIRED=PASS');
