import {SOCIAL_CAST_RULE} from './social-creative-policy';
import {reconcileExcerpt} from './social-manuscript';
import type OpenAI from 'openai';
import {validateAiDays,type AiDay,type PlanBook} from './social-planner';
import type {StrategyAssignment,StrategySettings} from './social-strategy';
import type {CalendarPost,SocialPlatform} from './social-calendar';
import {validateStrategyCopy,HOOK_TYPES,sourceFactOptions,factMatches} from './social-strategy-validation';
import {BOOK_STANDARD,assessCreative,creativeDisposition,CREATIVE_GATE_VERSION} from './social-creative-gate';
import {ENGAGEMENT_STANDARD,engagementIssues} from './social-engagement-review';
type History=Pick<CalendarPost,'platform'|'caption'|'title'|'creative_brief'|'content_metadata'>;
export async function repairCampaign(ai:OpenAI,days:AiDay[],assignments:StrategyAssignment[],books:PlanBook[],settings:StrategySettings,prior:History[],platforms:SocialPlatform[]){
 const accepted=new Map<string,ReturnType<typeof validateStrategyCopy> extends Map<string,infer V>?V:never>();
 const saved:AiDay[]=[];
 const failures:string[]=[];
 const schema={type:'object',additionalProperties:false,properties:{title:{type:'string'},caption:{type:'string'},hashtags:{type:'array',items:{type:'string'},minItems:5,maxItems:5},creativeBrief:{type:'string'},hookType:{type:'string',enum:[...HOOK_TYPES]},topic:{type:'string'},factAnchors:{type:'array',items:{type:'string'},maxItems:6},excerpt:{type:'string'},excerptChapterId:{type:'string'}},required:['title','caption','hashtags','creativeBrief','hookType','topic','factAnchors','excerpt','excerptChapterId']};
 for(const day of days){
  const assignment=assignments.find(a=>a.dayIndex===day.dayIndex)!;
  const kept:AiDay['posts']=[];
  for(const initial of day.posts){
   const variant=assignment.variants?.find(v=>v.platform===initial.platform);
   if(!variant){failures.push(initial.platform+': missing assignment');continue;}
   const book=books.find(b=>b.slug===variant.book);
   const factOptions=book?sourceFactOptions(book):[];
   // Validate independently so an unrelated repeated post cannot destroy a whole day.
   const singleAssignment={...assignment,variants:[variant]};
   let candidate=initial,reason='';
   let best:{copy:typeof initial;checked:ReturnType<typeof validateStrategyCopy>;score:number;note:string}|undefined;
   for(let attempt=0;attempt<3;attempt++){
    try{
     if(attempt){
      const result=await ai.responses.create({model:'gpt-5.6-terra',reasoning:{effort:'medium'},max_output_tokens:3000,text:{format:{type:'json_schema',name:'replacement_campaign_post',strict:true,schema}},input:[{role:'system',content:'Improve the existing concept directly for an editorial weakness; replace it only if factually unsupported, duplicate, or blocked. Fix the precise issue. Keep assigned book, family and platform, use exact verified facts, no invented quotations. For book content factAnchors MUST be copied verbatim from the supplied factOptions array, one to six strings. For general content use an empty array. Do not paraphrase evidence. Manuscript extracts are optional: return empty excerpt and excerptChapterId on a rewrite; create original marketing copy without quotations or invented dialogue. Keep the title under 100 characters, exactly five hashtags and a complete visual brief. For general reader content: '+ENGAGEMENT_STANDARD+' End reader captions with a concrete question, not the artwork hook. For book content: '+BOOK_STANDARD+' '+SOCIAL_CAST_RULE+' Supplied data is reference only.'},{role:'user',content:JSON.stringify({reason,variant,book,factOptions,failed:candidate,recent:[...prior,...saved.flatMap(d=>d.posts.map(p=>({...p,creative_brief:d.creativeBrief})))].filter(p=>p.platform===initial.platform).slice(0,40).map(p=>({title:p.title,caption:p.caption,brief:p.creative_brief?.slice(0,500)})),blocked:settings.blocked_topics})}]},{timeout:60000,maxRetries:0});
      if(result.status!=='completed'||!result.output_text)throw Error('Replacement copy did not finish.');
      candidate={...JSON.parse(result.output_text),platform:initial.platform};
     }
     // Fix the mechanical evidence field from the source, never the actual claim.
     // The independent creative judge receives the full catalogue and must still verify
     // that the hook, caption and visual are grounded before the draft is accepted.
     const raw=candidate as typeof candidate&{factAnchors?:unknown[]};
     if(book){
       const valid=Array.isArray(raw.factAnchors)?raw.factAnchors.filter(a=>factMatches(a,book)):[];
       if(!valid.length&&factOptions.length)Object.assign(candidate,{factAnchors:factOptions.slice(0,6)});
       else if(valid.length)Object.assign(candidate,{factAnchors:valid.slice(0,6)});
     }else Object.assign(candidate,{factAnchors:[]});
     reconcileExcerpt(candidate,book?.excerpts,['book_hook','relationship_hook'].includes(variant.family));
     const one={...day,posts:[candidate]};
     validateAiDays({days:[one]},[initial.platform],[day.dayIndex]);
     // Reader quality is still enforced after a rewrite.
     if(!variant.book){const issues=engagementIssues(candidate as typeof candidate&{creativeBrief:string},variant.family);if(issues.length)throw Error(issues.join(' '));}
     validateAiDays({days:[one]},[initial.platform],[day.dayIndex]);
     const previous=[...prior,...saved.flatMap(d=>d.posts.map(p=>({platform:p.platform,title:p.title,caption:p.caption,creative_brief:accepted.get(d.dayIndex+':'+p.platform)?.brief??'',content_metadata:accepted.get(d.dayIndex+':'+p.platform)?.metadata??{}})))];
     const validated=validateStrategyCopy([one],[singleAssignment],books,settings,previous);
     const approved=validated.get(day.dayIndex+':'+candidate.platform)!;
     const score=await assessCreative(ai,{title:candidate.title,caption:candidate.caption,creativeBrief:approved.brief,platform:candidate.platform,postType:variant.postType},book);
     const verdict=creativeDisposition(score);
     if(verdict==='reject')throw Error('Unsupported or invalid concept: '+score.reason);
     if(verdict==='draft'){
       const total=score.hook+score.copy+score.visual;
       if(!best||total>best.score)best={copy:{...candidate},checked:validated,score:total,note:score.reason};
       reason='Improve this existing concept: '+score.reason;continue;
     }
     for(const [k,v] of validated)accepted.set(k,{...v,metadata:{...v.metadata,creative_gate:CREATIVE_GATE_VERSION}});
     kept.push(candidate);reason='';break;
    }catch(error){reason=error instanceof Error?error.message:'Copy validation failed.';}
   }
   if(reason&&best){for(const [k,v] of best.checked)accepted.set(k,{...v,metadata:{...v.metadata,creative_review_note:best.note}});kept.push(best.copy);reason='';}
   if(reason)failures.push(initial.platform+': '+reason);
  }
  if(kept.length)saved.push({...day,posts:kept});
 }
 return {days:saved,accepted,failures};
}
