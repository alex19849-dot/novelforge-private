'use client';

import type { StudioView } from '../../lib/social-workspace';

const sections: { view: StudioView; label: string; views?: StudioView[] }[] = [
  { view: 'overview', label: 'Overview' },
  { view: 'create', label: 'Create' },
  { view: 'scheduled', label: 'Planner', views: ['scheduled', 'drafts', 'issues'] },
  { view: 'history', label: 'Library' },
  { view: 'analytics', label: 'Analytics' },
  { view: 'settings', label: 'Settings' },
];

export default function StudioNav({view,onChange}:{view:StudioView;onChange:(view:StudioView)=>void}) {
  return (
    <nav aria-label="Social Studio navigation" className="sticky top-0 z-20 border-b border-fuchsia-200/10 bg-[#170c19]/95 backdrop-blur">
      <div className="mx-auto grid max-w-7xl grid-cols-3 gap-1 px-3 py-2 sm:flex sm:gap-2 sm:px-6">
        {sections.map(section=>{
          const active=section.view===view||section.views?.includes(view);
          return <button type="button" key={section.view} aria-current={active?'page':undefined} onClick={()=>onChange(section.view)}
            className={`rounded-lg px-3 py-2.5 text-sm font-semibold transition sm:px-5 ${active?'bg-fuchsia-200 text-[#240d26]':'text-fuchsia-50/75 hover:bg-white/10 hover:text-white'}`}>
            {section.label}
          </button>;
        })}
      </div>
    </nav>
  );
}
