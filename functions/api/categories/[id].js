/**
 * B·W CABLE — Categories single-item KV API
 * Cloudflare Pages Function: /api/categories/{id}
 *
 * GET    /api/categories/{id} — read one category   (open)
 * PUT    /api/categories/{id} — upsert one category  (auth)
 * PATCH  /api/categories/{id} — merge one category   (auth)
 * DELETE /api/categories/{id} — remove one category  (auth)
 *
 * DELETE is guarded by a products→categories reference check: if any
 * product still has categoryId === this category's id, the request is
 * rejected with 409 CONFLICT and a conflictingProducts count, so the
 * frontend is nudged to reassign or remove those products first.
 */
import { handleItemRequest, linkCheckProductsRef } from '../_lib/crud.js';

export async function onRequest(context) {
  return handleItemRequest(context, {
    tag: 'categories',
    kvKey: 'categories_data',
    fallbackPath: '/data/categories.json',
    prefix: 'cat',
    linkCheck: linkCheckProductsRef
  });
}
