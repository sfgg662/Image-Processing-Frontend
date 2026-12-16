# 共享几何双外观与点击穿越验收

日期：2026-12-16。保留仓库原有未提交修改；没有提交、推送、发布或修改后端、模型和私有环境文件。依赖为 Spark 2.4.0、Three.js 0.180.0、Vite 5.4.21。

## 默认流程与操作

### 1.1 FPS 反馈复查

本地 Chrome 使用缓存的 1,193,280 点资产，在 1507×702、DPR 1、RTX 4060 下各运行 8 秒横移：普通写实约 123.04 FPS / GPU 7.95 ms，双外观写实约 122.53 FPS / GPU 8.01 ms；两者都仅驻留一个场景，LoD 均关闭。该点数低于旧路径 200 万点的 LoD 门槛。未复现用户原浏览器的 1.1 FPS，也未确认其显卡、电源或后台状态；不能宣称已修复。结果见 [原始测量](performance-render-audit-2026-12-16.json)。

混合仅遍历最多 16 个区域；颜色纹理在创建/替换时上传，不逐帧上传。原始 SPZ 写实路径不会安装双外观适配器。性能文字现在可悬浮查看 GPU、CPU/GPU/排序耗时、DPR、LoD、场景及区域数量，便于定位原会话。

新提交的共享流程在查询到写实完成后调用一次 `/api/jobs/{photoJobId}/stylize`。查询中断、页面刷新或切换上传会中止前端后续流程；恢复始终只有 GET，不会补交风格 POST。数据库没有派生任务时不能把写实完成当作风格成功。此次补充等待、提交和失败状态，模拟浏览器验证正确源 ID/painting/gamma、422/429 仅提交一次以及刷新不重复 POST。后端关机，未验证真实新任务的请求日志。

此次通过语法检查、39 项自动测试、4 项双外观浏览器测试和 build（保留既有大 chunk 提示）。

上传原画后，默认只调用一次 realistic、一次 generate（输入写实 PNG）、一次 stylize（原画 painting、gamma）。写实源任务一完成，派生风格任务与写实资产预览下载并行；不再默认独立重建原图。高级独立单图、多图重建及 `trajectory=lookback` 的“大视角重建（实验）”保留。

γ 从认证 GET `/api/style/options` 初始化，默认 .75、step .05。保留滑条，在下一次点击生成时生效；拖动不会提交，也不会改变已完成的场景。上传原画直接作为参考图，已移除单独重选和重新生成古风外观按钮。写实图片返回后立即显示二维预览，无需等待 GS。每个 POST 仅一次，不自动重试；409、422、429、503、507 等错误独立提示。恢复只 GET 保存的源/风格任务，不重新收费或提交。

相同基础 SHA256 下，新 manifest 的核数、大小、写实颜色 SHA 必须一致，复用原基础文件和写实颜色，只下载并更新古风颜色纹理。相机和已有区域保留。首次基础文件已经解码且 SHA 相同、没有 LoD 时，直接为原 SplatMesh 附加外观；否则重新加载时保留当前视角。旧请求取消、异步加载过期时不覆盖新操作。

启用“三维点击穿越”，短点击可见表面创建软边球；移动超过 5 CSS px、长按、双指操作或右键不会创建区域。原鼠标旋转/缩放/平移、键盘与触控行为保留。半径从 manifest 的稳健尺度获取，范围比例 .005–.2，默认 .05，不使用米。最多 16 区域，进入/退出约 250 ms；撤销与清空有效。球壳仅作范围反馈，区域保存在 SplatMesh 局部空间，整体切换清空并提示。当前提供三维半径，不提供可选屏幕像素笔刷。

## 数据与 GPU 路径

同 job 的 allowlisted assets 解析 manifest 文件名，拒绝外部 URL、路径穿越及文件描述覆盖 URL。检查 schema、sh_degree=0、RGBA8/stride=4、decoded base SPZ index、无额外 sRGB、冻结字段六项、颜色表 4*N 长度和文件 SHA256。沿用原二进制 GET/Range/完整大小校验，不使用 JSON/base64 运输 SPZ 或颜色表。

已检查实际安装包 `dist/spark.cjs.js` 的 constructGenerator/fetchSplat/raycast。适配器包装 PackedSplats.fetchSplat 的原始 index，在局部 center 上计算球权重，用二维 RGBA8 纹理按该 index 取两套 RGB。没有假定 objectModifier 自带 index，也没有用常量 SET_RGB 冒充逐核颜色混合。

只有一份基础几何。只改 gsplat.rgba.rgb，忽略表内 A=255，保留基础透明度、位置、尺度和旋转。双外观明确禁用 LoD；普通深度排序仍工作。每次点击只改最多 16 个区域的小型 uniform，不上传整张颜色表、不逐帧 JS 遍历高斯。当前适配器仅接受已验证的 SH0/PackedSplats 路径，未验证共享 LoD 或其他解码器。

## 真实资产与端点核对

用户提供既有 styleJobId `9f30725ada3648248df0ec19819c8a90`，源 `0ecee59f95904e8c89c996464be9abec`，γ=.75。关机前 GET 复用了该任务和资产，没有创建新任务。收到后端关机通知后，使用这些缓存继续离线检查，没有再请求后端。

| 文件 | 实收字节 | GET 下载脚本耗时，含本地写盘 |
| --- | ---: | ---: |
| scene.spz | 19,566,928 | 13.91 s |
| painting.spz（独立端点对照） | 19,243,853 | 13.76 s |
| photo-colors.bin | 4,773,120 | 4.21 s |
| painting-colors.bin | 4,773,120 | 3.34 s |

四个二进制文件大小和 SHA256 都与 manifest 一致。两份 SPZ 都解码为 1,193,280 核。逐点核对全部索引，位置、尺度、旋转、透明度差异数为 0；两张颜色表与各自独立 SPZ 的 RGB 最大差异均为 0。Spark 的 getSplat 会复用返回对象，诊断在下一次读取前复制各属性，避免错误比较。

将原生 scene.spz / painting.spz 和双外观 t=0 / t=1 在相同相机、1000×650 容器、DPR=1 下截图，比较全部 RGB 像素，两组平均和最大通道差均为 0。已查看两组截图；不是以点数相同替代索引核对，也没有拿不同 viewport 的截图作比较。

真实场景成功命中空间点约 `[-4.6352,-2.0896,24.2668]`，半径为 manifest 的 `13.21175`。中心无命中时不创建区域；另选可见表面可创建。验证了 16 区域上限、撤销到 15、清空到 0、再创建 1 区域。旋转约 90°、滚轮缩放、容器宽度改变及通过 CDP 将 DPR 从 1 改到 2 后，保存的局部中心完全不变。原生拾取阈值 .25，使用当前相机/mesh 变换及相机裁剪范围，没有用任意射线距离或包围盒代替命中。

## 笔记本性能

缓存真实资产，Chrome / WebGL2 / ANGLE D3D11，RTX 4060 Laptop GPU。下表为最后一次独立离线诊断；工作线程已由端点核对预热，不是首次安装/冷启动耗时。

| 指标 | 实测 |
| --- | ---: |
| Blob → ArrayBuffer | 17.50 ms |
| 基础 SPZ 解码 | 311.20 ms |
| 基础纹理 GPU 上传 timer | 3.09 ms |
| 基础纹理 CPU 提交 / fence 墙钟 | 13.50 / 24.60 ms |
| 首次准备（含其他纹理/生成/排序） | 178.70 ms |
| 8 秒横移交互采样，1000×650 | 152.47 FPS |
| 平均每帧 CPU / GPU | 0.14 / 6.12 ms |
| 最后一次有效拾取 | 7.00 ms |
| JS 堆快照 | 117,742,513 bytes |
| 基础纹理数据 | 19,103,744 bytes |
| GPU 纹理数 / 常驻 GS 场景 | 9 / 1 |

JS 堆不是所有 CPU 内存或显存峰值；未测 VRAM 峰值。基础纹理上传 timer 不包含独立计时的两张颜色纹理，其成本计入后续准备阶段。DPR=2 时按已有像素预算降到 effective DPR=1.5，实际绘图 1200×975，仍全量原始索引，不偷偷替换点集。

性能对功耗、GPU 时钟和其他负载敏感：早期同画布诊断为约 45 FPS，最后独立采样约 152 FPS；未控制电源/热状态，不能据此声称算法加速倍率或固定帧率保证。保留 [早期快照](performance-shared-initial-2026-12-16.json) 与 [最终原始记录](performance-shared-2026-12-16.json)。最终记录含像素差、16 区域验证、DPR/旋转/缩放/resize 固定性和空运行时错误列表。

完整截图、二进制与报告在 Git 忽略的 `.local-test-assets/dual-real/`。其中 dual-photo/native-photo、dual-painting/native-painting 为受控端点对照，crossing.png 为真实空间区域反馈。

## 自动测试与未验证项

自动测试使用隔离模拟接口，绝不把 POST 发给真实后端。覆盖默认一次 realistic/generate/stylize、原画 File 字段、γ 拖动不提交且生成时使用所选值、GS 完成前显示写实图片、首次切换不跳相机、区域保留、刷新 GET-only、manifest 安全/大小/count、同 SHA 复用，以及既有交互/下载恢复用例。此前单独修改 γ 的界面用例已随按钮移除。此次界面精简后，语法检查、build 与 appearance/lookback 的 12 项浏览器测试通过。

新增 `npm.cmd run check` 检查全部 src/scripts/tests 的 JavaScript 语法。仓库未配置 TypeScript/ESLint；不将该语法检查冒称为完整类型检查。构建仍有 Spark 大包提示。

最终执行结果：

| 检查 | 结果 |
| --- | --- |
| npm.cmd run check | 全部 JavaScript 语法检查通过 |
| npm.cmd test | 39 项全部通过 |
| npm.cmd run build | 通过 |
| npm.cmd run test:browser | 最终整轮 37 项通过，无跳过，约 2.2 分钟 |
| git diff --check | 通过 |

本次没有实际调用新的收费写实化、generate 或 stylize，因此真实新 γ 的 StyleID 生成耗时和质量没有重新测量；真实端点来自用户指定的已完成 .75 任务。实体触屏、其他 GPU、极端视角拾取边缘和显存峰值仍需外机/人工检查。缓存工具不代替实际后端重新上线后的协议联调。

## 文件与复查命令

| 文件 | 改动 |
| --- | --- |
| src/main.js、index.html、src/style.css | 默认共享流程、γ/三维穿越控件、写实图预览、古风标签与阶段 |
| src/api.js、src/http.js、src/jobs.js | options/stylize、错误、appearance 状态/恢复 |
| src/appearance.js（新增） | manifest、同 job 资产校验、二进制与同 SHA 复用 |
| src/appearance-gpu.js（新增）、src/viewer.js | 原始索引双纹理、alpha 保留、拾取/区域动画、相机/几何复用 |
| tests/appearance.test.js、tests/browser/appearance.spec.js（新增） | 协议与真实 WebGL 夹具回归 |
| tests/browser 既有文件 | 旧独立生成测试显式选择高级模式，兼容新只读 options 与古风标签 |
| package.json、scripts/check-syntax.mjs（新增） | JavaScript 语法检查 |
| scripts/fetch-dual-test.mjs、scripts/profile-dual.mjs（新增） | GET-only 资产缓存与离线实景诊断 |
| README.md、API.md、本文件、performance-shared*.json | 操作/协议及实测记录 |

普通前端启动：

```powershell
Set-Location E:\Image-Processing-Frontend
npm.cmd run dev
```

检查：

```powershell
npm.cmd run check
npm.cmd test
npm.cmd run build
npm.cmd run test:browser
```

已有缓存时离线实景诊断（不请求后端，工具拦截全部 API）：

```powershell
npm.cmd run dev -- --port 5175
# 在另一个终端运行
node scripts/profile-dual.mjs
```

仅在后端恢复且需要重新读取既有资产时，手动运行 `node scripts/fetch-dual-test.mjs <已完成styleJobId>`。该工具只 GET，不会创建任务。
