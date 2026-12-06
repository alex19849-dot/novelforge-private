import { approvedStyleFor } from '../../../../lib/author-style-server';
import { createClient } from '@supabase/supabase-js';
import { NextResponse } from 'next/server';
import { startBackground, backgroundStatus } from '../../../../lib/background-queue';
import { jobAdmin } from '../../../../lib/social-job-db';
import { chapterSourceFingerprint, type ChapterJobInput } from '../../../../lib/chapter-job';
import type { StoryWorkspace } from '../../../story-chat/types';
import { validAuthorProtection, protectAuthorChanges } from '../../../../lib/author-prose-protection';
import { memorySourceHash } from '../../../../lib/narrative-memory';

export const runtime = 'nodejs';
export const maxDuration = 60;
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
async function userFor(request: Request) {
  const token = request.headers.get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token) return null;
  const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await client.auth.getUser(token);
  return error ? null : data.user;
}
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);

export async function POST(request: Request) {
  const user = await userFor(request);
  if (!user) return json({ error: 'Sign in to NovelForge first.' }, 401);
  let ownedJob: string | undefined;
  try {
    const body = await request.json();
    const input = body.input as ChapterJobInput;
    if (!uuid(body.id) || !input || !uuid(input.story?.id) || !['generate', 'write', 'complete', 'memory'].includes(input.operation) || !Array.isArray(input.story.messages) || !Array.isArray(input.story.chapters) || !input.story.storyBible || !input.story.storyState || typeof body.sourceFingerprint !== 'string') return json({ error: 'The chapter background request is incomplete.' }, 400);
    if (!['generate', 'memory'].includes(input.operation) && (!input.pending || input.pending.storyId !== input.story.id || typeof input.pending.chapterBrief !== 'string' || typeof input.pending.draft !== 'string')) return json({ error: 'A valid saved chapter draft is required.' }, 400);
    if (input.operation === 'memory' && (!input.memoryBuildApproved || !input.story.chapters.length)) return json({ error: 'Review the memory build cost estimate and confirm before starting.' }, 400);
    if (input.action && !['start', 'continue', 'rewrite'].includes(input.action)) return json({ error: 'Invalid chapter action.' }, 400);
    const db = jobAdmin();
    const { data: duplicate, error: duplicateError } = await db.from('story_generation_jobs').select('id,status').eq('id', body.id).eq('user_id', user.id).maybeSingle();
    if (duplicateError) throw new Error('Background jobs could not be checked.');
    if (duplicate) return json({ job: duplicate }, 202);
    const { data: active, error: activeError } = await db.from('story_generation_jobs').select('id,status').eq('story_id', input.story.id).eq('user_id', user.id).eq('status', 'generating').maybeSingle();
    if (activeError) throw new Error('Chapter progress could not be checked.');
    if (active) return json({ job: active, existing: true }, 202);
    const { data: saved, error } = await db.from('stories').select('*').eq('id', input.story.id).eq('user_id', user.id).single();
    if (error || !saved) return json({ error: 'This story could not be found in your account. Save it before generating.' }, 404);
    const remote = { storyBible: saved.form, chapters: saved.chapters ?? [], storyState: saved.story_state ?? {} } as StoryWorkspace;
    if (chapterSourceFingerprint(remote) !== body.sourceFingerprint) return json({ error: 'This story changed on another device. Reopen it before generating so newer edits are preserved.' }, 409);
    if (input.guidedNext && Date.parse(input.guidedSourceUpdatedAt ?? '') !== Date.parse(saved.updated_at)) {
      return json({ error: 'The saved story was updated. Reopen it before starting the next chapter.' }, 409);
    }
    if (input.guidedNext && (input.operation !== 'generate' || !input.autoComplete || input.pending ||
      Boolean(saved.custom_rewrite?.trim()) || remote.storyState.chapterGuidanceDraft)) {
      return json({ error: 'This story has an unfinished draft or open guidance. Reopen it before starting a different chapter.' }, 409);
    }
    if (input.pending?.draft.trim() && input.operation !== 'generate' && input.operation !== 'memory' && !validAuthorProtection(input.pending.draft,input.pending.authorProtection)) {
      // Older installed clients did not mark manual edits. Compare their
      // current draft with the saved writer output, not a previous user input.
      const { data: history, error: historyError } = await db.from('story_generation_jobs')
        .select('baseline:checkpoint->pending->>draft,chapter:checkpoint->pending->generatedChapter')
        .eq('story_id',input.story.id).eq('user_id',user.id).in('input->>operation',['generate','write'])
        .order('created_at',{ascending:false}).limit(8);
      if (historyError) throw new Error('Your edited draft is kept. Its original writer output could not be checked before automatic editing.');
      const metadata = input.pending.generatedChapter;
      const source = history?.find(row => typeof row.baseline === 'string' && row.chapter && typeof row.chapter === 'object' && !Array.isArray(row.chapter) &&
        row.chapter.title === metadata.title && row.chapter.povCharacter === metadata.povCharacter &&
        row.chapter.replaceChapterNumber === metadata.replaceChapterNumber && (row.chapter.kind ?? 'chapter') === (metadata.kind ?? 'chapter'));
      // If no trustworthy baseline remains, prefer protecting current author
      // text over guessing which older generated version should take priority.
      input.pending.authorProtection = protectAuthorChanges(typeof source?.baseline === 'string' ? source.baseline : '',input.pending.draft);
    }
    input.authorStyleContext = await approvedStyleFor(user.id);
    const lastEditorialStage=input.pending?.diagnostics?.at(-1)?.stage;
    if (input.operation === 'complete' && input.pending?.editorialReviewRecovery && !input.pending.editorialReviewRecovery.repair && (lastEditorialStage?.startsWith('automatic_prose_repair_') || lastEditorialStage==='automatic_prose_recheck')) {
      // Older failed jobs saved the paid replacements in the checkpoint, but
      // did not expose them to the client. Recover metadata, never old prose.
      const recovery=input.pending.editorialReviewRecovery;
      const { data: previous,error: recoveryError } = await db.from('story_generation_jobs')
        .select('work:checkpoint->editorialWork,draft:checkpoint->pending->>draft,error_message')
        .eq('story_id',input.story.id).eq('user_id',user.id)
        .eq('checkpoint->editorialWork->>sourceHash',memorySourceHash(input.pending.draft))
        .eq('checkpoint->editorialWork->>contextHash',recovery.contextHash)
        .order('created_at',{ascending:false}).limit(1);
      if (recoveryError) throw new Error('Your draft is kept. The saved paid correction could not be loaded; it has not been submitted again.');
      const saved=previous?.[0];
      const work=saved?.work && typeof saved.work==='object' && !Array.isArray(saved.work) ? saved.work : null;
      if (saved?.draft===input.pending.draft && work?.sourceHash===recovery.sourceHash && work.contextHash===recovery.contextHash && Array.isArray(work.targets) && work.replacements && typeof work.replacements==='object' && !Array.isArray(work.replacements) && Object.values(work.replacements).every(r=>typeof r==='string') && typeof work.reservedUsd==='number' && Number.isFinite(work.reservedUsd) && work.reservedUsd>=0) {
        input.pending.editorialReviewRecovery={ ...recovery,repair:{ targets:work.targets as unknown as import('../../../../lib/prose-editorial').EditorialTarget[],replacements:work.replacements as Record<string,string>,reservedUsd:work.reservedUsd } };
        // An old completed recheck with invalid source evidence cannot certify
        // corrections. Keep today's draft; never purchase that recheck again.
        if (lastEditorialStage==='automatic_prose_recheck' && typeof work.candidate==='string' && saved.error_message==='The editorial finding has no matching manuscript evidence.') {
          input.pending.editorialReviewRecovery.rejectedVerification={ candidateHash:memorySourceHash(work.candidate),reason:saved.error_message,reservedUsd:work.reservedUsd };
        }
      }
    }
    const { error: insertError } = await db.from('story_generation_jobs').insert({ id: body.id, story_id: input.story.id, user_id: user.id, input, source_updated_at: saved.updated_at, status: 'generating' });
    if (insertError) return json({ error: insertError.code === '23505' ? 'This story already has a chapter job starting. Reopen it to see progress.' : 'The chapter job could not be saved.' }, 409);
    ownedJob = body.id;
    const run = await startBackground('chapter', [body.id], user.id);
    const { error: linkError } = await db.from('story_generation_jobs').update({ workflow_run_id: run.runId }).eq('id', body.id).eq('user_id', user.id);
    if (linkError) console.error('Chapter workflow ID could not be linked', body.id);
    return json({ job: { id: body.id, status: 'generating' } }, 202);
  } catch (error) {
    if (ownedJob) await jobAdmin().from('story_generation_jobs').update({ status: 'failed', error_message: 'The chapter worker could not be started. No automatic retry was started.' }).eq('id', ownedJob).eq('user_id', user.id).is('workflow_run_id', null);
    return json({ error: error instanceof Error ? error.message : 'Background generation could not be started.' }, 503);
  }
}

export async function GET(request: Request) {
  const user = await userFor(request);
  if (!user) return json({ error: 'Sign in to NovelForge first.' }, 401);
  const url = new URL(request.url);
  const storyId = url.searchParams.get('storyId');
  if (!uuid(storyId)) return json({ error: 'Choose a valid story.' }, 400);
  try {
    const db = jobAdmin();
    let query = db.from('story_generation_jobs').select('id,status,stage,error_message,workflow_run_id,created_at,updated_at').eq('story_id', storyId).eq('user_id', user.id);
    const id = url.searchParams.get('id');
    if (id) {
      if (!uuid(id)) return json({ error: 'Invalid chapter job.' }, 400);
      query = query.eq('id', id);
    }
    const { data: jobMetadata, error } = await query.order('created_at', { ascending: false }).limit(1).maybeSingle();
    const job: (NonNullable<typeof jobMetadata> & { result?: unknown }) | null = jobMetadata;
    if (error) throw new Error('Chapter progress could not be loaded.');
    if (job?.status === 'generating' && job.workflow_run_id) {
      const status = await backgroundStatus(job.workflow_run_id);
      if (['failed', 'cancelled'].includes(status)) {
        job.status = 'failed';
        job.error_message = 'The background worker stopped. Saved progress is kept. No model call was automatically repeated.';
        // Recovery data is large. Read it only when a worker actually stops.
        const { data: recovery, error: recoveryError } = await db.from('story_generation_jobs').select('result,checkpoint').eq('id', job.id).eq('story_id', storyId).eq('user_id', user.id).maybeSingle();
        if (recoveryError) throw new Error('Saved chapter recovery could not be loaded. It has not been cleared.');
        job.result = recovery?.result ?? (recovery?.checkpoint?.story ? { story: recovery.checkpoint.story, pending: recovery.checkpoint.pending ?? null } : null);
        await db.from('story_generation_jobs').update({ status: job.status, error_message: job.error_message, result: job.result }).eq('id', job.id).eq('user_id', user.id).eq('status', 'generating');
      }
    }
    if (job?.status === 'generating' && !job.workflow_run_id && Date.now() - Date.parse(job.created_at) > 120000) {
      job.status = 'failed'; job.error_message = 'The background chapter could not be started. Your original draft is kept.';
      await db.from('story_generation_jobs').update({ status: job.status, error_message: job.error_message }).eq('id', job.id).eq('user_id', user.id).eq('status', 'generating').is('workflow_run_id', null);
    }
    const version = job ? [job.id, job.status, job.stage, job.updated_at].join(':') : '';
    const unchanged = Boolean(version && url.searchParams.get('knownVersion') === version);
    // Status polling never needs the full book snapshot. Terminal results are
    // delivered once per version, including conflicts and failed-draft recovery.
    if (job && job.status !== 'generating' && !unchanged && !('result' in job)) {
      const { data: payload, error: payloadError } = await db.from('story_generation_jobs').select('result').eq('id', job.id).eq('story_id', storyId).eq('user_id', user.id).maybeSingle();
      if (payloadError) throw new Error('The chapter result could not be loaded. Saved progress is kept.');
      job.result = payload?.result ?? null;
    }
    const { workflow_run_id: _run, ...summary } = job ?? {};
    return json({ job: job ? summary : null, version, unchanged });
  } catch (error) { return json({ error: error instanceof Error ? error.message : 'Chapter progress could not be loaded.' }, 503); }
}


