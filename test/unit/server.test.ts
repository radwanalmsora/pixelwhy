import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { detectApp, frameworkFromDependencies, startCommandFor, startStaticServer } from '../../src/core/server';
import { tempDir, write } from '../helpers';

function get(url: string): Promise<{ status: number; body: string; type: string }> {
  return new Promise((resolve, reject) => {
    http
      .get(url, (response) => {
        let body = '';
        response.on('data', (chunk) => (body += chunk));
        response.on('end', () => resolve({ status: response.statusCode ?? 0, body, type: String(response.headers['content-type']) }));
      })
      .on('error', reject);
  });
}

test('frameworks are recognised from dependencies', () => {
  assert.equal(frameworkFromDependencies({ next: '16.0.0', react: '19' }), 'next');
  assert.equal(frameworkFromDependencies({ vite: '7.0.0' }), 'vite');
  assert.equal(frameworkFromDependencies({ '@sveltejs/kit': '2' }), 'vite');
  assert.equal(frameworkFromDependencies({ astro: '5' }), 'astro');
  assert.equal(frameworkFromDependencies({ express: '5' }), undefined);
});

test('start commands pin the port and host, and Next 16 uses webpack', () => {
  assert.match(startCommandFor({ directory: '', framework: 'vite' }, 5123), /vite --port 5123 --strictPort --host 127\.0\.0\.1/);
  assert.match(startCommandFor({ directory: '', framework: 'next', nextMajor: 15 }, 3001), /next dev -p 3001 -H 127\.0\.0\.1$/);
  assert.match(startCommandFor({ directory: '', framework: 'next', nextMajor: 16 }, 3001), /--webpack$/);
  assert.equal(startCommandFor({ directory: '', framework: 'custom' }, 4321, 'node serve.js {port}'), 'node serve.js 4321');
});

test('the app is found at the root, in a monorepo, or as a static site', async () => {
  const vite = tempDir();
  write(vite, 'package.json', JSON.stringify({ devDependencies: { vite: '7.0.0' } }));
  assert.deepEqual(await detectApp(vite, '', ''), { directory: '', framework: 'vite', nextMajor: undefined });

  const mono = tempDir();
  write(mono, 'package.json', JSON.stringify({ private: true }));
  write(mono, 'apps/web/package.json', JSON.stringify({ dependencies: { next: '16.0.1' } }));
  write(mono, 'apps/web/node_modules/next/package.json', JSON.stringify({ version: '16.0.1' }));
  assert.deepEqual(await detectApp(mono, '', ''), { directory: 'apps/web', framework: 'next', nextMajor: 16 });

  const site = tempDir();
  write(site, 'index.html', '<h1>hi</h1>');
  assert.deepEqual(await detectApp(site, '', ''), { directory: '', framework: 'static' });

  const scripted = tempDir();
  write(scripted, 'package.json', JSON.stringify({ scripts: { dev: 'node server.js' } }));
  assert.equal((await detectApp(scripted, '', '')).framework, 'script');

  assert.equal((await detectApp(tempDir(), 'x', 'npm start').catch((e: Error) => e.message)).toString().includes('does not exist'), true);
  await assert.rejects(detectApp(tempDir(), '', ''), /No web app was found/);
  assert.equal((await detectApp(tempDir(), '', 'node s.js {port}')).framework, 'custom');
});

test('the static server serves pages, blocks hidden files and traversal', async () => {
  const root = tempDir();
  write(root, 'index.html', '<h1>home</h1>');
  write(root, 'about.html', '<h1>about</h1>');
  write(root, 'blog/index.html', '<h1>blog</h1>');
  write(root, '.env', 'SECRET=1');
  write(root, 'app.css', 'body{}');
  const server = await startStaticServer(root);
  try {
    assert.match((await get(server.url)).body, /home/);
    assert.match((await get(`${server.url}about`)).body, /about/);
    assert.match((await get(`${server.url}blog/`)).body, /blog/);
    assert.equal((await get(`${server.url}app.css`)).type, 'text/css; charset=utf-8');
    assert.equal((await get(`${server.url}missing`)).status, 404);
    assert.equal((await get(`${server.url}.env`)).status, 404);
    assert.notEqual((await get(`${server.url}..%2f..%2fetc%2fpasswd`)).status, 200);
  } finally {
    await server.stop();
  }
  assert.equal(server.hasExited(), true);
});
