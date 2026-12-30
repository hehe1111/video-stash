const vscode = acquireVsCodeApi();
  const $ = (id) => document.getElementById(id);

  // 左右分栏拖拽（左栏默认 380px，最小 280px，记住用户拖好的宽度）
  const MIN_LEFT = 580;
  const DEFAULT_LEFT = 580;
  const leftCol = document.querySelector('.left-col');
  const divider = $('divider');
  const initialW = (window.__INIT_STATE__ && window.__INIT_STATE__.leftWidth) || DEFAULT_LEFT;
  let currentLeftW = Math.max(MIN_LEFT, initialW);

  const applyLeftWidth = (w) => {
    leftCol.style.flex = '0 0 ' + w + 'px';
    divider.title = '左栏宽度: ' + w + 'px（拖拽调整）';
    $('widthTip').textContent = w + 'px';
  };
  applyLeftWidth(currentLeftW);

  divider.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = leftCol.getBoundingClientRect().width;
    divider.classList.add('dragging');
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';

    const onMove = (ev) => {
      const maxLeft = Math.max(MIN_LEFT, window.innerWidth - 420);
      currentLeftW = Math.min(maxLeft, Math.max(MIN_LEFT, Math.round(startW + (ev.clientX - startX))));
      applyLeftWidth(currentLeftW);
      // 拖拽时读取真实渲染宽度回显，确保所见即所得
      const actualW = Math.round(leftCol.getBoundingClientRect().width);
      divider.title = '左栏宽度: ' + actualW + 'px（拖拽调整）';
      $('widthTip').textContent = actualW + 'px';
    };
    const onUp = () => {
      divider.classList.remove('dragging');
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      vscode.setState({ leftWidth: currentLeftW });
      vscode.postMessage({ type: 'saveLeftWidth', width: currentLeftW });
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  });

  // Tab 切换，默认打开第一个「自动抓取 Cookie」
  const tabBtns = document.querySelectorAll('.tab-btn');
  tabBtns.forEach((btn) => {
    btn.onclick = () => {
      tabBtns.forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      $('panel-' + btn.dataset.tab).classList.add('active');
    };
  });

  $('launchCdp').onclick = () => vscode.postMessage({ type: 'launchCdp' });
  $('fetchNow').onclick = () => vscode.postMessage({ type: 'fetchNow' });
  $('importFile').onclick = () => vscode.postMessage({ type: 'importCookieFile' });
  $('stopPoll').onclick = () => vscode.postMessage({ type: 'stopPoll' });
  $('openBili') && ($('openBili').onclick = () => vscode.postMessage({ type: 'openBilibili' }));

  // 手动粘贴：输入/粘贴停止 0.8 秒后自动保存并验证
  let pasteTimer = null;
  $('cookieInput').addEventListener('input', () => {
    clearTimeout(pasteTimer);
    pasteTimer = setTimeout(() => {
      const cookie = $('cookieInput').value.trim();
      if (cookie.length > 20 && cookie.includes('=')) {
        $('verifyResult').textContent = '正在验证粘贴的 Cookie…';
        vscode.postMessage({ type: 'saveAndVerify', cookie });
      }
    }, 800);
  });
  $('verifySaved').onclick = () => vscode.postMessage({ type: 'verifySaved' });
  $('copyLux').onclick = () => vscode.postMessage({ type: 'copyLux' });
  $('clearCookie').onclick = () => vscode.postMessage({ type: 'clear' });

  window.addEventListener('message', (e) => {
    const msg = e.data;
    if (msg.type === 'summary') {
      $('status').textContent = msg.summary.saved
        ? JSON.stringify(msg.summary, null, 2)
        : '尚未保存 Cookie';
      $('stSaved').textContent = msg.summary.saved ? 'Cookie 状态：✅ 已保存' : 'Cookie 状态：❌ 未保存';
      $('stSaved').className = msg.summary.saved ? 'ok' : '';
      // Cookie 未拿到前，下半区下载表单整体禁用
      $('cookieGate').disabled = !msg.summary.saved;
      if (!msg.verify || !msg.verify.tested) {
        $('stVerify').textContent = '验证状态：⭕ 尚未测试';
        $('stVerify').className = '';
      } else {
        $('stVerify').textContent = msg.verify.ok
          ? '验证状态：✅ 已测过（登录有效' + (msg.verify.uname ? '：' + msg.verify.uname : '') + '）'
          : '验证状态：⚠️ 已测过（验证未通过）';
        $('stVerify').className = msg.verify.ok ? 'ok' : 'err';
      }
    } else if (msg.type === 'cdpStatus') {
      const el = $('cdpStatus');
      el.textContent = 'CDP 状态：' + msg.text;
      el.className = msg.ok ? 'ok' : '';
    } else if (msg.type === 'dirSelected') {
      $('dirPathInput').value = msg.dir;
      onDirChanged();
    } else if (msg.type === 'downloadStart') {
      isDownloading = true;
      $('dlLogFold').open = true;
      $('luxLog').textContent = '';
      $('dlProgressCard').style.display = 'block';
      $('dlProgTitle').textContent = '准备下载…（共 ' + (msg.totalCount || 1) + ' 个任务）';
      $('dlProgFormat').textContent = '';
      $('dlProgFill').style.width = '0%';
      $('dlProgPct').textContent = '0%';
      $('dlProgMeta').textContent = '';
      refreshDownloadState();
    } else if (msg.type === 'downloadFormat') {
      $('dlProgFormat').textContent = msg.formatText || '';
    } else if (msg.type === 'downloadUpdate') {
      // 文本日志整体替换（后端已做 \r 原地覆盖合并），不再追加乱行
      $('luxLog').textContent = msg.logText || '';
      $('dlProgTitle').textContent = msg.videoTitle ? msg.taskLabel + '：' + msg.videoTitle : msg.taskLabel;
      if (typeof msg.percent === 'number') {
        $('dlProgFill').style.width = msg.percent + '%';
        $('dlProgPct').textContent = (Math.round(msg.percent * 10) / 10) + '%';
      }
      const meta = [];
      if (msg.sizeText) meta.push(msg.sizeText);
      if (msg.speedText) meta.push('速度: ' + msg.speedText);
      $('dlProgMeta').textContent = meta.join('   ·   ');
    } else if (msg.type === 'downloadEnd') {
      isDownloading = false;
      isTaskBusy = false;
      $('dlProgMeta').textContent = '本批任务结束：成功 ' + (msg.successCount || 0) + ' 个，失败 ' + (msg.failCount || 0) + ' 个' + (msg.cancelCount ? '，已终止 ' + msg.cancelCount + ' 个' : '');
      applyLockState();
    } else if (msg.type === 'envChecking') {
      $('stGo').innerHTML = '<span class="spinner"></span>Go 环境：正在重新检测…';
      $('stLux').innerHTML = '<span class="spinner"></span>Lux 工具：正在重新检测…';
      $('stGo').className = '';
      $('stLux').className = '';
      $('recheckSpin').style.display = 'inline-block';
      $('recheckLabel').textContent = '检测中…';
      $('recheckEnvBtn').disabled = true;
    } else if (msg.type === 'dirChoosing') {
      isChoosingDir = true;
      applyLockState();
      $('dirSpin').style.display = 'inline-block';
      $('chooseDirLabel').textContent = '正在打开…';
    } else if (msg.type === 'dirChooseDone') {
      isChoosingDir = false;
      applyLockState();
      $('dirSpin').style.display = 'none';
      $('chooseDirLabel').textContent = '选择保存目录';
      if (msg.message) postCdpStatusLocal(msg.message, Boolean(msg.ok));
    } else if (msg.type === 'downloadBusyState') {
      isTaskBusy = Boolean(msg.busy);
      applyLockState();
    } else if (msg.type === 'envStatus') {
      const env = msg.env || {};
      $('recheckSpin').style.display = 'none';
      $('recheckLabel').textContent = '重新检测';
      $('recheckEnvBtn').disabled = false;
      envOk = Boolean(env.goInstalled && env.luxInstalled);
      $('stGo').textContent = env.goInstalled ? 'Go 环境：✅ 已安装（' + (env.goVersion || '') + '）' : 'Go 环境：❌ 未安装（下载功能需要先安装 Go）';
      $('stGo').className = env.goInstalled ? 'ok' : 'err';
      $('stLux').textContent = env.luxInstalled ? 'Lux 工具：✅ 已安装（' + (env.luxVersion || '') + '）' : 'Lux 工具：❌ 未安装';
      $('stLux').className = env.luxInstalled ? 'ok' : 'err';
      refreshDownloadState();
    } else if (msg.type === 'itemStatus') {
      setItemStatus(msg.id, msg.status, msg.percent);
    } else if (msg.type === 'verifyResult') {
      const el = $('verifyResult');
      if (msg.error) {
        el.textContent = msg.error;
        el.className = 'err';
      } else {
        const d = msg.data;
        const ok = d.code === 0 && d.data && d.data.isLogin;
        el.className = ok ? 'ok' : 'err';
        el.textContent = (ok ? '✅ 登录有效！用户: ' + d.data.uname + ' (mid=' + d.data.mid + ')\\n' : '❌ 未登录或 Cookie 无效\\n') + JSON.stringify(d, null, 2).slice(0, 1500);
      }
    }
  });

  // ---------- 视频下载表单逻辑 ----------
  let isDownloading = false;
  let isTaskBusy = false;
  let isChoosingDir = false;
  let envOk = Boolean(window.__INIT_STATE__ && window.__INIT_STATE__.envOk);

  // 下载进行中（含批量与单条重试）：锁定选目录按钮、目录输入框、增加链接按钮、删除按钮
  function applyLockState() {
    const locked = isDownloading || isTaskBusy;
    $('chooseDir').disabled = locked || isChoosingDir;
    $('dirPathInput').disabled = locked;
    $('addLinkBtn').disabled = locked;
    document.querySelectorAll('.del-btn').forEach((b) => { b.disabled = locked; });
    refreshDownloadState();
  }

  $('recheckEnvBtn').addEventListener('click', () => {
    envOk = false;
    refreshDownloadState();
    vscode.postMessage({ type: 'recheckEnv' });
    // 立即本地先显示 loading，不等后端往返
    $('stGo').innerHTML = '<span class="spinner"></span>Go 环境：正在重新检测…';
    $('stLux').innerHTML = '<span class="spinner"></span>Lux 工具：正在重新检测…';
    $('stGo').className = '';
    $('stLux').className = '';
    $('recheckSpin').style.display = 'inline-block';
    $('recheckLabel').textContent = '检测中…';
    $('recheckEnvBtn').disabled = true;
  });

  function isValidBiliUrl(val) {
    const v = (val || '').trim();
    if (!v) return false;
    try {
      const u = new URL(v);
      const host = u.hostname.toLowerCase();
      if (host === 'www.bilibili.com' || host === 'bilibili.com') {
        return /^\/video\/(BV[0-9A-Za-z]{10}|[aA][vV]\d+)(\/|$)/.test(u.pathname);
      }
      if (host === 'b23.tv') {
        return u.pathname.length > 1;
      }
      return false;
    } catch {
      return false;
    }
  }

  function normalizeLinkKey(v) {
    return (v || '').trim().replace(/\/+$/, '');
  }

  function setRowErrorText(item, errMsg) {
    const input = item.querySelector('.link-input');
    const err = item.querySelector('.link-err');
    input.style.borderColor = errMsg ? '#f14c4c' : '';
    err.textContent = errMsg || '';
    err.style.display = errMsg ? 'block' : 'none';
  }

  // 统一校验：非法链接失焦标红；重复链接从第二次出现起即时在后面的输入框提示；同步刷新下载按钮
  function validateAllItems(blurredItem) {
    const items = Array.from(document.querySelectorAll('#linksContainer .link-item'));
    const seen = new Set();
    let hasDuplicate = false;

    for (const item of items) {
      const val = item.querySelector('.link-input').value.trim();
      const key = normalizeLinkKey(val);
      const isDup = Boolean(key && seen.has(key));
      if (isDup) hasDuplicate = true;
      if (key) seen.add(key);

      let errMsg = '';
      if (isDup) {
        errMsg = '存在重复链接';
      } else if (!isValidBiliUrl(val) && (blurredItem === item || item.dataset.errShown === '1')) {
        errMsg = '非法 B 站视频链接';
      }

      setRowErrorText(item, errMsg);
      item.dataset.errShown = errMsg ? '1' : '0';
    }

    const inputs = items.map((it) => it.querySelector('.link-input'));
    const canDownload = envOk && !isDownloading && !isTaskBusy && inputs.length > 0 && !hasDuplicate && inputs.every((inp) => isValidBiliUrl(inp.value));
    $('downloadBtn').disabled = !canDownload;
  }

  function refreshDownloadState() {
    validateAllItems(null);
  }

  const SVG_OK = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="#3fb950" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" title="下载完成"><path d="M2.5 8.5l3.5 3.5L13.5 4"/></svg>';
  const SVG_FAIL = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="#f14c4c" stroke-width="2.2" stroke-linecap="round" title="下载失败"><path d="M4 4l8 8M12 4l-8 8"/></svg>';
  const SVG_CANCEL = '<svg width="14" height="14" viewBox="0 0 16 16" fill="#999" title="已终止"><rect x="3.5" y="3.5" width="9" height="9" rx="1"/></svg>';
  const SVG_RETRY = '<button type="button" class="icon-btn retry-btn" title="下载重试"><svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M13 8a5 5 0 1 1-1.4-3.5"/><path d="M13.2 2.2v3h-3"/></svg></button>';

  let rowSeq = 0;

  function setItemStatus(rowId, status, percent) {
    const item = document.querySelector('.link-item[data-row-id="' + rowId + '"]');
    if (!item) return;
    const cancelBtn = item.querySelector('.cancel-btn');
    // 「终止」按钮常显，仅下载中可点击，其余状态禁用置灰
    if (cancelBtn) {
      cancelBtn.disabled = status !== 'running';
    }
    const col = item.querySelector('.status-col');
    // 状态未变化时不重绘 DOM，避免 spinner 元素被反复重建导致 CSS 动画不断重置
    if (col.dataset.status === status) {
      return;
    }
    col.dataset.status = status;
    if (status === 'running') {
      col.innerHTML = '<span class="spinner" title="下载中" style="margin-right:0; width:16px; height:16px; border-width:2.5px"></span>';
    } else if (status === 'done') {
      col.innerHTML = SVG_OK;
    } else if (status === 'cancelled') {
      col.innerHTML = SVG_CANCEL + SVG_RETRY;
    } else if (status === 'error') {
      col.innerHTML = SVG_FAIL + SVG_RETRY;
    } else {
      col.innerHTML = '';
    }
  }

  function createLinkRow() {
    const item = document.createElement('div');
    item.className = 'link-item';
    const rowId = 'row-' + (++rowSeq);
    item.dataset.rowId = rowId;
    item.innerHTML =
      '<div class="link-row">' +
        '<div class="input-box">' +
          '<input type="text" class="link-input" placeholder="粘贴 B 站视频链接（BV / av / b23.tv）">' +
          '<button type="button" class="clear-btn" title="清空">✕</button>' +
        '</div>' +
        '<button type="button" class="del-btn outline" title="删除该输入框">删除</button>' +
        '<button type="button" class="cancel-btn outline" title="终止该链接的下载" disabled>终止</button>' +
        '<div class="status-col"></div>' +
      '</div>' +
      '<div class="link-err">非法 B 站视频链接</div>';

    const input = item.querySelector('.link-input');

    // 规则 6：失焦后校验非法链接（同时刷新重复状态）
    input.addEventListener('blur', () => {
      validateAllItems(item);
    });

    // 输入过程中实时检查重复链接，已标红项改成合法时立即消除
    input.addEventListener('input', () => {
      validateAllItems(null);
    });

    // 规则 5：框内右侧清空图标
    item.querySelector('.clear-btn').addEventListener('click', () => {
      input.value = '';
      item.dataset.errShown = '0';
      validateAllItems(null);
      input.focus();
    });

    // 终止下载按钮：点击发送取消指令，立即禁用防连点，等后端回 cancelled 状态
    item.querySelector('.cancel-btn').addEventListener('click', () => {
      if (item.querySelector('.status-col').dataset.status !== 'running') return;
      const btn = item.querySelector('.cancel-btn');
      btn.disabled = true;
      vscode.postMessage({ type: 'cancelDownload', id: rowId });
    });

    // 规则 4：右侧删除按钮
    item.querySelector('.del-btn').addEventListener('click', () => {
      item.remove();
      validateAllItems(null);
    });

    $('linksContainer').appendChild(item);
    applyLockState();
    input.focus();
  }

  // 失败重试图标（事件委托，重渲染状态列后依然生效）
  $('linksContainer').addEventListener('click', (e) => {
    const btn = e.target.closest('.retry-btn');
    if (!btn) return;
    const item = btn.closest('.link-item');
    const rowId = item.dataset.rowId;
    const url = item.querySelector('.link-input').value.trim();
    const dir = $('dirPathInput').value.trim();
    if (!url || !dir) return;
    setItemStatus(rowId, 'running', null);
    $('dlProgressCard').style.display = 'block';
    $('dlLogFold').open = true;
    $('luxLog').textContent = '';
    $('dlProgFill').style.width = '0%';
    $('dlProgPct').textContent = '0%';
    $('dlProgTitle').textContent = '正在重试：' + url;
    $('dlProgMeta').textContent = '';
    vscode.postMessage({ type: 'retryOne', id: rowId, url, dir });
  });

  function onDirChanged() {
    const dir = $('dirPathInput').value.trim();
    $('dirGate').disabled = !dir;
    $('openDirBtn').disabled = !dir;
    refreshDownloadState();
  }

  $('openDirBtn').addEventListener('click', () => {
    const dir = $('dirPathInput').value.trim();
    if (!dir) return;
    vscode.postMessage({ type: 'openDir', dir });
  });

  $('dirPathInput').addEventListener('input', () => {
    onDirChanged();
  });
  $('dirPathInput').addEventListener('change', () => {
    const dir = $('dirPathInput').value.trim();
    onDirChanged();
    vscode.postMessage({ type: 'saveDir', dir });
  });

  // 本地立即反馈工具函数（供按钮点击即时展示）
  function postCdpStatusLocal(text, ok) {
    const el = $('cdpStatus');
    el.textContent = 'CDP 状态：' + text;
    el.className = ok ? 'ok' : '';
  }

  $('chooseDir').addEventListener('click', () => {
    if (isDownloading || isTaskBusy) return;
    isChoosingDir = true;
    applyLockState();
    $('dirSpin').style.display = 'inline-block';
    $('chooseDirLabel').textContent = '正在打开…';
    postCdpStatusLocal('已点击选择目录，正在请求打开系统目录窗口…（若未看到弹窗，请按 Alt+Tab 查看是否被其他窗口遮挡）', false);
    vscode.postMessage({ type: 'chooseDir', currentDir: $('dirPathInput').value.trim() });
    // 兜底：15 秒后恢复选择状态（仍尊重下载中的锁定状态）
    setTimeout(() => {
      isChoosingDir = false;
      $('dirSpin').style.display = 'none';
      $('chooseDirLabel').textContent = '选择保存目录';
      applyLockState();
    }, 15000);
  });

  $('addLinkBtn').addEventListener('click', () => {
    createLinkRow();
  });

  $('downloadBtn').addEventListener('click', () => {
    const items = Array.from(document.querySelectorAll('.link-item')).map((item) => ({
      id: item.dataset.rowId,
      url: item.querySelector('.link-input').value.trim(),
    }));
    const dir = $('dirPathInput').value.trim();
    const urls = items.map((it) => it.url);
    if (!dir || items.length === 0 || !urls.every(isValidBiliUrl)) return;
    isDownloading = true;
    items.forEach((it) => setItemStatus(it.id, 'running', null));
    refreshDownloadState();
    vscode.postMessage({ type: 'download', items, dir });
  });

  // 初始化目录门控状态
  onDirChanged();

  vscode.postMessage({ type: 'ready' });
