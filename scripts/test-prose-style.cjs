const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const ts = require('typescript');
const { JSDOM } = require('jsdom');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { unzipSync, strFromU8 } = require('fflate');

process.env.OPENAI_API_KEY = process.env.OPENROUTER_API_KEY = 'mock-only';
let output = 'A complete replacement.';
const calls = [];
class AI {
  constructor() {
    this.responses = { create: async request => {
      calls.push(request);
      return { status: 'completed', output_text: output, output: [], usage: {} };
    } };
    this.chat = { completions: { create: async request => {
      calls.push(request);
      return { choices: [{ finish_reason: 'stop', message: { content: output } }], usage: {} };
    } } };
  }
}
class NextResponse extends Response {
  static json(value, options) { return new NextResponse(JSON.stringify(value), options); }
}
function load(file, extra = '') {
  file = path.resolve(file);
  const source = fs.readFileSync(file, 'utf8') + '\n' + extra;
  const result = ts.transpileModule(source, {
    fileName: file,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    reportDiagnostics: true,
  });
  assert.deepEqual(result.diagnostics.filter(d => d.category === ts.DiagnosticCategory.Error), []);
  const module = { exports: {} };
  new Function('require', 'module', 'exports', result.outputText)(id => {
    if (id === 'openai') return AI;
    if (id === 'next/server') return { NextResponse };
    if (id === 'server-only') return {};
    if (id.startsWith('.')) {
      const base = path.resolve(path.dirname(file), id);
      const resolved = [base + '.ts', base + '.tsx'].find(p => fs.existsSync(p));
      if (resolved) return load(resolved);
    }
    return require(id);
  }, module, module.exports);
  return module.exports;
}
const style = load('lib/prose-writer.ts');
const writer = load('app/api/story-chat/write/route.ts', 'export { getPrompt, mainWriterSystemPrompt, repetitionWarnings, validateSection, writeSpecialistScene };');
const brief = JSON.stringify({ chapterNumber: 1, povCharacter: 'Sam', requiredBeats: [{ order: 1, instruction: 'Talk and then leave.', specialistWriter: null }], originalGuidance: 'Talk and then leave.', endpoint: 'Sam leaves.' });
const input = { action: 'start', storyBible: {}, storyState: {}, recentChapters: [], chapterBrief: brief, chapterTitle: 'One', povCharacter: 'Sam', chapterDraft: '', sectionToRewrite: '', sectionInstruction: '', latestUserMessage: '', specialistScenes: [] };
function checkStyle(prompt) {
  assert(prompt.includes(style.PROSE_BALANCE_INSTRUCTION));
  assert(prompt.includes(style.TEXT_MESSAGE_INSTRUCTION));
  assert(prompt.includes('without numerical percentages'));
}

(async () => {
  for (const action of ['start', 'continue', 'rewrite']) {
    for (const handoff of [false, true]) checkStyle(writer.mainWriterSystemPrompt(handoff, action));
    const prompt = writer.getPrompt({ ...input, action });
    checkStyle(prompt);
    assert(prompt.includes('Sam leaves.'));
  }
  const messages = 'JESSE: Are you coming home?\n\nKAINON: Yes, give me ten minutes.\n\nJESSE: Bring something to eat.\n\nKAINON: I already have it.\n\nJESSE: Good.';
  writer.validateSection(messages, 0);
  assert(!writer.repetitionWarnings('', messages, '').some(w => /colons/i.test(w)));
  assert(!writer.repetitionWarnings('', 'A pause—then an answer.', '').some(w => /dash/i.test(w)), 'A natural em dash is permitted');

  output = 'I pause—then close the gate.\n<END_SECTION>';
  await writer.writeSpecialistScene({ scene: { marker: 'unused', instruction: 'Close the gate.', wordTarget: 20 }, assembledDraft: 'I reach for it.', storyBible: {}, storyState: {}, chapterBrief: brief, povCharacter: 'Sam', diagnostics: [], continuation: true });
  checkStyle(calls.at(-1).messages[1].content);

  const rewrite = load('app/api/story-chat/rewrite/route.ts');
  for (const instruction of ['Rewrite this.', 'AION: Rewrite this.']) {
    output = messages;
    const response = await rewrite.POST(new Request('https://example.invalid/rewrite', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chapterContent: 'Before.\n\nOld passage.\n\nAfter.', passage: 'Old passage.', instruction }) }));
    assert.equal(response.status, 200, await response.text());
    checkStyle(calls.at(-1).input?.[1]?.content ?? calls.at(-1).messages?.[1]?.content);
  }
  const aion = load('app/api/story-chat/aion/route.ts');
  const response = await aion.POST({ json: async () => ({ message: 'AION: Rewrite this.\nOld passage.', chapterDraft: 'Old passage.' }) });
  assert.equal(response.status, 200);
  checkStyle(calls.at(-1).messages[1].content);

  const chapterContent = 'I pick up my phone.\n\nJESSE:   Are you coming home?\n\nKAINON: Yes, give me ten minutes.\n\n“See you soon,” I tell him.\n\nI pause—then send another message.\n\n*I should tell him.* He waits. **Now.**\n\n**Shared asset under review. Local instance isolated. You may exit Halo at any time.**\n\nHe checks his phone.\nDAN: On my way.\nNick: Don’t be late.';
  const Panel = load('app/story-chat/components/ChapterPanel.tsx').default;
  const html = renderToStaticMarkup(React.createElement(Panel, {
    storyId: 'test', storyTitle: 'Test', chapters: [{ id: 'one', number: 1, kind: 'chapter', title: 'Chapter 1', povCharacter: 'Sam', content: chapterContent }], readerOpen: true,
    onCloseReader() {}, onSaveChapter() {}, readerTheme: 'light', setReaderTheme() {}, readerFontSize: 18, setReaderFontSize() {}, readerLineHeight: 1.7, setReaderLineHeight() {}, readerWidth: 'medium', setReaderWidth() {},
  }));
  const dom = new JSDOM(html);
  const paragraphs = [...dom.window.document.querySelectorAll('[data-source-start]')];
  const message = paragraphs.find(p => p.textContent.startsWith('JESSE:'));
  assert(message);
  assert.equal(message.querySelector('strong').textContent, 'JESSE:');
  assert.equal(message.querySelector('em').textContent, 'Are you coming home?');
  const thought = paragraphs.find(p => p.textContent.startsWith('*I should tell him.*'));
  assert(thought, 'The inner thought is present in the reader');
  assert.equal(thought.querySelector('em').childNodes[1].textContent, 'I should tell him.');
  assert.equal(thought.querySelectorAll('em')[1].childNodes[1].textContent, 'Now.');
  assert.equal(thought.querySelectorAll('strong').length, 0, 'Double asterisks do not make narration bold');
  assert.equal(thought.querySelectorAll('[hidden]').length, 4, 'Formatting markers are visually hidden');
  const notice = paragraphs.find(p => p.textContent.startsWith('**Shared asset under review.'));
  assert.equal(notice.querySelector('em').childNodes[1].textContent, 'Shared asset under review. Local instance isolated. You may exit Halo at any time.');
  assert.equal(notice.querySelectorAll('strong').length, 0, 'An in-world system notice is italic rather than bold');
  const exchange = paragraphs.find(p => p.textContent.startsWith('He checks his phone.'));
  assert.deepEqual([...exchange.querySelectorAll('strong')].map(node => node.textContent), ['DAN:', 'Nick:'], 'Each text line keeps its sender in bold');
  assert.deepEqual([...exchange.querySelectorAll('em')].map(node => node.textContent), ['On my way.', 'Don’t be late.'], 'Each message body is italic');
  for (const p of paragraphs) assert.equal(p.textContent, chapterContent.slice(+p.dataset.sourceStart, +p.dataset.sourceEnd), 'Styling preserves exact source offsets for passage rewriting');
  const { selectedReaderPassage } = load('app/story-chat/readerSelection.ts');
  const thoughtText = thought.querySelector('em').childNodes[1];
  const range = dom.window.document.createRange();
  range.setStart(thoughtText, 0);
  range.setEnd(thoughtText, thoughtText.textContent.length);
  range.getClientRects = () => [{ left: 10, top: 10, bottom: 20 }];
  const selection = dom.window.getSelection();
  selection.addRange(range);
  const selectedThought = selectedReaderPassage(dom.window.document.querySelector('[data-reader-content]'), () => chapterContent, selection);
  assert.equal(selectedThought?.passage, 'I should tell him.', 'Selecting italic text still maps to the original manuscript');
  assert(!paragraphs.find(p => p.textContent.startsWith('“See')).querySelector('em'), 'Spoken dialogue stays normal');
  dom.window.close();

  const exporter = load('app/api/export-docx/route.ts');
  const doc = await exporter.POST({ json: async () => ({ title: 'Style test', chapters: [{ number: 1, title: 'One', povCharacter: 'Sam', content: chapterContent }] }) });
  assert.equal(doc.status, 200);
  const zip = unzipSync(new Uint8Array(await doc.arrayBuffer()));
  const xml = strFromU8(zip['word/document.xml']);
  assert(xml.includes('I pause—then send another message.'), 'Word export retains the manuscript em dash');
  const word = new JSDOM(xml, { contentType: 'text/xml' });
  const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const runs = [...word.window.document.getElementsByTagNameNS(ns, 'r')];
  const sender = runs.find(r => r.textContent === 'JESSE:');
  const body = runs.find(r => r.textContent === 'Are you coming home?');
  const exportedThought = runs.find(r => r.textContent === 'I should tell him.');
  assert(exportedThought?.getElementsByTagNameNS(ns, 'i').length, 'Word export also italicizes the thought');
  const exportedNotice = runs.find(r => r.textContent.startsWith('Shared asset under review.'));
  assert(exportedNotice?.getElementsByTagNameNS(ns, 'i').length, 'Word export italicizes a double-asterisk notice');
  assert.equal(exportedNotice.getElementsByTagNameNS(ns, 'b').length, 0, 'Word export does not bold that notice');
  assert(sender.getElementsByTagNameNS(ns, 'b').length);
  assert(body.getElementsByTagNameNS(ns, 'i').length);
  assert.equal(sender.parentNode.textContent, 'JESSE:   Are you coming home?');
  const spoken = runs.find(r => r.textContent === '“See you soon,” I tell him.');
  assert(spoken);
  assert.equal(spoken.getElementsByTagNameNS(ns, 'i').length, 0);
  word.window.close();
  console.log('PASS: chapter/continuation/rewrite/specialist prompts, natural em dashes in specialist prose and DOCX export, flexible prose balance, reader message formatting and exact source offsets. No model calls.');
})().catch(error => { console.error(error); process.exitCode = 1; });
