export function multiviewCapability(health) {
  const value = health?.capabilities?.multiview;
  if (value?.enabled !== true) return { enabled: false, reason: '服务尚不支持多图重建' };
  const { min_images: minImages, max_images: maxImages, max_total_upload_bytes: maxTotalBytes } = value;
  if (![minImages, maxImages, maxTotalBytes].every(Number.isSafeInteger)
    || minImages < 1 || maxImages < minImages || maxTotalBytes < 1) {
    return { enabled: false, reason: '服务未提供有效的多图上传限制，请稍后重试' };
  }
  return { enabled: true, minImages, maxImages, maxTotalBytes };
}

export function validateMultiviewFiles(files, capability, { allowIncomplete = false } = {}) {
  if (!capability?.enabled) throw new Error(capability?.reason || '服务尚不支持多图重建');
  if (!Array.isArray(files) || (!allowIncomplete && files.length < capability.minImages)
    || files.length > capability.maxImages) {
    throw new Error(`需要 ${capability.minImages}–${capability.maxImages} 张图片（参考图计入总数），当前 ${files?.length || 0} 张`);
  }
  let totalBytes = 0;
  for (const file of files) {
    if (!['image/jpeg', 'image/png'].includes(file?.type)) throw new Error('每个视角须为独立的 JPEG 或 PNG 文件');
    if (!Number.isSafeInteger(file.size) || file.size < 1) throw new Error('图片文件为空或大小无效，请重新选择');
    totalBytes += file.size;
    if (!Number.isSafeInteger(totalBytes)) throw new Error('图片合计大小无效');
  }
  if (totalBytes > capability.maxTotalBytes) {
    throw new Error(`图片合计 ${totalBytes} bytes，超过服务上限 ${capability.maxTotalBytes} bytes，请减少或压缩图片`);
  }
  return { count: files.length, totalBytes };
}
