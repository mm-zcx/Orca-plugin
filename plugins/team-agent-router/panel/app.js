(() => {
  // plugins/team-agent-router/src/panel-web/ui-runtime.ts
  var Fragment = /* @__PURE__ */ Symbol.for("tar.panel.fragment");
  function flattenChildren(raw, out = []) {
    for (const item of raw) {
      if (Array.isArray(item)) {
        flattenChildren(item, out);
      } else if (item !== null && item !== void 0 && item !== false && item !== true) {
        out.push(item);
      }
    }
    return out;
  }
  function h(type, props, ...children) {
    const safeProps = props ? { ...props } : {};
    const key = typeof safeProps.key === "string" || typeof safeProps.key === "number" ? safeProps.key : null;
    if ("key" in safeProps) delete safeProps.key;
    return {
      type,
      props: safeProps,
      children: flattenChildren(children),
      key
    };
  }
  function isVNode(value) {
    return Boolean(value && typeof value === "object" && "type" in value && "props" in value);
  }
  function normalizeVNodes(node) {
    if (node === null || node === void 0 || node === false || node === true) return [];
    if (typeof node === "string" || typeof node === "number") return [String(node)];
    if (Array.isArray(node)) {
      const out = [];
      for (const item of node) out.push(...normalizeVNodes(item));
      return out;
    }
    if (!isVNode(node)) return [];
    const props = node.props && typeof node.props === "object" ? node.props : {};
    const rawChildren = Array.isArray(node.children) ? node.children : "children" in props ? Array.isArray(props.children) ? props.children : [props.children] : [];
    if (node.type === Fragment || typeof node.type === "symbol") {
      const out = [];
      for (const child of rawChildren) out.push(...normalizeVNodes(child));
      return out;
    }
    if (typeof node.type === "function") {
      const rendered = node.type({ ...props, children: rawChildren });
      return normalizeVNodes(rendered);
    }
    const cleanProps = {};
    for (const [k, v] of Object.entries(props)) {
      if (k !== "children") cleanProps[k] = v;
    }
    return [
      {
        type: node.type,
        props: cleanProps,
        children: normalizeVNodes(rawChildren),
        key: node.key ?? null
      }
    ];
  }
  function setProp(el, name, value) {
    if (name === "key" || name === "children") return;
    if (name.startsWith("on") && name.length > 2) {
      const eventName = name.slice(2).toLowerCase();
      const listeners = el.__tarListeners || (el.__tarListeners = {});
      if (listeners[eventName]) {
        el.removeEventListener(eventName, listeners[eventName]);
        delete listeners[eventName];
      }
      if (typeof value === "function") {
        const fn = value;
        el.addEventListener(eventName, fn);
        listeners[eventName] = fn;
      }
      return;
    }
    if (name === "className" || name === "class") {
      el.className = typeof value === "string" ? value : "";
      return;
    }
    if (name === "style" && value && typeof value === "object") {
      for (const [k, v] of Object.entries(value)) {
        ;
        el.style[k] = v == null ? "" : String(v);
      }
      return;
    }
    if (name === "value" && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT")) {
      const nextVal = value == null ? "" : String(value);
      const inputEl = el;
      if (inputEl.value !== nextVal) {
        inputEl.value = nextVal;
      }
      return;
    }
    if (name === "checked" && el.tagName === "INPUT") {
      ;
      el.checked = Boolean(value);
      return;
    }
    if (name === "disabled" || name === "selected" || name === "readOnly" || name === "open") {
      const boolVal = Boolean(value);
      el[name] = boolVal;
      if (boolVal) el.setAttribute(name.toLowerCase(), "");
      else el.removeAttribute(name.toLowerCase());
      return;
    }
    if (value === null || value === void 0 || value === false) {
      el.removeAttribute(name);
    } else if (value === true) {
      el.setAttribute(name, "");
    } else {
      el.setAttribute(name, String(value));
    }
  }
  function applyProps(el, nextProps) {
    const prevProps = el.__tarProps || {};
    for (const key of Object.keys(prevProps)) {
      if (!(key in nextProps)) {
        setProp(el, key, void 0);
      }
    }
    for (const [key, val] of Object.entries(nextProps)) {
      if (prevProps[key] !== val || key === "value" || key === "checked") {
        setProp(el, key, val);
      }
    }
    el.__tarProps = nextProps;
  }
  function createDomNode(node, doc) {
    if (typeof node === "string") {
      return doc.createTextNode(node);
    }
    const el = doc.createElement(String(node.type));
    for (const child of node.children) {
      el.appendChild(createDomNode(child, doc));
    }
    applyProps(el, node.props);
    return el;
  }
  function patchChildList(parent, nextNodes, doc) {
    const existing = Array.from(parent.childNodes);
    const maxLen = Math.max(existing.length, nextNodes.length);
    for (let i = 0; i < maxLen; i += 1) {
      const oldDom = existing[i];
      const nextV = nextNodes[i];
      if (nextV === void 0) {
        if (oldDom) parent.removeChild(oldDom);
        continue;
      }
      if (!oldDom) {
        parent.appendChild(createDomNode(nextV, doc));
        continue;
      }
      if (typeof nextV === "string") {
        if (oldDom.nodeType === 3) {
          if (oldDom.nodeValue !== nextV) oldDom.nodeValue = nextV;
        } else {
          parent.replaceChild(doc.createTextNode(nextV), oldDom);
        }
        continue;
      }
      if (oldDom.nodeType === 1 && oldDom.tagName.toLowerCase() === String(nextV.type).toLowerCase()) {
        const el = oldDom;
        patchChildList(el, nextV.children, doc);
        applyProps(el, nextV.props);
      } else {
        parent.replaceChild(createDomNode(nextV, doc), oldDom);
      }
    }
  }
  function renderToDom(vnode, container, doc = document) {
    const normalized = normalizeVNodes(vnode);
    patchChildList(container, normalized, doc);
  }

  // plugins/team-agent-router/src/panel-web/bridge.ts
  var DEFAULT_RPC_TIMEOUT_MS = 2e4;
  var SLOW_RPC_TIMEOUT_MS = 45e3;
  var SLOW_ROUTES = /* @__PURE__ */ new Set([
    "router.bootstrap",
    "router.routing.probe",
    "router.routing.autoRecommend",
    "router.quickDispatch",
    "router.skillsSync"
  ]);
  function readHostTheme(doc) {
    const targetDoc = doc || (typeof document !== "undefined" ? document : void 0);
    if (!targetDoc?.documentElement) return "light";
    return targetDoc.documentElement.classList.contains("dark") ? "dark" : "light";
  }
  function applyHostTheme(mode, doc) {
    const targetDoc = doc || (typeof document !== "undefined" ? document : void 0);
    if (!targetDoc?.documentElement) return;
    targetDoc.documentElement.dataset.theme = mode;
  }
  function isPanelVisibleForNavigation(doc, win) {
    const targetDoc = doc === void 0 ? typeof document !== "undefined" ? document : null : doc;
    const targetWin = win === void 0 ? typeof window !== "undefined" ? window : null : win;
    if (targetDoc && targetDoc.hidden === true) return false;
    if (targetWin && typeof targetWin.innerWidth === "number" && targetWin.innerWidth <= 0) return false;
    return true;
  }
  async function browserCopyText(text) {
    const clean = String(text || "");
    if (!clean) return false;
    try {
      if (typeof navigator !== "undefined" && navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(clean);
        return true;
      }
    } catch {
    }
    try {
      if (typeof document !== "undefined" && document.body) {
        const ta = document.createElement("textarea");
        ta.value = clean;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        const ok = typeof document.execCommand === "function" ? document.execCommand("copy") : false;
        document.body.removeChild(ta);
        return Boolean(ok);
      }
    } catch {
    }
    return false;
  }
  function sanitizeJsonValue(value) {
    if (value === null) return null;
    const t = typeof value;
    if (t === "string" || t === "boolean") return value;
    if (t === "number") return Number.isFinite(value) ? value : null;
    if (Array.isArray(value)) {
      return value.map((item) => {
        const clean = sanitizeJsonValue(item);
        return clean === void 0 ? null : clean;
      });
    }
    if (t === "object") {
      const out = {};
      for (const [k, v] of Object.entries(value)) {
        if (v === void 0 || typeof v === "function" || typeof v === "symbol") continue;
        const clean = sanitizeJsonValue(v);
        if (clean !== void 0) out[k] = clean;
      }
      return out;
    }
    return void 0;
  }
  function sanitizeRpcInput(input) {
    if (!input || typeof input !== "object") return {};
    return sanitizeJsonValue(input) || {};
  }
  function createTarRpcClient(frame, options = {}) {
    return {
      async call(route, input = {}, timeoutMs) {
        const req = frame?.plugin?.request;
        if (typeof req !== "function") {
          throw new Error("插件宿主桥（window.orca.plugin.request）不可用，请在 Orca 面板中打开。");
        }
        const effectiveTimeout = timeoutMs ?? (SLOW_ROUTES.has(route) ? SLOW_RPC_TIMEOUT_MS : DEFAULT_RPC_TIMEOUT_MS);
        const cleanInput = sanitizeRpcInput(input);
        return req.call(frame.plugin, route, cleanInput, { timeoutMs: effectiveTimeout });
      },
      subscribe(event, listener) {
        const onFn = frame?.plugin?.on;
        if (typeof onFn !== "function") return { dispose() {
        } };
        try {
          return onFn.call(frame.plugin, event, listener) || { dispose() {
          } };
        } catch {
          return { dispose() {
          } };
        }
      },
      subscribeTheme(listener) {
        const onFn = frame?.on;
        if (typeof onFn !== "function") return { dispose() {
        } };
        try {
          return onFn.call(frame, "theme", (payload) => {
            const mode = payload?.colorScheme === "dark" ? "dark" : "light";
            listener(mode);
          }) || { dispose() {
          } };
        } catch {
          return { dispose() {
          } };
        }
      },
      copyText: options.copyText ?? browserCopyText
    };
  }
  function normalizeTarView(raw) {
    const base = String(raw || "").split("#")[0].trim().toLowerCase();
    switch (base) {
      case "routing":
        return "routing";
      case "skills":
        return "skills";
      case "status":
        return "status";
      case "roster":
      default:
        return "roster";
    }
  }
  function normalizeNavigationAnchor(raw) {
    const clean = String(raw || "").trim().toLowerCase();
    if (!clean) return null;
    if (clean === "cooldowns" || clean === "cooldown" || clean === "cooldown-section") return "cooldowns";
    if (clean === "concurrency" || clean === "concurrency-section") return "concurrency";
    return clean;
  }
  function parseNavigationTarget(rawView, rawFilter) {
    const rawStr = String(rawView || "").trim();
    const hashIdx = rawStr.indexOf("#");
    const viewPart = hashIdx >= 0 ? rawStr.slice(0, hashIdx) : rawStr;
    const hashPart = hashIdx >= 0 ? rawStr.slice(hashIdx + 1) : "";
    const view = normalizeTarView(viewPart);
    const anchor = normalizeNavigationAnchor(hashPart || rawFilter || "");
    return { view, anchor };
  }
  function isValidNavigationIntent(value, nowMs = Date.now()) {
    if (!value || typeof value !== "object") return false;
    const rec = value;
    if (typeof rec.id !== "string" || !rec.id.trim()) return false;
    if (typeof rec.view !== "string" || !rec.view.trim()) return false;
    if (typeof rec.expiresAt === "number" && Number.isFinite(rec.expiresAt) && rec.expiresAt <= nowMs) {
      return false;
    }
    return true;
  }

  // plugins/team-agent-router/src/panel-web/failover-ui.ts
  var COOLDOWN_REASON_LABELS = {
    usage_limit: "额度耗尽 (usage_limit)",
    rate_limit_429: "限流 429 (rate_limit_429)",
    model_unavailable: "模型不可用 (model_unavailable)",
    auth_or_billing: "鉴权/余额异常 (auth_or_billing)",
    cli_missing: "CLI 缺失 (cli_missing)",
    manual: "手动熔断 (manual)"
  };
  var TRACK_META = [
    { key: "deep", title: "Deep 深度轨", subtitle: "架构设计、疑难诊断与高风险审查" },
    { key: "balanced", title: "Balanced 均衡轨", subtitle: "常规评审、规格拆解与中等复杂度任务" },
    { key: "execution", title: "Execution 执行轨", subtitle: "高频实现、测试补齐与并行写任务" }
  ];
  var CAP_PRESETS = [
    { val: null, label: "不限" },
    { val: 1, label: "1" },
    { val: 2, label: "2" },
    { val: 3, label: "3" },
    { val: 5, label: "5" }
  ];
  var COOLDOWN_PRESETS = [
    { id: "15m", label: "15m", shortLabel: "15m" },
    { id: "30m", label: "30m 默认", shortLabel: "30m" },
    { id: "60m", label: "1h", shortLabel: "1h" },
    { id: "manual", label: "直至手动恢复", shortLabel: "手动" }
  ];
  function hopKey(hop) {
    return `${hop.agent}::${hop.model || "auto"}::${hop.effort || "auto"}`;
  }
  function formatDurationMs(ms) {
    if (ms === null || ms === void 0 || !Number.isFinite(ms)) return "直至手动恢复";
    const sec = Math.max(0, Math.ceil(ms / 1e3));
    const h2 = Math.floor(sec / 3600);
    const m = Math.floor(sec % 3600 / 60);
    const s = sec % 60;
    const pad = (n) => String(n).padStart(2, "0");
    if (h2 > 0) return `${h2}h ${pad(m)}m`;
    return `${pad(m)}m ${pad(s)}s`;
  }
  function formatShortCountdown(ms) {
    if (ms === null || ms === void 0 || !Number.isFinite(ms)) return "手动";
    const sec = Math.max(0, Math.ceil(ms / 1e3));
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    if (m >= 60) return `${Math.floor(m / 60)}h${m % 60}m`;
    return `${m}:${String(s).padStart(2, "0")}`;
  }
  function findAgentInfo(agentCatalog, agentId) {
    return (agentCatalog?.agents || []).find((a) => a.id === agentId);
  }
  function findModelInfo(agentCatalog, agentId, modelId) {
    const ag = findAgentInfo(agentCatalog, agentId);
    if (!ag) return void 0;
    return (ag.models || []).find((m) => m.id === modelId || m.resolvedModel === modelId);
  }
  function getKnownAgents(agentCatalog, config, status) {
    const map = /* @__PURE__ */ new Map();
    for (const ag of agentCatalog?.agents || []) {
      map.set(ag.id, ag);
    }
    const extraIds = /* @__PURE__ */ new Set();
    if (config?.routing?.tracks) {
      for (const t of Object.values(config.routing.tracks)) {
        if (t?.agent) extraIds.add(t.agent);
        for (const fb of t?.fallbacks || []) {
          if (fb?.agent) extraIds.add(fb.agent);
        }
      }
    }
    if (config?.routing?.agentPolicies) {
      for (const id of Object.keys(config.routing.agentPolicies)) extraIds.add(id);
    }
    if (status?.concurrency?.byAgent) {
      for (const id of Object.keys(status.concurrency.byAgent)) extraIds.add(id);
    }
    if (status?.cooldowns?.entries) {
      for (const entry of status.cooldowns.entries) {
        if (entry?.agent) extraIds.add(entry.agent);
      }
    }
    for (const id of extraIds) {
      if (!map.has(id)) {
        map.set(id, {
          id,
          name: id,
          isDefault: false,
          available: true,
          unavailableReason: null,
          supportsModel: true,
          models: []
        });
      }
    }
    return Array.from(map.values());
  }
  function computeRemainingMs(entry, nowMs) {
    if (entry.expiresAt === null || entry.expiresAt === void 0) return null;
    if (!Number.isFinite(entry.expiresAt)) return null;
    return Math.max(0, entry.expiresAt - nowMs);
  }
  function getActiveCooldownEntries(status, nowMs) {
    const raw = status?.cooldowns?.entries || [];
    return raw.filter((e) => e && (e.expiresAt === null || e.expiresAt === void 0 || e.expiresAt > nowMs)).slice().sort((a, b) => {
      if (a.scope !== b.scope) return a.scope === "agent" ? -1 : 1;
      const ea = a.expiresAt === null || a.expiresAt === void 0 ? Infinity : a.expiresAt;
      const eb = b.expiresAt === null || b.expiresAt === void 0 ? Infinity : b.expiresAt;
      return ea - eb || a.key.localeCompare(b.key);
    });
  }
  function getActiveCooldownForHop(status, agent, model, nowMs) {
    const entries = getActiveCooldownEntries(status, nowMs);
    const agentEntry = entries.find((e) => e.scope === "agent" && e.agent === agent);
    if (agentEntry) return { kind: "cooled_agent", entry: agentEntry };
    if (model && model !== "auto") {
      const modelEntry = entries.find((e) => e.scope === "model" && e.agent === agent && e.model === model);
      if (modelEntry) return { kind: "cooled_model", entry: modelEntry };
    }
    return null;
  }
  function getAgentConcurrencyStats(status, config, agentId) {
    const live = status?.concurrency?.byAgent?.[agentId];
    const countWaiting = Boolean(
      config?.routing?.concurrency?.countWaitingAsActive ?? status?.concurrency?.countWaitingAsActive ?? false
    );
    const working = Number(live?.working ?? 0);
    const starting = Number(live?.starting ?? 0);
    const waiting = Number(live?.waiting ?? 0);
    const active = working + starting + (countWaiting ? waiting : 0);
    const policy = config?.routing?.agentPolicies?.[agentId];
    const rawCap = policy && typeof policy.maxConcurrent === "number" ? policy.maxConcurrent : typeof live?.cap === "number" ? live.cap : null;
    const cap = rawCap !== null && rawCap >= 1 ? rawCap : null;
    const isFull = cap !== null && active >= cap;
    const remaining = cap === null ? null : Math.max(0, cap - active);
    const pct = cap === null ? Math.min(100, active * 20) : Math.min(100, Math.round(active / cap * 100));
    return { working, starting, waiting, active, cap, remaining, isFull, pct };
  }
  function getTotalActiveConcurrency(status, config, agentCatalog) {
    const agents = getKnownAgents(agentCatalog, config, status);
    if (agents.length === 0) {
      return (status?.liveAgents || []).filter(
        (a) => a.state === "working" || a.state === "blocked"
      ).length + (status?.orchestration?.workerCount ?? 0);
    }
    let sum = 0;
    for (const ag of agents) {
      sum += getAgentConcurrencyStats(status, config, ag.id).active;
    }
    if (sum > 0) return sum;
    return (status?.liveAgents || []).filter(
      (a) => a.state === "working" || a.state === "blocked"
    ).length + (status?.orchestration?.workerCount ?? 0);
  }
  function getInlineSurfaceHint(hop, worktreeMode, agentCatalog) {
    if (!hop || !hop.agent) return null;
    const model = hop.model || "auto";
    const effort = hop.effort || "auto";
    const mod = findModelInfo(agentCatalog, hop.agent, model);
    if (hop.agent === "dsh") {
      return {
        tone: "info",
        text: "Q3=B · dsh：Terminal/worker-start 不可设模型（自动剥离）；面板 Quick Dispatch 自动补 --surface chat 保真"
      };
    }
    if (hop.agent === "opencode" && worktreeMode === "new-child" && model !== "auto") {
      return {
        tone: "warning",
        text: "Q3=B · opencode：新建 new-child 剥离 model/effort；--retry-of 复用 worktree 时保留"
      };
    }
    if (hop.agent === "opencode" && model.includes("#") && effort !== "auto") {
      return {
        tone: "warning",
        text: "Q3=B · opencode：模型含 #variant 时自动剥离 --effort"
      };
    }
    if (mod && (mod.chatEfforts || []).some((ce) => ce.value === effort)) {
      return {
        tone: "info",
        text: `Q3=B · ${effort} 仅 Chat 面生效；worker-start 自动降档，面板派发自动 --surface chat`
      };
    }
    if (hop.agent === "antigravity" && (mod?.effortsKnown === false || !mod)) {
      return {
        tone: "info",
        text: "Q3=B · antigravity 模型 effortsKnown=false，派发时自动省略 --effort"
      };
    }
    if (mod && mod.effortsKnown === false) {
      return {
        tone: "info",
        text: `Q3=B · ${hop.agent} 模型 effortsKnown=false，派发时自动省略 --effort`
      };
    }
    return null;
  }
  function compileCandidateHops(config, memberOrTrack) {
    const isMember = typeof memberOrTrack === "object" && memberOrTrack !== null;
    const roleOverride = isMember ? config?.routing?.agents?.[memberOrTrack.key] || null : null;
    const trackKey = isMember ? roleOverride?.track || memberOrTrack.recommendedTrack || "balanced" : memberOrTrack;
    const trackCfg = config?.routing?.tracks?.[trackKey];
    const primaryAgent = roleOverride?.agent || (isMember ? memberOrTrack.recommendedAgent : "") || trackCfg?.agent || "claude";
    const primaryModel = roleOverride?.model || (roleOverride?.agent && trackCfg && roleOverride.agent !== trackCfg.agent ? "auto" : (isMember ? memberOrTrack.recommendedModel : trackCfg?.model) || "auto");
    const primaryEffort = roleOverride?.effort || (roleOverride?.agent && trackCfg && roleOverride.agent !== trackCfg.agent ? "auto" : (isMember ? memberOrTrack.recommendedEffort : trackCfg?.effort) || "auto");
    const worktreeMode = roleOverride?.worktreeMode || (isMember ? memberOrTrack.workspaceIsolation || memberOrTrack.worktreeMode : trackCfg?.worktreeMode) || "current";
    const compiled = [];
    const seen = /* @__PURE__ */ new Set();
    const pushHop = (hop, sourceLayer) => {
      if (compiled.length >= 4 || !hop || !hop.agent) return;
      const norm = {
        agent: hop.agent,
        model: hop.model || "auto",
        effort: hop.effort || "auto"
      };
      const k = hopKey(norm);
      if (seen.has(k)) return;
      seen.add(k);
      compiled.push({
        hopIndex: compiled.length,
        sourceLayer,
        agent: norm.agent,
        model: norm.model,
        effort: norm.effort,
        worktreeMode
      });
    };
    pushHop({ agent: primaryAgent, model: primaryModel, effort: primaryEffort }, "primary");
    if (Array.isArray(roleOverride?.fallbacks)) {
      for (const fb of roleOverride.fallbacks.slice(0, 3)) {
        pushHop(fb, "role-override");
      }
    }
    if (Array.isArray(trackCfg?.fallbacks)) {
      for (const fb of trackCfg.fallbacks.slice(0, 3)) {
        pushHop(fb, "track");
      }
    }
    const agentPolicies = config?.routing?.agentPolicies || {};
    const queue = [];
    const visitedAgents = /* @__PURE__ */ new Set();
    for (const h2 of compiled) {
      if (!visitedAgents.has(h2.agent)) {
        visitedAgents.add(h2.agent);
        queue.push({ agent: h2.agent, depth: 0 });
      }
    }
    while (queue.length > 0 && compiled.length < 4) {
      const cur = queue.shift();
      if (cur.depth >= 3) continue;
      const policy = agentPolicies[cur.agent];
      if (!policy || !Array.isArray(policy.fallbacks)) continue;
      for (const fb of policy.fallbacks.slice(0, 3)) {
        if (compiled.length >= 4) break;
        pushHop(fb, "agent-policy");
        if (fb?.agent && !visitedAgents.has(fb.agent)) {
          visitedAgents.add(fb.agent);
          queue.push({ agent: fb.agent, depth: cur.depth + 1 });
        }
      }
    }
    return { trackKey, worktreeMode, hops: compiled };
  }
  function evaluateHopHealth(status, config, agentCatalog, hop, nowMs) {
    const ag = findAgentInfo(agentCatalog, hop.agent);
    if (ag && !ag.available) {
      return {
        status: "unavailable",
        label: "不可用",
        detail: ag.unavailableReason || "未安装或未登录"
      };
    }
    const cd = getActiveCooldownForHop(status, hop.agent, hop.model || "auto", nowMs);
    if (cd) {
      const rem = computeRemainingMs(cd.entry, nowMs);
      return {
        status: cd.kind,
        label: cd.kind === "cooled_agent" ? `整 Agent 冷却 ${formatShortCountdown(rem)}` : `单模型冷却 ${formatShortCountdown(rem)}`,
        detail: cd.entry.message || COOLDOWN_REASON_LABELS[cd.entry.reasonKind] || cd.entry.reasonKind,
        entry: cd.entry
      };
    }
    const stats = getAgentConcurrencyStats(status, config, hop.agent);
    if (stats.isFull) {
      return {
        status: "cap_full",
        label: `满载 ${stats.active}/${stats.cap}`,
        detail: `${hop.agent} 已达并发上限`,
        stats
      };
    }
    return {
      status: "eligible",
      label: stats.cap === null ? `空闲 ${stats.active}/∞` : `空闲 ${stats.active}/${stats.cap}`,
      detail: "健康可用",
      stats
    };
  }
  function resolveEffectiveRoutePreview(status, config, agentCatalog, memberOrTrack, nowMs) {
    const compiled = compileCandidateHops(config, memberOrTrack);
    const evaluated = compiled.hops.map((hop) => ({
      ...hop,
      health: evaluateHopHealth(status, config, agentCatalog, hop, nowMs),
      surfaceHint: getInlineSurfaceHint(hop, compiled.worktreeMode, agentCatalog)
    }));
    const primary = evaluated[0];
    const primaryPolicy = config?.routing?.agentPolicies?.[primary.agent]?.overflowPolicy || config?.routing?.concurrency?.overflowPolicy || "spillover";
    if (primary.health.status === "eligible") {
      return {
        decision: "primary",
        selected: primary,
        hops: evaluated,
        skipReasons: [],
        trackKey: compiled.trackKey,
        worktreeMode: compiled.worktreeMode
      };
    }
    if (primary.health.status === "cap_full" && primaryPolicy === "serial") {
      return {
        decision: "serialized_policy",
        selected: primary,
        hops: evaluated,
        skipReasons: [`${primary.agent} 已满载（${primary.health.label}），当前策略为「保守串行」不切备用`],
        trackKey: compiled.trackKey,
        worktreeMode: compiled.worktreeMode
      };
    }
    const skipReasons = [];
    for (let i = 0; i < evaluated.length; i += 1) {
      const h2 = evaluated[i];
      if (h2.health.status === "eligible") {
        return {
          decision: primary.health.status === "cap_full" ? "spilled_over" : "failover_prelaunch",
          selected: h2,
          hops: evaluated,
          skipReasons,
          trackKey: compiled.trackKey,
          worktreeMode: compiled.worktreeMode
        };
      }
      skipReasons.push(`#${i === 0 ? "主" : "备" + i} ${h2.agent}(${h2.model}): ${h2.health.label}`);
    }
    const firstFull = evaluated.find((h2) => h2.health.status === "cap_full");
    if (firstFull) {
      return {
        decision: "serialized_all_full",
        selected: firstFull,
        hops: evaluated,
        skipReasons,
        trackKey: compiled.trackKey,
        worktreeMode: compiled.worktreeMode
      };
    }
    const cooledHops = evaluated.filter(
      (h2) => h2.health.status === "cooled_agent" || h2.health.status === "cooled_model"
    );
    if (cooledHops.length > 0) {
      cooledHops.sort((a, b) => {
        const ea = a.health.entry?.expiresAt ?? Infinity;
        const eb = b.health.entry?.expiresAt ?? Infinity;
        return ea - eb || a.hopIndex - b.hopIndex;
      });
      return {
        decision: "degraded_all_cooled",
        selected: cooledHops[0],
        hops: evaluated,
        skipReasons,
        trackKey: compiled.trackKey,
        worktreeMode: compiled.worktreeMode
      };
    }
    return {
      decision: "unavailable_all",
      selected: primary,
      hops: evaluated,
      skipReasons,
      trackKey: compiled.trackKey,
      worktreeMode: compiled.worktreeMode
    };
  }
  function defaultHopForAgent(agentCatalog, agentId) {
    const ag = findAgentInfo(agentCatalog, agentId);
    const defModel = ag?.models?.find((m) => m.isDefault) || ag?.models?.[0];
    return {
      agent: agentId,
      model: defModel?.id || "auto",
      effort: defModel?.effortsKnown === false ? "auto" : defModel?.defaultEffort || "auto"
    };
  }
  function isChatOnlySelection(agentCatalog, agentId, modelId, effort) {
    if (agentId === "dsh") return true;
    const mod = findModelInfo(agentCatalog, agentId, modelId);
    return Boolean(mod?.chatEfforts?.some((ce) => ce.value === effort));
  }

  // plugins/team-agent-router/src/panel-web/state.ts
  function defaultConfirmDrawer() {
    return {
      open: false,
      roleKey: "",
      roleName: "",
      taskTitle: "",
      taskDescription: "",
      track: "balanced",
      selectedHopIndex: 0,
      agent: "claude",
      model: "auto",
      effort: "auto",
      surface: "auto",
      workspaceIsolation: "current",
      forceBypassConcurrency: false,
      clearCooldownBeforeLaunch: false,
      submitting: false,
      error: null,
      fidelityAdjustments: [],
      manualCooldownOpen: false,
      manualCooldownAgent: "claude",
      manualCooldownScope: "agent",
      manualCooldownModel: "auto",
      manualCooldownPreset: "30m",
      manualCooldownBusy: false,
      manualCooldownFeedback: null
    };
  }
  function createInitialState(initialTheme = "light") {
    return {
      theme: initialTheme,
      activeView: "roster",
      navigationAnchor: null,
      nowMs: Date.now(),
      loading: true,
      refreshing: false,
      bootstrapError: null,
      notice: null,
      status: null,
      config: null,
      agentCatalog: null,
      divisions: [],
      members: [],
      totalCatalogMembers: 0,
      skillProjection: null,
      rulesOptIn: null,
      rosterQuery: "",
      rosterLayerFilter: "all",
      rosterDivisionFilter: "all",
      rosterSearching: false,
      rosterError: null,
      selectedRoleKey: "",
      personaMarkdown: null,
      personaLoading: false,
      personaError: null,
      quickTaskInput: "",
      quickDispatching: false,
      dispatchFeedback: null,
      confirmDrawer: defaultConfirmDrawer(),
      sourceImportOpen: false,
      sourceImportPath: "",
      sourceImportMode: "link",
      sourceImportNamespace: "",
      sourceImportLabel: "",
      sourceBusy: false,
      routingTracksDraft: null,
      surfaceDisclosureOpen: false,
      editingPrimaryTrack: null,
      editingHop: null,
      addingHopTrack: null,
      hopDraft: { agent: "codex", model: "auto", effort: "auto" },
      policiesOpen: false,
      expandedPolicyAgent: null,
      addingPolicyHopAgent: null,
      policyHopDraft: { agent: "codex", model: "auto", effort: "auto" },
      divisionsOpen: false,
      divisionDraftName: "",
      divisionDraftTrack: "balanced",
      roleOverridesOpen: false,
      overrideDraft: {
        memberKey: "",
        track: "",
        agent: "",
        model: "",
        effort: "",
        worktreeMode: ""
      },
      routingBusy: false,
      skillsBusy: false,
      confirmOverwriteConflicts: false,
      adoptSkillInput: "",
      rulesBusy: false,
      statusBusy: false,
      cooldownBusy: false,
      manualBreakOpen: false,
      manualBreakAgent: "claude",
      manualBreakScope: "agent",
      manualBreakModel: "auto",
      manualBreakPreset: "30m",
      manualBreakMessage: "",
      confirmClearAllCooldowns: false,
      lastFocusHint: null
    };
  }
  function isLocalWorkspace(status) {
    const hostKind = status?.environmentCapability?.hostKind;
    if (hostKind) return hostKind === "local";
    const hostId = status?.focusedWorkspace?.hostId;
    return !hostId || hostId === "local";
  }
  function isQuickDispatchAllowed(status) {
    if (!status) return false;
    if (status.environmentCapability) {
      return status.environmentCapability.quickDispatchAllowed && status.environmentCapability.hostKind === "local";
    }
    return isLocalWorkspace(status);
  }
  function inferMemberLayer(member) {
    const raw = String(member.layer || member.origin || "builtin").toLowerCase();
    if (raw === "l3" || raw === "workspace-override") return "L3";
    if (raw === "l2" || raw === "override" || raw === "global-override") return "L2";
    if (raw === "l0" || raw === "builtin") return "L0";
    return "L1";
  }
  function errorMessageOf(err) {
    if (err && typeof err === "object" && typeof err.message === "string") {
      const msg = err.message.trim();
      if (msg) return msg;
    }
    return String(err || "未知错误");
  }
  function cloneTracks(tracks) {
    return {
      deep: { ...tracks.deep, fallbacks: (tracks.deep.fallbacks || []).map((h2) => ({ ...h2 })) },
      balanced: { ...tracks.balanced, fallbacks: (tracks.balanced.fallbacks || []).map((h2) => ({ ...h2 })) },
      execution: { ...tracks.execution, fallbacks: (tracks.execution.fallbacks || []).map((h2) => ({ ...h2 })) }
    };
  }
  function createTarPanelController(rpc, options = {}) {
    let state = createInitialState(options.initialTheme ?? "light");
    let anchorSeq = 0;
    const listeners = /* @__PURE__ */ new Set();
    const notify = () => {
      for (const fn of Array.from(listeners)) {
        try {
          fn();
        } catch {
        }
      }
    };
    const setState = (patch) => {
      const resolved = typeof patch === "function" ? patch(state) : patch;
      state = { ...state, ...resolved };
      notify();
    };
    const setNotice = (notice) => {
      setState({ notice });
    };
    const makeAnchor = (target) => {
      const clean = typeof target === "string" ? target.trim() : "";
      if (!clean) return null;
      anchorSeq += 1;
      return { target: clean, seq: anchorSeq };
    };
    const applyBootstrapPayload = (res, consumeIntent) => {
      const status = res.status || null;
      const catalog = res.catalog || {};
      const config = res.config || null;
      const agentCatalog = res.agentCatalog || status?.agentCatalog || null;
      const skillProjection = res.skillProjection || status?.skillProjection || null;
      const rulesOptIn = res.rulesOptIn || null;
      const members = Array.isArray(catalog.members) ? catalog.members : [];
      const nextSelectedRole = state.selectedRoleKey && members.some((m) => m.key === state.selectedRoleKey) ? state.selectedRoleKey : members[0]?.key || "";
      let nextView = state.activeView;
      let nextAnchor = state.navigationAnchor;
      if (consumeIntent && isValidNavigationIntent(res.pendingNavigationIntent)) {
        const parsed = parseNavigationTarget(
          res.pendingNavigationIntent.view,
          res.pendingNavigationIntent.filter
        );
        nextView = parsed.view;
        if (parsed.anchor) {
          nextAnchor = makeAnchor(parsed.anchor);
        }
      }
      const knownAgents = getKnownAgents(agentCatalog, config, status);
      const defaultAgent = knownAgents[0]?.id || "claude";
      const defaultModel = knownAgents[0]?.models?.[0]?.id || "auto";
      setState({
        loading: false,
        refreshing: false,
        bootstrapError: null,
        nowMs: Date.now(),
        activeView: nextView,
        navigationAnchor: nextAnchor,
        status,
        config,
        agentCatalog,
        divisions: Array.isArray(catalog.divisions) ? catalog.divisions : [],
        members,
        totalCatalogMembers: Number(catalog.totalCatalogMembers ?? members.length),
        skillProjection,
        rulesOptIn,
        selectedRoleKey: nextSelectedRole,
        routingTracksDraft: config?.routing?.tracks ? cloneTracks(config.routing.tracks) : state.routingTracksDraft,
        manualBreakAgent: knownAgents.some((a) => a.id === state.manualBreakAgent) ? state.manualBreakAgent : defaultAgent,
        manualBreakModel: state.manualBreakModel !== "auto" ? state.manualBreakModel : defaultModel
      });
    };
    const persistRoutingPatch = async (patch, successNotice) => {
      setState({ routingBusy: true });
      try {
        const res = await rpc.call("router.routing.set", {
          patch
        });
        if (!res?.ok) throw new Error(res?.error || "保存路由配置失败");
        const nextConfig = res.config || state.config;
        setState({
          routingBusy: false,
          config: nextConfig,
          routingTracksDraft: nextConfig?.routing?.tracks ? cloneTracks(nextConfig.routing.tracks) : state.routingTracksDraft,
          ...successNotice ? { notice: { level: "success", text: successNotice } } : {}
        });
        return true;
      } catch (err) {
        setState({ routingBusy: false });
        setNotice({ level: "error", text: `保存失败：${errorMessageOf(err)}` });
        return false;
      }
    };
    const refreshStatusQuietly = async () => {
      try {
        const snap = await rpc.call("router.statusRefresh", {});
        if (snap && typeof snap === "object") {
          setState({ status: snap, nowMs: Date.now() });
        }
      } catch {
      }
    };
    const controller = {
      getState: () => state,
      subscribe(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      setState,
      setTheme(mode) {
        if (state.theme !== mode) {
          setState({ theme: mode });
        }
      },
      setView(view, anchor) {
        setState({
          activeView: view,
          ...anchor ? { navigationAnchor: makeAnchor(anchor) } : {}
        });
      },
      tickNow(nowMs = Date.now()) {
        setState({ nowMs });
      },
      dismissNotice() {
        setNotice(null);
      },
      dismissDispatchFeedback() {
        setState({ dispatchFeedback: null });
      },
      async copyText(text, label = "已复制到剪贴板") {
        const ok = await rpc.copyText(text);
        if (ok) {
          setNotice({ level: "success", text: label });
        } else {
          setNotice({ level: "warning", text: "无法访问剪贴板，请手动选中文本复制。", detail: text });
        }
      },
      async bootstrap(opts = {}) {
        const isInitial = state.status === null;
        setState({
          loading: isInitial,
          refreshing: !isInitial,
          bootstrapError: null
        });
        try {
          const res = await rpc.call("router.bootstrap", {
            query: state.rosterQuery || void 0,
            division: state.rosterDivisionFilter !== "all" ? state.rosterDivisionFilter : void 0,
            limit: 50,
            forceReload: Boolean(opts.forceReload),
            forceProbe: Boolean(opts.forceProbe)
          });
          if (res?.ok === false) {
            throw new Error(String(res.error || "router.bootstrap 返回失败"));
          }
          applyBootstrapPayload(res, true);
        } catch (err) {
          const msg = errorMessageOf(err);
          setState({
            loading: false,
            refreshing: false,
            bootstrapError: state.status === null ? msg : null,
            notice: state.status !== null ? { level: "error", text: `刷新失败：${msg}` } : null
          });
        }
      },
      async handleNavigationIntent(intent, opts = {}) {
        if (!isValidNavigationIntent(intent)) return false;
        const visible = opts.isVisible ? opts.isVisible() : isPanelVisibleForNavigation();
        if (!visible) return false;
        const parsed = parseNavigationTarget(intent.view, intent.filter);
        setState({
          activeView: parsed.view,
          ...parsed.anchor ? { navigationAnchor: makeAnchor(parsed.anchor) } : {}
        });
        await rpc.call("router.intent.ack", { id: intent.id }).catch(() => {
        });
        return true;
      },
      attachHostEvents(opts = {}) {
        const disposables = [];
        const coalesceMs = opts.refreshCoalesceMs ?? 300;
        let refreshTimer = null;
        disposables.push(
          rpc.subscribe("router.navigate", (payload) => {
            void controller.handleNavigationIntent(payload, {
              isVisible: opts.isVisible
            });
          })
        );
        disposables.push(
          rpc.subscribe("router.updated", () => {
            if (refreshTimer) clearTimeout(refreshTimer);
            refreshTimer = setTimeout(() => {
              refreshTimer = null;
              void controller.bootstrap();
            }, coalesceMs);
          })
        );
        disposables.push(
          rpc.subscribeTheme((mode) => {
            controller.setTheme(mode);
          })
        );
        return {
          dispose() {
            if (refreshTimer) {
              clearTimeout(refreshTimer);
              refreshTimer = null;
            }
            for (const d of disposables.splice(0).reverse()) {
              try {
                d.dispose();
              } catch {
              }
            }
          }
        };
      },
      // ── Roster & Confirm Dispatch Drawer ───────────────────────────────────
      async searchRoster(query, division, forceReload = false) {
        const nextQuery = query !== void 0 ? query : state.rosterQuery;
        const nextDivision = division !== void 0 ? division : state.rosterDivisionFilter;
        setState({
          rosterQuery: nextQuery,
          rosterDivisionFilter: nextDivision,
          rosterSearching: true,
          rosterError: null
        });
        try {
          const res = await rpc.call("router.roster.search", {
            query: nextQuery.trim() || void 0,
            division: nextDivision !== "all" ? nextDivision : void 0,
            limit: 50,
            forceReload
          });
          if (res?.ok === false) throw new Error(res.error || "搜索角色失败");
          const members = Array.isArray(res.members) ? res.members : [];
          const selectedRoleKey = members.some((m) => m.key === state.selectedRoleKey) ? state.selectedRoleKey : members[0]?.key || "";
          setState({
            rosterSearching: false,
            members,
            divisions: Array.isArray(res.divisions) ? res.divisions : state.divisions,
            totalCatalogMembers: Number(res.totalCatalogMembers ?? state.totalCatalogMembers),
            selectedRoleKey
          });
        } catch (err) {
          setState({
            rosterSearching: false,
            rosterError: errorMessageOf(err)
          });
        }
      },
      async selectRole(agentKey) {
        setState({
          selectedRoleKey: agentKey,
          personaLoading: true,
          personaError: null,
          personaMarkdown: null
        });
        try {
          const res = await rpc.call("router.roster.detail", { agentKey });
          if (!res?.ok) throw new Error(res?.error || `无法加载角色 ${agentKey} 详情`);
          setState({
            personaLoading: false,
            personaMarkdown: res.personaMarkdown || "（该角色暂无额外 Markdown 提示词内容）"
          });
        } catch (err) {
          setState({
            personaLoading: false,
            personaError: errorMessageOf(err)
          });
        }
      },
      openConfirmDrawer(member) {
        const target = member || state.members.find((m) => m.key === state.selectedRoleKey) || state.members[0];
        if (!target) return;
        const preview = resolveEffectiveRoutePreview(
          state.status,
          state.config,
          state.agentCatalog,
          target,
          Date.now()
        );
        const preselected = preview.selected || preview.hops[0];
        const primary = preview.hops[0];
        const needsChat = isChatOnlySelection(
          state.agentCatalog,
          preselected.agent,
          preselected.model,
          preselected.effort
        );
        const primaryAgInfo = findAgentInfo(state.agentCatalog, primary.agent);
        const primaryDefaultModel = primary.model !== "auto" ? primary.model : primaryAgInfo?.models?.[0]?.id || "auto";
        setState({
          confirmDrawer: {
            open: true,
            roleKey: target.key,
            roleName: target.name,
            taskTitle: "",
            taskDescription: state.quickTaskInput,
            track: preview.trackKey || target.recommendedTrack || "balanced",
            selectedHopIndex: preselected.hopIndex,
            agent: preselected.agent,
            model: preselected.model,
            effort: preselected.effort,
            surface: needsChat ? "chat" : "auto",
            workspaceIsolation: preview.worktreeMode || target.workspaceIsolation || target.worktreeMode || "current",
            forceBypassConcurrency: preselected.health.status === "cap_full",
            clearCooldownBeforeLaunch: false,
            submitting: false,
            error: null,
            fidelityAdjustments: [],
            manualCooldownOpen: false,
            manualCooldownAgent: primary.agent,
            manualCooldownScope: "agent",
            manualCooldownModel: primaryDefaultModel,
            manualCooldownPreset: "30m",
            manualCooldownBusy: false,
            manualCooldownFeedback: null
          }
        });
      },
      closeConfirmDrawer() {
        setState({
          confirmDrawer: { ...state.confirmDrawer, open: false, error: null }
        });
      },
      updateConfirmDrawer(patch) {
        setState({
          confirmDrawer: { ...state.confirmDrawer, ...patch }
        });
      },
      pickConfirmDrawerHop(hopIndex) {
        const draft = state.confirmDrawer;
        const member = state.members.find((m) => m.key === draft.roleKey);
        if (!member) return;
        const preview = resolveEffectiveRoutePreview(
          state.status,
          state.config,
          state.agentCatalog,
          member,
          Date.now()
        );
        const hop = preview.hops.find((h2) => h2.hopIndex === hopIndex);
        if (!hop) return;
        const needsChat = isChatOnlySelection(state.agentCatalog, hop.agent, hop.model, hop.effort);
        setState({
          confirmDrawer: {
            ...draft,
            selectedHopIndex: hop.hopIndex,
            agent: hop.agent,
            model: hop.model,
            effort: hop.effort,
            surface: needsChat ? "chat" : "auto",
            forceBypassConcurrency: hop.health.status === "cap_full",
            clearCooldownBeforeLaunch: false,
            error: null
          }
        });
      },
      async runQuickDispatch(member, taskDescriptionOverride, opts = {}) {
        if (!isQuickDispatchAllowed(state.status)) {
          setNotice({
            level: "warning",
            text: "当前工作区为非本机环境（Q4=B），面板 Quick Dispatch 已禁用。请在本机 Coordinator 使用 /team-router 或 tar_plan_team。"
          });
          return;
        }
        const desc = (taskDescriptionOverride ?? state.quickTaskInput).trim();
        if (!desc) {
          setNotice({ level: "warning", text: "请先输入任务描述后再执行 Quick Dispatch。" });
          return;
        }
        const forceBypass = Boolean(opts.forceBypassConcurrency);
        setState({ quickDispatching: true });
        try {
          const res = await rpc.call("router.quickDispatch", {
            roleKey: member.key,
            agentKey: member.key,
            taskDescription: desc,
            track: member.recommendedTrack,
            agent: member.recommendedAgent,
            model: member.recommendedModel,
            effort: member.recommendedEffort,
            workspaceIsolation: member.workspaceIsolation || member.worktreeMode,
            ...forceBypass ? { bypassAutoFailover: true, forceBypassConcurrency: true } : { bypassAutoFailover: false }
          });
          setState({ quickDispatching: false, nowMs: Date.now() });
          if (!res?.ok) {
            if (res?.uncertain) {
              setState({
                dispatchFeedback: {
                  kind: "uncertain",
                  roleName: member.name,
                  member,
                  agent: member.recommendedAgent,
                  model: member.recommendedModel,
                  code: res.code || "DISPATCH_UNCERTAIN",
                  error: res.error || "会话创建状态未知（可能已启动或产生副作用），严禁自动切备用与写入冷却。"
                },
                notice: {
                  level: "warning",
                  text: "派发结果不确定，请先核对态势页，勿盲目重复派发。",
                  detail: res.error || res.code
                }
              });
              return;
            }
            if (res?.code === "ALL_CANDIDATES_AT_CONCURRENCY_CAP") {
              setState({
                dispatchFeedback: {
                  kind: "all_full",
                  roleName: member.name,
                  member,
                  taskDescription: desc,
                  routingDecision: res.routingDecision || "serialized_all_full",
                  error: res.error || "全部可用候选 Agent 并发已满。",
                  skipReasons: res.skipReasons || [],
                  candidatesStatus: res.candidatesStatus || []
                }
              });
              return;
            }
            if (res?.code === "ALL_CANDIDATES_COOLED") {
              setState({
                dispatchFeedback: {
                  kind: "all_cooled",
                  roleName: member.name,
                  member,
                  taskDescription: desc,
                  earliestExpiresAt: res.earliestExpiresAt ?? null,
                  remainingMs: res.remainingMs ?? null,
                  error: res.error || "全部候选 Agent 处于冷却中，严禁自动盲派。",
                  skipReasons: res.skipReasons || [],
                  candidatesStatus: res.candidatesStatus || []
                }
              });
              return;
            }
            if (res?.code === "ALL_CANDIDATES_UNAVAILABLE") {
              setState({
                dispatchFeedback: {
                  kind: "unavailable",
                  roleName: member.name,
                  error: res.error || "全部候选 Agent 均不可用。",
                  skipReasons: res.skipReasons || []
                }
              });
              return;
            }
            setNotice({
              level: "error",
              text: `Quick Dispatch 失败：${res?.error || res?.code || "未知错误"}`
            });
            return;
          }
          const fidelityAdjustments = Array.isArray(res.fidelityAdjustments) ? res.fidelityAdjustments : [];
          const adjNote = fidelityAdjustments.length > 0 ? fidelityAdjustments.map((a) => `${a.field}: ${a.requested}→${a.effective}`).join("；") : "";
          if (res.failoverDisclosure?.switched === true) {
            setState({
              quickTaskInput: "",
              dispatchFeedback: {
                kind: "failover",
                roleName: member.name,
                memberKey: member.key,
                disclosure: res.failoverDisclosure,
                fidelityAdjustments,
                focusHint: res.dispatch?.focusHint || null
              }
            });
          } else {
            setState({
              quickTaskInput: "",
              dispatchFeedback: {
                kind: "success",
                roleName: member.name,
                agent: res.dispatch?.agent || member.recommendedAgent,
                model: res.dispatch?.model || member.recommendedModel,
                effort: res.dispatch?.effort || member.recommendedEffort,
                forced: forceBypass,
                focusHint: res.dispatch?.focusHint || null,
                fidelityAdjustments
              },
              notice: {
                level: "success",
                text: `已启动独立专业会话：${member.name}（${res.dispatch?.agent || member.recommendedAgent}）`,
                detail: [res.dispatch?.focusHint, adjNote].filter(Boolean).join(" · ") || void 0
              }
            });
          }
          void refreshStatusQuietly();
        } catch (err) {
          setState({ quickDispatching: false });
          setNotice({ level: "error", text: `Quick Dispatch 请求异常：${errorMessageOf(err)}` });
        }
      },
      async forceQuickDispatchFromFeedback() {
        const fb = state.dispatchFeedback;
        if (!fb || fb.kind !== "all_full") return;
        await controller.runQuickDispatch(fb.member, fb.taskDescription, { forceBypassConcurrency: true });
      },
      async submitConfirmDispatch() {
        const draft = state.confirmDrawer;
        if (!isQuickDispatchAllowed(state.status)) {
          setState({
            confirmDrawer: {
              ...draft,
              error: "非本机工作区禁止 Quick/Confirm Dispatch（Q4=B）。"
            }
          });
          return;
        }
        if (!draft.taskDescription.trim()) {
          setState({
            confirmDrawer: { ...draft, error: "请填写任务提示词描述。" }
          });
          return;
        }
        setState({
          confirmDrawer: { ...draft, submitting: true, error: null }
        });
        try {
          const res = await rpc.call("router.quickDispatch", {
            roleKey: draft.roleKey,
            agentKey: draft.roleKey,
            taskTitle: draft.taskTitle.trim() || void 0,
            taskDescription: draft.taskDescription.trim(),
            track: draft.track,
            agent: draft.agent,
            model: draft.model || "auto",
            effort: draft.effort || "auto",
            ...draft.surface !== "auto" ? { surface: draft.surface } : {},
            workspaceIsolation: draft.workspaceIsolation,
            bypassAutoFailover: true,
            ...draft.forceBypassConcurrency ? { forceBypassConcurrency: true } : {},
            ...draft.clearCooldownBeforeLaunch ? { clearCooldownBeforeLaunch: true } : {}
          });
          if (!res?.ok) {
            const msg = res?.uncertain ? `派发结果不确定（uncertain），严禁自动重派或写入冷却，请先核对态势页：${res.error || res.code || ""}` : res?.error || res?.code || "派发失败";
            setState({
              confirmDrawer: {
                ...draft,
                submitting: false,
                error: msg,
                fidelityAdjustments: res?.fidelityAdjustments || []
              }
            });
            return;
          }
          setState({
            quickTaskInput: "",
            confirmDrawer: { ...defaultConfirmDrawer(), open: false },
            dispatchFeedback: {
              kind: "success",
              roleName: draft.roleName,
              agent: res.dispatch?.agent || draft.agent,
              model: res.dispatch?.model || draft.model,
              effort: res.dispatch?.effort || draft.effort,
              forced: draft.forceBypassConcurrency,
              focusHint: res.dispatch?.focusHint || null,
              fidelityAdjustments: res.fidelityAdjustments || []
            },
            notice: {
              level: "success",
              text: `Confirm Dispatch 已启动：${draft.roleName}（${res.dispatch?.agent || draft.agent}）`,
              detail: res.dispatch?.focusHint || void 0
            }
          });
          void refreshStatusQuietly();
        } catch (err) {
          setState({
            confirmDrawer: {
              ...draft,
              submitting: false,
              error: errorMessageOf(err)
            }
          });
        }
      },
      async submitDrawerCooldown() {
        const draft = state.confirmDrawer;
        if (!draft.manualCooldownAgent) return;
        if (draft.manualCooldownScope === "model" && (!draft.manualCooldownModel || draft.manualCooldownModel === "auto")) {
          setState({
            confirmDrawer: {
              ...draft,
              manualCooldownFeedback: "单模型熔断请选择具体模型（不可为 auto）。"
            }
          });
          return;
        }
        setState({
          confirmDrawer: { ...draft, manualCooldownBusy: true, manualCooldownFeedback: null }
        });
        const ok = await controller.setCooldown({
          agent: draft.manualCooldownAgent,
          scope: draft.manualCooldownScope,
          ...draft.manualCooldownScope === "model" ? { model: draft.manualCooldownModel } : {},
          preset: draft.manualCooldownPreset
        });
        setState((prev) => ({
          confirmDrawer: {
            ...prev.confirmDrawer,
            manualCooldownBusy: false,
            manualCooldownOpen: ok ? false : prev.confirmDrawer.manualCooldownOpen,
            manualCooldownFeedback: ok ? `已上报冷却：${draft.manualCooldownScope === "model" ? `${draft.manualCooldownAgent}/${draft.manualCooldownModel}` : `${draft.manualCooldownAgent}（整 Agent）`}` : "上报冷却失败，请重试。"
          }
        }));
      },
      async importPromptSource() {
        const p = state.sourceImportPath.trim();
        if (!p) {
          setNotice({ level: "warning", text: "请输入要导入的本地提示词目录或 Markdown 文件路径。" });
          return;
        }
        setState({ sourceBusy: true });
        try {
          const res = await rpc.call("router.roster.manage", {
            action: "import",
            path: p,
            mode: state.sourceImportMode,
            namespace: state.sourceImportNamespace.trim() || void 0,
            label: state.sourceImportLabel.trim() || void 0
          });
          if (!res?.ok) throw new Error(res?.error || "导入提示词源失败");
          setState({
            sourceBusy: false,
            sourceImportPath: "",
            sourceImportNamespace: "",
            sourceImportLabel: "",
            sourceImportOpen: false
          });
          setNotice({ level: "success", text: `提示词源导入成功（当前共 ${res.totalMembers ?? state.totalCatalogMembers} 个角色）` });
          await controller.bootstrap({ forceReload: true });
        } catch (err) {
          setState({ sourceBusy: false });
          setNotice({ level: "error", text: `导入失败：${errorMessageOf(err)}` });
        }
      },
      async togglePromptSource(sourceId, enabled) {
        setState({ sourceBusy: true });
        try {
          const res = await rpc.call("router.roster.manage", {
            action: "toggle",
            sourceId,
            enabled
          });
          if (!res?.ok) throw new Error(res?.error || "切换源状态失败");
          setState({ sourceBusy: false });
          setNotice({ level: "success", text: enabled ? "已启用提示词源" : "已停用提示词源" });
          await controller.bootstrap({ forceReload: true });
        } catch (err) {
          setState({ sourceBusy: false });
          setNotice({ level: "error", text: `操作失败：${errorMessageOf(err)}` });
        }
      },
      async removePromptSource(sourceId) {
        setState({ sourceBusy: true });
        try {
          const res = await rpc.call("router.roster.manage", {
            action: "remove",
            sourceId
          });
          if (!res?.ok) throw new Error(res?.error || "移除提示词源失败");
          setState({ sourceBusy: false });
          setNotice({ level: "success", text: "已移除提示词源" });
          await controller.bootstrap({ forceReload: true });
        } catch (err) {
          setState({ sourceBusy: false });
          setNotice({ level: "error", text: `移除失败：${errorMessageOf(err)}` });
        }
      },
      async reloadRoster() {
        setState({ sourceBusy: true });
        try {
          const res = await rpc.call("router.roster.reload", {});
          if (!res?.ok) throw new Error(res?.error || "重载角色名录失败");
          setState({ sourceBusy: false });
          setNotice({ level: "success", text: `角色名录已重载（共 ${res.totalMembers ?? 0} 位成员）` });
          await controller.bootstrap({ forceReload: true });
        } catch (err) {
          setState({ sourceBusy: false });
          setNotice({ level: "error", text: `重载失败：${errorMessageOf(err)}` });
        }
      },
      // ── Routing v5 ─────────────────────────────────────────────────────────
      async probeAgents() {
        setState({ routingBusy: true });
        try {
          const res = await rpc.call(
            "router.routing.probe",
            { forceRefresh: true }
          );
          if (!res?.ok) throw new Error(res?.error || "探测失败");
          setState({
            routingBusy: false,
            agentCatalog: res.agentCatalog || state.agentCatalog
          });
          setNotice({
            level: "success",
            text: `实时探针完成：检测到 ${res.agentCatalog?.agents?.length ?? 0} 个 Agent（来源：${res.agentCatalog?.source || "unknown"}）`
          });
        } catch (err) {
          setState({ routingBusy: false });
          setNotice({ level: "error", text: `探针失败：${errorMessageOf(err)}` });
        }
      },
      async autoRecommendTracks() {
        setState({ routingBusy: true });
        try {
          const res = await rpc.call("router.routing.autoRecommend", { forceRefresh: true });
          if (!res?.ok) throw new Error(res?.error || "智能推荐失败");
          setState({
            routingBusy: false,
            config: res.config || state.config,
            agentCatalog: res.agentCatalog || state.agentCatalog,
            routingTracksDraft: res.config?.routing?.tracks ? cloneTracks(res.config.routing.tracks) : state.routingTracksDraft,
            editingPrimaryTrack: null,
            editingHop: null,
            addingHopTrack: null
          });
          setNotice({ level: "success", text: "已智能推荐三轨主路由与跨 Agent 备用链（保留已有策略与覆写）。" });
        } catch (err) {
          setState({ routingBusy: false });
          setNotice({ level: "error", text: `智能推荐失败：${errorMessageOf(err)}` });
        }
      },
      updateTrackDraft(track, patch) {
        const base = state.routingTracksDraft || state.config?.routing?.tracks;
        if (!base) return;
        setState({
          routingTracksDraft: {
            ...base,
            [track]: { ...base[track], ...patch }
          }
        });
      },
      async saveTracks() {
        if (!state.routingTracksDraft) return;
        const ok = await persistRoutingPatch(
          { routing: { tracks: state.routingTracksDraft } },
          "三轨路由配置已保存。"
        );
        if (ok) {
          setState({ editingPrimaryTrack: null });
        }
      },
      startAddTrackFallback(track) {
        const tracks = state.routingTracksDraft || state.config?.routing?.tracks;
        const currentTrack = tracks?.[track];
        const known = getKnownAgents(state.agentCatalog, state.config, state.status);
        const existingAgents = /* @__PURE__ */ new Set([
          currentTrack?.agent,
          ...(currentTrack?.fallbacks || []).map((f) => f.agent)
        ]);
        const candidate = known.find((a) => a.available && !existingAgents.has(a.id)) || known.find((a) => a.id !== currentTrack?.agent) || known[0];
        const draft = defaultHopForAgent(state.agentCatalog, candidate?.id || "codex");
        setState({
          addingHopTrack: track,
          editingHop: null,
          addingPolicyHopAgent: null,
          hopDraft: draft
        });
      },
      startEditTrackFallback(track, hopIndex) {
        const tracks = state.routingTracksDraft || state.config?.routing?.tracks;
        const hop = tracks?.[track]?.fallbacks?.[hopIndex];
        if (!hop) return;
        setState({
          editingHop: { trackKey: track, hopIndex },
          addingHopTrack: null,
          addingPolicyHopAgent: null,
          hopDraft: { ...hop }
        });
      },
      async addTrackFallback(track, hopOverride) {
        const tracks = state.routingTracksDraft || state.config?.routing?.tracks;
        if (!tracks) return false;
        const current = tracks[track];
        const existing = [...current.fallbacks || []];
        if (existing.length >= 3) {
          setNotice({ level: "warning", text: "每条轨道最多配置 3 项备用路由。" });
          return false;
        }
        const nextHop = {
          agent: (hopOverride || state.hopDraft).agent,
          model: (hopOverride || state.hopDraft).model || "auto",
          effort: (hopOverride || state.hopDraft).effort || "auto"
        };
        const k = hopKey(nextHop);
        if (k === hopKey(current)) {
          setNotice({ level: "warning", text: "备用路由不可与该轨道主路由三元组重复。" });
          return false;
        }
        if (existing.some((h2) => hopKey(h2) === k)) {
          setNotice({ level: "warning", text: "该轨道已存在相同的备用路由三元组。" });
          return false;
        }
        const nextFallbacks = [...existing, nextHop];
        const ok = await persistRoutingPatch(
          { routing: { tracks: { [track]: { fallbacks: nextFallbacks } } } },
          `已为 ${track} 轨道添加备用：${nextHop.agent}/${nextHop.model}`
        );
        if (ok) {
          setState({ addingHopTrack: null });
        }
        return ok;
      },
      async updateTrackFallback(track, hopIndex, hopOverride) {
        const tracks = state.routingTracksDraft || state.config?.routing?.tracks;
        if (!tracks) return false;
        const current = tracks[track];
        const existing = [...current.fallbacks || []];
        if (hopIndex < 0 || hopIndex >= existing.length) return false;
        const nextHop = {
          agent: (hopOverride || state.hopDraft).agent,
          model: (hopOverride || state.hopDraft).model || "auto",
          effort: (hopOverride || state.hopDraft).effort || "auto"
        };
        const k = hopKey(nextHop);
        if (k === hopKey(current)) {
          setNotice({ level: "warning", text: "备用路由不可与该轨道主路由三元组重复。" });
          return false;
        }
        if (existing.some((h2, i) => i !== hopIndex && hopKey(h2) === k)) {
          setNotice({ level: "warning", text: "该轨道已存在相同的备用路由三元组。" });
          return false;
        }
        existing[hopIndex] = nextHop;
        const ok = await persistRoutingPatch(
          { routing: { tracks: { [track]: { fallbacks: existing } } } },
          `已更新 ${track} 轨道 备${hopIndex + 1}：${nextHop.agent}/${nextHop.model}`
        );
        if (ok) {
          setState({ editingHop: null });
        }
        return ok;
      },
      async removeTrackFallback(track, hopIndex) {
        const tracks = state.routingTracksDraft || state.config?.routing?.tracks;
        if (!tracks) return;
        const existing = [...tracks[track]?.fallbacks || []];
        if (hopIndex < 0 || hopIndex >= existing.length) return;
        const [removed] = existing.splice(hopIndex, 1);
        const ok = await persistRoutingPatch(
          { routing: { tracks: { [track]: { fallbacks: existing } } } },
          `已移除 ${track} 轨道备用：${removed.agent}/${removed.model}`
        );
        if (ok) {
          setState({ editingHop: null });
        }
      },
      async moveTrackFallback(track, hopIndex, delta) {
        const tracks = state.routingTracksDraft || state.config?.routing?.tracks;
        if (!tracks) return;
        const existing = [...tracks[track]?.fallbacks || []];
        const targetIdx = hopIndex + delta;
        if (hopIndex < 0 || hopIndex >= existing.length || targetIdx < 0 || targetIdx >= existing.length) return;
        const tmp = existing[hopIndex];
        existing[hopIndex] = existing[targetIdx];
        existing[targetIdx] = tmp;
        await persistRoutingPatch(
          { routing: { tracks: { [track]: { fallbacks: existing } } } }
        );
      },
      async setGlobalConcurrency(patch) {
        await persistRoutingPatch(
          { routing: { concurrency: patch } },
          patch.overflowPolicy ? `全局满并发策略已切换为「${patch.overflowPolicy === "serial" ? "保守串行" : "同波溢出"}」` : typeof patch.countWaitingAsActive === "boolean" ? `waiting/blocked 计入并发已${patch.countWaitingAsActive ? "开启" : "关闭"}` : void 0
        );
      },
      async setAgentPolicy(agentId, patch) {
        const current = state.config?.routing?.agentPolicies?.[agentId] || {
          fallbacks: [],
          maxConcurrent: null
        };
        const nextPatch = {
          fallbacks: patch.fallbacks !== void 0 ? patch.fallbacks : current.fallbacks || [],
          maxConcurrent: patch.maxConcurrent !== void 0 ? patch.maxConcurrent : current.maxConcurrent ?? null
        };
        if (patch.overflowPolicy !== void 0) {
          nextPatch.overflowPolicy = patch.overflowPolicy;
        } else if (current.overflowPolicy) {
          nextPatch.overflowPolicy = current.overflowPolicy;
        }
        await persistRoutingPatch({
          routing: {
            agentPolicies: {
              [agentId]: nextPatch
            }
          }
        });
      },
      startAddPolicyFallback(agentId) {
        const known = getKnownAgents(state.agentCatalog, state.config, state.status);
        const other = known.find((a) => a.available && a.id !== agentId) || known.find((a) => a.id !== agentId) || known[0];
        setState({
          addingPolicyHopAgent: agentId,
          addingHopTrack: null,
          editingHop: null,
          policyHopDraft: defaultHopForAgent(state.agentCatalog, other?.id || "codex")
        });
      },
      async addAgentPolicyFallback(agentId, hopOverride) {
        const current = state.config?.routing?.agentPolicies?.[agentId] || {
          fallbacks: [],
          maxConcurrent: null
        };
        const existing = [...current.fallbacks || []];
        if (existing.length >= 3) {
          setNotice({ level: "warning", text: "每个 Agent 最多配置 3 项全局兜底。" });
          return false;
        }
        const nextHop = {
          agent: (hopOverride || state.policyHopDraft).agent,
          model: (hopOverride || state.policyHopDraft).model || "auto",
          effort: (hopOverride || state.policyHopDraft).effort || "auto"
        };
        if (nextHop.agent === agentId && nextHop.model === "auto") {
          setNotice({ level: "warning", text: '禁止同 Agent 且 model="auto" 的自环兜底，请选择具体模型或其他 Agent。' });
          return false;
        }
        if (existing.some((h2) => hopKey(h2) === hopKey(nextHop))) {
          setNotice({ level: "warning", text: `${agentId} 已存在相同的全局兜底项。` });
          return false;
        }
        const ok = await persistRoutingPatch(
          {
            routing: {
              agentPolicies: {
                [agentId]: {
                  fallbacks: [...existing, nextHop],
                  maxConcurrent: current.maxConcurrent ?? null,
                  ...current.overflowPolicy ? { overflowPolicy: current.overflowPolicy } : {}
                }
              }
            }
          },
          `已为 ${agentId} 添加全局兜底：${nextHop.agent}/${nextHop.model}`
        );
        if (ok) {
          setState({ addingPolicyHopAgent: null });
        }
        return ok;
      },
      async removeAgentPolicyFallback(agentId, hopIndex) {
        const current = state.config?.routing?.agentPolicies?.[agentId];
        if (!current) return;
        const existing = [...current.fallbacks || []];
        if (hopIndex < 0 || hopIndex >= existing.length) return;
        existing.splice(hopIndex, 1);
        await persistRoutingPatch({
          routing: {
            agentPolicies: {
              [agentId]: {
                fallbacks: existing,
                maxConcurrent: current.maxConcurrent ?? null,
                ...current.overflowPolicy ? { overflowPolicy: current.overflowPolicy } : {}
              }
            }
          }
        });
      },
      jumpToAgentPolicy(agentId) {
        setState({
          policiesOpen: true,
          expandedPolicyAgent: agentId,
          navigationAnchor: makeAnchor(`policy-${agentId}`)
        });
      },
      async saveDivisionOverride() {
        const division = state.divisionDraftName.trim();
        if (!division) {
          setNotice({ level: "warning", text: "请选择或输入分工名称。" });
          return;
        }
        const nextDivisions = {
          ...state.config?.routing?.divisions || {},
          [division]: state.divisionDraftTrack
        };
        const ok = await persistRoutingPatch(
          { routing: { divisions: nextDivisions } },
          `已设置分工 ${division} → ${state.divisionDraftTrack}`
        );
        if (ok) {
          setState({ divisionDraftName: "" });
        }
      },
      async removeDivisionOverride(division) {
        await persistRoutingPatch(
          { routing: { divisions: { [division]: null } } },
          `已移除分工 ${division} 的轨道覆写。`
        );
      },
      prefillRoleOverride(memberKey, suggestion) {
        const cleanKey = memberKey.replace(/^prompt:/, "");
        const existing = state.config?.routing?.agents?.[cleanKey];
        setState({
          activeView: "routing",
          roleOverridesOpen: true,
          overrideDraft: {
            memberKey: cleanKey,
            track: suggestion?.track || existing?.track || "balanced",
            agent: suggestion?.agent || existing?.agent || "",
            model: suggestion?.model || existing?.model || "",
            effort: existing?.effort || "",
            worktreeMode: existing?.worktreeMode || ""
          },
          notice: {
            level: "info",
            text: `已在路由页预填 ${cleanKey} 升轨覆写（尚未落盘，请确认后点击「保存角色覆写」）。`
          }
        });
      },
      async saveRoleOverride() {
        const d = state.overrideDraft;
        const key = d.memberKey.trim();
        if (!key) {
          setNotice({ level: "warning", text: "请选择或输入角色 key（如 builtin/implementer）。" });
          return;
        }
        const override = {};
        if (d.track) override.track = d.track;
        if (d.agent.trim()) override.agent = d.agent.trim();
        if (d.model.trim()) override.model = d.model.trim();
        if (d.effort.trim()) override.effort = d.effort.trim();
        if (d.worktreeMode) override.worktreeMode = d.worktreeMode;
        await persistRoutingPatch(
          { routing: { agents: { [key]: override } } },
          `已保存角色覆写：${key}`
        );
      },
      async removeRoleOverride(memberKey) {
        await persistRoutingPatch(
          { routing: { agents: { [memberKey]: null } } },
          `已移除角色覆写：${memberKey}`
        );
      },
      async dismissMigrationNotice() {
        try {
          const res = await rpc.call(
            "router.dismissMigrationNotice",
            {}
          );
          if (state.status) {
            setState({
              status: {
                ...state.status,
                migrationState: res?.migrationState || {
                  ...state.status.migrationState || { schemaVersion: 5 },
                  showLegacyWeeklyAutomationNotice: false
                }
              }
            });
          }
        } catch (err) {
          setNotice({ level: "error", text: `关闭升级提示失败：${errorMessageOf(err)}` });
        }
      },
      // ── Skills & AGENTS.md Opt-in ──────────────────────────────────────────
      async refreshSkills() {
        setState({ skillsBusy: true });
        try {
          const res = await rpc.call(
            "router.skillsSync",
            { action: "inspect" }
          );
          setState({
            skillsBusy: false,
            skillProjection: res.snapshot || state.skillProjection
          });
        } catch (err) {
          setState({ skillsBusy: false });
          setNotice({ level: "error", text: `检测技能投影失败：${errorMessageOf(err)}` });
        }
      },
      async syncSkills(overwriteConflicts = false) {
        setState({ skillsBusy: true, confirmOverwriteConflicts: false });
        try {
          const res = await rpc.call(
            "router.skillsSync",
            { action: "sync", overwriteConflicts }
          );
          if (!res?.ok) throw new Error(res?.error || "技能同步失败");
          setState({
            skillsBusy: false,
            skillProjection: res.snapshot || state.skillProjection
          });
          setNotice({
            level: "success",
            text: overwriteConflicts ? "已完成冲突备份覆写并重新投影 2 个捆绑技能。" : "已完成技能同步检查与投影更新。"
          });
        } catch (err) {
          setState({ skillsBusy: false });
          setNotice({ level: "error", text: `技能同步失败：${errorMessageOf(err)}` });
        }
      },
      async adoptSkillOwnership(skillNameOverride) {
        const name = (skillNameOverride ?? state.adoptSkillInput).trim();
        if (!name) {
          setNotice({ level: "warning", text: "请输入位于 ~/.agents/skills/ 下的实目录技能名称。" });
          return;
        }
        setState({ skillsBusy: true });
        try {
          const res = await rpc.call("router.skillsSync", {
            action: "adoptOwnership",
            skillName: name
          });
          setState({ skillsBusy: false });
          if (!res?.ok) {
            setNotice({
              level: "error",
              text: `纳入托管被拒绝（${res?.code || "ADOPT_OWNERSHIP_FAILED"}）：${res?.error || "未知错误"}`
            });
            return;
          }
          setState({
            adoptSkillInput: "",
            skillProjection: res.snapshot || state.skillProjection
          });
          setNotice({
            level: "success",
            text: `已将技能「${name}」纳入 .tar-skills.json 托管并补齐 Agent 投影。`
          });
        } catch (err) {
          setState({ skillsBusy: false });
          setNotice({ level: "error", text: `纳入托管异常：${errorMessageOf(err)}` });
        }
      },
      async writeAgentsRules() {
        setState({ rulesBusy: true });
        try {
          const res = await rpc.call("router.rulesOptIn", { action: "write" });
          if (!res?.ok) {
            setState({ rulesBusy: false, rulesOptIn: { ...state.rulesOptIn, ...res } });
            setNotice({ level: "error", text: res?.error || "写入 AGENTS.md 失败" });
            return;
          }
          const refreshed = await rpc.call("router.rulesOptIn", { action: "status" }).catch(() => res);
          setState({ rulesBusy: false, rulesOptIn: refreshed });
          setNotice({ level: "success", text: "已幂等写入/更新工作区 AGENTS.md 团队规则区块。" });
        } catch (err) {
          setState({ rulesBusy: false });
          setNotice({ level: "error", text: `写入 AGENTS.md 异常：${errorMessageOf(err)}` });
        }
      },
      async removeAgentsRules() {
        setState({ rulesBusy: true });
        try {
          const res = await rpc.call("router.rulesOptIn", { action: "remove" });
          if (!res?.ok) {
            setState({ rulesBusy: false });
            setNotice({ level: "error", text: res?.error || "移除 AGENTS.md 规则区块失败" });
            return;
          }
          const refreshed = await rpc.call("router.rulesOptIn", { action: "status" }).catch(() => res);
          setState({ rulesBusy: false, rulesOptIn: refreshed });
          setNotice({ level: "success", text: "已安全移除 AGENTS.md 中的 TAR 规则区块，周围内容保持原样。" });
        } catch (err) {
          setState({ rulesBusy: false });
          setNotice({ level: "error", text: `移除 AGENTS.md 规则异常：${errorMessageOf(err)}` });
        }
      },
      // ── Status & Cooldowns ─────────────────────────────────────────────────
      async refreshStatus() {
        setState({ statusBusy: true });
        try {
          const snap = await rpc.call("router.statusRefresh", { forceRefresh: true });
          setState({
            statusBusy: false,
            status: snap,
            nowMs: Date.now()
          });
        } catch (err) {
          setState({ statusBusy: false });
          setNotice({ level: "error", text: `刷新态势失败：${errorMessageOf(err)}` });
        }
      },
      async focusSession(target) {
        try {
          const res = await rpc.call("router.focusSession", {
            terminalId: target.terminalId || null,
            workspaceId: target.workspaceId || null
          });
          if (!res?.ok) {
            setNotice({ level: "warning", text: res?.error || "无法切换焦点到该会话。" });
            return;
          }
          if (res.mode === "workspace" && res.hint) {
            setState({ lastFocusHint: res.hint });
            setNotice({ level: "info", text: res.hint });
          } else {
            setState({ lastFocusHint: null });
          }
        } catch (err) {
          setNotice({ level: "error", text: `切焦失败：${errorMessageOf(err)}` });
        }
      },
      openManualBreakForAgent(agentId) {
        const ag = findAgentInfo(state.agentCatalog, agentId);
        const firstModel = ag?.models?.[0]?.id || "auto";
        setState({
          activeView: "status",
          navigationAnchor: makeAnchor("cooldowns"),
          manualBreakOpen: true,
          manualBreakAgent: agentId,
          manualBreakScope: "agent",
          manualBreakModel: firstModel
        });
      },
      async setCooldown(input) {
        if (input.scope === "model" && (!input.model || input.model === "auto")) {
          setNotice({ level: "warning", text: "单模型冷却必须指定具体的非 auto 模型。" });
          return false;
        }
        setState({ cooldownBusy: true });
        try {
          const res = await rpc.call("router.cooldown.set", {
            agent: input.agent,
            scope: input.scope,
            ...input.scope === "model" && input.model ? { model: input.model } : {},
            reasonKind: "manual",
            preset: input.preset,
            ...input.message?.trim() ? { message: input.message.trim() } : {}
          });
          if (!res?.ok || res?.applied === false) {
            throw new Error(res?.error || res?.skippedReason || "写入冷却失败");
          }
          setState({
            cooldownBusy: false,
            manualBreakOpen: false,
            manualBreakMessage: "",
            nowMs: Date.now()
          });
          setNotice({
            level: "warning",
            text: input.scope === "model" ? `已手动熔断单模型：${input.agent} / ${input.model}` : `已手动熔断整 Agent：${input.agent}`
          });
          await refreshStatusQuietly();
          return true;
        } catch (err) {
          setState({ cooldownBusy: false });
          setNotice({ level: "error", text: `熔断失败：${errorMessageOf(err)}` });
          return false;
        }
      },
      async clearCooldown(input) {
        setState({ cooldownBusy: true, confirmClearAllCooldowns: false });
        try {
          const res = await rpc.call("router.cooldown.clear", input);
          if (!res?.ok) throw new Error(res?.error || "恢复冷却失败");
          setState({
            cooldownBusy: false,
            nowMs: Date.now(),
            ...state.dispatchFeedback?.kind === "all_cooled" ? { dispatchFeedback: null } : {}
          });
          const clearedCount = res.clearedKeys?.length ?? 0;
          setNotice({
            level: "success",
            text: input.all ? `已全部恢复 ${clearedCount} 项冷却熔断。` : `已立即恢复路由冷却${input.key ? `（${input.key}）` : ""}。`
          });
          await refreshStatusQuietly();
          return true;
        } catch (err) {
          setState({ cooldownBusy: false });
          setNotice({ level: "error", text: `恢复冷却失败：${errorMessageOf(err)}` });
          return false;
        }
      }
    };
    return controller;
  }

  // plugins/team-agent-router/src/panel-web/components/ConfirmDispatchDrawer.tsx
  function ConfirmDispatchDrawer({
    draft,
    member,
    status,
    config,
    agentCatalog,
    nowMs,
    quickDispatchAllowed,
    onUpdate,
    onPickHop,
    onSubmitCooldown,
    onClose,
    onSubmit
  }) {
    if (!draft.open) return null;
    const agents = getKnownAgents(agentCatalog, config, status);
    const selectedAgent = findAgentInfo(agentCatalog, draft.agent);
    const models = selectedAgent?.models || [];
    const selectedModel = findModelInfo(agentCatalog, draft.agent, draft.model);
    const regularEfforts = selectedModel?.efforts || [];
    const chatEfforts = selectedModel?.chatEfforts || [];
    const preview = member ? resolveEffectiveRoutePreview(status, config, agentCatalog, member, nowMs) : null;
    const currentHealth = evaluateHopHealth(
      status,
      config,
      agentCatalog,
      { agent: draft.agent, model: draft.model, effort: draft.effort },
      nowMs
    );
    const surfaceHint = getInlineSurfaceHint(
      { agent: draft.agent, model: draft.model, effort: draft.effort },
      draft.workspaceIsolation,
      agentCatalog
    );
    const isCurrentCooled = currentHealth.status === "cooled_agent" || currentHealth.status === "cooled_model";
    const isCurrentFull = currentHealth.status === "cap_full";
    const manualAgentInfo = findAgentInfo(agentCatalog, draft.manualCooldownAgent);
    const manualModels = manualAgentInfo?.models || [];
    return /* @__PURE__ */ h("div", { className: "tar-drawer-backdrop", "data-testid": "confirm-dispatch-drawer", role: "dialog", "aria-modal": "true" }, /* @__PURE__ */ h("div", { className: "tar-drawer" }, /* @__PURE__ */ h("div", { className: "tar-drawer-header" }, /* @__PURE__ */ h("div", { className: "tar-col", style: { gap: "1px", minWidth: 0, flex: "1 1 auto" } }, /* @__PURE__ */ h("strong", { className: "tar-section-title tar-truncate" }, "Confirm Dispatch · 选路确认"), /* @__PURE__ */ h("span", { className: "tar-muted tar-xs tar-truncate" }, draft.roleName, "（", /* @__PURE__ */ h("span", { className: "tar-mono" }, draft.roleKey), "）")), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-xs is-ghost",
        "data-testid": "confirm-drawer-close",
        onClick: onClose
      },
      "关闭"
    )), /* @__PURE__ */ h("div", { className: "tar-drawer-body", "data-testid": "confirm-drawer-body" }, !quickDispatchAllowed ? /* @__PURE__ */ h("div", { className: "tar-banner is-degraded", "data-testid": "confirm-drawer-remote-blocked" }, /* @__PURE__ */ h("span", { className: "tar-banner-title" }, "非本机工作区已硬禁（Q4=B）"), /* @__PURE__ */ h("span", { className: "tar-xs" }, "请在本机 Coordinator 运行 /team-router 或 tar_plan_team 进行编排。")) : null, preview && preview.hops.length > 0 ? /* @__PURE__ */ h("div", { className: "tar-col", style: { gap: "4px" }, "data-testid": "drawer-candidate-list" }, /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("span", { className: "tar-label" }, "4 跳候选实时状态快选（点选填充参数）"), /* @__PURE__ */ h("span", { className: "tar-xs tar-muted" }, preview.hops.length, " 跳")), preview.hops.map((hop) => {
      const isSelected = draft.selectedHopIndex === hop.hopIndex && draft.agent === hop.agent && draft.model === hop.model;
      const isBlocked = hop.health.status !== "eligible";
      const badgeTone = hop.health.status === "eligible" ? "is-success" : hop.health.status === "cap_full" ? "is-warning" : "is-danger";
      return /* @__PURE__ */ h(
        "button",
        {
          key: `hop-${hop.hopIndex}`,
          type: "button",
          className: `tar-candidate-btn${isSelected ? " is-selected" : ""}${isBlocked ? " is-blocked" : ""}`,
          "data-testid": `drawer-hop-${hop.hopIndex}`,
          onClick: () => onPickHop(hop.hopIndex)
        },
        /* @__PURE__ */ h("div", { className: "tar-row-between", style: { flexWrap: "nowrap" } }, /* @__PURE__ */ h("div", { className: "tar-row-nowrap", style: { minWidth: 0, flex: "1 1 auto" } }, /* @__PURE__ */ h("span", { className: `tar-hop-rank${hop.hopIndex === 0 ? " is-primary" : ""}` }, hop.hopIndex === 0 ? "主" : `备${hop.hopIndex}`), /* @__PURE__ */ h("strong", { className: "tar-mono tar-truncate" }, hop.agent, " · ", hop.model)), /* @__PURE__ */ h("span", { className: `tar-badge ${badgeTone}` }, hop.health.label)),
        /* @__PURE__ */ h("div", { className: "tar-row-between tar-xs tar-muted" }, /* @__PURE__ */ h("span", null, "effort: ", hop.effort, " · 来源: ", hop.sourceLayer), hop.hopIndex === preview.selected.hopIndex && !isBlocked ? /* @__PURE__ */ h("span", { style: { color: "var(--tar-success-text)", fontWeight: "600" } }, "推荐") : null)
      );
    })) : null, /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "任务标题（可选）"), /* @__PURE__ */ h(
      "input",
      {
        type: "text",
        className: "tar-input",
        "data-testid": "confirm-task-title",
        placeholder: "例如：审查路由配置与降级边界",
        value: draft.taskTitle,
        onInput: (e) => onUpdate({ taskTitle: e.target.value })
      }
    )), /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "提示词 / 任务描述"), /* @__PURE__ */ h(
      "textarea",
      {
        className: "tar-textarea",
        "data-testid": "confirm-task-desc",
        placeholder: "描述目标、相关文件与期望验收标准…",
        value: draft.taskDescription,
        onInput: (e) => onUpdate({ taskDescription: e.target.value })
      }
    )), /* @__PURE__ */ h("div", { className: "tar-grid-2" }, /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "轨道 Track"), /* @__PURE__ */ h(
      "select",
      {
        className: "tar-select",
        "data-testid": "confirm-track",
        value: draft.track,
        onChange: (e) => onUpdate({ track: e.target.value })
      },
      /* @__PURE__ */ h("option", { value: "deep" }, "deep（深度推理）"),
      /* @__PURE__ */ h("option", { value: "balanced" }, "balanced（均衡）"),
      /* @__PURE__ */ h("option", { value: "execution" }, "execution（高频执行）")
    )), /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "Agent（自由覆盖）"), /* @__PURE__ */ h(
      "select",
      {
        className: "tar-select",
        "data-testid": "confirm-agent",
        value: draft.agent,
        onChange: (e) => {
          const nextAgent = e.target.value;
          const nextInfo = findAgentInfo(agentCatalog, nextAgent);
          const defModel = nextInfo?.models?.find((m) => m.isDefault) || nextInfo?.models?.[0];
          onUpdate({
            selectedHopIndex: null,
            agent: nextAgent,
            model: defModel?.id || "auto",
            effort: defModel?.effortsKnown === false ? "auto" : defModel?.defaultEffort || "auto",
            surface: nextAgent === "dsh" ? "chat" : draft.surface
          });
        }
      },
      agents.length === 0 ? /* @__PURE__ */ h("option", { value: draft.agent }, draft.agent) : agents.map((a) => /* @__PURE__ */ h("option", { key: a.id, value: a.id }, a.name, " (", a.id, ")", a.available ? "" : ` [不可用]`))
    ))), /* @__PURE__ */ h("div", { className: "tar-grid-2" }, /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "Model"), /* @__PURE__ */ h(
      "select",
      {
        className: "tar-select",
        "data-testid": "confirm-model",
        value: draft.model,
        onChange: (e) => onUpdate({ selectedHopIndex: null, model: e.target.value })
      },
      /* @__PURE__ */ h("option", { value: "auto" }, "auto（默认）"),
      models.map((m) => /* @__PURE__ */ h("option", { key: m.id, value: m.id }, m.label, m.isDefault ? " ★" : "")),
      draft.model && draft.model !== "auto" && !models.some((m) => m.id === draft.model) ? /* @__PURE__ */ h("option", { value: draft.model }, draft.model) : null
    )), /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "Effort"), /* @__PURE__ */ h(
      "select",
      {
        className: "tar-select",
        "data-testid": "confirm-effort",
        value: draft.effort,
        onChange: (e) => {
          const nextEffort = e.target.value;
          const isChatOnly = chatEfforts.some((ce) => ce.value === nextEffort);
          onUpdate({
            effort: nextEffort,
            ...isChatOnly ? { surface: "chat" } : {}
          });
        }
      },
      /* @__PURE__ */ h("option", { value: "auto" }, "auto"),
      regularEfforts.map((ef) => /* @__PURE__ */ h("option", { key: ef.value, value: ef.value }, ef.label, " (", ef.value, ")")),
      chatEfforts.map((ce) => /* @__PURE__ */ h("option", { key: `chat:${ce.value}`, value: ce.value }, ce.label, " (", ce.value, " · Chat-only)")),
      draft.effort && draft.effort !== "auto" && !regularEfforts.some((ef) => ef.value === draft.effort) && !chatEfforts.some((ce) => ce.value === draft.effort) ? /* @__PURE__ */ h("option", { value: draft.effort }, draft.effort) : null
    ))), /* @__PURE__ */ h("div", { className: "tar-grid-2" }, /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "Surface"), /* @__PURE__ */ h(
      "select",
      {
        className: "tar-select",
        "data-testid": "confirm-surface",
        value: draft.surface,
        onChange: (e) => onUpdate({ surface: e.target.value })
      },
      /* @__PURE__ */ h("option", { value: "auto" }, "auto（自动保真）"),
      /* @__PURE__ */ h("option", { value: "chat" }, "chat（全保真）"),
      /* @__PURE__ */ h("option", { value: "terminal" }, "terminal")
    )), /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "工作区隔离 Isolation"), /* @__PURE__ */ h(
      "select",
      {
        className: "tar-select",
        "data-testid": "confirm-isolation",
        value: draft.workspaceIsolation,
        onChange: (e) => onUpdate({ workspaceIsolation: e.target.value })
      },
      /* @__PURE__ */ h("option", { value: "current" }, "current（当前工作区）"),
      /* @__PURE__ */ h("option", { value: "new-child" }, "new-child（独立子 Worktree）")
    ))), isCurrentCooled ? /* @__PURE__ */ h("label", { className: "tar-check-row", "data-testid": "drawer-clear-cooldown-opt" }, /* @__PURE__ */ h(
      "input",
      {
        type: "checkbox",
        checked: draft.clearCooldownBeforeLaunch,
        onChange: (e) => onUpdate({ clearCooldownBeforeLaunch: e.target.checked })
      }
    ), /* @__PURE__ */ h("span", null, "启动前自动解除当前候选冷却（", currentHealth.label, "）")) : null, isCurrentFull ? /* @__PURE__ */ h("label", { className: "tar-check-row", "data-testid": "drawer-force-cap-opt" }, /* @__PURE__ */ h(
      "input",
      {
        type: "checkbox",
        checked: draft.forceBypassConcurrency,
        onChange: (e) => onUpdate({ forceBypassConcurrency: e.target.checked })
      }
    ), /* @__PURE__ */ h("span", null, "无视当前并发上限强行启动（", currentHealth.label, "）")) : null, surfaceHint ? /* @__PURE__ */ h(
      "div",
      {
        className: `tar-inline-note${surfaceHint.tone === "warning" ? " is-warning" : ""}`,
        "data-testid": "confirm-surface-hint"
      },
      surfaceHint.text
    ) : null, /* @__PURE__ */ h("span", { className: "tar-xs tar-muted" }, "人工选路固定以 ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "bypassAutoFailover: true"), " 提交，绝不静默改道。"), draft.error ? /* @__PURE__ */ h("div", { className: "tar-banner is-error", role: "alert", "data-testid": "confirm-drawer-error" }, /* @__PURE__ */ h("span", { className: "tar-banner-title" }, "派发未完成"), /* @__PURE__ */ h("span", { className: "tar-xs" }, draft.error)) : null, draft.fidelityAdjustments.length > 0 ? /* @__PURE__ */ h("div", { className: "tar-banner is-warning" }, /* @__PURE__ */ h("span", { className: "tar-banner-title" }, "保真调整记录"), draft.fidelityAdjustments.map((adj, idx) => /* @__PURE__ */ h("span", { key: idx, className: "tar-xs" }, adj.field, ": ", adj.requested, " → ", adj.effective, "（", adj.actionHint || adj.reason, "）"))) : null, /* @__PURE__ */ h("div", { className: "tar-card tar-card-tight", "data-testid": "drawer-manual-cooldown" }, /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-disclosure-btn is-plain",
        "data-testid": "drawer-toggle-cooldown-btn",
        onClick: () => onUpdate({ manualCooldownOpen: !draft.manualCooldownOpen })
      },
      /* @__PURE__ */ h("span", { className: "tar-xs", style: { fontWeight: "600", color: "var(--tar-danger-text)" } }, "主 Agent 异常？顺手上报冷却"),
      /* @__PURE__ */ h("span", { className: "tar-muted" }, draft.manualCooldownOpen ? "▾" : "▸")
    ), draft.manualCooldownFeedback ? /* @__PURE__ */ h("span", { className: "tar-xs", style: { color: "var(--tar-success-text)" }, "data-testid": "drawer-cooldown-feedback" }, draft.manualCooldownFeedback) : null, draft.manualCooldownOpen ? /* @__PURE__ */ h("div", { className: "tar-col", style: { gap: "5px", paddingTop: "4px" }, "data-testid": "drawer-cooldown-form" }, /* @__PURE__ */ h("div", { className: "tar-grid-2" }, /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "故障 Agent"), /* @__PURE__ */ h(
      "select",
      {
        className: "tar-select",
        "data-testid": "drawer-cd-agent",
        value: draft.manualCooldownAgent,
        onChange: (e) => {
          const nextAgent = e.target.value;
          const nextInfo = findAgentInfo(agentCatalog, nextAgent);
          onUpdate({
            manualCooldownAgent: nextAgent,
            manualCooldownModel: nextInfo?.models?.[0]?.id || "auto"
          });
        }
      },
      agents.map((a) => /* @__PURE__ */ h("option", { key: a.id, value: a.id }, a.id)),
      !agents.some((a) => a.id === draft.manualCooldownAgent) ? /* @__PURE__ */ h("option", { value: draft.manualCooldownAgent }, draft.manualCooldownAgent) : null
    )), /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "粒度"), /* @__PURE__ */ h(
      "select",
      {
        className: "tar-select",
        "data-testid": "drawer-cd-scope",
        value: draft.manualCooldownScope,
        onChange: (e) => onUpdate({
          manualCooldownScope: e.target.value
        })
      },
      /* @__PURE__ */ h("option", { value: "agent" }, "整 Agent"),
      /* @__PURE__ */ h("option", { value: "model" }, "仅单模型")
    ))), draft.manualCooldownScope === "model" ? manualModels.length > 0 ? /* @__PURE__ */ h(
      "select",
      {
        className: "tar-select",
        "data-testid": "drawer-cd-model",
        value: draft.manualCooldownModel,
        onChange: (e) => onUpdate({ manualCooldownModel: e.target.value })
      },
      manualModels.map((m) => /* @__PURE__ */ h("option", { key: m.id, value: m.id }, m.label))
    ) : /* @__PURE__ */ h(
      "input",
      {
        type: "text",
        className: "tar-input",
        "data-testid": "drawer-cd-model",
        placeholder: "输入具体模型 ID",
        value: draft.manualCooldownModel === "auto" ? "" : draft.manualCooldownModel,
        onInput: (e) => onUpdate({ manualCooldownModel: e.target.value })
      }
    ) : null, /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("div", { className: "tar-cap-pills" }, COOLDOWN_PRESETS.map((p) => /* @__PURE__ */ h(
      "button",
      {
        key: p.id,
        type: "button",
        className: `tar-cap-pill${draft.manualCooldownPreset === p.id ? " is-active" : ""}`,
        "data-testid": `drawer-cd-preset-${p.id}`,
        onClick: () => onUpdate({ manualCooldownPreset: p.id })
      },
      p.shortLabel
    ))), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-xs is-danger",
        "data-testid": "drawer-submit-cooldown-btn",
        disabled: draft.manualCooldownBusy,
        onClick: onSubmitCooldown
      },
      draft.manualCooldownBusy ? "上报中…" : "上报冷却"
    ))) : null)), /* @__PURE__ */ h("div", { className: "tar-drawer-footer" }, /* @__PURE__ */ h("button", { type: "button", className: "tar-btn is-xs is-outline", onClick: onClose }, "取消"), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-xs is-primary",
        "data-testid": "confirm-dispatch-submit",
        disabled: !quickDispatchAllowed || draft.submitting,
        onClick: onSubmit
      },
      draft.submitting ? "正在启动…" : `确认启动（${draft.agent}）`
    ))));
  }

  // plugins/team-agent-router/src/panel-web/views/RosterView.tsx
  var LAYER_FILTERS = [
    { id: "all", label: "全部" },
    { id: "L0", label: "L0 内置" },
    { id: "L1", label: "L1 导入" },
    { id: "L2", label: "L2 覆写" },
    { id: "L3", label: "L3 工作区" }
  ];
  function renderDispatchFeedback(fb, state, controller) {
    if (!fb) return null;
    if (fb.kind === "uncertain") {
      return /* @__PURE__ */ h("div", { className: "tar-banner is-danger", role: "alert", "data-testid": "dispatch-uncertain-banner" }, /* @__PURE__ */ h("div", { className: "tar-banner-head" }, /* @__PURE__ */ h("span", { className: "tar-banner-title" }, "派发结果未知（uncertain）— 已停止自动重派"), /* @__PURE__ */ h(
        "button",
        {
          type: "button",
          className: "tar-btn is-xs is-ghost",
          "data-testid": "dispatch-feedback-dismiss",
          onClick: () => controller.dismissDispatchFeedback()
        },
        "关闭"
      )), /* @__PURE__ */ h("span", { className: "tar-xs" }, "错误码：", /* @__PURE__ */ h("code", { className: "tar-mono" }, fb.code), "（目标 ", fb.agent, "/", fb.model, "）"), /* @__PURE__ */ h("span", { className: "tar-xs" }, fb.error), /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "4px" } }, /* @__PURE__ */ h("span", { className: "tar-badge is-danger" }, "禁止自动切备用"), /* @__PURE__ */ h("span", { className: "tar-badge is-danger" }, "禁止写入冷却")), /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "5px", marginTop: "2px" } }, /* @__PURE__ */ h(
        "button",
        {
          type: "button",
          className: "tar-btn is-xs is-outline",
          "data-testid": "uncertain-check-status-btn",
          onClick: () => controller.setView("status", "concurrency")
        },
        "检查活跃会话"
      ), /* @__PURE__ */ h(
        "button",
        {
          type: "button",
          className: "tar-btn is-xs is-primary",
          "data-testid": "uncertain-open-drawer-btn",
          onClick: () => controller.openConfirmDrawer(fb.member)
        },
        "手动确认后重试"
      )));
    }
    if (fb.kind === "failover") {
      const fd = fb.disclosure;
      const isCooldownReason = fd.reasonCode === "cooled_agent" || fd.reasonCode === "cooled_model";
      const cooldownKeyToClear = fd.cooldownKey || (fd.reasonCode === "cooled_agent" ? `agent:${fd.from.agent}` : fd.reasonCode === "cooled_model" && fd.from.model && fd.from.model !== "auto" ? `model:${fd.from.agent}:${fd.from.model}` : null);
      return /* @__PURE__ */ h("div", { className: "tar-banner is-warning", role: "status", "data-testid": "dispatch-failover-banner" }, /* @__PURE__ */ h("div", { className: "tar-banner-head" }, /* @__PURE__ */ h("span", { className: "tar-banner-title" }, "已从 ", fd.from.agent, " 切至 ", fd.to.agent, "（", fd.reasonSummary, "）"), /* @__PURE__ */ h(
        "button",
        {
          type: "button",
          className: "tar-btn is-xs is-ghost",
          "data-testid": "dispatch-feedback-dismiss",
          onClick: () => controller.dismissDispatchFeedback()
        },
        "关闭"
      )), /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "4px" } }, /* @__PURE__ */ h("span", { className: "tar-badge is-warning" }, "阶段：", fd.stage === "prelaunch" ? "pre-launch 失败" : "预检切换"), /* @__PURE__ */ h("span", { className: "tar-badge is-info" }, "备", fd.to.hopIndex, " · ", fd.to.model, " · ", fd.to.effort)), fb.focusHint ? /* @__PURE__ */ h("span", { className: "tar-xs" }, fb.focusHint) : null, fb.fidelityAdjustments.length > 0 ? /* @__PURE__ */ h("span", { className: "tar-xs" }, "Surface 保真：", fb.fidelityAdjustments.map((a) => a.actionHint || `${a.field}:${a.requested}→${a.effective}`).join("；")) : null, /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "5px" } }, /* @__PURE__ */ h(
        "button",
        {
          type: "button",
          className: "tar-btn is-xs is-outline",
          "data-testid": "failover-goto-status-btn",
          onClick: () => controller.setView("status", isCooldownReason ? "cooldowns" : "concurrency")
        },
        "查看态势"
      ), cooldownKeyToClear ? /* @__PURE__ */ h(
        "button",
        {
          type: "button",
          className: "tar-btn is-xs is-success-soft",
          "data-testid": "failover-clear-cooldown-btn",
          disabled: state.cooldownBusy,
          onClick: () => void controller.clearCooldown({ key: cooldownKeyToClear })
        },
        "解除冷却"
      ) : null));
    }
    if (fb.kind === "all_full") {
      const isSerialPolicy = fb.routingDecision === "serialized_policy";
      return /* @__PURE__ */ h("div", { className: "tar-banner is-warning", role: "status", "data-testid": "dispatch-all-full-banner" }, /* @__PURE__ */ h("div", { className: "tar-banner-head" }, /* @__PURE__ */ h("span", { className: "tar-banner-title" }, isSerialPolicy ? "主路由满载（保守串行）" : "全部候选并发已满"), /* @__PURE__ */ h(
        "button",
        {
          type: "button",
          className: "tar-btn is-xs is-ghost",
          "data-testid": "dispatch-feedback-dismiss",
          onClick: () => controller.dismissDispatchFeedback()
        },
        "关闭"
      )), /* @__PURE__ */ h("span", { className: "tar-xs" }, fb.error), fb.skipReasons.length > 0 ? /* @__PURE__ */ h("span", { className: "tar-xs" }, "明细：", fb.skipReasons.map((s) => `${s.agent}(${s.model}): ${s.detail || s.reason}`).join("；")) : null, /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "5px" } }, /* @__PURE__ */ h(
        "button",
        {
          type: "button",
          className: "tar-btn is-xs is-primary",
          "data-testid": "all-full-wait-btn",
          onClick: () => controller.dismissDispatchFeedback()
        },
        "等待空闲（推荐）"
      ), /* @__PURE__ */ h(
        "button",
        {
          type: "button",
          className: "tar-btn is-xs is-outline",
          "data-testid": "all-full-force-btn",
          disabled: state.quickDispatching,
          onClick: () => void controller.forceQuickDispatchFromFeedback()
        },
        "强行派发（无视上限）"
      )));
    }
    if (fb.kind === "all_cooled") {
      const remMs = fb.earliestExpiresAt !== null ? Math.max(0, fb.earliestExpiresAt - state.nowMs) : fb.remainingMs;
      const cooledCandidates = fb.candidatesStatus.filter((c) => c.cooldownKey).slice().sort((a, b) => (a.cooldownExpiresAt ?? Infinity) - (b.cooldownExpiresAt ?? Infinity));
      const earliestCandidate = cooledCandidates[0] || null;
      const fallbackActiveCooldown = getActiveCooldownEntries(state.status, state.nowMs)[0] || null;
      const recoverKey = earliestCandidate?.cooldownKey || fallbackActiveCooldown?.key || null;
      const recoverLabel = earliestCandidate?.agent || fallbackActiveCooldown?.agent || "";
      return /* @__PURE__ */ h("div", { className: "tar-banner is-danger", role: "alert", "data-testid": "dispatch-all-cooled-banner" }, /* @__PURE__ */ h("div", { className: "tar-banner-head" }, /* @__PURE__ */ h("span", { className: "tar-banner-title" }, "全部候选冷却中 — 严禁自动盲派"), /* @__PURE__ */ h(
        "button",
        {
          type: "button",
          className: "tar-btn is-xs is-ghost",
          "data-testid": "dispatch-feedback-dismiss",
          onClick: () => controller.dismissDispatchFeedback()
        },
        "关闭"
      )), /* @__PURE__ */ h("span", { className: "tar-xs" }, "最早解锁倒计时：", /* @__PURE__ */ h(
        "strong",
        {
          className: "tar-countdown",
          "data-testid": "all-cooled-countdown",
          "data-countdown-expires": fb.earliestExpiresAt !== null ? String(fb.earliestExpiresAt) : ""
        },
        formatDurationMs(remMs)
      ), recoverLabel ? `（${recoverLabel}）` : ""), fb.skipReasons.length > 0 ? /* @__PURE__ */ h("span", { className: "tar-xs" }, "跳过明细：", fb.skipReasons.map((s) => `${s.agent}(${s.model}): ${s.detail || s.reason}`).join("；")) : /* @__PURE__ */ h("span", { className: "tar-xs" }, fb.error), /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "5px" } }, recoverKey ? /* @__PURE__ */ h(
        "button",
        {
          type: "button",
          className: "tar-btn is-xs is-success-soft",
          "data-testid": "all-cooled-recover-btn",
          disabled: state.cooldownBusy,
          onClick: () => void controller.clearCooldown({ key: recoverKey })
        },
        "恢复冷却",
        recoverLabel ? ` (${recoverLabel})` : ""
      ) : /* @__PURE__ */ h(
        "button",
        {
          type: "button",
          className: "tar-btn is-xs is-success-soft",
          "data-testid": "all-cooled-recover-btn",
          onClick: () => controller.setView("status", "cooldowns")
        },
        "前往恢复冷却"
      ), /* @__PURE__ */ h(
        "button",
        {
          type: "button",
          className: "tar-btn is-xs is-outline",
          "data-testid": "all-cooled-open-drawer-btn",
          onClick: () => controller.openConfirmDrawer(fb.member)
        },
        "打开抽屉手动选路"
      )));
    }
    if (fb.kind === "unavailable") {
      return /* @__PURE__ */ h("div", { className: "tar-banner is-danger", role: "alert", "data-testid": "dispatch-unavailable-banner" }, /* @__PURE__ */ h("div", { className: "tar-banner-head" }, /* @__PURE__ */ h("span", { className: "tar-banner-title" }, "全部候选 Agent 不可用"), /* @__PURE__ */ h(
        "button",
        {
          type: "button",
          className: "tar-btn is-xs is-ghost",
          "data-testid": "dispatch-feedback-dismiss",
          onClick: () => controller.dismissDispatchFeedback()
        },
        "关闭"
      )), /* @__PURE__ */ h("span", { className: "tar-xs" }, fb.error));
    }
    return /* @__PURE__ */ h("div", { className: "tar-banner is-success", role: "status", "data-testid": "dispatch-success-banner" }, /* @__PURE__ */ h("div", { className: "tar-banner-head" }, /* @__PURE__ */ h("span", { className: "tar-banner-title" }, "已启动独立会话：", fb.agent, " · ", fb.model), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-xs is-ghost",
        "data-testid": "dispatch-feedback-dismiss",
        onClick: () => controller.dismissDispatchFeedback()
      },
      "关闭"
    )), /* @__PURE__ */ h("span", { className: "tar-xs" }, "角色：", fb.roleName, fb.forced ? "（用户确认无视并发上限强行派发）" : "（主路由健康命中）", fb.focusHint ? ` · ${fb.focusHint}` : ""));
  }
  function RosterView({ state, controller }) {
    const quickAllowed = isQuickDispatchAllowed(state.status);
    const envCap = state.status?.environmentCapability;
    const sources = state.config?.prompts?.sources || [];
    const filteredMembers = state.members.filter((m) => {
      if (state.rosterLayerFilter !== "all" && inferMemberLayer(m) !== state.rosterLayerFilter) {
        return false;
      }
      return true;
    });
    const selectedMember = filteredMembers.find((m) => m.key === state.selectedRoleKey) || state.members.find((m) => m.key === state.selectedRoleKey) || filteredMembers[0] || null;
    const selectedPreview = selectedMember ? resolveEffectiveRoutePreview(state.status, state.config, state.agentCatalog, selectedMember, state.nowMs) : null;
    const drawerMember = state.confirmDrawer.open ? state.members.find((m) => m.key === state.confirmDrawer.roleKey) || selectedMember : null;
    return /* @__PURE__ */ h("div", { className: "tar-section", "data-testid": "view-roster" }, !quickAllowed && state.status ? /* @__PURE__ */ h("div", { className: "tar-banner is-degraded", role: "status", "data-testid": "remote-degraded-banner" }, /* @__PURE__ */ h("span", { className: "tar-banner-title" }, "非本机工作区降级（Q4=B · ", envCap?.hostKind || state.status.focusedWorkspace?.hostId || "remote", "）"), /* @__PURE__ */ h("span", { className: "tar-xs" }, "面板 Quick Dispatch 与 Confirm Dispatch 在非本机工作区已硬禁。请在本机 Coordinator 运行", " ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "/team-router"), " 或 ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "tar_plan_team"), "，再配合 ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "orca orchestration --on …"), " 执行编排。"), envCap?.degradedCapabilities && envCap.degradedCapabilities.length > 0 ? /* @__PURE__ */ h("span", { className: "tar-xs" }, "受限能力：", envCap.degradedCapabilities.join(" · ")) : null) : null, renderDispatchFeedback(state.dispatchFeedback, state, controller), /* @__PURE__ */ h("div", { className: "tar-card tar-card-tight" }, /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "4px" } }, /* @__PURE__ */ h(
      "input",
      {
        type: "text",
        className: "tar-input",
        style: { flex: "1 1 110px" },
        "data-testid": "roster-search-input",
        placeholder: "搜索角色（中文/拼音/slug）",
        value: state.rosterQuery,
        onInput: (e) => controller.setState({ rosterQuery: e.target.value }),
        onKeyDown: (e) => {
          if (e.key === "Enter") void controller.searchRoster();
        }
      }
    ), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-xs is-primary",
        "data-testid": "roster-search-btn",
        disabled: state.rosterSearching,
        onClick: () => void controller.searchRoster()
      },
      state.rosterSearching ? "搜索…" : "搜索"
    ), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-xs is-outline",
        "data-testid": "roster-reload-btn",
        disabled: state.sourceBusy,
        onClick: () => void controller.reloadRoster()
      },
      "重载"
    )), /* @__PURE__ */ h("div", { className: "tar-pills", role: "group", "aria-label": "按层级筛选" }, LAYER_FILTERS.map((lf) => /* @__PURE__ */ h(
      "button",
      {
        key: lf.id,
        type: "button",
        className: `tar-pill${state.rosterLayerFilter === lf.id ? " is-active" : ""}`,
        "data-testid": `roster-layer-${lf.id}`,
        onClick: () => controller.setState({ rosterLayerFilter: lf.id })
      },
      lf.label
    ))), state.divisions.length > 0 ? /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "5px" } }, /* @__PURE__ */ h("label", { className: "tar-label", style: { flexShrink: 0 } }, "分工"), /* @__PURE__ */ h(
      "select",
      {
        className: "tar-select",
        style: { flex: "1 1 120px" },
        "data-testid": "roster-division-select",
        value: state.rosterDivisionFilter,
        onChange: (e) => {
          const nextDiv = e.target.value;
          void controller.searchRoster(state.rosterQuery, nextDiv);
        }
      },
      /* @__PURE__ */ h("option", { value: "all" }, "全部分工（", state.totalCatalogMembers, " 角色）"),
      state.divisions.map((div) => /* @__PURE__ */ h("option", { key: div.name, value: div.name }, div.label, " (", div.name, ") · ", div.count))
    )) : null), state.rosterError ? /* @__PURE__ */ h("div", { className: "tar-state-box is-error", role: "alert", "data-testid": "roster-error-state" }, /* @__PURE__ */ h("strong", null, "角色检索失败"), /* @__PURE__ */ h("span", null, state.rosterError), /* @__PURE__ */ h("div", null, /* @__PURE__ */ h("button", { type: "button", className: "tar-btn is-xs is-outline", onClick: () => void controller.searchRoster() }, "重试检索"))) : filteredMembers.length === 0 ? /* @__PURE__ */ h("div", { className: "tar-state-box", "data-testid": "roster-empty-state" }, /* @__PURE__ */ h("span", null, "未找到匹配的角色，请尝试调整搜索词或分层筛选。")) : /* @__PURE__ */ h("div", { className: "tar-list", "data-testid": "roster-list" }, filteredMembers.map((member) => {
      const layer = inferMemberLayer(member);
      const isSelected = selectedMember?.key === member.key;
      const preview = resolveEffectiveRoutePreview(
        state.status,
        state.config,
        state.agentCatalog,
        member,
        state.nowMs
      );
      const badgeTone = preview.decision === "primary" ? "is-success" : preview.decision === "degraded_all_cooled" || preview.decision === "unavailable_all" ? "is-danger" : "is-warning";
      const routeShort = preview.decision === "primary" ? preview.selected.agent : preview.decision === "degraded_all_cooled" ? "全冷却" : preview.decision === "unavailable_all" ? "不可用" : `→ ${preview.selected.agent}`;
      return /* @__PURE__ */ h(
        "div",
        {
          key: member.key,
          className: `tar-list-item${isSelected ? " is-selected" : ""}`,
          "data-testid": `roster-item-${member.key}`,
          onClick: () => void controller.selectRole(member.key)
        },
        /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "4px", minWidth: 0 } }, /* @__PURE__ */ h("strong", { className: "tar-truncate" }, member.name), /* @__PURE__ */ h("span", { className: "tar-badge is-info" }, layer)), /* @__PURE__ */ h("span", { className: `tar-badge ${badgeTone}` }, preview.trackKey, " · ", routeShort)),
        /* @__PURE__ */ h("span", { className: "tar-muted tar-xs" }, member.description || member.key),
        /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "4px" } }, /* @__PURE__ */ h("span", { className: "tar-mono tar-xs tar-muted tar-truncate" }, member.key), /* @__PURE__ */ h("span", { className: "tar-badge" }, member.writeTools ? "写任务" : "只读", " · ", member.workspaceIsolation || member.worktreeMode), member.availabilityWarning ? /* @__PURE__ */ h("span", { className: "tar-badge is-warning" }, member.availabilityWarning) : null)
      );
    })), selectedMember && selectedPreview ? /* @__PURE__ */ h("div", { className: "tar-card tar-card-tight", "data-testid": "roster-detail-card" }, /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("div", { className: "tar-col", style: { gap: "1px", minWidth: 0, flex: "1 1 auto" } }, /* @__PURE__ */ h("strong", { className: "tar-section-title tar-truncate" }, selectedMember.name, " · 本机独立派发"), /* @__PURE__ */ h("span", { className: "tar-mono tar-xs tar-muted tar-truncate" }, selectedMember.key)), /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "4px" } }, /* @__PURE__ */ h("span", { className: "tar-badge" }, selectedPreview.hops.length, " 候选跳"), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-xs is-outline",
        "data-testid": "roster-preview-btn",
        onClick: () => void controller.selectRole(selectedMember.key)
      },
      "提示词"
    ))), /* @__PURE__ */ h(
      "div",
      {
        className: `tar-inline-note${selectedPreview.decision === "degraded_all_cooled" || selectedPreview.decision === "unavailable_all" ? " is-danger" : selectedPreview.decision !== "primary" ? " is-warning" : ""}`,
        "data-testid": "roster-route-preview"
      },
      selectedPreview.decision === "primary" ? `主路由就绪：${selectedPreview.hops[0].agent} · ${selectedPreview.hops[0].model} (${selectedPreview.hops[0].effort})` : selectedPreview.decision === "spilled_over" || selectedPreview.decision === "failover_prelaunch" ? `主路由 ${selectedPreview.hops[0].agent}（${selectedPreview.hops[0].health.label}）→ 将自动切至 备${selectedPreview.selected.hopIndex} ${selectedPreview.selected.agent} · ${selectedPreview.selected.model}` : selectedPreview.decision === "serialized_all_full" ? "全部候选并发已满，派发将提示「等待空闲」或「强行派发」" : selectedPreview.decision === "degraded_all_cooled" ? "全部候选冷却中（严禁自动盲派），请恢复冷却或打开抽屉选路" : selectedPreview.decision === "serialized_policy" ? `主路由 ${selectedPreview.hops[0].agent} 满载且策略为保守串行` : "全部候选当前不可用，请检查本机 Agent 安装与登录状态"
    ), state.personaLoading ? /* @__PURE__ */ h("div", { className: "tar-state-box", "data-testid": "persona-loading" }, /* @__PURE__ */ h("span", null, "正在读取角色提示词…")) : state.personaError ? /* @__PURE__ */ h("div", { className: "tar-banner is-error", "data-testid": "persona-error" }, /* @__PURE__ */ h("span", null, "读取角色提示词失败：", state.personaError)) : state.personaMarkdown ? /* @__PURE__ */ h("pre", { className: "tar-code-block", "data-testid": "persona-preview" }, state.personaMarkdown) : null, /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "任务描述（本机独立专业会话）"), /* @__PURE__ */ h(
      "textarea",
      {
        className: "tar-textarea",
        "data-testid": "quick-dispatch-input",
        placeholder: quickAllowed ? `给「${selectedMember.name}」的简要任务描述…` : "非本机工作区已禁用直接派发（Q4=B）",
        disabled: !quickAllowed,
        value: state.quickTaskInput,
        onInput: (e) => controller.setState({ quickTaskInput: e.target.value })
      }
    )), /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "6px" } }, /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-primary",
        style: { flex: "1 1 110px" },
        "data-testid": "quick-dispatch-btn",
        disabled: !quickAllowed || state.quickDispatching,
        title: quickAllowed ? "按主备链在本机启动独立会话" : "非本机工作区禁用（Q4=B）",
        onClick: () => void controller.runQuickDispatch(selectedMember)
      },
      state.quickDispatching ? "启动中…" : "Quick Dispatch"
    ), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-outline",
        style: { flex: "1 1 110px" },
        "data-testid": "confirm-dispatch-open-btn",
        disabled: !quickAllowed,
        title: quickAllowed ? "打开抽屉选择 4 跳候选或自定义参数（bypassAutoFailover: true）" : "非本机工作区禁用（Q4=B）",
        onClick: () => controller.openConfirmDrawer(selectedMember)
      },
      "Confirm Dispatch…"
    ))) : null, /* @__PURE__ */ h("div", { className: "tar-card tar-card-tight", "data-testid": "prompt-sources-card" }, /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "L1 外部提示词源（", sources.length, "）"), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-xs is-outline",
        "data-testid": "source-import-toggle-btn",
        onClick: () => controller.setState({ sourceImportOpen: !state.sourceImportOpen })
      },
      state.sourceImportOpen ? "收起" : "+ 导入源"
    )), state.sourceImportOpen ? /* @__PURE__ */ h("div", { className: "tar-col", "data-testid": "source-import-form" }, /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "本地目录或 Markdown 路径"), /* @__PURE__ */ h(
      "input",
      {
        type: "text",
        className: "tar-input",
        "data-testid": "source-import-path",
        placeholder: "/path/to/prompts-pack",
        value: state.sourceImportPath,
        onInput: (e) => controller.setState({ sourceImportPath: e.target.value })
      }
    )), /* @__PURE__ */ h("div", { className: "tar-grid-2" }, /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "导入模式"), /* @__PURE__ */ h(
      "select",
      {
        className: "tar-select",
        "data-testid": "source-import-mode",
        value: state.sourceImportMode,
        onChange: (e) => controller.setState({ sourceImportMode: e.target.value })
      },
      /* @__PURE__ */ h("option", { value: "link" }, "link（软引用）"),
      /* @__PURE__ */ h("option", { value: "snapshot" }, "snapshot（快照复制）")
    )), /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "命名空间（可选）"), /* @__PURE__ */ h(
      "input",
      {
        type: "text",
        className: "tar-input",
        "data-testid": "source-import-namespace",
        placeholder: "team-custom",
        value: state.sourceImportNamespace,
        onInput: (e) => controller.setState({ sourceImportNamespace: e.target.value })
      }
    ))), /* @__PURE__ */ h("div", { className: "tar-row" }, /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-xs is-primary",
        "data-testid": "source-import-submit",
        disabled: state.sourceBusy,
        onClick: () => void controller.importPromptSource()
      },
      state.sourceBusy ? "导入中…" : "确认导入"
    ))) : null, sources.length === 0 ? /* @__PURE__ */ h("span", { className: "tar-muted tar-xs" }, "当前仅启用 L0 内置角色；可导入外部提示词包作为 L1 层。") : /* @__PURE__ */ h("div", { className: "tar-list" }, sources.map((src) => /* @__PURE__ */ h("div", { key: src.id, className: "tar-track-primary", "data-testid": `prompt-source-${src.id}` }, /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "4px", minWidth: 0 } }, /* @__PURE__ */ h("strong", { className: "tar-truncate" }, src.label || src.namespace || src.id), /* @__PURE__ */ h("span", { className: `tar-badge ${src.enabled ? "is-success" : "is-warning"}` }, src.enabled ? "启用" : "停用"), /* @__PURE__ */ h("span", { className: "tar-badge" }, src.mode)), /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "3px" } }, /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-xs is-outline",
        "data-testid": `source-toggle-${src.id}`,
        disabled: state.sourceBusy,
        onClick: () => void controller.togglePromptSource(src.id, !src.enabled)
      },
      src.enabled ? "停用" : "启用"
    ), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-xs is-ghost",
        "data-testid": `source-remove-${src.id}`,
        disabled: state.sourceBusy,
        onClick: () => void controller.removePromptSource(src.id)
      },
      "删除"
    ))), src.path ? /* @__PURE__ */ h("span", { className: "tar-mono tar-xs tar-muted tar-truncate" }, src.path) : null)))), /* @__PURE__ */ h(
      ConfirmDispatchDrawer,
      {
        draft: state.confirmDrawer,
        member: drawerMember,
        status: state.status,
        config: state.config,
        agentCatalog: state.agentCatalog,
        nowMs: state.nowMs,
        quickDispatchAllowed: quickAllowed,
        onUpdate: (patch) => controller.updateConfirmDrawer(patch),
        onPickHop: (hopIndex) => controller.pickConfirmDrawerHop(hopIndex),
        onSubmitCooldown: () => void controller.submitDrawerCooldown(),
        onClose: () => controller.closeConfirmDrawer(),
        onSubmit: () => void controller.submitConfirmDispatch()
      }
    ));
  }

  // plugins/team-agent-router/src/panel-web/views/RoutingView.tsx
  function renderHopEditorFields(draft, agents, agentCatalog, worktreeMode, testIdPrefix, onChange) {
    const ag = findAgentInfo(agentCatalog, draft.agent) || agents.find((a) => a.id === draft.agent);
    const models = ag?.models || [];
    const mod = findModelInfo(agentCatalog, draft.agent, draft.model);
    const efforts = mod?.efforts || [];
    const chatEfforts = mod?.chatEfforts || [];
    const hint = getInlineSurfaceHint(draft, worktreeMode, agentCatalog);
    return /* @__PURE__ */ h("div", { className: "tar-col" }, /* @__PURE__ */ h("div", { className: "tar-grid-2" }, /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "Agent"), /* @__PURE__ */ h(
      "select",
      {
        className: "tar-select",
        "data-testid": `${testIdPrefix}-agent`,
        value: draft.agent,
        onChange: (e) => {
          const nextAgent = e.target.value;
          onChange(defaultHopForAgent(agentCatalog, nextAgent));
        }
      },
      agents.map((a) => /* @__PURE__ */ h("option", { key: a.id, value: a.id }, a.name, " (", a.id, ")", a.available ? "" : " [不可用]")),
      !agents.some((a) => a.id === draft.agent) ? /* @__PURE__ */ h("option", { value: draft.agent }, draft.agent) : null
    )), /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "Model"), /* @__PURE__ */ h(
      "select",
      {
        className: "tar-select",
        "data-testid": `${testIdPrefix}-model`,
        value: draft.model,
        onChange: (e) => {
          const nextModel = e.target.value;
          const nextMod = findModelInfo(agentCatalog, draft.agent, nextModel);
          const nextEffort = nextMod?.effortsKnown === false ? "auto" : nextMod?.defaultEffort || "auto";
          onChange({ ...draft, model: nextModel, effort: nextEffort });
        }
      },
      /* @__PURE__ */ h("option", { value: "auto" }, "auto"),
      models.map((m) => /* @__PURE__ */ h("option", { key: m.id, value: m.id }, m.label)),
      draft.model && draft.model !== "auto" && !models.some((m) => m.id === draft.model) ? /* @__PURE__ */ h("option", { value: draft.model }, draft.model) : null
    ))), /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "Effort"), /* @__PURE__ */ h(
      "select",
      {
        className: "tar-select",
        "data-testid": `${testIdPrefix}-effort`,
        value: draft.effort,
        onChange: (e) => onChange({ ...draft, effort: e.target.value })
      },
      /* @__PURE__ */ h("option", { value: "auto" }, "auto", mod?.effortsKnown === false ? "（自动省略）" : ""),
      efforts.map((ef) => /* @__PURE__ */ h("option", { key: ef.value, value: ef.value }, ef.label, " (", ef.value, ")")),
      chatEfforts.map((ce) => /* @__PURE__ */ h("option", { key: `chat:${ce.value}`, value: ce.value }, ce.label, " (", ce.value, " · Chat-only)")),
      draft.effort && draft.effort !== "auto" && !efforts.some((ef) => ef.value === draft.effort) && !chatEfforts.some((ce) => ce.value === draft.effort) ? /* @__PURE__ */ h("option", { value: draft.effort }, draft.effort) : null
    )), hint ? /* @__PURE__ */ h(
      "div",
      {
        className: `tar-inline-note${hint.tone === "warning" ? " is-warning" : ""}`,
        "data-testid": `${testIdPrefix}-surface-hint`
      },
      hint.text
    ) : null);
  }
  function RoutingView({ state, controller }) {
    const agents = getKnownAgents(state.agentCatalog, state.config, state.status);
    const tracks = state.routingTracksDraft || state.config?.routing?.tracks || null;
    const concurrencyCfg = state.config?.routing?.concurrency || {
      overflowPolicy: "spillover",
      countWaitingAsActive: false
    };
    const agentPolicies = state.config?.routing?.agentPolicies || {};
    const divisionOverrides = Object.entries(state.config?.routing?.divisions || {});
    const roleOverrides = Object.entries(state.config?.routing?.agents || {});
    const activeCooldowns = getActiveCooldownEntries(state.status, state.nowMs);
    return /* @__PURE__ */ h("div", { className: "tar-section", "data-testid": "view-routing" }, /* @__PURE__ */ h("div", { className: "tar-card tar-card-tight" }, /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("div", { className: "tar-col", style: { gap: "1px" } }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "本机 Agent 健康与并发"), /* @__PURE__ */ h("span", { className: "tar-muted tar-xs" }, "已探测 ", agents.length, " 个 · 点击芯片跳策略")), /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "4px" } }, /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-xs is-outline",
        "data-testid": "routing-probe-btn",
        disabled: state.routingBusy,
        onClick: () => void controller.probeAgents()
      },
      state.routingBusy ? "探测中…" : "探针"
    ), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-xs is-primary",
        "data-testid": "routing-auto-recommend-btn",
        disabled: state.routingBusy,
        onClick: () => void controller.autoRecommendTracks()
      },
      "智能推荐三轨"
    ))), /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "4px" }, "data-testid": "routing-agent-health-strip" }, agents.map((ag) => {
      const stats = getAgentConcurrencyStats(state.status, state.config, ag.id);
      const agentCd = activeCooldowns.find((c) => c.scope === "agent" && c.agent === ag.id);
      const modelCdCount = activeCooldowns.filter((c) => c.scope === "model" && c.agent === ag.id).length;
      let tone = "is-success";
      let label = `${ag.id} ${stats.active}/${stats.cap === null ? "∞" : stats.cap}`;
      if (!ag.available) {
        tone = "is-warning";
        label = `${ag.id} 不可用`;
      } else if (agentCd) {
        tone = "is-danger";
        const rem = computeRemainingMs(agentCd, state.nowMs);
        label = `${ag.id} 冷却 ${formatShortCountdown(rem)}`;
      } else if (modelCdCount > 0) {
        tone = "is-warning";
        label = `${ag.id} ${stats.active}/${stats.cap === null ? "∞" : stats.cap} · 模型冷却`;
      } else if (stats.isFull) {
        tone = "is-warning";
        label = `${ag.id} ${stats.active}/${stats.cap} 满载`;
      }
      return /* @__PURE__ */ h(
        "button",
        {
          key: ag.id,
          type: "button",
          className: `tar-badge is-clickable ${tone}`,
          "data-testid": `agent-chip-${ag.id}`,
          title: `点击展开并滚动至 ${ag.id} 并发与兜底策略`,
          onClick: () => controller.jumpToAgentPolicy(ag.id)
        },
        label
      );
    })), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-disclosure-btn",
        "data-testid": "routing-surface-disclosure-btn",
        "aria-expanded": state.surfaceDisclosureOpen ? "true" : "false",
        onClick: () => controller.setState({ surfaceDisclosureOpen: !state.surfaceDisclosureOpen })
      },
      /* @__PURE__ */ h("span", null, "Surface 保真规则（Q3=B）"),
      /* @__PURE__ */ h("span", { className: "tar-muted" }, state.surfaceDisclosureOpen ? "▾" : "▸")
    ), state.surfaceDisclosureOpen ? /* @__PURE__ */ h("div", { className: "tar-banner is-info tar-xs", "data-testid": "routing-surface-constraints" }, /* @__PURE__ */ h("span", null, "• ", /* @__PURE__ */ h("strong", null, "dsh"), "：Terminal / ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "worker-start"), " 主动剥离", " ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "--model"), "/", /* @__PURE__ */ h("code", { className: "tar-mono" }, "--effort"), "；面板 Quick Dispatch 自动补", " ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "--surface chat"), " 保真。"), /* @__PURE__ */ h("span", null, "• ", /* @__PURE__ */ h("strong", null, "opencode"), "：新建 ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "new-child"), " 剥离 model/effort；", /* @__PURE__ */ h("code", { className: "tar-mono" }, "--retry-of"), " 复用 worktree 时保留（含 ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "#variant"), " 剥离 effort）。"), /* @__PURE__ */ h("span", null, "• ", /* @__PURE__ */ h("strong", null, "chatEfforts"), "（如 Claude ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "ultracode"), "）：仅 Chat 面生效；", /* @__PURE__ */ h("code", { className: "tar-mono" }, "worker-start"), " 降档并写 ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "fidelityAdjustments[]"), "。"), /* @__PURE__ */ h("span", null, "• ", /* @__PURE__ */ h("strong", null, "antigravity"), "：", /* @__PURE__ */ h("code", { className: "tar-mono" }, "effortsKnown=false"), " 自动省略", " ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "--effort"), "。")) : null), tracks ? /* @__PURE__ */ h("div", { className: "tar-col", style: { gap: "8px" }, "data-testid": "routing-tracks-card" }, TRACK_META.map(({ key, title }) => {
      const cfg = tracks[key];
      const fallbacks = cfg.fallbacks || [];
      const resolved = resolveEffectiveRoutePreview(
        state.status,
        state.config,
        state.agentCatalog,
        key,
        state.nowMs
      );
      const primaryHealth = resolved.hops[0].health;
      const primaryHint = getInlineSurfaceHint(cfg, cfg.worktreeMode, state.agentCatalog);
      const isEditingPrimary = state.editingPrimaryTrack === key;
      const isAddingHop = state.addingHopTrack === key;
      const agInfo = findAgentInfo(state.agentCatalog, cfg.agent);
      const primaryModels = agInfo?.models || [];
      const primaryMod = findModelInfo(state.agentCatalog, cfg.agent, cfg.model);
      const inheritedGlobal = resolved.hops.filter((h2) => h2.sourceLayer === "agent-policy");
      let statusTone = "is-success";
      let statusText = "主路由就绪";
      if (resolved.decision === "spilled_over" || resolved.decision === "failover_prelaunch") {
        statusTone = "is-warning";
        statusText = `将切 备${resolved.selected.hopIndex}: ${resolved.selected.agent}`;
      } else if (resolved.decision === "degraded_all_cooled") {
        statusTone = "is-danger";
        statusText = "全冷却降级";
      } else if (resolved.decision === "serialized_all_full" || resolved.decision === "serialized_policy") {
        statusTone = "is-warning";
        statusText = "满载串行";
      } else if (resolved.decision === "unavailable_all") {
        statusTone = "is-danger";
        statusText = "全部不可用";
      }
      return /* @__PURE__ */ h("div", { key, className: "tar-track-card", "data-testid": `track-card-${key}` }, /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "5px" } }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, title), /* @__PURE__ */ h("span", { className: "tar-badge" }, cfg.worktreeMode)), /* @__PURE__ */ h("span", { className: `tar-badge ${statusTone}` }, statusText)), /* @__PURE__ */ h("div", { className: "tar-track-primary" }, /* @__PURE__ */ h("div", { className: "tar-row-between", style: { flexWrap: "nowrap" } }, /* @__PURE__ */ h("div", { className: "tar-row-nowrap", style: { minWidth: 0, flex: "1 1 auto" } }, /* @__PURE__ */ h("span", { className: "tar-hop-rank is-primary" }, "主"), /* @__PURE__ */ h(
        "span",
        {
          className: "tar-mono tar-truncate",
          title: `${cfg.agent} · ${cfg.model} · ${cfg.effort}`
        },
        /* @__PURE__ */ h("strong", null, cfg.agent),
        " · ",
        cfg.model,
        " · ",
        cfg.effort
      )), /* @__PURE__ */ h(
        "button",
        {
          type: "button",
          className: "tar-btn is-xs is-ghost",
          "data-testid": `edit-primary-${key}`,
          onClick: () => controller.setState({
            editingPrimaryTrack: isEditingPrimary ? null : key
          })
        },
        isEditingPrimary ? "收起" : "编辑"
      )), primaryHealth.status !== "eligible" ? /* @__PURE__ */ h(
        "span",
        {
          className: `tar-inline-note ${primaryHealth.status === "cap_full" ? "is-warning" : "is-danger"}`
        },
        "主路由状态：",
        primaryHealth.label
      ) : null, primaryHint && !isEditingPrimary ? /* @__PURE__ */ h(
        "span",
        {
          className: `tar-inline-note${primaryHint.tone === "warning" ? " is-warning" : ""}`,
          "data-testid": `track-${key}-primary-hint`
        },
        primaryHint.text
      ) : null, isEditingPrimary ? /* @__PURE__ */ h(
        "div",
        {
          className: "tar-col",
          style: { gap: "6px", marginTop: "4px", paddingTop: "6px", borderTop: "1px dashed var(--tar-border)" }
        },
        /* @__PURE__ */ h("div", { className: "tar-grid-2" }, /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "主 Agent"), /* @__PURE__ */ h(
          "select",
          {
            className: "tar-select",
            "data-testid": `track-${key}-agent`,
            value: cfg.agent,
            onChange: (e) => {
              const nextAgent = e.target.value;
              const nextHop = defaultHopForAgent(state.agentCatalog, nextAgent);
              controller.updateTrackDraft(key, {
                agent: nextHop.agent,
                model: nextHop.model,
                effort: nextHop.effort
              });
            }
          },
          agents.map((a) => /* @__PURE__ */ h("option", { key: a.id, value: a.id }, a.name, " (", a.id, ")", a.available ? "" : " [不可用]")),
          !agents.some((a) => a.id === cfg.agent) ? /* @__PURE__ */ h("option", { value: cfg.agent }, cfg.agent) : null
        )), /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "Model"), /* @__PURE__ */ h(
          "select",
          {
            className: "tar-select",
            "data-testid": `track-${key}-model`,
            value: cfg.model,
            onChange: (e) => controller.updateTrackDraft(key, { model: e.target.value })
          },
          /* @__PURE__ */ h("option", { value: "auto" }, "auto"),
          primaryModels.map((m) => /* @__PURE__ */ h("option", { key: m.id, value: m.id }, m.label)),
          cfg.model && cfg.model !== "auto" && !primaryModels.some((m) => m.id === cfg.model) ? /* @__PURE__ */ h("option", { value: cfg.model }, cfg.model) : null
        ))),
        /* @__PURE__ */ h("div", { className: "tar-grid-2" }, /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "Effort"), /* @__PURE__ */ h(
          "select",
          {
            className: "tar-select",
            "data-testid": `track-${key}-effort`,
            value: cfg.effort,
            onChange: (e) => controller.updateTrackDraft(key, { effort: e.target.value })
          },
          /* @__PURE__ */ h("option", { value: "auto" }, "auto"),
          (primaryMod?.efforts || []).map((ef) => /* @__PURE__ */ h("option", { key: ef.value, value: ef.value }, ef.label, " (", ef.value, ")")),
          (primaryMod?.chatEfforts || []).map((ce) => /* @__PURE__ */ h("option", { key: `chat:${ce.value}`, value: ce.value }, ce.label, " (", ce.value, " · Chat-only)")),
          cfg.effort && cfg.effort !== "auto" && !(primaryMod?.efforts || []).some((ef) => ef.value === cfg.effort) && !(primaryMod?.chatEfforts || []).some((ce) => ce.value === cfg.effort) ? /* @__PURE__ */ h("option", { value: cfg.effort }, cfg.effort) : null
        )), /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "Isolation"), /* @__PURE__ */ h(
          "select",
          {
            className: "tar-select",
            "data-testid": `track-${key}-isolation`,
            value: cfg.worktreeMode,
            onChange: (e) => controller.updateTrackDraft(key, {
              worktreeMode: e.target.value
            })
          },
          /* @__PURE__ */ h("option", { value: "current" }, "current（当前工作区）"),
          /* @__PURE__ */ h("option", { value: "new-child" }, "new-child（独立子 Worktree）")
        ))),
        primaryHint ? /* @__PURE__ */ h("span", { className: `tar-inline-note${primaryHint.tone === "warning" ? " is-warning" : ""}` }, primaryHint.text) : null,
        /* @__PURE__ */ h("div", { className: "tar-row", style: { justifyContent: "flex-end" } }, /* @__PURE__ */ h(
          "button",
          {
            type: "button",
            className: "tar-btn is-xs is-outline",
            onClick: () => controller.setState({ editingPrimaryTrack: null })
          },
          "取消"
        ), /* @__PURE__ */ h(
          "button",
          {
            type: "button",
            className: "tar-btn is-xs is-primary",
            "data-testid": `save-primary-${key}`,
            disabled: state.routingBusy,
            onClick: () => void controller.saveTracks()
          },
          "保存主路由"
        ))
      ) : null), /* @__PURE__ */ h("div", { className: "tar-hop-list", "data-testid": `track-fallbacks-${key}` }, fallbacks.length === 0 ? /* @__PURE__ */ h("span", { className: "tar-xs tar-muted" }, "未配置轨道备用项（仍会继承 Agent 全局兜底）") : fallbacks.map((hop, idx) => {
        const hHealth = evaluateHopHealth(
          state.status,
          state.config,
          state.agentCatalog,
          hop,
          state.nowMs
        );
        const hHint = getInlineSurfaceHint(hop, cfg.worktreeMode, state.agentCatalog);
        const isEditing = state.editingHop?.trackKey === key && state.editingHop?.hopIndex === idx;
        const rowCls = isEditing ? "is-editing" : hHealth.status === "cooled_agent" || hHealth.status === "cooled_model" ? "is-cooled" : hHealth.status === "cap_full" ? "is-full" : "";
        return /* @__PURE__ */ h("div", { key: `${key}-hop-${idx}`, className: `tar-hop-row ${rowCls}`, "data-testid": `hop-${key}-${idx}` }, /* @__PURE__ */ h("div", { className: "tar-row-between", style: { flexWrap: "nowrap" } }, /* @__PURE__ */ h("div", { className: "tar-row-nowrap", style: { minWidth: 0, flex: "1 1 auto" } }, /* @__PURE__ */ h("span", { className: "tar-hop-rank" }, "备", idx + 1), /* @__PURE__ */ h("strong", { className: "tar-mono tar-truncate" }, hop.agent)), /* @__PURE__ */ h("div", { className: "tar-hop-actions" }, /* @__PURE__ */ h(
          "button",
          {
            type: "button",
            className: "tar-btn is-icon is-ghost",
            title: "上移",
            "data-testid": `hop-${key}-${idx}-up`,
            disabled: idx === 0 || state.routingBusy,
            onClick: () => void controller.moveTrackFallback(key, idx, -1)
          },
          "↑"
        ), /* @__PURE__ */ h(
          "button",
          {
            type: "button",
            className: "tar-btn is-icon is-ghost",
            title: "下移",
            "data-testid": `hop-${key}-${idx}-down`,
            disabled: idx === fallbacks.length - 1 || state.routingBusy,
            onClick: () => void controller.moveTrackFallback(key, idx, 1)
          },
          "↓"
        ), /* @__PURE__ */ h(
          "button",
          {
            type: "button",
            className: "tar-btn is-icon is-ghost",
            title: "编辑",
            "data-testid": `hop-${key}-${idx}-edit`,
            disabled: state.routingBusy,
            onClick: () => controller.startEditTrackFallback(key, idx)
          },
          "✎"
        ), /* @__PURE__ */ h(
          "button",
          {
            type: "button",
            className: "tar-btn is-icon is-ghost",
            title: "删除",
            "data-testid": `hop-${key}-${idx}-remove`,
            disabled: state.routingBusy,
            onClick: () => void controller.removeTrackFallback(key, idx)
          },
          "×"
        ))), /* @__PURE__ */ h("div", { className: "tar-row-between", style: { gap: "4px", flexWrap: "nowrap" } }, /* @__PURE__ */ h("span", { className: "tar-mono tar-xs tar-muted tar-truncate" }, hop.model, " · ", hop.effort), /* @__PURE__ */ h(
          "span",
          {
            className: `tar-badge ${hHealth.status === "eligible" ? "is-success" : hHealth.status === "cap_full" ? "is-warning" : "is-danger"}`
          },
          hHealth.label
        )), hHint && !isEditing ? /* @__PURE__ */ h(
          "div",
          {
            className: `tar-inline-note${hHint.tone === "warning" ? " is-warning" : ""}`,
            "data-testid": `hop-${key}-${idx}-surface-hint`
          },
          hHint.text
        ) : null, isEditing ? /* @__PURE__ */ h(
          "div",
          {
            className: "tar-col",
            style: { marginTop: "4px", paddingTop: "5px", borderTop: "1px dashed var(--tar-border)" },
            "data-testid": `edit-hop-form-${key}-${idx}`
          },
          renderHopEditorFields(
            state.hopDraft,
            agents,
            state.agentCatalog,
            cfg.worktreeMode,
            `edit-hop-${key}-${idx}`,
            (next) => controller.setState({ hopDraft: next })
          ),
          /* @__PURE__ */ h("div", { className: "tar-row", style: { justifyContent: "flex-end" } }, /* @__PURE__ */ h(
            "button",
            {
              type: "button",
              className: "tar-btn is-xs is-outline",
              onClick: () => controller.setState({ editingHop: null })
            },
            "取消"
          ), /* @__PURE__ */ h(
            "button",
            {
              type: "button",
              className: "tar-btn is-xs is-primary",
              "data-testid": `save-hop-edit-${key}-${idx}`,
              disabled: state.routingBusy,
              onClick: () => void controller.updateTrackFallback(key, idx)
            },
            "保存"
          ))
        ) : null);
      }), inheritedGlobal.length > 0 ? /* @__PURE__ */ h("div", { className: "tar-xs tar-muted", style: { padding: "2px 4px" } }, "+ 继承全局兜底：", inheritedGlobal.map((g, i) => /* @__PURE__ */ h("span", { key: `${g.agent}-${g.model}-${i}`, className: "tar-mono" }, i > 0 ? " → " : "", g.agent, "/", g.model)), "（合成上限 4 跳）") : null, isAddingHop ? /* @__PURE__ */ h("div", { className: "tar-hop-row is-editing", "data-testid": `add-hop-form-${key}` }, /* @__PURE__ */ h("span", { className: "tar-xs", style: { fontWeight: "600" } }, "新增轨道备用项（最多 3 项）"), renderHopEditorFields(
        state.hopDraft,
        agents,
        state.agentCatalog,
        cfg.worktreeMode,
        `add-hop-${key}`,
        (next) => controller.setState({ hopDraft: next })
      ), /* @__PURE__ */ h("div", { className: "tar-row", style: { justifyContent: "flex-end" } }, /* @__PURE__ */ h(
        "button",
        {
          type: "button",
          className: "tar-btn is-xs is-outline",
          onClick: () => controller.setState({ addingHopTrack: null })
        },
        "取消"
      ), /* @__PURE__ */ h(
        "button",
        {
          type: "button",
          className: "tar-btn is-xs is-primary",
          "data-testid": `confirm-add-hop-${key}`,
          disabled: state.routingBusy,
          onClick: () => void controller.addTrackFallback(key)
        },
        "添加"
      ))) : /* @__PURE__ */ h("div", null, /* @__PURE__ */ h(
        "button",
        {
          type: "button",
          className: "tar-btn is-xs is-outline",
          "data-testid": `add-hop-btn-${key}`,
          disabled: fallbacks.length >= 3 || state.routingBusy,
          onClick: () => controller.startAddTrackFallback(key)
        },
        "+ 添加备用（",
        fallbacks.length,
        "/3）"
      ))));
    })) : /* @__PURE__ */ h("div", { className: "tar-state-box" }, "暂无三轨路由配置数据。"), /* @__PURE__ */ h("div", { className: "tar-card tar-card-tight", id: "tar-anchor-policies", "data-testid": "agent-policies-card" }, /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "并发上限、溢出策略与全局兜底"), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-xs is-ghost",
        "data-testid": "toggle-policies-btn",
        onClick: () => controller.setState({ policiesOpen: !state.policiesOpen })
      },
      state.policiesOpen ? "收起 ▾" : "展开 ▸"
    )), /* @__PURE__ */ h("div", { className: "tar-col", style: { gap: "4px" } }, /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("span", { className: "tar-label" }, "满并发默认策略"), /* @__PURE__ */ h("span", { className: "tar-xs tar-muted" }, "可按 Agent 单独覆写")), /* @__PURE__ */ h("div", { className: "tar-segmented", role: "group", "aria-label": "全局溢出策略", "data-testid": "global-overflow-toggle" }, /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: `tar-seg-btn${concurrencyCfg.overflowPolicy === "spillover" ? " is-active" : ""}`,
        "data-testid": "global-overflow-spillover",
        disabled: state.routingBusy,
        onClick: () => void controller.setGlobalConcurrency({ overflowPolicy: "spillover" })
      },
      "同波溢出（默认）"
    ), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: `tar-seg-btn${concurrencyCfg.overflowPolicy === "serial" ? " is-active" : ""}`,
        "data-testid": "global-overflow-serial",
        disabled: state.routingBusy,
        onClick: () => void controller.setGlobalConcurrency({ overflowPolicy: "serial" })
      },
      "保守串行"
    ))), state.policiesOpen ? /* @__PURE__ */ h("div", { className: "tar-col", style: { gap: "6px" }, "data-testid": "agent-policies-body" }, /* @__PURE__ */ h("label", { className: "tar-check-row" }, /* @__PURE__ */ h(
      "input",
      {
        type: "checkbox",
        "data-testid": "toggle-count-waiting",
        checked: concurrencyCfg.countWaitingAsActive,
        disabled: state.routingBusy,
        onChange: (e) => void controller.setGlobalConcurrency({
          countWaitingAsActive: e.target.checked
        })
      }
    ), /* @__PURE__ */ h("span", null, "将 ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "waiting"), " / ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "blocked"), " 计入并发（默认关闭）")), /* @__PURE__ */ h("div", { className: "tar-col", style: { gap: "5px" } }, agents.map((ag) => {
      const policy = agentPolicies[ag.id] || { maxConcurrent: null, fallbacks: [] };
      const stats = getAgentConcurrencyStats(state.status, state.config, ag.id);
      const agentCd = activeCooldowns.find((c) => c.scope === "agent" && c.agent === ag.id);
      const expanded = state.expandedPolicyAgent === ag.id;
      const effPolicy = policy.overflowPolicy || "inherit";
      return /* @__PURE__ */ h(
        "div",
        {
          key: ag.id,
          id: `tar-anchor-policy-${ag.id}`,
          "data-anchor": `policy-${ag.id}`,
          className: `tar-agent-health-row${agentCd ? " is-cooled" : stats.isFull ? " is-full" : ""}`,
          "data-testid": `policy-agent-${ag.id}`
        },
        /* @__PURE__ */ h(
          "div",
          {
            className: "tar-row-between",
            style: { cursor: "pointer" },
            "data-testid": `policy-agent-toggle-${ag.id}`,
            onClick: () => controller.setState({
              expandedPolicyAgent: expanded ? null : ag.id
            })
          },
          /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "5px" } }, /* @__PURE__ */ h("strong", { className: "tar-mono" }, ag.id), /* @__PURE__ */ h("span", { className: `tar-badge ${agentCd ? "is-danger" : stats.isFull ? "is-warning" : "is-info"}` }, stats.active, "/", stats.cap === null ? "∞" : stats.cap, stats.isFull ? " 满载" : ""), policy.overflowPolicy ? /* @__PURE__ */ h("span", { className: "tar-badge" }, policy.overflowPolicy === "serial" ? "串行" : "溢出") : null),
          /* @__PURE__ */ h("span", { className: "tar-xs tar-muted" }, "兜底 ", (policy.fallbacks || []).length, " · ", expanded ? "▾" : "▸")
        ),
        /* @__PURE__ */ h("div", { className: "tar-meter-track" }, /* @__PURE__ */ h(
          "div",
          {
            className: `tar-meter-fill${agentCd ? " is-cooled" : stats.isFull ? " is-full" : ""}`,
            style: { width: `${stats.pct}%` }
          }
        )),
        expanded ? /* @__PURE__ */ h(
          "div",
          {
            className: "tar-col",
            style: { gap: "6px", paddingTop: "4px", borderTop: "1px dashed var(--tar-border)" }
          },
          /* @__PURE__ */ h("div", { className: "tar-col", style: { gap: "3px" } }, /* @__PURE__ */ h("span", { className: "tar-label" }, "Concurrency Cap（本机跨工作区并发上限）"), /* @__PURE__ */ h("div", { className: "tar-cap-pills" }, CAP_PRESETS.map((p) => /* @__PURE__ */ h(
            "button",
            {
              key: String(p.val),
              type: "button",
              className: `tar-cap-pill${policy.maxConcurrent === p.val ? " is-active" : ""}`,
              "data-testid": `cap-${ag.id}-${p.val === null ? "null" : p.val}`,
              disabled: state.routingBusy,
              onClick: () => void controller.setAgentPolicy(ag.id, { maxConcurrent: p.val })
            },
            p.label
          )))),
          /* @__PURE__ */ h("div", { className: "tar-col", style: { gap: "3px" } }, /* @__PURE__ */ h("span", { className: "tar-label" }, "单 Agent 满并发覆写"), /* @__PURE__ */ h("div", { className: "tar-segmented is-3" }, /* @__PURE__ */ h(
            "button",
            {
              type: "button",
              className: `tar-seg-btn${effPolicy === "inherit" ? " is-active" : ""}`,
              "data-testid": `agent-overflow-${ag.id}-inherit`,
              disabled: state.routingBusy,
              onClick: () => void controller.setAgentPolicy(ag.id, { overflowPolicy: null })
            },
            "继承全局"
          ), /* @__PURE__ */ h(
            "button",
            {
              type: "button",
              className: `tar-seg-btn${effPolicy === "spillover" ? " is-active" : ""}`,
              "data-testid": `agent-overflow-${ag.id}-spillover`,
              disabled: state.routingBusy,
              onClick: () => void controller.setAgentPolicy(ag.id, { overflowPolicy: "spillover" })
            },
            "溢出分流"
          ), /* @__PURE__ */ h(
            "button",
            {
              type: "button",
              className: `tar-seg-btn${effPolicy === "serial" ? " is-active" : ""}`,
              "data-testid": `agent-overflow-${ag.id}-serial`,
              disabled: state.routingBusy,
              onClick: () => void controller.setAgentPolicy(ag.id, { overflowPolicy: "serial" })
            },
            "保守串行"
          ))),
          /* @__PURE__ */ h("div", { className: "tar-col", style: { gap: "4px" } }, /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("span", { className: "tar-label" }, "全局兜底映射（当该 Agent 故障时）"), (policy.fallbacks || []).length < 3 ? /* @__PURE__ */ h(
            "button",
            {
              type: "button",
              className: "tar-btn is-xs is-outline",
              "data-testid": `add-policy-hop-btn-${ag.id}`,
              disabled: state.routingBusy,
              onClick: () => controller.startAddPolicyFallback(ag.id)
            },
            "+ 兜底"
          ) : null), (policy.fallbacks || []).length === 0 ? /* @__PURE__ */ h("span", { className: "tar-xs tar-muted" }, "未设置全局兜底") : (policy.fallbacks || []).map((fb, idx) => /* @__PURE__ */ h(
            "div",
            {
              key: `${ag.id}-fb-${idx}`,
              className: "tar-row-between tar-xs",
              style: { padding: "3px 6px", border: "1px solid var(--tar-border)", borderRadius: "4px" },
              "data-testid": `policy-hop-${ag.id}-${idx}`
            },
            /* @__PURE__ */ h("span", { className: "tar-mono tar-truncate" }, idx + 1, ". ", fb.agent, " · ", fb.model, " (", fb.effort, ")"),
            /* @__PURE__ */ h(
              "button",
              {
                type: "button",
                className: "tar-btn is-icon is-ghost",
                title: "删除全局兜底",
                "data-testid": `remove-policy-hop-${ag.id}-${idx}`,
                disabled: state.routingBusy,
                onClick: () => void controller.removeAgentPolicyFallback(ag.id, idx)
              },
              "×"
            )
          )), state.addingPolicyHopAgent === ag.id ? /* @__PURE__ */ h("div", { className: "tar-hop-row is-editing", "data-testid": `add-policy-hop-form-${ag.id}` }, renderHopEditorFields(
            state.policyHopDraft,
            agents,
            state.agentCatalog,
            "current",
            `policy-hop-draft-${ag.id}`,
            (next) => controller.setState({ policyHopDraft: next })
          ), /* @__PURE__ */ h("div", { className: "tar-row", style: { justifyContent: "flex-end" } }, /* @__PURE__ */ h(
            "button",
            {
              type: "button",
              className: "tar-btn is-xs is-outline",
              onClick: () => controller.setState({ addingPolicyHopAgent: null })
            },
            "取消"
          ), /* @__PURE__ */ h(
            "button",
            {
              type: "button",
              className: "tar-btn is-xs is-primary",
              "data-testid": `confirm-add-policy-hop-${ag.id}`,
              disabled: state.routingBusy,
              onClick: () => void controller.addAgentPolicyFallback(ag.id)
            },
            "保存"
          ))) : null),
          /* @__PURE__ */ h("div", { className: "tar-row-between", style: { paddingTop: "2px" } }, /* @__PURE__ */ h("span", { className: "tar-xs tar-muted" }, "冷却操作同步至态势页"), agentCd ? /* @__PURE__ */ h(
            "button",
            {
              type: "button",
              className: "tar-btn is-xs is-success-soft",
              disabled: state.cooldownBusy,
              onClick: () => void controller.clearCooldown({ key: agentCd.key })
            },
            "立即恢复 ",
            ag.id
          ) : /* @__PURE__ */ h(
            "button",
            {
              type: "button",
              className: "tar-btn is-xs is-danger-soft",
              onClick: () => controller.openManualBreakForAgent(ag.id)
            },
            "手动熔断…"
          ))
        ) : null
      );
    }))) : /* @__PURE__ */ h("span", { className: "tar-xs tar-muted" }, "已配置 ", Object.keys(agentPolicies).length, " 项 Agent 策略（点击展开或点顶部健康芯片直达）")), /* @__PURE__ */ h("div", { className: "tar-card tar-card-tight", "data-testid": "routing-role-overrides-card" }, /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-disclosure-btn is-plain",
        "data-testid": "toggle-role-overrides-btn",
        onClick: () => controller.setState({ roleOverridesOpen: !state.roleOverridesOpen })
      },
      /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "角色级覆写（", roleOverrides.length, "）"),
      /* @__PURE__ */ h("span", { className: "tar-muted" }, state.roleOverridesOpen ? "▾" : "▸")
    ), state.roleOverridesOpen ? /* @__PURE__ */ h("div", { className: "tar-col", style: { gap: "6px" } }, /* @__PURE__ */ h("div", { className: "tar-grid-2" }, /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "角色 Key"), /* @__PURE__ */ h(
      "input",
      {
        type: "text",
        className: "tar-input",
        "data-testid": "role-override-key",
        placeholder: "builtin/implementer",
        value: state.overrideDraft.memberKey,
        onInput: (e) => controller.setState({
          overrideDraft: { ...state.overrideDraft, memberKey: e.target.value }
        })
      }
    )), /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "轨道 Track"), /* @__PURE__ */ h(
      "select",
      {
        className: "tar-select",
        "data-testid": "role-override-track",
        value: state.overrideDraft.track,
        onChange: (e) => controller.setState({
          overrideDraft: { ...state.overrideDraft, track: e.target.value }
        })
      },
      /* @__PURE__ */ h("option", { value: "" }, "（继承默认）"),
      /* @__PURE__ */ h("option", { value: "deep" }, "deep"),
      /* @__PURE__ */ h("option", { value: "balanced" }, "balanced"),
      /* @__PURE__ */ h("option", { value: "execution" }, "execution")
    ))), /* @__PURE__ */ h("div", { className: "tar-grid-2" }, /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "Agent（可选）"), /* @__PURE__ */ h(
      "input",
      {
        type: "text",
        className: "tar-input",
        "data-testid": "role-override-agent",
        placeholder: "claude / codex / dsh",
        value: state.overrideDraft.agent,
        onInput: (e) => controller.setState({
          overrideDraft: { ...state.overrideDraft, agent: e.target.value }
        })
      }
    )), /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "Model（可选）"), /* @__PURE__ */ h(
      "input",
      {
        type: "text",
        className: "tar-input",
        "data-testid": "role-override-model",
        placeholder: "auto 或模型 ID",
        value: state.overrideDraft.model,
        onInput: (e) => controller.setState({
          overrideDraft: { ...state.overrideDraft, model: e.target.value }
        })
      }
    ))), /* @__PURE__ */ h("div", { className: "tar-row" }, /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-xs is-primary",
        "data-testid": "role-override-save-btn",
        disabled: state.routingBusy,
        onClick: () => void controller.saveRoleOverride()
      },
      "保存角色覆写"
    )), roleOverrides.length > 0 ? /* @__PURE__ */ h("div", { className: "tar-list" }, roleOverrides.map(([key, ov]) => /* @__PURE__ */ h("div", { key, className: "tar-row-between", "data-testid": `role-override-row-${key}` }, /* @__PURE__ */ h("span", { className: "tar-mono tar-xs tar-truncate" }, key, " → ", [ov.track, ov.agent, ov.model, ov.effort, ov.worktreeMode].filter(Boolean).join(" / ")), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-xs is-ghost",
        onClick: () => void controller.removeRoleOverride(key)
      },
      "移除"
    )))) : null) : /* @__PURE__ */ h("span", { className: "tar-xs tar-muted" }, "合并优先级：主 → 角色备用 → 轨道备用 → 全局兜底（合成上限 4 跳）")), /* @__PURE__ */ h("div", { className: "tar-card tar-card-tight", "data-testid": "routing-divisions-card" }, /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-disclosure-btn is-plain",
        "data-testid": "toggle-divisions-btn",
        onClick: () => controller.setState({ divisionsOpen: !state.divisionsOpen })
      },
      /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "分工级轨道覆写（", divisionOverrides.length, "）"),
      /* @__PURE__ */ h("span", { className: "tar-muted" }, state.divisionsOpen ? "▾" : "▸")
    ), state.divisionsOpen ? /* @__PURE__ */ h("div", { className: "tar-col", style: { gap: "6px" } }, /* @__PURE__ */ h("div", { className: "tar-row" }, /* @__PURE__ */ h(
      "input",
      {
        type: "text",
        className: "tar-input",
        style: { flex: "1 1 110px" },
        "data-testid": "division-override-name",
        placeholder: "分工名，如 engineering / testing",
        value: state.divisionDraftName,
        onInput: (e) => controller.setState({ divisionDraftName: e.target.value })
      }
    ), /* @__PURE__ */ h(
      "select",
      {
        className: "tar-select",
        style: { width: "96px", flex: "0 0 auto" },
        "data-testid": "division-override-track",
        value: state.divisionDraftTrack,
        onChange: (e) => controller.setState({ divisionDraftTrack: e.target.value })
      },
      /* @__PURE__ */ h("option", { value: "deep" }, "deep"),
      /* @__PURE__ */ h("option", { value: "balanced" }, "balanced"),
      /* @__PURE__ */ h("option", { value: "execution" }, "execution")
    ), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-xs is-outline",
        "data-testid": "division-override-save",
        disabled: state.routingBusy,
        onClick: () => void controller.saveDivisionOverride()
      },
      "保存"
    )), divisionOverrides.length > 0 ? /* @__PURE__ */ h("div", { className: "tar-list" }, divisionOverrides.map(([divName, track]) => /* @__PURE__ */ h("div", { key: divName, className: "tar-row-between" }, /* @__PURE__ */ h("span", { className: "tar-mono tar-xs" }, divName, " → ", /* @__PURE__ */ h("strong", null, track)), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-xs is-ghost",
        onClick: () => void controller.removeDivisionOverride(divName)
      },
      "移除"
    )))) : /* @__PURE__ */ h("span", { className: "tar-muted tar-xs" }, "未配置分工覆写，按角色属性自动映射轨道。")) : null));
  }

  // plugins/team-agent-router/src/panel-web/views/SkillsView.tsx
  function statusBadgeTone(status) {
    if (status === "synced" || status === "evolved" || status === "reads-canonical") return "is-success";
    if (status === "manual-config" || status === "outdated" || status === "pending-retire") return "is-info";
    if (status === "conflict" || status === "missing" || status === "deprecated-modified") return "is-warning";
    if (status === "symlink-blocked" || status === "reserved-blocked" || status === "deck-owned") return "is-danger";
    return "";
  }
  function renderSkillRow(item) {
    return /* @__PURE__ */ h("div", { key: item.name, className: "tar-card tar-card-compact", "data-testid": `skill-row-${item.name}` }, /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "6px" } }, /* @__PURE__ */ h("strong", { className: "tar-mono" }, "/", item.name), /* @__PURE__ */ h("span", { className: "tar-badge" }, item.ownership), item.evolved ? /* @__PURE__ */ h("span", { className: "tar-badge is-info" }, "evolved") : null), /* @__PURE__ */ h("span", { className: `tar-badge ${statusBadgeTone(item.canonicalStatus)}` }, "真源: ", item.canonicalStatus)), /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "5px" } }, (item.agents || []).map((ag) => /* @__PURE__ */ h(
      "span",
      {
        key: `${item.name}:${ag.agentId}`,
        className: `tar-badge ${statusBadgeTone(ag.status)}`,
        title: ag.targetDir || ag.configHint || ag.strategy
      },
      ag.agentId,
      ": ",
      ag.status
    ))));
  }
  function SkillsView({ state, controller }) {
    const proj = state.skillProjection;
    const bundled = proj?.bundledSkills || [];
    const managed = proj?.managedSkills || [];
    const retired = proj?.retiredSkills || [];
    const dshShadows = proj?.dshShadowedSkills || [];
    const hermesConfig = proj?.hermesConfig || null;
    const rules = state.rulesOptIn;
    const isRemoteRules = Boolean(rules?.remoteReadOnly || rules?.state === "remote-readonly");
    const rulesInstalled = rules?.state === "installed" || rules?.state === "outdated";
    const rulesBlocked = rules?.state === "symlink-blocked" || rules?.state === "malformed" || rules?.state === "no-workspace";
    return /* @__PURE__ */ h("div", { className: "tar-section", "data-testid": "view-skills" }, /* @__PURE__ */ h("div", { className: "tar-card", "data-testid": "skills-projection-card" }, /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("div", { className: "tar-col", style: { gap: "2px" } }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "共享技能投影（4 类 Agent 矩阵）"), /* @__PURE__ */ h("span", { className: "tar-muted tar-small" }, "就绪 ", proj?.readyCount ?? 0, "/", proj?.totalBundledCount ?? 2, " · 待处理 ", proj?.issueCount ?? 0, proj?.canonicalRoot ? ` · ${proj.canonicalRoot}` : "")), /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "6px" } }, /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-sm is-outline",
        "data-testid": "skills-refresh-btn",
        disabled: state.skillsBusy,
        onClick: () => void controller.refreshSkills()
      },
      "刷新检测"
    ), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-sm is-primary",
        "data-testid": "skills-sync-btn",
        disabled: state.skillsBusy,
        onClick: () => void controller.syncSkills(false)
      },
      state.skillsBusy ? "同步中…" : "一键重新同步"
    ))), (proj?.issueCount ?? 0) > 0 ? state.confirmOverwriteConflicts ? /* @__PURE__ */ h("div", { className: "tar-banner is-warning", "data-testid": "skills-overwrite-confirm" }, /* @__PURE__ */ h("span", { className: "tar-banner-title" }, "确认备份冲突并覆写？"), /* @__PURE__ */ h("span", { className: "tar-small" }, "冲突目录将先原子备份至 ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "~/.agents/.tar-skill-backups/"), "（绝不触碰", " ", /* @__PURE__ */ h("code", { className: "tar-mono" }, ".matt-deck-skills.json"), " 与非托管软链）。"), /* @__PURE__ */ h("div", { className: "tar-row" }, /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-sm is-danger",
        "data-testid": "skills-overwrite-confirm-btn",
        disabled: state.skillsBusy,
        onClick: () => void controller.syncSkills(true)
      },
      "确认备份并覆写同步"
    ), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-sm is-outline",
        onClick: () => controller.setState({ confirmOverwriteConflicts: false })
      },
      "取消"
    ))) : /* @__PURE__ */ h("div", { className: "tar-row" }, /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-sm is-outline",
        "data-testid": "skills-overwrite-open-btn",
        disabled: state.skillsBusy,
        onClick: () => controller.setState({ confirmOverwriteConflicts: true })
      },
      "冲突备份并覆写同步…"
    )) : null, bundled.length === 0 && managed.length === 0 ? /* @__PURE__ */ h("div", { className: "tar-state-box", "data-testid": "skills-empty-state" }, /* @__PURE__ */ h("span", null, "尚未获取到技能投影快照，请点击「刷新检测」。")) : /* @__PURE__ */ h("div", { className: "tar-col", style: { gap: "8px" } }, bundled.length > 0 ? /* @__PURE__ */ h("div", { className: "tar-list" }, /* @__PURE__ */ h("span", { className: "tar-label" }, "捆绑技能（/team-router · /team-role）"), bundled.map(renderSkillRow)) : null, managed.length > 0 ? /* @__PURE__ */ h("div", { className: "tar-list" }, /* @__PURE__ */ h("span", { className: "tar-label" }, "已纳管 / 孵化技能（", managed.length, "）"), managed.map(renderSkillRow)) : null), dshShadows.length > 0 ? /* @__PURE__ */ h("div", { className: "tar-banner is-warning", "data-testid": "dsh-shadow-warning" }, /* @__PURE__ */ h("span", { className: "tar-banner-title" }, "DSH 技能遮蔽提示（只读检测）"), /* @__PURE__ */ h("span", { className: "tar-small" }, "检测到 ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "$DSH_HOME/skills"), " 中存在同名技能遮蔽：", dshShadows.join(", "), "。TAR 不会自动删除您的 DSH 本地文件，请按需清理。")) : null, hermesConfig?.configSnippet ? /* @__PURE__ */ h("div", { className: "tar-banner is-info", "data-testid": "hermes-config-card" }, /* @__PURE__ */ h("div", { className: "tar-banner-head" }, /* @__PURE__ */ h("span", { className: "tar-banner-title" }, "Hermes 手动配置片段（manual-config）"), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-sm is-outline",
        onClick: () => void controller.copyText(hermesConfig.configSnippet, "已复制 Hermes 配置片段")
      },
      "复制片段"
    )), /* @__PURE__ */ h("pre", { className: "tar-code-block" }, hermesConfig.configSnippet)) : null), retired.length > 0 ? /* @__PURE__ */ h("div", { className: "tar-card is-warning", "data-testid": "retired-skills-card" }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "退场旧技能提示"), /* @__PURE__ */ h("span", { className: "tar-small" }, "已退役旧版技能，保留用户手工改动副本；当前捆绑技能为", " ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "/team-router"), " 与", " ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "/team-role"), "。"), /* @__PURE__ */ h("div", { className: "tar-list" }, retired.map((r, idx) => /* @__PURE__ */ h("div", { key: `${r.name}-${idx}`, className: "tar-row-between" }, /* @__PURE__ */ h("span", { className: "tar-mono tar-small" }, "/", r.name), /* @__PURE__ */ h("span", { className: `tar-badge ${statusBadgeTone(r.status)}` }, r.status))))) : null, /* @__PURE__ */ h("div", { className: "tar-card", "data-testid": "adopt-skill-ownership-card" }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "显式纳入 TAR 技能托管（Q1=B）"), /* @__PURE__ */ h("span", { className: "tar-muted tar-small" }, "将 ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "~/.agents/skills/"), " 下的实目录技能纳入", " ", /* @__PURE__ */ h("code", { className: "tar-mono" }, ".tar-skills.json"), " 托管并同步跨 Agent 投影；系统将自动硬拒 11 个 Orca 保留技能、", /* @__PURE__ */ h("code", { className: "tar-mono" }, "mattpocock-deck"), " 托管技能与符号链接。"), /* @__PURE__ */ h("div", { className: "tar-row" }, /* @__PURE__ */ h(
      "input",
      {
        type: "text",
        className: "tar-input",
        style: { flex: "1 1 150px" },
        "data-testid": "adopt-skill-input",
        placeholder: "输入 ~/.agents/skills/ 下的技能目录名",
        value: state.adoptSkillInput,
        onInput: (e) => controller.setState({ adoptSkillInput: e.target.value })
      }
    ), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-sm is-primary",
        "data-testid": "adopt-skill-btn",
        disabled: state.skillsBusy,
        onClick: () => void controller.adoptSkillOwnership()
      },
      "纳入 TAR 技能托管"
    ))), /* @__PURE__ */ h("div", { className: "tar-card", "data-testid": "agents-md-optin-card" }, /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "工作区 AGENTS.md 团队规则（手动 Opt-in）"), /* @__PURE__ */ h("span", { className: `tar-badge ${rulesInstalled ? "is-success" : isRemoteRules ? "is-warning" : ""}` }, rules?.state || "unknown")), /* @__PURE__ */ h("span", { className: "tar-muted tar-small" }, "仅在您主动点击时幂等写入 ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "<!-- team-agent-router:rules:start v1 -->"), " ", "标记区块，完整保留周围字节与换行符，绝不静默改写项目文件。"), isRemoteRules ? /* @__PURE__ */ h("div", { className: "tar-banner is-degraded", "data-testid": "agents-md-remote-banner" }, /* @__PURE__ */ h("span", { className: "tar-banner-title" }, "远端工作区降级为只读复制"), /* @__PURE__ */ h("span", null, "当前工作区位于远端主机（", rules?.hostId || "remote", "），请复制下方规则片段手工粘贴到项目 AGENTS.md。")) : rules?.error ? /* @__PURE__ */ h("div", { className: "tar-banner is-error", "data-testid": "agents-md-error-banner" }, /* @__PURE__ */ h("span", null, rules.error)) : null, rules?.snippet ? /* @__PURE__ */ h("pre", { className: "tar-code-block", "data-testid": "agents-md-snippet" }, rules.snippet) : null, /* @__PURE__ */ h("div", { className: "tar-row" }, /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-sm is-primary",
        "data-testid": "agents-md-write-btn",
        disabled: state.rulesBusy || isRemoteRules || rulesBlocked,
        onClick: () => void controller.writeAgentsRules()
      },
      rulesInstalled ? "更新 AGENTS.md 规则" : "一键写入 AGENTS.md"
    ), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-sm is-outline",
        "data-testid": "agents-md-remove-btn",
        disabled: state.rulesBusy || isRemoteRules || !rulesInstalled,
        onClick: () => void controller.removeAgentsRules()
      },
      "移除规则区块"
    ), rules?.snippet ? /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-sm is-outline",
        "data-testid": "agents-md-copy-btn",
        onClick: () => void controller.copyText(rules.snippet, "已复制 AGENTS.md 团队规则片段")
      },
      "复制片段"
    ) : null)));
  }

  // plugins/team-agent-router/src/panel-web/views/StatusView.tsx
  function agentStateTone(agentState) {
    if (agentState === "working") return "is-info";
    if (agentState === "blocked") return "is-danger";
    if (agentState === "waiting") return "is-warning";
    if (agentState === "done") return "is-success";
    return "";
  }
  function formatAge(startedAt, nowMs) {
    if (!startedAt || !Number.isFinite(startedAt)) return "";
    const secs = Math.max(0, Math.floor((nowMs - startedAt) / 1e3));
    if (secs < 60) return `${secs}s`;
    const mins = Math.floor(secs / 60);
    if (mins < 60) return `${mins}m`;
    return `${Math.floor(mins / 60)}h${mins % 60}m`;
  }
  function StatusView({ state, controller }) {
    const snap = state.status;
    const runs = Array.isArray(snap?.orchestration?.runs) ? snap.orchestration.runs : [];
    const workers = Array.isArray(snap?.orchestration?.workers) ? snap.orchestration.workers : [];
    const liveAgents = Array.isArray(snap?.liveAgents) ? snap.liveAgents : [];
    const focusedWs = snap?.focusedWorkspace;
    const envCap = snap?.environmentCapability;
    const migration = snap?.migrationState;
    const agents = getKnownAgents(state.agentCatalog, state.config, snap);
    const activeCooldowns = getActiveCooldownEntries(snap, state.nowMs);
    const countWaiting = Boolean(
      state.config?.routing?.concurrency?.countWaitingAsActive ?? snap?.concurrency?.countWaitingAsActive ?? false
    );
    const omittedHostIds = snap?.concurrency?.omittedHostIds || [];
    const sourceErrors = snap?.concurrency?.sourceErrors || [];
    const breakAgentInfo = findAgentInfo(state.agentCatalog, state.manualBreakAgent);
    const breakModels = breakAgentInfo?.models || [];
    return /* @__PURE__ */ h("div", { className: "tar-section", "data-testid": "view-status" }, /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "容灾冷却与并发态势"), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-xs is-outline",
        "data-testid": "status-refresh-btn",
        disabled: state.statusBusy,
        onClick: () => void controller.refreshStatus()
      },
      state.statusBusy ? "刷新中…" : "刷新态势"
    )), state.lastFocusHint ? /* @__PURE__ */ h("div", { className: "tar-banner is-info", "data-testid": "status-focus-hint" }, /* @__PURE__ */ h("span", null, state.lastFocusHint)) : null, /* @__PURE__ */ h(
      "div",
      {
        className: "tar-card tar-card-tight",
        id: "tar-anchor-cooldowns",
        "data-anchor": "cooldowns",
        "data-testid": "status-cooldown-card"
      },
      /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "5px" } }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "冷却熔断（Agent Cooldown）"), /* @__PURE__ */ h("span", { className: `tar-badge ${activeCooldowns.length > 0 ? "is-danger" : "is-success"}` }, activeCooldowns.length, " 活跃")), /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "4px" } }, activeCooldowns.length >= 2 && !state.confirmClearAllCooldowns ? /* @__PURE__ */ h(
        "button",
        {
          type: "button",
          className: "tar-btn is-xs is-outline",
          "data-testid": "ask-clear-all-cooldowns-btn",
          disabled: state.cooldownBusy,
          onClick: () => controller.setState({ confirmClearAllCooldowns: true })
        },
        "全部恢复"
      ) : null, /* @__PURE__ */ h(
        "button",
        {
          type: "button",
          className: "tar-btn is-xs is-danger-soft",
          "data-testid": "open-manual-break-btn",
          disabled: state.cooldownBusy,
          onClick: () => controller.setState({ manualBreakOpen: !state.manualBreakOpen })
        },
        state.manualBreakOpen ? "收起" : "+ 手动熔断"
      ))),
      state.confirmClearAllCooldowns ? /* @__PURE__ */ h("div", { className: "tar-banner is-warning", "data-testid": "confirm-clear-all-banner" }, /* @__PURE__ */ h("span", { className: "tar-banner-title" }, "确认全部恢复（", activeCooldowns.length, " 项）？"), /* @__PURE__ */ h("span", { className: "tar-xs" }, "将清空所有冷却熔断并归零连续退避计数，路由即刻恢复。"), /* @__PURE__ */ h("div", { className: "tar-row" }, /* @__PURE__ */ h(
        "button",
        {
          type: "button",
          className: "tar-btn is-xs is-primary",
          "data-testid": "confirm-clear-all-btn",
          disabled: state.cooldownBusy,
          onClick: () => void controller.clearCooldown({ all: true })
        },
        "确认全部恢复"
      ), /* @__PURE__ */ h(
        "button",
        {
          type: "button",
          className: "tar-btn is-xs is-outline",
          onClick: () => controller.setState({ confirmClearAllCooldowns: false })
        },
        "取消"
      ))) : null,
      state.manualBreakOpen ? /* @__PURE__ */ h("div", { className: "tar-break-sheet", "data-testid": "manual-break-sheet" }, /* @__PURE__ */ h("strong", { className: "tar-xs", style: { color: "var(--tar-danger-text)" } }, "手动熔断确认（防误触两步操作）"), /* @__PURE__ */ h("div", { className: "tar-grid-2" }, /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "目标 Agent"), /* @__PURE__ */ h(
        "select",
        {
          className: "tar-select",
          "data-testid": "break-agent-select",
          value: state.manualBreakAgent,
          onChange: (e) => {
            const nextAgent = e.target.value;
            const nextInfo = findAgentInfo(state.agentCatalog, nextAgent);
            controller.setState({
              manualBreakAgent: nextAgent,
              manualBreakModel: nextInfo?.models?.[0]?.id || "auto"
            });
          }
        },
        agents.map((a) => /* @__PURE__ */ h("option", { key: a.id, value: a.id }, a.name, " (", a.id, ")")),
        !agents.some((a) => a.id === state.manualBreakAgent) ? /* @__PURE__ */ h("option", { value: state.manualBreakAgent }, state.manualBreakAgent) : null
      )), /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "熔断粒度"), /* @__PURE__ */ h(
        "select",
        {
          className: "tar-select",
          "data-testid": "break-scope-select",
          value: state.manualBreakScope,
          onChange: (e) => controller.setState({
            manualBreakScope: e.target.value
          })
        },
        /* @__PURE__ */ h("option", { value: "agent" }, "整 Agent（覆盖全部模型）"),
        /* @__PURE__ */ h("option", { value: "model" }, "仅单个模型")
      ))), state.manualBreakScope === "model" ? /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "目标模型（仅隔离该模型，其他模型仍可用）"), breakModels.length > 0 ? /* @__PURE__ */ h(
        "select",
        {
          className: "tar-select",
          "data-testid": "break-model-select",
          value: state.manualBreakModel,
          onChange: (e) => controller.setState({ manualBreakModel: e.target.value })
        },
        breakModels.map((m) => /* @__PURE__ */ h("option", { key: m.id, value: m.id }, m.label)),
        state.manualBreakModel && state.manualBreakModel !== "auto" && !breakModels.some((m) => m.id === state.manualBreakModel) ? /* @__PURE__ */ h("option", { value: state.manualBreakModel }, state.manualBreakModel) : null
      ) : /* @__PURE__ */ h(
        "input",
        {
          type: "text",
          className: "tar-input",
          "data-testid": "break-model-select",
          placeholder: "输入具体模型 ID（不可为 auto）",
          value: state.manualBreakModel === "auto" ? "" : state.manualBreakModel,
          onInput: (e) => controller.setState({ manualBreakModel: e.target.value })
        }
      )) : null, /* @__PURE__ */ h("div", { className: "tar-col", style: { gap: "3px" } }, /* @__PURE__ */ h("span", { className: "tar-label" }, "冷却时长预设"), /* @__PURE__ */ h("div", { className: "tar-cap-pills" }, COOLDOWN_PRESETS.map((p) => /* @__PURE__ */ h(
        "button",
        {
          key: p.id,
          type: "button",
          className: `tar-cap-pill${state.manualBreakPreset === p.id ? " is-active" : ""}`,
          "data-testid": `break-preset-${p.id}`,
          onClick: () => controller.setState({ manualBreakPreset: p.id })
        },
        p.label
      )))), /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "备注原因（可选）"), /* @__PURE__ */ h(
        "input",
        {
          type: "text",
          className: "tar-input",
          "data-testid": "break-message-input",
          placeholder: "例如：账号额度耗尽 / 单模型限流",
          value: state.manualBreakMessage,
          onInput: (e) => controller.setState({ manualBreakMessage: e.target.value })
        }
      )), /* @__PURE__ */ h("div", { className: "tar-row", style: { justifyContent: "flex-end" } }, /* @__PURE__ */ h(
        "button",
        {
          type: "button",
          className: "tar-btn is-xs is-outline",
          onClick: () => controller.setState({ manualBreakOpen: false })
        },
        "取消"
      ), /* @__PURE__ */ h(
        "button",
        {
          type: "button",
          className: "tar-btn is-xs is-danger",
          "data-testid": "confirm-manual-break-btn",
          disabled: state.cooldownBusy,
          onClick: () => void controller.setCooldown({
            agent: state.manualBreakAgent,
            scope: state.manualBreakScope,
            model: state.manualBreakScope === "model" ? state.manualBreakModel : void 0,
            preset: state.manualBreakPreset,
            message: state.manualBreakMessage
          })
        },
        state.cooldownBusy ? "提交中…" : "确认熔断"
      ))) : null,
      activeCooldowns.length === 0 ? /* @__PURE__ */ h("span", { className: "tar-xs tar-muted", "data-testid": "cooldown-empty-state" }, "当前无活跃冷却熔断。所有已安装 Agent 与模型均正常参与选路。") : /* @__PURE__ */ h("div", { className: "tar-col", style: { gap: "6px" } }, activeCooldowns.map((cd) => {
        const isAgentScope = cd.scope === "agent";
        const rem = computeRemainingMs(cd, state.nowMs);
        return /* @__PURE__ */ h(
          "div",
          {
            key: cd.key,
            className: `tar-cooldown-card ${isAgentScope ? "is-agent-scope" : "is-model-scope"}`,
            "data-testid": `cooldown-item-${cd.key}`
          },
          /* @__PURE__ */ h("div", { className: "tar-row-between", style: { flexWrap: "nowrap" } }, /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "4px", minWidth: 0 } }, /* @__PURE__ */ h("span", { className: `tar-badge ${isAgentScope ? "is-danger" : "is-warning"}` }, isAgentScope ? "整 Agent 冷却" : "单模型冷却"), /* @__PURE__ */ h("strong", { className: "tar-mono tar-truncate" }, isAgentScope ? cd.agent : `${cd.agent} / ${cd.model}`)), /* @__PURE__ */ h(
            "span",
            {
              className: "tar-countdown",
              "data-testid": `cooldown-countdown-${cd.key}`,
              "data-countdown-expires": cd.expiresAt !== null && cd.expiresAt !== void 0 ? String(cd.expiresAt) : ""
            },
            formatDurationMs(rem)
          )),
          cd.message ? /* @__PURE__ */ h("span", { className: "tar-xs" }, cd.message) : null,
          /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("span", { className: "tar-xs tar-muted" }, COOLDOWN_REASON_LABELS[cd.reasonKind] || cd.reasonKind, " ·", " ", isAgentScope ? "覆盖全部模型" : "其他模型仍可用"), /* @__PURE__ */ h(
            "button",
            {
              type: "button",
              className: "tar-btn is-xs is-success-soft",
              "data-testid": `recover-btn-${cd.key}`,
              disabled: state.cooldownBusy,
              onClick: () => void controller.clearCooldown({ key: cd.key })
            },
            "立即恢复"
          ))
        );
      }))
    ), /* @__PURE__ */ h(
      "div",
      {
        className: "tar-card tar-card-tight",
        id: "tar-anchor-concurrency",
        "data-anchor": "concurrency",
        "data-testid": "status-concurrency-card"
      },
      /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "本机跨工作区实时并发水位"), /* @__PURE__ */ h("span", { className: "tar-xs tar-muted" }, "零 WSL 唤醒")),
      agents.length === 0 ? /* @__PURE__ */ h("span", { className: "tar-xs tar-muted" }, "暂无本机 Agent 并发水位数据。") : /* @__PURE__ */ h("div", { className: "tar-col", style: { gap: "5px" } }, agents.map((ag) => {
        const stats = getAgentConcurrencyStats(snap, state.config, ag.id);
        const agentCd = activeCooldowns.find((c) => c.scope === "agent" && c.agent === ag.id);
        return /* @__PURE__ */ h(
          "div",
          {
            key: ag.id,
            className: `tar-agent-health-row${agentCd ? " is-cooled" : stats.isFull ? " is-full" : ""}`,
            "data-testid": `watermark-${ag.id}`
          },
          /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "5px" } }, /* @__PURE__ */ h("strong", { className: "tar-mono" }, ag.id), /* @__PURE__ */ h("span", { className: `tar-badge ${agentCd ? "is-danger" : stats.isFull ? "is-warning" : "is-info"}` }, stats.active, "/", stats.cap === null ? "不限" : stats.cap, stats.isFull ? " 满载" : "")), agentCd ? /* @__PURE__ */ h(
            "button",
            {
              type: "button",
              className: "tar-btn is-xs is-success-soft",
              disabled: state.cooldownBusy,
              onClick: () => void controller.clearCooldown({ key: agentCd.key })
            },
            "恢复"
          ) : /* @__PURE__ */ h(
            "button",
            {
              type: "button",
              className: "tar-btn is-xs is-danger-soft",
              "data-testid": `watermark-break-${ag.id}`,
              onClick: () => controller.openManualBreakForAgent(ag.id)
            },
            "熔断"
          )),
          /* @__PURE__ */ h("div", { className: "tar-meter-track" }, /* @__PURE__ */ h(
            "div",
            {
              className: `tar-meter-fill${agentCd ? " is-cooled" : stats.isFull ? " is-full" : ""}`,
              style: { width: `${stats.pct}%` }
            }
          )),
          /* @__PURE__ */ h("span", { className: "tar-xs tar-muted" }, "working: ", stats.working, " · starting: ", stats.starting, " · waiting: ", stats.waiting, "（", countWaiting ? "已计入" : "不计入", "）")
        );
      })),
      omittedHostIds.length > 0 ? /* @__PURE__ */ h("span", { className: "tar-xs tar-muted", "data-testid": "concurrency-omitted-hosts" }, "已透明排除远端主机：", /* @__PURE__ */ h("code", { className: "tar-mono" }, omittedHostIds.join(", ")), "（不混入本机并发上限）") : null,
      sourceErrors.length > 0 ? /* @__PURE__ */ h("span", { className: "tar-inline-note is-warning", "data-testid": "concurrency-source-errors" }, "并发采集部分降级：", sourceErrors.map((e) => `${e.source}: ${e.error}`).join("；")) : null
    ), /* @__PURE__ */ h("div", { className: "tar-card tar-card-tight", "data-testid": "status-runs-card" }, /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "活跃 Orchestration Run（", runs.length, "）"), snap?.orchestration && !snap.orchestration.runsOk ? /* @__PURE__ */ h("span", { className: "tar-badge is-warning" }, "查询受限") : null), runs.length === 0 ? /* @__PURE__ */ h("span", { className: "tar-muted tar-xs" }, "当前工作区无活跃受监管 Orchestration Run。") : /* @__PURE__ */ h("div", { className: "tar-list" }, runs.map((raw, idx) => {
      const r = raw && typeof raw === "object" ? raw : {};
      const runId = String(r.id || r.runId || `run-${idx + 1}`);
      const statusText = String(r.status || r.state || "active");
      const objective = String(r.objective || r.title || "");
      return /* @__PURE__ */ h("div", { key: runId, className: "tar-track-primary", "data-testid": `run-row-${runId}` }, /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("strong", { className: "tar-mono tar-truncate" }, runId), /* @__PURE__ */ h("span", { className: "tar-badge is-info" }, statusText)), objective ? /* @__PURE__ */ h("span", { className: "tar-xs" }, objective) : null);
    }))), /* @__PURE__ */ h("div", { className: "tar-card tar-card-tight", "data-testid": "status-workers-card" }, /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "受监管 Workers（", workers.length, "）"), snap?.orchestration && !snap.orchestration.workersOk ? /* @__PURE__ */ h("span", { className: "tar-badge is-warning" }, "查询受限") : null), workers.length === 0 ? /* @__PURE__ */ h("span", { className: "tar-muted tar-xs" }, "当前无活跃 Orchestration Worker。") : /* @__PURE__ */ h("div", { className: "tar-list" }, workers.map((raw, idx) => {
      const w = raw && typeof raw === "object" ? raw : {};
      const id = String(w.dispatchId || w.id || `worker-${idx + 1}`);
      const agent = String(w.agent || "agent");
      const wState = String(w.state || w.status || "working");
      const terminalId = typeof w.terminalId === "string" && w.terminalId ? w.terminalId : null;
      const workspaceId = typeof w.workspaceId === "string" && w.workspaceId ? w.workspaceId : focusedWs?.workspaceId || null;
      const label = String(w.taskTitle || w.title || id);
      return /* @__PURE__ */ h(
        "div",
        {
          key: id,
          className: "tar-list-item",
          "data-testid": `worker-row-${id}`,
          onClick: () => void controller.focusSession({ terminalId, workspaceId })
        },
        /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("strong", { className: "tar-truncate" }, label), /* @__PURE__ */ h("span", { className: `tar-badge ${agentStateTone(wState)}` }, wState)),
        /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("span", { className: "tar-mono tar-xs tar-muted tar-truncate" }, agent, " · ", id), /* @__PURE__ */ h("span", { className: "tar-badge" }, terminalId ? "聚焦 Terminal" : "纯 Chat · 打开工作区"))
      );
    }))), /* @__PURE__ */ h("div", { className: "tar-card tar-card-tight", "data-testid": "status-live-agents-card" }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "当前工作区活跃会话（", liveAgents.length, "）"), liveAgents.length === 0 ? /* @__PURE__ */ h("span", { className: "tar-muted tar-xs" }, "当前无正在运行的独立会话。") : /* @__PURE__ */ h("div", { className: "tar-list" }, liveAgents.map((ag, idx) => {
      const isTerminal = Boolean(ag.terminalId);
      const targetWorkspaceId = focusedWs?.workspaceId || null;
      return /* @__PURE__ */ h(
        "div",
        {
          key: ag.terminalId || ag.sessionId || `live-${idx}`,
          className: "tar-list-item",
          "data-testid": `live-agent-row-${idx}`,
          onClick: () => void controller.focusSession({
            terminalId: ag.terminalId || null,
            workspaceId: targetWorkspaceId
          })
        },
        /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("strong", { className: "tar-truncate" }, ag.task?.title || ag.title || ag.agent || "Agent 会话"), /* @__PURE__ */ h("span", { className: `tar-badge ${agentStateTone(ag.state)}` }, ag.state)),
        /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("span", { className: "tar-mono tar-xs tar-muted tar-truncate" }, ag.agent || "unknown", " · ", isTerminal ? `term:${ag.terminalId}` : "纯 Chat 会话", ag.stateStartedAt ? ` · ${formatAge(ag.stateStartedAt, state.nowMs)}` : ""), /* @__PURE__ */ h("span", { className: "tar-badge" }, isTerminal ? "terminal.focus" : "workspace.open"))
      );
    }))), /* @__PURE__ */ h("div", { className: "tar-card tar-card-tight", "data-testid": "status-diagnostics-card" }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "插件健康诊断、dataDir 与迁移状态"), /* @__PURE__ */ h("div", { className: "tar-metrics-grid" }, /* @__PURE__ */ h("div", { className: "tar-metric-tile" }, /* @__PURE__ */ h("span", { className: "tar-metric-label" }, "插件版本"), /* @__PURE__ */ h("span", { className: "tar-metric-value tar-mono" }, snap?.pluginVersion || "0.5.0")), /* @__PURE__ */ h("div", { className: "tar-metric-tile" }, /* @__PURE__ */ h("span", { className: "tar-metric-label" }, "运行环境"), /* @__PURE__ */ h("span", { className: "tar-metric-value tar-mono" }, envCap?.hostKind || focusedWs?.hostId || "local")), /* @__PURE__ */ h("div", { className: "tar-metric-tile" }, /* @__PURE__ */ h("span", { className: "tar-metric-label" }, "默认隔离策略"), /* @__PURE__ */ h("span", { className: "tar-metric-value tar-mono" }, snap?.defaultWorkspaceIsolation || "current")), /* @__PURE__ */ h("div", { className: "tar-metric-tile" }, /* @__PURE__ */ h("span", { className: "tar-metric-label" }, "MCP IPC 端口"), /* @__PURE__ */ h("span", { className: "tar-metric-value tar-mono" }, snap?.ipcPort ? `127.0.0.1:${snap.ipcPort}` : "未启用/隔离")), /* @__PURE__ */ h("div", { className: "tar-metric-tile" }, /* @__PURE__ */ h("span", { className: "tar-metric-label" }, "角色名录 / 清单缓存"), /* @__PURE__ */ h("span", { className: "tar-metric-value tar-num" }, snap?.catalogSummary?.totalMembers ?? 0, " 角色 · ", snap?.manifestCacheSize ?? 0, " 缓存")), /* @__PURE__ */ h("div", { className: "tar-metric-tile" }, /* @__PURE__ */ h("span", { className: "tar-metric-label" }, "数据迁移状态"), /* @__PURE__ */ h("span", { className: "tar-metric-value tar-mono" }, "v", migration?.schemaVersion ?? 5, " · ", migration?.status || "ok"))), /* @__PURE__ */ h("div", { className: "tar-col", style: { gap: "4px" } }, /* @__PURE__ */ h("span", { className: "tar-label" }, "dataDir（唯一真源根目录）"), /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("code", { className: "tar-mono tar-xs tar-truncate" }, snap?.dataDir || "—"), snap?.dataDir ? /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-xs is-ghost",
        onClick: () => void controller.copyText(snap.dataDir, "已复制 dataDir 路径")
      },
      "复制"
    ) : null), focusedWs?.path ? /* @__PURE__ */ h("span", { className: "tar-muted tar-xs" }, "当前工作区：", focusedWs.name, " (", focusedWs.branch || "detached", ") · ", /* @__PURE__ */ h("code", { className: "tar-mono" }, focusedWs.path)) : null)));
  }

  // plugins/team-agent-router/src/panel-web/App.tsx
  function TarPanelApp({ state, controller }) {
    const status = state.status;
    const focusedWs = status?.focusedWorkspace;
    const isLocal = isLocalWorkspace(status);
    const skillIssues = Number(state.skillProjection?.issueCount ?? status?.skillProjection?.issueCount ?? 0);
    const activeCooldowns = getActiveCooldownEntries(status, state.nowMs);
    const totalActive = getTotalActiveConcurrency(status, state.config, state.agentCatalog);
    const tracks = state.config?.routing?.tracks || null;
    const impairedTrackCount = tracks ? TRACK_META.filter((tm) => {
      const tr = tracks[tm.key];
      if (!tr) return false;
      const health = evaluateHopHealth(status, state.config, state.agentCatalog, tr, state.nowMs);
      return health.status !== "eligible";
    }).length : 0;
    const tabs = [
      { id: "roster", label: "角色" },
      {
        id: "routing",
        label: "路由",
        ...impairedTrackCount > 0 ? {
          badge: impairedTrackCount,
          badgeTone: activeCooldowns.length > 0 ? "is-danger" : "is-warning"
        } : {}
      },
      {
        id: "skills",
        label: "技能",
        ...skillIssues > 0 ? { badge: skillIssues, badgeTone: "is-warning" } : {}
      },
      {
        id: "status",
        label: "态势",
        ...activeCooldowns.length > 0 ? { badge: activeCooldowns.length, badgeTone: "is-danger" } : totalActive > 0 ? { badge: totalActive, badgeTone: "is-info" } : {}
      }
    ];
    return /* @__PURE__ */ h(
      "div",
      {
        className: "tar-shell",
        "data-testid": "tar-panel-shell",
        "data-active-view": state.activeView,
        "data-active-anchor": state.navigationAnchor?.target || ""
      },
      /* @__PURE__ */ h("header", { className: "tar-header" }, /* @__PURE__ */ h("div", { className: "tar-header-row" }, /* @__PURE__ */ h("div", { className: "tar-brand" }, /* @__PURE__ */ h("h1", { className: "tar-brand-title" }, "Team Agent Router"), /* @__PURE__ */ h("div", { className: "tar-brand-meta" }, /* @__PURE__ */ h("span", { className: "tar-truncate" }, focusedWs?.name || "全局工作区"), focusedWs?.branch ? /* @__PURE__ */ h("span", { className: "tar-mono tar-truncate" }, "· ", focusedWs.branch) : null, /* @__PURE__ */ h("span", { className: `tar-badge ${isLocal ? "is-success" : "is-warning"}` }, isLocal ? "本机" : status?.environmentCapability?.hostKind || "远端降级"))), /* @__PURE__ */ h(
        "button",
        {
          type: "button",
          className: "tar-btn is-xs is-outline",
          "data-testid": "tar-header-refresh-btn",
          disabled: state.loading || state.refreshing,
          onClick: () => void controller.bootstrap()
        },
        state.refreshing ? "同步中…" : "刷新"
      )), /* @__PURE__ */ h("nav", { className: "tar-tabs", role: "tablist", "aria-label": "Team Agent Router 视图导航", "data-testid": "tar-tabs" }, tabs.map((tab) => /* @__PURE__ */ h(
        "button",
        {
          key: tab.id,
          type: "button",
          role: "tab",
          "aria-selected": state.activeView === tab.id ? "true" : "false",
          className: `tar-tab${state.activeView === tab.id ? " is-active" : ""}`,
          "data-testid": `tar-tab-${tab.id}`,
          onClick: () => controller.setView(tab.id)
        },
        /* @__PURE__ */ h("span", null, tab.label),
        tab.badge !== void 0 ? /* @__PURE__ */ h("span", { className: `tar-tab-badge ${tab.badgeTone || ""}`, "data-testid": `tar-tab-badge-${tab.id}` }, tab.badge) : null
      )))),
      /* @__PURE__ */ h("main", { className: "tar-main", "data-testid": "tar-main" }, state.notice ? /* @__PURE__ */ h(
        "div",
        {
          className: `tar-banner is-${state.notice.level}`,
          role: state.notice.level === "error" ? "alert" : "status",
          "data-testid": "tar-panel-notice"
        },
        /* @__PURE__ */ h("div", { className: "tar-banner-head" }, /* @__PURE__ */ h("span", null, state.notice.text), /* @__PURE__ */ h(
          "button",
          {
            type: "button",
            className: "tar-btn is-xs is-ghost",
            "data-testid": "tar-notice-dismiss",
            onClick: () => controller.dismissNotice()
          },
          "关闭"
        )),
        state.notice.detail ? /* @__PURE__ */ h("span", { className: "tar-small" }, state.notice.detail) : null,
        state.notice.copyText ? /* @__PURE__ */ h("div", null, /* @__PURE__ */ h(
          "button",
          {
            type: "button",
            className: "tar-btn is-xs is-outline",
            onClick: () => void controller.copyText(state.notice.copyText, "已复制")
          },
          state.notice.copyLabel || "复制"
        )) : null
      ) : null, state.loading ? /* @__PURE__ */ h("div", { className: "tar-state-box", "data-testid": "tar-panel-loading" }, /* @__PURE__ */ h("strong", null, "正在加载工作区快照…"), /* @__PURE__ */ h("span", null, "正在连接 Team Agent Router Worker 获取角色名录、路由与观测态势。")) : state.bootstrapError ? /* @__PURE__ */ h("div", { className: "tar-state-box is-error", role: "alert", "data-testid": "tar-panel-error" }, /* @__PURE__ */ h("strong", null, "面板初始化失败"), /* @__PURE__ */ h("span", null, state.bootstrapError), /* @__PURE__ */ h("div", null, /* @__PURE__ */ h(
        "button",
        {
          type: "button",
          className: "tar-btn is-xs is-primary",
          "data-testid": "tar-panel-retry-btn",
          onClick: () => void controller.bootstrap()
        },
        "重试加载"
      ))) : state.activeView === "roster" ? /* @__PURE__ */ h(RosterView, { state, controller }) : state.activeView === "routing" ? /* @__PURE__ */ h(RoutingView, { state, controller }) : state.activeView === "skills" ? /* @__PURE__ */ h(SkillsView, { state, controller }) : /* @__PURE__ */ h(StatusView, { state, controller }))
    );
  }

  // plugins/team-agent-router/src/panel-web/index.tsx
  function hasActiveTimedCountdown(state) {
    const entries = state.status?.cooldowns?.entries || [];
    if (entries.some((e) => typeof e?.expiresAt === "number" && Number.isFinite(e.expiresAt))) {
      return true;
    }
    if (state.dispatchFeedback?.kind === "all_cooled" && typeof state.dispatchFeedback.earliestExpiresAt === "number" && Number.isFinite(state.dispatchFeedback.earliestExpiresAt)) {
      return true;
    }
    return false;
  }
  function isFormControlFocused(container) {
    if (typeof document === "undefined") return false;
    const active = document.activeElement;
    if (!active || !container.contains(active)) return false;
    const tag = active.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
  }
  function patchCountdownNodesInPlace(container, nowMs) {
    const nodes = container.querySelectorAll("[data-countdown-expires]");
    for (let i = 0; i < nodes.length; i += 1) {
      const el = nodes[i];
      const raw = el.getAttribute("data-countdown-expires");
      if (!raw) continue;
      const expiresAt = Number(raw);
      if (!Number.isFinite(expiresAt)) continue;
      const rem = Math.max(0, expiresAt - nowMs);
      const fmt = el.getAttribute("data-countdown-format");
      el.textContent = fmt === "short" ? formatShortCountdown(rem) : formatDurationMs(rem);
    }
  }
  function mountTarPanel(container, frame) {
    const initialTheme = readHostTheme();
    applyHostTheme(initialTheme);
    const rpc = createTarRpcClient(frame);
    const controller = createTarPanelController(rpc, { initialTheme });
    let lastScrolledSeq = 0;
    const render = () => {
      const current = controller.getState();
      applyHostTheme(current.theme);
      renderToDom(/* @__PURE__ */ h(TarPanelApp, { state: current, controller }), container);
      const anchor = current.navigationAnchor;
      if (anchor && anchor.seq !== lastScrolledSeq) {
        const targetEl = container.querySelector(
          `#tar-anchor-${anchor.target}, [data-anchor="${anchor.target}"]`
        );
        if (targetEl) {
          lastScrolledSeq = anchor.seq;
          if (typeof targetEl.scrollIntoView === "function") {
            targetEl.scrollIntoView({ behavior: "smooth", block: "start" });
          }
        }
      }
    };
    const unsubscribeStore = controller.subscribe(render);
    const hostEvents = controller.attachHostEvents();
    const tickTimer = setInterval(() => {
      const current = controller.getState();
      if (!hasActiveTimedCountdown(current)) return;
      const now = Date.now();
      const entries = current.status?.cooldowns?.entries || [];
      const anyJustExpired = entries.some(
        (e) => typeof e?.expiresAt === "number" && Number.isFinite(e.expiresAt) && e.expiresAt <= now
      );
      if (isFormControlFocused(container) && !anyJustExpired) {
        patchCountdownNodesInPlace(container, now);
        return;
      }
      controller.tickNow(now);
    }, 1e3);
    render();
    void controller.bootstrap();
    return {
      controller,
      dispose() {
        clearInterval(tickTimer);
        hostEvents.dispose();
        unsubscribeStore();
      }
    };
  }
  if (typeof window !== "undefined" && typeof document !== "undefined") {
    const win = window;
    const rootEl = document.getElementById("root");
    if (rootEl) {
      win.__TAR_PANEL_BOOTED__ = true;
      mountTarPanel(rootEl, win.orca);
    }
  }
})();
