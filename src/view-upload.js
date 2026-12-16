import { validateMultiviewFiles } from './multiview.js';

// Draft files and thumbnails never mutate submitted job/scene state.
export function createViewUpload({ onChange = () => {} } = {}) {
  const $ = (selector) => document.querySelector(selector);
  const list = $('#view-list');
  const input = $('#views-input');
  const primaryInput = $('#image-input');
  const message = $('#multiview-message');
  let items = [];
  let mode = 'single_image';
  let capability = { enabled: false, reason: '正在检查多图重建能力' };
  let draftError = '';

  const files = () => items.map((item) => item.file);
  function validationMessage() {
    try { validateMultiviewFiles(files(), capability); return ''; }
    catch (error) { return error.message; }
  }
  function render() {
    const multi = mode === 'multiview';
    $('#multiview-upload').hidden = !multi;
    primaryInput.multiple = multi;
    $('#replace-label').textContent = multi ? '添加视角 ↗' : '更换图片 ↗';
    $('#upload-empty strong').textContent = multi ? '点击上传或拖拽视角图片至此' : '点击上传或拖拽图片至此';
    $('#upload-empty > span:last-child').textContent = multi
      ? (capability.enabled ? `${capability.minImages}–${capability.maxImages} 张，合计最多 ${capability.maxTotalBytes} bytes` : capability.reason)
      : '支持 JPG、PNG，最大 10 MB';
    const first = items[0];
    const preview = $('#source-image');
    preview.hidden = !first;
    if (first) preview.src = first.url;
    else preview.removeAttribute('src');
    $('#upload-empty').hidden = Boolean(first);
    $('#replace-label').hidden = !first;
    input.disabled = !capability.enabled;
    list.replaceChildren();
    items.forEach((item, index) => {
      const row = document.createElement('li');
      row.className = 'view-item';
      row.tabIndex = -1;
      const thumbnail = document.createElement('img');
      thumbnail.src = item.url;
      thumbnail.alt = `第 ${index + 1} 张视角缩略图`;
      const copy = document.createElement('div');
      copy.className = 'view-copy';
      const label = document.createElement('strong');
      label.textContent = index === 0 ? '参考图 · 第 1 张' : `视角 · 第 ${index + 1} 张`;
      const name = document.createElement('span');
      name.textContent = item.file.name;
      name.title = item.file.name;
      copy.append(label, name);
      const actions = document.createElement('div');
      actions.className = 'view-actions';
      for (const [text, title, target] of [['↑', '上移', index - 1], ['↓', '下移', index + 1], ['删除', '删除', null]]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = text;
        button.setAttribute('aria-label', `${title}第 ${index + 1} 张视角`);
        button.disabled = target !== null && (target < 0 || target >= items.length);
        button.addEventListener('click', () => {
          if (target === null) URL.revokeObjectURL(items.splice(index, 1)[0].url);
          else [items[index], items[target]] = [items[target], items[index]];
          changed();
          const position = Math.max(0, Math.min(target ?? index, items.length - 1));
          const nextRow = list.children[position];
          const nextButton = nextRow?.querySelectorAll('button')[target === null ? 2 : target < index ? 0 : 1];
          if (nextButton && !nextButton.disabled) nextButton.focus();
          else nextRow?.focus();
        });
        actions.append(button);
      }
      row.append(thumbnail, copy, actions);
      list.append(row);
    });
    const total = items.reduce((sum, item) => sum + item.file.size, 0);
    message.textContent = draftError || validationMessage() || `${items.length} 张（含参考图），合计 ${total} / ${capability.maxTotalBytes} bytes`;
    message.dataset.error = String(Boolean(draftError || validationMessage()));
  }
  function changed() {
    draftError = '';
    $('#input-message').textContent = items[0]?.file.name || '请选择参考图';
    render();
    onChange(files());
  }
  function selectSingle(file) {
    if (!file) return false;
    if (!['image/jpeg', 'image/png'].includes(file.type) || file.size > 10 * 1024 * 1024 || !file.size) {
      $('#input-message').textContent = '请选择不超过 10 MB 的 JPG 或 PNG 图片。';
      primaryInput.value = '';
      return false;
    }
    for (const item of items) URL.revokeObjectURL(item.url);
    items = [{ file, url: URL.createObjectURL(file) }];
    changed();
    return true;
  }
  function addFiles(selected) {
    if (!selected.length) return;
    try {
      validateMultiviewFiles([...files(), ...selected], capability, { allowIncomplete: true });
      items.push(...selected.map((file) => ({ file, url: URL.createObjectURL(file) })));
      changed();
    } catch (error) { draftError = `未添加图片：${error.message}`; render(); }
  }
  input.addEventListener('change', () => { addFiles([...input.files]); input.value = ''; });
  render();
  return {
    files, validationMessage, selectSingle, addFiles,
    setMode(value) { mode = value; render(); },
    setCapability(value) { capability = value; render(); },
    dispose() { for (const item of items) URL.revokeObjectURL(item.url); },
  };
}
