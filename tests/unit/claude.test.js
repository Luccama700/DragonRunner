// src/models/claude.js against a stand-in for the API: an answer that is streamed, one that comes whole from a proxy
// that does not stream, and one that breaks off.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'http';

process.env.ANTHROPIC_API_KEY ??= 'test';
const { Claude } = await import('../../src/models/claude.js');
for (const method of ['log', 'warn', 'error']) console[method] = () => {};

let act, asked;
const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => { asked = JSON.parse(body); act(res); });
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
after(() => { server.close(); server.closeAllConnections(); });
const claude = () => new Claude('claude-test', `http://127.0.0.1:${server.address().port}`);
const turns = [{ role: 'user', content: 'go on' }];
const event = (res, data) => res.write(`event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`);
const piece = (res, text) => event(res, { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } });

test('an answer is heard as it is written, and comes back whole', async () => {
    act = async (res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        for (const text of ['one ', 'two ', 'three']) { piece(res, text); await new Promise(resolve => setTimeout(resolve, 30)); }
        event(res, { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } });
        event(res, { type: 'message_stop' });
        res.end();
    };
    const heard = [];
    assert.equal(await claude().sendOnce(turns, 'system', text => heard.push(text)), 'one two three');
    assert.deepEqual(heard, ['one ', 'one two ', 'one two three']);
    assert.equal(asked.stream, true);
});

test('a proxy that does not stream is understood, and nothing is streamed when nobody listens', async () => {
    act = (res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ type: 'message', role: 'assistant', content: [{ type: 'text', text: 'whole' }], stop_reason: 'end_turn' })); };
    assert.equal(await claude().sendOnce(turns, 'system', () => {}), 'whole');
    assert.equal(asked.stream, true);
    assert.equal(await claude().sendOnce(turns, 'system'), 'whole');
    assert.ok(!asked.stream);
});

test('an answer that goes silent is given up', async () => {
    act = (res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); piece(res, 'half'); };
    const model = claude(), began = Date.now();
    model.silence_ms = 150;
    assert.equal(await model.sendOnce(turns, 'system', () => {}), 'My brain disconnected, try again.');
    assert.ok(Date.now() - began < 3000);
});

test('an answer that breaks off is no answer', async () => {
    act = (res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); piece(res, 'half'); setTimeout(() => res.end(), 30); };
    assert.equal(await claude().sendOnce(turns, 'system', () => {}), 'My brain disconnected, try again.');
});
