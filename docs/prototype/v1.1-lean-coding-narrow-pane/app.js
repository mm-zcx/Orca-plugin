/* Orca FlowDeck v1.1 — Lean Coding (L3 Controls + L4 Hygiene Strip & Read-Only Band Bridge)
 * Narrow-Sidebar Interactive Prototype (#128 / Map #121)
 *
 * Architecture:
 *   Part 1: Pure portable domain logic (`LeanCodingLogic`) — zero DOM dependencies.
 *           Models ADR-0008 (3 tabs / 4 topbar / 2 status bar), ADR-0010 (11 visible skills,
 *           +0 tok delta), ADR-0011 (modules.leanCoding opt-in, 4 user-only /ponytail*, off-state 0 UI),
 *           ADR-0012 (off|lite|full|ultra, differential Role Persona budget 600B/250B/0B,
 *           independent AGENTS.md flowdeck:lean-coding <= 900c non-silent drift sync),
 *           and ADR-0013 (L4 local Git Code Hygiene strip, honest Observation Coverage degradation,
 *           optional read-only external Ponytail Band CSV bridge).
 *   Part 2: Reactive in-memory store & 4 required preset scenarios.
 *   Part 3: Thin narrow-pane renderer (280/320/380px, Dark & Light) + right-side Contract Inspector.
 */
(() => {
  'use strict';

  // ── Part 1: Pure Portable Domain Logic (Zero DOM) ──────────────────────────
  const LEAN_LEVELS = ['off', 'lite', 'full', 'ultra'];

  const LEVEL_META = {
    off: { label: 'off', tone: 'muted', chars: 0, summary: '关闭精简编码纪律注入' },
    lite: { label: 'lite', tone: 'info', chars: 580, summary: '轻量最小改动 + shortcut: 触发器格式' },
    full: { label: 'full', tone: 'purple', chars: 742, summary: '完整精简纪律 + 复用优先 + TDD 优先边界' },
    ultra: { label: 'ultra', tone: 'warning', chars: 812, summary: '严格范围质疑 + 防过度抽象 + 完整精简纪律' },
  };

  const CORE_SKILLS = [
    { name: 'grill-me', desc: '深度追问需求边界与隐含假设', tone: 'purple', pack: 'core' },
    { name: 'tdd', desc: '红绿测试驱动开发 (优先于极简实现)', tone: 'success', pack: 'core' },
    { name: 'code-review', desc: 'Standards + Spec 双轴并行评审', tone: 'info', pack: 'core' },
    { name: 'codebase-design', desc: '深模块接口与接缝设计', tone: 'info', pack: 'core' },
    { name: 'pr', desc: '三段式 PR 描述生成', tone: 'muted', pack: 'core' },
  ];

  const PONYTAIL_SKILLS = [
    { name: 'ponytail', desc: '精简编码临时档位 (仅本对话生效)', tone: 'purple', pack: 'ponytail', userOnly: true },
    { name: 'ponytail-review', desc: '六维生产风险与跨调用方回归审查', tone: 'purple', pack: 'ponytail', userOnly: true },
    { name: 'ponytail-audit', desc: '并发/安全/死代码/热点与缺失高风险测试', tone: 'warning', pack: 'ponytail', userOnly: true },
    { name: 'ponytail-debt', desc: 'shortcut: 债账本与缺失触发器审计', tone: 'info', pack: 'ponytail', userOnly: true },
  ];

  const ROLES = [
    { key: 'builtin/implementer', name: '工程实施专家', category: 'writer', track: 'execution', baseBytes: 860 },
    { key: 'builtin/tester', name: '测试工程师', category: 'writer', track: 'execution', baseBytes: 824 },
    { key: 'builtin/reviewer', name: '代码审查员', category: 'reviewer', track: 'balanced', baseBytes: 882 },
    { key: 'builtin/debugger', name: '缺陷诊断专家', category: 'reviewer', track: 'balanced', baseBytes: 845 },
    { key: 'builtin/architect', name: '系统架构师', category: 'architect', track: 'deep', baseBytes: 888 },
    { key: 'builtin/researcher', name: '调研规划师', category: 'readonly', track: 'balanced', baseBytes: 817 },
  ];

  const AGENTS = [
    { id: 'claude', name: 'Claude', model: 'claude-sonnet-4-6' },
    { id: 'codex', name: 'Codex', model: 'gpt-5.4' },
    { id: 'antigravity', name: 'Antigravity', model: 'gemini-4-neon' },
    { id: 'dsh', name: 'DSH', model: 'deepseek-v3' },
  ];

  const LeanCodingLogic = {
    getEffectiveLeanCoding(state) {
      if (typeof state.workspacePreset.leanCoding === 'boolean') {
        return state.workspacePreset.leanCoding;
      }
      return Boolean(state.config.modules.leanCoding);
    },

    getEffectiveLevel(state, oneOffOverride = '') {
      if (!this.getEffectiveLeanCoding(state)) {
        return { level: 'off', source: '模块关闭 (强制 off)' };
      }
      if (oneOffOverride && LEAN_LEVELS.includes(oneOffOverride)) {
        return { level: oneOffOverride, source: 'Level 1 · Confirm Dispatch 单次覆盖' };
      }
      if (state.workspacePreset.leanCodingLevel && LEAN_LEVELS.includes(state.workspacePreset.leanCodingLevel)) {
        return { level: state.workspacePreset.leanCodingLevel, source: 'Level 2 · 工作区预设 (ui-prefs.json)' };
      }
      const globalLevel = state.config.leanCoding.defaultLevel || 'full';
      return { level: globalLevel, source: 'Level 3 · 全局默认 (config.json)' };
    },

    getDifferentialRoleBudget(roleKey, effectiveLevel) {
      const role = ROLES.find((r) => r.key === roleKey) || ROLES[0];
      if (!effectiveLevel || effectiveLevel === 'off') {
        return {
          role,
          capBytes: 0,
          actualBytes: 0,
          label: `${role.key.replace('builtin/', '')} 0B`,
          note: '档位为 off，0 字节注入（FLOWDECK-META v3 省略 leanLevel）',
          tone: 'muted',
        };
      }
      if (role.category === 'writer') {
        const bytes = effectiveLevel === 'lite' ? 410 : (effectiveLevel === 'full' ? 540 : 592);
        return {
          role,
          capBytes: 600,
          actualBytes: bytes,
          label: `${role.key.replace('builtin/', '')} <=600B (TDD 优先)`,
          note: `实注 ${bytes} B / 600 B · 显式声明红绿 TDD 优先于极简实现，含 shortcut: 规范`,
          tone: 'purple',
        };
      }
      if (role.category === 'reviewer') {
        const bytes = effectiveLevel === 'ultra' ? 242 : 214;
        return {
          role,
          capBytes: 250,
          actualBytes: bytes,
          label: `${role.key.replace('builtin/', '')} <=250B`,
          note: `实注 ${bytes} B / 250 B · 防过度抽象与 shortcut: 缺失触发器检查，不抑制双轴审查`,
          tone: 'info',
        };
      }
      if (role.category === 'architect') {
        if (effectiveLevel === 'ultra') {
          return {
            role,
            capBytes: 200,
            actualBytes: 176,
            label: 'architect <=200B (ultra 范围提示)',
            note: '实注 176 B / 200 B · 仅注入 2 行范围质疑提示，保留深模块设计自由',
            tone: 'warning',
          };
        }
        return {
          role,
          capBytes: 0,
          actualBytes: 0,
          label: 'architect 0B',
          note: '0 B · lite/full 零注入，完整保留深模块与接缝设计自由',
          tone: 'success',
        };
      }
      return {
        role,
        capBytes: 0,
        actualBytes: 0,
        label: `${role.key.replace('builtin/', '')} 0B`,
        note: '0 B · 调研/文档类角色零干扰',
        tone: 'success',
      };
    },

    getObservationState(state) {
      if (!this.getEffectiveLeanCoding(state)) {
        return {
          coverage: 'off',
          badge: '未启用',
          tone: 'muted',
          reuseDisplay: '—',
          reuseNote: '',
          testDisplay: '—',
          testNote: '',
          callersDisplay: '—',
          debtDisplay: '—',
        };
      }

      const h = state.hygiene;
      if (h.variant === 'unobserved_remote') {
        return {
          coverage: 'unobserved',
          badge: '未观测 (远端工作区)',
          tone: 'warning',
          remoteBanner: `远端工作区 (${state.workspace.remoteHostId}) · 跳过本地 Git 扫描，零 WSL 唤醒`,
          reuseDisplay: '—',
          reusePct: null,
          reuseNote: '远端跳过本地 Git 扫描（绝不伪造 0%）',
          testDisplay: '—',
          testTone: 'muted',
          testNote: '远端工作区未观测 · 跳过测试探测',
          callersDisplay: '—',
          callersList: [],
          debtDisplay: '—',
          debtSummary: '—（远端跳过扫描）',
        };
      }

      if (h.variant === 'partial_local') {
        const totalDefs = h.partialReused + h.partialNew;
        return {
          coverage: 'partial',
          badge: '部分观测 (本地 Git · 无 Hook)',
          tone: 'warning',
          remoteBanner: null,
          reuseDisplay: '—',
          reusePct: null,
          reuseNote: `定义不足 3 个 (${h.partialReused} reused / ${h.partialNew} new = ${totalDefs})，诚实降级`,
          testDisplay: '—',
          testTone: 'muted',
          testNote: '未观测 · 无 Hook（本地自由对话 / Codex CLI，绝不伪造 ✓）',
          callersDisplay: '0',
          callersList: [],
          debtDisplay: String(h.partialDebtTotal),
          debtSummary: `${h.partialDebtTotal} total · ${h.partialDebtMissing} missing trigger`,
        };
      }

      // Full observed local Git + Hook
      const totalDefs = h.reusedDefs + h.newDefs;
      const pct = totalDefs >= 3 ? Math.round((h.reusedDefs / totalDefs) * 100) : null;
      let testChip = `测试 ✓ ${h.testsPassed}`;
      let testTone = 'success';
      let testNote = `pass · ${h.testsPassed} passed (最近 Hook 实测 · ${h.lastScan})`;
      if (h.testState === 'fail') {
        testChip = `测试 失败 2/${h.testsPassed}`;
        testTone = 'danger';
        testNote = `fail · 2 failed / ${h.testsPassed} total（需先修复回归）`;
      } else if (h.testState === 'stale') {
        testChip = `测试 过期 ${h.testsPassed}`;
        testTone = 'warning';
        testNote = `stale · 代码在最近测试后已变更，建议重跑`;
      }

      return {
        coverage: 'observed',
        badge: '已实测 (本地 Git + Hook)',
        tone: 'success',
        remoteBanner: null,
        reuseDisplay: pct !== null ? `${pct}%` : '—',
        reusePct: pct,
        reuseNote: `${h.reusedDefs} reused / ${h.newDefs} new`,
        testDisplay: testChip,
        testTone,
        testNote,
        callersDisplay: String(h.openCallers.length),
        callersList: h.openCallers,
        debtDisplay: String(h.debtTotal),
        debtSummary: `${h.debtTotal} total · ${h.debtMissingTrigger} missing trigger`,
      };
    },

    getAgentsMdDrift(state) {
      const effectiveOn = this.getEffectiveLeanCoding(state);
      const { level } = this.getEffectiveLevel(state);
      const block = state.agentsMdLeanBlock;

      if (!block.installed) {
        return {
          status: 'absent',
          drifted: false,
          label: '未写入独立块（按需启用）',
          tone: 'muted',
        };
      }
      if (!effectiveOn || level === 'off') {
        return {
          status: 'drifted_off',
          drifted: true,
          label: `flowdeck:lean-coding 块仍为 ${block.level}，当前模块/档位已关（绝不静默改仓）`,
          tone: 'warning',
        };
      }
      if (block.level !== level) {
        return {
          status: 'drifted_level',
          drifted: true,
          label: `flowdeck:lean-coding 块当前 ${block.level}，工作区已切为 ${level}，绝不静默改仓`,
          tone: 'warning',
        };
      }
      return {
        status: 'synced',
        drifted: false,
        label: `已同步 (${block.level} · ${block.chars} / 900 chars)`,
        tone: 'success',
      };
    },

    computeStatusBar(state) {
      const drift = this.getAgentsMdDrift(state);
      const workingCount = state.workRouteTickets.filter((t) => t.state === 'working').length;
      const work = {
        tone: 'is-p2',
        label: `编排中(1) · 活跃 ${workingCount}`,
        tooltip: 'flowdeck-work：点击跳转运行态 (WorkRoute)',
      };
      const envWarn = drift.drifted || (this.getEffectiveLeanCoding(state) && state.externalPonytailDetected);
      const env = envWarn
        ? {
          tone: 'is-p1',
          label: drift.drifted ? 'AGENTS 漂移' : '外部共存',
          tooltip: 'flowdeck-env：检测到配置提示，点击打开环境与设置',
        }
        : {
          tone: 'is-p3',
          label: '环境 OK',
          tooltip: 'flowdeck-env：Core 27 技能与宿主契约正常',
        };
      return { work, env };
    },
  };

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // ── Lucide 24-grid Inline SVG Icons (Zero Forbidden Glyphs) ────────────────
  const ICONS = {
    chevronDown: '<svg class="fd-svg is-sm" viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>',
    chevronUp: '<svg class="fd-svg is-sm" viewBox="0 0 24 24"><path d="m18 15-6-6-6 6"/></svg>',
    arrowLeft: '<svg class="fd-svg" viewBox="0 0 24 24"><path d="m12 19-7-7 7-7"/><path d="M19 12H5"/></svg>',
    sparkles: '<svg class="fd-svg" viewBox="0 0 24 24"><path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z"/></svg>',
    settings: '<svg class="fd-svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l-.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></svg>',
    play: '<svg class="fd-svg is-sm" viewBox="0 0 24 24"><polygon points="6 3 20 12 6 21 6 3"/></svg>',
    x: '<svg class="fd-svg is-sm" viewBox="0 0 24 24"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>',
    refresh: '<svg class="fd-svg is-sm" viewBox="0 0 24 24"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></svg>',
    copy: '<svg class="fd-svg is-sm" viewBox="0 0 24 24"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>',
    shield: '<svg class="fd-svg is-sm" viewBox="0 0 24 24"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10"/></svg>',
    activity: '<svg class="fd-svg is-sm" viewBox="0 0 24 24"><path d="M22 12h-4l-3 9L9 3l-3 9H2"/></svg>',
    layers: '<svg class="fd-svg is-sm" viewBox="0 0 24 24"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>',
    lock: '<svg class="fd-svg is-sm" viewBox="0 0 24 24"><rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
    alertTriangle: '<svg class="fd-svg is-sm" viewBox="0 0 24 24"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>',
    bookOpen: '<svg class="fd-svg is-sm" viewBox="0 0 24 24"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>',
  };

  // ── Part 2: In-Memory Store & 4 Required Demo Presets ──────────────────────
  function createPresetState(preset = 'lean_observed', keepUi = {}) {
    const base = {
      preset,
      width: keepUi.width || 320,
      theme: keepUi.theme || 'dark',
      activeTab: 'workroute', // 'board' | 'map-v2' | 'workroute'
      subview: null, // null | { kind: 'env-settings', section: 'env'|'routing'|'skills'|'settings' } | { kind: 'confirm-dispatch', ticketKey }
      popover: null, // null | 'workspace' | 'preset' | 'skills'
      hygieneExpanded: false,
      workspace: {
        name: 'Orca-plugin',
        path: '/Users/mm-kzl/orca/workspaces/Orca-plugin',
        pinned: false,
        hostKind: 'local',
        remoteHostId: 'relayed-wsl:Ubuntu',
      },
      workspacePreset: {
        smartRouting: undefined,
        agent: '',
        leanCoding: undefined,
        leanCodingLevel: '',
      },
      config: {
        version: 1,
        modules: {
          smartRouting: true,
          leanCoding: false,
        },
        dispatch: {
          agent: 'claude',
          model: 'claude-sonnet-4-6',
          effort: 'high',
        },
        leanCoding: {
          defaultLevel: 'full',
          bandBridge: false,
        },
      },
      agentsMdLeanBlock: {
        installed: false,
        level: 'full',
        chars: 742,
      },
      externalPonytailDetected: false,
      hygiene: {
        variant: 'observed', // 'observed' | 'partial_local' | 'unobserved_remote'
        reusedDefs: 14,
        newDefs: 5,
        partialReused: 1,
        partialNew: 1,
        testState: 'pass', // 'pass' | 'fail' | 'stale'
        testsPassed: 18,
        openCallers: [
          { path: 'src/routing/classifier.ts:142', symbol: 'classifyTrack() 签名变更未同步' },
          { path: 'src/delivery.ts:88', symbol: 'buildWorkerSpec() 参数新增未更新' },
        ],
        debtTotal: 3,
        debtMissingTrigger: 1,
        partialDebtTotal: 2,
        partialDebtMissing: 1,
        lastScan: '刚刚 · 17:32',
        band: {
          detected: true,
          csvPath: '~/.config/ponytail/band/Orca-plugin.csv',
          boardPath: '~/.config/ponytail/band/board.html',
          cost: '$12.40',
          tokens: '1.8M tok',
          duration: '42m',
        },
      },
      confirmDraft: {
        ticketKey: '128',
        agent: 'claude',
        roleKey: 'builtin/implementer',
        isolation: 'new-child',
        surface: 'auto',
        leanLevelOverride: '',
      },
      tickets: [
        { key: '126', title: '裁决 L4 Band & Board 观测归属与诚实降级', track: 'deep', role: 'builtin/architect', agent: 'claude', wave: 1 },
        { key: '128', title: 'FlowDeck v1.1 精简编码窄侧栏原型与双色验收', track: 'balanced', role: 'builtin/implementer', agent: 'codex', wave: 1 },
        { key: '127', title: 'FlowDeck v1.1 最终实施 Spec 与 CI 门禁口径', track: 'balanced', role: 'builtin/reviewer', agent: 'antigravity', wave: 2 },
      ],
      workRouteTickets: [
        { key: '126', title: '裁决 L4 Band & Board 观测归属', state: 'working', agent: 'claude', branch: 'feat/adr-0013', updated: '2m 前' },
        { key: '128', title: 'v1.1 精简编码窄侧栏原型', state: 'working', agent: 'antigravity', branch: 'plugin-compatibility', updated: '刚刚' },
      ],
      runs: [
        { id: 'run-121', title: 'Map #121 · Ponytail L1–L4 升级', coordinator: 'claude (balanced)', wavesDone: '波次 2/3', activeWorkers: 2 },
      ],
      lastActionNote: '',
    };

    if (preset === 'lean_off') {
      base.config.modules.leanCoding = false;
      base.config.leanCoding.defaultLevel = 'full';
      base.config.leanCoding.bandBridge = false;
      base.activeTab = 'workroute';
      base.hygieneExpanded = false;
      base.externalPonytailDetected = false;
      base.agentsMdLeanBlock.installed = false;
    } else if (preset === 'lean_observed') {
      base.config.modules.leanCoding = true;
      base.config.leanCoding.defaultLevel = 'full';
      base.config.leanCoding.bandBridge = false;
      base.hygiene.variant = 'observed';
      base.agentsMdLeanBlock = { installed: true, level: 'full', chars: 742 };
      base.activeTab = 'workroute';
      base.hygieneExpanded = false;
    } else if (preset === 'lean_partial_drift') {
      base.config.modules.leanCoding = true;
      base.config.leanCoding.defaultLevel = 'full';
      base.workspacePreset.leanCodingLevel = 'ultra';
      base.config.leanCoding.bandBridge = false;
      base.hygiene.variant = 'partial_local';
      base.agentsMdLeanBlock = { installed: true, level: 'lite', chars: 580 };
      base.externalPonytailDetected = true;
      base.activeTab = 'workroute';
      base.hygieneExpanded = true;
    } else if (preset === 'lean_band_bridge') {
      base.config.modules.leanCoding = true;
      base.config.leanCoding.defaultLevel = 'full';
      base.config.leanCoding.bandBridge = true;
      base.hygiene.variant = 'observed';
      base.agentsMdLeanBlock = { installed: true, level: 'full', chars: 742 };
      base.activeTab = 'workroute';
      base.hygieneExpanded = true;
    }

    return base;
  }

  let state = createPresetState('lean_observed');
  let toastSeq = 0;

  function showToast(msg, tone = 'info') {
    const layer = document.getElementById('toast-layer');
    if (!layer) return;
    const id = ++toastSeq;
    const el = document.createElement('div');
    el.className = `fd-toast is-${tone}`;
    el.dataset.toastId = String(id);
    el.innerHTML = `<span>${escapeHtml(msg)}</span>`;
    layer.appendChild(el);
    setTimeout(() => {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, 2600);
  }

  // ── Part 3: Narrow-Pane UI Renderer & Right-Side Contract Inspector ────────
  function renderWorkbenchBar() {
    const presets = [
      { id: 'lean_off', label: '1. lean_off (纯净基线)' },
      { id: 'lean_observed', label: '2. lean_observed (full 实测)' },
      { id: 'lean_partial_drift', label: '3. lean_partial_drift (降级/漂移)' },
      { id: 'lean_band_bridge', label: '4. lean_band_bridge (Band 桥接)' },
    ];
    return `
      <header class="wb-bar">
        <div class="wb-brand">
          <span class="wb-tag">FlowDeck v1.1 · #128</span>
          <span class="wb-title">精简编码 L3 控件 + L4 卫生条 &amp; 只读 Band 桥接原型</span>
        </div>
        <div class="wb-controls">
          <div class="wb-group" role="group" aria-label="侧栏宽度">
            <span class="wb-group-label">宽度</span>
            ${[280, 320, 380].map((w) => `
              <button class="wb-btn ${state.width === w ? 'is-active' : ''}" data-testid="width-btn-${w}" data-action="set-width" data-width="${w}">${w}px</button>
            `).join('')}
          </div>
          <div class="wb-group" role="group" aria-label="宿主主题">
            <span class="wb-group-label">主题</span>
            <button class="wb-btn ${state.theme === 'dark' ? 'is-active' : ''}" data-testid="theme-btn-dark" data-action="set-theme" data-theme="dark">Dark</button>
            <button class="wb-btn ${state.theme === 'light' ? 'is-active' : ''}" data-testid="theme-btn-light" data-action="set-theme" data-theme="light">Light</button>
          </div>
          <div class="wb-group" role="group" aria-label="验收场景">
            <span class="wb-group-label">场景</span>
            ${presets.map((p) => `
              <button class="wb-btn ${state.preset === p.id ? 'is-active' : ''}" data-testid="preset-${p.id}" data-action="set-preset" data-preset="${p.id}">${p.label}</button>
            `).join('')}
          </div>
        </div>
      </header>
    `;
  }

  function renderTopBar() {
    const effectiveLean = LeanCodingLogic.getEffectiveLeanCoding(state);
    const { level } = LeanCodingLogic.getEffectiveLevel(state);
    const drift = LeanCodingLogic.getAgentsMdDrift(state);
    const gearDotTone = drift.drifted || (effectiveLean && state.externalPonytailDetected)
      ? 'is-warning'
      : (effectiveLean ? 'is-purple' : '');

    const presetLabel = state.width <= 295
      ? (effectiveLean ? `Auto·${level}` : 'Auto')
      : (effectiveLean ? `智能路由 · ${level}` : '智能路由');

    return `
      <div class="fd-topbar" data-testid="fd-topbar">
        <button class="fd-ws-btn ${state.workspace.pinned ? 'is-pinned' : ''} ${state.popover === 'workspace' ? 'is-open' : ''}"
                data-testid="workspace-switcher-btn" data-action="toggle-popover" data-popover="workspace"
                title="工作区切换 (${escapeHtml(state.workspace.path)})">
          <span class="fd-status-dot ${state.hygiene.variant === 'unobserved_remote' ? 'is-warning' : 'is-success'}"></span>
          <span class="fd-ws-name">${escapeHtml(state.workspace.name)}</span>
          ${ICONS.chevronDown}
        </button>

        <button class="fd-preset-btn has-border ${state.popover === 'preset' ? 'is-open' : ''}"
                data-testid="workspace-preset-trigger" data-action="toggle-popover" data-popover="preset"
                title="本仓派发预设">
          <span class="fd-status-dot ${effectiveLean ? 'is-purple' : 'is-info'}"></span>
          <span class="fd-preset-label">${escapeHtml(presetLabel)}</span>
        </button>

        <button class="fd-icon-btn ${state.popover === 'skills' ? 'is-active' : ''}"
                data-testid="quick-skill-trigger-btn" data-action="toggle-popover" data-popover="skills"
                title="快捷技能浮层">
          ${ICONS.sparkles}
        </button>

        <button class="fd-icon-btn ${state.subview && state.subview.kind === 'env-settings' ? 'is-active' : ''}"
                data-testid="env-settings-trigger-btn" data-action="toggle-env-settings"
                title="环境与设置">
          ${ICONS.settings}
          ${gearDotTone ? `<span class="fd-gear-dot fd-status-dot ${gearDotTone}" data-testid="gear-status-dot"></span>` : ''}
        </button>
      </div>
    `;
  }

  function renderPrimaryTabs() {
    const activeCount = state.workRouteTickets.length;
    return `
      <div class="fd-tabbar-wrap">
        <nav class="fd-tabbar" role="tablist" data-testid="fd-tabs">
          <button class="fd-tab ${state.activeTab === 'board' ? 'is-active' : ''}" role="tab" data-view="board" data-testid="tab-board" data-action="switch-tab" data-tab="board">
            看板
          </button>
          <button class="fd-tab ${state.activeTab === 'map-v2' ? 'is-active' : ''}" role="tab" data-view="map-v2" data-testid="tab-map-v2" data-action="switch-tab" data-tab="map-v2">
            地图
          </button>
          <button class="fd-tab ${state.activeTab === 'workroute' ? 'is-active' : ''}" role="tab" data-view="workroute" data-testid="tab-workroute" data-action="switch-tab" data-tab="workroute">
            运行态
            <span class="fd-tab-badge is-working"><span class="fd-status-dot is-info"></span>${activeCount}</span>
          </button>
        </nav>
      </div>
    `;
  }

  function renderPopover() {
    if (!state.popover) return '';

    if (state.popover === 'workspace') {
      const isRemote = state.hygiene.variant === 'unobserved_remote';
      return `
        <div class="fd-popover" role="dialog" data-testid="workspace-popover">
          <div class="fd-row-between">
            <span class="fd-card-title">工作区切换</span>
            <button class="fd-btn is-ghost is-sm" data-action="close-popover">${ICONS.x}</button>
          </div>
          <button class="fd-skill-row" data-action="toggle-ws-pin">
            ${state.workspace.pinned ? ICONS.lock : '<span class="fd-status-dot is-success"></span>'}
            <span class="fd-ellipsis">${state.workspace.pinned ? '恢复跟随 Orca 宿主' : '固定当前工作区 (Orca-plugin)'}</span>
          </button>
          <div class="fd-divider"></div>
          <div class="fd-card-sub">
            当前宿主：<span class="fd-code-chip">${isRemote ? escapeHtml(state.workspace.remoteHostId) : 'local (Git)'}</span>
          </div>
          <button class="fd-btn is-sm" data-action="toggle-remote-host">
            ${isRemote ? '切回本机 local Git 工作区' : '模拟切换至远端 relayed-wsl:Ubuntu'}
          </button>
        </div>
      `;
    }

    if (state.popover === 'preset') {
      const effectiveLean = LeanCodingLogic.getEffectiveLeanCoding(state);
      const wsLeanVal = typeof state.workspacePreset.leanCoding === 'boolean'
        ? String(state.workspacePreset.leanCoding)
        : 'inherit';
      const wsLevelVal = state.workspacePreset.leanCodingLevel || 'inherit';
      const globalLevel = state.config.leanCoding.defaultLevel || 'full';

      return `
        <div class="fd-popover" role="dialog" data-testid="preset-popover">
          <div class="fd-row-between">
            <span class="fd-card-title">本仓派发预设 · ${escapeHtml(state.workspace.name)}</span>
            <button class="fd-btn is-ghost is-sm" data-action="close-popover">${ICONS.x}</button>
          </div>

          <div class="fd-field">
            <label class="fd-label">默认 Agent（留空走智能路由）</label>
            <select class="fd-select" data-testid="ws-preset-agent-select" data-change="ws-agent">
              <option value="" ${!state.workspacePreset.agent ? 'selected' : ''}>跟随全局 (${escapeHtml(state.config.dispatch.agent)})</option>
              ${AGENTS.map((a) => `<option value="${a.id}" ${state.workspacePreset.agent === a.id ? 'selected' : ''}>${a.name}</option>`).join('')}
            </select>
          </div>

          ${(state.config.modules.leanCoding || typeof state.workspacePreset.leanCoding === 'boolean') ? `
            <div class="fd-divider"></div>
            <div class="fd-field">
              <label class="fd-label">精简编码模块 (本仓覆写)</label>
              <select class="fd-select" data-testid="ws-preset-lean-select" data-change="ws-lean-coding">
                <option value="inherit" ${wsLeanVal === 'inherit' ? 'selected' : ''}>跟随全局 (${state.config.modules.leanCoding ? '开启' : '关闭'})</option>
                <option value="true" ${wsLeanVal === 'true' ? 'selected' : ''}>开启</option>
                <option value="false" ${wsLeanVal === 'false' ? 'selected' : ''}>关闭</option>
              </select>
            </div>
          ` : ''}

          ${effectiveLean ? `
            <div class="fd-field" data-testid="ws-preset-lean-level-field">
              <label class="fd-label">精简编码档位 (leanCodingLevel)</label>
              <select class="fd-select" data-testid="ws-preset-lean-level-select" data-change="ws-lean-level">
                <option value="inherit" ${wsLevelVal === 'inherit' ? 'selected' : ''}>跟随全局 (${escapeHtml(globalLevel)})</option>
                ${LEAN_LEVELS.map((lv) => `<option value="${lv}" ${wsLevelVal === lv ? 'selected' : ''}>${lv}</option>`).join('')}
              </select>
            </div>
          ` : ''}

          <div class="fd-row-between">
            <span class="fd-muted">持久化至 ui-prefs.json</span>
            <button class="fd-btn is-ghost is-sm" data-action="open-env-section" data-section="settings">全局设置 →</button>
          </div>
        </div>
      `;
    }

    if (state.popover === 'skills') {
      const effectiveLean = LeanCodingLogic.getEffectiveLeanCoding(state);
      return `
        <div class="fd-popover" role="dialog" data-testid="quick-skill-float">
          <div class="fd-row-between">
            <span class="fd-card-title">${ICONS.sparkles} 快捷技能（底页不遮蔽）</span>
            <button class="fd-btn is-ghost is-sm" data-action="close-popover">${ICONS.x}</button>
          </div>
          <div class="fd-skill-group-label">
            <span>核心技能 (Core 27)</span>
            <span class="fd-mono">11 visible</span>
          </div>
          ${CORE_SKILLS.map((s) => `
            <button class="fd-skill-row" data-testid="quick-skill-${s.name}" data-action="run-quick-skill" data-skill="${s.name}">
              <span class="fd-status-dot is-${s.tone}"></span>
              <span class="fd-key">/${s.name}</span>
              <span class="fd-muted fd-ellipsis">${escapeHtml(s.desc)}</span>
            </button>
          `).join('')}

          ${effectiveLean ? `
            <div class="fd-divider"></div>
            <div class="fd-skill-group-label" data-testid="quick-skill-ponytail-section">
              <span>精简编码包 (ponytail)</span>
              <span class="fd-pill is-purple">user-only · +0 tok</span>
            </div>
            ${PONYTAIL_SKILLS.map((s) => `
              <button class="fd-skill-row" data-testid="quick-skill-${s.name}" data-ponytail-skill="true" data-action="run-quick-skill" data-skill="${s.name}">
                <span class="fd-status-dot is-${s.tone}"></span>
                <span class="fd-key">/${s.name}</span>
                <span class="fd-muted fd-ellipsis">${escapeHtml(s.desc)}</span>
              </button>
            `).join('')}
          ` : ''}

          <div class="fd-divider"></div>
          <div class="fd-row-between">
            <span class="fd-muted">.flowdeck-skills.json</span>
            <button class="fd-btn is-ghost is-sm" data-action="open-env-section" data-section="skills">技能包状态 →</button>
          </div>
        </div>
      `;
    }

    return '';
  }

  function renderCodeHygieneStrip() {
    // ADR-0011 Off-State Zero-DOM Invariant: emit ZERO Lean Coding DOM in WorkRoute when disabled
    if (!LeanCodingLogic.getEffectiveLeanCoding(state)) {
      return '';
    }

    const { level } = LeanCodingLogic.getEffectiveLevel(state);
    const obs = LeanCodingLogic.getObservationState(state);
    const bandEnabled = Boolean(state.config.leanCoding.bandBridge);
    const isUnobserved = obs.coverage === 'unobserved';
    const isPartial = obs.coverage === 'partial';

    const reuseTone = obs.reusePct === null ? 'is-muted' : (obs.reusePct >= 65 ? 'is-success' : 'is-warning');
    const callerChipText = isUnobserved ? '悬空 —' : (obs.callersList.length > 0 ? `⚠ 悬空 ${obs.callersList.length}` : '悬空 0');
    const callerTone = isUnobserved ? 'is-muted' : (obs.callersList.length > 0 ? 'is-warning' : 'is-success');
    const testChipText = isUnobserved ? '测试 —' : (isPartial ? '测试 —' : obs.testDisplay);
    const debtChipText = isUnobserved ? 'debt —' : `debt ${obs.debtDisplay}`;

    return `
      <section class="fd-hygiene-card ${isUnobserved ? 'is-unobserved' : ''}" data-testid="wr-code-hygiene-strip" data-lean-coding-dom="true">
        <div class="fd-hygiene-head">
          <div class="fd-hygiene-chips" data-testid="hygiene-collapsed-summary">
            <span class="fd-hchip is-level" data-testid="hygiene-chip-level">精简: ${escapeHtml(level)}</span>
            <span class="fd-hchip ${reuseTone}" data-testid="hygiene-chip-reuse">复用 ${escapeHtml(obs.reuseDisplay)}</span>
            <span class="fd-hchip is-${obs.testTone}" data-testid="hygiene-chip-tests">${escapeHtml(testChipText)}</span>
            <span class="fd-hchip ${callerTone}" data-testid="hygiene-chip-callers">${escapeHtml(callerChipText)}</span>
            <span class="fd-hchip is-muted" data-testid="hygiene-chip-debt">${escapeHtml(debtChipText)}</span>
          </div>
          <button class="fd-btn is-xs is-ghost" data-testid="toggle-hygiene-strip-btn" data-action="toggle-hygiene-strip" title="${state.hygieneExpanded ? '收起代码卫生' : '展开代码卫生'}">
            ${state.hygieneExpanded ? ICONS.chevronUp : ICONS.chevronDown}
          </button>
        </div>

        ${state.hygieneExpanded ? `
          <div class="fd-divider"></div>

          <div class="fd-row-between" style="align-items:flex-start;">
            <span class="fd-pill is-wrap is-${obs.tone}" data-testid="hygiene-coverage-badge" style="flex:1 1 auto;">
              Observation Coverage: ${escapeHtml(obs.badge)}
            </span>
            <button class="fd-btn is-xs" style="flex:0 0 auto;" data-testid="hygiene-refresh-btn" data-action="refresh-hygiene" title="手动刷新本机 Git 卫生扫描">
              ${ICONS.refresh} 刷新
            </button>
          </div>

          ${(state.preset === 'lean_partial_drift' || isPartial || isUnobserved) ? `
            <div class="fd-segbar" data-testid="hygiene-variant-switcher">
              <button class="fd-seg ${state.hygiene.variant === 'partial_local' ? 'is-active' : ''}" data-testid="variant-partial-btn" data-action="set-hygiene-variant" data-variant="partial_local">本地无 Hook (&lt;3定义)</button>
              <button class="fd-seg ${state.hygiene.variant === 'unobserved_remote' ? 'is-active' : ''}" data-testid="variant-remote-btn" data-action="set-hygiene-variant" data-variant="unobserved_remote">远端 relayed-wsl</button>
            </div>
          ` : ''}

          ${obs.remoteBanner ? `
            <div class="fd-callout is-warning" data-testid="hygiene-unobserved-banner">
              <div class="fd-row" style="gap:5px;">
                ${ICONS.alertTriangle}
                <strong>${escapeHtml(obs.remoteBanner)}</strong>
              </div>
              <div>为守住零 WSL 唤醒红线，全部本地 Git 数值指标诚实降级为 <span class="fd-code-chip">—</span>，不伪造 0% 或 ✓。</div>
            </div>
          ` : ''}

          <!-- 1. Reuse Percentage -->
          <div class="fd-hygiene-section" data-testid="hygiene-reuse-box">
            <div class="fd-row-between">
              <span class="fd-label">reuse_pct（代码复用率）</span>
              <strong class="fd-mono" data-testid="hygiene-reuse-value">${escapeHtml(obs.reuseDisplay)}</strong>
            </div>
            ${obs.reusePct !== null ? `
              <div class="fd-meter"><div class="fd-meter-fill is-success" style="width:${obs.reusePct}%"></div></div>
            ` : ''}
            <div class="fd-muted" data-testid="hygiene-reuse-note">${escapeHtml(obs.reuseNote)}</div>
          </div>

          <!-- 2. Tests State -->
          <div class="fd-hygiene-section" data-testid="hygiene-tests-box">
            <div class="fd-row-between">
              <span class="fd-label">tests（验证信号）</span>
              <span class="fd-pill is-${obs.testTone}" data-testid="hygiene-tests-value">${escapeHtml(testChipText)}</span>
            </div>
            <div class="fd-muted" data-testid="hygiene-tests-note">${escapeHtml(obs.testNote)}</div>
            ${obs.coverage === 'observed' ? `
              <div class="fd-segbar" data-testid="hygiene-test-state-demo">
                <button class="fd-seg ${state.hygiene.testState === 'pass' ? 'is-active' : ''}" data-testid="hygiene-test-pass" data-action="set-test-state" data-state="pass">pass</button>
                <button class="fd-seg ${state.hygiene.testState === 'fail' ? 'is-active' : ''}" data-testid="hygiene-test-fail" data-action="set-test-state" data-state="fail">fail</button>
                <button class="fd-seg ${state.hygiene.testState === 'stale' ? 'is-active' : ''}" data-testid="hygiene-test-stale" data-action="set-test-state" data-state="stale">stale</button>
              </div>
            ` : ''}
          </div>

          <!-- 3. Open Callers -->
          <div class="fd-hygiene-section" data-testid="hygiene-callers-box">
            <div class="fd-row-between">
              <span class="fd-label">callers_open（跨调用方悬空引用）</span>
              <strong class="fd-mono" data-testid="hygiene-callers-count">${escapeHtml(obs.callersDisplay)}</strong>
            </div>
            ${obs.callersList.length > 0 ? obs.callersList.map((c, idx) => `
              <button class="fd-caller-btn" data-testid="hygiene-caller-${idx}" data-action="copy-text" data-copy="${escapeHtml(c.path)}" title="点击复制 ${escapeHtml(c.path)}">
                <span style="min-width:0;display:flex;flex-direction:column;gap:1px;">
                  <span class="fd-caller-path">${escapeHtml(c.path)}</span>
                  <span class="fd-muted fd-ellipsis">${escapeHtml(c.symbol)}</span>
                </span>
                ${ICONS.copy}
              </button>
            `).join('') : `
              <div class="fd-muted">${isUnobserved ? '—（远端工作区跳过扫描）' : '当前无悬空调用方引用'}</div>
            `}
          </div>

          <!-- 4. shortcut: Debt Summary -->
          <div class="fd-hygiene-section" data-testid="hygiene-debt-box">
            <div class="fd-row-between">
              <span class="fd-label">shortcut: 技术债摘要</span>
              ${!isUnobserved ? `<button class="fd-btn is-xs" data-action="run-quick-skill" data-skill="ponytail-debt">/ponytail-debt</button>` : ''}
            </div>
            <div class="fd-mono" style="font-size:11px;font-weight:600;" data-testid="hygiene-debt-summary">${escapeHtml(obs.debtSummary)}</div>
          </div>

          <!-- 5. Optional Read-Only External Ponytail Band Bridge -->
          ${bandEnabled && state.hygiene.band.detected ? `
            <div class="fd-band-box" data-testid="band-bridge-summary">
              <div class="fd-wrap" style="justify-content:space-between;">
                <span class="fd-pill is-wrap is-info" data-testid="band-bridge-readonly-label">仅外部 Claude Code 账本 (只读)</span>
              </div>
              <div class="fd-wrap" style="justify-content:space-between;">
                <span class="fd-band-metrics" data-testid="band-bridge-metrics">${escapeHtml(state.hygiene.band.cost)} · ${escapeHtml(state.hygiene.band.tokens)} · ${escapeHtml(state.hygiene.band.duration)}</span>
                <button class="fd-btn is-xs" data-testid="copy-band-board-btn" data-action="copy-text" data-copy="${escapeHtml(state.hygiene.band.boardPath)}">
                  ${ICONS.copy} 复制 board.html 路径
                </button>
              </div>
              <div class="fd-muted" data-testid="band-bridge-caveat">
                来源 <span class="fd-code-chip">${escapeHtml(state.hygiene.band.csvPath)}</span> · 非 Claude 会话（Codex/Antigravity/Gemini/DSH）不计入，FlowDeck 绝不写入 CSV。
              </div>
            </div>
          ` : ''}
        ` : ''}
      </section>
    `;
  }

  function renderWorkRouteView() {
    return `
      <!-- Existing Smart Routing Status Strip (v1.0) -->
      <div class="fd-card" data-testid="wr-routing-health-strip">
        <div class="fd-row-between">
          <div class="fd-wrap">
            <span class="fd-pill is-success"><span class="fd-status-dot is-success"></span>智能路由健康</span>
            <span class="fd-pill is-info">并发 2/6</span>
          </div>
          <span class="fd-muted">0 冷却</span>
        </div>
      </div>

      <!-- New v1.1 Compact Collapsible L4 Code Hygiene Strip (ZERO DOM when lean_off) -->
      ${renderCodeHygieneStrip()}

      <!-- Existing Active Tickets & Orchestration Runs -->
      ${state.workRouteTickets.map((t) => `
        <article class="fd-card" data-testid="wr-ticket-${t.key}">
          <div class="fd-row-between">
            <div class="fd-row" style="min-width:0;flex:1;">
              <span class="fd-key">#${t.key}</span>
              <span class="fd-card-title">${escapeHtml(t.title)}</span>
            </div>
            <span class="fd-pill is-info"><span class="fd-status-dot is-info"></span>运行中</span>
          </div>
          <div class="fd-card-sub">${escapeHtml(t.agent)} · ${escapeHtml(t.branch)} · ${escapeHtml(t.updated)}</div>
        </article>
      `).join('')}

      ${state.runs.map((r) => `
        <article class="fd-card" data-testid="wr-run-${r.id}">
          <div class="fd-row-between">
            <span class="fd-card-title">${ICONS.layers} ${escapeHtml(r.title)}</span>
            <span class="fd-pill is-info">${escapeHtml(r.wavesDone)}</span>
          </div>
          <div class="fd-card-sub">领队：${escapeHtml(r.coordinator)} · 活跃 Worker ${r.activeWorkers}（Coordinator 0 B 精简注入）</div>
        </article>
      `).join('')}
    `;
  }

  function renderBoardView() {
    const effectiveLean = LeanCodingLogic.getEffectiveLeanCoding(state);
    const { level } = LeanCodingLogic.getEffectiveLevel(state);

    return `
      ${state.tickets.map((t) => {
        const role = ROLES.find((r) => r.key === t.role) || ROLES[0];
        return `
          <article class="fd-card" data-testid="ticket-card-${t.key}">
            <div class="fd-row-between">
              <div class="fd-row" style="min-width:0;flex:1;">
                <span class="fd-key">#${t.key}</span>
                <span class="fd-card-title">${escapeHtml(t.title)}</span>
              </div>
              <span class="fd-pill is-muted">W${t.wave}</span>
            </div>
            <div class="fd-wrap">
              <span class="fd-pill is-info">${escapeHtml(t.agent)}</span>
              <span class="fd-pill is-muted">${escapeHtml(role.name)}</span>
              ${effectiveLean ? `<span class="fd-pill is-purple" data-testid="board-lean-badge-${t.key}">精简:${escapeHtml(level)}</span>` : ''}
            </div>
            <div class="fd-row-between">
              <span class="fd-muted">Path B 单票直跑</span>
              <button class="fd-btn is-sm is-primary" data-testid="open-confirm-${t.key}" data-action="open-confirm" data-key="${t.key}">
                ${ICONS.play} 确认派发
              </button>
            </div>
          </article>
        `;
      }).join('')}
    `;
  }

  function renderMapView() {
    const effectiveLean = LeanCodingLogic.getEffectiveLeanCoding(state);
    const { level } = LeanCodingLogic.getEffectiveLevel(state);
    return `
      <section class="fd-card">
        <div class="fd-row-between">
          <span class="fd-key">Map #121</span>
          <span class="fd-pill is-info">3 张活跃子票</span>
        </div>
        <div class="fd-card-title" style="white-space:normal;">Orca FlowDeck v1.1：Ponytail (L1–L4) 集成规划地图</div>
        <div class="fd-card-sub">
          ${effectiveLean
            ? `已启用精简编码 (${escapeHtml(level)})：仅向 Worker 离线 --spec-file 按角色差异化注入，coordinator-pack.md 保持 0 B。`
            : '精简编码关闭（v1.0 纯净基线）：0 技能投射、0 规则注入、0 卫生探测。'}
        </div>
      </section>
      ${renderBoardView()}
    `;
  }

  function renderConfirmDispatchView() {
    const ticket = state.tickets.find((t) => t.key === state.confirmDraft.ticketKey) || state.tickets[1];
    const effectiveLean = LeanCodingLogic.getEffectiveLeanCoding(state);
    const wsLevel = LeanCodingLogic.getEffectiveLevel(state).level;
    const resolved = LeanCodingLogic.getEffectiveLevel(state, state.confirmDraft.leanLevelOverride);
    const budget = LeanCodingLogic.getDifferentialRoleBudget(state.confirmDraft.roleKey, resolved.level);

    return `
      <div class="fd-subview-header">
        <button class="fd-icon-btn" data-testid="subview-back-btn" data-action="close-subview">${ICONS.arrowLeft}</button>
        <span class="fd-subview-title">确认派发 · #${ticket.key}</span>
      </div>

      <div class="fd-main" data-testid="fd-main">
        <section class="fd-card">
          <div class="fd-card-title" style="white-space:normal;">#${ticket.key} ${escapeHtml(ticket.title)}</div>
          <div class="fd-grid-2">
            <div class="fd-field">
              <label class="fd-label">目标 Agent</label>
              <select class="fd-select" data-testid="confirm-agent-select" data-change="confirm-agent">
                ${AGENTS.map((a) => `<option value="${a.id}" ${state.confirmDraft.agent === a.id ? 'selected' : ''}>${a.name} (${a.model})</option>`).join('')}
              </select>
            </div>
            <div class="fd-field">
              <label class="fd-label">Role Persona</label>
              <select class="fd-select" data-testid="confirm-role-select" data-change="confirm-role">
                ${ROLES.map((r) => `<option value="${r.key}" ${state.confirmDraft.roleKey === r.key ? 'selected' : ''}>${escapeHtml(r.name)} (${r.key.replace('builtin/', '')})</option>`).join('')}
              </select>
            </div>
          </div>

          <div class="fd-grid-2">
            <div class="fd-field">
              <label class="fd-label">工作区隔离</label>
              <select class="fd-select" data-change="confirm-isolation">
                <option value="current" ${state.confirmDraft.isolation === 'current' ? 'selected' : ''}>当前工作区</option>
                <option value="new-child" ${state.confirmDraft.isolation === 'new-child' ? 'selected' : ''}>独立 Ticket Worktree</option>
              </select>
            </div>
            <div class="fd-field">
              <label class="fd-label">会话形态</label>
              <select class="fd-select" data-change="confirm-surface">
                <option value="auto" ${state.confirmDraft.surface === 'auto' ? 'selected' : ''}>跟随宿主 (自动)</option>
                <option value="chat" ${state.confirmDraft.surface === 'chat' ? 'selected' : ''}>Chat 会话</option>
                <option value="terminal" ${state.confirmDraft.surface === 'terminal' ? 'selected' : ''}>终端会话</option>
              </select>
            </div>
          </div>
        </section>

        ${effectiveLean ? `
          <section class="fd-card" data-testid="confirm-lean-coding-card">
            <div class="fd-row-between">
              <span class="fd-card-title">${ICONS.shield} 精简编码单次覆盖 (ADR-0012)</span>
              <span class="fd-pill is-${LEVEL_META[resolved.level].tone}">${escapeHtml(resolved.level)}</span>
            </div>

            <div class="fd-field">
              <label class="fd-label">本次派发档位（不改写全局/工作区预设）</label>
              <select class="fd-select" data-testid="confirm-lean-level-select" data-change="confirm-lean-level">
                <option value="" ${!state.confirmDraft.leanLevelOverride ? 'selected' : ''}>跟随工作区 (${escapeHtml(wsLevel)})</option>
                ${LEAN_LEVELS.map((lv) => `<option value="${lv}" ${state.confirmDraft.leanLevelOverride === lv ? 'selected' : ''}>${lv} — ${escapeHtml(LEVEL_META[lv].summary)}</option>`).join('')}
              </select>
            </div>

            <div class="fd-callout is-${budget.tone}" data-testid="confirm-lean-budget-indicator">
              <div class="fd-row-between">
                <strong>差异化角色预算</strong>
                <span class="fd-code-chip" data-testid="confirm-lean-budget-label">${escapeHtml(budget.label)}</span>
              </div>
              <div>${escapeHtml(budget.note)}</div>
              <div class="fd-muted">
                FLOWDECK-META v3: <span class="fd-code-chip">${resolved.level === 'off' ? '省略 leanLevel' : `leanLevel="${resolved.level}"`}</span> · Coordinator 0 B · 总规格 &lt;= 12 KiB
              </div>
            </div>
          </section>
        ` : ''}
      </div>

      <div class="fd-sticky-actions">
        <button class="fd-btn is-lg" data-action="close-subview">取消</button>
        <button class="fd-btn is-primary is-lg is-flex" data-testid="confirm-dispatch-submit-btn" data-action="submit-confirm-dispatch">
          ${ICONS.play} 确认派发 (${escapeHtml(state.confirmDraft.agent)})
        </button>
      </div>
    `;
  }

  function renderEnvSettingsView() {
    const section = state.subview.section || 'settings';
    const effectiveLean = LeanCodingLogic.getEffectiveLeanCoding(state);
    const { level } = LeanCodingLogic.getEffectiveLevel(state);
    const drift = LeanCodingLogic.getAgentsMdDrift(state);

    let bodyHtml = '';

    if (section === 'settings') {
      bodyHtml = `
        <section class="fd-card" data-testid="settings-lean-coding-card">
          <div class="fd-row-between">
            <div style="min-width:0;">
              <div class="fd-card-title">Lean Coding Module（精简编码模块）</div>
              <div class="fd-card-sub">config.json <span class="fd-code-chip">modules.leanCoding</span> · 默认关闭（显式启用）</div>
            </div>
            <button class="fd-switch" role="switch" aria-checked="${state.config.modules.leanCoding}"
                    data-testid="settings-lean-coding-switch" data-action="toggle-lean-coding"></button>
          </div>

          ${!effectiveLean ? `
            <div class="fd-card-sub" data-testid="settings-lean-off-note">
              已关闭（v1.0 纯净基线）：0 /ponytail* 投射、0 规则注入、0 WorkRoute 卫生探测。保留已保存档位，再次开启无损恢复。
            </div>
          ` : `
            <div class="fd-divider"></div>
            <div class="fd-field">
              <label class="fd-label">全局默认档位 (leanCoding.defaultLevel)</label>
              <select class="fd-select" data-testid="settings-lean-level-select" data-change="global-lean-level">
                ${LEAN_LEVELS.map((lv) => `<option value="${lv}" ${state.config.leanCoding.defaultLevel === lv ? 'selected' : ''}>${lv} — ${escapeHtml(LEVEL_META[lv].summary)}</option>`).join('')}
              </select>
            </div>

            <div class="fd-row-between" style="padding-top:2px;">
              <div style="min-width:0;">
                <div class="fd-label" style="color:var(--fd-fg);font-weight:600;">外部 Band 只读桥接 (leanCoding.bandBridge)</div>
                <div class="fd-muted">只读 ~/.config/ponytail/band/*.csv · 绝不写入</div>
              </div>
              <button class="fd-switch" role="switch" aria-checked="${state.config.leanCoding.bandBridge}"
                      data-testid="settings-band-bridge-switch" data-action="toggle-band-bridge"></button>
            </div>
          `}
        </section>

        ${effectiveLean ? `
          <!-- Non-silent AGENTS.md independent rule block & drift sync (ADR-0012 Q3/Q6) -->
          <section class="fd-card" data-testid="agents-md-lean-card">
            <div class="fd-row-between">
              <span class="fd-card-title">${ICONS.bookOpen} AGENTS.md 独立精简编码规则块</span>
              <span class="fd-pill is-${drift.tone}" data-testid="agents-md-status-pill">${drift.drifted ? '存在漂移' : (state.agentsMdLeanBlock.installed ? '已同步' : '未启用')}</span>
            </div>
            <div class="fd-card-sub">
              标记：<span class="fd-code-chip">flowdeck:lean-coding</span>（上限 900c，与 <span class="fd-code-chip">flowdeck:rules</span> 600c 物理隔离）
            </div>

            ${drift.drifted ? `
              <div class="fd-callout is-warning" data-testid="agents-md-drift-callout">
                <div class="fd-callout-head">
                  <span>非静默漂移提醒 (Explicit Rule Opt-in)</span>
                </div>
                <div>${escapeHtml(drift.label)}</div>
                <div class="fd-wrap">
                  <button class="fd-btn is-sm is-primary" data-testid="sync-agents-lean-btn" data-action="sync-agents-lean">同步精简编码规则块</button>
                  <button class="fd-btn is-sm is-danger-outline" data-testid="remove-agents-lean-btn" data-action="remove-agents-lean">清理规则块</button>
                </div>
              </div>
            ` : state.agentsMdLeanBlock.installed ? `
              <div class="fd-callout is-success" data-testid="agents-md-synced-callout">
                <div>${escapeHtml(drift.label)}</div>
                <div class="fd-wrap">
                  <button class="fd-btn is-sm is-danger-outline" data-testid="remove-agents-lean-btn" data-action="remove-agents-lean">清理规则块</button>
                </div>
              </div>
            ` : `
              <div class="fd-row">
                <button class="fd-btn is-sm is-primary" data-testid="sync-agents-lean-btn" data-action="sync-agents-lean">写入精简编码规则块 (${escapeHtml(level)})</button>
              </div>
            `}
          </section>

          <!-- External Standalone Ponytail Coexistence Warning (Read-Only) -->
          ${state.externalPonytailDetected ? `
            <div class="fd-callout is-warning" data-testid="external-ponytail-callout">
              <div class="fd-callout-head">
                <span>${ICONS.alertTriangle} 外部 Ponytail 共存提醒 (只读探测)</span>
              </div>
              <div>检测到本机外部 Ponytail Hook / 技能，建议避免双重注入（FlowDeck 绝不修改 <span class="fd-code-chip">~/.claude/settings.json</span>）。</div>
            </div>
          ` : ''}

          <!-- Dual-Channel Delivery Coverage Breakdown (ADR-0012 Q6) -->
          <section class="fd-card" data-testid="dual-channel-coverage-card">
            <div class="fd-card-title">${ICONS.activity} 双通道生效覆盖说明</div>
            <div class="fd-hop-row">
              <div class="fd-row-between">
                <strong style="font-size:11.5px;">派发链: 全 Agent 100%</strong>
                <span class="fd-pill is-success">确定性注入</span>
              </div>
              <div class="fd-muted">覆盖 Claude / Codex / Antigravity / Gemini / DSH / OpenCode / Hermes；Path A 写离线 --spec-file，Coordinator 0 B。</div>
            </div>
            <div class="fd-hop-row">
              <div class="fd-row-between">
                <strong style="font-size:11.5px;">自由对话: AGENTS.md 独立块</strong>
                <span class="fd-pill is-${drift.tone}">${state.agentsMdLeanBlock.installed ? (drift.drifted ? '待同步' : '已生效') : '需按需启用'}</span>
              </div>
              <div class="fd-muted">无外部 Hook 依赖；也可随时在对话内用 <span class="fd-code-chip">/ponytail</span> 临时切换（零落盘）。</div>
            </div>
          </section>
        ` : ''}

        <!-- Existing v1.0 Smart Routing Module card -->
        <section class="fd-card">
          <div class="fd-row-between">
            <div style="min-width:0;">
              <div class="fd-card-title">Smart Routing Module（智能路由）</div>
              <div class="fd-card-sub">config.json <span class="fd-code-chip">modules.smartRouting</span> · 三轨与 4 跳容灾</div>
            </div>
            <span class="fd-pill is-success">已开启</span>
          </div>
        </section>
      `;
    } else if (section === 'skills') {
      bodyHtml = `
        <section class="fd-card">
          <div class="fd-row-between">
            <span class="fd-card-title">核心技能包 (mattpocock/skills)</span>
            <span class="fd-pill is-success">27 / 27 就绪</span>
          </div>
          <div class="fd-card-sub">11 项模型可见 (~519 tok ZH) · 16 项用户显式触发。Onboarding 与 Deck Checks 严格仅绑定核心 27 项。</div>
        </section>

        <section class="fd-card" data-testid="skills-optional-pack-card">
          <div class="fd-row-between">
            <span class="fd-card-title">可选技能包 · ponytail</span>
            <span class="fd-pill is-${effectiveLean ? 'purple' : 'muted'}">${effectiveLean ? '已投射 · +0 tok' : '未投射 (0 残留)'}</span>
          </div>
          <div class="fd-card-sub">
            物理隔离目录 <span class="fd-code-chip">skills-packs/ponytail/{en,zh}</span> · 全部 4 项强制 <span class="fd-code-chip">disable-model-invocation: true</span>。关闭时走 SHA-256 哈希安全清理。
          </div>
          ${effectiveLean ? `
            <div class="fd-wrap">
              ${PONYTAIL_SKILLS.map((s) => `<span class="fd-pill is-purple">/${s.name}</span>`).join('')}
            </div>
          ` : ''}
        </section>
      `;
    } else if (section === 'env') {
      bodyHtml = `
        <section class="fd-card">
          <div class="fd-row-between">
            <span class="fd-card-title">Orca 宿主契约检查 (ADR-0008 / 0010)</span>
            <span class="fd-pill is-success">8 权限 · 1 Hook</span>
          </div>
          <div class="fd-card-sub">零新增权限、零 <span class="fd-code-chip">agent.prompt.before</span>、零外部配置静默改写、11/10 MCP 工具恒定。</div>
        </section>
        ${effectiveLean && state.externalPonytailDetected ? `
          <div class="fd-callout is-warning">
            <div><strong>外部 Ponytail 共存</strong>：检测到本机外部 Ponytail Hook / 技能，建议在「设置」确认避免双重注入。</div>
          </div>
        ` : ''}
        <section class="fd-card">
          <div class="fd-row-between">
            <span class="fd-card-title">AGENTS.md 双块状态</span>
            <button class="fd-btn is-xs" data-action="open-env-section" data-section="settings">前往管理</button>
          </div>
          <div class="fd-card-sub">核心块 <span class="fd-code-chip">flowdeck:rules</span>: 546 / 600c · 精简块 <span class="fd-code-chip">flowdeck:lean-coding</span>: ${escapeHtml(drift.label)}</div>
        </section>
      `;
    } else {
      bodyHtml = `
        <section class="fd-card">
          <div class="fd-row-between">
            <span class="fd-card-title">三轨自动路由 (Deep / Balanced / Exec)</span>
            <span class="fd-pill is-info">健康</span>
          </div>
          <div class="fd-card-sub">v1.0 三轨与 4 跳备用链完整保留；精简编码档位通过离线 Worker 规格与三轨正交组合。</div>
        </section>
      `;
    }

    return `
      <div class="fd-subview-header">
        <button class="fd-icon-btn" data-testid="subview-back-btn" data-action="close-subview">${ICONS.arrowLeft}</button>
        <span class="fd-subview-title">环境与设置</span>
      </div>

      <div style="padding:6px 8px 0;background:var(--fd-bg);flex:0 0 auto;">
        <div class="fd-segbar" data-testid="env-settings-segbar">
          <button class="fd-seg ${section === 'env' ? 'is-active' : ''}" data-section="env" data-testid="env-seg-env" data-action="set-env-section">环境</button>
          <button class="fd-seg ${section === 'routing' ? 'is-active' : ''}" data-section="routing" data-testid="env-seg-routing" data-action="set-env-section">路由</button>
          <button class="fd-seg ${section === 'skills' ? 'is-active' : ''}" data-section="skills" data-testid="env-seg-skills" data-action="set-env-section">技能</button>
          <button class="fd-seg ${section === 'settings' ? 'is-active' : ''}" data-section="settings" data-testid="env-seg-settings" data-action="set-env-section">设置</button>
        </div>
      </div>

      <div class="fd-main" data-testid="fd-main">
        ${bodyHtml}
      </div>
    `;
  }

  function renderStatusBar() {
    const sb = LeanCodingLogic.computeStatusBar(state);
    return `
      <footer class="orca-statusbar" data-testid="orca-statusbar">
        <button class="orca-sb-item ${sb.work.tone}" data-testid="sb-flowdeck-work" data-action="sb-work" title="${escapeHtml(sb.work.tooltip)}">
          ${escapeHtml(sb.work.label)}
        </button>
        <button class="orca-sb-item ${sb.env.tone}" data-testid="sb-flowdeck-env" data-action="sb-env" title="${escapeHtml(sb.env.tooltip)}">
          ${escapeHtml(sb.env.label)}
        </button>
      </footer>
    `;
  }

  function renderOrcaPane() {
    const subKind = state.subview ? state.subview.kind : 'none';
    let body = '';
    if (state.subview && state.subview.kind === 'confirm-dispatch') {
      body = renderConfirmDispatchView();
    } else if (state.subview && state.subview.kind === 'env-settings') {
      body = renderEnvSettingsView();
    } else {
      const mainBody = state.activeTab === 'board'
        ? renderBoardView()
        : (state.activeTab === 'map-v2' ? renderMapView() : renderWorkRouteView());
      body = `
        ${renderTopBar()}
        ${renderPrimaryTabs()}
        <main class="fd-main" data-testid="fd-main">
          ${mainBody}
        </main>
        ${renderPopover()}
      `;
    }

    return `
      <aside class="orca-frame" style="--pane-width:${state.width}px;" data-testid="orca-pane">
        <div class="orca-pane-chrome">
          <span class="orca-pane-title">
            <span class="orca-pane-title-dot"></span>
            FlowDeck
          </span>
          <span class="orca-pane-meta">${state.width}px · ${state.theme}</span>
        </div>

        <div class="fd-shell" data-testid="fd-panel-shell" data-active-tab="${state.activeTab}" data-subview="${subKind}">
          ${body}
        </div>

        ${renderStatusBar()}
      </aside>
    `;
  }

  function renderInspector() {
    const effectiveLean = LeanCodingLogic.getEffectiveLeanCoding(state);
    const levelInfo = LeanCodingLogic.getEffectiveLevel(state, state.subview?.kind === 'confirm-dispatch' ? state.confirmDraft.leanLevelOverride : '');
    const obs = LeanCodingLogic.getObservationState(state);
    const drift = LeanCodingLogic.getAgentsMdDrift(state);
    const offDomCount = effectiveLean ? 1 : 0;
    const ponytailSkillCount = effectiveLean ? 4 : 0;

    const invariants = [
      { adr: 'ADR-0008', desc: '恒定 3 Tab / 4 顶栏 / 2 状态栏 · 8 权限 · 1 只读 Hook', ok: true },
      { adr: 'ADR-0010', desc: '模型可见核心技能锁定 11 项 (+0 tok 增量) · Coordinator 0 B', ok: true },
      { adr: 'ADR-0011', desc: `modules.leanCoding 关闭态 0 卫生 DOM (当前: ${offDomCount}) · 4 项 /ponytail* 仅用户触发`, ok: true },
      { adr: 'ADR-0012', desc: 'off|lite|full|ultra · 角色差额 600B/250B/0B · AGENTS.md 独立块 <=900c 非静默同步', ok: true },
      { adr: 'ADR-0013', desc: 'L4 本机 Git 卫生条 (>=3 定义阈值 · 远端零 WSL 唤醒降级 — · 可选只读 Band CSV)', ok: true },
    ];

    return `
      <section class="inspector" data-testid="contract-inspector">
        <div class="insp-head">
          <span class="insp-title">FlowDeck v1.1 实时契约透视台</span>
          <span class="fd-pill is-${effectiveLean ? 'purple' : 'muted'}">${effectiveLean ? `Lean ON · ${levelInfo.level}` : 'Lean OFF · v1.0 纯净基线'}</span>
        </div>

        <div class="insp-section">
          <div class="insp-section-title"><span>Live Resolved State</span><span class="fd-mono">${escapeHtml(state.preset)}</span></div>
          <div class="insp-kv">
            <span class="insp-k">effectiveLeanCoding</span>
            <span class="insp-v fd-mono" data-testid="insp-effective-lean">${String(effectiveLean)}</span>
            <span class="insp-k">effectiveLevel</span>
            <span class="insp-v fd-mono" data-testid="insp-effective-level">${escapeHtml(levelInfo.level)} (${escapeHtml(levelInfo.source)})</span>
            <span class="insp-k">coverageState</span>
            <span class="insp-v fd-mono" data-testid="insp-coverage-state">${escapeHtml(obs.coverage)}</span>
            <span class="insp-k">WorkRoute 卫生 DOM</span>
            <span class="insp-v fd-mono" data-testid="insp-off-dom-count">${offDomCount} ${effectiveLean ? '(active)' : '(0 when lean_off)'}</span>
            <span class="insp-k">Quick Skill /ponytail*</span>
            <span class="insp-v fd-mono" data-testid="insp-ponytail-count">${ponytailSkillCount} / 4 (user-only +0 tok)</span>
            <span class="insp-k">AGENTS.md 独立块</span>
            <span class="insp-v" data-testid="insp-agents-status">${escapeHtml(drift.label)}</span>
            <span class="insp-k">External Band Bridge</span>
            <span class="insp-v fd-mono" data-testid="insp-band-status">${state.config.leanCoding.bandBridge && effectiveLean ? 'read-only active (Claude CSV)' : 'off'}</span>
          </div>
        </div>

        <div class="insp-section">
          <div class="insp-section-title"><span>快捷交互视图直达</span></div>
          <div class="fd-wrap">
            <button class="fd-btn is-sm" data-testid="insp-open-wr-collapsed" data-action="insp-wr" data-expanded="false">WorkRoute 折叠</button>
            <button class="fd-btn is-sm" data-testid="insp-open-wr-expanded" data-action="insp-wr" data-expanded="true">WorkRoute 展开</button>
            <button class="fd-btn is-sm" data-testid="insp-open-skills" data-action="insp-popover" data-popover="skills">Quick Skill Float</button>
            <button class="fd-btn is-sm" data-testid="insp-open-preset" data-action="insp-popover" data-popover="preset">Preset Popover</button>
            <button class="fd-btn is-sm" data-testid="insp-open-confirm" data-action="open-confirm" data-key="128">Confirm Dispatch</button>
            <button class="fd-btn is-sm" data-testid="insp-open-settings" data-action="open-env-section" data-section="settings">Env &amp; Settings</button>
          </div>
        </div>

        <div class="insp-section">
          <div class="insp-section-title"><span>ADR-0008 / 0010 / 0011 / 0012 / 0013 不变量</span></div>
          ${invariants.map((inv) => `
            <div class="insp-inv-row">
              <span class="fd-code-chip">${inv.adr}</span>
              <span style="flex:1;">${escapeHtml(inv.desc)}</span>
              <span class="fd-pill is-success">PASS</span>
            </div>
          `).join('')}
        </div>
      </section>
    `;
  }

  function render() {
    document.documentElement.setAttribute('data-theme', state.theme);
    const root = document.getElementById('workbench');
    if (!root) return;
    root.innerHTML = `
      ${renderWorkbenchBar()}
      <div class="wb-stage">
        ${renderOrcaPane()}
        ${renderInspector()}
      </div>
    `;
  }

  // ── Event Delegation ───────────────────────────────────────────────────────
  document.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;

    if (action === 'set-width') {
      state.width = Number(btn.dataset.width) || 320;
      render();
      return;
    }
    if (action === 'set-theme') {
      state.theme = btn.dataset.theme === 'light' ? 'light' : 'dark';
      render();
      return;
    }
    if (action === 'set-preset') {
      state = createPresetState(btn.dataset.preset, { width: state.width, theme: state.theme });
      render();
      return;
    }
    if (action === 'switch-tab') {
      state.activeTab = btn.dataset.tab;
      state.subview = null;
      state.popover = null;
      render();
      return;
    }
    if (action === 'toggle-popover') {
      const pop = btn.dataset.popover;
      state.popover = state.popover === pop ? null : pop;
      render();
      return;
    }
    if (action === 'close-popover') {
      state.popover = null;
      render();
      return;
    }
    if (action === 'toggle-ws-pin') {
      state.workspace.pinned = !state.workspace.pinned;
      state.popover = null;
      showToast(state.workspace.pinned ? '已固定当前工作区' : '已恢复跟随宿主工作区');
      render();
      return;
    }
    if (action === 'toggle-remote-host') {
      state.hygiene.variant = state.hygiene.variant === 'unobserved_remote' ? 'observed' : 'unobserved_remote';
      state.popover = null;
      showToast(state.hygiene.variant === 'unobserved_remote' ? '已切换远端 relayed-wsl:Ubuntu（零 WSL 唤醒）' : '已切回本机 local Git');
      render();
      return;
    }
    if (action === 'toggle-env-settings') {
      if (state.subview && state.subview.kind === 'env-settings') {
        state.subview = null;
      } else {
        state.subview = { kind: 'env-settings', section: 'settings' };
        state.popover = null;
      }
      render();
      return;
    }
    if (action === 'open-env-section') {
      state.subview = { kind: 'env-settings', section: btn.dataset.section || 'settings' };
      state.popover = null;
      render();
      return;
    }
    if (action === 'set-env-section') {
      state.subview = { kind: 'env-settings', section: btn.dataset.section || 'settings' };
      render();
      return;
    }
    if (action === 'close-subview') {
      state.subview = null;
      render();
      return;
    }
    if (action === 'toggle-hygiene-strip') {
      state.hygieneExpanded = !state.hygieneExpanded;
      render();
      return;
    }
    if (action === 'refresh-hygiene') {
      const nowStr = new Date().toTimeString().slice(0, 5);
      state.hygiene.lastScan = `已刷新 · ${nowStr}`;
      showToast('已完成本机 Git 卫生手动刷新（零后台轮询）', 'success');
      render();
      return;
    }
    if (action === 'set-test-state') {
      state.hygiene.testState = btn.dataset.state;
      render();
      return;
    }
    if (action === 'set-hygiene-variant') {
      state.hygiene.variant = btn.dataset.variant;
      render();
      return;
    }
    if (action === 'copy-text') {
      const txt = btn.dataset.copy || '';
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt).catch(() => {});
      }
      showToast(`已复制 ${txt}`, 'success');
      return;
    }
    if (action === 'run-quick-skill') {
      const sk = btn.dataset.skill;
      state.popover = null;
      showToast(`已显式触发 /${sk}（不改写持久配置）`, 'info');
      render();
      return;
    }
    if (action === 'open-confirm') {
      const key = btn.dataset.key || '128';
      const t = state.tickets.find((x) => x.key === key) || state.tickets[1];
      state.confirmDraft = {
        ...state.confirmDraft,
        ticketKey: t.key,
        agent: t.agent,
        roleKey: t.role,
        leanLevelOverride: '',
      };
      state.subview = { kind: 'confirm-dispatch', ticketKey: t.key };
      state.popover = null;
      render();
      return;
    }
    if (action === 'submit-confirm-dispatch') {
      const resolved = LeanCodingLogic.getEffectiveLevel(state, state.confirmDraft.leanLevelOverride);
      state.subview = null;
      state.activeTab = 'workroute';
      showToast(`已派发 #${state.confirmDraft.ticketKey} → ${state.confirmDraft.agent} (leanLevel=${resolved.level})`, 'success');
      render();
      return;
    }
    if (action === 'toggle-lean-coding') {
      state.config.modules.leanCoding = !state.config.modules.leanCoding;
      // Clear conflicting workspace force-off only if user explicitly toggles global ON while workspace wasn't set
      showToast(state.config.modules.leanCoding
        ? `已开启精简编码模块（无损恢复档位 ${state.config.leanCoding.defaultLevel}）`
        : '已关闭精简编码模块（保留已配置档位，零 DOM / 零投射）');
      render();
      return;
    }
    if (action === 'toggle-band-bridge') {
      state.config.leanCoding.bandBridge = !state.config.leanCoding.bandBridge;
      showToast(state.config.leanCoding.bandBridge
        ? '已开启外部 Claude Code Band 只读桥接'
        : '已关闭外部 Band 桥接');
      render();
      return;
    }
    if (action === 'sync-agents-lean') {
      const { level } = LeanCodingLogic.getEffectiveLevel(state);
      const targetLevel = level === 'off' ? 'full' : level;
      state.agentsMdLeanBlock = {
        installed: true,
        level: targetLevel,
        chars: LEVEL_META[targetLevel].chars,
      };
      showToast(`已显式同步 AGENTS.md flowdeck:lean-coding 块至 ${targetLevel} (${LEVEL_META[targetLevel].chars} chars)`, 'success');
      render();
      return;
    }
    if (action === 'remove-agents-lean') {
      state.agentsMdLeanBlock.installed = false;
      showToast('已清理 AGENTS.md flowdeck:lean-coding 独立块（flowdeck:rules 保持不变）', 'info');
      render();
      return;
    }
    if (action === 'sb-work') {
      state.subview = null;
      state.popover = null;
      state.activeTab = 'workroute';
      render();
      return;
    }
    if (action === 'sb-env') {
      state.popover = null;
      state.subview = { kind: 'env-settings', section: 'settings' };
      render();
      return;
    }
    if (action === 'insp-wr') {
      state.subview = null;
      state.popover = null;
      state.activeTab = 'workroute';
      state.hygieneExpanded = btn.dataset.expanded === 'true';
      render();
      return;
    }
    if (action === 'insp-popover') {
      state.subview = null;
      state.popover = btn.dataset.popover;
      render();
      return;
    }
  });

  document.addEventListener('change', (ev) => {
    const el = ev.target.closest('[data-change]');
    if (!el) return;
    const ch = el.dataset.change;

    if (ch === 'ws-agent') {
      state.workspacePreset.agent = el.value;
      render();
      return;
    }
    if (ch === 'ws-lean-coding') {
      state.workspacePreset.leanCoding = el.value === 'inherit' ? undefined : el.value === 'true';
      render();
      return;
    }
    if (ch === 'ws-lean-level') {
      state.workspacePreset.leanCodingLevel = el.value === 'inherit' ? '' : el.value;
      render();
      return;
    }
    if (ch === 'global-lean-level') {
      state.config.leanCoding.defaultLevel = el.value;
      render();
      return;
    }
    if (ch === 'confirm-agent') {
      state.confirmDraft.agent = el.value;
      render();
      return;
    }
    if (ch === 'confirm-role') {
      state.confirmDraft.roleKey = el.value;
      render();
      return;
    }
    if (ch === 'confirm-isolation') {
      state.confirmDraft.isolation = el.value;
      render();
      return;
    }
    if (ch === 'confirm-surface') {
      state.confirmDraft.surface = el.value;
      render();
      return;
    }
    if (ch === 'confirm-lean-level') {
      state.confirmDraft.leanLevelOverride = el.value;
      render();
      return;
    }
  });

  window.__FLOWDECK_V11__ = {
    getState: () => state,
    logic: LeanCodingLogic,
  };

  render();
})();
