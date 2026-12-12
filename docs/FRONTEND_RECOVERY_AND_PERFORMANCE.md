# 查询恢复、下载续传与 Spark 性能验收

后续界面调整：任务 ID 输入表单及分支内读取按钮已移除，改为单个“重新下载”按钮，仅在当前分支读取中断或失败且没有完整资产时启用。session/URL 仍用于当前任务刷新恢复和诊断。下文保留首次完整性能验收记录。

日期：2026-12-12。任务依据：[FRONTEND_CODEX_PROMPT.md](https://github.com/jsw24000/image_processing_final_project/blob/main/docs/FRONTEND_CODEX_PROMPT.md)，读取到的文件 SHA 为 `531ac4a175f1854a092b748c19eea0740c8daa8f`。

本地开始于 `jsw` 分支、工作区干净；保留本地实际代码，没有按参考提交覆盖。所有新增代码保留在本地工作区，没有提交、push、合并或发布。真实 API 调用限定为现有任务的 GET；没有调用写实化、预处理或提交生成。私有后端入口和 API Key 没有进入本报告。

## 实现

- `src/http.js`：GET 单次超时 15 秒；网络错误和 408/429/500/502/503/504 最多重试三次；指数退避、有限 Retry-After、用户取消。POST 不进入重试路径。
- `src/jobs.js`、`src/main.js`：两分支分别保存 sessionStorage ID，支持表单、URL 参数和刷新恢复。排队不受短的前端总时限限制；只有服务器明确 failed 才显示后台生成失败。恢复会终止旧生成流程在客户端的后续提交步骤；暂停读取不取消后台任务。
- `src/download.js`：流式进度、已知/未知总量、速度、内存前缀、Range/If-Range、严格 Content-Range、大小与 SHA256 验证。忽略 Range 的 200 响应会重新读取；并发读取同一资产不混合前缀，校验期间暂停后不会错误请求 EOF Range。刷新保留 ID，不保证跨刷新保留下载字节。
- `vite.config.js`：保留 Node 私有 Key 与 ngrok 头，增加连接池和 660 秒空闲超时；资产请求使用 identity 内容编码，保持字节范围一致。没有修改系统 DNS、代理或 IP 地址族。延长代理超时不是网络断线的根治方案。
- `src/viewer.js`、`src/viewer-performance.js`：DPR 上限 1.5、最多 150 万绘制像素、关闭 MSAA；源点数超过 200 万时由 Spark worker 构建 LOD，目标显示 150 万点，排序间隔至少 33 ms。原始 Blob 保留；每次切换销毁旧 Spark 累积器/LOD/GPU 资源，仅一个 GPU 场景和一套渲染循环。
- 相机按每个任务自己的 C2W/K 设置。Lyra 兼容字段指首个重建参考相机，不解释为 DMD 条件相机，不引入额外尺度/朝向变换。

## 环境和测量方法

安装版本实查：Spark **2.4.0**、Three.js **0.180.0**，Chrome **158.0.8127.108**，WebGL2，ANGLE D3D11，**NVIDIA GeForce RTX 4060 Laptop GPU**，最大纹理尺寸 16384。本机提供 `EXT_disjoint_timer_query_webgl2`。

核对了已安装包的类型声明、实现和 [SparkRenderer 官方文档](https://sparkjs.dev/docs/spark-renderer/)、[SplatMesh 官方文档](https://sparkjs.dev/docs/splat-mesh/)。没有将 `maxSplats` 预留容量误当成显示预算；实际使用的是 LOD 构建、`lodSplatCount` 和 `minSortIntervalMs`。

测量持续相机横移 8 秒，包含实际排序和绘制。CPU 绘制耗时是 renderer.render 调用时间；GPU 绘制与基础源纹理上传使用 GPU timer。上传还单列 CPU 提交和异步 fence 完成时间，没有用 JS 提交时间冒充 GPU 时间。首次 prepare 含高斯生成、GPU 回读及排序，独立 worker 往返时间仅在诊断适配器可观测时报告。

原始脱敏数据：[performance-2026-12-12.json](performance-2026-12-12.json)。原始截图和详细快照留在 Git 忽略的 `.local-test-assets/`。固定视口的前后对照单独运行，没有与浏览器测试并行占用 GPU。

## 同一轻量实景、同一 CSS 视口的前后对照

真实任务 `2541fc904ced4ea8b659f9e9191d41d5`：1,193,280 个源高斯、19,560,493 字节 SPZ。用于对照的文件来自真实 GET，SHA256 与元数据一致；对照本身读取该文件缓存，未重复生成。

CSS 视口 **1280×720**、设备 DPR **2**、同一个初始相机与横移规则：

| 指标 | 原查看器配置 | 优化后默认配置 |
| --- | ---: | ---: |
| 实际绘制分辨率 | 2560×1440 | 1632×918 |
| MSAA | 开启 | 关闭 |
| 显示高斯数 | 1,193,280 | 1,193,280 |
| 持续移动 FPS | 24.12 | 64.85 |
| 每帧 GPU 绘制 | 41.31 ms | 15.17 ms |
| 每帧 CPU render 调用 | 0.42 ms | 0.35 ms |
| 排序 worker 往返均值 | 23.02 ms | 24.81 ms |
| SPZ 解码/worker 初始化 | 1217.0 ms | 819.7 ms |
| 基础纹理上传 GPU timer | 59.24 ms | 3.06 ms |
| 基础纹理上传 CPU / fence 墙钟 | 38.4 / 71.3 ms | 27.9 / 38.5 ms |
| 首次 prepare | 422.7 ms | 344.8 ms |

稳定绘制速度约提高 **2.69 倍**。这里源点数和显示点数完全相同，收益主要对应更少的物理像素及关闭 MSAA，不能描述为高斯减点。解码、上传和首次 prepare 的单次采样会受 worker/驱动启动、缓存和功耗状态影响，不把这些差值归因为像素预算。排序 worker 的单次计算没有变快；33 ms 是调度限频。

## 真实同源代理下载、续传与大场景

启动本机 Vite，使用完整产品恢复入口，浏览器只发 GET。轻量任务在客户端读取到 **1,049,088 字节**后被测试适配器人为中断，实际后续请求为：

```http
Range: bytes=1049088-
If-Range: <此前收到的强 ETag>
```

后端实际返回 **206**，`Content-Range: bytes 1049088-19560492/19560493`；最终大小 19,560,493 字节，SHA256 通过，总下载约 **21.02 秒**，其中自动恢复一次。未使用假响应宣称真实联调，也没有把人为中断称为自发隧道故障。

随后读取原画任务 `530aa073ec03484cb529f7b9abd648f2`：9,461,760 个源高斯，SPZ 123,059,097 字节；SHA256 通过。没有额外下载 153,719,072 字节的写实任务。

产品画布实际分辨率均为 **846×500**，设备 DPR 1：

| 指标 | 轻量任务 | 大场景 | 切回轻量任务 |
| --- | ---: | ---: | ---: |
| 下载 | 21.02 s，含一次续传 | 120.20 s | 复用已下载 Blob |
| SPZ 解码 | 904.0 ms | 3993.1 ms | 764.6 ms |
| LOD worker 构建 | 未启用 | 37.18 s | 未启用 |
| 基础源纹理上传 GPU | 27.23 ms | 36.48 ms | 81.54 ms |
| 基础源纹理上传 CPU / fence 墙钟 | 28.8 / 234.7 ms | 509.1 / 875.3 ms | 67.1 / 166.3 ms |
| 首次 prepare | 772.5 ms | 1624.0 ms | 96.9 ms |
| 源高斯数 | 1,193,280 | 9,461,760 | 1,193,280 |
| 显示高斯数 | 1,193,280 | 1,499,998 | 1,193,280 |
| 持续移动 FPS | 90.97 | 66.47 | 93.36 |
| 每帧 GPU 绘制 | 5.36 ms | 7.10 ms | 5.33 ms |
| WebGL 纹理 / geometry 资源计数 | 7 / 2 | 9 / 2 | 7 / 2 |
| GPU 场景实例 | 1 | 1 | 1 |

切回轻量任务后资源计数恢复到原水平，两个场景未同时留在 GPU。资源计数并不等于精确 VRAM，未声称测得显存峰值。上述产品画布较小，其 FPS 不能直接用来对比 2560×1440 的原配置。

## 测试和剩余瓶颈

最终执行：`npm.cmd test` **27 passed**；`npm.cmd run test:browser` **13 passed**，包括原有双分支真实缓存 SPZ 的加载；`npm.cmd run build` 成功；`git diff --check` 无错误。构建仍有 Spark 动态模块超过 500 kB 的体积提示，与运行时 FPS 分开看待。

逐一检查了全部 21 个改动文件及浏览器构建产物，没有发现当前 `.env.local` 中配置的 API Key 或私钥；`.env.local`、原始资产、临时基准脚本和截图均未进入 Git 跟踪内容。

自动测试覆盖 GET 临时失败/永久错误/取消/终态失败、session 与 URL 恢复、POST 不自动重试、截断流续传、Range 忽略或错误、字节数与 SHA256、共享下载取消、未知百分比，以及既有鼠标、键盘、触控模拟、矩阵、resize、快速切换和页面生命周期。

真实大场景的主要等待项是约两分钟的传输以及约 37 秒的后台 LOD 构建，不是三到四秒的 SPZ 解码。LOD 在 worker 内运行，仍有初始化时间和内存开销；重新切回大场景会重新解码/构建，以换取释放旧场景资源。原始几何和网络入口没有改动。外部隧道继续可能出现瞬断，有限重试后需要手动继续；改长代理超时不会消除这些故障。

本次不验证新的收费生成流程、实体触控设备、其他 GPU/浏览器，也没有全局更改代理或 DNS。既有交互与触控使用真实 Chrome 自动化检查，网络异常的自动用例使用明确夹具；真实下载和性能数据单独标记并保存。

## 修改文件清单

| 范围 | 文件 |
| --- | --- |
| 网络、下载、任务恢复 | `src/api.js`、新增 `src/http.js`、`src/download.js`、`src/jobs.js` |
| 查看器与性能 | `src/main.js`、`src/viewer.js`、`src/viewer-camera.js`、新增 `src/viewer-performance.js` |
| 页面 | `index.html`、`src/style.css` |
| 代理与测试运行器 | `vite.config.js`、`playwright.config.js` |
| 新增自动测试 | `tests/download.test.js`、`tests/recovery.test.js`、`tests/performance.test.js`、`tests/browser/recovery.spec.js` |
| 新增 GET-only 诊断工具 | `scripts/profile-viewer.mjs` |
| 文档与脱敏数据 | `README.md`、`API.md`、本报告、`docs/performance-2026-12-12.json` |
