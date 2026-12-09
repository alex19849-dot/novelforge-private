import type { CalendarPost } from '../../lib/social-calendar';
import type { StudioCounts, StudioView } from '../../lib/social-workspace';

const queues = [
  { key:'drafts', label:'Drafts to review' },
  { key:'scheduled', label:'In the planner' },
  { key:'issues', label:'Need attention' },
] as const;

function scheduledLabel(timestamp: string) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone:'Europe/London', weekday:'short', day:'numeric', month:'short', hour:'2-digit', minute:'2-digit',
  }).format(new Date(timestamp));
}

export default function StudioOverview({counts,scheduled,loading,onNavigate}:{
  counts:StudioCounts;
  scheduled:CalendarPost[];
  loading:boolean;
  onNavigate?:(view:StudioView)=>void;
}) {
  const upcoming=scheduled.filter(post=>post.scheduled_at&&Date.parse(post.scheduled_at)>Date.now()).slice(0,4);
  const nextAction=counts.issues?'issues':counts.drafts?'drafts':'create';
  const actionLabel=counts.issues?'Check publishing issues':counts.drafts?'Review drafts':'Create daily posts';

  return <div className="space-y-6">
    <section className="rounded-[2rem] border border-fuchsia-200/20 bg-gradient-to-br from-[#3d123b] via-[#28122e] to-[#15101e] px-5 py-5 sm:px-8 sm:py-7">
      <h2 className="font-serif text-3xl font-medium tracking-tight text-fuchsia-50 sm:text-4xl">Social Studio overview</h2>
      <p className="mt-3 max-w-xl text-sm leading-6 text-fuchsia-50/75 sm:text-base">Review the next posts for Marlow Quinn and see what needs your attention.</p>
      <button type="button" onClick={()=>onNavigate?.(nextAction)} disabled={loading} className="mt-6 rounded-xl bg-fuchsia-200 px-5 py-3 text-sm font-bold text-[#240d26] hover:bg-fuchsia-100 disabled:opacity-50">{actionLabel}</button>
    </section>
    <div className="grid grid-cols-3 gap-2 sm:gap-4">
      {queues.map(({key,label})=><button key={key} type="button" onClick={()=>onNavigate?.(key)}
        className="rounded-2xl border border-fuchsia-200/10 bg-[#201323] p-3 text-left hover:border-fuchsia-200/50 sm:p-5">
        <span className="block font-serif text-3xl text-fuchsia-100 sm:text-4xl">{loading?'…':counts[key]}</span>
        <span className="mt-1 block text-xs text-fuchsia-50/75 sm:text-sm">{label}</span>
      </button>)}
    </div>
    <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
      <section className="rounded-2xl border border-fuchsia-200/10 bg-[#201323] p-5">
        <h3 className="font-serif text-2xl text-fuchsia-50">Coming up</h3>
        {loading?<p className="mt-3 text-sm text-neutral-300" role="status">Loading your planner…</p>:upcoming.length?
          <ul className="mt-3 divide-y divide-white/10">{upcoming.map(post=><li key={post.id} className="flex items-start justify-between gap-3 py-3 text-sm">
            <span className="min-w-0"><span className="block truncate font-medium">{post.title||post.book_title||post.caption}</span><span className="capitalize text-neutral-400">{post.platform}</span></span>
            <time className="shrink-0 text-right text-fuchsia-100/80" dateTime={post.scheduled_at!}>{scheduledLabel(post.scheduled_at!)}</time>
          </li>)}</ul>:
          <p className="mt-3 text-sm text-neutral-300">There are no upcoming posts in the planner.</p>}
      </section>
      <button type="button" onClick={()=>onNavigate?.('analytics')} className="rounded-2xl border border-fuchsia-200/10 bg-[#201323] p-5 text-left hover:border-fuchsia-200/50">
        <span className="block font-serif text-2xl text-fuchsia-50">Recent performance</span>
        <span className="mt-3 block text-sm text-neutral-300">{loading?'Loading publication history…':`${counts.history} published posts in your library.`}</span>
        <span className="mt-4 block text-sm font-semibold text-fuchsia-200">Open analytics →</span>
      </button>
    </div>
  </div>;
}
