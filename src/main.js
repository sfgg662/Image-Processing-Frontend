import './style.css';
import { getStyleOptions, submitStyle, getSceneMetadata } from './api.js';
import { downloadAppearance } from './appearance.js';
import { preprocessImage, generateRealisticImage, submitScene, submitMultiview, downloadSceneAssets, validateJobId, getServiceHealth } from './api.js';
import { generationParameters, generationModeLabel, supportsLookback } from './generation-mode.js';
import { multiviewCapability, validateMultiviewFiles } from './multiview.js';
import { createViewUpload } from './view-upload.js';
import { clearDownloadCache } from './download.js';
import { readJobs, readJobDetails, saveJob, jobMode, recoveryJobs, watchJob, branchNames } from './jobs.js';

const $ = (selector) => document.querySelector(selector);
const input = $('#image-input');
const dropZone = $('#drop-zone');
const generate = $('#generate');
const originalMode = $('#original-mode');
let shared = null;
let photoJobId = null;
let styleBusy = false;
let styleController = null;
const generationView = $('#generation-view');
const generationMode = $('#generation-mode');
const sceneEmpty = $('#scene-empty');
const sceneMessage = $('#scene-message');
const canvasContainer = $('#canvas-container');
const resetButton = $('#reset-camera');
const demoButton = $('#lateral-demo');
const demoStatus = $('#demo-status');
const retryDownload = $('#retry-download');
const downloadMessage = $('#download-message');
const cameraNotice = $('#camera-notice');
const viewerLabel = $('#viewer-label');
const tabs = [...document.querySelectorAll('.tab')];
const branches = { original: {}, realistic: {} };
let image = null;
let realisticUrl = null;
let controller = null;
let activeBranch = 'original';
let viewer = null;
let selectionVersion = 0;
let serviceHealth = null;
let healthController = null;
let generationBusy = false;
const uploads = createViewUpload({ onChange: (files) => {
  image = files[0] || null;
  updateGenerationControls();
} });
const storage = (() => { try { return window.sessionStorage; } catch { return null; } })();
const formatBytes = (bytes) => `${(bytes / 1048576).toFixed(2)} MiB`;
const stageNames = {
  starting: '正在启动', loading_model: '正在加载模型', preprocessing: '正在处理图片',
  inference_and_preview: '正在生成场景', video_generation: '正在生成视频', pose_estimation: '正在估计相机',
  gaussian_reconstruction: '正在重建高斯场景', exporting: '正在导出场景', validating: '正在检查结果',
  keyframe_selection: '正在选择关键帧', keyframe_stylization: '正在生成古风关键帧', appearance_optimization: '正在优化外观', appearance_export: '正在导出外观',
};

function showGenerationMode() {
  generationView.hidden = originalMode.value === 'multiview' || !supportsLookback(serviceHealth);
  generationMode.disabled = generationBusy || originalMode.value === 'multiview';
}

function updateGenerationControls() {
  generate.disabled = generationBusy || !image || (originalMode.value === 'multiview' && Boolean(uploads.validationMessage()));
  generate.querySelector('span').textContent = generationBusy ? '正在生成' : originalMode.value === 'multiview' ? '重建原画场景' : '生成场景';
  showGenerationMode();
}

function setServiceHealth(health, unavailable = false) {
  serviceHealth = health;
  const capability = unavailable ? { enabled: false, reason: '无法读取服务能力，请检查连接后刷新页面' } : multiviewCapability(health);
  originalMode.querySelector('[value="multiview"]').disabled = !capability.enabled;
  $('#multiview-support').textContent = capability.enabled
    ? `${capability.minImages}–${capability.maxImages} 张（含参考图），合计最多 ${capability.maxTotalBytes} bytes`
    : capability.reason;
  uploads.setCapability(capability);
  if (!supportsLookback(health)) generationMode.value = 'default';
  updateGenerationControls();
}

async function refreshServiceHealth(signal) {
  healthController?.abort();
  const request = healthController = new AbortController();
  try {
    const health = await getServiceHealth(signal ? AbortSignal.any([signal, request.signal]) : request.signal);
    request.signal.throwIfAborted();
    signal?.throwIfAborted();
    setServiceHealth(health);
    return health;
  } catch (error) {
    if (healthController === request && !request.signal.aborted && !signal?.aborted) setServiceHealth(null, true);
    throw error;
  }
}

function canRetryDownload(branch) {
  return Boolean(branch?.jobId && !branch.reading && !branch.scene && ['interrupted', 'unavailable'].includes(branch.status));
}

function updateRetryDownload() {
  retryDownload.disabled = !canRetryDownload(branches[activeBranch]);
  retryDownload.title = activeBranch === 'original' ? '重新下载当前原画场景' : '重新下载当前写实场景';
}

function updateBranchStatus(name, status, detail) {
  branches[name].status = status;
  const element = $(`#${name}-branch`);
  element.dataset.status = status;
  element.querySelector('.branch-detail').textContent = detail;
  const branch = branches[name];
  element.dataset.mode = jobMode(branch.mode);
  if(branch.mode==='appearance' && branch.jobId) { $('#style-state').textContent=`古风：${detail}`; $('#style-state').title=`古风任务 ${branch.jobId}`; }
  const count = branch.metadata?.parameters?.input_views;
  element.querySelector('strong').textContent = name==='original' && branch.mode==='appearance' ? '古风场景' : name==='original' ? '原画场景' : '写实场景';
  element.querySelector('.branch-mode').textContent = branch.mode==='appearance' ? '共享几何 · 古风外观' : branch.mode === 'multiview'
    ? `多图重建${Number.isSafeInteger(count) && count > 0 ? ` · 输入 ${count} 张` : ''}`
    : branch.jobId ? `单图重建 · ${generationModeLabel(branch.trajectory)}` : '';
  updateRetryDownload();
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

async function switchScene(name, preserveView = false) {
  if (!Object.hasOwn(branches, name)) return;
  activeBranch = name;
  if(shared && viewer?.getAppearanceHash()===shared.baseHash) {
    viewer.setAppearanceBase(name==='original'?1:0);
    tabs.forEach(t=>{t.classList.toggle('active',t.dataset.branch===name);t.setAttribute('aria-selected',String(t.dataset.branch===name));});
    $('#viewer-status').textContent='已切换外观 · 区域已清空';
    return;
  }
  updateRetryDownload();
  const version = ++selectionVersion;
  const previousView=preserveView && viewer?.getViewState().ready ? viewer.getViewState() : null;
  viewer?.disposeScene();
  tabs.forEach((tab) => {
    const selected = tab.dataset.branch === name;
    tab.classList.toggle('active', selected);
    tab.setAttribute('aria-selected', String(selected));
  });
  const branch = branches[name];
  if (!branch.scene) {
    const messages = { failed: '后台生成失败，请查看左侧状态', interrupted: '下载已中断，可点击重新下载', unavailable: '任务或资产暂不可用，请查看左侧状态' };
    setEmpty(messages[branch.status] || '生成完成后，在这里探索场景',
      { failed: '后台生成失败', interrupted: '连接中断，可重新下载', unavailable: '任务读取未完成' }[branch.status] || '等待生成场景');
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
        const ms = value => value == null ? '不可用' : `${value.toFixed(1)} ms`;
        $('#viewer-performance').title = `${stats.graphics.renderer}\nCPU 提交 ${ms(stats.frameCpuMs)} · GPU ${ms(stats.frameGpuMs)} · 排序 ${ms(stats.sortWorkerRoundTripMs)}\nDPR ${stats.policy.effectivePixelRatio.toFixed(2)} · LoD ${stats.policy.lodEnabled?'开':'关'} · 场景 ${stats.residentScenes} · 区域 ${stats.crossingRegions}`;
      } });
    }
    if (!await viewer.loadScene(branch.scene, branch.metadata, branch.metadataWarning, branch.dual) || version !== selectionVersion) return;
    if(previousView) viewer.restoreView(previousView);
    if(branch.dual) {
      viewer.setAppearanceBase(name==='original'?1:0);
      viewer.setCrossing($('#crossing-enabled').checked);
      viewer.setRadiusFraction(Number($('#crossing-radius').value));
    }
    sceneEmpty.hidden = true;
    canvasContainer.classList.add('visible');
    viewer.resizeViewer();
    viewerLabel.hidden = false;
    resetButton.disabled = false;
    demoButton.disabled = false;
    const { warning } = viewer.getViewState();
    cameraNotice.textContent = warning;
    cameraNotice.hidden = !warning;
    $('#viewer-status').textContent = name === 'original' ? branch.mode==='appearance' ? '古风场景 · 可交互' : '原画场景 · 可交互' : '写实场景 · 可交互';
  } catch (error) {
    if (version === selectionVersion) setEmpty(`场景加载失败：${error.message}。资产已保留，可再次选择场景`, '查看器加载失败');
  }
}

function resetResults() {
  styleController?.abort(); styleController=null; styleBusy=false;
  shared=null; photoJobId=null;
  controller?.abort();
  controller = null;
  generationBusy = false;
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
    updateBranchStatus(name, 'idle', image ? '准备就绪' : '等待生成');
  }
  void switchScene('original');
  updateGenerationControls();
}

function handleImageSelect(file) {
  if (uploads.selectSingle(file)) resetResults();
}

function rememberJob(name, id) {
  branches[name].jobId = validateJobId(id);
  if (!saveJob(storage, name, id, branches[name])) downloadMessage.textContent = '浏览器无法保存当前任务';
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
  const saved = readJobDetails(storage)[name];
  const branch = branches[name] = { ...(sameJob ? previous : saved?.jobId === jobId ? saved : {}), jobId, request, reading: true };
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
      branch.mode = jobMode(result.mode);
      if(result.mode==='appearance' && result.source_job_id) photoJobId=validateJobId(result.source_job_id);
      if(name==='realistic' && result.mode!=='appearance') photoJobId=jobId;
      rememberJob(name, jobId);
      if (result.status === 'queued') updateBranchStatus(name, 'running', '排队中；单 GPU 串行处理，后台任务继续');
      else if (result.status === 'running') updateBranchStatus(name, 'running', stageNames[result.stage] || '正在生成');
    } });
    if (!current()) return;
    branch.serverCompleted=true;
    if (!branch.scene) {
      const dual = result.mode==='appearance' ? await downloadAppearance(jobId,result.assets,signal) : null;
      const assets = dual ? {scene:dual.scene, metadata:await getSceneMetadata(jobId,result.assets.metadata,signal)} : await downloadSceneAssets(jobId, result.assets, signal, {
        onRetry, onProgress: (progress) => { if (current()) updateTransfer(name, progress); },
        onComplete: (metrics) => { if (current()) branch.downloadMetrics = metrics; },
      });
      if (!current()) return;
      Object.assign(branch, assets);
      if(dual) { branch.dual=dual; branch.scene=dual.scene; viewer?.updateAppearance(dual); shared=dual; }
      if (branch.mode !== 'multiview' && branch.metadata?.parameters?.trajectory === 'lookback') branch.trajectory = 'lookback';
      rememberJob(name, jobId);
    }
    branch.reading = false;
    updateBranchStatus(name, 'completed', '资产已下载；可选择场景查看');
    if (activeBranch === name) await switchScene(name);
  } catch (error) {
    if (branches[name] !== branch) return;
    branch.reading = false;
    if (signal.aborted) updateBranchStatus(name, 'interrupted', '下载已中断，可重新下载');
    else if (error.code === 'BACKEND_FAILED') updateBranchStatus(name, 'failed', `后台生成失败：${error.message}`);
    else updateBranchStatus(name, error.retryable ? 'interrupted' : 'unavailable', error.message);
    if (activeBranch === name && !branch.scene) void switchScene(name);
  } finally {
    if (branches[name] === branch) { branch.reading = false; updateBranchStatus(name, branch.status, $(`#${name}-branch .branch-detail`).textContent); }
  }
}

async function restoreJobs(jobs) {
  for (const id of Object.values(jobs)) validateJobId(id);
  if (!Object.keys(jobs).length) return;
  // Stop any old upload/realistic/generation continuation before starting this GET-only operation.
  controller?.abort();
  controller = null;
  generationBusy = false;
  updateGenerationControls();
  downloadMessage.textContent = '';
  const url = new URL(location.href);
  for (const name of branchNames) {
    if (jobs[name]) url.searchParams.set(`${name}_job`, jobs[name]);
    else url.searchParams.delete(`${name}_job`);
  }
  history.replaceState(null, '', url);
  void switchScene(jobs.original ? 'original' : 'realistic');
  await Promise.all(branchNames.filter((name) => jobs[name]).map((name) => readBranch(name, jobs[name])));
}

async function runSceneBranch(source, name, signal, parameters) {
  Object.assign(branches[name], { mode: 'single_image', trajectory: parameters.trajectory });
  updateBranchStatus(name, 'running', '正在预处理图片');
  const processed = await preprocessImage(source, signal);
  signal.throwIfAborted();
  updateBranchStatus(name, 'running', '正在提交任务（不自动重试）');
  const job = await submitScene(processed, signal, parameters);
  signal.throwIfAborted();
  rememberJob(name, job.job_id);
  await readBranch(name, job.job_id, signal);
}

async function runMultiviewBranch(files, signal) {
  const health = await refreshServiceHealth(signal);
  validateMultiviewFiles(files, multiviewCapability(health));
  signal.throwIfAborted();
  // Replace only the original result. A previously loaded realistic scene is retained.
  const previous = branches.original;
  previous.request?.abort();
  if (previous.jobId && previous.jobId !== branches.realistic.jobId) clearDownloadCache(previous.jobId);
  branches.original = { mode: 'multiview' };
  $('#original-branch progress').hidden = true;
  $('#original-branch .transfer-detail').textContent = '';
  updateBranchStatus('original', 'running', '正在提交多图重建（不自动重试）');
  void switchScene('original');
  const job = await submitMultiview(files, signal, health);
  signal.throwIfAborted();
  rememberJob('original', job.job_id);
  await readBranch('original', job.job_id, signal);
}

async function startGeneration() {
  if (!image || generate.disabled) return;
  // Snapshot the user's explicit choice once, for both new branches only.
  const selectedMode = generationMode.value;
  const selectedGamma=Number($('#style-gamma').value);
  const selectedReconstruction = originalMode.value;
  const orderedViews = uploads.files();
  if (selectedReconstruction === 'multiview') {
    try { validateMultiviewFiles(orderedViews, multiviewCapability(serviceHealth)); }
    catch (error) { $('#input-message').textContent = error.message; return; }
    controller?.abort();
  } else resetResults();
  controller = new AbortController();
  const signal = controller.signal;
  const selectedImage = image;
  generationBusy = true;
  updateGenerationControls();
  const run = async (name, work) => {
    try { await work(); }
    catch (error) {
      if (signal.aborted) return;
      updateBranchStatus(name, error.code==='BACKEND_FAILED'?'failed':'unavailable', `请求未完成：${error.message}。不会自动重试提交，请先确认后台任务。`);
      if(selectedReconstruction==='shared' && !branches.original.jobId) {
        $('#style-state').textContent=`古风尚未提交：${error.message}`;
        updateBranchStatus('original','unavailable','古风尚未提交；请先确认写实任务状态');
      }
    }
  };
  try {
    if (selectedReconstruction==='shared') {
      await run('realistic', async()=> {
        updateBranchStatus('realistic','running','正在检查服务');
        const options=await getStyleOptions(signal);
        if(!options.enabled) throw Error('共享外观服务尚未启用');
        if(selectedGamma<(options.gamma?.min ?? .3) || selectedGamma>(options.gamma?.max ?? .95)) throw Error('古风参数超出服务范围');
        const parameters=generationParameters(selectedMode,selectedMode==='lookback'?await refreshServiceHealth(signal):serviceHealth);
        updateBranchStatus('realistic','running','正在生成写实图');
        const realistic=await generateRealisticImage(selectedImage,signal);
        signal.throwIfAborted();
        showRealisticPreview(realistic);
        updateBranchStatus('realistic','running','正在提交场景重建');
        const job=await submitScene(realistic,signal,parameters);
        const acceptedPhotoId=validateJobId(job.job_id);
        photoJobId=acceptedPhotoId; rememberJob('realistic',acceptedPhotoId);
        $('#style-state').textContent='等待写实重建完成后提交古风外观';
        updateBranchStatus('original','running','等待写实重建');
        void switchScene('realistic');
        await watchJob(acceptedPhotoId,signal,{onStatus:r=>updateBranchStatus('realistic','running',stageNames[r.stage] || r.status)});
        signal.throwIfAborted();
        branches.realistic.serverCompleted=true;
        await Promise.all([
          readBranch('realistic',acceptedPhotoId,signal),
          applyStyle(selectedImage,acceptedPhotoId,signal,selectedGamma),
        ]);
      });
      return;
    }
    if (selectedReconstruction === 'multiview') {
      await run('original', () => runMultiviewBranch(orderedViews, signal));
      return;
    }
    // Check again before ANY upload/paid call if the service may have changed.
    let health = serviceHealth;
    if (selectedMode === 'lookback') {
      health = await refreshServiceHealth(signal);
    }
    const parameters = generationParameters(selectedMode, health);
    await Promise.all([
      run('original', () => runSceneBranch(selectedImage, 'original', signal, parameters)),
      run('realistic', async () => {
        updateBranchStatus('realistic', 'running', '正在生成写实图（不自动重试）');
        const realistic = await generateRealisticImage(selectedImage, signal);
        if (signal.aborted) return;
        showRealisticPreview(realistic);
        await runSceneBranch(realistic, 'realistic', signal, parameters);
      }),
    ]);
  } catch (error) {
    if (!signal.aborted) $('#input-message').textContent = `未提交任务：${error.message}`;
  } finally {
    if (!signal.aborted) {
      generationBusy = false;
      updateGenerationControls();
    }
  }
}

function showRealisticPreview(file) {
  if(realisticUrl) URL.revokeObjectURL(realisticUrl);
  realisticUrl=URL.createObjectURL(file);
  $('#realistic-image').src=realisticUrl;
  $('#realistic-preview').hidden=false;
}

async function applyStyle(painting, source, parentSignal, gamma=.75) {
  if(styleBusy) throw Error('古风任务仍在提交或处理中');
  if(!painting || !source) throw Error('古风外观缺少原画或写实源任务');
  if(!shared && source===branches.realistic.jobId && !branches.realistic.serverCompleted) { $('#style-state').textContent='请等待写实源任务完成'; return; }
  styleBusy=true;
  const request=styleController=new AbortController(); const signal=parentSignal ? AbortSignal.any([parentSignal,request.signal]) : request.signal;
  try {
    $('#style-state').textContent='正在提交古风外观';
    const job=await submitStyle(source,painting,gamma,signal);
    const id=validateJobId(job.job_id);
    Object.assign(branches.original,{jobId:id,mode:'appearance'});
    updateBranchStatus('original','running','古风任务已提交');
    saveJob(storage,'original',id,{mode:'appearance'});
    $('#style-state').title=`古风任务 ${id}`;
    $('#style-state').textContent='正在生成古风外观';
    const result=await watchJob(id,signal,{onStatus:r=>{$('#style-state').textContent=stageNames[r.stage] || ({queued:'排队中',running:'生成中',completed:'生成完成',failed:'生成失败'}[r.status] || r.status);}});
    $('#style-state').textContent='正在下载古风外观';
    const dual=await downloadAppearance(id,result.assets,signal,shared);
    const metadata=await getSceneMetadata(id,result.assets.metadata,signal);
    signal.throwIfAborted();
    const sameHash=viewer?.getAppearanceHash()===dual.baseHash;
    const attached=!sameHash && viewer ? await viewer.attachAppearance(dual) : false;
    signal.throwIfAborted();
    if(sameHash) viewer.updateAppearance(dual);
    else if(attached) {
      shared=dual;
      viewer.setCrossing($('#crossing-enabled').checked);
      viewer.setRadiusFraction(Number($('#crossing-radius').value));
      await switchScene('original');
    }
    else {
      Object.assign(branches.original,{scene:dual.scene,metadata,dual,jobId:id,mode:'appearance'});
      await switchScene('original',true);
    }
    shared=dual;
    Object.assign(branches.original,{scene:dual.scene,metadata,dual,jobId:id,mode:'appearance'});
    updateBranchStatus('original','completed','古风外观已完成');
    $('#style-state').textContent='古风外观已完成';
  } catch(e) { if(!signal.aborted) {
    $('#style-state').textContent=`古风未完成：${e.message}`;
    updateBranchStatus('original',e.code==='BACKEND_FAILED'?'failed':'unavailable',`古风未完成：${e.message}`);
  } }
  finally { if(styleController===request) styleBusy=false; }
}

$('#crossing-enabled').addEventListener('change',e=>viewer?.setCrossing(e.target.checked));
$('#crossing-radius').addEventListener('input',e=>viewer?.setRadiusFraction(Number(e.target.value)));
$('#crossing-undo').addEventListener('click',()=>viewer?.undoCrossing());
$('#crossing-clear').addEventListener('click',()=>viewer?.clearCrossing());
let gammaEdited=false;
$('#style-gamma').addEventListener('input',()=>{gammaEdited=true;});
void getStyleOptions().then(options=>{
  if(!options.enabled || !options.gamma) return;
  const input=$('#style-gamma'); input.min=options.gamma.min; input.max=options.gamma.max;
  if(!gammaEdited) input.value=options.gamma.default;
}).catch(()=>{});

input.addEventListener('change', () => {
  if (originalMode.value === 'multiview') { uploads.addFiles([...input.files]); input.value = ''; }
  else handleImageSelect(input.files[0]);
});
originalMode.addEventListener('change', () => {
  uploads.setMode(originalMode.value);
  updateGenerationControls();
});
generate.addEventListener('click', startGeneration);
generationMode.addEventListener('change', showGenerationMode);
tabs.forEach((tab) => tab.addEventListener('click', () => switchScene(tab.dataset.branch)));
resetButton.addEventListener('click', () => viewer?.resetCamera());
demoButton.addEventListener('click', () => viewer?.getViewState().playing ? viewer.stopDemo() : viewer?.startDemo());
retryDownload.addEventListener('click', () => {
  const branch = branches[activeBranch];
  if (!canRetryDownload(branch)) return;
  downloadMessage.textContent = '';
  void readBranch(activeBranch, branch.jobId);
});
window.addEventListener('pagehide', (event) => {
  styleController?.abort();
  selectionVersion += 1;
  controller?.abort();
  healthController?.abort();
  for (const name of branchNames) branches[name].request?.abort();
  viewer?.dispose();
  viewer = null;
  if (!event.persisted) uploads.dispose();
});
window.addEventListener('pageshow', (event) => {
  if (event.persisted) {
    generationBusy = false;
    updateGenerationControls();
    void switchScene(activeBranch);
    void refreshServiceHealth().catch(() => {});
  }
});
['dragenter', 'dragover'].forEach((type) => dropZone.addEventListener(type, (e) => { e.preventDefault(); dropZone.classList.add('dragging'); }));
['dragleave', 'drop'].forEach((type) => dropZone.addEventListener(type, (e) => { e.preventDefault(); dropZone.classList.remove('dragging'); }));
dropZone.addEventListener('drop', (event) => {
  if (originalMode.value === 'multiview') uploads.addFiles([...event.dataTransfer.files]);
  else handleImageSelect(event.dataTransfer.files[0]);
});

// Discovery is independent of GET-only recovery. Unknown/offline services keep
// ordinary generation available and never expose the experimental option.
void refreshServiceHealth().catch(() => {});

const initialRecovery = recoveryJobs(location.search, readJobs(storage));
if (initialRecovery.errors.length) downloadMessage.textContent = initialRecovery.errors.join('；');
else if (Object.keys(initialRecovery.jobs).length) void restoreJobs(initialRecovery.jobs).catch((error) => { downloadMessage.textContent = error.message; });
