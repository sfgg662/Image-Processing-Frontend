# 画境

画境是图像处理课程项目。默认上传原画后，只重建一次写实几何，再派生古风外观，在同一份 GS 上整体切换或短点击穿越。独立单图与多图重建保留在高级选项中。

## 共享几何双外观与点击穿越

默认流程为 `realistic(原画) → generate(写实 PNG) → jobs/{photoJobId}/stylize(原画, gamma)`。写实化涉及收费，需用户明确点击提交；POST 不自动重试。写实 GS 完成即可查看，古风失败时保留写实结果和独立风格任务错误。刷新只恢复保存的任务，不重新提交。

启动读取认证的 `/api/style/options`。保留古风强度 γ 滑条，默认 balanced=0.75、step=0.05，在下一次点击生成时生效；拖动不会提交请求，也不会改变已完成的场景。上传的原画直接作为古风参考图，不再单独重选或提供重新生成古风外观按钮。写实图片返回后立即展示二维预览，无需等待 GS 重建完成。刷新只恢复已有任务，不重新提交。

双外观场景显式关闭 LoD，使用 Spark 2.4.0 原始 fetchSplat index 和一份几何、两张 RGBA8 纹理。只混合 RGB，忽略颜色表占位 alpha，不额外进行 sRGB 转换。整体切换保留视角并清空局部区域。

启用“三维点击穿越”后，左键短点击可见表面创建软边球；左键拖动仍旋转，右键/Shift 平移不变。半径使用场景稳健尺度比例，最多 16 区域，可撤销或清空，进出动画约 250 ms。区域附着场景，旋转、缩放和窗口变化不会把它改成屏幕选区。这是空间邻域选择，不是语义分割；当前只提供三维半径模式。

验收、真实 119 万核场景的测量及限制见 [双外观与点击穿越验收](docs/SHARED_APPEARANCE.md)。后端关机后可用已缓存资产离线验证；本次没有新建真实生成、StyleID 或收费任务。

## 当前状态

| 部分 | 状态 |
| --- | --- |
| 上传、原画预览、两条分支状态与场景切换 | 前端已实现 |
| 预处理服务 `/api/preprocess` | 保留原 API；本次恢复任务不调用此接口 |
| 写实化服务 `/api/realistic` | 后端任务文档已记录成功返回；本次不调用计费接口 |
| 应用服务端 | 正式部署的应用服务端待实现；Vite 开发代理可转发并注入密钥 |
| 兼容 FlashWorld API 的后端 | 当前任务来自 Lyra 2.0 DMD；本次只读取已完成任务和资产 |
| SPZ 浏览 | Three.js / Spark 查看器使用后端相机元数据，支持鼠标、键盘、触控和小幅横移演示；已用两条既有任务资产联调 |

高级独立单图模式保留原有两分支。恢复、刷新和下载重试只发送 GET，不会触发写实化或重新提交生成。长时间排队与连接中断分别显示，不把一次网络异常标记为后台生成失败。

## 原画多图重建

“原画重建”默认是共享几何双外观。后端 `GET /api/health` 的 `capabilities.multiview.enabled=true` 且提供有效限制时，可以选择独立“多图重建”；能力缺失或禁用时显示原因，读取能力失败时提示检查连接。

已有原图计作第 1 张参考图；也可切到多图模式后一次选择多张。使用“添加视角图片”补充 JPEG/PNG，通过缩略图的上移、下移和删除按钮调整提交顺序，排第一的图始终是参考图。张数和合计字节严格使用服务响应的 `min_images`、`max_images`、`max_total_upload_bytes`，界面显示实际限制，不额外再加 2–8 张。

上传同一场景、带有重叠内容的不同视角，每张文件一个视图；不保证完整背面。三联拼图仍只算一个文件，不自动生成补充视角。多图模式隐藏视频轨迹；“重建原画场景”仅向 `/api/generate/multiview` 提交有序、重复的 `images` 文件字段，不调用预处理、原画单图生成、写实化或 GPT Image。已有写实结果保留，切换模式不改变已提交任务。

原画任务 ID 和任务模式保存在当前标签页的 sessionStorage，兼容已有 ID-only 保存格式。刷新只 GET 恢复状态与资产，不恢复本地文件或重新提交；上传区重新默认为单图，结果区继续标明原任务的多图模式。真实输入张数只读取 `metadata.parameters.input_views`，GS 预览的插值帧数不计作输入观测。操作、接口测试和待人工验收项见 [多图重建验收记录](docs/MULTIVIEW_HANDOFF.md)。

## 可选大视角重建（实验）

单图模式下，当同源 `GET /api/health` 确认 `model=lyra2_dmd` 时，生成按钮上方显示“生成视角”。默认是“普通视角”，提交时不传轨迹，保留服务端默认。只有用户选择“大视角重建（实验）”并点击生成，两个新场景分支才会发送 `trajectory=lookback`。FlashWorld、未知模型或健康检查失败时隐藏该选项。实验提交前再次检查服务能力；检查失败或模型切换时停止提交，不发起上传或写实化。

前进并回转 180°，尝试扩大观察范围；不保证侧后方完整或质量提升，仍可能有缺失和拉伸。服务端任务文档记录生成约需 8 分钟，实际耗时取决于排队与运行环境。帧数、重建视图和下采样均由后端固定，前端不指定这些参数，不拉伸输入、不变换高斯。恢复、切换、下载重试不会按所选视角重新生成已有任务；同一标签页刷新后，新任务视角仍默认为普通。历史 `lookback` 显示新名称，协议值保持不变。

本次恢复的已完成写实实验任务可通过以下只读入口查看，未指定原画分支不会自动提交：

```text
http://127.0.0.1:5173/?realistic_job=3bc41d51b18d430a937be1c347d1a32d
```

此前单图实验实测结果见 [大视角重建实验验收记录](docs/LOOKBACK_EXPERIMENT.md)。

## 恢复已有任务、下载与性能

在 PowerShell 中启动：

```powershell
Set-Location E:\Image-Processing-Frontend
npm.cmd run dev
```

界面仅保留“重新下载”按钮。当前选中的原画或写实任务下载中断后，按钮自动启用；点击后复用该任务和本页已下载的前缀。无任务、正在读取、下载完成或后台明确生成失败时按钮禁用，无需输入任务 ID。

同一标签页刷新会自动读取已保存的当前任务。诊断工具仍可通过链接指定已有任务：

```text
http://127.0.0.1:5173/?original_job=<原画任务ID>&realistic_job=<写实任务ID>
```

2026-12-12 的轻量联调入口为 `http://127.0.0.1:5173/?realistic_job=2541fc904ced4ea8b659f9e9191d41d5`，该 ID 仅为人工联调示例，产品逻辑不含这些固定任务。资产过期时不会自动生成替代任务。

- 两分支 ID 分开保存在 `sessionStorage`，同一标签页刷新后自动 GET 恢复。URL 显式指定任务时优先使用 URL；界面不展示任务 ID 输入表单。
- “重新下载”只读取当前选中分支的原任务，不提交新的生成。刷新会保留 ID，但内存前缀不会跨刷新保存，下载会从头开始。
- 查询与元数据 GET 单次超时 15 秒，临时网络错误及 408/429/500/502/503/504 最多自动重试 3 次，指数退避并考虑有上限的 Retry-After；401/403/404/410 不自动重试。队列等待没有短于后台时限的前端总超时。
- SPZ 显示实际字节、已知总量、百分比和平均接收速度；未知总量使用不定进度。连接建立超时 15 秒、无数据停顿超时 30 秒；持续有进展的大文件没有短的总下载期限。
- 中断后校验 Range/If-Range、Content-Range、ETag/Last-Modified 和最终大小。Range 被忽略返回 200 时从头读取；可用时按 `metadata.scene.files` 验证 SHA256。同一任务被两分支读取时共用下载，暂停一方不会混合数据前缀。
- 阶段分别显示排队/生成、下载、校验、解码、GPU 上传、排序准备、可交互。只有后端明确返回 `status=failed` 才显示“后台生成失败”。

默认显示策略为 DPR 上限 1.5、150 万物理像素预算，关闭 Spark 官方不建议的 MSAA；超过 200 万源高斯时在 Spark WebWorker 中构建显示 LOD，目标显示预算 150 万点，排序最小间隔 33 ms。这些是可调整的显示策略，原始下载资产和相机不变；降低绘制像素数不会减少高斯点数。切换时销毁旧 Spark 累积器、LOD 和 GPU 纹理，只保留一套动画循环和一个 GPU 场景。

相机始终读取对应任务的元数据。Lyra 的 `generation_input_c2w_exported` 兼容字段表示首个重建参考相机，不能解释为 DMD 条件相机；不猜测物理尺度或额外变换几何。

运行测试与 GET-only 性能诊断：

```powershell
npm.cmd test
npm.cmd run test:browser
npm.cmd run build
node scripts/profile-viewer.mjs --job <已有任务ID> --label live
```

`--interrupt true` 会在客户端模拟一次流中断，随后以真实 Range GET 继续读取；`--compare-job <已有原画任务ID>` 追加大场景对照和切回测试，不提交任务。也可用 `--cached <本地资产名>` 对 `.local-test-assets/<名称>.spz` 和同名 `.json` 测量离线渲染，报告明确区分真实联网与缓存实景。

诊断保存脱敏 JSON 和截图到 Git 忽略的 `.local-test-assets/`。GPU 时间使用 WebGL2 timer query；不可用时返回空值。解码包含工作线程初始化，GPU 上传分别记录源纹理的 CPU 提交、GPU timer 和 fence 完成时间；初次排序准备包含生成、回读与排序，诊断模式另测排序 worker 往返耗时。每帧 CPU 调用耗时与 GPU 绘制耗时分别记录。

Vite 继续在 Node 端注入私有 Key 与 `ngrok-skip-browser-warning`，连接复用和 660 秒代理空闲超时不能根治外部网络断线。浏览器测试仅给测试进程的 NO_PROXY 增加 localhost，避免本机健康检查误走环境代理；不修改系统 DNS、全局代理或 IP 地址族。

详见 [本次恢复与性能验收报告](docs/FRONTEND_RECOVERY_AND_PERFORMANCE.md)。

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

浏览器测试默认使用已安装的 Chrome；仅安装 Edge 时，可先执行 `$env:PLAYWRIGHT_CHANNEL = 'msedge'`。测试采用真实 WebGL 渲染；无硬件加速的环境可设置 `$env:PLAYWRIGHT_SOFTWARE_RENDERING = '1'`，但大资产在软件渲染下可能很慢。联网诊断只允许 GET；大视角及多图提交测试的所有 API（包括 POST）均在 Playwright 内拦截并本地返回，不转发给代理或 GPU 主机。代理集成测试另使用隔离的本地模拟服务和假 Key。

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
