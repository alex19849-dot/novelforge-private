import {createHash} from 'node:crypto';
import {jobAdmin} from './social-job-db';
import {SafeSocialRetry} from './social-recovery';
import {FatalError} from './background-context';
import type {CalendarPost} from './social-calendar';
export const MEDIA_RECOVERY_VERSION='media-recovery-v1';
export function sameMediaDrafts(current:CalendarPost[],previous:CalendarPost[]|undefined){
 if(!previous?.length||!current.length)return false;
 return current.every(p=>previous.some(q=>q.id===p.id&&q.version===p.version&&q.platform===p.platform&&q.book_slug===p.book_slug&&q.planned_media_type===p.planned_media_type&&q.title===p.title&&q.caption===p.caption&&q.creative_brief===p.creative_brief));
}
export function recoveryKey(owner:string,response:string,stage:string,ext:'jpg'|'mp4'){
 const hash=createHash('sha256').update(response).digest('hex');
 return owner+'/calendar/recovery/'+hash+'-'+stage+'.'+ext;
}
export async function savedMedia(path:string,create:()=>Promise<Buffer>,mime:string):Promise<Buffer>{
 const bucket=jobAdmin().storage.from('social-media');
 const slash=path.lastIndexOf('/'),directory=path.slice(0,slash),name=path.slice(slash+1);
 const listed=await bucket.list(directory,{search:name,limit:10});
 if(listed.error)throw new SafeSocialRetry('Saved processing stage could not be checked.');
 if(listed.data.some(f=>f.name===name)){
  const result=await bucket.download(path);
  if(result.error||!result.data)throw new SafeSocialRetry('Saved media could not be read.');
  return Buffer.from(await result.data.arrayBuffer());
 }
 const bytes=await create();
 if(!bytes.length||bytes.length>50*1024*1024)throw new FatalError('Media is invalid or exceeds 50 MB.');
 const result=await bucket.upload(path,bytes,{contentType:mime,upsert:false});
 if(result.error&&String(result.error.statusCode)!=='409')throw new SafeSocialRetry('Media checkpoint could not be stored. Retrying without buying new footage.');
 if(result.error){const existing=await bucket.download(path);if(existing.error||!existing.data)throw new SafeSocialRetry('Existing checkpoint could not be read.');return Buffer.from(await existing.data.arrayBuffer());}
 return bytes;
}
