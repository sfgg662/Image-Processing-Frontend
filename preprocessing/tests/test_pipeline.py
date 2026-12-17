"""Offline tests. No weights, GPU, credentials or provider required."""
import asyncio
import json
import tempfile
import unittest
from io import BytesIO
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch

import numpy as np
from PIL import Image

from painting_preprocess import super_resolution
from painting_preprocess.pipeline import prepare_references


def painting(width=129, height=65, *, rotate=False, fmt="PNG"):
    image = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    image.putpixel((0, 0), (20, 70, 180, 255))
    exif = Image.Exif()
    if rotate:
        exif[274] = 6
    output = BytesIO()
    image.save(output, fmt, exif=exif)
    return output.getvalue()


class ReferenceTests(unittest.TestCase):
    def test_all_references_come_from_x2_after_orientation_and_alpha(self):
        data = painting(512, 65, rotate=True)
        enhanced = np.zeros((1024, 130, 3), dtype=np.uint8)
        enhanced[30:70, 40:90] = (60, 160, 200)
        weights = Path("sample.pth")
        with patch.object(super_resolution, "upscale", return_value=enhanced) as run:
            files, meta = asyncio.run(prepare_references(data, weights=weights))
        run.assert_awaited_once()
        rgb, checkpoint = run.await_args.args
        self.assertEqual(checkpoint, weights)
        self.assertEqual(rgb.shape, (512, 65, 3))
        self.assertEqual(tuple(rgb[0, -1]), (20, 70, 180))
        self.assertEqual(tuple(rgb[-1, -1]), (255, 255, 255))
        self.assertEqual(meta["input_size"], (65, 512))
        self.assertEqual(meta["input_bytes"], len(data))
        self.assertEqual(meta["output_size"], (130, 1024))
        self.assertEqual(meta["super_resolution"], "RealESRGAN_x2plus")
        self.assertEqual(meta["reference_order"], ["original", "structure", "edge_fused"])
        self.assertEqual(json.loads(files["metadata.json"])["output_size"], [130, 1024])
        self.assertIn(b"photorealistic", files["prompt.txt"])
        stream = BytesIO()
        Image.fromarray(enhanced).save(stream, "PNG")
        expected, _ = asyncio.run(prepare_references(stream.getvalue()))
        for name in meta["reference_order"]:
            self.assertEqual(files[name + ".png"], expected[name + ".png"])

    def test_bypass_and_downscale_without_checkpoint(self):
        for width, height, enabled, expected in (
            (129, 65, False, (129, 65)),
            (513, 127, True, (513, 127)),
            (128, 1024, True, (128, 1024)),
            (1133, 893, True, (1024, 807)),
        ):
            with self.subTest(width=width, height=height):
                data = painting(width, height)
                files, meta = asyncio.run(prepare_references(data, enable_sr=enabled))
                self.assertIsNone(meta["super_resolution"])
                self.assertEqual(meta["output_size"], expected)
                for name in meta["reference_order"]:
                    with Image.open(BytesIO(files[name + ".png"])) as image:
                        self.assertEqual(image.size, expected)
                        self.assertEqual(image.mode, "L" if name == "edge_fused" else "RGB")

    def test_invalid_inputs_stop_before_inference(self):
        with patch.object(super_resolution, "upscale") as run:
            for data in (b"invalid", painting(63, 65), painting(fmt="GIF")):
                with self.assertRaises(ValueError):
                    asyncio.run(prepare_references(data))
            run.assert_not_called()

    def test_missing_or_invalid_weights_do_not_fall_back(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "weights.pth"
            for weights in (None, path):
                with self.assertRaises(super_resolution.SuperResolutionError):
                    asyncio.run(prepare_references(painting(), weights=weights))
            path.write_bytes(b"wrong checkpoint")
            with self.assertRaisesRegex(super_resolution.SuperResolutionError, "SHA-256"):
                asyncio.run(prepare_references(painting(), weights=path))

    def test_reject_truncated_child_output(self):
        child = Mock(returncode=0, communicate=AsyncMock(return_value=(b"short", None)))
        with patch("asyncio.create_subprocess_exec", return_value=child):
            with self.assertRaisesRegex(super_resolution.SuperResolutionError, "invalid"):
                asyncio.run(prepare_references(painting(), weights=Path(__file__)))

    def test_cancellation_reaps_cpu_child(self):
        async def scenario():
            entered, killed = asyncio.Event(), asyncio.Event()

            async def transfer(_):
                entered.set()
                await killed.wait()
                return b"", None

            child = Mock(returncode=None, communicate=transfer, wait=AsyncMock(),
                         kill=Mock(side_effect=killed.set))
            with patch("asyncio.create_subprocess_exec", return_value=child) as spawn:
                task = asyncio.create_task(prepare_references(painting(), weights=Path(__file__)))
                await asyncio.wait_for(entered.wait(), timeout=5)
                task.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await task
                child.kill.assert_called_once()
                child.wait.assert_awaited_once()
                self.assertEqual(spawn.await_args.kwargs["env"]["CUDA_VISIBLE_DEVICES"], "")

        asyncio.run(scenario())
