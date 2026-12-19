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
    "router.skilloptHarvest",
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
    switch (String(raw || "").trim().toLowerCase()) {
      case "routing":
        return "routing";
      case "skillopt":
        return "skillopt";
      case "skills":
        return "skills";
      case "status":
        return "status";
      case "roster":
      default:
        return "roster";
    }
  }
  function normalizeSkillOptFilter(raw) {
    switch (String(raw || "").trim().toLowerCase()) {
      case "regressions":
        return "regressions";
      case "staged":
        return "staged";
      case "drift":
        return "drift";
      default:
        return "all";
    }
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

  // plugins/team-agent-router/src/panel-web/state.ts
  function defaultConfirmDrawer() {
    return {
      open: false,
      roleKey: "",
      roleName: "",
      taskTitle: "",
      taskDescription: "",
      track: "balanced",
      agent: "claude",
      model: "auto",
      effort: "auto",
      surface: "auto",
      workspaceIsolation: "current",
      submitting: false,
      error: null,
      fidelityAdjustments: []
    };
  }
  function createInitialState(initialTheme = "light") {
    return {
      theme: initialTheme,
      activeView: "roster",
      skillOptFilter: "all",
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
      proposals: [],
      selectedProposalId: "",
      activeProposalDetail: null,
      proposalDetailLoading: false,
      proposalDetailError: null,
      attentionSnapshot: null,
      skillProjection: null,
      rulesOptIn: null,
      lastHarvestReport: null,
      drifts: [],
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
      confirmDrawer: defaultConfirmDrawer(),
      sourceImportOpen: false,
      sourceImportPath: "",
      sourceImportMode: "link",
      sourceImportNamespace: "",
      sourceImportLabel: "",
      sourceBusy: false,
      routingTracksDraft: null,
      divisionDraftName: "",
      divisionDraftTrack: "balanced",
      overrideDraft: {
        memberKey: "",
        track: "",
        agent: "",
        model: "",
        effort: "",
        worktreeMode: ""
      },
      routingBusy: false,
      skillOptBusy: false,
      forceRollback: null,
      unmanagedAdoptHintSkill: null,
      skillsBusy: false,
      confirmOverwriteConflicts: false,
      adoptSkillInput: "",
      rulesBusy: false,
      statusBusy: false,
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
  function createTarPanelController(rpc, options = {}) {
    let state = createInitialState(options.initialTheme ?? "light");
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
    const applyBootstrapPayload = (res, consumeIntent) => {
      const status = res.status || null;
      const catalog = res.catalog || {};
      const config = res.config || null;
      const agentCatalog = res.agentCatalog || status?.agentCatalog || null;
      const proposals = Array.isArray(res.proposals) ? res.proposals : [];
      const activeProposalDetail = res.activeProposalDetail || null;
      const attentionSnapshot = res.attentionSnapshot || status?.attentionSnapshot || null;
      const skillProjection = res.skillProjection || status?.skillProjection || null;
      const rulesOptIn = res.rulesOptIn || null;
      const members = Array.isArray(catalog.members) ? catalog.members : [];
      const nextSelectedRole = state.selectedRoleKey && members.some((m) => m.key === state.selectedRoleKey) ? state.selectedRoleKey : members[0]?.key || "";
      const nextSelectedProposal = activeProposalDetail?.proposalId || (state.selectedProposalId && proposals.some((p) => p.proposalId === state.selectedProposalId) ? state.selectedProposalId : proposals[0]?.proposalId || "");
      let nextView = state.activeView;
      let nextFilter = state.skillOptFilter;
      if (consumeIntent && isValidNavigationIntent(res.pendingNavigationIntent)) {
        nextView = normalizeTarView(res.pendingNavigationIntent.view);
        if (nextView === "skillopt" && res.pendingNavigationIntent.filter) {
          nextFilter = normalizeSkillOptFilter(res.pendingNavigationIntent.filter);
        }
      }
      const drifts = Array.isArray(status?.skilloptSummary?.drifts) ? status.skilloptSummary.drifts : state.drifts;
      setState({
        loading: false,
        refreshing: false,
        bootstrapError: null,
        activeView: nextView,
        skillOptFilter: nextFilter,
        status,
        config,
        agentCatalog,
        divisions: Array.isArray(catalog.divisions) ? catalog.divisions : [],
        members,
        totalCatalogMembers: Number(catalog.totalCatalogMembers ?? members.length),
        proposals,
        selectedProposalId: nextSelectedProposal,
        activeProposalDetail,
        attentionSnapshot,
        skillProjection,
        rulesOptIn,
        drifts,
        selectedRoleKey: nextSelectedRole,
        routingTracksDraft: config?.routing?.tracks ? {
          deep: { ...config.routing.tracks.deep },
          balanced: { ...config.routing.tracks.balanced },
          execution: { ...config.routing.tracks.execution }
        } : state.routingTracksDraft
      });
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
      setView(view, filter) {
        setState({
          activeView: view,
          ...filter ? { skillOptFilter: filter } : {}
        });
      },
      dismissNotice() {
        setNotice(null);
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
            forceProbe: Boolean(opts.forceProbe),
            selectedProposalId: state.selectedProposalId || void 0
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
        const nextView = normalizeTarView(intent.view);
        const nextFilter = intent.filter ? normalizeSkillOptFilter(intent.filter) : void 0;
        setState({
          activeView: nextView,
          ...nextView === "skillopt" && nextFilter ? { skillOptFilter: nextFilter } : {}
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
      // ── Roster ─────────────────────────────────────────────────────────────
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
        const isDsh = target.recommendedAgent === "dsh";
        const agentInfo = state.agentCatalog?.agents?.find((a) => a.id === target.recommendedAgent);
        const modelInfo = agentInfo?.models?.find((m) => m.id === target.recommendedModel || m.resolvedModel === target.recommendedModel);
        const isChatEffort = Boolean(modelInfo?.chatEfforts?.some((e) => e.value === target.recommendedEffort));
        setState({
          confirmDrawer: {
            open: true,
            roleKey: target.key,
            roleName: target.name,
            taskTitle: "",
            taskDescription: state.quickTaskInput,
            track: target.recommendedTrack || "balanced",
            agent: target.recommendedAgent || "claude",
            model: target.recommendedModel || "auto",
            effort: target.recommendedEffort || "auto",
            surface: isDsh || isChatEffort ? "chat" : "auto",
            workspaceIsolation: target.workspaceIsolation || target.worktreeMode || "current",
            submitting: false,
            error: null,
            fidelityAdjustments: []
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
      async runQuickDispatch(member, taskDescriptionOverride) {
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
            workspaceIsolation: member.workspaceIsolation || member.worktreeMode
          });
          setState({ quickDispatching: false });
          if (!res?.ok) {
            const uncertainHint = res?.uncertain ? "派发结果不确定，请先核对态势页，勿盲目重复派发。" : "";
            setNotice({
              level: res?.uncertain ? "warning" : "error",
              text: uncertainHint || `Quick Dispatch 失败：${res?.error || res?.code || "未知错误"}`,
              detail: uncertainHint ? res?.error || res?.code : void 0
            });
            return;
          }
          const adjNote = Array.isArray(res.fidelityAdjustments) && res.fidelityAdjustments.length > 0 ? res.fidelityAdjustments.map((a) => `${a.field}: ${a.requested}→${a.effective}`).join("；") : "";
          setState({ quickTaskInput: "" });
          setNotice({
            level: "success",
            text: `已启动独立专业会话：${member.name}（${res.dispatch?.agent || member.recommendedAgent}）`,
            detail: [res.dispatch?.focusHint, adjNote].filter(Boolean).join(" · ") || void 0
          });
        } catch (err) {
          setState({ quickDispatching: false });
          setNotice({ level: "error", text: `Quick Dispatch 请求异常：${errorMessageOf(err)}` });
        }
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
            workspaceIsolation: draft.workspaceIsolation
          });
          if (!res?.ok) {
            const msg = res?.uncertain ? `派发结果不确定，请先核对状态，勿盲目重复派发：${res.error || res.code || ""}` : res?.error || res?.code || "派发失败";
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
            notice: {
              level: "success",
              text: `Confirm Dispatch 已启动：${draft.roleName}（${res.dispatch?.agent || draft.agent}）`,
              detail: res.dispatch?.focusHint || void 0
            }
          });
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
      // ── Routing ────────────────────────────────────────────────────────────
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
            routingTracksDraft: res.config?.routing?.tracks ? {
              deep: { ...res.config.routing.tracks.deep },
              balanced: { ...res.config.routing.tracks.balanced },
              execution: { ...res.config.routing.tracks.execution }
            } : state.routingTracksDraft
          });
          setNotice({ level: "success", text: "已按本机探测结果自动推荐并保存三轨路由配置。" });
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
        setState({ routingBusy: true });
        try {
          const res = await rpc.call("router.routing.set", {
            patch: {
              routing: {
                tracks: state.routingTracksDraft
              }
            }
          });
          if (!res?.ok) throw new Error(res?.error || "保存三轨配置失败");
          setState({
            routingBusy: false,
            config: res.config || state.config
          });
          setNotice({ level: "success", text: "三轨路由配置已保存。" });
        } catch (err) {
          setState({ routingBusy: false });
          setNotice({ level: "error", text: `保存失败：${errorMessageOf(err)}` });
        }
      },
      async saveDivisionOverride() {
        const division = state.divisionDraftName.trim();
        if (!division) {
          setNotice({ level: "warning", text: "请选择或输入分工名称。" });
          return;
        }
        setState({ routingBusy: true });
        try {
          const nextDivisions = {
            ...state.config?.routing?.divisions || {},
            [division]: state.divisionDraftTrack
          };
          const res = await rpc.call("router.routing.set", {
            patch: { routing: { divisions: nextDivisions } }
          });
          if (!res?.ok) throw new Error(res?.error || "保存分工覆写失败");
          setState({
            routingBusy: false,
            config: res.config || state.config,
            divisionDraftName: ""
          });
          setNotice({ level: "success", text: `已设置分工 ${division} → ${state.divisionDraftTrack}` });
        } catch (err) {
          setState({ routingBusy: false });
          setNotice({ level: "error", text: `保存失败：${errorMessageOf(err)}` });
        }
      },
      async removeDivisionOverride(division) {
        setState({ routingBusy: true });
        try {
          const res = await rpc.call("router.routing.set", {
            patch: { routing: { divisions: { [division]: null } } }
          });
          if (!res?.ok) throw new Error(res?.error || "删除分工覆写失败");
          setState({ routingBusy: false, config: res.config || state.config });
          setNotice({ level: "success", text: `已移除分工 ${division} 的轨道覆写。` });
        } catch (err) {
          setState({ routingBusy: false });
          setNotice({ level: "error", text: `删除失败：${errorMessageOf(err)}` });
        }
      },
      prefillRoleOverride(memberKey, suggestion) {
        const cleanKey = memberKey.replace(/^prompt:/, "");
        const existing = state.config?.routing?.agents?.[cleanKey];
        setState({
          activeView: "routing",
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
        setState({ routingBusy: true });
        try {
          const res = await rpc.call("router.routing.set", {
            patch: { routing: { agents: { [key]: override } } }
          });
          if (!res?.ok) throw new Error(res?.error || "保存角色覆写失败");
          setState({ routingBusy: false, config: res.config || state.config });
          setNotice({ level: "success", text: `已保存角色覆写：${key}` });
        } catch (err) {
          setState({ routingBusy: false });
          setNotice({ level: "error", text: `保存角色覆写失败：${errorMessageOf(err)}` });
        }
      },
      async removeRoleOverride(memberKey) {
        setState({ routingBusy: true });
        try {
          const res = await rpc.call("router.routing.set", {
            patch: { routing: { agents: { [memberKey]: null } } }
          });
          if (!res?.ok) throw new Error(res?.error || "移除角色覆写失败");
          setState({ routingBusy: false, config: res.config || state.config });
          setNotice({ level: "success", text: `已移除角色覆写：${memberKey}` });
        } catch (err) {
          setState({ routingBusy: false });
          setNotice({ level: "error", text: `移除失败：${errorMessageOf(err)}` });
        }
      },
      // ── SkillOpt ───────────────────────────────────────────────────────────
      async runSkillOptHarvest() {
        setState({ skillOptBusy: true });
        try {
          const report = await rpc.call("router.skilloptHarvest", {
            windowDays: 7,
            minTriggers: 3,
            maxTargets: 3
          });
          setState({
            skillOptBusy: false,
            lastHarvestReport: report
          });
          const regCount = report?.diagnostics?.regressionAlerts?.length ?? 0;
          const p2Count = report?.diagnostics?.modelMismatchSuggestions?.length ?? 0;
          const p3Count = report?.diagnostics?.selectedTargets?.length ?? 0;
          setNotice({
            level: regCount > 0 ? "warning" : "success",
            text: `$0 诊断完成：有效会话 ${report?.validSessions ?? 0}，P1 回归 ${regCount}，P2 升轨 ${p2Count}，P3 缺陷 ${p3Count}`
          });
          await controller.bootstrap();
        } catch (err) {
          setState({ skillOptBusy: false });
          setNotice({ level: "error", text: `$0 诊断失败：${errorMessageOf(err)}` });
        }
      },
      async selectProposal(proposalId, runId) {
        setState({
          selectedProposalId: proposalId,
          proposalDetailLoading: true,
          proposalDetailError: null,
          unmanagedAdoptHintSkill: null
        });
        try {
          const target = state.proposals.find((p) => p.proposalId === proposalId);
          const res = await rpc.call("router.skillopt", {
            action: "get_proposal",
            proposalId,
            runId: runId || target?.runId || ""
          });
          if (!res?.ok || !res.proposal) throw new Error(res?.error || `无法加载提案 ${proposalId}`);
          setState({
            proposalDetailLoading: false,
            activeProposalDetail: res.proposal
          });
        } catch (err) {
          setState({
            proposalDetailLoading: false,
            proposalDetailError: errorMessageOf(err)
          });
        }
      },
      async adoptProposal(proposalId, runId, scope) {
        setState({ skillOptBusy: true, unmanagedAdoptHintSkill: null });
        try {
          const res = await rpc.call("router.skilloptApply", {
            action: "adopt",
            proposalId,
            runId: runId || "",
            ...scope ? { scope } : {}
          });
          setState({ skillOptBusy: false });
          if (!res?.ok) {
            if (res?.code === "UNMANAGED_SKILL_GLOBAL_FORBIDDEN") {
              const targetName = state.activeProposalDetail?.targetName || "";
              setState({ unmanagedAdoptHintSkill: targetName || null });
            }
            setNotice({
              level: "error",
              text: `采纳被护栏阻止（${res?.code || "ADOPT_FAILED"}）：${res?.error || "未知错误"}`
            });
            return;
          }
          setNotice({
            level: "success",
            text: `提案已采纳落盘（${res.mode || "overlay"}）`,
            detail: res.targetPath || void 0
          });
          await controller.bootstrap();
        } catch (err) {
          setState({ skillOptBusy: false });
          setNotice({ level: "error", text: `采纳请求异常：${errorMessageOf(err)}` });
        }
      },
      async rejectProposal(proposalId, runId) {
        setState({ skillOptBusy: true });
        try {
          const res = await rpc.call("router.skilloptApply", {
            action: "reject",
            proposalId,
            runId: runId || ""
          });
          setState({ skillOptBusy: false });
          if (!res?.ok) throw new Error(res?.error || "驳回提案失败");
          setNotice({ level: "info", text: `已驳回提案 ${proposalId}` });
          await controller.bootstrap();
        } catch (err) {
          setState({ skillOptBusy: false });
          setNotice({ level: "error", text: `驳回失败：${errorMessageOf(err)}` });
        }
      },
      async rollbackProposal(proposalId, runId, force = false) {
        setState({ skillOptBusy: true });
        try {
          const res = await rpc.call("router.skilloptApply", {
            action: "rollback",
            proposalId,
            runId: runId || "",
            force
          });
          setState({ skillOptBusy: false });
          if (!res?.ok) {
            if (res?.code === "TARGET_MODIFIED_SINCE_ADOPT" && !force) {
              setState({
                forceRollback: {
                  runId: res.runId || runId || "",
                  proposalId: res.proposalId || proposalId,
                  targetPath: res.targetPath || "",
                  expectedSha256: res.expectedSha256,
                  actualSha256: res.actualSha256,
                  diff: res.diff || "",
                  reason: res.error || "目标文件在采纳后被手工修改，需审阅 Diff 后二次确认强制回滚。"
                }
              });
              setNotice({
                level: "warning",
                text: "检测到目标文件在采纳后存在手工修改（TARGET_MODIFIED_SINCE_ADOPT），已阻断自动覆盖；请审阅下方 Diff 后决定是否强制回滚。"
              });
              return;
            }
            setNotice({
              level: "error",
              text: `回滚失败（${res?.code || "ROLLBACK_FAILED"}）：${res?.error || "未知错误"}`
            });
            return;
          }
          setState({ forceRollback: null });
          setNotice({
            level: "success",
            text: force ? `已强制回滚并恢复基线：${proposalId}` : `已无损回滚并恢复基线：${proposalId}`,
            detail: res.targetPath || void 0
          });
          await controller.bootstrap();
        } catch (err) {
          setState({ skillOptBusy: false });
          setNotice({ level: "error", text: `回滚请求异常：${errorMessageOf(err)}` });
        }
      },
      cancelForceRollback() {
        setState({ forceRollback: null });
      },
      async checkDrift() {
        setState({ skillOptBusy: true });
        try {
          const res = await rpc.call("router.skilloptApply", { action: "check_drift" });
          setState({
            skillOptBusy: false,
            drifts: Array.isArray(res.drifts) ? res.drifts : []
          });
          setNotice({
            level: (res.driftCount ?? 0) > 0 ? "warning" : "success",
            text: (res.driftCount ?? 0) > 0 ? `检测到 ${res.driftCount} 项上游或本地漂移` : "所有活跃 SkillOpt 覆盖均与基线一致，无漂移。"
          });
        } catch (err) {
          setState({ skillOptBusy: false });
          setNotice({ level: "error", text: `漂移检查失败：${errorMessageOf(err)}` });
        }
      },
      async launchSkillOptReview(targetKey) {
        const cmd = targetKey ? `/skillopt-review 请优先分析目标 ${targetKey} 的失败证据并生成 Gate 1-3 提案` : "/skillopt-review";
        if (!isQuickDispatchAllowed(state.status)) {
          await controller.copyText(cmd, "远端工作区不支持一键启动，已复制 /skillopt-review 命令，请在对话中粘贴执行。");
          return;
        }
        setState({ skillOptBusy: true });
        try {
          const defaultTrack = state.config?.routing?.tracks?.deep || state.config?.routing?.tracks?.balanced;
          const res = await rpc.call(
            "router.quickDispatch",
            {
              roleKey: "builtin/reviewer",
              agentKey: "builtin/reviewer",
              taskTitle: "SkillOpt 进化审查",
              taskDescription: cmd,
              track: "deep",
              agent: defaultTrack?.agent || "claude",
              model: defaultTrack?.model || "auto",
              effort: defaultTrack?.effort || "auto",
              workspaceIsolation: "current"
            }
          );
          setState({ skillOptBusy: false });
          if (!res?.ok) {
            setNotice({
              level: "error",
              text: `拉起 /skillopt-review 失败：${res?.error || res?.code || "未知错误"}`,
              copyText: cmd,
              copyLabel: "复制命令"
            });
            return;
          }
          setNotice({
            level: "success",
            text: "已在本机拉起 /skillopt-review 审查会话。",
            detail: res.dispatch?.focusHint || void 0
          });
        } catch (err) {
          setState({ skillOptBusy: false });
          setNotice({
            level: "error",
            text: `拉起 /skillopt-review 异常：${errorMessageOf(err)}`,
            copyText: cmd,
            copyLabel: "复制命令"
          });
        }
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
                  ...state.status.migrationState || { schemaVersion: 4 },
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
            text: overwriteConflicts ? "已完成冲突备份覆写并重新投影 3 个捆绑技能。" : "已完成技能同步检查与投影更新。"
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
            unmanagedAdoptHintSkill: null,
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
      // ── Status ─────────────────────────────────────────────────────────────
      async refreshStatus() {
        setState({ statusBusy: true });
        try {
          const snap = await rpc.call("router.statusRefresh", {});
          setState({
            statusBusy: false,
            status: snap,
            attentionSnapshot: snap.attentionSnapshot || state.attentionSnapshot,
            drifts: Array.isArray(snap.skilloptSummary?.drifts) ? snap.skilloptSummary.drifts : state.drifts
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
      }
    };
    return controller;
  }

  // plugins/team-agent-router/src/panel-web/components/ConfirmDispatchDrawer.tsx
  function ConfirmDispatchDrawer({
    draft,
    agentCatalog,
    quickDispatchAllowed,
    onUpdate,
    onClose,
    onSubmit
  }) {
    if (!draft.open) return null;
    const agents = agentCatalog?.agents || [];
    const selectedAgent = agents.find((a) => a.id === draft.agent);
    const models = selectedAgent?.models || [];
    const selectedModel = models.find((m) => m.id === draft.model || m.resolvedModel === draft.model);
    const regularEfforts = selectedModel?.efforts || [];
    const chatEfforts = selectedModel?.chatEfforts || [];
    const isDsh = draft.agent === "dsh";
    const selectedIsChatEffort = chatEfforts.some((e) => e.value === draft.effort);
    return /* @__PURE__ */ h("div", { className: "tar-drawer-backdrop", "data-testid": "confirm-dispatch-drawer", role: "dialog", "aria-modal": "true" }, /* @__PURE__ */ h("div", { className: "tar-drawer" }, /* @__PURE__ */ h("div", { className: "tar-drawer-header" }, /* @__PURE__ */ h("div", { className: "tar-col", style: { gap: "2px" } }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "Confirm Dispatch · 独立专业会话"), /* @__PURE__ */ h("span", { className: "tar-muted tar-small" }, "角色：", draft.roleName, "（", /* @__PURE__ */ h("span", { className: "tar-mono" }, draft.roleKey), "）")), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-sm is-ghost",
        "data-testid": "confirm-drawer-close",
        onClick: onClose
      },
      "关闭"
    )), /* @__PURE__ */ h("div", { className: "tar-drawer-body" }, /* @__PURE__ */ h("div", { className: "tar-banner is-info" }, /* @__PURE__ */ h("span", { className: "tar-banner-title" }, "非编排独立会话提示"), /* @__PURE__ */ h("span", null, "本机 Confirm Dispatch 通过本机 Orca CLI 直接拉起并聚焦独立会话（不会冒充 Coordinator 发起受监管 Orchestration Run）。")), !quickDispatchAllowed ? /* @__PURE__ */ h("div", { className: "tar-banner is-degraded", "data-testid": "confirm-drawer-remote-blocked" }, /* @__PURE__ */ h("span", { className: "tar-banner-title" }, "非本机工作区已硬禁（Q4=B）"), /* @__PURE__ */ h("span", null, "请在本机 Coordinator 对话中运行 /team-router 或 tar_plan_team 进行编排。")) : null, /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "任务标题（可选）"), /* @__PURE__ */ h(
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
    )), /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "Agent"), /* @__PURE__ */ h(
      "select",
      {
        className: "tar-select",
        "data-testid": "confirm-agent",
        value: draft.agent,
        onChange: (e) => {
          const nextAgent = e.target.value;
          const nextInfo = agents.find((a) => a.id === nextAgent);
          const defModel = nextInfo?.models?.find((m) => m.isDefault) || nextInfo?.models?.[0];
          onUpdate({
            agent: nextAgent,
            model: defModel?.id || "auto",
            effort: defModel?.defaultEffort || "auto",
            surface: nextAgent === "dsh" ? "chat" : draft.surface
          });
        }
      },
      agents.length === 0 ? /* @__PURE__ */ h("option", { value: draft.agent }, draft.agent) : agents.map((a) => /* @__PURE__ */ h("option", { key: a.id, value: a.id }, a.name, " (", a.id, ")", a.available ? "" : ` [不可用: ${a.unavailableReason || "unavailable"}]`))
    ))), /* @__PURE__ */ h("div", { className: "tar-grid-2" }, /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "Model"), /* @__PURE__ */ h(
      "select",
      {
        className: "tar-select",
        "data-testid": "confirm-model",
        value: draft.model,
        onChange: (e) => onUpdate({ model: e.target.value })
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
      /* @__PURE__ */ h("option", { value: "auto" }, "auto（按保真规则自动）"),
      /* @__PURE__ */ h("option", { value: "chat" }, "chat（全保真 Chat 面）"),
      /* @__PURE__ */ h("option", { value: "terminal" }, "terminal（终端面）")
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
    ))), isDsh || selectedIsChatEffort ? /* @__PURE__ */ h("div", { className: "tar-banner is-info", "data-testid": "confirm-surface-hint" }, /* @__PURE__ */ h("span", null, isDsh ? "提示：dsh 仅在 Chat 面支持 --model / --effort，本机派发将自动补齐 --surface chat 保真执行。" : "提示：所选 Effort 属于 chatEfforts（仅 Chat 面有效），本机派发将自动补齐 --surface chat。")) : null, draft.error ? /* @__PURE__ */ h("div", { className: "tar-banner is-error", role: "alert", "data-testid": "confirm-drawer-error" }, /* @__PURE__ */ h("span", { className: "tar-banner-title" }, "派发未完成"), /* @__PURE__ */ h("span", null, draft.error)) : null, draft.fidelityAdjustments.length > 0 ? /* @__PURE__ */ h("div", { className: "tar-banner is-warning" }, /* @__PURE__ */ h("span", { className: "tar-banner-title" }, "保真调整记录"), draft.fidelityAdjustments.map((adj, idx) => /* @__PURE__ */ h("span", { key: idx, className: "tar-small" }, adj.field, ": ", adj.requested, " → ", adj.effective, "（", adj.actionHint || adj.reason, "）"))) : null), /* @__PURE__ */ h("div", { className: "tar-drawer-footer" }, /* @__PURE__ */ h("button", { type: "button", className: "tar-btn is-outline", onClick: onClose }, "取消"), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-primary is-lg",
        "data-testid": "confirm-dispatch-submit",
        disabled: !quickDispatchAllowed || draft.submitting,
        onClick: onSubmit
      },
      draft.submitting ? "正在启动…" : "确认启动会话"
    ))));
  }

  // plugins/team-agent-router/src/panel-web/views/RosterView.tsx
  var LAYER_FILTERS = [
    { id: "all", label: "全部分层" },
    { id: "L0", label: "L0 内置" },
    { id: "L1", label: "L1 导入" },
    { id: "L2", label: "L2 全局覆写" },
    { id: "L3", label: "L3 工作区" }
  ];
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
    return /* @__PURE__ */ h("div", { className: "tar-section", "data-testid": "view-roster" }, !quickAllowed && state.status ? /* @__PURE__ */ h("div", { className: "tar-banner is-degraded", role: "status", "data-testid": "remote-degraded-banner" }, /* @__PURE__ */ h("span", { className: "tar-banner-title" }, "非本机工作区降级（Q4=B · ", envCap?.hostKind || state.status.focusedWorkspace?.hostId || "remote", "）"), /* @__PURE__ */ h("span", null, "面板 Quick Dispatch 与 Confirm Dispatch 在非本机工作区已硬禁。请在本机 Coordinator 对话中运行", " ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "/team-router"), " 或调用 ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "tar_plan_team"), "，再配合 ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "orca orchestration --on …"), " 执行受监管编排。"), envCap?.degradedCapabilities && envCap.degradedCapabilities.length > 0 ? /* @__PURE__ */ h("span", { className: "tar-small" }, "受限能力：", envCap.degradedCapabilities.join(" · ")) : null) : null, /* @__PURE__ */ h("div", { className: "tar-card tar-card-compact" }, /* @__PURE__ */ h("div", { className: "tar-row" }, /* @__PURE__ */ h(
      "input",
      {
        type: "text",
        className: "tar-input",
        style: { flex: "1 1 160px" },
        "data-testid": "roster-search-input",
        placeholder: "搜索角色（支持中文 / 拼音关键字 / 英文 slug）",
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
        className: "tar-btn is-sm is-primary",
        "data-testid": "roster-search-btn",
        disabled: state.rosterSearching,
        onClick: () => void controller.searchRoster()
      },
      state.rosterSearching ? "搜索中…" : "搜索"
    ), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-sm is-outline",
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
    ))), state.divisions.length > 0 ? /* @__PURE__ */ h("div", { className: "tar-row" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "命名空间 / 分工"), /* @__PURE__ */ h(
      "select",
      {
        className: "tar-select",
        style: { flex: "1 1 140px" },
        "data-testid": "roster-division-select",
        value: state.rosterDivisionFilter,
        onChange: (e) => {
          const nextDiv = e.target.value;
          void controller.searchRoster(state.rosterQuery, nextDiv);
        }
      },
      /* @__PURE__ */ h("option", { value: "all" }, "全部分工（共 ", state.totalCatalogMembers, " 角色）"),
      state.divisions.map((div) => /* @__PURE__ */ h("option", { key: div.name, value: div.name }, div.label, " (", div.name, ") · ", div.count))
    )) : null), state.rosterError ? /* @__PURE__ */ h("div", { className: "tar-state-box is-error", role: "alert", "data-testid": "roster-error-state" }, /* @__PURE__ */ h("strong", null, "角色检索失败"), /* @__PURE__ */ h("span", null, state.rosterError), /* @__PURE__ */ h("div", null, /* @__PURE__ */ h("button", { type: "button", className: "tar-btn is-sm is-outline", onClick: () => void controller.searchRoster() }, "重试检索"))) : filteredMembers.length === 0 ? /* @__PURE__ */ h("div", { className: "tar-state-box", "data-testid": "roster-empty-state" }, /* @__PURE__ */ h("span", null, "未找到匹配的角色，请尝试调整搜索词或分层筛选。")) : /* @__PURE__ */ h("div", { className: "tar-list", "data-testid": "roster-list" }, filteredMembers.map((member) => {
      const layer = inferMemberLayer(member);
      const isSelected = selectedMember?.key === member.key;
      return /* @__PURE__ */ h(
        "div",
        {
          key: member.key,
          className: `tar-list-item${isSelected ? " is-selected" : ""}`,
          "data-testid": `roster-item-${member.key}`,
          onClick: () => void controller.selectRole(member.key)
        },
        /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "6px" } }, /* @__PURE__ */ h("strong", null, member.name), /* @__PURE__ */ h("span", { className: "tar-badge is-info" }, layer), /* @__PURE__ */ h("span", { className: "tar-badge" }, member.division)), /* @__PURE__ */ h("span", { className: "tar-badge" }, member.recommendedTrack, " · ", member.recommendedAgent)),
        /* @__PURE__ */ h("span", { className: "tar-muted tar-small" }, member.description || member.key),
        /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "5px" } }, /* @__PURE__ */ h("span", { className: "tar-mono tar-muted" }, member.key), /* @__PURE__ */ h("span", { className: "tar-badge" }, member.recommendedModel || "auto", " / ", member.recommendedEffort || "auto"), /* @__PURE__ */ h("span", { className: "tar-badge" }, member.writeTools ? "写任务" : "只读顾问", " · ", member.workspaceIsolation || member.worktreeMode), member.availabilityWarning ? /* @__PURE__ */ h("span", { className: "tar-badge is-warning" }, member.availabilityWarning) : null)
      );
    })), selectedMember ? /* @__PURE__ */ h("div", { className: "tar-card", "data-testid": "roster-detail-card" }, /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("div", { className: "tar-col", style: { gap: "2px" } }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, selectedMember.name, "（", /* @__PURE__ */ h("span", { className: "tar-mono" }, selectedMember.key), "）"), /* @__PURE__ */ h("span", { className: "tar-muted tar-small" }, "独立单会话入口 · 推荐：", selectedMember.recommendedTrack, " → ", selectedMember.recommendedAgent, " /", " ", selectedMember.recommendedModel || "auto", " (", selectedMember.recommendedEffort || "auto", ")")), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-sm is-outline",
        "data-testid": "roster-preview-btn",
        onClick: () => void controller.selectRole(selectedMember.key)
      },
      "预览提示词"
    )), state.personaLoading ? /* @__PURE__ */ h("div", { className: "tar-state-box", "data-testid": "persona-loading" }, /* @__PURE__ */ h("span", null, "正在读取角色提示词…")) : state.personaError ? /* @__PURE__ */ h("div", { className: "tar-banner is-error", "data-testid": "persona-error" }, /* @__PURE__ */ h("span", null, "读取角色提示词失败：", state.personaError)) : state.personaMarkdown ? /* @__PURE__ */ h("pre", { className: "tar-code-block", "data-testid": "persona-preview" }, state.personaMarkdown) : null, /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "本机快速启动任务描述（独立非编排专业会话）"), /* @__PURE__ */ h(
      "textarea",
      {
        className: "tar-textarea",
        "data-testid": "quick-dispatch-input",
        placeholder: quickAllowed ? `给「${selectedMember.name}」的简要任务描述…` : "非本机工作区已禁用直接派发（Q4=B）",
        disabled: !quickAllowed,
        value: state.quickTaskInput,
        onInput: (e) => controller.setState({ quickTaskInput: e.target.value })
      }
    )), /* @__PURE__ */ h("div", { className: "tar-row" }, /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-primary",
        "data-testid": "quick-dispatch-btn",
        disabled: !quickAllowed || state.quickDispatching,
        title: quickAllowed ? "使用推荐四元组直接在本机启动独立会话" : "非本机工作区禁用（Q4=B）",
        onClick: () => void controller.runQuickDispatch(selectedMember)
      },
      state.quickDispatching ? "启动中…" : "1-Click Quick Dispatch"
    ), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-outline",
        "data-testid": "confirm-dispatch-open-btn",
        disabled: !quickAllowed,
        title: quickAllowed ? "打开抽屉自定义提示词/Agent/Model/Effort/Surface/Isolation" : "非本机工作区禁用（Q4=B）",
        onClick: () => controller.openConfirmDrawer(selectedMember)
      },
      "Confirm Dispatch…"
    ))) : null, /* @__PURE__ */ h("div", { className: "tar-card", "data-testid": "prompt-sources-card" }, /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "L1 外部提示词源（", sources.length, "）"), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-sm is-outline",
        "data-testid": "source-import-toggle-btn",
        onClick: () => controller.setState({ sourceImportOpen: !state.sourceImportOpen })
      },
      state.sourceImportOpen ? "收起导入" : "+ 导入提示词源"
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
      /* @__PURE__ */ h("option", { value: "link" }, "link（实时软引用，不改源目录）"),
      /* @__PURE__ */ h("option", { value: "snapshot" }, "snapshot（快照复制到 dataDir）")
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
        className: "tar-btn is-sm is-primary",
        "data-testid": "source-import-submit",
        disabled: state.sourceBusy,
        onClick: () => void controller.importPromptSource()
      },
      state.sourceBusy ? "导入中…" : "确认导入"
    ))) : null, sources.length === 0 ? /* @__PURE__ */ h("span", { className: "tar-muted tar-small" }, "当前仅启用 L0 内置角色；可导入外部提示词包作为 L1 层。") : /* @__PURE__ */ h("div", { className: "tar-list" }, sources.map((src) => /* @__PURE__ */ h("div", { key: src.id, className: "tar-card tar-card-compact", "data-testid": `prompt-source-${src.id}` }, /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "6px" } }, /* @__PURE__ */ h("strong", null, src.label || src.namespace || src.id), /* @__PURE__ */ h("span", { className: `tar-badge ${src.enabled ? "is-success" : "is-warning"}` }, src.enabled ? "已启用" : "已停用"), /* @__PURE__ */ h("span", { className: "tar-badge" }, src.mode)), /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "4px" } }, /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-sm is-outline",
        "data-testid": `source-toggle-${src.id}`,
        disabled: state.sourceBusy,
        onClick: () => void controller.togglePromptSource(src.id, !src.enabled)
      },
      src.enabled ? "停用" : "启用"
    ), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-sm is-ghost",
        "data-testid": `source-remove-${src.id}`,
        disabled: state.sourceBusy,
        onClick: () => void controller.removePromptSource(src.id)
      },
      "删除"
    ))), src.path ? /* @__PURE__ */ h("span", { className: "tar-mono tar-muted" }, src.path) : null)))), /* @__PURE__ */ h(
      ConfirmDispatchDrawer,
      {
        draft: state.confirmDrawer,
        agentCatalog: state.agentCatalog,
        quickDispatchAllowed: quickAllowed,
        onUpdate: (patch) => controller.updateConfirmDrawer(patch),
        onClose: () => controller.closeConfirmDrawer(),
        onSubmit: () => void controller.submitConfirmDispatch()
      }
    ));
  }

  // plugins/team-agent-router/src/panel-web/views/RoutingView.tsx
  var TRACK_DESCRIPTIONS = [
    { key: "deep", title: "Deep 深度轨", subtitle: "架构设计、疑难诊断与高风险审查" },
    { key: "balanced", title: "Balanced 均衡轨", subtitle: "常规评审、规格拆解与中等复杂度任务" },
    { key: "execution", title: "Execution 执行轨", subtitle: "高频实现、测试补齐与并行写任务" }
  ];
  function findAgentInfo(agents, agentId) {
    return agents.find((a) => a.id === agentId);
  }
  function RoutingView({ state, controller }) {
    const agents = state.agentCatalog?.agents || [];
    const tracks = state.routingTracksDraft || state.config?.routing?.tracks || null;
    const divisionOverrides = Object.entries(state.config?.routing?.divisions || {});
    const roleOverrides = Object.entries(state.config?.routing?.agents || {});
    const hasDsh = agents.some((a) => a.id === "dsh");
    const chatEffortAgents = agents.filter((a) => a.models.some((m) => (m.chatEfforts?.length || 0) > 0));
    const antigravityInfo = agents.find((a) => a.id === "antigravity");
    return /* @__PURE__ */ h("div", { className: "tar-section", "data-testid": "view-routing" }, /* @__PURE__ */ h("div", { className: "tar-card tar-card-compact" }, /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("div", { className: "tar-col", style: { gap: "2px" } }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "本机 Orca 模型目录探针"), /* @__PURE__ */ h("span", { className: "tar-muted tar-small" }, "来源：", state.agentCatalog?.source || "未探测", " · 发现 ", agents.length, " 个 Agent", state.agentCatalog?.probedAt ? ` · ${new Date(state.agentCatalog.probedAt).toLocaleTimeString()}` : "")), /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "6px" } }, /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-sm is-outline",
        "data-testid": "routing-probe-btn",
        disabled: state.routingBusy,
        onClick: () => void controller.probeAgents()
      },
      state.routingBusy ? "探测中…" : "实时探针"
    ), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-sm is-primary",
        "data-testid": "routing-auto-recommend-btn",
        disabled: state.routingBusy,
        onClick: () => void controller.autoRecommendTracks()
      },
      "智能推荐三轨"
    ))), /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "5px" } }, agents.map((a) => /* @__PURE__ */ h(
      "span",
      {
        key: a.id,
        className: `tar-badge ${a.available ? "is-success" : "is-warning"}`,
        title: a.unavailableReason || `${a.models.length} models`
      },
      a.name,
      " (",
      a.id,
      ") ",
      a.available ? `· ${a.models.length} 模型` : `· 不可用(${a.unavailableReason || "off"})`
    ))), /* @__PURE__ */ h("div", { className: "tar-banner is-info", "data-testid": "routing-surface-constraints" }, /* @__PURE__ */ h("span", { className: "tar-banner-title" }, "Surface 保真约束（Q3=B）"), /* @__PURE__ */ h("span", { className: "tar-small" }, "• ", /* @__PURE__ */ h("strong", null, "chatEfforts"), "（如 Claude ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "ultracode"), chatEffortAgents.length > 0 ? `，已探测：${chatEffortAgents.map((a) => a.id).join(", ")}` : "", "）：仅 Chat 面支持；受监管 ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "worker-start"), " 自动降档至跨面最高档并写入", " ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "fidelityAdjustments[]"), "，本机 Quick Dispatch 自动补", " ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "--surface chat"), "。"), /* @__PURE__ */ h("span", { className: "tar-small" }, "• ", /* @__PURE__ */ h("strong", null, "dsh"), hasDsh ? "（本机已探测）" : "", "：", /* @__PURE__ */ h("code", { className: "tar-mono" }, "--model"), " /", " ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "--effort"), " 仅 Chat 面生效；", /* @__PURE__ */ h("code", { className: "tar-mono" }, "worker-start"), " ", "主动剥离并提示，本机 Quick Dispatch 全保真启动。"), antigravityInfo ? /* @__PURE__ */ h("span", { className: "tar-small" }, "• ", /* @__PURE__ */ h("strong", null, "antigravity"), "：若模型 ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "effortsKnown=false"), " 将自动省略", " ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "--effort"), "。") : null)), tracks ? /* @__PURE__ */ h("div", { className: "tar-card", "data-testid": "routing-tracks-card" }, /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "三轨默认路由（deep / balanced / execution）"), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-sm is-primary",
        "data-testid": "routing-save-tracks-btn",
        disabled: state.routingBusy,
        onClick: () => void controller.saveTracks()
      },
      "保存三轨配置"
    )), /* @__PURE__ */ h("div", { className: "tar-col" }, TRACK_DESCRIPTIONS.map(({ key, title, subtitle }) => {
      const cfg = tracks[key];
      const agentInfo = findAgentInfo(agents, cfg.agent);
      const models = agentInfo?.models || [];
      const modelInfo = models.find((m) => m.id === cfg.model || m.resolvedModel === cfg.model);
      const efforts = modelInfo?.efforts || [];
      const chatEfforts = modelInfo?.chatEfforts || [];
      return /* @__PURE__ */ h("div", { key, className: "tar-card tar-card-compact", "data-testid": `track-card-${key}` }, /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("strong", null, title), /* @__PURE__ */ h("span", { className: "tar-muted tar-small" }, subtitle)), /* @__PURE__ */ h("div", { className: "tar-grid-2" }, /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "Agent"), /* @__PURE__ */ h(
        "select",
        {
          className: "tar-select",
          "data-testid": `track-${key}-agent`,
          value: cfg.agent,
          onChange: (e) => {
            const nextAgent = e.target.value;
            const nextInfo = findAgentInfo(agents, nextAgent);
            const defModel = nextInfo?.models?.find((m) => m.isDefault) || nextInfo?.models?.[0];
            controller.updateTrackDraft(key, {
              agent: nextAgent,
              model: defModel?.id || "auto",
              effort: defModel?.defaultEffort || "auto"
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
        models.map((m) => /* @__PURE__ */ h("option", { key: m.id, value: m.id }, m.label)),
        cfg.model && cfg.model !== "auto" && !models.some((m) => m.id === cfg.model) ? /* @__PURE__ */ h("option", { value: cfg.model }, cfg.model) : null
      ))), /* @__PURE__ */ h("div", { className: "tar-grid-2" }, /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "Effort"), /* @__PURE__ */ h(
        "select",
        {
          className: "tar-select",
          "data-testid": `track-${key}-effort`,
          value: cfg.effort,
          onChange: (e) => controller.updateTrackDraft(key, { effort: e.target.value })
        },
        /* @__PURE__ */ h("option", { value: "auto" }, "auto"),
        efforts.map((ef) => /* @__PURE__ */ h("option", { key: ef.value, value: ef.value }, ef.label, " (", ef.value, ")")),
        chatEfforts.map((ce) => /* @__PURE__ */ h("option", { key: `chat:${ce.value}`, value: ce.value }, ce.label, " (", ce.value, " · Chat-only)")),
        cfg.effort && cfg.effort !== "auto" && !efforts.some((ef) => ef.value === cfg.effort) && !chatEfforts.some((ce) => ce.value === cfg.effort) ? /* @__PURE__ */ h("option", { value: cfg.effort }, cfg.effort) : null
      )), /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "Workspace Isolation"), /* @__PURE__ */ h(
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
      ))), cfg.agent === "dsh" ? /* @__PURE__ */ h("span", { className: "tar-muted tar-small" }, "注：dsh 仅 Chat 面生效 model/effort；worker-start 将自动剥离（Q3=B）。") : null);
    }))) : /* @__PURE__ */ h("div", { className: "tar-state-box" }, "暂无三轨路由配置数据。"), /* @__PURE__ */ h("div", { className: "tar-card", "data-testid": "routing-divisions-card" }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "分工级轨道覆写（", divisionOverrides.length, "）"), /* @__PURE__ */ h("div", { className: "tar-row" }, /* @__PURE__ */ h(
      "input",
      {
        type: "text",
        className: "tar-input",
        style: { flex: "1 1 120px" },
        "data-testid": "division-override-name",
        placeholder: "分工名，如 engineering / testing",
        value: state.divisionDraftName,
        onInput: (e) => controller.setState({ divisionDraftName: e.target.value })
      }
    ), /* @__PURE__ */ h(
      "select",
      {
        className: "tar-select",
        style: { width: "110px" },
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
        className: "tar-btn is-sm is-outline",
        "data-testid": "division-override-save",
        disabled: state.routingBusy,
        onClick: () => void controller.saveDivisionOverride()
      },
      "保存"
    )), divisionOverrides.length > 0 ? /* @__PURE__ */ h("div", { className: "tar-list" }, divisionOverrides.map(([divName, track]) => /* @__PURE__ */ h("div", { key: divName, className: "tar-row-between" }, /* @__PURE__ */ h("span", { className: "tar-mono" }, divName, " → ", /* @__PURE__ */ h("strong", null, track)), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-sm is-ghost",
        onClick: () => void controller.removeDivisionOverride(divName)
      },
      "移除"
    )))) : /* @__PURE__ */ h("span", { className: "tar-muted tar-small" }, "未配置分工覆写，按角色属性自动映射轨道。")), /* @__PURE__ */ h("div", { className: "tar-card", "data-testid": "routing-role-overrides-card" }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "角色级覆写（", roleOverrides.length, "）"), /* @__PURE__ */ h("div", { className: "tar-grid-2" }, /* @__PURE__ */ h("div", { className: "tar-field" }, /* @__PURE__ */ h("label", { className: "tar-label" }, "角色 Key"), /* @__PURE__ */ h(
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
        className: "tar-btn is-sm is-primary",
        "data-testid": "role-override-save-btn",
        disabled: state.routingBusy,
        onClick: () => void controller.saveRoleOverride()
      },
      "保存角色覆写"
    )), roleOverrides.length > 0 ? /* @__PURE__ */ h("div", { className: "tar-list" }, roleOverrides.map(([key, ov]) => /* @__PURE__ */ h("div", { key, className: "tar-row-between", "data-testid": `role-override-row-${key}` }, /* @__PURE__ */ h("span", { className: "tar-mono tar-small" }, key, " → ", [ov.track, ov.agent, ov.model, ov.effort, ov.worktreeMode].filter(Boolean).join(" / ")), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-sm is-ghost",
        onClick: () => void controller.removeRoleOverride(key)
      },
      "移除"
    )))) : null));
  }

  // plugins/team-agent-router/src/panel-web/components/CoverageBanner.tsx
  function levelBadgeClass(level) {
    if (level === "full") return "tar-badge is-success";
    if (level === "partial") return "tar-badge is-info";
    if (level === "summary_only") return "tar-badge is-warning";
    return "tar-badge is-danger";
  }
  function CoverageBanner({
    coverageReport,
    lastHarvestAt,
    busy,
    onRunHarvest,
    onCheckDrift
  }) {
    const blindSpots = coverageReport?.explicitBlindSpots || [];
    return /* @__PURE__ */ h("div", { className: "tar-card tar-card-compact", "data-testid": "coverage-banner" }, /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("div", { className: "tar-col", style: { gap: "2px" } }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "SkillLens $0 观测覆盖率与盲区"), /* @__PURE__ */ h("span", { className: "tar-muted tar-small" }, "最近扫描：", lastHarvestAt ? lastHarvestAt.replace("T", " ").slice(0, 19) : "尚未执行")), /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "6px" } }, /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-sm is-outline",
        "data-testid": "skillopt-check-drift-btn",
        disabled: busy,
        onClick: onCheckDrift
      },
      "漂移检测"
    ), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-sm is-primary",
        "data-testid": "skillopt-harvest-btn",
        disabled: busy,
        onClick: onRunHarvest
      },
      busy ? "扫描中…" : "立即 $0 诊断"
    ))), coverageReport ? /* @__PURE__ */ h("div", { className: "tar-col", style: { gap: "6px" } }, /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "5px" } }, /* @__PURE__ */ h("span", { className: levelBadgeClass(coverageReport.orchestrationWorkers?.level) }, "编排 Worker: ", coverageReport.orchestrationWorkers?.level || "unavailable", " (", coverageReport.orchestrationWorkers?.scannedDispatches ?? 0, ")"), /* @__PURE__ */ h("span", { className: levelBadgeClass(coverageReport.localHookedTools?.level) }, "本机 Hook: ", coverageReport.localHookedTools?.level || "partial", " (", coverageReport.localHookedTools?.observedEvents ?? 0, ")"), /* @__PURE__ */ h("span", { className: levelBadgeClass(coverageReport.sessionTokenMetadata?.level) }, "Token 元数据: ", coverageReport.sessionTokenMetadata?.level || "partial", " (", coverageReport.sessionTokenMetadata?.scannedSessions ?? 0, ")"), /* @__PURE__ */ h("span", { className: levelBadgeClass(coverageReport.freeSessionsSummary?.level) }, "自由会话: ", coverageReport.freeSessionsSummary?.level || "summary_only")), blindSpots.length > 0 ? /* @__PURE__ */ h("div", { className: "tar-banner is-warning", "data-testid": "coverage-blindspots" }, /* @__PURE__ */ h("span", { className: "tar-banner-title" }, "显式观测盲区（", blindSpots.length, "）"), blindSpots.map((spot, idx) => /* @__PURE__ */ h("span", { key: idx, className: "tar-small" }, "• ", spot))) : null) : /* @__PURE__ */ h("span", { className: "tar-muted tar-small" }, "点击「立即 $0 诊断」以零 LLM 成本扫描 L1 编排 Worker、L2 本机 Hook 与 L3 会话元数据。"));
  }

  // plugins/team-agent-router/src/panel-web/diff.ts
  function parseUnifiedDiff(raw) {
    const text = typeof raw === "string" ? raw.replace(/\r\n/g, "\n") : "";
    if (!text.trim()) {
      return { lines: [], additions: 0, deletions: 0, hunks: 0, empty: true };
    }
    const rawLines = text.split("\n");
    const lines = [];
    let additions = 0;
    let deletions = 0;
    let hunks = 0;
    for (let i = 0; i < rawLines.length; i += 1) {
      const line = rawLines[i];
      if (i === rawLines.length - 1 && line === "") continue;
      if (line.startsWith("--- ") || line.startsWith("+++ ") || line.startsWith("diff --git ") || line.startsWith("index ")) {
        lines.push({ kind: "meta", prefix: "", text: line, lineNumber: i + 1 });
      } else if (line.startsWith("@@")) {
        hunks += 1;
        lines.push({ kind: "hunk", prefix: "@@", text: line, lineNumber: i + 1 });
      } else if (line.startsWith("+")) {
        additions += 1;
        lines.push({ kind: "add", prefix: "+", text: line.slice(1), lineNumber: i + 1 });
      } else if (line.startsWith("-")) {
        deletions += 1;
        lines.push({ kind: "del", prefix: "-", text: line.slice(1), lineNumber: i + 1 });
      } else {
        const hasLeadSpace = line.startsWith(" ");
        lines.push({
          kind: "context",
          prefix: hasLeadSpace ? " " : "",
          text: hasLeadSpace ? line.slice(1) : line,
          lineNumber: i + 1
        });
      }
    }
    return {
      lines,
      additions,
      deletions,
      hunks,
      empty: lines.length === 0
    };
  }

  // plugins/team-agent-router/src/panel-web/components/DiffViewer.tsx
  function DiffViewer({ diff, title = "Unified Diff", testId = "tar-diff-viewer" }) {
    const parsed = parseUnifiedDiff(diff);
    if (parsed.empty) {
      return /* @__PURE__ */ h("div", { className: "tar-state-box", "data-testid": testId }, /* @__PURE__ */ h("span", null, "暂无可展示的 Diff 内容。"));
    }
    return /* @__PURE__ */ h("div", { className: "tar-diff", "data-testid": testId }, /* @__PURE__ */ h("div", { className: "tar-diff-header" }, /* @__PURE__ */ h("span", null, title), /* @__PURE__ */ h("span", { className: "tar-mono" }, "+", parsed.additions, " / -", parsed.deletions, "（", parsed.hunks, " 块）")), /* @__PURE__ */ h("div", { className: "tar-diff-body", role: "region", "aria-label": title }, parsed.lines.map((line, idx) => /* @__PURE__ */ h(
      "div",
      {
        key: idx,
        className: `tar-diff-line is-${line.kind}`,
        "data-diff-kind": line.kind
      },
      /* @__PURE__ */ h("span", { className: "tar-diff-gutter" }, line.prefix),
      /* @__PURE__ */ h("span", null, line.text)
    ))));
  }

  // plugins/team-agent-router/src/panel-web/views/SkillOptView.tsx
  function fmtPct(v) {
    if (typeof v !== "number" || !Number.isFinite(v)) return "—";
    return `${Math.round(v * 100)}%`;
  }
  function fmtNum(v, digits = 2) {
    if (typeof v !== "number" || !Number.isFinite(v)) return "—";
    return v.toFixed(digits);
  }
  function ownershipLabel(proposal) {
    if (proposal.targetType === "prompt") {
      if (proposal.scope === "workspace" || proposal.mode === "l3-override") {
        return { label: "L3 工作区提示词覆写 (.tar/prompts/)", tone: "is-info" };
      }
      return { label: "L2 全局提示词覆写 (dataDir/prompts/overrides/)", tone: "is-info" };
    }
    const cat = proposal.ownershipCategory || "";
    if (cat === "deck-managed" || proposal.mode === "patch") {
      return { label: "只读 Patch 导出（保护非 TAR 技能）", tone: "is-warning" };
    }
    if (cat === "tar-managed" || cat === "tar-incubated") {
      return { label: "TAR 托管全局技能 (~/.agents/skills/ · 自动投影)", tone: "is-success" };
    }
    if (proposal.scope === "workspace") {
      return { label: "本机工作区技能覆写 (<ws>/.agents/skills/)", tone: "is-info" };
    }
    return { label: `技能提案（按 Q1=B 所有权护栏裁决 · ${proposal.assetClass || "auto"}）`, tone: "" };
  }
  function SkillOptView({ state, controller }) {
    const summary = state.status?.skilloptSummary;
    const regressions = state.lastHarvestReport?.diagnostics?.regressionAlerts || summary?.regressionAlerts || [];
    const mismatches = state.lastHarvestReport?.diagnostics?.modelMismatchSuggestions || summary?.modelMismatchSuggestions || [];
    const defects = state.lastHarvestReport?.diagnostics?.selectedTargets || summary?.selectedTargets || [];
    const coverageReport = state.lastHarvestReport?.coverageReport || summary?.coverageReport || state.attentionSnapshot?.coverageReport || null;
    const drifts = state.drifts.length > 0 ? state.drifts : summary?.drifts || [];
    const showLegacyNotice = Boolean(state.status?.migrationState?.showLegacyWeeklyAutomationNotice);
    const quickAllowed = isQuickDispatchAllowed(state.status);
    const filter = state.skillOptFilter;
    const filteredProposals = filter === "staged" ? state.proposals.filter((p) => p.status === "staged") : state.proposals;
    const activeProposal = state.activeProposalDetail;
    const evalJudge = activeProposal?.evalJudge;
    const filters = [
      { id: "all", label: "全部" },
      { id: "regressions", label: `P1 回归 (${regressions.length})` },
      { id: "staged", label: `待审 (${state.proposals.filter((p) => p.status === "staged").length})` },
      { id: "drift", label: `漂移 (${drifts.length})` }
    ];
    return /* @__PURE__ */ h("div", { className: "tar-section", "data-testid": "view-skillopt" }, showLegacyNotice ? /* @__PURE__ */ h("div", { className: "tar-banner is-warning", "data-testid": "legacy-weekly-automation-banner" }, /* @__PURE__ */ h("div", { className: "tar-banner-head" }, /* @__PURE__ */ h("span", { className: "tar-banner-title" }, "v0.4.0 升级提醒：清理旧版每周定时任务"), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-sm is-ghost",
        "data-testid": "dismiss-legacy-automation-btn",
        onClick: () => void controller.dismissMigrationNotice()
      },
      "不再提示"
    )), /* @__PURE__ */ h("span", { className: "tar-small" }, "v0.4.0 已切换为 Worker 后台节流 $0 增量采集并裁撤 Automation 权限；如您在 v0.3.0 创建过", " ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "team-agent-router:skillopt-weekly:*"), " 定时任务，请前往 Orca Settings → Automations 手动停用或删除。")) : null, /* @__PURE__ */ h(
      CoverageBanner,
      {
        coverageReport,
        lastHarvestAt: state.lastHarvestReport?.watermark?.lastRunAt || summary?.lastHarvestAt,
        busy: state.skillOptBusy,
        onRunHarvest: () => void controller.runSkillOptHarvest(),
        onCheckDrift: () => void controller.checkDrift()
      }
    ), /* @__PURE__ */ h("div", { className: "tar-pills", role: "group", "aria-label": "SkillOpt 筛选" }, filters.map((f) => /* @__PURE__ */ h(
      "button",
      {
        key: f.id,
        type: "button",
        className: `tar-pill${filter === f.id ? " is-active" : ""}`,
        "data-testid": `skillopt-filter-${f.id}`,
        onClick: () => controller.setState({ skillOptFilter: f.id })
      },
      f.label
    ))), (filter === "all" || filter === "regressions") && regressions.length > 0 ? /* @__PURE__ */ h("div", { className: "tar-col", "data-testid": "p1-regression-section" }, regressions.map((alert, idx) => /* @__PURE__ */ h(
      "div",
      {
        key: `${alert.proposalId || alert.targetKey}-${idx}`,
        className: "tar-card is-danger",
        "data-testid": `p1-regression-card-${alert.proposalId || idx}`
      },
      /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "6px" } }, /* @__PURE__ */ h("span", { className: "tar-badge is-danger" }, "P1 采纳后回归"), /* @__PURE__ */ h("strong", { className: "tar-mono" }, alert.targetKey)), alert.model ? /* @__PURE__ */ h("span", { className: "tar-badge" }, alert.model) : null),
      /* @__PURE__ */ h("table", { className: "tar-table" }, /* @__PURE__ */ h("thead", null, /* @__PURE__ */ h("tr", null, /* @__PURE__ */ h("th", null, "指标"), /* @__PURE__ */ h("th", null, "采纳前 (pre)"), /* @__PURE__ */ h("th", null, "采纳后 (post)"))), /* @__PURE__ */ h("tbody", null, /* @__PURE__ */ h("tr", null, /* @__PURE__ */ h("td", null, "观测分 S_obs"), /* @__PURE__ */ h("td", null, fmtNum(alert.preSObs ?? alert.baselineHealth)), /* @__PURE__ */ h("td", null, fmtNum(alert.postSObs ?? alert.currentHealth))), /* @__PURE__ */ h("tr", null, /* @__PURE__ */ h("td", null, "失败率"), /* @__PURE__ */ h("td", null, fmtPct(alert.preFailureRate)), /* @__PURE__ */ h("td", null, fmtPct(alert.postFailureRate ?? alert.failureRate))), /* @__PURE__ */ h("tr", null, /* @__PURE__ */ h("td", null, "边际 Token"), /* @__PURE__ */ h("td", null, alert.preAvgMarginalTokens != null ? Math.round(alert.preAvgMarginalTokens) : "—"), /* @__PURE__ */ h("td", null, alert.postAvgMarginalTokens != null ? Math.round(alert.postAvgMarginalTokens) : "—", typeof alert.tokenGrowthRatio === "number" ? ` (${alert.tokenGrowthRatio.toFixed(2)}x)` : "")), /* @__PURE__ */ h("tr", null, /* @__PURE__ */ h("td", null, "有效样本"), /* @__PURE__ */ h("td", null, alert.preValidSessions ?? "—"), /* @__PURE__ */ h("td", null, alert.postValidSessions ?? alert.triggers ?? "—")))),
      /* @__PURE__ */ h("span", { className: "tar-small" }, alert.recommendation),
      alert.proposalId ? /* @__PURE__ */ h("div", { className: "tar-row" }, /* @__PURE__ */ h(
        "button",
        {
          type: "button",
          className: "tar-btn is-danger",
          "data-testid": `p1-rollback-btn-${alert.proposalId}`,
          disabled: state.skillOptBusy,
          onClick: () => void controller.rollbackProposal(alert.proposalId, alert.runId || "", false)
        },
        "一键无损回滚"
      )) : null
    ))) : null, state.forceRollback ? /* @__PURE__ */ h("div", { className: "tar-card is-warning", role: "alertdialog", "data-testid": "force-rollback-confirm-card" }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "目标文件已被手工修改（TARGET_MODIFIED_SINCE_ADOPT）"), /* @__PURE__ */ h("span", { className: "tar-small" }, state.forceRollback.reason), state.forceRollback.targetPath ? /* @__PURE__ */ h("span", { className: "tar-mono tar-small" }, "目标：", state.forceRollback.targetPath) : null, /* @__PURE__ */ h(
      DiffViewer,
      {
        diff: state.forceRollback.diff,
        title: "采纳版本 vs 当前手工修改 Diff",
        testId: "force-rollback-diff"
      }
    ), /* @__PURE__ */ h("div", { className: "tar-row" }, /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-danger",
        "data-testid": "force-rollback-confirm-btn",
        disabled: state.skillOptBusy,
        onClick: () => void controller.rollbackProposal(
          state.forceRollback.proposalId,
          state.forceRollback.runId,
          true
        )
      },
      "强制回滚（覆盖手工修改）"
    ), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-outline",
        "data-testid": "force-rollback-cancel-btn",
        onClick: () => controller.cancelForceRollback()
      },
      "取消保留手工修改"
    ))) : null, filter === "drift" || filter === "all" && drifts.length > 0 ? /* @__PURE__ */ h("div", { className: "tar-card", "data-testid": "skillopt-drift-section" }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "已采纳资产漂移检测（", drifts.length, "）"), drifts.length === 0 ? /* @__PURE__ */ h("span", { className: "tar-muted tar-small" }, "当前未检测到上游源码或本地手改漂移。") : /* @__PURE__ */ h("div", { className: "tar-list" }, drifts.map((d, idx) => /* @__PURE__ */ h("div", { key: `${d.proposalId || d.targetKey}-${idx}`, className: "tar-card tar-card-compact" }, /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("strong", { className: "tar-mono" }, d.targetKey || d.targetName), /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "4px" } }, d.upstreamDrifted ? /* @__PURE__ */ h("span", { className: "tar-badge is-warning" }, "上游漂移") : null, d.targetModifiedSinceAdopt ? /* @__PURE__ */ h("span", { className: "tar-badge is-danger" }, "本地已手改") : null)), /* @__PURE__ */ h("span", { className: "tar-muted tar-small" }, d.reason || d.targetPath), d.proposalId ? /* @__PURE__ */ h("div", null, /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-sm is-outline",
        disabled: state.skillOptBusy,
        onClick: () => void controller.rollbackProposal(d.proposalId, d.runId || "", false)
      },
      "检查并回滚"
    )) : null)))) : null, filter === "all" || filter === "staged" ? /* @__PURE__ */ h("div", { className: "tar-card", "data-testid": "skillopt-proposals-card" }, /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "SkillOpt 提案审阅（", filteredProposals.length, "）"), /* @__PURE__ */ h("span", { className: "tar-muted tar-small" }, "仅面板人工可采纳/回滚")), filteredProposals.length === 0 ? /* @__PURE__ */ h("div", { className: "tar-state-box", "data-testid": "proposals-empty-state" }, /* @__PURE__ */ h("span", null, "当前暂无待审 SkillOpt 提案。")) : /* @__PURE__ */ h("div", { className: "tar-list" }, filteredProposals.map((p) => {
      const isSel = p.proposalId === state.selectedProposalId;
      const statusTone = p.status === "staged" ? "is-warning" : p.status === "adopted" ? "is-success" : p.status === "rejected" ? "is-danger" : "";
      return /* @__PURE__ */ h(
        "div",
        {
          key: p.proposalId,
          className: `tar-list-item${isSel ? " is-selected" : ""}`,
          "data-testid": `proposal-item-${p.proposalId}`,
          onClick: () => void controller.selectProposal(p.proposalId, p.runId)
        },
        /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("strong", { className: "tar-mono" }, p.memberKey || p.targetName || p.proposalId), /* @__PURE__ */ h("span", { className: `tar-badge ${statusTone}` }, p.status)),
        /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "5px" } }, /* @__PURE__ */ h("span", { className: "tar-badge" }, p.targetType || "asset"), p.proposalKind ? /* @__PURE__ */ h("span", { className: "tar-badge" }, p.proposalKind) : null, p.evalJudge?.rubricVersion ? /* @__PURE__ */ h("span", { className: "tar-badge is-info" }, p.evalJudge.rubricVersion) : null)
      );
    })), state.proposalDetailLoading ? /* @__PURE__ */ h("div", { className: "tar-state-box", "data-testid": "proposal-detail-loading" }, /* @__PURE__ */ h("span", null, "正在加载提案 Diff 与 Gate 评审详情…")) : state.proposalDetailError ? /* @__PURE__ */ h("div", { className: "tar-state-box is-error", "data-testid": "proposal-detail-error" }, /* @__PURE__ */ h("strong", null, "加载提案详情失败"), /* @__PURE__ */ h("span", null, state.proposalDetailError)) : activeProposal ? /* @__PURE__ */ h("div", { className: "tar-col", "data-testid": "proposal-detail-panel" }, (() => {
      const own = ownershipLabel(activeProposal);
      return /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "6px" } }, /* @__PURE__ */ h("span", { className: `tar-badge ${own.tone}`, "data-testid": "proposal-ownership-badge" }, own.label), /* @__PURE__ */ h("span", { className: "tar-badge" }, "ID: ", activeProposal.proposalId));
    })(), evalJudge || activeProposal.gate ? /* @__PURE__ */ h("div", { className: "tar-card tar-card-compact", "data-testid": "proposal-gate-card" }, /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("strong", { className: "tar-small" }, "Gate 1–3 与 AB/BA 双盲评审", evalJudge?.rubricVersion ? ` (${evalJudge.rubricVersion})` : ""), activeProposal.gate ? /* @__PURE__ */ h("span", { className: `tar-badge ${activeProposal.gate.passed ? "is-success" : "is-danger"}` }, activeProposal.gate.passed ? "Gate 通过" : "Gate 未通过") : null), evalJudge?.baselineScores && evalJudge?.candidateScores ? /* @__PURE__ */ h("table", { className: "tar-table" }, /* @__PURE__ */ h("thead", null, /* @__PURE__ */ h("tr", null, /* @__PURE__ */ h("th", null, "评审维度"), /* @__PURE__ */ h("th", null, "基线"), /* @__PURE__ */ h("th", null, "候选"))), /* @__PURE__ */ h("tbody", null, Object.keys(evalJudge.candidateScores).map((dim) => /* @__PURE__ */ h("tr", { key: dim }, /* @__PURE__ */ h("td", { className: "tar-mono" }, dim), /* @__PURE__ */ h("td", null, evalJudge.baselineScores?.[dim] ?? "—"), /* @__PURE__ */ h("td", null, /* @__PURE__ */ h("strong", null, evalJudge.candidateScores?.[dim] ?? "—")))))) : null, /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "6px" } }, evalJudge?.abOrderWinner ? /* @__PURE__ */ h("span", { className: "tar-badge is-info" }, "AB 顺序胜者: ", evalJudge.abOrderWinner) : null, evalJudge?.baOrderWinner ? /* @__PURE__ */ h("span", { className: "tar-badge is-info" }, "BA 顺序胜者: ", evalJudge.baOrderWinner) : null), evalJudge?.summary ? /* @__PURE__ */ h("span", { className: "tar-muted tar-small" }, evalJudge.summary) : null) : null, /* @__PURE__ */ h(
      DiffViewer,
      {
        diff: activeProposal.diff,
        title: `${activeProposal.memberKey || activeProposal.targetName || activeProposal.proposalId} Diff`,
        testId: "proposal-diff-viewer"
      }
    ), state.unmanagedAdoptHintSkill ? /* @__PURE__ */ h("div", { className: "tar-banner is-warning", "data-testid": "unmanaged-adopt-hint" }, /* @__PURE__ */ h("span", null, "技能 ", /* @__PURE__ */ h("code", { className: "tar-mono" }, state.unmanagedAdoptHintSkill), " 尚未纳入 TAR 托管（Q1=B）。您可先显式纳入托管，或仅导出只读 Patch："), /* @__PURE__ */ h("div", { className: "tar-row" }, /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-sm is-primary",
        onClick: () => void controller.adoptSkillOwnership(state.unmanagedAdoptHintSkill)
      },
      "纳入 TAR 技能托管"
    ), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-sm is-outline",
        onClick: () => void controller.adoptProposal(activeProposal.proposalId, activeProposal.runId, "patch")
      },
      "改为导出只读 Patch"
    ))) : null, /* @__PURE__ */ h("div", { className: "tar-row" }, activeProposal.status === "staged" ? /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-primary",
        "data-testid": "proposal-adopt-btn",
        disabled: state.skillOptBusy,
        onClick: () => void controller.adoptProposal(activeProposal.proposalId, activeProposal.runId)
      },
      "一键采纳 (Adopt)"
    ) : null, activeProposal.status === "staged" ? /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-outline",
        "data-testid": "proposal-reject-btn",
        disabled: state.skillOptBusy,
        onClick: () => void controller.rejectProposal(activeProposal.proposalId, activeProposal.runId)
      },
      "驳回 (Reject)"
    ) : null, activeProposal.status === "adopted" ? /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-danger",
        "data-testid": "proposal-rollback-btn",
        disabled: state.skillOptBusy,
        onClick: () => void controller.rollbackProposal(activeProposal.proposalId, activeProposal.runId, false)
      },
      "一键无损回滚"
    ) : null)) : null) : null, filter === "all" && mismatches.length > 0 ? /* @__PURE__ */ h("div", { className: "tar-card", "data-testid": "p2-mismatch-section" }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "P2 模型升轨建议（", mismatches.length, "）"), /* @__PURE__ */ h("div", { className: "tar-list" }, mismatches.map((item, idx) => /* @__PURE__ */ h("div", { key: `${item.targetKey}-${idx}`, className: "tar-card tar-card-compact", "data-testid": `p2-card-${idx}` }, /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("strong", { className: "tar-mono" }, item.targetKey), /* @__PURE__ */ h("span", { className: "tar-badge is-warning" }, "健康分 ", fmtNum(item.healthScore), " · 触发 ", item.triggers)), /* @__PURE__ */ h("span", { className: "tar-small" }, item.recommendation), /* @__PURE__ */ h("div", null, /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-sm is-outline",
        "data-testid": `p2-prefill-btn-${idx}`,
        onClick: () => controller.prefillRoleOverride(item.targetKey, {
          track: item.recommendedTrack,
          agent: item.recommendedAgent,
          model: item.recommendedModel
        })
      },
      "去路由页预填升轨 (",
      item.recommendedTrack,
      ")"
    )))))) : null, filter === "all" && defects.length > 0 ? /* @__PURE__ */ h("div", { className: "tar-card", "data-testid": "p3-defects-section" }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "P3 缺陷候选与按需进化（", defects.length, "）"), /* @__PURE__ */ h("div", { className: "tar-list" }, defects.map((target, idx) => {
      const reviewCmd = `/skillopt-review 请优先分析目标 ${target.targetKey} 的失败证据并生成 Gate 1-3 提案`;
      return /* @__PURE__ */ h("div", { key: `${target.targetKey}-${idx}`, className: "tar-card tar-card-compact", "data-testid": `p3-card-${idx}` }, /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("strong", { className: "tar-mono" }, target.targetKey), /* @__PURE__ */ h("span", { className: "tar-badge is-warning" }, "成功 ", target.successCount, " / 失败 ", target.failureCount, " · 健康 ", fmtNum(target.sObs ?? target.healthScore))), target.failureExcerpts && target.failureExcerpts.length > 0 ? /* @__PURE__ */ h("pre", { className: "tar-code-block" }, target.failureExcerpts.slice(0, 3).join("\n")) : null, quickAllowed ? /* @__PURE__ */ h("div", null, /* @__PURE__ */ h(
        "button",
        {
          type: "button",
          className: "tar-btn is-sm is-primary",
          "data-testid": `p3-review-btn-${idx}`,
          disabled: state.skillOptBusy,
          onClick: () => void controller.launchSkillOptReview(target.targetKey)
        },
        "运行 /skillopt-review 生成提案"
      )) : /* @__PURE__ */ h("div", { className: "tar-col", style: { gap: "6px" }, "data-testid": `p3-remote-cmd-${idx}` }, /* @__PURE__ */ h("span", { className: "tar-muted tar-small" }, "远端工作区不支持一键拉起，请复制命令到对话中执行："), /* @__PURE__ */ h("pre", { className: "tar-code-block" }, reviewCmd), /* @__PURE__ */ h("div", null, /* @__PURE__ */ h(
        "button",
        {
          type: "button",
          className: "tar-btn is-sm is-outline",
          onClick: () => void controller.copyText(reviewCmd, "已复制 /skillopt-review 命令")
        },
        "复制 /skillopt-review 命令"
      ))));
    }))) : null);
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
    return /* @__PURE__ */ h("div", { className: "tar-section", "data-testid": "view-skills" }, /* @__PURE__ */ h("div", { className: "tar-card", "data-testid": "skills-projection-card" }, /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("div", { className: "tar-col", style: { gap: "2px" } }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "共享技能投影（4 类 Agent 矩阵）"), /* @__PURE__ */ h("span", { className: "tar-muted tar-small" }, "就绪 ", proj?.readyCount ?? 0, "/", proj?.totalBundledCount ?? 3, " · 待处理 ", proj?.issueCount ?? 0, proj?.canonicalRoot ? ` · ${proj.canonicalRoot}` : "")), /* @__PURE__ */ h("div", { className: "tar-row", style: { gap: "6px" } }, /* @__PURE__ */ h(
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
    )) : null, bundled.length === 0 && managed.length === 0 ? /* @__PURE__ */ h("div", { className: "tar-state-box", "data-testid": "skills-empty-state" }, /* @__PURE__ */ h("span", null, "尚未获取到技能投影快照，请点击「刷新检测」。")) : /* @__PURE__ */ h("div", { className: "tar-col", style: { gap: "8px" } }, bundled.length > 0 ? /* @__PURE__ */ h("div", { className: "tar-list" }, /* @__PURE__ */ h("span", { className: "tar-label" }, "捆绑技能（/team-router · /team-role · /skillopt-review）"), bundled.map(renderSkillRow)) : null, managed.length > 0 ? /* @__PURE__ */ h("div", { className: "tar-list" }, /* @__PURE__ */ h("span", { className: "tar-label" }, "已纳管 / 孵化技能（", managed.length, "）"), managed.map(renderSkillRow)) : null), dshShadows.length > 0 ? /* @__PURE__ */ h("div", { className: "tar-banner is-warning", "data-testid": "dsh-shadow-warning" }, /* @__PURE__ */ h("span", { className: "tar-banner-title" }, "DSH 技能遮蔽提示（只读检测）"), /* @__PURE__ */ h("span", { className: "tar-small" }, "检测到 ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "$DSH_HOME/skills"), " 中存在同名技能遮蔽：", dshShadows.join(", "), "。TAR 不会自动删除您的 DSH 本地文件，请按需清理。")) : null, hermesConfig?.configSnippet ? /* @__PURE__ */ h("div", { className: "tar-banner is-info", "data-testid": "hermes-config-card" }, /* @__PURE__ */ h("div", { className: "tar-banner-head" }, /* @__PURE__ */ h("span", { className: "tar-banner-title" }, "Hermes 手动配置片段（manual-config）"), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-sm is-outline",
        onClick: () => void controller.copyText(hermesConfig.configSnippet, "已复制 Hermes 配置片段")
      },
      "复制片段"
    )), /* @__PURE__ */ h("pre", { className: "tar-code-block" }, hermesConfig.configSnippet)) : null), retired.length > 0 ? /* @__PURE__ */ h("div", { className: "tar-card is-warning", "data-testid": "retired-skills-card" }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "退场旧技能提示（/team-on · /team-off）"), /* @__PURE__ */ h("span", { className: "tar-small" }, "v0.4.0 已退役旧版开关技能 ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "/team-on"), " 与", " ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "/team-off"), "，改用显式 ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "/team-router"), " 与", " ", /* @__PURE__ */ h("code", { className: "tar-mono" }, "/team-role"), "。"), /* @__PURE__ */ h("div", { className: "tar-list" }, retired.map((r, idx) => /* @__PURE__ */ h("div", { key: `${r.name}-${idx}`, className: "tar-row-between" }, /* @__PURE__ */ h("span", { className: "tar-mono tar-small" }, "/", r.name), /* @__PURE__ */ h("span", { className: `tar-badge ${statusBadgeTone(r.status)}` }, r.status))))) : null, /* @__PURE__ */ h("div", { className: "tar-card", "data-testid": "adopt-skill-ownership-card" }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "显式纳入 TAR 技能托管（Q1=B）"), /* @__PURE__ */ h("span", { className: "tar-muted tar-small" }, "仅 ", /* @__PURE__ */ h("code", { className: "tar-mono" }, ".tar-skills.json"), " 声明归属的实目录技能允许 SkillOpt 全局演进；系统将自动硬拒 11 个 Orca 保留技能、", /* @__PURE__ */ h("code", { className: "tar-mono" }, "mattpocock-deck"), " 托管技能与符号链接。"), /* @__PURE__ */ h("div", { className: "tar-row" }, /* @__PURE__ */ h(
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
  function formatAge(startedAt) {
    if (!startedAt || !Number.isFinite(startedAt)) return "";
    const secs = Math.max(0, Math.floor((Date.now() - startedAt) / 1e3));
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
    return /* @__PURE__ */ h("div", { className: "tar-section", "data-testid": "view-status" }, /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "Orca 原生编排态势（只读）"), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-sm is-outline",
        "data-testid": "status-refresh-btn",
        disabled: state.statusBusy,
        onClick: () => void controller.refreshStatus()
      },
      state.statusBusy ? "刷新中…" : "刷新态势"
    )), state.lastFocusHint ? /* @__PURE__ */ h("div", { className: "tar-banner is-info", "data-testid": "status-focus-hint" }, /* @__PURE__ */ h("span", null, state.lastFocusHint)) : null, /* @__PURE__ */ h("div", { className: "tar-card", "data-testid": "status-runs-card" }, /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "活跃 Orchestration Run（", runs.length, "）"), snap?.orchestration && !snap.orchestration.runsOk ? /* @__PURE__ */ h("span", { className: "tar-badge is-warning" }, "查询受限") : null), runs.length === 0 ? /* @__PURE__ */ h("span", { className: "tar-muted tar-small" }, "当前工作区无活跃受监管 Orchestration Run。") : /* @__PURE__ */ h("div", { className: "tar-list" }, runs.map((raw, idx) => {
      const r = raw && typeof raw === "object" ? raw : {};
      const runId = String(r.id || r.runId || `run-${idx + 1}`);
      const statusText = String(r.status || r.state || "active");
      const objective = String(r.objective || r.title || "");
      return /* @__PURE__ */ h("div", { key: runId, className: "tar-card tar-card-compact", "data-testid": `run-row-${runId}` }, /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("strong", { className: "tar-mono" }, runId), /* @__PURE__ */ h("span", { className: "tar-badge is-info" }, statusText)), objective ? /* @__PURE__ */ h("span", { className: "tar-small" }, objective) : null);
    }))), /* @__PURE__ */ h("div", { className: "tar-card", "data-testid": "status-workers-card" }, /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "受监管 Workers（", workers.length, "）"), snap?.orchestration && !snap.orchestration.workersOk ? /* @__PURE__ */ h("span", { className: "tar-badge is-warning" }, "查询受限") : null), workers.length === 0 ? /* @__PURE__ */ h("span", { className: "tar-muted tar-small" }, "当前无活跃 Orchestration Worker。") : /* @__PURE__ */ h("div", { className: "tar-list" }, workers.map((raw, idx) => {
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
        /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("strong", null, label), /* @__PURE__ */ h("span", { className: `tar-badge ${agentStateTone(wState)}` }, wState)),
        /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("span", { className: "tar-mono tar-muted" }, agent, " · ", id), /* @__PURE__ */ h("span", { className: "tar-badge" }, terminalId ? "点击聚焦 Terminal" : "纯 Chat · 打开工作区"))
      );
    }))), /* @__PURE__ */ h("div", { className: "tar-card", "data-testid": "status-live-agents-card" }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "当前工作区活跃会话（", liveAgents.length, "）"), liveAgents.length === 0 ? /* @__PURE__ */ h("span", { className: "tar-muted tar-small" }, "当前无正在运行的独立会话。") : /* @__PURE__ */ h("div", { className: "tar-list" }, liveAgents.map((ag, idx) => {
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
        /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("strong", null, ag.task?.title || ag.title || ag.agent || "Agent 会话"), /* @__PURE__ */ h("span", { className: `tar-badge ${agentStateTone(ag.state)}` }, ag.state)),
        /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("span", { className: "tar-mono tar-muted" }, ag.agent || "unknown", " · ", isTerminal ? `term:${ag.terminalId}` : "纯 Chat 会话", ag.stateStartedAt ? ` · ${formatAge(ag.stateStartedAt)}` : ""), /* @__PURE__ */ h("span", { className: "tar-badge" }, isTerminal ? "terminal.focus" : "workspace.open"))
      );
    }))), /* @__PURE__ */ h("div", { className: "tar-card", "data-testid": "status-diagnostics-card" }, /* @__PURE__ */ h("strong", { className: "tar-section-title" }, "插件健康诊断、dataDir 与迁移状态"), /* @__PURE__ */ h("div", { className: "tar-metrics-grid" }, /* @__PURE__ */ h("div", { className: "tar-metric-tile" }, /* @__PURE__ */ h("span", { className: "tar-metric-label" }, "插件版本"), /* @__PURE__ */ h("span", { className: "tar-metric-value tar-mono" }, snap?.pluginVersion || "0.4.0")), /* @__PURE__ */ h("div", { className: "tar-metric-tile" }, /* @__PURE__ */ h("span", { className: "tar-metric-label" }, "运行环境"), /* @__PURE__ */ h("span", { className: "tar-metric-value tar-mono" }, envCap?.hostKind || focusedWs?.hostId || "local")), /* @__PURE__ */ h("div", { className: "tar-metric-tile" }, /* @__PURE__ */ h("span", { className: "tar-metric-label" }, "默认隔离策略"), /* @__PURE__ */ h("span", { className: "tar-metric-value tar-mono" }, snap?.defaultWorkspaceIsolation || "current")), /* @__PURE__ */ h("div", { className: "tar-metric-tile" }, /* @__PURE__ */ h("span", { className: "tar-metric-label" }, "MCP IPC 端口"), /* @__PURE__ */ h("span", { className: "tar-metric-value tar-mono" }, snap?.ipcPort ? `127.0.0.1:${snap.ipcPort}` : "未启用/隔离")), /* @__PURE__ */ h("div", { className: "tar-metric-tile" }, /* @__PURE__ */ h("span", { className: "tar-metric-label" }, "角色名录 / 清单缓存"), /* @__PURE__ */ h("span", { className: "tar-metric-value tar-num" }, snap?.catalogSummary?.totalMembers ?? 0, " 角色 · ", snap?.manifestCacheSize ?? 0, " 缓存")), /* @__PURE__ */ h("div", { className: "tar-metric-tile" }, /* @__PURE__ */ h("span", { className: "tar-metric-label" }, "数据迁移状态"), /* @__PURE__ */ h("span", { className: "tar-metric-value tar-mono" }, "v", migration?.schemaVersion ?? 4, " · ", migration?.status || "ok"))), /* @__PURE__ */ h("div", { className: "tar-col", style: { gap: "4px" } }, /* @__PURE__ */ h("span", { className: "tar-label" }, "dataDir（唯一真源根目录）"), /* @__PURE__ */ h("div", { className: "tar-row-between" }, /* @__PURE__ */ h("code", { className: "tar-mono tar-small" }, snap?.dataDir || "—"), snap?.dataDir ? /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-sm is-ghost",
        onClick: () => void controller.copyText(snap.dataDir, "已复制 dataDir 路径")
      },
      "复制"
    ) : null), focusedWs?.path ? /* @__PURE__ */ h("span", { className: "tar-muted tar-small" }, "当前工作区：", focusedWs.name, " (", focusedWs.branch || "detached", ") · ", /* @__PURE__ */ h("code", { className: "tar-mono" }, focusedWs.path)) : null, migration?.completedAt ? /* @__PURE__ */ h("span", { className: "tar-muted tar-small" }, "最近迁移完成时间：", migration.completedAt, "（upgradedFromV03=", String(Boolean(migration.upgradedFromV03)), "）") : null)));
  }

  // plugins/team-agent-router/src/panel-web/App.tsx
  function TarPanelApp({ state, controller }) {
    const status = state.status;
    const focusedWs = status?.focusedWorkspace;
    const isLocal = isLocalWorkspace(status);
    const regressions = status?.skilloptSummary?.regressionAlerts?.length ?? state.attentionSnapshot?.regressionCount ?? 0;
    const staged = status?.skilloptSummary?.stagedCount ?? state.attentionSnapshot?.stagedProposalCount ?? 0;
    const skillIssues = Number(state.skillProjection?.issueCount ?? status?.skillProjection?.issueCount ?? 0);
    const activeWorkers = (status?.liveAgents || []).filter(
      (a) => a.state === "working" || a.state === "blocked"
    ).length + (status?.orchestration?.workerCount ?? 0);
    const tabs = [
      { id: "roster", label: "角色" },
      { id: "routing", label: "路由" },
      {
        id: "skillopt",
        label: "进化",
        ...regressions > 0 ? { badge: regressions, badgeTone: "is-danger" } : staged > 0 ? { badge: staged, badgeTone: "is-warning" } : {}
      },
      {
        id: "skills",
        label: "技能",
        ...skillIssues > 0 ? { badge: skillIssues, badgeTone: "is-warning" } : {}
      },
      {
        id: "status",
        label: "态势",
        ...activeWorkers > 0 ? { badge: activeWorkers, badgeTone: "is-info" } : {}
      }
    ];
    return /* @__PURE__ */ h("div", { className: "tar-shell", "data-testid": "tar-panel-shell", "data-active-view": state.activeView }, /* @__PURE__ */ h("header", { className: "tar-header" }, /* @__PURE__ */ h("div", { className: "tar-header-row" }, /* @__PURE__ */ h("div", { className: "tar-brand" }, /* @__PURE__ */ h("h1", { className: "tar-brand-title" }, "Team Agent Router"), /* @__PURE__ */ h("div", { className: "tar-brand-meta" }, /* @__PURE__ */ h("span", null, focusedWs?.name || "全局工作区"), focusedWs?.branch ? /* @__PURE__ */ h("span", { className: "tar-mono" }, "· ", focusedWs.branch) : null, /* @__PURE__ */ h("span", { className: `tar-badge ${isLocal ? "is-success" : "is-warning"}` }, isLocal ? "本机" : status?.environmentCapability?.hostKind || "远端降级"))), /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-sm is-outline",
        "data-testid": "tar-header-refresh-btn",
        disabled: state.loading || state.refreshing,
        onClick: () => void controller.bootstrap()
      },
      state.refreshing ? "同步中…" : "刷新"
    )), /* @__PURE__ */ h("nav", { className: "tar-tabs", role: "tablist", "aria-label": "Team Agent Router 视图导航" }, tabs.map((tab) => /* @__PURE__ */ h(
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
      tab.badge !== void 0 ? /* @__PURE__ */ h("span", { className: `tar-tab-badge ${tab.badgeTone || ""}` }, tab.badge) : null
    )))), /* @__PURE__ */ h("main", { className: "tar-main" }, state.notice ? /* @__PURE__ */ h(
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
          className: "tar-btn is-sm is-ghost",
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
          className: "tar-btn is-sm is-outline",
          onClick: () => void controller.copyText(state.notice.copyText, "已复制")
        },
        state.notice.copyLabel || "复制"
      )) : null
    ) : null, state.loading ? /* @__PURE__ */ h("div", { className: "tar-state-box", "data-testid": "tar-panel-loading" }, /* @__PURE__ */ h("strong", null, "正在加载工作区快照…"), /* @__PURE__ */ h("span", null, "正在连接 Team Agent Router Worker 获取角色名录、路由与观测态势。")) : state.bootstrapError ? /* @__PURE__ */ h("div", { className: "tar-state-box is-error", role: "alert", "data-testid": "tar-panel-error" }, /* @__PURE__ */ h("strong", null, "面板初始化失败"), /* @__PURE__ */ h("span", null, state.bootstrapError), /* @__PURE__ */ h("div", null, /* @__PURE__ */ h(
      "button",
      {
        type: "button",
        className: "tar-btn is-sm is-primary",
        "data-testid": "tar-panel-retry-btn",
        onClick: () => void controller.bootstrap()
      },
      "重试加载"
    ))) : state.activeView === "roster" ? /* @__PURE__ */ h(RosterView, { state, controller }) : state.activeView === "routing" ? /* @__PURE__ */ h(RoutingView, { state, controller }) : state.activeView === "skillopt" ? /* @__PURE__ */ h(SkillOptView, { state, controller }) : state.activeView === "skills" ? /* @__PURE__ */ h(SkillsView, { state, controller }) : /* @__PURE__ */ h(StatusView, { state, controller })));
  }

  // plugins/team-agent-router/src/panel-web/index.tsx
  function mountTarPanel(container, frame) {
    const initialTheme = readHostTheme();
    applyHostTheme(initialTheme);
    const rpc = createTarRpcClient(frame);
    const controller = createTarPanelController(rpc, { initialTheme });
    const render = () => {
      const current = controller.getState();
      applyHostTheme(current.theme);
      renderToDom(/* @__PURE__ */ h(TarPanelApp, { state: current, controller }), container);
    };
    const unsubscribeStore = controller.subscribe(render);
    const hostEvents = controller.attachHostEvents();
    render();
    void controller.bootstrap();
    return {
      controller,
      dispose() {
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
