import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const prism=readFileSync(new URL('./PrismOperationalLaunches.tsx',import.meta.url),'utf8');
test('external reservation release requests canonical refresh without asserting commit',()=>{
 assert.ok(prism.includes('e.key===qaEditReservationKey(userId)||e.key===qaCreateReservationKey(userId)'));
 assert.ok(prism.includes('e.key!==null&&e.oldValue!==null&&e.newValue===null)setExternalRefreshUser(userId)'));
 const effect=prism.slice(prism.indexOf('if(externalRefreshUser!==userId'),prism.indexOf('},[externalRefreshUser,userId,overlay,qaSaving,reservationRevision]);'));
 assert.ok(effect.includes('overlay!==null||qaSaving||qaSavingRef.current'));
 assert.ok(effect.includes('readSession()?.user?.id!==userId||pendingQaEditForUser(userId)||pendingQaCreateForUser(userId)'));
 assert.ok(effect.includes('setExternalRefreshUser(null);'));
 assert.ok(effect.includes('setWriteRefreshRevision(v=>v+1);'));
 assert.ok(!effect.includes('setNotice')&&!effect.includes('setOverlay')&&!effect.includes('submit'));
 assert.ok(prism.includes('refreshRevision={writeRefreshRevision}'));
});
