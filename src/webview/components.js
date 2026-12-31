/**
 * 声明式 UI 组件（ES Module）：接收视图模型（viewModel）做幂等渲染
 * 队列项链接为只读展示（仅能通过上方输入框添加，填错需删除后重新添加）
 */
import { h, spinner, iconSvg, retryButton } from './dom.js';

function setTone(el, tone) {
  el.className = tone || '';
}

function envBadge(tone) {
  if (tone === 'ok') return h('span', { class: 'env-badge env-badge-ok' }, '✓');
  if (tone === 'err') return h('span', { class: 'env-badge env-badge-err' }, '✕');
  return null;
}

export function createStatusLine(el) {
  return {
    render(vm) {
      if (vm.loading) {
        el.replaceChildren(spinner(), document.createTextNode(vm.text));
        el.className = '';
      } else {
        const badge = envBadge(vm.tone);
        if (badge) {
          el.replaceChildren(badge, document.createTextNode(vm.text));
        } else {
          el.textContent = vm.text;
        }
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
 * 声明式只读任务卡片（链接只读，无输入框与清空按钮；保留 .link-item/.link-err/.del-btn/.cancel-btn/.status-col class 契约）
 */
function createRowComponent(id, seqNum, initialValue, handlers) {
  const rowState = {
    value: initialValue || '',
    taskStatus: '',
    percent: null,
    speedText: '',
    sizeText: '',
    videoTitle: '',
    formatText: '',
  };
  let renderedStatus = null;
  let cancelPending = false;
  let pausePending = false;

  const seqBadge = h('div', { class: 'idx' }, String(seqNum).padStart(2, '0'));
  const tagBadge = h('div', { class: 'tag' }, 'BV');
  const thumb = h('div', { class: 'thumb-badge', style: { background: thumbStyleFor(id) } }, [seqBadge, tagBadge]);

  const linkTextEl = h('div', { class: 'link-readonly', title: rowState.value }, rowState.value);
  const metaEl = h('div', { class: 'task-meta' });
  const fillEl = h('div', { class: 'task-fill' });
  const trackEl = h('div', { class: 'task-track' }, [fillEl]);
  const errEl = h('div', { class: 'link-err' });

  const tInfo = h('div', { class: 't-info' }, [linkTextEl, metaEl, trackEl, errEl]);

  const delBtn = h('button', {
    type: 'button',
    class: 'del-btn btn',
    title: '删除该链接（填错请删除后重新添加）',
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

  const pauseBtn = h('button', {
    type: 'button',
    class: 'pause-btn btn',
    title: '暂停下载（保留进度可继续）',
    disabled: true,
    onClick: () => {
      if (pausePending) return;
      if (rowState.taskStatus === 'paused') {
        handlers.onResume(id);
      } else if (rowState.taskStatus === 'running' || rowState.taskStatus === 'queued') {
        pausePending = true;
        pauseBtn.disabled = true;
        handlers.onPause(id);
      }
    },
  }, '暂停');

  const pctEl = h('span', { class: 'task-pct' });
  const statusCol = h('div', { class: 'status-col', dataset: { status: '' } });
  const sideEl = h('div', { class: 't-side' }, [pctEl, statusCol, pauseBtn, cancelBtn, delBtn]);

  const root = h('div', { class: 'link-item', dataset: { rowId: id } }, [
    h('div', { class: 'link-row' }, [thumb, tInfo, sideEl]),
  ]);

  function renderStatusCol(taskStatus) {
    // 删除按钮按行独立控制：只有该行正在下载中或排队中才禁删；已暂停/已完成/失败/已终止随时可删
    delBtn.disabled = taskStatus === 'running' || taskStatus === 'queued';
    if (taskStatus === 'paused' || (taskStatus !== 'running' && taskStatus !== 'queued')) pausePending = false;

    // 暂停/继续按钮按状态切换文字与可用性
    pauseBtn.textContent = taskStatus === 'paused' ? '继续' : '暂停';
    pauseBtn.title = taskStatus === 'paused' ? '继续下载（断点续传）' : '暂停下载（保留进度可继续）';
    pauseBtn.classList.toggle('is-resume', taskStatus === 'paused');
    pauseBtn.disabled = (taskStatus !== 'running' && taskStatus !== 'queued' && taskStatus !== 'paused') || pausePending;

    if (renderedStatus !== taskStatus) {
      renderedStatus = taskStatus;
      statusCol.dataset.status = taskStatus || '';
      root.classList.toggle('running', taskStatus === 'running');
      root.classList.toggle('queued', taskStatus === 'queued');
      root.classList.toggle('paused', taskStatus === 'paused');

      if (taskStatus !== 'running' && taskStatus !== 'queued') cancelPending = false;

      switch (taskStatus) {
        case 'paused':
          statusCol.replaceChildren(iconSvg('pause'));
          break;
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
    cancelBtn.disabled = (taskStatus !== 'running' && taskStatus !== 'queued') || cancelPending;
  }

  renderStatusCol('');

  function renderMetaAndProgress() {
    const st = rowState.taskStatus;
    pctEl.className = 'task-pct' + (st === 'queued' ? ' is-queued' : st === 'paused' ? ' is-paused' : '');

    if (st === 'paused') {
      fillEl.style.width = (typeof rowState.percent === 'number' ? Math.min(100, Math.max(0, rowState.percent)) : 0) + '%';
      pctEl.textContent = '已暂停';
      tagBadge.textContent = '暂停';
      metaEl.replaceChildren(
        h('span', { style: { color: '#fbbf24' }, text: '⏸ 已暂停（进度已保存，点击「继续」断点续传）' + (rowState.sizeText ? ' · ' + rowState.sizeText : '') })
      );
      return;
    }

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
    // 标题解析出来后，下载中及下载完成后均保持显示
    if (rowState.videoTitle) {
      metaEl.appendChild(h('span', { style: { color: '#adbac7', fontWeight: 500 }, text: rowState.videoTitle }));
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
    getValue: () => rowState.value,
    getSnapshot: () => ({
      id,
      url: rowState.value,
      taskStatus: rowState.taskStatus,
      percent: rowState.percent,
      sizeText: rowState.sizeText,
    }),
    remove: () => root.remove(),
    getTaskStatus: () => rowState.taskStatus,
    setTaskStatusState: (s) => { rowState.taskStatus = s; },
    updateTaskInfo(patch) {
      for (const [k, v] of Object.entries(patch || {})) {
        if (v !== undefined) rowState[k] = v;
      }
    },
    render(vm) {
      if (vm.taskStatus !== undefined) {
        if (rowState.taskStatus === 'running' && vm.taskStatus !== 'running') cancelPending = false;
        if (vm.taskStatus === 'running' && rowState.taskStatus !== 'running') rowState.percent = 0;
        rowState.taskStatus = vm.taskStatus;
      }
      if (vm.errorText !== undefined) {
        linkTextEl.classList.toggle('has-err', Boolean(vm.errorText));
        errEl.textContent = vm.errorText || '';
        errEl.style.display = vm.errorText ? 'block' : 'none';
      }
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
      const comp = createRowComponent(id, seq, initialValue, {
        onDelete: handleFor('onDelete'),
        onCancel: handleFor('onCancel'),
        onPause: handleFor('onPause'),
        onResume: handleFor('onResume'),
        onRetry: handleFor('onRetry'),
      });
      rows.set(id, comp);
      container.appendChild(comp.root);
      return id;
    },
    /** 从持久化快照恢复行：保留原行 id；后端仍在跑的任务用后端真实状态，否则未完成的映射为 paused 待续传 */
    restoreRows(snapshotItems, backendTaskStates = {}) {
      snapshotItems.forEach((it, idx) => {
        const id = String(it.id || ('restored-' + (seq + 1)));
        const num = parseInt(id.replace(/\D/g, ''), 10);
        if (!Number.isNaN(num) && num > seq) seq = num;
        const comp = createRowComponent(id, seq, it.url, {
          onDelete: handleFor('onDelete'),
          onCancel: handleFor('onCancel'),
          onPause: handleFor('onPause'),
          onResume: handleFor('onResume'),
          onRetry: handleFor('onRetry'),
        });
        rows.set(id, comp);
        container.appendChild(comp.root);

        let st = it.taskStatus || '';
        if (backendTaskStates[id]) {
          st = backendTaskStates[id];
        } else if (st === 'running' || st === 'queued') {
          st = 'paused';
        }
        comp.setTaskStatusState(st);
        comp.updateTaskInfo({ percent: it.percent, sizeText: it.sizeText || '' });
        void idx;
      });
    },
    getSnapshot() {
      return Array.from(rows.values()).map((comp) => comp.getSnapshot());
    },
    removeRow(id) {
      const comp = rows.get(id);
      if (comp) {
        comp.remove();
        rows.delete(id);
      }
    },
    clear() {
      rows.forEach((comp) => comp.remove());
      rows.clear();
    },
    getRowsData() {
      return Array.from(rows.entries()).map(([id, comp]) => ({
        id,
        value: comp.getValue(),
        taskStatus: comp.getTaskStatus(),
      }));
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
  };
  return api;
}
