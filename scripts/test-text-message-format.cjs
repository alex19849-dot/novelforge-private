const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const Module = require('node:module');

const filename = require('node:path').resolve(__dirname, '../lib/text-message-format.ts');
const source = fs.readFileSync(filename, 'utf8');
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const moduleForTest = new Module(filename, module);
moduleForTest._compile(js, filename);
const { textMessageCandidates, applyTextMessageRepairs } = moduleForTest.exports;

const chapter = `My phone lights up.\n\n*Out of clinical early. Coming by for my keys.*\n\nI touch my pocket. *Yes. Come through the lobby door.*\n\nShe sends back a heart.\n\n*One guy does.*\n\n**Shared asset under review.**\n\nAn ordinary *inner thought* stays as written.`;
const candidates = textMessageCandidates(chapter);
assert.deepEqual(candidates.map(c => c.index), [1, 2, 4]);
const fixed = applyTextMessageRepairs(chapter, candidates, [
  { index: 1, replacement: 'PAIGE: Out of clinical early. Coming by for my keys.' },
  { index: 2, replacement: 'I touch my pocket.\n\nJAVI: Yes. Come through the lobby door.' },
  { index: 4, replacement: 'JAVI: One guy does.' },
]);
assert.match(fixed, /PAIGE: Out of clinical early/);
assert.match(fixed, /\n\nJAVI: Yes/);
assert.match(fixed, /\*\*Shared asset under review\.\*\*/);
assert.match(fixed, /\*inner thought\*/);
const partiallyFixed = applyTextMessageRepairs(chapter, candidates, [
  { index: 1, replacement: 'PAIGE: Coming by for my keys.' },
  { index: 2, replacement: 'I touch my pocket.\nJAVI: Yes. Come through the lobby door.' },
  { index: 4, replacement: candidates[2].paragraph },
]);
assert.match(partiallyFixed, /\*Out of clinical early\. Coming by for my keys\.\*/);
assert.match(partiallyFixed, /\nJAVI: Yes\. Come through the lobby door\./);
assert.match(partiallyFixed, /\*One guy does\.\*/);
assert.equal(applyTextMessageRepairs(chapter, candidates, null), chapter);
assert.equal(applyTextMessageRepairs(chapter, candidates, candidates.map(c => ({ index: c.index, replacement: c.paragraph }))), chapter);
console.log('Text message formatting checks passed.');
