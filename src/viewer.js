import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { SparkRenderer, SplatMesh } from '@sparkjsdev/spark';
import { createInitialView, sampleSubject, applyProjection, lateralAmplitude, applyLateralPose } from './viewer-camera.js';
import { createRenderProfiler, defaultRenderPolicy, renderPixelRatio } from './viewer-performance.js';
import { wait } from './http.js';
import { installAppearance } from './appearance-gpu.js';

export function initViewer(container, { onStateChange = () => {}, onPerformance = () => {}, renderOptions = {}, diagnostics = false } = {}) {
  const policy = { ...defaultRenderPolicy, ...renderOptions };
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#e8ebe5');
  const camera = new THREE.PerspectiveCamera();
  const renderer = new THREE.WebGLRenderer({ antialias: policy.antialias });
  const profile = createRenderProfiler(renderer);
  const canvas = renderer.domElement;
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', '三维场景，点击或按 Tab 聚焦后可使用 WASD 和 Q/E 移动');
  canvas.setAttribute('aria-describedby', 'viewer-label');
  container.appendChild(canvas);
  let spark = null;
  let controls = null;
  let current = null;
  let initial = null;
  let loadVersion = 0;
  let disposed = false;
  let demo = null;
  let lastTime = null;
  let phase = 'empty';
  let loadController = null;
  let lastPerformance = 0;
  let sourceSplats = 0;
  let lodEnabled = false;
  const listeners = new AbortController();
  let appearance = null, appearanceData = null, crossing = false, radius = 1, press = null;
  let lastPickMs = null;
  let loadedFile = null;
  const brush = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), new THREE.MeshBasicMaterial({ color: 0x83aa96, wireframe: true, transparent: true, opacity: .3, depthWrite: false }));
  brush.visible = false; scene.add(brush);
  canvas.addEventListener('pointerdown', (e) => { if (press) press = null; else if(e.button===0 && e.isPrimary) press={x:e.clientX,y:e.clientY,time:performance.now(),id:e.pointerId}; }, {signal:listeners.signal});
  canvas.addEventListener('pointermove',e=>{if(press && Math.hypot(e.clientX-press.x,e.clientY-press.y)>=5) press.moved=true;},{signal:listeners.signal});
  canvas.addEventListener('pointercancel',()=>{press=null;},{signal:listeners.signal});
  canvas.addEventListener('pointerup', (e) => {
    const p=press; press=null;
    if(!crossing || !appearance || !p || p.moved || p.id!==e.pointerId || performance.now()-p.time>450 || Math.hypot(e.clientX-p.x,e.clientY-p.y)>=5) return;
    const box=canvas.getBoundingClientRect();
    const ray=new THREE.Raycaster(); ray.setFromCamera(new THREE.Vector2((e.clientX-box.left)/box.width*2-1,1-(e.clientY-box.top)/box.height*2),camera);
    ray.near=camera.near; ray.far=camera.far;
    current.updateMatrixWorld(true);
    const pickStart=performance.now(); const hit=ray.intersectObject(current,false)[0]; lastPickMs=performance.now()-pickStart;
    if(!hit) return;
    const local=current.worldToLocal(hit.point.clone());
    if(appearance.add(local,radius)) { brush.position.copy(hit.point); brush.scale.setScalar(radius*current.getWorldScale(new THREE.Vector3()).x); brush.visible=true; }
  }, {signal:listeners.signal});
  const keys = new Set();
  const pointers = new Set();
  const movementKeys = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE']);
  const direction = new THREE.Vector3();
  const translation = new THREE.Vector3();
  const emitState = () => onStateChange({ ready: Boolean(current) && phase === 'ready', playing: Boolean(demo), warning: initial?.warning || '', phase });
  const setPhase = (value) => { phase = value; emitState(); };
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
    renderer.setPixelRatio(renderPixelRatio(width, height, window.devicePixelRatio, policy));
    renderer.setSize(width, height);
    spark?.renderSize.set(canvas.width, canvas.height);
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
    if (!current || !initial || disposed || phase !== 'ready') return false;
    resetCamera();
    demo = { start: performance.now(), amplitude: lateralAmplitude(camera, initial.depth) };
    emitState();
    return true;
  }

  renderer.setAnimationLoop((time) => {
    const delta = lastTime === null ? 0 : Math.min((time - lastTime) / 1000, 0.05);
    lastTime = time;
    if (phase !== 'ready') return;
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
    appearance?.tick();
    profile.frame(() => renderer.render(scene, camera));
    if (time - lastPerformance >= 1000) { lastPerformance = time; onPerformance(getPerformanceSnapshot()); }
  });

  function disposeScene() {
    loadedFile=null;
    appearance?.dispose(); appearance=null; appearanceData=null; brush.visible=false; press=null;
    loadVersion += 1;
    loadController?.abort();
    loadController = null;
    stopDemo();
    clearKeys();
    controls?.dispose();
    releasePointers();
    controls = null;
    if (document.activeElement === canvas) canvas.blur();
    if (current) { scene.remove(current); current.dispose(); current = null; }
    if (spark) { scene.remove(spark); spark.dispose(); spark = null; }
    profile.reset();
    sourceSplats = 0;
    lodEnabled = false;
    initial = null;
    setPhase('empty');
    onPerformance(getPerformanceSnapshot());
  }

  async function loadScene(file, metadata = null, metadataWarning = '', dual = null) {
    if (disposed) return false;
    disposeScene();
    const version = loadVersion;
    loadController = new AbortController();
    const signal = loadController.signal;
    setPhase('decoding');
    let splat;
    try {
      const readStart = performance.now();
      const bytes = await file.arrayBuffer();
      if (version !== loadVersion || disposed) return false;
      profile.record({ arrayBufferMs: performance.now() - readStart });
      const decodeStart = performance.now();
      splat = new SplatMesh({ fileBytes: bytes, fileName: 'scene.spz' });
      await splat.initialized;
      if (version !== loadVersion || disposed) { splat.dispose(); return false; }
      profile.record({ decodeMs: performance.now() - decodeStart });
      const source = splat.packedSplats ?? splat.extSplats;
      sourceSplats = source?.numSplats ?? splat.numSplats;
      initial = createInitialView(metadata, sampleSubject(splat.packedSplats ?? splat.extSplats));
      if (metadataWarning) initial.warning = [metadataWarning, initial.warning].filter(Boolean).join('；');
      current = splat;
      loadedFile=file;
      if (dual) { appearance=installAppearance(splat,dual); appearanceData=dual; radius=dual.manifest.interaction?.default_radius || initial.depth*.05; }
      if (!dual && sourceSplats > policy.lodAbove && splat.packedSplats) {
        setPhase('lod');
        const lodStart = performance.now();
        // Spark performs tiny-lod construction in its WebWorker; the original downloaded Blob is kept.
        await splat.packedSplats.createLodSplats();
        if (version !== loadVersion || disposed) return false;
        lodEnabled = true;
        profile.record({ lodBuildMs: performance.now() - lodStart });
      }
      spark = new SparkRenderer({ renderer, autoUpdate: false, minSortIntervalMs: policy.minSortIntervalMs,
        enableLod: lodEnabled, lodSplatCount: policy.lodSplatCount, lodCleanupTimeoutMs: 0 });
      scene.add(spark);
      scene.add(splat);
      resetCamera();
      setPhase('uploading');
      await profile.upload(source.lodSplats ?? source, signal);
      signal.throwIfAborted();
      setPhase('preparing');
      const prepareStart = performance.now();
      await spark.update({ scene, camera });
      signal.throwIfAborted();
      if (lodEnabled) {
        const lodDeadline = performance.now() + 30000;
        while (!spark.lodInstances.has(splat)) {
          if (performance.now() > lodDeadline) throw new Error('显示层级准备超时，请重新选择场景');
          await wait(16, signal);
        }
        await spark.update({ scene, camera });
        const sortDeadline = performance.now() + 30000;
        while (spark.sorting || spark.sortDirty) {
          if (performance.now() > sortDeadline) throw new Error('初始排序准备超时，请重新选择场景');
          await wait(4, signal);
        }
      }
      if (version !== loadVersion || disposed) return false;
      profile.record({ prepareMs: performance.now() - prepareStart });
      if (diagnostics) profile.instrumentSort(spark);
      spark.autoUpdate = true;
      profile.frame(() => renderer.render(scene, camera));
      setPhase('ready');
      onPerformance(getPerformanceSnapshot());
      return true;
    } catch (error) {
      if (version !== loadVersion || disposed) { splat?.dispose(); return false; }
      if (current !== splat) splat?.dispose();
      disposeScene();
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
    profile.dispose();
    renderer.dispose();
    brush.geometry.dispose(); brush.material.dispose();
    canvas.remove();
  }

  // Read-only snapshots allow tests without exposing globals in the application.
  const getViewState = () => ({
    ready: Boolean(current) && phase === 'ready', phase, playing: Boolean(demo), warning: initial?.warning || '',
    position: camera.position.toArray(), quaternion: camera.quaternion.toArray(),
    up: camera.up.toArray(),
    target: controls?.target.toArray() ?? null, projection: camera.projectionMatrix.toArray(),
    initialPosition: initial?.position.toArray(), speed: initial?.speed,
    amplitude: demo?.amplitude, depth: initial?.depth,
  });
  function getPerformanceSnapshot() {
    return profile.snapshot({ ready: Boolean(current) && phase === 'ready', phase, sourceSplats,
      displayedSplats: spark?.activeSplats ?? 0, residentScenes: current ? 1 : 0,
      lastPickMs, crossingRegions: appearance?.regions.length || 0,
      policy: { ...policy, lodEnabled, effectivePixelRatio: renderer.getPixelRatio() } });
  }
  resize();
  return { loadScene, disposeScene, dispose, resetCamera, resizeViewer: resize, startDemo, stopDemo, getViewState, getPerformanceSnapshot,
    attachAppearance: async (data) => {
      if(!current || phase!=='ready' || appearance || lodEnabled || !loadedFile) return false;
      const version=loadVersion, file=loadedFile;
      const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer())),b=>b.toString(16).padStart(2,'0')).join('');
      if(version!==loadVersion || disposed || hash!==data.baseHash) return false;
      appearance=installAppearance(current,data); appearanceData=data;
      radius=data.manifest.interaction.default_radius;
      return true;
    },
    restoreView: (view) => { if(!current || !controls || !view.target) return; camera.position.fromArray(view.position); camera.quaternion.fromArray(view.quaternion); if(view.up) camera.up.fromArray(view.up); controls.target.fromArray(view.target); controls.update(); },
    getAppearanceHash: () => appearance?.baseHash,
    getCrossingRegions: () => appearance?.regions.map(r=>({...r,centerLocal:[...r.centerLocal]})) || [],
    setAppearanceBase: (t) => { appearance?.setBase(t); brush.visible=false; },
    updateAppearance: (data) => { if(!appearance || data.baseHash!==appearance.baseHash) return false; appearance.replace(data); appearanceData=data; return true; },
    setCrossing: (value) => {crossing=value;brush.visible=value && appearance?.regions.length>0;},
    setRadiusFraction: (f) => { radius=(appearanceData?.manifest.interaction?.default_radius || initial?.depth*.05)*f/.05; },
    undoCrossing: () => {appearance?.undo();brush.visible=false;}, clearCrossing: () => {appearance?.clear();brush.visible=false;},
  };
}
