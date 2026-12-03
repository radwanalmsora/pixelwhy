import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canonicalRoute, discoverRoutes } from '../../src/core/routes';

const base = 'http://127.0.0.1:4000/';

test('canonical routes drop trailing slashes and index files', () => {
  assert.equal(canonicalRoute('/'), '/');
  assert.equal(canonicalRoute('/index.html'), '/');
  assert.equal(canonicalRoute('/docs/'), '/docs');
  assert.equal(canonicalRoute('/docs/index.html'), '/docs');
});

test('only new same-origin pages are discovered', () => {
  const links = [
    'http://127.0.0.1:4000/pricing.html',
    'http://127.0.0.1:4000/#features',
    'http://127.0.0.1:4000/pricing.html#plans',
    'https://example.com/elsewhere',
    'http://127.0.0.1:4000/logo.png',
    'http://127.0.0.1:4000/api/users',
    'http://127.0.0.1:4000/account/logout',
    'http://127.0.0.1:4000/blog/',
    'mailto:hi@example.com',
  ];
  assert.deepEqual(discoverRoutes(links, base, ['/'], 10), ['/pricing.html', '/blog']);
});

test('discovery respects the overall route limit', () => {
  const links = ['/a', '/b', '/c', '/d'].map((p) => base.slice(0, -1) + p);
  assert.deepEqual(discoverRoutes(links, base, ['/'], 3), ['/a', '/b']);
});
