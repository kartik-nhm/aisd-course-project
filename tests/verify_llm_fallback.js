/**
 * Verifies the TokenLab client falls back across models: busy (503), empty replies,
 * timeouts and errors move to the next model; all failing returns null; a cancelled
 * request stops at once. Uses a local fake model server, no real API calls.
 */
const assert = require('assert');
const http = require('http');
const { tokenlabChat, modelChain } = require('../modules/llm/tokenlabClient');

const behaviour = {}; // model -> 'ok' | '503' | 'empty' | 'slow' | '404'
const calls = [];
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const { model } = JSON.parse(body);
    calls.push(model);
    const mode = behaviour[model] || 'ok';
    if (mode === '503') { res.statusCode = 503; return res.end('{}'); }
    if (mode === '404') { res.statusCode = 404; return res.end('{}'); }
    if (mode === 'slow') return setTimeout(() => res.end(JSON.stringify({ choices: [{ message: { content: 'late' } }] })), 3000);
    const content = mode === 'empty' ? '' : `answer from ${model}`;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: mode === 'empty' ? 'length' : 'stop' }] }));
  });
});

(async () => {
  await new Promise((r) => server.listen(8296, r));
  const base = { apiKey: 'test', apiBase: 'http://localhost:8296/v1', messages: [{ role: 'user', content: 'hi' }] };
  process.env.TOKENLAB_FALLBACK_MODELS = 'B,C';
  const ok = (n) => console.log(`  ok  ${n}`);
  try {
    assert.deepStrictEqual(modelChain('A'), ['A', 'B', 'C']);
    assert.deepStrictEqual(modelChain('B'), ['B', 'C'], 'no duplicate models');
    ok('model order: primary, then the fallbacks, without repeats');

    let r = await tokenlabChat({ ...base, model: 'A' });
    assert.strictEqual(r.model, 'A');
    ok('a healthy primary answers on its own');

    behaviour.A = '503'; calls.length = 0;
    r = await tokenlabChat({ ...base, model: 'A' });
    assert.strictEqual(r.model, 'B');
    assert.deepStrictEqual(calls, ['A', 'B']);
    ok('a busy primary (503) falls back to the next model');

    behaviour.A = 'empty'; calls.length = 0;
    r = await tokenlabChat({ ...base, model: 'A' });
    assert.strictEqual(r.model, 'B');
    ok('an empty reply falls back to the next model');

    behaviour.A = 'slow'; calls.length = 0;
    r = await tokenlabChat({ ...base, model: 'A', timeoutMs: 1000 });
    assert.strictEqual(r.model, 'B');
    ok('a model that is too slow is abandoned for the next one');

    behaviour.A = '404'; behaviour.B = '503'; calls.length = 0;
    r = await tokenlabChat({ ...base, model: 'A' });
    assert.strictEqual(r.model, 'C');
    ok('an unknown model and a busy one are both skipped');

    behaviour.C = '503'; calls.length = 0;
    r = await tokenlabChat({ ...base, model: 'A' });
    assert.strictEqual(r, null, 'all down: null, so the caller uses its own non-AI fallback');
    ok('when every model fails it returns nothing rather than inventing an answer');

    behaviour.A = 'slow'; behaviour.B = 'ok'; calls.length = 0;
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 200);
    r = await tokenlabChat({ ...base, model: 'A', timeoutMs: 2500, signal: ctl.signal });
    assert.strictEqual(r, null);
    assert.deepStrictEqual(calls, ['A'], 'no further models after the user cancels');
    ok('a cancelled request stops without trying more models');

    assert.strictEqual(await tokenlabChat({ ...base, apiKey: '' }), null);
    ok('no API key: no call is made');
    console.log('\nAll model fallback checks passed.');
  } finally {
    server.close();
  }
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
