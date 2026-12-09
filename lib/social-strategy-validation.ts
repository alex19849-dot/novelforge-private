import {verifiedExcerpt} from './social-manuscript';
import {tooSimilar} from './social-strategy';
import type {ContentMetadata,StrategyAssignment,StrategySettings} from './social-strategy';
import type {AiDay,PlanBook} from './social-planner';
import type {CalendarPost,SocialPlatform} from './social-calendar';
export const HOOK_TYPES=['premise','forbidden','jealousy','possessive','emotional','comic','curiosity','reader_opinion','relatable','choice','romantic','spicy','rivalry','other'] as const;
export type StrategyCopy={creativeBrief:string;hookType:string;topic:string;factAnchors:string[];excerpt?:string;excerptChapterId?:string};
// Accept only literal source evidence, normalizing typography and whitespace rather than rejecting
// otherwise identical catalogue quotes. Semantic grounding remains independently reviewed.
export function normalizedFact(value:string){return value.normalize('NFKC').replace(/[‘’]/g,"'").replace(/[“”]/g,'"').replace(/[‐‑‒–—]/g,'-').replace(/\s+/g,' ').trim().toLowerCase();}
export function factMatches(anchor:unknown,book:PlanBook){
 if(typeof anchor!=='string')return false;
 const a=normalizedFact(anchor);
 if(a.length<4||a.length>500)return false;
 return book.tropes.some(t=>normalizedFact(t)===a)||(a.length>=12&&normalizedFact(book.blurb).includes(a));
}
export function sourceFactOptions(book:PlanBook){
 const phrases=book.blurb.split(/(?<=[.!?])\s+|\n+/).map(v=>v.trim()).filter(v=>v.length>=12&&v.length<=500);
 return [...new Set([...book.tropes.filter(v=>v.trim().length>=4&&v.length<=500),...phrases])];
}
export function validateStrategyCopy(days:AiDay[],assignments:StrategyAssignment[],books:PlanBook[],settings:StrategySettings,recent:(Pick<CalendarPost,'platform'|'caption'|'title'>&Partial<Pick<CalendarPost,'creative_brief'|'content_metadata'>>)[]){
 const checked=new Map<string,{metadata:ContentMetadata;brief:string;book:PlanBook|null;postType:string}>();
 const prior=[...recent];
 const concepts:{day:number;topic:string;brief:string}[]=recent.map(p=>({day:-1,topic:typeof p.content_metadata?.topic==='string'?p.content_metadata.topic:'',brief:p.creative_brief??''}));
 const shared=new Map<string,{brief:string;hook:string;topic:string}>();
 for(const day of days){
  const assignment=assignments.find(a=>a.dayIndex===day.dayIndex);
  if(!assignment?.variants)throw Error('The content strategy assignment is missing.');
  for(const copy of day.posts){
   const plan=assignment.variants.find(v=>v.platform===copy.platform);
   if(!plan)throw Error('The strategy did not assign this platform.');
   const detail=copy as typeof copy&StrategyCopy;
   if(typeof detail.creativeBrief!=='string'||!detail.creativeBrief.trim()||detail.creativeBrief.length>3500||!HOOK_TYPES.includes(detail.hookType as typeof HOOK_TYPES[number])||typeof detail.topic!=='string'||!detail.topic.trim()||detail.topic.length>180||!Array.isArray(detail.factAnchors)||detail.factAnchors.length>6)throw Error('The AI returned incomplete content labels.');
   const book=plan.book?books.find(b=>b.slug===plan.book):null;
   if(plan.book&&!book)throw Error('The assigned book is missing.');
   if(book?(!detail.factAnchors.length||detail.factAnchors.some(anchor=>!factMatches(anchor,book))):detail.factAnchors.length>0)throw Error('A book claim has no matching source fact. Review this batch before regenerating.');
   const excerpt=detail.excerpt||detail.excerptChapterId?verifiedExcerpt(book?.excerpts,detail.excerpt??'',detail.excerptChapterId??''):null;
   if((detail.excerpt||detail.excerptChapterId)&&(!excerpt||!copy.caption.includes(excerpt.text)||!['book_hook','relationship_hook'].includes(plan.family)))throw Error('The manuscript quotation did not match its source chapter exactly.');
   const text=[copy.title,copy.caption,detail.creativeBrief,detail.topic].join('\n');
   if(settings.blocked_topics.some(topic=>text.toLowerCase().includes(topic.toLowerCase())))throw Error('This batch includes a blocked topic. No posts from this batch were saved.');
   if(prior.some(previous=>previous.platform===copy.platform&&(tooSimilar(copy.caption,previous.caption)||tooSimilar(copy.title,previous.title))))throw Error('This batch repeats a recent caption or opening. Other saved batches are kept.');
   prior.push(copy);
   const key=[day.dayIndex,plan.family,plan.book,plan.visual].join(':');
   const concept=shared.get(key)??{brief:detail.creativeBrief,hook:detail.hookType,topic:detail.topic};
   if(!shared.has(key)){
    if(concepts.some(c=>c.day!==day.dayIndex&&(tooSimilar(c.topic,concept.topic)||tooSimilar(c.brief,concept.brief))))throw Error('This batch repeats a creative topic or visual brief on another day. No artwork was generated for this batch.');
    concepts.push({day:day.dayIndex,topic:concept.topic,brief:concept.brief});
   }
   shared.set(key,concept);
   checked.set(day.dayIndex+':'+copy.platform,{book:book??null,postType:plan.postType,brief:`Layout: ${plan.visual}. ${concept.brief}${plan.family==='book_promotion'?' The application composites the genuine cover. Leave space for the original cover; never draw a cover, physical book or device. Keep the hook short, no duplicate title or footer.':' No book cover, Kindle/device, book-sales footer or sales CTA. Artwork uses original social text only; any verified manuscript excerpt belongs in the caption.'}`,metadata:{version:2,origin:'planned_v2',family:plan.family,objective:plan.family==='book_promotion'?'conversion':'discovery',hook_type:concept.hook,visual_type:plan.visual,caption_style:plan.captionStyle,includes_question:copy.caption.includes('?')||concept.brief.includes('?'),includes_cover:false,book_specific:Boolean(book),topic:concept.topic,fact_anchors:detail.factAnchors,attribution:plan.family==='original_quote'?'original_social_line':'none',...(excerpt?{verified_excerpt:excerpt}:{})}});
  }
 }
 return checked;
}
