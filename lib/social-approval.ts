import type { CalendarPost } from './social-calendar';

export function readyForApproval(post:Pick<CalendarPost,'status'|'scheduled_at'|'caption'|'platform'|'planned_media_type'|'media_path'|'media_type'|'title'|'hashtags'>,now=Date.now()) {
  if(post.platform==='instagram')return false;
  if((post as Partial<CalendarPost>).content_metadata?.native_audio_required)return false;
  if(post.status!=='draft'||!post.scheduled_at||Date.parse(post.scheduled_at)<=now||!Number.isFinite(Date.parse(post.scheduled_at))||!post.caption.trim()) return false;
  if((post.platform!=='facebook'||post.planned_media_type)&&(!post.media_path||!post.media_type)) return false;
  if(post.platform==='youtube'&&(post.media_type!=='video'||!post.title.trim()||post.title.length>100))return false;
  const length=[post.caption,post.hashtags.join(' ')].join('\n\n').length;
  const limit=post.platform==='tiktok'?(post.media_type==='video'?2200:4000):5000;
  return length<=limit;
}

