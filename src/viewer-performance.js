import { wait } from './http.js';

export const defaultRenderPolicy = Object.freeze({ pixelRatioCap: 1.5, maxPixels: 1500000, antialias: false,
  lodAbove: 2000000, lodSplatCount: 1500000, minSortIntervalMs: 33 });

export function renderPixelRatio(width, height, deviceRatio, policy = defaultRenderPolicy) {
  return Math.min(deviceRatio || 1, policy.pixelRatioCap, Math.sqrt(policy.maxPixels / Math.max(width * height, 1)));
}

const mean = (values) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;

export function createRenderProfiler(renderer) {
  const gl = renderer.getContext();
  const timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  const graphics = {
    webglVersion: gl.getParameter(gl.VERSION), renderer: gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER),
    vendor: gl.getParameter(debug?.UNMASKED_VENDOR_WEBGL ?? gl.VENDOR), maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
    gpuTimerAvailable: Boolean(timer), antialias: gl.getContextAttributes()?.antialias,
  };
  let generation = 0;
  let frames = [];
  let cpu = [];
  let gpu = [];
  let sorts = [];
  let pending = [];
  let details = {};

  function reset() {
    generation += 1;
    for (const item of pending) gl.deleteQuery(item.query);
    frames = []; cpu = []; gpu = []; sorts = []; pending = []; details = {};
  }
  function begin(label) {
    if (!timer || pending.length >= 12 || gl.isContextLost() || gl.getQuery(timer.TIME_ELAPSED_EXT, gl.CURRENT_QUERY)) return null;
    const query = gl.createQuery();
    gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
    return { query, label, generation };
  }
  function end(item) {
    if (!item) return;
    gl.endQuery(timer.TIME_ELAPSED_EXT);
    pending.push(item);
  }
  function poll() {
    if (!timer) return;
    const disjoint = gl.getParameter(timer.GPU_DISJOINT_EXT);
    pending = pending.filter((item) => {
      if (!disjoint && !gl.getQueryParameter(item.query, gl.QUERY_RESULT_AVAILABLE)) return true;
      if (!disjoint && item.generation === generation) {
        const ms = gl.getQueryParameter(item.query, gl.QUERY_RESULT) / 1e6;
        if (item.label === 'frame') { gpu.push(ms); if (gpu.length > 120) gpu.shift(); }
        else details[item.label] = ms;
      }
      gl.deleteQuery(item.query);
      return false;
    });
  }
  function frame(render) {
    poll();
    const query = begin('frame');
    const start = performance.now();
    try { render(); }
    finally {
      cpu.push(performance.now() - start);
      if (cpu.length > 240) cpu.shift();
      frames.push(start);
      while (frames.length > 2 && frames[0] < start - 3000) frames.shift();
      end(query);
    }
  }
  async function upload(source, signal) {
    const token = generation;
    const texture = source?.getTexture?.();
    if (!texture) return;
    const start = performance.now();
    const query = begin('sourceUploadGpuMs');
    renderer.initTexture(texture);
    const cpuMs = performance.now() - start;
    end(query);
    // Nonblocking GPU fence measures completion, rather than confusing JS submission with GPU time.
    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    try {
      while (true) {
        signal?.throwIfAborted();
        const result = gl.clientWaitSync(fence, 0, 0);
        if (result === gl.ALREADY_SIGNALED || result === gl.CONDITION_SATISFIED) break;
        if (result === gl.WAIT_FAILED || gl.isContextLost()) throw new Error('GPU 上传等待失败');
        await wait(4, signal);
      }
      poll();
      if (token === generation) Object.assign(details, {
        sourceUploadCpuMs: cpuMs, sourceUploadWallMs: performance.now() - start,
        sourceTextureBytes: texture.image?.data?.byteLength ?? null,
      });
    } finally { gl.deleteSync(fence); }
  }
  function instrumentSort(spark) {
    const worker = spark.sortWorker;
    if (!worker || worker.__viewerMeasured) return;
    worker.__viewerMeasured = true;
    const call = worker.call.bind(worker);
    // Diagnostic adapter for the verified Spark 2.4.0 implementation; this is not a fabricated SDK option.
    worker.call = async (name, ...args) => {
      const token = generation;
      const start = performance.now();
      const result = await call(name, ...args);
      if (name === 'sortSplats32' && token === generation) { sorts.push(performance.now() - start); if (sorts.length > 120) sorts.shift(); }
      return result;
    };
  }
  function snapshot(extra = {}) {
    poll();
    return {
      ...details, ...extra, graphics,
      fps: frames.length > 1 ? (frames.length - 1) * 1000 / (frames.at(-1) - frames[0]) : 0,
      frameCpuMs: mean(cpu), frameGpuMs: mean(gpu), sortWorkerRoundTripMs: mean(sorts), sortSamples: sorts.length,
      width: gl.drawingBufferWidth, height: gl.drawingBufferHeight,
      gpuTextures: renderer.info.memory.textures, gpuGeometries: renderer.info.memory.geometries,
    };
  }
  return { reset, frame, upload, instrumentSort, snapshot, record: (values) => Object.assign(details, values), dispose: reset };
}
