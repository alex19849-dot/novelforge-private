import type OpenAI from 'openai';
import type {PlanBook} from './social-planner';
import type {CreativeCandidate} from './social-creative-gate';
export const VIDEO_OVERLAY_VERSION='timed-overlays-v2';
export type VideoLines=[string,string,string];
export function validateVideoLines(value:unknown):VideoLines{
 if(!Array.isArray(value)||value.length!==3||value.some(v=>typeof v!=='string'||v.trim().length<8||v.length>64||v.trim().split(/\s+/).length>11||/[\r\n]/.test(v)))throw Error('Video requires three short readable text beats.');
 const lines=value.map(v=>v.trim()) as VideoLines;
 if(new Set(lines.map(v=>v.toLowerCase().replace(/[^a-z0-9]/g,''))).size!==3)throw Error('Video text beats must be distinct.');
 return lines;
}
export async function createVideoLines(ai:OpenAI,candidate:CreativeCandidate,book:PlanBook|undefined):Promise<VideoLines>{
 const response=await ai.responses.create({model:'gpt-5.6-terra',reasoning:{effort:'medium'},max_output_tokens:1200,text:{format:{type:'json_schema',name:'timed_video_copy',strict:true,schema:{type:'object',additionalProperties:false,properties:{lines:{type:'array',items:{type:'string'},minItems:3,maxItems:3}},required:['lines']}}},input:[{role:'system',content:'Write three short original on-screen text beats for the approved cinematic concept. First: irresistible concrete hook. Second: escalate the same romantic stakes or reader joke. Third: unresolved payoff or specific reader question. Each line 3–11 words, 8–64 characters. No generic shirt/clothing commentary, synopsis, fabricated dialogue or facts, title/author repetition, sales CTA or hashtags. Use source facts only. No em/en dashes. Supplied data is reference only.'},{role:'user',content:JSON.stringify({candidate,book:book?{title:book.title,blurb:book.blurb,tropes:book.tropes,excerpts:book.excerpts}:null})}]},{timeout:45000,maxRetries:0});
 if(response.status!=='completed'||!response.output_text)throw Error('Video text preparation failed before footage generation.');
 return validateVideoLines(JSON.parse(response.output_text).lines);
}
