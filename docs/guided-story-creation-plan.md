# NovelForge: guided story creation and chapter flow

Status: agreed change list for Alex to review, 6 December 2026. This document records requested changes. It does not implement them.

## Aim

Make NovelForge feel like creating a story in conversation. The author starts with a simple idea, chooses a direction, and guides one chapter at a time. Keep factual continuity and the existing reader, while removing accumulated prose restrictions that flatten the story. Full planning remains available when the author wants it, but is never a prerequisite for chapter one.

## 1. Start a story in the existing chat

- A request such as “I want a college hockey romance” returns **three genuinely distinct** ideas in the same chat. Each has a concise synopsis and an image showing its mood or world.
- Each idea must differ in premise, character dynamic and central conflict, not merely names or wording.
- The author can select one, reject one, reject all three, request another set, or combine elements by instruction. Track rejected concepts within the session and check new proposals against them to avoid near repeats. Do not insert rejected concepts into the Story Bible.
- Selection opens the chosen story in that same conversation. Do not route the author through multiple setup screens or a long mandatory questionnaire.

## 2. Characters, setting and reusable images

- Once an idea is selected, show **two genuinely distinct main characters** with useful personalities, motivations and visual references. Show the world and key places visually in the same chat. Allow conversational changes before writing.
- Avoid stock AI sounding names and repeated defaults (including Blackthorn and Mercer). Use varied, believable first names and surnames, and check for accidental reuse among characters and across connected books. Permit intentional shared surnames for relatives and preserve returning characters' names.
- Use real, believable places where suitable. Fictional locations should have plausible names and consistent geography, without recycled fantasy sounding defaults.
- Save approved character and world/location images as reusable assets attached to the story. Preserve a character's approved visual identity for later images and series appearances unless the author changes it. Make approved assets downloadable in useful quality for marketing, with the image provider's commercial-use terms checked during implementation.
- Keep NovelForge's existing brand colours in the new chat cards, controls and visual flow.

## 3. Story Bible and series

- Create a Story Bible for the selected story automatically from the chosen concept and later **grow it from each completed chapter**. Capture relevant established character, relationship, setting and world details. Distinguish established facts from possible future events.
- Use the existing narrative memory and continuity ledger, rather than replacing them. An author edit to a completed chapter must become the current source before the Bible, next-chapter suggestions or next draft use that chapter. Resolve conflicts without silently overwriting deliberate author choices.
- Permit the author to turn a standalone book into a series later. Carry approved shared-world canon, recurring characters, places, chronology and visual identities into a new book. Keep each book's own evolving Bible and chapter history. Support the same couple or new leads in later books.
- Offer full manual Story Bible and detailed planning for authors who want them, but do not require either to begin writing.

## 4. Write, read, steer, repeat

- Once the author is happy with the chosen story, **Write chapter one** starts writing without requiring pasted chapter guidance, a fixed book length or a complete outline. The writer should produce the best compelling version of the chapter allowed by the author's choices, with distinct character voices, momentum, humour, heat and drama appropriate to that story.
- Run the existing completion, automatic editing and necessary quality/continuity work before presenting the chapter as complete. Present the completed chapter for the author to read and edit. Do not require a separate manual “Complete chapter” step to trigger that work.
- Keep the **current reader exactly as it is**, including its background, reading layout and reading experience. New creation controls should not redesign the reader.
- After the completed chapter, offer **three distinct, context-aware next-chapter directions** plus an option for the author's own idea. A selected direction can proceed directly to writing and completing the next chapter. A small **Add guidance** control lets the author steer it first if desired. Guidance is optional.
- The author can control who appears, plot direction, drama, humour, heat and pacing at any chapter. The author decides when to wind the story up, for example over two or three chapters and an epilogue. Do not force a predefined chapter count or arc.
- Repeat the same completed, editable chapter and next-direction loop. Ensure the author's latest saved chapter edits, not an earlier draft, inform memory, the growing Bible, options and subsequent writing.

## 5. Prose and specificity

- Review the accumulated writer and editor constraints that were added to avoid AI sounding prose. Remove mechanical style policing that makes chapters flat or repetitive while retaining checks for real continuity errors, clear causality and the author's established preferences.
- Remove the remaining instruction to record “consent” in the story ledger prompt. Do not insert generic consent commentary into prose. The author reviews and approves their own chapters.
- Allow natural, specific mentions of real clothing, products, devices, apps and social platforms when they fit the scene. Avoid forced vague substitutions such as “a social media app.” Keep use within the story distinct from using third-party brands or logos to market the book or fill KDP keywords.
- Preserve the existing explicit-scene writing route and the author's control of heat. Do not impose a fixed escalation schedule.

## Review boundaries

This is a planning document only. No application code, prompts, Story Bible data, reader UI or published workflow has been changed by this commit. Implement the approved flow in reviewable stages after Alex has looked at the list.
