import {needsBookPoster} from './social-direct-poster';
import {sameMediaDrafts} from './social-media-recovery';
import {excerptCandidates,normalizeTitle} from './social-manuscript';
import 'server-only';
import { createClient } from '@supabase/supabase-js';
import { NextResponse } from 'next/server';
import { startBackground } from './background-queue';
import { addDays, londonDate, londonSchedule, SOCIAL_PLATFORMS } from './social-calendar';
import type { CalendarPost, SocialPlatform } from './social-calendar';
import { plannedTime } from './social-planner';
import {cleanStrategy,createStrategyAssignments} from './social-strategy';
import type {LearningReport} from './social-strategy';
import { musicForPath } from './social-music';
import { isImageModerationFailure } from './social-image-result';
import type { PlanBook } from './social-planner';

export const jobJson = (body: unknown, status=200) => NextResponse.json(body,{status,headers:{'Cache-Control':'no-store'}});
export { jobAdmin } from './social-job-db';
import { jobAdmin } from './social-job-db';
export async function jobUser(request: Request) {
  const token=request.headers.get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token) return null;
  const client=createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!,process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data,error}=await client.auth.getUser(token);
  return error ? null : data.user;
}
export async function queueSocialJob(request: Request,kind:'plan'|'media'|'music'|'prompt') {
  const user=await jobUser(request);
  if (!user) return jobJson({error:'Sign in to NovelForge first.'},401);
  let ownedRun='';
  try {
    const admin=jobAdmin();
    if(kind!=='music'&&!process.env.OPENAI_API_KEY) return jobJson({error:'The AI API key is not configured.'},503);
    const body=await request.json();
    const runId=body.runId;
    const date=body.start;
    const days=body.days??1;
    if((kind==='plan'||kind==='media')&&days!==1&&days!==7&&days!==30) return jobJson({error:'Choose a 1-day, 7-day or 30-day window.'},400);
    if(typeof runId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(runId)||typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date)) return jobJson({error:'Choose a valid start date.'},400);
    londonSchedule(date,'12:00');
    const {data:duplicate,error:duplicateError}=await admin.from('social_generation_runs').select('id,status,job_type').eq('id',runId).eq('user_id',user.id).maybeSingle();
    if(duplicateError) throw new Error('Background jobs could not be checked.');
    if(duplicate) return jobJson({ok:true,runId:duplicate.id,status:duplicate.status},202);
    const {data:active,error:activeError}=await admin.from('social_generation_runs').select('id,status,job_type').eq('user_id',user.id).eq('status','generating').maybeSingle();
    if(activeError) throw new Error('Background jobs could not be checked.');
    if(active) return jobJson({ok:true,runId:active.id,status:active.status,existing:true},202);
    let config:Record<string,unknown>;
    let tasks:{ordinal:number;request:unknown;response_id?:string|null;result?:Record<string,unknown>}[]=[];
    if(kind==='prompt') {
      const prompt=typeof body.prompt==='string'?body.prompt.trim():'';
      if(!prompt||prompt.length>12000)return jobJson({error:'Enter a prompt between 1 and 12,000 characters.'},400);
      const platforms=[...SOCIAL_PLATFORMS];
      const bookSlug=typeof body.bookSlug==='string'?body.bookSlug:'';
      let books:PlanBook[]=[];
      if(!bookSlug&&needsBookPoster(prompt))return jobJson({error:'Select the book for this poster so its original cover and all tropes can be used.'},400);
      if(bookSlug){
        const response=await fetch('https://www.marlowquinn.com/api/books',{cache:'no-store',signal:AbortSignal.timeout(15000)});
        if(!response.ok)throw Error('Book catalogue unavailable.');
        const catalogue=await response.json();
        books=(catalogue.books??[]).filter((b:PlanBook)=>b.slug===bookSlug);
        if(!books.length)throw Error('Selected book not found.');
        const book=books[0];
        if(!book.blurb||!Array.isArray(book.tropes)||!book.coverUrl)throw Error('The selected book is missing its blurb, tropes or cover. No image request started.');
        const {data:stories,error:storyError}=await admin.from('stories').select('id,title,chapters').eq('user_id',user.id);
        if(storyError)throw Error('Manuscript sources could not be checked.');
        book.excerpts=excerptCandidates(book.title,stories??[]);
        const matches=(stories??[]).filter(s=>normalizeTitle(s.title)===normalizeTitle(book.title));
        if(matches.length===1&&Array.isArray(matches[0].chapters)){
          const chapters=matches[0].chapters as {title?:string;content?:string}[];
          const perChapter=Math.min(16000,Math.floor(180000/Math.max(1,chapters.length)));
          Object.assign(book,{manuscript:chapters.map(ch=>({title:ch.title??'',text:typeof ch.content==='string'?(ch.content.length<=perChapter?ch.content:ch.content.slice(0,Math.floor(perChapter*.4))+'\n[...middle sample...]\n'+ch.content.slice(Math.floor(ch.content.length/2),Math.floor(ch.content.length/2)+Math.floor(perChapter*.3))+'\n[...end sample...]\n'+ch.content.slice(-Math.floor(perChapter*.3))):''})).filter(ch=>ch.text)});
        }
      }
      config={operation:'prompt',platforms,books,guidance:prompt};
      tasks=[{ordinal:0,request:{directPrompt:prompt}}];
    } else if(kind==='music') {
      const {data:rows,error}=await admin.from('social_posts').select('*').eq('user_id',user.id).in('platform',['tiktok','youtube']).eq('status','draft').not('media_path','is',null).gt('scheduled_at',new Date().toISOString()).order('scheduled_at').limit(180);
      if(error) throw new Error('Your TikTok media could not be loaded.');
      const selected=(rows as CalendarPost[]).filter(post=>!musicForPath(post.media_path));
      if(!selected.length) return jobJson({ok:true,message:'There are no eligible silent TikTok or YouTube drafts.',status:'completed'});
      config={operation:'music',books:[]};
      tasks=selected.map((post,ordinal)=>({ordinal,request:{music:true,posts:[post]}}));
    } else {
      const response=await fetch('https://www.marlowquinn.com/api/books',{cache:'no-store',signal:AbortSignal.timeout(15000)});
      if(!response.ok) throw new Error('Your website book catalogue could not be loaded. Try again shortly.');
      const catalogue=await response.json();
      const slugs=Array.isArray(body.books)?body.books.filter((v:unknown)=>typeof v==='string'):[];
      const allBooks:PlanBook[]=(catalogue.books??[]).filter((b:PlanBook)=>b.slug&&b.title&&b.blurb).map((b:PlanBook)=>({slug:b.slug,title:b.title,blurb:b.blurb.slice(0,7000),tropes:b.tropes,subgenre:b.subgenre,kindleUnlimited:b.kindleUnlimited,amazonUrl:b.amazonUrl,coverUrl:b.coverUrl}));
      if(kind==='plan') {
        if(date<londonDate()) return jobJson({error:'Choose today or a future start date.'},400);
        const platforms=[...new Set<SocialPlatform>(Array.isArray(body.platforms)?body.platforms.filter((v:unknown)=>SOCIAL_PLATFORMS.includes(v as SocialPlatform)):[])];

        if(!platforms.length) return jobJson({error:'Choose at least one platform.'},400);
        plannedTime(date,days-1,platforms[0]);
        const books=allBooks.filter(b=>!slugs.length||slugs.includes(b.slug));
        if(!books.length) return jobJson({error:'No matching published books were found.'},400);
        const {data:stories,error:storyError}=await admin.from('stories').select('id,title,chapters').eq('user_id',user.id);
        if(storyError)throw Error('Manuscript sources could not be checked. No AI request was started.');
        for(const book of books)book.excerpts=excerptCandidates(book.title,stories??[]);
        const [preferences,learning,recentRows]=await Promise.all([
          admin.from('social_strategy_settings').select('settings').eq('user_id',user.id).maybeSingle(),
          admin.from('social_learning_state').select('report').eq('user_id',user.id).maybeSingle(),
          admin.from('social_posts').select('platform,book_slug,title,caption,creative_brief,content_metadata').eq('user_id',user.id).neq('status','cancelled').order('created_at',{ascending:false}).limit(120),
        ]);
        if(preferences.error||learning.error||recentRows.error)throw new Error('Your saved strategy could not be loaded.');
        const settings=cleanStrategy(preferences.data?.settings);
        const report=learning.data?.report?.version===1&&Date.parse(learning.data.report.updated_at)>Date.now()-7*86400000?learning.data.report as LearningReport:null;
        const recent=recentRows.data??[];
        const assignments=createStrategyAssignments(date,platforms,books,settings,report,recent as CalendarPost[]);
        config={platforms,books,guidance:typeof body.guidance==='string'?body.guidance.slice(0,3000):'',strategy:{settings,report,recent:recent.map(p=>({platform:p.platform,caption:p.caption.slice(0,240),creativeBrief:p.creative_brief?.slice(0,1200)??''}))}};
        for(let i=0;i<days;i+=5)tasks.push({ordinal:i/5,request:{assignments:assignments.slice(i,Math.min(i+5,days))}});
      } else {
        const {data:rows,error}=await admin.from('social_posts').select('*').eq('user_id',user.id).eq('status','draft').is('media_path',null).not('planned_media_type','is',null).gte('scheduled_at',londonSchedule(date,'00:00')).lt('scheduled_at',londonSchedule(addDays(date,days),'00:00')).order('scheduled_at');
        if(error) throw new Error('Your saved posts could not be loaded.');
        const selected=(rows as CalendarPost[]).filter(p=>!body.postId||p.id===body.postId).map(p=>({...p,planned_media_type:(p.platform==='youtube'||p.platform==='tiktok')?'video' as const:'image' as const}));
        const groups=new Map<string,CalendarPost[]>();
        for(const post of selected){
          if(!post.creative_brief?.trim()) return jobJson({error:'Add an AI creative brief to each selected draft first.'},400);
          if(post.book_slug&&!allBooks.some(b=>b.slug===post.book_slug&&b.coverUrl)) return jobJson({error:`The genuine cover for ${post.book_title} could not be found.`},400);
          const key=`${post.campaign_id}:${post.book_slug}:${(post.platform==='tiktok'||post.platform==='youtube')?'portrait':'feed'}:${post.planned_media_type}:${post.creative_brief}`;
          groups.set(key,[...(groups.get(key)??[]),post]);
        }
        const {data:stories,error:storyError}=await admin.from('stories').select('id,title,chapters').eq('user_id',user.id);
        if(storyError)throw Error('Manuscript sources could not be checked. No media request was started.');
        for(const book of allBooks)book.excerpts=excerptCandidates(book.title,stories??[]);
        config={books:allBooks};
        const {data:previousFailures,error:failureError}=await admin.from('social_generation_tasks').select('request,result,response_id,status').eq('user_id',user.id).in('status',['failed','running','pending','completed']).order('created_at',{ascending:false}).limit(120);
        if(failureError) throw new Error('Previous artwork failures could not be checked.');
        tasks=[...groups.values()].map((group,ordinal)=>{
          const first=group[0];
          const keepOriginal=Boolean(first.book_slug)&&(first.post_type==='book_promotion'||first.post_type==='new_release'||previousFailures.some(task=>{
            const previous=task.request?.posts?.[0];
            return previous?.campaign_id===first.campaign_id&&previous.creative_brief===first.creative_brief&&((previous.platform==='tiktok'||previous.platform==='youtube'))===((first.platform==='tiktok'||first.platform==='youtube'))&&isImageModerationFailure(task.result?.provider_diagnostic??{});
          }));
          const prior=previousFailures.find(t=>!t.request?.music&&!String(t.response_id??'').startsWith('or-video:')&&!(t.result?.video_lines)&&sameMediaDrafts(group,t.request?.posts)&&Boolean(t.response_id||t.result?.submission_started));
          if(prior&& !isImageModerationFailure(prior.result?.provider_diagnostic??{})){
            return {ordinal,request:{posts:group,...(prior.request.asset_mode?{asset_mode:prior.request.asset_mode}:{})},response_id:prior.response_id??null,result:(()=>{const recovered={...prior.result}; delete recovered.video_quality_rejection; return recovered;})()};
          }
          return {ordinal,request:{posts:group,...(keepOriginal?{asset_mode:'original_cover_overlay'}:{})}};
        });
        if(!tasks.length) return jobJson({ok:true,message:'There is no missing AI media in this window.',status:'completed'});
      }
    }
    const {error:insertError}=await admin.from('social_generation_runs').insert({id:runId,user_id:user.id,start_date:date,status:'generating',job_type:kind==='music'||kind==='prompt'?'media':kind,config,total_tasks:tasks.length});
    if(insertError) return jobJson({error:insertError.code==='23505'?'Generation is already starting. Refresh to see its progress.':'The background job could not be saved.'},409);
    ownedRun=runId;
    const {error:taskError}=await admin.from('social_generation_tasks').insert(tasks.map(t=>({...t,run_id:runId,user_id:user.id})));
    if(taskError) throw new Error('The background tasks could not be saved.');
    const workflow=await startBackground('social',[runId],user.id);
    await admin.from('social_generation_runs').update({workflow_run_id:workflow.runId}).eq('id',runId).eq('user_id',user.id);
    return jobJson({ok:true,runId,status:'generating'},202);
  }catch(error){
    if(ownedRun) await jobAdmin().from('social_generation_runs').update({status:'failed',error_message:'The background job could not be started. Saved posts are kept.'}).eq('id',ownedRun).eq('user_id',user.id);
    return jobJson({error:error instanceof Error?error.message:'Background generation could not be started.'},503);
  }
}

