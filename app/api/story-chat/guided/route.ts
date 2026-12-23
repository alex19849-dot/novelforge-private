import { CHAPTER_CONTINUITY_INSTRUCTION, recentChapterContinuity, requestedStoryLength, storyArcFrom, STORY_LENGTHS } from "../../../../lib/story-arc";
import OpenAI from "openai";
import { createClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { jobAdmin } from "../../../../lib/social-job-db";

export const runtime = "nodejs";
export const maxDuration = 300;

const words = (value: unknown, max = 2000) => typeof value === "string" ? value.trim().slice(0, max) : "";
const fullText = (value: unknown) => typeof value === "string" ? value.trim() : "";
const list = (value: unknown, max = 30) => Array.isArray(value) ? value.filter((v): v is string => typeof v === "string").map(v => words(v, 350)).filter(Boolean).slice(0, max) : [];
const json = (value: unknown, status = 200) => NextResponse.json(value, { status, headers: { "Cache-Control": "no-store" } });

async function owner(request: Request, storyId: string) {
  const token = request.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token) return null;
  const auth = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await auth.auth.getUser(token);
  if (error || !data.user) return null;
  const { data: story } = await jobAdmin().from("stories").select("id").eq("id", storyId).eq("user_id", data.user.id).maybeSingle();
  return story ? data.user.id : null;
}

async function modelJson(openai: OpenAI, instruction: string, input: unknown) {
  const result = await openai.responses.create({
    model: "gpt-5.6-terra",
    reasoning: { effort: "low" },
    input: [
      { role: "system", content: `${instruction}\nReturn a JSON object only. All romantic characters are adults aged 18 or older. Use names and locations that suit the actual setting, never a stock fantasy name unless the author asks for it.` },
      { role: "user", content: JSON.stringify(input) },
    ],
    text: { format: { type: "json_object" } },
  });
  if (!result.output_text) throw new Error("NovelForge returned no story ideas.");
  return JSON.parse(result.output_text) as Record<string, unknown>;
}

async function artwork(openai: OpenAI, userId: string, storyId: string, prompt: string, label: string) {
  const result = await openai.images.generate({
    model: "gpt-image-2",
    prompt: `A polished, lifelike editorial visual reference for an original romance novel. ${prompt}. Show only an atmospheric setting or fully clothed adults in an everyday scene. No nudity or sexual activity. Convincing light and clothing, no text, lettering, logos, watermark or book cover. Distinct composition.`,
    n: 1, size: "1024x1536", quality: "medium", output_format: "jpeg", output_compression: 88,
  });
  const base64 = result.data?.[0]?.b64_json;
  if (!base64) throw new Error(`No image was returned for ${label}.`);
  const path = `story-assets/${userId}/${storyId}/${crypto.randomUUID()}.jpg`;
  const db = jobAdmin();
  const { error } = await db.storage.from("social-media").upload(path, Buffer.from(base64, "base64"), { contentType: "image/jpeg", upsert: false });
  if (error) throw new Error(`Could not save the ${label} image: ${error.message}`);
  return db.storage.from("social-media").getPublicUrl(path).data.publicUrl;
}

async function optionalArtwork(openai: OpenAI, userId: string, storyId: string, prompt: string, label: string) {
  try {
    return await artwork(openai, userId, storyId, prompt, label);
  } catch (error) {
    // A visual is optional. Keep the completed concept and its place in the set.
    console.warn("Story visual unavailable", { label, status: error instanceof OpenAI.APIError ? error.status : undefined });
    return "";
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json() as Record<string, unknown>;
    const storyId = words(body.storyId, 100);
    const userId = await owner(request, storyId);
    if (!userId) return json({ error: "Sign in and save this story before creating visual ideas." }, 401);
    if (!process.env.OPENAI_API_KEY) return json({ error: "Story generation is not configured." }, 503);
    const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    const action = words(body.action, 30);

    if (action === "ideas") {
      const requestText = fullText(body.request);
      if (!requestText) return json({ error: "Tell NovelForge what kind of story you want." }, 400);
      const rejected = list(body.rejected, 100);
      const count = body.count === 1 ? 1 : 3;
      const result = await modelJson(openai, `Give exactly ${count} distinct, commercially interesting MM romance story concept${count === 1 ? "" : "s"}. Each must have a concise title, a readable 4–6 sentence synopsis covering both leads, what each wants, the risk they pose to each other, and the external conflict, plus a short distinction describing its unique engine. Follow the requested tone and heat in the concept. Include a concrete visualPrompt for an atmospheric image of the setting, a story-specific object or fully clothed adult characters. Keep the visualPrompt nonsexual even if the novel is high heat; the story synopsis may still describe its adult romance accurately. The concepts must differ from all rejected or already displayed ideas in central situation, relationship dynamic and external conflict, not merely wording or names. Never recycle rejected ideas. Do not force a chapter count, investigation plot or fixed escalation. Return {"ideas":[{"title":"","synopsis":"","distinction":"","visualPrompt":""}]}.`, { request: requestText, rejected });
      const candidates = Array.isArray(result.ideas) ? result.ideas : [];
      if (candidates.length !== count) throw new Error("NovelForge did not return the requested story ideas. Try again.");
      const reviewed = await modelJson(openai, `Review each candidate independently against the complete author request. Treat explicit requirements and exclusions as constraints on every idea unless the author assigns them to specific options. Respect explicitly requested choices and preferences at their stated strength. If a required detail is missing or contradicted, or a candidate includes something the author excluded, revise that candidate so its synopsis clearly reflects the request. Keep it distinct from the other candidates and rejected ideas. Retain settings, characters and plot details the author left open where possible. Do not add requirements or flatten the ideas into the same plot. Keep any matching candidate as is. Keep visuals nonsexual. Return {"reviews":[{"replacement":null}]} in candidate order, with exactly one entry per candidate. Use null only if the candidate passes; otherwise replacement must contain title, synopsis, distinction and visualPrompt.`, { request: requestText, rejected, candidates });
      if (!Array.isArray(reviewed.reviews) || reviewed.reviews.length !== count) {
        throw new Error("NovelForge could not check every idea against your request. Try again.");
      }
      const raw = reviewed.reviews.map((entry, index) => {
        if (!entry || typeof entry !== "object" || !("replacement" in entry)) {
          throw new Error("NovelForge returned an incomplete idea check. Try again.");
        }
        return entry.replacement === null ? candidates[index] : entry.replacement;
      });
      const ideas = await Promise.all(raw.map(async (value, index) => {
        const idea = value && typeof value === "object" ? value as Record<string, unknown> : {};
        const title = words(idea.title, 100), synopsis = fullText(idea.synopsis), distinction = fullText(idea.distinction);
        if (!title || !synopsis || !distinction) throw new Error("An idea was incomplete. Try another set.");
        return { id: crypto.randomUUID(), title, synopsis, distinction,
          imageUrl: await optionalArtwork(openai, userId, storyId, words(idea.visualPrompt, 700) || "An atmospheric location or distinctive object from this story, with no people.", `idea ${index + 1}`) };
      }));
      return json({ ideas });
    }

    if (action === "select") {
      const concept = body.concept && typeof body.concept === "object" ? body.concept as Record<string, unknown> : {};
      const title = words(concept.title, 100), synopsis = fullText(concept.synopsis), distinction = fullText(concept.distinction);
      if (!title || !synopsis) return json({ error: "Choose a story idea first." }, 400);
      const { data: otherStories } = await jobAdmin().from("stories").select("form").eq("user_id", userId).limit(500);
      const priorNames = [...new Set([...list(body.priorNames, 200), ...(otherStories ?? []).flatMap(story => {
        const bible = story.form as { characters?: unknown } | null;
        return list(bible?.characters, 40).map(entry => entry.split(":")[0]);
      })])].slice(0, 500);
      const length = requestedStoryLength(words(body.request)) ?? "novel";
      const direction = `Develop this chosen MM romance in one step, no questionnaire. Return {"relationship":"","subgenre":"","setting":"","pov":"","heatLevel":"","burnPacing":"","heatTrajectory":"","tropes":[""],"notes":[""],"acts":[{"goal":"","turningPoint":""}],"characters":[{"name":"","description":"","visualPrompt":""},{"name":"","description":"","visualPrompt":""}],"world":{"label":"","description":"","visualPrompt":""}}. Exactly two distinct adult leads. Give each a concrete ambition, a line he would cross and a choice that costs him something when the premise calls for moral ambiguity. Give each a short voice profile in the character description covering vocabulary, rhythm, how he talks under pressure and one short sample line. Match the period and the author's register. Write heatTrajectory as an editable, story-specific plan covering the first on-page intimacy beat, its intended frequency when requested and how it develops across the three acts. For a requested frequent-heat story, establish it early and carry it through the acts, tying it to character decisions and plot consequences. Respect lower heat and explicit author boundaries. Leave the exact chapter placement flexible unless the author specifies it. Believable varied full names, including surnames; avoid reused first names and surnames from prior books. Never default to Blackthorn or Mercer. Real-world places where suitable, plausible fictional places otherwise. Supply exactly three flexible acts for the requested format. For each, give a concrete story-specific goal and a decisive turning point. Act 1 sets up the premise and ends in a choice that changes the relationship or stakes. Act 2 develops both arcs and ends in a consequential choice or complication. Act 3 pays off the major threads and describes the intended ending. Honor any acts or ending the author already supplied. Scale the number of threads and complexity to the format. Leave chapter events and the route between turning points open to author choices. Visual prompts describe a fully clothed adult character or an atmospheric setting, never sexual activity; the Bible can retain the author's requested heat.`;
      let result = await modelJson(openai, direction, { title, synopsis, distinction, authorRequest: fullText(body.request), format: STORY_LENGTHS[length], priorNames });
      const taken = new Set(priorNames.map(name => name.toLowerCase().trim()));
      const takenFirst = new Set(priorNames.map(name => name.toLowerCase().trim().split(/\s+/)[0]));
      const takenLast = new Set([...priorNames.map(name => name.toLowerCase().trim().split(/\s+/).at(-1)), "blackthorn", "mercer"]);
      for (let attempt = 0; attempt < 2; attempt++) {
        const names = (Array.isArray(result.characters) ? result.characters : []).map(character => words((character as Record<string, unknown>)?.name, 100).toLowerCase());
        const firstNames = names.map(name => name.split(/\s+/)[0]);
        const surnames = names.map(name => name.split(/\s+/).at(-1));
        if (names.length === 2 && names[0] !== names[1] && firstNames[0] !== firstNames[1] && surnames[0] !== surnames[1] && names.every((name, i) => name && !taken.has(name) && !takenFirst.has(firstNames[i]) && !takenLast.has(surnames[i]))) break;
        if (attempt === 1) throw new Error("NovelForge could not find distinct names. Ask for another set.");
        result = await modelJson(openai, direction, { title, synopsis, distinction, authorRequest: fullText(body.request), format: STORY_LENGTHS[length], priorNames, rejectedNames: names });
      }
      const arc = storyArcFrom({ length, acts: result.acts });
      if (!arc) throw new Error("The three-act plan was incomplete. Try opening this idea again.");
      const rawCharacters = Array.isArray(result.characters) ? result.characters : [];
      if (rawCharacters.length !== 2) throw new Error("The character setup was incomplete. Try again.");
      const world = result.world && typeof result.world === "object" ? result.world as Record<string, unknown> : {};
      const candidates = [...rawCharacters, world].map(v => v && typeof v === "object" ? v as Record<string, unknown> : {});
      const assets = await Promise.all(candidates.map(async (value, index) => {
        const label = words(value.name || value.label, 100), description = fullText(value.description);
        if (!label || !description) throw new Error("The visual setup was incomplete. Try again.");
        return { id: crypto.randomUUID(), label, description, imageUrl: await optionalArtwork(openai, userId, storyId, words(value.visualPrompt, 800) || (index === 2 ? "Atmospheric view of a story setting with distinctive architecture and light." : "Portrait of an adult fictional character in everyday clothing, with a contextual background."), index === 2 ? "world" : "character") };
      }));
      const characters = assets.slice(0, 2).map(asset => `${asset.label}: ${asset.description}`);
      const bible = { arc, premise: synopsis, relationship: words(result.relationship, 500), subgenre: words(result.subgenre, 100), setting: fullText(result.setting) || assets[2].description,
        pov: words(result.pov, 100) || "First person present", heatLevel: words(result.heatLevel, 100) || "Author directed", burnPacing: words(result.burnPacing, 100) || "Author directed",
        tropes: list(result.tropes, 10), characters, notes: [
          distinction && `What makes this story distinct: ${distinction}`,
          fullText(result.heatTrajectory) && `Heat trajectory: ${fullText(result.heatTrajectory)}`,
          ...list(result.notes, 10),
        ].filter(Boolean) };
      return json({ title, bible, assets });
    }

    if (action === "directions") {
      const chapter = typeof body.chapter === "string" ? body.chapter.trim().slice(-15000) : "";
      if (!chapter) return json({ error: "Finish the chapter before choosing what happens next." }, 400);
      const recentChapters = recentChapterContinuity(Array.isArray(body.recentChapters) ? body.recentChapters.slice(-3).filter((value): value is { number: number; content: string } => Boolean(value && Number.isInteger(value.number) && typeof value.content === "string")) : []);
      const result = await modelJson(openai, `${CHAPTER_CONTINUITY_INSTRUCTION}\n\nSuggest exactly three fresh, specific and distinct ways the NEXT chapter could move, grounded in the accepted chapter ending and established continuity. Each direction is a mini-outline for the whole chapter, with 3 to 5 distinct, chronological beats. Each beat is one concise sentence describing an event, choice or consequence that changes the situation. Develop a causal sequence: a concrete opening action, a complication or discovery that changes what a character does, then a consequential choice or outcome. Where natural, progress both an existing plot thread and a relationship or character thread. Use multiple scenes when the story calls for them. Never stretch one conversation, argument or encounter into several restatements. When approved guidance deliberately limits events, use only the developments it permits, even if that makes the outline shorter. Vary the balance of romance, humour and external complication. When the author or Story Bible calls for dark romance, carry that tone through concrete choices and consequences. Let established morally grey leads press an advantage, hold a grudge, or double down when the stakes and their motives support it. Retreat, apology, reconciliation or redemption must follow from character motive, consequences or author direction. Keep both leads active and give them choices that can worsen the conflict. Follow approved beats, exclusions and the ending. All three choices must preserve the story bible, continuity, any approved guidance and its exact planned ending. Vary the route through required beats, never replace or contradict them. Use pacingGuidance to identify the next unresolved turning point. Each option must show the specific change that advances or delivers that turning point and land on a distinct consequence. Vary how the leads get there within the approved ending. Treat length as flexible. Read the saved heat trajectory and accepted chapters to decide whether an intimacy beat belongs next. If it is due, offer three different ways to integrate it into character choices and plot consequences. Follow any approved chapter guidance and its endpoint over general heat pacing. Return {"directions":[{"title":"","beats":[""]}]}.`, { number: body.number, bible: body.bible, pacingGuidance: words(body.pacingGuidance, 7000), memory: body.memory, unresolvedThreads: list(body.unresolvedThreads, 20), recentChapters, chapter, approvedGuidance: words(body.approvedGuidance, 24000) });
      const raw = Array.isArray(result.directions) ? result.directions : [];
      if (raw.length !== 3) throw new Error("NovelForge did not return three next-chapter directions.");
      return json({ directions: raw.map(value => { const item = value && typeof value === "object" ? value as Record<string, unknown> : {}; const beats = Array.isArray(item.beats) ? item.beats.map(fullText).filter(Boolean) : []; if (beats.length < (fullText(body.approvedGuidance) ? 1 : 3)) throw new Error("A chapter direction came back with too few events. Try again."); return { id: crypto.randomUUID(), title: words(item.title, 90), direction: beats.map((beat, index) => `${index + 1}. ${beat}`).join("\n") }; }) });
    }
    return json({ error: "Unknown guided-story action." }, 400);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Story creation failed.";
    const safetyRejection = /safety_violations|rejected by the safety system|content_policy_violation/i.test(message);
    return json({ error: safetyRejection ? "The provider declined this request. Your saved ideas are unchanged; try another direction." : message }, safetyRejection ? 422 : 500);
  }
}
