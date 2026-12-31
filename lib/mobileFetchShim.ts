// ─────────────────────────────────────────────────────────────────────────────
// lib/mobileFetchShim.ts
// ─────────────────────────────────────────────────────────────────────────────
// On the native iOS/Android shell, the WebView serves files from
// `capacitor://localhost`. A relative `/api/...` fetch resolves to
// `capacitor://localhost/api/...` — which is the local bundle, not our API,
// so every API call would 404 and features that rely on /api (e.g. Groups)
// silently come back empty.
//
// This installs a one-time `window.fetch` override that rewrites any relative
// `/api/...` request to the absolute live API (https://liveleeapp.com/api/...)
// when running inside the native shell.
//
// IMPORTANT (the bug this fixes): the native check is now evaluated at FETCH
// TIME, not at import time. The previous version decided "am I native?" the
// instant this module was imported — but Capacitor injects `window.Capacitor`
// asynchronously, so if app code imported this before the bridge was ready,
// the shim turned itself off for the entire session and every /api call broke.
// We also detect the native context by the `capacitor:`/`ionic:`/`file:`
// origin, which is reliable regardless of when the Capacitor object appears.
//
// On the web (Vercel) build the page origin is https://… so `shouldRewrite()`
// is always false and fetches pass through unchanged — identical behaviour.
// ─────────────────────────────────────────────────────────────────────────────

import { fetchWithTimeout, NET_TIMEOUT_MS, NET_SLOW_TIMEOUT_MS } from './fetchTimeout';
import { isFromBlocked, pruneBlocked, userIdFromToken } from './blockFilter';

const API_BASE = 'https://liveleeapp.com';

// Our own /api/* calls get a time limit (see lib/fetchTimeout.ts). Uploads,
// AI and image generation routes get longer.
const SLOW_API = /^\/api\/(upload|ai|ai-food-scan|share-card|fitbit-sync|image-proxy|group-photos)(\/|$|\?)/;
const apiTimeoutFor = (input: RequestInfo | URL): number | null => {
  try {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const path = new URL(url, window.location.href).pathname;
    if (!path.startsWith('/api/')) return null;
    return SLOW_API.test(path) ? NET_SLOW_TIMEOUT_MS : NET_TIMEOUT_MS;
  } catch { return null; }
};

declare global {
  interface Window {
    Capacitor?: {
      isNativePlatform?: () => boolean;
      getPlatform?: () => string;
    };
    __liveleeFetchShimInstalled?: boolean;
    __liveleeAccessToken?: string | null;
  }
}

// ── Blocked people ──────────────────────────────────────────────────────────
// Every read (Supabase tables and our /api) goes through this file, so blocked
// people are removed here once instead of on each screen. Covers both people
// you blocked and people who blocked you.
const BLOCK_REFRESH_MS = 5 * 60_000;
const BLOCK_RETRY_MS = 30_000;
const blockState: { uid: string | null; ids: Set<string> | null; nextAt: number; loading: Promise<void> | null } =
  { uid: null, ids: null, nextAt: 0, loading: null };
let requestBlockIds: ((token: string) => Promise<Response>) | null = null;
const blockKey = (uid: string) => `ll_blocked_${uid}`;

function loadBlockIds(uid: string, token: string): Promise<void> {
  if (blockState.loading) return blockState.loading;
  const run = (async () => {
    try {
      const res = await requestBlockIds!(token);
      const json = res.ok ? await res.json() : null;
      if (!Array.isArray(json?.ids)) throw new Error('no block list');
      if (blockState.uid !== uid) return;
      blockState.ids = new Set<string>(json.ids);
      blockState.nextAt = Date.now() + BLOCK_REFRESH_MS;
      try { localStorage.setItem(blockKey(uid), JSON.stringify(json.ids)); } catch {}
    } catch {
      if (blockState.uid === uid) blockState.nextAt = Date.now() + BLOCK_RETRY_MS;
    }
  })();
  const tracked = run.finally(() => { if (blockState.loading === tracked) blockState.loading = null; });
  blockState.loading = tracked;
  return tracked;
}

/** Everyone in a block with the signed-in user. Instant after the first load. */
export async function getBlockedIds(token?: string | null, fresh = false): Promise<Set<string>> {
  const t = token || (typeof window !== 'undefined' ? window.__liveleeAccessToken : null);
  const uid = userIdFromToken(t);
  if (!uid || !t || !requestBlockIds) return new Set();
  if (blockState.uid !== uid) {
    blockState.uid = uid; blockState.ids = null; blockState.nextAt = 0; blockState.loading = null;
    try {
      const saved = JSON.parse(localStorage.getItem(blockKey(uid)) || 'null');
      if (Array.isArray(saved)) blockState.ids = new Set<string>(saved);
    } catch {}
  }
  if (fresh) {
    if (blockState.loading) await blockState.loading;
    await loadBlockIds(uid, t);
  } else if (Date.now() >= blockState.nextAt) {
    const p = loadBlockIds(uid, t);
    if (!blockState.ids) await p; // nothing saved on this device yet
  }
  return blockState.ids || new Set();
}

/** What to do with a request: filter its answer, or refresh the list after it. */
function blockRole(input: RequestInfo | URL, init?: RequestInit): 'read' | 'change' | null {
  try {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const u = new URL(url, window.location.href);
    const method = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
    if (u.pathname.startsWith('/rest/v1/')) {
      if (u.pathname === '/rest/v1/user_blocks') return null;
      return method === 'GET' ? 'read' : null;
    }
    if (!/^\/api\/(db|group-photos)(\/|$)/.test(u.pathname)) return null;
    if (u.searchParams.get('action') === 'get_blocked_users') return null;
    const body = typeof init?.body === 'string' ? init.body : '';
    if (/"action":"(block_user|unblock_user)"/.test(body)) return 'change';
    if (/"action":"(get_block_ids|delete_account)"/.test(body)) return null;
    return 'read';
  } catch { return null; }
}

function requestToken(input: RequestInfo | URL, init?: RequestInit): string | null {
  try {
    const h = new Headers(init?.headers || (input instanceof Request ? input.headers : undefined)).get('Authorization');
    const t = h ? h.replace(/^Bearer\s+/i, '') : null;
    if (userIdFromToken(t)) return t;
  } catch {}
  return window.__liveleeAccessToken || null;
}

async function hideBlocked(res: Response, blocked: Set<string>): Promise<Response> {
  if (!blocked.size || !res.ok || res.status === 204) return res;
  if (!/json/i.test(res.headers.get('content-type') || '')) return res;
  let data: any;
  try { data = await res.clone().json(); } catch { return res; }
  const headers = new Headers(res.headers);
  headers.delete('content-length');
  headers.delete('content-encoding');
  // A single-row lookup (.single()) of a blocked person answers "no such row".
  if (/vnd\.pgrst\.object/i.test(res.headers.get('content-type') || '') && isFromBlocked(data, blocked)) {
    headers.set('content-type', 'application/json');
    return new Response(JSON.stringify({ code: 'PGRST116', message: 'Not found', details: 'The result contains 0 rows', hint: null }), { status: 406, headers });
  }
  return new Response(JSON.stringify(pruneBlocked(data, blocked)), { status: res.status, statusText: res.statusText, headers });
}

if (typeof window !== 'undefined' && !window.__liveleeFetchShimInstalled) {
  const originalFetch = window.fetch.bind(window);

  // Evaluated per-call so the Capacitor bridge / origin are guaranteed ready
  // by the time any real API request fires.
  const shouldRewrite = (): boolean => {
    try {
      if (window.Capacitor?.isNativePlatform?.()) return true;
      const proto = window.location.protocol;
      if (proto === 'capacitor:' || proto === 'ionic:' || proto === 'file:') return true;
    } catch {
      /* ignore */
    }
    return false;
  };

  // Attach the signed-in user's access token to our own /api/ calls so the
  // server can verify WHO is calling (lib/auth.tsx keeps the token current).
  // Only for /api/ paths, and never overrides an Authorization the caller set.
  const withAuth = (input: RequestInfo | URL, init?: RequestInit): RequestInit | undefined => {
    try {
      const token = window.__liveleeAccessToken;
      if (!token) return init;
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const path = new URL(url, window.location.href).pathname;
      if (!path.startsWith('/api/')) return init;
      const headers = new Headers(init?.headers || (input instanceof Request ? input.headers : undefined));
      if (!headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`);
      return { ...init, headers };
    } catch {
      return init;
    }
  };

  // On a fast app start the screen can fire /api calls before the session
  // check has finished (no token yet). For those, wait for the token instead
  // of sending an unauthenticated request.
  const needsTokenWait = (input: RequestInfo | URL): boolean => {
    try {
      if (window.__liveleeAccessToken || !(window as any).__liveleeGetToken) return false;
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return new URL(url, window.location.href).pathname.startsWith('/api/');
    } catch { return false; }
  };

  const shimmedFetch = (input: RequestInfo | URL, init0?: RequestInit): Promise<Response> => {
    const init = withAuth(input, init0);
    if (shouldRewrite()) {
      // String URL starting with `/api/` → rewrite to absolute live API.
      if (typeof input === 'string' && input.startsWith('/api/')) {
        return originalFetch(API_BASE + input, init);
      }

      // URL object on the local origin pointing at /api/* → rewrite.
      if (input instanceof URL && input.pathname.startsWith('/api/')) {
        return originalFetch(API_BASE + input.pathname + input.search, init);
      }

      // Request object on the local origin pointing at /api/* → rebuild.
      if (input instanceof Request && input.url) {
        try {
          const u = new URL(input.url, window.location.href);
          if (u.pathname.startsWith('/api/') &&
              (u.origin === window.location.origin ||
               u.protocol === 'capacitor:' || u.protocol === 'ionic:' || u.protocol === 'file:')) {
            const rewritten = new Request(API_BASE + u.pathname + u.search, input);
            return originalFetch(rewritten, init);
          }
        } catch {
          /* fall through to passthrough */
        }
      }
    }

    return originalFetch(input as RequestInfo, init);
  };

  const sendFetch = (input: RequestInfo | URL, init0?: RequestInit): Promise<Response> => {
    if (needsTokenWait(input)) {
      return (async () => {
        try {
          const t = await (window as any).__liveleeGetToken();
          if (t && !window.__liveleeAccessToken) window.__liveleeAccessToken = t;
        } catch { /* send without a token, as before */ }
        return shimmedFetch(input, init0);
      })();
    }
    return shimmedFetch(input, init0);
  };

  const limitedFetch = (input: RequestInfo | URL, init0?: RequestInit): Promise<Response> => {
    const limit = apiTimeoutFor(input);
    if (limit) return fetchWithTimeout(sendFetch, input, init0, limit);
    return sendFetch(input, init0);
  };

  requestBlockIds = (token) => fetchWithTimeout(sendFetch, '/api/db', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action: 'get_block_ids', payload: {} }),
  }, 5_000);

  window.fetch = (async (input: RequestInfo | URL, init0?: RequestInit) => {
    const role = blockRole(input, init0);
    if (!role) return limitedFetch(input, init0);
    if (role === 'change') {
      const res = await limitedFetch(input, init0);
      // Refresh before the caller moves on, so the next screen is already right.
      if (res.ok) await getBlockedIds(requestToken(input, init0), true);
      return res;
    }
    const res = await limitedFetch(input, init0);
    return hideBlocked(res, await getBlockedIds(requestToken(input, init0)));
  }) as typeof fetch;

  window.__liveleeFetchShimInstalled = true;
}

export {};
