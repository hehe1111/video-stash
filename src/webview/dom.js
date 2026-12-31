/**
 * 声明式 DOM / SVG 节点构建工具（ES Module，零字符串拼接 HTML）
 */
import { t } from '../shared/i18n.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function appendChildren(node, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false || child === true) continue;
    if (Array.isArray(child)) {
      appendChildren(node, child);
    } else if (child instanceof Node) {
      node.appendChild(child);
    } else {
      node.appendChild(document.createTextNode(String(child)));
    }
  }
}

function applyProps(node, props, isSvg) {
  if (!props) return;
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined) continue;

    if (key === 'class' || key === 'className') {
      if (isSvg) node.setAttribute('class', String(value || ''));
      else node.className = String(value || '');
    } else if (key === 'style') {
      if (typeof value === 'string') {
        node.style.cssText = value;
      } else if (value && typeof value === 'object') {
        for (const [prop, val] of Object.entries(value)) {
          node.style[prop] = val === null || val === undefined ? '' : String(val);
        }
      }
    } else if (key === 'dataset') {
      for (const [k, v] of Object.entries(value || {})) {
        node.dataset[k] = String(v);
      }
    } else if (key === 'on') {
      for (const [eventName, handler] of Object.entries(value || {})) {
        node.addEventListener(eventName, handler);
      }
    } else if (key.startsWith('on') && typeof value === 'function') {
      const evt = key.slice(2).toLowerCase();
      node.addEventListener(evt, value);
    } else if (key === 'text' || key === 'textContent') {
      node.textContent = value === null || value === undefined ? '' : String(value);
    } else if (key === 'value' && !isSvg) {
      node.value = value;
    } else if (key === 'checked' || key === 'disabled') {
      node[key] = Boolean(value);
    } else if (isSvg) {
      if (value !== false && value !== null) node.setAttribute(key, String(value));
    } else {
      if (value === false || value === null) {
        node.removeAttribute(key);
      } else if (value === true) {
        node.setAttribute(key, '');
      } else {
        node.setAttribute(key, String(value));
      }
    }
  }
}

/** 声明式创建 HTML 元素：h('button', { class: 'outline', onClick: fn, disabled: true }, '文本') */
export function h(tag, props, ...children) {
  const node = document.createElement(tag);
  applyProps(node, props, false);
  appendChildren(node, children);
  return node;
}

/** 声明式创建 SVG 元素 */
export function s(tag, props, ...children) {
  const node = document.createElementNS(SVG_NS, tag);
  applyProps(node, props, true);
  appendChildren(node, children);
  return node;
}

/** 圆形 loading 节点（span.spinner） */
export function spinner(props = {}) {
  return h('span', { ...props, class: ['spinner', props.class || ''].filter(Boolean).join(' ') });
}

const ICON_SPECS = {
  ok: {
    svg: { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: '#3fb950', 'stroke-width': 2.2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', title: '下载完成' },
    shapes: [{ tag: 'path', attrs: { d: 'M2.5 8.5l3.5 3.5L13.5 4' } }],
  },
  fail: {
    svg: { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: '#f14c4c', 'stroke-width': 2.2, 'stroke-linecap': 'round', title: '下载失败' },
    shapes: [{ tag: 'path', attrs: { d: 'M4 4l8 8M12 4l-8 8' } }],
  },
  cancel: {
    svg: { width: 14, height: 14, viewBox: '0 0 16 16', fill: '#999', title: '已终止' },
    shapes: [{ tag: 'rect', attrs: { x: 3.5, y: 3.5, width: 9, height: 9, rx: 1 } }],
  },
  pause: {
    svg: { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: '#fbbf24', 'stroke-width': 2.6, 'stroke-linecap': 'round', title: '已暂停' },
    shapes: [{ tag: 'path', attrs: { d: 'M8.5 5.5v13M15.5 5.5v13' } }],
  },
  clock: {
    svg: { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: '#f59e0b', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', title: '排队中' },
    shapes: [
      { tag: 'circle', attrs: { cx: 12, cy: 12, r: 9 } },
      { tag: 'path', attrs: { d: 'M12 7v5l3 2' } },
    ],
  },
};

const ICON_TITLE_KEYS = {
  ok: 'row.iconOkTitle',
  fail: 'row.iconFailTitle',
  cancel: 'row.iconCancelTitle',
  pause: 'row.iconPauseTitle',
  clock: 'row.iconQueueTitle',
};

export function iconSvg(name) {
  const spec = ICON_SPECS[name];
  if (!spec) return h('span');
  return s('svg', { ...spec.svg, title: t(ICON_TITLE_KEYS[name]) || '' }, spec.shapes.map((sh) => s(sh.tag, sh.attrs)));
}

function retryIconSvg() {
  return s('svg', { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, [
    s('path', { d: 'M13 8a5 5 0 1 1-1.4-3.5' }),
    s('path', { d: 'M13.2 2.2v3h-3' }),
  ]);
}

export function retryButton(onRetry) {
  return h('button', {
    type: 'button',
    class: 'icon-btn retry-btn',
    title: t('row.retryTitle'),
    onClick: (e) => {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      onRetry();
    },
  }, retryIconSvg());
}
