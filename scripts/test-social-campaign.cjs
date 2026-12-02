const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require(process.env.TEST_TYPESCRIPT || 'typescript');

function load(file, dependencies) {
  const js = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const entry = { exports: {} };
  new Function('require', 'module', 'exports', js)(name => {
    assert.ok(Object.hasOwn(dependencies, name), name);
    return dependencies[name];
  }, entry, entry.exports);
  return entry.exports;
}

const json = (data, init) => new Response(JSON.stringify(data), init);
const jobJson = (data, status) => json(data, { status });
const owner = 'owner';
const now = '2099-01-01';
const initialChannels = ['facebook', 'instagram', 'tiktok', 'youtube'];
const legacyRoutePath = 'app/api/social-studio/publish/route.ts';

async function main() {
  const environment = { ...process.env };
  const originalFetch = globalThis.fetch;
  try {
    delete process.env.VERCEL_ENV;
    process.env.OPENAI_API_KEY = 'fixture-only';
    const writes = [], starts = [];
    globalThis.fetch = async () => json({ books: [{ title: 'Holiday Hookup', slug: 'holiday', blurb: 'Two strangers get snowed in.' }] });
    const db = { from(table) {
      return {
        select() { return this; },
        eq() { return this; },
        neq() { return this; },
        order() { return this; },
        limit() { return Promise.resolve({ data: [] }); },
        maybeSingle() { return Promise.resolve({ data: null }); },
        insert(data) { writes.push({ table, data }); return Promise.resolve({ error: null }); },
        update(data) { writes.push({ table, data }); return this; },
      };
    } };
    const { queueSocialJob } = load('lib/social-job-server.ts', {
      'server-only': {},
      '@supabase/supabase-js': { createClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: owner } } }) } }) },
      'next/server': { NextResponse: { json } },
      './background-queue': { startBackground: async (...args) => { starts.push(args); return { runId: 'queue:fixture' }; } },
      './social-calendar': { londonDate: () => '2026-12-02', londonSchedule: () => {}, SOCIAL_PLATFORMS: initialChannels },
      './social-planner': { plannedTime: () => {} },
      './social-strategy': {
        cleanStrategy: () => ({}),
        createStrategyAssignments: () => Array.from({ length: 30 }, (_, dayIndex) => ({ dayIndex })),
      },
      './social-music': {},
      './social-image-result': {},
      './social-job-db': { jobAdmin: () => db },
    });
    const plan = (overrides, token = 'fixture') => queueSocialJob(new Request('http://fixture/plan', {
      method: 'POST',
      headers: token ? { Authorization: 'Bearer ' + token } : {},
      body: JSON.stringify({ runId: '11111111-1111-4111-8111-111111111111', start: now, platforms: initialChannels, ...overrides }),
    }), 'plan');
    assert.equal((await plan({ days: 7 }, null)).status, 401);
    assert.equal((await plan({ days: 8 })).status, 400);
    assert.equal(starts.length, 0);
    for (const [days, taskSizes] of [[7, [5, 2]], [undefined, [5, 5, 5, 5, 5, 5]]]) {
      writes.length = 0;
      assert.equal((await plan({ days })).status, 202);
      assert.deepEqual(writes.find(row => row.table === 'social_generation_tasks').data.map(task => task.request.assignments.length), taskSizes);
    }
    assert.equal(starts.length, 2);

    const legacy = load(legacyRoutePath, {
      'next/server': { NextResponse: { json } },
      '../../../../lib/social-job-server': { jobUser: async () => null },
      '../../../../lib/social-publishing-server': { publishingOwner: () => false },
    });
    globalThis.fetch = async () => assert.fail('An unauthorised request must not reach the webhook');
    assert.equal((await legacy.POST(new Request('http://fixture/publish'))).status, 401);
    process.env.VERCEL_ENV = 'preview';
    assert.equal((await legacy.POST(new Request('http://fixture/publish'))).status, 403);

    console.log('PASS: unauthenticated campaign starts rejected, invalid length rejected, seven-day and legacy 30-day task batches, and legacy publishing route protection.');
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of ['VERCEL_ENV', 'OPENAI_API_KEY']) {
      if (environment[key] === undefined) delete process.env[key];
      else process.env[key] = environment[key];
    }
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
