"""Generate the three ordered references expected by the image edits adapter."""
import asyncio
import json
from io import BytesIO
from pathlib import Path
from time import perf_counter

import cv2
import numpy as np
import pywt
from PIL import Image, ImageOps

from . import super_resolution

MAX_INPUT_BYTES = 10 * 1024 * 1024
MAX_SIDE = 1024
ORDER = ("original", "structure", "edge_fused")
PROMPT = """Convert the first image into one photorealistic natural landscape.
References in order:
1. original painting: semantic content, viewpoint and composition
2. wavelet reconstruction: large-scale brightness and terrain structure
3. white-on-black edge confidence: geometric boundaries only
Preserve mountain silhouettes, river paths, object positions, foreground, middle-ground, \
background, viewpoint and aspect ratio. Replace ink, brushwork and paper texture with natural \
rock, foliage, water and coherent lighting. Interpret blank space contextually as mist, sky or water. \
Additional references are structural guidance only. Do not render edge lines, panels, text or a collage. \
Output a single realistic scene suitable for subsequent 3D reconstruction."""


def _decode(data: bytes) -> tuple[np.ndarray, tuple[int, int]]:
    if len(data) > MAX_INPUT_BYTES:
        raise ValueError("Input exceeds 10 MiB")
    try:
        with Image.open(BytesIO(data)) as source:
            if source.format not in ("JPEG", "PNG") or getattr(source, "n_frames", 1) != 1:
                raise ValueError("Expected a single JPEG or PNG image")
            if min(source.size) < 64 or source.width * source.height > 24_000_000:
                raise ValueError("Expected sides >= 64 px and at most 24 megapixels")
            rgba = ImageOps.exif_transpose(source).convert("RGBA")
            white = Image.new("RGBA", rgba.size, "white")
            white.alpha_composite(rgba)
            rgb = np.asarray(white.convert("RGB"))
    except (OSError, SyntaxError, Image.DecompressionBombError) as exc:
        raise ValueError("Cannot decode input image") from exc

    h, w = rgb.shape[:2]
    if max(h, w) > MAX_SIDE:
        scale = MAX_SIDE / max(h, w)
        size = (max(1, round(w * scale)), max(1, round(h * scale)))
        rgb = cv2.resize(rgb, size, interpolation=cv2.INTER_AREA)
    return rgb, (w, h)


def _structure(rgb: np.ndarray) -> tuple[np.ndarray, int]:
    lab = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB)
    luminance = lab[:, :, 0].astype(np.float32)
    level = min(3, pywt.dwtn_max_level(luminance.shape, "db4"))
    coeffs = pywt.wavedec2(luminance, "db4", level=level, mode="symmetric")
    # Keep D2 and D1 gains when there is not enough space for a D3 band.
    gains = (0.8, 0.5, 0.2)[3 - level:]
    rebuilt = [coeffs[0]]
    for detail, gain in zip(coeffs[1:], gains):
        rebuilt.append(tuple(band * gain for band in detail))
    h, w = luminance.shape
    restored = pywt.waverec2(rebuilt, "db4", mode="symmetric")[:h, :w]
    lab[:, :, 0] = np.clip(np.rint(restored), 0, 255).astype(np.uint8)
    return cv2.cvtColor(lab, cv2.COLOR_LAB2RGB), level


def _edges(rgb: np.ndarray) -> np.ndarray:
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    scale = max(gray.shape) / MAX_SIDE
    fused = np.zeros(gray.shape, np.float32)
    kernel = np.ones((3, 3), np.uint8)
    for sigma, weight, low, high in ((1, .15, 40, 100), (2.5, .35, 25, 60), (5, .5, 12, 30)):
        blurred = cv2.GaussianBlur(gray, (0, 0), max(.5, sigma * scale))
        edge = cv2.Canny(blurred, low, high, L2gradient=True)
        fused += weight * cv2.dilate(edge, kernel)
    return np.rint(fused).astype(np.uint8)


def _png(array: np.ndarray) -> bytes:
    stream = BytesIO()
    Image.fromarray(array).save(stream, format="PNG")
    return stream.getvalue()


def _encode(rgb: np.ndarray) -> tuple[dict[str, bytes], int]:
    structure, level = _structure(rgb)
    return {
        "original.png": _png(rgb),
        "structure.png": _png(structure),
        "edge_fused.png": _png(_edges(rgb)),
        "prompt.txt": PROMPT.encode("utf-8"),
    }, level


async def prepare_references(
    data: bytes, *, weights: Path | None = None, enable_sr: bool = True,
) -> tuple[dict[str, bytes], dict]:
    """Prepare references locally. The caller owns concurrency, timeout and provider I/O."""
    start = perf_counter()
    rgb, size = await asyncio.to_thread(_decode, data)
    apply_sr = enable_sr and max(size) <= super_resolution.MAX_SIDE
    if apply_sr:
        if weights is None:
            raise super_resolution.SuperResolutionError("Provide RealESRGAN_x2plus.pth for small images")
        rgb = await super_resolution.upscale(rgb, Path(weights).expanduser())
    files, level = await asyncio.to_thread(_encode, rgb)
    metadata = {
        "input_size": size,
        "input_bytes": len(data),
        "output_size": (rgb.shape[1], rgb.shape[0]),
        "super_resolution": "RealESRGAN_x2plus" if apply_sr else None,
        "wavelet_level": level,
        "reference_order": list(ORDER),
        "reference_png_bytes": sum(len(files[name + ".png"]) for name in ORDER),
        "processing_seconds": perf_counter() - start,
    }
    files["metadata.json"] = json.dumps(metadata, indent=2).encode("utf-8")
    return files, metadata
