# API 接口文档

## 2026-12-16 默认共享几何流程

1. 保存原画 File，显式提交时仅一次 `POST /api/realistic`（`image=原画`），再一次 `POST /api/generate`（`image=写实 PNG`，单图轨迹选项保持原协议）。
2. 持久化 photoJobId，GET 轮询至完成；立即允许查看写实 GS。
3. 一次 `POST /api/jobs/{photoJobId}/stylize`，FormData 仅 `painting=原画`、`gamma=0.75`；返回独立 styleJobId。GET 轮询 appearance 任务及其资产。
4. 更改 γ 后，点击应用才派生新任务，只请求原 photoJobId 的 stylize。过期/不合格源 409、输入错误 422、队列满 429、磁盘不足 507、worker 不可用 503 均单独提示，不自动重试 POST 或重新收费。

`GET /api/style/options` 经可信代理鉴权，提供 enabled、γ 范围/默认值/预设。γ 是目标生成参数，与浏览器混合权重、半径无关。新阶段为 keyframe_selection、keyframe_stylization、appearance_optimization、appearance_export；状态 mode=appearance，包含 source_job_id、gamma。ID 与 mode 继续保存在标签页，原画 File 不写入 localStorage、URL 或 JSON。

完成资产含 spz/metadata、painting_spz、appearance_manifest、photo_colors、painting_colors。前端按该 job 的 allowlisted assets 解析文件名，校验 shared-gaussian-appearance-v1、sh_degree=0、RGBA8/stride=4/原始点序、无额外 sRGB、geometry_verified_equal 六项声明、4*N 字节及 SHA256。文件描述不能覆盖已验证的 URL。同基础 SHA 下新 manifest 的 bytes/count/photo SHA 必须一致，只重新下载古风颜色。

首次通过受控 GET 下载全部基础/颜色资产；所有二进制沿原 Range/完整大小/校验和下载路径，不转为 JSON/base64。GPU 适配器使用 Spark 2.4.0 已安装实现的 fetchSplat index，关闭 LoD，仅写 gsplat.rgba.rgb；整体和局部混合均保留基础 alpha/几何/控制器。

以下章节保留高级独立重建与历史接口；默认流程以上述共享模式为准。

2026-12-12 前端更新：保留以下 API 路径，当前生成后端为 Lyra 2.0 DMD。历史占位路由说明不代表当前部署能力；本次只通过 GET 恢复现有任务，未调用写实化或提交生成。

### 原画多图重建（2026-12-14）

`GET /api/health` 的能力声明为：

```json
{"capabilities":{"multiview":{"enabled":true,"min_images":2,"max_images":8,"max_total_upload_bytes":10485760}}}
```

数值使用实际响应，原画参考图也计入张数。缺失、禁用或无效限制时不允许提交。连接失败时只提示能力不可读，不标记后台任务失败。

`POST /api/generate/multiview` 仅接收 multipart **重复的 `images` 文件字段**，顺序即输入顺序，第 1 张为参考图；不使用 `image`、`images[]` 或 JSON/base64。Content-Type 及 boundary 由浏览器自动生成，继续经 Node 私有代理注入 Key。此接口直接进行 DA3 重建，不调用预处理、单图视频生成或写实化。

```javascript
const form = new FormData();
for (const file of orderedViews) form.append('images', file);
await fetch('/api/generate/multiview', { method: 'POST', body: form, signal });
```

不能发送 prompt、seed、trajectory、模型名、相机、内部路径、resume_from_job_id 或其他字段。接受时返回 `202 {job_id, status:"queued"}`。前端检查 JPEG/PNG MIME、非空文件、张数与合计大小；真实内容和尺寸由后端验证。401、413、415、422、429、503、507 显示认证、大小、格式、输入校验、队列限制、服务不可用或存储不足的相应提示，POST 永不自动重试。

任务状态仍 GET `/api/jobs/{job_id}`，`mode` 为 `single_image` 或 `multiview`，缺省兼容单图。界面使用真实 `stage`，不从 `model=lyra2_dmd` 推断视频阶段。多图任务中 `metadata.parameters.input_views` 是输入张数，`preview_render_frames` 是 GS 插值预览帧数，`dmd=false`；不得把预览当额外输入。相机、实际尺寸、资产 URL、Range、大小和校验和检查沿用原流程。任务 ID 保留在旧 sessionStorage 键中，模式/历史轨迹另存按 job_id 配对的标签页详情，刷新只 GET。

### Lyra 2.0 DMD 大视角重建（实验）扩展

前端通过同源 `GET /api/health` 的 `model` 字段发现能力，仅当它严格等于 `lyra2_dmd` 且处于单图模式时显示“大视角重建（实验）”。普通视角的 `POST /api/generate` multipart 只有 `image`，省略 `trajectory`，让服务端决定默认值。用户明确选择实验视角后，**新提交**的两个场景分支才额外携带 `trajectory=lookback`；该选择在点击时固定，不改变已完成、正在恢复或下载的任务。实验提交前再 GET 健康状态，失败或模型不匹配时阻止所有 POST。历史 `lookback` 显示新名称，不改协议值；多图接口完全不发送轨迹字段。

该单图实验由服务器固定为 481 帧、前进 0.6 个名义深度并回转 180°、128 个重建视图、GS 下采样 4。前端只允许传递上述可选轨迹字段，不发送模型、帧数、重建参数、尺度等任意参数。实验结果仍可能缺失、拉伸，不承诺完整全景或背面；方图预处理继续交给后端，浏览器不拉伸图像或制造几何。

下文保留历史 FlashWorld 参数表。其 `landscape/lateral/forward/orbit` 和 704×480 预处理说明不作为当前 Lyra 部署的参数配置。Key 仍由 Node 私有代理附加，健康检查、任务、metadata 与 SPZ 均走同源路径。

本文约定图片预处理、写实化和 3D 生成服务的 HTTP 接口。`/api/preprocess` 与 `/api/realistic` 已有后端占位路由，目前返回 **501**。3D 任务、资产下载和健康检查接口由 FlashWorld 后端实现。各接口均以部署时的服务地址作为 Base URL。

| 接口 | 功能 | 实现状态 |
| --- | --- | --- |
| `POST /api/preprocess` | 处理输入图片，返回处理后的图片 | 占位，处理逻辑待实现 |
| `POST /api/realistic` | 将山水画转换成写实图片 | 占位，生图模型待接入 |
| `POST /api/generate` | 提交图片并创建 3D 生成任务 | 已实现 |
| `POST /api/generate/multiview` | 有序多图直接重建原画 GS | 前端已接入，真实后端待联调 |
| `GET /api/jobs/{job_id}` | 查询任务状态和结果地址 | 已实现 |
| `GET /api/assets/{job_id}/{filename}` | 下载已完成任务的资产 | 已实现 |
| `GET /api/health` | 查询服务、队列和模型状态 | 已实现 |

## 通用约定

除 `/api/health` 外，上述后端 `/api/*` 接口均要求请求头 `X-API-Key`。图片上传使用 `multipart/form-data`，单图字段名为 `image`，多图接口例外，使用重复的 `images`。具体认证配置和服务启动方式见[后端部署文档](../backend/docs/DEPLOYMENT.md)。

错误响应通常是 HTTP 非 2xx，响应体为 JSON。例如：

```json
{"detail": "Invalid or missing API key"}
```

对于参数校验错误，FastAPI 的 `detail` 也可能是包含多个错误项的数组。3D 任务提交后发生的生成失败通过任务查询的 `status` 和 `error` 表达。

---

## 1. 图片预处理

### `POST /api/preprocess`

**功能**：接收原画或写实图，执行项目所需的图片预处理，返回处理后的图片，供后续 3D 生成使用。具体算法和参数待负责该模块的同学确定。

**当前状态**：`backend/backend/api/routes.py` 中的 `preprocess(image)` 是占位实现。携带有效认证和图片字段的请求返回 HTTP 501，不执行图片处理。

### 输入

请求头包含 `X-API-Key`，请求体为 `multipart/form-data`。

| 字段 | 必填 | 类型 | 说明 |
| --- | --- | --- | --- |
| `image` | 是 | 文件 | 用户上传的山水画，或写实化接口返回的图片 |

页面上传原画时接受 JPEG 或 PNG，文件最大 10 MiB。当前占位路由只声明必填文件字段并返回 501，图片格式、内容和尺寸的处理逻辑待实现。

### 输出

**实现后的成功响应约定**为 HTTP 200，响应体直接返回图片二进制，`Content-Type` 为 `image/png` 或 `image/jpeg`，且与图片实际编码一致。为保证结果能提交到现有 3D 接口，输出需满足 `/api/generate` 的输入限制。

```http
HTTP/1.1 200 OK
Content-Type: image/png

<处理后的图片二进制>
```

当前占位响应：

```http
HTTP/1.1 501 Not Implemented
Content-Type: application/json

{"detail":"Image preprocessing is not implemented"}
```

调用方期望直接获得图片文件。若实现使用 URL、base64 或任务 ID 返回结果，需要同步调整调用协议。

---

## 2. 生成写实图片

### `POST /api/realistic`

**功能**：接收一张山水画，通过写实化服务或生图模型生成对应的写实风景图片。

**当前状态**：`backend/backend/api/routes.py` 中的 `realistic(image)` 是占位实现。携带有效认证和图片字段的请求返回 HTTP 501，尚未调用生图模型。

### 输入

请求头包含 `X-API-Key`，请求体为 `multipart/form-data`。

| 字段 | 必填 | 类型 | 说明 |
| --- | --- | --- | --- |
| `image` | 是 | 文件 | 用户上传的山水画，页面接受 JPEG 或 PNG，最大 10 MiB |

当前接口未定义提示词、模型名称或其他生成参数。当前占位路由不检查文件的实际图片内容。

### 输出

**实现后的成功响应约定**为 HTTP 200，响应体直接返回写实图片二进制，`Content-Type` 为 `image/png` 或 `image/jpeg`，且与实际编码一致。返回图片随后会提交给 `/api/preprocess`。

```http
HTTP/1.1 200 OK
Content-Type: image/jpeg

<写实图片二进制>
```

当前占位响应：

```http
HTTP/1.1 501 Not Implemented
Content-Type: application/json

{"detail":"Image translation is not implemented"}
```

若模型供应商返回任务 ID、图片 URL 或 base64，服务端需要取得图片字节并转换为上述响应格式。改为异步任务协议时需同步修改接口调用方。模型凭证由服务端管理。

---

## 3. 提交 3D 生成任务

### `POST /api/generate`

**功能**：接收图片及可选生成参数，创建一个异步 FlashWorld 任务，返回任务 ID。模型执行由后台 GPU Worker 完成。

**当前状态**：已实现，处理函数为 `backend/backend/api/routes.py` 中的 `generate()`。

### 输入

请求头包含 `X-API-Key`，请求体为 `multipart/form-data`。

| 字段 | 必填 | 类型 | 默认值 | 约束和含义 |
| --- | --- | --- | --- | --- |
| `image` | 是 | 文件 | 无 | JPEG 或 PNG，最大 10 MiB，最短边至少 64 像素，总像素不超过 2400 万，不支持动画 |
| `prompt` | 否 | 字符串 | 空字符串 | 风景描述，最多 2000 字符 |
| `seed` | 否 | 整数 | `42` | 随机种子，范围 0 至 4294967295 |
| `trajectory` | 否 | 字符串 | `landscape` | 相机轨迹，可选 `landscape`、`lateral`、`forward`、`orbit` |

服务会处理 EXIF 方向、转换为 RGB PNG，模型输入会中心裁剪并缩放到 704×480。服务以写实风景图为主要输入，原山水画的生成效果需要实测。

### 输出

接受任务时返回 HTTP 202，响应体为 JSON：

```json
{
  "job_id": "0123456789abcdef0123456789abcdef",
  "status": "queued"
}
```

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `job_id` | 字符串 | 32 位小写十六进制任务 ID，用于查询和获取资产 |
| `status` | 字符串 | 提交成功时为 `queued` |

202 表示任务已接受。默认队列最多有 3 个等待任务，单个 GPU Worker 执行生成。队列满时返回 429，并提供 `Retry-After: 30`。

---

## 4. 查询 3D 任务

### `GET /api/jobs/{job_id}`

**功能**：查询任务状态、处理阶段，以及已完成任务的资产地址。

**当前状态**：已实现，处理函数为 `job_status()`。

### 输入

请求头包含 `X-API-Key`，路径参数 `job_id` 是提交接口返回的 32 位小写十六进制字符串。无需请求体。

### 输出

找到任务时返回 HTTP 200 和 JSON：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `job_id` | 字符串 | 被查询的任务 ID |
| `status` | 字符串 | `queued`、`running`、`completed` 或 `failed` |
| `stage` | 字符串或 `null` | 当前实际处理阶段 |
| `created_at`、`updated_at` | 数字 | 创建、更新时间，Unix 秒 |
| `model` | 字符串 | 当前为 `flashworld` |
| `assets` | 对象 | 资产名称到相对 URL 的映射，未完成或过期时为空 |
| `error` | 对象或 `null` | 失败时包含 `code` 和 `message` 字符串 |
| `expired` | 布尔值 | 资产是否已经过期清理 |

运行中的 `stage` 可能为 `starting`、`loading_model`、`preprocessing`、`inference_and_preview`、`exporting`、`validating`。终态的 `stage` 为 `null`。

完成响应示例：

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

根据任务结果，还可能返回 `preview`、`input`、`view_start`、`view_input`、`view_end`。`assets.spz` 是当前交互式查看器需要的场景地址。

查看器同时 GET `assets.metadata`，经同一个同源代理鉴权。两种资产只接受当前任务目录下的普通相对文件路径，拒绝外部 URL、目录穿越、查询参数和重定向。浏览器不持有或发送 `X-API-Key`；密钥由 Vite 代理注入。

相机元数据字段：

| 字段 | 含义 |
| --- | --- |
| `camera.generation_input_c2w_exported` | 按行存储的 4×4 C2W，已对应导出 GS；OpenGL 局部 +X 向右、+Y 向上、-Z 向前 |
| `camera.generation_input_intrinsics_pixels` | 按行存储的 3×3 像素内参 K |
| `parameters.resolution` | `[帧数, 高度, 宽度]`，内参对应的生成尺寸 |
| `preprocessing.output_size` | `[宽度, 高度]`，缺少生成尺寸时使用 |

Lyra 的 `generation_input_c2w_exported` 是导出高斯场景首个重建参考相机的兼容字段，不代表 DMD 条件相机。前端按该任务的相机显示，不猜测标定尺度、朝向或视频帧数。实际阶段还包括 `video_generation`、`pose_estimation`、`gaussian_reconstruction`。

前端不再次应用 `normalization_scale`。元数据读取失败或内容无效不会阻止 SPZ 查看，而是显示估计视角的说明。相机元数据与 SPZ 作为同一分支的结果保存，重置只恢复该分支的初始相机。

任务执行失败时，查询仍返回 HTTP 200，`status` 为 `failed`，`error` 非空。未知任务或非法 ID 返回 404。默认任务时限为 1800 秒，包含模型加载和导出。当前服务不提供取消任务接口。

---

## 5. 下载任务资产

### `GET /api/assets/{job_id}/{filename}`

**功能**：下载指定已完成任务的结果文件。

**当前状态**：已实现，处理函数为 `asset()`。

### 输入

请求头包含 `X-API-Key`。`job_id` 和 `filename` 从任务查询响应的 `assets` 地址取得。可选请求头 `Range` 用于请求文件的字节范围。无需请求体。

### 输出

成功时返回文件二进制，完整下载为 HTTP 200，支持的范围请求可返回 HTTP 206。常见类型如下：

| 资产 | 文件类型 | `Content-Type` |
| --- | --- | --- |
| `scene.spz` | SPZ v3 高斯场景 | `application/octet-stream` |
| `scene.ply` | Gaussian PLY | `application/octet-stream` |
| `metadata.json` | 生成参数与场景元数据 | `application/json` |
| `preview.mp4` | 预览视频 | `video/mp4` |
| 输入图及视角预览 | PNG | `image/png` |

只允许下载任务结果清单内的指定资产。默认超过 7 天或达到清理阈值时，终态资产可能过期。任务不存在、未完成或文件不可访问时返回 404，资产过期返回 410。

前端按 `metadata.scene.files["scene.spz"].bytes` 和 `.sha256` 核对完整资产。中断后保留本页前缀，发送 `Range: bytes=<已收字节>-`；有强 ETag 时作为 If-Range，否则使用合法 Last-Modified。206 的 Content-Range 起点、总量和实际读取长度必须一致；返回 200 时丢弃旧前缀再读取，不重复拼接。浏览器通过同源代理读取这些头，Key 始终只由 Node 注入。

下载建立连接和停顿有独立超时，持续传输不按短总时限取消；流式进度不伪造未知百分比。GET 临时错误有最多三次退避重试，超过预算仍保留任务 ID 与本页前缀供手动继续。所有 POST 保持单次发送，网络错误不会自动重试收费写实化或生成提交。

---

## 6. 查询服务健康状态

### `GET /api/health`

**功能**：查询 HTTP 服务、任务调度器、GPU Worker、模型和队列状态。

**当前状态**：已实现，处理函数为 `health()`。

### 输入

无需认证和请求体。

### 输出

服务可响应时返回 HTTP 200 和 JSON：

```json
{
  "status": "ok",
  "model_ready": false,
  "worker": "idle",
  "supervisor_alive": true,
  "queue": { "queued": 0, "running": 0, "capacity": 3 }
}
```

`model_ready` 表示模型是否已由存活的 Worker 加载。`worker` 表示 Worker 状态，`supervisor_alive` 表示调度线程是否存活，`queue` 分别给出等待数、运行数和等待队列容量。首次任务之前模型可能尚未加载。

## HTTP 错误状态

| 状态 | 含义 |
| --- | --- |
| 400 | 请求头或 multipart 格式错误 |
| 401 | API Key 缺失或错误 |
| 404 | 任务或资产不存在、路径不合法或资产尚未完成 |
| 410 | 资产已过期 |
| 413 | 上传体超过限制 |
| 415 | 图片 MIME 或实际格式不支持 |
| 422 | 必填字段缺失、图片损坏、尺寸或参数不合法 |
| 429 | 等待队列已满 |
| 501 | 图片预处理或写实化功能尚未实现 |
| 503 | 任务调度线程不可用 |
| 507 | 可用磁盘容量不足 |

预处理和写实化的具体校验和错误处理待其服务实现，当前占位路由的可观察行为是认证、必填文件字段校验和 501 响应。其他错误码以对应已实现路由的行为为准。

## 调用流程与部署

原画分支依次调用预处理、提交 3D 任务、查询任务和下载 SPZ。写实分支先调用写实化，再使用相同流程。预处理和写实化的成功输出为图片二进制，任务接口的数据为 JSON，资产下载输出为文件二进制。

本地开发时 Vite 将同源 `/api` 请求转发到后端，并在服务端附加 API Key。正式部署仍需提供同源服务端或反向代理。配置和启动步骤见 [README](README.md#前端安装运行与联调)。前端的具体函数和页面行为在 README 的调用树中说明。
