import './style.css';
import { preprocessImage, generateRealisticImage, submitScene, getJobStatus, downloadSceneAssets } from './api.js';

const $ = (selector) => document.querySelector(selector);
const input = $('#image-input');
const dropZone = $('#drop-zone');
const generate = $('#generate');
const sourceImage = $('#source-image');
const sceneEmpty = $('#scene-empty');
const sceneMessage = $('#scene-message');
const canvasContainer = $('#canvas-container');
const resetButton = $('#reset-camera');
const demoButton = $('#lateral-demo');
const demoStatus = $('#demo-status');
const cameraNotice = $('#camera-notice');
const viewerLabel = $('#viewer-label');
const tabs = [...document.querySelectorAll('.tab')];
const branches = { original: {}, realistic: {} };
let image = null;
let sourceUrl = null;
let realisticUrl = null;
let controller = null;
let activeBranch = 'original';
let viewer = null;
let selectionVersion = 0;

/** 更新指定分支的状态和页面提示。输入分支名、状态和说明，无返回值。 */
function updateBranchStatus(name, status, detail) {
  branches[name].status = status;
  const element = $(`#${name}-branch`);
  element.dataset.status = status;
  element.querySelector('.branch-detail').textContent = detail;
}

/** 显示场景空状态。输入提示文字和底部状态，无返回值。 */
function setEmpty(message, status = '等待生成场景') {
  viewer?.stopDemo();
  sceneEmpty.hidden = false;
  canvasContainer.classList.remove('visible');
  viewerLabel.hidden = true;
  resetButton.disabled = true;
  demoButton.disabled = true;
  cameraNotice.hidden = true;
  sceneMessage.textContent = message;
  $('#viewer-status').textContent = status;
}

/** 切换原画或写实场景。输入分支名，异步加载其 Blob 并更新视窗，返回 Promise<void>。 */
async function switchScene(name) {
  if (!Object.hasOwn(branches, name)) return;
  activeBranch = name;
  const version = ++selectionVersion;
  // Invalidate an old load immediately, even while a dynamic import is pending.
  viewer?.disposeScene();
  tabs.forEach((tab) => {
    const selected = tab.dataset.branch === name;
    tab.classList.toggle('active', selected);
    tab.setAttribute('aria-selected', String(selected));
  });
  const branch = branches[name];
  if (!branch.scene) {
    setEmpty(branch.status === 'failed' ? '场景生成未完成，请查看左侧提示' : '生成完成后，在这里探索场景', branch.status === 'failed' ? '生成失败' : '等待生成场景');
    return;
  }
  setEmpty('正在加载场景，请稍候', '场景加载中');
  try {
    if (!viewer) {
      const { initViewer } = await import('./viewer.js');
      if (version !== selectionVersion) return;
      viewer = initViewer(canvasContainer, { onStateChange: ({ ready, playing }) => {
        demoButton.disabled = !ready;
        resetButton.disabled = !ready;
        demoButton.textContent = playing ? '停止横移' : '左右横移演示';
        demoButton.setAttribute('aria-pressed', String(playing));
        demoStatus.textContent = playing ? '播放中 · 小幅左右横移' : '演示已停止';
      } });
    }
    if (!await viewer.loadScene(branch.scene, branch.metadata, branch.metadataWarning) || version !== selectionVersion) return;
    sceneEmpty.hidden = true;
    canvasContainer.classList.add('visible');
    viewer.resizeViewer();
    viewerLabel.hidden = false;
    resetButton.disabled = false;
    demoButton.disabled = false;
    const { warning } = viewer.getViewState();
    cameraNotice.textContent = warning;
    cameraNotice.hidden = !warning;
    $('#viewer-status').textContent = name === 'original' ? '正在查看原画场景' : '正在查看写实场景';
  } catch {
    if (version === selectionVersion) setEmpty('场景加载失败，请重新选择场景', '加载失败');
  }
}

/** 停止等待旧请求、释放旧结果并重置两条分支。无输入，无返回值。 */
function resetResults() {
  controller?.abort();
  controller = null;
  selectionVersion += 1;
  viewer?.disposeScene();
  branches.original = {};
  branches.realistic = {};
  if (realisticUrl) URL.revokeObjectURL(realisticUrl);
  realisticUrl = null;
  $('#realistic-preview').hidden = true;
  $('#realistic-image').removeAttribute('src');
  updateBranchStatus('original', 'idle', image ? '准备就绪' : '等待上传图片');
  updateBranchStatus('realistic', 'idle', image ? '准备就绪' : '等待上传图片');
  switchScene('original');
}

/** 校验用户选择的 File，显示本地预览并重置结果。输入为空或无效时直接返回，无返回值。 */
function handleImageSelect(file) {
  if (!file) return;
  if (!['image/jpeg', 'image/png'].includes(file.type) || file.size > 10 * 1024 * 1024) {
    $('#input-message').textContent = '请选择不超过 10 MB 的 JPG 或 PNG 图片。';
    input.value = '';
    return;
  }
  image = file;
  if (sourceUrl) URL.revokeObjectURL(sourceUrl);
  sourceUrl = URL.createObjectURL(file);
  sourceImage.src = sourceUrl;
  sourceImage.hidden = false;
  $('#upload-empty').hidden = true;
  $('#replace-label').hidden = false;
  $('#input-message').textContent = file.name;
  generate.disabled = false;
  generate.querySelector('span').textContent = '生成场景';
  resetResults();
}

const stageNames = {
  starting: '正在启动', loading_model: '正在加载模型', preprocessing: '正在处理图片',
  inference_and_preview: '正在生成场景', exporting: '正在导出场景', validating: '正在检查结果',
};

/** 对图片执行预处理、提交任务、轮询和下载 SPZ。输入图片、分支名、取消信号，返回 Promise<void>；失败向调用方抛出。 */
async function runSceneBranch(source, name, signal) {
  updateBranchStatus(name, 'running', '正在预处理图片');
  const processed = await preprocessImage(source, signal);
  signal.throwIfAborted();
  updateBranchStatus(name, 'running', '正在提交任务');
  const job = await submitScene(processed, signal);
  signal.throwIfAborted();
  if (!job.job_id) throw new Error('服务未返回任务编号');
  branches[name].jobId = job.job_id;
  while (!signal.aborted) {
    const result = await getJobStatus(job.job_id, signal);
    signal.throwIfAborted();
    if (result.status === 'failed') throw new Error(result.error?.message || '场景生成失败');
    if (result.status === 'completed') {
      if (result.expired || !result.assets?.spz) throw new Error('场景文件不可用或已过期');
      updateBranchStatus(name, 'running', '正在下载场景');
      const assets = await downloadSceneAssets(job.job_id, result.assets, signal);
      signal.throwIfAborted();
      Object.assign(branches[name], assets);
      updateBranchStatus(name, 'completed', '场景已生成');
      if (activeBranch === name) await switchScene(name);
      return;
    }
    updateBranchStatus(name, 'running', result.status === 'queued' ? '排队中' : (stageNames[result.stage] || '正在生成'));
    await new Promise((resolve, reject) => {
      const onAbort = () => { clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')); };
      const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, 2000);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }
}

/** 以当前上传图片并发启动原画和写实分支，分别处理失败并更新页面。无输入，返回 Promise<void>。 */
async function startGeneration() {
  if (!image) return;
  resetResults();
  controller = new AbortController();
  const signal = controller.signal;
  const selectedImage = image;
  generate.disabled = true;
  generate.querySelector('span').textContent = '正在生成';
  /** 执行单个分支并显示其错误。输入分支名和异步函数，返回 Promise<void>。 */
  const run = async (name, work) => {
    try { await work(); }
    catch (error) {
      if (signal.aborted) return;
      updateBranchStatus(name, 'failed', error.message || '生成失败');
      if (activeBranch === name) setEmpty('场景生成未完成，请查看左侧提示', '生成失败');
    }
  };
  await Promise.all([
    run('original', () => runSceneBranch(selectedImage, 'original', signal)),
    run('realistic', async () => {
      updateBranchStatus('realistic', 'running', '正在生成写实图');
      const realistic = await generateRealisticImage(selectedImage, signal);
      if (signal.aborted) return;
      realisticUrl = URL.createObjectURL(realistic);
      $('#realistic-image').src = realisticUrl;
      $('#realistic-preview').hidden = false;
      await runSceneBranch(realistic, 'realistic', signal);
    }),
  ]);
  if (!signal.aborted) {
    generate.disabled = false;
    generate.querySelector('span').textContent = '重新生成';
  }
}

input.addEventListener('change', () => handleImageSelect(input.files[0]));
generate.addEventListener('click', startGeneration);
tabs.forEach((tab) => tab.addEventListener('click', () => switchScene(tab.dataset.branch)));
resetButton.addEventListener('click', () => viewer?.resetCamera());
demoButton.addEventListener('click', () => {
  if (viewer?.getViewState().playing) viewer.stopDemo();
  else viewer?.startDemo();
});
window.addEventListener('pagehide', () => { selectionVersion += 1; controller?.abort(); viewer?.dispose(); viewer = null; });
window.addEventListener('pageshow', (event) => { if (event.persisted) switchScene(activeBranch); });
['dragenter', 'dragover'].forEach((event) => dropZone.addEventListener(event, (e) => { e.preventDefault(); dropZone.classList.add('dragging'); }));
['dragleave', 'drop'].forEach((event) => dropZone.addEventListener(event, (e) => { e.preventDefault(); dropZone.classList.remove('dragging'); }));
dropZone.addEventListener('drop', (event) => handleImageSelect(event.dataTransfer.files[0]));
