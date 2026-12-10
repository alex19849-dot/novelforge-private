const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict'), ts = require(process.env.NOVELFORGE_TEST_TYPESCRIPT || 'typescript');
const React = require('react'), { renderToStaticMarkup } = require('react-dom/server');
const options = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true };
function load(file) {
  file = path.resolve(file);
  const mod = { exports: {} };
  new Function('require','module','exports',ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:options}).outputText)(
    id => id.startsWith('.') ? load(path.resolve(path.dirname(file),id)+'.ts') : require(id), mod, mod.exports);
  return mod.exports;
}
const helper = load('lib/guided-continuation.ts');
const Component = load('app/story-chat/components/GuidedFlow.tsx').default;
const note = 'WRITE CHAPTER 3\nPOV: Robin\nCONTINUITY: Keep the brass key.\nENDPOINT: The door stays closed.';
const disposable = {
  id:'test-book', title:'Throwaway saved story', updatedAt:'2026-12-06T12:00:00Z', chapters:[
    {number:1,content:'The back gate is locked.'},{number:2,content:'Robin pocketed the brass key.'},
  ], storyBible:{premise:'The key cannot leave town.',notes:['The door opens only in the finale.']},
  messages:[{id:1,role:'user',content:note},{id:2,role:'assistant',content:note.replace('closed','open')}],
  storyState:{chapterLedger:[{chapterNumber:1},{chapterNumber:2}],parkedChapterDrafts:[{id:'keep',pending:{draft:'backup prose'}}]},
};
const choices = ['Ask the keeper', 'Check the latch', 'Return to the bridge'].map((title,i)=>({id:String(i),title,direction:title}));
const before = JSON.stringify(disposable), ctx = helper.guidedContinuation(disposable), flow = helper.guidedPanelFlow(disposable);
assert.equal(flow.stage,'selected');
assert.equal(ctx.number,3);
assert.equal(ctx.payload.chapter,disposable.chapters[1].content);
assert.equal(ctx.approvedGuidance,note);
assert.equal(ctx.payload.bible,disposable.storyBible);
assert.equal(helper.guidedContinuation({...disposable,messages:disposable.messages.slice(1)}).approvedGuidance,'');
assert.notEqual(helper.guidedContinuation({...disposable,storyBible:{premise:'Changed'}}).key,ctx.key);
assert.notEqual(helper.guidedContinuation({...disposable,messages:[{role:'user',content:note+' New beat.'}]}).key,ctx.key);
assert.equal(helper.guidedContinuation({...disposable,storyState:{...disposable.storyState,continuityDirtyFromChapter:2}}).payload.memory.length,1);
assert.equal(helper.guidedContinuation({...disposable,chapters:[...disposable.chapters,{kind:'epilogue',number:3,content:'Done.'}]}),null);
assert.equal(helper.guidedPanelFlow({...disposable,chapters:[]}),undefined);
assert(helper.shouldRouteGuidedChapter(disposable,'Write chapter 3'));
assert(helper.shouldRouteGuidedChapter(disposable,'Follow my existing guidance'));
assert(!helper.shouldRouteGuidedChapter({...disposable,storyState:{chapterGuidanceDraft:{}}},'Write chapter 3'));
assert(!helper.bareGuidedChapterCommand('Rewrite chapter 2',3));
assert(!helper.bareGuidedChapterCommand('Write chapter 3. Add more conflict.',3));
assert(!helper.bareGuidedChapterCommand('Write epilogue',3));
const props = {flow:{...flow,directions:choices},hasChapters:true,hasApprovedGuidance:true,busy:false};
const visible = renderToStaticMarkup(React.createElement(Component, props));
assert(visible.includes('Follow my existing guidance'));
for(const item of choices) assert(visible.includes(item.title));
assert(!visible.includes('Choose a story to explore') && !visible.includes('Write chapter one'));
const blocked=renderToStaticMarkup(React.createElement(Component,{...props,blocked:true}));
assert(blocked.includes('Finish your current draft'));
assert(!blocked.includes('Write this') && !blocked.includes('Follow my existing guidance'));
const page = ts.createSourceFile('page.tsx',fs.readFileSync('app/story-chat/page.tsx','utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
let handler;function walk(n){if(ts.isFunctionDeclaration(n)&&n.name?.text==='writeGuidedChapter')handler=n.getText(page);ts.forEachChild(n,walk);}walk(page);
const jobs=[], env = {currentStoryRef:{current:disposable},isThinking:false,backgroundBusy:false,backgroundSubmitInFlight:{current:false},backgroundCheckedFor:disposable.id,currentPendingRef:{current:null},guidedChapterInput:helper.guidedChapterInput,queueChapterBackground:async input=>jobs.push(input)};
const write = new Function('env',`with(env){${ts.transpileModule(handler,{compilerOptions:options}).outputText}; return writeGuidedChapter;}`)(env);
(async()=>{
  await write('');
  await write(choices[0].direction, 'Add one line of banter.');
  assert.equal(jobs.length,2);
  for(const job of jobs){
    assert.equal(job.guidedNext,true);
    assert.equal(job.guidedSourceUpdatedAt,disposable.updatedAt);
    assert.equal(job.autoComplete,true);
    assert.equal(job.story.chapters,disposable.chapters);
    assert.equal(job.story.storyBible,disposable.storyBible);
    assert.equal(job.story.storyState.parkedChapterDrafts,disposable.storyState.parkedChapterDrafts);
    assert(job.story.messages.at(-1).content.includes(note));
  }
  assert(jobs[1].story.messages.at(-1).content.includes('Add one line of banter.'));
  env.currentPendingRef.current={storyId:disposable.id,draft:'Work in progress'};
  await write('Do not start a new draft');
  env.currentPendingRef.current=null;
  env.currentStoryRef.current={...disposable,storyState:{...disposable.storyState,chapterGuidanceDraft:{text:'Unconfirmed'}}};
  await write('Do not skip the approval');
  assert.equal(jobs.length,2);
  assert.equal(JSON.stringify(disposable),before);
  console.log('PASS: disposable legacy story, three choices, exact saved guidance, next chapter, draft and proposal guards, and no manuscript mutation during planning.');
})().catch(error=>{console.error(error);process.exitCode=1;});

const overTarget = {
  ...disposable,
  storyBible: { ...disposable.storyBible, arc: {
    length: 'novella',
    acts: [
      { goal: 'Discover the key', turningPoint: 'Robin keeps it' },
      { goal: 'Find its owner', turningPoint: 'Robin returns it' },
      { goal: 'Settle the dispute', turningPoint: 'Robin opens the door' },
    ],
  } },
  chapters: [{ number: 1, content: 'word '.repeat(31000) }],
};
const overTargetContext = helper.guidedContinuation(overTarget);
assert.equal(overTargetContext.number, 2);
assert.match(overTargetContext.payload.pacingGuidance, /31,000 words drafted/);
assert.match(overTargetContext.payload.pacingGuidance, /earned ending/);
assert.match(helper.guidedChapterInput(overTarget, 'Settle the dispute', '').messages.at(-1).content, /Robin opens the door/);
