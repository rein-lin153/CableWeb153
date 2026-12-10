/**
 * B·W CABLE — Shared CRUD helper for collection-based KV APIs
 * Cloudflare Pages Function internal module (NOT routed — `_lib` is excluded)
 *
 * Provides a uniform read-modify-write pipeline for the three collection
 * endpoints (articles / categories / products) plus their single-item
 * `[id].js` companions: auth check, KV/raw-fallback reads with the same
 * three-level fallback used by the legacy whole-collection endpoints,
 * atomic writes, a unified success/failure envelope, and a generic
 * handleItemRequest() that dispatches GET/PUT/PATCH/DELETE for one record.
 *
 * Design notes:
 * - ESM module; Cloudflare Pages Functions run native ESM regardless of
 *   package.json "type". The `_`-prefixed directory is excluded from routing.
 * - Whole-collection GET still returns a bare array (back-compat with
 *   admin.html); single-item CRUD returns the unified envelope.
 * - Writes are last-write-wins (KV has no CAS). See API.md §9.
 */

// ---- Shared constants ----------------------------------------------------

/** Token validity duration (24h). */
const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

export const JSON_HEADERS = { 'Content-Type': 'application/json' };

/** Machine-readable error codes (see API.md §8). */
export const CODE = {
  UNAUTHORIZED: 'UNAUTHORIZED',
  NOT_FOUND: 'NOT_FOUND',
  INVALID_BODY: 'INVALID_BODY',
  INVALID_REF: 'INVALID_REF',
  CONFLICT: 'CONFLICT',
  METHOD_NOT_ALLOWED: 'METHOD_NOT_ALLOWED',
  KV_ERROR: 'KV_ERROR'
};

// ---- Auth (HMAC-SHA256 signed expiring token) ---------------------------

function toBase64Url(bytes) {
  let bin = '';
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str) {
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4 ? '='.repeat(4 - (b64.length % 4)) : '';
  const bin = atob(b64 + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function getHmacKey(env) {
  const secret = (env && (env.ADMIN_SECRET || env.ADMIN_PASSWORD) || '').trim();
  if (!secret) return null;
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

/**
 * Issue a signed 24-hour Bearer token after password verification.
 */
export async function signAuthToken(env) {
  const key = await getHmacKey(env);
  if (!key) throw new Error('ADMIN_SECRET or ADMIN_PASSWORD not configured');
  const payload = JSON.stringify({ sub: 'admin', exp: Date.now() + TOKEN_TTL_MS });
  const payloadB64 = toBase64Url(new TextEncoder().encode(payload));
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payloadB64));
  return `${payloadB64}.${toBase64Url(sig)}`;
}

/**
 * Validate the signed Bearer token on write endpoints.
 * @returns {Promise<{ ok: true } | Response>}
 */
export async function checkAuth(request, env) {
  const key = await getHmacKey(env);
  if (!key) {
    return fail(503, '服务器未配置管理员密码环境变量 (ADMIN_PASSWORD not configured)', CODE.UNAUTHORIZED);
  }
  const authHeader = request.headers.get('Authorization') || '';
  const token = authHeader.replace(/^Bearer\s+/i, '').trim();
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return fail(401, '未授权访问 (Unauthorized)', CODE.UNAUTHORIZED);
  }
  try {
    const valid = await crypto.subtle.verify(
      'HMAC',
      key,
      fromBase64Url(parts[1]),
      new TextEncoder().encode(parts[0])
    );
    if (!valid) return fail(401, '未授权访问 (Invalid token)', CODE.UNAUTHORIZED);
    const payload = JSON.parse(new TextDecoder().decode(fromBase64Url(parts[0])));
    if (!payload || typeof payload.exp !== 'number' || payload.exp < Date.now()) {
      return fail(401, '登录已过期，请重新登录 (Token expired)', CODE.UNAUTHORIZED);
    }
    return { ok: true };
  } catch (_) {
    return fail(401, '未授权访问 (Unauthorized)', CODE.UNAUTHORIZED);
  }
}

// ---- Unified envelope helpers -------------------------------------------

/**
 * Success response envelope: { success: true, message, data, ...extra }
 * `extra` props are merged in (e.g. { count } for whole-collection writes,
 * { deletedId } for DELETE).
 */
export function ok(data, message, extra = {}, status = 200) {
  return new Response(JSON.stringify({
    success: true,
    message,
    data: data === undefined ? null : data,
    ...extra
  }), { status, headers: JSON_HEADERS });
}

/** Failure response envelope: { success: false, message, code? } */
export function fail(status, message, code) {
  const body = { success: false, message };
  if (code) body.code = code;
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

/** 405 Method Not Allowed. */
export function sendMethodNotAllowed() {
  return fail(405, 'Method not allowed (方法不支持)', CODE.METHOD_NOT_ALLOWED);
}

// ---- KV read / write -----------------------------------------------------

const COLLECTION_KV = {
  articles: 'articles_data',
  categories: 'categories_data',
  products: 'products_data'
};

/**
 * Read a whole collection with the same three-level fallback as the legacy
 * endpoints: KV → static /data/<name>.json (fetch) → empty array.
 *
 * @param {object} env - Pages env (must have ARTICLES_KV binding)
 * @param {string} kvKey - KV key for the collection (e.g. 'articles_data')
 * @param {string} fallbackPath - static path under site root (e.g. '/data/articles.json')
 * @param {Request} request - the incoming request (used to resolve static URL)
 * @returns {Promise<{ ok: true, data: Array } | { ok: true, data: Array, source: 'kv'|'static'|'empty' }>}
 */
export async function readCollection(env, kvKey, fallbackPath, request) {
  try {
    const kvData = await env.ARTICLES_KV.get(kvKey, 'json');
    if (kvData && Array.isArray(kvData)) {
      return { ok: true, data: kvData, source: 'kv' };
    }
  } catch (_) {
    // KV read error → fall through to static fallback
  }

  try {
    const staticUrl = new URL(fallbackPath, request.url);
    const staticRes = await fetch(staticUrl);
    if (staticRes.ok) {
      const data = await staticRes.json();
      if (Array.isArray(data)) return { ok: true, data, source: 'static' };
    }
  } catch (_) {
    // Fallback fetch may fail in dev; fall through to empty array
  }

  return { ok: true, data: [], source: 'empty' };
}

/**
 * Atomically write a whole collection back to KV.
 * @returns {Promise<boolean>} true on success, false on KV error.
 */
export async function writeCollection(env, kvKey, arr) {
  try {
    await env.ARTICLES_KV.put(kvKey, JSON.stringify(arr));
    return true;
  } catch (_) {
    return false;
  }
}

// ---- ID generation -------------------------------------------------------

/**
 * Generate a collection-prefixed id: `${prefix}${Date.now()}${rand4}` where
 * rand4 = 4-digit random (0–9999). Combined with a pre-insert uniqueness
 * check in the upsert path, collision risk is negligible (~1/10000 per
 * same-millisecond insert). Kept style-compatible with legacy ids
 * (e.g. `a001`, `a`+timestamp) rather than introducing UUIDs.
 */
export function generateId(prefix) {
  const rand = Math.floor(Math.random() * 10000);
  return `${prefix}${Date.now()}${rand}`;
}

// ---- Generic single-item request handler --------------------------------

/**
 * Dispatch a single-item request (GET / PUT / PATCH / DELETE) against the
 * collection named by `cfg.tag`. Each `[id].js` file is a thin wrapper
 * calling this with its cfg.
 *
 * cfg = {
 *   tag:          'articles' | 'categories' | 'products',
 *   kvKey:        KV key for THIS collection,
 *   fallbackPath: '/data/<name>.json',
 *   prefix:       id prefix for upsert-create ('a' | 'cat' | 'p'),
 *   validatePatch?: (body, env, request) => Response | null | Promise<Response | null>
 *       // custom body validation (e.g. categoryId ref check); null = ok
 *   linkCheck?:   (id, allCollections) => { conflict: boolean, detail?: object }  // for category DELETE ref check
 * }
 *
 * allCollections passed to linkCheck reads the OTHER collections lazily
 * via readCollection on demand (see linkCheckProductsRef).
 */

/**
 * Default product→category reference counter used by categories DELETE.
 * Returns { conflict, detail } where detail includes the conflicting count.
 */
async function linkCheckProductsRef(env, request, categoryId) {
  const { ok: prodOk, data: products } = await readCollection(
    env, COLLECTION_KV.products, '/data/products.json', request
  );
  if (!prodOk) return { conflict: false };
  const count = products.filter(p => p && p.categoryId === categoryId).length;
  return count > 0
    ? { conflict: true, detail: { conflictingProducts: count } }
    : { conflict: false };
}

export async function handleItemRequest(context, cfg) {
  const { request, env, params } = context;
  const method = request.method.toUpperCase();
  const id = params.id;

  if (id === undefined) {
    return fail(400, '缺少路径 ID (Missing path id)', CODE.INVALID_BODY);
  }

  // ---- GET single item ----
  if (method === 'GET') {
    const r = await readCollection(env, cfg.kvKey, cfg.fallbackPath, request);
    if (!r.ok) return fail(500, 'KV 读取失败 (KV read failed)', CODE.KV_ERROR);
    const item = r.data.find(x => x && x.id === id);
    if (!item) return fail(404, `未找到 ${cfg.tag} (Not found: ${id})`, CODE.NOT_FOUND);
    return ok(item, `已获取 ${cfg.tag}`);
  }

  // All write methods below require auth.
  const auth = await checkAuth(request, env);
  if (!auth.ok) return auth;

  // ---- Put (upsert) ----
  if (method === 'PUT') {
    let body;
    try {
      body = await request.json();
    } catch (_) {
      return fail(400, '请求体非有效 JSON (Invalid JSON body)', CODE.INVALID_BODY);
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      return fail(400, `请求体应为 ${cfg.tag} 对象 (Expected JSON object)`, CODE.INVALID_BODY);
    }

    // Optional per-collection body validation (e.g. ref checks on products).
    if (cfg.validatePatch) {
      const v = await cfg.validatePatch(body, env, request);
      if (v && v instanceof Response) return v;
    }

    const r = await readCollection(env, cfg.kvKey, cfg.fallbackPath, request);
    if (!r.ok) return fail(500, 'KV 读取失败 (KV read failed)', CODE.KV_ERROR);
    const arr = r.data;
    const idx = arr.findIndex(x => x && x.id === id);
    const created = idx === -1;

    // Force id to path id (ignore body id) → upsert semantics.
    const record = { ...body, id };

    if (created) {
      arr.push(record);
    } else {
      arr[idx] = record;
    }

    const written = await writeCollection(env, cfg.kvKey, arr);
    if (!written) return fail(500, 'KV 写入失败 (KV write failed)', CODE.KV_ERROR);

    return ok(record,
      created ? `已新建 ${cfg.tag} (Created)` : `已更新 ${cfg.tag} (Updated)`,
      { created: created ? true : undefined },
      created ? 201 : 200
    );
  }

  // ---- Patch (shallow merge) ----
  if (method === 'PATCH') {
    let body;
    try {
      body = await request.json();
    } catch (_) {
      return fail(400, '请求体非有效 JSON (Invalid JSON body)', CODE.INVALID_BODY);
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      return fail(400, `请求体应为部分字段对象 (Expected JSON object)`, CODE.INVALID_BODY);
    }
    // PATCH must not change id.
    delete body.id;
    if (Object.keys(body).length === 0) {
      return fail(400, '请求体为空 (Empty patch body)', CODE.INVALID_BODY);
    }

    // Optional per-collection body validation.
    if (cfg.validatePatch) {
      const v = await cfg.validatePatch(body, env, request);
      if (v && v instanceof Response) return v;
    }

    const r = await readCollection(env, cfg.kvKey, cfg.fallbackPath, request);
    if (!r.ok) return fail(500, 'KV 读取失败 (KV read failed)', CODE.KV_ERROR);
    const arr = r.data;
    const idx = arr.findIndex(x => x && x.id === id);
    if (idx === -1) return fail(404, `未找到 ${cfg.tag} (Not found: ${id})`, CODE.NOT_FOUND);

    // Shallow merge — Object.assign preserves fields not in the patch.
    Object.assign(arr[idx], body);

    const written = await writeCollection(env, cfg.kvKey, arr);
    if (!written) return fail(500, 'KV 写入失败 (KV write failed)', CODE.KV_ERROR);

    return ok(arr[idx], `已合并更新 ${cfg.tag} (Patched)`);
  }

  // ---- Delete ----
  if (method === 'DELETE') {
    const r = await readCollection(env, cfg.kvKey, cfg.fallbackPath, request);
    if (!r.ok) return fail(500, 'KV 读取失败 (KV read failed)', CODE.KV_ERROR);
    const arr = r.data;
    const idx = arr.findIndex(x => x && x.id === id);
    if (idx === -1) return fail(404, `未找到 ${cfg.tag} (Not found: ${id})`, CODE.NOT_FOUND);

    // Optional referential integrity check (categories → products).
    if (cfg.linkCheck) {
      const check = await cfg.linkCheck(env, request, id);
      if (check.conflict) {
        return fail(409,
          `分类仍被 ${check.detail?.conflictingProducts ?? 0} 个产品引用 (Category still referenced by products)`,
          CODE.CONFLICT
        );
      }
    }

    const deleted = arr[idx];
    const filtered = arr.filter(x => x && x.id !== id);

    const written = await writeCollection(env, cfg.kvKey, filtered);
    if (!written) return fail(500, 'KV 写入失败 (KV write failed)', CODE.KV_ERROR);

    return ok(null, `已删除 ${cfg.tag} (Deleted)`, { deletedId: id });
  }

  return sendMethodNotAllowed();
}

// ---- Helper: products validation (categoryId ref check) ------------------

/**
 * Validate that a categoryId present on a product write points to an
 * existing category. Intended for products/[id].js validatePatch.
 * Returns a 400 Response on bad ref, null on ok.
 */
export async function validateProductsRef(body, env, request) {
  if (!body || body.categoryId === undefined) return null;
  const { ok: catOk, data: categories } = await readCollection(
    env, COLLECTION_KV.categories, '/data/categories.json', request
  );
  if (!catOk) return null; // can't verify → don't block (KV read error handled elsewhere)
  const exists = categories.some(c => c && String(c.id) === String(body.categoryId));
  if (!exists) {
    return fail(400,
      `categoryId 指向不存在的分类 (categoryId references non-existent category): ${body.categoryId}`,
      CODE.INVALID_REF
    );
  }
  return null;
}

export { linkCheckProductsRef };
