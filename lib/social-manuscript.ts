export type ManuscriptExcerpt={storyId:string;chapterId:string;chapterTitle:string;text:string};
export type StorySource={id:string;title:string;chapters:unknown;story_state?:unknown};
export const normalizeTitle=(s:string)=>s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
export function excerptCandidates(title:string,stories:StorySource[]):ManuscriptExcerpt[]{
 const matches=stories.filter(s=>normalizeTitle(s.title)===normalizeTitle(title)&&Array.isArray(s.chapters)&&s.chapters.length>0);
 if(matches.length!==1)return [];
 const story=matches[0],out:ManuscriptExcerpt[]=[];
 for(const raw of (story.chapters as unknown[])){
  if(!raw||typeof raw!=='object')continue;
  const c=raw as Record<string,unknown>;
  if(typeof c.id!=='string'||typeof c.content!=='string')continue;
  const lines=c.content.split(/\n+/).map(x=>x.trim()).filter(x=>x.length>=35&&x.length<=240);
  for(const text of lines.slice(0,3))out.push({storyId:story.id,chapterId:c.id,chapterTitle:String(c.title??c.number??''),text});
  if(out.length>=48)break;
 }
 return out.slice(0,48);
}
export function verifiedExcerpt(candidates:ManuscriptExcerpt[]|undefined,quote:string,chapterId:string){
 return candidates?.find(c=>c.chapterId===chapterId&&c.text===quote)??null;
}

/** Excerpt selection is optional. Resolve only actual manuscript text; never accept a model's approximation. */
export function reconcileExcerpt(copy:{caption:string;excerpt?:string;excerptChapterId?:string},candidates:ManuscriptExcerpt[]|undefined,allowed:boolean){
 const quote=typeof copy.excerpt==='string'?copy.excerpt.trim():'';
 const chapter=typeof copy.excerptChapterId==='string'?copy.excerptChapterId.trim():'';
 if(!quote&&!chapter)return;
 const exact=allowed&&quote?verifiedExcerpt(candidates,quote,chapter):null;
 const sameText=allowed&&quote?candidates?.filter(c=>c.text===quote):undefined;
 const match=exact||(sameText?.length===1?sameText[0]:null);
 if(match&&copy.caption.includes(match.text)){copy.excerpt=match.text;copy.excerptChapterId=match.chapterId;return;}
 // Remove the unverified quotation from public copy, not merely its metadata.
 // If its wording is not present, the independent judge still checks the remaining caption.
 if(quote){
  copy.caption=copy.caption.split(quote).join('').replace(/["“”‘’]\s*["“”‘’]/g,'').replace(/\s+([,.!?])/g,'$1').replace(/\n{3,}/g,'\n\n').trim();
 }
 copy.excerpt='';copy.excerptChapterId='';
}
