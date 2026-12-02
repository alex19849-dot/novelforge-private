import { jobAdmin, jobJson, jobUser } from '../../../../lib/social-job-server';

import { canDiscardPost } from '../../../../lib/social-workspace';

export async function POST(request: Request) {
  const user = await jobUser(request);
  if (!user) return jobJson({ error: 'Sign in to Social Studio first.' }, 401);

  const body = await request.json().catch(() => null);
  if (typeof body?.id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(body.id) ||
      !Number.isSafeInteger(body.version) || body.version < 0) {
    return jobJson({ error: 'Choose a saved post.' }, 400);
  }

  const db = jobAdmin();
  const [post, publication] = await Promise.all([
    db.from('social_posts').select('status').eq('id', body.id).eq('user_id', user.id).eq('version', body.version).maybeSingle(),
    db.from('social_publications').select('state').eq('post_id', body.id).eq('user_id', user.id).maybeSingle(),
  ]);
  if (post.error || publication.error) return jobJson({ error: 'The post status could not be checked.' }, 503);
  if (!post.data || !canDiscardPost(post.data.status, publication.data?.state)) {
    return jobJson({ error: 'This post cannot be discarded in its current state.' }, 409);
  }

  const { data, error } = await db.from('social_posts')
    .update({ status: 'cancelled' })
    .eq('id', body.id)
    .eq('user_id', user.id)
    .eq('version', body.version)
    .eq('status', post.data.status)
    .select()
    .maybeSingle();

  if (error) return jobJson({ error: 'The post could not be discarded.' }, 503);
  if (!data) return jobJson({ error: 'This post has changed. Refresh the planner and try again.' }, 409);
  return jobJson({ post: data });
}
