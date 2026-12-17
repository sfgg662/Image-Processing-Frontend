# 山水画写实化参考图预处理

这个目录可以单独复制或安装到后端。它为 `POST /api/realistic` 准备三张参考图和提示词，
全程在本地处理，不调用生图服务。前端仍然上传原画。合并这个目录后，线上服务还需要
按下方示例接入。原画和写实图经过 `/api/preprocess` 时继续原样透传。

## 处理流程

校正 EXIF 方向，将透明区域合成到白底，按原画的长边选择处理方式。

| 原画长边 | 处理方式 | 示例 |
|---|---|---|
| ≤ 512 px | RealESRGAN_x2plus 直接放大两倍 | 474×230 → 948×460 |
| 513–1024 px | 保留尺寸 | 800×600 → 800×600 |
| > 1024 px | 用 INTER_AREA 等比缩小到长边 1024 | 1133×893 → 1024×807 |

输入限制为单帧 JPEG 或 PNG，最多 10 MiB、2400 万像素，短边至少 64 像素。
输出的三张 PNG 尺寸相同，按以下顺序使用。

1. `original.png` 是处理后的输入参考图。小图直接使用超分结果。
2. `structure.png` 从第一张图的 Lab 亮度通道提取结构，使用 db4 小波，最多三级，D3、D2、D1 权重分别为 0.8、0.5、0.2。
3. `edge_fused.png` 从第一张图提取多尺度 Canny 边缘，白色表示边缘。

`prompt.txt` 和 `metadata.json` 分别记录提示词和本次处理信息。超分会推测部分纹理，不能保证还原原画细节。

## 本地运行

使用 Python 3.10 或更高版本。在独立虚拟环境中，从前端仓库根目录执行以下命令。

```bash
cd preprocessing
python -m pip install ".[sr]"
python -m unittest discover -s tests -v
```

已有后端环境若已安装 PyTorch、Pillow、NumPy、OpenCV 和 PyWavelets，可执行
`python -m pip install --no-deps .` 并用 `python -m pip check` 检查环境。
只测试大图或关闭超分时，使用 `python -m pip install .` 即可，单元测试也不需要模型。

小图默认需要 [Real-ESRGAN v0.2.1 官方 x2plus 权重](https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.1/RealESRGAN_x2plus.pth)。
将文件放在仓库和前端静态目录之外。运行时离线校验 SHA-256，随后仅在独立 CPU 子进程中加载模型。

```text
49fafd45f8fd7aa8d31ab2a22d14d91b536c34494a5cfe31eb5d89c2fa266abb
```

在 `preprocessing/` 下运行。请把示例路径换成本机路径，输出目录需为新目录。

```bash
python -m painting_preprocess /path/to/painting.png outputs/x2 --weights /path/to/RealESRGAN_x2plus.pth
python -m painting_preprocess /path/to/painting.png outputs/baseline --no-sr
```

命令行的超时上限是 180 秒。单线程 CPU 实测一张 474×230 原画约需 28 秒，耗时因机器而异。
该样例三张 PNG 的 SHA-256 均与同环境下的后端实现一致。未调用付费供应商，未验证最终 3D 画质。

## 后端接入

在后端安装本目录后，在 `backend/services/image_translation/service.py` 的
`ImageTranslationService._translate` 中，将原先的
`files, metadata = await asyncio.to_thread(prepare_references, data)` 替换为以下代码。

```python
from painting_preprocess.pipeline import prepare_references as prepare_painting
from painting_preprocess.super_resolution import SuperResolutionError

try:
    files, metadata = await prepare_painting(
        data, weights=self.settings.data_root / "models" / "RealESRGAN_x2plus.pth",
    )
except SuperResolutionError as exc:
    raise ImageServiceError(503, "Image super-resolution is unavailable") from exc
except ValueError as exc:
    raise ImageServiceError(400, "Invalid painting input") from exc
```

保留原来的 `await self.provider.generate(files, metadata["reference_order"])` 和返回值校验。
继续复用外层鉴权、并发锁和总超时。调用方取消任务时模块会回收超分子进程。
需要超分但权重缺失或无效时，在请求供应商前报错。需要回退时显式传入 `enable_sr=False`。
不要在前端加载权重或配置供应商密钥。

网络结构参考 [BasicSR 的 RRDBNet](https://github.com/XPixelGroup/BasicSR/blob/master/basicsr/archs/rrdbnet_arch.py)。
上游项目见 [BasicSR](https://github.com/XPixelGroup/BasicSR) 和
[Real-ESRGAN](https://github.com/xinntao/Real-ESRGAN)。本目录不包含模型权重。
