"use client";
import { useEffect, useState } from "react";
import { supabase } from "../../lib/supabaseClient";
import StudioNav from "./StudioNav";
import SocialCalendar from "./SocialCalendar";
import PromptCreator from "./PromptCreator";
import type { StudioBook } from "../../lib/social-creative-directions";
import type { StudioView } from "../../lib/social-workspace";
export default function SocialStudioPage() {
  const [view, setView] = useState<StudioView>("create"),
    [books, setBooks] = useState<StudioBook[]>([]),
    [error, setError] = useState(""),
    [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const { data } = await supabase.auth.getSession();
        if (!data.session) {
          window.location.replace("/story-chat");
          return;
        }
        const response = await fetch("https://www.marlowquinn.com/api/books", {
          cache: "no-store",
        });
        const catalogue = await response.json();
        if (!response.ok || !Array.isArray(catalogue.books))
          throw Error("Your book catalogue could not be loaded.");
        if (active) {
          setBooks(catalogue.books);
        }
      } catch (failure) {
        if (active)
          setError(
            failure instanceof Error
              ? failure.message
              : "Your books could not be loaded.",
          );
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, []);
  return (
    <main className="min-h-[100dvh] bg-[#150e18] text-white">
      <header className="relative z-30 border-b border-fuchsia-200/10 bg-[#211025] px-5 py-5 backdrop-blur">
        <div className="mx-auto flex max-w-7xl items-center gap-4">
          <a
            href="/story-chat"
            aria-label="Back to NovelForge"
            className="flex h-11 w-11 items-center justify-center rounded-xl border border-white/10 text-xl hover:bg-white/5"
          >
            ←
          </a>
          <div>
            <p className="text-xs font-semibold uppercase tracking-[.3em] text-fuchsia-200">
              NovelForge
            </p>
            <h1 className="font-serif text-3xl font-medium">Social Studio</h1>
          </div>
        </div>
      </header>
      <StudioNav view={view} onChange={setView} />
      <section className="mx-auto max-w-7xl px-4 py-6 sm:px-6 sm:py-8">
        {view === "create" && <div className="mb-8">
          {error && <p role="alert" className="mb-4 text-red-200">{error} You can still create general content.</p>}
          <PromptCreator books={books} onSaved={()=>setRefresh(n=>n+1)} onDrafts={()=>setView("drafts")} />
        </div>}
        <div hidden={view==="create"}>
          <SocialCalendar books={books} seed={null} onSeedUsed={()=>{}} view={view} onNavigate={setView} refreshKey={refresh} showCampaign={false}/>
        </div>
      </section>
    </main>
  );
}
