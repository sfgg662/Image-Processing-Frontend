# API 接口文档

本文描述浏览器的接口调用需求，以及 FlashWorld 后端的对应路由。预处理和写实化路由已有占位实现，当前返回 501。FlashWorld 的协议与部署细节见 [后端 API 文档](../backend/docs/API.md)。

## 服务与认证

```text
前端浏览器 ── 同源 /api/* ──> Vite 开发代理 ── X-API-Key ──> FlashWorld FastAPI
                                                               ├─ 预处理路由（501 占位）
                                                               └─ 写实化路由（501 占位）
```

当前 [src/api.js](src/api.js) 使用 `fetch('/api/...')`，即向页面所在 origin 请求。`vite.config.js` 的开发代理通过 `FLASHWORLD_API_BASE` 指向后端，并从服务端环境变量 `FLASHWORLD_API_KEY` 加入请求头。FlashWorld 远端除健康检查外的 `/api/*` 都需要该请求头。配置方式见 [README](README.md#前端安装运行与联调)。正式应用服务端仍需实现，其部署方式和对用户的认证机制尚未确定。

Vite 开发代理保持路径不变，使队友后端的相对资产路径映射到同源 `/api/assets/{job_id}/{filename}`。前端当前只接受以对应任务路径开头且不含 `..` 的 SPZ 路径。

## 接口一览

| 浏览器请求 | 调用函数 | 状态与目的 |
| --- | --- | --- |
| `POST /api/preprocess` | `preprocessImage()` | `routes.py` 的 `preprocess()` 已提供 501 占位，图片处理待实现 |
| `POST /api/realistic` | `generateRealisticImage()` | `routes.py` 的 `realistic()` 已提供 501 占位，模型调用待实现 |
| `POST /api/generate` | `submitScene()` | `routes.py` 的 `generate()` 已实现，开发代理已提供 |
| `GET /api/jobs/{job_id}` | `getJobStatus()` | `routes.py` 的 `job_status()` 已实现，开发代理已提供 |
| `GET /api/assets/{job_id}/{filename}` | `downloadScene()` | `routes.py` 的 `asset()` 已实现，开发代理已提供 |
| `GET /api/health` | 当前前端未调用 | 远端 FlashWorld 已提供，无需密钥 |

## 共同通信格式和前端处理

图片 POST 使用 `multipart/form-data`，字段名为 `image`，字段内容是一个图片文件。浏览器 `FormData` 自动生成 boundary，调用时不要手写 multipart 的 `Content-Type`。函数使用 `AbortSignal`，用户重新选择图片或重新生成时，浏览器可以中止等待旧请求。

请求成功时 `request()` 返回 `Response`。非 2xx 响应中，前端优先读取 JSON 的字符串 `detail`，其次读取字符串 `message`，否则显示 HTTP 状态码。当前前端将所有 404 和 501 显示为「相关服务尚未接入」，包括任务或资产请求的 404；服务端可通过其他适当状态码和可读错误说明传达不同失败。网络请求抛错时显示连接失败。

```json
{ "detail": "图片处理失败，请检查输入图片" }
```

两条图片接口的成功响应必须是**图片二进制**且 `Content-Type` 以 `image/` 开头。当前代码把响应读取为 `Blob` 再构造 `File`，不会解析 JSON 图片 URL 或 base64。为后续 FlashWorld 上传可用，建议返回 `image/png` 或 `image/jpeg`，并保证内容与 MIME 一致。当前前端给返回的图片使用 `processed.png` 或 `realistic.png` 文件名，即使服务返回 JPEG，后端仍按 MIME 和实际内容检查。

## POST /api/preprocess

**状态：后端 `backend/backend/api/routes.py` 中的 `preprocess(image)` 是占位路由。** 验证通过的 multipart 请求返回 HTTP 501，响应为 `{"detail":"Image preprocessing is not implemented"}`。原画和写实图在提交 3D 任务前分别调用一次。前端调用 `preprocessImage(image, signal)`，并在等待时显示「正在预处理图片」。待实现的处理逻辑应读取输入、执行预处理并按下述格式返回图片；占位路由目前不处理图片内容。

| 请求项 | 格式 | 含义 |
| --- | --- | --- |
| `Content-Type` | `multipart/form-data; boundary=...` | 由浏览器生成 |
| `image` | 文件 | 原画或写实图 |

成功响应返回 2xx、`Content-Type: image/png` 或 `image/jpeg` 和图片二进制。建议最终图片满足 FlashWorld 输入限制，包括 JPEG/PNG、文件不超过 10 MiB、最短边至少 64 像素、总像素不超过 2400 万、无动画。具体预处理步骤和参数由该模块确定，当前前端不发送参数。

```http
POST /api/preprocess HTTP/1.1
Content-Type: multipart/form-data; boundary=...

--...
Content-Disposition: form-data; name="image"; filename="painting.png"
Content-Type: image/png

<图片字节>
--...--
```

```http
HTTP/1.1 200 OK
Content-Type: image/png

<处理后的图片字节>
```

## POST /api/realistic

**状态：后端 `backend/backend/api/routes.py` 中的 `realistic(image)` 是占位路由。** 验证通过的 multipart 请求返回 HTTP 501，响应为 `{"detail":"Image translation is not implemented"}`。写实分支在预处理之前调用 `generateRealisticImage(image, signal)`，输入为用户上传的原画。请求格式和图片响应格式与预处理接口相同。待实现的服务应读取原画、调用生图模型并返回图片字节。成功后前端显示写实图预览，并把返回图片传给 `runSceneBranch()`。

```http
POST /api/realistic HTTP/1.1
Content-Type: multipart/form-data; boundary=...

<image 字段包含原画文件>
```

```http
HTTP/1.1 200 OK
Content-Type: image/jpeg

<写实图片字节>
```

当前前端等待此请求直接返回图片，没有发送提示词、模型名称或其他生成参数，也没有为写实化单独实现任务轮询。如果供应商返回任务 ID、URL 或 base64，应由应用服务端完成适配并返回图片字节，或者同步修改前端协议和调用流程。大模型凭证由服务端管理。

## POST /api/generate

**状态：FlashWorld 的 `generate()` 已实现，Vite 开发代理已提供。** `submitScene(image, signal)` 将预处理结果放入 `image` 字段提交。正式应用服务端仍需向 FlashWorld 转发并添加 `X-API-Key`，保留 HTTP 状态和 JSON 响应。

FlashWorld 支持以下 multipart 字段：

| 字段 | 类型 | 默认值及限制 | 当前前端 |
| --- | --- | --- | --- |
| `image` | 文件 | JPEG/PNG，≤10 MiB，最短边 ≥64，≤2400 万像素，不支持动画 | 必填，已发送 |
| `prompt` | 字符串 | 空字符串，最多 2000 字符 | 未发送 |
| `seed` | 整数 | 42，范围 0 至 4294967295 | 未发送 |
| `trajectory` | 枚举 | `landscape`，可选 `lateral`、`forward`、`orbit` | 未发送 |

成功响应 HTTP 202：

```json
{
  "job_id": "0123456789abcdef0123456789abcdef",
  "status": "queued"
}
```

`job_id` 是 32 位小写十六进制字符串。前端使用它轮询并下载资产。任务可能排队，成功提交并不表示场景已经生成。队列默认最多三个等待任务，GPU 同时执行一个任务。输入图片会由 FlashWorld 服务规范化并中心裁剪、缩放到 704×480。

## GET /api/jobs/{job_id}

**状态：FlashWorld 的 `job_status()` 已实现，Vite 开发代理已提供。** 前端 `getJobStatus(jobId, signal)` 在任务处理中每约两秒请求一次。队友服务要求 `X-API-Key`。

状态响应字段：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `job_id` | 字符串 | 任务 ID |
| `status` | 字符串 | `queued`、`running`、`completed`、`failed` |
| `stage` | 字符串或 `null` | 实际处理阶段 |
| `created_at`、`updated_at` | 数字 | Unix 时间戳，单位秒 |
| `model` | 字符串 | 当前为 `flashworld` |
| `assets` | 对象 | 完成且未过期时的相对资产路径 |
| `error` | 对象或 `null` | 失败时包含字符串 `code`、`message` |
| `expired` | 布尔值 | 任务资产是否已过期清理 |

处理中示例：

```json
{
  "job_id": "0123456789abcdef0123456789abcdef",
  "status": "running",
  "stage": "loading_model",
  "created_at": 1760000000.0,
  "updated_at": 1760000001.0,
  "model": "flashworld",
  "assets": {},
  "error": null,
  "expired": false
}
```

完成示例：

```json
{
  "job_id": "0123456789abcdef0123456789abcdef",
  "status": "completed",
  "stage": null,
  "created_at": 1760000000.0,
  "updated_at": 1760000030.0,
  "model": "flashworld",
  "assets": {
    "spz": "/api/assets/0123456789abcdef0123456789abcdef/scene.spz",
    "ply": "/api/assets/0123456789abcdef0123456789abcdef/scene.ply",
    "metadata": "/api/assets/0123456789abcdef0123456789abcdef/metadata.json"
  },
  "error": null,
  "expired": false
}
```

实际资产清单还可能包含 `preview`、`input`、`view_start`、`view_input` 和 `view_end`。当前前端只使用 `assets.spz`。前端识别 `starting`、`loading_model`、`preprocessing`、`inference_and_preview`、`exporting`、`validating` 阶段，其他运行阶段显示「正在生成」。

失败响应仍为 HTTP 200，`status` 为 `failed`，`error` 包含错误码与消息。任务默认超时 1800 秒，包含模型加载和导出。停止前端轮询不会取消后端任务。

## GET /api/assets/{job_id}/{filename}

**状态：FlashWorld 的 `asset()` 已实现，Vite 开发代理已提供。** 当前 `downloadScene(jobId, assetPath, signal)` 只使用完成响应中的 SPZ 路径，成功后将响应读取为 `Blob`，传给 Spark。

应用服务端需要转发队友服务的身份认证和资产字节。SPZ、PLY 使用 `application/octet-stream`，JSON 使用 `application/json`，MP4 使用 `video/mp4`，PNG 使用 `image/png`。远端支持 HTTP Range，资产默认可能在 7 天后或达到清理阈值时过期，过期返回 410。建议代理保留响应状态、内容类型与 Range 相关头，以便调用方正确处理。

SPZ 是当前前端展示格式，队友后端导出 SPZ v3。`viewer.js` 使用 Spark 加载，真实数据的方向、相机视角和浏览性能尚待验证。

## GET /api/health

**状态：FlashWorld 已实现，当前前端未调用。** 远端该接口公开，可用于检查 HTTP、调度线程、模型与队列状态：

```json
{
  "status": "ok",
  "model_ready": false,
  "worker": "idle",
  "supervisor_alive": true,
  "queue": { "queued": 0, "running": 0, "capacity": 3 }
}
```

HTTP 200 表明健康接口可访问。首次任务之前模型可能尚未加载，`model_ready: false` 可以出现在服务在线时。

## 错误和前端状态

| HTTP 状态 | FlashWorld 语义 |
| --- | --- |
| 400 | 请求头或 multipart 格式错误 |
| 401 | 密钥缺失或错误 |
| 404 | 任务或资产不存在、路径不合法、资产尚未完成 |
| 410 | 资产已过期 |
| 413 | 上传过大 |
| 415 | 图片 MIME 或实际格式不支持 |
| 422 | 图片损坏、尺寸不符合要求或参数不合法 |
| 429 | 队列已满，远端提供 `Retry-After: 30` |
| 503 | 调度线程不可用 |
| 507 | 可用磁盘不足 |

`runSceneBranch()` 遇到异常时抛给 `startGeneration()` 的分支包装函数。页面单独标记对应分支失败并显示错误，另一条分支可以继续。当前前端不会自动重试或恢复先前的任务，也不会发出取消任务请求。
