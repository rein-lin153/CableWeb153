# B·W CABLE — REST API 参考

面向后台管理 (`admin.html`) 与第三方集成的 Cloudflare Pages Functions API。

- **版本**：v1（本文档对应本次扩展实施的 endpoint 集合）
- **运行平台**：Cloudflare Pages Functions
- **base URL**：`https://<站点域名>/api/...`（本地开发：`http://localhost:8788/api/...`）

---

## 1. 概览

| 资源 | 整集合 (whole) | 单条 (item) |
|---|---|---|
| Articles | `GET/POST /api/articles` | `GET/PUT/PATCH/DELETE /api/articles/{id}` |
| Categories | `GET/POST /api/categories` | `GET/PUT/PATCH/DELETE /api/categories/{id}` |
| Products | `GET/POST /api/products` | `GET/PUT/PATCH/DELETE /api/products/{id}` |
| Calc-config | `GET/POST /api/calc-config` | —（单对象，无单条语义） |
| Login | `POST /api/login` | — |

**鉴权模型**：读**开放**，写**需 Bearer token**。
- 写端点（所有整集合 POST、所有单条 PUT/PATCH/DELETE、calc-config POST）要求请求头：
  ```
  Authorization: Bearer bw_auth_ok
  ```
- token 由 `POST /api/login` 在密码校验通过后返回（见 §3）。token 为固定串 `bw_auth_ok`，无过期时间，前端在 sessionStorage 中自行管理会话生命周期。

**统一 envelope**：
- 成功（2xx）：`{ success: true, message, data, ...extra }`
- 失败（4xx/5xx）：`{ success: false, message, code? }`
- **例外**：整集合 `GET /api/articles|categories|products` 返回**裸数组**（向后兼容 `admin.html`，不包 envelope）。

---

## 2. 基础信息

- **KV namespace**：`ARTICLES_KV`（articles/categories/products/calc-config 共用同一 namespace，各自独立 key）。
- **KV keys**：
  - `articles_data`
  - `categories_data`
  - `products_data`
  - `calc_config_data`
- **数据回退链（读）**：KV → 同站静态 JSON `/data/<name>.json` → 空数组（或 calc-config 的 `DEFAULT_CONFIG`）。
- **缓存策略**：
  - `/api/*` 整体 `Cache-Control: public, max-age=60`（见仓库根 `_headers`）。
  - `/api/calc-config` 例外使用 `Cache-Control: no-store`，确保管理员改动即时生效。

---

## 3. 鉴权 — `POST /api/login`

校验管理员密码，返回会话 token。

**请求**
```http
POST /api/login
Content-Type: application/json

{ "password": "BwCable2026!" }
```

**响应（成功 200）**
```json
{ "success": true, "token": "bw_auth_ok" }
```

**响应（失败）**
| HTTP | body |
|---|---|
| 400 | `{ "success": false, "message": "请输入管理员密码 (Password required)" }` |
| 401 | `{ "success": false, "message": "密码错误，请重试 (Invalid password)" }` |

密码来源：环境变量 `ADMIN_PASSWORD`（缺失时回退到 `BwCable2026!`）。token 为固定串 `bw_auth_ok`，**无服务端过期**——登出由前端清除 sessionStorage 实现。

---

## 4. Articles

### 4.1 `GET /api/articles` — 整集合（开放）
返回**裸数组**（不包 envelope）。
```json
[ { "id": "a001", "title": "...", ... }, ... ]
```

### 4.2 `POST /api/articles` — 整集合写（鉴权）
请求体为完整数组，**整体覆盖** KV 中的 `articles_data`。
```http
POST /api/articles
Authorization: Bearer bw_auth_ok
Content-Type: application/json

[ { ...article }, ... ]
```
响应 200：
```json
{ "success": true, "message": "✅ 文章已同步保存至 Cloudflare 全球云端！", "data": null, "count": 12 }
```

### 4.3 `GET /api/articles/{id}` — 单条读取（开放）
```json
{ "success": true, "message": "已获取 articles", "data": { "id": "a001", ... } }
```
不存在 → 404 `NOT_FOUND`。

### 4.4 `PUT /api/articles/{id}` — upsert（鉴权）
**upsert 语义**：`{id}` 存在则**整体替换**，不存在则**新建**。
- 请求体为完整 article 对象。
- 路径 `id` 永远覆盖 body 中的 `id`（以 path 为准）。
- 服务端不主动维护 `date` / `views`——只保留/覆盖 body 中出现的字段；缺失字段不会被补默认值。
- 新建 → 201；更新 → 200。

```http
PUT /api/articles/a001
Authorization: Bearer bw_auth_ok
Content-Type: application/json

{ "title": "电压降 5% 怎么算", "category": "...", "status": "published", ... }
```
响应：
```json
{ "success": true, "message": "已更新 articles (Updated)", "data": { ...更新后对象 }, "created": false }
```

### 4.5 `PATCH /api/articles/{id}` — 浅合并（鉴权）
请求体为部分字段对象，与服务端现有记录**浅合并**（`Object.assign`，body 中的字段覆盖旧值，body 未提及的字段保留）。
- `id` 字段在 PATCH 中被忽略（不可改 id）。
- 空对象 → 400 `INVALID_BODY`。
- 不存在 → 404 `NOT_FOUND`。

```http
PATCH /api/articles/a001
Authorization: Bearer bw_auth_ok
Content-Type: application/json

{ "status": "draft" }
```
响应 200：
```json
{ "success": true, "message": "已合并更新 articles (Patched)", "data": { ...合并后对象 } }
```

### 4.6 `DELETE /api/articles/{id}` — 删除（鉴权）
```http
DELETE /api/articles/a001
Authorization: Bearer bw_auth_ok
```
响应 200：
```json
{ "success": true, "message": "已删除 articles (Deleted)", "data": null, "deletedId": "a001" }
```
不存在 → 404 `NOT_FOUND`。

### 4.7 字段表

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | 唯一标识。历史 style `a001` / `a`+timestamp；新建建议 `a`+ts+4位随机（见 §10）。PUT/PATCH 不可改。 |
| `title` | string | 标题 |
| `category` | string | 分类（文本，非强外键） |
| `excerpt` | string | 摘要 |
| `coverImage` | string | 封面图 URL |
| `content` | string | 正文（HTML/markdown 由 admin 决定） |
| `status` | string | `published` / `draft` 等，由 admin 范式定义 |
| `date` | string | 发布日期；服务端 PUT/PATCH 不主动维护，仅在 body 带入时保留 |
| `views` | number | 浏览数；服务端不在单条写中维护 |

---

## 5. Categories

### 5.1 `GET /api/categories` — 整集合（开放，裸数组）
### 5.2 `POST /api/categories` — 整集合写（鉴权，`count` 字段）
### 5.3 `GET /api/categories/{id}` — 单条（开放）
### 5.4 `PUT /api/categories/{id}` — upsert（鉴权）
### 5.5 `PATCH /api/categories/{id}` — 浅合并（鉴权）
### 5.6 `DELETE /api/categories/{id}` — 删除（鉴权，**带引用检查 409**）

DELETE 会在删除前扫描 products 集合：若仍有产品 `categoryId === id`，拒绝删除并返回：
```json
{ "success": false, "message": "分类仍被 <N> 个产品引用 (Category still referenced by products)", "code": "CONFLICT" }
```
前端应先把引用该分类的产品改派/删除，再重试删除。

### 5.7 字段表

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | 唯一标识。建议 `cat`+ts+4位随机 |
| `title` | string | 分类名（中文） |
| `label` | string | 标签文本 |
| `label_en` | string | 英文标签 |
| `desc` | string | 描述（中文） |
| `desc_km` | string | 高棉文描述 |
| `desc_en` | string | 英文描述 |
| `color` | string | 主题色 |
| `icon` | string | 图标标识 |
| `img` | string | 图片 URL |
| `order` | number | 排序权重 |

**与 products 的引用关系**：categories 是 products 的 `categoryId` 的引用目标；DELETE 受 §5.6 约束保护。

---

## 6. Products

### 6.1 `GET /api/products` — 整集合（开放，裸数组）
### 6.2 `POST /api/products` — 整集合写（鉴权，`count` 字段）
### 6.3 `GET /api/products/{id}` — 单条（开放）
### 6.4 `PUT /api/products/{id}` — upsert（鉴权，**含 categoryId 校验**）
### 6.5 `PATCH /api/products/{id}` — 浅合并（鉴权，**含 categoryId 校验**）
### 6.6 `DELETE /api/products/{id}` — 删除（鉴权）

PUT/PATCH 若 body 携带 `categoryId`，服务端会校验该 id 在 categories 集合中存在；不存在 → 400：
```json
{ "success": false, "message": "categoryId 指向不存在的分类 (...): <id>", "code": "INVALID_REF" }
```

### 6.7 字段表

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | 唯一标识。建议 `p`+ts+4位随机 |
| `name` | string | 产品名（中文） |
| `label` / `label_km` / `label_en` | string | 多语言标签 |
| `voltage` | string | 额定电压 |
| `conductor` | string | 导体材质 |
| `insulation` | string | 绝缘材质 |
| `sheath` | string | 护套材质 |
| `temp` | string | 工作温度 |
| `install` | string | 安装方式 |
| `radius` | string | 弯曲半径 |
| `usage` / `usage_km` / `usage_en` | string | 多语言用途 |
| `features` / `features_km` / `features_en` | array/string | 多语言特性 |
| `standard` | string | 执行标准 |
| `packaging` | string | 包装 |
| `img` / `img2` | string | 主图 / 副图 URL |
| `specs` | object/array | 规格表 |
| `installation` | object/array | 安装说明 |
| `selection` | object/array | 选型指南 |
| `variants` | array | 规格变体 |
| `note` | string | 备注 |
| `categoryId` | string | 所属分类 id，**外键**指向 categories（PUT/PATCH 强校验，见 §6.4/6.5） |
| `order` | number | 排序权重 |

---

## 7. Calc-config（单对象）

`/api/calc-config` 操控的是单实例 JSON 对象（非数组），故**无单条 CRUD 端点**。

### 7.1 `GET /api/calc-config` — 读取（开放）
响应始终带 `Cache-Control: no-store`（管理员改动即时生效）。
- KV → `/data/calc-config.json` → `DEFAULT_CONFIG` 三级回退。

### 7.2 `POST /api/calc-config` — 保存（鉴权）
请求体为完整配置对象（非数组）：
```http
POST /api/calc-config
Authorization: Bearer bw_auth_ok
Content-Type: application/json

{ "copperPriceUsdPerKg": 9, "edcTiers": [...], ... }
```
响应 200：`{ "success": true, "message": "✅ 计算器配置已同步保存至 Cloudflare 全球云端！" }`

### 7.3 字段表（`DEFAULT_CONFIG` 兜底结构）

| 字段 | 类型 | 说明 |
|---|---|---|
| `copperPriceUsdPerKg` | number | 铜价（USD/kg） |
| `edcTiers` | array | EDC 阶梯电价 `[{ upTo, rate }]` |
| `edcCommercialRate` | number | 商业电价 |
| `edcUsdRielRate` | number | USD↔瑞尔汇率 |
| `edcNotes` | string | 备注（提示管理员后台更新最新电价） |

---

## 8. 错误码枚举

| `code` | HTTP | 含义 |
|---|---|---|
| `UNAUTHORIZED` | 401 | Bearer token 缺失或错误 |
| `NOT_FOUND` | 404 | 单条 GET/PUT/PATCH/DELETE 目标不存在 |
| `INVALID_BODY` | 400 | 请求体非有效 JSON / 非预期类型 / 缺必填 / 空补丁 |
| `INVALID_REF` | 400 | products 的 `categoryId` 指向不存在的分类 |
| `CONFLICT` | 409 | 删除分类时仍被产品引用 |
| `METHOD_NOT_ALLOWED` | 405 | 不支持的方法 |
| `KV_ERROR` | 500 | KV 读/写异常 |

---

## 9. 并发与一致性声明

KV 写为**无条件覆盖、无 CAS**，单条 PUT/PATCH/DELETE 与整集合 POST 同为 **last-write-wins**（最终一致）。
- 两个并发写同一记录可能丢失其中一个变更。
- **缓解措施**：单条写尽量原子化（读→改→立即写，中间不夹杂 `fetch` 静态 json 等异步）；5xx 时不自动重试写，避免覆盖更新的并发写；后台为单人维护场景，并发概率天然低。
- 本 API 不引入 Durable Object / atomic 计数器序列号方案（超出 Pages Functions 轻量目标）。

---

## 10. id 生成约定

新建单条记录时，客户端应沿用 `prefix + Date.now() + 4位随机` 的策略：

```
articles:    a${Date.now()}${Math.floor(Math.random()*10000)}   // e.g. a17361234567890123
categories:  cat${Date.now()}${Math.floor(Math.random()*10000)}
products:    p${Date.now()}${Math.floor(Math.random()*10000)}
```

- 随机段 4 位（0–9999），同毫秒碰撞概率 ≈ 1/10000。
- 建议客户端在 `PUT` 前对目标 id 做一次 `findIndex` 去重检查；存在则换一个随机数（最多重试 3 次）。
- 不引入 UUID，以保持与历史 `id` 字段 style 一致（如 `a001`、`a`+timestamp）。
- 服务端 `PUT`（upsert）以 path id 为准，不自动生成新 id；id 由客户端在新建时决定并放进 URL。

---

## 11. 版本兼容说明

- `admin.html` / 前台**零改动**：整集合 GET 仍返回裸数组、整集合 POST 仍 `{ success, message, count }`（新增 `data` 字段是超集，老客户端忽略）。
- 整集合（`articles.js` 等）与单条（`[id].js`）按 Cloudflare Pages 路由天然分流（不同路径段），不冲突。
- 路由用单括号 `[id]`，仅匹配单层路径（`/api/articles/a001` ✓，`/api/articles/a001/x` 不会误匹配）；不使用 catch-all `[[id]]`。
- 内部 helper 位于 `functions/api/_lib/`（`_` 前缀目录被 Cloudflare 排除出路由，不可被外部访问）。

---

## 12. 变更历史

| 日期 | 变更 |
|---|---|
| 2026-08-04 | v1：新增单条 `GET/PUT/PATCH/DELETE /api/{articles,categories,products}/{id}`；抽取 `_lib/crud.js` 共用 helper；三集合文件底层迁移到 helper（响应超集，向后兼容）；撰写本手册。calc-config 不新增端点，仅文档化。 |
