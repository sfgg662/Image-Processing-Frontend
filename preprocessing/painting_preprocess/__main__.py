"""Offline preview. Write one set of references to a new directory."""
import argparse
import asyncio
from pathlib import Path

from .pipeline import MAX_INPUT_BYTES, prepare_references
from .super_resolution import SuperResolutionError


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, help="JPEG or PNG painting")
    parser.add_argument("output", type=Path, help="New directory for the reference files")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--weights", type=Path, help="Official RealESRGAN_x2plus.pth")
    mode.add_argument("--no-sr", action="store_true", help="Skip x2 even for small images")
    args = parser.parse_args()
    if args.output.exists():
        parser.error("Choose a new output directory to avoid overwriting existing files")
    try:
        with args.input.open("rb") as stream:
            data = stream.read(MAX_INPUT_BYTES + 1)
        task = prepare_references(data, weights=args.weights, enable_sr=not args.no_sr)
        files, _ = asyncio.run(asyncio.wait_for(task, timeout=180))
        args.output.mkdir(parents=True)
        for name, content in files.items():
            (args.output / name).write_bytes(content)
    except asyncio.TimeoutError:
        parser.error("Reference generation exceeded 180 seconds")
    except (OSError, ValueError, SuperResolutionError) as error:
        parser.error(str(error))
    print(files["metadata.json"].decode("utf-8"))


if __name__ == "__main__":
    main()
