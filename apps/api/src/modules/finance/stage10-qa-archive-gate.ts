import {stage10QaWebWriteEnabled} from '../app-state/stage10-qa-write-gate';
export function stage10QaArchiveEnabled(){
 if(process.env.NODE_ENV!=='test'||process.env.MEG_STAGE10_WEB_FIRST_ARCHIVE_QA!=='1'||!stage10QaWebWriteEnabled())return false;
 try{const u=new URL(process.env.DATABASE_URL??'');return u.protocol==='postgresql:'&&u.port==='55459'&&u.password.length>=30&&!u.searchParams.has('host')&&!u.searchParams.has('sslmode');}catch{return false;}
}
