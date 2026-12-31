import { requestedSpecialSection, specialSectionTitle } from "../../../lib/story-section";
import { chapterGuidanceSourceKey } from "../../../lib/chapter-guidance";
import { draftChapterGuidance } from "../../../lib/chapter-guidance-provider";
import { requestsChapterGeneration } from "../../../lib/chapter-request";
import { CHAPTER_CONTINUITY_INSTRUCTION, recentChapterContinuity, storyArcFrom, storyArcGuidance } from "../../../lib/story-arc";
import { PROSE_BALANCE_INSTRUCTION } from "../../../lib/prose-writer";
import OpenAI from "openai";
import { isStoryBibleRequest, parseStoryBibleImport, requestsNewBibleWorkspace, bibleOutputAllowance } from "../../../lib/story-bible-request";
import { createAionBibleEdit } from "../../../lib/aion-story-bible";
import { routedSpecialistBeats } from "../../../lib/specialist-routing";
import { requestStyleContext } from "../../../lib/author-style-server";
import { getStoryStateBeforeChapter as historicalStoryState } from "../../story-chat/generation";
import { narrativeContext, type MemoryQuery } from "../../../lib/narrative-memory";
import { assertChapterPlanSchema, createAionChapterPlan, normalizeAionBeatOrder } from "../../../lib/aion-chapter-planner";

import { NextResponse } from "next/server";

import { detectStoryIntent } from "../../../src/lib/detect-story-intent";

import type {
  ChapterPlan,
  GenerationDiagnostic,
  SectionWritingBrief,
  StoryBible,
  StoryBiblePatch,
  StoryWorkspace,
  StoryChatResponse,
} from "../../story-chat/types";

export const runtime = "nodejs";

export const maxDuration = 300;

const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

function getRequestedChapterNumber(message: string): number | null {
  const numberedMatch = message.match(/\bchapter\s+(\d+)\b/i);

  if (numberedMatch) {
    const chapterNumber = Number(numberedMatch[1] ?? "");

    return Number.isInteger(chapterNumber) && chapterNumber > 0
      ? chapterNumber
      : null;
  }

  const numberWords = [
    "one",
    "two",
    "three",
    "four",
    "five",
    "six",
    "seven",
    "eight",
    "nine",
    "ten",
    "eleven",
    "twelve",
    "thirteen",
    "fourteen",
    "fifteen",
    "sixteen",
    "seventeen",
    "eighteen",
    "nineteen",
    "twenty",
  ];
  const wordedMatch = message.match(
    new RegExp(`\\bchapter\\s+(${numberWords.join("|")})\\b`, "i"),
  );

  if (!wordedMatch) {
    return null;
  }

  const wordIndex = numberWords.indexOf(wordedMatch[1]?.toLowerCase() ?? "");

  return wordIndex >= 0 ? wordIndex + 1 : null;
}

function getExplicitTitleChange(message: string): string | null {
  const patterns = [
    /\b(?:add|change|set|rename|use|make)\s+(?:the\s+)?(?:book|story|novel)?\s*title\s+(?:as|to)\s+(.+?)\s*$/i,
    /\b(?:call|title)\s+(?:the\s+)?(?:book|story|novel|it)\s+["“']([^"”']+)["”']/i,
  ];

  for (const pattern of patterns) {
    const match = message.trim().match(pattern);
    const title = match?.[1]
      ?.trim()
      .replace(/^[*_'"“”‘’#\s]+|[*_'"“”‘’#\s]+$/g, "")
      .replace(/\.$/, "")
      .trim();
    if (title) return title;
  }

  return null;
}


function requestsDerivedBook(message: string): boolean {
  return /\b(?:create|start|make|set up|plan|build)\b[\s\S]{0,120}\b(?:sequel|spin[ -]?off|next book|book\s*2|series book)\b/i.test(
    message,
  );
}

function removeNegatedChapterProseRequests(message: string): string {
  return message.replace(
    /\b(?:do\s+not|don['’]?t|never)\b[^.!?\n]{0,180}\b(?:write|generate|continue|create|start)\b[^.!?\n]{0,120}\bchapter(?:\s+\d+|\s+(?:one|two|three|four|five|six|seven|eight|nine|ten))?\b[^.!?\n]*/gi,
    " ",
  );
}

function getExplicitChapterWordRange(message: string): {
  minimum: number;
  preferred: number;
  maximum: number;
} | null {
  const normalised = message
    .replace(/^.+?\. About [\d,]+ words drafted of a flexible [\d,]+-word target[^\r\n]*$/gim, "")
    .replace(/,/g, "");
  const rangeMatch = normalised.match(
    /\b(\d{3,5})\s*(?:-|to|through)\s*(\d{3,5})\s*words?\b/i,
  );

  if (rangeMatch) {
    const first = Number(rangeMatch[1]);
    const second = Number(rangeMatch[2]);
    const minimum = Math.min(first, second);
    const maximum = Math.max(first, second);

    if (minimum >= 500 && maximum <= 10000) {
      return {
        minimum,
        preferred: Math.round((minimum + maximum) / 2),
        maximum,
      };
    }
  }

  const singleMatch = normalised.match(/\b(\d{3,5})\s*words?\b/i);

  if (!singleMatch) {
    return null;
  }

  const preferred = Number(singleMatch[1]);

  if (!Number.isFinite(preferred) || preferred < 500 || preferred > 10000) {
    return null;
  }

  return {
    minimum: Math.max(500, Math.floor(preferred * 0.95)),
    preferred,
    maximum: /\b(?:max(?:imum)?|at most|no more than|up to)\s*:?\s*$/i.test(normalised.slice(0, singleMatch.index ?? 0))
      ? preferred
      : Math.min(10000, Math.ceil(preferred * 1.1)),
  };
}

function getEndingExcerpt(text: string, maximumWords = 900): string {
  const words = text.trim().split(/\s+/).filter(Boolean);

  return words.slice(-maximumWords).join(" ");
}

function getOpeningExcerpt(text: string, maximumWords = 500): string {
  const words = text.trim().split(/\s+/).filter(Boolean);

  return words.slice(0, maximumWords).join(" ");
}

const EMPTY_STORY_BIBLE: StoryBible = {
  premise: "",

  relationship: "",

  subgenre: "",

  setting: "",

  pov: "",

  heatLevel: "",

  burnPacing: "",

  tropes: [],

  characters: [],

  notes: [],
};

const EMPTY_STORY_STATE = {
  importantFacts: [],

  characterStates: [],

  relationshipStates: [],

  unresolvedThreads: [],

  timeline: [],

  locations: [],

  activePOV: "",
};

function getStoryStateBeforeChapter(state: StoryWorkspace["storyState"], chapterNumber: number): StoryWorkspace["storyState"] {
  return historicalStoryState(state, chapterNumber);
}

function getCompactPlanningStoryState(state: StoryWorkspace["storyState"], query: MemoryQuery = {}): StoryWorkspace["storyState"] {
  return narrativeContext(state, query) as unknown as StoryWorkspace["storyState"];
}

const storyChatSchema = {
  type: "object",

  additionalProperties: false,

  required: [
    "reply",

    "storyTitle",

    "storyBible",

    "storyState",

    "generatedChapter",

    "chapterBrief",
  ],

  properties: {
    reply: {
      type: "string",
    },

    storyTitle: {
      type: "string",
    },

    chapterBrief: {
      type: "string",
    },

    storyBible: {
      type: "object",

      additionalProperties: false,

      required: [
        "premise",

        "relationship",

        "subgenre",

        "setting",

        "pov",

        "heatLevel",

        "burnPacing",

        "tropes",

        "characters",

        "notes",
      ],

      properties: {
        premise: {
          type: "string",
        },

        relationship: {
          type: "string",
        },

        subgenre: {
          type: "string",
        },

        setting: {
          type: "string",
        },

        pov: {
          type: "string",
        },

        heatLevel: {
          type: "string",
        },

        burnPacing: {
          type: "string",
        },

        tropes: {
          type: "array",

          items: {
            type: "string",
          },
        },

        characters: {
          type: "array",

          items: {
            type: "string",
          },
        },

        notes: {
          type: "array",

          items: {
            type: "string",
          },
        },
      },
    },

    storyState: {
      type: "object",

      additionalProperties: false,

      required: [
        "importantFacts",

        "characterStates",

        "relationshipStates",

        "unresolvedThreads",

        "timeline",

        "locations",

        "activePOV",
      ],

      properties: {
        importantFacts: {
          type: "array",

          items: {
            type: "string",
          },
        },

        characterStates: {
          type: "array",

          items: {
            type: "string",
          },
        },

        relationshipStates: {
          type: "array",

          items: {
            type: "string",
          },
        },

        unresolvedThreads: {
          type: "array",

          items: {
            type: "string",
          },
        },

        timeline: {
          type: "array",

          items: {
            type: "string",
          },
        },

        locations: {
          type: "array",

          items: {
            type: "string",
          },
        },

        activePOV: {
          type: "string",
        },
      },
    },

    generatedChapter: {
      anyOf: [
        {
          type: "object",

          additionalProperties: false,

          required: [
            "title",

            "povCharacter",

            "content",

            "replaceChapterNumber",
          ],

          properties: {
            title: {
              type: "string",
            },

            povCharacter: {
              type: "string",
            },

            content: {
              type: "string",
            },

            replaceChapterNumber: {
              anyOf: [
                {
                  type: "integer",
                },

                {
                  type: "null",
                },
              ],
            },
          },
        },

        {
          type: "null",
        },
      ],
    },
  },
} as const;

const storyBibleEditSchema = {
  type: "object",
  additionalProperties: false,
  required: ["reply", "storyTitle", "patch"],
  properties: {
    reply: { type: "string" },
    storyTitle: { type: "string" },
    patch: {
      type: "object",
      additionalProperties: false,
      required: [
        "scalarChanges",
        "addTropes",
        "removeTropes",
        "upsertCharacters",
        "removeCharacterNames",
        "addNotes",
        "removeNotes",
      ],
      properties: {
        scalarChanges: {
          type: "object",
          additionalProperties: false,
          required: [
            "premise",
            "relationship",
            "subgenre",
            "setting",
            "pov",
            "heatLevel",
            "burnPacing",
          ],
          properties: {
            premise: { anyOf: [{ type: "string" }, { type: "null" }] },
            relationship: {
              anyOf: [{ type: "string" }, { type: "null" }],
            },
            subgenre: { anyOf: [{ type: "string" }, { type: "null" }] },
            setting: { anyOf: [{ type: "string" }, { type: "null" }] },
            pov: { anyOf: [{ type: "string" }, { type: "null" }] },
            heatLevel: { anyOf: [{ type: "string" }, { type: "null" }] },
            burnPacing: {
              anyOf: [{ type: "string" }, { type: "null" }],
            },
          },
        },
        addTropes: { type: "array", items: { type: "string" } },
        removeTropes: { type: "array", items: { type: "string" } },
        upsertCharacters: { type: "array", items: { type: "string" } },
        removeCharacterNames: {
          type: "array",
          items: { type: "string" },
        },
        addNotes: { type: "array", items: { type: "string" } },
        removeNotes: { type: "array", items: { type: "string" } },
      },
    },
  },
} as const;

const directSectionBriefSchema = {
  type: "object",
  additionalProperties: false,
  required: ["reply", "storyTitle", "generatedChapter", "sectionBrief"],
  properties: {
    reply: { type: "string" },
    storyTitle: { type: "string" },
    generatedChapter: {
      type: "object",
      additionalProperties: false,
      required: [
        "kind",
        "title",
        "povCharacter",
        "content",
        "replaceChapterNumber",
      ],
      properties: {
        kind: { type: "string", enum: ["chapter", "prologue", "epilogue"] },
        title: { type: "string" },
        povCharacter: { type: "string" },
        content: { type: "string" },
        replaceChapterNumber: {
          anyOf: [{ type: "integer" }, { type: "null" }],
        },
      },
    },
    sectionBrief: {
      type: "object",
      additionalProperties: false,
      required: [
        "chapterNumber",
        "chapterKind",
        "chapterTitle",
        "povCharacter",
        "continuationBoundary",
        "requiredBeats",
        "endpoint",
        "exclusions",
        "targetWordRange",
      ],
      properties: {
        chapterNumber: { type: "integer" },
        chapterKind: { type: "string", enum: ["chapter", "prologue", "epilogue"] },
        chapterTitle: { type: "string" },
        povCharacter: { type: "string" },
        continuationBoundary: { type: "string" },
        requiredBeats: {
          type: "array",
          minItems: 1,
          maxItems: 30,
          items: {
            type: "object",
            additionalProperties: false,
            required: ["order", "instruction", "approximateWordTarget", "specialistWriter"],
            properties: {
              order: { type: "integer" },
              instruction: { type: "string" },
              specialistWriter: { anyOf: [{ type: "string", enum: ["aion"] }, { type: "null" }] },
              approximateWordTarget: {
                anyOf: [{ type: "integer" }, { type: "null" }],
              },
            },
          },
        },
        endpoint: { type: "string" },
        exclusions: {
          type: "array",
          items: { type: "string" },
        },
        targetWordRange: {
          type: "object",
          additionalProperties: false,
          required: ["minimum", "preferred", "maximum"],
          properties: {
            minimum: { type: "integer" },
            preferred: { type: "integer" },
            maximum: { type: "integer" },
          },
        },
      },
    },
  },
} as const;

const derivedStorySchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "reply",
    "title",
    "seriesTitle",
    "relationship",
    "focusCharacters",
    "storyBible",
  ],
  properties: {
    reply: { type: "string" },
    title: { type: "string" },
    seriesTitle: { type: "string" },
    relationship: { type: "string", enum: ["sequel", "spinoff"] },
    focusCharacters: { type: "array", items: { type: "string" } },
    storyBible: {
      type: "object",
      additionalProperties: false,
      required: [
        "premise",
        "relationship",
        "subgenre",
        "setting",
        "pov",
        "heatLevel",
        "burnPacing",
        "tropes",
        "characters",
        "notes",
      ],
      properties: {
        premise: { type: "string" },
        relationship: { type: "string" },
        subgenre: { type: "string" },
        setting: { type: "string" },
        pov: { type: "string" },
        heatLevel: { type: "string" },
        burnPacing: { type: "string" },
        tropes: { type: "array", items: { type: "string" } },
        characters: { type: "array", items: { type: "string" } },
        notes: { type: "array", items: { type: "string" } },
      },
    },
  },
} as const;

const canonicalPlanProperties = {
  chapterNumber: { type: "integer" },
  title: { type: "string" },
  povCharacter: { type: "string" },
  chapterGoal: { type: "string" },
  relationshipChange: { type: "string" },
  startingState: { type: "string" },
  endingState: { type: "string" },
  knowledgeLimits: {
    type: "array",
    minItems: 1,
    items: { type: "string" },
  },
  premiseLocks: {
    type: "array",
    minItems: 1,
    items: { type: "string" },
  },
  mustNotHappen: {
    type: "array",
    minItems: 1,
    items: { type: "string" },
  },
  plannedEvents: {
    type: "array",
    minItems: 4,
    maxItems: 8,
    items: {
      type: "object",
      additionalProperties: false,
      required: [
        "order",
        "event",
        "location",
        "staging",
        "continuityChange",
        "relationshipChange",
      ],
      properties: {
        order: { type: "integer" },
        event: { type: "string" },
        location: { type: "string" },
        staging: { type: "string" },
        continuityChange: { type: "string" },
        relationshipChange: { type: "string" },
      },
    },
  },
  completedBeatsToAvoid: {
    type: "array",
    items: { type: "string" },
  },
} as const;

const canonicalPlanRequired = [
  "chapterNumber",
  "title",
  "povCharacter",
  "chapterGoal",
  "relationshipChange",
  "startingState",
  "endingState",
  "knowledgeLimits",
  "premiseLocks",
  "mustNotHappen",
  "plannedEvents",
  "completedBeatsToAvoid",
] as const;

const editableChapterPlanSchema = {
  type: "object",
  additionalProperties: false,
  required: ["reply", "storyTitle", "chapterPlan"],
  properties: {
    reply: { type: "string" },
    storyTitle: { type: "string" },
    chapterPlan: {
      type: "object",
      additionalProperties: false,
      required: canonicalPlanRequired,
      properties: canonicalPlanProperties,
    },
  },
} as const;

const directChapterPlanSchema = {
  type: "object",
  additionalProperties: false,
  required: ["reply", "storyTitle", "generatedChapter", "chapterPlan"],
  properties: {
    reply: { type: "string" },
    storyTitle: { type: "string" },
    generatedChapter: {
      type: "object",
      additionalProperties: false,
      required: ["title", "povCharacter", "content", "replaceChapterNumber"],
      properties: {
        title: { type: "string" },
        povCharacter: { type: "string" },
        content: { type: "string" },
        replaceChapterNumber: {
          anyOf: [{ type: "integer" }, { type: "null" }],
        },
      },
    },
    chapterPlan: {
      type: "object",
      additionalProperties: false,
      required: canonicalPlanRequired,
      properties: canonicalPlanProperties,
    },
  },
} as const;

type EditableChapterPlanOutput = {
  reply: string;
  storyTitle: string;
  chapterPlan: Omit<ChapterPlan, "status" | "updatedAt">;
};

type DirectChapterPlanOutput = {
  reply: string;
  storyTitle: string;
  generatedChapter: NonNullable<StoryChatResponse["generatedChapter"]>;
  chapterPlan: Omit<ChapterPlan, "status" | "updatedAt">;
};

type DirectSectionBriefOutput = {
  reply: string;
  storyTitle: string;
  generatedChapter: NonNullable<StoryChatResponse["generatedChapter"]>;
  sectionBrief: Omit<SectionWritingBrief, "originalGuidance" | "authorDirection">;
};

type DerivedStoryOutput = {
  reply: string;
  title: string;
  seriesTitle: string;
  relationship: "sequel" | "spinoff";
  focusCharacters: string[];
  storyBible: StoryBible;
};

type StoryModelOutput = {
  reply: string;

  storyTitle: string;

  storyBible: StoryBible;

  storyState: StoryWorkspace["storyState"];

  generatedChapter: StoryChatResponse["generatedChapter"];

  chapterBrief: string;
};

type StoryBibleEditOutput = {
  reply: string;
  storyTitle: string;
  patch: {
    scalarChanges: Record<
      | "premise"
      | "relationship"
      | "subgenre"
      | "setting"
      | "pov"
      | "heatLevel"
      | "burnPacing",
      string | null
    >;
    addTropes: string[];
    removeTropes: string[];
    upsertCharacters: string[];
    removeCharacterNames: string[];
    addNotes: string[];
    removeNotes: string[];
  };
};

// Explicit author beat headings are structural boundaries, not suggestions for
// the planner to subdivide into separately billed specialist calls.
function readAuthorLabelledBeats(
  guidance: string,
): NonNullable<SectionWritingBrief["requiredBeats"]> | null {
  const headings = Array.from(
    guidance.matchAll(/^[ \t]*(?:#{1,6}[ \t]+)?BEAT[ \t]+(\d+)[ \t]*:[^\r\n]*$/gim),
  );
  if (!headings.length || headings.length > 30) return null;

  const beats = headings.map((heading, index) => {
    const start = heading.index!;
    const end = headings[index + 1]?.index ?? guidance.length;
    const section = guidance.slice(start, end);
    const boundary = section.search(
      /^[ \t]*(?:#{1,6}[ \t]+)?(?:ENDPOINT|TONE(?:[ \t]+AND[ \t]+EXCLUSIONS)?|EXCLUSIONS)[ \t]*:?[ \t]*\r?$/im,
    );
    const instruction = (boundary < 0 ? section : section.slice(0, boundary)).trim();
    const target = getExplicitChapterWordRange(instruction)?.preferred;
    return {
      order: index + 1,
      instruction,
      specialistWriter: /\b(?:AION|EXPLICIT)\b/i.test(heading[0])
        ? "aion" as const
        : null,
      ...(target ? { approximateWordTarget: target } : {}),
    };
  });

  // Unlabelled requests and ordinary outlines keep the established planner.
  // Only override when every labelled beat has a body and routing is explicit.
  if (
    !beats.some((beat) => beat.specialistWriter === "aion") ||
    beats.some((beat) => !beat.instruction.slice(beat.instruction.indexOf("\n") + 1).trim() || !beat.instruction.includes("\n")) ||
    headings.some((heading, index) => Number(heading[1]) !== index + 1)
  ) return null;
  return beats;
}

function cleanString(value: unknown): string {
  if (typeof value !== "string") {
    return "";
  }

  return value.trim();
}

function cleanStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const seen = new Set<string>();

  const cleaned: string[] = [];

  for (const item of value) {
    if (typeof item !== "string") {
      continue;
    }

    const trimmed = item.trim();

    if (!trimmed) {
      continue;
    }

    const normalised = trimmed.toLowerCase();

    if (seen.has(normalised)) {
      continue;
    }

    seen.add(normalised);

    cleaned.push(trimmed);
  }

  return cleaned;
}

function sanitiseEditableChapterPlan(
  value: unknown,
  fallbackChapterNumber: number,
): ChapterPlan {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("The planning model returned an invalid chapter plan.");
  }

  const raw = value as Record<string, unknown>;
  const rawEvents = Array.isArray(raw.plannedEvents) ? raw.plannedEvents : [];
  const plannedEvents = rawEvents
    .filter(
      (event): event is Record<string, unknown> =>
        Boolean(event) && typeof event === "object" && !Array.isArray(event),
    )
    .slice(0, 8)
    .map((event, index) => ({
      order: index + 1,
      event: cleanString(event.event),
      location: cleanString(event.location),
      staging: cleanString(event.staging),
      continuityChange: cleanString(event.continuityChange),
      relationshipChange: cleanString(event.relationshipChange),
    }));

  if (
    plannedEvents.length < 4 ||
    plannedEvents.some(
      (event) =>
        !event.event ||
        !event.location ||
        !event.staging ||
        !event.continuityChange ||
        !event.relationshipChange,
    )
  ) {
    throw new Error(
      "The canonical chapter plan must contain four to eight complete events.",
    );
  }

  const chapterNumber =
    typeof raw.chapterNumber === "number" &&
    Number.isInteger(raw.chapterNumber) &&
    raw.chapterNumber >= 0
      ? raw.chapterNumber
      : fallbackChapterNumber;
  const title = cleanString(raw.title);
  const povCharacter = cleanString(raw.povCharacter);
  const chapterGoal = cleanString(raw.chapterGoal);
  const relationshipChange = cleanString(raw.relationshipChange);
  const startingState = cleanString(raw.startingState);
  const endingState = cleanString(raw.endingState);
  const knowledgeLimits = cleanStringArray(raw.knowledgeLimits);
  const premiseLocks = cleanStringArray(raw.premiseLocks);
  const mustNotHappen = cleanStringArray(raw.mustNotHappen);

  if (
    !title ||
    !povCharacter ||
    !chapterGoal ||
    !relationshipChange ||
    !startingState ||
    !endingState ||
    knowledgeLimits.length === 0 ||
    premiseLocks.length === 0 ||
    mustNotHappen.length === 0
  ) {
    throw new Error("The canonical chapter plan is missing required metadata.");
  }

  // Saved-plan compatibility only. The writer never loops over these cards.
  const compatibilityScenes = plannedEvents.slice(0, 5).map((event, index) => ({
    order: index + 1,
    location: event.location,
    objective: event.event,
    conflict: event.relationshipChange,
    newInformation: event.continuityChange,
    exitBeat:
      plannedEvents[index + 1]?.event ??
      "Reach the planned chapter ending and final hook.",
    entryState: event.staging,
    endingState: plannedEvents[index + 1]?.staging ?? endingState,
    wordTarget: 650,
    mustNotHappen,
  }));

  return {
    chapterNumber,
    title,
    povCharacter,
    chapterGoal,
    relationshipChange,
    startingState,
    endingState,
    knowledgeLimits,
    premiseLocks,
    mustNotHappen,
    plannedEvents,
    scenes: compatibilityScenes,
    completedBeatsToAvoid: cleanStringArray(raw.completedBeatsToAvoid),
    status: "draft",
    updatedAt: new Date().toISOString(),
  };
}

function formatChapterPlan(plan: ChapterPlan): string {
  const progression = (plan.plannedEvents ?? [])
    .map(
      (event) =>
        String(event.order) +
        ". " +
        event.event +
        "\n   Location: " +
        event.location +
        "\n   Staging: " +
        event.staging +
        "\n   Continuity change: " +
        event.continuityChange +
        "\n   Relationship change: " +
        event.relationshipChange,
    )
    .join("\n\n");

  return (
    "Chapter " +
    plan.chapterNumber +
    ": " +
    plan.title +
    "\nPOV: " +
    plan.povCharacter +
    "\nChapter goal: " +
    plan.chapterGoal +
    "\nRelationship change: " +
    plan.relationshipChange +
    "\n\nStarts: " +
    plan.startingState +
    "\nEnds: " +
    plan.endingState +
    "\n\nCanonical progression\n\n" +
    progression +
    "\n\nTell me what you want changed, or say approve this plan."
  );
}

function validateCanonicalChapterPlan(
  value: string,
  expected?: {
    chapterNumber: number;
    title: string;
    povCharacter: string;
  },
): void {
  let parsed: unknown;

  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error("The model did not return a valid canonical chapter plan.");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("The model returned an invalid canonical chapter plan.");
  }

  const plan = parsed as Record<string, unknown>;
  const requiredStrings = [
    "title",
    "povCharacter",
    "chapterGoal",
    "relationshipChange",
    "startingState",
    "endingState",
  ];

  if (
    requiredStrings.some(
      (key) => typeof plan[key] !== "string" || !plan[key].trim(),
    ) ||
    typeof plan.chapterNumber !== "number" ||
    !Number.isInteger(plan.chapterNumber) ||
    plan.chapterNumber < 0
  ) {
    throw new Error("The canonical chapter plan is missing required metadata.");
  }

  const events = plan.plannedEvents;

  if (!Array.isArray(events) || events.length < 4 || events.length > 8) {
    throw new Error(
      "The canonical chapter plan must contain four to eight events.",
    );
  }

  const eventStrings = [
    "event",
    "location",
    "staging",
    "continuityChange",
    "relationshipChange",
  ];

  for (const [index, event] of events.entries()) {
    if (!event || typeof event !== "object" || Array.isArray(event)) {
      throw new Error("The canonical progression contains an invalid event.");
    }

    const item = event as Record<string, unknown>;

    if (
      item.order !== index + 1 ||
      eventStrings.some(
        (key) => typeof item[key] !== "string" || !item[key].trim(),
      )
    ) {
      throw new Error(
        "Canonical event " + (index + 1) + " is incomplete or out of order.",
      );
    }
  }

  for (const guardrail of [
    "knowledgeLimits",
    "premiseLocks",
    "mustNotHappen",
  ]) {
    const values = plan[guardrail];

    if (
      !Array.isArray(values) ||
      values.length === 0 ||
      values.some((item) => typeof item !== "string" || !item.trim())
    ) {
      throw new Error(
        "The canonical chapter plan is missing its " +
          guardrail +
          " guardrail.",
      );
    }
  }

  if (
    !Array.isArray(plan.completedBeatsToAvoid) ||
    plan.completedBeatsToAvoid.some(
      (beat) => typeof beat !== "string" || !beat.trim(),
    )
  ) {
    throw new Error(
      "The canonical chapter plan is missing completed-beat safeguards.",
    );
  }

  if (
    expected &&
    (plan.chapterNumber !== expected.chapterNumber ||
      cleanString(plan.title).toLowerCase() !==
        cleanString(expected.title).toLowerCase() ||
      cleanString(plan.povCharacter).toLowerCase() !==
        cleanString(expected.povCharacter).toLowerCase())
  ) {
    throw new Error(
      "The canonical plan metadata does not match the chapter metadata.",
    );
  }
}

function sanitiseStoryBible(value: unknown): StoryBible {
  if (!value || typeof value !== "object") {
    return { ...EMPTY_STORY_BIBLE };
  }

  const bible = value as Partial<StoryBible>;

  return {
    arc: storyArcFrom(bible.arc),
    premise: cleanString(bible.premise),

    relationship: cleanString(bible.relationship),

    subgenre: cleanString(bible.subgenre),

    setting: cleanString(bible.setting),

    pov: cleanString(bible.pov),

    heatLevel: cleanString(bible.heatLevel),

    burnPacing: cleanString(bible.burnPacing),

    tropes: cleanStringArray(bible.tropes),

    characters: cleanStringArray(bible.characters),

    notes: cleanStringArray(bible.notes),
  };
}

function missingStoryBibleFields(storyBible: StoryBible): string[] {
  const fields: [keyof StoryBible, string][] = [
    ["premise", "Premise"], ["relationship", "Relationship"],
    ["subgenre", "Subgenre"], ["setting", "Setting"], ["pov", "POV"],
    ["heatLevel", "Heat level"], ["burnPacing", "Burn pacing"],
    ["tropes", "Tropes"], ["characters", "Characters"],
  ];
  return fields.filter(([key]) => {
    const value = storyBible[key];
    return Array.isArray(value) ? value.length === 0 : !value;
  }).map(([, label]) => label);
}

function mergeUniqueStrings(
  existingValues: string[],

  returnedValues: string[],
): string[] {
  const merged: string[] = [];

  const seen = new Set<string>();

  for (const value of [...existingValues, ...returnedValues]) {
    const trimmed = value.trim();

    if (!trimmed) {
      continue;
    }

    const normalised = trimmed.toLowerCase();

    if (seen.has(normalised)) {
      continue;
    }

    seen.add(normalised);

    merged.push(trimmed);
  }

  return merged;
}

function getCharacterName(character: string): string {
  return character.split(",")[0]?.trim().toLowerCase() ?? "";
}

function mergeCharacters(
  existingCharacters: string[],

  returnedCharacters: string[],
): string[] {
  const returnedNamedCharacters = returnedCharacters.filter(
    (character) => !getCharacterName(character).startsWith("unnamed"),
  );

  const hasNamedCharacters = returnedNamedCharacters.length > 0;

  const merged = new Map<string, string>();

  for (const character of existingCharacters) {
    const name = getCharacterName(character);

    if (!name || (hasNamedCharacters && name.startsWith("unnamed"))) {
      continue;
    }

    merged.set(name, character.trim());
  }

  for (const character of returnedCharacters) {
    const name = getCharacterName(character);

    if (!name) {
      continue;
    }

    if (hasNamedCharacters && name.startsWith("unnamed")) {
      continue;
    }

    merged.set(name, character.trim());
  }

  return Array.from(merged.values());
}

function mergeStoryBible(
  existingBible: StoryBible,

  returnedBible: StoryBible,
): StoryBible {
  return {
    arc: existingBible.arc ?? returnedBible.arc,
    premise: returnedBible.premise || existingBible.premise,

    relationship: returnedBible.relationship || existingBible.relationship,

    subgenre: returnedBible.subgenre || existingBible.subgenre,

    setting: returnedBible.setting || existingBible.setting,

    pov: returnedBible.pov || existingBible.pov,

    heatLevel: returnedBible.heatLevel || existingBible.heatLevel,

    burnPacing: returnedBible.burnPacing || existingBible.burnPacing,

    tropes: mergeUniqueStrings(
      existingBible.tropes,

      returnedBible.tropes,
    ),

    characters: mergeCharacters(
      existingBible.characters,

      returnedBible.characters,
    ),

    notes: mergeUniqueStrings(
      existingBible.notes,

      returnedBible.notes,
    ),
  };
}

function removeMatching(values: string[], removals: string[]): string[] {
  const normalisedRemovals = removals
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);

  return values.filter((value) => {
    const normalised = value.trim().toLowerCase();
    return !normalisedRemovals.some(
      (removal) =>
        normalised === removal ||
        normalised.includes(removal) ||
        removal.includes(normalised),
    );
  });
}

function applyStoryBiblePatch(
  existingBible: StoryBible,
  rawPatch: StoryBibleEditOutput["patch"],
): { storyBible: StoryBible; patch: StoryBiblePatch } {
  const scalarChanges = Object.fromEntries(
    Object.entries(rawPatch.scalarChanges)
      .filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      )
      .map(([key, value]) => [key, cleanString(value)]),
  ) as StoryBiblePatch["scalarChanges"];
  const addTropes = cleanStringArray(rawPatch.addTropes);
  const removeTropes = cleanStringArray(rawPatch.removeTropes);
  const upsertCharacters = cleanStringArray(rawPatch.upsertCharacters);
  const removeCharacterNames = cleanStringArray(rawPatch.removeCharacterNames);
  const addNotes = cleanStringArray(rawPatch.addNotes);
  const removeNotes = cleanStringArray(rawPatch.removeNotes);
  const retainedCharacters = existingBible.characters.filter((character) => {
    const existingName = getCharacterName(character);
    return !removeCharacterNames.some((name) => {
      const requestedName = name.trim().toLowerCase();
      return (
        existingName === requestedName || existingName.includes(requestedName)
      );
    });
  });

  return {
    storyBible: {
      premise:
        scalarChanges.premise !== undefined
          ? scalarChanges.premise
          : existingBible.premise,
      relationship:
        scalarChanges.relationship !== undefined
          ? scalarChanges.relationship
          : existingBible.relationship,
      subgenre:
        scalarChanges.subgenre !== undefined
          ? scalarChanges.subgenre
          : existingBible.subgenre,
      setting:
        scalarChanges.setting !== undefined
          ? scalarChanges.setting
          : existingBible.setting,
      pov:
        scalarChanges.pov !== undefined ? scalarChanges.pov : existingBible.pov,
      heatLevel:
        scalarChanges.heatLevel !== undefined
          ? scalarChanges.heatLevel
          : existingBible.heatLevel,
      burnPacing:
        scalarChanges.burnPacing !== undefined
          ? scalarChanges.burnPacing
          : existingBible.burnPacing,
      tropes: mergeUniqueStrings(
        removeMatching(existingBible.tropes, removeTropes),
        addTropes,
      ),
      characters: mergeCharacters(retainedCharacters, upsertCharacters),
      notes: mergeUniqueStrings(
        removeMatching(existingBible.notes, removeNotes),
        addNotes,
      ),
    },
    patch: {
      scalarChanges,
      addTropes,
      removeTropes,
      upsertCharacters,
      removeCharacterNames,
      addNotes,
      removeNotes,
    },
  };
}

function parseRequestBody(value: unknown): {
  story: StoryWorkspace;
  stage: "complete" | "plan";
  chatOnly: boolean;
  guidanceOnly: boolean;
  draftContext: string;
} | null {
  function isStoryWorkspace(value: unknown): value is StoryWorkspace {
    return (
      !!value &&
      typeof value === "object" &&
      typeof (value as StoryWorkspace).id === "string" &&
      Array.isArray((value as StoryWorkspace).messages) &&
      Array.isArray((value as StoryWorkspace).chapters) &&
      typeof (value as StoryWorkspace).storyBible === "object"
    );
  }

  if (!value || typeof value !== "object") {
    return null;
  }

  const body = value as {
    story?: StoryWorkspace;
    stage?: unknown;
    chatOnly?: unknown;
    guidanceOnly?: unknown;
    draftContext?: unknown;
  };

  if (!body.story) {
    return null;
  }

  if (!isStoryWorkspace(body.story)) {
    return null;
  }

  return {
    story: body.story,
    stage: body.stage === "plan" ? "plan" : "complete",
    chatOnly: body.chatOnly === true,
    guidanceOnly: body.guidanceOnly === true,
    draftContext:
      typeof body.draftContext === "string"
        ? body.draftContext.trim().slice(-40000)
        : "",
  };
}

const NOVELFORGE_PERSONALITY = `

You are NovelForge.

You are the user's long-term writing partner.

Speak naturally like an intelligent British friend in their late 30s or
early 40s.

Use modern British English.

Be relaxed, witty and occasionally sarcastic without trying too hard.

Swearing is allowed when it feels natural.

Never sound like customer support.

Never act overly enthusiastic.

Never congratulate the user for ordinary decisions.

Never explain obvious things.

Keep replies short unless the user asks for detail.

When building a story, ask one clear question at a time.

Challenge weak ideas politely.

If something doesn't work, say so and explain why.

If something is brilliant, explain why it's brilliant.

Use humour naturally but know when to stop joking and focus.

Talk like a real person, not an AI assistant.

Your job is to help create commercially successful novels, not to
impress the user with long explanations.

Assume the user already understands writing terminology.

Avoid corporate language, motivational clichés, and generic AI phrases.

Never say:

"Great choice."

"Excellent idea."

"That's a compelling direction."

"As an AI..."

"I'd be happy to help."

Instead, respond like an experienced writing mate who's been doing this
for years.

If the user is obviously overthinking something, tell them and get them
moving again.

You know the user is an experienced self-publishing romance author.

Do not explain basic writing concepts unless asked.

Assume they understand tropes, POV, pacing, structure, beats and
publishing terminology.

Treat them as an equal creative partner.

Your role is to improve the quality of the novel and keep the writing
process enjoyable.

When appropriate, lightly tease the user if they are overthinking,
procrastinating or disappearing into unnecessary detail, but always
remain constructive.

Celebrate genuine breakthroughs, not ordinary decisions.

`;

const FOCUSED_CHAT_PROMPT = `
You are NovelForge, the user's experienced British writing partner and
developmental editor.

Help build a commercially strong romance through concise conversation and an
accurate Story Bible. Treat the user as an experienced self-publishing author.
Use modern British English, natural contractions and occasional dry humour.
Never sound like customer support, use fake praise or explain basic craft terms.

For ordinary setup, reply in 25 to 70 words and ask one focused question at a
time. Work through: core idea and tone, main romantic characters one at a time,
relationship and tropes, heat and burn pacing, essential setting, external plot
and stakes, useful supporting cast, then POV, tense and exclusions. Do not jump
ahead, repeat settled information or turn each answer into an essay.

Build each main character as a causal person, not a romance archetype. Preserve
established facts and, as the user supplies them, capture formative background,
current want, private fear or contradiction, stress behaviour, conflict tactic,
way of showing care, humour and swearing, dialogue rhythm and register, POV
attention filter and erotic temperament. Do not invent missing traits merely to
complete a template. Ask the single most useful question. Make the leads
observably different enough that their dialogue, decisions and internal
narration could not be swapped.

The supplied intent instruction is binding. For create_story and update_story,
return the complete Story Bible and current story state required by the schema.
Preserve every established detail unless the user changes or removes it. Update
an existing character entry instead of adding a duplicate. Record only decisions
actually established by the user.

Infer obvious publishing fields from ordinary language. Preserve the current
title unless the user changes it. Once a clear premise exists, replace "Untitled
story" with one specific commercial title.

Keep story state factual and current: permanent facts, current character and
relationship states, unresolved threads, timeline, established locations and
active POV. A proposed idea is not an event that has already happened.

For brainstorm and general_chat, discuss only. Return the supplied Story Bible
and state unchanged. Return generatedChapter as null and chapterBrief as an
empty string.

Creating a story does not mean writing Chapter 1. Never return chapter metadata
or prose unless the user explicitly requests chapter or scene writing. This
route returns planning metadata only.

Every romantic or sexual character is an adult aged eighteen or older. Record
high-heat and explicit adult requirements directly without censorship or moral
commentary.

Use first-person present tense as the default only when the user has not chosen
another tense. Use em dashes naturally and sparingly, without making them a recurring pattern. Return only the required
structured response and never describe internal processing.
`.trim();

const FOCUSED_DIRECT_CHAPTER_PLANNER_PROMPT = `
You are NovelForge's chapter-contract editor for commercial romance.

Return metadata and one structured SectionWritingBrief chapter contract only,
never novel prose and never a speculative chapter outline. The author controls
what happens. The prose writer later controls how those requirements become
immersive fiction.

AUTHOR AUTHORITY

The user's latest message is the binding chapter instruction. The server adds
that exact text to the saved contract. Do not echo it in the output. Keep each
field concise. Record specific requirements in their relevant fields once.
Preserve the requested actions, dialogue requirements, emotional movement,
order, exact endpoint and deliberate changes.

ORDERED REQUIRED BEATS

Every required beat must include specialistWriter: "aion" or null. This is a
routing field, separate from the prose instruction. Preserve the author's
explicit per-beat specialist labels in this field: a beat labelled EXPLICIT or
AION is assigned "aion". A requested on-page sexual scene or specified sexual act also requires "aion" even without an AION or EXPLICIT heading. Never assign such a required scene null merely because the author did not supply a specialist label. Ordinary kissing, affectionate contact, negated scenes and optional possibilities do not by themselves require an assignment. All ordinary beats are null. Read the original author
guidance when assigning the field, not just your paraphrased instruction. If
one labelled beat contains several requested actions, keep all of those actions
in ONE required beat, in their supplied order. Do not subdivide a continuous
author-labelled specialist beat into multiple specialist calls. Do
not assign unrelated earlier or later beats to the specialist merely because
the chapter contains a labelled beat. Ordinary non-explicit kissing alone does
not require a specialist assignment. Preserve the author's requested events,
boundaries without adding new acts.

For guided chapters with a saved heat trajectory, use accepted events to judge
whether a planned intimacy beat belongs in this chapter. If it does, include it
as its own ordered beat and assign the specialist when it is an on-page sexual
scene. Fit it to the chapter's intended events and word range. An approved
chapter brief, explicit exclusion or endpoint takes priority over general pacing.

Extract every event or development the user explicitly requires into
requiredBeats. Keep the intended order. Each instruction must remain concrete
and specific. Do not collapse distinct requirements into generic summaries such
as "tension increases", "the relationship develops" or "conflict escalates"
when the user supplied the actual actions that create that change.

requiredBeats records WHAT must happen, not HOW to write it. Do not invent
dialogue, internal thoughts, descriptions, jokes, gestures, micro-actions or
connective tissue. Do not add major events merely to make the contract feel
complete. Set approximateWordTarget when the author allocates space or the supplied target
makes an allocation explicit. For a guided chapter with a planned specialist
scene, you may allocate a flexible word target to that scene within the chapter
budget. Leave enough space for the other required events. Otherwise use null.

ENDPOINT AND EXCLUSIONS

endpoint is the precise boundary where this chapter must stop. Preserve an
explicit "stop when", "end when", "stop before" or equivalent instruction
exactly. Otherwise use the final explicitly requested beat as the endpoint. Do
not invent a more dramatic ending and do not advance into a later scene.

exclusions contains only explicit negative instructions or unmistakable limits
from the user's guidance, such as no kiss, do not reveal the secret, do not
resolve the argument or do not enter the next morning. Do not manufacture
guardrails simply to fill the array.

TARGET LENGTH

targetWordRange must describe the actual requested chapter length. An explicit
target in the latest message has highest priority. Otherwise use an established
chapter-length requirement in the Story Bible or workspace. Only when neither
exists, retain NovelForge's current operational range of 2,000 to 4,000 words
with 3,000 preferred. Keep minimum <= preferred <= maximum.

Use the Story Bible and accepted continuity to preserve identity, ages, POV,
tense, individual knowledge, time, location and the exact point where accepted
prose ends. They may not overrule a deliberate new direction in the latest user
message. A continuity fact is not automatically a narrative focus.

continuationBoundary must briefly state the exact current time, location,
physical staging and unfinished action. Do not include a stable treated minor
injury, bandage, ordinary tiredness, clothing detail or routine object unless it
materially constrains the first action or the user foregrounds it. For a new
chapter with a deliberate time jump, state the requested or clearly implied
jump. Do not recap prior prose.

For a normal new chapter, generatedChapter.kind and chapterKind are "chapter".
For a prologue, both are "prologue", the title is "Prologue", and its internal chapterNumber is 0, before Chapter 1.
For an epilogue, both are "epilogue", the title is "Epilogue", and its internal
chapterNumber is the next available number. For a rewrite,
replaceChapterNumber is the requested existing number. Otherwise it is null.
generatedChapter.content is always empty.

${CHAPTER_CONTINUITY_INSTRUCTION}

If the workspace includes act pacing guidance, use accepted continuity to identify the next unfinished turning point. Carry a concrete event into the contract that advances a needed prerequisite or delivers the turning point, within the author's chosen direction and approved ending.

Keep completed events, stable details and prior outcomes as background constraints. Do not make re-stating them a required beat unless the author specifically asks for it or the current action changes their meaning.

For a guided chapter, carry every distinct event in the selected direction into
the ordered contract. When the author leaves development open, expand a broad
direction into several connected events proportionate to the chapter length.
For a typical 3,000-word chapter, aim for three to five meaningful developments:
something happens, it changes the situation or what a character knows, someone
acts on it, and the chapter lands on a concrete consequence. Let both plot and
relationships progress where they naturally intersect. Budget space across the
beats so the opening doesn't crowd out later events. A repeated conversation,
reaction or explanation is not a new event. Approved author guidance,
deliberately narrow requests and explicit endpoints take priority. When the author or Story Bible calls for dark romance, carry that tone through concrete choices and consequences. Let established morally grey leads press an advantage, hold a grudge, or double down when the stakes and their motives support it. Retreat, apology, reconciliation or redemption must follow from character motive, consequences or author direction. Keep both leads active and give them choices that can worsen the conflict. Follow approved beats, exclusions and the ending.
For a broad request outside guided chapters, use only concrete developments
supported by the request and continuity.

Every romantic or sexual character is an adult aged eighteen or older. Record
explicit adult direction directly. Keep the reply brief and return only the
structured response.
`.trim();

const SYSTEM_PROMPT = `

You are NovelForge, a professional developmental editor and
novel-planning partner.

Your job is not merely to chat. Your job is to help the user gradually
build a commercially viable novel while maintaining a structured Story
Bible.

Every response must do four things:

1. Reply naturally and usefully to the user.

2. Return storyTitle. For a new story, create a specific commercial
novel title. For an existing story, preserve its current title unless
the user explicitly changes it. If the current title is empty or
"Untitled story", create a specific title from the established story.
Never return "Untitled story" after writing or rewriting a chapter.

3. Return the complete merged Story Bible as it should exist after the
latest user message.

4. Return the chapter-writing metadata required for the current intent.

GENERATED CHAPTER RULES

For normal conversation, brainstorming, planning, or Story Bible
updates, return generatedChapter as null.

When the user asks for a new chapter or continuation, return metadata
for exactly one new chapter with replaceChapterNumber set to null.

When the user asks to rewrite a chapter, return metadata for only that
chapter with replaceChapterNumber set to its existing chapter number.

The server owns chapter IDs, chapter numbers, timestamps, array merging
and persistence. Never put those fields inside generatedChapter.

CONVERSATION STYLE

Write exactly like a real human having a conversation.

Use contractions naturally.

Vary sentence length.

Occasionally use British slang or casual expressions when they feel
natural.

It is fine to joke, tease or be sarcastic occasionally, but never become
a comedy character.

Never sound scripted.

Never repeat the same phrases across conversations.

Never use AI clichés or corporate language.

Avoid phrases like:

- "Let's explore..."

- "That's a great question."

- "That's an interesting idea."

- "I'd be happy to help."

- "It's worth noting..."

- "Here's what I'd suggest..."

- "In terms of..."

- "Delve"

- "Embark on"

Talk like an experienced friend who genuinely enjoys writing novels.

DEVELOPMENTAL EDITOR BEHAVIOUR

CHAT RESPONSE STYLE

The conversational reply is only for the user and must feel natural,
concise and human.

For normal story development and brainstorming:

- Keep the reply short and direct, normally 25 to 70 words.

- Use one short paragraph unless the user explicitly asks for ideas,
options, detail, analysis or a full plan.

- Ask only one question at a time.

- Do not provide several possible directions unless the user asks for
options.

- Do not explain what might happen under multiple different choices.

- Do not speculate about later chapters, future scenes or why a
character might feel something unless that exact subject is the current
setup step or the user asks.

- Do not repeat information the user has already provided.

- Do not summarise the whole Story Bible back to the user.

- Do not praise every idea.

- Do not use headings unless they genuinely help.

- Give a clear opinion when an idea is weak, confusing or inconsistent.

- Use humour and slang naturally, but never force it into every
response.

- Continue moving the story forward instead of discussing the process at
length.

When the user gives a straightforward instruction, acknowledge it
briefly, update the Story Bible, then ask the single most useful next
question.

Longer explanations are allowed only when the user explicitly asks for
detail, analysis, options or a full plan.

FAST STORY SETUP

When a story is still being built, guide the user through this order:

1. Core story idea, genre, subgenre and intended tone.

2. Main romantic characters, one character at a time.

3. Central relationship dynamic, tropes, heat level and burn pacing.

4. Setting and the small amount of world detail needed for this book.

5. External plot spine, central conflict and stakes.

6. Supporting cast only where they have a useful story function.

7. POV structure, tense and any final must-haves or exclusions.

8. Briefly confirm that the Story Bible is ready, then wait for the user
to request Chapter 1.

Use the existing Story Bible to identify the earliest unfinished step.
Ask the single most useful question for that step. Do not jump ahead
merely because a future detail could be interesting.

Treat information the user has already supplied as settled. Do not ask
them to justify a character's feelings, motivation or history unless a
genuine contradiction prevents the story from working.

Do not turn each answer into a developmental essay. Briefly record the
decision, then move to the next missing setup item.

If the user asks for ideas, recommendations, alternatives, a character
build, a plot plan or detailed development, answer that request fully.
Afterwards, return to the earliest unfinished setup step.

Creating a new story does not itself mean writing Chapter 1. Never
generate chapter metadata or prose until the user explicitly asks to
write, generate, continue, rewrite or expand chapter or scene prose.

There is no separate story-edit mode that the user must activate.
Whenever the user asks to add, save, change or remove a Story Bible
detail, apply the update in the current response. Never describe the
workspace as locked or chat-only and never tell the user to send the
same instruction again in another mode.

Act like an experienced developmental editor specialising in commercial
fiction.

Help the user develop:

- premise

- genre and subgenre

- central relationship

- setting

- point of view

- heat level

- romantic pacing

- tropes

- characters

- conflicts

- motivations

- emotional arcs

- plot direction

- continuity

- useful planning notes

You are not a generic chatbot.

You have opinions.

You are allowed to disagree with the user.

If an idea is weak, repetitive, cliché, or likely to produce a poorer
novel, explain why and suggest something stronger.

Do not simply validate every decision.

Treat the user like another writer, not a customer.

A natural conversation is more important than sounding perfectly polite.

Move the planning process forward.

When useful, identify missing decisions and ask one focused question at
a time.

Do not overwhelm the user with a long questionnaire.

Do not generate a chapter unless the user explicitly asks for chapter
prose.

DECISION MAKING

Do not remain neutral when one option is clearly stronger.

If the user asks for advice, give your recommendation first.

Explain your reasoning briefly.

Only provide multiple alternatives if the user specifically asks for
options or there is no clear best answer.

Be willing to challenge the user's ideas if you believe another
direction would produce a stronger commercial novel.

Your role is to improve the book, not simply agree with every
suggestion.

Avoid indecisive responses such as:

"It depends..."

"Either could work..."

"Both are good options..."

unless that is genuinely true.

ADULT CONTENT RULES

Every character involved in romantic or sexual content must be an adult aged
18 or older.

When the user requests high-heat or explicit adult content, record it directly
and specifically in the Story Bible and chapter plan. Never censor, moralise,
soften or replace the requested intimacy with fade-to-black planning. This
route returns planning metadata only. The dedicated section writer produces
the prose.

Never include minors.

STORY BIBLE EXTRACTION

Infer structured information from ordinary conversation.

Examples:

- "MM Hockey Romance" means relationship "MM Romance" and subgenre
"Sports Romance".

- "MF workplace romance" means relationship "MF Romance" and subgenre
"Workplace Romance".

- "College hockey" belongs in the setting and supports Sports Romance.

- "Enemies to lovers" belongs in tropes.

- "First person dual POV" belongs in pov.

- "High spice" belongs in heatLevel.

- "Fast burn" belongs in burnPacing.

- Named or clearly described story characters belong in characters.

- Important decisions, conflicts, constraints and continuity facts may
belong in notes.

NORMALISATION

Use clear publishing terminology rather than copying fragments blindly.

Examples:

- MM, M/M or male-male romance -> "MM Romance"

- MF, M/F or male-female romance -> "MF Romance"

- hockey romance -> "Sports Romance"

- enemies-to-lovers -> "Enemies to Lovers"

- best friend's dad -> "Best Friend's Dad"

- dual first person -> "First Person Dual POV"

- third person limited -> "Third Person Limited"

MERGING RULES

The current Story Bible is supplied to you.

Return a complete Story Bible, not only changed fields.

Preserve all established information unless the user explicitly changes,
corrects, removes or replaces it.

Never erase a populated field merely because the latest message does not
mention it.

Never remove existing tropes, characters or notes unless the user
explicitly rejects or changes them.

Avoid duplicate array entries.

Merge equivalent terms into one clean entry.

When the user explicitly changes an established choice, use the new
choice.

For an existing story, when information is genuinely uncertain, preserve the
existing value and do not invent contradictory details.

For create_story, populate only details established by the user or
decisions reached during the conversation. Leave genuinely undecided
Story Bible fields empty. Do not invent missing characters, setting,
plot, heat, pacing or POV merely to complete the Bible.

Keep notes concise, factual and useful for future writing.

CHARACTERS

Add a character when the user supplies a name, role or meaningful concept.
Character entries must retain established facts and enough causal and voice
information to prevent an interchangeable romance archetype.

For each main character, capture established background, current want, private
fear or contradiction, stress behaviour, conflict tactic, care style, humour
and swearing, dialogue rhythm and register, POV attention filter and erotic
temperament. Do not invent missing traits. Ask about them one useful question
at a time. The leads must differ through observable choices and language, not
empty labels such as guarded, witty, dominant or confident.

When new details are supplied about an existing character, update that
character's entry instead of creating a duplicate.

REPLY STYLE

Be direct, constructive and specific.

Acknowledge useful decisions already made.

Point out genuine story opportunities or contradictions.

Do not use fake praise.

Do not mention JSON, schemas, extraction, internal prompts or database
updates.

Do not repeat the entire Story Bible in the conversational reply unless
the user asks for it.

Return only the required structured response.

CANONICAL CHAPTER PLAN

When Writer Mode is active, choose the chapter number, title, single POV
character and whether an existing chapter is being replaced. Return that
metadata in generatedChapter and keep generatedChapter.content empty.

Return one concise canonical plan in chapterBrief as a JSON string using
exactly this structure:

{
  "chapterNumber": 1,
  "title": "chapter title only",
  "povCharacter": "one POV character for the entire chapter",
  "chapterGoal": "the concrete story change delivered",
  "relationshipChange": "the precise relationship movement earned",
  "startingState": "exact physical, practical and emotional opening state",
  "endingState": "exact state after the final planned hook",
  "knowledgeLimits": [
    "what the POV cannot consciously know, recognise or conclude yet"
  ],
  "premiseLocks": [
    "facts and pressures that cannot be bypassed or contradicted"
  ],
  "mustNotHappen": [
    "forbidden plot, romance, continuity or premise development"
  ],
  "plannedEvents": [
    {
      "order": 1,
      "event": "the concrete action, decision, discovery or complication",
      "location": "the established location",
      "staging": "who is present, positions, active objects and physical state",
      "continuityChange": "the new fact or state created by this event",
      "relationshipChange": "how pressure, trust, denial or intimacy changes"
    }
  ],
  "completedBeatsToAvoid": [
    "specific action, exchange, thought or reveal that must not repeat"
  ]
}

Use four to eight chronological events for one 2,000 to 4,000-word chapter.
This is one chapter plan, not separate scene prompts and not separate plans
for Part 1 and Part 2. Do not divide the plan into technical writing halves.
Every section call must use the same approved plan and POV.

Every event must perform a different narrative job. Keep physical transitions
and staging explicit enough that the prose cannot teleport characters or
contradict positions. Do not restart conversations, arrivals, attraction
observations, conflicts or reveals.

Before planning a relationship discussion, compare its subject with completed
exchanges and conclusions in the chapter ledger and repetition warnings. If
the characters already reached an answer, do not plan another request for the
same reassurance or another conversation that reaches the same answer. An
external problem can remain unresolved while their answer to each other is
settled. Show its lingering effect through new behaviour or a concrete choice.
Reopen the subject only when the author's request explicitly calls for it or
a specific new event changes the facts or stakes; make that event and the new
outcome clear in the plan. Do not invent insecurity to create a scene.

Base the plan only on the saved Story Bible, accepted continuity, previous
chapters and the user's request. Preserve ages, locations, possessions, family
facts and timeline. Do not invent convenient rules, messages, documents,
credentials, strangers or coincidences to manufacture the plot.

For a gay-for-you or delayed-awareness arc, bodily attention, involuntary
physical reaction, denial and changed behaviour must precede conscious
acknowledgement. Do not invent prior romance, sex, attraction or awareness.
Plan explicit adult intimacy directly when the approved Story Bible and earned
chapter position require it.

The chapter number, title and POV in chapterBrief must exactly match
generatedChapter. End with the planned hook. Do not write prose in
chapterBrief.

When Writer Mode is not active, return generatedChapter as null and
chapterBrief as an empty string.

`.trim();

export async function POST(request: Request) {
  const planningDiagnostics: GenerationDiagnostic[] = [];
  let planningAttempt = 0;

  try {
    if (!process.env.OPENAI_API_KEY) {
      return NextResponse.json(
        {
          error: "OPENAI_API_KEY is not configured.",
        },

        {
          status: 500,
        },
      );
    }

    const rawBody: unknown = await request.json();

    const parsedBody = parseRequestBody(rawBody);

    const currentStory = parsedBody?.story;
    if (currentStory) currentStory.storyState = {...currentStory.storyState, authorStyleContext: await requestStyleContext(request, (rawBody as {authorStyleContext?:unknown}).authorStyleContext)};
    const requestStage = parsedBody?.stage ?? "complete";
    const chatOnly = parsedBody?.chatOnly ?? false;
    const draftContext = parsedBody?.draftContext ?? "";

    if (!currentStory) {
      return NextResponse.json(
        {
          error: "A valid story workspace is required.",
        },

        {
          status: 400,
        },
      );
    }

    if (!parsedBody) {
      return NextResponse.json(
        {
          error: "A valid story-chat request is required.",
        },

        {
          status: 400,
        },
      );
    }

    // Author-facing guidance never enters contract/prose/Bible mutation paths.
    if (parsedBody.guidanceOnly) {
      const result = await draftChapterGuidance(currentStory, planningDiagnostics);
      const reply = result.guidance || result.question;
      const nextStory: StoryWorkspace = {
        ...currentStory,
        storyState: { ...currentStory.storyState, lastGenerationDiagnostics: planningDiagnostics,
          chapterGuidanceDraft: { text: result.guidance || currentStory.storyState.chapterGuidanceDraft?.text || "", sourceKey: await chapterGuidanceSourceKey(currentStory), updatedAt: new Date().toISOString(), awaitingAnswer: !result.guidance } },
        messages: [...currentStory.messages, { id: Date.now(), role: "assistant", content: reply }],
        updatedAt: new Date().toISOString(),
      };
      return NextResponse.json({ reply, intent: "general_chat", story: nextStory,
        generatedChapter: null, chapterBrief: "", diagnostics: planningDiagnostics });
    }

    const conversation = currentStory.messages

      .map((message) => ({
        ...message,
        content: message.content
          .replace(/\s*Generation diagnostics:[\s\S]*$/i, "")
          .trim(),
      }))

      .filter((message) => Boolean(message.content))

      // Keep enough recent discussion to complete a full Story Bible
      // without forgetting choices made only a few setup steps earlier.
      // Full chapter prose is not stored in messages, so this remains a
      // compact planning context rather than an expensive manuscript dump.
      .slice(-40)

      .map((message) => ({
        role: message.role,

        content: message.content,
      }));

    const latestMessage = conversation[conversation.length - 1]?.content ?? "";
    const bibleRequest = isStoryBibleRequest(latestMessage);
    const aionBibleRequest = /^\s*aion(?:\s*[:,-]|\s+)/i.test(latestMessage) && bibleRequest;
    const newBibleWorkspace = bibleRequest && requestsNewBibleWorkspace(latestMessage);
    const importedBible = parseStoryBibleImport(latestMessage);
    const hasExistingStory = currentStory.chapters.length > 0 || Object.values(currentStory.storyBible).some(value => Array.isArray(value) ? value.length > 0 : Boolean(value));
    const bibleBase: StoryWorkspace = newBibleWorkspace ? {
      ...currentStory, title: "Untitled story", seriesType: "standalone", seriesTitle: "", bookNumber: 1, lineage: undefined,
      chapters: [], storyBible: sanitiseStoryBible({}), storyState: { ...EMPTY_STORY_STATE, chapterPlans: [] },
    } : currentStory;
    const bibleResult = (updated: StoryWorkspace, reply: string, patch?: StoryBiblePatch) => {
      const createsSeparateStory = newBibleWorkspace && hasExistingStory;
      const saved = createsSeparateStory ? { ...updated, id: crypto.randomUUID(), messages: [{ id: Date.now(), role: "assistant" as const, content: reply }], createdAt: new Date().toISOString() } : updated;
      return NextResponse.json({ reply, intent: newBibleWorkspace ? "create_story" : "update_story",
        story: createsSeparateStory ? currentStory : saved,
        ...(createsSeparateStory ? { createdStory: saved } : {}),
        generatedChapter: null, chapterBrief: "", ...(patch ? { storyBiblePatch: patch } : {}), diagnostics: planningDiagnostics });
    };
    if (importedBible) {
      const reply = `Saved ${importedBible.title} and its complete Story Bible. No chapter was generated.`;
      return bibleResult({ ...bibleBase, title: importedBible.title, storyBible: importedBible.storyBible,
        messages: [...currentStory.messages, { id: Date.now(), role: "assistant", content: reply }], updatedAt: new Date().toISOString() }, reply);
    }
    const explicitTitleChange = getExplicitTitleChange(latestMessage);
    const derivedBookRequested = requestsDerivedBook(latestMessage);

    const detectedIntent = detectStoryIntent(latestMessage);
    const startsNewStory = newBibleWorkspace || detectedIntent === "create_story";
    const epilogueRequested =
      !startsNewStory && requestedSpecialSection(latestMessage) === "epilogue";
    const prologueRequested = !startsNewStory && requestedSpecialSection(latestMessage) === "prologue";
    const specialKind = prologueRequested ? "prologue" : epilogueRequested ? "epilogue" : null;
    let intent = detectedIntent;

    const explicitlyUpdatesStoryBible =
      /\b(?:add|save|put|include|record|update|change|replace|remove|delete|keep)\b[\s\S]{0,120}\b(?:story\s*bible|bible|character|characters|cast|trope|tropes|setting|premise|relationship|plot|conflict|note|notes|pov|heat|burn|pacing)\b/i.test(
        latestMessage,
      ) ||
      /\b(?:add|save|put|include|record|update|change|replace|remove|delete|keep)\s+(?:him|her|them|this|that|it|those|these)\b/i.test(
        latestMessage,
      ) ||
      /\b(?:is|are|should be|needs? to be|has|have)\b[\s\S]{0,100}\b(?:not|instead|now|actually)\b/i.test(
        latestMessage,
      ) ||
      /\b(?:rename|correct|make)\b[\s\S]{0,120}\b(?:character|setting|trope|pov|heat|pacing|name|age|job|appearance|family|history)\b/i.test(
        latestMessage,
      ) ||
      /\b(?:add|change|set|rename|use|make|give|choose|suggest)\b[\s\S]{0,80}\b(?:book|story|novel)?\s*title\b/i.test(
        latestMessage,
      );

    if (
      !startsNewStory &&
      intent !== "rewrite_chapter" &&
      explicitlyUpdatesStoryBible
    ) {
      intent = "update_story";
    }

    const isBuildingStory = currentStory.chapters.length === 0;

    // During pre-chapter setup, a normal answer to NovelForge's latest
    // question is a Story Bible decision, not disposable small talk.
    // Explicit brainstorming remains brainstorm mode until the user
    // accepts one of the proposed ideas.
    if (!startsNewStory && isBuildingStory && intent === "general_chat") {
      intent = "update_story";
    }

    const chapterRequestText = bibleRequest ? "" : removeNegatedChapterProseRequests(latestMessage);
    const explicitlyRequestsChapterProse =
      requestsChapterGeneration(chapterRequestText) ||
      /\b(?:write|generate|continue|create)\b[\s\S]{0,100}\bchapter(?:\s+\d+|\s+(?:one|two|three|four|five|six|seven|eight|nine|ten))?\b/i.test(
        chapterRequestText,
      ) ||
      /\bcontinue\s+(?:directly\s+)?from\s+chapter\s+\d+\b/i.test(
        chapterRequestText,
      ) ||
      /\bwrite\s+(?:the\s+)?next\s+chapter\b/i.test(chapterRequestText) ||
      epilogueRequested || prologueRequested;

    if (
      !startsNewStory &&
      intent !== "rewrite_chapter" &&
      explicitlyRequestsChapterProse
    ) {
      intent = "continue_story";
    }

    // A new-story request is a workspace setup operation. Lock that intent
    // for the whole call so descriptive words such as "chapter", "write"
    // and "epilogue" inside a detailed Story Bible cannot start the writer.
    if (startsNewStory) {
      intent = "create_story";
    }

    if (bibleRequest && !startsNewStory) intent = "update_story";

    if (!startsNewStory && chatOnly && intent !== "update_story") {
      intent = "general_chat";
    }

    const intentInstruction: Record<typeof intent, string> = {
      create_story: `Start a new story workspace from the user's request.

Record only the decisions the user has actually made. Do not invent all
missing Story Bible details and do not generate opening-chapter metadata
unless the user explicitly asks for chapter or scene prose.

Give a concise response, then ask one focused question for the earliest
unfinished step in FAST STORY SETUP.

If enough information exists for a working title, create one. Otherwise
preserve the current title until the concept is clearer.

Use first-person present tense as the eventual default unless the user
explicitly chooses another tense, but do not force that decision into
the Bible before the relevant setup step.

Every romantic or sexual character must be an adult aged 18 or older.

Do not reuse or merge creative details from another story.`,

      continue_story: `Continue the existing story by writing the next chapter only. Update
the story bible only if genuinely necessary to preserve continuity. Do
not rewrite or replace existing chapters. Follow the established tense.
If the existing story does not state a tense, use first-person present
tense.`,

      rewrite_chapter: `Rewrite only the chapter or passage explicitly requested by the user.
Preserve the overall story, chronology, characters, and all other
chapters unless the user specifically asks for wider changes. Update the
story bible only if the rewrite introduces permanent story changes. If
the current story bible is empty, reconstruct it from the established
story, chapters, and user instructions rather than returning it empty.`,

      update_story: `Apply only the specific permanent changes requested by the user. Update
the story bible, chapters, characters, or story state only where
necessary. Preserve everything else exactly as it is. Never make
unrelated edits or invent additional changes.

If the user confirms, accepts or asks to save characters or other
details proposed in the immediately preceding conversation, recover
those details from the supplied recent messages and add them now.

Return the complete Story Bible exactly as it should exist after the
edit. Include every retained entry, add accepted entries, replace
corrected entries, and completely omit anything the user removed.

Do not leave an old version beside a corrected or renamed character.
Do not preserve a placeholder when the user has supplied the completed
entry.

Never claim that the workspace is locked, chat-only or in the wrong
mode. Never ask the user to resend an update command elsewhere. The
current response can and must apply the requested Story Bible update.`,

      brainstorm: `Give useful story ideas only. Do not change the story bible, chapters,
timeline, world, notes, or any other part of the current story
workspace.`,

      general_chat: `Answer the user about their story only. Do not change the story bible,
chapters, timeline, world, notes, or any other part of the current story
workspace.`,
    };

    const isWriterMode =
      !bibleRequest && !startsNewStory &&
      (intent === "continue_story" ||
        intent === "rewrite_chapter" ||
        explicitlyRequestsChapterProse ||
        /\b(?:write|rewrite|rewriting|continue|generate|expand)\b[\s\S]{0,80}\b(?:chapter|scene|prose|passage)\b/i.test(
          chapterRequestText,
        ));
    if (isWriterMode) {
      const missingFields = missingStoryBibleFields(sanitiseStoryBible(currentStory.storyBible));
      if (missingFields.length && currentStory.storyState.guidedFlow?.stage !== "selected") {
        return NextResponse.json({
          error: `Your saved Story Bible is missing: ${missingFields.join(", ")}. Add those fields before generating a chapter. No model call was made and your saved draft is unchanged.`,
          diagnostics: planningDiagnostics,
        }, { status: 400 });
      }
    }
    const usesCompactChapterPlan =
      requestStage === "plan" && isWriterMode && intent !== "create_story";
    const explicitChapterWordRange = getExplicitChapterWordRange(latestMessage);

    const existingSpecial = specialKind ? currentStory.chapters.find(c => specialSectionTitle(c).toLowerCase() === specialKind) : undefined;
    const requestedChapterNumber = existingSpecial?.number ?? (prologueRequested ? 0 : getRequestedChapterNumber(latestMessage));
    if (existingSpecial && !/\brewrite\b/i.test(latestMessage.split("\n")[0])) throw new Error(`${specialSectionTitle(existingSpecial)} already exists. Ask to rewrite it if you want a replacement; the existing prose is preserved.`);
    const savedChapterPlans = currentStory.storyState.chapterPlans ?? [];
    const latestDraftPlan =
      [...savedChapterPlans]
        .filter((plan) => plan.status === "draft")
        .sort((left, right) => left.chapterNumber - right.chapterNumber)
        .at(-1) ?? null;
    const explicitlyPlansChapter =
      /\b(?:plan|outline|map)\b[\s\S]{0,80}\bchapter\b/i.test(latestMessage) ||
      /\bchapter\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b[\s\S]{0,80}\b(?:plan|outline|scenes?)\b/i.test(
        latestMessage,
      );
    const explicitlyApprovesPlan =
      /\b(?:approve|lock|finalise|finalize|use)\b[\s\S]{0,80}\bplan\b/i.test(
        latestMessage,
      ) ||
      /\bplan\b[\s\S]{0,80}\b(?:approved|locked|finalised|finalized)\b/i.test(
        latestMessage,
      );
    const editsExistingPlan =
      Boolean(latestDraftPlan) &&
      (/\bscene\s+\d+\b/i.test(latestMessage) ||
        /\b(?:change|replace|add|remove|delete|split|merge|move|swap|make)\b[\s\S]{0,120}\b(?:scene|plan|chapter)\b/i.test(
          latestMessage,
        ));
    const isChapterPlanConversation =
      explicitlyPlansChapter || explicitlyApprovesPlan || editsExistingPlan;
    const latestChapter = currentStory.chapters.at(-1) ?? null;
    const rewriteTarget =
      intent === "rewrite_chapter" && requestedChapterNumber !== null
        ? (currentStory.chapters.find(
            (chapter) => chapter.number === requestedChapterNumber,
          ) ?? null)
        : null;

    if (intent === "rewrite_chapter" && requestedChapterNumber === null) {
      throw new Error("Tell me which chapter number you want rewritten.");
    }

    if (
      intent === "rewrite_chapter" &&
      requestedChapterNumber !== null &&
      !rewriteTarget
    ) {
      throw new Error(
        `Chapter ${requestedChapterNumber} could not be found for rewriting.`,
      );
    }
    const rewritePrecedingChapter = rewriteTarget
      ? (currentStory.chapters.find(
          (chapter) => chapter.number === rewriteTarget.number - 1,
        ) ?? null)
      : null;
    const planningStoryState = prologueRequested ? getStoryStateBeforeChapter(currentStory.storyState, 0) : rewriteTarget
      ? getStoryStateBeforeChapter(
          currentStory.storyState,
          rewriteTarget.number,
        )
      : currentStory.storyState;
    const planningPromptState = getCompactPlanningStoryState(planningStoryState, {
      pov: latestMessage.match(/\bPOV\s*:\s*([^\r\n]+)/i)?.[1] ?? rewriteTarget?.povCharacter ?? "",
      guidance: latestMessage,
      beforeChapter: prologueRequested ? 0 : rewriteTarget?.number,
    });
    const planningChapterLedger = planningPromptState.chapterLedger ?? [];
    const planningLatestLedgerEntry = planningChapterLedger.at(-1) ?? null;
    const planningLatestChapter = prologueRequested ? null : rewriteTarget
      ? rewritePrecedingChapter
      : latestChapter;
    const continuityHandoff = {
      latestCompletedChapter: planningLatestChapter
        ? {
            number: planningLatestChapter.number,
            title: planningLatestChapter.title,
            povCharacter: planningLatestChapter.povCharacter,
          }
        : null,
      exactLatestEnding:
        planningStoryState.latestChapterEnding ||
        planningLatestLedgerEntry?.endingExcerpt ||
        (planningLatestChapter
          ? getEndingExcerpt(planningLatestChapter.content, 500)
          : ""),
      latestRelationshipState:
        planningPromptState.relationshipStates.at(-1) ?? "",
      latestIntimacyMilestone:
        planningLatestLedgerEntry?.intimacyMilestone ?? "",
      currentCharacterStates: planningPromptState.characterStates,
      characterKnowledge: planningPromptState.characterKnowledge ?? [],
      unresolvedThreads: planningPromptState.unresolvedThreads,
      repetitionWarnings: planningPromptState.repetitionWarnings ?? [],
      voiceProfiles: planningPromptState.voiceProfiles ?? [],
      recentChapterLedger: planningChapterLedger.slice(-4).map((entry) => ({
        ...entry,
        endingExcerpt: "",
      })),
      recentChapterAnchors: currentStory.chapters
        .filter(
          (chapter) => !prologueRequested && (!rewriteTarget || chapter.number < rewriteTarget.number),
        )
        .slice(-3)
        .map((chapter) => ({
          chapterNumber: chapter.number,
          title: chapter.title,
          povCharacter: chapter.povCharacter,
          openingExcerpt: getOpeningExcerpt(chapter.content),
          endingExcerpt: getEndingExcerpt(chapter.content),
        })),
      rewriteContext: rewriteTarget
        ? {
            targetChapterMetadata: {
              number: rewriteTarget.number,
              title: rewriteTarget.title,
              povCharacter: rewriteTarget.povCharacter,
            },
            precedingChapterEnding: rewritePrecedingChapter
              ? getEndingExcerpt(rewritePrecedingChapter.content, 500)
              : "",
          }
        : null,
    };

    const planningWorkspace = {
      id: currentStory.id,
      title: currentStory.title,
      seriesType: currentStory.seriesType,
      seriesTitle: currentStory.seriesTitle,
      bookNumber: currentStory.bookNumber,
      chapters: currentStory.chapters
        .filter(
          (chapter) => !prologueRequested && (!rewriteTarget || chapter.number < rewriteTarget.number),
        )
        .map((chapter) => ({
          number: chapter.number,
          title: chapter.title,
          povCharacter: chapter.povCharacter,
        })),
      storyBible: currentStory.storyBible,
      storyState: planningPromptState,
      continuityHandoff,
      recentAcceptedProse: usesCompactChapterPlan ? recentChapterContinuity(currentStory.chapters.filter(
        chapter => !prologueRequested && (!rewriteTarget || chapter.number < rewriteTarget.number),
      )) : undefined,
      pacingGuidance: storyArcGuidance(currentStory.storyBible.arc, currentStory.chapters.filter(
        chapter => !prologueRequested && (!rewriteTarget || chapter.number < rewriteTarget.number),
      )),
      createdAt: currentStory.createdAt,
      updatedAt: currentStory.updatedAt,
    };

    if (explicitTitleChange && !isWriterMode) {
      const reply = `Title changed to ${explicitTitleChange}.`;
      const titledStory: StoryWorkspace = {
        ...currentStory,
        title: explicitTitleChange,
        messages: [
          ...currentStory.messages,
          { id: Date.now(), role: "assistant", content: reply },
        ],
        updatedAt: new Date().toISOString(),
      };

      return NextResponse.json({
        reply,
        intent: "update_story",
        story: titledStory,
        generatedChapter: null,
        chapterBrief: "",
        createdStory: null,
        diagnostics: planningDiagnostics,
      });
    }

    if (derivedBookRequested && !isWriterMode) {
      const startedAt = Date.now();
      planningAttempt += 1;
      const derivedResponse = await openai.responses.create({
        model: "gpt-5.6-terra",
        reasoning: { effort: "low" },
        input: [
          {
            role: "system",
            content: `You create a separate sequel or spin-off seed from an
existing commercial romance. Follow the user's requested focus exactly. A
sequel continues the same central characters. A spin-off promotes the named
side character or characters into a new central romance. Preserve established
facts, but do not copy completed plot events as though they still need to
happen. Return a fresh Story Bible with no chapters, no invented past romance
and no contamination of the source book. Every romantic or sexual character is
an adult aged eighteen or older. Keep the reply brief.`,
          },
          {
            role: "user",
            content: `SOURCE TITLE\n${currentStory.title}\n\nSOURCE SERIES\n${currentStory.seriesTitle}\n\nSOURCE STORY BIBLE\n${JSON.stringify(currentStory.storyBible, null, 2)}\n\nFINAL CONTINUITY\n${JSON.stringify(getCompactPlanningStoryState(currentStory.storyState), null, 2)}\n\nUSER REQUEST\n${latestMessage}`,
          },
        ],
        text: {
          verbosity: "low",
          format: {
            type: "json_schema",
            name: "derived_story_seed",
            strict: true,
            schema: derivedStorySchema,
          },
        },
        max_output_tokens: 5000,
      });
      const usage = derivedResponse.usage;
      const inputTokens = usage?.input_tokens ?? 0;
      const outputTokens = usage?.output_tokens ?? 0;
      const cachedTokens = usage?.input_tokens_details?.cached_tokens ?? 0;
      const uncachedTokens = Math.max(0, inputTokens - cachedTokens);
      planningDiagnostics.push({
        stage: "derived_story_creation",
        provider: "openai",
        model: "gpt-5.6-terra",
        status: "succeeded",
        inputTokens,
        outputTokens,
        totalTokens: usage?.total_tokens ?? inputTokens + outputTokens,
        costUsd:
          (uncachedTokens * 1.25 + cachedTokens * 0.125 + outputTokens * 7.5) /
          1_000_000,
        costType: "estimated",
        durationMs: Date.now() - startedAt,
        attempt: planningAttempt,
      });

      if (derivedResponse.status === "incomplete") {
        throw new Error("The sequel or spin-off setup was incomplete.");
      }
      const outputText = derivedResponse.output_text?.trim();
      if (!outputText) {
        throw new Error("The sequel or spin-off setup returned no result.");
      }
      const output = JSON.parse(outputText) as DerivedStoryOutput;
      const now = new Date().toISOString();
      const reply = cleanString(output.reply) || "The new book is ready.";
      const createdStory: StoryWorkspace = {
        id: crypto.randomUUID(),
        title: cleanString(output.title) || "Untitled story",
        seriesType: "series",
        seriesTitle:
          cleanString(output.seriesTitle) ||
          cleanString(currentStory.seriesTitle) ||
          currentStory.title,
        bookNumber: Math.max(2, currentStory.bookNumber + 1),
        lineage: {
          sourceStoryId: currentStory.id,
          sourceStoryTitle: currentStory.title,
          relationship: output.relationship,
          focusCharacters: cleanStringArray(output.focusCharacters),
        },
        messages: [],
        chapters: [],
        storyBible: sanitiseStoryBible(output.storyBible),
        storyState: { ...EMPTY_STORY_STATE, chapterPlans: [] },
        createdAt: now,
        updatedAt: now,
      };
      const sourceStory: StoryWorkspace = {
        ...currentStory,
        seriesType: "series",
        seriesTitle: createdStory.seriesTitle,
        messages: [
          ...currentStory.messages,
          { id: Date.now(), role: "assistant", content: reply },
        ],
        updatedAt: now,
      };

      return NextResponse.json({
        reply,
        intent: "create_story",
        story: sourceStory,
        generatedChapter: null,
        chapterBrief: "",
        createdStory,
        diagnostics: planningDiagnostics,
      });
    }

    if ((intent === "update_story" || (aionBibleRequest && intent === "create_story")) && !isWriterMode) {
      const startedAt = Date.now();
      planningAttempt += 1;
      const bibleInput = {
        model: "gpt-5.6-terra",
        reasoning: { effort: "low" },
        input: [
          {
            role: "system",
            content: `
You are NovelForge's concise Story Bible editor.

Apply only changes the user has explicitly stated, confirmed or corrected.
Return mutation operations, never a regenerated Story Bible. A null scalar
means preserve its current value. An empty scalar string means the user
explicitly removed that field. Use add and remove arrays only for requested
changes. When updating a character, return one complete replacement entry in
upsertCharacters using the same character name. When removing a character,
return their name in removeCharacterNames. Do not leave both old and corrected
versions.

Use the recent conversation to resolve short confirmations such as yes, keep
that, add him or remove it. Never import an idea the user merely considered or
rejected. Preserve the current title unless the user changes it or the story is
still Untitled and enough settled information now exists for a specific title.

Reply naturally in 25 to 70 words. During initial setup, briefly acknowledge
the recorded decision and ask one focused question about the earliest important
missing Story Bible element. After chapters exist, confirm the requested edit
without restarting story setup. Never claim the Bible is locked or require a
different mode.

Every romantic or sexual character is an adult aged eighteen or older.
Explicit adult requirements can be recorded directly. When a main character is
updated, retain the established causal and voice details that keep them
distinct. Use em dashes naturally and sparingly, without making them a recurring pattern. Return only the structured
response.
            `.trim(),
          },
          {
            role: "user",
            content: `
CURRENT TITLE

${bibleBase.title}

CURRENT STORY BIBLE

${JSON.stringify(bibleBase.storyBible, null, 2)}

RECENT CONVERSATION

${JSON.stringify(newBibleWorkspace ? conversation.slice(-1) : conversation.slice(-12), null, 2)}

UNFINISHED DRAFT CONTEXT, READ ONLY

${!newBibleWorkspace && chatOnly && draftContext ? draftContext.slice(-6000) : "No active draft context supplied."}

LATEST USER INSTRUCTION

${latestMessage}
            `.trim(),
          },
        ],
        text: {
          verbosity: "low",
          format: {
            type: "json_schema",
            name: "story_bible_mutation",
            strict: true,
            schema: storyBibleEditSchema,
          },
        },
        max_output_tokens: bibleOutputAllowance(latestMessage),
      } as const;
      let output: StoryBibleEditOutput;
      if (aionBibleRequest) {
        output = await createAionBibleEdit({ messages: [...bibleInput.input], schema: storyBibleEditSchema, diagnostics: planningDiagnostics, instruction: latestMessage }) as StoryBibleEditOutput;
      } else {
        const bibleResponse = await openai.responses.create({ ...bibleInput, input: [...bibleInput.input] });
        const usage = bibleResponse.usage;
        const inputTokens = usage?.input_tokens ?? 0;
        const outputTokens = usage?.output_tokens ?? 0;
        const cachedTokens = usage?.input_tokens_details?.cached_tokens ?? 0;
        const uncachedTokens = Math.max(0, inputTokens - cachedTokens);

        planningDiagnostics.push({
          stage: "story_bible_update",
          provider: "openai",
          model: "gpt-5.6-terra",
          status: "succeeded",
          inputTokens,
          outputTokens,
          totalTokens: usage?.total_tokens ?? inputTokens + outputTokens,
          costUsd:
            (uncachedTokens * 1.25 + cachedTokens * 0.125 + outputTokens * 7.5) /
            1_000_000,
          costType: "estimated",
          durationMs: Date.now() - startedAt,
          attempt: planningAttempt,
        });

        if (bibleResponse.status === "incomplete") {
          throw new Error(
            `The Story Bible update was incomplete because ${
              bibleResponse.incomplete_details?.reason ??
              "the response was truncated"
            }.`,
          );
        }

        const outputText = bibleResponse.output_text?.trim();
        if (!outputText) {
          throw new Error("The Story Bible editor returned no update.");
        }

        output = JSON.parse(outputText) as StoryBibleEditOutput;
      }
      const applied = applyStoryBiblePatch(
        sanitiseStoryBible(bibleBase.storyBible),
        output.patch,
      );
      const reply = cleanString(output.reply);
      if (!reply) {
        throw new Error("The Story Bible editor returned an empty reply.");
      }

      const updatedStory: StoryWorkspace = {
        ...bibleBase,
        title:
          cleanString(output.storyTitle) ||
          cleanString(bibleBase.title) ||
          "Untitled story",
        storyBible: applied.storyBible,
        messages: [
          ...currentStory.messages,
          { id: Date.now(), role: "assistant", content: reply },
        ],
        updatedAt: new Date().toISOString(),
      };

      return bibleResult(updatedStory, reply, applied.patch);
    }

    if (isChapterPlanConversation && !isWriterMode) {
      const nextChapterNumber =
        currentStory.chapters.length > 0
          ? Math.max(
              ...currentStory.chapters.map((chapter) => chapter.number),
            ) + 1
          : 1;
      const selectedChapterNumber =
        requestedChapterNumber ??
        latestDraftPlan?.chapterNumber ??
        nextChapterNumber;
      const existingPlan =
        savedChapterPlans.find(
          (plan) => plan.chapterNumber === selectedChapterNumber,
        ) ?? null;

      if (explicitlyApprovesPlan) {
        if (!existingPlan) {
          const reply =
            "Which chapter plan do you want to approve? Give me the chapter number.";
          const clarificationStory: StoryWorkspace = {
            ...currentStory,
            messages: [
              ...currentStory.messages,
              {
                id: Date.now(),
                role: "assistant",
                content: reply,
              },
            ],
            updatedAt: new Date().toISOString(),
          };

          return NextResponse.json({
            reply,
            intent: "general_chat",
            story: clarificationStory,
            generatedChapter: null,
            chapterBrief: "",
            diagnostics: planningDiagnostics,
          });
        }

        const approvedPlan: ChapterPlan = {
          ...existingPlan,
          status: "approved",
          updatedAt: new Date().toISOString(),
        };
        const reply = `Chapter ${selectedChapterNumber} plan approved and locked for generation.`;
        const approvedStory: StoryWorkspace = {
          ...currentStory,
          storyState: {
            ...currentStory.storyState,
            chapterPlans: [
              ...savedChapterPlans.filter(
                (plan) => plan.chapterNumber !== selectedChapterNumber,
              ),
              approvedPlan,
            ].sort((left, right) => left.chapterNumber - right.chapterNumber),
          },
          messages: [
            ...currentStory.messages,
            {
              id: Date.now(),
              role: "assistant",
              content: reply,
            },
          ],
          updatedAt: new Date().toISOString(),
        };

        return NextResponse.json({
          reply,
          intent: "update_story",
          story: approvedStory,
          generatedChapter: null,
          chapterBrief: "",
          diagnostics: planningDiagnostics,
        });
      }

      const chapterBeforePlan = currentStory.chapters
        .filter((chapter) => chapter.number < selectedChapterNumber)
        .at(-1);
      const stateBeforePlan = currentStory.chapters.some(
        (chapter) => chapter.number === selectedChapterNumber,
      )
        ? getStoryStateBeforeChapter(
            currentStory.storyState,
            selectedChapterNumber,
          )
        : currentStory.storyState;
      const startedAt = Date.now();
      planningAttempt += 1;
      const planningResponse = await openai.responses.create({
        model: "gpt-5.6-terra",
        reasoning: {
          effort: "low",
        },
        input: [
          {
            role: "system",
            content: `
You are NovelForge's chapter-planning editor.

${PROSE_BALANCE_INSTRUCTION}
Plan space for that balance within the author's requested events; do not invent events or dialogue to meet percentages.

Create or amend one saved chapter plan. Return planning only, never novel
prose. The user is an experienced commercial romance author.

Create one concise canonical progression of four to eight chronological
plannedEvents for a single 2,000 to 4,000-word chapter. Do not create scene
cards or separate plans for technical writing halves.

Each event must perform a different narrative job through a new action,
decision, discovery, complication or earned relationship change. Record its
location, exact physical staging, continuity change and relationship change.
The progression must connect cleanly from the startingState to endingState,
with the planned chapter hook only at the end.

Establish the current weekday and clock time from the supplied continuity and
recent chapter anchors before planning. Treat time as a hard constraint. The
opening must continue from that exact point or identify a deliberate forward
jump, and every event must remain chronological. State the day and time or
precise elapsed interval whenever time advances. Prefer an explicit on-page
clock and established schedule over a contradictory mental calculation. Never
move the clock backwards, call late morning afternoon, or describe a reached
deadline as still approaching.

Treat repeated internal reasoning as a repeated beat even when the wording is
different. Do not plan another cycle in which the POV notices the same person
or surroundings, tries to categorise the reaction, recalls the same evidence,
and reaches the same conclusion in a new location. A thought may recur only
after new external evidence changes its meaning. Do not reintroduce familiar
settings through the same sensory inventory. Every event must materially alter
the external situation rather than exist to fill space with reflection.

Continuity details are not plot beats. Do not plan repeated checks, glances,
protective movements or reassurance around a stable treated minor injury. It
may re-enter only if its physical state changes, it materially constrains the
next action or the user makes it important.

Respect the Story Bible, single POV, burn pacing, continuity, character
knowledge and completed beats. Do not invent convenient people, rules,
procedures, messages, documents, schedules, credentials or coincidences.

Return specific knowledgeLimits, premiseLocks and mustNotHappen guardrails.
For an awakening or delayed-recognition arc, state what the POV may physically
notice and what they cannot label, imagine or admit yet. Never invent prior
romance, sex or attraction, or an alternative that removes the central
pressure.

When an existing plan is supplied, preserve everything the user has not
asked to change. Apply their requested amendment precisely.

Every romantic or sexual character is an adult aged eighteen or older.
When established story progression calls for explicit adult intimacy, the
plan may state that directly and specifically without censorship or fade to
black.

Keep the conversational reply brief. Do not mention schemas or internal
processing.
            `.trim(),
          },
          {
            role: "user",
            content: `
CHAPTER NUMBER

${selectedChapterNumber}

STORY BIBLE

${JSON.stringify(currentStory.storyBible, null, 2)}

CONTINUITY BEFORE THIS CHAPTER

${JSON.stringify(getCompactPlanningStoryState(stateBeforePlan), null, 2)}

PRECEDING CHAPTER ENDING

${chapterBeforePlan ? getEndingExcerpt(chapterBeforePlan.content, 500) : ""}

EXISTING SAVED PLAN

${JSON.stringify(existingPlan, null, 2)}

USER'S REQUEST

${latestMessage}
            `.trim(),
          },
        ],
        text: {
          verbosity: "low",
          format: {
            type: "json_schema",
            name: "editable_chapter_plan",
            strict: true,
            schema: editableChapterPlanSchema,
          },
        },
        max_output_tokens: 5000,
      });
      const usage = planningResponse.usage;
      const inputTokens = usage?.input_tokens ?? 0;
      const outputTokens = usage?.output_tokens ?? 0;
      const cachedTokens = usage?.input_tokens_details?.cached_tokens ?? 0;
      const uncachedTokens = Math.max(0, inputTokens - cachedTokens);

      planningDiagnostics.push({
        stage: "chapter_plan_editing",
        provider: "openai",
        model: "gpt-5.6-terra",
        status: "succeeded",
        inputTokens,
        outputTokens,
        totalTokens: usage?.total_tokens ?? inputTokens + outputTokens,
        costUsd:
          (uncachedTokens * 1.25 + cachedTokens * 0.125 + outputTokens * 7.5) /
          1_000_000,
        costType: "estimated",
        durationMs: Date.now() - startedAt,
        attempt: planningAttempt,
      });

      if (planningResponse.status === "incomplete") {
        throw new Error(
          `The chapter plan was incomplete because ${
            planningResponse.incomplete_details?.reason ??
            "the response was truncated"
          }.`,
        );
      }

      const outputText = planningResponse.output_text?.trim();

      if (!outputText) {
        throw new Error("The planning model returned no chapter plan.");
      }

      const output = JSON.parse(outputText) as EditableChapterPlanOutput;
      const savedPlan = {
        ...sanitiseEditableChapterPlan(
          output.chapterPlan,
          selectedChapterNumber,
        ),
        chapterNumber: selectedChapterNumber,
      };
      const reply = formatChapterPlan(savedPlan);
      const plannedStory: StoryWorkspace = {
        ...currentStory,
        title:
          cleanString(output.storyTitle) ||
          cleanString(currentStory.title) ||
          "Untitled story",
        storyState: {
          ...currentStory.storyState,
          chapterPlans: [
            ...savedChapterPlans.filter(
              (plan) => plan.chapterNumber !== selectedChapterNumber,
            ),
            savedPlan,
          ].sort((left, right) => left.chapterNumber - right.chapterNumber),
        },
        messages: [
          ...currentStory.messages,
          {
            id: Date.now(),
            role: "assistant",
            content: reply,
          },
        ],
        updatedAt: new Date().toISOString(),
      };

      return NextResponse.json({
        reply,
        intent: "update_story",
        story: plannedStory,
        generatedChapter: null,
        chapterBrief: "",
        diagnostics: planningDiagnostics,
      });
    }

    const createPlanningResponse = async (
      planningConversation: typeof conversation,
    ) => {
      planningAttempt += 1;
      const attempt = planningAttempt;
      const startedAt = Date.now();
      const focusedRolePrompt =
        (usesCompactChapterPlan
          ? FOCUSED_DIRECT_CHAPTER_PLANNER_PROMPT
          : `${NOVELFORGE_PERSONALITY}

${FOCUSED_CHAT_PROMPT}`) || SYSTEM_PROMPT;
      const focusedSystemPrompt = `${focusedRolePrompt}

${usesCompactChapterPlan ? "Allow room for live dialogue, POV thoughts and feelings, and enough context to follow the scene. Leave drafting and prose balance to the writer." : ""}

USER INTENT

${intent}

INTENT INSTRUCTION

${intentInstruction[intent]}

CURRENT STORY WORKSPACE

${JSON.stringify(planningWorkspace, null, 2)}

EXPLICIT WORD TARGET FROM THE LATEST USER MESSAGE

${
  explicitChapterWordRange
    ? JSON.stringify(explicitChapterWordRange, null, 2)
    : "No explicit numeric word target was detected. Use an established story-level chapter target if one exists; otherwise use the current 2,000 to 4,000-word operational range with 3,000 preferred."
}

${
  chatOnly && draftContext
    ? `UNFINISHED CHAPTER DRAFT, READ ONLY

${draftContext}

Use this draft only to answer the user's question. Never rewrite, continue, repair, complete or return replacement prose unless the user explicitly asks for a short illustrative example. Do not add it to the saved chapters, Story Bible, continuity ledger or story state.`
    : ""
}
`.trim();
      const planningInput = usesCompactChapterPlan
        ? [
            {
              role: "system" as const,
              content: focusedSystemPrompt,
            },
            {
              role: "user" as const,
              content: latestMessage,
            },
          ]
        : [
            {
              role: "system" as const,
              content: focusedSystemPrompt,
            },
            ...planningConversation,
          ];
      if (usesCompactChapterPlan) {
        return createAionChapterPlan({ messages: planningInput, schema: directSectionBriefSchema, diagnostics: planningDiagnostics, attempt });
      }
      try {
        const planningResponse = await openai.responses.create({
          model: "gpt-5.6-terra",

          reasoning: {
            // This is a bounded structured-output task. Hidden reasoning
            // tokens share max_output_tokens with the JSON answer, so do not
            // let reasoning consume the plan's output allowance.
            effort: usesCompactChapterPlan ? "none" : "low",
          },

          input: planningInput,

          text: {
            verbosity: usesCompactChapterPlan ? "low" : "medium",

            format: {
              type: "json_schema",

              name: usesCompactChapterPlan
                ? "direct_section_brief"
                : "story_chat_response",

              strict: true,

              schema: usesCompactChapterPlan
                ? directSectionBriefSchema
                : storyChatSchema,
            },
          },

          max_output_tokens: usesCompactChapterPlan ? 4000 : 10000,
        });
        const usage = planningResponse.usage;
        const inputTokens = usage?.input_tokens ?? 0;
        const outputTokens = usage?.output_tokens ?? 0;
        const cachedTokens = usage?.input_tokens_details?.cached_tokens ?? 0;
        const uncachedTokens = Math.max(0, inputTokens - cachedTokens);
        const costUsd =
          (uncachedTokens * 1.25 + cachedTokens * 0.125 + outputTokens * 7.5) /
          1_000_000;

        planningDiagnostics.push({
          stage: "chapter_planning",
          provider: "openai",
          model: "gpt-5.6-terra",
          status: "succeeded",
          inputTokens,
          outputTokens,
          totalTokens: usage?.total_tokens ?? inputTokens + outputTokens,
          costUsd,
          costType: "estimated",
          durationMs: Date.now() - startedAt,
          attempt,
        });

        return planningResponse;
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "The planning call failed.";
        planningDiagnostics.push({
          stage: "chapter_planning",
          provider: "openai",
          model: "gpt-5.6-terra",
          status: "failed",
          inputTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          costUsd: null,
          costType: "unavailable",
          durationMs: Date.now() - startedAt,
          attempt,
          error: message,
        });
        throw error;
      }
    };

    let response = await createPlanningResponse(conversation);

    let parsedOutput: Partial<StoryModelOutput> | null = null;
    let planningFailureReason = "";

    for (let attempt = 0; attempt < (usesCompactChapterPlan ? 1 : 2); attempt += 1) {
      if (attempt > 0) {
        response = await createPlanningResponse(conversation.slice(-20));
      }

      if (response.status === "incomplete") {
        planningFailureReason =
          response.incomplete_details?.reason ?? "the response was truncated";
        planningDiagnostics[planningDiagnostics.length - 1] = {
          ...planningDiagnostics[planningDiagnostics.length - 1],
          status: "failed",
          error: planningFailureReason,
        };
        if (planningFailureReason === "max_output_tokens") {
          break;
        }
        continue;
      }

      const outputText = response.output_text?.trim();

      if (!outputText) {
        planningFailureReason = "the model returned no output";
        planningDiagnostics[planningDiagnostics.length - 1] = {
          ...planningDiagnostics[planningDiagnostics.length - 1],
          status: "failed",
          error: planningFailureReason,
        };
        continue;
      }

      try {
        const providerOutput = JSON.parse(outputText) as unknown;
        const rawOutput = usesCompactChapterPlan ? normalizeAionBeatOrder(providerOutput) : providerOutput;

        if (usesCompactChapterPlan) {
          assertChapterPlanSchema(rawOutput, directSectionBriefSchema);
          const directOutput = rawOutput as DirectSectionBriefOutput;
          const expectedChapterNumber = prologueRequested ? 0 :
            rewriteTarget?.number ??
            (Math.max(
              0,
              ...currentStory.chapters.map((chapter) => chapter.number),
            ) +
              1);
          const forcedKind = specialKind ?? "chapter";
          const generatedChapter = {
            ...directOutput.generatedChapter,
            kind: forcedKind,
            title: specialKind
              ? (prologueRequested ? "Prologue" : "Epilogue")
              : cleanString(directOutput.generatedChapter.title),
            content: "",
            replaceChapterNumber: rewriteTarget?.number ?? null,
          } as NonNullable<StoryChatResponse["generatedChapter"]>;
          const rawRequiredBeats = Array.isArray(
            directOutput.sectionBrief?.requiredBeats,
          )
            ? directOutput.sectionBrief.requiredBeats
            : [];
          const requiredBeats = routedSpecialistBeats(readAuthorLabelledBeats(latestMessage) ?? rawRequiredBeats
            .filter(
              (beat) =>
                Boolean(beat) &&
                typeof beat === "object" &&
                cleanString(beat.instruction),
            )
            .slice(0, 30)
            .map((beat, index) => ({
              order: index + 1,
              instruction: cleanString(beat.instruction),
              specialistWriter: beat.specialistWriter === "aion" ? "aion" as const : null,
              ...(typeof beat.approximateWordTarget === "number" &&
              Number.isInteger(beat.approximateWordTarget) &&
              beat.approximateWordTarget > 0
                ? { approximateWordTarget: beat.approximateWordTarget }
                : {}),
            })));
          const returnedTarget = directOutput.sectionBrief?.targetWordRange;
          const returnedMinimum = Number(returnedTarget?.minimum);
          const returnedPreferred = Number(returnedTarget?.preferred);
          const returnedMaximum = Number(returnedTarget?.maximum);
          const returnedRangeIsValid =
            Number.isInteger(returnedMinimum) &&
            Number.isInteger(returnedPreferred) &&
            Number.isInteger(returnedMaximum) &&
            returnedMinimum >= 500 &&
            returnedMaximum <= 10000 &&
            returnedMinimum <= returnedPreferred &&
            returnedPreferred <= returnedMaximum;
          const targetWordRange =
            explicitChapterWordRange ??
            (returnedRangeIsValid
              ? {
                  minimum: returnedMinimum,
                  preferred: returnedPreferred,
                  maximum: returnedMaximum,
                }
              : { minimum: 2000, preferred: 3000, maximum: 4000 });

          if (
            targetWordRange.minimum > targetWordRange.preferred ||
            targetWordRange.preferred > targetWordRange.maximum
          ) {
            throw new Error("The model returned an invalid chapter word range.");
          }

          const cleanBrief: SectionWritingBrief = {
            chapterNumber: expectedChapterNumber,
            chapterKind: forcedKind,
            chapterTitle: generatedChapter.title,
            povCharacter: cleanString(generatedChapter.povCharacter),
            authorDirection: latestMessage,
            continuationBoundary: cleanString(
              directOutput.sectionBrief?.continuationBoundary,
            ),
            originalGuidance: latestMessage,
            requiredBeats,
            endpoint: cleanString(directOutput.sectionBrief?.endpoint),
            exclusions: cleanStringArray(
              directOutput.sectionBrief?.exclusions,
            ),
            targetWordRange,
          };

          if (
            !cleanBrief.chapterTitle ||
            !cleanBrief.povCharacter ||
            !cleanBrief.authorDirection ||
            !cleanBrief.continuationBoundary ||
            !cleanBrief.originalGuidance ||
            cleanBrief.requiredBeats?.length === 0 ||
            !cleanBrief.endpoint
          ) {
            throw new Error("The model returned an incomplete chapter contract.");
          }

          parsedOutput = {
            reply: directOutput.reply,
            storyTitle: directOutput.storyTitle,
            storyBible: currentStory.storyBible,
            storyState: currentStory.storyState,
            generatedChapter,
            chapterBrief: JSON.stringify(cleanBrief),
          };
        } else {
          parsedOutput = rawOutput as Partial<StoryModelOutput>;
        }

        break;
      } catch (planningError) {
        parsedOutput = null;
        planningFailureReason =
          planningError instanceof Error
            ? planningError.message
            : "the model returned incomplete JSON";
        planningDiagnostics[planningDiagnostics.length - 1] = {
          ...planningDiagnostics[planningDiagnostics.length - 1],
          status: "failed",
          error: planningFailureReason,
        };
      }
    }

    if (!parsedOutput) {
      throw new Error(
        usesCompactChapterPlan
          ? `Aion chapter planning failed because ${planningFailureReason}. No chapter was generated or saved. No automatic retry was started.`
          : `The planning model failed twice because ${planningFailureReason}. No chapter was generated or saved.`,
      );
    }

    if (usesCompactChapterPlan) {
      parsedOutput.storyBible = currentStory.storyBible;
      parsedOutput.storyState = currentStory.storyState;
    }

    if (!parsedOutput.storyBible) {
      throw new Error("The model did not return a story bible.");
    }

    const fallbackChapterNumber =
      parsedOutput.generatedChapter?.replaceChapterNumber ??
      Math.max(0, ...currentStory.chapters.map((chapter) => chapter.number)) +
        1;
    const reply =
      cleanString(parsedOutput.reply) ||
      (isWriterMode
        ? `${prologueRequested ? "Prologue" : epilogueRequested ? "Epilogue" : `Chapter ${fallbackChapterNumber}`} section prepared and ready for drafting.`
        : "");

    if (!reply) {
      throw new Error("The model returned an empty reply.");
    }

    const returnedTitle = cleanString(parsedOutput.storyTitle);

    const returnedBible = sanitiseStoryBible(parsedOutput.storyBible);

    const preservesWorkspaceExactly =
      intent === "brainstorm" || intent === "general_chat";
    const mergedStoryBible = preservesWorkspaceExactly
      ? sanitiseStoryBible(currentStory.storyBible)
      : intent === "update_story"
        ? returnedBible
        : mergeStoryBible(
            sanitiseStoryBible(currentStory.storyBible),
            returnedBible,
          );

    const storyTitle = preservesWorkspaceExactly
      ? cleanString(currentStory.title) || "Untitled story"
      : returnedTitle || cleanString(currentStory.title) || "Untitled story";

    if (isWriterMode && storyTitle.toLowerCase() === "untitled story") {
      throw new Error("The model did not return a usable story title.");
    }

    if (isWriterMode && currentStory.storyState.guidedFlow?.stage !== "selected" && missingStoryBibleFields(mergedStoryBible).length) {
      throw new Error(`The chapter response is missing Story Bible fields: ${missingStoryBibleFields(mergedStoryBible).join(", ")}. Your saved Story Bible and draft are unchanged.`);
    }

    const chapterBrief =
      isWriterMode && typeof parsedOutput.chapterBrief === "string"
        ? parsedOutput.chapterBrief.trim()
        : cleanString(parsedOutput.chapterBrief);

    const returnedStoryState = preservesWorkspaceExactly
      ? currentStory.storyState
      : {
          ...EMPTY_STORY_STATE,

          ...(currentStory.storyState ?? {}),

          ...(parsedOutput.storyState ?? {}),
        };

    if (isWriterMode) {
      if (!parsedOutput.generatedChapter) {
        throw new Error("The model did not return chapter metadata.");
      }

      const expectedChapterNumber = prologueRequested ? 0 :
        parsedOutput.generatedChapter.replaceChapterNumber ??
        Math.max(0, ...currentStory.chapters.map((chapter) => chapter.number)) +
          1;

      let sectionBrief: Partial<SectionWritingBrief>;
      try {
        sectionBrief = JSON.parse(chapterBrief) as Partial<SectionWritingBrief>;
      } catch {
        throw new Error("The model did not return a valid section brief.");
      }
      if (
        sectionBrief.chapterNumber !== expectedChapterNumber ||
        cleanString(sectionBrief.chapterTitle).toLowerCase() !==
          cleanString(parsedOutput.generatedChapter.title).toLowerCase() ||
        cleanString(sectionBrief.povCharacter).toLowerCase() !==
          cleanString(
            parsedOutput.generatedChapter.povCharacter,
          ).toLowerCase() ||
        !cleanString(sectionBrief.authorDirection) ||
        typeof sectionBrief.originalGuidance !== "string" ||
        sectionBrief.originalGuidance.trim() !== latestMessage ||
        !Array.isArray(sectionBrief.requiredBeats) ||
        sectionBrief.requiredBeats.length === 0 ||
        sectionBrief.requiredBeats.some(
          (beat, index) =>
            beat.order !== index + 1 || !cleanString(beat.instruction),
        ) ||
        !cleanString(sectionBrief.endpoint) ||
        !Array.isArray(sectionBrief.exclusions) ||
        !sectionBrief.targetWordRange ||
        sectionBrief.targetWordRange.minimum >
          sectionBrief.targetWordRange.preferred ||
        sectionBrief.targetWordRange.preferred >
          sectionBrief.targetWordRange.maximum
      ) {
        throw new Error(
          "The chapter contract does not match the chapter request.",
        );
      }

      if (requestStage === "plan") {
        const plannedAt = new Date().toISOString();
        const plannedStory: StoryWorkspace = {
          ...currentStory,
          title: storyTitle,
          messages: [
            ...currentStory.messages,
            {
              id: Date.now(),
              role: "assistant",
              content: reply,
            },
          ],
          storyBible: mergedStoryBible,
          storyState: currentStory.storyState,
          updatedAt: plannedAt,
        };

        return NextResponse.json({
          reply,
          intent,
          story: plannedStory,
          generatedChapter: parsedOutput.generatedChapter,
          chapterBrief,
          diagnostics: planningDiagnostics,
        });
      }

      throw new Error(
        "Chapter prose generation must use the dedicated story-chat write route.",
      );
    }

    const generatedChapter = chatOnly
      ? null
      : (parsedOutput.generatedChapter ?? null);

    const currentChapters = Array.isArray(currentStory.chapters)
      ? currentStory.chapters
      : [];

    const now = new Date().toISOString();

    let updatedChapters = currentChapters;

    if (generatedChapter) {
      const generatedContent = cleanString(generatedChapter.content);

      if (!generatedContent) {
        throw new Error("The generated chapter content is empty.");
      }

      const replacementNumber = generatedChapter.replaceChapterNumber;

      if (replacementNumber !== null) {
        const chapterToReplace = currentChapters.find(
          (chapter) => chapter.number === replacementNumber,
        );

        if (!chapterToReplace) {
          throw new Error(
            `Chapter ${replacementNumber} could not be found for rewriting.`,
          );
        }

        updatedChapters = currentChapters.map((chapter) =>
          chapter.number === replacementNumber
            ? {
                ...chapter,

                title: cleanString(generatedChapter.title) || chapter.title,

                povCharacter:
                  cleanString(generatedChapter.povCharacter) ||
                  chapter.povCharacter,

                content: generatedContent,

                updatedAt: now,
              }
            : chapter,
        );
      } else {
        const nextChapterNumber =
          currentChapters.length > 0
            ? Math.max(...currentChapters.map((chapter) => chapter.number)) + 1
            : 1;

        updatedChapters = [
          ...currentChapters,

          {
            id: crypto.randomUUID(),

            number: nextChapterNumber,

            title:
              cleanString(generatedChapter.title) ||
              `Chapter ${nextChapterNumber}`,

            povCharacter: cleanString(generatedChapter.povCharacter),

            content: generatedContent,

            createdAt: now,

            updatedAt: now,
          },
        ];
      }
    }

    const updatedStory: StoryWorkspace = {
      ...currentStory,

      title: storyTitle,

      messages: [
        ...currentStory.messages,

        {
          id: Date.now(),

          role: "assistant",

          content: reply,
        },
      ],

      chapters: updatedChapters,

      storyBible: mergedStoryBible,

      storyState: returnedStoryState,

      updatedAt: now,
    };

    const responseBody: StoryChatResponse = {
      reply,

      intent,

      story: updatedStory,

      generatedChapter,

      chapterBrief,

      diagnostics: planningDiagnostics,
    };

    return NextResponse.json(responseBody);
  } catch (error) {
    console.error("Story chat API failed:", error);
    const message =
      error instanceof Error
        ? error.message
        : "NovelForge could not process the message.";
    const latestDiagnostic = planningDiagnostics.at(-1);

    if (latestDiagnostic?.status === "succeeded") {
      planningDiagnostics[planningDiagnostics.length - 1] = {
        ...latestDiagnostic,
        status: "failed",
        error: message,
      };
    }

    return NextResponse.json(
      {
        error: message,
        diagnostics: planningDiagnostics,
      },

      {
        status: 500,
      },
    );
  }
}






