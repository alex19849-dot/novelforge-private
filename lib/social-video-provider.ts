import {SafeSocialRetry} from './social-recovery';
import {FatalError} from './background-context';
const base='https://openrouter.ai/api/v1/videos';
export const VIDEO_MODEL='bytedance/seedance-2.0';
async function request(path:string,init?:RequestInit){
 const key=process.env.OPENROUTER_API_KEY;
 if(!key)throw new FatalError('OpenRouter API key is missing.');
 return fetch(base+path,{...init,headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},signal:AbortSignal.timeout(90000),redirect:'error'});
}
export async function submitSocialVideo(_prompt:string):Promise<string>{
 throw new FatalError('Paid AI video generation is disabled. Use image-motion exports instead.');
}
export async function pollSocialVideo(id:string){
 const res=await request('/'+encodeURIComponent(id.slice(9)));
 if(!res.ok){if([429,500,502,503,504].includes(res.status))throw new SafeSocialRetry('Video status temporarily unavailable');throw new FatalError('Video status returned HTTP '+res.status);}
 const job=await res.json();
 return ['pending','queued','processing','running','in_progress'].includes(job.status)?'in_progress':job.status;
}
export async function downloadSocialVideo(id:string){
 const res=await request('/'+encodeURIComponent(id.slice(9))+'/content?index=0');
 if(!res.ok){if([409,429,500,502,503,504].includes(res.status))throw new SafeSocialRetry('Video download temporarily unavailable');throw new FatalError('Video download returned HTTP '+res.status);}
 const bytes=Buffer.from(await res.arrayBuffer());
 if(bytes.length>50*1024*1024||bytes.length<12||bytes.toString('ascii',4,8)!=='ftyp')throw new FatalError('Generated video is invalid or exceeds 50 MB.');
 return bytes;
}
