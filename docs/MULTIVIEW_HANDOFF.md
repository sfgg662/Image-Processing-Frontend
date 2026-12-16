# 多图重建与大视角名称交接验收

日期：2026-12-14。依据本次用户提供的前端交接协议实施。开始时已有 9 个已跟踪修改和 5 个未跟踪文件，全部保留；改动前 10 份公共源码/文档快照保存在 Git 忽略的 `.local-test-assets/multiview-before-2026-12-14/`，没有复制环境文件。没有适用的 AGENTS.md。

## 使用与行为

“原画重建”默认单图，沿用原画和写实两条分支。健康响应中 `capabilities.multiview` 必须明确启用且有有效张数/合计大小限制，多图选项才可用；模型名不是多图能力的替代判断。能力缺失或禁用时说明服务不支持，健康读取失败则提示检查连接并刷新。

选择多图后，已有原图就是第 1 张参考图，可继续添加 JPEG/PNG。也可直接在空的多图模式中一次选择多张。缩略图可上移、下移或删除，排第一的始终是参考图，主预览和文件名同步更新。参考图计入总张数；浏览器检查张数、MIME、非空文件和总字节，按实际服务限制接受或拒绝整个新增批次，不悄悄截断图片。真实内容和尺寸仍由后端验证。

多图模式隐藏并禁用视频轨迹。点击“重建原画场景”时快照文件顺序，重新 GET 确认能力，然后只 POST `/api/generate/multiview`。请求体只有重复的 `images` 文件字段，浏览器生成 boundary；没有预处理、单图生成、写实化、GPT Image 或其他附加参数。模式切换和视角草稿调整不修改已经提交的请求或任务；之前的写实场景不会因原画多图提交而被清除。

单图的实验选项统一命名为“大视角重建（实验）”，仍传 `trajectory=lookback`。历史保存的该协议值和任务 metadata 中的同值显示新名称。默认视角省略轨迹，多图完全不传轨迹。

## 任务、资产与相机

- 继续 GET 状态与资产、有限重试临时 GET 错误；只有服务器明确 `status=failed` 才标记后台生成失败。多图 POST 拒绝、断线、队列满均不会误标为生成失败，也不会自动重试 POST。
- 保存 ID 的原有 `painting-world.jobs.v1` 格式不变；`painting-world.job-details.v1` 另外保存各分支的 job_id、任务模式及合法单图轨迹，只接受 ID 配对的数据，兼容旧 ID-only 标签页。刷新不恢复本地文件、不 POST，上传模式默认为单图，结果标签继续显示实际任务模式。
- 任务 `mode` 缺省兼容 `single_image`；使用实际 `stage`，不会因为 model 名称含 DMD 而添加视频阶段。无下载时不显示虚构百分比。
- 输入张数只使用 `metadata.parameters.input_views` 的有效正整数；`preview_render_frames` 不计为观测。多图显示输入数量时不使用提交草稿或预览帧数代替 metadata。
- 原有每分支 metadata、实际分辨率、相机初始化、SPZ 下载、Range/大小/SHA256 校验和场景释放逻辑保留。没有修改 GS 渲染器、相机几何算法或高斯数据。

## 测试方法与真实连接边界

新增单元测试覆盖重复字段与参考图顺序、服务限制、能力缺失/禁用/无效、额外参数不进入多图接口、模式持久化及旧协议名称。401、413、415、422、429、503、507 都验证明确提示和 POST 仅一次。

另启动隔离的 localhost 模拟后端和 Vite，实际 POST multipart 验证新路径、重复 `images`、首图顺序和 Node 端私有测试 Key 注入。它使用假 Key 与临时端口，不读取或转发真实后端任务；没有修改 Vite 代理配置，现有 `/api` 前缀规则已覆盖新路径及原始请求体。

浏览器使用真实 Chrome/WebGL，所有 API 都由 Playwright 本地模拟，不转发 POST。多图用例覆盖参考图增删调序、390/1440 布局、模式切换、精确字段、新提交只触发一次多图请求、保留写实场景、分支相机对应、刷新 GET-only、真实阶段/输入张数、422/429、能力撤销。既有鼠标、键盘、触控模拟、Range 续传和已缓存实景用例保留。

本次启动本机网页服务后，唯一用于真实后端连通性检查的请求是 **GET `/api/health`，返回 HTTP 404**，未能读取能力；这不能证明服务支持或不支持多图。没有联网 POST、没有重新生成或收费调用、没有启动或修改远程后端，也没有改动/输出 `.env.local`。真实多图重建质量、当前后端 multipart 接受情况与 DA3 结果尚待人工联调，不能把模拟测试当成已生成实景。

最终验证结果：

| 命令 | 实际结果 |
| --- | --- |
| `npm.cmd test` | 36 项全部通过，含本地模拟代理集成 |
| `npm.cmd run test:browser` | 最终整轮 35 项通过、无跳过，约 2.2 分钟；包含 10 项新增多图用例和缓存的原画/写实 SPZ 实景 |
| `npm.cmd run build` | 通过；保留 Spark 查看器约 3.18 MB（gzip 1.07 MB）的既有大包提示 |
| `git diff --check` | 通过 |

已检查 1440 与 390 像素宽的浏览器截图及横向溢出。截图使用模拟能力和微型测试图片，仅验证布局、参考图标记与控件，不是新生成结果；副本保存在 `.local-test-assets/multiview-2026-12-14-1440.png` 和 `multiview-2026-12-14-390.png`。

## 修改文件

| 文件 | 本次用途 |
| --- | --- |
| `src/multiview.js`（新增） | 读取并校验服务能力、张数、总字节、文件 MIME |
| `src/view-upload.js`（新增） | 有序文件草稿、缩略图、参考图调序/删除、URL 释放 |
| `src/main.js` | 原画多图独立流程、提交快照、模式切换、任务与 metadata 配对 |
| `src/api.js`、`src/http.js` | 仅 images 的新请求、对应错误提示、POST 不重试 |
| `src/jobs.js` | 兼容旧 ID 保存，增加按 ID 配对的模式详情 |
| `src/generation-mode.js`、`index.html`、`src/style.css` | 新名称、模式/上传控件及窄屏布局 |
| `tests/multiview.test.js`、`tests/proxy.test.js`（新增） | 新协议、限制、持久化、错误与代理集成 |
| `tests/browser/multiview.spec.js`（新增） | 10 项多图浏览器用例 |
| `tests/recovery.test.js`、`tests/browser/lookback.spec.js` | 兼容真实 storage 多键行为，验证新名称与旧值 |
| `README.md`、`API.md`、`docs/LOOKBACK_EXPERIMENT.md`、本文件 | 操作、协议和本次验收边界 |

先前未提交的诊断脚本、恢复/查看器测试和 2026-12-12 性能数据保留，没有提交、push 或发布。

## 需要用户手动验收

1. 由后端维护者启动服务，确认现有私有入口可达且健康响应包含多图能力；前端刷新后应启用选项。
2. 用户明确决定发起新任务后，选择同场景有重叠内容的 2–8 张独立视角（以实际健康限制为准），检查首图顺序、真实内容/尺寸校验及只创建一个原画多图任务。
3. 查看 DA3 生成质量与真实 metadata.input_views、相机、资产大小/校验和；刷新验证 GET-only 恢复。真实重建结果不保证侧后方完整。
4. 如需验证实体触屏和其他显卡，请另行手动测试；本次只有 Chrome 触控模拟和本机缓存实景渲染。

Windows 启动：

```powershell
Set-Location E:\Image-Processing-Frontend
npm.cmd run dev
```

验证命令：

```powershell
npm.cmd test
npm.cmd run test:browser
npm.cmd run build
```
