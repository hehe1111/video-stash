/**
 * 声明式 UI 组件：接收视图模型（viewModel）做幂等渲染，不向外暴露内部 DOM 细节
 */
(function (global) {
  'use strict';

  const LuxApp = (global.LuxApp = global.LuxApp || {});
  const { h, s, spinner, iconSvg, retryButton } = LuxApp.dom;

  function setTone(el, tone) {
    el.className = tone || '';
  }

  /** 文本状态行（支持可选 loading spinner 前缀） */
  function createStatusLine(el) {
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

  /** 右侧下载进度卡片（视图模型驱动） */
  function createProgressCard(refs) {
    return {
      render(vm) {
        refs.card.style.display = vm.visible ? 'block' : 'none';
        refs.title.textContent = vm.title || '';
        refs.format.textContent = vm.formatText || '';
        refs.fill.style.width = vm.percent + '%';
        refs.pct.textContent = vm.percentText;
        refs.meta.textContent = vm.metaText || '';
      },
    };
  }

  /**
   * 声明式链接行组件
   * handlers: { onBlur(id), onInput(id), onClear(id), onDelete(id), onCancel(id), onRetry(id) }
   */
  function createRowComponent(id, handlers) {
    const rowState = { taskStatus: '', errorShown: false };
    let renderedStatus = null;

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

    const delBtn = h('button', {
      type: 'button',
      class: 'del-btn outline',
      title: '删除该输入框',
      onClick: () => handlers.onDelete(id),
    }, '删除');

    const cancelBtn = h('button', {
      type: 'button',
      class: 'cancel-btn outline',
      title: '终止该链接的下载',
      disabled: true,
      onClick: () => {
        if (rowState.taskStatus !== 'running') return;
        cancelBtn.disabled = true;
        handlers.onCancel(id);
      },
    }, '终止');

    const statusCol = h('div', { class: 'status-col', dataset: { status: '' } });
    const errEl = h('div', { class: 'link-err' });

    const root = h('div', { class: 'link-item', dataset: { rowId: id } }, [
      h('div', { class: 'link-row' }, [
        h('div', { class: 'input-box' }, [input, clearBtn]),
        delBtn,
        cancelBtn,
        statusCol,
      ]),
      errEl,
    ]);

    // 状态图标节点只在状态切换时重建（确保 spinner 动画连续不重置）
    function renderStatusCol(taskStatus) {
      cancelBtn.disabled = taskStatus !== 'running';
      if (renderedStatus === taskStatus) return;
      renderedStatus = taskStatus;
      statusCol.dataset.status = taskStatus || '';

      switch (taskStatus) {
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

    return {
      root,
      getValue: () => input.value,
      setValue: (v) => { input.value = v; },
      focus: () => input.focus(),
      remove: () => root.remove(),
      getTaskStatus: () => rowState.taskStatus,
      getErrorShown: () => rowState.errorShown,
      setTaskStatusState: (s) => { rowState.taskStatus = s; },
      setErrorFlag: (v) => { rowState.errorShown = Boolean(v); },
      render(vm) {
        if (vm.taskStatus !== undefined) rowState.taskStatus = vm.taskStatus;
        if (vm.errorText !== undefined) {
          rowState.errorShown = Boolean(vm.errorShown);
          input.style.borderColor = vm.errorText ? '#f14c4c' : '';
          errEl.textContent = vm.errorText || '';
          errEl.style.display = vm.errorText ? 'block' : 'none';
        }
        if (vm.locked !== undefined) delBtn.disabled = Boolean(vm.locked);
        renderStatusCol(rowState.taskStatus);
      },
    };
  }

  /** 列表组件：管理行组件集合，统一接收外部派生的视图模型数组 */
  function createLinkList(container, baseHandlers) {
    const rows = new Map();
    let seq = 0;

    function handleFor(action) {
      return (id) => baseHandlers[action](id, api);
    }

    const api = {
      addRow() {
        const id = 'row-' + (++seq);
        const comp = createRowComponent(id, {
          onBlur: handleFor('onBlur'),
          onInput: handleFor('onInput'),
          onClear: handleFor('onClear'),
          onDelete: handleFor('onDelete'),
          onCancel: handleFor('onCancel'),
          onRetry: handleFor('onRetry'),
        });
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
      /** 返回纯数据快照供 rules.js 纯函数计算（状态不进 DOM） */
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
      /** 更新纯状态中的 taskStatus（不直接操作 DOM，由 render 统一输出） */
      setTaskStatus(id, status) {
        const comp = rows.get(id);
        if (comp) comp.setTaskStatusState(status);
      },
      setAllTaskStatus(ids, status) {
        ids.forEach((id) => api.setTaskStatus(id, status));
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

  LuxApp.components = { createStatusLine, createProgressCard, createLinkList };
})(typeof window !== 'undefined' ? window : globalThis);
