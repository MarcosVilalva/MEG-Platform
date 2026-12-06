/** One create reservation per authenticated user, shared by monetary and card domains. */
export function qaCreateReservationKey(userId:string){
 return 'meg-stage10-qa-create-durable-v1:'+encodeURIComponent(userId);
}
