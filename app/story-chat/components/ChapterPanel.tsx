"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { sectionLabel, specialSectionTitle } from "../../../lib/story-section";
import type { StoryChapter } from "../types";
import type { PassageRewriteRequest, PassageRewriteResult, PassageRewriteUndo } from "../passageRewrite";
import { readerParagraphs, selectedReaderPassage, type ReaderPassage } from "../readerSelection";
import PassageGuideDialog from "./PassageGuideDialog";

type ReaderTheme = "light" | "sepia" | "dark";
type ReaderWidth = "narrow" | "medium" | "wide";

export type ChapterDraftWorkspace = {
  chapterNumber: number;
  title: string;
  povCharacter: string;
  content: string;
  guidance: string;
  isGenerating: boolean;
  repetitionWarnings?: string[];
};

type ChapterPanelProps = {
  storyId: string;
  storyTitle: string;
  chapters: StoryChapter[];
  readerOpen: boolean;
  onCloseReader: () => void;
  onRewritePassage?: (request: PassageRewriteRequest) => Promise<PassageRewriteResult>;
  onUndoPassageRewrite?: (undo: PassageRewriteUndo) => void;
  isWriting?: boolean;
  generationNotice?: string;
  onRefreshStory?: () => void;
  draftFocusKey?: number;
  onSaveChapter: (
    chapterId: string,
    updates: {
      title: string;
      povCharacter: string;
      content: string;
    },
  ) => void;
  readerTheme: ReaderTheme;
  setReaderTheme: Dispatch<SetStateAction<ReaderTheme>>;
  readerFontSize: number;
  setReaderFontSize: Dispatch<SetStateAction<number>>;
  readerLineHeight: number;
  setReaderLineHeight: Dispatch<SetStateAction<number>>;
  readerWidth: ReaderWidth;
  setReaderWidth: Dispatch<SetStateAction<ReaderWidth>>;
  draftWorkspace?: ChapterDraftWorkspace | null;
  onDraftContentChange?: (content: string) => void;
  onDraftGuidanceChange?: (guidance: string) => void;
  onGenerateNextSection?: () => void;
  onRewriteLastSection?: () => void;
  onCompleteDraft?: () => void;
  onDiscardDraft?: () => void;
  onOpenChapterPlan?: () => void;
};

const MESSAGE_PATTERN = /^([A-Z][A-Z .'-]{0,30}|[A-Z][a-z]+(?:[ '-][A-Z][a-z]+)*|[A-Z][a-z]+(?:[A-Z][a-z0-9]+)+):([ \t]+)([^\r\n]+)$/;
const INLINE_FORMAT_PATTERN = /(\*\*[^*\n]+\*\*|\*[^*\n]+\*|_[^_\n]+_)/g;

function renderInlineFormatting(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  let previousIndex = 0;
  for (const match of text.matchAll(INLINE_FORMAT_PATTERN)) {
    const index = match.index;
    const token = match[0];
    const marker = token.startsWith("**") ? "**" : token[0];
    const inner = token.slice(marker.length, -marker.length);
    if (!inner.trim() || inner !== inner.trim() || (index > 0 && text[index - 1] === "\\")) continue;
    if (index > previousIndex) parts.push(text.slice(previousIndex, index));
    // Keep the markers in the DOM so reader selections retain exact source offsets.
    const content = <><span hidden aria-hidden="true">{marker}</span>{inner}<span hidden aria-hidden="true">{marker}</span></>;
    parts.push(<em key={index}>{content}</em>);
    previousIndex = index + token.length;
  }
  if (previousIndex < text.length) parts.push(text.slice(previousIndex));
  return parts;
}

function renderReaderParagraph(paragraph: string): ReactNode[] {
  return paragraph.split(/(\r?\n)/).map((line, index) => {
    if (line === "\n" || line === "\r\n") return line;
    const wrapped = line.startsWith("*") && !line.startsWith("**") && line.endsWith("*") && !line.endsWith("**");
    const message = (wrapped ? line.slice(1, -1) : line).match(MESSAGE_PATTERN);
    if (!message) return <span key={index}>{renderInlineFormatting(line)}</span>;
    return <span key={index}>{wrapped && <span hidden aria-hidden="true">*</span>}<strong>{message[1]}:</strong>{message[2]}<em>{renderInlineFormatting(message[3])}</em>{wrapped && <span hidden aria-hidden="true">*</span>}</span>;
  });
}

function progressKey(storyId: string): string {
  return `novelforge-reader-scroll-${storyId}`;
}

function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function getParagraphs(content: string): string[] {
  return content
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);
}

function widthClass(width: ReaderWidth): string {
  if (width === "narrow") return "max-w-[720px]";
  if (width === "wide") return "max-w-[920px]";
  return "max-w-[800px]";
}

export default function ChapterPanel({
  storyId,
  storyTitle,
  chapters,
  readerOpen,
  onCloseReader,
  onSaveChapter,
  onRewritePassage,
  onUndoPassageRewrite,
  isWriting = false,
  generationNotice = "",
  onRefreshStory,
  draftFocusKey = 0,
  readerTheme,
  setReaderTheme,
  readerFontSize,
  setReaderFontSize,
  readerLineHeight,
  setReaderLineHeight,
  readerWidth,
  setReaderWidth,
  draftWorkspace = null,
  onDraftContentChange,
  onDraftGuidanceChange,
  onGenerateNextSection,
  onRewriteLastSection,
  onCompleteDraft,
  onDiscardDraft,
  onOpenChapterPlan,
}: ChapterPanelProps) {
  const orderedChapters = useMemo(
    () => [...chapters].sort((first, second) => first.number - second.number),
    [chapters],
  );
  const [controlsVisible, setControlsVisible] = useState(false);
  const [settingsVisible, setSettingsVisible] = useState(false);
  const [guidanceVisible, setGuidanceVisible] = useState(false);
  const [rewritePassageText, setRewritePassageText] = useState("");
  const [rewriteInstruction, setRewriteInstruction] = useState("rewrite this");
  const [rewriteChapterId, setRewriteChapterId] = useState<string | null>(null);
  const [rewriteRunning, setRewriteRunning] = useState(false);
  const [rewriteMessage, setRewriteMessage] = useState("");
  const [rewriteError, setRewriteError] = useState("");
  const rewriteRunningRef = useRef(false);
  const [selectedPassage, setSelectedPassage] = useState<ReaderPassage | null>(null);
  const [guidedPassage, setGuidedPassage] = useState<ReaderPassage | null>(null);
  const [selectionInstruction, setSelectionInstruction] = useState("");
  const [rewriteUndo, setRewriteUndo] = useState<PassageRewriteUndo | null>(null);
  const suppressDraftAutoScroll = useRef(false);
  const currentStoryId = useRef(storyId);
  currentStoryId.current = storyId;
  const [isEditing, setIsEditing] = useState(false);
  const [editingChapterId, setEditingChapterId] = useState<string | null>(null);
  const [activeChapterId, setActiveChapterId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editPovCharacter, setEditPovCharacter] = useState("");
  const [editContent, setEditContent] = useState("");
  const readerRef = useRef<HTMLDivElement | null>(null);
  const chapterRefs = useRef(new Map<string, HTMLElement>());
  const editAreaRef = useRef<HTMLTextAreaElement | null>(null);
  const pendingScrollRestoreRef = useRef<number | null>(null);
  const pendingChapterAnchorRef = useRef<{
    chapterId: string;
    progress: number;
  } | null>(null);
  const restoredStoryRef = useRef<string | null>(null);
  const previousDraftContentRef = useRef(draftWorkspace?.content ?? "");

  const activeChapter =
    orderedChapters.find((chapter) => chapter.id === activeChapterId) ??
    orderedChapters[0] ??
    null;
  const editingChapter =
    orderedChapters.find((chapter) => chapter.id === editingChapterId) ?? null;
  const editingDraft =
    editingChapterId === "__draft__" && Boolean(draftWorkspace);
  const draftSpecialTitle = draftWorkspace ? specialSectionTitle(draftWorkspace) : "";
  const hasReadableContent =
    orderedChapters.length > 0 || Boolean(draftWorkspace);
  const navigationItems = useMemo(
    () => [
      ...orderedChapters.map((chapter) => ({
        id: chapter.id,
        label: sectionLabel(chapter),
      })),
      ...(draftWorkspace
        ? [
            {
              id: "__draft__",
              label: draftSpecialTitle
                ? `${draftSpecialTitle} draft`
                : `Chapter ${draftWorkspace.chapterNumber} draft`,
            },
          ]
        : []),
    ],
    [draftSpecialTitle, draftWorkspace, orderedChapters],
  );
  const activeNavigationIndex = navigationItems.findIndex(
    (item) => item.id === activeChapterId,
  );

  const themeClasses =
    readerTheme === "dark"
      ? "bg-[#111111] text-[#f5f5f5]"
      : readerTheme === "light"
        ? "bg-white text-[#171717]"
        : "bg-[#f4ecd8] text-[#241d15]";
  const chromeClasses =
    readerTheme === "dark"
      ? "border-white/10 bg-[#111111]/95 text-white"
      : readerTheme === "light"
        ? "border-black/10 bg-white/95 text-black"
        : "border-black/10 bg-[#f4ecd8]/95 text-[#241d15]";
  const mutedClasses =
    readerTheme === "dark" ? "text-neutral-400" : "text-[#6f6252]";

  const resizeEditArea = useCallback(() => {
    const area = editAreaRef.current;
    if (!area) return;
    area.style.height = "0px";
    area.style.height = `${area.scrollHeight}px`;
  }, []);

  useLayoutEffect(() => {
    if (isEditing) resizeEditArea();

    const reader = readerRef.current;
    const anchor = pendingChapterAnchorRef.current;
    if (reader && anchor) {
      const chapter = chapterRefs.current.get(anchor.chapterId);
      if (chapter) {
        reader.scrollTop =
          chapter.offsetTop + anchor.progress * chapter.offsetHeight;
      }
      pendingChapterAnchorRef.current = null;
      pendingScrollRestoreRef.current = null;
      return;
    }
    const scrollTop = pendingScrollRestoreRef.current;
    if (reader && scrollTop !== null) {
      reader.scrollTop = scrollTop;
      pendingScrollRestoreRef.current = null;
    }
  }, [
    editContent,
    isEditing,
    readerFontSize,
    readerLineHeight,
    resizeEditArea,
    chapters,
    draftWorkspace?.content,
  ]);

  useEffect(() => {
    if (!readerOpen) return;
    const oldOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = oldOverflow;
    };
  }, [readerOpen]);

  useEffect(() => {
    restoredStoryRef.current = null;
    setControlsVisible(false);
    setSettingsVisible(false);
    setGuidanceVisible(false);
    setIsEditing(false);
    setEditingChapterId(null);
    setActiveChapterId(orderedChapters[0]?.id ?? null);
    setRewritePassageText("");
    setRewriteChapterId(null);
    setRewriteError("");
    setRewriteMessage("");
    setSelectedPassage(null);
    setGuidedPassage(null);
    setRewriteUndo(null);
    setSelectionInstruction("");
  }, [storyId]);

  useEffect(() => {
    if (!navigationItems.some((item) => item.id === activeChapterId)) {
      setActiveChapterId(navigationItems[0]?.id ?? null);
    }
  }, [navigationItems, activeChapterId]);

  useLayoutEffect(() => {
    if (!readerOpen || restoredStoryRef.current === storyId) return;
    const reader = readerRef.current;
    if (!reader) return;
    const saved = Number(
      window.localStorage.getItem(progressKey(storyId)) ?? 0,
    );
    requestAnimationFrame(() => {
      reader.scrollTop = Number.isFinite(saved) ? Math.max(0, saved) : 0;
      restoredStoryRef.current = storyId;
    });
  }, [readerOpen, storyId, hasReadableContent]);

  const readerContents = useMemo(() => {
    const contents = new Map(orderedChapters.map(chapter => [chapter.id, chapter.content]));
    if (draftWorkspace) contents.set("__draft__", draftWorkspace.content);
    return contents;
  }, [orderedChapters, draftWorkspace?.content]);

  useEffect(() => {
    if (!readerOpen || isEditing || guidedPassage || !onRewritePassage) {
      setSelectedPassage(null);
      return;
    }
    const reader = readerRef.current;
    if (!reader) return;
    let frame = 0;
    const capture = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        setSelectedPassage(isWriting || rewriteRunningRef.current ? null :
          selectedReaderPassage(reader, id => readerContents.get(id)));
      });
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSelectedPassage(null);
    };
    const keyUp = (event: KeyboardEvent) => { if (event.key !== "Escape") capture(); };
    document.addEventListener("selectionchange", capture);
    document.addEventListener("keyup", keyUp);
    document.addEventListener("keydown", escape);
    window.addEventListener("resize", capture);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("selectionchange", capture);
      document.removeEventListener("keyup", keyUp);
      document.removeEventListener("keydown", escape);
      window.removeEventListener("resize", capture);
    };
  }, [readerOpen, isEditing, guidedPassage, onRewritePassage, isWriting, readerContents]);

  useEffect(() => {
    const previousContent = previousDraftContentRef.current.trim();
    const nextContent = draftWorkspace?.content.trim() ?? "";
    const appendedSection =
      Boolean(nextContent) &&
      nextContent.length > previousContent.length &&
      (!previousContent || nextContent.startsWith(previousContent));

    const preservePosition = suppressDraftAutoScroll.current;
    if (previousDraftContentRef.current !== (draftWorkspace?.content ?? "")) suppressDraftAutoScroll.current = false;
    if (!preservePosition && readerOpen && draftWorkspace && appendedSection && readerRef.current) {
      const firstNewParagraphIndex = getParagraphs(previousContent).length;
      requestAnimationFrame(() => {
        const firstNewParagraph = document.querySelector<HTMLElement>(
          `[data-draft-paragraph-index="${firstNewParagraphIndex}"]`,
        );
        const reader = readerRef.current;
        if (!firstNewParagraph || !reader) return;
        const readerTop = reader.getBoundingClientRect().top;
        const paragraphTop = firstNewParagraph.getBoundingClientRect().top;
        reader.scrollTo({
          top: Math.max(0, reader.scrollTop + paragraphTop - readerTop - 82),
          behavior: "smooth",
        });
      });
    }
    previousDraftContentRef.current = nextContent;
  }, [draftWorkspace, readerOpen]);

  function handleScroll() {
    setSelectedPassage(null);
    const reader = readerRef.current;
    if (!reader) return;
    if (rewriteRunningRef.current) pendingScrollRestoreRef.current = reader.scrollTop;
    window.localStorage.setItem(progressKey(storyId), String(reader.scrollTop));
    const marker = reader.scrollTop + reader.clientHeight * 0.3;
    let closestId = orderedChapters[0]?.id ?? null;
    for (const chapter of orderedChapters) {
      const node = chapterRefs.current.get(chapter.id);
      if (node && node.offsetTop <= marker) closestId = chapter.id;
    }
    const draftNode = chapterRefs.current.get("__draft__");
    if (draftNode && draftNode.offsetTop <= marker) closestId = "__draft__";
    setActiveChapterId(closestId);
  }

  function goToChapter(chapterId: string) {
    const reader = readerRef.current;
    const chapter = chapterRefs.current.get(chapterId);
    if (!reader || !chapter) return;
    reader.scrollTo({
      top: Math.max(0, chapter.offsetTop - 72),
      behavior: "smooth",
    });
    setActiveChapterId(chapterId);
  }

  useLayoutEffect(() => {
    if (!readerOpen || !draftFocusKey || !draftWorkspace) return;
    const frame = requestAnimationFrame(() => goToChapter("__draft__"));
    return () => cancelAnimationFrame(frame);
  }, [draftFocusKey, readerOpen, draftWorkspace?.chapterNumber]);

  function moveChapter(direction: -1 | 1) {
    const currentIndex = navigationItems.findIndex(
      (item) => item.id === activeChapterId,
    );
    const fallbackIndex = direction > 0 ? 0 : navigationItems.length - 1;
    const nextIndex = Math.min(
      navigationItems.length - 1,
      Math.max(0, currentIndex < 0 ? fallbackIndex : currentIndex + direction),
    );
    const nextItem = navigationItems[nextIndex];
    if (nextItem) goToChapter(nextItem.id);
  }

  function toggleControls() {
    if (isEditing || document.getSelection()?.toString().trim()) return;
    setControlsVisible((visible) => {
      if (visible) {
        setSettingsVisible(false);
        setGuidanceVisible(false);
      }
      return !visible;
    });
  }

  function toggleGuidance() {
    if (!guidanceVisible) {
      setRewriteChapterId(activeChapterId ?? activeChapter?.id ?? null);
      setRewriteError("");
      setRewriteMessage("");
    }
    setGuidanceVisible((visible) => !visible);
    setSettingsVisible(false);
  }

  async function applyPassageRewrite(target?: ReaderPassage, instruction = rewriteInstruction) {
    if (!onRewritePassage || rewriteRunningRef.current || isWriting) return;
    const chapterId = target?.chapterId ?? rewriteChapterId ?? activeChapterId ?? activeChapter?.id;
    const content = chapterId === "__draft__" ? draftWorkspace?.content
      : orderedChapters.find((chapter) => chapter.id === chapterId)?.content;
    if (!chapterId || content === undefined || (target && target.sourceContent !== content)) {
      setRewriteError("Choose the chapter containing this passage first.");
      return;
    }
    const requestStoryId = storyId;
    setSelectedPassage(null);
    document.getSelection()?.removeAllRanges();
    suppressDraftAutoScroll.current = chapterId === "__draft__";
    rewriteRunningRef.current = true;
    setRewriteRunning(true);
    setRewriteError("");
    setRewriteMessage("");
    pendingScrollRestoreRef.current = readerRef.current?.scrollTop ?? null;
    try {
      const result = await onRewritePassage({ chapterId, sourceContent: content,
        passage: target?.passage ?? rewritePassageText, range: target?.range, instruction });
      if (result.content === content) suppressDraftAutoScroll.current = false;
      if (currentStoryId.current !== requestStoryId) return;
      setRewriteUndo({ chapterId, sourceContent: content, rewrittenContent: result.content });
      setGuidedPassage(null);
      setRewritePassageText("");
      setRewriteMessage("Passage updated in the chapter.");
    } catch (error) {
      suppressDraftAutoScroll.current = false;
      if (currentStoryId.current === requestStoryId) setRewriteError(error instanceof Error ? error.message : "The passage could not be rewritten.");
    } finally {
      rewriteRunningRef.current = false;
      setRewriteRunning(false);
    }
  }

  function undoLastRewrite() {
    if (!rewriteUndo || !onUndoPassageRewrite || isWriting || rewriteRunningRef.current) return;
    pendingScrollRestoreRef.current = readerRef.current?.scrollTop ?? null;
    suppressDraftAutoScroll.current = rewriteUndo.chapterId === "__draft__" && rewriteUndo.sourceContent !== rewriteUndo.rewrittenContent;
    try {
      onUndoPassageRewrite(rewriteUndo);
      setRewriteUndo(null);
      setRewriteError("");
      setRewriteMessage("Previous passage restored.");
    } catch (error) {
      suppressDraftAutoScroll.current = false;
      setRewriteError(error instanceof Error ? error.message : "The rewrite could not be undone.");
    }
  }

  function startEditing() {
    if (!readerRef.current || rewriteRunningRef.current) return;
    const chapterId = activeChapterId ?? activeChapter?.id;
    const chapter = chapterId ? chapterRefs.current.get(chapterId) : null;
    if (chapterId && chapter) {
      pendingChapterAnchorRef.current = {
        chapterId,
        progress: Math.max(
          0,
          Math.min(
            1,
            (readerRef.current.scrollTop - chapter.offsetTop) /
              Math.max(1, chapter.offsetHeight),
          ),
        ),
      };
    } else {
      pendingScrollRestoreRef.current = readerRef.current.scrollTop;
    }
    if (activeChapterId === "__draft__" && draftWorkspace) {
      setEditingChapterId("__draft__");
      setEditTitle(draftWorkspace.title);
      setEditPovCharacter(draftWorkspace.povCharacter);
      setEditContent(draftWorkspace.content);
    } else if (activeChapter) {
      setEditingChapterId(activeChapter.id);
      setEditTitle(activeChapter.title);
      setEditPovCharacter(activeChapter.povCharacter);
      setEditContent(activeChapter.content);
    } else {
      return;
    }
    setSettingsVisible(false);
    setGuidanceVisible(false);
    setIsEditing(true);
  }

  function finishEditing(restore: boolean) {
    if (restore && readerRef.current) {
      const chapterId = editingChapterId;
      const chapter = chapterId ? chapterRefs.current.get(chapterId) : null;
      if (chapterId && chapter) {
        pendingChapterAnchorRef.current = {
          chapterId,
          progress: Math.max(
            0,
            Math.min(
              1,
              (readerRef.current.scrollTop - chapter.offsetTop) /
                Math.max(1, chapter.offsetHeight),
            ),
          ),
        };
      } else {
        pendingScrollRestoreRef.current = readerRef.current.scrollTop;
      }
    }
    setIsEditing(false);
    setEditingChapterId(null);
  }

  function updateEditContent(content: string) {
    if (readerRef.current) {
      pendingScrollRestoreRef.current = readerRef.current.scrollTop;
    }
    setEditContent(content);
  }

  function saveEditing() {
    if (editingDraft) {
      onDraftContentChange?.(editContent);
    } else if (editingChapter) {
      onSaveChapter(editingChapter.id, {
        title: editTitle,
        povCharacter: editPovCharacter,
        content: editContent,
      });
    } else {
      return;
    }
    finishEditing(true);
  }

  function renderParagraph(
    paragraph: string,
    key: string,
    draftParagraphIndex?: number,
    sourceStart?: number,
    sourceEnd?: number,
  ) {
    return (
      <p
        key={key}
        data-draft-paragraph-index={draftParagraphIndex}
        data-source-start={sourceStart}
        data-source-end={sourceEnd}
        className="mb-[1em] whitespace-pre-wrap [overflow-wrap:anywhere]"
      >
        {renderReaderParagraph(paragraph)}
      </p>
    );
  }

  function renderHeading(
    number: number,
    title: string,
    pov: string,
    specialTitle = "",
  ) {
    return (
      <div className="pb-8 pt-3 sm:pb-10">
        {!specialTitle && (
          <p className="font-sans text-xs font-semibold uppercase tracking-[0.2em] text-pink-500">
            Chapter {number}
          </p>
        )}
        <h1 className="mt-3 break-words text-3xl font-bold leading-tight sm:text-4xl">
          {specialTitle || title || `Chapter ${number}`}
        </h1>
        {pov && <p className={`mt-2 italic ${mutedClasses}`}>{pov}</p>}
      </div>
    );
  }

  if (readerOpen && hasReadableContent) {
    return (
      <div
        className={`fixed inset-0 z-[2147483647] isolate h-[100dvh] w-screen overflow-hidden ${themeClasses}`}
      >
        <div
          ref={readerRef}
          onScroll={handleScroll}
          className={`absolute inset-0 overflow-y-auto overscroll-y-contain px-5 py-12 sm:px-8 sm:py-16 ${
            controlsVisible || isEditing ? "pb-48 pt-20" : ""
          }`}
          style={{
            WebkitOverflowScrolling: "touch",
            overflowAnchor: "none",
            fontFamily: "Georgia, 'Times New Roman', serif",
            fontSize: `${readerFontSize}px`,
            lineHeight: readerLineHeight,
          }}
        >
          <main className={`mx-auto w-full ${widthClass(readerWidth)}`}>
            {orderedChapters.map((chapter) => {
              const editingThisChapter =
                isEditing && editingChapterId === chapter.id;
              return (
                <article
                  key={chapter.id}
                  ref={(node) => {
                    if (node) chapterRefs.current.set(chapter.id, node);
                    else chapterRefs.current.delete(chapter.id);
                  }}
                  onClick={editingThisChapter ? undefined : toggleControls}
                  className="min-h-[60dvh] scroll-mt-20 pb-16 sm:pb-24"
                >
                  {editingThisChapter ? (
                    <>
                      <div className="pb-8 pt-3 sm:pb-10">
                        {!specialSectionTitle(chapter) && (
                          <p className="font-sans text-xs font-semibold uppercase tracking-[0.2em] text-pink-500">
                            Chapter {chapter.number}
                          </p>
                        )}
                        <input
                          aria-label="Chapter title"
                          value={editTitle}
                          onChange={(event) => setEditTitle(event.target.value)}
                          className="mt-3 w-full border-0 bg-transparent p-0 font-serif text-3xl font-bold leading-tight text-inherit outline-none sm:text-4xl"
                        />
                        <input
                          aria-label="POV character"
                          value={editPovCharacter}
                          onChange={(event) =>
                            setEditPovCharacter(event.target.value)
                          }
                          className={`mt-2 w-full border-0 bg-transparent p-0 font-serif italic outline-none ${mutedClasses}`}
                        />
                      </div>
                      <textarea
                        ref={editAreaRef}
                        aria-label={
                          `Edit ${sectionLabel(chapter)}`
                        }
                        value={editContent}
                        onChange={(event) =>
                          updateEditContent(event.target.value)
                        }
                        className="block min-h-[65dvh] w-full resize-none overflow-hidden border-0 bg-transparent p-0 font-serif text-inherit caret-pink-500 outline-none"
                        style={{
                          fontSize: `${readerFontSize}px`,
                          lineHeight: readerLineHeight,
                          overflowAnchor: "none",
                        }}
                      />
                    </>
                  ) : (
                    <>
                      {renderHeading(
                        chapter.number,
                        chapter.title,
                        chapter.povCharacter,
                        specialSectionTitle(chapter),
                      )}
                      <div data-reader-content={chapter.id}>
                        {readerParagraphs(chapter.content).map((paragraph, index) =>
                          renderParagraph(paragraph.text, `${chapter.id}-${index}`, undefined, paragraph.start, paragraph.end),
                        )}
                      </div>
                    </>
                  )}
                </article>
              );
            })}

            {draftWorkspace && (
              <article
                ref={(node) => {
                  if (node) chapterRefs.current.set("__draft__", node);
                  else chapterRefs.current.delete("__draft__");
                }}
                onClick={editingDraft ? undefined : toggleControls}
                className="min-h-[70dvh] scroll-mt-20 pb-28"
              >
                {editingDraft ? (
                  <>
                    {renderHeading(
                      draftWorkspace.chapterNumber,
                      draftWorkspace.title,
                      draftWorkspace.povCharacter,
                      draftSpecialTitle,
                    )}
                    <textarea
                      ref={editAreaRef}
                      aria-label={
                        draftSpecialTitle
                          ? `Edit ${draftSpecialTitle} draft`
                          : `Edit Chapter ${draftWorkspace.chapterNumber} draft`
                      }
                      value={editContent}
                      onChange={(event) =>
                        updateEditContent(event.target.value)
                      }
                      className="block min-h-[65dvh] w-full resize-none overflow-hidden border-0 bg-transparent p-0 font-serif text-inherit caret-pink-500 outline-none"
                      style={{
                        fontSize: `${readerFontSize}px`,
                        lineHeight: readerLineHeight,
                        overflowAnchor: "none",
                      }}
                    />
                  </>
                ) : (
                  <>
                    {renderHeading(
                      draftWorkspace.chapterNumber,
                      draftWorkspace.title,
                      draftWorkspace.povCharacter,
                      draftSpecialTitle,
                    )}
                    <div data-reader-content="__draft__">
                      {readerParagraphs(draftWorkspace.content).map((paragraph, index) =>
                        renderParagraph(paragraph.text, `draft-${index}`, index, paragraph.start, paragraph.end),
                      )}
                    </div>
                    {!draftWorkspace.content.trim() && (
                      <p className={mutedClasses}>
                        The chapter draft will appear here.
                      </p>
                    )}
                  </>
                )}
              </article>
            )}
          </main>
        </div>

        {selectedPassage && !isEditing && !isWriting && !rewriteRunning && (
          <div role="toolbar" aria-label="Selected passage actions"
            onPointerDown={event => event.preventDefault()}
            className="fixed z-[60] flex w-[264px] max-w-[calc(100vw-16px)] gap-1 rounded-xl border border-white/20 bg-neutral-950 p-1 text-sm font-semibold text-white shadow-xl"
            style={{ left: selectedPassage.left, top: selectedPassage.top }}>
            <button type="button" className="min-h-11 flex-1 rounded-lg px-3 hover:bg-white/10 focus:bg-white/10"
              onClick={() => void applyPassageRewrite(selectedPassage, "Repair and replace this passage so it makes sense in the scene. Use the surrounding prose to fix confusing dialogue, faulty logic, unnecessary repetition or misplaced thoughts. Remove what does not work and write the strongest coherent replacement, rather than paraphrasing the same lines. Keep the intended scene development, established facts, character voice, POV and tense. The replacement may be shorter or structurally different; do not pad it to match the original length. Return only the replacement for the selected text.")}>Change this</button>
            <button type="button" className="min-h-11 flex-1 rounded-lg bg-pink-500 px-3"
              onClick={() => { setGuidedPassage(selectedPassage); setSelectedPassage(null); setSelectionInstruction(""); setRewriteError(""); document.getSelection()?.removeAllRanges(); }}>Guide this</button>
          </div>
        )}
        {guidedPassage && (
          <PassageGuideDialog passage={guidedPassage.passage} instruction={selectionInstruction}
            onInstruction={setSelectionInstruction} busy={rewriteRunning} error={rewriteError}
            onClose={() => { setGuidedPassage(null); setRewriteError(""); }}
            onApply={() => void applyPassageRewrite(guidedPassage, selectionInstruction)} />
        )}
        {!isEditing && (rewriteRunning || rewriteMessage || (rewriteError && !guidedPassage) || rewriteUndo) && (
          <div className={`absolute inset-x-3 top-16 z-50 mx-auto flex max-w-xl items-center gap-3 rounded-xl border p-3 font-sans text-sm shadow-lg ${chromeClasses}`}>
            <p className="min-w-0 flex-1" role={rewriteError ? "alert" : "status"}>{rewriteRunning ? "Rewriting passage..." : rewriteError || rewriteMessage}</p>
            {rewriteUndo && onUndoPassageRewrite && <button type="button" onClick={undoLastRewrite} disabled={isWriting || rewriteRunning}
              className="min-h-11 rounded-lg border border-current/20 px-3 font-semibold disabled:opacity-40">Undo</button>}
            {!rewriteRunning && <button type="button" aria-label="Dismiss rewrite message" className="min-h-11 px-2"
              onClick={() => { setRewriteMessage(""); setRewriteError(""); setRewriteUndo(null); }}>×</button>}
          </div>
        )}

        {(controlsVisible || isEditing) && (
          <header
            className={`absolute inset-x-0 top-0 z-40 flex min-h-14 items-center justify-between border-b px-3 py-2 backdrop-blur ${chromeClasses}`}
          >
            <button
              type="button"
              onClick={isEditing ? () => finishEditing(true) : onCloseReader}
              className="flex min-h-10 items-center rounded-lg px-3 font-semibold"
            >
              {isEditing ? "Cancel" : "‹ Back"}
            </button>
            <div className="min-w-0 flex-1 px-2 text-center">
              <p className="truncate text-sm font-semibold">{storyTitle}</p>
              {isEditing ? (
                <p className="text-xs opacity-60">
                  {editingDraft
                    ? draftSpecialTitle
                      ? `${draftSpecialTitle} draft`
                      : `Chapter ${draftWorkspace?.chapterNumber ?? ""} draft`
                    : editingChapter
                      ? sectionLabel(editingChapter)
                      : "Editing"}
                </p>
              ) : (
                <select
                  aria-label="Select chapter"
                  value={activeChapterId ?? navigationItems[0]?.id ?? ""}
                  onChange={(event) => goToChapter(event.target.value)}
                  className="max-w-full cursor-pointer border-0 bg-transparent text-center text-xs font-semibold text-inherit opacity-70 outline-none"
                >
                  {navigationItems.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </select>
              )}
            </div>
            {isEditing ? (
              <button
                type="button"
                onClick={saveEditing}
                className="rounded-lg bg-pink-500 px-4 py-2 text-sm font-semibold text-white"
              >
                Save
              </button>
            ) : (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    setSettingsVisible((visible) => !visible);
                    setGuidanceVisible(false);
                  }}
                  className="flex h-10 min-w-10 items-center justify-center rounded-full px-2 font-semibold"
                >
                  Aa
                </button>
                {onRefreshStory && <button type="button" disabled={isWriting || rewriteRunning} onClick={onRefreshStory} className="rounded-lg border border-current/15 px-3 py-2 text-sm disabled:opacity-40">Refresh</button>}
                <button
                  type="button"
                  onClick={startEditing}
                  disabled={rewriteRunning || (
                    !activeChapter &&
                    !(activeChapterId === "__draft__" && draftWorkspace)
                  )}
                  className="rounded-lg bg-pink-500 px-3 py-2 text-sm font-semibold text-white disabled:opacity-40"
                >
                  Edit
                </button>
              </div>
            )}
          </header>
        )}

        {controlsVisible && !isEditing && (
          <footer
            className={`absolute inset-x-0 bottom-0 z-40 max-h-[65dvh] overflow-y-auto border-t px-3 pb-[max(10px,env(safe-area-inset-bottom))] pt-2 backdrop-blur ${chromeClasses}`}
          >
            {settingsVisible && (
              <div className="mx-auto mb-2 max-w-2xl space-y-3 rounded-xl border border-current/10 p-3">
                <div className="flex gap-2">
                  {(["light", "sepia", "dark"] as const).map((theme) => (
                    <button
                      key={theme}
                      type="button"
                      onClick={() => setReaderTheme(theme)}
                      className={`flex-1 rounded-lg border px-2 py-2 text-sm capitalize ${
                        readerTheme === theme
                          ? "border-pink-500 bg-pink-500 text-white"
                          : "border-current/20"
                      }`}
                    >
                      {theme}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="flex items-center justify-between rounded-lg border border-current/10 p-2">
                    <span className="text-xs">Font</span>
                    <button
                      type="button"
                      onClick={() =>
                        setReaderFontSize((size) => Math.max(14, size - 1))
                      }
                      className="px-2"
                    >
                      A-
                    </button>
                    <span className="text-sm">{readerFontSize}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setReaderFontSize((size) => Math.min(30, size + 1))
                      }
                      className="px-2"
                    >
                      A+
                    </button>
                  </div>
                  <div className="flex items-center justify-between rounded-lg border border-current/10 p-2">
                    <span className="text-xs">Spacing</span>
                    <button
                      type="button"
                      onClick={() =>
                        setReaderLineHeight((height) =>
                          Math.max(1.3, Number((height - 0.1).toFixed(1))),
                        )
                      }
                      className="px-2"
                    >
                      -
                    </button>
                    <span className="text-sm">
                      {readerLineHeight.toFixed(1)}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setReaderLineHeight((height) =>
                          Math.min(2.4, Number((height + 0.1).toFixed(1))),
                        )
                      }
                      className="px-2"
                    >
                      +
                    </button>
                  </div>
                </div>
                <div className="flex gap-2">
                  {(["narrow", "medium", "wide"] as const).map((width) => (
                    <button
                      key={width}
                      type="button"
                      onClick={() => setReaderWidth(width)}
                      className={`flex-1 rounded-lg border px-2 py-2 text-sm capitalize ${
                        readerWidth === width
                          ? "border-pink-500 bg-pink-500 text-white"
                          : "border-current/20"
                      }`}
                    >
                      {width}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {guidanceVisible && onRewritePassage && (
              <div className="mx-auto mb-3 max-w-3xl space-y-2">
                <p className="text-sm font-semibold">
                  Rewrite passage in {rewriteChapterId === "__draft__" ? "current draft"
                    : navigationItems.find((item) => item.id === rewriteChapterId)?.label ?? "current chapter"}
                </p>
                <label className="block text-xs">
                  Passage to rewrite
                  <textarea
                    aria-label="Passage to rewrite"
                    value={rewritePassageText}
                    onChange={(event) => setRewritePassageText(event.target.value)}
                    disabled={rewriteRunning}
                    placeholder="Paste the exact section copied from this chapter."
                    rows={4}
                    className="mt-1 w-full resize-y rounded-xl border border-current/20 bg-transparent px-3 py-2 text-sm outline-none focus:border-pink-500 disabled:opacity-50"
                  />
                </label>
                <label className="block text-xs">
                  Rewrite instruction
                  <textarea
                    aria-label="Rewrite instruction"
                    value={rewriteInstruction}
                    onChange={(event) => setRewriteInstruction(event.target.value)}
                    disabled={rewriteRunning}
                    placeholder="rewrite this, or AION: rewrite this, followed by what you want changed"
                    rows={2}
                    className="mt-1 w-full resize-y rounded-xl border border-current/20 bg-transparent px-3 py-2 text-sm outline-none focus:border-pink-500 disabled:opacity-50"
                  />
                </label>
                <div className="flex items-center justify-between gap-3">
                  <p className="text-xs opacity-70">Use AION: at the start of your instruction to choose Aion.</p>
                  <button type="button" onClick={() => void applyPassageRewrite()}
                    disabled={isWriting || rewriteRunning || !rewritePassageText.trim()}
                    className="shrink-0 rounded-lg bg-pink-500 px-3 py-2 text-sm font-semibold text-white disabled:opacity-40">
                    {rewriteRunning ? "Rewriting..." : "Rewrite passage"}
                  </button>
                </div>
                {rewriteError && <p role="alert" className="text-sm text-red-500">{rewriteError}</p>}
                {rewriteMessage && <p role="status" className="text-sm text-emerald-600">{rewriteMessage}</p>}
              </div>
            )}

            {draftWorkspace && guidanceVisible && (
              <div className="mx-auto mb-2 max-w-3xl">
                <textarea
                  value={draftWorkspace.guidance}
                  disabled={draftWorkspace.isGenerating}
                  onChange={(event) =>
                    onDraftGuidanceChange?.(event.target.value)
                  }
                  placeholder="Tell NovelForge exactly what must happen in the next section."
                  rows={3}
                  className="w-full resize-none rounded-xl border border-current/15 bg-transparent px-4 py-3 text-sm outline-none placeholder:opacity-50 focus:border-pink-500 disabled:opacity-50"
                />
                {(draftWorkspace.repetitionWarnings?.length ?? 0) > 0 && (
                  <div className="mt-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-xs">
                    {draftWorkspace.repetitionWarnings?.map((warning) => (
                      <p key={warning}>{warning}</p>
                    ))}
                  </div>
                )}
              </div>
            )}

            {generationNotice && <p role="status" className="mx-auto mb-2 max-h-20 max-w-3xl overflow-y-auto break-words text-xs leading-5">{generationNotice}</p>}
            <div className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-1">
                <button
                  type="button"
                  aria-label="Previous chapter"
                  disabled={activeNavigationIndex <= 0}
                  onClick={() => moveChapter(-1)}
                  className="rounded-lg px-2 py-2 text-xl disabled:opacity-20"
                >
                  ‹
                </button>
                <p className="min-w-0 truncate text-xs opacity-60">
                  {activeChapterId === "__draft__" && draftWorkspace
                    ? `Draft, ${countWords(draftWorkspace.content)} words`
                    : activeChapter
                      ? sectionLabel(activeChapter)
                      : "Continuous reading"}
                </p>
                <button
                  type="button"
                  aria-label="Next chapter"
                  disabled={
                    activeNavigationIndex < 0 ||
                    activeNavigationIndex >= navigationItems.length - 1
                  }
                  onClick={() => moveChapter(1)}
                  className="rounded-lg px-2 py-2 text-xl disabled:opacity-20"
                >
                  ›
                </button>
              </div>
              {onOpenChapterPlan && (
                <button
                  type="button"
                  onClick={onOpenChapterPlan}
                  className="rounded-lg px-3 py-2 text-sm font-semibold"
                >
                  Plan
                </button>
              )}
              {(onRewritePassage || draftWorkspace) && (
                <button type="button" onClick={toggleGuidance}
                  aria-expanded={guidanceVisible}
                  className="rounded-lg border border-current/15 px-3 py-2 text-sm font-semibold">
                  Guide
                </button>
              )}
              {draftWorkspace && activeChapterId !== "__draft__" && <button type="button" disabled={isWriting || rewriteRunning} onClick={() => goToChapter("__draft__")} className="rounded-lg border border-pink-500/40 px-3 py-2 text-sm font-semibold">Open Chapter {draftWorkspace.chapterNumber} draft</button>}
              {draftWorkspace && onCompleteDraft && <button type="button" onClick={onCompleteDraft} disabled={draftWorkspace.isGenerating || rewriteRunning || !draftWorkspace.content.trim()} className="rounded-lg border border-emerald-600/40 px-3 py-2 text-sm font-semibold text-emerald-700 disabled:opacity-40">Complete chapter {draftWorkspace.chapterNumber}</button>}
              {draftWorkspace?.content.includes("[[AION_SCENE_") && onGenerateNextSection && (
                <button type="button" onClick={onGenerateNextSection}
                  disabled={draftWorkspace.isGenerating || rewriteRunning}
                  className="rounded-lg bg-pink-500 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40">
                  {draftWorkspace.isGenerating ? "Writing..." : "Retry AION scene"}
                </button>
              )}
              {draftWorkspace && onDiscardDraft && (
                <button type="button"
                  onClick={() => {
                    if (window.confirm("Discard this unfinished chapter draft? Saved chapters will stay unchanged.")) onDiscardDraft();
                  }}
                  disabled={draftWorkspace.isGenerating || rewriteRunning}
                  className="rounded-lg border border-current/15 px-3 py-2 text-sm disabled:opacity-40">
                  Discard draft
                </button>
              )}
              {draftWorkspace && !draftWorkspace.content.includes("[[AION_SCENE_") && activeChapterId === "__draft__" && (
                <>
                  <button
                    type="button"
                    disabled={
                      draftWorkspace.isGenerating ||
                      !draftWorkspace.content.trim()
                    }
                    onClick={onGenerateNextSection}
                    className="rounded-lg bg-pink-500 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40"
                  >
                    {draftWorkspace.isGenerating
                      ? "Writing..."
                      : "Generate next"}
                  </button>
                </>
              )}
            </div>

            {draftWorkspace && guidanceVisible && (
              <div className="mx-auto mt-2 flex max-w-3xl flex-wrap justify-end gap-2 text-xs">
                {onRewriteLastSection && (
                  <button
                    type="button"
                    onClick={onRewriteLastSection}
                    disabled={draftWorkspace.isGenerating}
                    className="rounded-lg border border-current/15 px-3 py-2 disabled:opacity-40"
                  >
                    Rewrite last
                  </button>
                )}


              </div>
            )}
          </footer>
        )}
      </div>
    );
  }

  return (
    <section className="w-full px-3 py-4 sm:px-5 sm:py-8">
      <div className="rounded-2xl border border-white/10 bg-white/5 p-3 sm:p-6">
        <p className="text-xs font-semibold uppercase tracking-[0.25em] text-pink-500">
          Chapters
        </p>
        <h2 className="mt-2 text-2xl font-semibold">
          {chapters.length === 0
            ? "No chapters yet"
            : `${chapters.length} ${chapters.length === 1 ? "chapter" : "chapters"}`}
        </h2>
        <p className="mt-3 leading-7 text-neutral-400">
          {chapters.length === 0
            ? "Chapters generated through the conversation will appear here."
            : "Select this story from Your Stories to open the complete book."}
        </p>
      </div>
    </section>
  );
}


