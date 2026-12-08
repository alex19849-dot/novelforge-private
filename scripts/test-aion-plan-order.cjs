const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const filename = path.resolve(__dirname, '../lib/aion-chapter-planner.ts');
const source = fs.readFileSync(filename, 'utf8');
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const moduleForTest = { exports: {} };
new Function('module', 'exports', js)(moduleForTest, moduleForTest.exports);
const { normalizeAionBeatOrder, assertChapterPlanSchema } = moduleForTest.exports;

const schema = { type: 'object', required: ['sectionBrief'], properties: { sectionBrief: { type: 'object', required: ['requiredBeats'], properties: { requiredBeats: { type: 'array', items: { type: 'object', required: ['order', 'instruction', 'specialistWriter'], properties: { order: { type: 'integer' }, instruction: { type: 'string' }, specialistWriter: { anyOf: [{ type: 'string', enum: ['aion'] }, { type: 'null' }] } } } } } } } };
const plan = { sectionBrief: { requiredBeats: [
  { order: null, instruction: 'Begin at the door.', specialistWriter: null },
  { order: 'eleven', instruction: 'End on the interruption.', specialistWriter: 'aion' },
] } };
assert.throws(() => assertChapterPlanSchema(plan, schema), /requiredBeats\[0\]\.order/);
const fixed = normalizeAionBeatOrder(plan);
assertChapterPlanSchema(fixed, schema);
assert.deepEqual(fixed.sectionBrief.requiredBeats.map(beat => beat.order), [1, 2]);
assert.equal(fixed.sectionBrief.requiredBeats[1].instruction, 'End on the interruption.');
assert.equal(fixed.sectionBrief.requiredBeats[1].specialistWriter, 'aion');
assert.equal(plan.sectionBrief.requiredBeats[0].order, null);
const invalid = { sectionBrief: { requiredBeats: [{ order: null, instruction: '', specialistWriter: 'wrong' }] } };
assert.throws(() => assertChapterPlanSchema(normalizeAionBeatOrder(invalid), schema), /specialistWriter/);
assert.match(fs.readFileSync(path.resolve(__dirname, '../app/api/story-chat/route.ts'), 'utf8'), /normalizeAionBeatOrder\(providerOutput\)/);
console.log('Aion beat-order normalization checks passed.');
