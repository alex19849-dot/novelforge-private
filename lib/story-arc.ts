export const STORY_LENGTHS = {
  novella: { label: "Novella", words: 30000 },
  "short novel": { label: "Short novel", words: 50000 },
  novel: { label: "Novel", words: 80000 },
  "long novel": { label: "Long novel", words: 110000 },
} as const;

export type StoryLength = keyof typeof STORY_LENGTHS;
export type StoryArc = {
  length: StoryLength;
  acts: Array<{ goal: string; turningPoint: string }>;
};

export function requestedStoryLength(request: string): StoryLength | undefined {
  const match = request.toLowerCase().match(/\b(long novel|short novel|novella|novel(?!\s+ideas?\b))\b/);
  return match?.[0] as StoryLength | undefined;
}

export function storyLengthCommand(message: string): StoryLength | undefined {
  const match = message.trim().toLowerCase().match(/^(?:(?:make (?:it|this) |(?:set )?(?:the )?(?:story )?length(?:\s+to)?\s*[:=]?\s*)(?:an?\s+)?)?(novella|short novel|novel|long novel)[.!]?$/);
  return match?.[1] as StoryLength | undefined;
}

export function storyArcFrom(value: unknown): StoryArc | undefined {
  if (!value || typeof value !== "object") return;
  const { length, acts } = value as Partial<StoryArc>;
  if (!length || !Object.hasOwn(STORY_LENGTHS, length) || !Array.isArray(acts) || acts.length !== 3) return;
  const normalized = acts.map(act => ({
    goal: typeof act?.goal === "string" ? act.goal.trim().slice(0, 900) : "",
    turningPoint: typeof act?.turningPoint === "string" ? act.turningPoint.trim().slice(0, 900) : "",
  }));
  if (normalized.some(act => !act.goal || !act.turningPoint)) return;
  return { length, acts: normalized };
}

export const ACT_TARGETS = [0.25, 0.75, 1];

export function storyArcGuidance(arc: StoryArc | undefined, chapters: Array<{ content: string }>): string {
  if (!arc) return "";
  const format = STORY_LENGTHS[arc.length];
  const drafted = chapters.reduce((total, chapter) => total + (chapter.content.match(/\S+/g)?.length ?? 0), 0);
  const index = ACT_TARGETS.findIndex(target => drafted < format.words * target);
  const suggestedAct = index < 0 ? 3 : index + 1;
  return [
    `${format.label}. About ${drafted.toLocaleString("en-US")} words drafted of a flexible ${format.words.toLocaleString("en-US")}-word target. By length alone, the next chapter would be in Act ${suggestedAct}.`,
    ...arc.acts.map((act, i) => `Act ${i + 1}: ${act.goal} Turning point: ${act.turningPoint}`),
    "Use accepted events and unresolved threads to identify the earliest unfulfilled turning point. Count a turning point as done only when accepted story events establish it. Treat the word count as a timing cue. In this chapter, make a concrete change that enables, forces, or delivers that turning point: a decision someone acts on, a discovery with a consequence, a commitment that closes off an option, or a shift in leverage. If the story is ready for the turning point, put it on the page and show what changes. If it needs setup, move one necessary prerequisite into place. Avoid another round of the same unresolved conversation or obstacle. Follow deliberate author changes and approved chapter endpoints. All length targets are advisory.",
    drafted >= format.words * ACT_TARGETS[1]
      ? "Prioritize payoff for an established relationship or plot thread. If the story runs long, keep offering routes to an earned ending; avoid adding a new central conflict. If the main arc is already resolved, suggest closure or an optional epilogue while allowing the author to continue."
      : "",
  ].filter(Boolean).join("\n");
}
