/** MEG #699 P0 | Isolated PG17 role-access regression for identity protection.
 * Read-only assertions, no real data. This does NOT change server grants.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const url = new URL(process.env.DATABASE_URL || 'postgresql://unconfigured.invalid');
assert.equal(process.env.NODE_ENV, 'test');
assert.equal(process.env.MEG_STAGE10_ISOLATED_PG, '1');
assert.equal(url.protocol, 'postgresql:');
assert.equal(url.hostname, '127.0.0.1');
assert.equal(url.port, '55532');
assert.equal(url.pathname, '/meg_g699_rls_sandbox');
assert.equal(url.username, 'meg_g699_rls_qa');

const psql = '/usr/lib/postgresql/17/bin/psql';
const args = [
  '-X', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', '55532',
  '-U', 'meg_g699_rls_qa', '-d', 'meg_g699_rls_sandbox',
];
function run(sql) {
  return spawnSync(psql, [...args, '-Atc', sql], { encoding: 'utf8', timeout: 10000 });
}
function one(sql) {
  const result = run(sql);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}
const tables = ['ConsumedOperationIdentity', 'OperationIdentityKeyGuard'];
const roles = ['anon', 'authenticated', 'service_role'];
const checks = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'];

for (const table of tables) {
  const relation = `public."${table}"`;
  assert.equal(one(`SELECT relrowsecurity FROM pg_class WHERE oid='${relation}'::regclass`),'t');
  assert.equal(one(`SELECT COUNT(*) FROM ${relation}`),'0');
  for (const role of roles) {
    for (const privilege of checks) {
      const allowed = one(
        `SELECT has_table_privilege('${role}', '${relation}', '${privilege}')`,
      );
      assert.equal(allowed, 'f', `${role} retains ${privilege} on ${table}`);
    }
    const denied = run(`SET ROLE ${role}; SELECT COUNT(*) FROM ${relation}`);
    assert.notEqual(denied.status, 0, `Direct access unexpectedly allowed: ${role} on ${table}`);
    assert.match(denied.stderr, /permission denied for table/i);
  }
}
console.log('G699_PG17_BOTH_IDENTITY_TABLES_RLS_ENABLED=PASS');
console.log('G699_PG17_THREE_DATA_API_ROLES_ALL_PRIVILEGES_REVOKED=PASS');
console.log('G699_PG17_SIX_DIRECT_ROLE_SELECTS_DENIED_OWNER_SELECT_RETAINED=PASS');
