import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL(p,import.meta.url),'utf8');
const prism=read('PrismOperationalLaunches.tsx'),ops=read('../launches/OperationalLaunches.tsx');
test('confirmed edit refreshes canonical read without remounting filter memory',()=>{
 assert.match(prism,/OperationalLaunches key=\{userId\} refreshRevision=\{writeRefreshRevision\}/);
 assert.match(ops,/\[userId,month,periodKey,version,refreshRevision,reload,prismReadOnlyCallbacks\]/);
 assert.match(ops,/rememberedFilters=\{filterMemory.current\}/);
 assert.match(ops,/onPeriodSelectionChange\?next=>\{filterMemory.current=\{\};onPeriodSelectionChange\(next\)/);
});
