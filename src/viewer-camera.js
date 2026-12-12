import { Matrix4, Quaternion, Vector3, MathUtils } from 'three';

const quantile = (values, fraction) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) * fraction)];
};
const matrixRows = (value, size) => Array.isArray(value) && value.length === size
  && value.every((row) => Array.isArray(row) && row.length === size && row.every(Number.isFinite));
const positive = (value) => Number.isFinite(value) && value > 0;

// Matrix4.set takes rows; fromArray would incorrectly interpret the backend's rows as columns.
export function readCameraMetadata(metadata) {
  const warnings = [];
  const rows = metadata?.camera?.generation_input_c2w_exported;
  let pose = null;
  if (matrixRows(rows, 4)) {
    const matrix = new Matrix4().set(...rows.flat());
    const axes = [0, 1, 2].map((column) => new Vector3().setFromMatrixColumn(matrix, column));
    const rigid = rows[3].every((value, i) => Math.abs(value - (i === 3 ? 1 : 0)) < 1e-5)
      && axes.every((axis) => Math.abs(axis.length() - 1) < 0.02)
      && Math.abs(axes[0].dot(axes[1])) < 0.02 && Math.abs(axes[0].dot(axes[2])) < 0.02
      && Math.abs(axes[1].dot(axes[2])) < 0.02 && Math.abs(matrix.determinant() - 1) < 0.02;
    if (rigid) pose = {
      position: new Vector3().setFromMatrixPosition(matrix),
      quaternion: new Quaternion().setFromRotationMatrix(matrix).normalize(),
    };
  }
  if (!pose) warnings.push('相机位姿缺失或无效，使用主体范围估计视角');

  const k = metadata?.camera?.generation_input_intrinsics_pixels;
  const resolution = metadata?.parameters?.resolution;
  const output = metadata?.preprocessing?.output_size;
  // K belongs to the generated frame; output_size is only a fallback when resolution is absent.
  const size = positive(resolution?.[2]) && positive(resolution?.[1])
    ? [resolution[2], resolution[1]] : output;
  let intrinsics = null;
  if (matrixRows(k, 3) && positive(k[0][0]) && positive(k[1][1])
    && Math.abs(k[1][0]) < 1e-8 && Math.abs(k[2][0]) < 1e-8 && Math.abs(k[2][1]) < 1e-8
    && Math.abs(k[2][2] - 1) < 1e-8 && positive(size?.[0]) && positive(size?.[1])) {
    intrinsics = { fx: k[0][0], fy: k[1][1], skew: k[0][1], cx: k[0][2], cy: k[1][2], width: size[0], height: size[1] };
  }
  if (!intrinsics) warnings.push('相机内参缺失或无效，使用估计视野');
  return { pose, intrinsics, warning: warnings.join('；') };
}

// Bounded, one-time sampling of unmodified Gaussian centers. Never walk the full cloud per frame.
export function sampleSubject(source, limit = 8192) {
  const count = source?.numSplats ?? 0;
  const points = [];
  if (typeof source?.getSplat !== 'function') return points;
  const samples = Math.min(count, limit);
  for (let i = 0; i < samples; i += 1) {
    const { center, opacity } = source.getSplat(Math.floor((i + 0.5) * count / samples));
    if (opacity >= 0.1 && [center.x, center.y, center.z].every(Number.isFinite)) points.push(center.clone());
  }
  return points;
}

export function estimateSubject(points) {
  if (!points.length) return { center: new Vector3(), scale: 1, points: [] };
  const center = new Vector3(...['x', 'y', 'z'].map((axis) => quantile(points.map((p) => p[axis]), 0.5)));
  const radii = points.map((p) => p.distanceTo(center));
  const radius = Math.max(quantile(radii, 0.9), 1e-4);
  const retained = points.filter((_, i) => radii[i] <= radius * 2);
  return { center, scale: radius * 2, points: retained };
}

export function createInitialView(metadata, points) {
  const { pose, intrinsics, warning } = readCameraMetadata(metadata);
  const subject = estimateSubject(points);
  const quaternion = pose?.quaternion ?? new Quaternion();
  const position = pose?.position.clone() ?? subject.center.clone().add(new Vector3(0, 0, subject.scale * 1.5));
  const forward = new Vector3(0, 0, -1).applyQuaternion(quaternion);
  const depths = subject.points.map((p) => p.clone().sub(position).dot(forward)).filter((d) => d > subject.scale * 1e-4);
  const depth = depths.length ? quantile(depths, 0.5) : subject.scale;
  // Preserve the exported reference camera, including roll. Lyra's compatibility field is its
  // first reconstruction reference, not necessarily the DMD conditioning camera.
  const target = position.clone().addScaledVector(forward, depth);
  return {
    position, quaternion, target, intrinsics, warning, depth,
    up: new Vector3(0, 1, 0).applyQuaternion(quaternion),
    scale: subject.scale, speed: subject.scale * 0.35,
    near: Math.max(Math.min(depth, subject.scale) * 1e-4, 1e-6),
    far: Math.max(depth * 10, position.distanceTo(subject.center) + subject.scale * 10, 10),
  };
}

// Expand the virtual sensor to contain the source image on resize, preserving pixels' aspect.
export function applyProjection(camera, intrinsics, width, height) {
  camera.aspect = width / height;
  if (!intrinsics) {
    camera.fov = 50;
    camera.updateProjectionMatrix();
    return;
  }
  const k = intrinsics;
  const fit = Math.min(width / k.width, height / k.height);
  const sensorWidth = width / fit;
  const sensorHeight = height / fit;
  const cx = k.cx + (sensorWidth - k.width) / 2;
  const cy = k.cy + (sensorHeight - k.height) / 2;
  const n = camera.near;
  const f = camera.far;
  camera.fov = MathUtils.radToDeg(2 * Math.atan(sensorHeight / (2 * k.fy)));
  camera.projectionMatrix.set(
    2 * k.fx / sensorWidth, -2 * k.skew / sensorWidth, 1 - 2 * cx / sensorWidth, 0,
    0, 2 * k.fy / sensorHeight, 2 * cy / sensorHeight - 1, 0,
    0, 0, -(f + n) / (f - n), -2 * f * n / (f - n),
    0, 0, -1, 0,
  );
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
}

export function lateralAmplitude(camera, depth) {
  return (2 * depth / camera.projectionMatrix.elements[0]) * 0.025;
}

export function applyLateralPose(camera, target, initial, amplitude, seconds) {
  const right = new Vector3(1, 0, 0).applyQuaternion(initial.quaternion);
  const offset = amplitude * Math.sin(seconds * Math.PI * 2 / 6);
  camera.position.copy(initial.position).addScaledVector(right, offset);
  target.copy(initial.target).addScaledVector(right, offset);
  camera.quaternion.copy(initial.quaternion);
}
