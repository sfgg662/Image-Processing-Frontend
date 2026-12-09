# 画境

画境是图像处理课程项目。用户上传一张山水画，页面分别生成原画的 3D 场景和写实图的 3D 场景，并在浏览器中交互查看。当前项目包含前端工作台和队友提供的 FlashWorld 3D 生成后端。

## 当前状态

| 部分 | 状态 |
| --- | --- |
| 上传、原画预览、两条分支状态与场景切换 | 前端已实现 |
| 预处理服务 `/api/preprocess` | 后端路由已预留，返回 501，算法待实现 |
| 写实化服务 `/api/realistic` | 后端路由已预留，返回 501，大模型接入待实现 |
| 应用服务端 | 正式部署的应用服务端待实现；Vite 开发代理可转发并注入密钥 |
| FlashWorld 服务 | `backend/` 已实现任务提交、队列、生成和资产下载；GPU 服务器当前状态未核实 |
| SPZ 浏览 | Three.js / Spark 查看器使用后端相机元数据，支持鼠标、键盘、触控和小幅横移演示；已用两条既有任务资产联调 |

当前点击生成时，原画分支会请求待实现的预处理接口，写实分支会请求待实现的写实化接口。完整链路需要上述服务接通后联调。原画直接输入 FlashWorld 的效果也需要实测。

## 项目目录

```text
project/
├── frontend/
│   ├── README.md                # 项目总览与调用链
│   ├── API.md                   # 前端接口契约和 FlashWorld 对接协议
│   ├── index.html               # 页面结构和入口
│   ├── images/logo.png          # 页面标识
│   ├── package.json             # Vite、Three.js、Spark 依赖与命令
│   ├── vite.config.js           # 本地开发 API 代理
│   └── src/
│       ├── style.css            # 页面样式
│       ├── main.js              # 用户交互、分支流程与状态
│       ├── api.js               # 同源 HTTP 接口封装
│       ├── viewer.js            # SPZ 场景加载与相机交互
│       └── viewer-camera.js     # C2W、内参投影、主体采样和横移数学
└── backend/                     # 队友的独立 Git 仓库，FlashWorld 服务
    ├── backend/api/             # FastAPI 路由、认证与数据结构
    ├── backend/services/        # 任务管理、GPU Worker 与模型适配
    ├── backend/pipelines/       # 图片到 3D 的流水线入口
    └── docs/                    # 后端接口、部署及验证报告
```

## 前端安装、运行与联调

需要 Node.js 20.19+ 或兼容的 Node.js 版本及 npm。以下命令从 `frontend` 目录运行，适用于 Windows PowerShell、Linux 或 macOS 终端。首次安装依赖：

```bash
npm ci
```

在 `frontend` 目录创建 `.env.local`，填入当前后端服务的实际地址和 API Key。可通过受信任渠道向服务维护者获取最新地址与密钥：

```dotenv
FLASHWORLD_API_BASE=http://127.0.0.1:8000
FLASHWORLD_API_KEY=填写实际密钥
```

本机后端使用上面的本地地址；远程 Quick Tunnel 使用其当前 HTTPS 基地址，不要在末尾添加 `/api`。`.env.local` 已被 Git 忽略，密钥由 Vite 的 Node 开发代理读取并加在发往后端的请求中，不提供给浏览器。改动配置后需要重启 Vite。未填写地址时默认使用 `http://127.0.0.1:8000`，未填写密钥时受保护接口返回 401。

```bash
npm run dev
```

用浏览器打开终端显示的地址，默认是 `http://127.0.0.1:5173/`。该服务默认仅监听本机，队友可在自己的机器运行前端，再连接可访问的 GPU 后端。不要通过公开网络暴露带密钥的开发代理。

联调时先检查 `http://127.0.0.1:5173/api/health`。成功返回 JSON 说明前端开发代理可访问后端，`model_ready: false` 在首次任务之前也可能出现。然后在页面上传 JPEG/PNG 并点击生成，本次新增的预处理和写实化路由在后端更新并重启后会返回 501，页面将显示「相关服务尚未接入」。远程服务需要先部署包含这些路由的代码。等队友实现并部署这两个路由后，重新测试两条分支的状态、场景下载和视窗交互。健康检查失败时先核对后端服务、隧道地址和网络，401 时核对服务端密钥。

`npm run build` 输出 `dist/`，`npm run preview` 可预览构建后的静态页面。开发代理只用于 `npm run dev`，不包含在生产构建或预览服务中。正式部署需要应用服务端或反向代理提供同源 `/api` 并在可信服务端附加密钥。当前仓库未实现正式部署用的应用服务端。

FlashWorld 的安装、启动及公网访问方式见 [后端部署文档](../backend/docs/DEPLOYMENT.md)。GPU 模型和权重位于远程环境，本地前端启动不会启动模型服务。

## 上传到场景展示的调用树

```text
用户选择图片或拖入图片
└── frontend/index.html → input change / drop
    └── frontend/src/main.js → handleImageSelect(file)
        ├── 检查 JPEG/PNG、大小，保存 File 并创建本地预览 URL
        └── resetResults() → updateBranchStatus()、switchScene()

用户点击「生成场景」
└── frontend/src/main.js → startGeneration()
    ├── resetResults()，创建 AbortController，启动两条独立分支
    ├── 原画分支 → runSceneBranch(originalFile, "original", signal)
    │   ├── updateBranchStatus() → 显示当前阶段
    │   ├── api.js → preprocessImage() → postImage() → request()
    │   │   └── POST /api/preprocess → 后端占位路由返回 501 [处理待实现]
    │   ├── api.js → submitScene() → postImage() → request()
    │   │   └── POST /api/generate → job_id [开发代理已提供]
    │   ├── api.js → getJobStatus() → request()
    │   │   └── GET /api/jobs/{job_id} → 状态及资产路径 [开发代理已提供]
    │   └── api.js → downloadSceneAssets() → downloadScene() / getSceneMetadata()
    │       └── GET /api/assets/{job_id}/scene.spz 与 metadata.json → 分支资产 [开发代理已提供]
    └── 写实分支
        ├── api.js → generateRealisticImage() → postImage() → request()
        │   └── POST /api/realistic → 后端占位路由返回 501 [生图待实现]
        ├── 显示写实图预览
        └── runSceneBranch(realisticFile, "realistic", signal)
            └── 复用上述预处理、提交、轮询及下载流程

Vite 开发代理将请求转发到队友的 FlashWorld 服务
└── backend/backend/api/routes.py → generate()
    ├── normalize_image() → 验证图片并规范化为 RGB PNG
    └── JobManager.submit() → 保存输入和 queued 任务 → 返回 job_id
        └── JobManager.run() → execute() → spawn() / GPU 子进程
            └── gpu_worker.py → run_worker()
                ├── FlashWorldAdapter.load() → 首次加载模型，后续复用
                └── ImageTo3DPipeline.run(request, stage)
                    └── FlashWorldAdapter.generate()
                        ├── FlashWorld GenerationSystem.generate()
                        ├── FlashWorldAdapter.export() → SPZ / PLY
                        └── 验证资产，返回结果 → 任务状态 completed

前端获取 completed 和 assets.spz
└── runSceneBranch() → downloadSceneAssets() → 保存 Blob 与对应 metadata
    └── switchScene(name) → 首次加载 viewer.js → initViewer(container)
        └── viewer.loadScene(blob, metadata) → Spark SplatMesh → Three.js 画布
            ├── resetCamera() → 重置视角
            ├── resizeViewer() → 随容器变化调整画布
            └── disposeScene() → 切换时释放旧场景
```

## 调用链详解

### 1. 选择图片

`handleImageSelect(file)` 接收浏览器的 `File`，验证类型和大小，使用 `URL.createObjectURL()` 显示本地预览，再通过 `resetResults()` 清理旧状态。此时尚未上传图片。

### 2. 发起两条分支

`startGeneration()` 在按钮点击后执行。它用 `Promise.all()` 启动原画和写实分支，各自通过局部 `run()` 捕获错误。原画直接进入 `runSceneBranch()`，写实分支先通过 `generateRealisticImage()` 得到图片，再调用同一个 `runSceneBranch()`。`updateBranchStatus()` 负责更新对应的状态文字。

`AbortController` 用于用户换图或重新生成时停止等待旧的前端请求。FlashWorld 当前未提供取消任务接口，已提交的服务端任务可能继续执行。

### 3. 图片服务与 3D 任务

`runSceneBranch(source, name, signal)` 先调用 `preprocessImage()`，再调用 `submitScene()`。图片服务预计接收 multipart 字段 `image` 并直接返回图片二进制。`submitScene()` 接收队友后端的任务响应并保存 `job_id`。

前端每约两秒调用 `getJobStatus(jobId)`。`queued` 显示排队，`running` 按后端 `stage` 显示阶段，`failed` 显示错误，`completed` 后通过 `downloadSceneAssets()` 下载 `assets.spz` 和 `assets.metadata`，将场景 Blob 与相机元数据保存为对应分支的一组结果。两条分支可以各自完成或失败，GPU 任务在后端单 Worker 中排队。

### 4. FlashWorld 服务

FastAPI 路由接收图片，经 `normalize_image()` 验证后调用 `JobManager.submit()`。任务管理器持久化请求和状态，再由调度线程将任务发送到独立 GPU 子进程。`run_worker()` 加载模型并调用 `ImageTo3DPipeline.run()`，流水线再调用 `FlashWorldAdapter.generate()`。适配器负责与官方模型交互、导出和验证结果，阶段和结果通过进程间连接回传给任务管理器。

前端查询状态时，后端 `job_status()` 通过 `JobManager.get()` 读取任务。完成后的资产由 `asset()` 提供下载，结果保存受后端保留策略限制。该服务以写实风景图为主要输入，山水画的输出质量需要实际测试。

### 5. 浏览场景

`switchScene(name)` 根据当前标签选择分支，首次需要显示场景时动态加载 `viewer.js`。任务完成后，`downloadSceneAssets()` 通过同源代理分别 GET `assets.spz` 和 `assets.metadata`，将 Blob、metadata 和回退提示一起保存到对应分支。切换时调用 `loadScene(blob, metadata, metadataWarning)`；新操作立即使旧加载失效。

查看器使用 `camera.generation_input_c2w_exported` 的按行矩阵设置 OpenGL 相机位姿，使用 `generation_input_intrinsics_pixels` 和 `parameters.resolution`（缺省时使用 `preprocessing.output_size`）设置投影。窗口改变时扩展虚拟成像区域以完整容纳原始图像，保持像素比例、焦距和主点关系。不会重复应用 `normalization_scale`，也不会修改高斯的位置、缩放或场景变换。

加载时最多读取 8192 个均匀分布的高斯样本，过滤透明度小于 0.1 的点，再用中位数和距离分位数抑制离群点，估计主体深度与移动速度。初始目标沿生成相机前向设置，保留后端朝向。元数据缺失、无效、返回错误或读取超时（15 秒）时仍加载场景并显示回退说明。重置恢复当前分支的初始视角。

### 查看器操作

| 输入 | 操作 |
| --- | --- |
| 左键拖动 | 旋转 |
| 滚轮 | 拉近、拉远 |
| 右键拖动 / Shift+左键拖动 | 平移 |
| 点击画布或 Tab 聚焦后，W / S、A / D | 沿当前相机前后、左右移动 |
| 聚焦后，Q / E | 沿当前相机上下方向下降、上升 |
| Tab / 点击其他区域 | 离开画布，停止按键移动 |
| 单指拖动 / 双指移动、捏合 | 旋转 / 平移、缩放 |
| 左右横移演示 | 从当前分支初始视角出发，按 6 秒周期沿相机局部横轴移动 |
| 重置视角 | 停止演示并恢复当前分支初始相机 |

横移幅度是初始视野在主体深度处宽度的 2.5%，两分支使用相同规则。相机与目标同步平移、朝向保持不变；鼠标、滚轮、触控或移动按键可立即接管。加载中与无场景时按钮禁用。失焦、切换、重置和卸载会清理按键、旧交互及动画状态。

原事件问题的复现结果：OrbitControls 在裸露画布上能正常旋转，覆盖其上的提示条却会接收拖动和右键事件。提示条与空态现使用 `pointer-events: none`，并明确画布层级；右键菜单只在画布内禁用。

### 测试与只读联调

```powershell
Set-Location E:\Image-Processing-Frontend
npm.cmd test
npm.cmd run build
npm.cmd run test:browser
```

浏览器测试默认使用已安装的 Chrome；仅安装 Edge 时，可先执行 `$env:PLAYWRIGHT_CHANNEL = 'msedge'`。测试采用真实 WebGL 渲染；无硬件加速的环境可设置 `$env:PLAYWRIGHT_SOFTWARE_RENDERING = '1'`，但大资产在软件渲染下可能很慢。测试不调用 `/api/realistic` 或 `/api/generate`，任何意外的非 GET API 请求都会失败。

基础浏览器用例使用明确生成的微型 SPZ 夹具，覆盖鼠标、键盘、焦点、触控、非单位相机、resize、分支切换、缺失元数据和横移清理。测试适配器只在 Playwright 路由中附加，不向产品暴露测试全局变量。上传选择和预览也会检查；计费生成流程不在此次执行范围内。

复用已有任务时，先在另一个 PowerShell 窗口运行 `npm.cmd run dev`，再传入当前有效任务 ID（工具只通过本机 5173 代理发送 GET）：

```powershell
node scripts/fetch-viewer-assets.mjs --original <原画任务ID> --realistic <写实任务ID>
npm.cmd run test:browser
```

下载资产保存在 Git 忽略的 `.local-test-assets/`；资产过期或读取失败时工具报错，不会重新生成。已有本地双分支资产时额外执行真实 SPZ 加载测试，否则该项明确跳过。截图和失败追踪保存在 Git 忽略的 `test-results/`。

## 服务边界

```text
浏览器 frontend
  └─ 同源 /api/* → Vite 开发代理（正式应用服务端待实现）
                     └─ X-API-Key → FlashWorld FastAPI [backend/]
                                      ├─ 图片预处理路由 [501 占位]
                                      └─ 写实化路由 [501 占位]
```

Vite 开发代理在服务端读取密钥，正式应用服务端需要实现对应的服务端配置和转发。完整的请求字段、响应格式和错误处理见 [API 接口文档](API.md)。
