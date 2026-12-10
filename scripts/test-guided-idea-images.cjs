const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const ts = require(process.env.NOVELFORGE_TEST_TYPESCRIPT || 'typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

let mode = 'ideas';
let imageCalls = [];
class FakeOpenAI {
  constructor() {
    this.responses = { create: async () => {
      if (mode === 'rejected') throw new Error('400 rejected by the safety system req_private safety_violations=[sexual]');
      return { output_text: JSON.stringify(mode === 'ideas' ? {
        ideas: [1, 2, 3].map(i => ({ title: `Idea ${i}`, synopsis: `Two adults in story ${i} fall in love.`, distinction: `Distinct engine ${i}`, visualPrompt: `A fully clothed adult at location ${i}` })),
      } : {
        acts: [1, 2, 3].map(i => ({ goal: `Act ${i} goal`, turningPoint: `Act ${i} turning point` })),
        relationship: 'Adult romance', setting: 'Chicago', characters: [1, 2].map(i => ({ name: i === 1 ? 'Alex Harper' : 'Ben Turner', description: `Adult character ${i}`, visualPrompt: `A clothed adult portrait ${i}` })),
        world: { label: 'Chicago', description: 'Urban setting', visualPrompt: 'A city street at dusk' },
      }) };
    } };
    this.images = { generate: async input => {
      imageCalls.push(input.prompt);
      if (imageCalls.length === 1) throw new Error('400 rejected by the safety system req_private safety_violations=[sexual]');
      return { data: [{ b64_json: Buffer.from('test image').toString('base64') }] };
    } };
  }
}
FakeOpenAI.APIError = class APIError extends Error {};
class NextResponse extends Response {
  static json(value, options) { return new NextResponse(JSON.stringify(value), { ...options, headers: { 'content-type': 'application/json', ...options?.headers } }); }
}
const db = {
  from() { return { select() { return this; }, eq() { return this; }, maybeSingle: async () => ({ data: { id: 'story' } }), limit: async () => ({ data: [] }) }; },
  storage: { from() { return { upload: async () => ({ error: null }), getPublicUrl: () => ({ data: { publicUrl: 'https://example.invalid/art.jpg' } }) }; } },
};
function load(file) {
  file = path.resolve(file);
  if (file.endsWith('/lib/social-job-db.ts')) return { jobAdmin: () => db };
  const source = fs.readFileSync(file, 'utf8');
  const result = ts.transpileModule(source, { fileName: file, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true }, reportDiagnostics: true });
  assert(!result.diagnostics?.some(d => d.category === ts.DiagnosticCategory.Error), file);
  const module = { exports: {} };
  new Function('require', 'module', 'exports', result.outputText)(id => {
    if (id === 'openai') return FakeOpenAI;
    if (id === 'next/server') return { NextResponse };
    if (id === '@supabase/supabase-js') return { createClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: 'author' } } }) } }) };
    if (id.startsWith('.')) return load(path.resolve(path.dirname(file), id) + '.ts');
    return require(id);
  }, module, module.exports);
  return module.exports;
}
process.env.OPENAI_API_KEY = 'mock-only';
const route = load('app/api/story-chat/guided/route.ts');
const Flow = load('app/story-chat/components/GuidedFlow.tsx').default;
const request = action => new Request('https://example.invalid/api/story-chat/guided', { method: 'POST', headers: { authorization: 'Bearer test', 'content-type': 'application/json' }, body: JSON.stringify({ action, storyId: 'story', request: 'A short novel, a high-heat adult romance with intimate scenes', concept: { title: 'Chosen', synopsis: 'Two adults fall in love.' } }) });
(async () => {
  const ideasResponse = await route.POST(request('ideas'));
  assert.equal(ideasResponse.status, 200, await ideasResponse.clone().text());
  const { ideas } = await ideasResponse.json();
  assert.equal(ideas.length, 3, 'One image refusal does not discard the ideas');
  assert.equal(ideas[0].imageUrl, '');
  assert(ideas[1].imageUrl && ideas[2].imageUrl);
  assert(ideas[0].synopsis.includes('fall in love'), 'The romance concept stays intact');
  assert(imageCalls.every(prompt => !prompt.includes('high-heat') && !prompt.includes('intimate scenes')), 'The image request excludes the adult story brief');
  const html = renderToStaticMarkup(React.createElement(Flow, { flow: { stage: 'ideas', ideas }, busy: false }));
  assert(html.includes('Visual unavailable. You can still choose this story.'));
  assert.equal((html.match(/Choose this/g) || []).length, 3);

  mode = 'select';
  imageCalls = [];
  const selectResponse = await route.POST(request('select'));
  assert.equal(selectResponse.status, 200);
  const selected = await selectResponse.json();
  assert.equal(selected.assets.length, 3);
  assert.equal(selected.bible.arc.length, 'short novel');
  assert.equal(selected.bible.arc.acts.length, 3);
  assert.equal(selected.assets[0].imageUrl, '');
  assert(selected.bible.characters[0].includes('Adult character 1'));

  mode = 'rejected';
  const rejected = await route.POST(request('ideas'));
  assert.equal(rejected.status, 422);
  const error = await rejected.json();
  assert(!JSON.stringify(error).includes('req_private') && !JSON.stringify(error).includes('safety_violations'));
  console.log('PASS: a declined visual preserves three ideas and selected story details; visual prompts exclude the adult brief; raw provider safety errors are hidden.');
})().catch(error => { console.error(error); process.exitCode = 1; });
