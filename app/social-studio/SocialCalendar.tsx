"use client";

import { useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../../lib/supabaseClient';
import PublishingPanel from './PublishingPanel';
import StrategyPanel from './StrategyPanel';
import BufferConnection from './BufferConnection';
import StudioDialog from './StudioDialog';
import StudioPostCard from './StudioPostCard';
import StudioOverview from './StudioOverview';
import {canDiscardPost,postSection,workspaceGroups} from '../../lib/social-workspace';
import type {StudioView,StudioCounts} from '../../lib/social-workspace';
import {editedMetadata} from '../../lib/social-strategy';
import { musicForPath } from '../../lib/social-music';
import { readyForApproval } from '../../lib/social-approval';
import { addDays, calendarError, londonDate, londonSchedule, londonTime, POST_LABELS, POST_TYPES, AUTOMATED_PLATFORMS, SOCIAL_PLATFORMS } from '../../lib/social-calendar';
import type { CalendarPost, CalendarSeed, SocialPlatform } from '../../lib/social-calendar';

type BackgroundJob = { id:string; start_date:string; job_type:'plan'|'media'; operation?:string; status:'generating'|'completed'|'failed'|'paused'; completed_tasks:number; total_tasks:number; created_count:number; error_message:string; cancel_requested:boolean };

type Book = { slug: string; title: string; coverUrl?: string };
type Editor = {
  id: string; existing: CalendarPost | null; campaignId: string; bookSlug: string; bookTitle: string;
  platform: SocialPlatform; postType: string; title: string; caption: string; hashtags: string;
  date: string; time: string; source?: string; mediaType: 'image' | 'video' | null; mimeType?: string;
  file?: File; mediaBlob?: Blob; removeMedia: boolean;
  reviewed:boolean; includesCover:boolean; creativeBrief: string; plannedMediaType: 'image' | 'video' | '';
};
const inputClass = 'mt-1 w-full rounded-xl border border-white/15 bg-neutral-950 px-3 py-2 text-white outline-none focus:border-pink-500';
const buttonClass = 'rounded-xl border border-white/15 px-3 py-2 text-sm font-semibold hover:bg-white/10 disabled:opacity-40';
const editable = (post: CalendarPost) => ['draft', 'approved'].includes(post.status);

export default function SocialCalendar({ books, seed, onSeedUsed,view='scheduled',onNavigate,onCounts,demoPosts,refreshKey=0,showCampaign=true }: { books: Book[]; seed: CalendarSeed | null; onSeedUsed: () => void;view?:StudioView;onNavigate?:(view:StudioView)=>void;onCounts?:(counts:StudioCounts)=>void;demoPosts?:CalendarPost[];refreshKey?:number;showCampaign?:boolean }) {
  const [publishingEnabled,setPublishingEnabled] = useState(false);
  const [publicationStates,setPublicationStates]=useState<Record<string,string>>({});
  const [posts, setPosts] = useState<CalendarPost[]>(demoPosts??[]);
  const start = londonDate();
  const selected = londonDate();
  const [platform, setPlatform] = useState('all');
  const [libraryQuery, setLibraryQuery] = useState('');
  const [libraryScope, setLibraryScope] = useState<'published'|'media'>('media');
  const [plannerLayout, setPlannerLayout] = useState<'list'|'calendar'>('list');
  const [calendarStart, setCalendarStart] = useState(start);
  const [calendarDay, setCalendarDay] = useState<string|null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [bulkAction, setBulkAction] = useState<'approve'|'undo'|null>(null);
  const [undoBatch, setUndoBatch] = useState<CalendarPost[]>([]);
  const [planStart, setPlanStart] = useState(() => londonDate());
  const [planBook, setPlanBook] = useState('all');
  const [planPlatforms, setPlanPlatforms] = useState<SocialPlatform[]>([...AUTOMATED_PLATFORMS]);
  const [planDays, setPlanDays] = useState<1|7|30>(1);
  const [planning, setPlanning] = useState(false);
  const [mediaBusy, setMediaBusy] = useState(false);
  const [job, setJob] = useState<BackgroundJob | null>(null);
  const generatingRef = useRef(false);
  const savingRef = useRef(false);
  const accountRef = useRef<string | null>(null);
  const loadingRef = useRef(false);
  const writeRevisionRef = useRef(0);
  const visiblePosts = useMemo(() => posts.filter(post => platform === 'all' || post.platform === platform), [posts, platform]);
  const approvalDrafts = visiblePosts.filter(post => post.status === 'draft' && (!post.scheduled_at || Date.parse(post.scheduled_at) > Date.now()));
  const readyPosts = approvalDrafts.filter(post => !post.quality_notes?.trim() && readyForApproval(post));
  const musicNeeded = posts.filter(post=>(post.platform==='tiktok'||post.platform==='youtube') && post.status==='draft' && post.media_path && post.scheduled_at && Date.parse(post.scheduled_at)>Date.now() && !musicForPath(post.media_path)).length;
  const missingMediaGroups = useMemo(() => new Set(posts.filter(post => post.status === 'draft' && post.planned_media_type && !post.media_path && post.scheduled_at && londonDate(post.scheduled_at) >= start && londonDate(post.scheduled_at) < addDays(start, 30)).map(post => `${post.campaign_id}:${post.book_slug}:${(post.platform==='tiktok'||post.platform==='youtube') ? 'portrait' : 'feed'}:${post.planned_media_type}:${post.creative_brief}`)).size, [posts, start]);

  async function load(silent = false) {
    if(demoPosts){setLoading(false);return;}
    if (loadingRef.current) return;
    loadingRef.current = true;
    const readRevision = writeRevisionRef.current;
    if (!silent) { setLoading(true); setError(''); }
    try {
      const { data } = await supabase.auth.getUser();
      if (!data.user) throw new Error('Sign in to NovelForge to load your calendar.');
      accountRef.current = data.user.id;
      const { data: rows, error: queryError } = await supabase.from('social_posts').select('*').eq('user_id', data.user.id).order('scheduled_at', { ascending: true, nullsFirst: false });
      if (queryError) throw new Error(calendarError(queryError));
      if (accountRef.current === data.user.id && readRevision === writeRevisionRef.current) setPosts(rows ?? []);
      const { data: session } = await supabase.auth.getSession();
      if (session.session) {
        const response = await fetch('/api/social-studio/jobs', { headers: {Authorization:`Bearer ${session.session.access_token}`}, cache:'no-store' });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Background progress could not be loaded.');
        if (accountRef.current === data.user.id) {
          const current = result.job as BackgroundJob | null;
          setJob(current);
          if(current && current.status !== 'generating') setNotice(previous => previous.startsWith('Generation started in the background.') ? '' : previous);
          const active = current?.status === 'generating';
          generatingRef.current = active;
          setPlanning(active && current?.job_type === 'plan');
          setMediaBusy(active && current?.job_type === 'media');
        }
      }
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Your calendar could not be loaded.'); }
    finally { loadingRef.current = false; if (!silent) setLoading(false); }
  }
  useEffect(() => {
    if(demoPosts){setLoading(false);return;}
    void load();
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (!session || (accountRef.current && accountRef.current !== session.user.id)) {
        setPosts([]); setEditor(null); setJob(null); setUndoBatch([]); setPlanning(false); setMediaBusy(false); generatingRef.current = false; accountRef.current = null;
      }
    });
    const interval = window.setInterval(() => { void load(true); }, 10000);
    const onFocus = () => { void load(true); };
    window.addEventListener('focus', onFocus);
    return () => { data.subscription.unsubscribe(); window.clearInterval(interval); window.removeEventListener('focus', onFocus); };
  }, []);

  useEffect(()=>{if(refreshKey)void load(true);},[refreshKey]);

  async function notifyPublisher() {
    try {const {data}=await supabase.auth.getSession();if(data.session) await fetch('/api/social-studio/publishing',{method:'POST',headers:{Authorization:`Bearer ${data.session.access_token}`,'Content-Type':'application/json'},body:JSON.stringify({action:'wake'}),signal:AbortSignal.timeout(8000)});}catch{/* The background publisher also checks for missed notifications. */}
  }

  function fresh(date = selected, initial?: CalendarSeed): Editor {
    return {
      id: crypto.randomUUID(), existing: null, campaignId: crypto.randomUUID(), bookSlug: initial?.book_slug ?? '', bookTitle: initial?.book_title ?? '',
      platform: initial?.platform ?? 'facebook', postType: initial?.media_type === 'video' ? 'video' : 'premise_hook',
      title: initial?.title ?? '', caption: initial?.caption ?? '', hashtags: initial?.hashtags.join(' ') ?? '', date, time: '19:00',
      source: initial?.mediaSource, mediaBlob: initial?.mediaBlob, mediaType: initial?.media_type ?? null, mimeType: initial?.mimeType, removeMedia: false,
      reviewed:false, includesCover:false, creativeBrief: '', plannedMediaType: initial?.media_type ?? '',
    };
  }
  useEffect(() => {
    if (!seed || generatingRef.current) return;
    // Do not silently replace an editor that contains unsaved work.
    if (editor) return;
    onNavigate?.('drafts');setEditor(fresh(selected, seed)); setNotice(''); setError(''); onSeedUsed();
    document.getElementById('social-calendar')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [seed, editor, planning, mediaBusy]);

  function edit(post: CalendarPost) {
    if (editor || savingRef.current || generatingRef.current) return;
    setEditor({
      id: post.id, existing: post, campaignId: post.campaign_id, bookSlug: post.book_slug, bookTitle: post.book_title,
      platform: post.platform, postType: post.post_type, title: post.title, caption: post.caption, hashtags: post.hashtags.join(' '),
      date: post.scheduled_at ? londonDate(post.scheduled_at) : '', time: post.scheduled_at ? londonTime(post.scheduled_at) : '19:00',
      mediaType: post.media_type, removeMedia: false,
      reviewed:false, includesCover:post.content_metadata?.includes_cover===true, creativeBrief: post.creative_brief ?? '', plannedMediaType: post.planned_media_type ?? '',
    });
    setError(''); setNotice(''); setConfirmDelete(false);
  }
  function field<K extends keyof Editor>(key: K, value: Editor[K]) { setEditor(current => current ? { ...current, [key]: value } : null); }

  async function save(approve: boolean) {
    if(demoPosts){setNotice('This is a read-only preview.');return;}
    if (!editor || savingRef.current || generatingRef.current) return;
    savingRef.current = true; setSaving(true); setError(''); setNotice('');
    let uploadedPath: string | null = null;
    let databaseAttempted = false;
    try {
      const { data, error: authError } = await supabase.auth.getUser();
      if (authError || !data.user) throw new Error('Sign in again before saving your post.');
      const scheduledAt = editor.date ? londonSchedule(editor.date, editor.time) : null;
      if (approve && editor.platform === 'instagram') throw new Error('Instagram is manual-only. Save this as a draft and post it in Instagram.');
      if (approve && (!scheduledAt || Date.parse(scheduledAt) <= Date.now())) throw new Error('Choose a future date and time before approving.');
      if(approve && editor.existing?.quality_notes?.trim() && !editor.reviewed)throw new Error('Review the artwork issue and tick the review box before approving.');
      if (approve && !editor.caption.trim()) throw new Error('Add a caption before approving.');
      if (editor.title.length > 240 || editor.caption.length > 10000) throw new Error('Keep the title within 240 characters and caption within 10,000.');
      const hashtags = [...new Set(editor.hashtags.split(/\s+/).filter(Boolean).map(tag => tag.startsWith('#') ? tag : `#${tag}`))];
      const captionLength = [editor.caption, hashtags.join(' ')].join('\n\n').length;
      if (approve && captionLength > (editor.platform === 'instagram' ? 2196 : editor.platform === 'tiktok' && editor.mediaType === 'video' ? 2200 : editor.platform === 'tiktok' ? 4000 : 5000)) throw new Error('The caption and hashtags are too long for this platform. Shorten them before approving.');
      let mediaPath = editor.removeMedia ? null : editor.existing?.media_path ?? null;
      let mediaType = editor.removeMedia ? null : editor.mediaType;
      if (editor.file || editor.mediaBlob || editor.source) {
        const blob = editor.file ?? editor.mediaBlob ?? await (await fetch(editor.source!)).blob();
        const mime = editor.file?.type || editor.mimeType || blob.type;
        if (!['image/jpeg', 'image/png', 'image/webp', 'video/mp4'].includes(mime)) throw new Error('Use JPG, PNG, WebP or MP4. Rebuild WebM animations as MP4 before saving.');
        if (blob.size > 50 * 1024 * 1024) throw new Error('Use a media file smaller than 50 MB.');
        const extension = mime === 'video/mp4' ? 'mp4' : mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
        uploadedPath = `${data.user.id}/calendar/${editor.id}-${crypto.randomUUID()}.${extension}`;
        const { error: uploadError } = await supabase.storage.from('social-media').upload(uploadedPath, blob, { contentType: mime, upsert: false });
        if (uploadError) throw new Error(uploadError.message);
        mediaPath = uploadedPath; mediaType = mime.startsWith('video/') ? 'video' : 'image';
      }
      if(approve&&editor.platform==='youtube'&&(mediaType!=='video'||!editor.title.trim()||editor.title.length>100))throw new Error('YouTube needs an MP4 video and a title of at most 100 characters.');
      if (approve && editor.platform !== 'facebook' && !mediaPath) throw new Error('This platform needs media before approval.');
      const values = {
        book_slug: editor.bookSlug, book_title: editor.bookTitle, platform: editor.platform, post_type: editor.postType,
        title: editor.title.trim(), caption: editor.caption.trim(), hashtags, media_path: mediaPath, media_type: mediaType,
        scheduled_at: scheduledAt, status: approve ? 'approved' : 'draft',
        quality_notes:editor.reviewed?'':editor.existing?.quality_notes??'',
        creative_brief: editor.creativeBrief.trim(), planned_media_type: editor.plannedMediaType || null,
        content_metadata:editor.existing?{...editedMetadata(editor.existing,{post_type:editor.postType,caption:editor.caption.trim(),title:editor.title.trim(),creative_brief:editor.creativeBrief.trim(),book_slug:editor.bookSlug}),includes_cover:editor.includesCover,...(editor.file||editor.mediaBlob||editor.source||editor.removeMedia?{visual_type:undefined,hook_type:undefined}:{})}:{},
      };
      databaseAttempted = true;
      const result = editor.existing
        ? await supabase.from('social_posts').update(values).eq('id', editor.id).eq('user_id', data.user.id).eq('version', editor.existing.version).in('status', ['draft', 'approved']).select().single()
        : await supabase.from('social_posts').insert({ ...values, id: editor.id, campaign_id: editor.campaignId, user_id: data.user.id }).select().single();
      if (result.error) throw new Error(result.error.code === 'PGRST116' ? 'This post changed in another tab. Close the editor and refresh the calendar before editing again.' : calendarError(result.error));
      const post = result.data as CalendarPost;
      setPosts(current => [...current.filter(item => item.id !== post.id), post]);
      setEditor(null); onNavigate?.(approve?'scheduled':'drafts'); setNotice(approve ? `Approved and saved.${publishingEnabled?' It will publish automatically at the saved time.':' Enable automatic publishing when ready.'}` : 'Draft saved to your calendar.');
      void notifyPublisher();
    } catch (failure) {
      // A database timeout may have committed successfully. Keep its media rather than risk breaking that post.
      if (uploadedPath && !databaseAttempted) await supabase.storage.from('social-media').remove([uploadedPath]);
      setError(failure instanceof Error ? failure.message : 'Your post could not be saved.');
    } finally { savingRef.current = false; setSaving(false); }
  }
  async function setBatchApproval(approve:boolean) {
    if(savingRef.current || generatingRef.current || editor) return;
    const batch = approve ? readyPosts.filter(post => readyForApproval(post)) : undoBatch;
    if(!batch.length) return;
    writeRevisionRef.current += 1;
    savingRef.current = true; setSaving(true); setBulkAction(approve?'approve':'undo'); setError(''); setNotice('');
    try {
      const {data:auth} = await supabase.auth.getUser();
      if(!auth.user) throw new Error('Sign in again before approving posts.');
      const accountId = auth.user.id;
      const {data,error:batchError} = await supabase.rpc('social_set_ready_posts_approval', {
        p_posts:batch.map(post=>({id:post.id,version:post.version})),p_approve:approve,
      });
      if(batchError) throw new Error(batchError.code==='PGRST202'?'Bulk approval is being deployed. Refresh in a moment.':calendarError(batchError));
      if(accountRef.current !== accountId) return;
      writeRevisionRef.current += 1;
      const changed = (data ?? []) as CalendarPost[];
      const byId = new Map(changed.map(post=>[post.id,post]));
      setPosts(current=>current.map(post=>byId.get(post.id) ?? post));
      setUndoBatch(approve ? changed : []);
      const skipped = batch.length - changed.length;
      setNotice(approve
        ? `${changed.length} posts approved in one go.${skipped ? ` ${skipped} changed or were not ready and were left untouched.` : ''} You can still edit them.${publishingEnabled?' They will publish automatically at their saved times.':' Enable automatic publishing when ready.'}`
        : `${changed.length} posts returned to drafts.${skipped ? ` ${skipped} changed since approval and were left untouched.` : ''}`);
      void notifyPublisher();
      if(skipped) await load(true);
    } catch(failure) { setError(failure instanceof Error ? failure.message : 'The posts could not be updated.'); }
    finally { savingRef.current = false; setSaving(false); setBulkAction(null); }
  }

  async function discard(post: CalendarPost) {
    if (demoPosts || savingRef.current || !canDiscardPost(post.status, publicationStates[post.id])) return;
    const label = post.title || post.book_title || 'this draft';
    if (!window.confirm(`Discard "${label}" for ${post.platform}?${post.status==='publishing'?' This clears the planner issue. Check Buffer for anything it may already have accepted.':''}`)) return;
    savingRef.current = true;
    writeRevisionRef.current++;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const { data } = await supabase.auth.getSession();
      if (!data.session) throw Error('Sign in again to discard drafts.');
      const response = await fetch('/api/social-studio/discard', {
        method: 'POST',
        headers: {Authorization: `Bearer ${data.session.access_token}`, 'Content-Type': 'application/json'},
        body: JSON.stringify({id: post.id, version: post.version}),
      });
      const result = await response.json();
      if (!response.ok) throw Error(result.error || 'This draft could not be discarded.');
      writeRevisionRef.current++;
      setPosts(current => current.map(item => item.id === post.id ? result.post : item));
      if (editor?.id === post.id) setEditor(null);
      setNotice(post.status==='draft'?'Draft discarded.':'Planner issue discarded.');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'This draft could not be discarded.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  async function remove() {
    if(demoPosts)return;
    if (!editor?.existing || savingRef.current) return;
    savingRef.current = true; setSaving(true); setError('');
    try {
      const { data, error: deleteError } = await supabase.from('social_posts').delete().eq('id', editor.id).eq('version', editor.existing.version).eq('status', 'approved').select('id').single();
      if (deleteError || !data) throw new Error('This post could not be deleted. It may have changed in another tab. Refresh the calendar.');
      setPosts(current => current.filter(post => post.id !== editor.id)); setEditor(null); setNotice('Post deleted.'); setConfirmDelete(false); void notifyPublisher();
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Deletion failed.'); }
    finally { savingRef.current = false; setSaving(false); }
  }
  async function startGeneration(kind:'plan'|'media'|'music', onlyPost?:CalendarPost) {
    if(demoPosts)return;
    if (generatingRef.current || savingRef.current || editor) return;
    generatingRef.current = true; setError(''); setNotice('');
    if (kind === 'plan') setPlanning(true); else setMediaBusy(true);
    const firstDay = kind === 'music' ? start : planStart;
    let accepted = false;
    let recoverRequest: {key:string;runId:string;token:string;body:string}|null=null;
    try {
      const { data } = await supabase.auth.getSession();
      if (!data.session) throw new Error('Sign in again before starting generation.');
      const storageKey = `novelforge-background:${data.session.user.id}:${kind}:${firstDay}:${planDays}:${onlyPost?.id ?? 'all'}`;
      const runId = localStorage.getItem(storageKey) || crypto.randomUUID();
      localStorage.setItem(storageKey, runId);
      recoverRequest={key:storageKey,runId,token:data.session.access_token,body:JSON.stringify({runId,start:firstDay,platforms:planPlatforms,books:planBook === 'all' ? [] : [planBook],days:planDays,postId:onlyPost?.id})};
      const response = await fetch(`/api/social-studio/${kind}`, {
        method:'POST', headers:{Authorization:`Bearer ${data.session.access_token}`,'Content-Type':'application/json'},
        body:JSON.stringify({runId,start:firstDay,platforms:planPlatforms,books:planBook === 'all' ? [] : [planBook],days:planDays,postId:onlyPost?.id}),
        signal:AbortSignal.timeout(55000),
      });
      const result = await response.json();
      if (!response.ok) { if(response.status < 500 && response.status !== 409) {localStorage.removeItem(storageKey);recoverRequest=null;} throw new Error(result.error || 'The job could not be started.'); }
      localStorage.removeItem(storageKey);
      accepted = result.status === 'generating';
      setNotice(result.message || (accepted ? 'Generation started in the background. You can leave NovelForge or close this tab. Your progress and completed posts are saved automatically.' : 'This job has already finished. Refresh to see its saved results.'));
      await load(true);
    } catch(failure) {
      if(recoverRequest){
        const pending=recoverRequest;
        try{
          const check=await fetch('/api/social-studio/jobs?runId='+encodeURIComponent(pending.runId),{headers:{Authorization:'Bearer '+pending.token},cache:'no-store',signal:AbortSignal.timeout(10000)});
          if(!check.ok)throw Error('Recovery status unavailable');
          const result=await check.json();
          if(result.job){
            localStorage.removeItem(pending.key);
            accepted=result.job.status==='generating';
            setNotice(accepted?'Recovered your existing generation job. No duplicate request was submitted.':'Recovered saved job status.');
            await load(true);return;
          }
          const retry=await fetch('/api/social-studio/'+kind,{method:'POST',headers:{Authorization:'Bearer '+pending.token,'Content-Type':'application/json'},body:pending.body,signal:AbortSignal.timeout(55000)});
          const recovered=await retry.json();
          if(!retry.ok)throw Error(recovered.error||'Recovery request failed');
          localStorage.removeItem(pending.key);
          accepted=recovered.status==='generating';
          setNotice(recovered.message||'Generation request recovered using the original job ID.');
          await load(true);return;
        }catch{/* Keep the original request ID for the next attempt. */}
      }
      setError(recoverRequest?'Generation could not be confirmed. Your request ID is saved; retrying this selection will reuse it, not create a duplicate paid job.':failure instanceof Error?failure.message:'Generation could not start.');
    } finally {
      if (!accepted) { generatingRef.current = false; setPlanning(false); setMediaBusy(false); }
    }
  }
  async function pauseGeneration() {
    if (!job) return;
    try {
      const {data} = await supabase.auth.getSession();
      if (!data.session) throw new Error('Sign in to pause this job.');
      const response = await fetch('/api/social-studio/jobs',{method:'POST',headers:{Authorization:`Bearer ${data.session.access_token}`,'Content-Type':'application/json'},body:JSON.stringify({runId:job.id})});
      const result = await response.json();
      if(!response.ok) throw new Error(result.error);
      await load(true); setNotice('Pausing after the current item. Completed posts and media will be kept.');
    } catch(failure) { setError(failure instanceof Error ? failure.message : 'The job could not be paused.'); }
  }

  async function blockTopic(topic:string){
    try{const {data}=await supabase.auth.getSession();if(!data.session)throw Error('Sign in first.');const response=await fetch('/api/social-studio/strategy',{method:'POST',headers:{Authorization:`Bearer ${data.session.access_token}`,'Content-Type':'application/json'},body:JSON.stringify({action:'block',topic})});const result=await response.json();if(!response.ok)throw Error(result.error);setNotice('This topic is excluded from future generation.');window.dispatchEvent(new Event('social-strategy-updated'));}catch(error){setError(error instanceof Error?error.message:'The topic could not be blocked.');}
  }
  const buckets={scheduled:posts.filter(p=>postSection(p,publicationStates[p.id])==='scheduled'),drafts:posts.filter(p=>postSection(p,publicationStates[p.id])==='drafts'),issues:posts.filter(p=>postSection(p,publicationStates[p.id])==='issues'),history:posts.filter(p=>postSection(p,publicationStates[p.id])==='history')};
  const counts={scheduled:buckets.scheduled.length,drafts:buckets.drafts.length,issues:buckets.issues.length,history:buckets.history.length};
  useEffect(()=>{onCounts?.(counts);},[counts.scheduled,counts.drafts,counts.issues,counts.history,onCounts]);
  const plannerView=view==='scheduled'||view==='drafts'||view==='issues';
  const listingView=plannerView||view==='history';
  const libraryPosts=libraryScope==='published'?buckets.history:posts.filter(post=>post.status!=='cancelled'&&(post.media_path||post.status==='published'));
  const candidates=view==='history'?libraryPosts:plannerView?buckets[view]:[];
  const query=libraryQuery.trim().toLowerCase();
  const filtered=candidates.filter(post=>(platform==='all'||post.platform===platform)&&
    (view!=='history'||!query||[post.title,post.book_title,post.caption,...post.hashtags].some(text=>text?.toLowerCase().includes(query))));
  const calendarMode=plannerView&&plannerLayout==='calendar';
  const listed=calendarMode?filtered.filter(post=>post.scheduled_at&&(
    calendarDay?londonDate(post.scheduled_at)===calendarDay:
      londonDate(post.scheduled_at)>=calendarStart&&londonDate(post.scheduled_at)<addDays(calendarStart,7)
  )):filtered;
  const groups=workspaceGroups(listed);
  if(view==='history')groups.reverse();
  const headings={scheduled:['Scheduled','Your approved posts, in posting order.'],drafts:['Drafts','Review the artwork and caption before anything goes out.'],issues:['Issues','Only current posts that need your attention.'],history:['Content library','Find saved artwork, videos, captions and published posts.']};
  return <section id="social-calendar" aria-label="Post workspace" className="scroll-mt-40">
    <PublishingPanel posts={posts} onEnabledChange={setPublishingEnabled} onStatesChange={setPublicationStates} onReload={()=>void load(true)} mode={view==='settings'?'settings':view==='issues'?'issues':view==='history'?'history':'compact'} onManage={()=>onNavigate?.('settings')} demo={Boolean(demoPosts)}/>
    {view==='overview'&&<StudioOverview counts={counts} scheduled={buckets.scheduled} loading={loading} onNavigate={onNavigate}/>}
    {view==='analytics'&&<StrategyPanel books={books} mode="analytics"/>}
    {plannerView&&<div className="mt-5 flex flex-wrap gap-2" role="group" aria-label="Planner views">
      {(['scheduled','drafts','issues'] as const).map(tab=><button key={tab} type="button" aria-pressed={view===tab} onClick={()=>{setCalendarDay(null);onNavigate?.(tab);}} className={`${buttonClass} capitalize ${view===tab?'bg-fuchsia-200 text-[#240d26] hover:bg-fuchsia-100':''}`}>{tab} ({counts[tab]})</button>)}
    </div>}
    {view==='settings'&&<div className="space-y-5"><BufferConnection/><details className="rounded-2xl border border-white/10 bg-neutral-900/60 p-5"><summary className="cursor-pointer font-semibold">Content strategy</summary><StrategyPanel books={books} mode="settings"/></details><details className="rounded-2xl border border-white/10 bg-neutral-900/60 p-5"><summary className="cursor-pointer font-semibold">Backing music</summary><p className="mt-3 text-sm leading-6 text-neutral-400">New TikTok and YouTube clips use licensed backing music. Prepare existing silent drafts here.</p><button type="button" disabled={loading||saving||planning||mediaBusy||!musicNeeded} onClick={()=>void startGeneration('music')} className={`${buttonClass} mt-3`}>Prepare music ({musicNeeded})</button></details></div>}
    {view==='create'&&showCampaign&&!demoPosts&&(
      <section aria-labelledby="campaign-heading" className="my-6 space-y-4 rounded-2xl border border-rose-300/20 bg-neutral-900/60 p-5">
        <h2 id="campaign-heading" className="text-xl font-semibold">Create your daily posts</h2>
        <p className="text-sm text-neutral-300">Choose a date and platforms. Generate drafts first, then artwork. One day is the default.</p>
        <div className="flex flex-wrap gap-4">
          <label className="grid gap-1 text-sm">Start date
            <input type="date" min={start} value={planStart} onChange={event=>setPlanStart(event.target.value)} className="rounded-lg border border-white/20 bg-neutral-950 px-3 py-2" />
          </label>
          <details className="text-sm"><summary className="cursor-pointer py-2 text-neutral-300">More than one day</summary><label className="grid gap-1 text-sm">Campaign length
            <select value={planDays} onChange={event=>setPlanDays(event.target.value==='30'?30:event.target.value==='7'?7:1)} className="rounded-lg border border-white/20 bg-neutral-950 px-3 py-2">
              <option value={1}>1 day</option>
              <option value={7}>7 days</option>
              <option value={30}>30 days</option>
            </select>
          </label></details>
        </div>
        <fieldset className="flex flex-wrap gap-3 text-sm">
          <legend className="mb-2 font-medium">Platforms</legend>
          {SOCIAL_PLATFORMS.map(option=>(
            <label key={option} className="flex items-center gap-2 capitalize">
              <input type="checkbox" checked={planPlatforms.includes(option)} onChange={event=>setPlanPlatforms(event.target.checked?[...planPlatforms,option]:planPlatforms.filter(value=>value!==option))} />
              {{facebook:"Facebook",tiktok:"TikTok",youtube:"YouTube",instagram:"Instagram (manual)"}[option]}
            </label>
          ))}
        </fieldset>
        <p className="text-xs text-neutral-400">Instagram can be included in generation. Its drafts are for manual posting only.</p>
        <details>
          <summary className="cursor-pointer text-sm font-medium">Choose a featured book</summary>
          <div className="mt-3 flex flex-wrap items-start gap-3">
            <button type="button" className={buttonClass} aria-pressed={planBook==='all'} onClick={()=>setPlanBook('all')}>Rotate all books</button>
            {books.map(book=>(
              <button type="button" key={book.slug} title={book.title} aria-label={book.title} aria-pressed={planBook===book.slug} onClick={()=>setPlanBook(book.slug)} className={`rounded-lg border p-1 ${planBook===book.slug?'border-rose-200':'border-white/10'}`}>
                {book.coverUrl?<img src={book.coverUrl} alt="" className="h-20 w-14 rounded object-contain" />:book.title}
              </button>
            ))}
          </div>
        </details>
        <div className="flex flex-wrap gap-3">
          <button type="button" disabled={loading||saving||planning||mediaBusy||!planPlatforms.length||!planStart} onClick={()=>void startGeneration('plan')} className="rounded-xl bg-rose-200 px-4 py-2 text-sm font-semibold text-neutral-950 disabled:opacity-40">{planDays===1?"1. Generate daily drafts":`1. Generate ${planDays} days of drafts`}</button>
          <button type="button" disabled={loading||saving||planning||mediaBusy||!planStart} onClick={()=>void startGeneration('media')} className={buttonClass}>2. Create missing artwork</button>
        </div>
        {job&&(
          <div aria-live="polite" className="flex flex-wrap items-center gap-3 text-sm text-neutral-300">
            <span>{job.job_type==='plan'?'Draft planning':'Media generation'} · {job.status} · {job.completed_tasks}/{job.total_tasks}</span>
            {job.error_message&&<span>{job.error_message}</span>}
            {job.status==='generating'&&!job.cancel_requested&&<button type="button" onClick={()=>void pauseGeneration()} className={buttonClass}>Pause generation</button>}
          </div>
        )}
        <button type="button" onClick={()=>onNavigate?.("drafts")} className="text-sm font-semibold text-rose-200 underline">3. Review drafts ({counts.drafts})</button>
      </section>
    )}
    {listingView&&<>
      <div className="mb-6 mt-5 flex flex-wrap items-end justify-between gap-4"><div><h2 className="text-2xl font-semibold tracking-tight">{headings[view][0]}</h2><p className="mt-2 text-sm text-neutral-400">{headings[view][1]}</p></div><div className="flex flex-wrap items-center gap-2">{view==='drafts'&&<button type="button" disabled={saving||Boolean(editor)} onClick={()=>{setEditor(fresh());setConfirmDelete(false);}} className={buttonClass}>Upload a post</button>}<label className="text-sm"><span className="sr-only">Filter by platform</span><select aria-label="Filter by platform" value={platform} onChange={event=>setPlatform(event.target.value)} className="rounded-xl border border-white/10 bg-neutral-900 px-3 py-2.5 text-sm"><option value="all">All platforms</option>{SOCIAL_PLATFORMS.map(p=><option key={p} value={p}>{p}</option>)}</select></label><button type="button" onClick={()=>void load()} disabled={loading||saving} className={buttonClass}>Refresh</button></div></div>
      {view==='history'&&<div className="mb-5 flex flex-wrap items-center gap-3">
        <label className="min-w-48 flex-1 text-sm">Search library<input type="search" className={inputClass} value={libraryQuery} onChange={event=>setLibraryQuery(event.target.value)} placeholder="Book, caption or hashtag"/></label>
        <label className="text-sm">Show<select className={inputClass} value={libraryScope} onChange={event=>setLibraryScope(event.target.value==='published'?'published':'media')}><option value="media">Saved media and published posts</option><option value="published">Published only</option></select></label>
      </div>}
      {plannerView&&<div className="mb-5 space-y-3">
        <div className="flex gap-2" role="group" aria-label="Planner layout">
          {(['list','calendar'] as const).map(layout=><button key={layout} type="button" aria-pressed={plannerLayout===layout} onClick={()=>setPlannerLayout(layout)} className={`${buttonClass} capitalize ${plannerLayout===layout?'border-fuchsia-200 text-fuchsia-200':''}`}>{layout}</button>)}
        </div>
        {calendarMode&&<div className="space-y-3 rounded-2xl border border-white/10 bg-[#211425] p-3 sm:p-4">
          <div className="flex flex-wrap items-center gap-2">
            <button className={buttonClass} type="button" onClick={()=>{setCalendarStart(addDays(calendarStart,-7));setCalendarDay(null);}}>Previous week</button>
            <button className={buttonClass} type="button" onClick={()=>{setCalendarStart(addDays(calendarStart,7));setCalendarDay(null);}}>Next week</button>
            {calendarDay&&<button className={buttonClass} type="button" onClick={()=>setCalendarDay(null)}>Show whole week</button>}
          </div>
          <div className="grid grid-cols-4 gap-2 sm:grid-cols-7">
            {Array.from({length:7},(_,offset)=>addDays(calendarStart,offset)).map(day=>{
              const count=filtered.filter(post=>post.scheduled_at&&londonDate(post.scheduled_at)===day).length;
              return <button key={day} type="button" aria-pressed={calendarDay===day} onClick={()=>setCalendarDay(day===calendarDay?null:day)}
                className={`rounded-lg border p-2 text-sm ${calendarDay===day?'border-fuchsia-200 bg-fuchsia-200 text-[#240d26]':'border-white/15 hover:border-fuchsia-200'}`}>
                <time dateTime={day} className="block font-medium">{new Intl.DateTimeFormat('en-GB',{weekday:'short',day:'numeric',month:'short',timeZone:'UTC'}).format(new Date(day))}</time>
                <span className="text-xs">{count} {count===1?'post':'posts'}</span>
              </button>;
            })}
          </div>
        </div>}
      </div>}
      {view==='drafts'&&readyPosts.length>0&&<div className="mb-5 flex flex-wrap items-center gap-3 rounded-xl border border-white/10 p-3"><button type="button" disabled={saving||planning||mediaBusy||Boolean(editor)} onClick={()=>void setBatchApproval(true)} className="rounded-xl bg-rose-200 px-4 py-2.5 text-sm font-semibold text-neutral-950">Approve ready drafts ({readyPosts.length})</button>{undoBatch.length>0&&<button type="button" onClick={()=>void setBatchApproval(false)} className={buttonClass}>Undo approval</button>}<span className="text-xs text-neutral-400">Review each preview before approving a batch.</span></div>}
      {loading?<p role="status" className="py-16 text-center text-neutral-400">Loading your posts…</p>:groups.length?<div className="grid items-start gap-6 md:grid-cols-2 xl:grid-cols-3">{groups.map(group=><StudioPostCard key={group[0].campaign_id||group[0].id} posts={group} states={publicationStates} onEdit={edit} onDiscard={post=>void discard(post)} disabled={saving||planning||mediaBusy||Boolean(editor)}/>)}</div>:<div className="flex min-h-[380px] flex-col items-center justify-center rounded-3xl border border-dashed border-white/15 bg-gradient-to-b from-neutral-900/60 to-neutral-950 px-6 py-16 text-center"><span aria-hidden="true" className="mb-6 flex h-16 w-16 items-center justify-center rounded-2xl border border-white/10 text-3xl text-rose-200">{view==='issues'?'✓':view==='history'?'↗':'▧'}</span><h3 className="text-2xl font-semibold">{view==='scheduled'?'A clean slate. Nothing scheduled.':view==='drafts'?'Your drafts start here.':view==='issues'?'No post issues.':'No matching library posts.'}</h3><p className="mt-3 max-w-md text-sm leading-6 text-neutral-400">{view==='issues'?'There are no current posts needing attention. Discarded posts stay out of your workspace.':view==='history'?'Try a different search or platform filter.':'Create a post, check the artwork and caption, then choose when it goes out.'}</p>{(view==='scheduled'||view==='drafts')&&<button type="button" onClick={()=>onNavigate?.('create')} className="mt-7 rounded-xl bg-rose-200 px-5 py-3 text-sm font-semibold text-neutral-950 hover:bg-rose-100">Create a post</button>}</div>}
    </>}

    <div aria-live="polite">{!editor&&error&&<p role="alert" className="my-4 rounded-xl border border-red-400/20 bg-red-500/10 p-4 text-sm text-red-200">{error}</p>}{notice&&<p role="status" className="my-4 rounded-xl bg-emerald-400/10 p-4 text-sm text-emerald-200">{notice}</p>}</div>
    {editor && <StudioDialog busy={saving} onClose={()=>setEditor(null)}><form onSubmit={event => { event.preventDefault(); void save(false); }} className="space-y-4 bg-neutral-950 p-4 sm:p-5">
      <h3 className="text-xl font-bold">{editor.existing ? 'Review your post' : 'New post'}</h3>
      {error&&<p role="alert" className="rounded-xl bg-red-400/10 p-3 text-sm text-red-200">{error}</p>}
      {editor.existing?.quality_notes&&<div className="rounded-xl bg-amber-300/10 p-4 text-sm text-amber-100"><p>{editor.existing.quality_notes}</p><label className="mt-3 flex gap-2"><input type="checkbox" checked={editor.reviewed} onChange={event=>field('reviewed',event.target.checked)}/>I have checked the artwork and resolved this issue.</label></div>}
      <fieldset disabled={saving} className="grid gap-4 sm:grid-cols-2">
        <label className="text-sm">Book<select value={editor.bookSlug} onChange={event => { const book = books.find(item => item.slug === event.target.value); setEditor(current => current ? { ...current, bookSlug: book?.slug ?? '', bookTitle: book?.title ?? '' } : null); }} className={inputClass}><option value="">General reader post</option>{editor.bookSlug && !books.some(book => book.slug === editor.bookSlug) && <option value={editor.bookSlug}>{editor.bookTitle}</option>}{books.map(book => <option key={book.slug} value={book.slug}>{book.title}</option>)}</select></label>
        <label className="text-sm">Platform<select value={editor.platform} onChange={event => field('platform', event.target.value as SocialPlatform)} className={inputClass}>{SOCIAL_PLATFORMS.map(value => <option key={value} value={value}>{value}</option>)}</select></label>
        <label className="text-sm">Post type<select value={editor.postType} onChange={event => field('postType', event.target.value)} className={inputClass}>{POST_TYPES.map(type => <option key={type} value={type}>{POST_LABELS[type]}</option>)}</select></label>
        <label className="text-sm">Date (leave blank for an undated draft)<input type="date" value={editor.date} onChange={event => field('date', event.target.value)} className={inputClass} /></label>
        <label className="text-sm">Time (UK)<input type="time" value={editor.time} onChange={event => field('time', event.target.value)} className={inputClass} /></label>
        <label className="text-sm">Title / TikTok photo title<input maxLength={240} value={editor.title} onChange={event => field('title', event.target.value)} className={inputClass} /></label>
        <label className="text-sm sm:col-span-2">Caption<textarea rows={6} maxLength={10000} value={editor.caption} onChange={event => field('caption', event.target.value)} className={inputClass} /></label>
        <label className="text-sm sm:col-span-2">Hashtags<input value={editor.hashtags} onChange={event => field('hashtags', event.target.value)} className={inputClass} /></label>
        <label className="text-sm">AI media format<select value={editor.plannedMediaType} onChange={event => field('plannedMediaType', event.target.value as Editor['plannedMediaType'])} className={inputClass}><option value="">Text only</option><option value="image">Image</option><option value="video">Animated video</option></select></label>
        <label className="text-sm sm:col-span-2">Artwork direction<textarea rows={4} maxLength={5000} value={editor.creativeBrief} onChange={event => field('creativeBrief', event.target.value)} className={inputClass} /></label>
        <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={editor.includesCover} onChange={event=>field('includesCover',event.target.checked)}/>This artwork includes a book cover</label>
        <label className="text-sm sm:col-span-2">Image or MP4 video<input type="file" accept="image/jpeg,image/png,image/webp,video/mp4" onChange={event => { const file = event.target.files?.[0]; if (file) setEditor(current => current ? { ...current, file, mediaBlob: undefined, source: undefined, removeMedia: false, mediaType: file.type.startsWith('video/') ? 'video' : 'image' } : null); }} className={inputClass} /></label>
        <div className="text-sm text-neutral-400 sm:col-span-2">{editor.file ? editor.file.name : editor.source ? 'Generated media will be saved with this draft.' : editor.existing?.media_path && !editor.removeMedia ? 'Existing media is attached.' : 'No media attached.'}{(editor.source || editor.file || editor.existing?.media_path) && !editor.removeMedia && <button type="button" className="ml-3 underline" onClick={() => setEditor(current => current ? { ...current, file: undefined, mediaBlob: undefined, source: undefined, mediaType: null, removeMedia: true } : null)}>Remove attachment</button>}</div>
      </fieldset>
      <div className="flex flex-wrap gap-3"><button type="submit" disabled={saving} className={buttonClass}>{saving ? 'Saving...' : 'Save draft'}</button><button type="button" disabled={saving} onClick={() => void save(true)} className="rounded-xl bg-pink-500 px-4 py-2 font-semibold disabled:opacity-40">Approve & schedule</button><button type="button" disabled={saving} onClick={() => { setEditor(null); setConfirmDelete(false); }} className={buttonClass}>Cancel</button>{editor.existing?.status === 'draft' && <button type="button" disabled={saving} onClick={() => void discard(editor.existing!)} className={`${buttonClass} text-red-300`}>Discard draft</button>}{editor.existing?.status === 'approved' && <button type="button" disabled={saving} onClick={() => setConfirmDelete(true)} className={`${buttonClass} text-red-300`}>Delete post</button>}</div>
      {confirmDelete && <div className="rounded-xl border border-red-400/30 p-3"><p className="text-sm">Delete this saved post?</p><div className="mt-2 flex gap-3"><button type="button" disabled={saving} onClick={() => void remove()} className={`${buttonClass} text-red-300`}>Delete post</button><button type="button" disabled={saving} onClick={() => setConfirmDelete(false)} className={buttonClass}>Keep post</button></div></div>}
      <p className="text-xs text-neutral-500">Approval makes this post eligible for automatic publishing at its saved time when automatic publishing is on.</p>
    </form></StudioDialog>}
  </section>;
}
