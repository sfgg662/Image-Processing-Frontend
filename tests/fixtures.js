import { gzipSync } from 'node:zlib';

// Tiny, explicit SPZ v2 fixture. This creates test data, never transforms a user's scene.
export function makeSceneFixture() {
  const count = 120;
  const bytes = Buffer.alloc(16 + count * 19);
  bytes.writeUInt32LE(0x5053474e, 0);
  bytes.writeUInt32LE(2, 4);
  bytes.writeUInt32LE(count, 8);
  bytes[13] = 12;
  for (let i = 0; i < count; i += 1) {
    const p = [(i % 12 - 5.5) * 0.12, (Math.floor(i / 12) - 4.5) * 0.12, -2 - (i % 5) * 0.1];
    for (let axis = 0; axis < 3; axis += 1) bytes.writeIntLE(Math.round(p[axis] * 4096), 16 + i * 9 + axis * 3, 3);
    bytes[16 + count * 9 + i] = 240;
    bytes.fill(128, 16 + count * 10 + i * 3, 16 + count * 10 + i * 3 + 3);
    bytes.fill(115, 16 + count * 13 + i * 3, 16 + count * 13 + i * 3 + 3);
    bytes.fill(128, 16 + count * 16 + i * 3, 16 + count * 16 + i * 3 + 3);
  }
  return gzipSync(bytes);
}

export function metadataFixture(position = [0, 0, 0]) {
  return {
    camera: {
      generation_input_c2w_exported: [[1, 0, 0, position[0]], [0, 1, 0, position[1]], [0, 0, 1, position[2]], [0, 0, 0, 1]],
      generation_input_intrinsics_pixels: [[563.2, 0, 352], [0, 563.2, 240], [0, 0, 1]],
      normalization_scale: 99,
    },
    parameters: { resolution: [24, 480, 704] },
    preprocessing: { output_size: [704, 480] },
  };
}
