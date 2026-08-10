/**
 * B·W CABLE — Products single-item KV API
 * Cloudflare Pages Function: /api/products/{id}
 *
 * GET    /api/products/{id} — read one product   (open)
 * PUT    /api/products/{id} — upsert one product  (auth)
 * PATCH  /api/products/{id} — merge one product   (auth)
 * DELETE /api/products/{id} — remove one product  (auth)
 *
 * PUT/PATCH carrying a categoryId is validated: the id must reference an
 * existing category, otherwise 400 INVALID_REF. This keeps the products
 * and categories collections referentially consistent.
 */
import { handleItemRequest, validateProductsRef } from '../_lib/crud.js';

export async function onRequest(context) {
  return handleItemRequest(context, {
    tag: 'products',
    kvKey: 'products_data',
    fallbackPath: '/data/products.json',
    prefix: 'p',
    validatePatch: validateProductsRef
  });
}
