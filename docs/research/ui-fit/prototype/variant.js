/* variant.js —— 结构变体（C1 / C2 / S-39）的 DOM 编辑，仅在截图前调用（prototype only, never shipped）
 *
 * 原则：不移动 React 持有的节点。原节点只加 `data-mpd-hidden` 隐藏（CSS display:none !important），
 * 新节点都带 `data-mpd-proto`，`__mpdReset()` 时整体移除，再按 variant 重新应用（防止 React 重渲染后丢失）。
 * 复用现有类名：.ms-split-actions / .ms-split-primary / .ms-split-caret（拆分按钮）、.ms-dropdown-menu /
 * .ms-dropdown-item / .ms-dropdown-item-main / .ms-dropdown-sub（Quick Dispatch 菜单）、.ms-tab-count。
 * 图标：内联 Lucide 路径（stroke 2，viewBox 24），16px。
 */
(() => {
  if (window.__mpdApply) return;
  const SVG = 'http://www.w3.org/2000/svg';
  const LUCIDE = {
    chevronDown: '<path d="m6 9 6 6 6-6"/>',
    palette: '<circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/>',
    ellipsis: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
  };
  const icon = (name) => {
    const svg = document.createElementNS(SVG, 'svg');
    for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: '16', height: '16', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
    svg.innerHTML = LUCIDE[name];
    return svg;
  };
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    n.setAttribute('data-mpd-proto', '');
    return n;
  };
  const hide = (n) => { if (n) n.setAttribute('data-mpd-hidden', ''); };
  const $ = (sel, root = document) => root.querySelector(sel);

  function reset() {
    document.querySelectorAll('[data-mpd-proto]').forEach((n) => n.remove());
    document.querySelectorAll('[data-mpd-hidden]').forEach((n) => n.removeAttribute('data-mpd-hidden'));
    document.querySelectorAll('[data-mpd-original]').forEach((n) => { n.innerHTML = n.getAttribute('data-mpd-original'); n.removeAttribute('data-mpd-original'); });
    document.querySelectorAll('[data-mpd-c1]').forEach((n) => n.removeAttribute('data-mpd-c1'));
  }

  /* ── 基础步（每个 variant 都应用）：S-08 引导胶囊「引导 1/4」→「引导」+ 4 段进度小条 ──
   * 这是控件改形而非结构变化，但文字在一个 text node 里，CSS 做不到，所以放在这里。 */
  function applyBase() {
    const out = {};
    document.querySelectorAll('.ms-guide-pill').forEach((pill) => {
      const label = pill.querySelector('span:not(.ms-guide-dot)');
      if (!label) return;
      const m = label.textContent.match(/(\d+)\s*\/\s*(\d+)/);
      if (!m) return;
      const [, cur, total] = m;
      const prefix = label.textContent.replace(/[\d\s/]+$/, '').trim();
      label.setAttribute('data-mpd-original', label.innerHTML);
      label.textContent = prefix;
      const seg = el('span', 'ms-guide-seg');
      for (let i = 0; i < Number(total); i += 1) seg.appendChild(el('i', i < Number(cur) ? 'is-on' : ''));
      label.appendChild(seg);
      out.guide = `${cur}/${total}`;
    });
    return Object.keys(out).length ? out : 'no-guide-pill';
  }

  /* ── C1：列表页工具栏四行 → 三行 ─────────────────────────────── */
  function applyC1() {
    const filters = $('[data-testid="board-filters"]');
    if (!filters) return 'no-filters';
    hide($('.ms-board-filter-actions', filters));            // 按钮行整行去掉（「更新」去掉：顶栏已有刷新）
    const wrap = $('.ms-board-search-wrap', filters);
    if (wrap && !$('.ms-split-actions[data-mpd-proto]', wrap)) {
      const split = el('div', 'ms-split-actions');
      const main = el('button', 'ms-btn is-primary ms-split-primary', '新建');
      main.type = 'button'; main.title = '新建需求';
      main.setAttribute('data-testid', 'board-new-split-main');
      const caret = el('button', 'ms-btn ms-split-caret');
      caret.type = 'button'; caret.setAttribute('aria-label', '更多新建选项'); caret.title = '新建工单…';
      caret.setAttribute('data-testid', 'board-new-split-caret');
      split.append(main, caret);
      wrap.appendChild(split);                                  // 搜索行右端
    }
    // 「标签配色」→ 标签 chip 行末尾的图标钮。chip 轨道本身是横向滚动容器（overflow-x:auto），放进去在 380 会滚出视野，
    // 所以放在轨道外侧、同行（CSS 见 fit.css [data-mpd-c1]）。
    filters.setAttribute('data-mpd-c1', '');
    const rail = $('.ms-board-chip-rail', filters);
    if (rail && !$('[data-mpd-proto][data-mpd-palette]', filters)) {
      const b = el('button', 'ms-btn is-icon');
      b.type = 'button'; b.title = '标签配色'; b.setAttribute('aria-label', '标签配色');
      b.setAttribute('data-testid', 'board-open-label-colors-btn');
      b.setAttribute('data-mpd-palette', '');
      b.appendChild(icon('palette'));
      rail.after(b);
      const fr = filters.getBoundingClientRect();
      const rr = rail.getBoundingClientRect();
      b.style.top = `${Math.round(rr.top - fr.top + filters.clientTop + Math.max(0, (rr.height - 28) / 2))}px`;   // 钉在标签行右端，不另起一行
    }
    return 'ok';
  }

  /* ── C2：底部状态胶囊去掉，计数上页签 ─────────────────────────── */
  function tabBadge(tabId, text) {
    const tab = $(`[data-tab-id="${tabId}"]`);
    if (!tab || !text) return;
    let badge = $(':scope > .ms-tab-count[data-mpd-proto]', tab);
    if (!badge) {
      badge = el('span', 'ms-tab-count ms-pixel-num');
      badge.setAttribute('data-testid', `tab-count-${tabId}`);
      tab.appendChild(badge);
    }
    badge.textContent = text;
  }
  function applyC2() {
    const bar = $('[data-testid="sidebar-status-capsule"]');
    if (!bar) return 'no-capsule';
    hide(bar);
    const count = (cls) => ($(`.ms-capsule-chip.${cls} strong`, bar)?.textContent || '').trim();
    /* 裁决后不改：宿主状态栏已有同样的计数（可接 / 故障 / 诊断、环境 p/t），页签上不再加计数，
       这样 380 px 下六个页签也放得下（#46 看图后定，见 resolution-46）。 */
    return 'ok';
  }

  /* ── S-39：<360px 顶栏溢出 → 「···」菜单（复用 Quick Dispatch 菜单类名） ── */
  function menuItem(title, sub, subTone) {
    const b = el('button', 'ms-dropdown-item');
    b.type = 'button'; b.setAttribute('role', 'menuitem');
    const main = el('span', 'ms-dropdown-item-main');
    main.appendChild(el('span', null, title));
    if (sub) {
      const s = el('span', subTone ? `ms-dropdown-sub ${subTone}` : 'ms-dropdown-sub', sub);
      main.appendChild(s);
    }
    b.appendChild(main);
    return b;
  }
  function applyS39(open) {
    const topbar = $('.ms-topbar');
    if (!topbar) return 'no-topbar';
    const guide = $('[data-testid="onboarding-guide-pill"]', topbar);
    const quick = $('[data-testid="quick-skill-trigger-btn"]', topbar);
    hide(guide); hide(quick);
    let more = $('[data-mpd-proto][data-mpd-more]', topbar);
    if (!more) {
      more = el('button', 'ms-btn is-icon');
      more.type = 'button'; more.setAttribute('aria-label', '更多'); more.title = '更多';
      more.setAttribute('data-testid', 'topbar-more-btn');
      more.setAttribute('data-mpd-more', '');
      more.appendChild(icon('ellipsis'));
      const anchor = $('.ms-prefs-anchor', topbar) || topbar.lastElementChild;
      anchor.parentNode.insertBefore(more, anchor);
    }
    if (!open) return 'ok';
    more.classList.add('is-active');
    const menu = el('div', 'ms-dropdown-menu');
    menu.setAttribute('data-mpd-menu', ''); menu.setAttribute('role', 'menu');
    const guideTitle = (guide?.textContent || '').trim() || '引导';
    const regressed = Boolean(guide?.classList.contains('is-regressed'));
    menu.appendChild(menuItem(guideTitle, regressed ? '检查后有回归项，需要处理' : '四步完成 Deck 初始化', regressed ? 'is-warning' : ''));
    menu.appendChild(menuItem('快捷技能', '/', 'mono'));
    (document.getElementById('dropdown-layer') || document.body).appendChild(menu);
    const r = more.getBoundingClientRect();
    const w = menu.offsetWidth;
    menu.style.top = `${Math.round(r.bottom + 4)}px`;
    menu.style.left = `${Math.round(Math.max(6, Math.min(r.right - w, window.innerWidth - w - 6)))}px`;
    return 'ok';
  }

  window.__mpdApply = (variant, opts = {}) => {
    reset();
    const out = {};
    const shellWidth = (document.querySelector('.ms-shell-root') || document.documentElement).clientWidth;
    out.base = applyBase();
    if (variant.includes('c1')) out.c1 = applyC1();
    if (variant.includes('c2') || variant.includes('c12')) out.c2 = applyC2();
    if (shellWidth < 360 || opts.forceS39 || variant.includes('s39')) out.s39 = applyS39(Boolean(opts.menu));   // S-39：<360px 自动应用
    return { ...out, shellWidth };
  };
  window.__mpdReset = reset;
})();
