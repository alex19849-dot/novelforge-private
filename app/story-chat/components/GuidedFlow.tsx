"use client";

import { useState } from "react";
import type { StoryState } from "../types";

type Flow = NonNullable<StoryState["guidedFlow"]>;
type Props = {
  flow: Flow;
  busy: boolean;
  hasChapters: boolean;
  blocked: boolean;
  hasApprovedGuidance: boolean;
  directionsFailed: boolean;
  onRetryDirections: () => void;
  onSelectIdea: (id: string) => void;
  onMoreIdeas: () => void;
  onRejectIdea: (id: string) => void;
  onWriteFirst: () => void;
  onNext: (direction: string, guidance?: string) => void;
  seriesTitle?: string;
  onMakeSeries: () => void;
};

export default function GuidedFlow({ flow, busy, hasChapters, blocked, hasApprovedGuidance, directionsFailed, onRetryDirections, onSelectIdea, onMoreIdeas, onRejectIdea, onWriteFirst, onNext, seriesTitle, onMakeSeries }: Props) {
  const [chosen, setChosen] = useState<string | null>(null);
  const [guiding, setGuiding] = useState(false);
  const [guidance, setGuidance] = useState("");
  const [custom, setCustom] = useState("");
  const button = "rounded-xl border border-pink-500/40 bg-pink-500/10 px-4 py-2 text-sm font-semibold text-pink-100 hover:bg-pink-500/20 disabled:opacity-40";
  return <div className="space-y-5 rounded-2xl border border-pink-500/25 bg-neutral-900/70 p-4 text-white">
    {flow.stage === "ideas" ? <>
      <div><h2 className="text-lg font-semibold">Choose a story to explore</h2><p className="text-sm text-neutral-400">Bin any idea that misses the mark, or ask for three new ones.</p></div>
      <div className="grid gap-4 sm:grid-cols-3">{flow.ideas.map(idea => <article key={idea.id} className="overflow-hidden rounded-xl border border-white/10 bg-neutral-950">
        {idea.imageUrl ? <img src={idea.imageUrl} alt={`Mood for ${idea.title}`} className="h-44 w-full object-cover" /> : <div className="flex h-44 items-end bg-gradient-to-br from-fuchsia-950 via-slate-900 to-amber-950 p-4 text-sm text-neutral-200">Visual unavailable. You can still choose this story.</div>}
        <div className="space-y-3 p-3"><h3 className="font-semibold">{idea.title}</h3><details className="text-sm leading-6 text-neutral-300">
          <summary className="cursor-pointer font-medium text-pink-300">Read full idea</summary>
          <p className="mt-2 whitespace-pre-wrap break-words">{idea.synopsis}</p>
          {idea.distinction && <p className="mt-2 whitespace-pre-wrap break-words">{idea.distinction}</p>}
        </details>
          <div className="flex flex-wrap gap-2"><button className={button} disabled={busy} onClick={() => onSelectIdea(idea.id)}>Choose this</button><button className="rounded-xl px-2 py-2 text-sm text-neutral-400 hover:text-white" disabled={busy} onClick={() => onRejectIdea(idea.id)}>Bin it</button></div>
        </div>
      </article>)}</div>
      <button className={button} disabled={busy} onClick={onMoreIdeas}>Three completely different ideas</button>
    </> : <>
      <div className="flex flex-wrap items-center gap-3 text-sm text-neutral-400">{seriesTitle ? <span>Series: {seriesTitle}</span> : <button className="text-pink-300 underline" disabled={busy} onClick={onMakeSeries}>Make this a series</button>}<span>You can choose this later too.</span></div>
      {!hasChapters && <><div><h2 className="text-lg font-semibold">Your story is ready to start</h2><p className="text-sm text-neutral-400">These details are a starting point. You can change them in chat as you go.</p></div>
        <div className="grid gap-4 sm:grid-cols-3">{flow.assets?.map(asset => <article key={asset.id} className="overflow-hidden rounded-xl border border-white/10 bg-neutral-950">
          {asset.imageUrl ? <a href={asset.imageUrl} target="_blank" rel="noreferrer" title={`Open ${asset.label} image for download`}><img src={asset.imageUrl} alt={asset.label} className="h-44 w-full object-cover" /></a> : <div className="flex h-44 items-end bg-gradient-to-br from-fuchsia-950 via-slate-900 to-amber-950 p-4 text-sm text-neutral-200">Visual unavailable. The character and world details are saved.</div>}
          <div className="space-y-2 p-3"><h3 className="font-semibold">{asset.label}</h3><details className="text-sm leading-6 text-neutral-300"><summary className="cursor-pointer font-medium text-pink-300">Read full description</summary><p className="mt-2 whitespace-pre-wrap break-words">{asset.description}</p></details>{asset.imageUrl && <a className="text-sm text-pink-300 underline" href={asset.imageUrl} download target="_blank" rel="noreferrer">Open or download image</a>}</div>
        </article>)}</div>
        <button className={button} disabled={busy || blocked} onClick={onWriteFirst}>Write chapter one</button>
      </>}
      {blocked && <p className="text-sm text-neutral-300">Finish your current draft or resolve the open chapter guidance before starting another chapter.</p>}
      {hasChapters && !blocked && <><div><h2 className="text-lg font-semibold">Where should it go next?</h2><p className="text-sm text-neutral-400">Choose a direction, add guidance if you like, or tell it your own idea.</p></div>
        {hasApprovedGuidance && <button className={button} disabled={busy} onClick={() => onNext("")}>Follow my existing guidance</button>}
        {flow.directions?.length ? <div className="grid gap-3 sm:grid-cols-3">{flow.directions.map(item => <article key={item.id} className={`rounded-xl border p-4 ${chosen === item.id ? "border-pink-500 bg-pink-500/15" : "border-white/10 bg-neutral-950"}`}>
          <h3 className="font-semibold">{item.title}</h3><p className="mt-2 whitespace-pre-line text-sm leading-6 text-neutral-300">{item.direction}</p>
          <div className="mt-3 flex flex-wrap gap-2"><button className={button} disabled={busy} onClick={() => onNext(item.direction)}>Write this</button><button className="text-sm text-pink-300 underline" disabled={busy} onClick={() => { setChosen(item.id); setCustom(""); setGuiding(true); }}>Add guidance</button></div>
        </article>)}</div> : directionsFailed ? <div className="flex flex-wrap items-center gap-3"><p className="text-sm text-neutral-400">The three directions couldn't load.</p><button className={button} disabled={busy} onClick={onRetryDirections}>Try again</button></div> : <p className="text-sm text-neutral-400">Finding three directions from your last chapter...</p>}
        <div className="space-y-3"><textarea aria-label="My own next chapter idea" placeholder="Or write your own direction..." className="w-full rounded-xl border border-white/15 bg-neutral-950 p-3 text-white placeholder:text-neutral-500" value={custom} onChange={event => { setCustom(event.target.value); if (event.target.value.trim()) setChosen(null); }} />
          {guiding && <textarea aria-label="Optional chapter guidance" placeholder="Anything else you want in this chapter? Heat, drama, cast, a specific beat..." className="w-full rounded-xl border border-white/15 bg-neutral-950 p-3 text-white placeholder:text-neutral-500" value={guidance} onChange={event => setGuidance(event.target.value)} />}
          <div className="flex flex-wrap gap-2"><button className={button} disabled={busy || (!chosen && !custom.trim())} onClick={() => { const item = flow.directions?.find(value => value.id === chosen); onNext(custom.trim() || item?.direction || "", guiding ? guidance.trim() : undefined); }}>{chosen ? "Write with my guidance" : "Write my idea"}</button>
            {custom.trim() && <button className="rounded-xl border border-white/20 px-4 py-2 text-sm text-neutral-300" onClick={() => setGuiding(value => !value)}>{guiding ? "Hide guidance" : "Add guidance"}</button>}</div>
        </div>
      </>}
    </>}
  </div>;
}
