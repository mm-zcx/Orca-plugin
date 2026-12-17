(() => {
  'use strict';

  const params = new URLSearchParams(window.location.search);

  const STATE = {
    theme: params.get('theme') === 'dark' ? 'dark' : 'light',
    tab: 'board', // board | map | skills | workroute | settings
    subview: null, // null | 'confirm-dispatch' | 'new-demand'
    demandLayout: params.get('demandLayout') || 'auto', // auto | side-by-side | stacked

    // Flow 1: Onboarding Card
    onboarding: {
      stage: 1, // 1..4
      dismissed: false,
      allPassed: false,
      target: '~/.claude/skills',
      lang: 'zh', // zh | en (strictly decoupled from UI locale)
      installed: false,
      conflictMode: false,
      selectedBackend: null,
      checks: [
        { id: 'gh:authed', label: 'gh:authed · GitHub CLI 登录已过期', fixLabel: '去登录', fixed: false },
        { id: 'gh:remote', label: 'gh:remote · 未检测到默认远端', fixLabel: '修复', fixed: false },
      ],
    },

    // Flow 2: Suggest capsules & dropdown
    suggest: {
      dismissed: false,
      expandedId: null,
      items: [
        {
          id: 'sug-1',
          score: '9.4',
          intro: '补齐窄栏对比度单测',
          title: '补齐 320/380/460 px 对比度单测',
          reason: '刚更新语义徽章色板，需锁定亮/暗双模 WCAG AA 不回退',
          change: 'tests/contrast.test.ts (+1 测试用例，无运行态开销)',
          target: 'Quick Dispatch → claude · term-12 (T3a 复用空闲终端)',
          prompt: '/tdd 为 320/380/460 px 窄栏亮暗色对比度补充回归测试',
          hasPlaceholder: false,
        },
        {
          id: 'sug-2',
          score: '8.2',
          intro: '核对 #42 完成并收口',
          title: '核对 #42 Quick Dispatch 并上报收口',
          reason: '核心派发链路已验收，可调用 deck_issue_report 更新 WorkRoute',
          change: '更新 #42 票态并释放 WorkRoute 活跃条目',
          target: 'Quick Dispatch → claude · term-12 (T3b 本地安全中继)',
          prompt: '请核对 #42 全部验收项并调用 deck_issue_report 完成收口',
          hasPlaceholder: false,
        },
        {
          id: 'sug-3',
          score: '6.8',
          intro: '排查【目标分支】冲突',
          title: '排查指定分支的 Ticket Worktree 合并冲突',
          reason: '存在 4 个并发 Ticket Worktree，建议先确认目标基线分支',
          change: '仅只读分析冲突文件，输出修复计划（含占位符须确认）',
          target: 'Confirm Dispatch → 需先补全【目标分支】后派发',
          prompt: '请检查分支 【目标分支】 与 main 的合并冲突并给出最小修复步骤。',
          hasPlaceholder: true,
        },
      ],
    },

    dropdown: null, // { ticketId, anchorRect, items }

    // Flow 2 & 3: Confirm Dispatch & New Demand
    confirmDraft: {
      ticketId: '47',
      title: '#47 补充冲突迁移回归测试',
      text: '请针对工作区 【目标工作区】 补充技能冲突迁移回归测试：\n1. 验证 conflict 状态触发 inline role="alertdialog"（列出 ≤5 条差异路径，禁用 window.confirm）；\n2. 验证用户点「保留本地」时不覆盖任何本地改动；\n3. 验证用户点「确认覆盖」后原子写入 `.orca-mattpocock-skills.json` 清单；\n4. 完成后调用 `deck_issue_report` 上报进度并更新 WorkRoute。',
      mode: 'new-terminal', // new-terminal | ticket-worktree | existing-terminal
      terminalId: 'term-12',
      autoFocus: true,
    },

    newDemand: {
      flow: 'explore', // explore | implement
      text: '',
      target: 'current', // current | worktree
    },

    // Flow 4: WorkRoute (strictly ordered blocked > waiting > working > done > stale)
    worktreeCount: 4,
    workroute: [
      {
        id: 'wr-38',
        ticket: '#38',
        title: '修复 Hook 超时回退策略',
        state: 'blocked',
        presence: 'live',
        agent: 'claude',
        worktree: 'main',
        age: '2m',
        collision: '30 分钟撞单 · Codex (6m 前)',
        terminalId: 'term-11',
      },
      {
        id: 'wr-41',
        ticket: '#41',
        title: '评审 Onboarding 4 阶段文案',
        state: 'waiting',
        presence: 'live',
        agent: 'claude',
        worktree: 'ticket-41-onboarding',
        age: '4m',
        collision: null,
        terminalId: 'term-15',
      },
      {
        id: 'wr-42',
        ticket: '#42',
        title: 'Quick Dispatch 自动切焦联调',
        state: 'working',
        presence: 'live',
        agent: 'claude',
        worktree: 'ticket-42-quick-dispatch',
        age: '1m',
        collision: null,
        terminalId: 'term-18',
      },
      {
        id: 'wr-39',
        ticket: '#39',
        title: '剥离 Antigravity 残留枚举',
        state: 'done',
        presence: 'exited-resumable',
        agent: 'claude',
        worktree: 'ticket-39-clean-legacy',
        age: '18m',
        collision: null,
        orcaSessionId: 'orca-sess-8f31a2',
      },
      {
        id: 'wr-31',
        ticket: '#31',
        title: '历史缓存原型实验',
        state: 'stale',
        presence: 'worktree-deleted',
        agent: 'codex',
        worktree: 'ticket-31-old-cache',
        age: '2d',
        collision: null,
      },
    ],

    // Flow 4: Explicit Rule Opt-in
    rules: {
      status: 'disabled', // disabled | enabled
      previewOpen: false,
      confirmEmptyRemove: false,
      hasClaudeMdOnly: true,
    },

    toast: null, // { id, tone, message, persist, actions: [{ label, kind, onClick }] }
    toastTimer: null,
  };

  const TICKETS = [
    {
      id: '42',
      title: '#42 支持 Quick Dispatch 与自动切焦',
      label: 'ready-for-agent',
      labelTone: 'is-success',
      stateText: '空闲 · 待派发',
      binding: null,
      hasWorktree: false,
      hasPlaceholder: false,
      primaryLong: '推进工单',
      primaryShort: '推进',
    },
    {
      id: '45',
      title: '#45 实时 WorkRoute 撞单检测联调',
      label: 'in-progress',
      labelTone: 'is-working',
      stateText: '处理中 · Claude',
      binding: 'working',
      terminalId: 'term-18',
      hasWorktree: true,
      worktreeName: 'ticket-45-workroute',
      hasPlaceholder: false,
      primaryLong: '查看终端',
      primaryShort: '查看',
    },
    {
      id: '47',
      title: '#47 补充【目标工作区】冲突迁移回归测试',
      label: 'needs-info',
      labelTone: 'is-warning',
      stateText: '含占位符 · 需确认',
      binding: null,
      hasWorktree: false,
      hasPlaceholder: true,
      primaryLong: '补充信息',
      primaryShort: '补充',
    },
    {
      id: '49',
      title: '#49 修复本地 Markdown 票号 Worktree 识别',
      label: 'ready-for-agent',
      labelTone: 'is-info',
      stateText: '已有 Worktree',
      binding: 'waiting',
      hasWorktree: true,
      worktreeName: 'ticket-49-md-worktree',
      hasPlaceholder: false,
      primaryLong: '继续处理',
      primaryShort: '继续',
    },
  ];

  const MAP_CHILDREN = [
    {
      id: '6',
      title: '#6 Quick Dispatch 与 Ticket Worktree 并发规则',
      label: 'wayfinder:grilling',
      labelTone: 'is-map',
      stateText: '空闲 · 可接',
      binding: null,
      hasWorktree: false,
      hasPlaceholder: false,
      primaryLong: '推进子票',
      primaryShort: '推进',
    },
    {
      id: '10',
      title: '#10 验证 v0.2 核心交互流的窄栏原型',
      label: 'wayfinder:prototype',
      labelTone: 'is-working',
      stateText: '处理中 · Claude',
      binding: 'working',
      hasWorktree: true,
      worktreeName: 'ticket-10-narrow-proto',
      hasPlaceholder: false,
      primaryLong: '查看终端',
      primaryShort: '查看',
    },
  ];

  const SKILLS = [
    { id: 'wayfinder', cmd: '/wayfinder', desc: '先画决策地图，把模糊想法拆成调研与原型票' },
    { id: 'code-review', cmd: '/code-review', desc: '按规范与规格双轨审校当前分支改动' },
    { id: 'tdd', cmd: '/tdd', desc: '红-绿-重构测试驱动垂直切片实现' },
    { id: 'grill-me', cmd: '/grill-me', desc: '逐条追问方案决策分支直到收敛无歧义' },
  ];

  const RULE_LINES = [
    '<!-- orca-mattpocock-deck:rules:start v1 -->',
    '## Orca MattPocock Deck Workflow Rules',
    '- Use `deck_*` MCP tools (`deck_context`, `deck_issue_*`, `deck_map_*`, `deck_work_route`) when available; fall back to the tracker CLI described in `docs/agents/issue-tracker.md` if unavailable.',
    '- Call `deck_issue_report` when starting, switching, or finishing an issue so live WorkRoute stays accurate; check `deck_work_route` before claiming or editing shared tickets.',
    "- Treat each ticket's `originalWords` section as highest authority; preserve verbatim user intent and follow the canonical triage label state machine (`needs-triage` -> `needs-info` / `ready-for-agent` / `ready-for-human` / `wontfix`).",
    '- Always wrap repo slugs, roles, and handles in backticks (e.g. `owner/repo`, `@role`); never write bare `@owner/repo` outside code spans.',
    '<!-- orca-mattpocock-deck:rules:end -->',
  ];

  const CONFLICT_DIFF_PATHS = [
    'wayfinder/SKILL.md',
    'grill-me/SKILL.md',
    'tdd/SKILL.md',
  ];

  // ── DOM helper ──────────────────────────────────────────────────────────────────────────────
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const [key, val] of Object.entries(attrs)) {
        if (val === undefined || val === null || val === false) continue;
        if (key === 'class') el.className = val;
        else if (key === 'text') el.textContent = val;
        else if (key === 'dataset') Object.assign(el.dataset, val);
        else if (key.startsWith('on') && typeof val === 'function') el.addEventListener(key.slice(2), val);
        else if (val === true) el.setAttribute(key, '');
        else el.setAttribute(key, String(val));
      }
    }
    for (const child of children.flat()) {
      if (child === null || child === undefined || child === false) continue;
      el.append(typeof child === 'string' ? document.createTextNode(child) : child);
    }
    return el;
  }

  function applyTheme() {
    const root = document.documentElement;
    root.classList.remove('light', 'dark');
    root.classList.add(STATE.theme);
    root.dataset.theme = STATE.theme;
  }

  // ── Toast manager (max 1 visible; 3.5s auto-dismiss for success, persistent for warnings) ──
  function clearToast() {
    if (STATE.toastTimer) {
      clearTimeout(STATE.toastTimer);
      STATE.toastTimer = null;
    }
    STATE.toast = null;
    renderToast();
  }

  function showToast({ tone = 'success', message, persist = false, actions = [] }) {
    if (STATE.toastTimer) {
      clearTimeout(STATE.toastTimer);
      STATE.toastTimer = null;
    }
    STATE.toast = { id: Date.now(), tone, message, persist, actions };
    renderToast();
    if (!persist) {
      STATE.toastTimer = setTimeout(() => {
        STATE.toast = null;
        STATE.toastTimer = null;
        renderToast();
      }, 3500);
    }
  }

  function renderToast() {
    const layer = document.getElementById('toast-layer');
    layer.replaceChildren();
    if (!STATE.toast) return;
    const t = STATE.toast;
    const box = h('div', {
      class: `ms-toast is-${t.tone}`,
      role: t.tone === 'danger' || t.persist ? 'alert' : 'status',
      dataset: { testid: 'deck-toast', tone: t.tone, persist: String(Boolean(t.persist)) },
    },
      h('div', { class: 'ms-toast-row' },
        h('span', { class: 'ms-toast-msg', text: t.message }),
        h('button', {
          class: 'ms-btn is-ghost is-sm',
          type: 'button',
          'aria-label': '关闭提示',
          onclick: clearToast,
        }, '×'),
      ),
      t.actions.length > 0
        ? h('div', { class: 'ms-toast-actions' },
            t.actions.map((act) => h('button', {
              class: `ms-btn is-sm ${act.primary ? 'is-primary' : ''}`,
              type: 'button',
              dataset: { testid: act.testid || undefined },
              onclick: () => { act.onClick(); },
            }, act.label)),
          )
        : null,
    );
    layer.append(box);
  }

  // ── Viewport-clamped dropdown menu ──────────────────────────────────────────────────────────
  function closeDropdown() {
    if (!STATE.dropdown) return;
    STATE.dropdown = null;
    renderDropdown();
    document.querySelectorAll('[aria-haspopup="menu"][aria-expanded="true"]').forEach((btn) => {
      btn.setAttribute('aria-expanded', 'false');
    });
  }

  function openDropdownFor(anchorEl, ticket) {
    if (STATE.dropdown && STATE.dropdown.anchorEl === anchorEl) {
      closeDropdown();
      return;
    }
    const items = [
      {
        label: ticket.hasWorktree ? `跳转到 Worktree (#${ticket.id})` : '在 Ticket Worktree 中开始',
        badge: STATE.worktreeCount >= 4 && !ticket.hasWorktree ? `已有 ${STATE.worktreeCount} 个` : null,
        badgeTone: 'is-warning',
        onClick: () => {
          closeDropdown();
          if (ticket.hasWorktree) {
            showToast({ tone: 'success', message: `已切换至 ${ticket.worktreeName} 并聚焦终端` });
          } else {
            STATE.worktreeCount += 1;
            showToast({ tone: 'success', message: `已创建 ticket-${ticket.id}-worktree 并自动切入 (T2)` });
            render();
          }
        },
      },
      {
        label: '编辑后再发 (Confirm Dispatch)',
        onClick: () => {
          closeDropdown();
          openConfirmDispatch(ticket);
        },
      },
      {
        label: '指定目标终端',
        onClick: () => {
          closeDropdown();
          openConfirmDispatch(ticket, 'existing-terminal');
        },
      },
      { sep: true },
      {
        label: ticket.hasWorktree ? '另建副本 (-c2)' : '在浏览器打开工单',
        onClick: () => {
          closeDropdown();
          showToast({
            tone: 'success',
            message: ticket.hasWorktree
              ? `已创建副本 ticket-${ticket.id}-c2 并切入`
              : `已通过 shell.openExternal 打开工单 #${ticket.id}`,
          });
        },
      },
    ];
    STATE.dropdown = { anchorEl, ticketId: ticket.id, items };
    anchorEl.setAttribute('aria-expanded', 'true');
    renderDropdown();
  }

  function renderDropdown() {
    const layer = document.getElementById('dropdown-layer');
    layer.replaceChildren();
    if (!STATE.dropdown) return;

    const { anchorEl, items } = STATE.dropdown;
    const menu = h('div', {
      class: 'ms-dropdown-menu',
      role: 'menu',
      dataset: { testid: 'split-dropdown-menu' },
    });

    for (const item of items) {
      if (item.sep) {
        menu.append(h('div', { class: 'ms-dropdown-sep', role: 'separator' }));
        continue;
      }
      menu.append(h('button', {
        class: 'ms-dropdown-item',
        type: 'button',
        role: 'menuitem',
        onclick: item.onClick,
      },
        h('span', { text: item.label }),
        item.badge ? h('span', { class: `ms-badge ${item.badgeTone || ''}`, text: item.badge }) : null,
      ));
    }

    layer.append(menu);

    // Strictly clamp within [6, innerWidth - 6] and [6, innerHeight - 6]
    const anchorRect = anchorEl.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const margin = 6;
    let left = anchorRect.right - menuRect.width;
    if (left < margin) left = margin;
    if (left + menuRect.width > window.innerWidth - margin) {
      left = Math.max(margin, window.innerWidth - margin - menuRect.width);
    }
    let top = anchorRect.bottom + 4;
    if (top + menuRect.height > window.innerHeight - margin) {
      top = Math.max(margin, anchorRect.top - menuRect.height - 4);
    }
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
  }

  // ── Dispatch handlers ───────────────────────────────────────────────────────────────────────
  function openConfirmDispatch(ticket, preferredMode) {
    STATE.confirmDraft = {
      ticketId: ticket.id,
      title: `${ticket.title}`,
      text: ticket.hasPlaceholder
        ? `请处理 ${ticket.title}：\n目标范围：【目标工作区】\n完成后调用 \`deck_issue_report\` 更新 WorkRoute 状态。`
        : `请按仓库规范推进 ${ticket.title}。\n- 先通过 \`deck_issue_get\` 阅读完整正文与评论；\n- 完成后调用 \`deck_issue_report\` 上报进度。`,
      mode: preferredMode || (ticket.hasWorktree ? 'ticket-worktree' : 'new-terminal'),
      terminalId: 'term-12',
      autoFocus: true,
    };
    STATE.subview = 'confirm-dispatch';
    render();
  }

  function handleTicketPrimary(ticket) {
    closeDropdown();
    if (ticket.hasPlaceholder) {
      openConfirmDispatch(ticket);
      return;
    }
    if (ticket.binding === 'working') {
      // Never inject into a working terminal — focus and show persistent toast
      showToast({
        tone: 'warning',
        persist: true,
        message: `#${ticket.id} 正在终端处理中，已跳转未派发`,
        actions: [
          {
            label: '另开终端派发',
            testid: 'toast-alt-terminal',
            onClick: () => showToast({ tone: 'success', message: `已另开 claude 终端派发 #${ticket.id} 并切焦` }),
          },
          {
            label: '新建 Ticket Worktree',
            testid: 'toast-new-worktree',
            onClick: () => showToast({ tone: 'success', message: `已创建 ticket-${ticket.id}-worktree 并切入` }),
          },
        ],
      });
      return;
    }
    showToast({
      tone: 'success',
      message: '已快发至 claude 终端并切焦',
      actions: [
        {
          label: '撤销关闭',
          onClick: () => showToast({ tone: 'warning', message: '已撤销关闭新建终端 (terminal.close)' }),
        },
        {
          label: '查看',
          onClick: () => showToast({ tone: 'success', message: `已聚焦 #${ticket.id} 目标终端` }),
        },
      ],
    });
  }

  function buildSplitControl(ticket) {
    const isExpanded = STATE.dropdown && STATE.dropdown.ticketId === ticket.id;
    const primaryBtn = h('button', {
      class: 'ms-btn is-primary ms-split-primary',
      type: 'button',
      dataset: { testid: `ticket-primary-${ticket.id}`, splitRole: 'primary' },
      onclick: (ev) => {
        if (ev.shiftKey) {
          openConfirmDispatch(ticket);
          return;
        }
        handleTicketPrimary(ticket);
      },
    },
      h('span', { 'aria-hidden': 'true', text: '▶' }),
      h('span', { class: 'ms-long-cta', text: ticket.primaryLong }),
      h('span', { class: 'ms-short-cta', text: ticket.primaryShort }),
    );

    const caretBtn = h('button', {
      class: 'ms-btn ms-split-caret',
      type: 'button',
      'aria-haspopup': 'menu',
      'aria-expanded': String(Boolean(isExpanded)),
      'aria-label': `工单 #${ticket.id} 更多派发选项`,
      dataset: { testid: `ticket-caret-${ticket.id}`, splitRole: 'caret' },
      onclick: (ev) => {
        ev.stopPropagation();
        openDropdownFor(caretBtn, ticket);
      },
    }, '▾');

    return h('div', {
      class: 'ms-split-actions',
      role: 'group',
      'aria-label': `工单 #${ticket.id} 派发动作`,
      dataset: { testid: `split-${ticket.id}` },
    }, primaryBtn, caretBtn);
  }

  // ── Flow 1: Onboarding Card ─────────────────────────────────────────────────────────────────
  function renderOnboardingCard() {
    const ob = STATE.onboarding;
    if (ob.dismissed || ob.allPassed) return null;

    const titles = {
      1: '第 1/4 步 · 安装 27 个本地技能',
      2: '第 2/4 步 · 选择工单后端',
      3: '第 3/4 步 · 初始化仓库协作规范',
      4: '第 4/4 步 · 核心自检',
    };

    const card = h('section', {
      class: 'ms-onboarding',
      'aria-label': 'Onboarding Card',
      dataset: { testid: 'onboarding-card', stage: String(ob.stage) },
    },
      h('div', { class: 'ms-onb-head' },
        h('h2', { class: 'ms-onb-title', text: titles[ob.stage] }),
        h('button', {
          class: 'ms-btn is-ghost is-sm',
          type: 'button',
          dataset: { testid: 'onb-dismiss-btn' },
          onclick: () => {
            ob.dismissed = true;
            render();
          },
        }, '稍后引导'),
      ),
      h('div', { class: 'ms-onb-progress', role: 'group', 'aria-label': '引导阶段进度' },
        [1, 2, 3, 4].map((n) => h('button', {
          class: `ms-onb-seg ${n < ob.stage ? 'is-done' : n === ob.stage ? 'is-current' : ''}`,
          type: 'button',
          'aria-label': `跳转到第 ${n} 步`,
          dataset: { testid: `onb-step-${n}` },
          onclick: () => {
            ob.stage = n;
            ob.conflictMode = false;
            render();
          },
        })),
      ),
    );

    // Stage 1
    if (ob.stage === 1) {
      card.append(
        h('div', { class: 'ms-onb-meta-row' },
          h('span', { class: 'ms-target-chip', title: ob.target, text: ob.target }),
          h('div', { class: 'ms-lang-seg', role: 'group', 'aria-label': '技能安装语言' },
            h('button', {
              class: `ms-lang-btn ${ob.lang === 'zh' ? 'is-active' : ''}`,
              type: 'button',
              'aria-pressed': String(ob.lang === 'zh'),
              onclick: () => { ob.lang = 'zh'; render(); },
            }, '中文'),
            h('button', {
              class: `ms-lang-btn ${ob.lang === 'en' ? 'is-active' : ''}`,
              type: 'button',
              'aria-pressed': String(ob.lang === 'en'),
              onclick: () => { ob.lang = 'en'; render(); },
            }, 'English'),
          ),
        ),
      );

      if (ob.installed) {
        card.append(
          h('div', { class: 'ms-callout-success', role: 'status', dataset: { testid: 'onb-post-install' } },
            h('div', { text: `已安装 27 个技能（v1.3.2 · ${ob.lang === 'zh' ? '中文' : 'English'}），请新开对话或重启会话加载。` }),
            h('div', { class: 'ms-onb-actions' },
              h('button', {
                class: 'ms-btn is-primary is-sm',
                type: 'button',
                dataset: { testid: 'onb-new-session-btn' },
                onclick: () => showToast({ tone: 'success', message: '已新开 claude 智能体会话并切焦' }),
              }, '▶ 新开智能体会话'),
              h('button', {
                class: 'ms-btn is-sm',
                type: 'button',
                onclick: () => { ob.stage = 2; render(); },
              }, '下一步 →'),
            ),
          ),
        );
      } else {
        card.append(
          h('div', { class: 'ms-muted', text: '缺失与干净旧版一键原子安装（零弹窗）；本地修改项绝不静默覆盖。' }),
          h('div', { class: 'ms-onb-actions' },
            h('button', {
              class: 'ms-btn is-primary',
              type: 'button',
              dataset: { testid: 'onb-install-all-btn' },
              onclick: () => {
                ob.conflictMode = false;
                ob.installed = true;
                showToast({ tone: 'success', message: '已一键安装 27 个内置技能 (v1.3.2)' });
                render();
              },
            }, '一键安装全部技能'),
            h('button', {
              class: 'ms-btn is-sm',
              type: 'button',
              dataset: { testid: 'onb-toggle-conflict-btn' },
              onclick: () => {
                ob.conflictMode = !ob.conflictMode;
                render();
              },
            }, ob.conflictMode ? '收起冲突' : '查看 3 项冲突'),
          ),
        );

        if (ob.conflictMode) {
          card.append(
            h('div', {
              class: 'orca-confirm-strip',
              role: 'alertdialog',
              'aria-labelledby': 'onb-conflict-title',
              dataset: { testid: 'onb-conflict-dialog' },
            },
              h('h3', { class: 'orca-confirm-title', id: 'onb-conflict-title', text: '检测到 3 个本地修改技能（覆盖不可撤销）' }),
              h('p', { class: 'orca-confirm-desc', text: '以下路径与托管清单不一致，默认跳过保护；确认覆盖将用内置 v1.3.2 替换：' }),
              h('ul', { class: 'ms-diff-paths' },
                CONFLICT_DIFF_PATHS.map((p) => h('li', { text: p })),
              ),
              h('div', { class: 'ms-onb-actions' },
                h('button', {
                  class: 'ms-btn is-sm',
                  type: 'button',
                  dataset: { testid: 'onb-keep-local-btn' },
                  onclick: () => {
                    ob.conflictMode = false;
                    ob.installed = true;
                    showToast({ tone: 'success', message: '已保留 3 个本地技能并安装其余 24 个' });
                    render();
                  },
                }, '保留本地'),
                h('button', {
                  class: 'ms-btn is-danger-solid is-sm',
                  type: 'button',
                  dataset: { testid: 'onb-overwrite-btn' },
                  onclick: () => {
                    ob.conflictMode = false;
                    ob.installed = true;
                    showToast({ tone: 'success', message: '已原子覆盖 3 个冲突技能并写入托管清单' });
                    render();
                  },
                }, '确认覆盖 (3)'),
              ),
            ),
          );
        }
      }
    }

    // Stage 2: 2x2 backend picker
    if (ob.stage === 2) {
      const backends = [
        { id: 'github', name: 'GitHub', badge: 'gh 已就绪', tone: 'is-success' },
        { id: 'gitlab', name: 'GitLab', badge: 'glab 未安装', tone: 'is-muted' },
        { id: 'gitea', name: 'Gitea', badge: 'tea 已配置', tone: 'is-info' },
        { id: 'markdown', name: '本地 Markdown', badge: '零依赖', tone: 'is-muted' },
      ];
      card.append(
        h('div', { class: 'ms-backend-grid', role: 'radiogroup', 'aria-label': '选择工单后端' },
          backends.map((b) => h('button', {
            class: `ms-backend-card ${ob.selectedBackend === b.id ? 'is-selected' : ''}`,
            type: 'button',
            role: 'radio',
            'aria-checked': String(ob.selectedBackend === b.id),
            dataset: { testid: `backend-${b.id}` },
            onclick: () => { ob.selectedBackend = b.id; render(); },
          },
            h('span', { class: 'ms-backend-name', text: b.name }),
            h('span', { class: `ms-badge ${b.tone}`, text: b.badge }),
          )),
        ),
        h('div', { class: 'ms-onb-meta-row' },
          h('span', { class: 'ms-muted', text: '仅点击确认后写入 workspace.yaml' }),
          h('button', {
            class: 'ms-btn is-primary is-sm',
            type: 'button',
            disabled: !ob.selectedBackend,
            dataset: { testid: 'onb-confirm-backend-btn' },
            onclick: () => {
              const picked = backends.find((b) => b.id === ob.selectedBackend);
              showToast({ tone: 'success', message: `已写入 docs/agents/workspace.yaml (${picked.name})` });
              ob.stage = 3;
              render();
            },
          }, ob.selectedBackend ? `使用 ${backends.find((b) => b.id === ob.selectedBackend).name}` : '请先选择后端'),
        ),
      );
    }

    // Stage 3: Init repo conventions via Quick Dispatch
    if (ob.stage === 3) {
      card.append(
        h('div', { class: 'ms-muted', text: '派发 /setup-matt-pocock-skills 生成 docs/agents/issue-tracker.md。Deck 绝不静默改写 AGENTS.md。' }),
        h('div', { class: 'ms-onb-actions' },
          h('button', {
            class: 'ms-btn is-primary',
            type: 'button',
            dataset: { testid: 'onb-init-btn' },
            onclick: () => {
              showToast({ tone: 'success', message: '已快发 /setup-matt-pocock-skills 至 claude 终端并切焦' });
            },
          },
            h('span', { 'aria-hidden': 'true', text: '▶' }),
            h('span', { class: 'ms-long-cta', text: '一键初始化 (/setup-matt-pocock-skills)' }),
            h('span', { class: 'ms-short-cta', text: '一键初始化' }),
          ),
          h('button', {
            class: 'ms-btn is-sm',
            type: 'button',
            onclick: () => { ob.stage = 4; render(); },
          }, '重新检测'),
        ),
      );
    }

    // Stage 4: Failing-only core checks
    if (ob.stage === 4) {
      const failing = ob.checks.filter((c) => !c.fixed);
      card.append(
        h('div', { class: 'ms-check-list' },
          failing.map((c) => h('div', { class: 'ms-check-row' },
            h('div', { class: 'ms-check-info' },
              h('span', { class: 'ms-badge is-danger', text: '失败' }),
              h('span', { class: 'ms-check-label', text: c.label }),
            ),
            h('button', {
              class: 'ms-btn is-sm',
              type: 'button',
              onclick: () => {
                c.fixed = true;
                showToast({ tone: 'success', message: `已快发修复命令 (${c.id})` });
                if (ob.checks.every((x) => x.fixed)) {
                  ob.allPassed = true;
                  showToast({ tone: 'success', message: '工作区已就绪，可以开始派发工单' });
                }
                render();
              },
            }, `▶ ${c.fixLabel}`),
          )),
        ),
        h('div', { class: 'ms-onb-meta-row' },
          h('span', { class: 'ms-muted', text: `仅展示 ${failing.length} 项失败核心项` }),
          h('button', {
            class: 'ms-btn is-sm',
            type: 'button',
            onclick: () => {
              ob.allPassed = true;
              showToast({ tone: 'success', message: '核心自检全部通过，Onboarding Card 已自动折叠' });
              render();
            },
          }, '重新检测'),
        ),
      );
    }

    return card;
  }

  // ── Flow 2: SuggestBubbleBar (suggest_next_steps) ───────────────────────────────────────────
  function renderSuggestBar() {
    if (STATE.suggest.dismissed) return null;
    const expanded = STATE.suggest.items.find((x) => x.id === STATE.suggest.expandedId) || null;

    return h('section', {
      class: 'ms-suggest-bar',
      'aria-label': 'suggest_next_steps 建议胶囊',
      dataset: { testid: 'suggest-bar' },
    },
      h('div', { class: 'ms-suggest-head' },
        h('span', { class: 'ms-suggest-label', text: '下一步建议 (suggest_next_steps)' }),
        h('button', {
          class: 'ms-btn is-ghost is-sm',
          type: 'button',
          'aria-label': '关闭建议条',
          onclick: () => { STATE.suggest.dismissed = true; render(); },
        }, '×'),
      ),
      h('div', { class: 'ms-capsules' },
        STATE.suggest.items.map((item) => h('div', {
          class: `ms-capsule-wrap ${STATE.suggest.expandedId === item.id ? 'is-active' : ''}`,
        },
          h('button', {
            class: 'ms-capsule-btn',
            type: 'button',
            dataset: { testid: `suggest-capsule-${item.id}` },
            onclick: () => {
              if (item.hasPlaceholder) {
                STATE.confirmDraft = {
                  ticketId: 'suggest',
                  title: item.title,
                  text: item.prompt,
                  mode: 'existing-terminal',
                  terminalId: 'term-12',
                  autoFocus: true,
                };
                STATE.subview = 'confirm-dispatch';
                render();
              } else {
                showToast({ tone: 'success', message: `已快发建议「${item.intro}」至 claude · term-12 并切焦` });
              }
            },
          },
            h('span', { class: 'ms-capsule-score', text: item.score }),
            h('span', { class: 'ms-capsule-text', text: item.intro }),
          ),
          h('button', {
            class: 'ms-capsule-info',
            type: 'button',
            'aria-label': `展开「${item.intro}」决策卡`,
            'aria-expanded': String(STATE.suggest.expandedId === item.id),
            dataset: { testid: `suggest-info-${item.id}` },
            onclick: () => {
              STATE.suggest.expandedId = STATE.suggest.expandedId === item.id ? null : item.id;
              render();
            },
          }, 'i'),
        )),
      ),
      expanded
        ? h('dl', { class: 'ms-decision-card', dataset: { testid: 'suggest-decision-card' } },
            h('dt', { text: '标题' }), h('dd', { text: `${expanded.title} (${expanded.score})` }),
            h('dt', { text: '推荐理由' }), h('dd', { text: expanded.reason }),
            h('dt', { text: '预期改动' }), h('dd', { text: expanded.change }),
            h('dt', { text: '派发目标' }), h('dd', { text: expanded.target }),
            h('div', { class: 'ms-decision-foot' },
              h('button', {
                class: 'ms-btn is-sm',
                type: 'button',
                onclick: () => { STATE.suggest.expandedId = null; render(); },
              }, '收起'),
              h('button', {
                class: 'ms-btn is-primary is-sm',
                type: 'button',
                onclick: () => {
                  if (expanded.hasPlaceholder) {
                    STATE.confirmDraft = {
                      ticketId: 'suggest',
                      title: expanded.title,
                      text: expanded.prompt,
                      mode: 'existing-terminal',
                      terminalId: 'term-12',
                      autoFocus: true,
                    };
                    STATE.subview = 'confirm-dispatch';
                    render();
                  } else {
                    showToast({ tone: 'success', message: `已快发建议「${expanded.intro}」并切焦` });
                  }
                },
              }, expanded.hasPlaceholder ? '补全后派发' : '▶ 立即派发'),
            ),
          )
        : null,
    );
  }

  // ── Ticket / Map / Skills Views ─────────────────────────────────────────────────────────────
  function renderTicketCard(ticket) {
    return h('article', { class: 'ms-card', dataset: { testid: `ticket-card-${ticket.id}` } },
      h('h3', { class: 'ms-card-title', text: ticket.title }),
      h('div', { class: 'ms-card-foot' },
        h('div', { class: 'ms-card-meta' },
          h('span', { class: `ms-badge ${ticket.labelTone}`, text: ticket.label }),
          ticket.binding === 'working'
            ? h('span', { class: 'ms-badge is-working' },
                h('span', { class: 'ms-dot is-pulse', 'aria-hidden': 'true' }),
                ticket.stateText,
              )
            : h('span', { class: 'ms-muted', text: ticket.stateText }),
        ),
        buildSplitControl(ticket),
      ),
    );
  }

  function renderBoardView() {
    return [
      renderOnboardingCard(),
      renderSuggestBar(),
      h('div', { class: 'ms-card-list', dataset: { testid: 'board-list' } },
        TICKETS.map(renderTicketCard),
      ),
    ];
  }

  function renderMapView() {
    const mapTicket = {
      id: '2',
      title: '#2 Orca MattPocock Deck v0.2 规划地图',
      hasWorktree: false,
      hasPlaceholder: false,
      binding: null,
      primaryLong: '推进地图',
      primaryShort: '推进',
    };
    return [
      renderOnboardingCard(),
      h('section', { class: 'ms-card' },
        h('div', { class: 'ms-card-meta' },
          h('span', { class: 'ms-badge is-map', text: 'Map V2' }),
          h('span', { class: 'ms-muted', text: '进度 5/6 · 1 张原型票进行中' }),
        ),
        h('h3', { class: 'ms-card-title', text: mapTicket.title }),
        h('div', { class: 'ms-card-foot' },
          h('span', { class: 'ms-muted', text: 'Reconciled v0.2 Baseline' }),
          buildSplitControl(mapTicket),
        ),
      ),
      h('div', { class: 'ms-card-list' },
        MAP_CHILDREN.map(renderTicketCard),
      ),
    ];
  }

  function renderSkillsView() {
    return [
      h('div', { class: 'ms-card-list', dataset: { testid: 'skills-list' } },
        SKILLS.map((sk) => {
          const fakeTicket = {
            id: `skill-${sk.id}`,
            title: sk.cmd,
            hasWorktree: false,
            hasPlaceholder: false,
            binding: null,
            primaryLong: sk.cmd,
            primaryShort: '运行',
          };
          const primaryBtn = h('button', {
            class: 'ms-btn is-primary ms-split-primary',
            type: 'button',
            dataset: { splitRole: 'primary' },
            onclick: () => showToast({ tone: 'success', message: `已快发 ${sk.cmd} 至空闲 claude 终端 (T3a)` }),
          },
            h('span', { 'aria-hidden': 'true', text: '▶' }),
            h('span', { class: 'ms-skill-long', text: sk.cmd }),
            h('span', { class: 'ms-skill-short', text: '运行' }),
          );
          const caretBtn = h('button', {
            class: 'ms-btn ms-split-caret',
            type: 'button',
            'aria-haspopup': 'menu',
            'aria-expanded': 'false',
            'aria-label': `${sk.cmd} 更多选项`,
            dataset: { splitRole: 'caret' },
            onclick: (ev) => { ev.stopPropagation(); openDropdownFor(caretBtn, fakeTicket); },
          }, '▾');

          return h('article', { class: 'ms-skill-row' },
            h('div', { class: 'ms-skill-meta' },
              h('span', { class: 'ms-skill-cmd', text: sk.cmd }),
              h('span', { class: 'ms-skill-desc', text: sk.desc }),
            ),
            h('div', { class: 'ms-split-actions', role: 'group' }, primaryBtn, caretBtn),
          );
        }),
      ),
    ];
  }

  // ── Flow 2b: Inline Confirm Dispatch Subview (zero nested scroll + sticky opaque footer) ────
  function renderConfirmDispatchView() {
    const d = STATE.confirmDraft;
    const hasSlot = /【[^【】\n]*】/.test(d.text);

    const ta = h('textarea', {
      class: 'ms-textarea is-mono',
      id: 'confirm-prompt-input',
      dataset: { testid: 'confirm-prompt-textarea' },
      oninput: (ev) => {
        d.text = ev.target.value;
        autoSizeTextarea(ev.target);
      },
    });
    ta.value = d.text;

    const modes = [
      { id: 'new-terminal', label: '当前工作区新开终端 (T1 · agent.launch)', badge: '推荐' },
      { id: 'ticket-worktree', label: '新建 Ticket Worktree (T2 · 隔离分支)', badge: `已有 ${STATE.worktreeCount} 个`, tone: 'is-warning' },
      { id: 'existing-terminal', label: '复用空闲终端 claude · term-12 (T3b)', badge: '安全中继' },
    ];

    const subview = h('section', {
      class: 'orca-subview',
      'aria-label': 'Confirm Dispatch',
      dataset: { testid: 'confirm-dispatch-view' },
    },
      h('div', { class: 'orca-subview-header' },
        h('button', {
          class: 'ms-btn is-sm',
          type: 'button',
          onclick: () => { STATE.subview = null; render(); },
        }, '← 返回'),
        h('h2', { class: 'orca-subview-title', text: `Confirm Dispatch · ${d.title}` }),
      ),
      h('div', { class: 'orca-subview-body' },
        hasSlot
          ? h('div', { class: 'ms-placeholder-banner', role: 'status', text: '检测到未填占位符 【…】，请确认或补全后再派发（Esc 取消仍保留草稿）。' })
          : null,
        h('div', { class: 'ms-field' },
          h('label', { class: 'ms-field-label', for: 'confirm-prompt-input', text: '提示词正文' }),
          ta,
        ),
        h('div', { class: 'ms-field' },
          h('span', { class: 'ms-field-label', text: '派发目标与传输通道' }),
          h('div', { class: 'ms-radio-list', role: 'radiogroup', 'aria-label': '选择派发目标' },
            modes.map((m) => h('label', { class: `ms-radio-card ${d.mode === m.id ? 'is-selected' : ''}` },
              h('span', { class: 'ms-radio-left' },
                h('input', {
                  type: 'radio',
                  name: 'confirm-mode',
                  value: m.id,
                  checked: d.mode === m.id,
                  onchange: () => { d.mode = m.id; render(); },
                }),
                h('span', { text: m.label }),
              ),
              m.badge ? h('span', { class: `ms-badge ${m.tone || ''}`, text: m.badge }) : null,
            )),
          ),
        ),
        h('label', { class: 'ms-check-label-row' },
          h('input', {
            type: 'checkbox',
            checked: d.autoFocus,
            onchange: (ev) => { d.autoFocus = ev.target.checked; },
          }),
          h('span', { text: '派发后自动切焦到目标终端 (dispatchAutoFocus)' }),
        ),
        // Extra context card to ensure .ms-main genuinely overflows & tests sticky footer scroll seal
        h('div', { class: 'ms-card' },
          h('span', { class: 'ms-field-label', text: '传输与隔离检查' }),
          h('span', { class: 'ms-muted', text: '工作区键：matt-deck:dispatch:ws:a9f412e8 · 所有仓库路径已自动包裹反引号，避免误触 team-agent-router。' }),
          h('span', { class: 'ms-muted', text: '若长度超 4,096 字将原子落盘至 <dataDir>/prompts/ 并发送短读取指引。' }),
        ),
      ),
      h('div', { class: 'orca-subview-actions', dataset: { testid: 'sticky-footer' } },
        h('button', {
          class: 'ms-btn',
          type: 'button',
          onclick: () => { STATE.subview = null; render(); },
        }, '取消'),
        h('button', {
          class: 'ms-btn is-primary',
          type: 'button',
          dataset: { testid: 'confirm-send-btn' },
          onclick: () => {
            STATE.subview = null;
            showToast({ tone: 'success', message: `已通过 ${d.mode} 派发并切焦` });
            render();
          },
        }, '▶ 确认派发'),
      ),
    );

    queueMicrotask(() => autoSizeTextarea(ta));
    return subview;
  }

  // ── Flow 3: New Demand Inline Dual-Card Subview (zero nested scroll + sticky opaque footer) ─
  // Chain "A → B → C" rendered as unbreakable steps (token + its trailing arrow), so the line can
  // only wrap at arrow boundaries (never inside a command token like "/to-" | "spec"), and a wrapped
  // line never starts with a bare arrow: "/grill-with-docs →" | "/to-spec → /to-tickets".
  const chainParts = (chain) => chain.split(' → ').map((tok, i, arr) => h('span', { class: 'ms-chain-step' },
    h('span', { class: `ms-chain-token${i === 0 ? ' is-lead' : ''}`, text: tok }),
    i < arr.length - 1 ? h('span', { class: 'ms-chain-arrow', text: '→' }) : null,
  ));

  function renderNewDemandView() {
    const nd = STATE.newDemand;
    const gridClass = STATE.demandLayout === 'side-by-side'
      ? 'ms-demand-grid is-forced-side'
      : STATE.demandLayout === 'stacked'
        ? 'ms-demand-grid is-stacked'
        : 'ms-demand-grid';

    const flows = [
      {
        id: 'explore',
        name: '探索流程',
        cmd: '/wayfinder',
        desc: '模糊想法先画决策地图，拆解调研/原型/追问',
        chain: '/wayfinder → 调研/原型 → /to-spec',
      },
      {
        id: 'implement',
        name: '实施流程',
        cmd: '/grill-with-docs',
        desc: '明确需求直接出计划、验收规格与工单',
        chain: '/grill-with-docs → /to-spec → /to-tickets',
      },
    ];

    const ta = h('textarea', {
      class: 'ms-textarea',
      id: 'new-demand-input',
      placeholder: '描述想解决的问题、背景或目标…（支持多行，自动增高无内部滚动条）',
      dataset: { testid: 'new-demand-textarea' },
      oninput: (ev) => {
        nd.text = ev.target.value;
        autoSizeTextarea(ev.target);
      },
    });
    ta.value = nd.text;

    const subview = h('section', {
      class: 'orca-subview',
      'aria-label': '新建需求',
      dataset: { testid: 'new-demand-view' },
    },
      h('div', { class: 'orca-subview-header' },
        h('button', {
          class: 'ms-btn is-sm',
          type: 'button',
          onclick: () => { STATE.subview = null; render(); },
        }, '← 返回'),
        h('h2', { class: 'orca-subview-title', text: '新建需求 · 选路直发' }),
      ),
      h('div', { class: 'orca-subview-body' },
        h('div', { class: gridClass, role: 'radiogroup', 'aria-label': '选择需求流程', dataset: { testid: 'demand-dual-grid' } },
          flows.map((f) => h('button', {
            class: `ms-demand-card ${nd.flow === f.id ? 'is-selected' : ''}`,
            type: 'button',
            role: 'radio',
            'aria-checked': String(nd.flow === f.id),
            dataset: { testid: `demand-card-${f.id}` },
            onclick: () => { nd.flow = f.id; render(); },
          },
            // No title-row command badge: the chain's lead token (accent link) already names the command,
            // and a badge long enough for /grill-with-docs squeezed the title onto several lines at 320/380 px.
            h('span', { class: 'ms-demand-name', text: f.name }),
            h('span', { class: 'ms-demand-desc', text: f.desc }),
            h('span', { class: 'ms-demand-chain' }, ...chainParts(f.chain)),
          )),
        ),
        h('div', { class: 'ms-field' },
          h('label', { class: 'ms-field-label', for: 'new-demand-input', text: '需求描述' }),
          ta,
        ),
        h('div', { class: 'ms-field' },
          h('span', { class: 'ms-field-label', text: '目标工作区' }),
          h('div', { class: 'ms-radio-list', role: 'radiogroup', 'aria-label': '目标工作区' },
            h('label', { class: `ms-radio-card ${nd.target === 'current' ? 'is-selected' : ''}` },
              h('span', { class: 'ms-radio-left' },
                h('input', {
                  type: 'radio',
                  name: 'demand-target',
                  value: 'current',
                  checked: nd.target === 'current',
                  onchange: () => { nd.target = 'current'; render(); },
                }),
                h('span', { text: '当前工作区（T1 新建会话）' }),
              ),
            ),
            h('label', { class: `ms-radio-card ${nd.target === 'worktree' ? 'is-selected' : ''}` },
              h('span', { class: 'ms-radio-left' },
                h('input', {
                  type: 'radio',
                  name: 'demand-target',
                  value: 'worktree',
                  checked: nd.target === 'worktree',
                  onchange: () => { nd.target = 'worktree'; render(); },
                }),
                h('span', { text: '新建 Ticket Worktree（T2 隔离分支）' }),
              ),
              h('span', { class: 'ms-badge is-warning', text: `已有 ${STATE.worktreeCount} 个` }),
            ),
          ),
        ),
      ),
      h('div', { class: 'orca-subview-actions', dataset: { testid: 'sticky-footer' } },
        h('button', {
          class: 'ms-btn',
          type: 'button',
          onclick: () => { STATE.subview = null; render(); },
        }, '取消'),
        h('button', {
          class: 'ms-btn is-primary',
          type: 'button',
          dataset: { testid: 'demand-dispatch-btn' },
          onclick: () => {
            const cmd = nd.flow === 'explore' ? '/wayfinder' : '/grill-with-docs';
            STATE.subview = null;
            showToast({
              tone: 'success',
              message: `已快发 ${cmd} 至 ${nd.target === 'worktree' ? '新 Ticket Worktree' : '当前工作区 claude 终端'} 并切焦`,
            });
            render();
          },
        }, nd.flow === 'explore' ? '▶ 直接派发（探索）' : '▶ 直接派发（实施）'),
      ),
    );

    queueMicrotask(() => autoSizeTextarea(ta));
    return subview;
  }

  // ── Flow 4a: WorkRoute View ─────────────────────────────────────────────────────────────────
  function renderWorkRouteView() {
    const stateMeta = {
      blocked: { label: '阻塞', tone: 'is-danger' },
      waiting: { label: '等待回复', tone: 'is-warning' },
      working: { label: '运行中', tone: 'is-working' },
      done: { label: '已完成', tone: 'is-success' },
      stale: { label: '已陈旧', tone: 'is-muted' },
    };

    const counts = { blocked: 0, waiting: 0, working: 0, done: 0, stale: 0 };
    for (const row of STATE.workroute) counts[row.state] = (counts[row.state] || 0) + 1;

    return [
      h('section', { class: 'ms-wr-summary', dataset: { testid: 'workroute-summary' } },
        h('div', { class: 'ms-wr-counts' },
          h('span', { class: 'ms-badge is-danger', text: `阻塞 ${counts.blocked}` }),
          h('span', { class: 'ms-badge is-warning', text: `待回复 ${counts.waiting}` }),
          h('span', { class: 'ms-badge is-working', text: `运行中 ${counts.working}` }),
          h('span', { class: 'ms-badge is-success', text: `已完成 ${counts.done}` }),
          h('span', { class: 'ms-badge is-muted', text: `陈旧 ${counts.stale}` }),
        ),
        STATE.worktreeCount >= 4
          ? h('div', { class: 'ms-wr-warn', role: 'status', dataset: { testid: 'worktree-concurrency-badge' } },
              h('span', { text: `当前已有 ${STATE.worktreeCount} 个并发 Ticket Worktree 在办（软提醒，不阻断创建）` }),
            )
          : null,
      ),
      renderSuggestBar(),
      h('div', { class: 'ms-wr-list', dataset: { testid: 'workroute-list' } },
        STATE.workroute.map((row) => {
          const meta = stateMeta[row.state];
          const isLive = row.presence === 'live';

          const rowEl = h('article', {
            class: `ms-wr-row ${isLive ? 'is-clickable' : ''}`,
            tabindex: isLive ? '0' : undefined,
            role: isLive ? 'button' : undefined,
            dataset: { testid: `wr-row-${row.id}`, state: row.state, presence: row.presence },
            onclick: isLive
              ? () => showToast({ tone: 'success', message: `terminal.focus → 已聚焦 ${row.ticket} (${row.agent} · ${row.terminalId})` })
              : undefined,
            onkeydown: isLive
              ? (ev) => {
                  if (ev.key === 'Enter' || ev.key === ' ') {
                    ev.preventDefault();
                    showToast({ tone: 'success', message: `terminal.focus → 已聚焦 ${row.ticket} (${row.agent} · ${row.terminalId})` });
                  }
                }
              : undefined,
          },
            h('div', { class: 'ms-wr-top' },
              h('span', { class: 'ms-wr-title', text: `${row.ticket} ${row.title}` }),
              h('span', { class: `ms-badge ${meta.tone}` },
                row.state === 'working' ? h('span', { class: 'ms-dot is-pulse', 'aria-hidden': 'true' }) : null,
                meta.label,
              ),
            ),
            h('div', { class: 'ms-wr-meta' },
              h('span', { class: 'ms-badge is-muted ms-code', text: row.worktree }),
              h('span', { class: 'ms-muted', text: `${row.agent} · ${row.age}` }),
              row.collision
                ? h('span', { class: 'ms-badge is-warning', dataset: { testid: 'wr-collision-badge' }, text: `⚠ ${row.collision}` })
                : null,
              row.presence === 'exited-resumable'
                ? h('span', { class: 'ms-muted', text: '会话已退出 · 可恢复' })
                : null,
              row.presence === 'worktree-deleted'
                ? h('span', { class: 'ms-muted', text: '工作树已删除' })
                : null,
            ),
            row.presence === 'exited-resumable'
              ? h('div', { class: 'ms-wr-actions' },
                  h('button', {
                    class: 'ms-btn is-primary is-sm',
                    type: 'button',
                    dataset: { testid: `wr-resume-${row.id}` },
                    onclick: (ev) => {
                      ev.stopPropagation();
                      row.presence = 'live';
                      row.state = 'waiting';
                      row.terminalId = 'term-resumed-39';
                      showToast({ tone: 'success', message: `agent.resume(${row.orcaSessionId}) → 已恢复 ${row.ticket} 并聚焦终端` });
                      render();
                    },
                  }, '恢复会话'),
                )
              : row.presence === 'worktree-deleted'
                ? h('div', { class: 'ms-wr-actions' },
                    h('button', {
                      class: 'ms-btn is-sm',
                      type: 'button',
                      dataset: { testid: `wr-dismiss-${row.id}` },
                      onclick: (ev) => {
                        ev.stopPropagation();
                        STATE.workroute = STATE.workroute.filter((r) => r.id !== row.id);
                        showToast({ tone: 'success', message: `已清理 ${row.ticket} 陈旧 WorkRoute 记录` });
                        render();
                      },
                    }, '清理记录'),
                    h('button', {
                      class: 'ms-btn is-sm',
                      type: 'button',
                      onclick: (ev) => {
                        ev.stopPropagation();
                        STATE.worktreeCount += 1;
                        showToast({ tone: 'success', message: `已为 ${row.ticket} 重建 Ticket Worktree 并切入` });
                        render();
                      },
                    }, '新建 Ticket Worktree'),
                  )
                : null,
          );

          return rowEl;
        }),
      ),
    ];
  }

  // ── Flow 4b: Settings + Explicit Rule Opt-in ────────────────────────────────────────────────
  function renderSettingsView() {
    const r = STATE.rules;
    return [
      h('section', { class: 'ms-card', dataset: { testid: 'explicit-rules-card' } },
        h('div', { class: 'ms-card-head' },
          h('h3', { class: 'ms-card-title', text: 'Explicit Rule Opt-in · AGENTS.md' }),
          h('span', {
            class: `ms-badge ${r.status === 'enabled' ? 'is-success' : 'is-muted'}`,
            dataset: { testid: 'rules-status-badge' },
            text: r.status === 'enabled' ? '已启用 (v1)' : '未启用',
          }),
        ),
        h('p', {
          class: 'ms-muted',
          style: 'margin:0',
          text: '仅写入项目根 AGENTS.md 受控定界符区块（7 行 / 4 条铁律），让终端手工对话也遵循 Deck 约定；绝不静默改写全局 ~/.claude/CLAUDE.md。',
        }),
        r.hasClaudeMdOnly
          ? h('div', { class: 'ms-placeholder-banner', text: '提示：检测到本仓使用 CLAUDE.md 且无 AGENTS.md；启用后建议在 CLAUDE.md 中添加 @AGENTS.md 引用或复制片段。' })
          : null,
        h('div', { class: 'ms-onb-actions' },
          h('button', {
            class: 'ms-btn is-sm',
            type: 'button',
            dataset: { testid: 'rules-preview-btn' },
            onclick: () => { r.previewOpen = !r.previewOpen; render(); },
          }, r.previewOpen ? '收起 Diff' : '预览 Diff'),
          r.status !== 'enabled'
            ? h('button', {
                class: 'ms-btn is-primary is-sm',
                type: 'button',
                dataset: { testid: 'rules-apply-btn' },
                onclick: () => {
                  r.status = 'enabled';
                  r.previewOpen = true;
                  r.confirmEmptyRemove = false;
                  showToast({ tone: 'success', message: '已原子写入 AGENTS.md 托管区块 (v1)' });
                  render();
                },
              }, '写入托管区块')
            : h('button', {
                class: 'ms-btn is-danger is-sm',
                type: 'button',
                dataset: { testid: 'rules-remove-btn' },
                onclick: () => {
                  r.confirmEmptyRemove = true;
                  render();
                },
              }, '撤销托管区块'),
        ),
        r.previewOpen
          ? h('pre', { class: 'ms-diff-box', dataset: { testid: 'rules-diff-preview' } },
              RULE_LINES.map((line) => h('span', { class: 'ms-diff-add', text: `+ ${line}` })),
            )
          : null,
        r.confirmEmptyRemove
          ? h('div', { class: 'orca-confirm-strip', role: 'alertdialog', dataset: { testid: 'rules-remove-confirm' } },
              h('h4', { class: 'orca-confirm-title', text: '撤销后 AGENTS.md 将为空文件' }),
              h('p', { class: 'orca-confirm-desc', text: '请选择清理方式（绝不未经同意静默删除文件）：' }),
              h('div', { class: 'ms-onb-actions' },
                h('button', {
                  class: 'ms-btn is-danger-solid is-sm',
                  type: 'button',
                  onclick: () => {
                    r.status = 'disabled';
                    r.confirmEmptyRemove = false;
                    r.previewOpen = false;
                    showToast({ tone: 'success', message: '已撤销托管区块并删除空白 AGENTS.md' });
                    render();
                  },
                }, '删除空白 AGENTS.md'),
                h('button', {
                  class: 'ms-btn is-sm',
                  type: 'button',
                  onclick: () => {
                    r.status = 'disabled';
                    r.confirmEmptyRemove = false;
                    showToast({ tone: 'success', message: '已撤销托管区块并保留空 AGENTS.md' });
                    render();
                  },
                }, '保留空文件'),
              ),
            )
          : null,
      ),
      h('section', { class: 'ms-card' },
        h('h3', { class: 'ms-card-title', text: '引导与本地技能入口' }),
        h('div', { class: 'ms-onb-actions' },
          h('button', {
            class: 'ms-btn is-sm',
            type: 'button',
            onclick: () => {
              STATE.onboarding.dismissed = false;
              STATE.onboarding.allPassed = false;
              STATE.tab = 'board';
              render();
            },
          }, '重新打开 Onboarding Card'),
          h('button', {
            class: 'ms-btn is-sm',
            type: 'button',
            onclick: () => { STATE.tab = 'skills'; render(); },
          }, '管理本地技能 (27 个 · v1.3.2)'),
        ),
      ),
    ];
  }

  function autoSizeTextarea(el) {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(el.scrollHeight, 76)}px`;
  }

  // ── Header & Full Render ────────────────────────────────────────────────────────────────────
  function renderHeader() {
    const ob = STATE.onboarding;
    const showGuidePill = ob.dismissed && !ob.allPassed;
    const completedCount = ob.stage - 1;
    const liveActiveCount = STATE.workroute.filter((r) => r.state === 'blocked' || r.state === 'waiting' || r.state === 'working').length;

    const tabs = [
      { id: 'board', label: '任务板' },
      { id: 'map', label: '地图' },
      { id: 'skills', label: '技能' },
      { id: 'workroute', label: 'WorkRoute', count: liveActiveCount },
      { id: 'settings', label: '设置' },
    ];

    return h('header', { class: 'ms-header' },
      h('div', { class: 'ms-topbar' },
        h('div', { class: 'ms-topbar-left' },
          h('span', { class: 'ms-ws-chip' },
            h('span', { class: 'ms-ws-name', text: 'Orca-plugin (main)' }),
          ),
          showGuidePill
            ? h('button', {
                class: 'ms-guide-pill',
                type: 'button',
                dataset: { testid: 'topbar-guide-pill' },
                onclick: () => {
                  ob.dismissed = false;
                  STATE.subview = null;
                  STATE.tab = 'board';
                  render();
                },
              },
                h('span', { class: 'ms-guide-dot', 'aria-hidden': 'true' }),
                `引导 ${completedCount}/4`,
              )
            : null,
        ),
        h('div', { class: 'ms-topbar-right' },
          h('button', {
            class: 'ms-btn is-primary',
            type: 'button',
            dataset: { testid: 'new-demand-btn' },
            onclick: () => {
              closeDropdown();
              STATE.subview = STATE.subview === 'new-demand' ? null : 'new-demand';
              render();
            },
          },
            h('span', { class: 'ms-long-cta', text: '+ 新建需求' }),
            h('span', { class: 'ms-short-cta', text: '+ 新建' }),
          ),
          h('button', {
            class: 'ms-btn is-icon',
            type: 'button',
            'aria-label': STATE.theme === 'dark' ? '切换浅色主题' : '切换深色主题',
            dataset: { testid: 'theme-toggle-btn' },
            onclick: () => {
              STATE.theme = STATE.theme === 'dark' ? 'light' : 'dark';
              render();
            },
          }, STATE.theme === 'dark' ? '☀' : '☾'),
        ),
      ),
      h('nav', { class: 'ms-tabbar', role: 'tablist', 'aria-label': '主视图切换' },
        tabs.map((t) => h('button', {
          class: `ms-tab ${STATE.tab === t.id && !STATE.subview ? 'is-active' : ''}`,
          type: 'button',
          role: 'tab',
          'aria-selected': String(STATE.tab === t.id && !STATE.subview),
          dataset: { testid: `tab-${t.id}` },
          onclick: () => {
            closeDropdown();
            STATE.subview = null;
            STATE.tab = t.id;
            render();
          },
        },
          t.label,
          t.count ? h('span', { class: 'ms-tab-count', text: String(t.count) }) : null,
        )),
      ),
    );
  }

  function render() {
    applyTheme();
    const app = document.getElementById('app');
    app.replaceChildren();

    const main = h('main', {
      class: `ms-main ${STATE.subview ? 'has-subview' : ''}`,
      dataset: { testid: 'ms-main' },
    });

    if (STATE.subview === 'confirm-dispatch') {
      main.append(renderConfirmDispatchView());
    } else if (STATE.subview === 'new-demand') {
      main.append(renderNewDemandView());
    } else if (STATE.tab === 'board') {
      main.append(...renderBoardView().filter(Boolean));
    } else if (STATE.tab === 'map') {
      main.append(...renderMapView().filter(Boolean));
    } else if (STATE.tab === 'skills') {
      main.append(...renderSkillsView().filter(Boolean));
    } else if (STATE.tab === 'workroute') {
      main.append(...renderWorkRouteView().filter(Boolean));
    } else if (STATE.tab === 'settings') {
      main.append(...renderSettingsView().filter(Boolean));
    }

    app.append(renderHeader(), main);
    renderToast();
    if (STATE.dropdown) closeDropdown();
  }

  // ── Apply initial ?view= state deterministically ────────────────────────────────────────────
  function applyViewPreset(view) {
    closeDropdown();
    clearToast();
    STATE.subview = null;
    STATE.onboarding.conflictMode = false;
    STATE.onboarding.installed = false;
    STATE.onboarding.allPassed = false;
    STATE.suggest.dismissed = false;
    STATE.suggest.expandedId = null;

    switch (view) {
      case 'onboarding-s1':
        STATE.tab = 'board';
        STATE.onboarding.dismissed = false;
        STATE.onboarding.stage = 1;
        break;
      case 'onboarding-s2':
        STATE.tab = 'board';
        STATE.onboarding.dismissed = false;
        STATE.onboarding.stage = 2;
        STATE.onboarding.selectedBackend = 'github';
        break;
      case 'onboarding-s3':
        STATE.tab = 'board';
        STATE.onboarding.dismissed = false;
        STATE.onboarding.stage = 3;
        break;
      case 'onboarding-s4':
        STATE.tab = 'board';
        STATE.onboarding.dismissed = false;
        STATE.onboarding.stage = 4;
        STATE.onboarding.checks.forEach((c) => { c.fixed = false; });
        break;
      case 'onboarding-conflict':
        STATE.tab = 'board';
        STATE.onboarding.dismissed = false;
        STATE.onboarding.stage = 1;
        STATE.onboarding.conflictMode = true;
        break;
      case 'board-quick-dispatch':
        STATE.tab = 'board';
        STATE.onboarding.dismissed = true;
        STATE.onboarding.stage = 3;
        STATE.suggest.expandedId = 'sug-1';
        break;
      case 'board-dropdown':
        STATE.tab = 'board';
        STATE.onboarding.dismissed = true;
        STATE.onboarding.stage = 3;
        break;
      case 'confirm-dispatch':
        STATE.tab = 'board';
        STATE.onboarding.dismissed = true;
        STATE.subview = 'confirm-dispatch';
        break;
      case 'new-demand':
        STATE.tab = 'board';
        STATE.onboarding.dismissed = true;
        STATE.subview = 'new-demand';
        break;
      case 'map':
        STATE.tab = 'map';
        STATE.onboarding.dismissed = true;
        break;
      case 'skills':
        STATE.tab = 'skills';
        STATE.onboarding.dismissed = true;
        break;
      case 'workroute':
        STATE.tab = 'workroute';
        STATE.onboarding.dismissed = true;
        break;
      case 'settings':
        STATE.tab = 'settings';
        STATE.onboarding.dismissed = true;
        STATE.rules.previewOpen = false;
        break;
      case 'settings-rules':
        STATE.tab = 'settings';
        STATE.onboarding.dismissed = true;
        STATE.rules.status = 'disabled';
        STATE.rules.previewOpen = true;
        break;
      default:
        STATE.tab = 'board';
        STATE.onboarding.dismissed = false;
        STATE.onboarding.stage = 1;
        break;
    }

    render();

    if (view === 'board-dropdown') {
      const caret = document.querySelector('[data-testid="ticket-caret-42"]');
      if (caret) openDropdownFor(caret, TICKETS[0]);
    }
  }

  // Global dismiss handlers
  document.addEventListener('click', (ev) => {
    if (!STATE.dropdown) return;
    const menu = document.querySelector('[data-testid="split-dropdown-menu"]');
    if (menu && (menu.contains(ev.target) || STATE.dropdown.anchorEl.contains(ev.target))) return;
    closeDropdown();
  });

  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      if (STATE.dropdown) {
        const anchor = STATE.dropdown.anchorEl;
        closeDropdown();
        anchor?.focus();
      } else if (STATE.subview) {
        STATE.subview = null;
        render();
      }
    }
  });

  window.addEventListener('resize', () => {
    if (STATE.dropdown) renderDropdown();
  });

  // Expose tiny test handle for headless Chrome harness
  window.__proto = {
    setTheme(next) {
      STATE.theme = next === 'dark' ? 'dark' : 'light';
      applyTheme();
    },
    setView(view) {
      applyViewPreset(view);
    },
    setDemandLayout(mode) {
      STATE.demandLayout = mode;
      render();
    },
    getState() {
      return {
        theme: STATE.theme,
        tab: STATE.tab,
        subview: STATE.subview,
        stage: STATE.onboarding.stage,
        dismissed: STATE.onboarding.dismissed,
        installed: STATE.onboarding.installed,
        toast: STATE.toast ? { tone: STATE.toast.tone, message: STATE.toast.message, persist: STATE.toast.persist } : null,
        rulesStatus: STATE.rules.status,
      };
    },
  };

  applyViewPreset(params.get('view') || 'onboarding-s1');
})();
