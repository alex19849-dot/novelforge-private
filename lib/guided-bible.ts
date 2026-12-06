import type { StoryWorkspace } from "../app/story-chat/types";
import { memorySourceHash } from "./narrative-memory";

/** Rebuild the chapter-derived Bible layer from accepted, current memory. */
export function refreshGuidedBible(story: StoryWorkspace): StoryWorkspace {
  const flow = story.storyState.guidedFlow;
  if (flow?.stage !== "selected") return story;
  const old = new Set(flow.chapterBibleNotes ?? []);
  const entries = story.storyState.chapterLedger ?? [];
  const derived = entries.flatMap(entry => {
    const memory = entry.narrativeMemory;
    const chapter = story.chapters.find(item => item.number === entry.chapterNumber);
    if (!memory || !chapter || memory.sourceHash !== memorySourceHash(chapter.content)) return [];
    return memory.records
      .filter(record => ["character", "relationship", "location", "world_rule", "fact"].includes(record.kind) && (record.importance === "HIGH" || ["character", "location", "world_rule"].includes(record.kind)) && record.status !== "ABANDONED")
      .slice(0, 12)
      .map(record => `Established in chapter ${entry.chapterNumber}: ${record.claim}`);
  });
  const notes = [...new Set(derived)].slice(-120);
  return { ...story,
    storyBible: { ...story.storyBible, notes: [...story.storyBible.notes.filter(note => !old.has(note)), ...notes] },
    storyState: { ...story.storyState, guidedFlow: { ...flow, chapterBibleNotes: notes } },
  };
}
