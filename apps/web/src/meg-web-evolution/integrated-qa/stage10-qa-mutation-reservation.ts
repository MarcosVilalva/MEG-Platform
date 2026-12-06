import {qaCreateReservationKey} from './stage10-qa-create-reservation-key';
export const QA_EDIT_RESERVATION_PROTOCOL='meg-stage10-qa-edit-durable-v1';
export function qaEditReservationKey(userId:string){
 return QA_EDIT_RESERVATION_PROTOCOL+':'+encodeURIComponent(userId);
}
export type MutationStorage=Pick<Storage,'getItem'|'setItem'|'removeItem'>;
export function hasOtherQaReservation(storage:MutationStorage,userId:string,kind:'create'|'edit'){
 return storage.getItem(kind==='create'?qaEditReservationKey(userId):qaCreateReservationKey(userId))!==null;
}
/** All new creates take create then edit; existing edit holds edit only.
 * This common order avoids deadlocks and checks reservations under the locks. */
export async function withQaCreationLocks<T>(locks:LockManager,userId:string,work:()=>Promise<T>):Promise<T>{
 return locks.request(qaCreateReservationKey(userId),{mode:'exclusive'},()=>
  locks.request(qaEditReservationKey(userId),{mode:'exclusive'},work));
}
