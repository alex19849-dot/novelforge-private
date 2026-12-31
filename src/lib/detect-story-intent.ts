export type StoryIntent =
  | "create_story"
  | "continue_story"
  | "rewrite_chapter"
  | "update_story"
  | "brainstorm"
  | "general_chat";

export function detectStoryIntent(message: string): StoryIntent {
  const firstLine = message.trim().split(/\r?\n/, 1)[0]
    .replace(/^#{1,6}\s+/, "")
    .replace(/\*\*/g, "")
    .replace(/^aion\s*[:,\-]\s*/i, "");
  const request = firstLine.replace(/^please\s+/i, "");
  if (/^rewrite\s+(?:(?:the|this)\s+)?(?:chapter|prologue|epilogue|passage|scene)\b/i.test(request)) {
    return "rewrite_chapter";
  }
  if (/^(?:write|start|generate|continue)\s+(?:(?:the|a|next|new)\s+)*(?:chapter|prologue|epilogue)\b/i.test(request)) {
    return "continue_story";
  }

  const text = message.toLowerCase();

  if (
    text.includes("create a story") ||
    text.includes("start a story") ||
    text.includes("new story")
  ) {
    return "create_story";
  }

 if (
  text.includes("continue the story") ||
  text.includes("continue story") ||
  text.includes("continue writing") ||
  text.includes("next chapter") ||
  text.includes("write chapter") ||
  text.includes("write the next") ||
  text.includes("carry on") ||
  text.includes("keep going")
) {
  return "continue_story";
}

  if (/^change\s+chapter\s+\d+\b/i.test(request)) return "rewrite_chapter";

  if (
    text.includes("rename") ||
    text.includes("update the story") ||
    text.includes("change the story bible")
  ) {
    return "update_story";
  }

  if (
    text.includes("brainstorm") ||
    text.includes("give me ideas") ||
    text.includes("suggest a subplot")
  ) {
    return "brainstorm";
  }

  return "general_chat";
}
