import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { SparkRenderer, SplatMesh } from '@sparkjsdev/spark';

/** 在容器中创建 Three.js/Spark 查看器。输入 DOM 容器，返回加载、清理、重置和调整尺寸的方法。 */
export function initViewer(container) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#e8ebe5');
  const camera = new THREE.PerspectiveCamera(60, 1, 0.01, 1000);
  camera.position.set(0, 0, 1.5);
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  container.appendChild(renderer.domElement);
  const spark = new SparkRenderer({ renderer });
  scene.add(spark);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  /** 根据容器尺寸更新画布和相机。无输入，无返回值。 */
  const resize = () => {
    const { clientWidth, clientHeight } = container;
    if (!clientWidth || !clientHeight) return;
    renderer.setSize(clientWidth, clientHeight);
    camera.aspect = clientWidth / clientHeight;
    camera.updateProjectionMatrix();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(container);
  renderer.setAnimationLoop(() => { controls.update(); renderer.render(scene, camera); });
  let current = null;
  let currentUrl = null;
  let loadVersion = 0;
  /** 移除当前场景并释放其资源和临时 URL。无输入，无返回值。 */
  function disposeScene() {
    loadVersion += 1;
    if (current) { scene.remove(current); current.dispose(); current = null; }
    if (currentUrl) { URL.revokeObjectURL(currentUrl); currentUrl = null; }
  }
  /** 将相机和观察目标恢复为默认位置。无输入，无返回值。 */
  function resetCamera() {
    camera.position.set(0, 0, 1.5);
    controls.target.set(0, 0, 0);
    controls.update();
  }
  /** 加载 SPZ Blob 并替换当前场景。成功返回 true，被后续加载取代返回 false，加载失败抛出错误。 */
  async function loadScene(file) {
    disposeScene();
    const version = loadVersion;
    const url = URL.createObjectURL(file);
    const splat = new SplatMesh({ url });
    try {
      await splat.initialized;
      if (version !== loadVersion) { splat.dispose(); URL.revokeObjectURL(url); return false; }
      current = splat;
      currentUrl = url;
      scene.add(splat);
      resetCamera();
      return true;
    } catch (error) {
      splat.dispose();
      URL.revokeObjectURL(url);
      throw error;
    }
  }
  return { loadScene, disposeScene, resetCamera, resizeViewer: resize };
}
