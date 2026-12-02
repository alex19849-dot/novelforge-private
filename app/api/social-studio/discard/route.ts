import { jobAdmin, jobJson, jobUser } from '../../../../lib/social-job-server';

export async function POST(request: Request) {
  const user = await jobUser(request);
  if (!user) return jobJson({ error: 'Sign in to Social Studio first.' }, 401);

  const body = await request.json().catch(() => null);
  if (typeof body?.id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(body.id) ||
      !Number.isSafeInteger(body.version) || body.version < 0) {
    return jobJson({ error: 'Choose a saved draft.' }, 400);
  }

  const { data, error } = await jobAdmin().from('social_posts')
    .update({ status: 'cancelled' })
    .eq('id', body.id)
    .eq('user_id', user.id)
    .eq('version', body.version)
    .eq('status', 'draft')
    .select()
    .maybeSingle();

  if (error) return jobJson({ error: 'The draft could not be discarded.' }, 503);
  if (!data) return jobJson({ error: 'This draft has changed. Refresh the planner and try again.' }, 409);
  return jobJson({ post: data });
}
