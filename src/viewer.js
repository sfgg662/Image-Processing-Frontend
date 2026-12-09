import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { SparkRenderer, SplatMesh } from '@sparkjsdev/spark';
import { createInitialView, sampleSubject, applyProjection, lateralAmplitude, applyLateralPose } from './viewer-camera.js';

export function initViewer(container, { onStateChange = () => {} } = {}) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#e8ebe5');
  const camera = new THREE.PerspectiveCamera();
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  const canvas = renderer.domElement;
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', '三维场景，点击或按 Tab 聚焦后可使用 WASD 和 Q/E 移动');
  canvas.setAttribute('aria-describedby', 'viewer-label');
  container.appendChild(canvas);
  const spark = new SparkRenderer({ renderer });
  scene.add(spark);
  let controls = null;
  let current = null;
  let initial = null;
  let loadVersion = 0;
  let disposed = false;
  let demo = null;
  let lastTime = null;
  const keys = new Set();
  const pointers = new Set();
  const listeners = new AbortController();
  const movementKeys = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE']);
  const direction = new THREE.Vector3();
  const translation = new THREE.Vector3();
  const emitState = () => onStateChange({ ready: Boolean(current), playing: Boolean(demo), warning: initial?.warning || '' });
  const clearKeys = () => keys.clear();

  function stopDemo() {
    if (!demo) return;
    demo = null;
    emitState();
  }
  function manualInput(event) {
    pointers.add(event.pointerId);
    stopDemo();
    if (current) canvas.focus({ preventScroll: true });
  }
  // Capture before OrbitControls sees the gesture, so the same gesture takes over the camera.
  canvas.addEventListener('pointerdown', manualInput, { capture: true, signal: listeners.signal });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    canvas.addEventListener(type, (event) => pointers.delete(event.pointerId), { signal: listeners.signal });
  }
  canvas.addEventListener('wheel', stopDemo, { capture: true, passive: true, signal: listeners.signal });
  canvas.addEventListener('contextmenu', (event) => event.preventDefault(), { signal: listeners.signal });
  canvas.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.altKey || event.metaKey || event.isComposing) { clearKeys(); return; }
    if (event.target !== canvas || document.activeElement !== canvas || !current || !movementKeys.has(event.code)) return;
    event.preventDefault();
    stopDemo();
    keys.add(event.code);
  }, { signal: listeners.signal });
  canvas.addEventListener('keyup', (event) => keys.delete(event.code), { signal: listeners.signal });
  canvas.addEventListener('blur', clearKeys, { signal: listeners.signal });
  window.addEventListener('blur', () => { clearKeys(); stopDemo(); }, { signal: listeners.signal });
  document.addEventListener('visibilitychange', () => { if (document.hidden) { clearKeys(); stopDemo(); } }, { signal: listeners.signal });

  function releasePointers() {
    for (const id of pointers) if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    pointers.clear();
  }

  function makeControls() {
    controls?.dispose();
    releasePointers();
    controls = new OrbitControls(camera, canvas);
    controls.enableDamping = false;
    controls.screenSpacePanning = true;
    controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
    controls.minDistance = initial.near * 10;
    controls.maxDistance = initial.far * 0.8;
    controls.target.copy(initial.target);
    controls.addEventListener('start', stopDemo);
    controls.update();
  }

  function resize() {
    const { clientWidth: width, clientHeight: height } = container;
    if (!width || !height || disposed) return;
    renderer.setSize(width, height);
    applyProjection(camera, initial?.intrinsics, width, height);
    if (demo) demo.amplitude = lateralAmplitude(camera, initial.depth);
  }
  const observer = new ResizeObserver(resize);
  observer.observe(container);

  function resetCamera() {
    stopDemo();
    clearKeys();
    if (!initial) return;
    camera.position.copy(initial.position);
    camera.quaternion.copy(initial.quaternion);
    camera.up.copy(initial.up);
    camera.near = initial.near;
    camera.far = initial.far;
    makeControls();
    // The constructor updates the camera; restore the exact backend pose afterwards.
    camera.position.copy(initial.position);
    camera.quaternion.copy(initial.quaternion);
    resize();
    camera.updateMatrixWorld(true);
  }

  function startDemo() {
    if (!current || !initial || disposed) return false;
    resetCamera();
    demo = { start: performance.now(), amplitude: lateralAmplitude(camera, initial.depth) };
    emitState();
    return true;
  }

  renderer.setAnimationLoop((time) => {
    const delta = lastTime === null ? 0 : Math.min((time - lastTime) / 1000, 0.05);
    lastTime = time;
    if (demo) {
      applyLateralPose(camera, controls.target, initial, demo.amplitude, (time - demo.start) / 1000);
    } else if (current && controls) {
      if (keys.size && document.activeElement === canvas) {
        direction.set(Number(keys.has('KeyD')) - Number(keys.has('KeyA')),
          Number(keys.has('KeyE')) - Number(keys.has('KeyQ')),
          Number(keys.has('KeyS')) - Number(keys.has('KeyW'))).normalize();
        translation.copy(direction).applyQuaternion(camera.quaternion).multiplyScalar(initial.speed * delta);
        camera.position.add(translation);
        controls.target.add(translation);
      }
      controls.update();
    }
    renderer.render(scene, camera);
  });

  function disposeScene() {
    loadVersion += 1;
    stopDemo();
    clearKeys();
    controls?.dispose();
    releasePointers();
    controls = null;
    if (document.activeElement === canvas) canvas.blur();
    if (current) { scene.remove(current); current.dispose(); current = null; }
    initial = null;
    emitState();
  }

  async function loadScene(file, metadata = null, metadataWarning = '') {
    if (disposed) return false;
    disposeScene();
    const version = loadVersion;
    let splat;
    try {
      const bytes = await file.arrayBuffer();
      if (version !== loadVersion || disposed) return false;
      splat = new SplatMesh({ fileBytes: bytes, fileName: 'scene.spz' });
      await splat.initialized;
      if (version !== loadVersion || disposed) { splat.dispose(); return false; }
      initial = createInitialView(metadata, sampleSubject(splat.packedSplats ?? splat.extSplats));
      if (metadataWarning) initial.warning = [metadataWarning, initial.warning].filter(Boolean).join('；');
      current = splat;
      scene.add(splat);
      resetCamera();
      emitState();
      return true;
    } catch (error) {
      splat?.dispose();
      if (version !== loadVersion || disposed) return false;
      if (current === splat) scene.remove(splat);
      current = null;
      initial = null;
      controls?.dispose();
      controls = null;
      emitState();
      throw error;
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    disposeScene();
    observer.disconnect();
    listeners.abort();
    renderer.setAnimationLoop(null);
    spark.dispose();
    renderer.dispose();
    canvas.remove();
  }

  // Read-only snapshots allow tests without exposing globals in the application.
  const getViewState = () => ({
    ready: Boolean(current), playing: Boolean(demo), warning: initial?.warning || '',
    position: camera.position.toArray(), quaternion: camera.quaternion.toArray(),
    target: controls?.target.toArray() ?? null, projection: camera.projectionMatrix.toArray(),
    initialPosition: initial?.position.toArray(), speed: initial?.speed,
    amplitude: demo?.amplitude, depth: initial?.depth,
  });
  resize();
  return { loadScene, disposeScene, dispose, resetCamera, resizeViewer: resize, startDemo, stopDemo, getViewState };
}
