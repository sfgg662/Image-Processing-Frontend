import './style.css';
import { preprocessImage, generateRealisticImage, submitScene, downloadSceneAssets, validateJobId } from './api.js';
import { clearDownloadCache } from './download.js';
import { readJobs, saveJob, recoveryJobs, watchJob, branchNames } from './jobs.js';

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
const storage = (() => { try { return window.sessionStorage; } catch { return null; } })();
const formatBytes = (bytes) => `${(bytes / 1048576).toFixed(2)} MiB`;
const stageNames = {
  starting: '正在启动', loading_model: '正在加载模型', preprocessing: '正在处理图片',
  inference_and_preview: '正在生成场景', video_generation: '正在生成视频', pose_estimation: '正在估计相机',
  gaussian_reconstruction: '正在重建高斯场景', exporting: '正在导出场景', validating: '正在检查结果',
};

function updateBranchStatus(name, status, detail) {
  branches[name].status = status;
  const element = $(`#${name}-branch`);
  element.dataset.status = status;
  element.querySelector('.branch-detail').textContent = detail;
  const button = element.querySelector('.read-job');
  button.disabled = !branches[name].jobId;
  button.textContent = branches[name].reading ? '暂停读取' : '继续读取';
  if (activeBranch === name && !branches[name].scene) {
    sceneMessage.textContent = detail;
    $('#viewer-status').textContent = { failed: '后台生成失败', interrupted: '连接中断 / 已暂停，可恢复', unavailable: '任务读取未完成' }[status] || detail;
  }
}

function updateTransfer(name, progress) {
  const branch = branches[name];
  branch.progress = progress;
  const element = $(`#${name}-branch`);
  const bar = element.querySelector('progress');
  const detail = element.querySelector('.transfer-detail');
  bar.hidden = false;
  if (progress.percent === null) bar.removeAttribute('value');
  else bar.value = Math.min(100, progress.percent);
  detail.textContent = `${formatBytes(progress.received)}${progress.total ? ` / ${formatBytes(progress.total)} · ${progress.percent.toFixed(1)}%` : ' / 总量未知'} · ${formatBytes(progress.bytesPerSecond)}/s`;
  if (progress.phase === 'verifying') updateBranchStatus(name, 'running', '下载完成，正在校验 SHA256');
  else if (progress.phase === 'downloading') updateBranchStatus(name, 'running', '正在下载场景');
  if (activeBranch === name && !branch.scene && progress.phase === 'downloading') sceneMessage.textContent = detail.textContent;
}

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

async function switchScene(name) {
  if (!Object.hasOwn(branches, name)) return;
  activeBranch = name;
  const version = ++selectionVersion;
  viewer?.disposeScene();
  tabs.forEach((tab) => {
    const selected = tab.dataset.branch === name;
    tab.classList.toggle('active', selected);
    tab.setAttribute('aria-selected', String(selected));
  });
  const branch = branches[name];
  if (!branch.scene) {
    const messages = { failed: '后台明确返回生成失败，请查看左侧说明', interrupted: '读取已中断，点击继续读取可恢复原任务', unavailable: '任务或资产暂不可用，请检查任务 ID 与左侧说明' };
    setEmpty(messages[branch.status] || '已有任务可在左侧恢复；生成完成后在这里探索场景',
      { failed: '后台生成失败', interrupted: '连接中断 / 已暂停，可恢复', unavailable: '任务读取未完成' }[branch.status] || '等待生成或恢复任务');
    return;
  }
  setEmpty('正在解码 SPZ，请稍候', '正在解码');
  try {
    if (!viewer) {
      const { initViewer } = await import('./viewer.js');
      if (version !== selectionVersion) return;
      viewer = initViewer(canvasContainer, { onStateChange: ({ ready, playing, phase }) => {
        demoButton.disabled = !ready;
        resetButton.disabled = !ready;
        demoButton.textContent = playing ? '停止横移' : '左右横移演示';
        demoButton.setAttribute('aria-pressed', String(playing));
        demoStatus.textContent = playing ? '播放中 · 小幅左右横移' : '演示已停止';
        if (phase && phase !== 'ready' && phase !== 'empty') {
          const text = { decoding: '正在解码 SPZ', lod: '正在准备显示层级', uploading: '正在上传 GPU', preparing: '正在准备排序与首帧' }[phase] || phase;
          sceneMessage.textContent = text;
          $('#viewer-status').textContent = text;
        }
      }, onPerformance: (stats) => {
        $('#viewer-performance').textContent = stats.ready
          ? `${stats.fps.toFixed(1)} FPS · ${stats.width} × ${stats.height} · ${stats.displayedSplats.toLocaleString()} 显示点`
          : '';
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
    $('#viewer-status').textContent = name === 'original' ? '原画场景 · 可交互' : '写实场景 · 可交互';
  } catch (error) {
    if (version === selectionVersion) setEmpty(`场景加载失败：${error.message}。资产已保留，可再次选择场景`, '查看器加载失败');
  }
}

function resetResults() {
  controller?.abort();
  controller = null;
  for (const name of branchNames) branches[name].request?.abort();
  clearDownloadCache();
  selectionVersion += 1;
  viewer?.disposeScene();
  branches.original = {};
  branches.realistic = {};
  if (realisticUrl) URL.revokeObjectURL(realisticUrl);
  realisticUrl = null;
  $('#realistic-preview').hidden = true;
  $('#realistic-image').removeAttribute('src');
  for (const name of branchNames) {
    $(`#${name}-branch progress`).hidden = true;
    $(`#${name}-branch .transfer-detail`).textContent = '';
    updateBranchStatus(name, 'idle', image ? '准备就绪' : '等待上传图片或恢复任务');
  }
  void switchScene('original');
}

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

function rememberJob(name, id) {
  branches[name].jobId = validateJobId(id);
  $(`#${name}-job`).value = id;
  if (!saveJob(storage, name, id)) $('#recovery-message').textContent = '浏览器存储不可用，请保留任务 ID；本页仍可继续读取。';
  const url = new URL(location.href);
  if (branchNames.some((branch) => url.searchParams.has(`${branch}_job`))) {
    url.searchParams.set(`${name}_job`, id);
    history.replaceState(null, '', url);
  }
}

async function readBranch(name, jobId, parentSignal) {
  validateJobId(jobId);
  branches[name].request?.abort();
  const previous = branches[name];
  const request = new AbortController();
  const signal = parentSignal ? AbortSignal.any([request.signal, parentSignal]) : request.signal;
  const sameJob = previous.jobId === jobId;
  if (!sameJob && previous.jobId && !branchNames.some((other) => other !== name && branches[other].jobId === previous.jobId)) clearDownloadCache(previous.jobId);
  const branch = branches[name] = { ...(sameJob ? previous : {}), jobId, request, reading: true };
  rememberJob(name, jobId);
  if (!sameJob && activeBranch === name) void switchScene(name);
  const current = () => branches[name] === branch && !signal.aborted;
  const onRetry = ({ attempt, received }) => {
    if (current()) updateBranchStatus(name, 'interrupted', `连接中断，正在重试 ${attempt}/3${received ? `；已保留 ${formatBytes(received)}` : ''}；后台任务继续`);
  };
  updateBranchStatus(name, 'running', '正在读取已有任务');
  try {
    const result = await watchJob(jobId, signal, { onRetry, onStatus: (result) => {
      if (!current()) return;
      if (result.status === 'queued') updateBranchStatus(name, 'running', '排队中；单 GPU 串行处理，后台任务继续');
      else if (result.status === 'running') updateBranchStatus(name, 'running', stageNames[result.stage] || '正在生成');
    } });
    if (!current()) return;
    if (!branch.scene) {
      const assets = await downloadSceneAssets(jobId, result.assets, signal, {
        onRetry, onProgress: (progress) => { if (current()) updateTransfer(name, progress); },
        onComplete: (metrics) => { if (current()) branch.downloadMetrics = metrics; },
      });
      if (!current()) return;
      Object.assign(branch, assets);
    }
    branch.reading = false;
    updateBranchStatus(name, 'completed', '资产已下载；可选择场景查看');
    if (activeBranch === name) await switchScene(name);
  } catch (error) {
    if (branches[name] !== branch) return;
    branch.reading = false;
    if (signal.aborted) updateBranchStatus(name, 'interrupted', '已暂停读取；后台任务继续，可续传本页已下载数据');
    else if (error.code === 'BACKEND_FAILED') updateBranchStatus(name, 'failed', `后台生成失败：${error.message}`);
    else updateBranchStatus(name, error.retryable ? 'interrupted' : 'unavailable', `${error.message}；任务 ID 已保留，可继续读取`);
    if (activeBranch === name && !branch.scene) void switchScene(name);
  } finally {
    if (branches[name] === branch) { branch.reading = false; updateBranchStatus(name, branch.status, $(`#${name}-branch .branch-detail`).textContent); }
  }
}

async function restoreJobs(jobs) {
  for (const id of Object.values(jobs)) validateJobId(id);
  if (!Object.keys(jobs).length) { $('#recovery-message').textContent = '请输入至少一个已有任务 ID。'; return; }
  // Stop any old upload/realistic/generation continuation before starting this GET-only operation.
  controller?.abort();
  controller = null;
  generate.disabled = !image;
  generate.querySelector('span').textContent = '生成场景';
  $('#recovery-message').textContent = '';
  const url = new URL(location.href);
  for (const name of branchNames) {
    if (jobs[name]) url.searchParams.set(`${name}_job`, jobs[name]);
    else url.searchParams.delete(`${name}_job`);
  }
  history.replaceState(null, '', url);
  void switchScene(jobs.original ? 'original' : 'realistic');
  await Promise.all(branchNames.filter((name) => jobs[name]).map((name) => readBranch(name, jobs[name])));
}

async function runSceneBranch(source, name, signal) {
  updateBranchStatus(name, 'running', '正在预处理图片');
  const processed = await preprocessImage(source, signal);
  signal.throwIfAborted();
  updateBranchStatus(name, 'running', '正在提交任务（不自动重试）');
  const job = await submitScene(processed, signal);
  signal.throwIfAborted();
  rememberJob(name, job.job_id);
  await readBranch(name, job.job_id, signal);
}

async function startGeneration() {
  if (!image) return;
  resetResults();
  controller = new AbortController();
  const signal = controller.signal;
  const selectedImage = image;
  generate.disabled = true;
  generate.querySelector('span').textContent = '正在生成';
  const run = async (name, work) => {
    try { await work(); }
    catch (error) {
      if (signal.aborted) return;
      updateBranchStatus(name, 'unavailable', `请求未完成：${error.message}。不会自动重试提交，请先确认后台任务。`);
    }
  };
  await Promise.all([
    run('original', () => runSceneBranch(selectedImage, 'original', signal)),
    run('realistic', async () => {
      updateBranchStatus('realistic', 'running', '正在生成写实图（不自动重试）');
      const realistic = await generateRealisticImage(selectedImage, signal);
      if (signal.aborted) return;
      realisticUrl = URL.createObjectURL(realistic);
      $('#realistic-image').src = realisticUrl;
      $('#realistic-preview').hidden = false;
      await runSceneBranch(realistic, 'realistic', signal);
    }),
  ]);
  if (!signal.aborted) { generate.disabled = false; generate.querySelector('span').textContent = '重新生成'; }
}

input.addEventListener('change', () => handleImageSelect(input.files[0]));
generate.addEventListener('click', startGeneration);
tabs.forEach((tab) => tab.addEventListener('click', () => switchScene(tab.dataset.branch)));
resetButton.addEventListener('click', () => viewer?.resetCamera());
demoButton.addEventListener('click', () => viewer?.getViewState().playing ? viewer.stopDemo() : viewer?.startDemo());
$('#restore-jobs').addEventListener('submit', (event) => {
  event.preventDefault();
  const jobs = {};
  for (const name of branchNames) if ($(`#${name}-job`).value.trim()) jobs[name] = $(`#${name}-job`).value.trim();
  void restoreJobs(jobs).catch((error) => { $('#recovery-message').textContent = error.message; });
});
for (const name of branchNames) $(`#${name}-branch .read-job`).addEventListener('click', () => {
  if (branches[name].reading) branches[name].request.abort();
  else if (branches[name].jobId) void readBranch(name, branches[name].jobId);
});
window.addEventListener('pagehide', () => {
  selectionVersion += 1;
  controller?.abort();
  for (const name of branchNames) branches[name].request?.abort();
  viewer?.dispose();
  viewer = null;
});
window.addEventListener('pageshow', (event) => { if (event.persisted) void switchScene(activeBranch); });
['dragenter', 'dragover'].forEach((type) => dropZone.addEventListener(type, (e) => { e.preventDefault(); dropZone.classList.add('dragging'); }));
['dragleave', 'drop'].forEach((type) => dropZone.addEventListener(type, (e) => { e.preventDefault(); dropZone.classList.remove('dragging'); }));
dropZone.addEventListener('drop', (event) => handleImageSelect(event.dataTransfer.files[0]));

const initialRecovery = recoveryJobs(location.search, readJobs(storage));
for (const name of branchNames) if (initialRecovery.jobs[name]) $(`#${name}-job`).value = initialRecovery.jobs[name];
if (initialRecovery.errors.length) $('#recovery-message').textContent = initialRecovery.errors.join('；');
else if (Object.keys(initialRecovery.jobs).length) void restoreJobs(initialRecovery.jobs).catch((error) => { $('#recovery-message').textContent = error.message; });
