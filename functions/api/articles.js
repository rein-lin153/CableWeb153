/**
 * B·W CABLE — Articles KV API (whole collection)
 * Cloudflare Pages Function: /api/articles
 *
 * GET  — Read all articles from KV, fallback to /data/articles.json (open)
 * POST — Write the whole articles array to KV (Bearer auth)
 *
 * Back-compat contract (admin.html depends on this):
 * - GET returns a BARE array (not wrapped in the success envelope).
 * - POST returns { success, message, count } (now also carries data:null,
 *   a superset addition that old clients ignore).
 *
 * Single-item CRUD lives at /api/articles/{id} (articles/[id].js) and uses
 * the unified envelope. See API.md §4.
 */
import {
  checkAuth, readCollection, writeCollection,
  ok, fail, sendMethodNotAllowed, CODE, JSON_HEADERS
} from './_lib/crud.js';

const KV_KEY = 'articles_data';
const FALLBACK = '/data/articles.json';

export async function onRequest(context) {
  const { request, env } = context;
  const method = request.method.toUpperCase();

  // ---- GET: whole collection (bare array, back-compat) ----
  if (method === 'GET') {
    const r = await readCollection(env, KV_KEY, FALLBACK, request);
    if (!r.ok) return fail(500, 'Failed to load articles', CODE.KV_ERROR);
    return new Response(JSON.stringify(r.data), {
      status: 200,
      headers: { ...JSON_HEADERS, 'Cache-Control': 'public, max-age=60' }
    });
  }

  // ---- POST: save whole collection (auth) ----
  if (method === 'POST') {
    const auth = await checkAuth(request, env);
    if (!auth.ok) return auth;

    let body;
    try {
      body = await request.json();
    } catch (_) {
      return fail(400, '数据格式无效，应为数组 (Expected JSON array)', CODE.INVALID_BODY);
    }
    if (!Array.isArray(body)) {
      return fail(400, '数据格式无效，应为数组 (Expected JSON array)', CODE.INVALID_BODY);
    }

    const written = await writeCollection(env, KV_KEY, body);
    if (!written) return fail(500, '保存失败 (Save failed): KV write error', CODE.KV_ERROR);

    return ok(null, '✅ 文章已同步保存至 Cloudflare 全球云端！', { count: body.length });
  }

  return sendMethodNotAllowed();
}
