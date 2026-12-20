// Team Agent Router v0.5 — Narrow Sidebar Failover, Concurrency & Cooldown Prototype (#96)
// Standalone offline JS (no bundler, no external dependencies).
// Implements ADR-0006 (v5 3-layer fallback chain, Q3=B surface fidelity, concurrency cap & spillover,
// dual-granularity cooldown) and #93 (4-tab slimmed shell + 4-level status bar priority).

(function () {
  'use strict';

  // ── 1. Static Agent Catalog (aligned with #94 Orca 1.4.314 probe) ────────────
  const AGENT_CATALOG = [
    {
      id: 'claude',
      name: 'Claude Code',
      available: true,
      supportsModel: true,
      models: [
        {
          id: 'claude-opus-4-6',
          label: 'Claude Opus 4.6',
          isDefault: false,
          isHeavy: true,
          isFast: false,
          effortsKnown: true,
          defaultEffort: 'high',
          efforts: [
            { value: 'low', label: 'Low' },
            { value: 'medium', label: 'Medium' },
            { value: 'high', label: 'High' },
            { value: 'max', label: 'Max' },
          ],
          chatEfforts: [{ value: 'ultracode', label: 'UltraCode' }],
        },
        {
          id: 'claude-sonnet-4-6',
          label: 'Claude Sonnet 4.6',
          isDefault: true,
          isHeavy: false,
          isFast: false,
          effortsKnown: true,
          defaultEffort: 'medium',
          efforts: [
            { value: 'low', label: 'Low' },
            { value: 'medium', label: 'Medium' },
            { value: 'high', label: 'High' },
          ],
          chatEfforts: [{ value: 'ultracode', label: 'UltraCode' }],
        },
        {
          id: 'claude-haiku-4-5',
          label: 'Claude Haiku 4.5',
          isDefault: false,
          isHeavy: false,
          isFast: true,
          effortsKnown: true,
          defaultEffort: 'low',
          efforts: [
            { value: 'low', label: 'Low' },
            { value: 'medium', label: 'Medium' },
          ],
          chatEfforts: [],
        },
      ],
    },
    {
      id: 'codex',
      name: 'Codex',
      available: true,
      supportsModel: true,
      models: [
        {
          id: 'gpt-5.4',
          label: 'GPT-5.4',
          isDefault: true,
          isHeavy: true,
          isFast: false,
          effortsKnown: true,
          defaultEffort: 'high',
          efforts: [
            { value: 'low', label: 'Low' },
            { value: 'medium', label: 'Medium' },
            { value: 'high', label: 'High' },
            { value: 'xhigh', label: 'XHigh' },
          ],
          chatEfforts: [],
        },
        {
          id: 'gpt-5.4-mini',
          label: 'GPT-5.4 Mini',
          isDefault: false,
          isHeavy: false,
          isFast: true,
          effortsKnown: true,
          defaultEffort: 'low',
          efforts: [
            { value: 'low', label: 'Low' },
            { value: 'medium', label: 'Medium' },
          ],
          chatEfforts: [],
        },
      ],
    },
    {
      id: 'antigravity',
      name: 'Antigravity',
      available: true,
      supportsModel: true,
      models: [
        {
          id: 'gemini-3-pro',
          label: 'Gemini 3 Pro',
          isDefault: true,
          isHeavy: true,
          isFast: false,
          effortsKnown: false,
          defaultEffort: 'auto',
          efforts: [],
          chatEfforts: [],
        },
        {
          id: 'gemini-3-flash',
          label: 'Gemini 3 Flash',
          isDefault: false,
          isHeavy: false,
          isFast: true,
          effortsKnown: false,
          defaultEffort: 'auto',
          efforts: [],
          chatEfforts: [],
        },
      ],
    },
    {
      id: 'dsh',
      name: 'DSH',
      available: true,
      supportsModel: true,
      chatOnlyModelEffort: true,
      models: [
        {
          id: 'dsh-pro',
          label: 'DSH Pro',
          isDefault: true,
          isHeavy: true,
          isFast: false,
          effortsKnown: true,
          defaultEffort: 'medium',
          efforts: [
            { value: 'low', label: 'Low' },
            { value: 'medium', label: 'Medium' },
            { value: 'high', label: 'High' },
          ],
          chatEfforts: [],
        },
        {
          id: 'dsh-fast',
          label: 'DSH Fast',
          isDefault: false,
          isHeavy: false,
          isFast: true,
          effortsKnown: true,
          defaultEffort: 'low',
          efforts: [
            { value: 'low', label: 'Low' },
            { value: 'medium', label: 'Medium' },
          ],
          chatEfforts: [],
        },
      ],
    },
    {
      id: 'opencode',
      name: 'OpenCode',
      available: true,
      supportsModel: true,
      models: [
        {
          id: 'openai/gpt-5.4',
          label: 'openai/gpt-5.4',
          isDefault: true,
          isHeavy: false,
          isFast: false,
          effortsKnown: true,
          defaultEffort: 'medium',
          efforts: [
            { value: 'low', label: 'Low' },
            { value: 'medium', label: 'Medium' },
            { value: 'high', label: 'High' },
          ],
          chatEfforts: [],
        },
        {
          id: 'anthropic/claude-sonnet-4#high',
          label: 'claude-sonnet-4#high (variant)',
          isDefault: false,
          isHeavy: false,
          isFast: false,
          effortsKnown: true,
          defaultEffort: 'auto',
          efforts: [
            { value: 'low', label: 'Low' },
            { value: 'medium', label: 'Medium' },
          ],
          chatEfforts: [],
        },
      ],
    },
  ];

  const PREFERRED_AGENT_ORDER = ['claude', 'codex', 'antigravity', 'dsh', 'opencode'];
  const TRACK_META = [
    { key: 'deep', title: 'Deep 深度轨', subtitle: '架构设计、疑难诊断与高风险审查' },
    { key: 'balanced', title: 'Balanced 均衡轨', subtitle: '常规评审、规格拆解与中等复杂度任务' },
    { key: 'execution', title: 'Execution 执行轨', subtitle: '高频实现、测试补齐与并行写任务' },
  ];

  const ROLES = [
    {
      key: 'builtin/architect',
      name: '系统架构师',
      layer: 'L0',
      division: 'architecture',
      track: 'deep',
      writeTools: false,
      description: '边界裁决、接口契约与故障域建模（只读顾问）',
    },
    {
      key: 'builtin/reviewer',
      name: '代码审查员',
      layer: 'L0',
      division: 'quality',
      track: 'balanced',
      writeTools: false,
      description: '逐行审查变更、回归风险与规范一致性',
    },
    {
      key: 'builtin/implementer',
      name: '全栈实现者',
      layer: 'L0',
      division: 'engineering',
      track: 'execution',
      writeTools: true,
      description: '在独立子 Worktree 执行功能实现与测试补齐',
    },
    {
      key: 'team/dsh-diagnostician',
      name: '终端诊断专家',
      layer: 'L2',
      division: 'ops',
      track: 'balanced',
      writeTools: false,
      description: '自定义角色覆写，演示角色级自带备用链与 dsh Surface 约束',
    },
  ];

  const REASON_LABELS = {
    usage_limit: '额度耗尽 (usage_limit)',
    rate_limit_429: '限流 429 (rate_limit_429)',
    model_unavailable: '模型不可用 (model_unavailable)',
    auth_or_billing: '鉴权/余额异常 (auth_or_billing)',
    cli_missing: 'CLI 缺失 (cli_missing)',
    manual: '手动熔断 (manual)',
  };

  // ── 2. Helper Functions (ADR-0006 Exact Rules) ───────────────────────────────
  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function findAgent(agentId) {
    return AGENT_CATALOG.find((a) => a.id === agentId) || null;
  }

  function findModel(agentId, modelId) {
    const ag = findAgent(agentId);
    if (!ag) return null;
    return ag.models.find((m) => m.id === modelId) || null;
  }

  function hopKey(hop) {
    return `${hop.agent}::${hop.model || 'auto'}::${hop.effort || 'auto'}`;
  }

  function formatDurationMs(ms) {
    if (ms === null || ms === undefined) return '直至手动恢复';
    const sec = Math.max(0, Math.ceil(ms / 1000));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const pad = (n) => String(n).padStart(2, '0');
    if (h > 0) return `${h}h ${pad(m)}m`;
    return `${pad(m)}m ${pad(s)}s`;
  }

  function formatShortCountdown(ms) {
    if (ms === null || ms === undefined) return '手动';
    const sec = Math.max(0, Math.ceil(ms / 1000));
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    if (m >= 60) return `${Math.floor(m / 60)}h${m % 60}m`;
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  // ADR-0006 §2.2 evaluateRouteFidelity
  function evaluateRouteFidelity(hop, opts) {
    const executionPath = (opts && opts.executionPath) || 'worker-start';
    const isolation = (opts && opts.workspaceIsolation) || 'current';
    const createsWorktree = opts && typeof opts.createsWorktree === 'boolean'
      ? opts.createsWorktree
      : isolation === 'new-child';

    const ag = findAgent(hop.agent);
    const mod = findModel(hop.agent, hop.model);
    const adjustments = [];
    let recommendedSurface = 'auto';

    if (!ag) {
      return { adjustments, recommendedSurface, badges: [] };
    }

    // dsh (Q3=B)
    if (hop.agent === 'dsh') {
      if (executionPath === 'worker-start') {
        if ((hop.model && hop.model !== 'auto') || (hop.effort && hop.effort !== 'auto')) {
          adjustments.push({
            field: 'model',
            requested: `${hop.model}/${hop.effort}`,
            effective: 'stripped',
            reason: 'dsh_model_effort_chat_only_stripped_on_worker_start',
            actionHint: 'Path A worker-start 主动剥离 --model/--effort（Terminal 偏好会硬拒）；Path B 自动补 --surface chat 保真。',
          });
        }
      } else {
        recommendedSurface = 'chat';
        adjustments.push({
          field: 'surface',
          requested: 'auto',
          effective: 'chat',
          reason: 'dsh_chat_surface_enforced_for_fidelity',
          actionHint: 'Path B 面板派发自动附 --surface chat，完整保留 dsh --model 与 --effort。',
        });
      }
    }

    // opencode (#94 createsWorktree)
    if (hop.agent === 'opencode') {
      if (createsWorktree && hop.model && hop.model !== 'auto') {
        adjustments.push({
          field: 'model',
          requested: hop.model,
          effective: 'stripped',
          reason: 'opencode_model_forbidden_on_new_worktree',
          actionHint: 'opencode 新建 new-child worktree 禁止 --model/--effort；Path A --retry-of 复用既有 worktree 时自动保留。',
        });
      } else if (hop.model && hop.model.includes('#') && hop.effort && hop.effort !== 'auto') {
        adjustments.push({
          field: 'effort',
          requested: hop.effort,
          effective: 'stripped',
          reason: 'opencode_effort_incompatible_with_variant',
          actionHint: '模型含 #variant 时自动剥离 --effort。',
        });
      }
    }

    // claude chatEfforts (e.g. ultracode)
    if (mod && (mod.chatEfforts || []).some((ce) => ce.value === hop.effort)) {
      if (executionPath === 'worker-start') {
        adjustments.push({
          field: 'effort',
          requested: hop.effort,
          effective: 'high',
          reason: 'chat_only_effort_downgraded_on_worker_start',
          actionHint: `${hop.effort} 仅 Chat 面支持；worker-start 自动降档至跨面最高档并记录 fidelityAdjustments[]。`,
        });
      } else {
        recommendedSurface = 'chat';
        adjustments.push({
          field: 'surface',
          requested: 'auto',
          effective: 'chat',
          reason: 'chat_only_effort_forces_chat_surface',
          actionHint: `${hop.effort} 属 chatEfforts，本机 Quick Dispatch 自动补 --surface chat 保真。`,
        });
      }
    }

    // antigravity effortsKnown=false
    if (mod && mod.effortsKnown === false && hop.effort && hop.effort !== 'auto') {
      adjustments.push({
        field: 'effort',
        requested: hop.effort,
        effective: 'omitted',
        reason: 'model_efforts_unknown',
        actionHint: 'antigravity 该模型 effortsKnown=false，自动省略 --effort。',
      });
    }

    return { adjustments, recommendedSurface };
  }

  function getInlineSurfaceHint(hop, worktreeMode) {
    if (!hop) return null;
    const mod = findModel(hop.agent, hop.model);
    if (hop.agent === 'dsh') {
      return {
        tone: 'info',
        text: 'Q3=B · dsh：Terminal/worker-start 不可设模型（自动剥离）；面板 Quick Dispatch 自动补 --surface chat 保真',
      };
    }
    if (hop.agent === 'opencode' && worktreeMode === 'new-child' && hop.model !== 'auto') {
      return {
        tone: 'warning',
        text: 'Q3=B · opencode：新建 new-child 剥离 model；--retry-of 复用 worktree 时保留',
      };
    }
    if (hop.agent === 'opencode' && hop.model && hop.model.includes('#') && hop.effort !== 'auto') {
      return {
        tone: 'warning',
        text: 'Q3=B · opencode：模型含 #variant 时自动剥离 --effort',
      };
    }
    if (mod && (mod.chatEfforts || []).some((ce) => ce.value === hop.effort)) {
      return {
        tone: 'info',
        text: `Q3=B · ${hop.effort} 仅 Chat 面生效；worker-start 自动降档，面板派发自动 --surface chat`,
      };
    }
    if (mod && mod.effortsKnown === false) {
      return {
        tone: 'info',
        text: 'Q3=B · antigravity 模型 effortsKnown=false，派发时自动省略 --effort',
      };
    }
    return null;
  }

  // ADR-0006 §1.2 Three-Layer Fallback Chain Compiler (max 4 hops: 1 primary + 3 backups)
  function compileFallbackChain(config, roleOrTrack) {
    const isRole = typeof roleOrTrack === 'object' && roleOrTrack !== null;
    const roleOverride = isRole ? config.routing.agents[roleOrTrack.key] || null : null;
    const trackKey = isRole
      ? (roleOverride && roleOverride.track) || roleOrTrack.track
      : roleOrTrack;
    const trackCfg = config.routing.tracks[trackKey];

    const primaryAgent = (roleOverride && roleOverride.agent) || trackCfg.agent;
    const primaryModel = (roleOverride && roleOverride.model)
      || (roleOverride && roleOverride.agent && roleOverride.agent !== trackCfg.agent ? 'auto' : trackCfg.model);
    const primaryEffort = (roleOverride && roleOverride.effort)
      || (roleOverride && roleOverride.agent && roleOverride.agent !== trackCfg.agent ? 'auto' : trackCfg.effort);
    const worktreeMode = (roleOverride && roleOverride.worktreeMode) || trackCfg.worktreeMode;

    const compiled = [];
    const seenKeys = new Set();

    function pushHop(hop, sourceLayer) {
      if (compiled.length >= 4) return;
      if (!hop || !hop.agent) return;
      const norm = {
        agent: hop.agent,
        model: hop.model || 'auto',
        effort: hop.effort || 'auto',
        sourceLayer,
        worktreeMode,
      };
      const k = hopKey(norm);
      if (seenKeys.has(k)) return;
      seenKeys.add(k);
      compiled.push({ ...norm, hopIndex: compiled.length });
    }

    // Hop 0: Primary
    pushHop({ agent: primaryAgent, model: primaryModel, effort: primaryEffort }, 'primary');

    // Layer 1: Role Override fallbacks
    if (roleOverride && Array.isArray(roleOverride.fallbacks)) {
      roleOverride.fallbacks.slice(0, 3).forEach((h) => pushHop(h, 'role-override'));
    }

    // Layer 2: Track fallbacks
    if (Array.isArray(trackCfg.fallbacks)) {
      trackCfg.fallbacks.slice(0, 3).forEach((h) => pushHop(h, 'track'));
    }

    // Layer 3: Agent-level global fallbacks (BFS with visited-agent cycle guard, depth <= 3)
    const queue = [];
    const visitedAgents = new Set();
    compiled.forEach((h) => {
      if (!visitedAgents.has(h.agent)) {
        visitedAgents.add(h.agent);
        queue.push({ agent: h.agent, depth: 0 });
      }
    });

    while (queue.length > 0 && compiled.length < 4) {
      const cur = queue.shift();
      if (cur.depth >= 3) continue;
      const policy = config.routing.agentPolicies[cur.agent];
      if (!policy || !Array.isArray(policy.fallbacks)) continue;
      for (const fb of policy.fallbacks.slice(0, 3)) {
        if (compiled.length >= 4) break;
        pushHop(fb, 'agent-policy');
        if (!visitedAgents.has(fb.agent)) {
          visitedAgents.add(fb.agent);
          queue.push({ agent: fb.agent, depth: cur.depth + 1 });
        }
      }
    }

    return {
      trackKey,
      worktreeMode,
      hops: compiled,
    };
  }

  // Cooldown lookup (ADR-0006 §4.1: Agent-level supersedes model-level)
  function getActiveCooldownForHop(state, agent, model) {
    const now = Date.now();
    const agentEntry = state.cooldowns[`agent:${agent}`];
    if (agentEntry && (agentEntry.expiresAt === null || agentEntry.expiresAt > now)) {
      return { kind: 'cooled_agent', entry: agentEntry };
    }
    if (model && model !== 'auto') {
      const modelEntry = state.cooldowns[`model:${agent}:${model}`];
      if (modelEntry && (modelEntry.expiresAt === null || modelEntry.expiresAt > now)) {
        return { kind: 'cooled_model', entry: modelEntry };
      }
    }
    return null;
  }

  function getActiveCooldownEntries(state) {
    const now = Date.now();
    return Object.values(state.cooldowns)
      .filter((e) => e.expiresAt === null || e.expiresAt > now)
      .sort((a, b) => {
        if (a.scope !== b.scope) return a.scope === 'agent' ? -1 : 1;
        const ea = a.expiresAt === null ? Infinity : a.expiresAt;
        const eb = b.expiresAt === null ? Infinity : b.expiresAt;
        return ea - eb;
      });
  }

  function getAgentConcurrencyStats(state, agentId) {
    const raw = state.liveConcurrency[agentId] || { working: 0, starting: 0, waiting: 0 };
    const countWaiting = Boolean(state.config.routing.concurrency.countWaitingAsActive);
    const active = raw.working + raw.starting + (countWaiting ? raw.waiting : 0);
    const policy = state.config.routing.agentPolicies[agentId];
    const cap = policy && typeof policy.maxConcurrent === 'number' ? policy.maxConcurrent : null;
    const isFull = cap !== null && active >= cap;
    const remaining = cap === null ? Infinity : Math.max(0, cap - active);
    const pct = cap === null ? Math.min(100, active * 20) : Math.min(100, Math.round((active / cap) * 100));
    return { ...raw, active, cap, isFull, remaining, pct };
  }

  function evaluateHopHealth(state, hop) {
    const ag = findAgent(hop.agent);
    if (!ag || !ag.available) {
      return { status: 'unavailable', label: '不可用', detail: '未安装或未登录' };
    }
    const cd = getActiveCooldownForHop(state, hop.agent, hop.model);
    if (cd) {
      const rem = cd.entry.expiresAt === null ? null : Math.max(0, cd.entry.expiresAt - Date.now());
      return {
        status: cd.kind,
        label: cd.kind === 'cooled_agent' ? `整 Agent 冷却 ${formatShortCountdown(rem)}` : `单模型冷却 ${formatShortCountdown(rem)}`,
        detail: cd.entry.message,
        entry: cd.entry,
      };
    }
    const stats = getAgentConcurrencyStats(state, hop.agent);
    if (stats.isFull) {
      return {
        status: 'cap_full',
        label: `满载 ${stats.active}/${stats.cap}`,
        detail: `${hop.agent} 已达并发上限`,
        stats,
      };
    }
    return {
      status: 'eligible',
      label: stats.cap === null ? `空闲 ${stats.active}/∞` : `空闲 ${stats.active}/${stats.cap}`,
      detail: '健康可用',
      stats,
    };
  }

  function resolveEffectiveRoute(state, roleOrTrack, executionPath) {
    const compiled = compileFallbackChain(state.config, roleOrTrack);
    const evaluated = compiled.hops.map((hop) => {
      const health = evaluateHopHealth(state, hop);
      const fidelity = evaluateRouteFidelity(hop, {
        executionPath: executionPath || 'quick-dispatch',
        workspaceIsolation: compiled.worktreeMode,
      });
      return { ...hop, health, fidelity };
    });

    const primary = evaluated[0];
    const primaryPolicy = (state.config.routing.agentPolicies[primary.agent] && state.config.routing.agentPolicies[primary.agent].overflowPolicy)
      || state.config.routing.concurrency.overflowPolicy
      || 'spillover';

    if (primary.health.status === 'eligible') {
      return { decision: 'primary', selected: primary, hops: evaluated, skipReasons: [], trackKey: compiled.trackKey, worktreeMode: compiled.worktreeMode };
    }

    if (primary.health.status === 'cap_full' && primaryPolicy === 'serial') {
      return {
        decision: 'serialized_policy',
        selected: primary,
        hops: evaluated,
        skipReasons: [`${primary.agent} 已满载 (${primary.health.label})，当前配置为「保守串行」不切备用`],
        trackKey: compiled.trackKey,
        worktreeMode: compiled.worktreeMode,
      };
    }

    const skipReasons = [];
    for (let i = 0; i < evaluated.length; i++) {
      const h = evaluated[i];
      if (h.health.status === 'eligible') {
        return {
          decision: primary.health.status === 'cap_full' ? 'spilled_over' : 'failover_prelaunch',
          selected: h,
          hops: evaluated,
          skipReasons,
          trackKey: compiled.trackKey,
          worktreeMode: compiled.worktreeMode,
        };
      }
      skipReasons.push(`#${i === 0 ? '主' : '备' + i} ${h.agent}(${h.model}): ${h.health.label}`);
    }

    // All exhausted: 4a all full vs 4b all cooled vs 4c unavailable
    const firstFull = evaluated.find((h) => h.health.status === 'cap_full');
    if (firstFull) {
      return {
        decision: 'serialized_all_full',
        selected: firstFull,
        hops: evaluated,
        skipReasons,
        trackKey: compiled.trackKey,
        worktreeMode: compiled.worktreeMode,
      };
    }

    const cooledHops = evaluated.filter((h) => h.health.status === 'cooled_agent' || h.health.status === 'cooled_model');
    if (cooledHops.length > 0) {
      cooledHops.sort((a, b) => {
        const ea = a.health.entry.expiresAt === null ? Infinity : a.health.entry.expiresAt;
        const eb = b.health.entry.expiresAt === null ? Infinity : b.health.entry.expiresAt;
        return ea - eb || a.hopIndex - b.hopIndex;
      });
      return {
        decision: 'degraded_all_cooled',
        selected: cooledHops[0],
        hops: evaluated,
        skipReasons,
        trackKey: compiled.trackKey,
        worktreeMode: compiled.worktreeMode,
      };
    }

    return {
      decision: 'unavailable_all',
      selected: primary,
      hops: evaluated,
      skipReasons,
      trackKey: compiled.trackKey,
      worktreeMode: compiled.worktreeMode,
    };
  }

  // #93 Q3=A: 4-Level Status Bar Priority Cascade (P0 > P1 > P2 > P3)
  function computeStatusBarState(state) {
    const activeCooldowns = getActiveCooldownEntries(state);
    if (activeCooldowns.length > 0) {
      const first = activeCooldowns[0];
      const rem = first.expiresAt === null ? null : Math.max(0, first.expiresAt - Date.now());
      const label = activeCooldowns.length === 1
        ? `TAR: ${first.scope === 'model' ? first.agent + ' 单模型' : first.agent}冷却 ${formatShortCountdown(rem)}`
        : `TAR: ${activeCooldowns.length} 项冷却熔断`;
      return {
        priority: 'P0',
        tone: 'is-p0',
        label,
        targetView: 'status',
        targetSection: 'cooldown-section',
        reason: '存在活跃 Agent Cooldown（P0 最高优先级）',
      };
    }
    if (state.skillIssues > 0) {
      return {
        priority: 'P1',
        tone: 'is-p1',
        label: `TAR: 技能待处理(${state.skillIssues})`,
        targetView: 'skills',
        targetSection: null,
        reason: '共享技能投影存在待处理冲突（P1 优先级）',
      };
    }
    const totalActive = Object.keys(state.liveConcurrency).reduce((sum, ag) => {
      return sum + getAgentConcurrencyStats(state, ag).active;
    }, 0);
    if (totalActive > 0) {
      return {
        priority: 'P2',
        tone: 'is-p2',
        label: `TAR: 运行中(${totalActive})`,
        targetView: 'status',
        targetSection: 'concurrency-section',
        reason: '本机存在活跃推理会话（P2 优先级）',
      };
    }
    return {
      priority: 'P3',
      tone: 'is-p3',
      label: 'TAR: 就绪',
      targetView: 'roster',
      targetSection: null,
      reason: '全部 Agent 健康空闲且技能同步就绪（P3 默认态）',
    };
  }

  // ── 3. Initial State & Scenario Presets ──────────────────────────────────────
  function createBaseConfig() {
    return {
      version: 5,
      defaultWorkspaceIsolation: 'current',
      routing: {
        autoInitialized: true,
        defaultAgent: 'claude',
        tracks: {
          deep: {
            agent: 'claude',
            model: 'claude-opus-4-6',
            effort: 'high',
            worktreeMode: 'current',
            fallbacks: [
              { agent: 'codex', model: 'gpt-5.4', effort: 'xhigh' },
              { agent: 'antigravity', model: 'gemini-3-pro', effort: 'auto' },
            ],
          },
          balanced: {
            agent: 'claude',
            model: 'claude-sonnet-4-6',
            effort: 'medium',
            worktreeMode: 'current',
            fallbacks: [
              { agent: 'codex', model: 'gpt-5.4', effort: 'medium' },
              { agent: 'dsh', model: 'dsh-pro', effort: 'medium' },
            ],
          },
          execution: {
            agent: 'codex',
            model: 'gpt-5.4-mini',
            effort: 'low',
            worktreeMode: 'new-child',
            fallbacks: [
              { agent: 'antigravity', model: 'gemini-3-flash', effort: 'auto' },
              { agent: 'opencode', model: 'openai/gpt-5.4', effort: 'low' },
            ],
          },
        },
        agents: {
          'team/dsh-diagnostician': {
            track: 'balanced',
            agent: 'dsh',
            model: 'dsh-pro',
            effort: 'high',
            fallbacks: [{ agent: 'codex', model: 'gpt-5.4', effort: 'high' }],
          },
        },
        agentPolicies: {
          claude: {
            maxConcurrent: 2,
            fallbacks: [{ agent: 'dsh', model: 'dsh-pro', effort: 'high' }],
          },
          codex: {
            maxConcurrent: 3,
            fallbacks: [{ agent: 'antigravity', model: 'gemini-3-pro', effort: 'auto' }],
          },
          antigravity: {
            maxConcurrent: 4,
            fallbacks: [],
          },
          dsh: {
            maxConcurrent: null,
            fallbacks: [],
          },
          opencode: {
            maxConcurrent: 2,
            fallbacks: [],
          },
        },
        concurrency: {
          overflowPolicy: 'spillover',
          countWaitingAsActive: false,
        },
      },
    };
  }

  function createBaseWorkers() {
    return [
      {
        id: 'ctx_9a10f2',
        title: '设计 v0.5 故障转移协议',
        agent: 'claude',
        model: 'claude-opus-4-6',
        state: 'working',
        age: '4m',
        surface: 'chat',
        failoverTag: null,
      },
      {
        id: 'ctx_4b81c7',
        title: '窄侧栏原型样式核对',
        agent: 'antigravity',
        model: 'gemini-3-pro',
        state: 'working',
        age: '2m',
        surface: 'chat',
        failoverTag: '自 claude 并发溢出',
      },
    ];
  }

  const state = {
    paneWidth: 320,
    theme: 'light',
    activeView: 'routing',
    activeScenario: 'cooldown_p0',
    showInspector: true,
    inspectorTab: 'chain', // 'chain' | 'cooldowns' | 'log'
    config: createBaseConfig(),
    liveConcurrency: {
      claude: { working: 2, starting: 0, waiting: 1 },
      codex: { working: 1, starting: 0, waiting: 0 },
      antigravity: { working: 1, starting: 0, waiting: 0 },
      dsh: { working: 0, starting: 0, waiting: 0 },
      opencode: { working: 0, starting: 0, waiting: 0 },
    },
    omittedHostIds: ['prod-ssh-01'],
    cooldowns: {},
    skillIssues: 0,
    workers: createBaseWorkers(),
    selectedRoleKey: 'builtin/architect',
    quickTaskInput: '审查备用链合并去重规则与窄侧栏交互方案',
    quickSimMode: 'auto', // 'auto' | 'prelaunch_fail' | 'uncertain'
    dispatchFeedback: null, // honest banner object in RosterView
    // RoutingView UI disclosure state
    surfaceBannerOpen: false,
    editingPrimaryTrack: null, // 'deep' | 'balanced' | 'execution' | null
    editingHop: null, // { trackKey, hopIndex } | { policyAgent, hopIndex } | null
    addingHopTrack: null,
    hopDraft: { agent: 'codex', model: 'gpt-5.4', effort: 'medium' },
    policiesOpen: true,
    expandedPolicyAgent: 'claude',
    addingPolicyHopAgent: null,
    roleOverridesOpen: false,
    // StatusView UI state
    breakSheet: {
      open: false,
      agent: 'claude',
      scope: 'agent', // 'agent' | 'model'
      model: 'claude-opus-4-6',
      preset: '30m', // '15m' | '30m' | '60m' | 'manual'
      note: '',
    },
    confirmClearAllCooldowns: false,
    // Confirm Dispatch Drawer state
    drawer: {
      open: false,
      roleKey: 'builtin/architect',
      selectedHopIndex: 0,
      agent: 'codex',
      model: 'gpt-5.4',
      effort: 'xhigh',
      surface: 'auto',
      workspaceIsolation: 'current',
      taskTitle: '',
      taskDesc: '',
      manualCooldownOpen: false,
      manualCooldownAgent: 'claude',
      manualCooldownScope: 'agent',
      manualCooldownModel: 'claude-opus-4-6',
      manualCooldownPreset: '30m',
    },
    logs: [],
  };

  function addLog(kind, text) {
    const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    state.logs.unshift({ time, kind, text });
    if (state.logs.length > 30) state.logs.pop();
  }

  function showToast(text, tone) {
    const layer = document.getElementById('toast-layer');
    if (!layer) return;
    const el = document.createElement('div');
    el.className = `tar-toast${tone ? ' is-' + tone : ''}`;
    el.textContent = text;
    layer.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 3200);
  }

  function applyScenario(scenarioId, opts) {
    const now = Date.now();
    state.activeScenario = scenarioId;
    state.config = createBaseConfig();
    state.dispatchFeedback = null;
    state.drawer.open = false;
    state.breakSheet.open = false;
    state.confirmClearAllCooldowns = false;
    state.quickSimMode = 'auto';

    if (scenarioId === 'ready_p3') {
      state.cooldowns = {};
      state.skillIssues = 0;
      state.liveConcurrency = {
        claude: { working: 0, starting: 0, waiting: 0 },
        codex: { working: 0, starting: 0, waiting: 0 },
        antigravity: { working: 0, starting: 0, waiting: 0 },
        dsh: { working: 0, starting: 0, waiting: 0 },
        opencode: { working: 0, starting: 0, waiting: 0 },
      };
      state.workers = [];
      addLog('scenario', '切换场景：默认健康就绪（状态栏 P3: TAR: 就绪）');
    } else if (scenarioId === 'spillover_p2') {
      state.cooldowns = {};
      state.skillIssues = 0;
      state.liveConcurrency = {
        claude: { working: 2, starting: 0, waiting: 1 },
        codex: { working: 1, starting: 0, waiting: 0 },
        antigravity: { working: 1, starting: 0, waiting: 0 },
        dsh: { working: 0, starting: 0, waiting: 0 },
        opencode: { working: 0, starting: 0, waiting: 0 },
      };
      state.workers = createBaseWorkers();
      if (!(opts && opts.keepView)) state.activeView = 'routing';
      addLog('scenario', '切换场景：Claude 2/2 满载，同波溢出至 Codex（状态栏 P2: 运行中）');
    } else if (scenarioId === 'cooldown_p0') {
      state.skillIssues = 0;
      state.liveConcurrency = {
        claude: { working: 2, starting: 0, waiting: 1 },
        codex: { working: 1, starting: 0, waiting: 0 },
        antigravity: { working: 1, starting: 0, waiting: 0 },
        dsh: { working: 0, starting: 0, waiting: 0 },
        opencode: { working: 0, starting: 0, waiting: 0 },
      };
      state.cooldowns = {
        'agent:claude': {
          key: 'agent:claude',
          scope: 'agent',
          agent: 'claude',
          model: null,
          reasonKind: 'usage_limit',
          source: 'auto_structured',
          message: '5 小时账号额度耗尽 (usageLimitReached · resetsAt +30s)',
          createdAt: now - 60_000,
          expiresAt: now + 14 * 60_000 + 32_000,
          resetsAtSource: 'provider',
          consecutiveHits: 1,
        },
        'model:antigravity:gemini-3-pro': {
          key: 'model:antigravity:gemini-3-pro',
          scope: 'model',
          agent: 'antigravity',
          model: 'gemini-3-pro',
          reasonKind: 'model_unavailable',
          source: 'auto_structured',
          message: '单模型容量暂时耗尽（gemini-3-flash 仍可路由）',
          createdAt: now - 120_000,
          expiresAt: now + 28 * 60_000 + 15_000,
          resetsAtSource: 'fixed',
          consecutiveHits: 1,
        },
      };
      state.workers = createBaseWorkers();
      addLog('scenario', '切换场景：双粒度冷却熔断（claude 整 Agent + antigravity 单模型，状态栏 P0）');
    } else if (scenarioId === 'skill_p1') {
      state.cooldowns = {};
      state.skillIssues = 1;
      state.liveConcurrency = {
        claude: { working: 1, starting: 0, waiting: 0 },
        codex: { working: 0, starting: 0, waiting: 0 },
        antigravity: { working: 0, starting: 0, waiting: 0 },
        dsh: { working: 0, starting: 0, waiting: 0 },
        opencode: { working: 0, starting: 0, waiting: 0 },
      };
      state.workers = [createBaseWorkers()[0]];
      if (!(opts && opts.keepView)) state.activeView = 'skills';
      addLog('scenario', '切换场景：技能投影存在冲突待处理（状态栏 P1: 技能待处理）');
    } else if (scenarioId === 'all_exhausted') {
      state.skillIssues = 0;
      state.liveConcurrency = {
        claude: { working: 2, starting: 0, waiting: 0 },
        codex: { working: 3, starting: 0, waiting: 0 },
        antigravity: { working: 4, starting: 0, waiting: 0 },
        dsh: { working: 0, starting: 0, waiting: 0 },
        opencode: { working: 2, starting: 0, waiting: 0 },
      };
      state.cooldowns = {
        'agent:claude': {
          key: 'agent:claude',
          scope: 'agent',
          agent: 'claude',
          model: null,
          reasonKind: 'rate_limit_429',
          source: 'auto_structured',
          message: 'HTTP 429 overloaded_error（退避第 2 阶 5m）',
          createdAt: now - 30_000,
          expiresAt: now + 4 * 60_000 + 30_000,
          resetsAtSource: 'backoff',
          consecutiveHits: 2,
        },
        'agent:codex': {
          key: 'agent:codex',
          scope: 'agent',
          agent: 'codex',
          model: null,
          reasonKind: 'usage_limit',
          source: 'auto_structured',
          message: '账号限额触发（退避第 1 阶 15m）',
          createdAt: now - 40_000,
          expiresAt: now + 14 * 60_000 + 20_000,
          resetsAtSource: 'backoff',
          consecutiveHits: 1,
        },
        'agent:antigravity': {
          key: 'agent:antigravity',
          scope: 'agent',
          agent: 'antigravity',
          model: null,
          reasonKind: 'manual',
          source: 'manual',
          message: '人工手动熔断测试全冷却兜底',
          createdAt: now - 20_000,
          expiresAt: null,
          resetsAtSource: 'manual',
          consecutiveHits: 1,
        },
        'agent:dsh': {
          key: 'agent:dsh',
          scope: 'agent',
          agent: 'dsh',
          model: null,
          reasonKind: 'auth_or_billing',
          source: 'auto_structured',
          message: '余额不足 (insufficient balance · 60m)',
          createdAt: now - 15_000,
          expiresAt: now + 59 * 60_000 + 45_000,
          resetsAtSource: 'fixed',
          consecutiveHits: 1,
        },
      };
      if (!(opts && opts.keepView)) state.activeView = 'roster';
      state.selectedRoleKey = 'builtin/architect';
      triggerQuickDispatch(ROLES[0]);
      addLog('scenario', '切换场景：全部候选冷却（degraded_all_cooled — 严禁自动盲派）');
      return;
    } else if (scenarioId === 'uncertain_stop') {
      state.cooldowns = {};
      state.skillIssues = 0;
      state.liveConcurrency = {
        claude: { working: 1, starting: 0, waiting: 0 },
        codex: { working: 0, starting: 0, waiting: 0 },
        antigravity: { working: 1, starting: 0, waiting: 0 },
        dsh: { working: 0, starting: 0, waiting: 0 },
        opencode: { working: 0, starting: 0, waiting: 0 },
      };
      state.quickSimMode = 'uncertain';
      if (!(opts && opts.keepView)) state.activeView = 'roster';
      state.selectedRoleKey = 'builtin/architect';
      triggerQuickDispatch(ROLES[0]);
      addLog('scenario', '切换场景：Uncertain 失败硬停（禁止自动重派、禁止写入冷却）');
      return;
    }

    render();
  }

  // ── 4. Core Mutations (Auto-Recommend, Cooldowns, Quick/Confirm Dispatch) ───
  function runAutoRecommendTracks() {
    const readyAgents = PREFERRED_AGENT_ORDER
      .map((id) => findAgent(id))
      .filter((a) => a && a.available);

    function pickModel(agentInfo, trackKey) {
      const models = agentInfo.models || [];
      if (!agentInfo.supportsModel || models.length === 0) return 'auto';
      if (trackKey === 'deep') {
        const m = models.find((x) => x.isDefault && !x.isFast)
          || models.find((x) => x.isHeavy)
          || models.find((x) => !x.isFast)
          || models[0];
        return m ? m.id : 'auto';
      }
      if (trackKey === 'balanced') {
        const m = models.find((x) => x.isDefault && !x.isFast)
          || models.find((x) => !x.isFast)
          || models[0];
        return m ? m.id : 'auto';
      }
      const m = models.find((x) => x.isFast) || models[0];
      return m ? m.id : 'auto';
    }

    function pickEffort(agentInfo, modelId, trackKey) {
      const mod = (agentInfo.models || []).find((m) => m.id === modelId);
      if (!mod || mod.effortsKnown === false || !mod.efforts || mod.efforts.length === 0) return 'auto';
      const prefs = trackKey === 'deep'
        ? ['xhigh', 'high', 'max', 'medium']
        : trackKey === 'balanced'
          ? ['medium', 'high', 'low']
          : ['low', 'medium', 'off'];
      for (const p of prefs) {
        if (mod.efforts.some((e) => e.value === p)) return p;
      }
      return mod.efforts[0].value;
    }

    for (const tm of TRACK_META) {
      const track = state.config.routing.tracks[tm.key];
      const others = readyAgents.filter((a) => a.id !== track.agent);
      const nextFallbacks = [];
      for (const ag of others.slice(0, 2)) {
        const model = pickModel(ag, tm.key);
        const effort = pickEffort(ag, model, tm.key);
        nextFallbacks.push({ agent: ag.id, model, effort });
      }
      track.fallbacks = nextFallbacks;
    }

    addLog('recommend', '已执行智能推荐三轨：按就绪跨 Agent 自动填充各 2 项跨面安全备用（未改动 Agent 策略与角色覆写）');
    showToast('已智能填充三轨跨 Agent 备用链（未覆写 Agent 策略与角色覆写）', 'success');
    render();
  }

  function setCooldown({ agent, scope, model, preset, reasonKind, message, source }) {
    const now = Date.now();
    const isModel = scope === 'model' && model && model !== 'auto';
    const key = isModel ? `model:${agent}:${model}` : `agent:${agent}`;
    const ttlMap = {
      '15m': 15 * 60_000,
      '30m': 30 * 60_000,
      '60m': 60 * 60_000,
      'manual': null,
    };
    const ttlMs = Object.prototype.hasOwnProperty.call(ttlMap, preset) ? ttlMap[preset] : 30 * 60_000;
    const prev = state.cooldowns[key];
    state.cooldowns[key] = {
      key,
      scope: isModel ? 'model' : 'agent',
      agent,
      model: isModel ? model : null,
      reasonKind: reasonKind || 'manual',
      source: source || 'manual',
      message: message || (isModel ? `人工熔断单模型 ${agent}/${model}` : `人工熔断整 Agent ${agent}`),
      createdAt: now,
      expiresAt: ttlMs === null ? null : now + ttlMs,
      resetsAtSource: ttlMs === null ? 'manual' : 'manual',
      consecutiveHits: prev ? prev.consecutiveHits + 1 : 1,
    };
    addLog('cooldown_set', `已写入冷却 ${key}（${ttlMs === null ? '直至手动恢复' : preset}）`);
    showToast(`已熔断 ${isModel ? agent + ' / ' + model : agent + '（整 Agent）'}`, 'warning');
  }

  function clearCooldown(key) {
    const existing = state.cooldowns[key];
    if (!existing) return;
    delete state.cooldowns[key];
    addLog('cooldown_clear', `已立即恢复 ${key}（连续退避计数已归零）`);
    showToast(`已恢复 ${existing.scope === 'model' ? existing.agent + '/' + existing.model : existing.agent} 路由`, 'success');
    render();
  }

  function clearAllCooldowns() {
    const count = Object.keys(state.cooldowns).length;
    state.cooldowns = {};
    state.confirmClearAllCooldowns = false;
    addLog('cooldown_clear', `已全部恢复 ${count} 项冷却熔断`);
    showToast(`已全部恢复 ${count} 项冷却熔断`, 'success');
    render();
  }

  function triggerQuickDispatch(role, opts) {
    const forceBypassCap = Boolean(opts && opts.forceBypassCap);
    const resolved = resolveEffectiveRoute(state, role, 'quick-dispatch');
    const primary = resolved.hops[0];

    // 1. Simulated `uncertain` failure (#94 / #95 hard-stop)
    if (state.quickSimMode === 'uncertain' && !forceBypassCap) {
      state.dispatchFeedback = {
        kind: 'uncertain',
        roleName: role.name,
        targetAgent: primary.agent,
        targetModel: primary.model,
        errorCode: 'agent_session_operation_unknown',
        detail: '远端/宿主会话创建状态未知（可能已启动或产生部分副作用）。严禁自动切备用重派，且严禁写入 Agent Cooldown。',
      };
      addLog('dispatch_uncertain', `[硬停] ${role.name} 遭遇 uncertain (agent_session_operation_unknown)，已禁止自动重派与冷却`);
      render();
      return;
    }

    // 2. Simulated deterministic pre-launch failure (`effectsApplied: false`)
    if (state.quickSimMode === 'prelaunch_fail' && !forceBypassCap) {
      const nextEligible = resolved.hops.slice(1).find((h) => h.health.status === 'eligible');
      if (nextEligible) {
        state.liveConcurrency[nextEligible.agent].working += 1;
        state.workers.unshift({
          id: 'ctx_' + Math.random().toString(16).slice(2, 8),
          title: state.quickTaskInput || role.name,
          agent: nextEligible.agent,
          model: nextEligible.model,
          state: 'working',
          age: '刚刚',
          surface: nextEligible.fidelity.recommendedSurface === 'chat' ? 'chat' : 'chat',
          failoverTag: `pre-launch 失败自 ${primary.agent} 切换`,
        });
        state.dispatchFeedback = {
          kind: 'failover',
          roleName: role.name,
          fromAgent: primary.agent,
          fromModel: primary.model,
          toHop: nextEligible,
          reasonBadge: 'pre-launch 失败',
          reasonDetail: `主路由 ${primary.agent} 启动前硬拒（capability_unsupported · effectsApplied=false，未消耗运行时重试预算），已自动切至备${nextEligible.hopIndex}。`,
        };
        addLog('dispatch_failover', `[Quick Dispatch] pre-launch 失败：${primary.agent} → ${nextEligible.agent}/${nextEligible.model}`);
        render();
        return;
      }
    }

    // 3. Real-time route evaluation outcomes
    if (resolved.decision === 'degraded_all_cooled' && !forceBypassCap) {
      const earliest = resolved.selected;
      const rem = earliest.health.entry.expiresAt === null ? null : Math.max(0, earliest.health.entry.expiresAt - Date.now());
      state.dispatchFeedback = {
        kind: 'all_cooled',
        roleName: role.name,
        earliestHop: earliest,
        remainingMs: rem,
        skipReasons: resolved.skipReasons,
      };
      addLog('dispatch_blocked', `[硬拦] ${role.name} 全部候选处于冷却中（degraded_all_cooled），已禁止静默盲派`);
      render();
      return;
    }

    if (resolved.decision === 'serialized_all_full' && !forceBypassCap) {
      state.dispatchFeedback = {
        kind: 'all_full',
        roleName: role.name,
        candidate: resolved.selected,
        skipReasons: resolved.skipReasons,
      };
      addLog('dispatch_blocked', `[提示] ${role.name} 全部候选并发已满（serialized_all_full），等待用户确认`);
      render();
      return;
    }

    if (resolved.decision === 'serialized_policy' && !forceBypassCap) {
      state.dispatchFeedback = {
        kind: 'serial_policy',
        roleName: role.name,
        candidate: primary,
        skipReasons: resolved.skipReasons,
      };
      addLog('dispatch_serial', `[保守串行] ${primary.agent} 满载且策略为 serial，等待空闲或用户强派`);
      render();
      return;
    }

    const chosen = forceBypassCap ? primary : resolved.selected;
    state.liveConcurrency[chosen.agent].working += 1;
    const isFailover = !forceBypassCap && chosen.hopIndex > 0;
    const failoverReason = primary.health.status === 'cap_full'
      ? `满并发溢出（${primary.agent} ${primary.health.label}）`
      : primary.health.status === 'cooled_agent'
        ? `整 Agent 冷却中（${primary.health.detail}）`
        : primary.health.status === 'cooled_model'
          ? `单模型冷却中（${primary.health.detail}）`
          : `主路由不可用`;

    state.workers.unshift({
      id: 'ctx_' + Math.random().toString(16).slice(2, 8),
      title: state.quickTaskInput || role.name,
      agent: chosen.agent,
      model: chosen.model,
      state: 'working',
      age: '刚刚',
      surface: chosen.fidelity.recommendedSurface === 'chat' ? 'chat' : 'auto',
      failoverTag: isFailover ? `自 ${primary.agent} 切换` : (forceBypassCap ? '无视上限强派' : null),
    });

    if (isFailover) {
      state.dispatchFeedback = {
        kind: 'failover',
        roleName: role.name,
        fromAgent: primary.agent,
        fromModel: primary.model,
        toHop: chosen,
        reasonBadge: primary.health.status === 'cap_full' ? '满并发溢出' : '冷却中',
        reasonDetail: `已从 ${primary.agent} (${primary.model}) 自动切至 备${chosen.hopIndex} ${chosen.agent} (${chosen.model})，原因：${failoverReason}。`,
      };
      addLog('dispatch_failover', `[Quick Dispatch] 自动切换备用：${primary.agent} → ${chosen.agent}/${chosen.model} (${failoverReason})`);
    } else {
      state.dispatchFeedback = {
        kind: 'success',
        roleName: role.name,
        toHop: chosen,
        forced: forceBypassCap,
      };
      addLog('dispatch_ok', `[Quick Dispatch] 已启动 ${chosen.agent}/${chosen.model}${forceBypassCap ? '（用户确认强派）' : ''}`);
    }
    render();
  }

  function openConfirmDrawer(role) {
    const resolved = resolveEffectiveRoute(state, role, 'quick-dispatch');
    const preselected = resolved.selected || resolved.hops[0];
    const primary = resolved.hops[0];
    state.drawer = {
      open: true,
      roleKey: role.key,
      selectedHopIndex: preselected.hopIndex,
      agent: preselected.agent,
      model: preselected.model,
      effort: preselected.effort,
      surface: preselected.fidelity.recommendedSurface === 'chat' ? 'chat' : 'auto',
      workspaceIsolation: resolved.worktreeMode,
      taskTitle: role.name + '任务',
      taskDesc: state.quickTaskInput,
      manualCooldownOpen: false,
      manualCooldownAgent: primary.agent,
      manualCooldownScope: 'agent',
      manualCooldownModel: primary.model !== 'auto' ? primary.model : (findAgent(primary.agent)?.models[0]?.id || 'auto'),
      manualCooldownPreset: '30m',
    };
    render();
  }

  // ── 5. View Renderers ────────────────────────────────────────────────────────
  function renderTopWorkbench(statusBar) {
    const widths = [
      { w: 280, label: '280px 极限' },
      { w: 320, label: '320px 窄栏' },
      { w: 380, label: '380px 标准' },
    ];
    const scenarios = [
      { id: 'cooldown_p0', label: '双粒度冷却 (P0)', dot: 'is-p0' },
      { id: 'skill_p1', label: '技能冲突 (P1)', dot: 'is-p1' },
      { id: 'spillover_p2', label: '满载溢出 (P2)', dot: 'is-p2' },
      { id: 'ready_p3', label: '默认就绪 (P3)', dot: 'is-p3' },
      { id: 'all_exhausted', label: '全冷却硬拦', dot: 'is-p0' },
      { id: 'uncertain_stop', label: 'Uncertain 硬停', dot: 'is-p0' },
    ];

    return `
      <div class="wb-bar" data-testid="workbench-bar">
        <div class="wb-brand">
          <span class="wb-tag">Prototype #96</span>
          <span class="wb-title">TAR v0.5 窄侧栏容灾交互原型</span>
        </div>
        <div class="wb-controls">
          <div class="wb-group" role="group" aria-label="侧栏宽度切换">
            <span class="wb-group-label">宽度</span>
            ${widths.map((item) => `
              <button type="button" class="wb-btn${state.paneWidth === item.w ? ' is-active' : ''}" data-action="set-width" data-width="${item.w}" data-testid="width-btn-${item.w}">${item.label}</button>
            `).join('')}
          </div>
          <div class="wb-group" role="group" aria-label="宿主主题切换">
            <span class="wb-group-label">主题</span>
            <button type="button" class="wb-btn${state.theme === 'light' ? ' is-active' : ''}" data-action="set-theme" data-theme-val="light" data-testid="theme-btn-light">浅色</button>
            <button type="button" class="wb-btn${state.theme === 'dark' ? ' is-active' : ''}" data-action="set-theme" data-theme-val="dark" data-testid="theme-btn-dark">深色</button>
          </div>
          <button type="button" class="wb-btn${state.showInspector ? ' is-active' : ''}" style="border:1px solid var(--tar-border)" data-action="toggle-inspector" data-testid="toggle-inspector-btn">
            ${state.showInspector ? '隐藏状态面板' : '显示状态面板'}
          </button>
        </div>
      </div>
      <div class="wb-scenarios" data-testid="scenario-bar">
        <span class="wb-scenarios-label">演示场景（状态栏当前 ${statusBar.priority}）：</span>
        ${scenarios.map((sc) => `
          <button type="button" class="wb-scenario-pill${state.activeScenario === sc.id ? ' is-active' : ''}" data-action="apply-scenario" data-scenario="${sc.id}" data-testid="scenario-${sc.id}">
            <span class="wb-dot ${sc.dot}"></span>${sc.label}
          </button>
        `).join('')}
      </div>
    `;
  }

  function renderPanelHeader() {
    const activeCooldowns = getActiveCooldownEntries(state);
    const totalActive = Object.keys(state.liveConcurrency).reduce((sum, ag) => sum + getAgentConcurrencyStats(state, ag).active, 0);
    const primaryImpairedCount = TRACK_META.filter((tm) => {
      const tr = state.config.routing.tracks[tm.key];
      const h = evaluateHopHealth(state, tr);
      return h.status !== 'eligible';
    }).length;

    const tabs = [
      { id: 'roster', label: '角色' },
      {
        id: 'routing',
        label: '路由',
        badge: primaryImpairedCount > 0 ? primaryImpairedCount : null,
        tone: activeCooldowns.length > 0 ? 'is-danger' : 'is-warning',
      },
      {
        id: 'skills',
        label: '技能',
        badge: state.skillIssues > 0 ? state.skillIssues : null,
        tone: 'is-warning',
      },
      {
        id: 'status',
        label: '态势',
        badge: activeCooldowns.length > 0 ? activeCooldowns.length : (totalActive > 0 ? totalActive : null),
        tone: activeCooldowns.length > 0 ? 'is-danger' : 'is-info',
      },
    ];

    return `
      <header class="tar-header">
        <div class="tar-header-row">
          <div class="tar-brand">
            <h1 class="tar-brand-title">Team Agent Router</h1>
            <div class="tar-brand-meta">
              <span class="tar-truncate">Orca-plugin</span>
              <span class="tar-mono">· tar-96</span>
              <span class="tar-badge is-success">本机</span>
            </div>
          </div>
          <button type="button" class="tar-btn is-xs is-outline" data-action="refresh-probe" data-testid="header-refresh-btn">刷新</button>
        </div>

        <nav class="tar-tabs" role="tablist" aria-label="TAR v0.5 四页签导航" data-testid="tar-tabs">
          ${tabs.map((tab) => `
            <button
              type="button"
              role="tab"
              aria-selected="${state.activeView === tab.id ? 'true' : 'false'}"
              class="tar-tab${state.activeView === tab.id ? ' is-active' : ''}"
              data-action="set-view"
              data-view="${tab.id}"
              data-testid="tab-${tab.id}"
            >
              <span>${tab.label}</span>
              ${tab.badge !== null && tab.badge !== undefined ? `<span class="tar-tab-badge ${tab.tone}">${tab.badge}</span>` : ''}
            </button>
          `).join('')}
        </nav>
      </header>
    `;
  }

  function renderHopEditorFields(draft, scopePrefix, extraNote) {
    const ag = findAgent(draft.agent) || AGENT_CATALOG[0];
    const models = ag.models || [];
    const mod = models.find((m) => m.id === draft.model) || null;
    const efforts = mod ? mod.efforts || [] : [];
    const chatEfforts = mod ? mod.chatEfforts || [] : [];
    const hint = getInlineSurfaceHint(draft, extraNote || 'current');

    return `
      <div class="tar-col" style="gap:5px">
        <div class="tar-grid-2">
          <div class="tar-field">
            <label class="tar-label">Agent</label>
            <select class="tar-select" data-draft-field="agent" data-scope="${scopePrefix}">
              ${AGENT_CATALOG.map((a) => `
                <option value="${a.id}" ${a.id === draft.agent ? 'selected' : ''}>${a.name} (${a.id})</option>
              `).join('')}
            </select>
          </div>
          <div class="tar-field">
            <label class="tar-label">Model</label>
            <select class="tar-select" data-draft-field="model" data-scope="${scopePrefix}">
              <option value="auto" ${draft.model === 'auto' ? 'selected' : ''}>auto</option>
              ${models.map((m) => `
                <option value="${m.id}" ${m.id === draft.model ? 'selected' : ''}>${escapeHtml(m.label)}</option>
              `).join('')}
            </select>
          </div>
        </div>
        <div class="tar-field">
          <label class="tar-label">Effort</label>
          <select class="tar-select" data-draft-field="effort" data-scope="${scopePrefix}">
            <option value="auto" ${draft.effort === 'auto' ? 'selected' : ''}>auto${mod && mod.effortsKnown === false ? ' (自动省略)' : ''}</option>
            ${efforts.map((ef) => `
              <option value="${ef.value}" ${ef.value === draft.effort ? 'selected' : ''}>${ef.label} (${ef.value})</option>
            `).join('')}
            ${chatEfforts.map((ce) => `
              <option value="${ce.value}" ${ce.value === draft.effort ? 'selected' : ''}>${ce.label} (${ce.value} · Chat-only)</option>
            `).join('')}
          </select>
        </div>
        ${hint ? `<div class="tar-inline-note ${hint.tone === 'warning' ? 'is-warning' : ''}">${escapeHtml(hint.text)}</div>` : ''}
      </div>
    `;
  }

  function renderRoutingView() {
    const tracks = state.config.routing.tracks;
    const concurrencyCfg = state.config.routing.concurrency;
    const roleOverrides = Object.entries(state.config.routing.agents);

    return `
      <div class="tar-section" data-testid="view-routing">
        <!-- 1. Compact Probe, Auto-Recommend & Live Agent Health Strip -->
        <div class="tar-card tar-card-tight">
          <div class="tar-row-between">
            <div class="tar-col" style="gap:1px">
              <strong class="tar-section-title">本机 Agent 健康与并发</strong>
              <span class="tar-muted tar-xs">已探测 ${AGENT_CATALOG.length} 个 · 点击芯片跳策略</span>
            </div>
            <div class="tar-row" style="gap:4px">
              <button type="button" class="tar-btn is-xs is-outline" data-action="refresh-probe">探针</button>
              <button type="button" class="tar-btn is-xs is-primary" data-action="auto-recommend" data-testid="auto-recommend-btn">智能推荐三轨</button>
            </div>
          </div>

          <div class="tar-row" style="gap:4px" data-testid="routing-agent-health-strip">
            ${AGENT_CATALOG.map((ag) => {
              const stats = getAgentConcurrencyStats(state, ag.id);
              const agentCd = state.cooldowns[`agent:${ag.id}`];
              const modelCdCount = Object.values(state.cooldowns).filter((c) => c.scope === 'model' && c.agent === ag.id).length;
              let tone = 'is-success';
              let text = `${ag.id} ${stats.active}/${stats.cap === null ? '∞' : stats.cap}`;
              if (agentCd) {
                tone = 'is-danger';
                const rem = agentCd.expiresAt === null ? null : Math.max(0, agentCd.expiresAt - Date.now());
                text = `${ag.id} 冷却 ${formatShortCountdown(rem)}`;
              } else if (modelCdCount > 0) {
                tone = 'is-warning';
                text = `${ag.id} ${stats.active}/${stats.cap === null ? '∞' : stats.cap} · 模型冷却`;
              } else if (stats.isFull) {
                tone = 'is-warning';
                text = `${ag.id} ${stats.active}/${stats.cap} 满载`;
              }
              return `
                <button type="button" class="tar-badge is-clickable ${tone}" data-action="jump-policy-agent" data-agent="${ag.id}" title="点击展开 ${ag.id} 并发与兜底策略">
                  ${escapeHtml(text)}
                </button>
              `;
            }).join('')}
          </div>

          <!-- Collapsible Q3=B Surface Disclosure (saves ~140px vertical space!) -->
          <button type="button" class="tar-disclosure-btn" data-action="toggle-surface-banner" data-testid="surface-disclosure-btn">
            <span>Surface 保真规则（Q3=B）</span>
            <span class="tar-muted">${state.surfaceBannerOpen ? '▾' : '▸'}</span>
          </button>
          ${state.surfaceBannerOpen ? `
            <div class="tar-banner is-info tar-xs" data-testid="surface-disclosure-body">
              <span>• <strong>dsh</strong>：Terminal / <code class="tar-mono">worker-start</code> 不可设 model/effort（主动剥离防硬拒）；面板 Quick Dispatch 自动补 <code class="tar-mono">--surface chat</code> 保真。</span>
              <span>• <strong>opencode</strong>：新建 <code class="tar-mono">new-child</code> 剥离 model/effort；<code class="tar-mono">--retry-of</code> 复用 worktree 时保留。</span>
              <span>• <strong>chatEfforts</strong>（如 <code class="tar-mono">ultracode</code>）：仅 Chat 面生效；<code class="tar-mono">worker-start</code> 降档并写 <code class="tar-mono">fidelityAdjustments[]</code>。</span>
              <span>• <strong>antigravity</strong>：<code class="tar-mono">effortsKnown=false</code> 自动省略 <code class="tar-mono">--effort</code>。</span>
            </div>
          ` : ''}
        </div>

        <!-- 2. Three Tracks (Summary-first Primary + Compact Ordered Fallback Chain) -->
        <div class="tar-col" style="gap:8px" data-testid="routing-tracks-section">
          ${TRACK_META.map((tm) => renderTrackCard(tm, tracks[tm.key])).join('')}
        </div>

        <!-- 3. Agent Policies: Concurrency Cap, Overflow Policy & Global Fallbacks -->
        <div class="tar-card tar-card-tight" id="agent-policies-section" data-testid="agent-policies-card">
          <div class="tar-row-between">
            <strong class="tar-section-title">并发上限、溢出策略与全局兜底</strong>
            <button type="button" class="tar-btn is-xs is-ghost" data-action="toggle-policies">
              ${state.policiesOpen ? '收起 ▾' : '展开 ▸'}
            </button>
          </div>

          <!-- Global overflow toggle always visible for fast inspection -->
          <div class="tar-col" style="gap:4px">
            <div class="tar-row-between">
              <span class="tar-label">满并发默认策略</span>
              <span class="tar-xs tar-muted">可按 Agent 单独覆写</span>
            </div>
            <div class="tar-segmented" role="group" aria-label="全局溢出策略" data-testid="global-overflow-toggle">
              <button type="button" class="tar-seg-btn${concurrencyCfg.overflowPolicy === 'spillover' ? ' is-active' : ''}" data-action="set-global-overflow" data-policy="spillover">同波溢出（默认）</button>
              <button type="button" class="tar-seg-btn${concurrencyCfg.overflowPolicy === 'serial' ? ' is-active' : ''}" data-action="set-global-overflow" data-policy="serial">保守串行</button>
            </div>
          </div>

          ${state.policiesOpen ? `
            <label class="tar-row tar-xs" style="cursor:pointer; user-select:none;">
              <input type="checkbox" data-action="toggle-count-waiting" ${concurrencyCfg.countWaitingAsActive ? 'checked' : ''} />
              <span>将 <code class="tar-mono">waiting</code> / <code class="tar-mono">blocked</code> 计入并发（默认关闭）</span>
            </label>

            <div class="tar-col" style="gap:5px">
              ${AGENT_CATALOG.map((ag) => renderAgentPolicyRow(ag)).join('')}
            </div>
          ` : ''}
        </div>

        <!-- 4. Role Overrides (Collapsed by default with count badge) -->
        <div class="tar-card tar-card-tight" data-testid="role-overrides-card">
          <button type="button" class="tar-disclosure-btn" data-action="toggle-role-overrides" style="border:none;padding:2px 0;background:transparent">
            <strong class="tar-section-title">角色级覆写与自带备用（${roleOverrides.length}）</strong>
            <span class="tar-muted">${state.roleOverridesOpen ? '▾' : '▸'}</span>
          </button>
          ${state.roleOverridesOpen ? `
            <div class="tar-col" style="gap:6px">
              ${roleOverrides.map(([rKey, ov]) => {
                const roleObj = ROLES.find((r) => r.key === rKey) || { key: rKey, name: rKey, track: ov.track || 'balanced' };
                const compiled = compileFallbackChain(state.config, roleObj);
                return `
                  <div class="tar-track-primary">
                    <div class="tar-row-between">
                      <strong class="tar-mono tar-xs">${escapeHtml(rKey)}</strong>
                      <span class="tar-badge is-info">${escapeHtml(ov.track || 'balanced')}</span>
                    </div>
                    <span class="tar-xs tar-muted">主：${escapeHtml(ov.agent)} / ${escapeHtml(ov.model)} (${escapeHtml(ov.effort)})</span>
                    ${(ov.fallbacks || []).length > 0 ? `
                      <span class="tar-xs">角色备用：${ov.fallbacks.map((f) => `${f.agent}/${f.model}`).join(' → ')}</span>
                    ` : ''}
                    <div class="tar-inline-note">
                      合成 4 跳链：${compiled.hops.map((h, i) => `${i === 0 ? '主' : '备' + i}:${h.agent}`).join(' → ')}
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          ` : `
            <span class="tar-xs tar-muted">已配置 ${roleOverrides.length} 条角色覆写（合并优先级：主 → 角色备用 → 轨道备用 → 全局兜底，上限 4 跳）</span>
          `}
        </div>
      </div>
    `;
  }

  function renderTrackCard(tm, cfg) {
    const resolved = resolveEffectiveRoute(state, tm.key, 'worker-start');
    const primaryHealth = resolved.hops[0].health;
    const isEditingPrimary = state.editingPrimaryTrack === tm.key;
    const isAddingHop = state.addingHopTrack === tm.key;
    const primaryHint = getInlineSurfaceHint(cfg, cfg.worktreeMode);
    const agInfo = findAgent(cfg.agent);
    const primaryModels = agInfo ? agInfo.models : [];
    const primaryMod = findModel(cfg.agent, cfg.model);

    let statusPill = `<span class="tar-badge is-success">主路由就绪</span>`;
    if (resolved.decision === 'spilled_over' || resolved.decision === 'failover_prelaunch') {
      statusPill = `<span class="tar-badge is-warning">将切 备${resolved.selected.hopIndex}: ${resolved.selected.agent}</span>`;
    } else if (resolved.decision === 'degraded_all_cooled') {
      statusPill = `<span class="tar-badge is-danger">全冷却降级</span>`;
    } else if (resolved.decision === 'serialized_all_full' || resolved.decision === 'serialized_policy') {
      statusPill = `<span class="tar-badge is-warning">满载串行</span>`;
    }

    const inheritedGlobal = resolved.hops.filter((h) => h.sourceLayer === 'agent-policy');

    return `
      <div class="tar-track-card" data-testid="track-card-${tm.key}">
        <div class="tar-row-between">
          <div class="tar-row" style="gap:5px">
            <strong class="tar-section-title">${tm.title}</strong>
            <span class="tar-badge">${cfg.worktreeMode}</span>
          </div>
          ${statusPill}
        </div>

        <!-- Primary Route Summary or Inline Editor -->
        <div class="tar-track-primary">
          <div class="tar-row-between">
            <div class="tar-row-nowrap" style="min-width:0;flex:1">
              <span class="tar-hop-rank is-primary">主</span>
              <span class="tar-mono tar-truncate" title="${escapeHtml(cfg.agent + ' · ' + cfg.model + ' · ' + cfg.effort)}">
                <strong>${escapeHtml(cfg.agent)}</strong> · ${escapeHtml(cfg.model)} · ${escapeHtml(cfg.effort)}
              </span>
            </div>
            <button type="button" class="tar-btn is-xs is-ghost" data-action="toggle-edit-primary" data-track="${tm.key}" data-testid="edit-primary-${tm.key}">
              ${isEditingPrimary ? '完成' : '编辑'}
            </button>
          </div>
          ${primaryHealth.status !== 'eligible' ? `
            <span class="tar-xs ${primaryHealth.status === 'cap_full' ? 'tar-inline-note is-warning' : 'tar-inline-note is-danger'}">
              主路由状态：${escapeHtml(primaryHealth.label)}
            </span>
          ` : ''}
          ${primaryHint && !isEditingPrimary ? `
            <span class="tar-inline-note ${primaryHint.tone === 'warning' ? 'is-warning' : ''}">${escapeHtml(primaryHint.text)}</span>
          ` : ''}

          ${isEditingPrimary ? `
            <div class="tar-col" style="gap:6px;margin-top:4px;padding-top:6px;border-top:1px dashed var(--tar-border)">
              <div class="tar-grid-2">
                <div class="tar-field">
                  <label class="tar-label">主 Agent</label>
                  <select class="tar-select" data-primary-field="agent" data-track="${tm.key}">
                    ${AGENT_CATALOG.map((a) => `<option value="${a.id}" ${a.id === cfg.agent ? 'selected' : ''}>${a.name} (${a.id})</option>`).join('')}
                  </select>
                </div>
                <div class="tar-field">
                  <label class="tar-label">Model</label>
                  <select class="tar-select" data-primary-field="model" data-track="${tm.key}">
                    <option value="auto" ${cfg.model === 'auto' ? 'selected' : ''}>auto</option>
                    ${primaryModels.map((m) => `<option value="${m.id}" ${m.id === cfg.model ? 'selected' : ''}>${escapeHtml(m.label)}</option>`).join('')}
                  </select>
                </div>
              </div>
              <div class="tar-grid-2">
                <div class="tar-field">
                  <label class="tar-label">Effort</label>
                  <select class="tar-select" data-primary-field="effort" data-track="${tm.key}">
                    <option value="auto" ${cfg.effort === 'auto' ? 'selected' : ''}>auto</option>
                    ${(primaryMod?.efforts || []).map((ef) => `<option value="${ef.value}" ${ef.value === cfg.effort ? 'selected' : ''}>${ef.label}</option>`).join('')}
                    ${(primaryMod?.chatEfforts || []).map((ce) => `<option value="${ce.value}" ${ce.value === cfg.effort ? 'selected' : ''}>${ce.label} (Chat-only)</option>`).join('')}
                  </select>
                </div>
                <div class="tar-field">
                  <label class="tar-label">Isolation</label>
                  <select class="tar-select" data-primary-field="worktreeMode" data-track="${tm.key}">
                    <option value="current" ${cfg.worktreeMode === 'current' ? 'selected' : ''}>current</option>
                    <option value="new-child" ${cfg.worktreeMode === 'new-child' ? 'selected' : ''}>new-child</option>
                  </select>
                </div>
              </div>
              ${primaryHint ? `<span class="tar-inline-note ${primaryHint.tone === 'warning' ? 'is-warning' : ''}">${escapeHtml(primaryHint.text)}</span>` : ''}
            </div>
          ` : ''}
        </div>

        <!-- Ordered Fallback Chain (1..3) -->
        <div class="tar-hop-list" data-testid="track-fallbacks-${tm.key}">
          ${cfg.fallbacks.length === 0 ? `
            <span class="tar-xs tar-muted">未配置轨道备用项（仍会继承 Agent 全局兜底）</span>
          ` : cfg.fallbacks.map((hop, idx) => {
            const hHealth = evaluateHopHealth(state, hop);
            const hHint = getInlineSurfaceHint(hop, cfg.worktreeMode);
            const isEditing = state.editingHop && state.editingHop.trackKey === tm.key && state.editingHop.hopIndex === idx;
            const rowCls = isEditing
              ? 'is-editing'
              : (hHealth.status === 'cooled_agent' || hHealth.status === 'cooled_model')
                ? 'is-cooled'
                : hHealth.status === 'cap_full' ? 'is-full' : '';

            return `
              <div class="tar-hop-row ${rowCls}" data-testid="hop-${tm.key}-${idx}">
                <div class="tar-row-between" style="flex-wrap:nowrap">
                  <div class="tar-row-nowrap" style="min-width:0;flex:1">
                    <span class="tar-hop-rank">备${idx + 1}</span>
                    <strong class="tar-mono tar-truncate">${escapeHtml(hop.agent)}</strong>
                  </div>
                  <div class="tar-hop-actions">
                    <button type="button" class="tar-btn is-icon is-ghost" title="上移" ${idx === 0 ? 'disabled' : ''} data-action="move-hop" data-track="${tm.key}" data-index="${idx}" data-dir="-1">↑</button>
                    <button type="button" class="tar-btn is-icon is-ghost" title="下移" ${idx === cfg.fallbacks.length - 1 ? 'disabled' : ''} data-action="move-hop" data-track="${tm.key}" data-index="${idx}" data-dir="1">↓</button>
                    <button type="button" class="tar-btn is-icon is-ghost" title="编辑" data-action="edit-hop" data-track="${tm.key}" data-index="${idx}">✎</button>
                    <button type="button" class="tar-btn is-icon is-ghost" title="删除" data-action="remove-hop" data-track="${tm.key}" data-index="${idx}">×</button>
                  </div>
                </div>
                <div class="tar-row-between" style="gap:4px">
                  <span class="tar-mono tar-xs tar-muted tar-truncate">${escapeHtml(hop.model)} · ${escapeHtml(hop.effort)}</span>
                  <span class="tar-badge ${hHealth.status === 'eligible' ? 'is-success' : hHealth.status === 'cap_full' ? 'is-warning' : 'is-danger'}">
                    ${escapeHtml(hHealth.label)}
                  </span>
                </div>
                ${hHint && !isEditing ? `<div class="tar-inline-note ${hHint.tone === 'warning' ? 'is-warning' : ''}">${escapeHtml(hHint.text)}</div>` : ''}
                ${isEditing ? `
                  <div class="tar-col" style="margin-top:4px;padding-top:5px;border-top:1px dashed var(--tar-border)">
                    ${renderHopEditorFields(state.hopDraft, 'edit-hop', cfg.worktreeMode)}
                    <div class="tar-row" style="justify-content:flex-end">
                      <button type="button" class="tar-btn is-xs is-outline" data-action="cancel-hop-edit">取消</button>
                      <button type="button" class="tar-btn is-xs is-primary" data-action="save-hop-edit">保存</button>
                    </div>
                  </div>
                ` : ''}
              </div>
            `;
          }).join('')}

          ${inheritedGlobal.length > 0 ? `
            <div class="tar-xs tar-muted" style="padding:2px 4px">
              + 继承全局兜底：${inheritedGlobal.map((g) => `<span class="tar-mono">${escapeHtml(g.agent)}/${escapeHtml(g.model)}</span>`).join(' → ')}（合成上限 4 跳）
            </div>
          ` : ''}

          ${isAddingHop ? `
            <div class="tar-hop-row is-editing" data-testid="add-hop-form-${tm.key}">
              <span class="tar-xs" style="font-weight:600">新增轨道备用项（最多 3 项）</span>
              ${renderHopEditorFields(state.hopDraft, 'add-hop', cfg.worktreeMode)}
              <div class="tar-row" style="justify-content:flex-end">
                <button type="button" class="tar-btn is-xs is-outline" data-action="cancel-add-hop">取消</button>
                <button type="button" class="tar-btn is-xs is-primary" data-action="confirm-add-hop" data-track="${tm.key}" data-testid="confirm-add-hop-${tm.key}">添加</button>
              </div>
            </div>
          ` : `
            <div>
              <button
                type="button"
                class="tar-btn is-xs is-outline"
                ${cfg.fallbacks.length >= 3 ? 'disabled' : ''}
                data-action="start-add-hop"
                data-track="${tm.key}"
                data-testid="add-hop-btn-${tm.key}"
              >
                + 添加备用（${cfg.fallbacks.length}/3）
              </button>
            </div>
          `}
        </div>
      </div>
    `;
  }

  function renderAgentPolicyRow(ag) {
    const policy = state.config.routing.agentPolicies[ag.id] || { maxConcurrent: null, fallbacks: [] };
    const stats = getAgentConcurrencyStats(state, ag.id);
    const agentCd = state.cooldowns[`agent:${ag.id}`];
    const expanded = state.expandedPolicyAgent === ag.id;
    const presets = [
      { val: null, label: '不限' },
      { val: 1, label: '1' },
      { val: 2, label: '2' },
      { val: 3, label: '3' },
      { val: 5, label: '5' },
    ];
    const effPolicy = policy.overflowPolicy || 'inherit';

    return `
      <div class="tar-agent-health-row ${agentCd ? 'is-cooled' : stats.isFull ? 'is-full' : ''}" data-testid="policy-agent-${ag.id}">
        <div class="tar-row-between" style="cursor:pointer" data-action="toggle-policy-agent" data-agent="${ag.id}">
          <div class="tar-row" style="gap:5px">
            <strong class="tar-mono">${ag.id}</strong>
            <span class="tar-badge ${agentCd ? 'is-danger' : stats.isFull ? 'is-warning' : 'is-info'}">
              ${stats.active}/${stats.cap === null ? '∞' : stats.cap}${stats.isFull ? ' 满载' : ''}
            </span>
            ${policy.overflowPolicy ? `<span class="tar-badge">${policy.overflowPolicy === 'serial' ? '串行' : '溢出'}</span>` : ''}
          </div>
          <span class="tar-xs tar-muted">兜底 ${(policy.fallbacks || []).length} · ${expanded ? '▾' : '▸'}</span>
        </div>

        <div class="tar-meter-track">
          <div class="tar-meter-fill ${agentCd ? 'is-cooled' : stats.isFull ? 'is-full' : ''}" style="width:${stats.pct}%"></div>
        </div>

        ${expanded ? `
          <div class="tar-col" style="gap:6px;padding-top:4px;border-top:1px dashed var(--tar-border)">
            <div class="tar-col" style="gap:3px">
              <span class="tar-label">Concurrency Cap（本机跨工作区并发上限）</span>
              <div class="tar-cap-pills">
                ${presets.map((p) => `
                  <button
                    type="button"
                    class="tar-cap-pill${policy.maxConcurrent === p.val ? ' is-active' : ''}"
                    data-action="set-agent-cap"
                    data-agent="${ag.id}"
                    data-cap="${p.val === null ? 'null' : p.val}"
                    data-testid="cap-${ag.id}-${p.val === null ? 'null' : p.val}"
                  >${p.label}</button>
                `).join('')}
              </div>
            </div>

            <div class="tar-col" style="gap:3px">
              <span class="tar-label">单 Agent 满并发覆写</span>
              <div class="tar-segmented is-3">
                <button type="button" class="tar-seg-btn${effPolicy === 'inherit' ? ' is-active' : ''}" data-action="set-agent-overflow" data-agent="${ag.id}" data-policy="inherit">继承全局</button>
                <button type="button" class="tar-seg-btn${effPolicy === 'spillover' ? ' is-active' : ''}" data-action="set-agent-overflow" data-agent="${ag.id}" data-policy="spillover">溢出分流</button>
                <button type="button" class="tar-seg-btn${effPolicy === 'serial' ? ' is-active' : ''}" data-action="set-agent-overflow" data-agent="${ag.id}" data-policy="serial">保守串行</button>
              </div>
            </div>

            <div class="tar-col" style="gap:4px">
              <div class="tar-row-between">
                <span class="tar-label">全局兜底映射（当该 Agent 故障时）</span>
                ${(policy.fallbacks || []).length < 3 ? `
                  <button type="button" class="tar-btn is-xs is-outline" data-action="start-add-policy-hop" data-agent="${ag.id}">+ 兜底</button>
                ` : ''}
              </div>
              ${(policy.fallbacks || []).length === 0 ? `
                <span class="tar-xs tar-muted">未设置全局兜底</span>
              ` : (policy.fallbacks || []).map((fb, i) => `
                <div class="tar-row-between tar-xs" style="padding:3px 6px;border:1px solid var(--tar-border);border-radius:4px">
                  <span class="tar-mono">${i + 1}. ${escapeHtml(fb.agent)} · ${escapeHtml(fb.model)}</span>
                  <button type="button" class="tar-btn is-icon is-ghost" data-action="remove-policy-hop" data-agent="${ag.id}" data-index="${i}">×</button>
                </div>
              `).join('')}

              ${state.addingPolicyHopAgent === ag.id ? `
                <div class="tar-hop-row is-editing">
                  ${renderHopEditorFields(state.hopDraft, 'add-policy-hop', 'current')}
                  <div class="tar-row" style="justify-content:flex-end">
                    <button type="button" class="tar-btn is-xs is-outline" data-action="cancel-add-policy-hop">取消</button>
                    <button type="button" class="tar-btn is-xs is-primary" data-action="confirm-add-policy-hop" data-agent="${ag.id}">保存</button>
                  </div>
                </div>
              ` : ''}
            </div>

            <div class="tar-row-between" style="padding-top:2px">
              <span class="tar-xs tar-muted">冷却操作同步至态势页</span>
              ${agentCd ? `
                <button type="button" class="tar-btn is-xs is-success-soft" data-action="clear-cooldown" data-key="agent:${ag.id}">立即恢复 ${ag.id}</button>
              ` : `
                <button type="button" class="tar-btn is-xs is-danger-soft" data-action="open-break-for-agent" data-agent="${ag.id}">手动熔断…</button>
              `}
            </div>
          </div>
        ` : ''}
      </div>
    `;
  }

  function renderStatusView() {
    const activeCooldowns = getActiveCooldownEntries(state);
    const countWaiting = Boolean(state.config.routing.concurrency.countWaitingAsActive);
    const bs = state.breakSheet;
    const bsAgent = findAgent(bs.agent) || AGENT_CATALOG[0];

    return `
      <div class="tar-section" data-testid="view-status">
        <!-- 1. Dual-Granularity Cooldown Control Card -->
        <div class="tar-card tar-card-tight" id="cooldown-section" data-testid="status-cooldown-card">
          <div class="tar-row-between">
            <div class="tar-row" style="gap:5px">
              <strong class="tar-section-title">冷却熔断（Agent Cooldown）</strong>
              <span class="tar-badge ${activeCooldowns.length > 0 ? 'is-danger' : 'is-success'}">${activeCooldowns.length} 活跃</span>
            </div>
            <div class="tar-row" style="gap:4px">
              ${activeCooldowns.length >= 2 && !state.confirmClearAllCooldowns ? `
                <button type="button" class="tar-btn is-xs is-outline" data-action="ask-clear-all-cooldowns">全部恢复</button>
              ` : ''}
              <button type="button" class="tar-btn is-xs is-danger-soft" data-action="toggle-break-sheet" data-testid="open-manual-break-btn">
                ${bs.open ? '收起' : '+ 手动熔断'}
              </button>
            </div>
          </div>

          ${state.confirmClearAllCooldowns ? `
            <div class="tar-banner is-warning" data-testid="confirm-clear-all-banner">
              <span class="tar-banner-title">确认全部恢复（${activeCooldowns.length} 项）？</span>
              <span class="tar-xs">将清空所有冷却熔断并归零连续退避计数，路由即刻恢复。</span>
              <div class="tar-row">
                <button type="button" class="tar-btn is-xs is-primary" data-action="confirm-clear-all-cooldowns">确认全部恢复</button>
                <button type="button" class="tar-btn is-xs is-outline" data-action="cancel-clear-all-cooldowns">取消</button>
              </div>
            </div>
          ` : ''}

          <!-- Anti-Misclick Inline Manual Break Sheet -->
          ${bs.open ? `
            <div class="tar-break-sheet" data-testid="manual-break-sheet">
              <strong class="tar-xs" style="color:var(--tar-danger-text)">手动熔断确认（防误触两步操作）</strong>
              <div class="tar-grid-2">
                <div class="tar-field">
                  <label class="tar-label">目标 Agent</label>
                  <select class="tar-select" data-break-field="agent" data-testid="break-agent-select">
                    ${AGENT_CATALOG.map((a) => `<option value="${a.id}" ${a.id === bs.agent ? 'selected' : ''}>${a.name} (${a.id})</option>`).join('')}
                  </select>
                </div>
                <div class="tar-field">
                  <label class="tar-label">熔断粒度</label>
                  <select class="tar-select" data-break-field="scope" data-testid="break-scope-select">
                    <option value="agent" ${bs.scope === 'agent' ? 'selected' : ''}>整 Agent（默认）</option>
                    <option value="model" ${bs.scope === 'model' ? 'selected' : ''}>仅单个模型</option>
                  </select>
                </div>
              </div>
              ${bs.scope === 'model' ? `
                <div class="tar-field">
                  <label class="tar-label">目标模型（仅隔离该模型）</label>
                  <select class="tar-select" data-break-field="model" data-testid="break-model-select">
                    ${bsAgent.models.map((m) => `<option value="${m.id}" ${m.id === bs.model ? 'selected' : ''}>${escapeHtml(m.label)}</option>`).join('')}
                  </select>
                </div>
              ` : ''}
              <div class="tar-col" style="gap:3px">
                <span class="tar-label">冷却时长预设</span>
                <div class="tar-cap-pills">
                  ${[
                    { id: '15m', label: '15m' },
                    { id: '30m', label: '30m 默认' },
                    { id: '60m', label: '1h' },
                    { id: 'manual', label: '直至手动恢复' },
                  ].map((p) => `
                    <button type="button" class="tar-cap-pill${bs.preset === p.id ? ' is-active' : ''}" data-action="set-break-preset" data-preset="${p.id}">${p.label}</button>
                  `).join('')}
                </div>
              </div>
              <div class="tar-row" style="justify-content:flex-end">
                <button type="button" class="tar-btn is-xs is-outline" data-action="toggle-break-sheet">取消</button>
                <button type="button" class="tar-btn is-xs is-danger" data-action="confirm-manual-break" data-testid="confirm-manual-break-btn">确认熔断</button>
              </div>
            </div>
          ` : ''}

          ${activeCooldowns.length === 0 ? `
            <span class="tar-xs tar-muted">当前无活跃冷却熔断。所有已安装 Agent 与模型均正常参与选路。</span>
          ` : `
            <div class="tar-col" style="gap:6px">
              ${activeCooldowns.map((cd) => {
                const isAgentScope = cd.scope === 'agent';
                const rem = cd.expiresAt === null ? null : Math.max(0, cd.expiresAt - Date.now());
                return `
                  <div class="tar-cooldown-card ${isAgentScope ? 'is-agent-scope' : 'is-model-scope'}" data-testid="cooldown-item-${cd.key}">
                    <div class="tar-row-between">
                      <div class="tar-row" style="gap:4px">
                        <span class="tar-badge ${isAgentScope ? 'is-danger' : 'is-warning'}">
                          ${isAgentScope ? '整 Agent 冷却' : '单模型冷却'}
                        </span>
                        <strong class="tar-mono">${escapeHtml(isAgentScope ? cd.agent : cd.agent + ' / ' + cd.model)}</strong>
                      </div>
                      <span class="tar-countdown" data-countdown-key="${escapeHtml(cd.key)}">${escapeHtml(formatDurationMs(rem))}</span>
                    </div>
                    <span class="tar-xs">${escapeHtml(cd.message)}</span>
                    <div class="tar-row-between">
                      <span class="tar-xs tar-muted">
                        ${escapeHtml(REASON_LABELS[cd.reasonKind] || cd.reasonKind)} · ${isAgentScope ? '覆盖全部模型' : '其他模型仍可用'}
                      </span>
                      <button type="button" class="tar-btn is-xs is-success-soft" data-action="clear-cooldown" data-key="${escapeHtml(cd.key)}" data-testid="recover-btn-${cd.key}">
                        立即恢复
                      </button>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          `}
        </div>

        <!-- 2. Real-Time Cross-Workspace Concurrency Watermarks -->
        <div class="tar-card tar-card-tight" id="concurrency-section" data-testid="status-concurrency-card">
          <div class="tar-row-between">
            <strong class="tar-section-title">本机跨工作区实时并发水位</strong>
            <span class="tar-xs tar-muted">零 WSL 唤醒</span>
          </div>

          <div class="tar-col" style="gap:5px">
            ${AGENT_CATALOG.map((ag) => {
              const stats = getAgentConcurrencyStats(state, ag.id);
              const agentCd = state.cooldowns[`agent:${ag.id}`];
              return `
                <div class="tar-agent-health-row ${agentCd ? 'is-cooled' : stats.isFull ? 'is-full' : ''}" data-testid="watermark-${ag.id}">
                  <div class="tar-row-between">
                    <div class="tar-row" style="gap:5px">
                      <strong class="tar-mono">${ag.id}</strong>
                      <span class="tar-badge ${agentCd ? 'is-danger' : stats.isFull ? 'is-warning' : 'is-info'}">
                        ${stats.active}/${stats.cap === null ? '不限' : stats.cap}${stats.isFull ? ' 满载' : ''}
                      </span>
                    </div>
                    <div class="tar-row" style="gap:3px">
                      <button type="button" class="tar-btn is-icon is-outline" title="模拟完成 1 个任务" ${stats.working <= 0 ? 'disabled' : ''} data-action="sim-load" data-agent="${ag.id}" data-delta="-1">−</button>
                      <button type="button" class="tar-btn is-icon is-outline" title="模拟新增 1 个活跃任务" data-action="sim-load" data-agent="${ag.id}" data-delta="1">+</button>
                      ${agentCd ? `
                        <button type="button" class="tar-btn is-xs is-success-soft" data-action="clear-cooldown" data-key="agent:${ag.id}">恢复</button>
                      ` : `
                        <button type="button" class="tar-btn is-xs is-danger-soft" data-action="open-break-for-agent" data-agent="${ag.id}">熔断</button>
                      `}
                    </div>
                  </div>
                  <div class="tar-meter-track">
                    <div class="tar-meter-fill ${agentCd ? 'is-cooled' : stats.isFull ? 'is-full' : ''}" style="width:${stats.pct}%"></div>
                  </div>
                  <span class="tar-xs tar-muted">
                    working: ${stats.working} · starting: ${stats.starting} · waiting: ${stats.waiting} (${countWaiting ? '已计入' : '不计入'})
                  </span>
                </div>
              `;
            }).join('')}
          </div>

          ${state.omittedHostIds.length > 0 ? `
            <span class="tar-xs tar-muted">已透明排除远端主机：<code class="tar-mono">${state.omittedHostIds.join(', ')}</code>（不混入本地并发上限）</span>
          ` : ''}
        </div>

        <!-- 3. Active Workers & Sessions -->
        <div class="tar-card tar-card-tight" data-testid="status-workers-card">
          <div class="tar-row-between">
            <strong class="tar-section-title">活跃会话与受监管 Workers（${state.workers.length}）</strong>
            <span class="tar-xs tar-muted">只读态势</span>
          </div>
          ${state.workers.length === 0 ? `
            <span class="tar-xs tar-muted">当前无正在运行的会话。</span>
          ` : `
            <div class="tar-list">
              ${state.workers.map((w) => `
                <div class="tar-list-item">
                  <div class="tar-row-between">
                    <strong class="tar-truncate">${escapeHtml(w.title)}</strong>
                    <span class="tar-badge is-info">${escapeHtml(w.state)}</span>
                  </div>
                  <div class="tar-row-between">
                    <span class="tar-mono tar-xs tar-muted">${escapeHtml(w.agent)} · ${escapeHtml(w.model)} · ${w.age}</span>
                    ${w.failoverTag ? `<span class="tar-badge is-warning">${escapeHtml(w.failoverTag)}</span>` : ''}
                  </div>
                </div>
              `).join('')}
            </div>
          `}
        </div>
      </div>
    `;
  }

  function renderRosterView() {
    const selectedRole = ROLES.find((r) => r.key === state.selectedRoleKey) || ROLES[0];
    const resolved = resolveEffectiveRoute(state, selectedRole, 'quick-dispatch');
    const primary = resolved.hops[0];

    return `
      <div class="tar-section" data-testid="view-roster">
        <!-- Dispatch Feedback Banner (Honest Failover / All-Full / All-Cooled / Uncertain Hard-Stop) -->
        ${renderDispatchFeedbackBanner(selectedRole)}

        <!-- Compact Role List -->
        <div class="tar-list" data-testid="roster-list">
          ${ROLES.map((r) => {
            const isSel = r.key === selectedRole.key;
            const rRes = resolveEffectiveRoute(state, r, 'quick-dispatch');
            const eff = rRes.selected;
            const badgeTone = rRes.decision === 'primary' ? 'is-success' : rRes.decision === 'degraded_all_cooled' ? 'is-danger' : 'is-warning';
            const routeText = rRes.decision === 'primary'
              ? `${eff.agent}`
              : rRes.decision === 'degraded_all_cooled'
                ? '全冷却'
                : `→ ${eff.agent}`;
            return `
              <div class="tar-list-item${isSel ? ' is-selected' : ''}" data-action="select-role" data-role="${r.key}" data-testid="role-item-${r.key}">
                <div class="tar-row-between">
                  <div class="tar-row" style="gap:4px">
                    <strong>${escapeHtml(r.name)}</strong>
                    <span class="tar-badge is-info">${r.layer}</span>
                  </div>
                  <span class="tar-badge ${badgeTone}">${r.track} · ${escapeHtml(routeText)}</span>
                </div>
                <span class="tar-xs tar-muted">${escapeHtml(r.description)}</span>
              </div>
            `;
          }).join('')}
        </div>

        <!-- Selected Role Quick Dispatch & Confirm Dispatch Card -->
        <div class="tar-card tar-card-tight" data-testid="roster-dispatch-card">
          <div class="tar-row-between">
            <strong class="tar-section-title">${escapeHtml(selectedRole.name)} · 本机独立派发</strong>
            <span class="tar-badge">${resolved.hops.length} 候选跳</span>
          </div>

          <!-- Effective Route Preview -->
          <div class="tar-inline-note ${resolved.decision === 'degraded_all_cooled' ? 'is-danger' : resolved.decision !== 'primary' ? 'is-warning' : ''}">
            ${resolved.decision === 'primary'
              ? `将按主路由启动：${primary.agent} · ${primary.model} (${primary.effort})`
              : resolved.decision === 'spilled_over' || resolved.decision === 'failover_prelaunch'
                ? `主路由 ${primary.agent}（${primary.health.label}）→ 将自动切至 备${resolved.selected.hopIndex} ${resolved.selected.agent} · ${resolved.selected.model}`
                : resolved.decision === 'serialized_all_full'
                  ? `全部候选并发已满，点击派发将提示「等待空闲」或「强行派发」`
                  : resolved.decision === 'degraded_all_cooled'
                    ? `全部候选冷却中（严禁自动盲派），需手动确认或恢复冷却`
                    : `主路由满载且策略为保守串行`}
          </div>

          <div class="tar-field">
            <label class="tar-label">任务描述</label>
            <textarea class="tar-textarea" data-action="input-quick-task" data-testid="quick-task-input">${escapeHtml(state.quickTaskInput)}</textarea>
          </div>

          <!-- Quick Dispatch Failure Simulation Switcher (for verifying #96 point 4) -->
          <div class="tar-col" style="gap:3px">
            <span class="tar-label">派发结果模拟（验证不同异常态反馈）</span>
            <div class="tar-segmented is-3" data-testid="dispatch-sim-mode">
              <button type="button" class="tar-seg-btn${state.quickSimMode === 'auto' ? ' is-active' : ''}" data-action="set-sim-mode" data-mode="auto">按实时状态</button>
              <button type="button" class="tar-seg-btn${state.quickSimMode === 'prelaunch_fail' ? ' is-active' : ''}" data-action="set-sim-mode" data-mode="prelaunch_fail">pre-launch 失败</button>
              <button type="button" class="tar-seg-btn${state.quickSimMode === 'uncertain' ? ' is-active' : ''}" data-action="set-sim-mode" data-mode="uncertain">uncertain 阻断</button>
            </div>
          </div>

          <div class="tar-row" style="gap:6px">
            <button type="button" class="tar-btn is-primary" style="flex:1" data-action="quick-dispatch" data-testid="quick-dispatch-btn">
              Quick Dispatch
            </button>
            <button type="button" class="tar-btn is-outline" style="flex:1" data-action="open-confirm-drawer" data-testid="open-confirm-drawer-btn">
              Confirm Dispatch…
            </button>
          </div>
        </div>
      </div>
    `;
  }

  function renderDispatchFeedbackBanner(role) {
    const fb = state.dispatchFeedback;
    if (!fb) return '';

    if (fb.kind === 'uncertain') {
      return `
        <div class="tar-banner is-danger" role="alert" data-testid="dispatch-uncertain-banner">
          <div class="tar-row-between" style="flex-wrap:nowrap;align-items:flex-start">
            <span class="tar-banner-title">派发结果未知（uncertain）— 已停止自动重派</span>
            <button type="button" class="tar-btn is-xs is-ghost" style="flex-shrink:0" data-action="dismiss-feedback">关闭</button>
          </div>
          <span class="tar-xs">错误码：<code class="tar-mono">${escapeHtml(fb.errorCode)}</code>（目标 ${escapeHtml(fb.targetAgent)}/${escapeHtml(fb.targetModel)}）</span>
          <span class="tar-xs">${escapeHtml(fb.detail)}</span>
          <div class="tar-row" style="gap:4px">
            <span class="tar-badge is-danger">禁止自动切备用</span>
            <span class="tar-badge is-danger">禁止写入冷却</span>
          </div>
          <div class="tar-row" style="gap:5px;margin-top:2px">
            <button type="button" class="tar-btn is-xs is-outline" data-action="set-view" data-view="status">检查活跃会话</button>
            <button type="button" class="tar-btn is-xs is-primary" data-action="open-confirm-drawer">手动确认后重试</button>
          </div>
        </div>
      `;
    }

    if (fb.kind === 'failover') {
      const adj = fb.toHop.fidelity.adjustments || [];
      return `
        <div class="tar-banner is-warning" role="status" data-testid="dispatch-failover-banner">
          <div class="tar-row-between">
            <span class="tar-banner-title">已自动切换备用：${escapeHtml(fb.fromAgent)} → ${escapeHtml(fb.toHop.agent)}</span>
            <button type="button" class="tar-btn is-xs is-ghost" data-action="dismiss-feedback">关闭</button>
          </div>
          <div class="tar-row" style="gap:4px">
            <span class="tar-badge is-warning">原因：${escapeHtml(fb.reasonBadge)}</span>
            <span class="tar-badge is-info">${escapeHtml(fb.toHop.model)} · ${escapeHtml(fb.toHop.effort)}</span>
          </div>
          <span class="tar-xs">${escapeHtml(fb.reasonDetail)}</span>
          ${adj.length > 0 ? `
            <span class="tar-xs">Surface 保真：${escapeHtml(adj[0].actionHint)}</span>
          ` : ''}
          <div class="tar-row" style="gap:5px">
            <button type="button" class="tar-btn is-xs is-outline" data-action="set-view" data-view="status">查看态势与水位</button>
          </div>
        </div>
      `;
    }

    if (fb.kind === 'all_cooled') {
      return `
        <div class="tar-banner is-danger" role="alert" data-testid="dispatch-all-cooled-banner">
          <div class="tar-row-between">
            <span class="tar-banner-title">全部候选冷却中 — 严禁自动盲派</span>
            <button type="button" class="tar-btn is-xs is-ghost" data-action="dismiss-feedback">关闭</button>
          </div>
          <span class="tar-xs">最早解锁候选：<strong class="tar-mono">${escapeHtml(fb.earliestHop.agent)}</strong>（剩余 ${escapeHtml(formatDurationMs(fb.remainingMs))}）</span>
          <span class="tar-xs">跳过明细：${escapeHtml(fb.skipReasons.join('；'))}</span>
          <div class="tar-row" style="gap:5px">
            <button type="button" class="tar-btn is-xs is-success-soft" data-action="clear-cooldown" data-key="${escapeHtml(fb.earliestHop.health.entry.key)}">立即恢复 ${escapeHtml(fb.earliestHop.agent)}</button>
            <button type="button" class="tar-btn is-xs is-outline" data-action="open-confirm-drawer">打开抽屉手动选路</button>
          </div>
        </div>
      `;
    }

    if (fb.kind === 'all_full' || fb.kind === 'serial_policy') {
      return `
        <div class="tar-banner is-warning" role="status" data-testid="dispatch-all-full-banner">
          <div class="tar-row-between">
            <span class="tar-banner-title">${fb.kind === 'all_full' ? '全部候选并发已满' : '主路由满载（保守串行）'}</span>
            <button type="button" class="tar-btn is-xs is-ghost" data-action="dismiss-feedback">关闭</button>
          </div>
          <span class="tar-xs">${escapeHtml(fb.skipReasons.join('；'))}</span>
          <div class="tar-row" style="gap:5px">
            <button type="button" class="tar-btn is-xs is-primary" data-action="dismiss-feedback">等待空闲（推荐）</button>
            <button type="button" class="tar-btn is-xs is-outline" data-action="force-quick-dispatch">强行派发（无视上限）</button>
          </div>
        </div>
      `;
    }

    return `
      <div class="tar-banner is-success" role="status" data-testid="dispatch-success-banner">
        <div class="tar-row-between">
          <span class="tar-banner-title">已启动独立会话：${escapeHtml(fb.toHop.agent)} · ${escapeHtml(fb.toHop.model)}</span>
          <button type="button" class="tar-btn is-xs is-ghost" data-action="dismiss-feedback">关闭</button>
        </div>
        <span class="tar-xs">角色：${escapeHtml(fb.roleName)}${fb.forced ? '（用户确认无视并发上限强行派发）' : '（主路由健康命中）'}</span>
      </div>
    `;
  }

  function renderSkillsView() {
    return `
      <div class="tar-section" data-testid="view-skills">
        <div class="tar-card tar-card-tight">
          <div class="tar-row-between">
            <div class="tar-col" style="gap:1px">
              <strong class="tar-section-title">共享技能投影（v0.5 瘦身版）</strong>
              <span class="tar-xs tar-muted">就绪 ${state.skillIssues > 0 ? '1/2 · 待处理 ' + state.skillIssues : '2/2 · 全部同步'}</span>
            </div>
            <button type="button" class="tar-btn is-xs is-primary" data-action="toggle-skill-issue" data-testid="toggle-skill-issue-btn">
              ${state.skillIssues > 0 ? '一键修复同步' : '模拟投影冲突 (P1)'}
            </button>
          </div>

          <div class="tar-col" style="gap:5px">
            <div class="tar-track-primary">
              <div class="tar-row-between">
                <strong class="tar-mono">/team-router</strong>
                <span class="tar-badge ${state.skillIssues > 0 ? 'is-warning' : 'is-success'}">${state.skillIssues > 0 ? 'conflict' : 'synced'}</span>
              </div>
              <span class="tar-xs tar-muted">Coordinator 多角色编排入口 · ~/.agents/skills/team-router</span>
            </div>
            <div class="tar-track-primary">
              <div class="tar-row-between">
                <strong class="tar-mono">/team-role</strong>
                <span class="tar-badge is-success">synced</span>
              </div>
              <span class="tar-xs tar-muted">单角色快速咨询与单 Worker 轻量委派</span>
            </div>
            <div class="tar-track-primary">
              <div class="tar-row-between">
                <strong class="tar-mono">/skillopt-review</strong>
                <span class="tar-badge">retired (#93)</span>
              </div>
              <span class="tar-xs tar-muted">已按 #93 哈希安全退役清理托管软链（未来独立插件承载）</span>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function renderConfirmDrawer() {
    const dr = state.drawer;
    if (!dr.open) return '';

    const role = ROLES.find((r) => r.key === dr.roleKey) || ROLES[0];
    const resolved = resolveEffectiveRoute(state, role, 'quick-dispatch');
    const selectedAg = findAgent(dr.agent) || AGENT_CATALOG[0];
    const selectedMod = findModel(dr.agent, dr.model);
    const fidelity = evaluateRouteFidelity(
      { agent: dr.agent, model: dr.model, effort: dr.effort },
      { executionPath: 'quick-dispatch', workspaceIsolation: dr.workspaceIsolation },
    );
    const manualAg = findAgent(dr.manualCooldownAgent) || AGENT_CATALOG[0];

    return `
      <div class="tar-drawer-backdrop" role="dialog" aria-modal="true" data-testid="confirm-dispatch-drawer">
        <div class="tar-drawer">
          <div class="tar-drawer-header">
            <div class="tar-col" style="gap:1px;min-width:0">
              <strong class="tar-section-title tar-truncate">Confirm Dispatch · 选路确认</strong>
              <span class="tar-xs tar-muted tar-truncate">${escapeHtml(role.name)} (${escapeHtml(role.key)})</span>
            </div>
            <button type="button" class="tar-btn is-xs is-ghost" data-action="close-drawer" data-testid="close-drawer-btn">关闭</button>
          </div>

          <div class="tar-drawer-body">
            <!-- Compiled Fallback Chain Picker -->
            <div class="tar-col" style="gap:4px" data-testid="drawer-candidate-list">
              <div class="tar-row-between">
                <span class="tar-label">备用链候选快选（点选即填充下方参数）</span>
                <span class="tar-xs tar-muted">${resolved.hops.length} 跳</span>
              </div>
              ${resolved.hops.map((hop) => {
                const isSelected = dr.selectedHopIndex === hop.hopIndex && dr.agent === hop.agent && dr.model === hop.model;
                const isBlocked = hop.health.status !== 'eligible';
                const badgeTone = hop.health.status === 'eligible'
                  ? 'is-success'
                  : hop.health.status === 'cap_full' ? 'is-warning' : 'is-danger';
                return `
                  <button
                    type="button"
                    class="tar-candidate-btn${isSelected ? ' is-selected' : ''}${isBlocked ? ' is-blocked' : ''}"
                    data-action="pick-drawer-hop"
                    data-hop-index="${hop.hopIndex}"
                    data-testid="drawer-hop-${hop.hopIndex}"
                  >
                    <div class="tar-row-between">
                      <div class="tar-row-nowrap" style="min-width:0;flex:1">
                        <span class="tar-hop-rank ${hop.hopIndex === 0 ? 'is-primary' : ''}">${hop.hopIndex === 0 ? '主' : '备' + hop.hopIndex}</span>
                        <strong class="tar-mono tar-truncate">${escapeHtml(hop.agent)} · ${escapeHtml(hop.model)}</strong>
                      </div>
                      <span class="tar-badge ${badgeTone}">${escapeHtml(hop.health.label)}</span>
                    </div>
                    <div class="tar-row-between tar-xs tar-muted">
                      <span>effort: ${escapeHtml(hop.effort)} · 来源: ${escapeHtml(hop.sourceLayer)}</span>
                      ${hop.hopIndex === resolved.selected.hopIndex && !isBlocked ? '<span style="color:var(--tar-success-text);font-weight:600">推荐</span>' : ''}
                    </div>
                  </button>
                `;
              }).join('')}
            </div>

            <!-- Manual Override Controls -->
            <div class="tar-grid-2">
              <div class="tar-field">
                <label class="tar-label">Agent（可覆盖）</label>
                <select class="tar-select" data-drawer-field="agent" data-testid="drawer-agent-select">
                  ${AGENT_CATALOG.map((a) => `<option value="${a.id}" ${a.id === dr.agent ? 'selected' : ''}>${a.name} (${a.id})</option>`).join('')}
                </select>
              </div>
              <div class="tar-field">
                <label class="tar-label">Model</label>
                <select class="tar-select" data-drawer-field="model" data-testid="drawer-model-select">
                  <option value="auto" ${dr.model === 'auto' ? 'selected' : ''}>auto</option>
                  ${selectedAg.models.map((m) => `<option value="${m.id}" ${m.id === dr.model ? 'selected' : ''}>${escapeHtml(m.label)}</option>`).join('')}
                </select>
              </div>
            </div>

            <div class="tar-grid-2">
              <div class="tar-field">
                <label class="tar-label">Effort</label>
                <select class="tar-select" data-drawer-field="effort" data-testid="drawer-effort-select">
                  <option value="auto" ${dr.effort === 'auto' ? 'selected' : ''}>auto</option>
                  ${(selectedMod?.efforts || []).map((ef) => `<option value="${ef.value}" ${ef.value === dr.effort ? 'selected' : ''}>${ef.label}</option>`).join('')}
                  ${(selectedMod?.chatEfforts || []).map((ce) => `<option value="${ce.value}" ${ce.value === dr.effort ? 'selected' : ''}>${ce.label} (Chat-only)</option>`).join('')}
                </select>
              </div>
              <div class="tar-field">
                <label class="tar-label">Surface / Isolation</label>
                <select class="tar-select" data-drawer-field="surface">
                  <option value="auto" ${dr.surface === 'auto' ? 'selected' : ''}>auto（自动保真）</option>
                  <option value="chat" ${dr.surface === 'chat' ? 'selected' : ''}>chat（全保真）</option>
                  <option value="terminal" ${dr.surface === 'terminal' ? 'selected' : ''}>terminal</option>
                </select>
              </div>
            </div>

            ${fidelity.adjustments.length > 0 ? `
              <div class="tar-banner is-info tar-xs" data-testid="drawer-fidelity-banner">
                <span class="tar-banner-title">Q3=B Surface 保真提示</span>
                ${fidelity.adjustments.map((a) => `<span>• ${escapeHtml(a.actionHint)}</span>`).join('')}
              </div>
            ` : ''}

            <!-- Inline Manual Cooldown Report Strip inside Drawer -->
            <div class="tar-card tar-card-tight" style="background:var(--tar-card)" data-testid="drawer-manual-cooldown">
              <button type="button" class="tar-disclosure-btn" style="border:none;padding:0;background:transparent" data-action="toggle-drawer-cooldown">
                <span class="tar-xs" style="font-weight:600;color:var(--tar-danger-text)">主 Agent 异常？顺手手动上报冷却</span>
                <span class="tar-muted">${dr.manualCooldownOpen ? '▾' : '▸'}</span>
              </button>
              ${dr.manualCooldownOpen ? `
                <div class="tar-col" style="gap:5px;padding-top:4px">
                  <div class="tar-grid-2">
                    <div class="tar-field">
                      <label class="tar-label">故障 Agent</label>
                      <select class="tar-select" data-drawer-field="manualCooldownAgent">
                        ${AGENT_CATALOG.map((a) => `<option value="${a.id}" ${a.id === dr.manualCooldownAgent ? 'selected' : ''}>${a.id}</option>`).join('')}
                      </select>
                    </div>
                    <div class="tar-field">
                      <label class="tar-label">粒度</label>
                      <select class="tar-select" data-drawer-field="manualCooldownScope">
                        <option value="agent" ${dr.manualCooldownScope === 'agent' ? 'selected' : ''}>整 Agent</option>
                        <option value="model" ${dr.manualCooldownScope === 'model' ? 'selected' : ''}>仅单模型</option>
                      </select>
                    </div>
                  </div>
                  ${dr.manualCooldownScope === 'model' ? `
                    <select class="tar-select" data-drawer-field="manualCooldownModel">
                      ${manualAg.models.map((m) => `<option value="${m.id}" ${m.id === dr.manualCooldownModel ? 'selected' : ''}>${escapeHtml(m.label)}</option>`).join('')}
                    </select>
                  ` : ''}
                  <div class="tar-row-between">
                    <div class="tar-cap-pills">
                      ${['15m', '30m', '60m', 'manual'].map((p) => `
                        <button type="button" class="tar-cap-pill${dr.manualCooldownPreset === p ? ' is-active' : ''}" data-action="set-drawer-cd-preset" data-preset="${p}">${p === 'manual' ? '手动' : p}</button>
                      `).join('')}
                    </div>
                    <button type="button" class="tar-btn is-xs is-danger" data-action="submit-drawer-cooldown" data-testid="drawer-submit-cooldown-btn">上报冷却</button>
                  </div>
                </div>
              ` : ''}
            </div>
          </div>

          <div class="tar-drawer-footer">
            <button type="button" class="tar-btn is-xs is-outline" data-action="close-drawer">取消</button>
            <button type="button" class="tar-btn is-xs is-primary" data-action="submit-drawer" data-testid="drawer-submit-btn">
              确认启动（${escapeHtml(dr.agent)}）
            </button>
          </div>
        </div>
      </div>
    `;
  }

  function renderStatusBar(statusBar) {
    return `
      <footer class="orca-statusbar" data-testid="orca-statusbar">
        <button
          type="button"
          class="orca-status-item ${statusBar.tone}"
          data-action="click-statusbar"
          data-testid="statusbar-tar-item"
          title="${escapeHtml(statusBar.reason)}（点击跳转 ${statusBar.targetView}）"
        >
          <span>${escapeHtml(statusBar.label)}</span>
        </button>
        <span class="orca-status-right">${statusBar.priority} · ${state.paneWidth}px</span>
      </footer>
    `;
  }

  function renderInspector(statusBar) {
    if (!state.showInspector) return '';
    const role = ROLES.find((r) => r.key === state.selectedRoleKey) || ROLES[0];
    const resolved = resolveEffectiveRoute(state, role, 'worker-start');
    const activeCooldowns = getActiveCooldownEntries(state);

    let bodyHtml = '';
    if (state.inspectorTab === 'chain') {
      const payload = {
        role: role.key,
        track: resolved.trackKey,
        decision: resolved.decision,
        selectedHopIndex: resolved.selected.hopIndex,
        statusBarPriority: statusBar.priority,
        compiledHops: resolved.hops.map((h) => ({
          hopIndex: h.hopIndex,
          sourceLayer: h.sourceLayer,
          tuple: `${h.agent} / ${h.model} / ${h.effort}`,
          health: h.health.status,
          fidelityAdjustments: h.fidelity.adjustments.map((a) => `${a.field}:${a.reason}`),
        })),
      };
      bodyHtml = `
        <span class="tar-xs tar-muted">当前选中角色（${escapeHtml(role.name)}）在 Path A 视角下实时编译的 4 跳备用链与 Q3=B 保真检查：</span>
        <pre class="wb-pre">${escapeHtml(JSON.stringify(payload, null, 2))}</pre>
      `;
    } else if (state.inspectorTab === 'cooldowns') {
      const storePreview = {
        schemaVersion: 1,
        path: '<dataDir>/cooldowns.json (0600)',
        activeCount: activeCooldowns.length,
        entries: activeCooldowns.map((e) => ({
          key: e.key,
          scope: e.scope,
          reasonKind: e.reasonKind,
          resetsAtSource: e.resetsAtSource,
          remaining: formatDurationMs(e.expiresAt === null ? null : Math.max(0, e.expiresAt - Date.now())),
        })),
        concurrencyConfig: state.config.routing.concurrency,
      };
      bodyHtml = `
        <span class="tar-xs tar-muted">实时 <code class="tar-mono">&lt;dataDir&gt;/cooldowns.json</code> 私有状态与并发策略快照：</span>
        <pre class="wb-pre">${escapeHtml(JSON.stringify(storePreview, null, 2))}</pre>
      `;
    } else {
      bodyHtml = state.logs.length === 0
        ? '<span class="tar-xs tar-muted">暂无交互事件日志。</span>'
        : state.logs.map((l) => `
          <div class="wb-log-item">
            <div class="tar-row-between">
              <span class="tar-badge">${escapeHtml(l.kind)}</span>
              <span class="tar-mono tar-xs tar-muted">${escapeHtml(l.time)}</span>
            </div>
            <span>${escapeHtml(l.text)}</span>
          </div>
        `).join('');
    }

    return `
      <aside class="wb-inspector" data-testid="workbench-inspector">
        <div class="wb-inspector-head">
          <strong class="tar-section-title">实时状态透视（ADR-0006）</strong>
          <div class="wb-group">
            <button type="button" class="wb-btn${state.inspectorTab === 'chain' ? ' is-active' : ''}" data-action="set-inspector-tab" data-tab="chain">备用链</button>
            <button type="button" class="wb-btn${state.inspectorTab === 'cooldowns' ? ' is-active' : ''}" data-action="set-inspector-tab" data-tab="cooldowns">冷却 JSON</button>
            <button type="button" class="wb-btn${state.inspectorTab === 'log' ? ' is-active' : ''}" data-action="set-inspector-tab" data-tab="log">日志 (${state.logs.length})</button>
          </div>
        </div>
        <div class="wb-inspector-body">${bodyHtml}</div>
      </aside>
    `;
  }

  // ── 6. Master Render ─────────────────────────────────────────────────────────
  function render() {
    document.documentElement.setAttribute('data-theme', state.theme);
    const statusBar = computeStatusBarState(state);

    let mainContent = '';
    if (state.activeView === 'roster') mainContent = renderRosterView();
    else if (state.activeView === 'routing') mainContent = renderRoutingView();
    else if (state.activeView === 'skills') mainContent = renderSkillsView();
    else mainContent = renderStatusView();

    const root = document.getElementById('workbench');
    const prevScroll = root.querySelector('.tar-main') ? root.querySelector('.tar-main').scrollTop : 0;

    root.innerHTML = `
      ${renderTopWorkbench(statusBar)}
      <div class="wb-stage">
        <section class="orca-frame" style="width:${state.paneWidth}px" data-testid="orca-pane" data-pane-width="${state.paneWidth}">
          <div class="orca-frame-chrome">
            <span class="orca-frame-chrome-dots"><span></span><span></span><span></span></span>
            <span class="tar-mono">Orca Right Sidebar · ${state.paneWidth}px</span>
          </div>
          <div class="tar-shell" data-testid="tar-panel-shell" data-active-view="${state.activeView}">
            ${renderPanelHeader()}
            <main class="tar-main" data-testid="tar-main">
              ${mainContent}
            </main>
            ${renderConfirmDrawer()}
          </div>
          ${renderStatusBar(statusBar)}
        </section>
        ${renderInspector(statusBar)}
      </div>
    `;

    const newMain = root.querySelector('.tar-main');
    if (newMain && prevScroll > 0) {
      newMain.scrollTop = prevScroll;
    }
  }

  // ── 7. Event Delegation ──────────────────────────────────────────────────────
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.getAttribute('data-action');

    if (action === 'set-width') {
      state.paneWidth = Number(btn.getAttribute('data-width')) || 320;
      render();
      return;
    }
    if (action === 'set-theme') {
      state.theme = btn.getAttribute('data-theme-val') || 'light';
      render();
      return;
    }
    if (action === 'toggle-inspector') {
      state.showInspector = !state.showInspector;
      render();
      return;
    }
    if (action === 'set-inspector-tab') {
      state.inspectorTab = btn.getAttribute('data-tab') || 'chain';
      render();
      return;
    }
    if (action === 'apply-scenario') {
      applyScenario(btn.getAttribute('data-scenario'));
      return;
    }
    if (action === 'set-view') {
      state.activeView = btn.getAttribute('data-view');
      render();
      return;
    }
    if (action === 'click-statusbar') {
      const sb = computeStatusBarState(state);
      state.activeView = sb.targetView;
      addLog('statusbar', `点击状态栏 [${sb.priority}: ${sb.label}] → 跳转 ${sb.targetView}`);
      render();
      if (sb.targetSection) {
        const el = document.getElementById(sb.targetSection);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      return;
    }
    if (action === 'refresh-probe') {
      showToast('本机 Orca 目录探针刷新完成（5 个 Agent 就绪）', 'success');
      addLog('probe', '刷新本机 Orca 模型目录与并发快照');
      render();
      return;
    }
    if (action === 'auto-recommend') {
      runAutoRecommendTracks();
      return;
    }
    if (action === 'toggle-surface-banner') {
      state.surfaceBannerOpen = !state.surfaceBannerOpen;
      render();
      return;
    }
    if (action === 'toggle-edit-primary') {
      const t = btn.getAttribute('data-track');
      state.editingPrimaryTrack = state.editingPrimaryTrack === t ? null : t;
      render();
      return;
    }
    if (action === 'move-hop') {
      const t = btn.getAttribute('data-track');
      const idx = Number(btn.getAttribute('data-index'));
      const dir = Number(btn.getAttribute('data-dir'));
      const list = state.config.routing.tracks[t].fallbacks;
      const target = idx + dir;
      if (target >= 0 && target < list.length) {
        const tmp = list[idx];
        list[idx] = list[target];
        list[target] = tmp;
        addLog('routing', `调整 ${t} 轨道备用顺序：#${idx + 1} ↔ #${target + 1}`);
        render();
      }
      return;
    }
    if (action === 'remove-hop') {
      const t = btn.getAttribute('data-track');
      const idx = Number(btn.getAttribute('data-index'));
      const removed = state.config.routing.tracks[t].fallbacks.splice(idx, 1)[0];
      state.editingHop = null;
      addLog('routing', `移除 ${t} 轨道备用：${removed.agent}/${removed.model}`);
      render();
      return;
    }
    if (action === 'edit-hop') {
      const t = btn.getAttribute('data-track');
      const idx = Number(btn.getAttribute('data-index'));
      const hop = state.config.routing.tracks[t].fallbacks[idx];
      state.editingHop = { trackKey: t, hopIndex: idx };
      state.addingHopTrack = null;
      state.hopDraft = clone(hop);
      render();
      return;
    }
    if (action === 'cancel-hop-edit') {
      state.editingHop = null;
      render();
      return;
    }
    if (action === 'save-hop-edit') {
      if (!state.editingHop) return;
      const { trackKey, hopIndex } = state.editingHop;
      const track = state.config.routing.tracks[trackKey];
      const draftKey = hopKey(state.hopDraft);
      if (draftKey === hopKey(track)) {
        showToast('备用项不可与当前主路由三元组重复', 'warning');
        return;
      }
      const dup = track.fallbacks.some((h, i) => i !== hopIndex && hopKey(h) === draftKey);
      if (dup) {
        showToast('该轨道已存在相同的备用三元组', 'warning');
        return;
      }
      track.fallbacks[hopIndex] = clone(state.hopDraft);
      state.editingHop = null;
      addLog('routing', `更新 ${trackKey} 备${hopIndex + 1} 为 ${state.hopDraft.agent}/${state.hopDraft.model}`);
      render();
      return;
    }
    if (action === 'start-add-hop') {
      const t = btn.getAttribute('data-track');
      state.addingHopTrack = t;
      state.editingHop = null;
      state.hopDraft = { agent: 'dsh', model: 'dsh-pro', effort: 'medium' };
      render();
      return;
    }
    if (action === 'cancel-add-hop') {
      state.addingHopTrack = null;
      render();
      return;
    }
    if (action === 'confirm-add-hop') {
      const t = btn.getAttribute('data-track');
      const track = state.config.routing.tracks[t];
      if (track.fallbacks.length >= 3) {
        showToast('单轨道最多配置 3 个备用项（合成上限 4 跳）', 'warning');
        return;
      }
      const draftKey = hopKey(state.hopDraft);
      if (draftKey === hopKey(track) || track.fallbacks.some((h) => hopKey(h) === draftKey)) {
        showToast('已存在相同 (agent, model, effort) 三元组，已按去重规则拒绝', 'warning');
        return;
      }
      track.fallbacks.push(clone(state.hopDraft));
      state.addingHopTrack = null;
      addLog('routing', `新增 ${t} 轨道备用：${state.hopDraft.agent}/${state.hopDraft.model}/${state.hopDraft.effort}`);
      render();
      return;
    }
    if (action === 'toggle-policies') {
      state.policiesOpen = !state.policiesOpen;
      render();
      return;
    }
    if (action === 'set-global-overflow') {
      state.config.routing.concurrency.overflowPolicy = btn.getAttribute('data-policy');
      addLog('concurrency', `全局溢出策略切换为：${state.config.routing.concurrency.overflowPolicy}`);
      render();
      return;
    }
    if (action === 'jump-policy-agent') {
      const ag = btn.getAttribute('data-agent');
      state.policiesOpen = true;
      state.expandedPolicyAgent = ag;
      render();
      const el = document.querySelector(`[data-testid="policy-agent-${ag}"]`);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      return;
    }
    if (action === 'toggle-policy-agent') {
      const ag = btn.getAttribute('data-agent');
      state.expandedPolicyAgent = state.expandedPolicyAgent === ag ? null : ag;
      state.addingPolicyHopAgent = null;
      render();
      return;
    }
    if (action === 'set-agent-cap') {
      const ag = btn.getAttribute('data-agent');
      const raw = btn.getAttribute('data-cap');
      const val = raw === 'null' ? null : Number(raw);
      if (!state.config.routing.agentPolicies[ag]) {
        state.config.routing.agentPolicies[ag] = { maxConcurrent: null, fallbacks: [] };
      }
      state.config.routing.agentPolicies[ag].maxConcurrent = val;
      addLog('concurrency', `设置 ${ag} Concurrency Cap = ${val === null ? '不限' : val}`);
      render();
      return;
    }
    if (action === 'set-agent-overflow') {
      const ag = btn.getAttribute('data-agent');
      const p = btn.getAttribute('data-policy');
      if (!state.config.routing.agentPolicies[ag]) {
        state.config.routing.agentPolicies[ag] = { maxConcurrent: null, fallbacks: [] };
      }
      if (p === 'inherit') delete state.config.routing.agentPolicies[ag].overflowPolicy;
      else state.config.routing.agentPolicies[ag].overflowPolicy = p;
      addLog('concurrency', `设置 ${ag} 溢出策略覆写 = ${p}`);
      render();
      return;
    }
    if (action === 'start-add-policy-hop') {
      const ag = btn.getAttribute('data-agent');
      state.addingPolicyHopAgent = ag;
      const other = AGENT_CATALOG.find((a) => a.id !== ag) || AGENT_CATALOG[0];
      state.hopDraft = { agent: other.id, model: other.models[0].id, effort: other.models[0].defaultEffort || 'auto' };
      render();
      return;
    }
    if (action === 'cancel-add-policy-hop') {
      state.addingPolicyHopAgent = null;
      render();
      return;
    }
    if (action === 'confirm-add-policy-hop') {
      const ag = btn.getAttribute('data-agent');
      if (state.hopDraft.agent === ag && state.hopDraft.model === 'auto') {
        showToast('全局兜底禁止指向同 Agent auto（防自环）', 'warning');
        return;
      }
      const pol = state.config.routing.agentPolicies[ag] || { maxConcurrent: null, fallbacks: [] };
      pol.fallbacks = pol.fallbacks || [];
      pol.fallbacks.push(clone(state.hopDraft));
      state.config.routing.agentPolicies[ag] = pol;
      state.addingPolicyHopAgent = null;
      addLog('routing', `新增 ${ag} 全局兜底：${state.hopDraft.agent}/${state.hopDraft.model}`);
      render();
      return;
    }
    if (action === 'remove-policy-hop') {
      const ag = btn.getAttribute('data-agent');
      const idx = Number(btn.getAttribute('data-index'));
      state.config.routing.agentPolicies[ag].fallbacks.splice(idx, 1);
      render();
      return;
    }
    if (action === 'toggle-role-overrides') {
      state.roleOverridesOpen = !state.roleOverridesOpen;
      render();
      return;
    }
    if (action === 'toggle-break-sheet') {
      state.breakSheet.open = !state.breakSheet.open;
      render();
      return;
    }
    if (action === 'open-break-for-agent') {
      const ag = btn.getAttribute('data-agent');
      const agInfo = findAgent(ag) || AGENT_CATALOG[0];
      state.activeView = 'status';
      state.breakSheet = {
        open: true,
        agent: ag,
        scope: 'agent',
        model: agInfo.models[0].id,
        preset: '30m',
        note: '',
      };
      render();
      return;
    }
    if (action === 'set-break-preset') {
      state.breakSheet.preset = btn.getAttribute('data-preset');
      render();
      return;
    }
    if (action === 'confirm-manual-break') {
      setCooldown({
        agent: state.breakSheet.agent,
        scope: state.breakSheet.scope,
        model: state.breakSheet.model,
        preset: state.breakSheet.preset,
        reasonKind: 'manual',
        source: 'manual',
      });
      state.breakSheet.open = false;
      render();
      return;
    }
    if (action === 'clear-cooldown') {
      clearCooldown(btn.getAttribute('data-key'));
      return;
    }
    if (action === 'ask-clear-all-cooldowns') {
      state.confirmClearAllCooldowns = true;
      render();
      return;
    }
    if (action === 'cancel-clear-all-cooldowns') {
      state.confirmClearAllCooldowns = false;
      render();
      return;
    }
    if (action === 'confirm-clear-all-cooldowns') {
      clearAllCooldowns();
      return;
    }
    if (action === 'sim-load') {
      const ag = btn.getAttribute('data-agent');
      const delta = Number(btn.getAttribute('data-delta'));
      state.liveConcurrency[ag].working = Math.max(0, state.liveConcurrency[ag].working + delta);
      addLog('concurrency', `模拟并发变动：${ag} working = ${state.liveConcurrency[ag].working}`);
      render();
      return;
    }
    if (action === 'select-role') {
      state.selectedRoleKey = btn.getAttribute('data-role');
      state.dispatchFeedback = null;
      render();
      return;
    }
    if (action === 'set-sim-mode') {
      state.quickSimMode = btn.getAttribute('data-mode');
      state.dispatchFeedback = null;
      render();
      return;
    }
    if (action === 'quick-dispatch') {
      const role = ROLES.find((r) => r.key === state.selectedRoleKey) || ROLES[0];
      triggerQuickDispatch(role);
      return;
    }
    if (action === 'force-quick-dispatch') {
      const role = ROLES.find((r) => r.key === state.selectedRoleKey) || ROLES[0];
      triggerQuickDispatch(role, { forceBypassCap: true });
      return;
    }
    if (action === 'dismiss-feedback') {
      state.dispatchFeedback = null;
      render();
      return;
    }
    if (action === 'open-confirm-drawer') {
      const role = ROLES.find((r) => r.key === state.selectedRoleKey) || ROLES[0];
      openConfirmDrawer(role);
      return;
    }
    if (action === 'close-drawer') {
      state.drawer.open = false;
      render();
      return;
    }
    if (action === 'pick-drawer-hop') {
      const idx = Number(btn.getAttribute('data-hop-index'));
      const role = ROLES.find((r) => r.key === state.drawer.roleKey) || ROLES[0];
      const resolved = resolveEffectiveRoute(state, role, 'quick-dispatch');
      const hop = resolved.hops[idx];
      if (!hop) return;
      state.drawer.selectedHopIndex = idx;
      state.drawer.agent = hop.agent;
      state.drawer.model = hop.model;
      state.drawer.effort = hop.effort;
      state.drawer.surface = hop.fidelity.recommendedSurface === 'chat' ? 'chat' : 'auto';
      render();
      return;
    }
    if (action === 'toggle-drawer-cooldown') {
      state.drawer.manualCooldownOpen = !state.drawer.manualCooldownOpen;
      render();
      return;
    }
    if (action === 'set-drawer-cd-preset') {
      state.drawer.manualCooldownPreset = btn.getAttribute('data-preset');
      render();
      return;
    }
    if (action === 'submit-drawer-cooldown') {
      setCooldown({
        agent: state.drawer.manualCooldownAgent,
        scope: state.drawer.manualCooldownScope,
        model: state.drawer.manualCooldownModel,
        preset: state.drawer.manualCooldownPreset,
        reasonKind: 'manual',
        source: 'manual',
        message: '在 Confirm Dispatch 抽屉中手动上报冷却',
      });
      state.drawer.manualCooldownOpen = false;
      render();
      return;
    }
    if (action === 'submit-drawer') {
      const dr = state.drawer;
      const role = ROLES.find((r) => r.key === dr.roleKey) || ROLES[0];
      state.liveConcurrency[dr.agent].working += 1;
      state.workers.unshift({
        id: 'ctx_' + Math.random().toString(16).slice(2, 8),
        title: dr.taskTitle || role.name,
        agent: dr.agent,
        model: dr.model,
        state: 'working',
        age: '刚刚',
        surface: dr.surface,
        failoverTag: dr.selectedHopIndex > 0 ? `抽屉选用 备${dr.selectedHopIndex}` : '抽屉手动确认',
      });
      state.drawer.open = false;
      state.dispatchFeedback = {
        kind: 'success',
        roleName: role.name,
        toHop: { agent: dr.agent, model: dr.model, effort: dr.effort },
        forced: false,
      };
      addLog('confirm_dispatch', `[Confirm Dispatch] 手动确认启动 ${dr.agent}/${dr.model} (surface=${dr.surface})`);
      showToast(`已启动 ${dr.agent} · ${dr.model}`, 'success');
      render();
      return;
    }
    if (action === 'toggle-skill-issue') {
      state.skillIssues = state.skillIssues > 0 ? 0 : 1;
      addLog('skills', state.skillIssues > 0 ? '模拟技能投影冲突（触发状态栏 P1）' : '已重新同步全部共享技能');
      render();
      return;
    }
  });

  // Select / Checkbox / Textarea change delegation
  document.addEventListener('change', (e) => {
    const target = e.target;

    if (target.getAttribute('data-action') === 'toggle-count-waiting') {
      state.config.routing.concurrency.countWaitingAsActive = target.checked;
      addLog('concurrency', `countWaitingAsActive = ${target.checked}`);
      render();
      return;
    }

    const primaryField = target.getAttribute('data-primary-field');
    if (primaryField) {
      const trackKey = target.getAttribute('data-track');
      const track = state.config.routing.tracks[trackKey];
      if (primaryField === 'agent') {
        const nextAg = findAgent(target.value);
        const defMod = nextAg?.models.find((m) => m.isDefault) || nextAg?.models[0];
        track.agent = target.value;
        track.model = defMod ? defMod.id : 'auto';
        track.effort = defMod ? (defMod.defaultEffort || 'auto') : 'auto';
      } else {
        track[primaryField] = target.value;
      }
      render();
      return;
    }

    const draftField = target.getAttribute('data-draft-field');
    if (draftField) {
      if (draftField === 'agent') {
        const nextAg = findAgent(target.value);
        const defMod = nextAg?.models.find((m) => m.isDefault) || nextAg?.models[0];
        state.hopDraft.agent = target.value;
        state.hopDraft.model = defMod ? defMod.id : 'auto';
        state.hopDraft.effort = defMod ? (defMod.defaultEffort || 'auto') : 'auto';
      } else if (draftField === 'model') {
        state.hopDraft.model = target.value;
        const mod = findModel(state.hopDraft.agent, target.value);
        state.hopDraft.effort = mod ? (mod.defaultEffort || 'auto') : 'auto';
      } else {
        state.hopDraft[draftField] = target.value;
      }
      render();
      return;
    }

    const breakField = target.getAttribute('data-break-field');
    if (breakField) {
      state.breakSheet[breakField] = target.value;
      if (breakField === 'agent') {
        const ag = findAgent(target.value);
        state.breakSheet.model = ag && ag.models[0] ? ag.models[0].id : 'auto';
      }
      render();
      return;
    }

    const drawerField = target.getAttribute('data-drawer-field');
    if (drawerField) {
      state.drawer[drawerField] = target.value;
      if (drawerField === 'agent') {
        const ag = findAgent(target.value);
        const defMod = ag?.models.find((m) => m.isDefault) || ag?.models[0];
        state.drawer.model = defMod ? defMod.id : 'auto';
        state.drawer.effort = defMod ? (defMod.defaultEffort || 'auto') : 'auto';
        state.drawer.surface = target.value === 'dsh' ? 'chat' : 'auto';
      } else if (drawerField === 'manualCooldownAgent') {
        const ag = findAgent(target.value);
        state.drawer.manualCooldownModel = ag && ag.models[0] ? ag.models[0].id : 'auto';
      }
      render();
      return;
    }
  });

  document.addEventListener('input', (e) => {
    const target = e.target;
    if (target.getAttribute('data-action') === 'input-quick-task') {
      state.quickTaskInput = target.value;
    }
  });

  // ── 8. Live 1-Second Countdown Ticker (DOM-Targeted, Zero Focus Loss) ────────
  setInterval(() => {
    const now = Date.now();
    let expiredAny = false;
    for (const [key, entry] of Object.entries(state.cooldowns)) {
      if (entry.expiresAt !== null && entry.expiresAt <= now) {
        delete state.cooldowns[key];
        expiredAny = true;
        addLog('cooldown_expired', `${key} 冷却自动到期，已恢复选路`);
      }
    }
    if (expiredAny) {
      render();
      return;
    }
    document.querySelectorAll('[data-countdown-key]').forEach((el) => {
      const k = el.getAttribute('data-countdown-key');
      const entry = state.cooldowns[k];
      if (!entry) return;
      const rem = entry.expiresAt === null ? null : Math.max(0, entry.expiresAt - now);
      el.textContent = formatDurationMs(rem);
    });
  }, 1000);

  // Boot with Dual-Granularity Cooldown (P0) scenario so every key feature is visible immediately
  applyScenario('cooldown_p0', { keepView: true });
})();
