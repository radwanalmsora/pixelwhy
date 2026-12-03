import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { serveStdio, type ToolRunner } from '../../src/mcp/server';

function connect(run: ToolRunner) {
  const input = new PassThrough();
  const output = new PassThrough();
  const done = serveStdio({ version: '9.9.9', run, input, output });
  const messages: any[] = [];
  const waiters: ((m: any) => boolean)[] = [];
  let buffer = '';
  output.on('data', (chunk) => {
    buffer += chunk;
    for (let i = buffer.indexOf('\n'); i >= 0; i = buffer.indexOf('\n')) {
      const message = JSON.parse(buffer.slice(0, i));
      buffer = buffer.slice(i + 1);
      messages.push(message);
      for (const waiter of [...waiters]) if (waiter(message)) waiters.splice(waiters.indexOf(waiter), 1);
    }
  });
  const send = (message: object) => input.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const reply = (id: number) =>
    new Promise<any>((resolve) => {
      const found = messages.find((m) => m.id === id);
      if (found) resolve(found);
      else waiters.push((m) => (m.id === id ? (resolve(m), true) : false));
    });
  return { send, reply, messages, close: () => { input.end(); return done; } };
}

test('initialize, tools/list and ping', async () => {
  const server = connect(async () => []);
  server.send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
  const init = await server.reply(1);
  assert.equal(init.result.protocolVersion, '2025-03-26');
  assert.equal(init.result.serverInfo.version, '9.9.9');
  assert.deepEqual(init.result.capabilities, { tools: {} });
  server.send({ method: 'notifications/initialized' });
  server.send({ id: 2, method: 'tools/list' });
  assert.equal((await server.reply(2)).result.tools[0].name, 'check_visual_changes');
  server.send({ id: 3, method: 'ping' });
  assert.deepEqual((await server.reply(3)).result, {});
  await server.close();
});

test('tools/call passes arguments, reports progress and returns content', async () => {
  const seen: unknown[] = [];
  const server = connect(async (request, { progress }) => {
    seen.push(request);
    progress('halfway');
    return [{ type: 'text', text: 'all good' }];
  });
  server.send({
    id: 1,
    method: 'tools/call',
    params: { name: 'check_visual_changes', arguments: { routes: ['/a', 5], maxExplanations: 99, explain: false }, _meta: { progressToken: 't1' } },
  });
  const result = await server.reply(1);
  assert.deepEqual(result.result.content, [{ type: 'text', text: 'all good' }]);
  assert.deepEqual(seen[0], { routes: ['/a'], maxExplanations: 10, explain: false });
  const progress = server.messages.find((m) => m.method === 'notifications/progress');
  assert.deepEqual(progress.params, { progressToken: 't1', progress: 1, message: 'halfway' });
  await server.close();
});

test('failures become tool errors, unknown things become protocol errors', async () => {
  const server = connect(async () => {
    throw new Error('no browser');
  });
  server.send({ id: 1, method: 'tools/call', params: { name: 'check_visual_changes' } });
  const failed = await server.reply(1);
  assert.equal(failed.result.isError, true);
  assert.match(failed.result.content[0].text, /no browser/);
  server.send({ id: 2, method: 'tools/call', params: { name: 'other' } });
  assert.equal((await server.reply(2)).error.code, -32602);
  server.send({ id: 3, method: 'resources/list' });
  assert.equal((await server.reply(3)).error.code, -32601);
  await server.close();
});

test('calls run one at a time and can be cancelled', async () => {
  let running = 0;
  let peak = 0;
  let started = 0;
  let aborted = false;
  const server = connect(async (_request, { signal }) => {
    started++;
    peak = Math.max(peak, ++running);
    await new Promise<void>((resolve) => {
      signal.addEventListener('abort', () => ((aborted = true), resolve()), { once: true });
      setTimeout(resolve, 40);
    });
    running--;
    return [{ type: 'text', text: 'done' }];
  });
  server.send({ id: 1, method: 'tools/call', params: { name: 'check_visual_changes' } });
  server.send({ id: 2, method: 'tools/call', params: { name: 'check_visual_changes' } });
  await server.reply(1);
  await server.reply(2);
  assert.equal(peak, 1);

  // Cancelled while queued behind a running call: it never starts.
  server.send({ id: 3, method: 'tools/call', params: { name: 'check_visual_changes' } });
  server.send({ id: 4, method: 'tools/call', params: { name: 'check_visual_changes' } });
  server.send({ method: 'notifications/cancelled', params: { requestId: 4 } });
  await server.reply(3);
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(started, 3);
  assert.equal(server.messages.some((m) => m.id === 4), false, 'a cancelled call gets no answer');

  // Cancelled while running: the signal fires.
  server.send({ id: 5, method: 'tools/call', params: { name: 'check_visual_changes' } });
  await new Promise((resolve) => setTimeout(resolve, 10));
  server.send({ method: 'notifications/cancelled', params: { requestId: 5 } });
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(aborted, true);
  assert.equal(server.messages.some((m) => m.id === 5), false);
  await server.close();
});

test('invalid JSON gets a parse error', async () => {
  const raw = new PassThrough();
  const output = new PassThrough();
  const done = serveStdio({ version: '1', run: async () => [], input: raw, output });
  const line = await new Promise<string>((resolve) => {
    output.once('data', (chunk) => resolve(String(chunk)));
    raw.write('{not json\n');
  });
  assert.equal(JSON.parse(line).error.code, -32700);
  raw.end();
  await done;
});
