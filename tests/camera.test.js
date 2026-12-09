import test from 'node:test';
import assert from 'node:assert/strict';
import { Matrix4, PerspectiveCamera, Quaternion, Vector3, Euler } from 'three';
import { readCameraMetadata, sampleSubject, estimateSubject, createInitialView, applyProjection, lateralAmplitude, applyLateralPose } from '../src/viewer-camera.js';
import { metadataFixture } from './fixtures.js';

const near = (a, b, epsilon = 1e-9) => assert.ok(Math.abs(a - b) < epsilon, `${a} != ${b}`);
const nearVector = (a, b) => near(a.distanceTo(b), 0);

test('row-major non-identity C2W preserves translation, all rotation axes and ignores normalization_scale', () => {
  const m = metadataFixture();
  const q = new Quaternion().setFromEuler(new Euler(0.25, 0.7, -0.35));
  const matrix = new Matrix4().compose(new Vector3(3, -4, 7), q, new Vector3(1, 1, 1));
  m.camera.generation_input_c2w_exported = Array.from({ length: 4 }, (_, row) => Array.from({ length: 4 }, (_, col) => matrix.elements[col * 4 + row]));
  const parsed = readCameraMetadata(m);
  nearVector(parsed.pose.position, new Vector3(3, -4, 7));
  near(Math.abs(parsed.pose.quaternion.dot(q)), 1);
  const view = createInitialView(m, [new Vector3(100, 0, -10)]);
  nearVector(view.target.clone().sub(view.position).normalize(), new Vector3(0, 0, -1).applyQuaternion(q));
});

test('intrinsics project image pixels correctly, including principal point, unequal focal lengths and skew', () => {
  const m = metadataFixture();
  m.camera.generation_input_intrinsics_pixels = [[600, 13, 310], [0, 550, 220], [0, 0, 1]];
  const k = readCameraMetadata(m).intrinsics;
  const camera = new PerspectiveCamera();
  for (const [w, h] of [[704, 480], [1408, 480], [390, 800]]) {
    applyProjection(camera, k, w, h);
    const p = new Vector3(0.2, 0.15, -2).applyMatrix4(camera.projectionMatrix);
    const scale = Math.min(w / 704, h / 480);
    near((p.x + 1) * w / 2, (600 * 0.1 - 13 * 0.075 + 310) * scale + (w - 704 * scale) / 2);
    near((1 - p.y) * h / 2, (220 - 550 * 0.075) * scale + (h - 480 * scale) / 2);
    const identity = camera.projectionMatrix.clone().multiply(camera.projectionMatrixInverse);
    identity.elements.forEach((v, i) => near(v, i % 5 === 0 ? 1 : 0));
  }
});

test('resolution takes precedence; preprocessing output size provides fallback; malformed camera safely falls back', () => {
  const m = metadataFixture();
  m.preprocessing.output_size = [100, 200];
  assert.equal(readCameraMetadata(m).intrinsics.width, 704);
  delete m.parameters;
  assert.equal(readCameraMetadata(m).intrinsics.width, 100);
  m.camera.generation_input_c2w_exported[0][0] = 5;
  assert.equal(readCameraMetadata(m).pose, null);
  assert.ok(createInitialView(null, []).warning);
  assert.ok(createInitialView({}, []).position.toArray().every(Number.isFinite));
});

test('sampling is bounded and ignores low opacity; robust subject rejects extreme outliers', () => {
  let reads = 0;
  const points = sampleSubject({ numSplats: 5000000, getSplat(i) {
    reads += 1;
    return { center: new Vector3(i % 20, i % 7, -3), opacity: i % 3 ? 1 : 0.01 };
  } });
  assert.equal(reads, 8192);
  assert.ok(points.length > 0 && points.length < reads);
  const ordinary = Array.from({ length: 1000 }, (_, i) => new Vector3((i % 10) / 10, (i % 13) / 13, -2));
  const subject = estimateSubject([...ordinary, new Vector3(1e9, -1e10, 1e11)]);
  assert.ok(subject.scale < 3);
  assert.equal(subject.points.length, ordinary.length);
});

test('lateral demo translates camera and target equally on local X; keeps orientation and 2.5% relative rule', () => {
  const initial = createInitialView(metadataFixture([3, 4, 5]), [new Vector3(3, 4, -1)]);
  initial.quaternion.setFromEuler(new Euler(0.2, 0.8, -0.3));
  const camera = new PerspectiveCamera();
  applyProjection(camera, initial.intrinsics, 704, 480);
  const amplitude = lateralAmplitude(camera, initial.depth);
  near(amplitude / (2 * initial.depth / camera.projectionMatrix.elements[0]), 0.025);
  const target = new Vector3();
  for (const seconds of [0, 1.5, 3, 4.5, 6]) {
    applyLateralPose(camera, target, initial, amplitude, seconds);
    const offset = camera.position.clone().sub(initial.position);
    nearVector(offset, target.clone().sub(initial.target));
    nearVector(offset.clone().cross(new Vector3(1, 0, 0).applyQuaternion(initial.quaternion)), new Vector3());
    near(Math.abs(camera.quaternion.dot(initial.quaternion)), 1);
    near(camera.position.distanceTo(target), initial.position.distanceTo(initial.target));
  }
});
