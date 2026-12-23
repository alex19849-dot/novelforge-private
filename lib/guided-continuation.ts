import type { StoryState, StoryWorkspace } from "../app/story-chat/types";
import { recentChapterContinuity, storyArcGuidance } from "./story-arc";
import { memorySourceHash } from "./narrative-memory";

export type GuidedFlowState = NonNullable<StoryState["guidedFlow"]>;
export type GuidedDirection = NonNullable<GuidedFlowState["directions"]>[number];

export function guidedContinuation(story: StoryWorkspace) {
  const latest = story.chapters.at(-1);
  if (!latest?.content.trim() || latest.kind === "epilogue" || story.storyState.guidedFlow?.stage === "ideas") return null;
  const number = Math.max(0, ...story.chapters.map(chapter => chapter.number)) + 1;
  // Confirmed guidance is written as a user message. Never treat an assistant
  // proposal or a still-unconfirmed card as approved.
  const guidance = [...story.messages].reverse().find(message =>
    message.role === "user" &&
    Number(message.content.match(/^\s*(?:aion\s*[:,-]\s*)?(?:#{1,6}\s*)?(?:\*\*)?(?:WRITE\s+)?CHAPTER\s+(\d+)\b[^\n]*\r?\n/i)?.[1]) === number &&
    /^\s*(?:\*\*)?(?:POV|TIME|Timing|CONTINUITY|ENDING|Endpoint)\b/im.test(message.content)
  )?.content;
  const approvedPlan = story.storyState.chapterPlans?.find(plan => plan.chapterNumber === number && plan.status === "approved");
  const approvedGuidance = guidance ?? (approvedPlan ? JSON.stringify(approvedPlan) : "");
  const dirty = story.storyState.continuityDirtyFromChapter;
  const payload = {
    number, bible: story.storyBible, chapter: latest.content,
    recentChapters: recentChapterContinuity(story.chapters),
    unresolvedThreads: dirty === undefined ? story.storyState.unresolvedThreads : undefined,
    memory: story.storyState.chapterLedger?.filter(entry => dirty === undefined || entry.chapterNumber < dirty).slice(-2),
    approvedGuidance,
    pacingGuidance: storyArcGuidance(story.storyBible.arc, story.chapters),
  };
  return { number, approvedGuidance, payload, key: `${story.id}:chapter-continuity:${memorySourceHash(JSON.stringify(payload))}` };
}

export function guidedPanelFlow(story: StoryWorkspace): GuidedFlowState | undefined {
  return story.storyState.guidedFlow ?? (guidedContinuation(story)
    ? { stage: "selected", request: "", rejected: [], ideas: [] } : undefined);
}

export function bareGuidedChapterCommand(message: string, number: number): boolean {
  const text = message.trim();
  const numbered = text.match(/^(?:please\s+)?(?:write|start|generate)\s+(?:the\s+)?chapter\s+(\d+)[.!]?$/i);
  return numbered ? Number(numbered[1]) === number
    : /^(?:please\s+)?(?:(?:write|start|generate)\s+)?(?:the\s+)?next chapter[.!]?$/i.test(text);
}

export function guidedChapterInput(story: StoryWorkspace, direction: string, extra: string) {
  const flow = guidedPanelFlow(story);
  const context = guidedContinuation(story);
  if (flow?.stage !== "selected" || (story.chapters.length && !context) || story.storyState.chapterGuidanceDraft) return null;
  const number = context?.number ?? 1;
  const approved = context?.approvedGuidance;
  const instruction = [
    `Write chapter ${number}.`,
    approved && `Follow the saved author-approved guidance below. It takes priority over the optional direction; retain its continuity, required beats and ending.\n${approved}`,
    direction && `Direction: ${direction}`,
    "Develop a sequence of connected events across the chapter. Give each event a consequence and leave room for the ending. Follow any deliberately narrow author guidance.",
    "Use any saved heat trajectory to pace this chapter alongside the plot. Follow my current direction, approved chapter guidance and endpoint first.",
    extra && `Additional author guidance: ${extra}`,
    !direction && !approved && (number === 1 ? "Begin this story with an opening grounded in its characters and premise." : "Continue from the last accepted chapter, following the existing story plan and endpoint."),
  ].filter(Boolean).join("\n\n");
  return {
    ...story,
    storyState: { ...story.storyState, guidedFlow: { ...flow, directions: undefined, directionsSourceHash: undefined } },
    messages: [...story.messages, { id: Date.now(), role: "user" as const, content: instruction }],
    updatedAt: new Date().toISOString(),
  };
}

export function shouldRouteGuidedChapter(story: StoryWorkspace, message: string): boolean {
  if (story.storyState.chapterGuidanceDraft || guidedPanelFlow(story)?.stage !== "selected") return false;
  const continuation = guidedContinuation(story);
  if (story.chapters.length && !continuation) return false;
  return bareGuidedChapterCommand(message, continuation?.number ?? 1) ||
    Boolean(continuation?.approvedGuidance && /^(?:please\s+)?follow my existing guidance[.!]?$/i.test(message.trim()));
}
