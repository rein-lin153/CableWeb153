/**
 * B·W CABLE — Articles single-item KV API
 * Cloudflare Pages Function: /api/articles/{id}
 *
 * GET    /api/articles/{id} — read one article   (open)
 * PUT    /api/articles/{id} — upsert one article (auth, body=full object)
 * PATCH  /api/articles/{id} — merge one article   (auth, body=partial object)
 * DELETE /api/articles/{id} — remove one article (auth)
 *
 * PUT is upsert: if {id} does not exist the record is created (201), else
 * replaced (200). The path id always wins over any body.id. See API.md.
 * Fields are not changed server-side beyond the body authors supply;
 * date/views are owned by the admin.html workflow and are only touched
 * if present in the PUT/PATCH body.
 */
import { handleItemRequest } from '../_lib/crud.js';

export async function onRequest(context) {
  return handleItemRequest(context, {
    tag: 'articles',
    kvKey: 'articles_data',
    fallbackPath: '/data/articles.json',
    prefix: 'a'
  });
}
