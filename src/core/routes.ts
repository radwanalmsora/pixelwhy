import path from 'node:path';

/** Links that could change data or end a session are never visited. */
const UNSAFE = /(log-?out|sign-?out|sign-?off|delete|remove|destroy|unsubscribe)/i;
const PAGE_EXTENSIONS = new Set(['', '.html', '.htm', '.php', '.aspx']);

export function canonicalRoute(route: string): string {
  let result = route.replace(/\/index\.html?$/i, '/');
  if (result.length > 1) result = result.replace(/\/$/, '');
  return result || '/';
}

/** Same-origin page links, excluding assets and API paths, until `limit` routes in total. */
export function discoverRoutes(
  links: readonly string[],
  baseUrl: string,
  known: readonly string[],
  limit: number,
): string[] {
  const origin = new URL(baseUrl).origin;
  const seen = new Set(known.map(canonicalRoute));
  const found: string[] = [];
  for (const link of links) {
    if (seen.size >= limit) break;
    let url: URL;
    try {
      url = new URL(link, baseUrl);
    } catch {
      continue;
    }
    if (url.origin !== origin) continue;
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/_')) continue;
    if (!PAGE_EXTENSIONS.has(path.posix.extname(url.pathname).toLowerCase())) continue;
    if (UNSAFE.test(url.pathname + url.search)) continue;
    const route = canonicalRoute(url.pathname);
    if (seen.has(route)) continue;
    seen.add(route);
    found.push(route);
  }
  return found;
}
