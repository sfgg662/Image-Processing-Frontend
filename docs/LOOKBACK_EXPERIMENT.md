# 大视角重建（实验）与只读联调验收

2026-12-14 名称更新：界面统一显示“大视角重建（实验）”，协议仍为 `lookback`。以下保留 2026-12-12 的实测数据，不代表新增多图接口已联网验收。

日期：2026-12-12。读取后端 [FRONTEND_CODEX_PROMPT.md](https://github.com/jsw24000/image_processing_final_project/blob/main/docs/FRONTEND_CODEX_PROMPT.md) 的最新内容，文件 SHA 为 `a83563419d57b627cedd7d6f50cf464c6e1fa669`。原查询恢复、下载续传与 Spark 性能改进保留；早先的对照结果见 [原验收记录](FRONTEND_RECOVERY_AND_PERFORMANCE.md)。本记录只列本次实测。

## 实现与操作

- 生成按钮前增加简洁的“生成视角”选择，默认普通。仅 `health.model=lyra2_dmd` 时显示大视角重建（实验），FlashWorld、未知/不可读健康状态时隐藏。
- 明确选择大视角重建（实验）后，新提交的两条分支都增加且只增加 `trajectory=lookback`。点击时固定选择，处理中锁定控件；普通模式省略轨迹。API 层拒绝任意轨迹及额外生成参数。
- 实验提交前再 GET 确认模型；不支持或无法确认时，在任何预处理、写实化、生成 POST 之前停止。换图、恢复或离开页面会取消旧等待；旧健康响应不会覆盖新检查。
- 恢复任务、刷新、场景切换和“重新下载”沿用 GET 流程，选项不会自动重生成已有结果，也不会自动补交未指定的原画分支。保留单个“重新下载”按钮，没有恢复表单。
- 相机仍与各分支 metadata 一起保存、应用；未变换高斯、未调整模型或后端生成参数、未在浏览器拉伸输入。大视角结果标记为实验，提示可能缺失和拉伸。

服务器固定的 481 帧、前进 0.6 个名义深度/回转 180°、128 个重建视图、GS 下采样 4 仅作为协议记录，前端不传这些参数。后端文档的约 8 分钟是既有生成记录，本次没有重新测量生成耗时。

## 已有任务的真实浏览器测量

只读取写实任务 `3bc41d51b18d430a937be1c347d1a32d`。查询返回 `completed`、未过期；SPZ 29,303,567 bytes，1,843,200 个高斯；metadata 分辨率为 `[481,512,512]`。没有为原画分支提交任务，也没有调用真实写实化、预处理或生成。

使用已安装的 Chrome 158.0.8127.108、WebGL2 / ANGLE D3D11、RTX 4060 Laptop GPU。浏览器窗口 1440×1000、DPR 1，产品实际绘图区域 846×500；加载后运行 8 秒局部左右横移。单独运行诊断，没有与浏览器测试并行占用 GPU。

| 指标 | 联网读取并模拟一次中断后续传 |
| --- | ---: |
| 下载（含中断、重试等待） | 31.34 s |
| SHA256 校验 | 46.70 ms，通过 |
| SPZ 解码（含 worker 初始化） | 487.50 ms |
| GPU 上传 CPU 提交 | 15.20 ms |
| GPU 上传 timer query | 65.54 ms |
| GPU 上传 fence 墙钟 | 117.30 ms |
| 首次准备/排序 | 209.20 ms |
| 排序 worker 往返，120 个样本均值 | 14.94 ms |
| 横移采样 FPS | 165.01 |
| 平均每帧 CPU / GPU | 0.09 / 2.67 ms |
| 源 / 显示高斯 | 1,843,200 / 1,843,200 |
| 常驻 GPU 场景 | 1 |

本任务未达到 200 万高斯的 LOD 阈值，全量显示。排序往返包含 worker 通信，不等于纯排序执行时间。帧率接近本机刷新上限；排序异步进行，其 14.94 ms 不能直接解释为每帧阻塞。FPS 对应这一小画布、本机与当次采样，不代表全屏、其他设备或新生成质量。实景截图可见场景，但仍有缺失和拉伸。

真实 SPZ 流在客户端累计 1,065,472 bytes 后由诊断适配器中断，保留前缀，再请求 `Range: bytes=1065472-`；后端返回 `206` 和 `Content-Range: bytes 1065472-29303566/29303567`。完成后总量及 SHA256 一致，自动重试 1 次、续传 1 次，且没有从头重复累计前缀。全部 5 个 API 请求仅为 GET：health、该写实 job、metadata、初次 SPZ、续传 SPZ。没有原画任务请求，浏览器运行时错误为空。

诊断适配器改为读取 HTML 已加载的入口实例，兼容 Vite 的时间戳 URL，避免再次 import 导致重复模块执行；排序诊断也兼容查询串。本表是在修正后重新测量，断言画布数量为 1，早期重复入口测量没有作为验收数据。此改动只存在于诊断/测试适配器，不向产品注入全局对象。

脱敏原始记录：[performance-lookback-2026-12-12.json](performance-lookback-2026-12-12.json)。完整 JSON 与截图也保存在 Git 忽略的 `.local-test-assets/lookback-single.json` 和 `lookback-single-initial.png`。其中只含同源资产路径、性能与相机，不含私有入口或 Key。

## 测试与边界

- `npm.cmd test`：30 项通过，包含能力门控、普通 multipart 省略轨迹、明确实验选择、非法参数先于 POST 拒绝及既有网络/相机测试。
- `npm.cmd run test:browser`：最终整轮 25 项全部通过（54.7 秒），没有跳过；包括已缓存的原画/写实双分支实景。
- `npm.cmd run build`：通过。Spark 查看器仍有约 3.18 MB（gzip 1.07 MB）的构建体积提示，查看器按需加载；本次没有宣称已消除首次网络加载成本。
- 浏览器使用真实 Chrome/WebGL；新增用例覆盖 Lyra/FlashWorld/未知模型、健康失败、桌面/窄屏布局、普通→大视角实验→普通三次模拟新任务、两分支快照一致、GET-only 恢复、模型切换及换图取消。
- 新提交测试的全部 API 均被 Playwright 路由本地模拟，绝不转发任何 POST。真实联网诊断有 GET 白名单，拒绝其他方法与其他任务。
- 保留鼠标旋转/缩放/右键及 Shift 平移、WASDQE/失焦/快捷键、触控模拟、矩阵与 resize、快速切换、元数据回退、横移清理、生命周期及已缓存双分支实景测试。

未执行：新的真实生成或收费写实化、约 8 分钟生成耗时复测、其他显卡/全屏性能、实体触屏设备测试。私有 `.env.local` 未修改或输出；没有提交、推送或发布。

## 修改文件

| 用途 | 文件 |
| --- | --- |
| 能力发现、参数白名单与分支提交 | `src/api.js`、`src/main.js`、新增 `src/generation-mode.js` |
| 简洁选项及提示 | `index.html`、`src/style.css` |
| 单画布只读性能诊断、兼容 Vite 时间戳 | `scripts/profile-viewer.mjs` |
| 新选项及既有功能回归 | 新增 `tests/generation-mode.test.js`、`tests/browser/lookback.spec.js`，更新 `tests/browser/recovery.spec.js`、`tests/browser/viewer.spec.js` |
| 操作说明、接口扩展与本次实测 | `README.md`、`API.md`、本文件、新增 `docs/performance-lookback-2026-12-12.json` |

## Windows 启动与复查

在原 Vite 窗口按 Ctrl+C 后重新启动：

```powershell
Set-Location E:\Image-Processing-Frontend
npm.cmd run dev
```

只读查看既有写实结果：

```text
http://127.0.0.1:5173/?realistic_job=3bc41d51b18d430a937be1c347d1a32d
```

测试及诊断命令：

```powershell
npm.cmd test
npm.cmd run test:browser
npm.cmd run build
node scripts/profile-viewer.mjs --job 3bc41d51b18d430a937be1c347d1a32d --label lookback-live
node scripts/profile-viewer.mjs --job 3bc41d51b18d430a937be1c347d1a32d --label lookback-single --interrupt true
```
