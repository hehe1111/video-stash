/**
 * 声明式 UI 组件（ES Module）：接收视图模型（viewModel）做幂等渲染
 */
import { h, spinner, iconSvg, retryButton } from './dom.js';

function setTone(el, tone) {
  el.className = tone || '';
}

export function createStatusLine(el) {
  return {
    render(vm) {
      if (vm.loading) {
        el.replaceChildren(spinner(), document.createTextNode(vm.text));
        el.className = '';
      } else {
        el.textContent = vm.text;
        setTone(el, vm.tone || '');
      }
    },
  };
}

const THUMB_GRADIENTS = [
  'linear-gradient(135deg, #1d4ed8, #1e3a8a 60%, #fb7299 160%)',
  'linear-gradient(135deg, #0f766e, #14b8a6 65%, #a7f3d0 150%)',
  'linear-gradient(135deg, #7c3aed, #4338ca 70%, #38bdf8 150%)',
  'linear-gradient(135deg, #be185d, #7c3aed 120%)',
];

function thumbStyleFor(id) {
  const num = parseInt(String(id).replace(/\D/g, ''), 10) || 0;
  return THUMB_GRADIENTS[(num - 1 + THUMB_GRADIENTS.length) % THUMB_GRADIENTS.length] || THUMB_GRADIENTS[0];
}

/**
 * 声明式任务卡片（保留 .link-item/.link-input/.clear-btn/.del-btn/.cancel-btn/.status-col/.link-err class 契约）
 */
function createRowComponent(id, seqNum, handlers) {
  const rowState = {
    taskStatus: '',
    errorShown: false,
    percent: null,
    speedText: '',
    sizeText: '',
    videoTitle: '',
    formatText: '',
  };
  let renderedStatus = null;
  let cancelPending = false;

  const seqBadge = h('div', { class: 'idx' }, String(seqNum).padStart(2, '0'));
  const tagBadge = h('div', { class: 'tag' }, 'BV');
  const thumb = h('div', { class: 'thumb-badge', style: { background: thumbStyleFor(id) } }, [seqBadge, tagBadge]);

  const input = h('input', {
    type: 'text',
    class: 'link-input',
    placeholder: '粘贴 B 站视频链接（BV / av / b23.tv）',
    onInput: () => handlers.onInput(id),
    onBlur: () => handlers.onBlur(id),
  });

  const clearBtn = h('button', {
    type: 'button',
    class: 'clear-btn',
    title: '清空',
    onClick: () => handlers.onClear(id),
  }, '✕');

  const metaEl = h('div', { class: 'task-meta' });
  const fillEl = h('div', { class: 'task-fill' });
  const trackEl = h('div', { class: 'task-track' }, [fillEl]);
  const errEl = h('div', { class: 'link-err' });

  const tInfo = h('div', { class: 't-info' }, [
    h('div', { class: 'input-box' }, [input, clearBtn]),
    metaEl,
    trackEl,
    errEl,
  ]);

  const delBtn = h('button', {
    type: 'button',
    class: 'del-btn btn',
    title: '删除该输入框',
    onClick: () => handlers.onDelete(id),
  }, '删除');

  const cancelBtn = h('button', {
    type: 'button',
    class: 'cancel-btn btn',
    title: '终止该链接的下载',
    disabled: true,
    onClick: () => {
      if ((rowState.taskStatus !== 'running' && rowState.taskStatus !== 'queued') || cancelPending) return;
      cancelPending = true;
      cancelBtn.disabled = true;
      handlers.onCancel(id);
    },
  }, '终止');

  const pctEl = h('span', { class: 'task-pct' });
  const statusCol = h('div', { class: 'status-col', dataset: { status: '' } });
  const sideEl = h('div', { class: 't-side' }, [pctEl, statusCol, cancelBtn, delBtn]);

  const root = h('div', { class: 'link-item', dataset: { rowId: id } }, [
    h('div', { class: 'link-row' }, [thumb, tInfo, sideEl]),
  ]);

  function renderStatusCol(taskStatus) {
    cancelBtn.disabled = taskStatus !== 'running' && taskStatus !== 'queued' || cancelPending;
    if (renderedStatus === taskStatus) return;
    renderedStatus = taskStatus;
    statusCol.dataset.status = taskStatus || '';
    root.classList.toggle('running', taskStatus === 'running');
    root.classList.toggle('queued', taskStatus === 'queued');

    if (taskStatus !== 'running' && taskStatus !== 'queued') cancelPending = false;
    cancelBtn.disabled = (taskStatus !== 'running' && taskStatus !== 'queued') || cancelPending;

    switch (taskStatus) {
      case 'queued':
        statusCol.replaceChildren(iconSvg('clock'));
        break;
      case 'running':
        statusCol.replaceChildren(spinner({ title: '下载中', style: { marginRight: '0', width: '16px', height: '16px', borderWidth: '2.5px' } }));
        break;
      case 'done':
        statusCol.replaceChildren(iconSvg('ok'));
        break;
      case 'cancelled':
        statusCol.replaceChildren(iconSvg('cancel'), retryButton(() => handlers.onRetry(id)));
        break;
      case 'error':
        statusCol.replaceChildren(iconSvg('fail'), retryButton(() => handlers.onRetry(id)));
        break;
      default:
        statusCol.replaceChildren();
    }
  }

  renderStatusCol('');

  function renderMetaAndProgress() {
    const st = rowState.taskStatus;
    pctEl.className = 'task-pct' + (st === 'queued' ? ' is-queued' : '');

    if (st === 'queued') {
      fillEl.style.width = '0%';
      pctEl.textContent = '排队中';
      tagBadge.textContent = '等待';
      metaEl.replaceChildren(h('span', { text: '排队中 · 等待前面的任务下载完成（串行队列）' }));
      return;
    }

    fillEl.style.width = typeof rowState.percent === 'number' ? Math.min(100, Math.max(0, rowState.percent)) + '%' : '0%';
    pctEl.textContent = typeof rowState.percent === 'number' && st === 'running'
      ? (Math.round(rowState.percent * 10) / 10) + '%'
      : '';

    tagBadge.textContent = rowState.formatText && st === 'running' ? '1080P' : 'BV';
    metaEl.replaceChildren();
    if (rowState.videoTitle && st === 'running') {
      const t = h('span', { style: { color: '#adbac7', fontWeight: 500 }, text: rowState.videoTitle });
      metaEl.appendChild(t);
    } else if (st === 'running' && rowState.formatText) {
      metaEl.appendChild(h('span', { text: rowState.formatText }));
    }

    if (st === 'running') {
      if (rowState.sizeText) metaEl.appendChild(h('span', { text: rowState.sizeText }));
      if (rowState.speedText) metaEl.appendChild(h('span', { style: { color: '#38bdf8' }, text: rowState.speedText }));
      if (!rowState.sizeText && !rowState.formatText && !rowState.videoTitle) {
        metaEl.appendChild(h('span', { text: '正在解析与下载…' }));
      }
    } else if (st === 'done') {
      metaEl.appendChild(h('span', { class: 'ok', text: '✓ 已完成' + (rowState.sizeText ? ' · ' + rowState.sizeText : '') }));
    } else if (st === 'error') {
      metaEl.appendChild(h('span', { class: 'err', text: '✕ 下载失败，可点击右侧重试图标重试' }));
    } else if (st === 'cancelled') {
      metaEl.appendChild(h('span', { text: '■ 已终止下载，可点击右侧图标重试' }));
    } else {
      metaEl.appendChild(h('span', { text: '待下载 · 自动选择最高清格式' }));
    }
  }

  return {
    root,
    getValue: () => input.value,
    setValue: (v) => { input.value = v; },
    setInitialValue: (v) => { input.value = v; renderMetaAndProgress(); },
    focus: () => input.focus(),
    remove: () => root.remove(),
    getTaskStatus: () => rowState.taskStatus,
    getErrorShown: () => rowState.errorShown,
    setTaskStatusState: (s) => { rowState.taskStatus = s; },
    setErrorFlag: (v) => { rowState.errorShown = Boolean(v); },
    updateTaskInfo(patch) {
      for (const [k, v] of Object.entries(patch || {})) {
        if (v !== undefined) rowState[k] = v;
      }
      if (patch && patch.taskStatus && patch.taskStatus !== 'running') {
        if (patch.percent !== undefined || patch.taskStatus === 'done') {
          rowState.percent = patch.taskStatus === 'done' ? 100 : rowState.percent;
        }
      }
    },
    render(vm) {
      if (vm.taskStatus !== undefined) {
        if (rowState.taskStatus === 'running' && vm.taskStatus !== 'running') cancelPending = false;
        if (vm.taskStatus === 'running' && rowState.taskStatus !== 'running') rowState.percent = 0;
        rowState.taskStatus = vm.taskStatus;
      }
      if (vm.errorText !== undefined) {
        rowState.errorShown = Boolean(vm.errorShown);
        input.style.borderColor = vm.errorText ? 'rgba(248,113,113,0.8)' : '';
        errEl.textContent = vm.errorText || '';
        errEl.style.display = vm.errorText ? 'block' : 'none';
      }
      if (vm.locked !== undefined) delBtn.disabled = Boolean(vm.locked);
      renderStatusCol(rowState.taskStatus);
      renderMetaAndProgress();
    },
  };
}

export function createLinkList(container, baseHandlers) {
  const rows = new Map();
  let seq = 0;

  function handleFor(action) {
    return (id) => baseHandlers[action](id, api);
  }

  const api = {
    addRow(initialValue = '') {
      const id = 'row-' + (++seq);
      const comp = createRowComponent(id, seq, {
        onBlur: handleFor('onBlur'),
        onInput: handleFor('onInput'),
        onClear: handleFor('onClear'),
        onDelete: handleFor('onDelete'),
        onCancel: handleFor('onCancel'),
        onRetry: handleFor('onRetry'),
      });
      if (initialValue) comp.setInitialValue(initialValue);
      rows.set(id, comp);
      container.appendChild(comp.root);
      comp.focus();
      return id;
    },
    removeRow(id) {
      const comp = rows.get(id);
      if (comp) {
        comp.remove();
        rows.delete(id);
      }
    },
    getRowsData() {
      return Array.from(rows.entries()).map(([id, comp]) => ({
        id,
        value: comp.getValue(),
        errorShown: comp.getErrorShown(),
        taskStatus: comp.getTaskStatus(),
      }));
    },
    setErrorShownFlag(id, shown) {
      const comp = rows.get(id);
      if (comp) comp.setErrorFlag(shown);
    },
    setTaskStatus(id, status) {
      const comp = rows.get(id);
      if (comp) comp.setTaskStatusState(status);
    },
    updateTaskInfo(id, patch) {
      const comp = rows.get(id);
      if (comp) comp.updateTaskInfo(patch);
    },
    renderViews(views) {
      for (const view of views) {
        const comp = rows.get(view.id);
        if (!comp) continue;
        comp.render(view);
      }
    },
    getRowIds() {
      return Array.from(rows.keys());
    },
    getInputValue(id) {
      const comp = rows.get(id);
      return comp ? comp.getValue() : '';
    },
    setInputValue(id, value) {
      const comp = rows.get(id);
      if (comp) comp.setValue(value);
    },
    focusRow(id) {
      const comp = rows.get(id);
      if (comp) comp.focus();
    },
  };
  return api;
}
