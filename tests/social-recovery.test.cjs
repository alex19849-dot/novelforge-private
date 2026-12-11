const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs');
const path=require('node:path');
const {stripTypeScriptTypes}=require('node:module');
const Module=require('node:module');
// Transpile the actual production modules in an isolated loader. No provider, database or network calls.
const cache=new Map();
function load(file){
 const full=path.resolve(__dirname,'..',file);
 if(cache.has(full))return cache.get(full).exports;
 const m={exports:{}};cache.set(full,m);
 const names=[];
 const source=stripTypeScriptTypes(fs.readFileSync(full,'utf8')).replace(/import\s*\{([^}]+)\}\s*from\s*['"]([^'"]+)['"];?/g,(_,names,id)=>"const {"+names+"}=require("+JSON.stringify(id)+");").replace(/export\s+(?=(?:async\s+)?function\s+|class\s+|const\s+)/g,'').replace(/^(?:(?:async )?function|class|const)\s+(\w+)/gm,(line,name)=>{names.push(name);return line;});
 const code=source+'\nObject.assign(module.exports,{'+names.join(',')+'});';
 const req=id=>id==='./social-job-db'?{jobAdmin(){throw Error('Real database forbidden in simulation');}}:id.startsWith('.')?load(path.relative(path.resolve(__dirname,'..'),path.resolve(path.dirname(full),id+'.ts'))):require(id);
 new Function('require','module','exports',code)(req,m,m.exports);return m.exports;
}
const {savedMedia,sameMediaDrafts,recoveryKey}=load('lib/social-media-recovery.ts');
const {SafeSocialRetry,socialRetryDelay,paidSubmissionState,canRecoverInterruptedSocial}=load('lib/social-recovery.ts');
const {FatalError}=load('lib/background-context.ts');
function storage(){
 const objects=new Map(),calls={list:0,download:0,upload:0,create:0},fault={};
 const bucket={
 async list(dir){calls.list++;return fault.list?{error:{}}:{data:[...objects.keys()].filter(k=>k.startsWith(dir+'/')).map(k=>({name:k.split('/').at(-1)}))};},
 async download(p){calls.download++;return fault.download?{error:{}}:{data:new Blob([objects.get(p)])};},
 async upload(p,b){calls.upload++;if(fault.ambiguous){objects.set(p,b);return {error:{statusCode:503}};}if(fault.upload)return {error:{statusCode:503}};if(objects.has(p))return {error:{statusCode:409}};objects.set(p,b);return {error:null};}
 };
 const create=async()=>{calls.create++;return Buffer.from('paid-source');};
 return {bucket,calls,fault,objects,create};
}
const key=recoveryKey('owner','response-1','source','jpg');
test('confirmed source survives retry without new creation',async()=>{const x=storage();await savedMedia(key,x.create,'image/jpeg',x.bucket);assert.equal((await savedMedia(key,x.create,'image/jpeg',x.bucket)).toString(),'paid-source');assert.equal(x.calls.create,1);});
test('ambiguous upload success is recovered without another creation',async()=>{const x=storage();x.fault.ambiguous=true;await assert.rejects(savedMedia(key,x.create,'image/jpeg',x.bucket),SafeSocialRetry);x.fault.ambiguous=false;await savedMedia(key,x.create,'image/jpeg',x.bucket);assert.equal(x.calls.create,1);});
test('storage listing failure never starts creation',async()=>{const x=storage();x.fault.list=true;await assert.rejects(savedMedia(key,x.create,'image/jpeg',x.bucket),SafeSocialRetry);assert.equal(x.calls.create,0);});
test('saved source download failure never creates replacement',async()=>{const x=storage();await savedMedia(key,x.create,'image/jpeg',x.bucket);x.fault.download=true;await assert.rejects(savedMedia(key,x.create,'image/jpeg',x.bucket),SafeSocialRetry);assert.equal(x.calls.create,1);});
test('explicit upload failure retries checkpoint from same provider response',async()=>{const x=storage();x.fault.upload=true;await assert.rejects(savedMedia(key,x.create,'image/jpeg',x.bucket),SafeSocialRetry);x.fault.upload=false;await savedMedia(key,x.create,'image/jpeg',x.bucket);assert.equal(x.calls.create,2);assert.equal(x.objects.size,1);});
test('confirmed response resumes; ambiguous charge blocks; fresh request allowed',()=>{assert.equal(paidSubmissionState({response_id:'r',result:{submission_started:true}}),'resume');assert.equal(paidSubmissionState({result:{submission_started:true}}),'blocked');assert.equal(paidSubmissionState({result:{}}),'new');});
test('retry is bounded and fatal quality rejection never retries',()=>{assert.deepEqual([0,1,2,3].map(i=>socialRetryDelay('persist',new SafeSocialRetry('temporary inspection'),i)),[30,60,120,null]);assert.equal(socialRetryDelay('persist',new FatalError('Video rejected: 500'),0),null);assert.equal(socialRetryDelay('submit',new Error('network timeout'),0),null);});
test('interrupted processing resumes only known paid response, not submission or plan repair',()=>{assert.equal(canRecoverInterruptedSocial('persist',true,'media'),true);assert.equal(canRecoverInterruptedSocial('poll',true,'plan'),true);assert.equal(canRecoverInterruptedSocial('submit',true,'media'),false);assert.equal(canRecoverInterruptedSocial('persist',false,'media'),false);assert.equal(canRecoverInterruptedSocial('persist',true,'plan'),false);});
test('changed draft cannot inherit old paid response',()=>{const p={id:'p',version:1,platform:'youtube',book_slug:'b',planned_media_type:'video',title:'t',caption:'c',creative_brief:'v'};assert.equal(sameMediaDrafts([p],[p]),true);assert.equal(sameMediaDrafts([{...p,version:2}],[p]),false);assert.equal(sameMediaDrafts([{...p,caption:'changed'}],[p]),false);});
test('checkpoints isolated by owner response and processing stage',()=>{assert.notEqual(key,recoveryKey('other','response-1','source','jpg'));assert.notEqual(key,recoveryKey('owner','response-2','source','jpg'));assert.notEqual(key,recoveryKey('owner','response-1','render','jpg'));});

const {reconcileExcerpt}=load('lib/social-manuscript.ts');
const samples=[{storyId:'s',chapterId:'c',chapterTitle:'Chapter 1',text:'He had never intended to fall for his rival.'}];
test('optional manuscript excerpt absent does not block a draft',()=>{const p={caption:'Rivalry turns into romance.',excerpt:'',excerptChapterId:''};reconcileExcerpt(p,samples,true);assert.equal(p.caption,'Rivalry turns into romance.');});
test('verbatim quotation with wrong chapter label is recovered from actual manuscript',()=>{const p={caption:samples[0].text+' Discover the romance.',excerpt:samples[0].text,excerptChapterId:'incorrect'};reconcileExcerpt(p,samples,true);assert.equal(p.excerptChapterId,'c');assert.equal(p.excerpt,samples[0].text);});
test('fabricated quotation removed from caption as well as metadata',()=>{const p={caption:'“Invented dialogue.” Discover the romance.',excerpt:'Invented dialogue.',excerptChapterId:'c'};reconcileExcerpt(p,samples,true);assert.equal(p.caption,'Discover the romance.');assert.equal(p.excerpt,'');assert.equal(p.excerptChapterId,'');});
test('missing excerpt source does not force a fabricated quote',()=>{const p={caption:'A rivalry with unexpected stakes.',excerpt:'Imaginary passage',excerptChapterId:'none'};reconcileExcerpt(p,undefined,true);assert.equal(p.caption,'A rivalry with unexpected stakes.');assert.equal(p.excerpt,'');});
test('actual quotation not allowed in reader engagement is removed',()=>{const p={caption:samples[0].text+' Which trope wins?',excerpt:samples[0].text,excerptChapterId:'c'};reconcileExcerpt(p,samples,false);assert.equal(p.caption,'Which trope wins?');assert.equal(p.excerpt,'');});

// Test the actual editorial disposition without a paid AI call.
const gateSource=fs.readFileSync(path.resolve(__dirname,'../lib/social-creative-gate.ts'),'utf8').replace(/import \{ENGAGEMENT_STANDARD\} from '[^']+';/,'const ENGAGEMENT_STANDARD="reader";').replace(/import \{SOCIAL_CAST_RULE\} from '[^']+';/,'const SOCIAL_CAST_RULE="male leads only";');
const gateCode=stripTypeScriptTypes(gateSource).replace(/export /g,'');
const disposition=new Function(gateCode+'\nreturn creativeDisposition;')();
test('grounded concept with a weak hook remains a draft, not a failed run',()=>assert.equal(disposition({hook:6,copy:9,visual:8,grounded:true,castCompliant:true,reason:'generic hook'}),'draft'));
test('fabricated claim never becomes a valid draft',()=>assert.equal(disposition({hook:10,copy:10,visual:10,grounded:false,castCompliant:true,reason:'invented'}),'reject'));
test('strong grounded concept passes',()=>assert.equal(disposition({hook:9,copy:8,visual:9,grounded:true,castCompliant:true,reason:''}),'ready'));

test('forbidden extra cast is rejected before paid artwork',()=>assert.equal(disposition({hook:10,copy:10,visual:10,grounded:true,castCompliant:false,reason:'third person'}),'reject'));
