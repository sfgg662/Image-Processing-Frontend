export function supportsLookback(health) {
  return health?.model === 'lyra2_dmd';
}

// Ordinary mode deliberately leaves all trajectory defaults to the server.
export function generationParameters(mode, health) {
  if (mode === 'default') return {};
  if (mode !== 'lookback') throw new Error('生成视角无效，请重新选择');
  if (!supportsLookback(health)) throw new Error('当前服务不支持大视角重建（实验），请选择普通视角');
  return { trajectory: 'lookback' };
}

export function generationModeLabel(trajectory) {
  return trajectory === 'lookback' ? '大视角重建（实验）' : '普通视角';
}
