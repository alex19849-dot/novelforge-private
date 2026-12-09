import {SafeSocialRetry} from './social-recovery';
import {FatalError} from './background-context';
const base='https://openrouter.ai/api/v1/videos';
export const VIDEO_MODEL='bytedance/seedance-2.0';
async function request(path:string,init?:RequestInit){
 const key=process.env.OPENROUTER_API_KEY;
 if(!key)throw new FatalError('OpenRouter API key is missing.');
 return fetch(base+path,{...init,headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},signal:AbortSignal.timeout(90000),redirect:'error'});
}
export async function submitSocialVideo(prompt:string){
 const catalog=await request('/models');
 if(!catalog.ok)throw new FatalError('Video model discovery failed (HTTP '+catalog.status+'). No paid request sent.');
 const {data}=await catalog.json() as {data:{id:string;supported_aspect_ratios?:string[];supported_durations?:number[];supported_resolutions?:string[]}[]};
 const model=data.find(m=>m.id===VIDEO_MODEL&&m.supported_aspect_ratios?.includes('9:16')&&m.supported_durations?.includes(10));
 if(!model)throw new FatalError('Seedance 2.0 vertical 10-second video is unavailable. No paid request sent.');
 const res=await request('',{method:'POST',body:JSON.stringify({model:model.id,prompt,aspect_ratio:'9:16',duration:10,...(model.supported_resolutions?.includes('720p')?{resolution:'720p'}:{}),generate_audio:false})});
 if(!res.ok){const reason:Record<number,string>={400:'Invalid video parameters',401:'API authentication failed',402:'Insufficient OpenRouter credits',403:'Video access denied',404:'Video model unavailable',429:'Provider rate limit'};throw new FatalError('OpenRouter video: '+(reason[res.status]??'Provider request failed')+' (HTTP '+res.status+'). No automatic resubmission was attempted.');}
 const job=await res.json();
 if(typeof job.id!=='string'||!job.id)throw new FatalError('OpenRouter did not confirm a video job ID.');
 return 'or-video:'+job.id;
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
