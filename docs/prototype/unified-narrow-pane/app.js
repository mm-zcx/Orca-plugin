/* Orca FlowDeck — Narrow-Sidebar Unified IA & Demand Auto-Dispatch Prototype (#108)
 *
 * Architecture:
 *   Part 1: Pure portable domain logic (`FlowDeckLogic`) — zero DOM dependencies.
 *           Directly models ADR-0008 (single switch, 5-level precedence, 2-item status bar)
 *           and ADR-0009 (0-token 3-tier track, Q1=B unconditional Top-1 Role Persona,
 *           Q2=A Path B collision-safe Worktree escalation, Q3=A retry-1 + hard gate,
 *           Q4=A Coordinator failover, Q5=A P0a>P0b tie-break & silent passive cooldown).
 *   Part 2: Reactive in-memory prototype store & 4 required demo presets.
 *   Part 3: Thin narrow-pane UI renderer (280px / 320px / 380px, Dark & Light Orca host tokens)
 *           + right-side live state & contract inspector.
 */
(() => {
  'use strict';

  // ── Part 1: Pure Portable Domain Logic (Zero DOM) ──────────────────────────
  const AGENTS = {
    claude: {
      id: 'claude',
      name: 'Claude',
      models: ['claude-sonnet-4-6', 'claude-opus-4-6', 'claude-haiku-4-5'],
      efforts: ['low', 'medium', 'high', 'max'],
      chatEfforts: ['ultracode'],
      supportsModel: true,
    },
    antigravity: {
      id: 'antigravity',
      name: 'Antigravity',
      models: ['gemini-4-neon', 'gemini-4-carbon', 'gemini-4-hydrogen'],
      efforts: ['low', 'medium', 'high', 'xhigh'],
      chatEfforts: [],
      supportsModel: true,
    },
    codex: {
      id: 'codex',
      name: 'Codex',
      models: ['gpt-5.4', 'gpt-5.4-mini'],
      efforts: ['low', 'medium', 'high'],
      chatEfforts: [],
      supportsModel: true,
    },
    dsh: {
      id: 'dsh',
      name: 'DSH',
      models: ['deepseek-r1', 'deepseek-v3'],
      efforts: ['medium', 'high'],
      chatEfforts: [],
      supportsModel: true,
      chatOnlyModel: true,
    },
    opencode: {
      id: 'opencode',
      name: 'OpenCode',
      models: ['claude-sonnet-4-6', 'gpt-5.4'],
      efforts: ['medium', 'high'],
      chatEfforts: [],
      supportsModel: true,
      noModelOnNewWorktree: true,
    },
  };

  const TRACK_META = {
    deep: { id: 'deep', label: '深度推理', short: 'Deep', tone: 'purple', fallbackRole: 'builtin/architect' },
    balanced: { id: 'balanced', label: '均衡综合', short: 'Balanced', tone: 'info', fallbackRole: 'builtin/researcher' },
    execution: { id: 'execution', label: '高频执行', short: 'Exec', tone: 'success', fallbackRole: 'builtin/implementer' },
  };

  const BUILTIN_ROSTER = [
    {
      roleKey: 'builtin/architect',
      name: '系统架构师',
      layer: 'builtin',
      track: 'deep',
      keywords: ['架构', 'adr', '兼容', '协议', '设计', '并发', '容灾', '安全', 'schema', 'contract', 'migration', '迁移'],
      summary: '负责高复杂度架构裁决、接口契约与风险隔离',
      personaBytes: 1840,
    },
    {
      roleKey: 'builtin/researcher',
      name: '调研与规划师',
      layer: 'builtin',
      track: 'balanced',
      keywords: ['调研', '实测', '原型', '设计', '信息架构', '窄侧栏', 'ui', '交互', 'spec', 'review', '预算', 'token', 'mcp'],
      summary: '负责源码核查、交互原型验证、规格收口与 Token 预算评估',
      personaBytes: 1620,
    },
    {
      roleKey: 'builtin/implementer',
      name: '工程实施专家',
      layer: 'builtin',
      track: 'execution',
      keywords: ['实现', '修复', '测试', '重构', '脚本', '构建', 'bug', 'fix', 'test', 'cli', '编译', '切片', '实施'],
      summary: '负责确定性代码实现、单测补齐与构建验证',
      personaBytes: 1490,
    },
  ];

  const EXTRA_PACK_ROSTER = [
    {
      roleKey: 'agency/ui-narrow-specialist',
      name: '窄侧栏 UI 体验专家',
      layer: 'user-pack',
      packName: 'agency-agents',
      track: 'balanced',
      keywords: ['窄侧栏', '原型', '深浅', '主题', 'ui', '交互', '溢出', '布局', '信息架构', '面板', 'popover', 'css'],
      summary: '专注 280–380px 宿主侧栏信息密度、无障碍与渐进披露',
      personaBytes: 2740,
    },
    {
      roleKey: 'ws/orca-compat-guardian',
      name: 'Orca 兼容红线守护者',
      layer: 'workspace-override',
      packName: 'workspace',
      track: 'deep',
      keywords: ['orca', '编排', 'compat', 'wsl', 'relayed-wsl', 'cooldown', '冷却', '容灾', 'fallback', '熔断', 'worktree'],
      summary: '工作区覆盖角色：严守 Orca 1.4.315 零 WSL 唤醒与 --from 边界',
      personaBytes: 2980,
    },
    {
      roleKey: 'agency/token-optimizer',
      name: 'MCP 与 Token 瘦身专家',
      layer: 'user-pack',
      packName: 'agency-agents',
      track: 'balanced',
      keywords: ['mcp', 'token', '预算', '收敛', '裁剪', 'schema', '技能', 'skill', '载荷', '简报'],
      summary: '专注 MCP 工具面收敛与 Worker 离线预计算降本',
      personaBytes: 2310,
    },
  ];

  const DEEP_RE = /架构|adr|兼容|容灾|并发|安全|性能退化|诊断|schema|migration|迁移|熔断/i;
  const BALANCED_RE = /调研|原型|信息架构|规格|预算|mcp|token|评审|审查|ui|交互|设计|spec|prototype|research/i;
  const EXEC_RE = /实现|修复|单测|重构|构建|打包|清理|fix|bug|test|refactor|chore|impl/i;

  const FlowDeckLogic = {
    getEffectiveSmartRouting(state) {
      if (typeof state.workspacePreset.smartRouting === 'boolean') {
        return state.workspacePreset.smartRouting;
      }
      return Boolean(state.config.modules.smartRouting);
    },

    getActiveRoster(state) {
      const list = [...BUILTIN_ROSTER];
      if (state.config.prompts.sources.some((s) => s.enabled)) {
        list.push(...EXTRA_PACK_ROSTER);
      }
      return list.map((r) => {
        const ov = state.config.routing.agents[r.roleKey];
        return ov ? { ...r, track: ov.track || r.track, customOverride: ov } : r;
      });
    },

    classifyTrack(ticket) {
      const labels = (ticket.labels || []).map((l) => l.toLowerCase());
      // Tier 1: explicit labels
      if (labels.includes('track:deep') || labels.some((l) => ['wayfinder:grilling', 'wayfinder:map', 'adr', 'architecture', 'security'].includes(l))) {
        return { track: 'deep', tier: 'Tier 1 · 标签命中', reason: labels.find((l) => l.includes('deep') || l.includes('adr') || l.includes('grilling') || l.includes('map')) || '标签' };
      }
      if (labels.includes('track:balanced') || labels.some((l) => ['wayfinder:research', 'wayfinder:prototype', 'spec', 'design', 'review'].includes(l))) {
        return { track: 'balanced', tier: 'Tier 1 · 标签命中', reason: labels.find((l) => l.includes('balanced') || l.includes('prototype') || l.includes('research') || l.includes('spec')) || '标签' };
      }
      if (labels.includes('track:execution') || labels.some((l) => ['wayfinder:impl', 'implementation', 'bug', 'fix', 'test'].includes(l))) {
        return { track: 'execution', tier: 'Tier 1 · 标签命中', reason: labels.find((l) => l.includes('exec') || l.includes('impl') || l.includes('fix') || l.includes('bug')) || '标签' };
      }

      // Tier 2: deterministic keyword scoring (title 2x, body[:1000] 1x)
      const title = String(ticket.title || '');
      const body = String(ticket.body || '').slice(0, 1000);
      const scores = {
        deep: (DEEP_RE.test(title) ? 2 : 0) + (DEEP_RE.test(body) ? 1 : 0),
        balanced: (BALANCED_RE.test(title) ? 2 : 0) + (BALANCED_RE.test(body) ? 1 : 0),
        execution: (EXEC_RE.test(title) ? 2 : 0) + (EXEC_RE.test(body) ? 1 : 0),
      };
      const maxScore = Math.max(scores.deep, scores.balanced, scores.execution);
      if (maxScore > 0) {
        const winner = scores.deep === maxScore ? 'deep' : (scores.balanced === maxScore ? 'balanced' : 'execution');
        return { track: winner, tier: 'Tier 2 · 关键词打分', reason: `title+body 命中 ${winner} (${maxScore}分)` };
      }

      // Tier 3: deterministic context default
      if (ticket.parentKey || (ticket.deps && ticket.deps.length > 0)) {
        return { track: 'execution', tier: 'Tier 3 · 子票默认', reason: '含父票/依赖，默认执行轨' };
      }
      return { track: 'balanced', tier: 'Tier 3 · 独立默认', reason: '无显著信号，默认均衡轨' };
    },

    matchRolePersona(ticket, track, roster, explicitRoleKey) {
      if (explicitRoleKey) {
        const found = roster.find((r) => r.roleKey === explicitRoleKey);
        if (found) return { role: found, score: 99, matchSource: '手动指定 (explicit)' };
      }
      const text = `${ticket.title || ''} ${ticket.title || ''} ${(ticket.labels || []).join(' ')} ${(ticket.body || '').slice(0, 1000)}`.toLowerCase();
      const layerRank = { 'workspace-override': 4, 'global-override': 3, 'user-pack': 2, builtin: 1 };

      let best = null;
      for (const r of roster) {
        let score = 0;
        for (const kw of r.keywords) {
          if (text.includes(kw.toLowerCase())) score += 1.2;
        }
        if (score > 0) {
          const cand = { role: r, score, trackMatch: r.track === track ? 1 : 0, layer: layerRank[r.layer] || 0 };
          if (
            !best ||
            cand.score > best.score + 1e-6 ||
            (Math.abs(cand.score - best.score) <= 1e-6 && cand.trackMatch > best.trackMatch) ||
            (Math.abs(cand.score - best.score) <= 1e-6 && cand.trackMatch === best.trackMatch && cand.layer > best.layer) ||
            (Math.abs(cand.score - best.score) <= 1e-6 && cand.trackMatch === best.trackMatch && cand.layer === best.layer && cand.role.roleKey < best.role.roleKey)
          ) {
            best = cand;
          }
        }
      }

      if (best) {
        return { role: best.role, score: Number(best.score.toFixed(1)), matchSource: 'BM25F Top-1 (Q1=B)' };
      }
      const fallbackKey = TRACK_META[track]?.fallbackRole || 'builtin/researcher';
      const fb = roster.find((r) => r.roleKey === fallbackKey) || roster[0];
      return { role: fb, score: 0, matchSource: `0 分兜底 → ${fallbackKey} (Q1=B)` };
    },

    evaluateRouteFidelity(hop, execPath, isolation) {
      const notes = [];
      let effModel = hop.model;
      let effEffort = hop.effort;
      let forcedSurface = null;

      if (hop.agent === 'dsh') {
        if (execPath === 'path-a') {
          effModel = '';
          effEffort = '';
          notes.push('Q3=B: Path A worker-start 无 --surface，自动剥离 dsh 模型/强度');
        } else {
          forcedSurface = 'chat';
          notes.push('Q3=B: dsh 模型仅支持 Chat，自动锁定 --surface chat');
        }
      } else if (hop.agent === 'opencode') {
        if (isolation === 'new-child') {
          effModel = '';
          effEffort = '';
          notes.push('Q3=B: opencode 新建 worktree 剥离模型（--retry-of 复用时保留）');
        }
      } else if (hop.agent === 'claude' && hop.effort === 'ultracode') {
        if (execPath === 'path-a') {
          effEffort = 'high';
          notes.push('Q3=B: claude ultracode 仅限 Chat，Path A 降档至 high');
        } else {
          forcedSurface = 'chat';
          notes.push('Q3=B: claude ultracode 自动锁定 --surface chat');
        }
      }
      return { effectiveModel: effModel, effectiveEffort: effEffort, forcedSurface, notes };
    },

    getActiveCooldownForHop(cooldowns, hop, now) {
      const agentKey = `agent:${hop.agent}`;
      const agentCd = cooldowns.find((c) => c.key === agentKey && (c.expiresAt === null || c.expiresAt > now));
      if (agentCd) return { scope: 'agent', entry: agentCd };
      if (hop.model && hop.model !== 'auto') {
        const modelKey = `model:${hop.agent}:${hop.model}`;
        const modelCd = cooldowns.find((c) => c.key === modelKey && (c.expiresAt === null || c.expiresAt > now));
        if (modelCd) return { scope: 'model', entry: modelCd };
      }
      return null;
    },

    getAgentLoad(state, agentId) {
      const live = state.concurrency[agentId] || { working: 0, starting: 0, waiting: 0 };
      const countWaiting = state.config.routing.concurrency.countWaitingAsActive;
      const active = live.working + live.starting + (countWaiting ? live.waiting : 0);
      const policy = state.config.routing.agentPolicies[agentId] || { maxConcurrent: null, fallbacks: [] };
      const cap = policy.maxConcurrent;
      const overflowPolicy = policy.overflowPolicy || state.config.routing.concurrency.overflowPolicy || 'spillover';
      return { active, working: live.working, starting: live.starting, waiting: live.waiting, cap, isFull: cap !== null && active >= cap, overflowPolicy };
    },

    compileFallbackChain(state, trackId, roleKey, execPath = 'path-b', isolation = 'current', reservedCounts = {}) {
      const now = state.now;
      const track = state.config.routing.tracks[trackId] || state.config.routing.tracks.balanced;
      const roleOv = roleKey ? state.config.routing.agents[roleKey] : null;
      const primary = {
        agent: (roleOv && roleOv.agent) || (track.agent === 'inherit' ? (state.config.dispatch.agent || 'claude') : track.agent),
        model: (roleOv && roleOv.model) || (track.model === 'inherit' ? (state.config.dispatch.model || 'auto') : track.model),
        effort: (roleOv && roleOv.effort) || (track.effort === 'inherit' ? (state.config.dispatch.effort || 'high') : track.effort),
        source: roleOv && roleOv.agent ? '角色覆写' : `轨道主路由 (${TRACK_META[trackId].short})`,
      };

      const raw = [primary];
      if (roleOv && Array.isArray(roleOv.fallbacks)) {
        roleOv.fallbacks.forEach((h) => raw.push({ ...h, source: '角色备用' }));
      }
      (track.fallbacks || []).forEach((h) => raw.push({ ...h, source: '轨道备用' }));
      const agentPolicy = state.config.routing.agentPolicies[primary.agent];
      if (agentPolicy && Array.isArray(agentPolicy.fallbacks)) {
        agentPolicy.fallbacks.forEach((h) => raw.push({ ...h, source: 'Agent 兜底' }));
      }

      const seen = new Set();
      const hops = [];
      for (const h of raw) {
        const sig = `${h.agent}::${h.model}::${h.effort}`;
        if (seen.has(sig)) continue;
        seen.add(sig);
        const cd = this.getActiveCooldownForHop(state.cooldowns, h, now);
        const load = this.getAgentLoad(state, h.agent);
        const effActive = load.active + (reservedCounts[h.agent] || 0);
        const isFull = load.cap !== null && effActive >= load.cap;
        const fidelity = this.evaluateRouteFidelity(h, execPath, isolation);

        let health = 'ready';
        let healthLabel = '就绪';
        if (cd) {
          health = cd.scope === 'agent' ? 'agent_cooled' : 'model_cooled';
          healthLabel = cd.scope === 'agent'
            ? `整 Agent 冷却 (${formatRemaining(cd.entry.expiresAt, now)})`
            : `单模型冷却 (${formatRemaining(cd.entry.expiresAt, now)})`;
        } else if (isFull) {
          health = 'cap_full';
          healthLabel = load.overflowPolicy === 'spillover'
            ? `满并发 ${effActive}/${load.cap} · 溢出`
            : `满并发 ${effActive}/${load.cap} · 串行`;
        }

        hops.push({
          hopIndex: hops.length,
          agent: h.agent,
          model: h.model,
          effort: h.effort,
          source: h.source,
          health,
          healthLabel,
          cooldown: cd,
          load: { ...load, active: effActive, isFull },
          fidelity,
        });
        if (hops.length >= 4) break;
      }

      let selected = hops.find((h) => h.health === 'ready') || null;
      let decision = 'primary';
      let reason = '主路由健康，直接命中';

      if (selected && selected.hopIndex > 0) {
        const skipped = hops.slice(0, selected.hopIndex);
        const hadCooldown = skipped.some((s) => s.health === 'agent_cooled' || s.health === 'model_cooled');
        const hadCapFull = skipped.some((s) => s.health === 'cap_full');
        decision = hadCooldown ? 'cooldown_avoided' : (hadCapFull ? 'spilled_over' : 'fallback_used');
        reason = skipped.map((s) => `${s.agent}: ${s.healthLabel}`).join('；');
      } else if (!selected) {
        const allCooled = hops.every((h) => h.health === 'agent_cooled' || h.health === 'model_cooled');
        if (allCooled) {
          decision = 'degraded_all_cooled';
          reason = '全部 4 跳均处于冷却，严禁自动盲派';
        } else {
          decision = 'serialized_all_full';
          selected = hops.find((h) => h.health === 'cap_full') || hops[0];
          reason = '可用候选全部满并发，需确认等待空闲或串行排队';
        }
      }

      return { hops, selected, decision, reason };
    },

    resolveSingleTicketDispatch(state, ticket, overrides = {}) {
      const smart = this.getEffectiveSmartRouting(state);
      const roster = this.getActiveRoster(state);
      const otherWorking = state.workRouteTickets.find((t) => t.state === 'working' && t.key !== ticket.key);
      const configuredIso = overrides.isolation || state.workspacePreset.workspaceIsolation || state.config.dispatch.workspaceIsolation || 'current';
      const autoEscalateWT = Boolean(otherWorking && configuredIso === 'current' && state.workspace.isGit);
      const finalIso = autoEscalateWT ? 'new-child' : configuredIso;

      if (!smart) {
        const wsAgent = state.workspacePreset.agent;
        const globalAgent = state.config.dispatch.agent || 'claude';
        const agent = overrides.agent || wsAgent || globalAgent;
        const precedence = overrides.agent ? 'Level 1 · 单次派发' : (wsAgent ? 'Level 2 · 工作区预设' : 'Level 4 · 全局默认 (纯净态)');
        return {
          smart: false,
          path: 'path-b',
          pathLabel: '单票直跑 (纯净态)',
          precedence,
          trackInfo: null,
          roleMatch: null,
          chain: null,
          selectedAgent: agent,
          selectedModel: overrides.model || state.config.dispatch.model || 'auto',
          selectedEffort: overrides.effort || state.config.dispatch.effort || 'high',
          surface: overrides.surface || state.workspacePreset.launchSurface || state.config.dispatch.launchSurface || 'auto',
          isolation: finalIso,
          autoEscalateWT,
          collisionTicket: otherWorking ? otherWorking.key : null,
          hopIndex: 0,
          decision: 'pure_default',
          reason: '智能路由已关闭，按单一默认 Agent 直跑',
        };
      }

      const trackInfo = overrides.track
        ? { track: overrides.track, tier: 'Level 1 · 手动指定', reason: '用户覆盖轨道' }
        : this.classifyTrack(ticket);
      const roleMatch = this.matchRolePersona(ticket, trackInfo.track, roster, overrides.roleKey);
      const chain = this.compileFallbackChain(state, trackInfo.track, roleMatch.role.roleKey, 'path-b', finalIso);

      let chosenHop = chain.selected;
      let precedence = 'Level 3 · 智能路由生效跳';
      let bypassAutoFailover = false;

      if (typeof overrides.hopIndex === 'number' && chain.hops[overrides.hopIndex]) {
        chosenHop = chain.hops[overrides.hopIndex];
        precedence = 'Level 1 · 确认派发手动选跳 (bypassAutoFailover)';
        bypassAutoFailover = true;
      } else if (overrides.agent) {
        precedence = 'Level 1 · 单次指定 Agent (bypassAutoFailover)';
        bypassAutoFailover = true;
      }

      const surface = overrides.surface
        || (chosenHop && chosenHop.fidelity.forcedSurface)
        || state.workspacePreset.launchSurface
        || state.config.dispatch.launchSurface
        || 'auto';

      return {
        smart: true,
        path: 'path-b',
        pathLabel: '单票直跑 Path B (0 领队开销)',
        precedence,
        bypassAutoFailover,
        trackInfo,
        roleMatch,
        chain,
        selectedAgent: overrides.agent || (chosenHop ? chosenHop.agent : 'claude'),
        selectedModel: overrides.model || (chosenHop ? chosenHop.model : 'auto'),
        selectedEffort: overrides.effort || (chosenHop ? chosenHop.effort : 'high'),
        surface,
        isolation: finalIso,
        autoEscalateWT,
        collisionTicket: otherWorking ? otherWorking.key : null,
        hopIndex: chosenHop ? chosenHop.hopIndex : 0,
        decision: bypassAutoFailover ? 'manual_override' : chain.decision,
        reason: bypassAutoFailover ? '用户手动确认覆盖，不自动跳链' : chain.reason,
      };
    },

    precomputeMapOrchestration(state, mapTickets, ticketOverrides = {}) {
      const smart = this.getEffectiveSmartRouting(state);
      const roster = this.getActiveRoster(state);
      // Coordinator Chat launch routing (Q4=A: balanced track)
      const coordChain = smart
        ? this.compileFallbackChain(state, 'balanced', 'builtin/researcher', 'path-b', 'current')
        : null;
      const coordHop = coordChain ? (coordChain.selected || coordChain.hops[0]) : {
        hopIndex: 0,
        agent: state.workspacePreset.agent || state.config.dispatch.agent || 'claude',
        model: state.config.dispatch.model || 'auto',
        effort: state.config.dispatch.effort || 'high',
        health: 'ready',
      };

      // Group tickets into topological waves
      const waveMap = new Map();
      for (const t of mapTickets) {
        const w = t.wave || 1;
        if (!waveMap.has(w)) waveMap.set(w, []);
        waveMap.get(w).push(t);
      }

      const trackOrder = { deep: 0, balanced: 1, execution: 2 };
      const waves = [];
      let spilloverCount = 0;
      let cooldownAvoidCount = 0;
      let conflictEscalateCount = 0;
      let serialEdgeCount = 0;

      for (const waveNum of Array.from(waveMap.keys()).sort((a, b) => a - b)) {
        const items = waveMap.get(waveNum).map((t) => {
          const ov = ticketOverrides[t.key] || {};
          const trackInfo = smart
            ? (ov.track ? { track: ov.track, tier: '手动', reason: '覆盖' } : this.classifyTrack(t))
            : { track: 'balanced', tier: '纯净态', reason: '单 Agent 默认' };
          const roleMatch = smart ? this.matchRolePersona(t, trackInfo.track, roster, ov.roleKey) : null;
          return { ticket: t, ov, trackInfo, roleMatch };
        });

        // Deterministic intra-wave priority: deep > balanced > execution
        items.sort((a, b) => (trackOrder[a.trackInfo.track] ?? 9) - (trackOrder[b.trackInfo.track] ?? 9));

        // Write conflict detection within same wave
        const writePathOwners = new Map();
        const reserved = {};
        const planned = [];

        for (const item of items) {
          const t = item.ticket;
          let isolation = t.defaultIsolation || 'current';
          let writeConflictNote = null;
          let syntheticSerialFrom = null;

          if (t.writeTargets && t.writeTargets.length > 0) {
            for (const wp of t.writeTargets) {
              if (writePathOwners.has(wp)) {
                const ownerKey = writePathOwners.get(wp);
                if (state.workspace.isGit && isolation === 'current') {
                  isolation = 'new-child';
                  conflictEscalateCount += 1;
                  writeConflictNote = `与 #${ownerKey} 写目标重叠 (${wp}) → 自动升格 Ticket Worktree`;
                } else if (!state.workspace.isGit) {
                  serialEdgeCount += 1;
                  syntheticSerialFrom = ownerKey;
                  writeConflictNote = `非 Git 仓与 #${ownerKey} 写冲突 → 注入串行边 --deps #${ownerKey}`;
                }
              } else {
                writePathOwners.set(wp, t.key);
              }
            }
          }

          if (!smart) {
            planned.push({
              ...item,
              isolation,
              writeConflictNote,
              syntheticSerialFrom,
              selectedAgent: item.ov.agent || state.workspacePreset.agent || state.config.dispatch.agent || 'claude',
              selectedModel: state.config.dispatch.model || 'auto',
              selectedEffort: state.config.dispatch.effort || 'high',
              hopIndex: 0,
              decision: 'pure_default',
              reason: '单 Agent 纯净编排',
              retry1: null,
              fidelityNotes: [],
            });
            continue;
          }

          const chain = this.compileFallbackChain(state, item.trackInfo.track, item.roleMatch.role.roleKey, 'path-a', isolation, reserved);
          let chosen = item.ov.agent
            ? (chain.hops.find((h) => h.agent === item.ov.agent) || { hopIndex: 0, agent: item.ov.agent, model: 'auto', effort: 'high', fidelity: { notes: [] } })
            : (chain.selected || chain.hops[0]);

          if (chosen && chosen.agent) {
            reserved[chosen.agent] = (reserved[chosen.agent] || 0) + 1;
          }

          let concEdgeNote = null;
          if (!item.ov.agent && chain.decision === 'spilled_over') {
            spilloverCount += 1;
            concEdgeNote = `满并发溢出：${chain.hops[0].agent} → ${chosen.agent} (备${chosen.hopIndex})`;
          } else if (!item.ov.agent && chain.decision === 'cooldown_avoided') {
            cooldownAvoidCount += 1;
            concEdgeNote = `冷却避险：${chain.hops[0].agent} → ${chosen.agent} (备${chosen.hopIndex})`;
          } else if (!item.ov.agent && chain.decision === 'serialized_all_full') {
            serialEdgeCount += 1;
            concEdgeNote = `全员满并发 → 注入并发串行边`;
          }

          const retry1 = chain.hops.find((h) => h.hopIndex > (chosen ? chosen.hopIndex : 0) && h.health === 'ready')
            || chain.hops[(chosen ? chosen.hopIndex : 0) + 1]
            || null;

          planned.push({
            ...item,
            isolation,
            writeConflictNote,
            syntheticSerialFrom,
            concEdgeNote,
            chain,
            selectedAgent: chosen.agent,
            selectedModel: chosen.fidelity ? (chosen.fidelity.effectiveModel || '(剥离)') : chosen.model,
            selectedEffort: chosen.fidelity ? (chosen.fidelity.effectiveEffort || '(剥离)') : chosen.effort,
            hopIndex: chosen.hopIndex || 0,
            decision: item.ov.agent ? 'manual_override' : chain.decision,
            retry1,
            fidelityNotes: chosen.fidelity ? chosen.fidelity.notes : [],
          });
        }
        waves.push({ waveNum, items: planned });
      }

      return {
        smart,
        coordinator: {
          hop: coordHop,
          chain: coordChain,
          switched: Boolean(smart && coordHop && coordHop.hopIndex > 0),
          reason: coordChain ? coordChain.reason : '单 Agent 默认领队',
        },
        waves,
        metrics: {
          ticketCount: mapTickets.length,
          waveCount: waves.length,
          legacyChars: 34879,
          unifiedChars: smart ? 4920 : 3850,
          savedPct: smart ? 85.9 : 89.0,
          savedTokens: smart ? 8540 : 8850,
          routingMcpRoundTrips: 0,
          spilloverCount,
          cooldownAvoidCount,
          conflictEscalateCount,
          serialEdgeCount,
        },
      };
    },

    computeStatusBar(state) {
      const smart = this.getEffectiveSmartRouting(state);
      const pendingGates = state.gates.filter((g) => g.status === 'pending');
      const activeCooldowns = state.cooldowns.filter((c) => c.expiresAt === null || c.expiresAt > state.now);
      const blocked = state.workRouteTickets.filter((t) => t.state === 'blocked');
      const waiting = state.workRouteTickets.filter((t) => t.state === 'waiting');
      const working = state.workRouteTickets.filter((t) => t.state === 'working');
      const activeRuns = state.runs.filter((r) => r.status === 'running');

      const minCd = activeCooldowns.reduce((acc, c) => {
        if (c.expiresAt === null) return acc;
        return acc === null || c.expiresAt < acc ? c.expiresAt : acc;
      }, null);
      const minRemain = activeCooldowns.length > 0 ? formatRemaining(minCd, state.now) : '';

      let work;
      if (pendingGates.length > 0) {
        const extra = smart && activeCooldowns.length > 0
          ? ` · 活跃冷却: ${activeCooldowns.length} (${activeCooldowns[0].agent} 剩余 ${minRemain})`
          : '';
        work = {
          priority: 'P0a',
          tone: 'is-p0a',
          label: `待裁决(${pendingGates.length})`,
          tooltip: `待裁决 Decision Gate: ${pendingGates.length}${extra}（点击直达 workroute#gates）`,
          target: 'workroute#gates',
        };
      } else if (smart && activeCooldowns.length > 0) {
        work = {
          priority: 'P0b',
          tone: 'is-p0b',
          label: `冷却中(${activeCooldowns.length}·${minRemain})`,
          tooltip: `活跃冷却 ${activeCooldowns.length} 项（最早恢复 ${minRemain}），点击直达 routing#cooldowns`,
          target: 'routing#cooldowns',
        };
      } else if (blocked.length > 0 || waiting.length > 0) {
        work = {
          priority: 'P1',
          tone: 'is-p1',
          label: blocked.length > 0 ? `阻塞 #${blocked[0].key}` : `待输入(${waiting.length})`,
          tooltip: `需人工关注：阻塞 ${blocked.length} · 待输入 ${waiting.length}`,
          target: 'workroute#active',
        };
      } else if (activeRuns.length > 0 || working.length > 0) {
        work = {
          priority: 'P2',
          tone: 'is-p2',
          label: activeRuns.length > 0 ? `编排中(${activeRuns.length}) · 活跃 ${working.length}` : `运行中(${working.length})`,
          tooltip: `活跃会话 ${working.length} · 运行中编排 ${activeRuns.length}`,
          target: 'workroute#active',
        };
      } else {
        work = {
          priority: 'P3',
          tone: 'is-p3',
          label: 'FlowDeck 就绪',
          tooltip: '无待处理项，点击打开看板',
          target: 'board',
        };
      }

      const env = state.coexistenceDetected
        ? { tone: 'is-p1', label: '旧插件共存', tooltip: '检测到旧版插件仍安装，点击查看卸载指引', target: 'env' }
        : { tone: 'is-p3', label: '环境 OK', tooltip: 'GitHub 后端与 .flowdeck-skills.json 已就绪', target: 'env' };

      return { work, env, counts: { pendingGates: pendingGates.length, activeCooldowns: activeCooldowns.length, blocked: blocked.length, waiting: waiting.length, working: working.length } };
    },
  };

  function formatRemaining(expiresAt, now) {
    if (expiresAt === null || expiresAt === undefined) return '手动恢复';
    const sec = Math.max(0, Math.ceil((expiresAt - now) / 1000));
    if (sec === 0) return '已到期';
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    if (m >= 60) return `${Math.floor(m / 60)}h${m % 60}m`;
    if (m > 0) return `${m}m${String(s).padStart(2, '0')}s`;
    return `${s}s`;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // ── SVG Icons (Lucide 24-grid, zero forbidden glyphs) ──────────────────────
  const ICONS = {
    chevronDown: '<svg class="fd-svg is-sm" viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>',
    chevronRight: '<svg class="fd-svg is-sm" viewBox="0 0 24 24"><path d="m9 18 6-6-6-6"/></svg>',
    arrowLeft: '<svg class="fd-svg" viewBox="0 0 24 24"><path d="m12 19-7-7 7-7"/><path d="M19 12H5"/></svg>',
    sparkles: '<svg class="fd-svg" viewBox="0 0 24 24"><path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z"/></svg>',
    settings: '<svg class="fd-svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></svg>',
    search: '<svg class="fd-svg is-sm" viewBox="0 0 24 24"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>',
    plus: '<svg class="fd-svg is-sm" viewBox="0 0 24 24"><path d="M5 12h14"/><path d="M12 5v14"/></svg>',
    play: '<svg class="fd-svg is-sm" viewBox="0 0 24 24"><polygon points="6 3 20 12 6 21 6 3"/></svg>',
    shield: '<svg class="fd-svg is-sm" viewBox="0 0 24 24"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10"/></svg>',
    zap: '<svg class="fd-svg is-sm" viewBox="0 0 24 24"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>',
    x: '<svg class="fd-svg is-sm" viewBox="0 0 24 24"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>',
    lock: '<svg class="fd-svg is-sm" viewBox="0 0 24 24"><rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
    users: '<svg class="fd-svg is-sm" viewBox="0 0 24 24"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
    gitBranch: '<svg class="fd-svg is-sm" viewBox="0 0 24 24"><line x1="6" x2="6" y1="3" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/></svg>',
    refresh: '<svg class="fd-svg is-sm" viewBox="0 0 24 24"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></svg>',
    layers: '<svg class="fd-svg is-sm" viewBox="0 0 24 24"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>',
  };

  // ── Part 2: In-Memory Store & 4 Required Demo Presets ──────────────────────
  function createInitialState(preset = 'routing_normal') {
    const now = Date.now();
    const base = {
      now,
      preset,
      width: 320,
      theme: 'dark',
      activeTab: 'board', // 'board' | 'map-v2' | 'workroute'
      subview: null, // null | { kind: 'env-settings', section: 'env'|'routing'|'skills'|'settings' } | { kind: 'new-demand' } | { kind: 'confirm-dispatch', ticketKey } | { kind: 'map-orchestration' }
      popover: null, // null | 'workspace' | 'preset' | 'skills'
      workRouteFilter: 'all', // 'all' | 'attention' | 'orchestration'
      workRouteStripExpanded: false,
      manualBreakOpen: false,
      manualBreakForm: { agent: 'claude', scope: 'agent', model: 'claude-sonnet-4-6', durationMin: 30 },
      rosterExpanded: false,
      rosterQuery: '',
      routingTrackEdit: null,
      capsExpanded: false,
      fidelityBannerExpanded: false,
      boardQuery: '',
      coexistenceDetected: false,
      coexistenceDismissed: false,
      workspace: {
        name: 'Orca-plugin',
        path: '/Users/mm-kzl/orca/workspaces/Orca-plugin',
        pinned: false,
        isGit: true,
        hostKind: 'local',
        omittedHostIds: ['relayed-wsl:Ubuntu'],
      },
      workspacePreset: {
        smartRouting: undefined,
        agent: '',
        launchSurface: '',
        deliveryMode: '',
        workspaceIsolation: '',
      },
      config: {
        version: 1,
        modules: { smartRouting: true },
        dispatch: {
          agent: 'claude',
          model: 'claude-sonnet-4-6',
          effort: 'high',
          launchSurface: 'auto',
          deliveryMode: 'auto',
          workspaceIsolation: 'current',
        },
        routing: {
          autoInitialized: true,
          tracks: {
            deep: {
              agent: 'claude',
              model: 'claude-opus-4-6',
              effort: 'high',
              workspaceIsolation: 'new-child',
              fallbacks: [
                { agent: 'antigravity', model: 'gemini-4-neon', effort: 'high' },
                { agent: 'codex', model: 'gpt-5.4', effort: 'high' },
                { agent: 'dsh', model: 'deepseek-r1', effort: 'high' },
              ],
            },
            balanced: {
              agent: 'claude',
              model: 'claude-sonnet-4-6',
              effort: 'high',
              workspaceIsolation: 'current',
              fallbacks: [
                { agent: 'antigravity', model: 'gemini-4-neon', effort: 'medium' },
                { agent: 'dsh', model: 'deepseek-v3', effort: 'medium' },
                { agent: 'opencode', model: 'claude-sonnet-4-6', effort: 'medium' },
              ],
            },
            execution: {
              agent: 'codex',
              model: 'gpt-5.4',
              effort: 'medium',
              workspaceIsolation: 'new-child',
              fallbacks: [
                { agent: 'antigravity', model: 'gemini-4-hydrogen', effort: 'medium' },
                { agent: 'claude', model: 'claude-haiku-4-5', effort: 'medium' },
                { agent: 'opencode', model: 'gpt-5.4', effort: 'medium' },
              ],
            },
          },
          agents: {},
          agentPolicies: {
            claude: { maxConcurrent: 2, overflowPolicy: 'spillover', fallbacks: [{ agent: 'antigravity', model: 'gemini-4-neon', effort: 'high' }] },
            antigravity: { maxConcurrent: 2, overflowPolicy: 'spillover', fallbacks: [{ agent: 'dsh', model: 'deepseek-v3', effort: 'medium' }] },
            codex: { maxConcurrent: 2, overflowPolicy: 'spillover', fallbacks: [{ agent: 'antigravity', model: 'gemini-4-hydrogen', effort: 'medium' }] },
            dsh: { maxConcurrent: 3, overflowPolicy: 'spillover', fallbacks: [] },
            opencode: { maxConcurrent: 2, overflowPolicy: 'serial', fallbacks: [] },
          },
          concurrency: {
            overflowPolicy: 'spillover',
            countWaitingAsActive: false,
          },
        },
        prompts: {
          fallbackMode: 'always-include',
          sources: [
            { id: 'pack-agency', label: 'agency-agents', mode: 'snapshot', enabled: false },
          ],
        },
      },
      concurrency: {
        claude: { working: 1, starting: 0, waiting: 1 },
        antigravity: { working: 0, starting: 0, waiting: 0 },
        codex: { working: 0, starting: 0, waiting: 0 },
        dsh: { working: 0, starting: 0, waiting: 0 },
        opencode: { working: 0, starting: 0, waiting: 0 },
      },
      cooldowns: [],
      tickets: [
        {
          key: '108',
          title: '窄侧栏合并信息架构与需求自动分配交互原型',
          labels: ['wayfinder:prototype', 'ui'],
          body: '在 Orca 280-380px 窄侧栏验证模块开关、需求自动分配、并发水位与双粒度冷却落位。',
          parentKey: '105',
          wave: 2,
          writeTargets: ['docs/prototype/unified-narrow-pane/'],
          readOnly: false,
        },
        {
          key: '109',
          title: 'MCP 工具面收敛与最小上下文 Token 预算',
          labels: ['wayfinder:research', 'mcp'],
          body: '收拢双插件 16 个 MCP 工具至统一精简面并锁定 ROLE_BRIEF_MAX_PERSONA_BYTES 上限。',
          parentKey: '105',
          wave: 2,
          writeTargets: ['docs/adr/0010-mcp-token-budget.md'],
          readOnly: false,
        },
        {
          key: '112',
          title: '实现单一 Orca 兼容层 cli-transport 与 relayed-wsl 分类',
          labels: ['wayfinder:impl', 'compat'],
          body: '合并双 CLI 包装层，补齐 ORCA_* 环境变量剥离与 relayed-wsl 路由防护。',
          parentKey: '105',
          wave: 1,
          writeTargets: ['plugins/flowdeck/src/orca-compat/'],
          readOnly: false,
        },
        {
          key: '113',
          title: '补齐 orca-compat 静态边界审计与单测套件',
          labels: ['wayfinder:impl', 'test'],
          body: '扫描全仓禁止 orca-compat 之外导入 node:child_process，覆盖 5 级宿主分类。',
          parentKey: '105',
          wave: 1,
          writeTargets: ['plugins/flowdeck/src/orca-compat/'],
          readOnly: false,
        },
        {
          key: '114',
          title: '只读核查双旧插件迁移清单与残留技能哈希',
          labels: ['wayfinder:research'],
          body: '只读核查 .matt-deck-skills.json 与 .tar-skills.json 合并规则。',
          parentKey: '105',
          wave: 3,
          deps: ['112', '113'],
          writeTargets: [],
          readOnly: true,
        },
      ],
      workRouteTickets: [
        { key: '109', title: 'MCP 工具面收敛与最小上下文 Token 预算', state: 'working', agent: 'claude', surface: 'Chat', branch: 'ticket-109-mcp-token-budget', pr: null, updated: '2 分钟前' },
      ],
      runs: [],
      gates: [],
      demandForm: {
        title: '新增统一插件双粒度冷却防误触熔断条',
        body: '需要在窄侧栏运行态与路由设置中展示并发水位、双粒度冷却倒计时与两步防误触熔断确认。',
        trackOverride: '',
        roleOverride: '',
        isolationOverride: '',
      },
      confirmDraft: {
        ticketKey: '108',
        hopIndex: null,
        agentOverride: '',
        surface: 'auto',
        isolation: 'current',
        roleKey: '',
        promptExpanded: false,
      },
      mapOverrides: {},
      dispatchBanner: null, // { tone, title, detail, kind }
      lastDecision: null,
      skills: [
        { name: 'prototype', desc: '低保真交互原型快速验证', tone: 'info' },
        { name: 'grilling', desc: '决策追问与边界压力测试', tone: 'warning' },
        { name: 'domain-modeling', desc: '术语表与 ADR 架构决策', tone: 'purple' },
        { name: 'orchestration', desc: 'Orca 原生多 Worker 编排指南', tone: 'success' },
      ],
    };

    if (preset === 'pure_off') {
      base.config.modules.smartRouting = false;
      base.cooldowns = [];
      base.gates = [];
      base.runs = [];
      base.activeTab = 'board';
      base.subview = null;
      base.lastDecision = { summary: '智能路由模块已关闭：退化为纯净单 Agent 工单与技能工作流（零路由开销）' };
    } else if (preset === 'routing_normal') {
      base.config.modules.smartRouting = true;
      base.cooldowns = [];
      base.gates = [];
      base.runs = [
        { id: 'run_105_w3', title: 'Map #105 Wave 3 调研与原型', status: 'running', coordinator: 'antigravity', wavesDone: '1/3', activeWorkers: 1 },
      ];
      base.activeTab = 'board';
      base.subview = null;
      base.lastDecision = { summary: '智能路由正常：3 轨健康、并发水位 1/2、Top-1 角色自动匹配（零额外弹窗）' };
    } else if (preset === 'failover_spillover') {
      base.config.modules.smartRouting = true;
      base.coexistenceDetected = true;
      base.concurrency = {
        claude: { working: 1, starting: 0, waiting: 1 },
        antigravity: { working: 2, starting: 0, waiting: 0 },
        codex: { working: 1, starting: 0, waiting: 0 },
        dsh: { working: 0, starting: 0, waiting: 0 },
        opencode: { working: 0, starting: 0, waiting: 0 },
      };
      base.cooldowns = [
        {
          key: 'agent:claude',
          scope: 'agent',
          agent: 'claude',
          model: null,
          reason: '429 / 5h 额度触顶 (被动探针 auto_structured)',
          expiresAt: now + 12 * 60 * 1000 + 18 * 1000,
        },
        {
          key: 'model:codex:gpt-5.4',
          scope: 'model',
          agent: 'codex',
          model: 'gpt-5.4',
          reason: '单模型限流 (其他模型仍可用)',
          expiresAt: now + 8 * 60 * 1000 + 42 * 1000,
        },
      ];
      base.gates = [
        {
          id: 'gate_112',
          ticketKey: '112',
          runId: 'run_105_w3',
          title: 'Worker 切备用前确认：#112 三次尝试后需人工裁决',
          detail: 'claude 整冷却、antigravity 满并发(2/2)；按 Q3=A 硬门控，请裁决继续切 dsh 或暂停等待。',
          options: ['批准切 dsh 继续', '等待 claude 解锁', '暂缓此票'],
          status: 'pending',
        },
      ];
      base.runs = [
        { id: 'run_105_w3', title: 'Map #105 合并架构 Wave 3', status: 'running', coordinator: 'dsh (从 claude 切备用)', wavesDone: '1/3', activeWorkers: 2 },
      ];
      base.workRouteTickets = [
        { key: '109', title: 'MCP 工具面收敛与最小上下文 Token 预算', state: 'working', agent: 'antigravity', surface: 'Chat', branch: 'ticket-109-mcp-token-budget', pr: 'PR #118', updated: '刚刚' },
        { key: '112', title: '实现单一 Orca 兼容层 cli-transport', state: 'blocked', agent: 'codex', surface: 'Terminal', branch: 'ticket-112-orca-compat', pr: null, updated: '2 分钟前' },
      ];
      base.workRouteStripExpanded = true;
      base.activeTab = 'workroute';
      base.subview = null;
      base.dispatchBanner = {
        tone: 'warning',
        kind: 'failover',
        title: '已自动切换备用路由（诚实披露）',
        detail: '领队路由 claude → dsh（claude 整 Agent 冷却剩余 12m，antigravity 满并发 2/2 溢出）。已发 1 条节流桌面提醒。',
      };
      base.lastDecision = { summary: '冷却避险 + 满并发溢出态：P0a 待裁决压过 P0b 冷却，工作区已有 #109 运行触发 Q2=A 自动 Ticket Worktree' };
    } else if (preset === 'role_roster_open') {
      base.config.modules.smartRouting = true;
      base.config.prompts.sources[0].enabled = true;
      base.config.routing.agents['ws/orca-compat-guardian'] = { track: 'deep' };
      base.rosterExpanded = true;
      base.subview = { kind: 'env-settings', section: 'routing' };
      base.lastDecision = { summary: '角色名录开启态：已挂载 agency-agents + 工作区覆写角色；受 Q2=C 单开关统一纳管、路由页按需展开、Q1=B 必选 Top-1 注入' };
    }
    return base;
  }

  let state = createInitialState('routing_normal');

  function showToast(title, tone = 'info') {
    const layer = document.getElementById('toast-layer');
    if (!layer) return;
    const el = document.createElement('div');
    el.className = `fd-toast is-${tone}`;
    el.innerHTML = `<span>${escapeHtml(title)}</span>`;
    layer.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 3200);
  }

  // Live 1-second cooldown countdown updater (preserves focus!)
  setInterval(() => {
    state.now = Date.now();
    const expired = state.cooldowns.filter((c) => c.expiresAt !== null && c.expiresAt <= state.now);
    if (expired.length > 0) {
      state.cooldowns = state.cooldowns.filter((c) => c.expiresAt === null || c.expiresAt > state.now);
      render();
      return;
    }
    document.querySelectorAll('[data-countdown-key]').forEach((el) => {
      const key = el.getAttribute('data-countdown-key');
      const entry = state.cooldowns.find((c) => c.key === key);
      if (entry) {
        el.textContent = formatRemaining(entry.expiresAt, state.now);
      }
    });
  }, 1000);

  // ── Part 3: UI Rendering ───────────────────────────────────────────────────
  function renderTopDemoBar() {
    const widths = [280, 320, 380];
    const presets = [
      { id: 'pure_off', label: '路由关闭（纯净态）' },
      { id: 'routing_normal', label: '路由开启（正常）' },
      { id: 'failover_spillover', label: '冷却避险 + 满并发溢出 + 切备用' },
      { id: 'role_roster_open', label: '角色名录开启态' },
    ];
    return `
      <header class="wb-bar" data-testid="demo-control-bar">
        <div class="wb-brand">
          <span class="wb-tag">Prototype #108</span>
          <span class="wb-title">Orca FlowDeck · 窄侧栏合并信息架构与自动分配交互原型</span>
        </div>
        <div class="wb-controls">
          <div class="wb-group" role="group" aria-label="侧栏宽度">
            <span class="wb-group-label">宽度</span>
            ${widths.map((w) => `
              <button class="wb-btn ${state.width === w ? 'is-active' : ''}" data-testid="width-btn-${w}" data-action="set-width" data-width="${w}">${w}px</button>
            `).join('')}
          </div>
          <div class="wb-group" role="group" aria-label="宿主主题">
            <span class="wb-group-label">主题</span>
            <button class="wb-btn ${state.theme === 'dark' ? 'is-active' : ''}" data-testid="theme-btn-dark" data-action="set-theme" data-theme="dark">Dark</button>
            <button class="wb-btn ${state.theme === 'light' ? 'is-active' : ''}" data-testid="theme-btn-light" data-action="set-theme" data-theme="light">Light</button>
          </div>
          <div class="wb-group" role="group" aria-label="模块状态预设">
            <span class="wb-group-label">场景</span>
            ${presets.map((p) => `
              <button class="wb-btn ${state.preset === p.id ? 'is-active' : ''}" data-testid="preset-${p.id}" data-action="set-preset" data-preset="${p.id}">${p.label}</button>
            `).join('')}
          </div>
        </div>
      </header>
    `;
  }

  function renderTopBar(sb) {
    const smart = FlowDeckLogic.getEffectiveSmartRouting(state);
    const hasWsOverride = Boolean(state.workspacePreset.agent || typeof state.workspacePreset.smartRouting === 'boolean');
    const gearDotTone = state.coexistenceDetected ? 'is-warning'
      : (smart && sb.counts.activeCooldowns > 0 ? 'is-danger' : '');

    let presetLabel;
    let presetDot = '';
    if (!smart) {
      presetLabel = state.workspacePreset.agent || state.config.dispatch.agent || 'claude';
      if (hasWsOverride) presetDot = '<span class="fd-status-dot is-info"></span>';
    } else {
      presetLabel = state.width <= 295 ? 'Auto' : '智能路由';
      const dotClass = sb.counts.activeCooldowns > 0 ? 'is-danger' : (hasWsOverride ? 'is-info' : 'is-success');
      presetDot = `<span class="fd-status-dot ${dotClass}"></span>`;
    }

    return `
      <div class="fd-topbar" data-testid="fd-topbar">
        <button class="fd-ws-btn ${state.workspace.pinned ? 'is-pinned' : ''} ${state.popover === 'workspace' ? 'is-open' : ''}"
                data-testid="workspace-switcher-trigger" data-action="toggle-popover" data-popover="workspace"
                title="${escapeHtml(state.workspace.path)}">
          ${state.workspace.pinned ? ICONS.lock : '<span class="fd-status-dot is-success"></span>'}
          <span class="fd-ws-name">${escapeHtml(state.workspace.name)}</span>
          ${ICONS.chevronDown}
        </button>

        <button class="fd-preset-btn ${hasWsOverride || smart ? 'has-border' : ''} ${state.popover === 'preset' ? 'is-open' : ''}"
                data-testid="workspace-preset-trigger" data-action="toggle-popover" data-popover="preset"
                title="工作区派发预设与智能路由开关">
          ${presetDot}
          <span class="fd-preset-label">${escapeHtml(presetLabel)}</span>
        </button>

        <button class="fd-icon-btn ${state.popover === 'skills' ? 'is-active' : ''}"
                data-testid="quick-skill-trigger-btn" data-action="toggle-popover" data-popover="skills"
                title="快捷技能浮层 (不遮蔽底页)">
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

  function renderPrimaryTabs(sb) {
    const attention = sb.counts.pendingGates + sb.counts.blocked + sb.counts.waiting;
    const totalActive = attention + sb.counts.working;
    const badgeTone = (sb.counts.pendingGates > 0 || sb.counts.blocked > 0) ? 'is-danger'
      : (sb.counts.waiting > 0 ? 'is-warning' : 'is-working');
    const dotTone = (sb.counts.pendingGates > 0 || sb.counts.blocked > 0) ? 'is-danger'
      : (sb.counts.waiting > 0 ? 'is-warning' : 'is-info');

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
            ${totalActive > 0 ? `<span class="fd-tab-badge ${badgeTone}" data-testid="workroute-tab-badge"><span class="fd-status-dot ${dotTone}"></span>${totalActive}</span>` : ''}
          </button>
        </nav>
      </div>
    `;
  }

  function renderPopover() {
    if (!state.popover) return '';
    if (state.popover === 'workspace') {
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
          <div class="fd-card-sub">宿主分类：<span class="fd-code-chip">local (Git)</span> · 远端已排除 <span class="fd-code-chip">relayed-wsl:Ubuntu</span>（零 WSL 唤醒）</div>
          <button class="fd-btn is-sm" data-action="refresh-snapshot">${ICONS.refresh} 刷新当前快照</button>
        </div>
      `;
    }
    if (state.popover === 'preset') {
      const smart = FlowDeckLogic.getEffectiveSmartRouting(state);
      const wsSmartVal = typeof state.workspacePreset.smartRouting === 'boolean'
        ? String(state.workspacePreset.smartRouting) : 'inherit';
      return `
        <div class="fd-popover" role="dialog" data-testid="preset-popover">
          <div class="fd-row-between">
            <span class="fd-card-title">本仓派发预设 · ${escapeHtml(state.workspace.name)}</span>
            <button class="fd-btn is-ghost is-sm" data-action="close-popover">${ICONS.x}</button>
          </div>
          <div class="fd-field">
            <label class="fd-label">智能路由模块 (ADR-0008 单开关)</label>
            <select class="fd-select" data-testid="ws-preset-smart-select" data-change="ws-smart-routing">
              <option value="inherit" ${wsSmartVal === 'inherit' ? 'selected' : ''}>跟随全局 (${state.config.modules.smartRouting ? '已开启' : '已关闭'})</option>
              <option value="true" ${wsSmartVal === 'true' ? 'selected' : ''}>本仓强制开启</option>
              <option value="false" ${wsSmartVal === 'false' ? 'selected' : ''}>本仓强制关闭 (纯净态)</option>
            </select>
          </div>
          <div class="fd-field">
            <label class="fd-label">${smart ? '单票覆盖 Agent（留空则走三轨自动路由）' : '默认 Agent'}</label>
            <select class="fd-select" data-testid="ws-preset-agent-select" data-change="ws-agent">
              <option value="" ${!state.workspacePreset.agent ? 'selected' : ''}>跟随全局 (${escapeHtml(state.config.dispatch.agent || 'claude')})</option>
              ${Object.values(AGENTS).map((a) => `<option value="${a.id}" ${state.workspacePreset.agent === a.id ? 'selected' : ''}>${a.name}</option>`).join('')}
            </select>
          </div>
          <div class="fd-row-between">
            <span class="fd-muted">仅作用于本工作区</span>
            <button class="fd-btn is-ghost is-sm" data-testid="preset-open-routing-btn" data-action="open-env-section" data-section="${smart ? 'routing' : 'settings'}">
              ${smart ? '路由与容灾设置 →' : '全局默认设置 →'}
            </button>
          </div>
        </div>
      `;
    }
    if (state.popover === 'skills') {
      return `
        <div class="fd-popover" role="dialog" data-testid="quick-skill-float">
          <div class="fd-row-between">
            <span class="fd-card-title">${ICONS.sparkles} 快捷技能（底页不隐藏）</span>
            <button class="fd-btn is-ghost is-sm" data-action="close-popover">${ICONS.x}</button>
          </div>
          ${state.skills.map((s) => `
            <button class="fd-skill-row" data-action="run-quick-skill" data-skill="${s.name}">
              <span class="fd-status-dot is-${s.tone}"></span>
              <span class="fd-key">/${s.name}</span>
              <span class="fd-muted fd-ellipsis">${escapeHtml(s.desc)}</span>
            </button>
          `).join('')}
          <div class="fd-divider"></div>
          <div class="fd-row-between">
            <span class="fd-muted">.flowdeck-skills.json</span>
            <button class="fd-btn is-ghost is-sm" data-action="open-env-section" data-section="skills">技能同步 →</button>
          </div>
        </div>
      `;
    }
    return '';
  }

  function renderDispatchBanner() {
    if (!state.dispatchBanner) return '';
    const b = state.dispatchBanner;
    return `
      <div class="fd-callout is-${b.tone}" data-testid="dispatch-banner-${b.kind || 'info'}">
        <div class="fd-callout-head">
          <span>${escapeHtml(b.title)}</span>
          <button class="fd-btn is-ghost is-sm" data-action="dismiss-banner">${ICONS.x}</button>
        </div>
        <div>${escapeHtml(b.detail)}</div>
        ${b.kind === 'all_cooled' ? `
          <div class="fd-wrap">
            <button class="fd-btn is-sm" data-action="open-env-section" data-section="routing">去恢复冷却</button>
            <button class="fd-btn is-sm" data-action="open-confirm" data-key="108">打开确认派发选路</button>
          </div>
        ` : ''}
        ${b.kind === 'uncertain' ? `
          <div class="fd-wrap">
            <button class="fd-btn is-sm" data-action="switch-tab" data-tab="workroute">检查活跃会话</button>
            <button class="fd-btn is-sm" data-action="dismiss-banner">我已人工核查</button>
          </div>
        ` : ''}
      </div>
    `;
  }

  function renderBoardView() {
    const smart = FlowDeckLogic.getEffectiveSmartRouting(state);
    const q = state.boardQuery.trim().toLowerCase();
    const list = state.tickets.filter((t) => !q || t.title.toLowerCase().includes(q) || t.key.includes(q));
    const liveMap = new Map(state.workRouteTickets.map((w) => [w.key, w]));

    return `
      <div class="fd-toolbar">
        <div class="fd-search-wrap">
          <span class="fd-search-icon">${ICONS.search}</span>
          <input class="fd-input" placeholder="筛选工单…" value="${escapeHtml(state.boardQuery)}" data-input="board-query" />
        </div>
        <button class="fd-btn is-primary" data-testid="new-demand-btn" data-action="open-new-demand">
          ${ICONS.plus} 新建需求
        </button>
      </div>

      ${state.coexistenceDetected && !state.coexistenceDismissed ? `
        <div class="fd-callout is-warning" data-testid="coexistence-banner">
          <div class="fd-callout-head">
            <span>检测到旧插件共存（双 MCP 消耗 Token）</span>
            <button class="fd-btn is-ghost is-sm" data-action="dismiss-coexistence">${ICONS.x}</button>
          </div>
          <div>历史数据已零损只读迁入 FlowDeck，建议卸载旧版 <span class="fd-code-chip">mattpocock-deck</span> / <span class="fd-code-chip">team-agent-router</span>。</div>
          <div class="fd-wrap">
            <button class="fd-btn is-sm" data-action="open-env-section" data-section="env">查看卸载命令</button>
          </div>
        </div>
      ` : ''}

      ${renderDispatchBanner()}

      ${list.map((t) => {
        const plan = FlowDeckLogic.resolveSingleTicketDispatch(state, t);
        const live = liveMap.get(t.key);
        const trackMeta = plan.trackInfo ? TRACK_META[plan.trackInfo.track] : null;
        return `
          <article class="fd-card" data-testid="ticket-card-${t.key}">
            <div class="fd-row-between">
              <div class="fd-row" style="min-width:0;flex:1;">
                <span class="fd-key">#${t.key}</span>
                <span class="fd-card-title">${escapeHtml(t.title)}</span>
              </div>
              ${live ? `<span class="fd-pill is-${live.state === 'blocked' ? 'danger' : 'info'}"><span class="fd-status-dot is-${live.state === 'blocked' ? 'danger' : 'info'}"></span>${live.state === 'blocked' ? '阻塞' : '运行中'}</span>` : ''}
            </div>

            ${smart ? `
              <div class="fd-wrap" data-testid="ticket-smart-meta-${t.key}">
                <span class="fd-pill is-${trackMeta.tone}">${trackMeta.short}</span>
                <span class="fd-pill is-muted" title="${escapeHtml(plan.roleMatch.matchSource)}">${escapeHtml(plan.roleMatch.role.name)}</span>
                <span class="fd-pill is-${plan.decision === 'degraded_all_cooled' ? 'danger' : (plan.hopIndex > 0 ? 'warning' : 'info')}">
                  ${plan.decision === 'degraded_all_cooled' ? '全冷却拦截' : (plan.hopIndex > 0 ? `切备${plan.hopIndex} · ${plan.selectedAgent}` : plan.selectedAgent)}
                </span>
                ${plan.autoEscalateWT ? `<span class="fd-pill is-warning" title="检测到 #${plan.collisionTicket} 运行中，自动升格 Worktree 避撞">WT 避撞</span>` : ''}
              </div>
            ` : `
              <div class="fd-card-sub">纯净直跑 · 默认 Agent: <span class="fd-code-chip">${escapeHtml(plan.selectedAgent)}</span></div>
            `}

            <div class="fd-row-between">
              <span class="fd-muted fd-ellipsis">${smart ? escapeHtml(plan.pathLabel) : '单 Agent 工作流'}</span>
              <div class="fd-row" style="flex:0 0 auto;">
                ${live ? `
                  <button class="fd-btn is-sm" data-action="switch-tab" data-tab="workroute">接管</button>
                ` : `
                  <button class="fd-btn is-sm is-primary" data-testid="quick-dispatch-${t.key}" data-action="quick-dispatch" data-key="${t.key}">
                    ${ICONS.play} ${smart ? '自动派发' : '派发'}
                  </button>
                  <button class="fd-btn is-sm" data-testid="confirm-dispatch-${t.key}" data-action="open-confirm" data-key="${t.key}">覆盖</button>
                `}
              </div>
            </div>
          </article>
        `;
      }).join('')}
    `;
  }

  function renderMapView() {
    const smart = FlowDeckLogic.getEffectiveSmartRouting(state);
    const preview = FlowDeckLogic.precomputeMapOrchestration(state, state.tickets, state.mapOverrides);

    return `
      <section class="fd-card" data-testid="map-profile-header">
        <div class="fd-row-between">
          <span class="fd-key">Map #105</span>
          <span class="fd-pill is-info">5 张子票 · ${preview.metrics.waveCount} 波次</span>
        </div>
        <div class="fd-card-title" style="white-space:normal;">Orca 统一插件合并与编排并发降本规划地图</div>
        ${smart ? `
          <div class="fd-wrap">
            <span class="fd-pill is-success">0 路由 MCP · 省 ${preview.metrics.savedPct}% 领队 Token</span>
            ${preview.metrics.cooldownAvoidCount > 0 ? `<span class="fd-pill is-warning">冷却避险 ${preview.metrics.cooldownAvoidCount}</span>` : ''}
            ${preview.metrics.spilloverCount > 0 ? `<span class="fd-pill is-warning">并发溢出 ${preview.metrics.spilloverCount}</span>` : ''}
            ${preview.metrics.conflictEscalateCount > 0 ? `<span class="fd-pill is-purple">写冲突升格 WT ${preview.metrics.conflictEscalateCount}</span>` : ''}
          </div>
        ` : `
          <div class="fd-card-sub">智能路由已关闭：将以单 Agent 默认配置发起标准 Map 编排。</div>
        `}
        <div class="fd-row">
          <button class="fd-btn is-primary is-flex is-lg" data-testid="open-map-orch-btn" data-action="open-map-orch">
            ${ICONS.zap} ${smart ? '一键自动分配编排预览' : '发起 Map 编排'}
          </button>
        </div>
      </section>

      ${state.tickets.map((t) => {
        const plan = FlowDeckLogic.resolveSingleTicketDispatch(state, t);
        return `
          <div class="fd-card">
            <div class="fd-row-between">
              <div class="fd-row" style="min-width:0;flex:1;">
                <span class="fd-key">#${t.key}</span>
                <span class="fd-card-title">${escapeHtml(t.title)}</span>
              </div>
              <span class="fd-pill is-muted">W${t.wave}</span>
            </div>
            <div class="fd-row-between">
              <span class="fd-muted fd-ellipsis">
                ${smart ? `${TRACK_META[plan.trackInfo.track].short} · ${plan.roleMatch.role.name} · ${plan.selectedAgent}` : `默认 · ${plan.selectedAgent}`}
              </span>
              <button class="fd-btn is-sm" data-action="open-confirm" data-key="${t.key}">单票派发</button>
            </div>
          </div>
        `;
      }).join('')}
    `;
  }

  function renderWaterlineAndCooldownBody(contextPrefix) {
    const activeCooldowns = state.cooldowns.filter((c) => c.expiresAt === null || c.expiresAt > state.now);
    const agentIds = ['claude', 'antigravity', 'codex', 'dsh'];

    return `
      <div class="fd-card" data-testid="${contextPrefix}-waterline-card">
        <div class="fd-row-between">
          <span class="fd-card-title">跨工作区并发水位</span>
          <span class="fd-muted">working+starting / cap</span>
        </div>
        ${agentIds.map((id) => {
          const load = FlowDeckLogic.getAgentLoad(state, id);
          const pct = load.cap ? Math.min(100, Math.round((load.active / load.cap) * 100)) : 20;
          const isAgentCooled = activeCooldowns.some((c) => c.key === `agent:${id}`);
          const barClass = isAgentCooled ? 'is-danger' : (load.isFull ? 'is-full' : 'is-success');
          return `
            <div style="display:flex;flex-direction:column;gap:3px;">
              <div class="fd-row-between">
                <span class="fd-row" style="gap:4px;">
                  <strong class="fd-mono" style="font-size:11.5px;">${id}</strong>
                  ${isAgentCooled ? '<span class="fd-pill is-danger">整冷却</span>' : (load.isFull ? '<span class="fd-pill is-warning">满载溢出</span>' : '')}
                </span>
                <span class="fd-row" style="gap:4px;">
                  <span class="fd-mono" style="font-size:11px;">${load.active}/${load.cap ?? '∞'}</span>
                  <button class="fd-btn is-sm" data-testid="${contextPrefix}-dec-${id}" data-action="adj-load" data-agent="${id}" data-delta="-1" title="减少活跃">−</button>
                  <button class="fd-btn is-sm" data-testid="${contextPrefix}-inc-${id}" data-action="adj-load" data-agent="${id}" data-delta="1" title="增加活跃">+</button>
                </span>
              </div>
              <div class="fd-meter"><div class="fd-meter-fill ${barClass}" style="width:${pct}%"></div></div>
              ${load.waiting > 0 ? `<div class="fd-muted">waiting: ${load.waiting} (${state.config.routing.concurrency.countWaitingAsActive ? '已计入' : '不计入水位'})</div>` : ''}
            </div>
          `;
        }).join('')}
        <div class="fd-muted">已排除远端：<span class="fd-code-chip">${state.workspace.omittedHostIds.join(', ')}</span>（零 WSL 唤醒）</div>
      </div>

      <div class="fd-card" id="routing-cooldowns-anchor" data-testid="${contextPrefix}-cooldown-card">
        <div class="fd-row-between">
          <span class="fd-card-title">双粒度冷却与防误触熔断</span>
          <button class="fd-btn is-sm is-danger-outline" data-testid="${contextPrefix}-open-break-btn" data-action="toggle-manual-break">
            ${state.manualBreakOpen ? '收起' : '+ 手动熔断'}
          </button>
        </div>

        ${state.manualBreakOpen ? `
          <div class="fd-callout is-danger" data-testid="${contextPrefix}-manual-break-form">
            <div class="fd-callout-head"><span>两步防误触熔断确认</span></div>
            <div class="fd-grid-2">
              <div class="fd-field">
                <label class="fd-label">目标 Agent</label>
                <select class="fd-select" data-change="break-agent">
                  ${Object.values(AGENTS).map((a) => `<option value="${a.id}" ${state.manualBreakForm.agent === a.id ? 'selected' : ''}>${a.name}</option>`).join('')}
                </select>
              </div>
              <div class="fd-field">
                <label class="fd-label">冷却粒度</label>
                <select class="fd-select" data-testid="${contextPrefix}-break-scope" data-change="break-scope">
                  <option value="agent" ${state.manualBreakForm.scope === 'agent' ? 'selected' : ''}>整 Agent (全模型)</option>
                  <option value="model" ${state.manualBreakForm.scope === 'model' ? 'selected' : ''}>单模型 (仅该模型)</option>
                </select>
              </div>
            </div>
            ${state.manualBreakForm.scope === 'model' ? `
              <div class="fd-field">
                <label class="fd-label">目标模型</label>
                <select class="fd-select" data-change="break-model">
                  ${(AGENTS[state.manualBreakForm.agent]?.models || []).map((m) => `<option value="${m}" ${state.manualBreakForm.model === m ? 'selected' : ''}>${m}</option>`).join('')}
                </select>
              </div>
            ` : ''}
            <div class="fd-field">
              <label class="fd-label">熔断时长</label>
              <select class="fd-select" data-change="break-duration">
                <option value="15" ${state.manualBreakForm.durationMin === 15 ? 'selected' : ''}>15 分钟</option>
                <option value="30" ${state.manualBreakForm.durationMin === 30 ? 'selected' : ''}>30 分钟</option>
                <option value="60" ${state.manualBreakForm.durationMin === 60 ? 'selected' : ''}>60 分钟</option>
                <option value="0" ${state.manualBreakForm.durationMin === 0 ? 'selected' : ''}>直至手动恢复</option>
              </select>
            </div>
            <div class="fd-row">
              <button class="fd-btn is-sm is-flex" data-action="toggle-manual-break">取消</button>
              <button class="fd-btn is-sm is-danger is-flex" data-testid="${contextPrefix}-confirm-break-btn" data-action="confirm-manual-break">确认熔断</button>
            </div>
          </div>
        ` : ''}

        ${activeCooldowns.length === 0 ? `
          <div class="fd-muted">当前无活跃冷却；被动探针仅在 Structured Chat 确认限流/额度错误时静默记冷却（不弹重复桌面窗）。</div>
        ` : activeCooldowns.map((c) => `
          <div class="fd-callout is-${c.scope === 'agent' ? 'danger' : 'warning'}" data-testid="${contextPrefix}-cd-${c.key}">
            <div class="fd-row-between">
              <span class="fd-wrap">
                <span class="fd-pill is-${c.scope === 'agent' ? 'danger' : 'warning'}">${c.scope === 'agent' ? '整 Agent 冷却' : '单模型冷却'}</span>
                <strong class="fd-mono">${escapeHtml(c.scope === 'agent' ? c.agent : `${c.agent}/${c.model}`)}</strong>
              </span>
              <span class="fd-mono" style="font-weight:700;" data-countdown-key="${escapeHtml(c.key)}">${formatRemaining(c.expiresAt, state.now)}</span>
            </div>
            <div>${escapeHtml(c.reason)}</div>
            <div class="fd-row-between">
              <span class="fd-muted">${c.scope === 'agent' ? '覆盖全部模型' : '同 Agent 其他模型仍可用'}</span>
              <button class="fd-btn is-sm" data-testid="${contextPrefix}-recover-${c.key}" data-action="recover-cooldown" data-key="${escapeHtml(c.key)}">立即恢复</button>
            </div>
          </div>
        `).join('')}
      </div>
    `;
  }

  function renderWorkRouteView(sb) {
    const smart = FlowDeckLogic.getEffectiveSmartRouting(state);
    const pendingGates = state.gates.filter((g) => g.status === 'pending');
    const activeCooldowns = state.cooldowns.filter((c) => c.expiresAt === null || c.expiresAt > state.now);
    const totalWorking = Object.values(state.concurrency).reduce((s, v) => s + v.working + v.starting, 0);
    const totalCap = Object.values(state.config.routing.agentPolicies).reduce((s, p) => s + (p.maxConcurrent || 0), 0);

    const showGates = state.workRouteFilter !== 'orchestration';
    const showTickets = state.workRouteFilter === 'all' || state.workRouteFilter === 'attention';
    const showRuns = state.workRouteFilter === 'all' || state.workRouteFilter === 'orchestration';

    const visibleTickets = state.workRouteFilter === 'attention'
      ? state.workRouteTickets.filter((t) => t.state === 'blocked' || t.state === 'waiting')
      : state.workRouteTickets;

    return `
      <div class="fd-row-between">
        <div class="fd-segbar" style="flex:1;" data-testid="workroute-filter-bar">
          <button class="fd-seg ${state.workRouteFilter === 'all' ? 'is-active' : ''}" data-action="set-wr-filter" data-filter="all">全部</button>
          <button class="fd-seg ${state.workRouteFilter === 'attention' ? 'is-active' : ''}" data-action="set-wr-filter" data-filter="attention">需处理 ${pendingGates.length + sb.counts.blocked + sb.counts.waiting || ''}</button>
          <button class="fd-seg ${state.workRouteFilter === 'orchestration' ? 'is-active' : ''}" data-action="set-wr-filter" data-filter="orchestration">编排 ${state.runs.length || ''}</button>
        </div>
      </div>

      ${smart ? `
        <div class="fd-card" data-testid="wr-routing-health-strip">
          <div class="fd-row-between">
            <div class="fd-wrap">
              <span class="fd-pill is-${activeCooldowns.length > 0 ? 'danger' : 'success'}">
                <span class="fd-status-dot is-${activeCooldowns.length > 0 ? 'danger' : 'success'}"></span>
                ${activeCooldowns.length > 0 ? `冷却 ${activeCooldowns.length}` : '路由健康'}
              </span>
              <span class="fd-pill is-info">并发 ${totalWorking}/${totalCap}</span>
            </div>
            <button class="fd-btn is-sm is-ghost" data-testid="toggle-wr-strip-btn" data-action="toggle-wr-strip">
              ${state.workRouteStripExpanded ? '收起态势' : '熔断/水位'} ${ICONS.chevronDown}
            </button>
          </div>
          ${state.workRouteStripExpanded ? renderWaterlineAndCooldownBody('wr') : ''}
        </div>
      ` : ''}

      ${renderDispatchBanner()}

      ${showGates && pendingGates.length > 0 ? pendingGates.map((g) => `
        <section class="fd-callout is-danger" data-testid="gate-card-${g.id}">
          <div class="fd-callout-head">
            <span>待裁决 Gate · #${g.ticketKey}</span>
            <span class="fd-pill is-danger">P0a 最高优</span>
          </div>
          <div><strong>${escapeHtml(g.title)}</strong></div>
          <div>${escapeHtml(g.detail)}</div>
          <div class="fd-wrap">
            ${g.options.map((opt, idx) => `
              <button class="fd-btn is-sm ${idx === 0 ? 'is-primary' : ''}" data-testid="resolve-gate-${g.id}-${idx}" data-action="resolve-gate" data-gate="${g.id}" data-opt="${escapeHtml(opt)}">${escapeHtml(opt)}</button>
            `).join('')}
          </div>
        </section>
      `).join('') : ''}

      ${showTickets ? visibleTickets.map((t) => `
        <article class="fd-card" data-testid="wr-ticket-${t.key}">
          <div class="fd-row-between">
            <div class="fd-row" style="min-width:0;flex:1;">
              <span class="fd-key">#${t.key}</span>
              <span class="fd-card-title">${escapeHtml(t.title)}</span>
            </div>
            <span class="fd-pill is-${t.state === 'blocked' ? 'danger' : 'info'}">
              <span class="fd-status-dot is-${t.state === 'blocked' ? 'danger' : 'info'}"></span>
              ${t.state === 'blocked' ? '阻塞' : '运行中'}
            </span>
          </div>
          <div class="fd-card-sub">${escapeHtml(t.agent)} · ${escapeHtml(t.surface)} · ${escapeHtml(t.branch)}${t.pr ? ` · ${t.pr}` : ''} · ${t.updated}</div>
        </article>
      `).join('') : ''}

      ${showRuns && state.runs.length > 0 ? state.runs.map((r) => `
        <article class="fd-card" data-testid="wr-run-${r.id}">
          <div class="fd-row-between">
            <span class="fd-card-title">${ICONS.layers} ${escapeHtml(r.title)}</span>
            <span class="fd-pill is-info">${r.wavesDone}</span>
          </div>
          <div class="fd-card-sub">领队：${escapeHtml(r.coordinator)} · 活跃 Worker ${r.activeWorkers}</div>
        </article>
      `).join('') : ''}
    `;
  }

  function renderNewDemandView() {
    const smart = FlowDeckLogic.getEffectiveSmartRouting(state);
    const roster = FlowDeckLogic.getActiveRoster(state);
    const fakeTicket = {
      key: 'NEW',
      title: state.demandForm.title || '未命名需求',
      body: state.demandForm.body || '',
      labels: [],
    };
    const plan = FlowDeckLogic.resolveSingleTicketDispatch(state, fakeTicket, {
      track: state.demandForm.trackOverride || undefined,
      roleKey: state.demandForm.roleOverride || undefined,
      isolation: state.demandForm.isolationOverride || undefined,
    });

    return `
      <div class="fd-subview-header">
        <button class="fd-icon-btn" data-testid="subview-back-btn" data-action="close-subview">${ICONS.arrowLeft}</button>
        <span class="fd-subview-title">新建需求 · ${smart ? '自动分配预览' : '单 Agent 派发'}</span>
      </div>

      <div class="fd-main" data-testid="fd-main">
        <div class="fd-field">
          <label class="fd-label">需求标题（实时触发 0-Token 分轨与角色匹配）</label>
          <input class="fd-input" data-testid="demand-title-input" value="${escapeHtml(state.demandForm.title)}" data-input="demand-title" />
        </div>
        <div class="fd-field">
          <label class="fd-label">需求说明</label>
          <textarea class="fd-textarea" data-input="demand-body">${escapeHtml(state.demandForm.body)}</textarea>
        </div>

        ${smart ? `
          <section class="fd-card" data-testid="demand-auto-preview">
            <div class="fd-row-between">
              <span class="fd-card-title">${ICONS.zap} 自动分配预判 (0 LLM Token)</span>
              <span class="fd-pill is-${TRACK_META[plan.trackInfo.track].tone}">${TRACK_META[plan.trackInfo.track].label}</span>
            </div>
            <div class="fd-card-sub">${escapeHtml(plan.trackInfo.tier)} · ${escapeHtml(plan.trackInfo.reason)}</div>

            <div class="fd-grid-2">
              <div class="fd-field">
                <label class="fd-label">轨道覆盖</label>
                <select class="fd-select" data-change="demand-track">
                  <option value="" ${!state.demandForm.trackOverride ? 'selected' : ''}>自动 (${TRACK_META[plan.trackInfo.track].short})</option>
                  <option value="deep" ${state.demandForm.trackOverride === 'deep' ? 'selected' : ''}>Deep (深度)</option>
                  <option value="balanced" ${state.demandForm.trackOverride === 'balanced' ? 'selected' : ''}>Balanced (均衡)</option>
                  <option value="execution" ${state.demandForm.trackOverride === 'execution' ? 'selected' : ''}>Exec (执行)</option>
                </select>
              </div>
              <div class="fd-field">
                <label class="fd-label">Top-1 角色 (Q1=B 必选)</label>
                <select class="fd-select" data-testid="demand-role-select" data-change="demand-role">
                  <option value="" ${!state.demandForm.roleOverride ? 'selected' : ''}>自动：${escapeHtml(plan.roleMatch.role.name)}</option>
                  ${roster.map((r) => `<option value="${r.roleKey}" ${state.demandForm.roleOverride === r.roleKey ? 'selected' : ''}>${escapeHtml(r.name)} (${r.layer})</option>`).join('')}
                </select>
              </div>
            </div>

            ${plan.autoEscalateWT ? `
              <div class="fd-callout is-warning" data-testid="demand-worktree-collision-callout">
                <div><strong>${ICONS.gitBranch} 碰撞避险 (Q2=A)</strong>：检测到 #${plan.collisionTicket} 正在本仓运行，已自动升格为独立 <strong>Ticket Worktree</strong> 避撞。</div>
              </div>
            ` : ''}

            <div class="fd-label">实时 4 跳备用链（主跳故障自动顺延）</div>
            <div class="fd-hop-list">
              ${plan.chain.hops.map((h) => {
                const isSelected = plan.chain.selected && plan.chain.selected.hopIndex === h.hopIndex;
                const cls = isSelected ? 'is-selected' : (h.health.includes('cooled') ? 'is-cooled' : (h.health === 'cap_full' ? 'is-full' : ''));
                return `
                  <div class="fd-hop-row ${cls}">
                    <div class="fd-row-between">
                      <span class="fd-row" style="gap:4px;">
                        <span class="fd-hop-rank">${h.hopIndex === 0 ? '主' : `备${h.hopIndex}`}</span>
                        <strong class="fd-mono">${h.agent}</strong>
                        <span class="fd-muted fd-ellipsis">${escapeHtml(h.model)}</span>
                      </span>
                      <span class="fd-pill is-${isSelected ? 'info' : (h.health.includes('cooled') ? 'danger' : (h.health === 'cap_full' ? 'warning' : 'muted'))}">
                        ${isSelected ? '生效' : escapeHtml(h.healthLabel)}
                      </span>
                    </div>
                    ${h.fidelity.notes.length > 0 ? `<div class="fd-muted">${escapeHtml(h.fidelity.notes[0])}</div>` : ''}
                  </div>
                `;
              }).join('')}
            </div>
          </section>
        ` : `
          <section class="fd-card">
            <div class="fd-card-title">纯净单 Agent 派发</div>
            <div class="fd-card-sub">智能路由已关闭：将直接提交工单并用 <span class="fd-code-chip">${escapeHtml(plan.selectedAgent)}</span> 开启新会话。</div>
          </section>
        `}
      </div>

      <div class="fd-sticky-actions">
        <button class="fd-btn is-lg" data-action="close-subview">取消</button>
        <button class="fd-btn is-primary is-lg is-flex" data-testid="submit-demand-btn" data-action="submit-demand">
          ${ICONS.play} ${smart ? '提交并自动分配' : '提交并派发'}
        </button>
      </div>
    `;
  }

  function renderConfirmDispatchView() {
    const ticket = state.tickets.find((t) => t.key === state.confirmDraft.ticketKey) || state.tickets[0];
    const smart = FlowDeckLogic.getEffectiveSmartRouting(state);
    const roster = FlowDeckLogic.getActiveRoster(state);
    const plan = FlowDeckLogic.resolveSingleTicketDispatch(state, ticket, {
      hopIndex: state.confirmDraft.hopIndex !== null ? state.confirmDraft.hopIndex : undefined,
      agent: state.confirmDraft.agentOverride || undefined,
      surface: state.confirmDraft.surface !== 'auto' ? state.confirmDraft.surface : undefined,
      isolation: state.confirmDraft.isolation,
      roleKey: state.confirmDraft.roleKey || undefined,
    });

    return `
      <div class="fd-subview-header">
        <button class="fd-icon-btn" data-testid="subview-back-btn" data-action="close-subview">${ICONS.arrowLeft}</button>
        <span class="fd-subview-title">确认派发 · #${ticket.key} ${escapeHtml(ticket.title)}</span>
      </div>

      <div class="fd-main" data-testid="fd-main">
        ${smart && plan.chain ? `
          <section class="fd-card" data-testid="confirm-hops-card">
            <div class="fd-row-between">
              <span class="fd-card-title">4 跳候选快选（手动覆盖不自动跳链）</span>
              <span class="fd-pill is-${TRACK_META[plan.trackInfo.track].tone}">${TRACK_META[plan.trackInfo.track].short}</span>
            </div>
            <div class="fd-hop-list">
              ${plan.chain.hops.map((h) => {
                const isSelected = (state.confirmDraft.hopIndex !== null ? state.confirmDraft.hopIndex === h.hopIndex : (plan.chain.selected && plan.chain.selected.hopIndex === h.hopIndex));
                const cls = isSelected ? 'is-selected' : (h.health.includes('cooled') ? 'is-cooled' : (h.health === 'cap_full' ? 'is-full' : ''));
                return `
                  <button class="fd-hop-row is-clickable ${cls}" style="text-align:left;width:100%;" data-testid="confirm-hop-${h.hopIndex}" data-action="pick-confirm-hop" data-hop="${h.hopIndex}">
                    <div class="fd-row-between">
                      <span class="fd-row" style="gap:4px;">
                        <span class="fd-hop-rank">${h.hopIndex === 0 ? '主' : `备${h.hopIndex}`}</span>
                        <strong class="fd-mono">${h.agent}</strong>
                        <span class="fd-muted">${escapeHtml(h.model)} · ${escapeHtml(h.effort)}</span>
                      </span>
                      <span class="fd-pill is-${isSelected ? 'info' : (h.health.includes('cooled') ? 'danger' : (h.health === 'cap_full' ? 'warning' : 'muted'))}">
                        ${isSelected ? '已选' : escapeHtml(h.healthLabel)}
                      </span>
                    </div>
                    ${h.fidelity.notes.length > 0 ? `<div class="fd-muted">${escapeHtml(h.fidelity.notes[0])}</div>` : ''}
                  </button>
                `;
              }).join('')}
            </div>
          </section>
        ` : ''}

        <section class="fd-card">
          <div class="fd-card-title">派发目标与参数</div>
          <div class="fd-grid-2">
            <div class="fd-field">
              <label class="fd-label">派发模式</label>
              <select class="fd-select" data-change="confirm-isolation">
                <option value="current" ${plan.isolation === 'current' ? 'selected' : ''}>当前工作区新会话</option>
                <option value="new-child" ${plan.isolation === 'new-child' ? 'selected' : ''}>独立 Ticket Worktree</option>
              </select>
            </div>
            <div class="fd-field">
              <label class="fd-label">会话形态 (Surface)</label>
              <select class="fd-select" data-change="confirm-surface">
                <option value="auto" ${state.confirmDraft.surface === 'auto' ? 'selected' : ''}>跟随 Orca 设置（自动）</option>
                <option value="chat" ${state.confirmDraft.surface === 'chat' ? 'selected' : ''}>Chat 会话</option>
                <option value="terminal" ${state.confirmDraft.surface === 'terminal' ? 'selected' : ''}>终端会话</option>
              </select>
            </div>
          </div>
          ${smart ? `
            <div class="fd-field">
              <label class="fd-label">注入角色 (仅写入离线规格，0 领队开销)</label>
              <select class="fd-select" data-change="confirm-role">
                <option value="" ${!state.confirmDraft.roleKey ? 'selected' : ''}>自动：${escapeHtml(plan.roleMatch.role.name)} (${plan.roleMatch.role.personaBytes} B)</option>
                ${roster.map((r) => `<option value="${r.roleKey}" ${state.confirmDraft.roleKey === r.roleKey ? 'selected' : ''}>${escapeHtml(r.name)} (${r.personaBytes} B)</option>`).join('')}
              </select>
            </div>
          ` : ''}
          <div class="fd-muted">生效解析：${escapeHtml(plan.precedence)}</div>
        </section>
      </div>

      <div class="fd-sticky-actions">
        <button class="fd-btn is-lg" data-action="close-subview">取消</button>
        <button class="fd-btn is-primary is-lg is-flex" data-testid="confirm-dispatch-submit-btn" data-action="submit-confirm-dispatch">
          ${ICONS.play} 确认派发 (${escapeHtml(plan.selectedAgent)})
        </button>
      </div>
    `;
  }

  function renderMapOrchestrationView() {
    const preview = FlowDeckLogic.precomputeMapOrchestration(state, state.tickets, state.mapOverrides);
    const m = preview.metrics;

    return `
      <div class="fd-subview-header">
        <button class="fd-icon-btn" data-testid="subview-back-btn" data-action="close-subview">${ICONS.arrowLeft}</button>
        <span class="fd-subview-title">Map #105 · 一键自动分配编排预览</span>
      </div>

      <div class="fd-main" data-testid="fd-main">
        <section class="fd-card" data-testid="map-precompute-summary">
          <div class="fd-row-between">
            <span class="fd-card-title">${ICONS.zap} Worker 确定性预计算完成</span>
            <span class="fd-pill is-success">0 路由 MCP</span>
          </div>
          <div class="fd-wrap">
            <span class="fd-pill is-info">领队载荷 34.9k → ${(m.unifiedChars / 1000).toFixed(1)}k 字 (-${m.savedPct}%)</span>
            <span class="fd-pill is-muted">约省 ~${(m.savedTokens / 1000).toFixed(1)}k tok</span>
          </div>
          <div class="fd-card-sub">
            已离线落盘 <span class="fd-code-chip">specs/*.md</span> + <span class="fd-code-chip">plan.json (4跳)</span> + <span class="fd-code-chip">coordinator-pack.md</span>（仅内联 <span class="fd-code-chip">retry-1</span>；3 次失败触发人工硬门控 Q3=A）。
          </div>
        </section>

        ${preview.coordinator.switched ? `
          <div class="fd-callout is-warning" data-testid="coordinator-failover-preview">
            <div class="fd-callout-head"><span>领队路由自动避险 (Q4=A 诚实披露)</span></div>
            <div>Balanced 主跳 <strong>claude</strong> 不可用，启动 Coordinator Chat 时将自动切换至 <strong>${escapeHtml(preview.coordinator.hop.agent)}</strong>（${escapeHtml(preview.coordinator.reason)}）。</div>
          </div>
        ` : `
          <div class="fd-card">
            <div class="fd-row-between">
              <span class="fd-card-title">Coordinator 领队路由 (Balanced)</span>
              <span class="fd-pill is-success">${escapeHtml(preview.coordinator.hop.agent)} · 就绪</span>
            </div>
          </div>
        `}

        ${preview.waves.map((w) => `
          <section class="fd-wave-box" data-testid="map-wave-${w.waveNum}">
            <div class="fd-row-between">
              <span class="fd-card-title">波次 ${w.waveNum} (${w.items.length} 票并行)</span>
              <span class="fd-muted" style="white-space:nowrap;">Deep &gt; Bal &gt; Exec</span>
            </div>
            ${w.items.map((it) => `
              <div class="fd-wave-item" data-testid="map-wave-ticket-${it.ticket.key}">
                <div class="fd-row-between">
                  <div class="fd-row" style="min-width:0;flex:1;">
                    <span class="fd-key">#${it.ticket.key}</span>
                    <span class="fd-card-title">${escapeHtml(it.ticket.title)}</span>
                  </div>
                </div>
                <div class="fd-wrap">
                  ${preview.smart ? `<span class="fd-pill is-${TRACK_META[it.trackInfo.track].tone}">${TRACK_META[it.trackInfo.track].short}</span>` : ''}
                  ${it.roleMatch ? `<span class="fd-pill is-muted">${escapeHtml(it.roleMatch.role.name)}</span>` : ''}
                  <span class="fd-pill is-${it.hopIndex > 0 ? 'warning' : 'info'}">${escapeHtml(it.selectedAgent)}${it.hopIndex > 0 ? ` (备${it.hopIndex})` : ''}</span>
                  <span class="fd-pill is-${it.isolation === 'new-child' ? 'purple' : 'muted'}">${it.isolation === 'new-child' ? 'Ticket Worktree' : '当前工作区'}</span>
                  ${it.ticket.readOnly ? '<span class="fd-pill is-success">只读清单 ≤80 文件</span>' : ''}
                </div>
                ${it.writeConflictNote ? `<div class="fd-muted" style="color:var(--fd-purple-text);">${escapeHtml(it.writeConflictNote)}</div>` : ''}
                ${it.concEdgeNote ? `<div class="fd-muted" style="color:var(--fd-warning-text);">${escapeHtml(it.concEdgeNote)}</div>` : ''}
                ${it.fidelityNotes.length > 0 ? `<div class="fd-muted">${escapeHtml(it.fidelityNotes[0])}</div>` : ''}
                <div class="fd-row-between">
                  <span class="fd-muted fd-ellipsis">${it.retry1 ? `内联 retry-1: ${it.retry1.agent}` : '无次级备用'}</span>
                  <select class="fd-select" style="width:auto;flex:0 0 auto;height:22px;padding:0 5px;font-size:11px;" data-change="map-ticket-agent" data-key="${it.ticket.key}">
                    <option value="">自动 (${it.selectedAgent})</option>
                    ${Object.values(AGENTS).map((a) => `<option value="${a.id}" ${(state.mapOverrides[it.ticket.key]?.agent === a.id) ? 'selected' : ''}>手动: ${a.name}</option>`).join('')}
                  </select>
                </div>
              </div>
            `).join('')}
          </section>
        `).join('')}
      </div>

      <div class="fd-sticky-actions">
        <button class="fd-btn is-lg" data-action="close-subview">取消</button>
        <button class="fd-btn is-primary is-lg is-flex" data-testid="launch-coordinator-btn" data-action="launch-map-coordinator">
          ${ICONS.play} 启动编排领队 (${m.ticketCount} 张)
        </button>
      </div>
    `;
  }

  function renderRoleRosterCard() {
    const roster = FlowDeckLogic.getActiveRoster(state);
    const q = state.rosterQuery.trim().toLowerCase();
    const filtered = roster.filter((r) => !q || r.name.toLowerCase().includes(q) || r.roleKey.toLowerCase().includes(q) || r.keywords.some((k) => k.includes(q)));
    const packEnabled = state.config.prompts.sources[0].enabled;

    return `
      <section class="fd-card" data-testid="role-roster-card">
        <div class="fd-row-between">
          <span class="fd-card-title">${ICONS.users} 角色名录 (${roster.length})</span>
          <button class="fd-btn is-sm" data-testid="toggle-roster-btn" data-action="toggle-roster">
            ${state.rosterExpanded ? '收起' : '展开管理'}
          </button>
        </div>
        <div class="fd-card-sub">受 <span class="fd-code-chip">modules.smartRouting</span> 统一纳管（Q2=C），日常静默生效（Q1=B 必选 Top-1），正文仅写 Worker 离线规格（≤3 KiB · 领队 0 B）。</div>

        ${state.rosterExpanded ? `
          <div class="fd-row-between">
            <span class="fd-label">挂载外部角色包 (agency-agents)</span>
            <button class="fd-switch" role="switch" aria-checked="${packEnabled}" data-testid="toggle-pack-source-btn" data-action="toggle-pack-source"></button>
          </div>
          <div class="fd-search-wrap">
            <span class="fd-search-icon">${ICONS.search}</span>
            <input class="fd-input" placeholder="搜索角色名 / 关键词…" value="${escapeHtml(state.rosterQuery)}" data-testid="roster-search-input" data-input="roster-query" />
          </div>
          ${filtered.map((r) => `
            <div class="fd-hop-row" data-testid="roster-item-${r.roleKey.replace(/\//g, '-')}">
              <div class="fd-row-between">
                <strong style="font-size:11.5px;">${escapeHtml(r.name)}</strong>
                <span class="fd-pill is-${r.layer === 'workspace-override' ? 'purple' : (r.layer === 'user-pack' ? 'info' : 'muted')}">${r.layer}</span>
              </div>
              <div class="fd-muted">${escapeHtml(r.summary)}</div>
              <div class="fd-row-between">
                <span class="fd-mono fd-muted fd-ellipsis" title="${escapeHtml(r.roleKey)}">${escapeHtml(r.roleKey)} · ${r.personaBytes} B</span>
                <select class="fd-select" style="width:auto;flex:0 0 auto;height:22px;padding:0 5px;font-size:11px;" data-testid="roster-track-${r.roleKey.replace(/\//g, '-')}" data-change="roster-track" data-role="${r.roleKey}">
                  <option value="deep" ${r.track === 'deep' ? 'selected' : ''}>Deep</option>
                  <option value="balanced" ${r.track === 'balanced' ? 'selected' : ''}>Balanced</option>
                  <option value="execution" ${r.track === 'execution' ? 'selected' : ''}>Exec</option>
                </select>
              </div>
            </div>
          `).join('')}
        ` : ''}
      </section>
    `;
  }

  function renderEnvSettingsView() {
    const smart = FlowDeckLogic.getEffectiveSmartRouting(state);
    const sec = state.subview.section || 'env';
    const segments = smart
      ? [
          { id: 'env', label: '环境' },
          { id: 'routing', label: '路由' },
          { id: 'skills', label: '技能' },
          { id: 'settings', label: '设置' },
        ]
      : [
          { id: 'env', label: '环境' },
          { id: 'skills', label: '技能' },
          { id: 'settings', label: '设置' },
        ];
    const activeSec = segments.some((s) => s.id === sec) ? sec : 'env';

    let bodyHtml = '';
    if (activeSec === 'routing') {
      bodyHtml = `
        <section class="fd-card" data-testid="routing-master-card">
          <div class="fd-row-between">
            <span class="fd-card-title">${ICONS.zap} 智能路由模块 (总开关)</span>
            <button class="fd-switch" role="switch" aria-checked="${state.config.modules.smartRouting}" data-testid="master-smart-routing-switch" data-action="toggle-master-smart-routing"></button>
          </div>
          <div class="fd-card-sub">关闭即无损退化为纯净工单/技能工作流；配置与冷却记录保留不删。</div>
          <div class="fd-wrap">
            <button class="fd-btn is-sm" data-testid="auto-recommend-tracks-btn" data-action="auto-recommend">智能推荐三轨</button>
            <button class="fd-btn is-sm" data-action="scroll-to-roster">角色名录 (${FlowDeckLogic.getActiveRoster(state).length})</button>
            <button class="fd-btn is-sm is-ghost" data-action="toggle-fidelity-banner">${state.fidelityBannerExpanded ? '收起' : 'Q3=B 保真说明'}</button>
          </div>
          ${state.fidelityBannerExpanded ? `
            <div class="fd-callout is-info">
              dsh 在 Path A 自动剥离模型/强度，Path B 锁 Chat；opencode 新建 Worktree 剥离模型，--retry-of 复用保留；claude ultracode 在 Path A 降档 high。
            </div>
          ` : ''}
        </section>

        ${renderWaterlineAndCooldownBody('env')}

        <section class="fd-card" data-testid="tracks-summary-card">
          <div class="fd-card-title">三轨主路由与 4 跳备用链</div>
          ${['deep', 'balanced', 'execution'].map((tid) => {
            const chain = FlowDeckLogic.compileFallbackChain(state, tid, null, 'path-b', 'current');
            const isEditing = state.routingTrackEdit === tid;
            return `
              <div class="fd-hop-row" data-testid="track-summary-${tid}">
                <div class="fd-row-between">
                  <span class="fd-wrap">
                    <span class="fd-pill is-${TRACK_META[tid].tone}">${TRACK_META[tid].label}</span>
                    <strong class="fd-mono">${chain.hops[0].agent}</strong>
                  </span>
                  <button class="fd-btn is-sm is-ghost" data-action="toggle-track-edit" data-track="${tid}">${isEditing ? '完成' : '编辑'}</button>
                </div>
                <div class="fd-muted">
                  备链：${chain.hops.slice(1).map((h) => `${h.agent}${h.health !== 'ready' ? `(${h.health === 'cap_full' ? '满' : '冷'})` : ''}`).join(' → ')}
                </div>
                ${isEditing ? `
                  <div class="fd-field" style="margin-top:4px;">
                    <label class="fd-label">主路由 Agent</label>
                    <select class="fd-select" data-change="track-primary-agent" data-track="${tid}">
                      ${Object.values(AGENTS).map((a) => `<option value="${a.id}" ${state.config.routing.tracks[tid].agent === a.id ? 'selected' : ''}>${a.name}</option>`).join('')}
                    </select>
                  </div>
                ` : ''}
              </div>
            `;
          }).join('')}
        </section>

        <section class="fd-card" data-testid="concurrency-policy-card">
          <div class="fd-row-between">
            <span class="fd-card-title">并发上限与溢出策略</span>
            <button class="fd-btn is-sm is-ghost" data-action="toggle-caps-card">${state.capsExpanded ? '收起' : '展开'}</button>
          </div>
          <div class="fd-card-sub">默认策略：<span class="fd-code-chip">${state.config.routing.concurrency.overflowPolicy === 'spillover' ? '满并发同波溢出分流' : '保守串行排队'}</span></div>
          ${state.capsExpanded ? `
            <div class="fd-grid-2">
              <div class="fd-field">
                <label class="fd-label">溢出策略</label>
                <select class="fd-select" data-change="overflow-policy">
                  <option value="spillover" ${state.config.routing.concurrency.overflowPolicy === 'spillover' ? 'selected' : ''}>同波溢出分流 (推荐)</option>
                  <option value="serial" ${state.config.routing.concurrency.overflowPolicy === 'serial' ? 'selected' : ''}>保守串行排队</option>
                </select>
              </div>
              <div class="fd-field">
                <label class="fd-label">claude 并发上限</label>
                <select class="fd-select" data-change="claude-cap">
                  <option value="1" ${state.config.routing.agentPolicies.claude.maxConcurrent === 1 ? 'selected' : ''}>1</option>
                  <option value="2" ${state.config.routing.agentPolicies.claude.maxConcurrent === 2 ? 'selected' : ''}>2</option>
                  <option value="3" ${state.config.routing.agentPolicies.claude.maxConcurrent === 3 ? 'selected' : ''}>3</option>
                  <option value="0" ${state.config.routing.agentPolicies.claude.maxConcurrent === null ? 'selected' : ''}>不限</option>
                </select>
              </div>
            </div>
          ` : ''}
        </section>

        ${renderRoleRosterCard()}
      `;
    } else if (activeSec === 'env') {
      bodyHtml = `
        <section class="fd-card">
          <div class="fd-row-between">
            <span class="fd-card-title">工单后端与宿主兼容</span>
            <span class="fd-pill is-success">全部通过</span>
          </div>
          <div class="fd-card-sub">后端：<span class="fd-code-chip">GitHub (mm-zcx/Orca-plugin)</span></div>
          <div class="fd-card-sub">Orca 兼容层：<span class="fd-code-chip">1.4.315 · Host API 1.10</span> · 8 权限 / 1 只观测 Hook · 已防护 <span class="fd-code-chip">relayed-wsl:</span></div>
        </section>
        ${state.coexistenceDetected ? `
          <section class="fd-callout is-warning">
            <div class="fd-callout-head"><span>旧插件共存卸载建议 (ADR-0008 Q4=A)</span></div>
            <div class="fd-mono" style="font-size:10.5px;">orca plugin uninstall mattpocock-deck<br/>orca plugin uninstall team-agent-router</div>
            <button class="fd-btn is-sm" data-action="simulate-uninstall-legacy">模拟已完成卸载（消除提示）</button>
          </section>
        ` : ''}
      `;
    } else if (activeSec === 'skills') {
      bodyHtml = `
        <section class="fd-card">
          <div class="fd-row-between">
            <span class="fd-card-title">统一技能清单</span>
            <span class="fd-pill is-success">已同步</span>
          </div>
          <div class="fd-card-sub">真源：<span class="fd-code-chip">~/.agents/skills/.flowdeck-skills.json</span>（已只读合并旧 Deck + TAR 哈希基线，未改动旧清单）。</div>
        </section>
      `;
    } else {
      bodyHtml = `
        <section class="fd-card" data-testid="settings-master-switch-card">
          <div class="fd-row-between">
            <span class="fd-card-title">智能路由模块 (modules.smartRouting)</span>
            <button class="fd-switch" role="switch" aria-checked="${state.config.modules.smartRouting}" data-testid="settings-smart-routing-switch" data-action="toggle-master-smart-routing"></button>
          </div>
          <div class="fd-card-sub">${state.config.modules.smartRouting ? '已开启：三轨路由、并发溢出、双粒度冷却与角色名录生效中。' : '已关闭：已隐藏所有路由/冷却/角色界面与探针，可随时无损开启。'}</div>
        </section>

        <section class="fd-card">
          <div class="fd-card-title">统一配置真源 (config.json · dispatch)</div>
          <div class="fd-grid-2">
            <div class="fd-field">
              <label class="fd-label">全局默认 Agent</label>
              <select class="fd-select" data-change="global-agent">
                ${Object.values(AGENTS).map((a) => `<option value="${a.id}" ${state.config.dispatch.agent === a.id ? 'selected' : ''}>${a.name}</option>`).join('')}
              </select>
            </div>
            <div class="fd-field">
              <label class="fd-label">默认会话形态</label>
              <select class="fd-select" data-change="global-surface">
                <option value="auto" ${state.config.dispatch.launchSurface === 'auto' ? 'selected' : ''}>跟随 Orca (自动)</option>
                <option value="chat" ${state.config.dispatch.launchSurface === 'chat' ? 'selected' : ''}>Chat 会话</option>
                <option value="terminal" ${state.config.dispatch.launchSurface === 'terminal' ? 'selected' : ''}>终端会话</option>
              </select>
            </div>
          </div>
          <div class="fd-divider"></div>
          <div class="fd-muted">宿主基础设施设置（仅 4 项，位于 Orca 设置 → 插件 → Orca FlowDeck）：<span class="fd-code-chip">dataDir</span> · <span class="fd-code-chip">notificationsEnabled</span> · <span class="fd-code-chip">dispatchAutoFocus</span> · <span class="fd-code-chip">deliveryAutoEnter</span></div>
        </section>
      `;
    }

    return `
      <div class="fd-subview-header" data-testid="env-settings-header">
        <button class="fd-icon-btn" data-testid="subview-back-btn" data-action="close-subview">${ICONS.arrowLeft}</button>
        <span class="fd-subview-title">环境与设置</span>
      </div>
      <div class="fd-tabbar-wrap">
        <div class="fd-segbar" data-testid="env-settings-segbar">
          ${segments.map((s) => `
            <button class="fd-seg ${activeSec === s.id ? 'is-active' : ''}" data-testid="env-seg-${s.id}" data-action="open-env-section" data-section="${s.id}">${s.label}</button>
          `).join('')}
        </div>
      </div>
      <div class="fd-main" data-testid="fd-main">
        ${bodyHtml}
      </div>
    `;
  }

  function renderStatusBar(sb) {
    return `
      <footer class="orca-statusbar" data-testid="orca-statusbar">
        <button class="orca-sb-item ${sb.work.tone}" data-testid="sb-flowdeck-work" data-action="sb-work-click" data-target="${sb.work.target}" title="${escapeHtml(sb.work.tooltip)}">
          ${escapeHtml(sb.work.label)}
        </button>
        <button class="orca-sb-item ${sb.env.tone}" data-testid="sb-flowdeck-env" data-action="open-env-section" data-section="${sb.env.target}" title="${escapeHtml(sb.env.tooltip)}">
          ${escapeHtml(sb.env.label)}
        </button>
      </footer>
    `;
  }

  function renderInspector(sb) {
    const smart = FlowDeckLogic.getEffectiveSmartRouting(state);
    const activeCooldowns = state.cooldowns.filter((c) => c.expiresAt === null || c.expiresAt > state.now);
    const sample108 = FlowDeckLogic.resolveSingleTicketDispatch(state, state.tickets[0]);

    return `
      <aside class="inspector" data-testid="state-inspector">
        <div class="insp-head">
          <div>
            <div class="insp-title">ADR-0008 / ADR-0009 实时契约透视与验证台</div>
            <div class="fd-muted">验证目标：3-Tab 极简工作台 + 环境与设置 3/4 分区自适应 + 280–380px 零溢出</div>
          </div>
          <span class="fd-pill is-${smart ? 'success' : 'muted'}">smartRouting: ${smart ? 'ON' : 'OFF'}</span>
        </div>

        <section class="insp-section">
          <div class="insp-section-title">
            <span>一、核心信息架构落位（待拍板要点）</span>
          </div>
          <div class="insp-kv">
            <span class="insp-k">一级导航壳层</span>
            <span class="insp-v">恒定 3 Tab（看板 / 地图 / 运行态），绝不向 280px 侧栏塞第 4/5 一级 Tab</span>
            <span class="insp-k">模块总开关</span>
            <span class="insp-v"><code>modules.smartRouting</code> 单开关（ADR-0008 Q2=C）+ 本仓预设可独立关闭</span>
            <span class="insp-k">水位/冷却/熔断</span>
            <span class="insp-v"><strong>双落位</strong>：运行态顶部折叠态势条（随手看+两步熔断）+ 环境与设置「路由」完整管理（<code>routing#cooldowns</code> 落点）</span>
            <span class="insp-k">角色名录落位</span>
            <span class="insp-v">路由区按需折叠卡 + 需求/确认派发内联选择器（日常零噪音，Q1=B 必选 Top-1 仅入 Worker 离线规格）</span>
            <span class="insp-k">2 项状态栏</span>
            <span class="insp-v"><code>flowdeck-work</code>（<strong>${sb.work.priority}</strong>：${escapeHtml(sb.work.label)}）+ <code>flowdeck-env</code>（${escapeHtml(sb.env.label)}）</span>
          </div>
        </section>

        <section class="insp-section">
          <div class="insp-section-title">
            <span>二、实时契约快照 (#108 预判 + 冷却/水位)</span>
          </div>
          <div class="insp-kv">
            <span class="insp-k">#108 生效解析</span>
            <span class="insp-v">${escapeHtml(sample108.precedence)} → <code>${escapeHtml(sample108.selectedAgent)}</code>（${escapeHtml(sample108.isolation)}）</span>
            <span class="insp-k">碰撞升格 (Q2=A)</span>
            <span class="insp-v">${sample108.autoEscalateWT ? `已触发（检测到 #${sample108.collisionTicket} 运行中 → 自动新开 Ticket Worktree）` : '未触发'}</span>
            <span class="insp-k">活跃冷却</span>
            <span class="insp-v">${activeCooldowns.length === 0 ? '0 项' : activeCooldowns.map((c) => `${c.key} (${formatRemaining(c.expiresAt, state.now)})`).join('；')}</span>
            <span class="insp-k">最近动作</span>
            <span class="insp-v">${escapeHtml(state.lastDecision ? state.lastDecision.summary : '—')}</span>
          </div>
        </section>

        <section class="insp-section">
          <div class="insp-section-title">
            <span>三、一键交互场景直达（自检与评审快捷入口）</span>
          </div>
          <div class="fd-wrap">
            <button class="fd-btn is-sm" data-testid="insp-open-demand" data-action="open-new-demand">打开「新建需求自动分配」</button>
            <button class="fd-btn is-sm" data-testid="insp-open-map-orch" data-action="open-map-orch">打开「Map 一键预计算编排」</button>
            <button class="fd-btn is-sm" data-testid="insp-open-confirm" data-action="open-confirm" data-key="108">打开「确认派发手动覆盖」</button>
            <button class="fd-btn is-sm" data-testid="insp-open-routing" data-action="open-env-section" data-section="routing">打开「环境与设置 → 路由」</button>
            <button class="fd-btn is-sm is-danger-outline" data-testid="insp-sim-all-cooled" data-action="sim-all-cooled">模拟全冷却硬拦截</button>
            <button class="fd-btn is-sm is-danger-outline" data-testid="insp-sim-uncertain" data-action="sim-uncertain">模拟 uncertain 硬停</button>
          </div>
        </section>
      </aside>
    `;
  }

  function render() {
    document.documentElement.setAttribute('data-theme', state.theme);
    const sb = FlowDeckLogic.computeStatusBar(state);

    let paneBody = '';
    if (state.subview && state.subview.kind === 'env-settings') {
      paneBody = renderEnvSettingsView();
    } else if (state.subview && state.subview.kind === 'new-demand') {
      paneBody = renderNewDemandView();
    } else if (state.subview && state.subview.kind === 'confirm-dispatch') {
      paneBody = renderConfirmDispatchView();
    } else if (state.subview && state.subview.kind === 'map-orchestration') {
      paneBody = renderMapOrchestrationView();
    } else {
      const mainHtml = state.activeTab === 'board'
        ? renderBoardView()
        : (state.activeTab === 'map-v2' ? renderMapView() : renderWorkRouteView(sb));
      paneBody = `
        ${renderPrimaryTabs(sb)}
        <main class="fd-main" data-testid="fd-main">
          ${mainHtml}
        </main>
      `;
    }

    const root = document.getElementById('workbench');
    root.innerHTML = `
      ${renderTopDemoBar()}
      <div class="wb-stage">
        <div class="orca-frame" style="--pane-width:${state.width}px" data-testid="orca-pane" data-width="${state.width}" data-theme="${state.theme}">
          <div class="orca-pane-chrome">
            <span class="orca-pane-title"><span class="orca-pane-title-dot"></span>FlowDeck</span>
            <span class="orca-pane-meta">${state.width}px · ${state.theme}</span>
          </div>
          <div class="fd-shell" data-testid="fd-panel-shell" data-active-tab="${state.activeTab}" data-subview="${state.subview ? state.subview.kind : ''}">
            ${renderTopBar(sb)}
            ${paneBody}
            ${renderPopover()}
          </div>
          ${renderStatusBar(sb)}
        </div>
        ${renderInspector(sb)}
      </div>
    `;
  }

  // ── Event Delegation ───────────────────────────────────────────────────────
  document.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.getAttribute('data-action');

    if (action === 'set-width') {
      state.width = Number(btn.getAttribute('data-width')) || 320;
      render();
    } else if (action === 'set-theme') {
      state.theme = btn.getAttribute('data-theme') || 'dark';
      render();
    } else if (action === 'set-preset') {
      const w = state.width;
      const th = state.theme;
      const targetPreset = btn.getAttribute('data-preset');
      state = createInitialState(targetPreset);
      state.width = w;
      state.theme = th;
      const layer = document.getElementById('toast-layer');
      if (layer) layer.innerHTML = '';
      render();
      if (targetPreset === 'role_roster_open') {
        const el = document.querySelector('[data-testid="role-roster-card"]');
        if (el) el.scrollIntoView({ block: 'start' });
      }
    } else if (action === 'scroll-to-roster') {
      state.rosterExpanded = true;
      render();
      const el = document.querySelector('[data-testid="role-roster-card"]');
      if (el) el.scrollIntoView({ block: 'start' });
    } else if (action === 'switch-tab') {
      state.activeTab = btn.getAttribute('data-tab');
      state.subview = null;
      state.popover = null;
      render();
    } else if (action === 'toggle-popover') {
      const target = btn.getAttribute('data-popover');
      state.popover = state.popover === target ? null : target;
      render();
    } else if (action === 'close-popover') {
      state.popover = null;
      render();
    } else if (action === 'toggle-ws-pin') {
      state.workspace.pinned = !state.workspace.pinned;
      state.popover = null;
      showToast(state.workspace.pinned ? '已固定当前工作区' : '已恢复跟随 Orca 宿主');
      render();
    } else if (action === 'refresh-snapshot') {
      state.popover = null;
      showToast('已刷新当前工作区与并发快照', 'success');
      render();
    } else if (action === 'run-quick-skill') {
      const name = btn.getAttribute('data-skill');
      state.popover = null;
      state.lastDecision = { summary: `快捷技能 /${name} 已派发（底页工作台全程未隐藏）` };
      showToast(`已快捷派发 /${name}`, 'success');
      render();
    } else if (action === 'toggle-env-settings') {
      state.popover = null;
      if (state.subview && state.subview.kind === 'env-settings') {
        state.subview = null;
      } else {
        const smart = FlowDeckLogic.getEffectiveSmartRouting(state);
        const hasCd = state.cooldowns.some((c) => c.expiresAt === null || c.expiresAt > state.now);
        state.subview = { kind: 'env-settings', section: smart && hasCd ? 'routing' : 'env' };
      }
      render();
    } else if (action === 'open-env-section') {
      state.popover = null;
      const sec = btn.getAttribute('data-section') || 'env';
      const smart = FlowDeckLogic.getEffectiveSmartRouting(state);
      state.subview = { kind: 'env-settings', section: (!smart && sec === 'routing') ? 'settings' : sec };
      render();
    } else if (action === 'close-subview') {
      state.subview = null;
      render();
    } else if (action === 'open-new-demand') {
      state.popover = null;
      state.subview = { kind: 'new-demand' };
      render();
    } else if (action === 'open-confirm') {
      state.popover = null;
      const key = btn.getAttribute('data-key') || '108';
      state.confirmDraft = { ticketKey: key, hopIndex: null, agentOverride: '', surface: 'auto', isolation: 'current', roleKey: '', promptExpanded: false };
      state.subview = { kind: 'confirm-dispatch', ticketKey: key };
      render();
    } else if (action === 'pick-confirm-hop') {
      state.confirmDraft.hopIndex = Number(btn.getAttribute('data-hop'));
      render();
    } else if (action === 'open-map-orch') {
      state.popover = null;
      state.subview = { kind: 'map-orchestration' };
      render();
    } else if (action === 'quick-dispatch') {
      const key = btn.getAttribute('data-key');
      const ticket = state.tickets.find((t) => t.key === key);
      if (!ticket) return;
      const plan = FlowDeckLogic.resolveSingleTicketDispatch(state, ticket);
      if (plan.decision === 'degraded_all_cooled') {
        state.dispatchBanner = {
          tone: 'danger',
          kind: 'all_cooled',
          title: '全部备用跳均在冷却 · 严禁自动盲派',
          detail: `#${key} 的 4 跳候选全部处于冷却，请手动恢复冷却或在确认派发中选择其他 Agent。`,
        };
        state.lastDecision = { summary: `#${key} 命中 degraded_all_cooled，严格拦截禁止盲派` };
        render();
        return;
      }
      state.workRouteTickets.unshift({
        key: ticket.key,
        title: ticket.title,
        state: 'working',
        agent: plan.selectedAgent,
        surface: plan.surface === 'terminal' ? 'Terminal' : 'Chat',
        branch: plan.isolation === 'new-child' ? `ticket-${ticket.key}-auto` : 'current',
        pr: null,
        updated: '刚刚',
      });
      if (state.concurrency[plan.selectedAgent]) {
        state.concurrency[plan.selectedAgent].working += 1;
      }
      if (plan.hopIndex > 0) {
        state.dispatchBanner = {
          tone: 'warning',
          kind: 'failover',
          title: `已自动切换备用：${plan.chain.hops[0].agent} → ${plan.selectedAgent} (备${plan.hopIndex})`,
          detail: `#${key} 派发原因：${plan.reason}${plan.autoEscalateWT ? `；检测到 #${plan.collisionTicket} 运行中，已自动升格 Ticket Worktree。` : ''}`,
        };
        showToast(`FlowDeck · 已切换备用路由 (${plan.selectedAgent})`, 'warning');
      } else {
        state.dispatchBanner = {
          tone: 'success',
          kind: 'dispatched',
          title: `已派发 #${key} → ${plan.selectedAgent}`,
          detail: `${plan.smart ? `角色 ${plan.roleMatch.role.name} · 轨道 ${TRACK_META[plan.trackInfo.track].short}` : '纯净单 Agent'}${plan.autoEscalateWT ? ` · 已自动升格 Ticket Worktree 避撞` : ''}`,
        };
        showToast(`已派发 #${key} 至 ${plan.selectedAgent}`, 'success');
      }
      state.lastDecision = { summary: `Quick Dispatch #${key} → ${plan.selectedAgent} (hop=${plan.hopIndex}, iso=${plan.isolation})` };
      render();
    } else if (action === 'submit-demand') {
      const title = (state.demandForm.title || '').trim() || '新建自动化需求';
      const newKey = String(115 + state.tickets.length);
      const newTicket = {
        key: newKey,
        title,
        body: state.demandForm.body || '',
        labels: [],
        wave: 1,
        writeTargets: [],
        readOnly: false,
      };
      const plan = FlowDeckLogic.resolveSingleTicketDispatch(state, newTicket, {
        track: state.demandForm.trackOverride || undefined,
        roleKey: state.demandForm.roleOverride || undefined,
      });
      state.tickets.unshift(newTicket);
      state.workRouteTickets.unshift({
        key: newKey,
        title,
        state: 'working',
        agent: plan.selectedAgent,
        surface: 'Chat',
        branch: plan.isolation === 'new-child' ? `ticket-${newKey}-demand` : 'current',
        pr: null,
        updated: '刚刚',
      });
      state.subview = null;
      state.activeTab = 'board';
      state.dispatchBanner = {
        tone: plan.hopIndex > 0 ? 'warning' : 'success',
        kind: plan.hopIndex > 0 ? 'failover' : 'dispatched',
        title: plan.hopIndex > 0 ? `需求 #${newKey} 已自动切备用 → ${plan.selectedAgent}` : `需求 #${newKey} 已自动分配 → ${plan.selectedAgent}`,
        detail: `${plan.smart ? `轨道 ${TRACK_META[plan.trackInfo.track].label} · 角色 ${plan.roleMatch.role.name}` : '纯净直跑'}${plan.autoEscalateWT ? ` · 已自动升格独立 Ticket Worktree` : ''}`,
      };
      state.lastDecision = { summary: `新建需求 #${newKey} 自动分配至 ${plan.selectedAgent} (${plan.isolation})` };
      showToast(`需求 #${newKey} 已自动分配给 ${plan.selectedAgent}`, plan.hopIndex > 0 ? 'warning' : 'success');
      render();
    } else if (action === 'submit-confirm-dispatch') {
      const ticket = state.tickets.find((t) => t.key === state.confirmDraft.ticketKey) || state.tickets[0];
      const plan = FlowDeckLogic.resolveSingleTicketDispatch(state, ticket, {
        hopIndex: state.confirmDraft.hopIndex !== null ? state.confirmDraft.hopIndex : undefined,
        surface: state.confirmDraft.surface !== 'auto' ? state.confirmDraft.surface : undefined,
        isolation: state.confirmDraft.isolation,
        roleKey: state.confirmDraft.roleKey || undefined,
      });
      state.subview = null;
      state.activeTab = 'board';
      state.dispatchBanner = {
        tone: 'info',
        kind: 'manual',
        title: `已按手动确认派发 #${ticket.key} → ${plan.selectedAgent}`,
        detail: `bypassAutoFailover: true · ${plan.isolation === 'new-child' ? '独立 Ticket Worktree' : '当前工作区'} · ${plan.surface}`,
      };
      state.lastDecision = { summary: `Confirm Dispatch 手动覆盖 #${ticket.key} → ${plan.selectedAgent} (bypassAutoFailover=true)` };
      showToast(`已手动派发 #${ticket.key} (${plan.selectedAgent})`, 'success');
      render();
    } else if (action === 'launch-map-coordinator') {
      const preview = FlowDeckLogic.precomputeMapOrchestration(state, state.tickets, state.mapOverrides);
      state.runs.unshift({
        id: `run_105_${Date.now().toString().slice(-3)}`,
        title: `Map #105 自动编排 (${preview.metrics.ticketCount} 票)`,
        status: 'running',
        coordinator: preview.coordinator.switched
          ? `${preview.coordinator.hop.agent} (Q4=A 从 claude 切备用)`
          : preview.coordinator.hop.agent,
        wavesDone: `0/${preview.metrics.waveCount}`,
        activeWorkers: preview.waves[0]?.items.length || 1,
      });
      state.subview = null;
      state.activeTab = 'workroute';
      if (preview.coordinator.switched) {
        state.dispatchBanner = {
          tone: 'warning',
          kind: 'failover',
          title: `编排领队已从 claude 切至 ${preview.coordinator.hop.agent} (Q4=A)`,
          detail: `0 路由 MCP 往返 · 省 ${preview.metrics.savedPct}% 领队上下文；原因：${preview.coordinator.reason}`,
        };
      } else {
        state.dispatchBanner = {
          tone: 'success',
          kind: 'dispatched',
          title: `已启动编排领队 (${preview.coordinator.hop.agent})`,
          detail: `已加载离线 coordinator-pack.md（${preview.metrics.waveCount} 波次 / ${preview.metrics.ticketCount} 张票 / 0 路由 MCP 往返）。`,
        };
      }
      state.lastDecision = { summary: `Map #105 启动 Coordinator (${preview.coordinator.hop.agent})，0 路由 MCP，省 ${preview.metrics.savedPct}%` };
      showToast('Coordinator Chat 已启动，进入运行态观测', preview.coordinator.switched ? 'warning' : 'success');
      render();
    } else if (action === 'dismiss-banner') {
      state.dispatchBanner = null;
      render();
    } else if (action === 'dismiss-coexistence') {
      state.coexistenceDismissed = true;
      render();
    } else if (action === 'simulate-uninstall-legacy') {
      state.coexistenceDetected = false;
      showToast('已确认卸载旧插件，共存提示已清除', 'success');
      render();
    } else if (action === 'set-wr-filter') {
      state.workRouteFilter = btn.getAttribute('data-filter');
      render();
    } else if (action === 'toggle-wr-strip') {
      state.workRouteStripExpanded = !state.workRouteStripExpanded;
      render();
    } else if (action === 'adj-load') {
      const id = btn.getAttribute('data-agent');
      const delta = Number(btn.getAttribute('data-delta'));
      if (state.concurrency[id]) {
        state.concurrency[id].working = Math.max(0, state.concurrency[id].working + delta);
      }
      render();
    } else if (action === 'toggle-manual-break') {
      state.manualBreakOpen = !state.manualBreakOpen;
      render();
    } else if (action === 'confirm-manual-break') {
      const f = state.manualBreakForm;
      const key = f.scope === 'agent' ? `agent:${f.agent}` : `model:${f.agent}:${f.model}`;
      state.cooldowns = state.cooldowns.filter((c) => c.key !== key);
      state.cooldowns.unshift({
        key,
        scope: f.scope,
        agent: f.agent,
        model: f.scope === 'model' ? f.model : null,
        reason: '用户两步手动熔断 (manual)',
        expiresAt: f.durationMin > 0 ? state.now + f.durationMin * 60 * 1000 : null,
      });
      state.manualBreakOpen = false;
      state.lastDecision = { summary: `已两步手动熔断 ${key} (${f.durationMin > 0 ? `${f.durationMin}m` : '直至手动恢复'})` };
      showToast(`已熔断 ${key}`, 'warning');
      render();
    } else if (action === 'recover-cooldown') {
      const key = btn.getAttribute('data-key');
      state.cooldowns = state.cooldowns.filter((c) => c.key !== key);
      state.lastDecision = { summary: `已一键恢复冷却 ${key}，状态栏实时重算` };
      showToast(`已恢复 ${key}`, 'success');
      render();
    } else if (action === 'resolve-gate') {
      const gateId = btn.getAttribute('data-gate');
      const opt = btn.getAttribute('data-opt');
      const g = state.gates.find((x) => x.id === gateId);
      if (g) g.status = 'resolved';
      state.lastDecision = { summary: `Decision Gate 已裁决（${opt}）；若存在活跃冷却，状态栏自动由 P0a 降级为 P0b` };
      showToast(`已裁决：${opt}`, 'success');
      render();
    } else if (action === 'sb-work-click') {
      const target = btn.getAttribute('data-target');
      state.popover = null;
      if (target === 'workroute#gates' || target === 'workroute#active') {
        state.subview = null;
        state.activeTab = 'workroute';
        state.workRouteFilter = target === 'workroute#gates' ? 'attention' : 'all';
      } else if (target === 'routing#cooldowns') {
        state.subview = { kind: 'env-settings', section: 'routing' };
      } else {
        state.subview = null;
        state.activeTab = 'board';
      }
      render();
    } else if (action === 'toggle-master-smart-routing') {
      state.config.modules.smartRouting = !state.config.modules.smartRouting;
      state.workspacePreset.smartRouting = undefined;
      if (!state.config.modules.smartRouting && state.subview && state.subview.section === 'routing') {
        state.subview.section = 'settings';
      }
      state.lastDecision = {
        summary: state.config.modules.smartRouting
          ? '已开启 modules.smartRouting：三轨/冷却/并发/角色名录立即恢复'
          : '已关闭 modules.smartRouting：无损退化为纯净工单与技能工作流（配置保留）',
      };
      showToast(state.config.modules.smartRouting ? '已开启智能路由模块' : '已关闭智能路由模块（纯净态）');
      render();
    } else if (action === 'auto-recommend') {
      state.config.routing.tracks.deep.agent = 'claude';
      state.config.routing.tracks.balanced.agent = 'antigravity';
      state.config.routing.tracks.execution.agent = 'codex';
      showToast('已按本机已装 Agent 智能推荐三轨', 'success');
      render();
    } else if (action === 'toggle-fidelity-banner') {
      state.fidelityBannerExpanded = !state.fidelityBannerExpanded;
      render();
    } else if (action === 'toggle-track-edit') {
      const t = btn.getAttribute('data-track');
      state.routingTrackEdit = state.routingTrackEdit === t ? null : t;
      render();
    } else if (action === 'toggle-caps-card') {
      state.capsExpanded = !state.capsExpanded;
      render();
    } else if (action === 'toggle-roster') {
      state.rosterExpanded = !state.rosterExpanded;
      render();
    } else if (action === 'toggle-pack-source') {
      state.config.prompts.sources[0].enabled = !state.config.prompts.sources[0].enabled;
      showToast(state.config.prompts.sources[0].enabled ? '已挂载 agency-agents 角色包' : '已停用外部角色包，回退内置 3 角色');
      render();
    } else if (action === 'sim-all-cooled') {
      state.config.modules.smartRouting = true;
      state.workspacePreset.smartRouting = undefined;
      state.cooldowns = ['claude', 'antigravity', 'codex', 'dsh', 'opencode'].map((id) => ({
        key: `agent:${id}`,
        scope: 'agent',
        agent: id,
        model: null,
        reason: '全员限流测试',
        expiresAt: state.now + 10 * 60 * 1000,
      }));
      state.subview = null;
      state.activeTab = 'board';
      state.dispatchBanner = {
        tone: 'danger',
        kind: 'all_cooled',
        title: '全部备用跳均在冷却 · 严禁自动盲派',
        detail: '已拦截自动派发，最早解锁约 10m 后；请手动恢复冷却或在确认派发中决策。',
      };
      state.lastDecision = { summary: '模拟 degraded_all_cooled：严禁自动盲派，强制人工介入' };
      render();
    } else if (action === 'sim-uncertain') {
      state.subview = null;
      state.activeTab = 'board';
      state.dispatchBanner = {
        tone: 'danger',
        kind: 'uncertain',
        title: 'uncertain 硬停 · 禁止自动切备用且禁止写入冷却',
        detail: '收到 outcome_unknown / agent_session_operation_unknown：为防止并发双跑，已硬停自动切备用，请先核查活跃会话再决定是否重试。',
      };
      state.lastDecision = { summary: '模拟 uncertain 硬停：严禁自动切备用、严禁污染 cooldowns.json' };
      render();
    }
  });

  document.addEventListener('change', (ev) => {
    const el = ev.target.closest('[data-change]');
    if (!el) return;
    const ch = el.getAttribute('data-change');
    const val = el.value;

    if (ch === 'ws-smart-routing') {
      state.workspacePreset.smartRouting = val === 'inherit' ? undefined : (val === 'true');
      render();
    } else if (ch === 'ws-agent') {
      state.workspacePreset.agent = val;
      render();
    } else if (ch === 'global-agent') {
      state.config.dispatch.agent = val;
      render();
    } else if (ch === 'global-surface') {
      state.config.dispatch.launchSurface = val;
      render();
    } else if (ch === 'demand-track') {
      state.demandForm.trackOverride = val;
      render();
    } else if (ch === 'demand-role') {
      state.demandForm.roleOverride = val;
      render();
    } else if (ch === 'confirm-isolation') {
      state.confirmDraft.isolation = val;
      render();
    } else if (ch === 'confirm-surface') {
      state.confirmDraft.surface = val;
      render();
    } else if (ch === 'confirm-role') {
      state.confirmDraft.roleKey = val;
      render();
    } else if (ch === 'map-ticket-agent') {
      const key = el.getAttribute('data-key');
      if (!val) delete state.mapOverrides[key];
      else state.mapOverrides[key] = { ...(state.mapOverrides[key] || {}), agent: val };
      render();
    } else if (ch === 'break-agent') {
      state.manualBreakForm.agent = val;
      state.manualBreakForm.model = (AGENTS[val]?.models || ['auto'])[0];
      render();
    } else if (ch === 'break-scope') {
      state.manualBreakForm.scope = val;
      render();
    } else if (ch === 'break-model') {
      state.manualBreakForm.model = val;
      render();
    } else if (ch === 'break-duration') {
      state.manualBreakForm.durationMin = Number(val);
      render();
    } else if (ch === 'track-primary-agent') {
      const t = el.getAttribute('data-track');
      state.config.routing.tracks[t].agent = val;
      render();
    } else if (ch === 'overflow-policy') {
      state.config.routing.concurrency.overflowPolicy = val;
      Object.values(state.config.routing.agentPolicies).forEach((p) => { p.overflowPolicy = val; });
      render();
    } else if (ch === 'claude-cap') {
      const n = Number(val);
      state.config.routing.agentPolicies.claude.maxConcurrent = n === 0 ? null : n;
      render();
    } else if (ch === 'roster-track') {
      const roleKey = el.getAttribute('data-role');
      state.config.routing.agents[roleKey] = { ...(state.config.routing.agents[roleKey] || {}), track: val };
      showToast(`已更新 ${roleKey} 默认轨道 → ${val}`);
      render();
    }
  });

  document.addEventListener('input', (ev) => {
    const el = ev.target.closest('[data-input]');
    if (!el) return;
    const inp = el.getAttribute('data-input');
    const pos = el.selectionStart;
    if (inp === 'board-query') {
      state.boardQuery = el.value;
      render();
    } else if (inp === 'demand-title') {
      state.demandForm.title = el.value;
      render();
    } else if (inp === 'demand-body') {
      state.demandForm.body = el.value;
      render();
    } else if (inp === 'roster-query') {
      state.rosterQuery = el.value;
      render();
    }
    const next = document.querySelector(`[data-input="${inp}"]`);
    if (next) {
      next.focus();
      if (typeof pos === 'number') next.setSelectionRange(pos, pos);
    }
  });

  // Expose pure module for headless verification & reuse
  window.FlowDeckLogic = FlowDeckLogic;

  render();
})();
