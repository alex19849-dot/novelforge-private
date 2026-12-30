import type { StoryWorkspace } from "../app/story-chat/types";
import { memorySourceHash, projectNarrativeMemory } from "./narrative-memory";

/** Rebuild the chapter-derived Bible layer from accepted, current memory. */
export function refreshGuidedBible(story: StoryWorkspace): StoryWorkspace {
  const flow = story.storyState.guidedFlow;
  if (flow?.stage !== "selected") return story;
  const old = new Set(flow.chapterBibleNotes ?? []);
  const chapterHashes = new Map(story.chapters.map(chapter => [chapter.number, memorySourceHash(chapter.content)]));
  const entries = (story.storyState.chapterLedger ?? []).filter(entry =>
    entry.narrativeMemory && entry.narrativeMemory.sourceHash === chapterHashes.get(entry.chapterNumber)
  );
  const derived = entries.flatMap(entry => {
    return (entry.narrativeMemory?.records ?? [])
      .filter(record => ["character", "relationship", "location", "world_rule", "fact"].includes(record.kind) && (record.importance === "HIGH" || ["character", "location", "world_rule"].includes(record.kind)) && record.status !== "ABANDONED")
      .slice(0, 12)
      .map(record => `Established in chapter ${entry.chapterNumber}: ${record.claim}`);
  });
  const notes = [...new Set(derived)].slice(-120);
  const previousProfiles = new Set(flow.chapterBibleCharacters ?? []);
  const authoredProfiles = story.storyBible.characters.filter(profile => !previousProfiles.has(profile));
  const nameKey = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();
  const authoredNames = new Set(authoredProfiles.map(profile => nameKey(profile.split(":")[0])));
  const cast = new Map<string, { name: string; firstChapter: number; facts: Set<string> }>();
  const records = projectNarrativeMemory({ ...story.storyState, chapterLedger: entries })
    .filter(record => record.kind === "character" && record.subject.trim() && record.status !== "ABANDONED")
    .sort((left, right) => left.introducedChapter - right.introducedChapter);
  for (const record of records) {
    const key = nameKey(record.subject);
    if (authoredNames.has(key)) continue;
    const profile = cast.get(key) ?? { name: record.subject.trim(), firstChapter: record.introducedChapter, facts: new Set<string>() };
    profile.facts.add(record.claim);
    cast.set(key, profile);
  }
  const profiles = [...cast.values()].map(({ name, firstChapter, facts }) =>
    `${name}: First established in chapter ${firstChapter}. ${[...facts].slice(-4).join(" ")}`
  );
  return { ...story,
    storyBible: { ...story.storyBible, characters: [...authoredProfiles, ...profiles], notes: [...story.storyBible.notes.filter(note => !old.has(note)), ...notes] },
    storyState: { ...story.storyState, guidedFlow: { ...flow, chapterBibleNotes: notes, chapterBibleCharacters: profiles } },
  };
}
