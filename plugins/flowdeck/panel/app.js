(() => {
  // packages/flowdeck/src/panel/ui-runtime.ts
  var Fragment = /* @__PURE__ */ Symbol.for("flowdeck.panel.fragment");
  var SVG_NS = "http://www.w3.org/2000/svg";
  var SVG_TAGS = /* @__PURE__ */ new Set([
    "svg",
    "path",
    "circle",
    "ellipse",
    "rect",
    "line",
    "polyline",
    "polygon",
    "g",
    "defs",
    "clipPath",
    "use",
    "text",
    "tspan",
    "mask",
    "linearGradient",
    "radialGradient",
    "stop",
    "symbol",
    "title"
  ]);
  var SVG_ATTR_MAP = Object.freeze({
    className: "class",
    strokeWidth: "stroke-width",
    strokeLinecap: "stroke-linecap",
    strokeLinejoin: "stroke-linejoin",
    strokeDasharray: "stroke-dasharray",
    strokeDashoffset: "stroke-dashoffset",
    strokeOpacity: "stroke-opacity",
    fillOpacity: "fill-opacity",
    fillRule: "fill-rule",
    clipRule: "clip-rule",
    clipPath: "clip-path",
    vectorEffect: "vector-effect",
    textAnchor: "text-anchor"
  });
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
  function wireImeGuards(el) {
    if (el.__fdImeWired) return;
    const tag = el.tagName.toUpperCase();
    if (tag !== "INPUT" && tag !== "TEXTAREA") return;
    el.__fdImeWired = true;
    el.addEventListener("compositionstart", () => {
      el.__fdComposing = true;
    });
    el.addEventListener("compositionend", () => {
      el.__fdComposing = false;
    });
  }
  function setProp(el, name, value, isSvg) {
    if (name === "key" || name === "children") return;
    if (name === "ref") {
      if (typeof value === "function") {
        ;
        value(el);
      }
      return;
    }
    if (name.startsWith("on") && name.length > 2) {
      const eventName = name.slice(2).toLowerCase();
      const listeners = el.__fdListeners || (el.__fdListeners = {});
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
      const cls = typeof value === "string" ? value : "";
      if (isSvg) {
        if (cls) el.setAttribute("class", cls);
        else el.removeAttribute("class");
      } else {
        ;
        el.className = cls;
      }
      return;
    }
    if (name === "style") {
      const htmlEl = el;
      if (typeof value === "string") {
        el.setAttribute("style", value);
        return;
      }
      if (value && typeof value === "object") {
        const prevStyle = el.__fdProps?.style && typeof el.__fdProps.style === "object" ? el.__fdProps.style : {};
        const nextStyle = value;
        for (const oldKey of Object.keys(prevStyle)) {
          if (!(oldKey in nextStyle)) {
            if (oldKey.startsWith("--")) htmlEl.style.removeProperty(oldKey);
            else htmlEl.style[oldKey] = "";
          }
        }
        for (const [k, v] of Object.entries(nextStyle)) {
          const str = v == null ? "" : String(v);
          if (k.startsWith("--")) {
            if (str) htmlEl.style.setProperty(k, str);
            else htmlEl.style.removeProperty(k);
          } else {
            ;
            htmlEl.style[k] = str;
          }
        }
        return;
      }
      el.removeAttribute("style");
      return;
    }
    if (!isSvg && name === "value" && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT")) {
      wireImeGuards(el);
      if (el.__fdComposing) return;
      const nextVal = value == null ? "" : String(value);
      const inputEl = el;
      if (inputEl.value !== nextVal) {
        inputEl.value = nextVal;
      }
      return;
    }
    if (!isSvg && name === "checked" && el.tagName === "INPUT") {
      ;
      el.checked = Boolean(value);
      return;
    }
    if (!isSvg && (name === "disabled" || name === "selected" || name === "readOnly" || name === "open" || name === "multiple")) {
      const boolVal = Boolean(value);
      el[name] = boolVal;
      const attr = name.toLowerCase();
      if (boolVal) el.setAttribute(attr, "");
      else el.removeAttribute(attr);
      return;
    }
    const attrName = isSvg ? SVG_ATTR_MAP[name] || name : name;
    if (value === null || value === void 0 || value === false) {
      el.removeAttribute(attrName);
    } else if (value === true) {
      el.setAttribute(attrName, "");
    } else {
      el.setAttribute(attrName, String(value));
    }
  }
  function applyProps(el, nextProps, isSvg) {
    const prevProps = el.__fdProps || {};
    for (const key of Object.keys(prevProps)) {
      if (!(key in nextProps)) {
        setProp(el, key, void 0, isSvg);
      }
    }
    for (const [key, val] of Object.entries(nextProps)) {
      if (prevProps[key] !== val || key === "value" || key === "checked" || key === "style") {
        setProp(el, key, val, isSvg);
      }
    }
    el.__fdProps = nextProps;
  }
  function cleanupRemovedNode(node) {
    if (node.nodeType !== 1) return;
    const el = node;
    if (el.__fdListeners) {
      for (const [eventName, fn] of Object.entries(el.__fdListeners)) {
        el.removeEventListener(eventName, fn);
      }
      el.__fdListeners = void 0;
    }
    const ref = el.__fdProps?.ref;
    if (typeof ref === "function") {
      try {
        ;
        ref(null);
      } catch {
      }
    }
    for (let child = node.firstChild; child; child = child.nextSibling) {
      cleanupRemovedNode(child);
    }
  }
  function createDomNode(node, doc, parentIsSvg) {
    if (typeof node === "string") {
      return doc.createTextNode(node);
    }
    const tag = String(node.type);
    const isSvg = parentIsSvg || tag === "svg" || SVG_TAGS.has(tag);
    const el = isSvg ? doc.createElementNS(SVG_NS, tag) : doc.createElement(tag);
    el.__fdKey = node.key;
    el.__fdTag = isSvg ? tag : tag.toLowerCase();
    el.__fdSvg = isSvg;
    for (const child of node.children) {
      el.appendChild(createDomNode(child, doc, isSvg));
    }
    applyProps(el, node.props, isSvg);
    return el;
  }
  function canReuseElement(dom, vnode, isSvg) {
    if (dom.nodeType !== 1) return false;
    const el = dom;
    const expectedTag = isSvg ? String(vnode.type) : String(vnode.type).toLowerCase();
    const actualTag = el.__fdTag ?? (el.__fdSvg ? el.tagName : el.tagName.toLowerCase());
    return actualTag === expectedTag && Boolean(el.__fdSvg) === isSvg;
  }
  function patchChildList(parent, nextNodes, doc, parentIsSvg = false) {
    const existing = Array.from(parent.childNodes);
    const keyedOld = /* @__PURE__ */ new Map();
    const unkeyedOld = [];
    const usedOld = /* @__PURE__ */ new Set();
    for (const dom of existing) {
      if (dom.nodeType === 1) {
        const el = dom;
        if (el.__fdKey !== null && el.__fdKey !== void 0) {
          keyedOld.set(el.__fdKey, el);
          continue;
        }
      }
      unkeyedOld.push(dom);
    }
    let unkeyedCursor = 0;
    let domCursor = parent.firstChild;
    const placeAtCursor = (node) => {
      if (node === domCursor) {
        domCursor = domCursor.nextSibling;
        return;
      }
      const activeEl = doc.activeElement;
      const needsRefocus = Boolean(activeEl && (activeEl === node || node.nodeType === 1 && node.contains(activeEl)));
      let selStart = null;
      let selEnd = null;
      if (needsRefocus && activeEl && (activeEl.tagName === "INPUT" || activeEl.tagName === "TEXTAREA")) {
        const inp = activeEl;
        selStart = inp.selectionStart;
        selEnd = inp.selectionEnd;
      }
      parent.insertBefore(node, domCursor);
      if (needsRefocus && activeEl && typeof activeEl.focus === "function") {
        ;
        activeEl.focus({ preventScroll: true });
        if (selStart !== null && selEnd !== null && (activeEl.tagName === "INPUT" || activeEl.tagName === "TEXTAREA")) {
          try {
            ;
            activeEl.setSelectionRange(selStart, selEnd);
          } catch {
          }
        }
      }
    };
    const takeMatchingUnkeyed = (predicate) => {
      while (unkeyedCursor < unkeyedOld.length && usedOld.has(unkeyedOld[unkeyedCursor])) {
        unkeyedCursor += 1;
      }
      if (unkeyedCursor < unkeyedOld.length && predicate(unkeyedOld[unkeyedCursor])) {
        const hit = unkeyedOld[unkeyedCursor];
        unkeyedCursor += 1;
        usedOld.add(hit);
        return hit;
      }
      for (let j = unkeyedCursor; j < unkeyedOld.length; j += 1) {
        const candidate = unkeyedOld[j];
        if (!usedOld.has(candidate) && predicate(candidate)) {
          usedOld.add(candidate);
          return candidate;
        }
      }
      return null;
    };
    for (const nextV of nextNodes) {
      if (typeof nextV === "string") {
        const reused = takeMatchingUnkeyed((n) => n.nodeType === 3);
        if (reused) {
          if (reused.nodeValue !== nextV) reused.nodeValue = nextV;
          placeAtCursor(reused);
        } else {
          const textNode = doc.createTextNode(nextV);
          placeAtCursor(textNode);
        }
        continue;
      }
      const tag = String(nextV.type);
      const isSvg = parentIsSvg || tag === "svg" || SVG_TAGS.has(tag);
      let matched = null;
      if (nextV.key !== null && nextV.key !== void 0) {
        const candidate = keyedOld.get(nextV.key);
        if (candidate && !usedOld.has(candidate) && canReuseElement(candidate, nextV, isSvg)) {
          matched = candidate;
          usedOld.add(candidate);
        }
      } else {
        const candidate = takeMatchingUnkeyed((n) => canReuseElement(n, nextV, isSvg));
        if (candidate) matched = candidate;
      }
      if (matched) {
        matched.__fdKey = nextV.key;
        patchChildList(matched, nextV.children, doc, isSvg);
        applyProps(matched, nextV.props, isSvg);
        placeAtCursor(matched);
      } else {
        const created = createDomNode(nextV, doc, parentIsSvg);
        placeAtCursor(created);
      }
    }
    for (const dom of existing) {
      if (!usedOld.has(dom) && dom.parentNode === parent) {
        cleanupRemovedNode(dom);
        parent.removeChild(dom);
      }
    }
  }
  function renderToDom(vnode, container, doc = document) {
    const normalized = normalizeVNodes(vnode);
    const containerIsSvg = container.namespaceURI === SVG_NS;
    patchChildList(container, normalized, doc, containerIsSvg);
  }
  function createRenderScheduler(renderFn, options = {}) {
    const useRaf = options.useRaf !== false;
    const intervalMs = Math.max(100, options.countdownIntervalMs ?? 1e3);
    const checkHidden = options.isHidden ?? (() => typeof document !== "undefined" && document.visibilityState === "hidden");
    let scheduled = false;
    let disposed = false;
    let rafId = null;
    let countdownTimer = null;
    let countdownPredicate = null;
    let countdownCallback = null;
    let visibilityListenerWired = false;
    const execute = () => {
      scheduled = false;
      rafId = null;
      if (disposed) return;
      renderFn();
    };
    const stopCountdown = () => {
      if (countdownTimer !== null) {
        clearInterval(countdownTimer);
        countdownTimer = null;
      }
    };
    const refreshCountdown = () => {
      if (disposed || !countdownPredicate || !countdownCallback) {
        stopCountdown();
        return;
      }
      const shouldRun = !checkHidden() && countdownPredicate();
      if (!shouldRun) {
        stopCountdown();
        return;
      }
      if (countdownTimer === null) {
        countdownTimer = setInterval(() => {
          if (disposed || !countdownPredicate || !countdownCallback) {
            stopCountdown();
            return;
          }
          if (checkHidden() || !countdownPredicate()) {
            stopCountdown();
            return;
          }
          countdownCallback();
        }, intervalMs);
      }
    };
    const onVisibilityChange = () => {
      if (disposed) return;
      if (checkHidden()) {
        stopCountdown();
      } else if (countdownPredicate && countdownCallback && countdownPredicate()) {
        countdownCallback();
        refreshCountdown();
      }
    };
    const ensureVisibilityListener = () => {
      if (visibilityListenerWired || typeof document === "undefined" || typeof document.addEventListener !== "function") {
        return;
      }
      visibilityListenerWired = true;
      document.addEventListener("visibilitychange", onVisibilityChange);
    };
    return {
      schedule() {
        if (disposed || scheduled) return;
        scheduled = true;
        if (useRaf && typeof requestAnimationFrame === "function") {
          rafId = requestAnimationFrame(execute);
        } else {
          queueMicrotask(() => {
            if (scheduled && !disposed) execute();
          });
        }
      },
      flushSync() {
        if (disposed) return;
        if (rafId !== null && typeof cancelAnimationFrame === "function") {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
        execute();
      },
      syncCountdownLoop(hasActive, onTick) {
        countdownPredicate = hasActive;
        countdownCallback = onTick;
        ensureVisibilityListener();
        refreshCountdown();
      },
      isScheduled: () => scheduled,
      isCountdownRunning: () => countdownTimer !== null,
      dispose() {
        disposed = true;
        scheduled = false;
        if (rafId !== null && typeof cancelAnimationFrame === "function") {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
        stopCountdown();
        if (visibilityListenerWired && typeof document !== "undefined" && typeof document.removeEventListener === "function") {
          document.removeEventListener("visibilitychange", onVisibilityChange);
          visibilityListenerWired = false;
        }
      }
    };
  }

  // plugins/flowdeck/src/routing/department-assignment.ts
  var TRACK_DEFAULT_ROLE_KEYS = Object.freeze({
    deep: "builtin/architect",
    balanced: "builtin/researcher",
    execution: "builtin/implementer"
  });
  var TRACK_DEFAULT_ROLE_KEY_SET = /* @__PURE__ */ new Set([
    TRACK_DEFAULT_ROLE_KEYS.deep,
    TRACK_DEFAULT_ROLE_KEYS.balanced,
    TRACK_DEFAULT_ROLE_KEYS.execution
  ]);
  var TRACK_DEFAULT_ROLE_NAMES = Object.freeze({
    deep: "系统架构师",
    balanced: "调研取证专员",
    execution: "实现工程师"
  });
  function isTrackDefaultRoleKey(key) {
    const clean = String(key ?? "").trim().toLowerCase();
    return TRACK_DEFAULT_ROLE_KEY_SET.has(clean);
  }
  var EMPTY_DEPARTMENT_INDEX = Object.freeze({
    schemaVersion: 1,
    departments: Object.freeze([]),
    other: Object.freeze([])
  });
  function isNonEmptyString(v) {
    return typeof v === "string" && v.trim().length > 0;
  }
  function normalizeMemberEntry(raw) {
    if (!raw || typeof raw !== "object") return null;
    const r = raw;
    const key = isNonEmptyString(r.key) ? r.key.trim() : "";
    if (!key) return null;
    const name = isNonEmptyString(r.name) ? r.name.trim() : key;
    const scope = isNonEmptyString(r.scope) ? r.scope.trim() : void 0;
    const filePath = isNonEmptyString(r.path) ? r.path.trim() : void 0;
    return {
      key,
      name,
      ...scope ? { scope } : {},
      ...filePath ? { path: filePath } : {}
    };
  }
  function normalizeDepartmentIndex(raw) {
    if (!raw || typeof raw !== "object") return EMPTY_DEPARTMENT_INDEX;
    const obj = raw;
    const departments = [];
    const seenDeptIds = /* @__PURE__ */ new Set();
    const seenMemberKeys = /* @__PURE__ */ new Set();
    if (Array.isArray(obj.departments)) {
      for (const item of obj.departments) {
        if (!item || typeof item !== "object") continue;
        const d = item;
        const id = isNonEmptyString(d.id) ? d.id.trim().toLowerCase() : "";
        const name = isNonEmptyString(d.name) ? d.name.trim() : "";
        if (!id || !name || seenDeptIds.has(id)) continue;
        seenDeptIds.add(id);
        const roleKey = isNonEmptyString(d.roleKey) ? d.roleKey.trim() : `dept/${id}`;
        const parseScopeTerms = (raw2) => {
          const terms = [];
          const seenTerms = /* @__PURE__ */ new Set();
          if (!Array.isArray(raw2)) return terms;
          for (const t of raw2) {
            if (!isNonEmptyString(t)) continue;
            const clean = t.trim();
            const low = clean.toLowerCase();
            if (seenTerms.has(low)) continue;
            seenTerms.add(low);
            terms.push(clean);
          }
          return terms;
        };
        const scopeTerms = parseScopeTerms(d.scopeTerms);
        const scopeTermsEn = parseScopeTerms(d.scopeTermsEn);
        const members = [];
        if (Array.isArray(d.members)) {
          for (const m of d.members) {
            const entry = normalizeMemberEntry(m);
            if (!entry || seenMemberKeys.has(entry.key)) continue;
            seenMemberKeys.add(entry.key);
            members.push(entry);
          }
        }
        departments.push({
          id,
          roleKey,
          name,
          scopeTerms,
          ...scopeTermsEn.length > 0 ? { scopeTermsEn } : {},
          members
        });
      }
    }
    const other = [];
    if (Array.isArray(obj.other)) {
      for (const m of obj.other) {
        const entry = normalizeMemberEntry(m);
        if (!entry || seenMemberKeys.has(entry.key)) continue;
        seenMemberKeys.add(entry.key);
        other.push(entry);
      }
    }
    return {
      schemaVersion: 1,
      departments,
      other
    };
  }
  var ASCII_ALNUM_ONLY_RE = /^[A-Za-z0-9_-]+$/;
  var EXPLICIT_GOAL_HEADING_RE = /^(?:(?:目标|概述)(?:$|[\s:：(\[（【-])|(?:goal|objective|summary)\b)/i;
  var NON_OBJECTIVE_HEADING_RE = /^(?:(?:父票|验收标准|验收|声明的检查|进度|共同规则|回报格式|上游依据|参考)(?:$|[\s:：(\[（【-])|(?:parent|acceptance(?:\s+criteria)?|checks?|progress|rules?|references?)\b)/i;
  function escapeRegExp(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  function stripUrlsAndFilePaths(text) {
    return text.replace(/https?:\/\/\S+/gi, " ").replace(
      /(?:^|[\s`(\[{"'])(?:\.{0,2}\/)?(?:[A-Za-z0-9._-]+\/)+[A-Za-z0-9._-]+(?=$|[\s`)\]}"',，。；：])/g,
      " "
    );
  }
  function extractTicketBodyForMatching(body) {
    const raw = isNonEmptyString(body) ? body.trim() : "";
    if (!raw) return "";
    const lines = raw.split(/\r?\n/);
    const sections = [];
    let currentHeading = null;
    let currentLines = [];
    for (const line of lines) {
      const m = /^#{1,3}\s+(.+?)\s*$/.exec(line);
      if (m) {
        if (currentHeading !== null || currentLines.some((l) => l.trim().length > 0)) {
          sections.push({ heading: currentHeading, text: currentLines.join("\n").trim() });
        }
        currentHeading = m[1].trim();
        currentLines = [];
      } else {
        currentLines.push(line);
      }
    }
    if (currentHeading !== null || currentLines.some((l) => l.trim().length > 0)) {
      sections.push({ heading: currentHeading, text: currentLines.join("\n").trim() });
    }
    if (sections.length === 1 && sections[0].heading === null) {
      return stripUrlsAndFilePaths(sections[0].text);
    }
    const explicitGoals = sections.filter(
      (s) => s.heading !== null && EXPLICIT_GOAL_HEADING_RE.test(s.heading)
    );
    if (explicitGoals.length > 0) {
      return stripUrlsAndFilePaths(
        explicitGoals.map((s) => s.text).filter(Boolean).join("\n")
      );
    }
    const kept = sections.filter(
      (s) => s.heading === null || !NON_OBJECTIVE_HEADING_RE.test(s.heading)
    );
    return stripUrlsAndFilePaths(
      kept.map((s) => s.text).filter(Boolean).join("\n")
    );
  }
  function isShortAsciiScopeTerm(term) {
    const clean = term.trim();
    return ASCII_ALNUM_ONLY_RE.test(clean) && clean.length <= 2;
  }
  function scopeTermMatchesText(term, text, textLower) {
    const clean = term.trim();
    if (!clean || !text) return false;
    if (ASCII_ALNUM_ONLY_RE.test(clean)) {
      const re = new RegExp(`(?<![A-Za-z0-9_-])${escapeRegExp(clean)}(?![A-Za-z0-9_-])`, "i");
      return re.test(text);
    }
    return textLower.includes(clean.toLowerCase());
  }
  function extractExplicitRoleLabel(labels) {
    if (!Array.isArray(labels)) return null;
    for (const raw of labels) {
      if (!isNonEmptyString(raw)) continue;
      const trimmed = raw.trim();
      if (trimmed.toLowerCase().startsWith("role:")) {
        const value = trimmed.slice("role:".length).trim();
        if (value) return value;
      }
    }
    return null;
  }
  function resolveDefaultRole(track, defaultRoles) {
    const targetKey = TRACK_DEFAULT_ROLE_KEYS[track];
    const found = defaultRoles?.find(
      (r) => r.key.toLowerCase() === targetKey || r.slug?.toLowerCase() === targetKey.slice("builtin/".length)
    );
    return {
      key: found?.key || targetKey,
      name: found?.name || TRACK_DEFAULT_ROLE_NAMES[track]
    };
  }
  function findDepartment(departments, wantedRaw) {
    const wanted = wantedRaw.trim().toLowerCase();
    if (!wanted) return null;
    const stripped = wanted.startsWith("dept/") ? wanted.slice("dept/".length) : wanted;
    return departments.find(
      (d) => d.id.toLowerCase() === stripped || d.roleKey.toLowerCase() === wanted || d.name.toLowerCase() === wanted
    ) ?? null;
  }
  function findMemberSkill(departmentIndex, extraMemberSkills, wantedRaw) {
    const wanted = wantedRaw.trim().toLowerCase();
    if (!wanted) return null;
    for (const dept of departmentIndex.departments) {
      const hit = dept.members.find(
        (m) => m.key.toLowerCase() === wanted || m.key.toLowerCase().endsWith(`/${wanted}`)
      );
      if (hit) return { entry: hit, department: dept };
    }
    const hitOther = departmentIndex.other.find(
      (m) => m.key.toLowerCase() === wanted || m.key.toLowerCase().endsWith(`/${wanted}`)
    );
    if (hitOther) return { entry: hitOther, department: null };
    if (extraMemberSkills) {
      const hitExtra = extraMemberSkills.find(
        (m) => m.key.toLowerCase() === wanted || m.key.toLowerCase().endsWith(`/${wanted}`)
      );
      if (hitExtra) return { entry: hitExtra, department: null };
    }
    return null;
  }
  function matchTicketAssignment(input) {
    const index = input.departmentIndex ?? EMPTY_DEPARTMENT_INDEX;
    const departments = index.departments;
    const trackDefault = resolveDefaultRole(input.track, input.defaultRoles);
    const explicitRoleRaw = isNonEmptyString(input.ticket.roleKey) ? input.ticket.roleKey.trim() : extractExplicitRoleLabel(input.ticket.labels);
    if (explicitRoleRaw) {
      const low = explicitRoleRaw.toLowerCase();
      if (low === "default") {
        return {
          kind: "default",
          source: "explicit",
          departmentId: null,
          departmentName: null,
          roleKey: trackDefault.key,
          roleName: trackDefault.name,
          matchedTerms: [],
          reason: "显式指定：默认",
          department: null,
          memberSkill: null
        };
      }
      const dept = findDepartment(departments, explicitRoleRaw);
      if (dept) {
        return {
          kind: "department",
          source: "explicit",
          departmentId: dept.id,
          departmentName: dept.name,
          roleKey: dept.roleKey,
          roleName: dept.name,
          matchedTerms: [],
          reason: `显式指定：${dept.name}`,
          department: dept,
          memberSkill: null
        };
      }
      const matchedDefault = (input.defaultRoles ?? []).find(
        (r) => isTrackDefaultRoleKey(r.key) && (r.key.toLowerCase() === low || r.slug && r.slug.toLowerCase() === low)
      );
      if (matchedDefault) {
        return {
          kind: "default",
          source: "explicit",
          departmentId: null,
          departmentName: null,
          roleKey: matchedDefault.key,
          roleName: matchedDefault.name,
          matchedTerms: [],
          reason: `显式指定：默认 (${matchedDefault.name})`,
          department: null,
          memberSkill: null
        };
      }
      for (const tid of ["deep", "balanced", "execution"]) {
        const defKey = TRACK_DEFAULT_ROLE_KEYS[tid];
        const defSlug = defKey.slice("builtin/".length);
        if (low === defKey || low === defSlug) {
          const resolved = resolveDefaultRole(tid, input.defaultRoles);
          return {
            kind: "default",
            source: "explicit",
            departmentId: null,
            departmentName: null,
            roleKey: resolved.key,
            roleName: resolved.name,
            matchedTerms: [],
            reason: `显式指定：默认 (${resolved.name})`,
            department: null,
            memberSkill: null
          };
        }
      }
      const skillHit = findMemberSkill(index, input.memberSkills, explicitRoleRaw);
      if (skillHit) {
        return {
          kind: "member_skill",
          source: "explicit",
          departmentId: skillHit.department?.id ?? null,
          departmentName: skillHit.department?.name ?? null,
          roleKey: skillHit.entry.key,
          roleName: skillHit.entry.name,
          matchedTerms: [],
          reason: `显式指定成员 skill：${skillHit.entry.name}`,
          department: skillHit.department,
          memberSkill: skillHit.entry
        };
      }
    }
    if (departments.length > 0) {
      const title = isNonEmptyString(input.ticket.title) ? input.ticket.title.trim() : "";
      const labelText = Array.isArray(input.ticket.labels) ? input.ticket.labels.filter(isNonEmptyString).map((l) => l.trim()).join(" ") : "";
      const titleAndLabels = [title, labelText].filter(Boolean).join("\n");
      const titleAndLabelsLower = titleAndLabels.toLowerCase();
      const bodyFocus = extractTicketBodyForMatching(input.ticket.body);
      const bodyFocusLower = bodyFocus.toLowerCase();
      if (titleAndLabels || bodyFocus) {
        const hits = [];
        for (const dept of departments) {
          const matchedTerms = [];
          const allTerms = [...dept.scopeTerms, ...dept.scopeTermsEn ?? []];
          for (const term of allTerms) {
            const hitTitleOrLabel = scopeTermMatchesText(term, titleAndLabels, titleAndLabelsLower);
            const hitBody = !isShortAsciiScopeTerm(term) && scopeTermMatchesText(term, bodyFocus, bodyFocusLower);
            if (hitTitleOrLabel || hitBody) {
              matchedTerms.push(term);
            }
          }
          if (matchedTerms.length > 0) {
            hits.push({ dept, matchedTerms });
          }
        }
        if (hits.length > 0) {
          hits.sort((a, b) => {
            if (b.matchedTerms.length !== a.matchedTerms.length) {
              return b.matchedTerms.length - a.matchedTerms.length;
            }
            return a.dept.id < b.dept.id ? -1 : a.dept.id > b.dept.id ? 1 : 0;
          });
          const winner = hits[0];
          return {
            kind: "department",
            source: "department_scope",
            departmentId: winner.dept.id,
            departmentName: winner.dept.name,
            roleKey: winner.dept.roleKey,
            roleName: winner.dept.name,
            matchedTerms: winner.matchedTerms,
            reason: `命中词：${winner.matchedTerms.join("、")}`,
            department: winner.dept,
            memberSkill: null
          };
        }
      }
    }
    return {
      kind: "default",
      source: "default",
      departmentId: null,
      departmentName: null,
      roleKey: trackDefault.key,
      roleName: trackDefault.name,
      matchedTerms: [],
      reason: departments.length === 0 ? "默认（无部门）" : "默认（未命中部门范围）",
      department: null,
      memberSkill: null
    };
  }
  var READONLY_MAP_LABELS = /* @__PURE__ */ new Set([
    "wayfinder:research",
    "wayfinder:grilling"
  ]);
  var WRITABLE_MAP_LABELS = /* @__PURE__ */ new Set([
    "wayfinder:task",
    "wayfinder:prototype"
  ]);
  function inferTicketWriteTools(ticket) {
    if (typeof ticket.enableWriteTools === "boolean") return ticket.enableWriteTools;
    if (ticket.readOnly === true) return false;
    const labels = Array.isArray(ticket.labels) ? ticket.labels.filter(isNonEmptyString).map((l) => l.trim().toLowerCase()) : [];
    if (labels.some((l) => READONLY_MAP_LABELS.has(l))) return false;
    if (labels.some((l) => WRITABLE_MAP_LABELS.has(l))) return true;
    if (ticket.ticketKind === "map") return false;
    return true;
  }
  function listMemberSkillsWithDepartment(departmentIndex, extraSkills) {
    const index = departmentIndex ?? EMPTY_DEPARTMENT_INDEX;
    const extraByKey = /* @__PURE__ */ new Map();
    for (const s of extraSkills ?? []) {
      extraByKey.set(s.key, s);
    }
    const out = [];
    const seen = /* @__PURE__ */ new Set();
    for (const dept of index.departments) {
      for (const m of dept.members) {
        if (seen.has(m.key)) continue;
        seen.add(m.key);
        const extra = extraByKey.get(m.key);
        out.push({
          key: m.key,
          name: extra?.name || m.name,
          departmentId: dept.id,
          departmentName: dept.name,
          scope: m.scope || extra?.scope || "",
          path: m.path || extra?.path || "",
          origin: extra?.origin || "user-pack",
          personaBytes: extra?.personaBytes ?? 0
        });
      }
    }
    for (const m of index.other) {
      if (seen.has(m.key)) continue;
      seen.add(m.key);
      const extra = extraByKey.get(m.key);
      out.push({
        key: m.key,
        name: extra?.name || m.name,
        departmentId: null,
        departmentName: "其他",
        scope: m.scope || extra?.scope || "",
        path: m.path || extra?.path || "",
        origin: extra?.origin || "global-override",
        personaBytes: extra?.personaBytes ?? 0
      });
    }
    for (const s of extraSkills ?? []) {
      if (seen.has(s.key)) continue;
      seen.add(s.key);
      out.push({
        ...s,
        departmentId: s.departmentId ?? null,
        departmentName: s.departmentName || "其他"
      });
    }
    return out;
  }
  function renameDepartmentInIndex(index, departmentId, newName) {
    const cleanId = String(departmentId ?? "").trim().toLowerCase();
    const cleanName = String(newName ?? "").trim();
    if (!cleanId) return { ok: false, error: "departmentId is required" };
    if (!cleanName) return { ok: false, error: "部门名称不能为空" };
    const normalized = normalizeDepartmentIndex(index);
    const found = normalized.departments.some((d) => d.id.toLowerCase() === cleanId);
    if (!found) return { ok: false, error: `未找到部门：${cleanId}` };
    return {
      ok: true,
      index: {
        schemaVersion: 1,
        departments: normalized.departments.map(
          (d) => d.id.toLowerCase() === cleanId ? { ...d, name: cleanName } : d
        ),
        other: [...normalized.other]
      }
    };
  }
  function dissolveDepartmentInIndex(index, departmentId) {
    const cleanId = String(departmentId ?? "").trim().toLowerCase();
    if (!cleanId) return { ok: false, error: "departmentId is required" };
    const normalized = normalizeDepartmentIndex(index);
    const target = normalized.departments.find((d) => d.id.toLowerCase() === cleanId);
    if (!target) return { ok: false, error: `未找到部门：${cleanId}` };
    const remainingDepts = normalized.departments.filter((d) => d.id.toLowerCase() !== cleanId);
    const otherKeys = new Set(normalized.other.map((m) => m.key));
    const nextOther = [...normalized.other];
    for (const member of target.members) {
      if (!otherKeys.has(member.key)) {
        otherKeys.add(member.key);
        nextOther.push(member);
      }
    }
    return {
      ok: true,
      index: {
        schemaVersion: 1,
        departments: remainingDepts,
        other: nextOther
      }
    };
  }
  var DEPARTMENT_SCOPE_TERM_MAX_LENGTH = 40;
  function setDepartmentScopeInIndex(index, departmentId, scopeTerms, scopeTermsEn) {
    const cleanId = String(departmentId ?? "").trim().toLowerCase();
    if (!cleanId) return { ok: false, error: "departmentId is required" };
    if (!Array.isArray(scopeTerms)) return { ok: false, error: "scopeTerms 必须是字符串数组" };
    if (!Array.isArray(scopeTermsEn)) return { ok: false, error: "scopeTermsEn 必须是字符串数组" };
    const parse = (raw, label) => {
      const terms = [];
      const seen = /* @__PURE__ */ new Set();
      for (const t of raw) {
        if (typeof t !== "string" || t.trim().length === 0) {
          return { ok: false, error: `${label} 不能包含空字符串项` };
        }
        const clean = t.trim();
        if (clean.length > DEPARTMENT_SCOPE_TERM_MAX_LENGTH) {
          return { ok: false, error: `${label} 单项不能超过 ${DEPARTMENT_SCOPE_TERM_MAX_LENGTH} 个字符：${clean}` };
        }
        const low = clean.toLowerCase();
        if (seen.has(low)) continue;
        seen.add(low);
        terms.push(clean);
      }
      return { ok: true, terms };
    };
    const zh = parse(scopeTerms, "scopeTerms");
    if (!zh.ok) return zh;
    const en = parse(scopeTermsEn, "scopeTermsEn");
    if (!en.ok) return en;
    const normalized = normalizeDepartmentIndex(index);
    const found = normalized.departments.some((d) => d.id.toLowerCase() === cleanId);
    if (!found) return { ok: false, error: `未找到部门：${cleanId}` };
    return {
      ok: true,
      index: {
        schemaVersion: 1,
        departments: normalized.departments.map((d) => {
          if (d.id.toLowerCase() !== cleanId) return d;
          const { scopeTermsEn: _prevEn, ...rest } = d;
          return {
            ...rest,
            scopeTerms: zh.terms,
            ...en.terms.length > 0 ? { scopeTermsEn: en.terms } : {}
          };
        }),
        other: [...normalized.other]
      }
    };
  }
  function moveMemberInDepartmentIndex(index, memberKey, targetDepartmentId, fallbackMember) {
    const cleanKey = String(memberKey ?? "").trim();
    if (!cleanKey) return { ok: false, error: "memberKey is required" };
    const rawTarget = typeof targetDepartmentId === "string" ? targetDepartmentId.trim().toLowerCase() : "";
    const targetId = !rawTarget || rawTarget === "other" || rawTarget === "其他" ? null : rawTarget.startsWith("dept/") ? rawTarget.slice("dept/".length) : rawTarget;
    const normalized = normalizeDepartmentIndex(index);
    if (targetId && !normalized.departments.some((d) => d.id.toLowerCase() === targetId)) {
      return { ok: false, error: `目标部门不存在：${targetId}` };
    }
    let movedEntry = null;
    const strippedDepts = normalized.departments.map((d) => {
      const kept = [];
      for (const m of d.members) {
        if (m.key === cleanKey) {
          movedEntry = m;
        } else {
          kept.push(m);
        }
      }
      return { ...d, members: kept };
    });
    const strippedOther = [];
    for (const m of normalized.other) {
      if (m.key === cleanKey) {
        movedEntry = movedEntry ?? m;
      } else {
        strippedOther.push(m);
      }
    }
    if (!movedEntry && fallbackMember && fallbackMember.key === cleanKey) {
      movedEntry = fallbackMember;
    }
    if (!movedEntry) {
      return { ok: false, error: `未找到成员 skill：${cleanKey}` };
    }
    const finalDepts = strippedDepts.map(
      (d) => targetId && d.id.toLowerCase() === targetId ? { ...d, members: [...d.members, movedEntry] } : d
    );
    const finalOther = targetId ? strippedOther : [...strippedOther, movedEntry];
    return {
      ok: true,
      index: {
        schemaVersion: 1,
        departments: finalDepts,
        other: finalOther
      }
    };
  }

  // plugins/flowdeck/src/routing/budgets.ts
  var COORDINATOR_OBJECTIVE_MAX_CHARS = 120;
  var COORDINATOR_PACK_BASE_CHARS = 4200;
  var COORDINATOR_PACK_PER_TICKET_CHARS = 850;
  var COORDINATOR_PACK_ABS_MAX_CHARS = 16e3;
  var COORDINATOR_HANDBOOK_MAX_CHARS = 2400;
  function maxCoordinatorPackChars(ticketCount) {
    const n = Number.isFinite(ticketCount) && ticketCount > 0 ? Math.floor(ticketCount) : 1;
    return Math.min(
      COORDINATOR_PACK_ABS_MAX_CHARS,
      COORDINATOR_PACK_BASE_CHARS + COORDINATOR_PACK_PER_TICKET_CHARS * n
    );
  }

  // plugins/flowdeck/src/routing/coordinator-pack.ts
  var EMBEDDED_FAILOVER_IRON_RULES = Object.freeze([
    "1. 双源取证：Worker 失败或 escalation 后先跑 `worker-show --dispatch <id> --json --full` 与 `worker-read --dispatch <id> --json --limit 10`（或读 Mailbox），严禁凭单句报错盲判。",
    "2. uncertain 硬停：命中 `starting`/`outcome_unknown`/`unverifiable`/`providerRetrying`/`modelWait` 严禁 `--retry-of` 与写冷却。",
    "3. 业务失败不冷却：`worker_done --outcome failed`/`contextFull`/`cancelled`/`agentWait` 属业务结果，不切备用、不写冷却。",
    '4. 先报冷却再重试：确认为额度/429/认证/不可用后先调 `flowdeck_routing(action="cooldown_set", ...)`，再执行 `retry-1`（仅 `worker_workspace_gone` 改用 `retry-recreate`；放弃或 `worker-abandon` 时显式 `worker-release`）。',
    '5. 耗尽/3次熔断硬门控(Q3=A)：`retry-1` 失败读 `plan.json`；备用链耗尽或 Orca Task 跨 Agent `failure_count>=3`(`circuit_broken`) 时，严禁切未配置随机 Agent 或新建替代 Task 绕过（协调者备用链用尽同样止损停等，绝不切未配置引擎），须立即止损释放残留终端并通过 Decision Gate 等人工拍板；波间新冷却先查 `flowdeck_routing(action="health")`。'
  ]);
  var COORDINATOR_HANDBOOK_HEADING = "## 4. 协调者手册";
  var COORDINATOR_HANDBOOK_ITEMS = Object.freeze([
    "1. 先读协调者包的第 1 节；有阻止项就什么都不跑。",
    "2. 所有写入都在子工作树里做，不在已安装插件读取的工作区里写（以 `orca plugin list --json` 的 `source.reference` 为准）。",
    "3. 开工顺序：集成分支和它的工作树、`run-create`、「等待裁决」任务、写 `run.json`，然后才启动第一批就绪票。",
    "4. 每收到 `worker_done` 走六步：重跑声明的检查→通过才 `--no-ff` 合回集成分支并再跑检查→关地图票解锁下游→对照 `frontierOnly` 与 `task-list --ready`→启动无阻塞就绪票至并发上限→停下等唤醒。",
    "5. 检查没过：不合回，不关票；用 `orca orchestration send --to dispatch:<id>` 把输出交回原 Worker，最多两轮；还不行就停下报告让维护者选。",
    "6. 合并冲突：先让原 Worker 把集成分支合进它自己的分支并重跑检查；做不了才停下报告。",
    "7. `orca orchestration run-current --json` 里没有这次运行的 id，就已经不是这次运行的协调者（`run-create` 不会解开会话的其他绑定，不能只看是否为空）；不建任务、不派发、不答决策门。",
    "8. 问决定用选择题，一轮问完，每题带推荐答案；问题和结论放在这一轮最后一段文字里。",
    "9. Worker 在跑时在对话里问维护者，记到「等待裁决」任务上；没有活动 Worker 时用 `gate-create` 再 `gate-resolve`。",
    "10. 维护者做过的决定必须落盘（决策门记录或票的评论），交接后不再重复提问。",
    "11. 新工作树第一步装依赖，命令写在票规格里且带目录（本仓为 `cd packages/flowdeck && npm ci`；根目录无依赖，跑 `npm ci` 会报 `EUSAGE`）；开工前先在一个新工作树里跑通一遍。",
    "12. `AGENTS.md` 的规则块是插件生成的；发现意外改动先 `git status` 和 `git diff` 查来源，不提交也不还原，写进报告。",
    "13. 先安装再请验收（只在内容哈希变化时装，不为改来源路径卸载）：在集成工作区跑 `npm run gen:contract -- --check`、`npm run build:panel`、`npm run test:scripts`、`npm run test:panel`、`npm run check`、`npm run inspect`、`orca plugin test plugins/flowdeck`（不带 `--environment local`）；比对 `orca plugin inspect plugins/flowdeck --json` 的 `result.contentHash` 与 `orca plugin list --json` 的 `source.contentHash`；不同则执行 `orca plugin install <集成工作区绝对路径>/plugins/flowdeck --json`，退出码 3 把 `--approve <指纹>` 原样交给维护者；核对 `status` 为 `running` 且哈希一致（面板未开则重新打开 FlowDeck 面板），确认 `flowdeck_context` 有应答后再发验收报告。",
    "14. 合回 `main`、推送、清理工作树和分支，各自都要维护者明确要求（可合并成一次提问），清理放在合回 `main` 和验收安装之后。",
    "15. 归错部门或 skill 加载不对：归错部门时停下该票并报告，不自己改归属、不自建替代任务，等维护者改归属重派（取消旧任务）；skill 加载不对只给原 Worker 补一句话（`orca orchestration send --to dispatch:<id>`），不新建任务。"
  ]);
  function formatCoordinatorHandbookSection(maxChars) {
    const fullLines = [COORDINATOR_HANDBOOK_HEADING, ...COORDINATOR_HANDBOOK_ITEMS];
    const cap = typeof maxChars === "number" && Number.isFinite(maxChars) ? Math.min(COORDINATOR_HANDBOOK_MAX_CHARS, Math.max(0, Math.floor(maxChars))) : COORDINATOR_HANDBOOK_MAX_CHARS;
    const fullText = fullLines.join("\n");
    if (fullText.length <= cap) {
      return { lines: fullLines, trimmed: false };
    }
    const notice = "> （协调者手册因预算裁剪，完整 15 条见规格 6.2）";
    const kept = [COORDINATOR_HANDBOOK_HEADING];
    let used = COORDINATOR_HANDBOOK_HEADING.length;
    const noticeCost = 1 + notice.length;
    for (const item of COORDINATOR_HANDBOOK_ITEMS) {
      const nextUsed = used + 1 + item.length;
      if (nextUsed + noticeCost <= cap) {
        kept.push(item);
        used = nextUsed;
      } else {
        break;
      }
    }
    if (used + noticeCost <= cap) {
      kept.push(notice);
    }
    return { lines: kept, trimmed: true };
  }
  var BARE_SAFE_ARG_RE = /^[A-Za-z0-9_./:@+=,-]+$/;
  function shellQuoteArg(arg) {
    const text = String(arg ?? "");
    if (text && BARE_SAFE_ARG_RE.test(text)) return text;
    return `'${text.replace(/'/g, `'\\''`)}'`;
  }
  function formatShellCommand(command, args = []) {
    return [command, ...args].map(shellQuoteArg).join(" ");
  }
  function sanitizeSingleLine(raw, maxLen = 120) {
    const cleaned = String(raw ?? "").replace(/[\r\n\t]+/g, " ").replace(/<!--|-->/g, "").replace(/\s{2,}/g, " ").trim();
    if (!cleaned) return "";
    return cleaned.length > maxLen ? `${cleaned.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…` : cleaned;
  }
  function createDefaultCommandBuilders(cliCommand = "orca") {
    return {
      buildRunCreateCommand({ objective, environment = "local" }) {
        const safeObj = sanitizeSingleLine(objective, COORDINATOR_OBJECTIVE_MAX_CHARS) || "FlowDeck orchestration run";
        const args = ["orchestration", "run-create", "--objective", safeObj, "--json"];
        if (environment) args.push("--environment", environment);
        return formatShellCommand(cliCommand, args);
      },
      buildDecisionTaskCreateCommand({ title = DECISION_WAIT_TASK_TITLE, environment = "local", targetServer }) {
        const args = [
          "orchestration",
          "task-create",
          "--run",
          "<run_id>",
          "--task-title",
          title,
          "--spec",
          "裁决记录任务，运行开始时创建，永不派发。",
          "--json"
        ];
        if (targetServer) args.push("--on", targetServer);
        else if (environment) args.push("--environment", environment);
        return formatShellCommand(cliCommand, args);
      },
      buildTaskCreateCommand({ taskTitle, specFile, dependsOn = [], environment = "local", targetServer }) {
        const args = [
          "orchestration",
          "task-create",
          "--run",
          "<run_id>",
          "--task-title",
          taskTitle,
          "--spec-file",
          specFile,
          "--json"
        ];
        if (dependsOn.length > 0) {
          args.push("--deps", JSON.stringify(dependsOn));
        }
        if (targetServer) args.push("--on", targetServer);
        else if (environment) args.push("--environment", environment);
        return formatShellCommand(cliCommand, args);
      },
      buildWorkerStartCommand({
        agent,
        model,
        effort,
        workspaceIsolation,
        baseBranch,
        taskIdPlaceholder,
        environment = "local",
        targetServer
      }) {
        const effectiveIsolation = targetServer ? "new-child" : workspaceIsolation;
        const args = [
          "orchestration",
          "worker-start",
          "--run",
          "<run_id>",
          "--task",
          taskIdPlaceholder,
          "--agent",
          agent,
          "--worktree",
          effectiveIsolation
        ];
        if (effectiveIsolation === "new-child" && baseBranch && baseBranch.trim()) {
          args.push("--base-branch", baseBranch.trim());
        }
        args.push("--json");
        if (model && model !== "auto") args.push("--model", model);
        if (effort && effort !== "auto" && model && model !== "auto") args.push("--effort", effort);
        if (targetServer) args.push("--on", targetServer, "--repo", "id:<repoId>");
        else if (environment) args.push("--environment", environment);
        return formatShellCommand(cliCommand, args);
      },
      buildRetryCommand({
        agent,
        model,
        effort,
        taskIdPlaceholder,
        retryOfPlaceholder,
        environment = "local",
        targetServer
      }) {
        const args = [
          "orchestration",
          "worker-start",
          "--run",
          "<run_id>",
          "--task",
          taskIdPlaceholder,
          "--retry-of",
          retryOfPlaceholder,
          "--agent",
          agent,
          "--json"
        ];
        if (!targetServer) {
          if (model && model !== "auto") args.push("--model", model);
          if (effort && effort !== "auto" && model && model !== "auto") args.push("--effort", effort);
          if (environment) args.push("--environment", environment);
        } else {
          args.push("--on", targetServer, "--repo", "id:<repoId>");
        }
        return formatShellCommand(cliCommand, args);
      },
      buildRetryRecreateWorktreeCommand({
        agent,
        model,
        effort,
        baseBranch,
        taskIdPlaceholder,
        retryOfPlaceholder,
        environment = "local",
        targetServer
      }) {
        const args = [
          "orchestration",
          "worker-start",
          "--run",
          "<run_id>",
          "--task",
          taskIdPlaceholder,
          "--retry-of",
          retryOfPlaceholder,
          "--worktree",
          "new-child"
        ];
        if (baseBranch && baseBranch.trim()) {
          args.push("--base-branch", baseBranch.trim());
        }
        args.push("--agent", agent, "--json");
        if (!targetServer) {
          if (model && model !== "auto") args.push("--model", model);
          if (effort && effort !== "auto" && model && model !== "auto") args.push("--effort", effort);
          if (environment) args.push("--environment", environment);
        } else {
          args.push("--on", targetServer, "--repo", "id:<repoId>");
        }
        return formatShellCommand(cliCommand, args);
      }
    };
  }
  function renderDependencyEdgeSuffix(task) {
    const edges = Array.isArray(task.dependencyEdges) ? task.dependencyEdges : [];
    if (edges.length > 0) {
      return edges.map((e) => `#${e.from}（${e.label}）`).join("、");
    }
    if (Array.isArray(task.effectiveDependsOn) && task.effectiveDependsOn.length > 0) {
      return task.effectiveDependsOn.map((d) => `#${d}（${EDGE_LABEL_ARTIFACT}）`).join("、");
    }
    return "";
  }
  function renderCoordinatorPackVariant(input, opts) {
    const N = Math.max(1, input.tasks.length);
    const cleanObjective = sanitizeSingleLine(input.objective, opts.ultraCompactHeader ? 48 : 100);
    const branch = sanitizeSingleLine(input.integrationBranch, 120) || `integrate/${input.planId}`;
    const baseCommitDisp = input.baseCommit ? sanitizeSingleLine(input.baseCommit, 12) : "未记录";
    const ceiling = Number.isInteger(input.concurrencyCeiling) && input.concurrencyCeiling >= 1 ? input.concurrencyCeiling : 1;
    const runJsonPath = input.runJsonPath || defaultRunJsonPath(input.planJsonPath);
    const decisionTaskTitle = input.decisionTaskTitle || DECISION_WAIT_TASK_TITLE;
    const decisionTaskCmd = input.decisionTaskCreateCommand || createDefaultCommandBuilders().buildDecisionTaskCreateCommand({
      title: decisionTaskTitle,
      environment: "local"
    });
    const lines = opts.ultraCompactHeader ? [
      `# FlowDeck Pack (${input.planId}) · 票:${N} · 并发上限:${ceiling}`,
      `- 计划:\`plan.json\` · 运行记录:\`run.json\``
    ] : [
      `# FlowDeck Coordinator Pack (${input.planId})`,
      `- 目标：${cleanObjective}`,
      `- 工作区：\`${input.workspaceDir}\` · Host: \`${input.hostKind}\` · 票数: ${N} · 并发上限: ${ceiling}`,
      `- 完整计划：\`${input.planJsonPath}\` · 运行记录：\`${runJsonPath}\``
    ];
    const disclosures = (input.disclosures ?? []).filter(Boolean);
    if (disclosures.length > 0 && !opts.ultraCompactHeader) {
      if (opts.collapseDisclosures) {
        lines.push(`- 预检披露：${disclosures.length} 项（见 \`plan.json\`）`);
      } else {
        lines.push(`- 预检披露：${disclosures.slice(0, 4).join("；")}`);
      }
    }
    lines.push("");
    if (input.principleChecklist) {
      lines.push(
        ...formatPlanPrinciplesSection(input.principleChecklist, {
          compact: opts.compactChecklist,
          ultraCompact: opts.ultraCompactHeader === true
        })
      );
    } else {
      lines.push(
        "## 1. 计划自检结果",
        "- 结论：计划自检 7 项通过（包内若含阻止项禁止执行任何启动命令）"
      );
    }
    lines.push(
      "",
      "## 2. 集成分支与启动命令",
      `- 集成分支：\`${branch}\`（起点提交：\`${baseCommitDisp}\`，并发上限：${ceiling}）`,
      opts.ultraCompactHeader ? `- Run：\`${input.runCreateCommand}\`` : `- 创建 Run：\`${input.runCreateCommand}\`（完成后将 \`runId\` 写入 \`${runJsonPath}\`）`,
      `- 「${decisionTaskTitle}」（永不派发）：\`${decisionTaskCmd}\``
    );
    if (opts.compactSixSteps) {
      lines.push(
        `- 六步（合回一张、解锁一批）：1.重跑声明检查→2.\`--no-ff\`合回\`${branch}\`→3.\`flowdeck_issue_patch(close=true)\`关票解锁下游→4.对照\`frontierOnly\`与\`task-list --ready\`→5.启动就绪票至上限(${ceiling})→6.停下等唤醒（活动时裁决记「${decisionTaskTitle}」）。`
      );
      if (opts.ultraCompactHeader) {
        lines.push(
          "- 归错部门/skill(4.3)：只停报不自改；换归属=停旧取消+建新任务(`--retry-of`换不了)；skill不对=`send --to dispatch:<id>`补一句。"
        );
      } else {
        lines.push(
          "- 归错部门/skill不对（4.3）：停该票并报告原话，严禁自行改归属；换归属=`worker-stop`+`task-update --status failed --result 'cancelled: ...'`+新建同票任务（`--retry-of`换不了）；仅skill不对=`orca orchestration send --to dispatch:<id>`补一句话，不新建任务。"
        );
      }
    } else {
      lines.push(
        "### 合回一张、解锁一批（六步走向）",
        "无阻塞就执行、互不阻塞可并行（不再按固定波次）；每收到 `worker_done` 走六步后停下等唤醒：",
        "1. 在票的工作树重跑声明的检查（未过交回原 Worker 最多两轮，不关票）；",
        `2. 通过才 \`--no-ff\` 合回 \`${branch}\`（冲突先让原 Worker 合入集成分支并重跑检查）；`,
        "3. 用 `flowdeck_issue_patch(close=true)` 关闭地图上对应的票（评论写提交与检查结果），被它阻塞的票随之解除阻塞；",
        "4. 读 `flowdeck_map_snapshot(frontierOnly=true)` 对照 `task-list --run <run_id> --ready --json`；",
        `5. 启动所有无阻塞就绪票至并发上限（${ceiling}）；`,
        `6. 停下等唤醒（有活动 Worker 时裁决记在「${decisionTaskTitle}」任务上）。`,
        "### 归错部门或 skill 加载不对（规格 4.3）",
        "- 发现归错部门（Worker 回报或维护者指出）：停下该票，报告违反的原则和 Worker 原话；**禁止协调者自行改归属**；互不依赖的票照常推进。",
        `- 维护者下令改归属重派（同票、正文除归属外不变、不放宽写权限）：角色说明在任务规格里，\`--retry-of\` 换不了，必须取消旧任务并新建任务（\`orca orchestration worker-stop --dispatch <old_dispatch> --json\` + \`orca orchestration task-update --id <old_task> --status failed --result 'cancelled: replaced by <new_task>' --json\` + \`task-create --spec-file <new_spec>\` + \`worker-start --base-branch ${branch}\`），保证同票仅一条活动任务。`,
        "- 仅 skill 加载不对（漏载或载错）：不新建任务，给同一个 Worker 补一句话（`orca orchestration send --to dispatch:<dispatch_id> --subject '补充加载成员 skill' --body '<说明>'`）。"
      );
    }
    const orderedTasks = [...input.tasks].sort((a, b) => a.wave - b.wave);
    if (!opts.ultraCompactHeader) {
      lines.push("### 初始启动顺序与命令（任务与票一一对应，按阻塞边解锁）");
    }
    let omittedRetries = false;
    for (const t of orderedTasks) {
      const depStr = renderDependencyEdgeSuffix(t);
      const permTag = t.writeTools === false ? "只读" : "可写";
      if (input.smartRoutingEffective) {
        const roleTag = t.roleKey ? `${t.roleKey}` : "";
        if (opts.compactTaskMeta) {
          lines.push(`- **#${t.ticketKey}** (${t.track}|${roleTag}|${t.selectedAgent}|${t.workspaceIsolation}|${permTag})`);
        } else {
          const roleDisp = t.roleName && t.roleKey ? `${t.roleName} (\`${t.roleKey}\`)` : roleTag;
          const decisionSuffix = t.hopIndex > 0 ? ` [${t.routingDecision} hop#${t.hopIndex}]` : "";
          lines.push(
            `- **#${t.ticketKey}** · ${t.track} · ${roleDisp} · \`${t.selectedAgent}\` · \`${t.workspaceIsolation}\` · ${permTag}${decisionSuffix}`
          );
        }
        if (opts.includeTaskNotes && t.note) {
          lines.push(`  - 注：${sanitizeSingleLine(t.note, 100)}`);
        }
      } else {
        lines.push(`- **#${t.ticketKey}** · \`${t.selectedAgent}\` · \`${t.workspaceIsolation}\` · ${permTag}`);
      }
      if (depStr) {
        lines.push(`  - 依赖边：${depStr}`);
      }
      lines.push(`  - create: \`${t.taskCreateCommand}\``);
      lines.push(`  - start: \`${t.workerStartCommand}\``);
      if (input.smartRoutingEffective && t.retryRecipes.length > 0) {
        const shouldInline = opts.inlineRetriesFromWave === "all" || opts.inlineRetriesFromWave === "wave0" && t.wave === 0;
        if (shouldInline) {
          const retry1 = t.retryRecipes[0];
          lines.push(`  - retry-1 (${retry1.agent}): \`${retry1.retryCommand}\``);
          if (retry1.retryRecreateWorktreeCommand) {
            if (opts.includeRetryRecreate) {
              lines.push(`  - retry-recreate (仅 worker_workspace_gone): \`${retry1.retryRecreateWorktreeCommand}\``);
            } else {
              omittedRetries = true;
            }
          }
        } else {
          omittedRetries = true;
        }
      }
    }
    if (input.smartRoutingEffective && omittedRetries) {
      lines.push("", opts.ultraCompactHeader ? "> Retry: `plan.json`" : `> Retry commands: \`${input.planJsonPath}\``);
    }
    if (input.smartRoutingEffective) {
      lines.push("", "## 3. 容灾 5 步铁律", ...EMBEDDED_FAILOVER_IRON_RULES);
    } else {
      lines.push(
        "",
        "## 3. 执行纪律",
        "1. 先建 Run 与「等待裁决」任务，再按无阻塞前沿启动就绪票，启动后停止等待反应式唤醒。",
        "2. 遇阻塞或失败直接通过裁决门或对话回报人工拍板，不自造替代任务。"
      );
    }
    if (!opts.omitHandbook) {
      const handbook = formatCoordinatorHandbookSection(opts.handbookMaxChars);
      lines.push("", ...handbook.lines);
    }
    return `${lines.join("\n")}
`;
  }
  function buildCoordinatorPack(input) {
    const maxChars = maxCoordinatorPackChars(input.tasks.length);
    let md = renderCoordinatorPackVariant(input, {
      includeTaskNotes: true,
      collapseDisclosures: false,
      inlineRetriesFromWave: "all",
      includeRetryRecreate: true,
      compactTaskMeta: false,
      compactChecklist: false,
      compactSixSteps: false
    });
    if (md.length <= maxChars) {
      return { markdown: md, chars: md.length, maxChars, trimStageApplied: 0 };
    }
    md = renderCoordinatorPackVariant(input, {
      includeTaskNotes: true,
      collapseDisclosures: false,
      inlineRetriesFromWave: "wave0",
      includeRetryRecreate: false,
      compactTaskMeta: false,
      compactChecklist: false,
      compactSixSteps: false
    });
    if (md.length <= maxChars) {
      return { markdown: md, chars: md.length, maxChars, trimStageApplied: 1 };
    }
    md = renderCoordinatorPackVariant(input, {
      includeTaskNotes: true,
      collapseDisclosures: false,
      inlineRetriesFromWave: "none",
      includeRetryRecreate: false,
      compactTaskMeta: false,
      compactChecklist: false,
      compactSixSteps: false
    });
    if (md.length <= maxChars) {
      return { markdown: md, chars: md.length, maxChars, trimStageApplied: 1 };
    }
    md = renderCoordinatorPackVariant(input, {
      includeTaskNotes: false,
      collapseDisclosures: false,
      inlineRetriesFromWave: "none",
      includeRetryRecreate: false,
      compactTaskMeta: true,
      compactChecklist: true,
      compactSixSteps: false
    });
    if (md.length <= maxChars) {
      return { markdown: md, chars: md.length, maxChars, trimStageApplied: 2 };
    }
    md = renderCoordinatorPackVariant(input, {
      includeTaskNotes: false,
      collapseDisclosures: true,
      inlineRetriesFromWave: "none",
      includeRetryRecreate: false,
      compactTaskMeta: true,
      compactChecklist: true,
      compactSixSteps: true
    });
    if (md.length <= maxChars) {
      return { markdown: md, chars: md.length, maxChars, trimStageApplied: 2 };
    }
    const compactTasks = input.tasks.map((t) => ({
      ...t,
      taskCreateCommand: t.taskCreateCommand.replace(
        /--task-title\s+(?:'[^']*'|\S+)/,
        `--task-title '[#${t.ticketKey}]'`
      )
    }));
    const compactRunCreate = input.runCreateCommand.replace(
      /--objective\s+(?:'[^']*'|\S+)/,
      `--objective ${shellQuoteArg(sanitizeSingleLine(input.objective, 40) || "FlowDeck run")}`
    );
    const compactInput = {
      ...input,
      runCreateCommand: compactRunCreate,
      tasks: compactTasks
    };
    const stage3Opts = {
      includeTaskNotes: false,
      collapseDisclosures: true,
      inlineRetriesFromWave: "none",
      includeRetryRecreate: false,
      compactTaskMeta: true,
      compactChecklist: true,
      compactSixSteps: true,
      ultraCompactHeader: true
    };
    md = renderCoordinatorPackVariant(compactInput, stage3Opts);
    if (md.length <= maxChars) {
      return { markdown: md, chars: md.length, maxChars, trimStageApplied: 3 };
    }
    const prefixWithoutHandbook = renderCoordinatorPackVariant(compactInput, {
      ...stage3Opts,
      omitHandbook: true
    });
    const remainingForHandbook = maxChars - prefixWithoutHandbook.length - 1;
    md = renderCoordinatorPackVariant(compactInput, {
      ...stage3Opts,
      handbookMaxChars: Math.max(0, remainingForHandbook)
    });
    return { markdown: md, chars: md.length, maxChars, trimStageApplied: 3 };
  }
  function defaultRunJsonPath(planJsonPath) {
    const cut = Math.max(planJsonPath.lastIndexOf("/"), planJsonPath.lastIndexOf("\\"));
    return `${cut >= 0 ? planJsonPath.slice(0, cut + 1) : ""}run.json`;
  }

  // plugins/flowdeck/src/routing/plan-principles.ts
  var DECISION_WAIT_TASK_TITLE = "等待裁决";
  var EDGE_LABEL_ARTIFACT = "要它的成果";
  var WRITABLE_MAP_LABELS2 = /* @__PURE__ */ new Set([
    "wayfinder:task",
    "wayfinder:prototype"
  ]);
  var DECLARED_CHECKS_HEADING_RE = /^#{1,4}\s*(?:声明的检查(?:$|[\s:：(\[（【-])|declared\s+checks?\b)/i;
  var INLINE_DECLARED_CHECKS_RE = /^(?:[-*]\s*)?(?:声明的检查|declared\s+checks?)\s*[:：]\s*(.+)$/i;
  var WAYPOINT_HEADING_RE = /^#{1,4}\s*(?:(?:路标|改动范围|范围)(?:$|[\s:：(\[（【-])|(?:waypoints?|scope|files?)\b)/i;
  var PLACEHOLDER_CHECK_RE = /^(?:无|无检查|待定|待补|略|todo|tbd|none|n\/a|-+|（未声明[^）]*）|\(none\))$/i;
  var COMMAND_IN_CHECKS_RE = /`[^`\r\n]+`|\b(?:npm|pnpm|yarn|bun|npx|node|orca|pytest|python3?|cargo|go\s+test|make|sh|bash|zsh|tsc|eslint|vitest|jest|playwright|curl|git|mvn|gradle|dotnet)\b|(?:^|[\s(])\.\/[A-Za-z0-9._/-]+/i;
  var EXPECTED_RESULT_IN_CHECKS_RE = /通过|全部|成功|无错|无报错|零失败|无失败|一致|应答|返回|输出|预期|期望|退出码|正常|不报错|有效|pass(?:es|ed|ing)?|ok\b|green|exit\s*0|0\s*(?:fail|error)|zero\s*(?:fail|error)|succeed(?:s|ed)?|expect(?:ed|s)?|status\s+running|=>|->|>=|<=|==/i;
  var PATH_LIKE_TOKEN_RE = /(?:`[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+(?::\d+(?:-\d+)?)?`|(?:^|[\s（(「【:：'"`])(?:packages|plugins|src|docs|scripts|tests|app|lib|cmd|internal)\/[A-Za-z0-9._/-]+|`[A-Za-z0-9._-]+\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|json|md|yaml|yml|css|html|py|go|rs)`)/i;
  var COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/i;
  var VALID_GIT_BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{1,120}$/;
  function isNonEmptyString2(v) {
    return typeof v === "string" && v.trim().length > 0;
  }
  function buildDefaultIntegrationBranch(planId, objective) {
    const safePlan = String(planId ?? "").trim().replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
    const asciiSlug = String(objective ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 28).replace(/-+$/g, "");
    const shortSuffix = safePlan.slice(-12) || "run";
    if (asciiSlug.length >= 3) {
      return `integrate/${asciiSlug}-${shortSuffix}`;
    }
    return `integrate/${safePlan || "run"}`;
  }
  function extractDeclaredChecks(input) {
    let rawText = "";
    if (typeof input.declaredChecks === "string" && input.declaredChecks.trim()) {
      rawText = input.declaredChecks.trim();
    } else if (Array.isArray(input.declaredChecks)) {
      rawText = input.declaredChecks.filter(isNonEmptyString2).map((s) => s.trim()).join("\n");
    }
    if (!rawText && isNonEmptyString2(input.body)) {
      const lines = input.body.split(/\r?\n/);
      let inSection = false;
      const captured = [];
      for (const line of lines) {
        if (DECLARED_CHECKS_HEADING_RE.test(line.trim())) {
          inSection = true;
          continue;
        }
        if (inSection) {
          if (/^#{1,4}\s+/.test(line.trim())) {
            break;
          }
          captured.push(line);
          continue;
        }
        const inlineMatch = INLINE_DECLARED_CHECKS_RE.exec(line.trim());
        if (inlineMatch?.[1]) {
          captured.push(inlineMatch[1].trim());
        }
      }
      rawText = captured.join("\n").trim();
    }
    if (!rawText || PLACEHOLDER_CHECK_RE.test(rawText.replace(/\s+/g, " ").trim())) {
      return {
        present: false,
        text: "",
        hasCommand: false,
        hasExpectedResult: false,
        valid: false,
        missingReason: "缺少「声明的检查」一节"
      };
    }
    const hasCommand = COMMAND_IN_CHECKS_RE.test(rawText);
    const hasExpectedResult = EXPECTED_RESULT_IN_CHECKS_RE.test(rawText);
    if (!hasCommand && !hasExpectedResult) {
      return {
        present: true,
        text: rawText,
        hasCommand: false,
        hasExpectedResult: false,
        valid: false,
        missingReason: "「声明的检查」缺少可执行命令和预期结果"
      };
    }
    if (!hasCommand) {
      return {
        present: true,
        text: rawText,
        hasCommand: false,
        hasExpectedResult: true,
        valid: false,
        missingReason: "「声明的检查」缺少可执行命令"
      };
    }
    if (!hasExpectedResult) {
      return {
        present: true,
        text: rawText,
        hasCommand: true,
        hasExpectedResult: false,
        valid: false,
        missingReason: "「声明的检查」缺少预期结果说明"
      };
    }
    return {
      present: true,
      text: rawText,
      hasCommand: true,
      hasExpectedResult: true,
      valid: true,
      missingReason: null
    };
  }
  function extractReadonlyWaypoints(input) {
    const hints = [];
    const seen = /* @__PURE__ */ new Set();
    const addHint = (h2) => {
      const clean = h2.trim();
      if (!clean || seen.has(clean)) return;
      seen.add(clean);
      hints.push(clean);
    };
    if (Array.isArray(input.files)) {
      for (const f of input.files) {
        if (isNonEmptyString2(f)) addHint(f);
      }
    }
    const body = isNonEmptyString2(input.body) ? input.body : "";
    const title = isNonEmptyString2(input.title) ? input.title : "";
    if (body) {
      const lines = body.split(/\r?\n/);
      let inWaypointSection = false;
      for (const line of lines) {
        const trimmed = line.trim();
        if (WAYPOINT_HEADING_RE.test(trimmed)) {
          inWaypointSection = true;
          continue;
        }
        if (inWaypointSection) {
          if (/^#{1,4}\s+/.test(trimmed)) {
            inWaypointSection = false;
          } else if (trimmed && !PLACEHOLDER_CHECK_RE.test(trimmed)) {
            addHint(trimmed.replace(/^[-*]\s*/, ""));
          }
        }
      }
    }
    const combined = `${title}
${body}`;
    if (hints.length === 0 && PATH_LIKE_TOKEN_RE.test(combined)) {
      const matches = combined.match(
        /`[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+(?::\d+(?:-\d+)?)?`|(?:packages|plugins|src|docs|scripts|tests|app|lib)\/[A-Za-z0-9._/-]+|`[A-Za-z0-9._-]+\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|json|md|yaml|yml|css|html|py|go|rs)`/g
      );
      if (matches) {
        for (const m of matches.slice(0, 8)) {
          addHint(m.replace(/^`|`$/g, ""));
        }
      }
    }
    return {
      hasWaypoints: hints.length > 0,
      hints
    };
  }
  function extractBaseBranchesFromCommand(command) {
    if (!command) return [];
    const out = [];
    const re = /--base-branch(?:\s+|=)(?:'([^']+)'|"([^"]+)"|(\S+))/g;
    let m;
    while ((m = re.exec(command)) !== null) {
      const val = (m[1] ?? m[2] ?? m[3] ?? "").trim();
      if (val) out.push(val);
    }
    return out;
  }
  function hasWritableMapLabel(labels) {
    if (!Array.isArray(labels)) return false;
    return labels.some((l) => isNonEmptyString2(l) && WRITABLE_MAP_LABELS2.has(l.trim().toLowerCase()));
  }
  function evaluatePlanPrinciples(input) {
    const tickets = Array.isArray(input.tickets) ? input.tickets : [];
    const items = [];
    {
      const badKeys = [];
      const details = [];
      for (const t of tickets) {
        const expectedWritable = inferTicketWriteTools({
          labels: t.labels,
          ticketKind: t.ticketKind,
          enableWriteTools: t.enableWriteTools,
          readOnly: t.readOnly
        });
        const explicitCodeLabel = hasWritableMapLabel(t.labels);
        if ((expectedWritable || explicitCodeLabel) && t.writeTools !== true) {
          badKeys.push(t.ticketKey);
          details.push(`#${t.ticketKey} 是改代码票，但计划只给了只读权限（权限必须跟着票，不从角色继承）`);
        }
      }
      items.push({
        id: "P1",
        name: "改代码的票必须拿到可写权限",
        severity: "blocking",
        status: badKeys.length > 0 ? "blocking" : "pass",
        summary: badKeys.length > 0 ? `${badKeys.length} 张改代码票未拿到可写权限` : "所有改代码票均已获得可写权限",
        details,
        ticketKeys: badKeys,
        quickFixHint: badKeys.length > 0 ? "确认票面标签与可写权限一致，不从角色继承只读属性" : null
      });
    }
    {
      const branch = isNonEmptyString2(input.integrationBranch) ? input.integrationBranch.trim() : "";
      const baseCommit = isNonEmptyString2(input.baseCommit) ? input.baseCommit.trim() : "";
      const details = [];
      const badKeys = [];
      const distinctBranches = /* @__PURE__ */ new Set();
      if (branch) distinctBranches.add(branch);
      if (Array.isArray(input.integrationBranches)) {
        for (const b of input.integrationBranches) {
          if (isNonEmptyString2(b)) distinctBranches.add(b.trim());
        }
      }
      if (!branch || !VALID_GIT_BRANCH_RE.test(branch)) {
        details.push("计划未写明有效的集成分支（每次运行必须有且只有一条集成分支）");
      }
      if (distinctBranches.size > 1) {
        details.push(`检测到多条集成分支（${[...distinctBranches].join("、")}），一次运行只能有一条集成分支`);
      }
      if (!input.skipBaseCommitCheck) {
        if (!baseCommit || !COMMIT_SHA_RE.test(baseCommit)) {
          details.push("集成分支的起点提交（baseCommit）未记录");
        }
      }
      const implTickets = tickets.filter((t) => t.writeTools === true);
      const enforceBaseBranch = input.isGitRepo !== false;
      if (enforceBaseBranch) {
        for (const t of implTickets) {
          const cmd = isNonEmptyString2(t.workerStartCommand) ? t.workerStartCommand : "";
          const foundBranches = extractBaseBranchesFromCommand(cmd);
          if (!cmd || foundBranches.length === 0) {
            badKeys.push(t.ticketKey);
            details.push(`#${t.ticketKey} 启动命令缺少 --base-branch ${branch || "<集成分支>"}`);
          } else if (branch && !foundBranches.every((b) => b === branch)) {
            badKeys.push(t.ticketKey);
            details.push(
              `#${t.ticketKey} 启动命令的 --base-branch（${foundBranches.join("、")}）与计划集成分支（${branch}）不一致`
            );
          } else if (!/--worktree(?:\s+|=)new-child\b/.test(cmd)) {
            badKeys.push(t.ticketKey);
            details.push(`#${t.ticketKey} 启动命令缺少 --worktree new-child`);
          }
        }
      }
      items.push({
        id: "P2",
        name: "依赖票建立在集成分支与起点提交之上",
        severity: "blocking",
        status: details.length > 0 ? "blocking" : "pass",
        summary: details.length > 0 ? `集成分支或启动命令缺少 --base-branch（${details.length} 项）` : `集成分支 ${branch}${baseCommit ? ` @ ${baseCommit.slice(0, 7)}` : ""}，全部实现票均带 --base-branch`,
        details,
        ticketKeys: badKeys,
        quickFixHint: details.length > 0 ? "确认计划写明唯一集成分支、起点提交与每张实现票的 --base-branch 参数" : null
      });
    }
    {
      const badKeys = [];
      const details = [];
      for (const t of tickets) {
        if (t.writeTools !== true) continue;
        const extracted = extractDeclaredChecks({
          body: t.body,
          declaredChecks: t.declaredChecks
        });
        if (!extracted.valid) {
          badKeys.push(t.ticketKey);
          details.push(`#${t.ticketKey}：${extracted.missingReason ?? "缺少「声明的检查」"}`);
        } else if (isNonEmptyString2(t.specMarkdown) && !t.specMarkdown.includes("声明的检查")) {
          badKeys.push(t.ticketKey);
          details.push(`#${t.ticketKey}：生成的规格文件缺少「声明的检查」一节`);
        }
      }
      items.push({
        id: "P3",
        name: "每张实现票声明检查",
        severity: "blocking",
        status: badKeys.length > 0 ? "blocking" : "pass",
        summary: badKeys.length > 0 ? `${badKeys.length} 张实现票缺少有效的「声明的检查」（命令与预期结果）` : "所有实现票均已声明检查命令与预期结果",
        details,
        ticketKeys: badKeys,
        quickFixHint: badKeys.length > 0 ? "在票正文补充「## 声明的检查」一节，写明检查命令与预期结果" : null
      });
    }
    {
      const warnKeys = [];
      const details = [];
      for (const t of tickets) {
        const assignment = t.assignment ?? matchTicketAssignment({
          ticket: {
            title: t.title,
            body: t.body,
            labels: t.labels,
            roleKey: t.roleKey,
            ticketKind: t.ticketKind,
            enableWriteTools: t.enableWriteTools
          },
          track: t.track ?? "balanced",
          departmentIndex: input.departmentIndex,
          defaultRoles: input.defaultRoles,
          memberSkills: input.memberSkills
        });
        if (assignment.source === "explicit" && assignment.kind === "department" && assignment.department) {
          const dept = assignment.department;
          const titleText = isNonEmptyString2(t.title) ? t.title.trim() : "";
          const labelText = Array.isArray(t.labels) ? t.labels.filter(isNonEmptyString2).map((l) => l.trim()).join(" ") : "";
          const titleAndLabels = [titleText, labelText].filter(Boolean).join("\n");
          const titleAndLabelsLower = titleAndLabels.toLowerCase();
          const bodyFocus = extractTicketBodyForMatching(t.body);
          const bodyFocusLower = bodyFocus.toLowerCase();
          const intersects = dept.scopeTerms.some((term) => {
            const hitHead = scopeTermMatchesText(term, titleAndLabels, titleAndLabelsLower);
            const hitBody = !isShortAsciiScopeTerm(term) && scopeTermMatchesText(term, bodyFocus, bodyFocusLower);
            return hitHead || hitBody;
          });
          if (!intersects) {
            warnKeys.push(t.ticketKey);
            const scopeDesc = dept.scopeTerms.length > 0 ? dept.scopeTerms.join("、") : "空范围";
            details.push(
              `#${t.ticketKey} 显式指定了「${dept.name}」，但票面与管辖范围（${scopeDesc}）无词项相交`
            );
          }
        }
      }
      items.push({
        id: "P4",
        name: "部门归属与票对得上",
        severity: "warning",
        status: warnKeys.length > 0 ? "warning" : "pass",
        summary: warnKeys.length > 0 ? `${warnKeys.length} 张票的显式部门归属与票面词项无交集` : "部门归属均与票面相符",
        details,
        ticketKeys: warnKeys,
        quickFixHint: warnKeys.length > 0 ? "可一键改为默认归属，或核对显式指定的部门" : null
      });
    }
    {
      const warnKeys = [];
      const details = [];
      for (const t of tickets) {
        if (t.writeTools !== false) continue;
        const wp = extractReadonlyWaypoints({
          title: t.title,
          body: t.body,
          files: t.files
        });
        if (!wp.hasWaypoints) {
          warnKeys.push(t.ticketKey);
          details.push(`#${t.ticketKey} 是只读票但缺少文件路径或范围路标`);
        }
      }
      items.push({
        id: "P5",
        name: "只读票带路标",
        severity: "warning",
        status: warnKeys.length > 0 ? "warning" : "pass",
        summary: warnKeys.length > 0 ? `${warnKeys.length} 张只读票缺少文件或范围路标` : "只读票均带路标（或本批无只读票）",
        details,
        ticketKeys: warnKeys,
        quickFixHint: warnKeys.length > 0 ? "在只读票中补充 files 或正文文件/目录路径提示" : null
      });
    }
    {
      const cap = input.concurrencyCeiling;
      const validCap = typeof cap === "number" && Number.isInteger(cap) && cap >= 1;
      items.push({
        id: "P6",
        name: "并发上限写在计划里",
        severity: "blocking",
        status: validCap ? "pass" : "blocking",
        summary: validCap ? `计划并发上限：${cap}` : "计划缺少有效的并发上限（需为 >= 1 的整数）",
        details: validCap ? [] : ["计划未写明正整数并发上限（concurrencyCeiling）"],
        ticketKeys: [],
        quickFixHint: validCap ? null : "在计划或路由配置中指定正整数并发上限"
      });
    }
    {
      const badKeys = [];
      const details = [];
      const seenCounts = /* @__PURE__ */ new Map();
      for (const t of tickets) {
        const k = t.ticketKey.trim();
        seenCounts.set(k, (seenCounts.get(k) ?? 0) + 1);
      }
      for (const [k, count] of seenCounts.entries()) {
        if (count > 1) {
          badKeys.push(k);
          details.push(`#${k} 在本计划中重复出现 ${count} 次，违反「一张票同时只有一条活动任务」`);
        }
      }
      const checkedLive = /* @__PURE__ */ new Set();
      for (const t of tickets) {
        const k = t.ticketKey.trim();
        if (checkedLive.has(k)) continue;
        checkedLive.add(k);
        const fromMap = input.activeTasksByTicket?.[k] ?? 0;
        const fromTicket = typeof t.activeTaskCount === "number" ? t.activeTaskCount : 0;
        const activeCount = Math.max(fromMap, fromTicket);
        if (activeCount >= 1) {
          if (!badKeys.includes(k)) badKeys.push(k);
          details.push(
            `#${k} 已有 ${activeCount} 条未取消的活动任务，请先取消旧任务后再重派或启动`
          );
        }
      }
      items.push({
        id: "P7",
        name: "一张票同时只有一条活动任务",
        severity: "blocking",
        status: badKeys.length > 0 ? "blocking" : "pass",
        summary: badKeys.length > 0 ? `${badKeys.length} 张票存在重复或未取消的旧活动任务` : "每张票均只对应一条活动任务",
        details,
        ticketKeys: badKeys,
        quickFixHint: badKeys.length > 0 ? "先取消旧任务并去除计划内重复票号" : null
      });
    }
    {
      const packInput = input.coordinatorPackInput;
      const maxChars = maxCoordinatorPackChars(
        packInput && Array.isArray(packInput.tasks) ? packInput.tasks.length : tickets.length
      );
      const builder = input.coordinatorPackBuilder ?? buildCoordinatorPack;
      const usable = packInput && isNonEmptyString2(packInput.planId) && isNonEmptyString2(packInput.runCreateCommand);
      if (!usable) {
        items.push({
          id: "P8",
          name: "协调者包在上限内",
          severity: "blocking",
          status: "pass",
          summary: `协调者包预算启动时校验（上限约 ${maxChars} 字）`,
          details: [`此处无协调者包材料，仅标注预算；启动时协调者包会按 ${maxChars} 字上限完整校验`],
          ticketKeys: [],
          quickFixHint: null
        });
      } else {
        const probeItems = [
          ...items,
          {
            id: "P8",
            name: "协调者包在上限内",
            severity: "blocking",
            status: "pass",
            summary: "",
            details: [],
            ticketKeys: [],
            quickFixHint: null
          }
        ];
        const probeChecklist = {
          passed: true,
          hasBlocking: false,
          blockingCount: 0,
          warningCount: 0,
          passedCount: probeItems.length,
          summaryLine: `计划自检 ${probeItems.length} 项通过`,
          items: probeItems
        };
        const built = builder({ ...packInput, principleChecklist: probeChecklist });
        const overflow = built.chars - maxChars;
        items.push({
          id: "P8",
          name: "协调者包在上限内",
          severity: "blocking",
          status: overflow > 0 ? "blocking" : "pass",
          summary: overflow > 0 ? `协调者包超出上限 ${overflow} 字（${built.chars}/${maxChars}）` : `协调者包在上限内（${built.chars}/${maxChars}）`,
          details: overflow > 0 ? [`协调者包渲染结果 ${built.chars} 字，超出上限 ${maxChars} 字 ${overflow} 字（裁剪到第 ${built.trimStageApplied} 级仍超）`] : [],
          ticketKeys: [],
          quickFixHint: overflow > 0 ? "把地图拆小，或减少票数，再重新自动派发" : null
        });
      }
    }
    let blockingCount = 0;
    let warningCount = 0;
    let passedCount = 0;
    for (const item of items) {
      if (item.status === "blocking") blockingCount += 1;
      else if (item.status === "warning") warningCount += 1;
      else passedCount += 1;
    }
    const hasBlocking = blockingCount > 0;
    const passed = !hasBlocking;
    const summaryLine = hasBlocking ? `计划自检未通过（${blockingCount} 项阻止，${warningCount} 项提示，禁止启动）` : warningCount > 0 ? `计划自检通过（${passedCount}/${items.length} 通过，${warningCount} 项提示）` : `计划自检 ${items.length} 项通过`;
    return {
      passed,
      hasBlocking,
      blockingCount,
      warningCount,
      passedCount,
      summaryLine,
      items
    };
  }
  function formatPlanPrinciplesSection(checklist, opts) {
    const lines = ["## 1. 计划自检结果"];
    const badge = (item) => item.status === "pass" ? `${item.id}:通过` : item.status === "warning" ? `${item.id}:提示` : `${item.id}:阻止`;
    if (opts?.ultraCompact) {
      lines.push(
        `- ${checklist.summaryLine}（${checklist.items.map(badge).join("/")}；有阻止项禁跑）`
      );
      return lines;
    }
    lines.push(`- 结论：${checklist.summaryLine}（包内若含阻止项禁止执行任何启动命令）`);
    lines.push(`- 清单：${checklist.items.map(badge).join(" · ")}`);
    if (!opts?.compact) {
      for (const item of checklist.items) {
        if (item.status === "pass") continue;
        const tag = item.status === "blocking" ? "阻止" : "提示";
        const detail = item.details.length > 0 ? item.details.slice(0, 3).join("；") : item.summary;
        lines.push(`- [${tag}] ${item.id} ${item.name}：${detail}`);
      }
    } else {
      const nonPass = checklist.items.filter((i) => i.status !== "pass");
      if (nonPass.length > 0) {
        lines.push(
          `- 关注项：${nonPass.map((i) => `${i.id}(${i.status === "blocking" ? "阻止" : "提示"}) ${i.summary}`).join("；")}`
        );
      }
    }
    return lines;
  }

  // plugins/flowdeck/src/work-route-urgency.ts
  var COORDINATOR_ATTENTION_STATES = Object.freeze([
    "uncertain_attention",
    "chain_exhausted",
    "pinned_blocked",
    "successor_start_failed"
  ]);
  var COORDINATOR_ATTENTION_STATE_SET = new Set(COORDINATOR_ATTENTION_STATES);
  function isCoordinatorFailoverAttentionState(state) {
    return typeof state === "string" && COORDINATOR_ATTENTION_STATE_SET.has(state);
  }
  var SEVERITY_RANK = Object.freeze({
    blocked: 3,
    waiting: 2,
    working: 1
  });
  var PENDING_COORDINATOR_PREFIX = "pending-coordinator:";
  function normalizeTicketKey(raw) {
    if (typeof raw !== "string") return "";
    return raw.trim().replace(/^#+/, "").trim().toLowerCase();
  }
  function normalizeActiveState(raw) {
    if (typeof raw !== "string") return null;
    const state = raw.trim().toLowerCase();
    if (state === "blocked" || state === "waiting" || state === "working") return state;
    return null;
  }
  function isActiveWorkRouteTicket(ticket) {
    if (!ticket || ticket.live !== true) return false;
    return normalizeActiveState(ticket.state) !== null;
  }
  function maxSeverity(a, b) {
    if (!a) return b;
    return SEVERITY_RANK[b] > SEVERITY_RANK[a] ? b : a;
  }
  function classifyWorkerSeverity(worker) {
    if (!worker) return null;
    const state = typeof worker.state === "string" ? worker.state.trim().toLowerCase() : "";
    const liveness = typeof worker.liveness === "string" ? worker.liveness.trim().toLowerCase() : "";
    const terminalState = typeof worker.terminalState === "string" ? worker.terminalState.trim().toLowerCase() : "";
    const waiting = typeof worker.waitingOnHuman === "string" ? worker.waitingOnHuman.trim().toLowerCase() : "";
    if ((state === "failed" || state === "lost") && terminalState !== "released") {
      return "blocked";
    }
    if (waiting === "blocked") return "blocked";
    if (waiting === "waiting") return "waiting";
    if (liveness === "live" || state !== "succeeded" && state !== "failed" && state !== "lost" && state !== "done" && terminalState === "active") {
      return "working";
    }
    return null;
  }
  function computeWorkRouteUrgencyCounts(workRoute, orchestration) {
    const byTicketKey = /* @__PURE__ */ new Map();
    let keylessBlocked = 0;
    let keylessWaiting = 0;
    let keylessWorking = 0;
    let pendingGates = 0;
    let coordinatorAttention = 0;
    const tickets = Array.isArray(workRoute?.tickets) ? workRoute.tickets : [];
    for (const ticket of tickets) {
      if (!isActiveWorkRouteTicket(ticket)) continue;
      const state = normalizeActiveState(ticket?.state);
      if (!state) continue;
      const key = normalizeTicketKey(ticket?.ticketKey);
      if (key) {
        byTicketKey.set(key, maxSeverity(byTicketKey.get(key), state));
      } else if (state === "blocked") {
        keylessBlocked += 1;
      } else if (state === "waiting") {
        keylessWaiting += 1;
      } else {
        keylessWorking += 1;
      }
    }
    const runs = orchestration && orchestration.available !== false && Array.isArray(orchestration.runs) ? orchestration.runs : [];
    for (const run of runs) {
      if (!run || run.legacy === true) continue;
      const runId = typeof run.runId === "string" ? run.runId : "";
      if (runId.startsWith(PENDING_COORDINATOR_PREFIX)) continue;
      if (isCoordinatorFailoverAttentionState(run.coordinatorFailover?.state)) {
        coordinatorAttention += 1;
      }
      const gates = Array.isArray(run.gates) ? run.gates : [];
      for (const gate of gates) {
        if (gate && gate.status === "pending") pendingGates += 1;
      }
      const workers = Array.isArray(run.workers) ? run.workers : [];
      for (const worker of workers) {
        const severity = classifyWorkerSeverity(worker);
        if (!severity) continue;
        const key = normalizeTicketKey(worker?.ticketKey);
        if (key) {
          byTicketKey.set(key, maxSeverity(byTicketKey.get(key), severity));
        } else if (severity === "blocked") {
          keylessBlocked += 1;
        } else if (severity === "waiting") {
          keylessWaiting += 1;
        } else {
          keylessWorking += 1;
        }
      }
    }
    let blocked = keylessBlocked;
    let waiting = keylessWaiting;
    let working = keylessWorking;
    for (const severity of byTicketKey.values()) {
      if (severity === "blocked") blocked += 1;
      else if (severity === "waiting") waiting += 1;
      else working += 1;
    }
    const totalAttention = pendingGates + coordinatorAttention + blocked + waiting;
    return {
      pendingGates,
      coordinatorAttention,
      blocked,
      waiting,
      working,
      totalAttention,
      totalActive: totalAttention + working
    };
  }

  // packages/flowdeck/src/panel/domain/routing-preview.ts
  var DEFAULT_AGENTS = Object.freeze({
    claude: {
      id: "claude",
      name: "Claude",
      models: ["claude-sonnet-4-6", "claude-opus-4-6", "claude-haiku-4-5"],
      efforts: ["low", "medium", "high", "max"],
      chatEfforts: ["ultracode"],
      supportsModel: true
    },
    antigravity: {
      id: "antigravity",
      name: "Antigravity",
      models: ["gemini-4-neon", "gemini-4-carbon", "gemini-4-hydrogen", "gemini-helium"],
      efforts: ["low", "medium", "high", "xhigh"],
      chatEfforts: [],
      supportsModel: true
    },
    codex: {
      id: "codex",
      name: "Codex",
      models: ["gpt-5.4", "gpt-5.4-mini"],
      efforts: ["low", "medium", "high"],
      chatEfforts: [],
      supportsModel: true
    },
    dsh: {
      id: "dsh",
      name: "DSH",
      models: ["deepseek-r1", "deepseek-v3"],
      efforts: ["medium", "high"],
      chatEfforts: [],
      supportsModel: true,
      chatOnlyModel: true
    },
    opencode: {
      id: "opencode",
      name: "OpenCode",
      models: ["claude-sonnet-4-6", "gpt-5.4"],
      efforts: ["medium", "high"],
      chatEfforts: [],
      supportsModel: true,
      noModelOnNewWorktree: true
    }
  });
  var TRACK_META = Object.freeze({
    deep: { id: "deep", label: "深度推理", short: "Deep", tone: "purple", fallbackRole: "builtin/architect" },
    balanced: { id: "balanced", label: "均衡综合", short: "Balanced", tone: "info", fallbackRole: "builtin/researcher" },
    execution: { id: "execution", label: "高频执行", short: "Exec", tone: "success", fallbackRole: "builtin/implementer" }
  });
  var BUILTIN_ROSTER = Object.freeze([
    {
      roleKey: "builtin/architect",
      name: "系统架构师",
      layer: "builtin",
      track: "deep",
      keywords: ["架构", "adr", "兼容", "协议", "设计", "并发", "容灾", "安全", "schema", "contract", "migration", "迁移"],
      summary: "负责高复杂度架构裁决、接口契约与风险隔离",
      personaBytes: 888
    },
    {
      roleKey: "builtin/researcher",
      name: "调研取证专员",
      layer: "builtin",
      track: "balanced",
      keywords: ["调研", "实测", "原型", "信息架构", "窄侧栏", "ui", "交互", "spec", "review", "预算", "token", "mcp"],
      summary: "只读检索代码库、文档与日志，提炼带文件路径与行号的一手事实证据",
      personaBytes: 817
    },
    {
      roleKey: "builtin/implementer",
      name: "实现工程师",
      layer: "builtin",
      track: "execution",
      keywords: ["实现", "修复", "测试", "重构", "脚本", "构建", "bug", "fix", "test", "cli", "编译", "切片", "实施"],
      summary: "按 TDD 与既定接口契约编写高质量生产代码并完成本地构建与测试验证",
      personaBytes: 826
    }
  ]);
  var EXTRA_PACK_ROSTER = Object.freeze([]);
  var DEEP_RE = /架构|adr|兼容|容灾|并发|安全|性能退化|诊断|schema|migration|迁移|熔断/i;
  var BALANCED_RE = /调研|原型|信息架构|规格|预算|mcp|token|评审|审查|ui|交互|设计|spec|prototype|research/i;
  var EXEC_RE = /实现|修复|单测|重构|构建|打包|清理|fix|bug|test|refactor|chore|impl/i;
  function formatRemaining(expiresAt, now) {
    if (expiresAt === null || expiresAt === void 0) return "手动恢复";
    const sec = Math.max(0, Math.ceil((expiresAt - now) / 1e3));
    if (sec === 0) return "已到期";
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    if (m >= 60) return `${Math.floor(m / 60)}h${m % 60}m`;
    if (m > 0) return `${m}m${String(s).padStart(2, "0")}s`;
    return `${s}s`;
  }
  function getEffectiveSmartRouting(config, workspacePreset) {
    if (workspacePreset && typeof workspacePreset.smartRouting === "boolean") {
      return workspacePreset.smartRouting;
    }
    return Boolean(config.modules.smartRouting);
  }
  function getAgentDescriptors(catalog) {
    const out = { ...DEFAULT_AGENTS };
    if (catalog && Array.isArray(catalog.agents)) {
      for (const a of catalog.agents) {
        if (!a || !a.id) continue;
        const existing = out[a.id];
        out[a.id] = {
          id: a.id,
          name: a.name || existing?.name || a.id,
          models: a.models?.length ? a.models.map((m) => m.id) : existing?.models || ["auto"],
          efforts: existing?.efforts || ["low", "medium", "high"],
          chatEfforts: existing?.chatEfforts || [],
          supportsModel: a.supportsModel !== false,
          chatOnlyModel: existing?.chatOnlyModel,
          noModelOnNewWorktree: existing?.noModelOnNewWorktree
        };
      }
    }
    return out;
  }
  function normalizeRosterLayer(member) {
    if (member.origin === "workspace-override" || member.layer === "L3") return "workspace-override";
    if (member.origin === "global-override" || member.layer === "L2") return "global-override";
    if (member.origin === "user-pack" || member.layer === "L1") return "user-pack";
    return "builtin";
  }
  function mapRosterSearchToPanelItems(res) {
    if (!res || !Array.isArray(res.members)) return [];
    return res.members.map((m) => {
      const roleKey = (m.roleKey || m.key || "").trim();
      const rawKeywords = [m.slug, m.division, m.whenToUse || "", m.description || ""].join(" ").split(/[\s,，、/;:()（）【】[\]·]+/).map((t) => t.trim().toLowerCase()).filter((t) => t.length >= 2);
      const keywords = Array.from(new Set(rawKeywords)).slice(0, 16);
      return {
        roleKey,
        name: m.name || roleKey,
        layer: normalizeRosterLayer(m),
        packName: m.division || void 0,
        track: m.recommendedTrack || "balanced",
        keywords,
        summary: m.description || m.whenToUse || roleKey,
        personaBytes: typeof m.personaBytes === "number" && m.personaBytes >= 0 ? m.personaBytes : 0
      };
    });
  }
  function getActiveRoster(config, extra, liveRoster) {
    if (Array.isArray(liveRoster)) {
      return liveRoster.map((r) => {
        const ov = config.routing.agents[r.roleKey];
        return ov && ov.track ? { ...r, track: ov.track } : r;
      });
    }
    const base = [...BUILTIN_ROSTER];
    if (extra && extra.length > 0) {
      for (const item of extra) {
        if (!base.some((b) => b.roleKey === item.roleKey)) {
          base.push(item);
        }
      }
    }
    return base.map((r) => {
      const ov = config.routing.agents[r.roleKey];
      return ov && ov.track ? { ...r, track: ov.track } : r;
    });
  }
  function classifyTrack(ticket) {
    const labels = (ticket.labels || []).map((l) => l.toLowerCase());
    if (labels.includes("track:deep") || labels.some((l) => ["wayfinder:grilling", "wayfinder:map", "adr", "architecture", "security", "incident", "perf-regression", "diagnosis"].includes(l))) {
      return {
        track: "deep",
        tier: "Tier 1 · 标签命中",
        reason: labels.find((l) => l.includes("deep") || l.includes("adr") || l.includes("grilling") || l.includes("map")) || "标签"
      };
    }
    if (labels.includes("track:balanced") || labels.some((l) => ["wayfinder:research", "wayfinder:prototype", "spec", "design", "review", "audit", "triage", "planning"].includes(l))) {
      return {
        track: "balanced",
        tier: "Tier 1 · 标签命中",
        reason: labels.find((l) => l.includes("balanced") || l.includes("prototype") || l.includes("research") || l.includes("spec")) || "标签"
      };
    }
    if (labels.includes("track:execution") || labels.some((l) => ["wayfinder:impl", "implementation", "bug", "fix", "test", "docs", "chore", "refactor", "migration"].includes(l))) {
      return {
        track: "execution",
        tier: "Tier 1 · 标签命中",
        reason: labels.find((l) => l.includes("exec") || l.includes("impl") || l.includes("fix") || l.includes("bug")) || "标签"
      };
    }
    const title = String(ticket.title || "");
    const body = String(ticket.body || "").slice(0, 1e3);
    const scores = {
      deep: (DEEP_RE.test(title) ? 2 : 0) + (DEEP_RE.test(body) ? 1 : 0),
      balanced: (BALANCED_RE.test(title) ? 2 : 0) + (BALANCED_RE.test(body) ? 1 : 0),
      execution: (EXEC_RE.test(title) ? 2 : 0) + (EXEC_RE.test(body) ? 1 : 0)
    };
    const maxScore = Math.max(scores.deep, scores.balanced, scores.execution);
    if (maxScore > 0) {
      const winner = scores.deep === maxScore ? "deep" : scores.balanced === maxScore ? "balanced" : "execution";
      return { track: winner, tier: "Tier 2 · 关键词打分", reason: `title+body 命中 ${winner} (${maxScore}分)` };
    }
    if (ticket.parentKey || ticket.deps && ticket.deps.length > 0) {
      return { track: "execution", tier: "Tier 3 · 子票默认", reason: "含父票/依赖，默认执行轨" };
    }
    return { track: "balanced", tier: "Tier 3 · 独立默认", reason: "无显著信号，默认均衡轨" };
  }
  function matchRolePersona(ticket, track, roster, explicitRoleKey, departmentIndex, memberSkills) {
    const defaultRoleCandidates = roster.map((r) => ({
      key: r.roleKey,
      slug: r.roleKey.includes("/") ? r.roleKey.split("/").pop() : r.roleKey,
      name: r.name,
      track: r.track
    }));
    const extraSkillEntries = memberSkills?.map((s) => ({
      key: s.key,
      name: s.name,
      ...s.scope ? { scope: s.scope } : {},
      ...s.path ? { path: s.path } : {}
    }));
    const assignment = matchTicketAssignment({
      ticket: {
        title: ticket.title,
        body: ticket.body,
        labels: ticket.labels,
        ...explicitRoleKey ? { roleKey: explicitRoleKey } : {}
      },
      track,
      departmentIndex: departmentIndex ?? EMPTY_DEPARTMENT_INDEX,
      defaultRoles: defaultRoleCandidates,
      memberSkills: extraSkillEntries
    });
    if (assignment.kind === "department" && assignment.department) {
      const deptRole = {
        roleKey: assignment.roleKey,
        name: assignment.department.name,
        layer: "builtin",
        packName: assignment.department.id,
        track,
        keywords: assignment.department.scopeTerms,
        summary: `部门管辖：${assignment.department.scopeTerms.join("、")}`,
        personaBytes: 0
      };
      return {
        role: deptRole,
        score: assignment.source === "explicit" ? 100 : assignment.matchedTerms.length,
        matchSource: assignment.reason,
        assignment
      };
    }
    if (assignment.kind === "member_skill") {
      const skillRole = {
        roleKey: assignment.roleKey,
        name: assignment.roleName,
        layer: "user-pack",
        packName: assignment.departmentName || "其他",
        track,
        keywords: [],
        summary: assignment.memberSkill?.scope || assignment.roleName,
        personaBytes: 0
      };
      return {
        role: skillRole,
        score: 100,
        matchSource: assignment.reason,
        assignment
      };
    }
    const fallbackKey = assignment.roleKey || TRACK_META[track]?.fallbackRole || "builtin/researcher";
    const fb = roster.find((r) => r.roleKey === fallbackKey) || roster[0] || BUILTIN_ROSTER[1];
    return {
      role: fb,
      score: assignment.source === "explicit" ? 100 : 0,
      matchSource: assignment.reason,
      assignment
    };
  }
  function evaluateRouteFidelity(hop, execPath, isolation) {
    const notes = [];
    let effModel = hop.model;
    let effEffort = hop.effort;
    let forcedSurface = null;
    if (hop.agent === "dsh") {
      if (execPath === "path-a") {
        effModel = "";
        effEffort = "";
        notes.push("Q3=B: Path A worker-start 无 --surface，自动剥离 dsh 模型/强度");
      } else {
        forcedSurface = "chat";
        notes.push("Q3=B: dsh 模型仅支持 Chat，自动锁定 --surface chat");
      }
    } else if (hop.agent === "opencode" || hop.agent === "opencode2") {
      if (isolation === "new-child") {
        effModel = "";
        effEffort = "";
        notes.push("Q3=B: opencode 新建 worktree 剥离模型（--retry-of 复用时保留）");
      }
    } else if (hop.agent === "claude" && hop.effort === "ultracode") {
      if (execPath === "path-a") {
        effEffort = "high";
        notes.push("Q3=B: claude ultracode 仅限 Chat，Path A 降档至 high");
      } else {
        forcedSurface = "chat";
        notes.push("Q3=B: claude ultracode 自动锁定 --surface chat");
      }
    }
    return { effectiveModel: effModel, effectiveEffort: effEffort, forcedSurface, notes };
  }
  function getActiveCooldownForHop(cooldowns, hop, now) {
    const agentKey = `agent:${hop.agent}`;
    const agentCd = cooldowns.find((c) => c.key === agentKey && (c.expiresAt === null || c.expiresAt > now));
    if (agentCd) return { scope: "agent", entry: agentCd };
    if (hop.model && hop.model !== "auto") {
      const modelKey = `model:${hop.agent}:${hop.model}`;
      const modelCd = cooldowns.find((c) => c.key === modelKey && (c.expiresAt === null || c.expiresAt > now));
      if (modelCd) return { scope: "model", entry: modelCd };
    }
    return null;
  }
  function getAgentLoad(ctx, agentId) {
    const live = ctx.concurrency[agentId] || { working: 0, starting: 0, waiting: 0 };
    const countWaiting = ctx.config.routing.concurrency.countWaitingAsActive;
    const active = live.working + live.starting + (countWaiting ? live.waiting : 0);
    const policy = ctx.config.routing.agentPolicies[agentId];
    const cap = policy ? policy.maxConcurrent : null;
    const overflowPolicy = policy?.overflowPolicy || ctx.config.routing.concurrency.overflowPolicy || "spillover";
    return {
      active,
      working: live.working,
      starting: live.starting,
      waiting: live.waiting,
      cap,
      isFull: cap !== null && active >= cap,
      overflowPolicy
    };
  }
  function compileFallbackChain(ctx, trackId, roleKey, execPath = "path-b", isolation = "current", reservedCounts = {}) {
    const track = ctx.config.routing.tracks[trackId] || ctx.config.routing.tracks.balanced;
    const roleOv = roleKey ? ctx.config.routing.agents[roleKey] : void 0;
    const primary = {
      agent: roleOv?.agent || (track.agent === "inherit" ? ctx.config.dispatch.agent || "claude" : track.agent),
      model: roleOv?.model || (track.model === "inherit" ? ctx.config.dispatch.model || "auto" : track.model),
      effort: roleOv?.effort || (track.effort === "inherit" ? ctx.config.dispatch.effort || "high" : track.effort),
      source: roleOv?.agent ? "角色覆写" : `轨道主路由 (${TRACK_META[trackId].short})`
    };
    const raw = [primary];
    if (roleOv && Array.isArray(roleOv.fallbacks)) {
      for (const h2 of roleOv.fallbacks) raw.push({ ...h2, source: "角色备用" });
    }
    for (const h2 of track.fallbacks || []) raw.push({ ...h2, source: "轨道备用" });
    const agentPolicy = ctx.config.routing.agentPolicies[primary.agent];
    if (agentPolicy && Array.isArray(agentPolicy.fallbacks)) {
      for (const h2 of agentPolicy.fallbacks) raw.push({ ...h2, source: "Agent 兜底" });
    }
    const seen = /* @__PURE__ */ new Set();
    const hops = [];
    for (const h2 of raw) {
      const sig = `${h2.agent}::${h2.model}::${h2.effort}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      const cd = getActiveCooldownForHop(ctx.cooldowns, h2, ctx.now);
      const load = getAgentLoad(ctx, h2.agent);
      const effActive = load.active + (reservedCounts[h2.agent] || 0);
      const isFull = load.cap !== null && effActive >= load.cap;
      const fidelity = evaluateRouteFidelity(h2, execPath, isolation);
      let health = "ready";
      let healthLabel = "就绪";
      if (cd) {
        health = cd.scope === "agent" ? "agent_cooled" : "model_cooled";
        healthLabel = cd.scope === "agent" ? `整 Agent 冷却 (${formatRemaining(cd.entry.expiresAt, ctx.now)})` : `单模型冷却 (${formatRemaining(cd.entry.expiresAt, ctx.now)})`;
      } else if (isFull) {
        health = "cap_full";
        healthLabel = load.overflowPolicy === "spillover" ? `满并发 ${effActive}/${load.cap} · 溢出` : `满并发 ${effActive}/${load.cap} · 串行`;
      }
      hops.push({
        hopIndex: hops.length,
        agent: h2.agent,
        model: h2.model,
        effort: h2.effort,
        source: h2.source,
        health,
        healthLabel,
        cooldown: cd,
        load: { ...load, active: effActive, isFull },
        fidelity
      });
      if (hops.length >= 4) break;
    }
    let selected = hops.find((h2) => h2.health === "ready") || null;
    let decision = "primary";
    let reason = "主路由健康，直接命中";
    if (selected && selected.hopIndex > 0) {
      const skipped = hops.slice(0, selected.hopIndex);
      const hadCooldown = skipped.some((s) => s.health === "agent_cooled" || s.health === "model_cooled");
      const hadCapFull = skipped.some((s) => s.health === "cap_full");
      decision = hadCooldown ? "cooldown_avoided" : hadCapFull ? "spilled_over" : "fallback_used";
      reason = skipped.map((s) => `${s.agent}: ${s.healthLabel}`).join("；");
    } else if (!selected) {
      const allCooled = hops.every((h2) => h2.health === "agent_cooled" || h2.health === "model_cooled");
      if (allCooled) {
        decision = "degraded_all_cooled";
        reason = "全部 4 跳均处于冷却，严禁自动盲派";
      } else {
        decision = "serialized_all_full";
        selected = hops.find((h2) => h2.health === "cap_full") || hops[0] || null;
        reason = "可用候选全部满并发，需确认等待空闲或串行排队";
      }
    }
    return { hops, selected, decision, reason };
  }
  function resolveSingleTicketDispatch(ctx, ticket, overrides = {}) {
    const smart = getEffectiveSmartRouting(ctx.config, ctx.workspacePreset);
    const roster = getActiveRoster(ctx.config, ctx.rosterExtra, ctx.rosterLive);
    const otherWorking = ticket.state === "closed" ? void 0 : ctx.workRouteTickets.find((t) => isActiveWorkRouteTicket(t) && t.state === "working" && t.key !== ticket.key);
    const trackInfo = smart ? overrides.track ? { track: overrides.track, tier: "Level 1 · 手动指定", reason: "用户覆盖轨道" } : classifyTrack(ticket) : null;
    const rawTrackIso = smart && trackInfo ? ctx.config.routing.tracks[trackInfo.track]?.workspaceIsolation : void 0;
    const trackIso = rawTrackIso === "current" || rawTrackIso === "new-child" ? rawTrackIso : void 0;
    const configuredIso = overrides.isolation || ctx.workspacePreset.workspaceIsolation || trackIso || ctx.config.dispatch.workspaceIsolation || "current";
    const autoEscalateWT = Boolean(otherWorking && configuredIso === "current" && ctx.isGit);
    const finalIso = autoEscalateWT ? "new-child" : configuredIso;
    if (!smart || !trackInfo) {
      const wsAgent = ctx.workspacePreset.agent;
      const globalAgent = ctx.config.dispatch.agent || "claude";
      const agent = overrides.agent || wsAgent || globalAgent;
      const precedence2 = overrides.agent ? "Level 1 · 单次派发" : wsAgent ? "Level 2 · 工作区预设" : "Level 4 · 全局默认 (纯净态)";
      return {
        smart: false,
        path: "path-b",
        pathLabel: "单票直跑 (纯净态)",
        precedence: precedence2,
        bypassAutoFailover: Boolean(overrides.agent),
        trackInfo: null,
        roleMatch: null,
        chain: null,
        selectedAgent: agent,
        selectedModel: overrides.model || ctx.config.dispatch.model || "auto",
        selectedEffort: overrides.effort || ctx.config.dispatch.effort || "high",
        surface: overrides.surface || ctx.workspacePreset.launchSurface || ctx.config.dispatch.launchSurface || "auto",
        isolation: finalIso,
        autoEscalateWT,
        collisionTicket: otherWorking ? otherWorking.key : null,
        hopIndex: 0,
        decision: "pure_default",
        reason: "智能路由已关闭，按单一默认 Agent 直跑"
      };
    }
    const roleMatch = matchRolePersona(
      ticket,
      trackInfo.track,
      roster,
      overrides.roleKey,
      ctx.departmentIndex,
      ctx.memberSkills
    );
    const chain = compileFallbackChain(ctx, trackInfo.track, roleMatch.role.roleKey, "path-b", finalIso);
    let chosenHop = chain.selected;
    let precedence = "Level 3 · 智能路由生效跳";
    let bypassAutoFailover = false;
    if (typeof overrides.hopIndex === "number" && chain.hops[overrides.hopIndex]) {
      chosenHop = chain.hops[overrides.hopIndex];
      precedence = "Level 1 · 确认派发手动选跳 (bypassAutoFailover)";
      bypassAutoFailover = true;
    } else if (overrides.agent) {
      precedence = "Level 1 · 单次指定 Agent (bypassAutoFailover)";
      bypassAutoFailover = true;
    }
    const surface = overrides.surface || (chosenHop?.fidelity.forcedSurface ?? void 0) || ctx.workspacePreset.launchSurface || ctx.config.dispatch.launchSurface || "auto";
    return {
      smart: true,
      path: "path-b",
      pathLabel: "单票直跑 Path B (0 领队开销)",
      precedence,
      bypassAutoFailover,
      trackInfo,
      roleMatch,
      chain,
      selectedAgent: overrides.agent || chosenHop?.agent || "claude",
      selectedModel: overrides.model || chosenHop?.model || "auto",
      selectedEffort: overrides.effort || chosenHop?.effort || "high",
      surface,
      isolation: finalIso,
      autoEscalateWT,
      collisionTicket: otherWorking ? otherWorking.key : null,
      hopIndex: chosenHop ? chosenHop.hopIndex : 0,
      decision: bypassAutoFailover ? "manual_override" : chain.decision,
      reason: bypassAutoFailover ? "用户手动确认覆盖，不自动跳链" : chain.reason
    };
  }
  function precomputeMapOrchestration(ctx, mapTickets, ticketOverrides = {}) {
    const smart = getEffectiveSmartRouting(ctx.config, ctx.workspacePreset);
    const roster = getActiveRoster(ctx.config, ctx.rosterExtra, ctx.rosterLive);
    const coordChain = smart ? compileFallbackChain(ctx, "balanced", "builtin/researcher", "path-b", "current") : null;
    const coordHop = coordChain ? coordChain.selected || coordChain.hops[0] : {
      hopIndex: 0,
      agent: ctx.workspacePreset.agent || ctx.config.dispatch.agent || "claude",
      model: ctx.config.dispatch.model || "auto",
      effort: ctx.config.dispatch.effort || "high",
      health: "ready"
    };
    const waveMap = /* @__PURE__ */ new Map();
    for (const t of mapTickets) {
      const w = t.wave || 1;
      const bucket = waveMap.get(w) || [];
      bucket.push(t);
      waveMap.set(w, bucket);
    }
    const trackOrder = { deep: 0, balanced: 1, execution: 2 };
    const waves = [];
    let spilloverCount = 0;
    let cooldownAvoidCount = 0;
    let conflictEscalateCount = 0;
    let serialEdgeCount = 0;
    for (const waveNum of Array.from(waveMap.keys()).sort((a, b) => a - b)) {
      const items = (waveMap.get(waveNum) || []).map((t) => {
        const ov = ticketOverrides[t.key] || {};
        const trackInfo = smart ? ov.track ? { track: ov.track, tier: "手动", reason: "覆盖" } : classifyTrack(t) : { track: "balanced", tier: "纯净态", reason: "单 Agent 默认" };
        const roleMatch = smart ? matchRolePersona(
          t,
          trackInfo.track,
          roster,
          ov.roleKey,
          ctx.departmentIndex,
          ctx.memberSkills
        ) : null;
        const writeTools = inferTicketWriteTools({
          labels: t.labels,
          readOnly: t.readOnly
        });
        return { ticket: t, ov, trackInfo, roleMatch, writeTools };
      });
      items.sort((a, b) => (trackOrder[a.trackInfo.track] ?? 9) - (trackOrder[b.trackInfo.track] ?? 9));
      const writePathOwners = /* @__PURE__ */ new Map();
      const reserved = {};
      const planned = [];
      for (const item of items) {
        const t = item.ticket;
        let isolation = t.defaultIsolation || "current";
        let writeConflictNote = null;
        let syntheticSerialFrom = null;
        if (t.writeTargets && t.writeTargets.length > 0) {
          for (const wp of t.writeTargets) {
            if (writePathOwners.has(wp)) {
              const ownerKey = writePathOwners.get(wp);
              if (ctx.isGit && isolation === "current") {
                isolation = "new-child";
                conflictEscalateCount += 1;
                writeConflictNote = `与 #${ownerKey} 写目标重叠 (${wp}) → 自动升格 Ticket Worktree`;
              } else if (!ctx.isGit) {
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
            ticket: t,
            trackInfo: item.trackInfo,
            roleMatch: null,
            assignment: null,
            writeTools: item.writeTools,
            isolation,
            writeConflictNote,
            syntheticSerialFrom,
            concEdgeNote: null,
            chain: null,
            selectedAgent: item.ov.agent || ctx.workspacePreset.agent || ctx.config.dispatch.agent || "claude",
            selectedModel: ctx.config.dispatch.model || "auto",
            selectedEffort: ctx.config.dispatch.effort || "high",
            hopIndex: 0,
            decision: "pure_default",
            retry1: null,
            fidelityNotes: []
          });
          continue;
        }
        const chain = compileFallbackChain(ctx, item.trackInfo.track, item.roleMatch?.role.roleKey || null, "path-a", isolation, reserved);
        const chosen = item.ov.agent ? chain.hops.find((h2) => h2.agent === item.ov.agent) || {
          hopIndex: 0,
          agent: item.ov.agent,
          model: "auto",
          effort: "high",
          source: "手动覆盖",
          health: "ready",
          healthLabel: "就绪",
          cooldown: null,
          load: { active: 0, working: 0, starting: 0, waiting: 0, cap: null, isFull: false, overflowPolicy: "spillover" },
          fidelity: evaluateRouteFidelity({ agent: item.ov.agent, model: "auto", effort: "high" }, "path-a", isolation)
        } : chain.selected || chain.hops[0];
        reserved[chosen.agent] = (reserved[chosen.agent] || 0) + 1;
        let concEdgeNote = null;
        if (!item.ov.agent && chain.decision === "spilled_over") {
          spilloverCount += 1;
          concEdgeNote = `满并发溢出：${chain.hops[0].agent} → ${chosen.agent} (备${chosen.hopIndex})`;
        } else if (!item.ov.agent && chain.decision === "cooldown_avoided") {
          cooldownAvoidCount += 1;
          concEdgeNote = `冷却避险：${chain.hops[0].agent} → ${chosen.agent} (备${chosen.hopIndex})`;
        } else if (!item.ov.agent && chain.decision === "serialized_all_full") {
          serialEdgeCount += 1;
          concEdgeNote = "全员满并发 → 注入并发串行边";
        }
        const retry1 = chain.hops.find((h2) => h2.hopIndex > chosen.hopIndex && h2.health === "ready") || chain.hops[chosen.hopIndex + 1] || null;
        planned.push({
          ticket: t,
          trackInfo: item.trackInfo,
          roleMatch: item.roleMatch,
          assignment: item.roleMatch?.assignment ?? null,
          writeTools: item.writeTools,
          isolation,
          writeConflictNote,
          syntheticSerialFrom,
          concEdgeNote,
          chain,
          selectedAgent: chosen.agent,
          selectedModel: chosen.fidelity.effectiveModel || "(剥离)",
          selectedEffort: chosen.fidelity.effectiveEffort || "(剥离)",
          hopIndex: chosen.hopIndex,
          decision: item.ov.agent ? "manual_override" : chain.decision,
          retry1,
          fidelityNotes: chosen.fidelity.notes
        });
      }
      waves.push({ waveNum, items: planned });
    }
    const allPlannedItems = waves.flatMap((w) => w.items);
    const parentHint = mapTickets[0]?.parentKey ? `map-${mapTickets[0].parentKey}` : "plan";
    const integrationBranch = buildDefaultIntegrationBranch(parentHint, mapTickets[0]?.title);
    const maxWaveParallelism = waves.reduce((m, w) => Math.max(m, w.items.length), 1);
    const uniqueAgents = [...new Set(allPlannedItems.map((it) => it.selectedAgent).filter(Boolean))];
    const explicitCaps = uniqueAgents.map((a) => ctx.config.routing.agentPolicies[a]?.maxConcurrent).filter((c) => typeof c === "number" && Number.isInteger(c) && c >= 1);
    const concurrencyCeiling = explicitCaps.length > 0 && explicitCaps.length === uniqueAgents.length ? Math.max(1, Math.min(explicitCaps.reduce((a, b) => a + b, 0), Math.max(1, mapTickets.length))) : Math.min(4, Math.max(1, maxWaveParallelism));
    const activeFromWorkRoute = {};
    for (const wt of ctx.workRouteTickets) {
      if (isActiveWorkRouteTicket(wt)) {
        activeFromWorkRoute[wt.key] = (activeFromWorkRoute[wt.key] ?? 0) + 1;
      }
    }
    const settledStatuses = /* @__PURE__ */ new Set(["completed", "failed", "cancelled", "canceled"]);
    const activeFromRuns = {};
    for (const run of ctx.runs ?? []) {
      if (run.legacy === true || run.id.startsWith("pending-coordinator:")) continue;
      for (const task of run.tasks ?? []) {
        if (!task.ticketKey) continue;
        if (task.title.trim() === "等待裁决") continue;
        if (settledStatuses.has(String(task.status ?? "").trim().toLowerCase())) continue;
        activeFromRuns[task.ticketKey] = (activeFromRuns[task.ticketKey] ?? 0) + 1;
      }
    }
    const activeTasksByTicket = {};
    for (const k of /* @__PURE__ */ new Set([...Object.keys(activeFromWorkRoute), ...Object.keys(activeFromRuns)])) {
      activeTasksByTicket[k] = Math.max(activeFromWorkRoute[k] ?? 0, activeFromRuns[k] ?? 0);
    }
    const checklist = evaluatePlanPrinciples({
      tickets: allPlannedItems.map((it) => {
        const implWorktree = it.writeTools && ctx.isGit;
        const workerStartCommand = implWorktree ? `orca orchestration worker-start --run <run_id> --task <id_#${it.ticket.key}> --agent ${it.selectedAgent} --worktree new-child --base-branch ${integrationBranch} --json` : `orca orchestration worker-start --run <run_id> --task <id_#${it.ticket.key}> --agent ${it.selectedAgent} --worktree ${it.isolation} --json`;
        return {
          ticketKey: it.ticket.key,
          title: it.ticket.title,
          body: it.ticket.body,
          labels: it.ticket.labels,
          files: it.ticket.writeTargets,
          roleKey: ticketOverrides[it.ticket.key]?.roleKey,
          track: it.trackInfo.track,
          readOnly: it.ticket.readOnly,
          writeTools: it.writeTools,
          workerStartCommand,
          assignment: it.assignment
        };
      }),
      integrationBranch,
      skipBaseCommitCheck: true,
      isGitRepo: ctx.isGit,
      concurrencyCeiling,
      departmentIndex: ctx.departmentIndex,
      activeTasksByTicket
    });
    return {
      smart,
      integrationBranch,
      concurrencyCeiling,
      checklist,
      coordinator: {
        hop: coordHop,
        chain: coordChain,
        switched: Boolean(smart && coordHop && coordHop.hopIndex > 0),
        reason: coordChain ? coordChain.reason : "单 Agent 默认领队"
      },
      waves,
      metrics: {
        ticketCount: mapTickets.length,
        waveCount: waves.length,
        legacyChars: 34879,
        unifiedChars: smart ? 4920 : 3850,
        savedPct: smart ? 85.9 : 89,
        savedTokens: smart ? 8540 : 8850,
        routingMcpRoundTrips: 0,
        spilloverCount,
        cooldownAvoidCount,
        conflictEscalateCount,
        serialEdgeCount
      }
    };
  }
  function computeStatusBarSummary(input) {
    const gatesByRunId = /* @__PURE__ */ new Map();
    for (const gate of input.gates) {
      const key = gate.runId || "";
      const bucket = gatesByRunId.get(key);
      if (bucket) bucket.push({ status: gate.status });
      else gatesByRunId.set(key, [{ status: gate.status }]);
    }
    const urgencyRuns = [];
    const seenRunIds = /* @__PURE__ */ new Set();
    for (const run of input.runs) {
      seenRunIds.add(run.id);
      urgencyRuns.push({
        runId: run.id,
        legacy: run.legacy,
        coordinatorFailover: run.coordinatorFailover,
        gates: gatesByRunId.get(run.id) ?? [],
        workers: run.workers ?? []
      });
    }
    for (const [runId, gates] of gatesByRunId) {
      if (seenRunIds.has(runId)) continue;
      urgencyRuns.push({
        runId,
        gates,
        workers: []
      });
    }
    const urgency = computeWorkRouteUrgencyCounts(
      {
        tickets: input.workRouteTickets.map((t) => ({
          ticketKey: t.key,
          state: t.state,
          live: t.live
        }))
      },
      {
        available: true,
        runs: urgencyRuns
      }
    );
    const activeCooldowns = input.cooldowns.filter((c) => c.expiresAt === null || c.expiresAt > input.now);
    const activeRuns = input.runs.filter((r) => r.status === "running" && r.legacy !== true);
    const blockedTicket = input.workRouteTickets.find((t) => isActiveWorkRouteTicket(t) && t.state === "blocked");
    const minCd = activeCooldowns.reduce((acc, c) => {
      if (c.expiresAt === null) return acc;
      return acc === null || c.expiresAt < acc ? c.expiresAt : acc;
    }, null);
    const minRemain = activeCooldowns.length > 0 ? formatRemaining(minCd, input.now) : "";
    let work;
    if (urgency.pendingGates > 0) {
      const extra = input.smart && activeCooldowns.length > 0 ? ` · 活跃冷却: ${activeCooldowns.length} (${activeCooldowns[0].agent} 剩余 ${minRemain})` : "";
      work = {
        priority: "P0a",
        tone: "is-p0a",
        label: `待裁决(${urgency.pendingGates})`,
        tooltip: `待裁决 Decision Gate: ${urgency.pendingGates}${extra}（点击直达 workroute#gates）`,
        target: "workroute#gates"
      };
    } else if (urgency.coordinatorAttention > 0) {
      const extra = input.smart && activeCooldowns.length > 0 ? ` · 活跃冷却: ${activeCooldowns.length} (${activeCooldowns[0].agent} 剩余 ${minRemain})` : "";
      work = {
        priority: "P0a",
        tone: "is-p0a",
        label: `协调者待处理(${urgency.coordinatorAttention})`,
        tooltip: `协调者需人工处理: ${urgency.coordinatorAttention}${extra}（点击直达 workroute#gates）`,
        target: "workroute#gates"
      };
    } else if (input.smart && activeCooldowns.length > 0) {
      work = {
        priority: "P0b",
        tone: "is-p0b",
        label: `冷却中(${activeCooldowns.length}·${minRemain})`,
        tooltip: `活跃冷却 ${activeCooldowns.length} 项（最早恢复 ${minRemain}），点击直达 routing#cooldowns`,
        target: "routing#cooldowns"
      };
    } else if (urgency.blocked > 0 || urgency.waiting > 0) {
      work = {
        priority: "P1",
        tone: "is-p1",
        label: blockedTicket ? `阻塞 #${blockedTicket.key}` : `待输入(${urgency.waiting})`,
        tooltip: `需人工关注：阻塞 ${urgency.blocked} · 待输入 ${urgency.waiting}`,
        target: "workroute#active"
      };
    } else if (activeRuns.length > 0 || urgency.working > 0) {
      work = {
        priority: "P2",
        tone: "is-p2",
        label: activeRuns.length > 0 ? `编排中(${activeRuns.length}) · 活跃 ${urgency.working}` : `运行中(${urgency.working})`,
        tooltip: `活跃会话 ${urgency.working} · 运行中编排 ${activeRuns.length}`,
        target: "workroute#active"
      };
    } else {
      work = {
        priority: "P3",
        tone: "is-p3",
        label: "FlowDeck 就绪",
        tooltip: "无待处理项，点击打开看板",
        target: "board"
      };
    }
    const env = input.coexistenceDetected ? { tone: "is-p1", label: "旧插件共存", tooltip: "检测到旧版插件仍安装，点击查看卸载指引", target: "env" } : { tone: "is-p3", label: "环境 OK", tooltip: "后端与 .flowdeck-skills.json 已就绪", target: "env" };
    return {
      work,
      env,
      counts: {
        pendingGates: urgency.pendingGates,
        coordinatorAttention: urgency.coordinatorAttention,
        activeCooldowns: activeCooldowns.length,
        blocked: urgency.blocked,
        waiting: urgency.waiting,
        working: urgency.working,
        totalAttention: urgency.totalAttention,
        totalActive: urgency.totalActive
      }
    };
  }

  // packages/flowdeck/src/panel/domain/work-route-takeover.ts
  function normalizeScopePath(raw) {
    if (typeof raw !== "string") return "";
    const trimmed = raw.trim().replace(/\\/g, "/");
    if (!trimmed) return "";
    if (trimmed === "/") return "/";
    const noTrail = trimmed.replace(/\/+$/, "");
    if (/^[A-Za-z]:$/.test(noTrail)) return `${noTrail.toLowerCase()}/`;
    return /^[A-Za-z]:\//.test(noTrail) ? `${noTrail[0].toLowerCase()}${noTrail.slice(1)}` : noTrail;
  }
  function shouldAcceptWorkRouteScope(activeCwd, scope) {
    if (!scope || !scope.cwd) return true;
    const normActive = normalizeScopePath(activeCwd);
    if (!normActive) return true;
    return normalizeScopePath(scope.cwd) === normActive;
  }
  function formatSyncedAgo(syncedAt, now) {
    if (typeof syncedAt !== "number" || !Number.isFinite(syncedAt) || syncedAt <= 0) {
      return "尚未同步";
    }
    const sec = Math.max(0, Math.floor((now - syncedAt) / 1e3));
    return `更新于 ${sec} 秒前`;
  }
  function getRuntimeVisualState(kind, opts) {
    switch (kind) {
      case "gate":
        return { kind: "gate", label: "待裁决", tone: "danger", pulse: true, takeoverVerb: "去裁决" };
      case "blocked":
        return { kind: "blocked", label: "阻塞", tone: "danger", pulse: false, takeoverVerb: "去处理" };
      case "waiting":
        return { kind: "waiting", label: "待输入", tone: "warning", pulse: false, takeoverVerb: "去回复" };
      case "working": {
        const verb = opts?.surface === "Terminal" ? "切到终端" : opts?.surface === "Chat" ? "打开会话" : "查看会话";
        return { kind: "working", label: "运行中", tone: "info", pulse: true, takeoverVerb: verb };
      }
      case "stale":
        return { kind: "stale", label: "已过期", tone: "muted", pulse: false, takeoverVerb: "" };
      case "done":
        return { kind: "done", label: "已结束", tone: "muted", pulse: false, takeoverVerb: "" };
    }
  }
  function isNonLegacyPendingGate(gate, runs) {
    if (gate.status !== "pending") return false;
    if (gate.runId && gate.runId.startsWith("pending-coordinator:")) return false;
    const run = runs.find((r) => r.id === gate.runId);
    return !(run && run.legacy === true);
  }
  function getTicketRuntimeVisual(ticketKey, workroute) {
    const norm = normalizeTicketKey(ticketKey);
    if (!norm) return null;
    const pendingGate = workroute.gates.find(
      (g) => isNonLegacyPendingGate(g, workroute.runs) && normalizeTicketKey(g.ticketKey) === norm
    );
    if (pendingGate) return getRuntimeVisualState("gate");
    const liveItem = workroute.tickets.find(
      (t) => isActiveWorkRouteTicket(t) && normalizeTicketKey(t.key) === norm
    );
    if (!liveItem) return null;
    return getRuntimeVisualState(liveItem.state, { surface: liveItem.surface });
  }
  function resolveTakeoverTarget(ticketKey, workroute) {
    const norm = normalizeTicketKey(ticketKey);
    if (!norm) return null;
    const pendingGate = workroute.gates.find(
      (g) => isNonLegacyPendingGate(g, workroute.runs) && normalizeTicketKey(g.ticketKey) === norm
    );
    if (pendingGate) {
      return {
        kind: "gate",
        ticketKey,
        gate: pendingGate,
        verb: "去裁决"
      };
    }
    const matchingTickets = workroute.tickets.filter((t) => normalizeTicketKey(t.key) === norm);
    const activeTerminal = matchingTickets.find(
      (t) => isActiveWorkRouteTicket(t) && t.surface === "Terminal" && Boolean(t.terminalId)
    );
    if (activeTerminal && activeTerminal.terminalId) {
      const verb = activeTerminal.state === "blocked" ? "去处理" : activeTerminal.state === "waiting" ? "去回复" : "切到终端";
      return {
        kind: "terminal",
        ticketKey: activeTerminal.key,
        item: activeTerminal,
        terminalId: activeTerminal.terminalId,
        workspaceId: activeTerminal.workspaceId,
        verb
      };
    }
    const activeChat = matchingTickets.find((t) => isActiveWorkRouteTicket(t));
    if (activeChat) {
      const verb = activeChat.state === "blocked" ? "去处理" : activeChat.state === "waiting" ? "去回复" : "打开会话";
      return {
        kind: "chat",
        ticketKey: activeChat.key,
        item: activeChat,
        workspaceId: activeChat.workspaceId,
        chatRef: activeChat.chatRef,
        chatTitle: activeChat.chatTitle || activeChat.title,
        verb
      };
    }
    const resumable = matchingTickets.find((t) => !isActiveWorkRouteTicket(t) && t.resumable === true);
    if (resumable) {
      return {
        kind: "resumable",
        ticketKey: resumable.key,
        item: resumable,
        workspaceId: resumable.workspaceId,
        verb: "恢复会话"
      };
    }
    return null;
  }
  function selectAttentionWorkers(runs, shownTicketKeys) {
    const out = [];
    const seenKeys = new Set(shownTicketKeys);
    for (const run of runs) {
      if (!run || run.legacy === true || run.id.startsWith("pending-coordinator:")) continue;
      for (const w of run.workers || []) {
        const state = String(w.state || "").trim().toLowerCase();
        const terminalState = String(w.terminalState || "").trim().toLowerCase();
        const waiting = String(w.waitingOnHuman || "").trim().toLowerCase();
        let severity = null;
        if ((state === "failed" || state === "lost") && terminalState !== "released") {
          severity = "blocked";
        } else if (waiting === "blocked") {
          severity = "blocked";
        } else if (waiting === "waiting") {
          severity = "waiting";
        }
        if (!severity) continue;
        const norm = normalizeTicketKey(w.ticketKey);
        if (norm) {
          if (seenKeys.has(norm)) continue;
          seenKeys.add(norm);
        }
        out.push({
          runId: run.id,
          runTitle: run.title,
          dispatchId: w.dispatchId,
          ticketKey: w.ticketKey,
          state: w.state,
          liveness: w.liveness,
          terminalState: w.terminalState,
          waitingOnHuman: w.waitingOnHuman,
          severity
        });
      }
    }
    return out;
  }
  function formatCoordinatorFailoverHeading(cf) {
    return cf.state === "succeeded" ? `协调者已故障转移（第 ${cf.generation} 代${cf.fromAgent && cf.toAgent ? `：${cf.fromAgent} → ${cf.toAgent}` : ""}）` : cf.state === "chain_exhausted" ? "协调者备用链已用尽" : cf.state === "successor_start_failed" ? "接替者没有启动" : cf.state === "pinned_blocked" ? "协调者引擎已钉住（未自动转移）" : "协调者上一轮异常（原因未确认，未自动转移）";
  }

  // packages/flowdeck/src/panel/store.ts
  var MAX_TICKET_DETAIL_DEPTH = 3;
  function pushTicketDetailToStack(stack, ticketKey, sourceTab) {
    const existingIdx = stack.findIndex((item) => item.kind === "ticket-detail" && item.ticketKey === ticketKey);
    if (existingIdx !== -1) {
      return {
        stack: stack.slice(0, existingIdx + 1),
        truncated: true,
        replacedTop: false
      };
    }
    const detailCount = stack.filter((item) => item.kind === "ticket-detail").length;
    const nextItem = { kind: "ticket-detail", ticketKey, sourceTab };
    if (detailCount >= MAX_TICKET_DETAIL_DEPTH && stack.length > 0 && stack[stack.length - 1].kind === "ticket-detail") {
      return {
        stack: [...stack.slice(0, -1), nextItem],
        truncated: false,
        replacedTop: true
      };
    }
    return {
      stack: [...stack, nextItem],
      truncated: false,
      replacedTop: false
    };
  }
  function createDefaultConfig() {
    return {
      version: 1,
      modules: { smartRouting: true, leanCoding: false },
      leanCoding: { defaultLevel: "full", bandBridge: false },
      dispatch: {
        agent: "claude",
        model: "claude-sonnet-4-6",
        effort: "high",
        launchSurface: "auto",
        deliveryMode: "auto",
        workspaceIsolation: "current"
      },
      routing: {
        autoInitialized: true,
        tracks: {
          deep: {
            agent: "claude",
            model: "claude-opus-4-6",
            effort: "high",
            workspaceIsolation: "new-child",
            fallbacks: [
              { agent: "antigravity", model: "gemini-4-neon", effort: "high" },
              { agent: "codex", model: "gpt-5.4", effort: "high" },
              { agent: "dsh", model: "deepseek-r1", effort: "high" }
            ]
          },
          balanced: {
            agent: "claude",
            model: "claude-sonnet-4-6",
            effort: "high",
            workspaceIsolation: "current",
            fallbacks: [
              { agent: "antigravity", model: "gemini-4-neon", effort: "medium" },
              { agent: "dsh", model: "deepseek-v3", effort: "medium" },
              { agent: "opencode", model: "claude-sonnet-4-6", effort: "medium" }
            ]
          },
          execution: {
            agent: "codex",
            model: "gpt-5.4",
            effort: "medium",
            workspaceIsolation: "new-child",
            fallbacks: [
              { agent: "antigravity", model: "gemini-helium", effort: "medium" },
              { agent: "claude", model: "claude-haiku-4-5", effort: "medium" },
              { agent: "opencode", model: "gpt-5.4", effort: "medium" }
            ]
          }
        },
        divisions: {},
        agents: {},
        agentPolicies: {
          claude: { maxConcurrent: 2, overflowPolicy: "spillover", fallbacks: [{ agent: "antigravity", model: "gemini-4-neon", effort: "high" }] },
          antigravity: { maxConcurrent: 2, overflowPolicy: "spillover", fallbacks: [{ agent: "dsh", model: "deepseek-v3", effort: "medium" }] },
          codex: { maxConcurrent: 2, overflowPolicy: "spillover", fallbacks: [{ agent: "antigravity", model: "gemini-helium", effort: "medium" }] },
          dsh: { maxConcurrent: 3, overflowPolicy: "spillover", fallbacks: [] },
          opencode: { maxConcurrent: 2, overflowPolicy: "serial", fallbacks: [] }
        },
        concurrency: {
          overflowPolicy: "spillover",
          countWaitingAsActive: false
        }
      },
      prompts: {
        fallbackMode: "always-include",
        sources: [
          { id: "pack-agency", label: "agency-agents", mode: "snapshot", enabled: false }
        ]
      }
    };
  }
  var DEFAULT_SKILLS = Object.freeze([
    { name: "prototype", desc: "低保真交互原型快速验证", tone: "info" },
    { name: "grilling", desc: "决策追问与边界压力测试", tone: "warning" },
    { name: "domain-modeling", desc: "术语表与 ADR 架构决策", tone: "purple" },
    { name: "orchestration", desc: "Orca 原生多 Worker 编排指南", tone: "success" }
  ]);
  function createPresetState(preset = "routing_normal", now = Date.now()) {
    const config = createDefaultConfig();
    const tickets = [
      {
        key: "108",
        title: "窄侧栏合并信息架构与需求自动分配交互原型",
        labels: ["wayfinder:prototype", "ui"],
        body: "在 Orca 280-380px 窄侧栏验证模块开关、需求自动分配、并发水位与双粒度冷却落位。",
        parentKey: "105",
        wave: 2,
        writeTargets: ["docs/prototype/unified-narrow-pane/"],
        readOnly: false
      },
      {
        key: "109",
        title: "MCP 工具面收敛与最小上下文 Token 预算",
        labels: ["wayfinder:research", "mcp"],
        body: "收拢双插件 16 个 MCP 工具至统一精简面并锁定 ROLE_BRIEF_MAX_PERSONA_BYTES 上限。",
        parentKey: "105",
        wave: 2,
        writeTargets: ["docs/adr/0010-mcp-token-budget.md"],
        readOnly: false
      },
      {
        key: "112",
        title: "实现单一 Orca 兼容层 cli-transport 与 relayed-wsl 分类",
        labels: ["wayfinder:impl", "compat"],
        body: "合并双 CLI 包装层，补齐 ORCA_* 环境变量剥离与 relayed-wsl 路由防护。",
        parentKey: "105",
        wave: 1,
        writeTargets: ["plugins/flowdeck/src/orca-compat/"],
        readOnly: false
      },
      {
        key: "113",
        title: "补齐 orca-compat 静态边界审计与单测套件",
        labels: ["wayfinder:impl", "test"],
        body: "扫描全仓禁止 orca-compat 之外导入 node:child_process，覆盖 5 级宿主分类。",
        parentKey: "105",
        wave: 1,
        writeTargets: ["plugins/flowdeck/src/orca-compat/"],
        readOnly: false
      },
      {
        key: "114",
        title: "只读核查双旧插件迁移清单与残留技能哈希",
        labels: ["wayfinder:research"],
        body: "只读核查 .matt-deck-skills.json 与 .tar-skills.json 合并规则。",
        parentKey: "105",
        wave: 3,
        deps: ["112", "113"],
        writeTargets: [],
        readOnly: true
      }
    ];
    let concurrency = {
      claude: { working: 1, starting: 0, waiting: 1 },
      antigravity: { working: 0, starting: 0, waiting: 0 },
      codex: { working: 0, starting: 0, waiting: 0 },
      dsh: { working: 0, starting: 0, waiting: 0 },
      opencode: { working: 0, starting: 0, waiting: 0 }
    };
    let cooldowns = [];
    let gates = [];
    let runs = [];
    let workRouteTickets = [
      {
        key: "109",
        title: "MCP 工具面收敛与最小上下文 Token 预算",
        state: "working",
        live: true,
        agent: "claude",
        surface: "Chat",
        branch: "ticket-109-mcp-token-budget",
        pr: null,
        updated: "2 分钟前"
      }
    ];
    let coexistenceDetected = false;
    let activeTab = "board";
    let subview = null;
    let stripExpanded = false;
    let rosterExpanded = false;
    let dispatchBanner = null;
    let needsPostMigrationConfirmation = false;
    let workspacePreset = {};
    let hygieneSnapshot = null;
    let hygieneExpanded = false;
    let leanRulesStatus = null;
    let externalPonytailCoexistence = null;
    let bandDirDetected = false;
    if (preset === "pure_off") {
      config.modules.smartRouting = false;
    } else if (preset === "routing_normal") {
      config.modules.smartRouting = true;
      runs = [
        {
          id: "run_105_w3",
          title: "Map #105 Wave 3 调研与原型",
          status: "running",
          coordinator: "antigravity",
          wavesDone: "1/3",
          activeWorkers: 1
        }
      ];
    } else if (preset === "failover_spillover") {
      config.modules.smartRouting = true;
      coexistenceDetected = true;
      needsPostMigrationConfirmation = true;
      concurrency = {
        claude: { working: 1, starting: 0, waiting: 1 },
        antigravity: { working: 2, starting: 0, waiting: 0 },
        codex: { working: 1, starting: 0, waiting: 0 },
        dsh: { working: 0, starting: 0, waiting: 0 },
        opencode: { working: 0, starting: 0, waiting: 0 }
      };
      cooldowns = [
        {
          key: "agent:claude",
          scope: "agent",
          agent: "claude",
          model: null,
          reasonKind: "usage_limit",
          source: "auto_structured",
          expiresAt: now + 12 * 60 * 1e3 + 18 * 1e3,
          remainingMs: 12 * 60 * 1e3 + 18 * 1e3,
          message: "429 / 5h 额度触顶 (被动探针 auto_structured)"
        },
        {
          key: "model:codex:gpt-5.4",
          scope: "model",
          agent: "codex",
          model: "gpt-5.4",
          reasonKind: "rate_limit_429",
          source: "auto_structured",
          expiresAt: now + 8 * 60 * 1e3 + 42 * 1e3,
          remainingMs: 8 * 60 * 1e3 + 42 * 1e3,
          message: "单模型限流 (其他模型仍可用)"
        }
      ];
      gates = [
        {
          id: "gate_112",
          ticketKey: "112",
          runId: "run_105_w3",
          title: "Worker 切备用前确认：#112 三次尝试后需人工裁决",
          detail: "claude 整冷却、antigravity 满并发(2/2)；按 Q3=A 硬门控，请裁决继续切 dsh 或暂停等待。",
          options: ["批准切 dsh 继续", "等待 claude 解锁", "暂缓此票"],
          status: "pending"
        }
      ];
      runs = [
        {
          id: "run_105_w3",
          title: "Map #105 合并架构 Wave 3",
          status: "running",
          coordinator: "dsh (从 claude 切备用)",
          wavesDone: "1/3",
          activeWorkers: 2
        }
      ];
      workRouteTickets = [
        {
          key: "109",
          title: "MCP 工具面收敛与最小上下文 Token 预算",
          state: "working",
          live: true,
          agent: "antigravity",
          surface: "Chat",
          branch: "ticket-109-mcp-token-budget",
          pr: "PR #118",
          updated: "刚刚"
        },
        {
          key: "112",
          title: "实现单一 Orca 兼容层 cli-transport",
          state: "blocked",
          live: true,
          agent: "codex",
          surface: "Terminal",
          branch: "ticket-112-orca-compat",
          pr: null,
          updated: "2 分钟前",
          resumable: true,
          presence: "exited"
        }
      ];
      stripExpanded = true;
      activeTab = "workroute";
      dispatchBanner = {
        tone: "warning",
        kind: "failover",
        title: "已自动切换备用路由（诚实披露）",
        detail: "领队路由 claude → dsh（claude 整 Agent 冷却剩余 12m，antigravity 满并发 2/2 溢出）。已发 1 条节流桌面提醒。"
      };
    } else if (preset === "role_roster_open") {
      config.modules.smartRouting = true;
      config.prompts.sources[0].enabled = true;
      config.routing.agents["ws/orca-compat-guardian"] = { track: "deep" };
      rosterExpanded = true;
      subview = { kind: "env-settings", section: "routing" };
    } else if (preset === "lean_off") {
      config.modules.smartRouting = true;
      config.modules.leanCoding = false;
      config.leanCoding = { defaultLevel: "full", bandBridge: false };
      activeTab = "workroute";
      hygieneExpanded = false;
      hygieneSnapshot = null;
      leanRulesStatus = {
        ok: true,
        status: "absent",
        blockLevel: null,
        effectiveLevel: "off",
        effectiveEnabled: false
      };
    } else if (preset === "lean_observed") {
      config.modules.smartRouting = true;
      config.modules.leanCoding = true;
      config.leanCoding = { defaultLevel: "full", bandBridge: false };
      activeTab = "workroute";
      hygieneExpanded = false;
      bandDirDetected = true;
      leanRulesStatus = {
        ok: true,
        status: "present",
        filePath: "/workspace/Orca-plugin/AGENTS.md",
        blockLevel: "full",
        effectiveLevel: "full",
        effectiveEnabled: true
      };
      hygieneSnapshot = {
        workspacePath: "/workspace/Orca-plugin",
        computedAt: now,
        level: "full",
        coverage: {
          state: "observed",
          reasons: ["local_git_and_hook"],
          gitObserved: true,
          testsObserved: true,
          externalBandObserved: false
        },
        reuse: { reusePct: 74, reused: 14, created: 5 },
        callers: {
          openCount: 2,
          locations: [
            { symbol: "classifyTrack", file: "src/routing/classifier.ts", line: 142 },
            { symbol: "buildWorkerSpec", file: "src/delivery.ts", line: 88 }
          ]
        },
        tests: { state: "pass", passed: 18, failed: 0, updatedAt: now },
        debt: { shortcutCount: 3, noTriggerCount: 1 },
        externalBand: null
      };
    } else if (preset === "lean_partial_drift") {
      config.modules.smartRouting = true;
      config.modules.leanCoding = true;
      config.leanCoding = { defaultLevel: "full", bandBridge: false };
      workspacePreset = { leanCodingLevel: "ultra" };
      activeTab = "workroute";
      hygieneExpanded = true;
      bandDirDetected = true;
      leanRulesStatus = {
        ok: true,
        status: "outdated",
        filePath: "/workspace/Orca-plugin/AGENTS.md",
        blockLevel: "lite",
        effectiveLevel: "ultra",
        effectiveEnabled: true,
        message: "AGENTS.md block is lite, workspace effective level is ultra"
      };
      externalPonytailCoexistence = {
        detected: true,
        unmanagedSkills: ["ponytail"],
        claudeHooksDetected: true,
        bandDirDetected: true,
        bandDirPath: "~/.config/ponytail/band",
        checkedAt: now
      };
      hygieneSnapshot = {
        workspacePath: "/workspace/Orca-plugin",
        computedAt: now,
        level: "ultra",
        coverage: {
          state: "partial",
          reasons: ["git_only_no_test_hook"],
          gitObserved: true,
          testsObserved: false,
          externalBandObserved: false
        },
        reuse: { reusePct: null, reused: 1, created: 1 },
        callers: { openCount: 0, locations: [] },
        tests: { state: null },
        debt: { shortcutCount: 2, noTriggerCount: 1 },
        externalBand: null
      };
    } else if (preset === "lean_band_bridge") {
      config.modules.smartRouting = true;
      config.modules.leanCoding = true;
      config.leanCoding = { defaultLevel: "full", bandBridge: true };
      activeTab = "workroute";
      hygieneExpanded = true;
      bandDirDetected = true;
      leanRulesStatus = {
        ok: true,
        status: "present",
        filePath: "/workspace/Orca-plugin/AGENTS.md",
        blockLevel: "full",
        effectiveLevel: "full",
        effectiveEnabled: true
      };
      hygieneSnapshot = {
        workspacePath: "/workspace/Orca-plugin",
        computedAt: now,
        level: "full",
        coverage: {
          state: "observed",
          reasons: ["local_git_and_hook", "external_claude_band_only"],
          gitObserved: true,
          testsObserved: true,
          externalBandObserved: true
        },
        reuse: { reusePct: 74, reused: 14, created: 5 },
        callers: {
          openCount: 2,
          locations: [
            { symbol: "classifyTrack", file: "src/routing/classifier.ts", line: 142 },
            { symbol: "buildWorkerSpec", file: "src/delivery.ts", line: 88 }
          ]
        },
        tests: { state: "pass", passed: 18, failed: 0, updatedAt: now },
        debt: { shortcutCount: 3, noTriggerCount: 1 },
        externalBand: {
          sourceLabel: "External Ponytail Ledger (Claude Code only)",
          projectKey: "Orca-plugin",
          costUsd: 12.4,
          tokensTotal: 18e5,
          tokensOutput: 41e4,
          agentMinutes: 42,
          twelveWeekSummary: { sessions: 19, activeWeeks: 6 },
          boardHtmlPath: "~/.config/ponytail/band/board.html"
        }
      };
    }
    return {
      workspace: {
        name: "Orca-plugin",
        path: "/workspace/Orca-plugin",
        workspaces: [],
        pinned: false,
        isGit: true,
        hostKind: "local",
        backendId: "GitHub (mm-zcx/Orca-plugin)",
        omittedHostIds: ["relayed-wsl:Ubuntu"],
        preset: workspacePreset,
        coexistence: {
          legacyDeckInstalled: coexistenceDetected,
          legacyTarInstalled: coexistenceDetected,
          detectedPlugins: coexistenceDetected ? [
            { id: "mattpocock-deck", source: "plugins-lock" },
            { id: "team-agent-router", source: "plugins-lock" }
          ] : [],
          uninstallCommands: coexistenceDetected ? ["orca plugin uninstall mattpocock-deck", "orca plugin uninstall team-agent-router"] : [],
          dismissedForSession: false,
          canCleanLegacySkillManifests: !coexistenceDetected,
          legacySkillManifestPaths: []
        },
        coexistenceDismissed: false,
        needsPostMigrationConfirmation,
        onboardingDismissed: false,
        onboarding: null,
        rulesStatus: null,
        leanRulesStatus,
        externalPonytailCoexistence,
        bandDirDetected,
        skillLang: "zh",
        skills: DEFAULT_SKILLS,
        quickSkillQuery: "",
        skillDocPreview: null,
        checksSummary: { status: "ok", passed: 6, total: 6, detail: "全部通过" }
      },
      board: {
        tickets,
        query: "",
        stateFilter: "open",
        loading: false,
        rev: 1,
        error: null
      },
      map: {
        containers: [
          {
            id: "105",
            key: "105",
            kind: "map",
            title: "Orca 统一插件合并与编排并发降本规划地图",
            state: "open",
            labels: ["wayfinder:map"]
          }
        ],
        archiveMode: "active",
        selectedContainerId: "105",
        mapKey: "105",
        mapTitle: "Orca 统一插件合并与编排并发降本规划地图",
        mapKind: "map",
        mapState: "open",
        mapUrl: null,
        tickets,
        statusFilter: "all",
        loading: false,
        syncingLive: false,
        feedSource: null,
        error: null,
        overrides: {},
        serverPlan: null
      },
      workroute: {
        tickets: workRouteTickets,
        runs,
        gates,
        filter: "all",
        stripExpanded,
        workerReadPreview: null,
        hygieneSnapshot,
        hygieneExpanded,
        hygieneLoading: false,
        runtimeStatus: "ready",
        runtimeError: null,
        syncedAt: now,
        orchestrationAt: now,
        liveStatusAvailable: true,
        orchestrationAvailable: true,
        orchestrationDetail: null,
        pendingActions: {},
        gateConfirmations: {},
        locatedTarget: null,
        openMenuKey: null,
        confirmDanger: null,
        finishedExpanded: false,
        legacyRunsExpanded: false
      },
      routing: {
        config,
        catalog: null,
        concurrency,
        cooldowns,
        rosterExtra: [],
        rosterLive: null,
        departmentIndex: EMPTY_DEPARTMENT_INDEX,
        memberSkills: [],
        rosterLoading: false,
        manualBreakOpen: false,
        manualBreakForm: {
          agent: "claude",
          scope: "agent",
          model: "claude-sonnet-4-6",
          durationMin: 30
        },
        trackEdit: null,
        capsExpanded: false,
        fidelityBannerExpanded: false,
        rosterExpanded,
        rosterQuery: "",
        scopeDraft: { deptId: null, zh: "", en: "" }
      },
      ui: {
        theme: "dark",
        locale: "zh",
        activeTab,
        subview,
        subviewStack: subview ? [{ ...subview, sourceTab: activeTab }] : [],
        popover: null,
        demandForm: {
          title: "新增统一插件双粒度冷却防误触熔断条",
          body: "需要在窄侧栏运行态与路由设置中展示并发水位、双粒度冷却倒计时与两步防误触熔断确认。",
          trackOverride: "",
          roleOverride: "",
          isolationOverride: ""
        },
        demandFormError: null,
        usageKeySet: null,
        confirmDraft: {
          ticketKey: "108",
          hopIndex: null,
          agentOverride: "",
          surface: "auto",
          isolation: "",
          roleKey: "",
          leanCodingLevel: ""
        },
        ticketDetail: null,
        ticketDetailCache: {},
        dispatchBanner,
        dispatchBusyTickets: {},
        presetSaving: false,
        toasts: [],
        now,
        booted: true,
        busyAction: null,
        compactPresetLabel: false
      }
    };
  }
  function createEmptyLiveState(now = Date.now()) {
    const base = createPresetState("routing_normal", now);
    return {
      ...base,
      board: { tickets: [], query: "", stateFilter: "open", loading: true, rev: 0, error: null },
      map: {
        containers: [],
        archiveMode: "active",
        selectedContainerId: "",
        mapKey: "",
        mapTitle: "",
        mapKind: "map",
        mapState: "open",
        mapUrl: null,
        tickets: [],
        statusFilter: "all",
        loading: false,
        syncingLive: false,
        feedSource: null,
        error: null,
        overrides: {},
        serverPlan: null
      },
      workroute: {
        tickets: [],
        runs: [],
        gates: [],
        filter: "all",
        stripExpanded: false,
        workerReadPreview: null,
        hygieneSnapshot: null,
        hygieneExpanded: false,
        hygieneLoading: false,
        runtimeStatus: "loading",
        runtimeError: null,
        syncedAt: null,
        orchestrationAt: 0,
        liveStatusAvailable: true,
        orchestrationAvailable: true,
        orchestrationDetail: null,
        pendingActions: {},
        gateConfirmations: {},
        locatedTarget: null,
        openMenuKey: null,
        confirmDanger: null,
        finishedExpanded: false,
        legacyRunsExpanded: false
      },
      routing: {
        ...base.routing,
        config: {
          ...base.routing.config,
          routing: {
            ...base.routing.config.routing,
            agentPolicies: {}
          }
        },
        concurrency: {},
        cooldowns: [],
        departmentIndex: EMPTY_DEPARTMENT_INDEX,
        memberSkills: []
      },
      ui: { ...base.ui, booted: false }
    };
  }
  function previewContextFromState(state) {
    return {
      config: state.routing.config,
      workspacePreset: state.workspace.preset,
      isGit: state.workspace.isGit,
      cooldowns: state.routing.cooldowns,
      concurrency: state.routing.concurrency,
      workRouteTickets: state.workroute.tickets,
      runs: state.workroute.runs,
      rosterExtra: state.routing.rosterExtra,
      rosterLive: state.routing.rosterLive,
      departmentIndex: state.routing.departmentIndex,
      memberSkills: state.routing.memberSkills,
      now: state.ui.now
    };
  }
  function normalizeSnapshotLabels(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (const item of raw) {
      if (typeof item === "string" && item.trim()) {
        out.push(item.trim());
      } else if (item && typeof item === "object" && typeof item.name === "string") {
        const name = item.name.trim();
        if (name) out.push(name);
      }
    }
    return out;
  }
  function normalizeSnapshotDeps(row) {
    const raw = Array.isArray(row.blockedBy) ? row.blockedBy : Array.isArray(row.deps) ? row.deps : [];
    const out = [];
    for (const d of raw) {
      if (typeof d === "string" && d.trim()) out.push(d.trim());
      else if (typeof d === "number" && Number.isFinite(d)) out.push(String(d));
      else if (d && typeof d === "object" && d.key != null) {
        const k = String(d.key).trim();
        if (k) out.push(k);
      }
    }
    return out;
  }
  function mapSnapshotRowToTicket(raw) {
    if (!raw || typeof raw !== "object") return null;
    const row = raw;
    const keyRaw = row.key ?? row.number;
    if (keyRaw === null || keyRaw === void 0 || String(keyRaw).trim() === "") return null;
    const key = String(keyRaw).trim();
    const title = typeof row.title === "string" && row.title.trim() ? row.title.trim() : `#${key}`;
    const stateStr = typeof row.state === "string" ? row.state.trim().toLowerCase() : "open";
    const state = stateStr === "closed" ? "closed" : "open";
    const parentObj = row.parent && typeof row.parent === "object" ? row.parent : null;
    const parentRaw = row.parentKey ?? parentObj?.key ?? parentObj?.number;
    const parentKey = parentRaw !== null && parentRaw !== void 0 && String(parentRaw).trim() ? String(parentRaw).trim() : null;
    const levelNum = typeof row.level === "number" && Number.isFinite(row.level) ? Math.max(1, Math.floor(row.level) + 1) : typeof row.wave === "number" && Number.isFinite(row.wave) ? Math.max(1, Math.floor(row.wave)) : void 0;
    return {
      key,
      title,
      body: typeof row.body === "string" ? row.body : void 0,
      labels: normalizeSnapshotLabels(row.labels),
      state,
      parentKey,
      deps: normalizeSnapshotDeps(row),
      wave: levelNum,
      url: typeof row.url === "string" ? row.url : void 0
    };
  }
  function compareTicketsOpenFirstDesc(a, b) {
    const aClosed = a.state === "closed" ? 1 : 0;
    const bClosed = b.state === "closed" ? 1 : 0;
    if (aClosed !== bClosed) return aClosed - bClosed;
    const aNum = Number(a.key);
    const bNum = Number(b.key);
    if (Number.isFinite(aNum) && Number.isFinite(bNum) && aNum !== bNum) return bNum - aNum;
    return b.key.localeCompare(a.key);
  }
  function detectContainerKind(row, labels) {
    const rawType = typeof row.type === "string" ? row.type.trim().toLowerCase() : "";
    const urlStr = typeof row.url === "string" ? row.url.trim().toLowerCase() : "";
    const pathStr = typeof row.path === "string" ? row.path.trim().toLowerCase() : "";
    const lowLabels = labels.map((l) => l.toLowerCase());
    if (rawType === "spec" || urlStr.endsWith("/spec.md") || urlStr.endsWith("\\spec.md") || pathStr.endsWith("/spec.md") || pathStr.endsWith("\\spec.md") || lowLabels.includes("spec")) {
      return "spec";
    }
    return "map";
  }
  function assignTopologicalWaves(tickets) {
    const byKey = /* @__PURE__ */ new Map();
    for (const t of tickets) byKey.set(t.key, t);
    const memo = /* @__PURE__ */ new Map();
    const computeWave = (key, visiting) => {
      const cached = memo.get(key);
      if (cached !== void 0) return cached;
      const t = byKey.get(key);
      if (!t) return 1;
      const inMapDeps = (t.deps || []).filter((d) => byKey.has(d) && d !== key);
      if (inMapDeps.length === 0) {
        const base = t.wave && t.wave > 0 ? t.wave : 1;
        memo.set(key, base);
        return base;
      }
      visiting.add(key);
      let maxParent = 0;
      for (const dep of inMapDeps) {
        const w = visiting.has(dep) ? 1 : computeWave(dep, visiting);
        if (w > maxParent) maxParent = w;
      }
      visiting.delete(key);
      const wave = maxParent + 1;
      memo.set(key, wave);
      return wave;
    };
    return tickets.map((t) => ({ ...t, wave: computeWave(t.key, /* @__PURE__ */ new Set()) })).sort((a, b) => {
      const aw = a.wave || 1;
      const bw = b.wave || 1;
      if (aw !== bw) return aw - bw;
      const aNum = Number(a.key);
      const bNum = Number(b.key);
      if (Number.isFinite(aNum) && Number.isFinite(bNum) && aNum !== bNum) return aNum - bNum;
      return a.key.localeCompare(b.key);
    });
  }
  function compareContainersDesc(a, b) {
    const aClosed = a.state === "closed" ? 1 : 0;
    const bClosed = b.state === "closed" ? 1 : 0;
    if (aClosed !== bClosed) return aClosed - bClosed;
    const aNum = Number(a.key);
    const bNum = Number(b.key);
    if (Number.isFinite(aNum) && Number.isFinite(bNum) && aNum !== bNum) return bNum - aNum;
    return b.key.localeCompare(a.key);
  }
  function mapSnapshotRowToContainer(raw) {
    if (!raw || typeof raw !== "object") return null;
    const row = raw;
    const ticket = mapSnapshotRowToTicket(row);
    if (!ticket) return null;
    const effortId = typeof row.effortId === "string" && row.effortId.trim() ? row.effortId.trim() : typeof row.effort === "string" && row.effort.trim() ? row.effort.trim() : void 0;
    const id = effortId ? `${effortId}/${ticket.key}` : ticket.key;
    const labels = ticket.labels || [];
    return {
      id,
      key: ticket.key,
      effortId,
      kind: detectContainerKind(row, labels),
      title: ticket.title,
      state: ticket.state === "closed" ? "closed" : "open",
      url: ticket.url,
      labels
    };
  }
  function extractBoardAndMapFromSnapshot(data, prevMap) {
    const snap = data.snapshot && typeof data.snapshot === "object" ? data.snapshot : null;
    if (!snap) {
      return { tickets: [], containers: [], archiveMode: "active", selectedContainer: null, mapTickets: [] };
    }
    const rawIssues = Array.isArray(snap.issues) ? snap.issues : [];
    const rawThin = Array.isArray(snap.thinTickets) ? snap.thinTickets : [];
    const rawMaps = Array.isArray(snap.maps) ? snap.maps : [];
    const byKey = /* @__PURE__ */ new Map();
    const primaryRows = rawIssues.length > 0 ? rawIssues : rawThin;
    for (const r of primaryRows) {
      const t = mapSnapshotRowToTicket(r);
      if (t && !byKey.has(t.key)) byKey.set(t.key, t);
    }
    const containerById = /* @__PURE__ */ new Map();
    for (const m of rawMaps) {
      const mt = mapSnapshotRowToTicket(m);
      if (mt && !byKey.has(mt.key)) byKey.set(mt.key, mt);
      const c = mapSnapshotRowToContainer(m);
      if (c && !containerById.has(c.id)) {
        containerById.set(c.id, { raw: m, container: c });
      }
      if (m && typeof m === "object" && Array.isArray(m.tickets)) {
        for (const child of m.tickets) {
          const ct = mapSnapshotRowToTicket(child);
          if (ct && !byKey.has(ct.key)) byKey.set(ct.key, ct);
        }
      }
    }
    const tickets = Array.from(byKey.values()).sort(compareTicketsOpenFirstDesc);
    const containers = Array.from(containerById.values()).map((e) => e.container).sort(compareContainersDesc);
    const activeList = containers.filter((c) => c.state !== "closed");
    const archivedList = containers.filter((c) => c.state === "closed");
    const archiveMode = prevMap?.archiveMode || "active";
    const pool = archiveMode === "archived" ? archivedList : activeList;
    const prevSelectedId = prevMap?.selectedContainerId || "";
    const selectedContainer = pool.find((c) => c.id === prevSelectedId) || pool[0] || null;
    let mapTickets = [];
    if (selectedContainer) {
      const rawEntry = containerById.get(selectedContainer.id)?.raw;
      const embedded = rawEntry && Array.isArray(rawEntry.tickets) ? rawEntry.tickets.map(mapSnapshotRowToTicket).filter((t) => t !== null) : [];
      const parentLinked = embedded.length > 0 ? embedded : tickets.filter((t) => t.parentKey === selectedContainer.key && t.key !== selectedContainer.key);
      mapTickets = assignTopologicalWaves(parentLinked);
    }
    return {
      tickets,
      containers,
      archiveMode,
      selectedContainer,
      mapTickets
    };
  }
  function normalizeTicketDetailBlockers(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    const seen = /* @__PURE__ */ new Set();
    for (const item of raw) {
      if (typeof item === "string" || typeof item === "number") {
        const key = String(item).trim();
        if (key && !seen.has(key)) {
          seen.add(key);
          out.push({ key });
        }
      } else if (item && typeof item === "object") {
        const rec = item;
        const key = String(rec.key ?? rec.number ?? "").trim();
        if (key && !seen.has(key)) {
          seen.add(key);
          out.push({
            key,
            title: typeof rec.title === "string" ? rec.title.trim() : void 0,
            state: typeof rec.state === "string" ? rec.state.trim().toLowerCase() : void 0
          });
        }
      }
    }
    return out;
  }
  function mapWorkRouteTickets(snap) {
    return (snap.tickets || []).map((t) => ({
      key: t.ticketKey,
      title: t.title || `工单 #${t.ticketKey}`,
      state: t.state,
      live: t.live,
      agent: t.sessionLabels?.[0] || "agent",
      surface: t.sessionKind === "chat" ? "Chat" : "Terminal",
      branch: t.workspaceIds?.[0] ? `ticket-${t.ticketKey}` : "current",
      pr: t.linkedPR ? t.linkedPR.label || `PR #${t.linkedPR.number || ""}` : null,
      updated: t.live ? "活跃中" : "已结束",
      terminalId: t.terminalIds?.[0],
      workspaceId: t.workspaceIds?.[0],
      chatRef: t.chatRef,
      chatTitle: t.chatTitle,
      resumable: t.resumable,
      releasable: t.releasable,
      orchestrationRunId: t.orchestrationRunId,
      presence: t.presence
    }));
  }
  function createFlowDeckStore(initial = createPresetState("routing_normal")) {
    let current = initial;
    const listeners = /* @__PURE__ */ new Set();
    let batchDepth = 0;
    let dirtyInBatch = false;
    let toastSeq = 0;
    const emit = () => {
      if (batchDepth > 0) {
        dirtyInBatch = true;
        return;
      }
      for (const fn of Array.from(listeners)) {
        fn(current);
      }
    };
    const store = {
      getState: () => current,
      subscribe(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      setSlice(slice, updater) {
        const prev = current[slice];
        let nextSlice = typeof updater === "function" ? updater(prev) : { ...prev, ...updater };
        if (nextSlice === prev) return;
        if (slice === "ui") {
          const prevUi = prev;
          const uiNext = nextSlice;
          const stackChanged = uiNext.subviewStack !== prevUi.subviewStack;
          const subviewChanged = uiNext.subview !== prevUi.subview;
          if (stackChanged) {
            const top = uiNext.subviewStack[uiNext.subviewStack.length - 1] ?? null;
            if (uiNext.subview !== top) {
              nextSlice = { ...uiNext, subview: top };
            }
          } else if (subviewChanged) {
            const nextStack = uiNext.subview ? [{ ...uiNext.subview, sourceTab: uiNext.subview.sourceTab || uiNext.activeTab }] : [];
            nextSlice = { ...uiNext, subviewStack: nextStack };
          }
        }
        current = { ...current, [slice]: nextSlice };
        emit();
      },
      replaceState(next) {
        current = next;
        emit();
      },
      batch(fn) {
        batchDepth += 1;
        try {
          fn();
        } finally {
          batchDepth -= 1;
          if (batchDepth === 0 && dirtyInBatch) {
            dirtyInBatch = false;
            emit();
          }
        }
      },
      applyBootstrap(data) {
        store.batch(() => {
          const focused = data.workspaces?.find((w) => w.path === data.focusedCwd) || data.workspaces?.[0];
          store.setSlice("workspace", (prev) => ({
            ...prev,
            name: focused?.name || (data.focusedCwd ? data.focusedCwd.split("/").filter(Boolean).pop() || "workspace" : prev.name),
            path: data.focusedCwd || focused?.path || prev.path,
            hostFocusedCwd: data.focusedCwd || focused?.path || prev.hostFocusedCwd || null,
            workspaces: data.workspaces || prev.workspaces,
            isGit: data.delivery?.isGitProject ?? prev.isGit,
            hostKind: data.delivery?.hostKind || data.routingHealth?.hostKind || prev.hostKind,
            preset: data.delivery?.workspaceOverride || prev.preset,
            coexistence: data.migration?.coexistence || prev.coexistence,
            coexistenceDismissed: Boolean(data.migration?.coexistence?.dismissedForSession),
            needsPostMigrationConfirmation: Boolean(data.migration?.needsPostMigrationConfirmation)
          }));
          if (data.config) {
            store.setSlice("routing", (prev) => ({ ...prev, config: data.config }));
          }
          if (data.routingHealth) {
            store.applyRoutingHealth(data.routingHealth);
          }
          store.setSlice("ui", { booted: true });
          if (data.pendingNavigationIntent) {
            store.applyNavigationIntent(data.pendingNavigationIntent);
          }
        });
      },
      applySnapshotRead(data) {
        if (!data?.snapshot || typeof data.snapshot !== "object") {
          store.setSlice("board", { loading: false, refreshing: false });
          return;
        }
        const parsed = extractBoardAndMapFromSnapshot(data, current.map);
        store.batch(() => {
          if (typeof data.backendId === "string" && data.backendId.trim()) {
            store.setSlice("workspace", { backendId: data.backendId.trim() });
          }
          store.setSlice("board", (prev) => ({
            ...prev,
            tickets: parsed.tickets,
            loading: false,
            refreshing: false,
            rev: typeof data.rev === "number" && Number.isFinite(data.rev) ? data.rev : prev.rev,
            error: null
          }));
          store.setSlice("map", (prev) => {
            const sel = parsed.selectedContainer;
            const sameContainer = Boolean(sel && sel.id === prev.selectedContainerId);
            const nextTickets = parsed.mapTickets.length > 0 ? parsed.mapTickets : sameContainer ? prev.tickets : [];
            return {
              ...prev,
              containers: parsed.containers,
              archiveMode: parsed.archiveMode,
              selectedContainerId: sel?.id || "",
              mapKey: sel?.key || "",
              mapTitle: sel?.title || "",
              mapKind: sel?.kind || "map",
              mapState: sel?.state || "open",
              mapUrl: sel?.url || null,
              tickets: nextTickets,
              error: null
            };
          });
        });
      },
      applySnapshotError(message) {
        store.setSlice("board", (prev) => ({
          ...prev,
          loading: false,
          refreshing: false,
          error: message || "读取工单快照失败"
        }));
      },
      applyMapDetail(containerId, data, opts) {
        const st = current.map;
        if (st.selectedContainerId && containerId && st.selectedContainerId !== containerId) {
          return;
        }
        const mapRaw = data.map && typeof data.map === "object" ? data.map : {};
        const mapTicket = mapSnapshotRowToTicket(mapRaw);
        const mapLabels = mapTicket?.labels || [];
        const hasChildrenField = Array.isArray(data.children);
        const childrenRaw = hasChildrenField ? data.children : [];
        const mappedChildren = childrenRaw.map(mapSnapshotRowToTicket).filter((t) => t !== null && (!mapTicket || t.key !== mapTicket.key));
        const wavedChildren = assignTopologicalWaves(mappedChildren);
        const feedSource = data.feedMeta?.source || (opts?.live ? "live" : "projection");
        store.setSlice("map", (prev) => ({
          ...prev,
          mapKey: mapTicket?.key || prev.mapKey,
          mapTitle: mapTicket?.title || prev.mapTitle,
          mapKind: mapTicket ? detectContainerKind(mapRaw, mapLabels) : prev.mapKind,
          mapState: mapTicket ? mapTicket.state === "closed" ? "closed" : "open" : prev.mapState,
          mapUrl: mapTicket?.url || prev.mapUrl,
          tickets: hasChildrenField ? wavedChildren : prev.tickets,
          loading: false,
          syncingLive: opts?.live ? false : prev.syncingLive,
          feedSource,
          error: null
        }));
      },
      applyMapDetailError(containerId, message) {
        if (current.map.selectedContainerId && containerId && current.map.selectedContainerId !== containerId) {
          return;
        }
        store.setSlice("map", (prev) => ({
          ...prev,
          loading: false,
          syncingLive: false,
          error: message || "加载地图子票失败"
        }));
      },
      applyTicketDetail(data) {
        const raw = data.ticket && typeof data.ticket === "object" ? data.ticket : {};
        const mapped = mapSnapshotRowToTicket(raw);
        const prev = current.ui.ticketDetail;
        const ticketKey = mapped?.key || prev?.ticketKey || "";
        if (!ticketKey) return;
        const cachedPrev = current.ui.ticketDetailCache[ticketKey] || (prev?.ticketKey === ticketKey ? prev : null);
        const commentsRaw = Array.isArray(raw.comments) ? raw.comments : [];
        const commentsCount = typeof raw.commentCount === "number" && Number.isFinite(raw.commentCount) ? raw.commentCount : commentsRaw.length;
        const nextDetail = {
          ticketKey,
          title: mapped?.title || cachedPrev?.title || `#${ticketKey}`,
          state: mapped ? mapped.state === "closed" ? "closed" : "open" : cachedPrev?.state || "open",
          body: typeof raw.body === "string" ? raw.body : cachedPrev?.body || "",
          url: mapped?.url || cachedPrev?.url,
          labels: mapped?.labels?.length ? mapped.labels : cachedPrev?.labels || [],
          blockedBy: normalizeTicketDetailBlockers(raw.blockedBy ?? raw.deps),
          commentsCount,
          loading: false,
          error: null,
          sourceTab: cachedPrev?.sourceTab || "map-v2"
        };
        store.setSlice("ui", (uiPrev) => ({
          ...uiPrev,
          ticketDetailCache: { ...uiPrev.ticketDetailCache, [ticketKey]: nextDetail },
          ticketDetail: uiPrev.ticketDetail?.ticketKey === ticketKey ? nextDetail : uiPrev.ticketDetail
        }));
      },
      applyTicketDetailError(message) {
        const prev = current.ui.ticketDetail;
        if (!prev) return;
        const errDetail = {
          ...prev,
          loading: false,
          error: message || "读取工单详情失败"
        };
        store.setSlice("ui", (uiPrev) => ({
          ...uiPrev,
          ticketDetail: errDetail
        }));
      },
      applyRoutingHealth(health) {
        store.batch(() => {
          if (health.concurrency?.omittedHostIds) {
            store.setSlice("workspace", {
              hostKind: health.hostKind || current.workspace.hostKind,
              omittedHostIds: health.concurrency.omittedHostIds
            });
          }
          store.setSlice("routing", (prev) => {
            const nextConc = {};
            if (health.concurrency?.byAgent) {
              for (const [id, st] of Object.entries(health.concurrency.byAgent)) {
                nextConc[id] = { working: st.working, starting: st.starting, waiting: st.waiting };
              }
            }
            return {
              ...prev,
              concurrency: health.concurrency?.byAgent ? nextConc : prev.concurrency,
              cooldowns: health.cooldowns?.entries ?? prev.cooldowns
            };
          });
        });
      },
      applyRosterResult(res) {
        const items = mapRosterSearchToPanelItems(res);
        const nextDeptIndex = res.departmentIndex ?? EMPTY_DEPARTMENT_INDEX;
        const nextMemberSkills = Array.isArray(res.memberSkills) ? res.memberSkills : listMemberSkillsWithDepartment(nextDeptIndex);
        store.setSlice("routing", {
          rosterLive: items,
          departmentIndex: nextDeptIndex,
          memberSkills: nextMemberSkills,
          rosterLoading: false
        });
      },
      resetWorkRouteForScope() {
        store.setSlice("workroute", (prev) => ({
          ...prev,
          tickets: [],
          runs: [],
          gates: [],
          workerReadPreview: null,
          runtimeStatus: "loading",
          runtimeError: null,
          syncedAt: null,
          orchestrationAt: 0,
          liveStatusAvailable: true,
          orchestrationAvailable: true,
          orchestrationDetail: null,
          pendingActions: {},
          gateConfirmations: {},
          locatedTarget: null,
          openMenuKey: null,
          confirmDanger: null
        }));
      },
      applyWorkRouteSnapshot(snap, opts) {
        const activeCwd = current.workspace.path;
        if (opts?.expectedCwd && activeCwd && normalizeScopePath(opts.expectedCwd) !== normalizeScopePath(activeCwd)) {
          return false;
        }
        if (!shouldAcceptWorkRouteScope(activeCwd, snap.scope)) {
          return false;
        }
        const syncedAt = typeof snap.at === "number" && Number.isFinite(snap.at) && snap.at > 0 ? snap.at : Date.now();
        store.batch(() => {
          store.setSlice("workroute", (prev) => ({
            ...prev,
            tickets: mapWorkRouteTickets(snap),
            runtimeStatus: "ready",
            runtimeError: null,
            syncedAt,
            liveStatusAvailable: snap.liveStatusAvailable !== false
          }));
          if (snap.orchestration) {
            store.applyOrchestrationSnapshot(snap.orchestration, { fromPush: opts?.fromPush ?? true });
          }
        });
        return true;
      },
      applyWorkRouteError(message) {
        store.setSlice("workroute", (prev) => ({
          ...prev,
          runtimeStatus: "error",
          runtimeError: message || "读取运行态失败，请重试"
        }));
      },
      applyOrchestrationSnapshot(snap, opts) {
        const nextAt = typeof snap.at === "number" && Number.isFinite(snap.at) && snap.at > 0 ? snap.at : 0;
        const curAt = current.workroute.orchestrationAt;
        if (curAt > 0 && nextAt > 0) {
          if (opts?.fromPush ? nextAt <= curAt : nextAt < curAt) {
            return false;
          }
        }
        const runs = [];
        const gates = [];
        for (const r of snap.runs || []) {
          const isRunning = r.counts.activeWorkers > 0 || r.runId.startsWith("pending-coordinator:") || r.coordinatorState === "working" || r.coordinatorState === "starting" || r.counts.totalTasks > 0 && r.counts.completedTasks + r.counts.failedTasks < r.counts.totalTasks;
          runs.push({
            id: r.runId,
            title: r.objective || r.runId,
            status: isRunning ? "running" : r.counts.failedTasks > 0 ? "failed" : "completed",
            ...r.legacy === true ? { legacy: true } : {},
            coordinator: r.coordinatorTitle || r.coordinatorChatRef || "Coordinator",
            ...r.coordinatorAgent ? { coordinatorAgent: r.coordinatorAgent } : {},
            ...typeof r.coordinatorGeneration === "number" ? { coordinatorGeneration: r.coordinatorGeneration } : {},
            ...typeof r.coordinatorPinned === "boolean" ? { coordinatorPinned: r.coordinatorPinned } : {},
            ...r.coordinatorFailover ? { coordinatorFailover: r.coordinatorFailover } : {},
            wavesDone: `${r.counts.completedTasks}/${r.counts.totalTasks}`,
            activeWorkers: r.counts.activeWorkers,
            tasks: r.tasks?.map((t) => ({
              id: t.id,
              title: t.title,
              status: t.status,
              ticketKey: t.ticketKey
            })),
            workers: r.workers?.map((w) => ({
              dispatchId: w.dispatchId,
              taskId: w.taskId,
              ticketKey: w.ticketKey,
              state: w.state,
              liveness: w.liveness,
              terminalState: w.terminalState,
              waitingOnHuman: w.waitingOnHuman
            }))
          });
          const taskTicketById = /* @__PURE__ */ new Map();
          for (const task of r.tasks || []) {
            if (task?.id && task.ticketKey) taskTicketById.set(task.id, task.ticketKey);
          }
          for (const g of r.gates || []) {
            const resolvedTicketKey = taskTicketById.get(g.taskId) || g.taskId;
            gates.push({
              id: g.id,
              ticketKey: resolvedTicketKey,
              runId: g.runId,
              title: g.question,
              detail: `Run ${g.runId} · Task ${g.taskId}`,
              options: g.options && g.options.length > 0 ? g.options : ["批准继续", "暂缓处理"],
              status: g.status === "pending" ? "pending" : "resolved"
            });
          }
        }
        const stillPendingGateIds = new Set(gates.filter((g) => g.status === "pending").map((g) => g.id));
        store.setSlice("workroute", (prev) => {
          const nextConfirmations = {};
          for (const [gid, conf] of Object.entries(prev.gateConfirmations)) {
            if (stillPendingGateIds.has(gid)) {
              nextConfirmations[gid] = conf;
            }
          }
          return {
            ...prev,
            runs,
            gates,
            orchestrationAt: nextAt > 0 ? Math.max(prev.orchestrationAt, nextAt) : prev.orchestrationAt,
            orchestrationAvailable: snap.available !== false,
            orchestrationDetail: snap.detail ?? null,
            gateConfirmations: nextConfirmations
          };
        });
        return true;
      },
      applyHygieneResult(res) {
        store.batch(() => {
          store.setSlice("workroute", (prev) => ({
            ...prev,
            hygieneSnapshot: res.snapshot ?? prev.hygieneSnapshot,
            hygieneLoading: false
          }));
          store.setSlice("workspace", (prev) => ({
            ...prev,
            externalPonytailCoexistence: res.coexistence ?? prev.externalPonytailCoexistence,
            bandDirDetected: typeof res.bandDirDetected === "boolean" ? res.bandDirDetected : prev.bandDirDetected
          }));
        });
      },
      applyHygieneChanged(ev) {
        if (!ev?.snapshot) return;
        if (ev.workspacePath && current.workspace.path && ev.workspacePath !== current.workspace.path) {
          return;
        }
        store.setSlice("workroute", (prev) => ({
          ...prev,
          hygieneSnapshot: ev.snapshot,
          hygieneLoading: false
        }));
      },
      applyLeanRulesStatus(res) {
        store.setSlice("workspace", (prev) => ({
          ...prev,
          leanRulesStatus: res
        }));
      },
      applyNavigationIntent(intent) {
        const smart = getEffectiveSmartRouting(current.routing.config, current.workspace.preset);
        const sourceTab = current.ui.activeTab;
        store.batch(() => {
          store.setSlice("ui", { popover: null });
          switch (intent.view) {
            case "board":
              store.setSlice("ui", { subviewStack: [], subview: null, activeTab: "board" });
              break;
            case "map":
              store.setSlice("ui", { subviewStack: [], subview: null, activeTab: "map-v2" });
              break;
            case "workroute":
              store.setSlice("ui", { subviewStack: [], subview: null, activeTab: "workroute" });
              store.setSlice("workroute", { filter: "all" });
              break;
            case "workroute#gates":
              store.setSlice("ui", { subviewStack: [], subview: null, activeTab: "workroute" });
              store.setSlice("workroute", { filter: "attention" });
              break;
            case "workroute#active":
              store.setSlice("ui", { subviewStack: [], subview: null, activeTab: "workroute" });
              store.setSlice("workroute", { filter: "all" });
              break;
            case "routing":
            case "routing#cooldowns": {
              const next = { kind: "env-settings", section: smart ? "routing" : "settings", sourceTab };
              store.setSlice("ui", { subviewStack: [next], subview: next });
              break;
            }
            case "checks": {
              const next = { kind: "env-settings", section: "env", sourceTab };
              store.setSlice("ui", { subviewStack: [next], subview: next });
              break;
            }
            case "skills": {
              const next = { kind: "env-settings", section: "skills", sourceTab };
              store.setSlice("ui", { subviewStack: [next], subview: next });
              break;
            }
            case "settings": {
              const next = { kind: "env-settings", section: "settings", sourceTab };
              store.setSlice("ui", { subviewStack: [next], subview: next });
              break;
            }
            case "new-demand": {
              const next = { kind: "new-demand", sourceTab };
              store.setSlice("ui", { subviewStack: [next], subview: next });
              break;
            }
            case "skill-quick-pick":
              store.setSlice("ui", { popover: "skills" });
              break;
          }
        });
      },
      tickCountdowns(now = Date.now()) {
        const activeBefore = current.routing.cooldowns.length;
        const nextCooldowns = current.routing.cooldowns.filter((c) => c.expiresAt === null || c.expiresAt > now);
        const expiredAny = nextCooldowns.length !== activeBefore;
        let gateConfirmChanged = false;
        const nextGateConfirmations = {};
        for (const [gid, conf] of Object.entries(current.workroute.gateConfirmations)) {
          if (conf.status === "awaiting_confirm" && now - conf.sentAt >= 15e3) {
            nextGateConfirmations[gid] = { ...conf, status: "unconfirmed" };
            gateConfirmChanged = true;
          } else {
            nextGateConfirmations[gid] = conf;
          }
        }
        store.batch(() => {
          if (expiredAny) {
            store.setSlice("routing", { cooldowns: nextCooldowns });
          }
          if (gateConfirmChanged) {
            store.setSlice("workroute", { gateConfirmations: nextGateConfirmations });
          }
          store.setSlice("ui", { now });
        });
        return expiredAny || gateConfirmChanged;
      },
      hasActiveCountdowns() {
        const smart = getEffectiveSmartRouting(current.routing.config, current.workspace.preset);
        if (smart && current.routing.cooldowns.some((c) => c.expiresAt !== null && c.expiresAt > current.ui.now)) {
          return true;
        }
        if (Object.values(current.workroute.gateConfirmations).some((c) => c.status === "awaiting_confirm")) {
          return true;
        }
        return current.ui.activeTab === "workroute" && current.workroute.syncedAt !== null;
      },
      pushToast(message, tone = "info") {
        toastSeq += 1;
        const id = `toast-${toastSeq}`;
        store.setSlice("ui", (prev) => ({
          ...prev,
          toasts: [...prev.toasts.slice(-3), { id, message, tone }]
        }));
        return id;
      },
      removeToast(id) {
        store.setSlice("ui", (prev) => ({
          ...prev,
          toasts: prev.toasts.filter((t) => t.id !== id)
        }));
      }
    };
    return store;
  }

  // packages/flowdeck/src/shared/api-contract/index.ts
  var API_ERROR_CODES = Object.freeze([
    "invalid_input",
    "workspace_not_found",
    "backend_unselected",
    "backend_unsupported",
    "rate_limited",
    "auth_required",
    "conflict",
    "timeout",
    "runtime_unavailable",
    "internal"
  ]);
  var API_ERROR_CODE_SET = new Set(API_ERROR_CODES);
  function isApiErrorCode(value) {
    return typeof value === "string" && API_ERROR_CODE_SET.has(value);
  }
  function apiErr(code, message, opts) {
    const error = { code, message };
    if (opts?.retryable !== void 0) error.retryable = opts.retryable;
    if (opts?.detail !== void 0) error.detail = opts.detail;
    return { ok: false, error };
  }
  var IPC_FLOWDECK_CORE_TOOLS = Object.freeze([
    "flowdeck_context",
    "flowdeck_issue_get",
    "flowdeck_map_snapshot",
    "flowdeck_issue_list",
    "flowdeck_issue_create",
    "flowdeck_map_plan_create",
    "flowdeck_map_link",
    "flowdeck_issue_patch",
    "flowdeck_issue_report",
    "flowdeck_work_route"
  ]);
  var IPC_FLOWDECK_ROUTING_TOOL = "flowdeck_routing";
  var IPC_FLOWDECK_TOOLS = Object.freeze([
    ...IPC_FLOWDECK_CORE_TOOLS,
    IPC_FLOWDECK_ROUTING_TOOL
  ]);
  var IPC_DECK_TOOLS = Object.freeze([
    "deck_context",
    "deck_issue_get",
    "deck_map_snapshot",
    "deck_issue_list",
    "deck_issue_create",
    "deck_map_plan_create",
    "deck_map_link",
    "deck_issue_patch",
    "deck_issue_report",
    "deck_work_route"
  ]);
  var IPC_WRITE_FLOWDECK_TOOLS = Object.freeze([
    "flowdeck_issue_create",
    "flowdeck_map_plan_create",
    "flowdeck_issue_patch",
    "flowdeck_map_link"
  ]);
  var IPC_WRITE_DECK_TOOLS = Object.freeze([
    "deck_issue_create",
    "deck_map_plan_create",
    "deck_issue_patch",
    "deck_map_link"
  ]);
  var WRITE_TOOL_SET = /* @__PURE__ */ new Set([
    ...IPC_WRITE_FLOWDECK_TOOLS,
    ...IPC_WRITE_DECK_TOOLS
  ]);
  var FLOWDECK_TO_ENGINE_TOOL = Object.freeze({
    flowdeck_context: "deck_context",
    flowdeck_issue_get: "deck_issue_get",
    flowdeck_map_snapshot: "deck_map_snapshot",
    flowdeck_issue_list: "deck_issue_list",
    flowdeck_issue_create: "deck_issue_create",
    flowdeck_map_plan_create: "deck_map_plan_create",
    flowdeck_map_link: "deck_map_link",
    flowdeck_issue_patch: "deck_issue_patch",
    flowdeck_issue_report: "deck_issue_report",
    flowdeck_work_route: "deck_work_route"
  });
  var ENGINE_TO_FLOWDECK_TOOL = Object.freeze({
    deck_context: "flowdeck_context",
    deck_issue_get: "flowdeck_issue_get",
    deck_map_snapshot: "flowdeck_map_snapshot",
    deck_issue_list: "flowdeck_issue_list",
    deck_issue_create: "flowdeck_issue_create",
    deck_map_plan_create: "flowdeck_map_plan_create",
    deck_map_link: "flowdeck_map_link",
    deck_issue_patch: "flowdeck_issue_patch",
    deck_issue_report: "flowdeck_issue_report",
    deck_work_route: "flowdeck_work_route"
  });
  var IPC_ROUTES = Object.freeze({
    health: Object.freeze({ path: "/ipc/v1/health", method: "GET" }),
    deckExec: Object.freeze({ path: "/ipc/v1/deck.exec", method: "POST" }),
    routingExec: Object.freeze({ path: "/ipc/v1/routing.exec", method: "POST" })
  });
  var WEB_ROUTES = Object.freeze({
    // Domain 1: Health & runtime diagnostics
    health: Object.freeze({ path: "/api/v1/health", method: "GET" }),
    // Domain 2: Workspaces, backend selection & label colors
    workspaceList: Object.freeze({ path: "/api/v1/workspace.list", method: "POST" }),
    workspaceDetect: Object.freeze({ path: "/api/v1/workspace.detect", method: "POST" }),
    workspaceSelectBackend: Object.freeze({ path: "/api/v1/workspace.selectBackend", method: "POST" }),
    workspaceLabelColorsList: Object.freeze({ path: "/api/v1/workspace.labelColors.list", method: "POST" }),
    workspaceLabelColorsSave: Object.freeze({ path: "/api/v1/workspace.labelColors.save", method: "POST" }),
    workspaceAttention: Object.freeze({ path: "/api/v1/workspace.attention", method: "POST" }),
    // Domain 3: Snapshots, incremental changes, refresh & notifications
    snapshotRead: Object.freeze({ path: "/api/v1/snapshot.read", method: "POST" }),
    snapshotChanges: Object.freeze({ path: "/api/v1/snapshot.changes", method: "POST" }),
    snapshotRefresh: Object.freeze({ path: "/api/v1/snapshot.refresh", method: "POST" }),
    notificationsList: Object.freeze({ path: "/api/v1/notifications.list", method: "POST" }),
    notificationsAck: Object.freeze({ path: "/api/v1/notifications.ack", method: "POST" }),
    // Domain 4: Tickets, Map projection, handover & work route
    ticketsDetail: Object.freeze({ path: "/api/v1/tickets.detail", method: "POST" }),
    ticketsCreate: Object.freeze({ path: "/api/v1/tickets.create", method: "POST" }),
    ticketsPatch: Object.freeze({ path: "/api/v1/tickets.patch", method: "POST" }),
    ticketsComments: Object.freeze({ path: "/api/v1/tickets.comments", method: "POST" }),
    ticketsMapDetail: Object.freeze({ path: "/api/v1/tickets.mapDetail", method: "POST" }),
    ticketsHandover: Object.freeze({ path: "/api/v1/tickets.handover", method: "POST" }),
    ticketsWorkRoute: Object.freeze({ path: "/api/v1/tickets.workRoute", method: "POST" }),
    // Domain 5: Checks & bilingual skills
    checksList: Object.freeze({ path: "/api/v1/checks.list", method: "POST" }),
    checksRun: Object.freeze({ path: "/api/v1/checks.run", method: "POST" }),
    skillsList: Object.freeze({ path: "/api/v1/skills.list", method: "POST" }),
    skillsReadDoc: Object.freeze({ path: "/api/v1/skills.readDoc", method: "POST" }),
    // Domain 6: Local settings, prefs & diagnostic logs
    settingsGet: Object.freeze({ path: "/api/v1/settings.get", method: "POST" }),
    settingsSet: Object.freeze({ path: "/api/v1/settings.set", method: "POST" }),
    prefsGet: Object.freeze({ path: "/api/v1/prefs.get", method: "POST" }),
    prefsSet: Object.freeze({ path: "/api/v1/prefs.set", method: "POST" }),
    prefsRemove: Object.freeze({ path: "/api/v1/prefs.remove", method: "POST" }),
    logsStatus: Object.freeze({ path: "/api/v1/logs.status", method: "POST" }),
    logsExport: Object.freeze({ path: "/api/v1/logs.export", method: "POST" }),
    logsOpenDir: Object.freeze({ path: "/api/v1/logs.openDir", method: "POST" }),
    logsSwitchSet: Object.freeze({ path: "/api/v1/logs.switch.set", method: "POST" }),
    logsClear: Object.freeze({ path: "/api/v1/logs.clear", method: "POST" }),
    logsBatch: Object.freeze({ path: "/api/v1/logs.batch", method: "POST" }),
    // Domain 7: Desktop allowlisted editor open
    desktopOpenFile: Object.freeze({ path: "/api/v1/desktop.openFile", method: "POST" })
  });

  // packages/flowdeck/src/panel/rpc/chunk.ts
  var CHUNK_THRESHOLD_BYTES = 48 * 1024;
  var CHUNK_SLICE_BYTES = 44 * 1024;
  var CHUNK_SLICE_WIRE_BYTES = 48 * 1024;
  var CHUNK_MAX_PAYLOAD_BYTES = 4 * 1024 * 1024;
  var CHUNK_REQUEST_TIMEOUT_MS = 15e3;
  var HIGH_SURROGATE_MIN = 55296;
  var HIGH_SURROGATE_MAX = 56319;
  var encoder = new TextEncoder();
  var FlowDeckChunkClientError = class extends Error {
    constructor(code, message) {
      super(message);
      this.name = "FlowDeckChunkClientError";
      this.code = code;
    }
  };
  function utf8ByteLength(text) {
    return encoder.encode(text).byteLength;
  }
  function isHighSurrogate(code) {
    return code >= HIGH_SURROGATE_MIN && code <= HIGH_SURROGATE_MAX;
  }
  function findSliceEnd(text, start, maxBytes) {
    const limit = Math.min(text.length, start + maxBytes);
    if (utf8ByteLength(text.slice(start, limit)) <= maxBytes) {
      let end = limit;
      if (end > start && end < text.length && isHighSurrogate(text.charCodeAt(end - 1))) {
        end -= 1;
      }
      return end;
    }
    let lo = start;
    let hi = limit;
    while (hi - lo > 1) {
      const mid = Math.ceil((lo + hi) / 2);
      if (utf8ByteLength(text.slice(start, mid)) <= maxBytes) lo = mid;
      else hi = mid;
    }
    const last = text.charCodeAt(lo - 1);
    if (lo === start || lo - 1 === start && isHighSurrogate(last)) {
      return start + (isHighSurrogate(text.charCodeAt(start)) && start + 1 < text.length ? 2 : 1);
    }
    if (isHighSurrogate(last)) lo -= 1;
    return lo;
  }
  function wireByteLength(text) {
    return utf8ByteLength(JSON.stringify(text));
  }
  function longestWirePrefix(text, start, end, limit) {
    let lo = start;
    let hi = end;
    while (hi - lo > 1) {
      const mid = Math.ceil((lo + hi) / 2);
      if (wireByteLength(text.slice(start, mid)) <= limit) lo = mid;
      else hi = mid;
    }
    if (lo === start) {
      return Math.min(start + (isHighSurrogate(text.charCodeAt(start)) ? 2 : 1), end);
    }
    if (lo < end && isHighSurrogate(text.charCodeAt(lo - 1))) {
      lo = lo - 1 > start ? lo - 1 : Math.min(start + 2, end);
    }
    return lo;
  }
  function splitWireSafe(text, maxBytes = CHUNK_SLICE_BYTES, wireLimit = CHUNK_SLICE_WIRE_BYTES) {
    const rawLimit = Math.max(4, Math.floor(maxBytes));
    const wireBudget = Math.max(rawLimit, Math.floor(wireLimit));
    const parts = [];
    let start = 0;
    while (start < text.length) {
      let end = Math.max(findSliceEnd(text, start, rawLimit), start + 1);
      if (wireByteLength(text.slice(start, end)) > wireBudget) {
        end = longestWirePrefix(text, start, end, wireBudget);
      }
      parts.push(text.slice(start, end));
      start = end;
    }
    return parts;
  }
  function isChunkedOutputEnvelope(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const rec = value;
    return rec.__flowdeckChunked === true && typeof rec.id === "string" && rec.id.length > 0 && typeof rec.chunks === "number" && Number.isInteger(rec.chunks) && rec.chunks > 0;
  }
  async function encodeInputIfLarge(bridge, payload, options = {}) {
    if (payload === void 0) return void 0;
    const json = JSON.stringify(payload);
    if (json === void 0) return payload;
    const bytes = utf8ByteLength(json);
    if (bytes <= CHUNK_THRESHOLD_BYTES) return JSON.parse(json);
    if (bytes > CHUNK_MAX_PAYLOAD_BYTES) {
      throw new FlowDeckChunkClientError("too_large", `请求载荷过大（${bytes} B > ${CHUNK_MAX_PAYLOAD_BYTES} B）`);
    }
    const chunkOpts = {
      signal: options.signal,
      timeoutMs: options.timeoutMs ?? CHUNK_REQUEST_TIMEOUT_MS
    };
    const begin = await bridge.request("flowdeck.chunk.begin", { bytes }, chunkOpts);
    const id = begin && typeof begin.id === "string" ? begin.id : "";
    if (!id) {
      throw new FlowDeckChunkClientError("invalid_params", "分片上传握手失败：未返回 chunk id");
    }
    const parts = splitWireSafe(json);
    for (let index = 0; index < parts.length; index += 1) {
      await bridge.request("flowdeck.chunk.append", { id, index, text: parts[index] }, chunkOpts);
    }
    const marker = { __flowdeckChunkedInput: id };
    return marker;
  }
  async function decodeOutputIfChunked(bridge, raw, options = {}) {
    if (!isChunkedOutputEnvelope(raw)) return raw;
    const chunkOpts = {
      signal: options.signal,
      timeoutMs: options.timeoutMs ?? CHUNK_REQUEST_TIMEOUT_MS
    };
    const parts = [];
    for (let index = 0; index < raw.chunks; index += 1) {
      const chunk = await bridge.request("flowdeck.chunk.read", { id: raw.id, index }, chunkOpts);
      if (!chunk || typeof chunk.text !== "string") {
        throw new FlowDeckChunkClientError("incomplete", `分片读取失败：chunk ${index}/${raw.chunks} 缺失`);
      }
      parts.push(chunk.text);
    }
    return JSON.parse(parts.join(""));
  }

  // packages/flowdeck/src/panel/rpc/client.ts
  var FAST_READ_TIMEOUT_MS = 15e3;
  var WRITE_TIMEOUT_MS = 3e4;
  var SLOW_ROUTE_TIMEOUT_MS = 6e4;
  var INTENT_ACK_TIMEOUT_MS = 300;
  var HOST_BRIDGE_MISSING = "插件后台暂不可用：面板宿主桥（window.orca.plugin.request）缺失。";
  var SLOW_ROUTES = /* @__PURE__ */ new Set([
    "flowdeck.snapshot.refresh",
    "flowdeck.checks.list",
    "flowdeck.checks.run",
    "flowdeck.checks.vmDoctor",
    "flowdeck.workspace.detect",
    "flowdeck.onboarding.state",
    "flowdeck.routing.probe",
    "flowdeck.routing.autoRecommend",
    "flowdeck.demand.plan",
    "flowdeck.demand.dispatch",
    "flowdeck.deliver.send",
    "flowdeck.orchestration.launch",
    "flowdeck.orchestration.steer"
  ]);
  var FAST_READ_ROUTES = /* @__PURE__ */ new Set([
    "flowdeck.health",
    "flowdeck.bootstrap",
    "flowdeck.workspace.list",
    "flowdeck.workspace.labelColors.list",
    "flowdeck.snapshot.read",
    "flowdeck.snapshot.changes",
    "flowdeck.notifications.list",
    "flowdeck.tickets.detail",
    "flowdeck.tickets.mapDetail",
    "flowdeck.tickets.handover",
    "flowdeck.tickets.workRoute",
    "flowdeck.skills.list",
    "flowdeck.skills.readDoc",
    "flowdeck.skills.targets",
    "flowdeck.skills.agentReadiness",
    "flowdeck.settings.get",
    "flowdeck.prefs.get",
    "flowdeck.logs.status",
    "flowdeck.workroute.snapshot",
    "flowdeck.orchestration.snapshot",
    "flowdeck.orchestration.workerRead",
    "flowdeck.config.get",
    "flowdeck.workspace.preset.get",
    "flowdeck.routing.get",
    "flowdeck.routing.health",
    "flowdeck.roster.search",
    "flowdeck.roster.detail",
    "flowdeck.migration.status",
    "flowdeck.agents.catalog",
    "flowdeck.deliver.targets",
    "flowdeck.hygiene.get",
    "flowdeck.hygiene.refresh",
    "flowdeck.rules.leanCoding.status",
    "flowdeck.intent.ack"
  ]);
  var FlowDeckRpcError = class extends Error {
    constructor(code, message) {
      super(message);
      this.name = "FlowDeckRpcError";
      this.code = code;
    }
  };
  function abortError() {
    const err = new Error("请求已中止");
    err.name = "AbortError";
    return err;
  }
  function describeFailure(err) {
    if (typeof err === "string") {
      return { code: err, message: err, timedOut: err === "timeout", cancelled: err === "cancelled" };
    }
    if (err instanceof FlowDeckChunkClientError) {
      return { code: err.code, message: err.message, timedOut: false, cancelled: false };
    }
    if (err && typeof err === "object") {
      const rec = err;
      const code = typeof rec.code === "string" ? rec.code : null;
      const message = typeof rec.message === "string" && rec.message.trim() ? rec.message.trim() : code ?? String(err);
      const cancelled = code === "cancelled" || rec.name === "AbortError";
      const timedOut = !cancelled && (code === "timeout" || /\btimeout\b|timed out/i.test(message));
      return { code, message, timedOut, cancelled };
    }
    return { code: null, message: String(err), timedOut: false, cancelled: false };
  }
  function bridgeFailureToApiErr(err) {
    const failure = describeFailure(err);
    if (err instanceof FlowDeckChunkClientError && err.code === "too_large") {
      return apiErr("invalid_input", failure.message);
    }
    if (failure.timedOut) {
      return apiErr("timeout", `请求超时：${failure.message}`, { retryable: true });
    }
    return apiErr("runtime_unavailable", `插件后台暂不可用：${failure.message}`, {
      retryable: true,
      detail: { networkError: true, ...failure.code ? { bridge: failure.code } : {} }
    });
  }
  function normalizeApiResult(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return apiErr("runtime_unavailable", "插件后台返回了无法识别的应答");
    }
    const rec = raw;
    if (rec.ok === true) return raw;
    const errObj = rec.error && typeof rec.error === "object" && !Array.isArray(rec.error) ? rec.error : {};
    const rawCode = typeof errObj.code === "string" ? errObj.code : "";
    const code = isApiErrorCode(rawCode) ? rawCode : rawCode === "invalid_params" ? "invalid_input" : "internal";
    const message = typeof errObj.message === "string" && errObj.message.trim() ? errObj.message.trim() : "请求失败";
    return apiErr(code, message);
  }
  function isApiErrObject(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const rec = value;
    return rec.ok === false && Boolean(rec.error) && typeof rec.error === "object" && !Array.isArray(rec.error);
  }
  var TransportRefusal = class {
    constructor(result) {
      this.result = result;
    }
  };
  function timeoutMsForRoute(route, opts = {}) {
    if (route === "flowdeck.intent.ack") return opts.intentAckTimeoutMs ?? INTENT_ACK_TIMEOUT_MS;
    if (SLOW_ROUTES.has(route)) return opts.slowRouteTimeoutMs ?? SLOW_ROUTE_TIMEOUT_MS;
    if (FAST_READ_ROUTES.has(route)) return opts.fastReadTimeoutMs ?? FAST_READ_TIMEOUT_MS;
    return opts.writeTimeoutMs ?? WRITE_TIMEOUT_MS;
  }
  function createFlowDeckRpcClient(pluginBridge, opts = {}) {
    const hasRequest = Boolean(pluginBridge && typeof pluginBridge.request === "function");
    let disposed = false;
    const inFlight = /* @__PURE__ */ new Set();
    const unsubs = [];
    const callRaw = async (route, payload, options = {}) => {
      if (!hasRequest || !pluginBridge) {
        return new TransportRefusal(
          apiErr("runtime_unavailable", HOST_BRIDGE_MISSING, {
            retryable: false,
            detail: { networkError: true, bridgeMissing: true }
          })
        );
      }
      const signal = options.signal;
      try {
        if (disposed || signal?.aborted) throw abortError();
        const controller = new AbortController();
        inFlight.add(controller);
        const onExternalAbort = () => controller.abort();
        if (signal) {
          if (signal.aborted) controller.abort();
          else signal.addEventListener("abort", onExternalAbort, { once: true });
        }
        const timeoutMs = options.timeoutMs ?? timeoutMsForRoute(route, opts);
        const transportOpts = { signal: controller.signal, timeoutMs };
        try {
          const wire = await encodeInputIfLarge(pluginBridge, payload, transportOpts);
          const raw = await pluginBridge.request(route, wire, transportOpts);
          return await decodeOutputIfChunked(pluginBridge, raw, transportOpts);
        } finally {
          inFlight.delete(controller);
          signal?.removeEventListener("abort", onExternalAbort);
        }
      } catch (err) {
        const failure = describeFailure(err);
        if (signal?.aborted || failure.cancelled) throw abortError();
        return new TransportRefusal(bridgeFailureToApiErr(err));
      }
    };
    const client = {
      isConnected: hasRequest,
      async request(route, payload, options = {}) {
        const result = await callRaw(route, payload, options);
        if (result instanceof TransportRefusal) return result.result;
        return normalizeApiResult(result);
      },
      async invoke(route, payload, options = {}) {
        const result = await callRaw(route, payload, options);
        const envelope = result instanceof TransportRefusal ? result.result : result;
        if (isApiErrObject(envelope)) {
          const bridgeCode = typeof envelope.error.detail?.bridge === "string" ? envelope.error.detail.bridge : envelope.error.code;
          throw new FlowDeckRpcError(bridgeCode, envelope.error.message);
        }
        return result;
      },
      async ackNavigationIntent(id) {
        if (!id || !hasRequest) return false;
        try {
          const res = await client.invoke("flowdeck.intent.ack", { id }, {
            timeoutMs: opts.intentAckTimeoutMs ?? INTENT_ACK_TIMEOUT_MS
          });
          return Boolean(res?.acked);
        } catch {
          return false;
        }
      },
      on(event, listener) {
        if (!pluginBridge || typeof pluginBridge.on !== "function") return () => {
        };
        let active = true;
        const rawSub = pluginBridge.on(event, (payload) => {
          if (!active || disposed) return;
          listener(payload);
        });
        const unsub = () => {
          if (!active) return;
          active = false;
          try {
            if (typeof rawSub === "function") rawSub();
            else if (rawSub && typeof rawSub.dispose === "function") rawSub.dispose();
          } catch {
          }
        };
        unsubs.push(unsub);
        return unsub;
      },
      wireNavigationIntents(onNavigate) {
        return client.on("flowdeck.navigate", (intent) => {
          if (!intent || typeof intent.id !== "string" || !intent.view) return;
          void client.ackNavigationIntent(intent.id);
          onNavigate(intent);
        });
      },
      dispose() {
        disposed = true;
        for (const ctrl of Array.from(inFlight)) ctrl.abort();
        inFlight.clear();
        for (const unsub of unsubs.splice(0)) unsub();
      }
    };
    return client;
  }

  // packages/flowdeck/src/shared/lean-coding-types.ts
  var LEAN_CODING_LEVELS = Object.freeze([
    "off",
    "lite",
    "full",
    "ultra"
  ]);
  var ACTIVE_LEAN_CODING_LEVELS = Object.freeze([
    "lite",
    "full",
    "ultra"
  ]);
  var DEFAULT_LEAN_CODING_LEVEL = "full";
  function isLeanCodingLevel(value) {
    return value === "off" || value === "lite" || value === "full" || value === "ultra";
  }

  // packages/flowdeck/src/shared/matt-skills.ts
  var SKILLS_DATA = [
    { name: "ask-matt", importance: "core" },
    // 入口：不知道该用哪个技能时先问它
    { name: "setup-matt-pocock-skills", importance: "core" },
    // 前置：仓库初始化，不跑后面的流程接不上
    { name: "wayfinder", importance: "core" },
    // 主干：多议题项目的决策地图与拆票
    { name: "grill-me", importance: "core" },
    // 主干：拍板前的追问
    { name: "grill-with-docs", importance: "core" },
    // 主干：对照仓库文档的追问
    { name: "to-spec", importance: "core" },
    // 主干：讨论固化成规格
    { name: "to-tickets", importance: "core" },
    // 主干：规格拆成票
    { name: "implement", importance: "core" },
    // 主干：按规格逐项实现
    { name: "handoff", importance: "core" },
    // 主干收尾：压缩成交接文档
    { name: "research", importance: "common" },
    // 支撑：后台调研写文档
    { name: "prototype", importance: "common" },
    // 支撑：一次性原型
    { name: "triage", importance: "core" },
    // 主干：issue 分流，工作里有票就先用它
    { name: "wizard", importance: "rare" },
    // 专项：人工步骤向导
    { name: "code-review", importance: "common" },
    // 支撑：改动审查
    { name: "diagnosing-bugs", importance: "common" },
    // 支撑：硬 bug 定位
    { name: "retro", importance: "rare" },
    // 专项：会话复盘
    { name: "grilling", importance: "core" },
    // 主干：拍板前的追问（通用版）
    { name: "domain-modeling", importance: "common" },
    // 支撑：统一术语
    { name: "to-questionnaire", importance: "rare" },
    // 专项：整理成问卷
    { name: "implement-spec", importance: "core" },
    // 主干：整份规格一次跑完
    { name: "tdd", importance: "common" },
    // 支撑：先写失败测试
    { name: "codebase-design", importance: "rare" },
    // 专项：模块边界与接口设计
    { name: "improve-codebase-architecture", importance: "rare" },
    // 专项：深化机会扫描
    { name: "pr", importance: "common" },
    // 支撑：写 PR 正文
    { name: "teach", importance: "rare" },
    // 专项：跨 session 教学
    { name: "wait-what", importance: "rare" },
    // 专项：用大白话重讲
    { name: "writing-for-agents", importance: "rare" },
    // 专项：写给 agent 的文档写法
    { name: "role-classification", importance: "rare" },
    // 专项：将导入的成员 skill 归类到部门索引
    { name: "role-selection", importance: "rare" }
    // 专项：部门角色与默认 Agent 按任务挑选成员 skill
  ];
  var MATT_SKILL_PROBE_NAMES = SKILLS_DATA.map((s) => s.name);
  var SKILLS = SKILLS_DATA;

  // packages/flowdeck/src/shared/optional-skill-packs.ts
  var PONYTAIL_OPTIONAL_PACK_ID = "ponytail";
  var PONYTAIL_INCLUDED_SKILLS = Object.freeze([
    "ponytail",
    "ponytail-review",
    "ponytail-audit",
    "ponytail-debt"
  ]);
  var PONYTAIL_EXCLUDED_SKILLS = Object.freeze([
    "ponytail-task-to-pr",
    "ponytail-gain",
    "ponytail-help"
  ]);
  var PONYTAIL_OPTIONAL_SKILL_PACK = Object.freeze({
    id: PONYTAIL_OPTIONAL_PACK_ID,
    moduleKey: "leanCoding",
    labelZh: "可选技能包 · Ponytail",
    labelEn: "Optional Skill Pack · Ponytail",
    upstreamRepo: "https://github.com/DietrichGebert/ponytail",
    version: "v5.4.0",
    commitSha: "c018488",
    includedSkills: PONYTAIL_INCLUDED_SKILLS,
    excludedSkills: PONYTAIL_EXCLUDED_SKILLS,
    skills: Object.freeze([
      { name: "ponytail", importance: "core", disableModelInvocation: true },
      { name: "ponytail-review", importance: "common", disableModelInvocation: true },
      { name: "ponytail-audit", importance: "common", disableModelInvocation: true },
      { name: "ponytail-debt", importance: "rare", disableModelInvocation: true }
    ])
  });
  var OPTIONAL_SKILL_PACKS = Object.freeze([
    PONYTAIL_OPTIONAL_SKILL_PACK
  ]);

  // packages/flowdeck/src/panel/domain/lean-coding-preview.ts
  var SKILL_DESC_MAP = Object.freeze({
    "ask-matt": { zh: "技能路由器：不知道该用哪个 skill 时问它", en: "Skill router: ask it when unsure which skill to use" },
    "setup-matt-pocock-skills": { zh: "仓库初始化：issue tracker / 标签 / 文档路径", en: "Repo bootstrap: issue tracker / labels / doc paths" },
    "wayfinder": { zh: "为多议题项目建决策地图与子票拆解", en: "Build decision maps + sub-ticket breakdowns for big projects" },
    "triage": { zh: "issue 分流：归类→验证→追问，直至 ready-for-agent", en: "Route issues: classify -> verify -> grill, until ready-for-agent" },
    "grilling": { zh: "在你拍板前反复追问澄清，直到设计落地", en: "Relentlessly question you until the design is locked down" },
    "grill-with-docs": { zh: "对照仓库文档追问，直到说法与文档一致", en: "Interview against repo docs until claims match the docs" },
    "grill-me": { zh: "不读写仓库，纯对话里反复追问", en: "Pure conversation interview without reading or writing the repo" },
    "domain-modeling": { zh: "梳理领域术语，让代码 / 文档 / 对话用同一套词", en: "Lock down domain terms so code, docs and chat use one language" },
    "research": { zh: "后台调研，写进 repo 内 markdown 并引源", en: "Background research written into repo markdown with sources" },
    "prototype": { zh: "一次性原型回答设计问题", en: "One-off prototype answering a design question" },
    "implement": { zh: "把规格文档拆成代码任务，逐项实现", en: "Break a spec into code tasks and implement them one by one" },
    "implement-spec": { zh: "把整份规格在集成分支上一次跑完", en: "Run the whole spec on one integration branch in one go" },
    "pr": { zh: "按固定三段形状写 PR 正文", en: "Write a PR body in the fixed three-section shape" },
    "retro": { zh: "复盘编码会话，只提环境改进", en: "Review a coding session for environment improvements only" },
    "code-review": { zh: "按仓库规范 + 原规格，双轴审查你的改动", en: "Review your diff on both repo standards and the originating spec" },
    "codebase-design": { zh: "为代码找清晰的模块边界与接口", en: "Find clean module boundaries and interfaces for your code" },
    "diagnosing-bugs": { zh: "硬 bug / 性能回归：定位→假设→验证，循环往复", en: "Hard bugs / perf regressions: locate -> hypothesize -> verify, loop" },
    "improve-codebase-architecture": { zh: "扫出代码库的深化机会，输出 HTML 报告", en: "Scan the codebase for deepening opportunities, output an HTML report" },
    "tdd": { zh: "测试驱动开发：先写失败测试，再写最小实现", en: "Test-driven dev: failing test first, then minimal implementation" },
    "wizard": { zh: "生成一步一步带人操作的人工步骤向导", en: "Generate a step-by-step wizard for human-only steps" },
    "handoff": { zh: "把当前对话压缩成交接文档", en: "Compress this conversation into a handoff doc" },
    "teach": { zh: "跨 session 教你新技能", en: "Teach you new skills across sessions" },
    "to-spec": { zh: "把零散讨论固化成可执行的规格文档", en: "Turn scattered discussions into an executable spec" },
    "to-tickets": { zh: "把规格拆成 tickets", en: "Split specs into tickets" },
    "to-questionnaire": { zh: "把答不上来的决定整理成问卷请人填", en: "Turn an unanswerable decision into a fill-in questionnaire" },
    "wait-what": { zh: "用大白话重讲上一段没听懂的内容", en: "Rephrase the last message in plain language" },
    "writing-for-agents": { zh: "写给 agent 看的文档写法", en: "How to write docs that agents read" },
    "role-classification": { zh: "将新导入或未归类的成员 skill 分类写入部门索引", en: "Classify new member skills into the department index" },
    "role-selection": { zh: "部门角色与默认 Agent 按任务挑选要加载的成员 skill", en: "Select fitting member skills for the current task" },
    "ponytail": { zh: "精简编码纪律：用最少必要代码完成改动并保持校验与测试", en: "Lean coding discipline: minimal necessary code while keeping validations and tests" },
    "ponytail-review": { zh: "六维生产风险与跨调用点回归精简审查（与 code-review 互补）", en: "Six-dimension production-risk and cross-caller minimalism review (complements code-review)" },
    "ponytail-audit": { zh: "代码库生产隐患、安全、并发、热点与死代码只读审计", en: "Read-only codebase audit for production bugs, security, concurrency, hotspots, and dead code" },
    "ponytail-debt": { zh: "扫描 shortcut: 技术债注释并标出缺少复审触发条件的条目", en: "Scan shortcut: debt comments and flag entries missing revisit triggers" }
  });
  var LEAN_LEVEL_META = Object.freeze({
    off: {
      level: "off",
      label: "off",
      tone: "muted",
      summaryZh: "关闭精简编码纪律注入",
      summaryEn: "Disable lean coding injection",
      approxChars: 0
    },
    lite: {
      level: "lite",
      label: "lite",
      tone: "info",
      summaryZh: "最小必要改动 + shortcut: 触发器格式",
      summaryEn: "Minimal necessary edits + shortcut: trigger format",
      approxChars: 580
    },
    full: {
      level: "full",
      label: "full",
      tone: "purple",
      summaryZh: "完整精简纪律 + 复用优先 + TDD 红绿优先保护",
      summaryEn: "Full lean discipline + reuse-first + TDD protection",
      approxChars: 742
    },
    ultra: {
      level: "ultra",
      label: "ultra",
      tone: "warning",
      summaryZh: "动手前质疑范围与抽象 + 完整精简纪律",
      summaryEn: "Scope & abstraction questioning + full lean discipline",
      approxChars: 812
    }
  });
  function getEffectiveLeanCoding(config, workspacePreset) {
    if (workspacePreset && typeof workspacePreset.leanCoding === "boolean") {
      return workspacePreset.leanCoding;
    }
    return Boolean(config.modules?.leanCoding);
  }
  function resolveEffectiveLeanCodingLevel(config, workspacePreset, oneOffOverride) {
    if (!getEffectiveLeanCoding(config, workspacePreset)) {
      return {
        level: "off",
        source: "模块关闭 (强制 off)",
        sourceEn: "Module disabled (forced off)"
      };
    }
    if (oneOffOverride && isLeanCodingLevel(oneOffOverride)) {
      return {
        level: oneOffOverride,
        source: "Level 1 · Confirm Dispatch 单次覆写",
        sourceEn: "Level 1 · Confirm Dispatch one-off override"
      };
    }
    if (workspacePreset?.leanCodingLevel && isLeanCodingLevel(workspacePreset.leanCodingLevel)) {
      return {
        level: workspacePreset.leanCodingLevel,
        source: "Level 2 · 工作区预设 (ui-prefs.json)",
        sourceEn: "Level 2 · Workspace Preset (ui-prefs.json)"
      };
    }
    const rawGlobal = config.leanCoding?.defaultLevel;
    const globalLevel = isLeanCodingLevel(rawGlobal) ? rawGlobal : DEFAULT_LEAN_CODING_LEVEL;
    return {
      level: globalLevel,
      source: "Level 3 · 全局默认 (config.json)",
      sourceEn: "Level 3 · Global Default (config.json)"
    };
  }
  function getDifferentialRoleBudget(roleKey, effectiveLevel) {
    const normalized = (roleKey || "builtin/implementer").trim();
    const roleShort = normalized.replace(/^(?:builtin|agency|ws)\//, "") || "implementer";
    if (effectiveLevel === "off") {
      return {
        roleKey: normalized,
        roleShort,
        capBytes: 0,
        actualBytes: 0,
        label: `${roleShort} 0B`,
        note: "档位为 off，0 字节注入（FLOWDECK-META v3 省略 leanLevel）",
        tone: "muted"
      };
    }
    if (normalized === "builtin/implementer" || normalized === "builtin/tester" || roleShort === "implementer" || roleShort === "tester") {
      const bytes2 = effectiveLevel === "lite" ? 410 : effectiveLevel === "full" ? 540 : 592;
      return {
        roleKey: normalized,
        roleShort,
        capBytes: 600,
        actualBytes: bytes2,
        label: `${roleShort} <=600B (TDD 优先)`,
        note: `实注 ${bytes2} B / 600 B · 显式声明红绿 TDD 优先于极简实现，保留全部校验与测试，含 shortcut: 规范`,
        tone: "purple"
      };
    }
    if (normalized === "builtin/reviewer" || normalized === "builtin/debugger" || roleShort === "reviewer" || roleShort === "debugger") {
      const bytes2 = effectiveLevel === "ultra" ? 242 : 214;
      return {
        roleKey: normalized,
        roleShort,
        capBytes: 250,
        actualBytes: bytes2,
        label: `${roleShort} <=250B`,
        note: `实注 ${bytes2} B / 250 B · 审查过度抽象与缺失触发器的 shortcut: 注释，不压制双轴评审或根因排查`,
        tone: "info"
      };
    }
    if (normalized === "builtin/architect" || roleShort === "architect") {
      if (effectiveLevel === "ultra") {
        return {
          roleKey: normalized,
          roleShort,
          capBytes: 200,
          actualBytes: 176,
          label: "architect <=200B (ultra 范围提示)",
          note: "实注 176 B / 200 B · 仅注入 2 行范围质疑提示，保护深模块与 /codebase-design 设计自由",
          tone: "warning"
        };
      }
      return {
        roleKey: normalized,
        roleShort,
        capBytes: 0,
        actualBytes: 0,
        label: "architect 0B",
        note: "0 B · lite/full 零注入，完整保留深度模块与接缝设计自由",
        tone: "success"
      };
    }
    if (normalized === "builtin/researcher" || normalized === "builtin/writer" || roleShort === "researcher" || roleShort === "writer") {
      return {
        roleKey: normalized,
        roleShort,
        capBytes: 0,
        actualBytes: 0,
        label: `${roleShort} 0B`,
        note: "0 B · 调研与文档角色零干扰，保持一手信源与文档清晰度",
        tone: "success"
      };
    }
    const bytes = effectiveLevel === "lite" ? 410 : effectiveLevel === "full" ? 540 : 592;
    return {
      roleKey: normalized,
      roleShort,
      capBytes: 600,
      actualBytes: bytes,
      label: `${roleShort} <=600B (TDD 优先)`,
      note: `实注 ${bytes} B / 600 B · 自定义写角色适用精简编写预算（保留校验与测试）`,
      tone: "purple"
    };
  }
  function formatCoverageReason(reason) {
    switch (reason) {
      case "local_git_and_hook":
        return "本机 Git 扫描与测试态 Hook / worker-read 均已覆盖";
      case "git_only_no_test_hook":
        return "本机 Git 已观测，但无测试态 Hook / worker-read 信号（测试态保持 —）";
      case "diff_truncated":
        return "变更超过 50 文件或 500 KiB，已按确定性切片有界截断";
      case "non_git_workspace":
        return "当前目录非本机 Git 仓库，跳过扫描并诚实降级为 —";
      case "remote_host_skipped":
        return "远端工作区（如 relayed-wsl / SSH）fail-closed 跳过本地 Git 扫描，零 WSL 唤醒";
      case "module_disabled":
        return "精简编码模块未开启";
      case "external_claude_band_only":
        return "外部账本仅覆盖本机 Claude Code Ponytail 记录";
    }
  }
  function formatCoverageState(state) {
    if (state === "observed") return { badge: "observed · 已实测", tone: "success" };
    if (state === "partial") return { badge: "partial · 部分观测", tone: "warning" };
    return { badge: "unobserved · 未观测", tone: "warning" };
  }
  function formatCompactTokens(tokens) {
    if (tokens === null || !Number.isFinite(tokens)) return "—";
    if (tokens >= 1e6) return `${(tokens / 1e6).toFixed(1)}M tok`;
    if (tokens >= 1e3) return `${Math.round(tokens / 1e3)}k tok`;
    return `${tokens} tok`;
  }
  function formatExternalBandSummary(band) {
    if (!band) return null;
    const costStr = band.costUsd !== null && Number.isFinite(band.costUsd) ? `$${band.costUsd.toFixed(2)}` : "—";
    const tokStr = formatCompactTokens(band.tokensTotal);
    const minStr = band.agentMinutes !== null && Number.isFinite(band.agentMinutes) ? `${Math.round(band.agentMinutes)}m` : "—";
    const sessions = band.twelveWeekSummary?.sessions ?? 0;
    const weeks = band.twelveWeekSummary?.activeWeeks ?? 0;
    return {
      sourceLabelZh: "外部 Ponytail 账本（仅 Claude Code）",
      sourceLabelEn: band.sourceLabel || "External Ponytail Ledger (Claude Code only)",
      metricsLine: `${costStr} · ${tokStr} · ${minStr}`,
      twelveWeekText: `12 周：${sessions} 会话 / ${weeks} 活跃周`,
      boardHtmlPath: band.boardHtmlPath,
      projectKey: band.projectKey,
      caveat: "仅只读解析外部 Claude Code 账本；Codex / Antigravity / Gemini / DSH 会话不计入，FlowDeck 绝不写入 CSV。"
    };
  }
  function formatCodeHygieneDisplay(input) {
    if (!input.effectiveEnabled) {
      return {
        mounted: false,
        level: "off",
        coverageState: "unobserved",
        coverageBadge: "unobserved",
        coverageTone: "muted",
        coverageReasons: [],
        isRemoteSkipped: false,
        remoteBannerText: null,
        reuseDisplay: "—",
        reusePct: null,
        reuseTone: "muted",
        reuseNote: "",
        testsChipText: "测试 —",
        testsTone: "muted",
        testsNote: "",
        showCallersWarningPill: false,
        callersOpenCount: null,
        callersDisplay: "—",
        callersLocations: [],
        debtChipText: "debt —",
        debtSummary: "—",
        bandBridge: null
      };
    }
    const snap = input.snapshot;
    const covState = snap?.coverage?.state ?? "unobserved";
    const covMeta = formatCoverageState(covState);
    const rawReasons = snap?.coverage?.reasons ?? (input.hostKind !== "local" ? ["remote_host_skipped"] : ["non_git_workspace"]);
    const reasonTexts = rawReasons.map(formatCoverageReason);
    const isUnobserved = covState === "unobserved";
    const isRemoteSkipped = rawReasons.includes("remote_host_skipped") || input.hostKind !== "local";
    const remoteHostLabel = input.omittedHostIds?.[0] || input.hostKind;
    const reusePct = !isUnobserved && snap?.reuse?.reusePct !== null && snap?.reuse?.reusePct !== void 0 ? snap.reuse.reusePct : null;
    const reuseDisplay = reusePct !== null ? `${reusePct}%` : "—";
    const reuseTone = reusePct === null ? "muted" : reusePct >= 65 ? "success" : "warning";
    let reuseNote;
    if (isUnobserved) {
      reuseNote = isRemoteSkipped ? "远端工作区跳过本地 Git 扫描，诚实降级为 —" : "当前工作区未观测，诚实降级为 —";
    } else if (snap && snap.reuse.reused !== null && snap.reuse.created !== null) {
      const total = snap.reuse.reused + snap.reuse.created;
      reuseNote = reusePct === null ? `样本不足 3 个符号 (${snap.reuse.reused} reused / ${snap.reuse.created} created = ${total})，诚实降级为 —` : `${snap.reuse.reused} reused / ${snap.reuse.created} created`;
    } else {
      reuseNote = "暂无可计算符号样本，诚实降级为 —";
    }
    const testState = !isUnobserved ? snap?.tests?.state ?? null : null;
    let testsChipText = "测试 —";
    let testsTone = "muted";
    let testsNote = isUnobserved ? "未观测，测试态诚实降级为 —" : "未观测 · 无测试态 Hook / worker-read 信号，测试态保持 —";
    if (testState === "pass") {
      const passed = snap?.tests?.passed;
      testsChipText = typeof passed === "number" ? `测试 pass (${passed})` : "测试 pass";
      testsTone = "success";
      testsNote = typeof passed === "number" ? `pass · ${passed} passed（最近编辑后测试通过）` : "pass · 最近编辑后测试通过";
    } else if (testState === "fail") {
      const failed = snap?.tests?.failed;
      const passed = snap?.tests?.passed;
      testsChipText = typeof failed === "number" ? `测试 fail (${failed})` : "测试 fail";
      testsTone = "danger";
      testsNote = typeof failed === "number" ? `fail · ${failed} failed${typeof passed === "number" ? ` / ${passed + failed} total` : ""}（请先修复回归）` : "fail · 最近测试存在失败用例";
    } else if (testState === "stale") {
      testsChipText = "测试 stale";
      testsTone = "warning";
      testsNote = "stale · 最近测试之后源码已发生编辑，建议重新运行测试";
    }
    const openCount = !isUnobserved && snap?.callers?.openCount !== null && snap?.callers?.openCount !== void 0 ? snap.callers.openCount : null;
    const showCallersWarningPill = openCount !== null && openCount > 0;
    const callersDisplay = openCount !== null ? String(openCount) : "—";
    const callersLocations = !isUnobserved && snap?.callers?.locations ? snap.callers.locations : [];
    const shortcutCount = !isUnobserved && snap?.debt?.shortcutCount !== null && snap?.debt?.shortcutCount !== void 0 ? snap.debt.shortcutCount : null;
    const noTriggerCount = !isUnobserved && snap?.debt?.noTriggerCount !== null && snap?.debt?.noTriggerCount !== void 0 ? snap.debt.noTriggerCount : null;
    const debtChipText = shortcutCount !== null ? `debt ${shortcutCount}` : "debt —";
    const debtSummary = shortcutCount !== null ? `${shortcutCount} total · ${noTriggerCount ?? 0} no-trigger` : "—（未观测）";
    const bandBridge = input.bandBridgeEnabled && snap?.externalBand ? formatExternalBandSummary(snap.externalBand) : null;
    return {
      mounted: true,
      level: input.effectiveLevel,
      coverageState: covState,
      coverageBadge: covMeta.badge,
      coverageTone: covMeta.tone,
      coverageReasons: reasonTexts,
      isRemoteSkipped,
      remoteBannerText: isRemoteSkipped ? `远端工作区 (${remoteHostLabel}) · Fail-closed 跳过本地 Git 扫描，零 WSL 唤醒` : isUnobserved ? "本机非 Git 工作区 · 跳过代码卫生扫描，数值诚实降级为 —" : null,
      reuseDisplay,
      reusePct,
      reuseTone,
      reuseNote,
      testsChipText,
      testsTone,
      testsNote,
      showCallersWarningPill,
      callersOpenCount: openCount,
      callersDisplay,
      callersLocations,
      debtChipText,
      debtSummary,
      bandBridge
    };
  }
  function formatLeanRulesStatusMeta(status, blockLevel, effectiveLevel) {
    switch (status) {
      case "present":
        return {
          badge: "已同步",
          tone: "success",
          detail: `已写入 flowdeck:lean-coding 块（level=${blockLevel || effectiveLevel || "full"} · ≤900 chars），与 flowdeck:rules 物理隔离。`
        };
      case "outdated":
        return {
          badge: "存在漂移",
          tone: "warning",
          detail: `仓库 AGENTS.md 当前为 ${blockLevel || "旧版"}，生效档位为 ${effectiveLevel || "full"}；FlowDeck 绝不静默改仓，请点击一键同步。`
        };
      case "stale_disabled":
        return {
          badge: "待清理",
          tone: "warning",
          detail: `仓库 AGENTS.md 仍保留 flowdeck:lean-coding (${blockLevel || "v1"})，当前模块/档位已关闭；绝不静默改仓，可一键安全清理。`
        };
      case "malformed":
        return {
          badge: "标记畸形",
          tone: "danger",
          detail: "检测到未配对、重复或嵌套的 flowdeck:lean-coding 标记；已硬拒绝自动写入与清理，请先手动修复 AGENTS.md。"
        };
      case "absent":
      default:
        return {
          badge: "未写入",
          tone: "muted",
          detail: "尚未写入 AGENTS.md 独立精简编码块（≤900 chars）；自由对话可按需一键写入，不影响既有 flowdeck:rules。"
        };
    }
  }
  function importanceToTone(imp, pack) {
    if (pack === "ponytail") return imp === "core" ? "purple" : imp === "common" ? "info" : "warning";
    if (imp === "core") return "warning";
    if (imp === "common") return "success";
    return "info";
  }
  function skillDescFor(name, lang) {
    const entry = SKILL_DESC_MAP[name];
    return entry ? entry[lang] : name;
  }
  function getQuickSkillsCatalog() {
    const core = SKILLS.map((s) => ({
      name: s.name,
      descZh: skillDescFor(s.name, "zh"),
      descEn: skillDescFor(s.name, "en"),
      importance: s.importance,
      tone: importanceToTone(s.importance, "core"),
      pack: "core",
      userOnly: false
    }));
    const ponytail = PONYTAIL_OPTIONAL_SKILL_PACK.skills.map((s) => ({
      name: s.name,
      descZh: skillDescFor(s.name, "zh"),
      descEn: skillDescFor(s.name, "en"),
      importance: s.importance,
      tone: importanceToTone(s.importance, "ponytail"),
      pack: "ponytail",
      userOnly: true
    }));
    return { core, ponytail };
  }

  // packages/flowdeck/src/panel/components/Icons.ts
  function Icon(props) {
    const cls = ["fd-svg", props.size === "sm" ? "is-sm" : "", props.className || ""].filter(Boolean).join(" ");
    const base = {
      className: cls,
      viewBox: "0 0 24 24",
      "aria-hidden": "true"
    };
    switch (props.name) {
      case "chevronDown":
        return h("svg", base, h("path", { d: "m6 9 6 6 6-6" }));
      case "chevronUp":
        return h("svg", base, h("path", { d: "m18 15-6-6-6 6" }));
      case "chevronRight":
        return h("svg", base, h("path", { d: "m9 18 6-6-6-6" }));
      case "arrowLeft":
        return h("svg", base, h("path", { d: "m12 19-7-7 7-7" }), h("path", { d: "M19 12H5" }));
      case "sparkles":
        return h("svg", base, h("path", { d: "m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z" }));
      case "settings":
        return h(
          "svg",
          base,
          h("circle", { cx: "12", cy: "12", r: "3" }),
          h("path", { d: "M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" })
        );
      case "search":
        return h("svg", base, h("circle", { cx: "11", cy: "11", r: "8" }), h("path", { d: "m21 21-4.3-4.3" }));
      case "plus":
        return h("svg", base, h("path", { d: "M5 12h14" }), h("path", { d: "M12 5v14" }));
      case "play":
        return h("svg", base, h("polygon", { points: "6 3 20 12 6 21 6 3" }));
      case "shield":
        return h("svg", base, h("path", { d: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10" }));
      case "zap":
        return h("svg", base, h("polygon", { points: "13 2 3 14 12 14 11 22 21 10 12 10 13 2" }));
      case "x":
        return h("svg", base, h("path", { d: "M18 6 6 18" }), h("path", { d: "m6 6 12 12" }));
      case "lock":
        return h("svg", base, h("rect", { width: "18", height: "11", x: "3", y: "11", rx: "2" }), h("path", { d: "M7 11V7a5 5 0 0 1 10 0v4" }));
      case "users":
        return h(
          "svg",
          base,
          h("path", { d: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" }),
          h("circle", { cx: "9", cy: "7", r: "4" }),
          h("path", { d: "M22 21v-2a4 4 0 0 0-3-3.87" }),
          h("path", { d: "M16 3.13a4 4 0 0 1 0 7.75" })
        );
      case "gitBranch":
        return h(
          "svg",
          base,
          h("line", { x1: "6", x2: "6", y1: "3", y2: "15" }),
          h("circle", { cx: "18", cy: "6", r: "3" }),
          h("circle", { cx: "6", cy: "18", r: "3" }),
          h("path", { d: "M18 9a9 9 0 0 1-9 9" })
        );
      case "refresh":
        return h(
          "svg",
          base,
          h("path", { d: "M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" }),
          h("path", { d: "M21 3v5h-5" }),
          h("path", { d: "M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" }),
          h("path", { d: "M8 16H3v5" })
        );
      case "layers":
        return h(
          "svg",
          base,
          h("polygon", { points: "12 2 2 7 12 12 22 7 12 2" }),
          h("polyline", { points: "2 17 12 22 22 17" }),
          h("polyline", { points: "2 12 12 17 22 12" })
        );
      case "check":
        return h("svg", base, h("polyline", { points: "20 6 9 17 4 12" }));
      case "alertTriangle":
        return h(
          "svg",
          base,
          h("path", { d: "m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" }),
          h("path", { d: "M12 9v4" }),
          h("path", { d: "M12 17h.01" })
        );
      case "terminal":
        return h("svg", base, h("polyline", { points: "4 17 10 11 4 5" }), h("line", { x1: "12", x2: "20", y1: "19", y2: "19" }));
      case "messageSquare":
        return h("svg", base, h("path", { d: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" }));
      case "copy":
        return h("svg", base, h("rect", { width: "14", height: "14", x: "8", y: "8", rx: "2" }), h("path", { d: "M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" }));
      case "bookOpen":
        return h(
          "svg",
          base,
          h("path", { d: "M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" }),
          h("path", { d: "M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" })
        );
      case "activity":
        return h("svg", base, h("path", { d: "M22 12h-4l-3 9L9 3l-3 9H2" }));
      case "externalLink":
        return h(
          "svg",
          base,
          h("path", { d: "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" }),
          h("polyline", { points: "15 3 21 3 21 9" }),
          h("line", { x1: "10", x2: "21", y1: "14", y2: "3" })
        );
    }
  }

  // packages/flowdeck/src/panel/components/TopBar.ts
  function TopBar(props) {
    const { state, summary, actions } = props;
    const smart = getEffectiveSmartRouting(state.routing.config, state.workspace.preset);
    const effectiveLean = getEffectiveLeanCoding(state.routing.config, state.workspace.preset);
    const hasWsOverride = Boolean(
      state.workspace.preset.agent || typeof state.workspace.preset.smartRouting === "boolean" || typeof state.workspace.preset.leanCoding === "boolean" || state.workspace.preset.leanCodingLevel
    );
    const coexistenceVisible = state.workspace.coexistence.legacyDeckInstalled || state.workspace.coexistence.legacyTarInstalled;
    const leanRulesStatus = state.workspace.leanRulesStatus?.status;
    const leanDriftOrExtWarn = Boolean(
      leanRulesStatus === "outdated" || leanRulesStatus === "stale_disabled" || leanRulesStatus === "malformed" || effectiveLean && state.workspace.externalPonytailCoexistence?.detected
    );
    const gearDotTone = coexistenceVisible || leanDriftOrExtWarn ? "is-warning" : smart && summary.counts.activeCooldowns > 0 ? "is-danger" : "";
    let presetLabel;
    let presetDotTone = "";
    if (!smart) {
      presetLabel = state.workspace.preset.agent || state.routing.config.dispatch.agent || "claude";
      if (hasWsOverride) presetDotTone = "is-info";
    } else {
      presetLabel = state.ui.compactPresetLabel ? "Auto" : "智能路由";
      presetDotTone = summary.counts.activeCooldowns > 0 ? "is-danger" : hasWsOverride ? "is-info" : "is-success";
    }
    return h(
      "div",
      { className: "fd-topbar", "data-testid": "fd-topbar" },
      h(
        "button",
        {
          type: "button",
          className: `fd-ws-btn ${state.workspace.pinned ? "is-pinned" : ""} ${state.ui.popover === "workspace" ? "is-open" : ""}`,
          "data-testid": "workspace-switcher-trigger",
          title: state.workspace.path,
          onClick: () => actions.togglePopover("workspace")
        },
        state.workspace.pinned ? h(Icon, { name: "lock", size: "sm" }) : h("span", { className: "fd-status-dot is-success" }),
        h("span", { className: "fd-ws-name" }, state.workspace.name),
        h(Icon, { name: "chevronDown", size: "sm" })
      ),
      h(
        "button",
        {
          type: "button",
          className: `fd-preset-btn ${hasWsOverride || smart ? "has-border" : ""} ${state.ui.popover === "preset" ? "is-open" : ""}`,
          "data-testid": "workspace-preset-trigger",
          title: "工作区派发预设与智能路由开关",
          onClick: () => actions.togglePopover("preset")
        },
        presetDotTone ? h("span", { className: `fd-status-dot ${presetDotTone}` }) : null,
        h("span", { className: "fd-preset-label fd-preset-full" }, presetLabel),
        smart && !state.ui.compactPresetLabel ? h("span", { className: "fd-preset-label fd-preset-compact" }, "Auto") : null
      ),
      h(
        "button",
        {
          type: "button",
          className: `fd-icon-btn ${state.ui.popover === "skills" ? "is-active" : ""}`,
          "data-testid": "quick-skill-trigger-btn",
          title: "快捷技能浮层 (不遮蔽底页)",
          onClick: () => actions.togglePopover("skills")
        },
        h(Icon, { name: "sparkles" })
      ),
      h(
        "button",
        {
          type: "button",
          className: `fd-icon-btn ${state.ui.subview?.kind === "env-settings" ? "is-active" : ""}`,
          "data-testid": "env-settings-trigger-btn",
          title: "环境与设置",
          onClick: () => actions.toggleEnvSettings()
        },
        h(Icon, { name: "settings" }),
        gearDotTone ? h("span", {
          className: `fd-gear-dot fd-status-dot ${gearDotTone}`,
          "data-testid": "gear-status-dot"
        }) : null
      )
    );
  }

  // packages/flowdeck/src/panel/components/PrimaryTabs.ts
  function PrimaryTabs(props) {
    const { state, summary, actions } = props;
    const { pendingGates, coordinatorAttention, blocked, waiting, working, totalAttention } = summary.counts;
    const badgeTone = pendingGates > 0 || blocked > 0 || coordinatorAttention > 0 ? "is-danger" : waiting > 0 ? "is-warning" : "is-working";
    const dotTone = pendingGates > 0 || blocked > 0 || coordinatorAttention > 0 ? "is-danger" : waiting > 0 ? "is-warning" : "is-info";
    const tooltipParts = [];
    if (pendingGates > 0) tooltipParts.push(`待裁决 ${pendingGates}`);
    if (coordinatorAttention > 0) tooltipParts.push(`协调者待处理 ${coordinatorAttention}`);
    if (blocked > 0) tooltipParts.push(`阻塞 ${blocked}`);
    if (waiting > 0) tooltipParts.push(`待输入 ${waiting}`);
    if (working > 0) tooltipParts.push(`运行中 ${working}`);
    const workRouteTitle = tooltipParts.length > 0 ? tooltipParts.join(" · ") : "运行态";
    return h(
      "div",
      { className: "fd-tabbar-wrap" },
      h(
        "nav",
        { className: "fd-tabbar", role: "tablist", "data-testid": "fd-tabs" },
        h(
          "button",
          {
            type: "button",
            className: `fd-tab ${state.ui.activeTab === "board" ? "is-active" : ""}`,
            role: "tab",
            "aria-selected": state.ui.activeTab === "board" ? "true" : "false",
            "data-view": "board",
            "data-testid": "tab-board",
            onClick: () => actions.switchTab("board")
          },
          "看板"
        ),
        h(
          "button",
          {
            type: "button",
            className: `fd-tab ${state.ui.activeTab === "map-v2" ? "is-active" : ""}`,
            role: "tab",
            "aria-selected": state.ui.activeTab === "map-v2" ? "true" : "false",
            "data-view": "map-v2",
            "data-testid": "tab-map-v2",
            onClick: () => actions.switchTab("map-v2")
          },
          "地图"
        ),
        h(
          "button",
          {
            type: "button",
            className: `fd-tab ${state.ui.activeTab === "workroute" ? "is-active" : ""}`,
            role: "tab",
            "aria-selected": state.ui.activeTab === "workroute" ? "true" : "false",
            "data-view": "workroute",
            "data-testid": "tab-workroute",
            title: workRouteTitle,
            onClick: () => actions.switchTab("workroute")
          },
          "运行态",
          totalAttention > 0 ? h(
            "span",
            { className: `fd-tab-badge ${badgeTone}`, "data-testid": "workroute-tab-badge" },
            h("span", { className: `fd-status-dot ${dotTone}` }),
            String(totalAttention)
          ) : null
        )
      )
    );
  }

  // packages/flowdeck/src/panel/components/Popovers.ts
  function Popovers(props) {
    const { state, actions } = props;
    const popover = state.ui.popover;
    if (!popover) return null;
    if (popover === "workspace") {
      const hostLabel = `${state.workspace.hostKind}${state.workspace.isGit ? " (Git)" : ""}`;
      return h(
        "div",
        { className: "fd-popover", role: "dialog", "data-testid": "workspace-popover" },
        h(
          "div",
          { className: "fd-row-between" },
          h("span", { className: "fd-card-title" }, "工作区切换"),
          h(
            "button",
            { type: "button", className: "fd-btn is-ghost is-sm", onClick: () => actions.closePopover() },
            h(Icon, { name: "x", size: "sm" })
          )
        ),
        h(
          "button",
          { type: "button", className: "fd-skill-row", onClick: () => actions.toggleWorkspacePin() },
          state.workspace.pinned ? h(Icon, { name: "lock", size: "sm" }) : h("span", { className: "fd-status-dot is-success" }),
          h(
            "span",
            { className: "fd-ellipsis" },
            state.workspace.pinned ? "恢复跟随 Orca 宿主" : `固定当前工作区 (${state.workspace.name})`
          )
        ),
        state.workspace.workspaces.length > 1 ? h(
          "div",
          { className: "fd-hop-list" },
          state.workspace.workspaces.map(
            (ws) => h(
              "button",
              {
                key: ws.id,
                type: "button",
                className: "fd-skill-row",
                onClick: () => actions.selectWorkspace(ws.path)
              },
              h("span", {
                className: `fd-status-dot ${ws.path === state.workspace.path ? "is-info" : "is-success"}`
              }),
              h("span", { className: "fd-ellipsis" }, ws.name || ws.path)
            )
          )
        ) : null,
        h("div", { className: "fd-divider" }),
        h(
          "div",
          { className: "fd-card-sub" },
          "宿主分类：",
          h("span", { className: "fd-code-chip" }, hostLabel),
          state.workspace.omittedHostIds.length > 0 ? [
            " · 远端已排除 ",
            h("span", { className: "fd-code-chip" }, state.workspace.omittedHostIds.join(", ")),
            "（零 WSL 唤醒）"
          ] : null
        ),
        h(
          "button",
          { type: "button", className: "fd-btn is-sm", onClick: () => actions.refreshSnapshot() },
          h(Icon, { name: "refresh", size: "sm" }),
          " 刷新当前快照"
        )
      );
    }
    if (popover === "preset") {
      const smart = getEffectiveSmartRouting(state.routing.config, state.workspace.preset);
      const effectiveLean2 = getEffectiveLeanCoding(state.routing.config, state.workspace.preset);
      const wsSmartVal = typeof state.workspace.preset.smartRouting === "boolean" ? String(state.workspace.preset.smartRouting) : "inherit";
      const wsLeanVal = typeof state.workspace.preset.leanCoding === "boolean" ? String(state.workspace.preset.leanCoding) : "inherit";
      const wsLeanLevelVal = state.workspace.preset.leanCodingLevel || "inherit";
      const globalLeanLevel = state.routing.config.leanCoding?.defaultLevel || DEFAULT_LEAN_CODING_LEVEL;
      const agents = Object.values(getAgentDescriptors(state.routing.catalog));
      const saving = state.ui.presetSaving;
      return h(
        "div",
        { className: "fd-popover", role: "dialog", "data-testid": "preset-popover" },
        h(
          "div",
          { className: "fd-row-between" },
          h("span", { className: "fd-card-title" }, `本仓派发预设 · ${state.workspace.name}`),
          h(
            "div",
            { className: "fd-row fd-no-shrink" },
            saving ? h("span", { className: "fd-muted", "data-testid": "preset-saving-indicator" }, "保存中…") : null,
            h(
              "button",
              { type: "button", className: "fd-btn is-ghost is-sm", onClick: () => actions.closePopover() },
              h(Icon, { name: "x", size: "sm" })
            )
          )
        ),
        h(
          "div",
          { className: "fd-field" },
          h("label", { className: "fd-label" }, "智能路由模块 (ADR-0008 单开关)"),
          h(
            "select",
            {
              className: "fd-select",
              "data-testid": "ws-preset-smart-select",
              value: wsSmartVal,
              disabled: saving,
              onChange: (ev) => actions.updateWorkspaceSmartRouting(ev.target.value)
            },
            h("option", { value: "inherit" }, `跟随全局 (${state.routing.config.modules.smartRouting ? "已开启" : "已关闭"})`),
            h("option", { value: "true" }, "本仓强制开启"),
            h("option", { value: "false" }, "本仓强制关闭 (纯净态)")
          )
        ),
        h(
          "div",
          { className: "fd-field" },
          h("label", { className: "fd-label" }, smart ? "单票覆盖 Agent（留空则走三轨自动路由）" : "默认 Agent"),
          h(
            "select",
            {
              className: "fd-select",
              "data-testid": "ws-preset-agent-select",
              value: state.workspace.preset.agent || "",
              disabled: saving,
              onChange: (ev) => actions.updateWorkspaceAgent(ev.target.value)
            },
            h("option", { value: "" }, `跟随全局 (${state.routing.config.dispatch.agent || "claude"})`),
            agents.map((a) => h("option", { key: a.id, value: a.id }, a.name))
          )
        ),
        h("div", { className: "fd-divider" }),
        h(
          "div",
          { className: "fd-field" },
          h("label", { className: "fd-label" }, "精简编码模块 (Lean Coding)"),
          h(
            "select",
            {
              className: "fd-select",
              "data-testid": "ws-preset-lean-select",
              value: wsLeanVal,
              disabled: saving,
              onChange: (ev) => actions.updateWorkspaceLeanCoding(ev.target.value)
            },
            h("option", { value: "inherit" }, `跟随全局 (${state.routing.config.modules.leanCoding ? "开启" : "关闭"})`),
            h("option", { value: "true" }, "开启"),
            h("option", { value: "false" }, "关闭")
          )
        ),
        effectiveLean2 ? h(
          "div",
          { className: "fd-field", "data-testid": "ws-preset-lean-level-field" },
          h("label", { className: "fd-label" }, "精简编码档位 (leanCodingLevel)"),
          h(
            "select",
            {
              className: "fd-select",
              "data-testid": "ws-preset-lean-level-select",
              value: wsLeanLevelVal,
              disabled: saving,
              onChange: (ev) => actions.updateWorkspaceLeanCodingLevel(
                ev.target.value
              )
            },
            h("option", { value: "inherit" }, `跟随全局 (${globalLeanLevel})`),
            LEAN_CODING_LEVELS.map((lv) => h("option", { key: lv, value: lv }, lv))
          )
        ) : null,
        h(
          "div",
          { className: "fd-row-between" },
          h("span", { className: "fd-muted" }, "仅作用于本工作区"),
          h(
            "button",
            {
              type: "button",
              className: "fd-btn is-ghost is-sm",
              "data-testid": "preset-open-routing-btn",
              onClick: () => actions.openEnvSection(smart ? "routing" : "settings")
            },
            smart ? "路由与容灾设置 →" : "全局默认设置 →"
          )
        )
      );
    }
    const effectiveLean = getEffectiveLeanCoding(state.routing.config, state.workspace.preset);
    const catalog = getQuickSkillsCatalog();
    const lang = state.workspace.skillLang;
    const query = state.workspace.quickSkillQuery.trim().toLowerCase();
    const matchesQuery = (s) => !query || s.name.toLowerCase().includes(query) || s.descZh.toLowerCase().includes(query) || s.descEn.toLowerCase().includes(query);
    const filteredCore = catalog.core.filter(matchesQuery);
    const filteredPonytail = effectiveLean ? catalog.ponytail.filter(matchesQuery) : [];
    const docPreview = state.workspace.skillDocPreview;
    const renderSkillRow = (s) => {
      const desc = lang === "en" ? s.descEn : s.descZh;
      return h(
        "div",
        {
          key: s.name,
          className: "fd-skill-item",
          "data-ponytail-skill": s.pack === "ponytail" ? "true" : void 0
        },
        h(
          "button",
          {
            type: "button",
            className: "fd-skill-row fd-flex-1",
            "data-testid": `quick-skill-${s.name}`,
            title: `/${s.name} — ${desc}`,
            onClick: () => actions.runQuickSkill(s.name)
          },
          h("span", { className: `fd-status-dot is-${s.tone}` }),
          h("span", { className: "fd-key" }, `/${s.name}`),
          h("span", { className: "fd-muted fd-ellipsis" }, desc)
        ),
        h(
          "button",
          {
            type: "button",
            className: "fd-btn is-xs is-ghost fd-no-shrink",
            "data-testid": `quick-skill-doc-${s.name}`,
            title: `查看 /${s.name} 双语文档`,
            onClick: () => actions.openQuickSkillDoc(s.name)
          },
          h(Icon, { name: "bookOpen", size: "sm" })
        )
      );
    };
    return h(
      "div",
      { className: "fd-popover", role: "dialog", "data-testid": "quick-skill-float" },
      h(
        "div",
        { className: "fd-row-between" },
        h("span", { className: "fd-card-title" }, h(Icon, { name: "sparkles", size: "sm" }), " 快捷技能（底页不隐藏）"),
        h(
          "button",
          { type: "button", className: "fd-btn is-ghost is-sm", onClick: () => actions.closePopover() },
          h(Icon, { name: "x", size: "sm" })
        )
      ),
      docPreview ? h(
        "div",
        { className: "fd-doc-preview", "data-testid": "quick-skill-doc-preview" },
        h(
          "div",
          { className: "fd-row-between" },
          h("span", { className: "fd-key" }, `/${docPreview.skillName}`),
          h(
            "div",
            { className: "fd-row fd-gap-4" },
            h(
              "button",
              {
                type: "button",
                className: `fd-btn is-xs ${docPreview.lang === "zh" ? "is-primary" : ""}`,
                "data-testid": "quick-skill-doc-lang-zh",
                onClick: () => actions.setQuickSkillDocLang("zh")
              },
              "中文"
            ),
            h(
              "button",
              {
                type: "button",
                className: `fd-btn is-xs ${docPreview.lang === "en" ? "is-primary" : ""}`,
                "data-testid": "quick-skill-doc-lang-en",
                onClick: () => actions.setQuickSkillDocLang("en")
              },
              "EN"
            ),
            h(
              "button",
              {
                type: "button",
                className: "fd-btn is-xs is-ghost",
                "data-testid": "quick-skill-doc-close",
                onClick: () => actions.closeQuickSkillDoc()
              },
              h(Icon, { name: "x", size: "sm" })
            )
          )
        ),
        h(
          "div",
          { className: "fd-doc-body", "data-testid": "quick-skill-doc-body" },
          docPreview.loading ? "正在加载双语技能文档…" : docPreview.lang === "en" ? docPreview.en || docPreview.zh || "No English doc available." : docPreview.zh || docPreview.en || "暂无中文文档。"
        ),
        h(
          "div",
          { className: "fd-row-between" },
          h("span", { className: "fd-muted" }, "双语文档预览"),
          h(
            "button",
            {
              type: "button",
              className: "fd-btn is-xs is-primary",
              "data-testid": "quick-skill-doc-dispatch",
              onClick: () => actions.runQuickSkill(docPreview.skillName)
            },
            h(Icon, { name: "play", size: "sm" }),
            ` 快捷派发 /${docPreview.skillName}`
          )
        )
      ) : null,
      h(
        "div",
        { className: "fd-search-wrap" },
        h("span", { className: "fd-search-icon" }, h(Icon, { name: "search", size: "sm" })),
        h("input", {
          className: "fd-input",
          type: "text",
          placeholder: effectiveLean ? "搜索核心 27 项或 Ponytail 技能…" : "搜索核心 27 项技能…",
          "data-testid": "quick-skill-search-input",
          value: state.workspace.quickSkillQuery,
          onInput: (ev) => actions.setQuickSkillQuery(ev.target.value)
        })
      ),
      h(
        "div",
        { className: "fd-skill-list" },
        h(
          "div",
          { className: "fd-skill-group-label" },
          h("span", null, `核心技能 (${filteredCore.length}/${catalog.core.length})`),
          h("span", { className: "fd-mono" }, "11 visible")
        ),
        filteredCore.length > 0 ? filteredCore.map(renderSkillRow) : h("div", { className: "fd-muted" }, "无匹配的核心技能"),
        effectiveLean ? [
          h("div", { key: "pt-div", className: "fd-divider" }),
          h(
            "div",
            {
              key: "pt-head",
              className: "fd-skill-group-label",
              "data-testid": "quick-skill-ponytail-section"
            },
            h("span", null, "可选技能包 · Ponytail"),
            h("span", { className: "fd-pill is-purple" }, "user-only · +0 tok")
          ),
          ...filteredPonytail.length > 0 ? filteredPonytail.map(renderSkillRow) : [h("div", { key: "pt-empty", className: "fd-muted" }, "无匹配的 Ponytail 技能")]
        ] : null
      ),
      h("div", { className: "fd-divider" }),
      h(
        "div",
        { className: "fd-row-between" },
        h("span", { className: "fd-muted" }, ".flowdeck-skills.json"),
        h(
          "button",
          {
            type: "button",
            className: "fd-btn is-ghost is-sm",
            onClick: () => actions.openEnvSection("skills")
          },
          "技能同步 →"
        )
      )
    );
  }

  // packages/flowdeck/src/panel/components/Banners.ts
  function CoexistenceBanner(props) {
    const { state, actions } = props;
    const co = state.workspace.coexistence;
    const detected = co.legacyDeckInstalled || co.legacyTarInstalled;
    if (!detected || state.workspace.coexistenceDismissed || co.dismissedForSession) return null;
    return h(
      "div",
      { className: "fd-callout is-warning", "data-testid": "coexistence-banner" },
      h(
        "div",
        { className: "fd-callout-head" },
        h("span", null, "检测到旧插件共存（双 MCP 消耗 Token）"),
        h(
          "button",
          {
            type: "button",
            className: "fd-btn is-ghost is-sm",
            "data-testid": "dismiss-coexistence-btn",
            onClick: () => actions.dismissCoexistence()
          },
          h(Icon, { name: "x", size: "sm" })
        )
      ),
      h(
        "div",
        null,
        "历史数据已零损只读迁入 FlowDeck，建议卸载旧版 ",
        h("span", { className: "fd-code-chip" }, "mattpocock-deck"),
        " / ",
        h("span", { className: "fd-code-chip" }, "team-agent-router"),
        "。"
      ),
      h(
        "div",
        { className: "fd-wrap" },
        h(
          "button",
          {
            type: "button",
            className: "fd-btn is-sm",
            onClick: () => actions.openEnvSection("env")
          },
          "查看卸载命令"
        )
      )
    );
  }
  function OnboardingCard(props) {
    const { state, actions } = props;
    const { needsPostMigrationConfirmation, onboarding, onboardingDismissed } = state.workspace;
    if (needsPostMigrationConfirmation) {
      return h(
        "section",
        { className: "fd-callout is-info", "data-testid": "onboarding-migration-card" },
        h(
          "div",
          { className: "fd-callout-head" },
          h("span", null, "已完成双旧插件零损迁移（1 步确认）"),
          h(
            "button",
            {
              type: "button",
              className: "fd-btn is-ghost is-sm",
              "data-testid": "onboarding-confirm-btn",
              onClick: () => actions.confirmPostMigration()
            },
            h(Icon, { name: "x", size: "sm" })
          )
        ),
        h(
          "div",
          null,
          "已迁移路由配置、冷却记录、工作区预设与技能清单，旧目录零改动。当前全局默认 Agent：",
          h("span", { className: "fd-code-chip" }, state.routing.config.dispatch.agent || "claude"),
          "。"
        ),
        h(
          "div",
          { className: "fd-wrap" },
          h(
            "button",
            {
              type: "button",
              className: "fd-btn is-sm is-primary",
              onClick: () => actions.confirmPostMigration()
            },
            h(Icon, { name: "check", size: "sm" }),
            " 确认默认设置"
          ),
          h(
            "button",
            {
              type: "button",
              className: "fd-btn is-sm",
              onClick: () => actions.openEnvSection("settings")
            },
            "调整默认派发"
          )
        )
      );
    }
    if (!onboarding || onboarding.allPassed || onboarding.dismissed || onboardingDismissed) {
      return null;
    }
    const stageLabel = {
      "skills:installed": "1/4 同步捆绑技能 (.flowdeck-skills.json)",
      "selection:backendSelected": "2/4 选择工单后端 (GitHub / GitLab / Gitea / Markdown)",
      "tracker:initialized": "3/4 初始化工单规范文档",
      "checks:coreReady": "4/4 运行环境健康检查"
    };
    const currentLabel = onboarding.currentStage ? stageLabel[onboarding.currentStage] || onboarding.currentStage : "完成初始化";
    return h(
      "section",
      { className: "fd-card", "data-testid": "onboarding-card" },
      h(
        "div",
        { className: "fd-row-between" },
        h("span", { className: "fd-card-title" }, `快速就绪引导 (${onboarding.passedCount}/4)`),
        h(
          "button",
          {
            type: "button",
            className: "fd-btn is-ghost is-sm",
            "data-testid": "onboarding-dismiss-btn",
            onClick: () => actions.dismissOnboarding()
          },
          h(Icon, { name: "x", size: "sm" })
        )
      ),
      h("div", { className: "fd-card-sub" }, `下一步：${currentLabel}`),
      h(
        "div",
        { className: "fd-wrap" },
        onboarding.currentStage === "skills:installed" ? h("button", { type: "button", className: "fd-btn is-sm is-primary", onClick: () => actions.syncSkills() }, "一键同步技能") : h("button", { type: "button", className: "fd-btn is-sm is-primary", onClick: () => actions.openEnvSection("env") }, "前往环境页完成")
      )
    );
  }
  function DispatchBanner(props) {
    const { state, actions } = props;
    const b = state.ui.dispatchBanner;
    if (!b) return null;
    const targetTicketKey = b.ticketKey || "";
    const isRetrying = Boolean(targetTicketKey && state.ui.dispatchBusyTickets[targetTicketKey]);
    return h(
      "div",
      { className: `fd-callout is-${b.tone}`, "data-testid": `dispatch-banner-${b.kind}` },
      h(
        "div",
        { className: "fd-callout-head" },
        h("span", null, b.title),
        h(
          "button",
          {
            type: "button",
            className: "fd-btn is-ghost is-sm",
            "aria-label": "关闭提示",
            onClick: () => actions.dismissDispatchBanner()
          },
          h(Icon, { name: "x", size: "sm" })
        )
      ),
      h("div", null, b.detail),
      b.kind === "all_cooled" ? h(
        "div",
        { className: "fd-wrap" },
        h(
          "button",
          { type: "button", className: "fd-btn is-sm", onClick: () => actions.openEnvSection("routing") },
          "去恢复冷却"
        ),
        targetTicketKey ? h(
          "button",
          {
            type: "button",
            className: "fd-btn is-sm",
            "data-testid": "dispatch-banner-open-confirm-btn",
            onClick: () => actions.openConfirmDispatch(targetTicketKey)
          },
          "打开确认派发选路"
        ) : null
      ) : null,
      b.kind === "uncertain" ? h(
        "div",
        { className: "fd-wrap" },
        h(
          "button",
          {
            type: "button",
            className: "fd-btn is-sm",
            "data-testid": "dispatch-banner-check-active-btn",
            onClick: () => actions.switchTab("workroute")
          },
          "检查活跃会话"
        ),
        h(
          "button",
          { type: "button", className: "fd-btn is-sm", onClick: () => actions.dismissDispatchBanner() },
          "我已人工核查"
        )
      ) : null,
      b.kind === "created_undispatched" && targetTicketKey ? h(
        "div",
        { className: "fd-wrap" },
        b.retryPayload ? h(
          "button",
          {
            type: "button",
            className: "fd-btn is-sm",
            disabled: isRetrying,
            "data-testid": "dispatch-banner-retry-dispatch-btn",
            onClick: () => actions.retryCreatedDemandDispatch(targetTicketKey)
          },
          isRetrying ? "正在重试派发…" : "重试派发"
        ) : null,
        h(
          "button",
          {
            type: "button",
            className: "fd-btn is-sm is-ghost",
            "data-testid": "dispatch-banner-view-ticket-btn",
            onClick: () => actions.openTicketDetail(targetTicketKey, "board")
          },
          "查看工单"
        )
      ) : null,
      b.showWorkRouteAction && b.kind !== "uncertain" && b.kind !== "created_undispatched" ? h(
        "div",
        { className: "fd-wrap" },
        h(
          "button",
          {
            type: "button",
            className: "fd-btn is-sm",
            "data-testid": "dispatch-banner-view-workroute-btn",
            onClick: () => actions.switchTab("workroute")
          },
          "查看运行态"
        )
      ) : null
    );
  }

  // packages/flowdeck/src/panel/components/CoordinatorAttentionCards.ts
  function selectCoordinatorAttentionRuns(runs) {
    return runs.filter(
      (r) => r && r.legacy !== true && !r.id.startsWith("pending-coordinator:") && isCoordinatorFailoverAttentionState(r.coordinatorFailover?.state)
    );
  }
  function CoordinatorAttentionCards(props) {
    const { state, actions } = props;
    const attentionRuns = selectCoordinatorAttentionRuns(state.workroute.runs);
    if (attentionRuns.length === 0) return null;
    return h(
      Fragment,
      null,
      attentionRuns.map((r) => {
        const cf = r.coordinatorFailover;
        const isDanger = cf.state === "chain_exhausted" || cf.state === "successor_start_failed";
        const pillLabel = cf.state === "chain_exhausted" ? "备用耗尽" : cf.state === "successor_start_failed" ? "启动失败" : cf.state === "pinned_blocked" ? "已钉住" : "未确认";
        return h(
          "section",
          {
            key: `coord-attn-${r.id}`,
            className: `fd-callout ${isDanger ? "is-danger" : "is-warning"}`,
            "data-testid": `coord-attention-card-${r.id}`,
            "data-failover-state": cf.state
          },
          h(
            "div",
            { className: "fd-callout-head" },
            h("span", null, "协调者需要处理"),
            h("span", { className: `fd-pill ${isDanger ? "is-danger" : "is-warning"}` }, pillLabel)
          ),
          h("div", null, h("strong", null, r.title)),
          h("div", null, formatCoordinatorFailoverHeading(cf)),
          h(
            "div",
            { className: "fd-wrap" },
            h(
              "button",
              {
                type: "button",
                className: "fd-btn is-sm is-primary",
                "data-testid": `coord-attention-view-${r.id}`,
                onClick: () => actions.locateCoordinatorRun(r.id)
              },
              "查看"
            )
          )
        );
      })
    );
  }

  // packages/flowdeck/src/panel/views/BoardView.ts
  function renderSegCount(count) {
    return h(
      "span",
      { className: "fd-seg-count" },
      h("span", { className: "fd-seg-paren" }, "("),
      String(count),
      h("span", { className: "fd-seg-paren" }, ")")
    );
  }
  function renderSkeletonCards() {
    return h(
      "div",
      { className: "fd-card-grid", "aria-busy": "true", "data-testid": "board-loading-skeleton" },
      [0, 1, 2].map(
        (idx) => h(
          "div",
          { key: `board-skel-${idx}`, className: "fd-skeleton-card", "data-testid": `board-skeleton-card-${idx}` },
          h("span", { className: "fd-skeleton-line", style: { width: "36%" } }),
          h("span", { className: "fd-skeleton-line", style: { width: "88%" } }),
          h("span", { className: "fd-skeleton-line", style: { width: "64%" } })
        )
      )
    );
  }
  function BoardView(props) {
    const { state, actions } = props;
    const smart = getEffectiveSmartRouting(state.routing.config, state.workspace.preset);
    const ctx = previewContextFromState(state);
    const q = state.board.query.trim().toLowerCase();
    const stateFilter = state.board.stateFilter || "open";
    const allTickets = state.board.tickets;
    const openCount = allTickets.filter((t) => t.state !== "closed").length;
    const closedCount = allTickets.length - openCount;
    const list = allTickets.filter((t) => {
      if (stateFilter === "open" && t.state === "closed") return false;
      if (stateFilter === "closed" && t.state !== "closed") return false;
      if (!q) return true;
      return t.title.toLowerCase().includes(q) || t.key.toLowerCase().includes(q) || (t.labels || []).some((l) => l.toLowerCase().includes(q));
    });
    const isRefreshing = Boolean(state.board.refreshing);
    return h(
      Fragment,
      null,
      h(
        "div",
        { className: "fd-toolbar" },
        h(
          "div",
          { className: "fd-search-wrap" },
          h("span", { className: "fd-search-icon" }, h(Icon, { name: "search", size: "sm" })),
          h("input", {
            className: "fd-input",
            type: "text",
            placeholder: "筛选工单…",
            "data-testid": "board-search-input",
            value: state.board.query,
            onInput: (ev) => actions.setBoardQuery(ev.target.value)
          })
        ),
        h(
          "button",
          {
            type: "button",
            className: "fd-btn is-primary",
            "data-testid": "new-demand-btn",
            onClick: () => actions.openNewDemand()
          },
          h(Icon, { name: "plus", size: "sm" }),
          " 新建需求"
        )
      ),
      h(
        "div",
        { className: "fd-row-between", "data-testid": "board-filter-bar" },
        h(
          "div",
          { className: "fd-segbar fd-flex-1", role: "group", "aria-label": "工单状态筛选" },
          h(
            "button",
            {
              type: "button",
              className: `fd-seg ${stateFilter === "open" ? "is-active" : ""}`,
              "data-testid": "board-filter-open",
              onClick: () => actions.setBoardStateFilter("open")
            },
            h("span", { className: "fd-seg-full" }, "待派发"),
            h("span", { className: "fd-seg-short" }, "待派"),
            " ",
            renderSegCount(openCount)
          ),
          h(
            "button",
            {
              type: "button",
              className: `fd-seg ${stateFilter === "closed" ? "is-active" : ""}`,
              "data-testid": "board-filter-closed",
              onClick: () => actions.setBoardStateFilter("closed")
            },
            h("span", { className: "fd-seg-full" }, "已关闭"),
            h("span", { className: "fd-seg-short" }, "已关"),
            " ",
            renderSegCount(closedCount)
          ),
          h(
            "button",
            {
              type: "button",
              className: `fd-seg ${stateFilter === "all" ? "is-active" : ""}`,
              "data-testid": "board-filter-all",
              onClick: () => actions.setBoardStateFilter("all")
            },
            "全部 ",
            renderSegCount(allTickets.length)
          )
        ),
        h(
          "button",
          {
            type: "button",
            className: "fd-btn is-sm is-ghost fd-no-shrink",
            "data-testid": "board-refresh-btn",
            disabled: isRefreshing,
            title: "强制刷新当前工作区工单快照",
            onClick: () => actions.refreshSnapshot()
          },
          h(Icon, { name: "refresh", size: "sm" }),
          isRefreshing ? " 刷新中" : " 刷新"
        )
      ),
      h(CoexistenceBanner, { state, actions }),
      h(OnboardingCard, { state, actions }),
      state.board.error ? h(
        "div",
        { className: "fd-callout is-danger", "data-testid": "board-error-callout" },
        h(
          "div",
          { className: "fd-callout-head" },
          h("span", null, "工单快照加载异常"),
          h(
            "button",
            {
              type: "button",
              className: "fd-btn is-xs",
              "data-testid": "board-retry-btn",
              disabled: isRefreshing,
              onClick: () => actions.refreshSnapshot()
            },
            "重试"
          )
        ),
        h("div", null, state.board.error)
      ) : null,
      h(CoordinatorAttentionCards, { state, actions }),
      state.board.loading && allTickets.length === 0 ? renderSkeletonCards() : list.length === 0 ? !state.board.error ? h(
        "section",
        { className: "fd-card fd-empty-state", "data-testid": "board-empty-state" },
        h(Icon, { name: q ? "search" : "layers" }),
        h(
          "div",
          { className: "fd-card-title" },
          stateFilter === "open" && !q && closedCount > 0 ? "暂无未关闭工单" : "暂无匹配工单"
        ),
        h(
          "div",
          { className: "fd-card-sub" },
          stateFilter === "open" && !q && closedCount > 0 ? `当前工作区的 ${closedCount} 张工单均已关闭，可切到「已关闭」查看历史记录或新建需求。` : "点击右上角「新建需求」即可创建工单并派发解决。"
        ),
        stateFilter === "open" && !q && closedCount > 0 ? h(
          "button",
          {
            type: "button",
            className: "fd-btn is-sm fd-mt-4",
            "data-testid": "board-view-closed-btn",
            onClick: () => actions.setBoardStateFilter("closed")
          },
          `查看已关闭 (${closedCount})`
        ) : h(
          "button",
          {
            type: "button",
            className: "fd-btn is-sm fd-mt-4",
            onClick: () => actions.refreshSnapshot()
          },
          h(Icon, { name: "refresh", size: "sm" }),
          " 刷新快照"
        )
      ) : null : h(
        "div",
        { className: "fd-card-grid", "data-testid": "board-card-grid" },
        list.map((t) => {
          const plan = resolveSingleTicketDispatch(ctx, t);
          const runtimeVisual = t.state === "closed" ? null : getTicketRuntimeVisual(t.key, state.workroute);
          const takeover = t.state === "closed" ? null : resolveTakeoverTarget(t.key, state.workroute);
          const trackMeta = plan.trackInfo ? TRACK_META[plan.trackInfo.track] : null;
          const isBusy = Boolean(state.ui.dispatchBusyTickets[t.key]);
          const anomalies = [];
          if (smart) {
            if (plan.decision === "degraded_all_cooled") {
              anomalies.push({ key: "cooled", tone: "danger", text: "全冷却拦截" });
            } else if (plan.hopIndex > 0) {
              anomalies.push({ key: "hop", tone: "warning", text: `切备${plan.hopIndex} · ${plan.selectedAgent}` });
            }
            if (plan.autoEscalateWT) {
              anomalies.push({
                key: "wt",
                tone: "warning",
                text: "WT 避撞",
                title: `检测到 #${plan.collisionTicket} 运行中，自动升格 Worktree 避撞`
              });
            }
          }
          const shownAnomalies = anomalies.slice(0, 2);
          const overflowCount = anomalies.length - shownAnomalies.length;
          return h(
            "article",
            { key: t.key, className: "fd-card", "data-testid": `ticket-card-${t.key}` },
            h(
              "div",
              { className: "fd-card-head" },
              h("span", { className: "fd-key" }, `#${t.key}`),
              runtimeVisual ? h(
                "span",
                { className: `fd-pill is-${runtimeVisual.tone}` },
                h("span", { className: `fd-status-dot is-${runtimeVisual.tone}${runtimeVisual.pulse ? " is-pulse" : ""}` }),
                runtimeVisual.label
              ) : t.state === "closed" ? h("span", { className: "fd-pill is-muted" }, "已关闭") : null
            ),
            smart && trackMeta && plan.roleMatch ? h(
              "div",
              { className: "fd-card-meta", "data-testid": `ticket-smart-meta-${t.key}` },
              h("span", { className: `fd-status-dot is-${trackMeta.tone}` }),
              h(
                "span",
                { className: "fd-card-meta-text", title: `${trackMeta.short} · ${plan.roleMatch.role.name} · ${plan.selectedAgent}` },
                `${trackMeta.short} · ${plan.roleMatch.role.name} · ${plan.selectedAgent}`
              )
            ) : h(
              "div",
              { className: "fd-card-meta" },
              h("span", { className: "fd-status-dot is-info" }),
              h("span", { className: "fd-card-meta-text" }, `纯净直跑 · ${plan.selectedAgent}`)
            ),
            shownAnomalies.length > 0 ? h(
              "div",
              { className: "fd-pills", "data-testid": `ticket-anomalies-${t.key}` },
              ...shownAnomalies.map(
                (a) => h("span", { key: a.key, className: `fd-pill is-${a.tone}`, title: a.title }, a.text)
              ),
              overflowCount > 0 ? h("span", { className: "fd-pill is-muted" }, `+${overflowCount}`) : null
            ) : null,
            h(
              "button",
              {
                type: "button",
                className: "fd-link-title is-card-title",
                title: t.title,
                "data-testid": `ticket-title-${t.key}`,
                onClick: () => actions.openTicketDetail(t.key, "board")
              },
              t.title
            ),
            h(
              "div",
              { className: "fd-card-actions" },
              h(
                "button",
                {
                  type: "button",
                  className: "fd-btn is-sm is-ghost",
                  "data-testid": `ticket-detail-${t.key}`,
                  onClick: () => actions.openTicketDetail(t.key, "board")
                },
                "详情"
              ),
              takeover ? h(
                "button",
                {
                  type: "button",
                  className: "fd-btn is-sm is-flex",
                  "data-testid": `board-takeover-${t.key}`,
                  onClick: () => actions.takeOverTicket(t.key, "board")
                },
                takeover.verb
              ) : [
                h(
                  "button",
                  {
                    key: "quick",
                    type: "button",
                    className: "fd-btn is-sm is-flex",
                    disabled: isBusy,
                    "data-testid": `quick-dispatch-${t.key}`,
                    onClick: () => actions.quickDispatch(t.key)
                  },
                  h(Icon, { name: "play", size: "sm" }),
                  isBusy ? " 派发中…" : smart ? " 自动派发" : " 派发"
                ),
                h(
                  "button",
                  {
                    key: "confirm",
                    type: "button",
                    className: "fd-btn is-sm fd-no-shrink",
                    disabled: isBusy,
                    "data-testid": `confirm-dispatch-${t.key}`,
                    onClick: () => actions.openConfirmDispatch(t.key)
                  },
                  "覆盖"
                )
              ]
            )
          );
        })
      )
    );
  }

  // packages/flowdeck/src/panel/views/MapView.ts
  function renderSegCount2(count) {
    return h(
      "span",
      { className: "fd-seg-count" },
      h("span", { className: "fd-seg-paren" }, "("),
      String(count),
      h("span", { className: "fd-seg-paren" }, ")")
    );
  }
  function classifyChildStatus(ticket, siblingStateByKey) {
    const allBlockers = (ticket.deps || []).filter((d) => d && d !== ticket.key);
    if (ticket.state === "closed") {
      return { kind: "done", openBlockers: [], allBlockers };
    }
    const openBlockers = allBlockers.filter((depKey) => siblingStateByKey.get(depKey) !== "closed");
    if (openBlockers.length > 0) {
      return { kind: "blocked", openBlockers, allBlockers };
    }
    return { kind: "ready", openBlockers: [], allBlockers };
  }
  function renderMapSkeletonCards() {
    return h(
      "div",
      { key: "map-loading", className: "fd-card-grid", "aria-busy": "true", "data-testid": "map-loading-card" },
      [0, 1, 2].map(
        (idx) => h(
          "div",
          { key: `map-skel-${idx}`, className: "fd-skeleton-card" },
          h("span", { className: "fd-skeleton-line", style: { width: "40%" } }),
          h("span", { className: "fd-skeleton-line", style: { width: "90%" } }),
          h("span", { className: "fd-skeleton-line", style: { width: "62%" } })
        )
      )
    );
  }
  function MapView(props) {
    const { state, actions } = props;
    const smart = getEffectiveSmartRouting(state.routing.config, state.workspace.preset);
    const ctx = previewContextFromState(state);
    const mapState = state.map;
    const activeContainers = mapState.containers.filter((c) => c.state !== "closed");
    const archivedContainers = mapState.containers.filter((c) => c.state === "closed");
    const visibleContainers = mapState.archiveMode === "archived" ? archivedContainers : activeContainers;
    const selectedContainer = visibleContainers.find((c) => c.id === mapState.selectedContainerId) || visibleContainers[0] || null;
    const noContainerInCurrentTab = mapState.containers.length > 0 && visibleContainers.length === 0;
    const mapTickets = mapState.containers.length > 0 ? mapState.tickets : mapState.tickets.length > 0 ? mapState.tickets : state.board.tickets;
    const siblingStateByKey = /* @__PURE__ */ new Map();
    for (const t of mapTickets) siblingStateByKey.set(t.key, t.state || "open");
    for (const t of state.board.tickets) {
      if (!siblingStateByKey.has(t.key)) siblingStateByKey.set(t.key, t.state || "open");
    }
    let readyCount = 0;
    let blockedCount = 0;
    let doneCount = 0;
    const statusByKey = /* @__PURE__ */ new Map();
    for (const t of mapTickets) {
      const info = classifyChildStatus(t, siblingStateByKey);
      statusByKey.set(t.key, info);
      if (info.kind === "done") doneCount += 1;
      else if (info.kind === "blocked") blockedCount += 1;
      else readyCount += 1;
    }
    const openTickets = mapTickets.filter((t) => t.state !== "closed");
    const preview = openTickets.length > 0 ? precomputeMapOrchestration(ctx, openTickets, mapState.overrides) : null;
    const statusFilter = mapState.statusFilter || "all";
    const filteredTickets = mapTickets.filter((t) => {
      if (statusFilter === "all") return true;
      const st = statusByKey.get(t.key);
      return st?.kind === statusFilter;
    });
    const waveNumbers = Array.from(new Set(filteredTickets.map((t) => t.wave || 1))).sort((a, b) => a - b);
    const totalWaves = Math.max(
      1,
      new Set(mapTickets.map((t) => t.wave || 1)).size || preview?.metrics.waveCount || 1
    );
    const donePct = mapTickets.length > 0 ? Math.round(doneCount / mapTickets.length * 100) : 0;
    const isSpec = mapState.mapKind === "spec";
    const isArchived = mapState.mapState === "closed";
    const kindLabel = isSpec ? "规格" : "Map";
    const canOrchestrate = !isArchived && openTickets.length > 0;
    const orchDisabledReason = isArchived ? "当前容器已归档，无法发起新编排" : mapTickets.length > 0 && openTickets.length === 0 ? `当前容器全部 ${mapTickets.length} 张子票均已关闭，无可编排工单` : mapTickets.length === 0 ? "暂无可编排子票" : null;
    const renderTicketCard = (t) => {
      const plan = resolveSingleTicketDispatch(ctx, t);
      const runtimeVisual = t.state === "closed" ? null : getTicketRuntimeVisual(t.key, state.workroute);
      const takeover = t.state === "closed" ? null : resolveTakeoverTarget(t.key, state.workroute);
      const stInfo = statusByKey.get(t.key) || { kind: "ready", openBlockers: [], allBlockers: [] };
      const trackMeta = plan.trackInfo ? TRACK_META[plan.trackInfo.track] : null;
      const isBusy = Boolean(state.ui.dispatchBusyTickets[t.key]);
      const subText = smart && trackMeta && plan.roleMatch ? `${trackMeta.short} · ${plan.roleMatch.role.name} · ${plan.selectedAgent}` : `默认 · ${plan.selectedAgent}`;
      const statusBadge = runtimeVisual ? h(
        "span",
        { className: `fd-pill is-${runtimeVisual.tone}` },
        h("span", { className: `fd-status-dot is-${runtimeVisual.tone}${runtimeVisual.pulse ? " is-pulse" : ""}` }),
        runtimeVisual.label
      ) : stInfo.kind === "done" ? h("span", { className: "fd-pill is-muted" }, "已完成") : stInfo.kind === "blocked" ? h("span", { className: "fd-pill is-warning" }, "已阻塞") : h("span", { className: "fd-pill is-success" }, "可开始");
      const anomalies = [];
      if (smart && t.state !== "closed") {
        if (plan.decision === "degraded_all_cooled") {
          anomalies.push({ key: "cooled", tone: "danger", text: "全冷却拦截" });
        } else if (plan.hopIndex > 0) {
          anomalies.push({ key: "hop", tone: "warning", text: `切备${plan.hopIndex} · ${plan.selectedAgent}` });
        }
        if (plan.autoEscalateWT) {
          anomalies.push({
            key: "wt",
            tone: "warning",
            text: "WT 避撞",
            title: `检测到 #${plan.collisionTicket} 运行中，自动升格 Worktree 避撞`
          });
        }
      }
      const shownAnomalies = anomalies.slice(0, 2);
      const overflowCount = anomalies.length - shownAnomalies.length;
      return h(
        "article",
        { key: t.key, className: "fd-card", "data-testid": `map-ticket-${t.key}` },
        h(
          "div",
          { className: "fd-card-head" },
          h("span", { className: "fd-key" }, `#${t.key}`),
          h(
            "div",
            { className: "fd-row fd-no-shrink" },
            statusBadge,
            h("span", { className: "fd-pill is-muted" }, `W${t.wave || 1}`)
          )
        ),
        h(
          "div",
          { className: "fd-card-meta" },
          h("span", { className: `fd-status-dot is-${smart && trackMeta ? trackMeta.tone : "info"}` }),
          h("span", { className: "fd-card-meta-text", title: subText }, subText)
        ),
        shownAnomalies.length > 0 || stInfo.allBlockers.length > 0 ? h(
          "div",
          { className: "fd-pills" },
          ...shownAnomalies.map(
            (a) => h("span", { key: a.key, className: `fd-pill is-${a.tone}`, title: a.title }, a.text)
          ),
          overflowCount > 0 ? h("span", { className: "fd-pill is-muted" }, `+${overflowCount}`) : null,
          ...stInfo.allBlockers.map((depKey) => {
            const depClosed = siblingStateByKey.get(depKey) === "closed";
            return h(
              "button",
              {
                key: `dep-${depKey}`,
                type: "button",
                className: `fd-btn is-xs ${depClosed ? "is-ghost" : ""}`,
                "data-testid": `map-blocker-${t.key}-${depKey}`,
                title: depClosed ? `前置 #${depKey} 已完成，点击查看` : `被 #${depKey} 阻塞，点击查看`,
                onClick: () => actions.openTicketDetail(depKey, "map-v2")
              },
              depClosed ? `前置 #${depKey} ✓` : `阻塞于 #${depKey}`
            );
          })
        ) : null,
        h(
          "button",
          {
            type: "button",
            className: "fd-link-title is-card-title",
            title: t.title,
            "data-testid": `map-ticket-title-${t.key}`,
            onClick: () => actions.openTicketDetail(t.key, "map-v2")
          },
          t.title
        ),
        h(
          "div",
          { className: "fd-card-actions" },
          h(
            "button",
            {
              type: "button",
              className: "fd-btn is-sm is-ghost",
              "data-testid": `map-ticket-detail-${t.key}`,
              onClick: () => actions.openTicketDetail(t.key, "map-v2")
            },
            "详情"
          ),
          takeover ? h(
            "button",
            {
              type: "button",
              className: "fd-btn is-sm is-flex",
              "data-testid": `map-takeover-${t.key}`,
              onClick: () => actions.takeOverTicket(t.key, "map-v2")
            },
            takeover.verb
          ) : h(
            "button",
            {
              type: "button",
              className: "fd-btn is-sm is-flex",
              disabled: isBusy,
              "data-testid": `map-dispatch-${t.key}`,
              onClick: () => actions.openConfirmDispatch(t.key)
            },
            isBusy ? "派发中…" : "单票派发"
          )
        )
      );
    };
    return h(
      Fragment,
      null,
      mapState.containers.length > 0 ? h(
        "section",
        { className: "fd-card", "data-testid": "map-v2-selector-bar" },
        h(
          "div",
          { className: "fd-row-between" },
          h(
            "div",
            { className: "fd-segbar fd-flex-1", role: "group", "aria-label": "容器归档视图切换" },
            h(
              "button",
              {
                type: "button",
                className: `fd-seg ${mapState.archiveMode === "active" ? "is-active" : ""}`,
                "data-testid": "map-v2-tab-active",
                onClick: () => actions.setMapArchiveMode("active")
              },
              "进行中 ",
              renderSegCount2(activeContainers.length)
            ),
            h(
              "button",
              {
                type: "button",
                className: `fd-seg ${mapState.archiveMode === "archived" ? "is-active" : ""}`,
                "data-testid": "map-v2-tab-archived",
                onClick: () => actions.setMapArchiveMode("archived")
              },
              "已归档 ",
              renderSegCount2(archivedContainers.length)
            )
          ),
          h(
            "button",
            {
              type: "button",
              className: "fd-btn is-sm is-ghost fd-no-shrink",
              "data-testid": "map-refresh-btn",
              disabled: mapState.loading || mapState.syncingLive,
              title: "重新拉取当前地图/规格的实时子票",
              onClick: () => actions.refreshMapDetail()
            },
            h(Icon, { name: "refresh", size: "sm" }),
            mapState.loading || mapState.syncingLive ? " 同步中" : " 刷新"
          )
        ),
        h(
          "select",
          {
            className: "fd-select",
            "data-testid": "map-v2-selector",
            "aria-label": "选择探索地图或规格容器",
            value: selectedContainer?.id || "",
            disabled: visibleContainers.length === 0,
            onChange: (ev) => actions.selectMapContainer(ev.target.value)
          },
          visibleContainers.length === 0 ? h(
            "option",
            { value: "" },
            mapState.archiveMode === "archived" ? "暂无已归档的地图/规格" : "暂无进行中的地图/规格"
          ) : visibleContainers.map((c) => {
            const tag = c.kind === "spec" ? "规格" : "地图";
            const ref = c.effortId ? `#${c.effortId}/${c.key}` : `#${c.key}`;
            return h("option", { key: c.id, value: c.id }, `[${tag}] ${ref} ${c.title}`);
          })
        )
      ) : null,
      noContainerInCurrentTab ? h(
        "section",
        { className: "fd-card fd-empty-state", "data-testid": "map-empty-state" },
        h(Icon, { name: "layers" }),
        h(
          "div",
          { className: "fd-card-title" },
          mapState.archiveMode === "active" ? "暂无进行中的地图 / 规格" : "暂无已归档的地图 / 规格"
        ),
        h(
          "div",
          { className: "fd-card-sub" },
          mapState.archiveMode === "active" && archivedContainers.length > 0 ? `当前工作区的 ${archivedContainers.length} 个地图/规格均已归档，可切到「已归档」查看历史规划，或新建需求开启新地图。` : "可在上方切换视图或点击「新建需求」开始规划。"
        ),
        h(
          "div",
          { className: "fd-wrap fd-mt-4" },
          mapState.archiveMode === "active" && archivedContainers.length > 0 ? h(
            "button",
            {
              type: "button",
              className: "fd-btn is-sm",
              "data-testid": "map-view-archived-btn",
              onClick: () => actions.setMapArchiveMode("archived")
            },
            `查看已归档 (${archivedContainers.length})`
          ) : null,
          h(
            "button",
            {
              type: "button",
              className: "fd-btn is-sm is-primary",
              onClick: () => actions.openNewDemand()
            },
            h(Icon, { name: "plus", size: "sm" }),
            " 新建需求"
          )
        )
      ) : [
        h(
          "section",
          { key: "map-profile-header", className: "fd-card", "data-testid": "map-profile-header" },
          h(
            "div",
            { className: "fd-row-between" },
            h(
              "div",
              { className: "fd-row" },
              h(
                "span",
                { className: `fd-pill is-${isSpec ? "purple" : "info"}` },
                mapState.mapKey ? `${kindLabel} #${mapState.mapKey}` : "Map 规划"
              ),
              isArchived ? h("span", { className: "fd-pill is-muted" }, "已归档") : null,
              mapState.syncingLive ? h("span", { className: "fd-muted" }, "同步实时子票…") : null
            ),
            h(
              "span",
              { className: "fd-pill is-info" },
              `${mapTickets.length} 张子票 · ${totalWaves} 波次`
            )
          ),
          h("div", { className: "fd-card-title fd-ws-normal" }, mapState.mapTitle || "当前工作区规划地图"),
          mapTickets.length > 0 ? h(
            Fragment,
            null,
            h(
              "div",
              { className: "fd-progress-track", title: `完成进度 ${doneCount}/${mapTickets.length} (${donePct}%)` },
              h("div", { className: "fd-progress-fill", style: { width: `${donePct}%` } })
            ),
            h(
              "div",
              { className: "fd-segbar", role: "group", "aria-label": "子票状态筛选", "data-testid": "map-status-filters" },
              h(
                "button",
                {
                  type: "button",
                  className: `fd-seg ${statusFilter === "all" ? "is-active" : ""}`,
                  "data-testid": "map-filter-all",
                  onClick: () => actions.setMapStatusFilter("all")
                },
                "全部 ",
                renderSegCount2(mapTickets.length)
              ),
              h(
                "button",
                {
                  type: "button",
                  className: `fd-seg ${statusFilter === "ready" ? "is-active" : ""}`,
                  "data-testid": "map-filter-ready",
                  onClick: () => actions.setMapStatusFilter("ready")
                },
                h("span", { className: "fd-seg-full" }, "可开始"),
                h("span", { className: "fd-seg-short" }, "可开"),
                " ",
                renderSegCount2(readyCount)
              ),
              h(
                "button",
                {
                  type: "button",
                  className: `fd-seg ${statusFilter === "blocked" ? "is-active" : ""}`,
                  "data-testid": "map-filter-blocked",
                  onClick: () => actions.setMapStatusFilter("blocked")
                },
                h("span", { className: "fd-seg-full" }, "已阻塞"),
                h("span", { className: "fd-seg-short" }, "阻塞"),
                " ",
                renderSegCount2(blockedCount)
              ),
              h(
                "button",
                {
                  type: "button",
                  className: `fd-seg ${statusFilter === "done" ? "is-active" : ""}`,
                  "data-testid": "map-filter-done",
                  onClick: () => actions.setMapStatusFilter("done")
                },
                h("span", { className: "fd-seg-full" }, "已完成"),
                h("span", { className: "fd-seg-short" }, "完成"),
                " ",
                renderSegCount2(doneCount)
              )
            )
          ) : null,
          smart && preview ? h(
            "div",
            { className: "fd-pills", "data-testid": "map-metrics-pills" },
            h("span", { className: "fd-pill is-success" }, `0 路由 MCP · 省 ${preview.metrics.savedPct}% 领队 Token`),
            preview.metrics.cooldownAvoidCount > 0 ? h("span", { className: "fd-pill is-warning" }, `冷却避险 ${preview.metrics.cooldownAvoidCount}`) : null,
            preview.metrics.spilloverCount > 0 ? h("span", { className: "fd-pill is-warning" }, `并发溢出 ${preview.metrics.spilloverCount}`) : null,
            preview.metrics.conflictEscalateCount > 0 ? h("span", { className: "fd-pill is-purple" }, `写冲突升格 WT ${preview.metrics.conflictEscalateCount}`) : null
          ) : !smart ? h("div", { className: "fd-card-sub" }, "智能路由已关闭：将以单 Agent 默认配置发起标准 Map 编排。") : null,
          h(
            "div",
            { className: "fd-row" },
            h(
              "button",
              {
                type: "button",
                className: "fd-btn is-primary is-flex is-md",
                "data-testid": "open-map-orch-btn",
                disabled: !canOrchestrate,
                title: orchDisabledReason || void 0,
                onClick: () => actions.openMapOrchestration()
              },
              h(Icon, { name: "zap", size: "sm" }),
              smart ? " 一键自动分配编排预览" : " 发起 Map 编排"
            ),
            mapState.mapKey ? h(
              "button",
              {
                type: "button",
                className: "fd-btn is-md fd-no-shrink",
                "data-testid": "map-v2-open-archive-btn",
                onClick: () => actions.openTicketDetail(mapState.mapKey, "map-v2")
              },
              "档案"
            ) : null,
            mapState.mapUrl ? h(
              "button",
              {
                type: "button",
                className: "fd-btn is-md is-ghost fd-no-shrink",
                "data-testid": "map-v2-copy-url-btn",
                title: mapState.mapUrl,
                onClick: () => actions.copyText(mapState.mapUrl, "地图链接")
              },
              h(Icon, { name: "externalLink", size: "sm" })
            ) : null
          ),
          !canOrchestrate && orchDisabledReason ? h("div", { className: "fd-muted", "data-testid": "map-orch-disabled-reason" }, orchDisabledReason) : null
        ),
        mapState.error ? h(
          "div",
          { key: "map-error", className: "fd-callout is-danger", "data-testid": "map-v2-error" },
          h(
            "div",
            { className: "fd-callout-head" },
            h("span", null, `子票同步异常：${mapState.error}`),
            h(
              "button",
              {
                type: "button",
                className: "fd-btn is-xs",
                "data-testid": "map-v2-retry-btn",
                onClick: () => actions.refreshMapDetail()
              },
              "重试"
            )
          )
        ) : null,
        mapState.loading && mapTickets.length === 0 ? renderMapSkeletonCards() : filteredTickets.length === 0 ? !mapState.error ? h(
          "section",
          { key: "map-empty", className: "fd-card fd-empty-state", "data-testid": "map-empty-state" },
          h(Icon, { name: "layers" }),
          h(
            "div",
            { className: "fd-card-title" },
            mapTickets.length === 0 ? "该容器暂无关联子票" : "当前筛选条件下无匹配子票"
          ),
          h(
            "div",
            { className: "fd-card-sub" },
            mapTickets.length === 0 ? "可在上方下拉框切换其他地图/规格，或点击「刷新」从远端同步子票。" : "可切回「全部」查看该容器的完整子票列表。"
          ),
          mapTickets.length > 0 && statusFilter !== "all" ? h(
            "button",
            {
              type: "button",
              className: "fd-btn is-sm fd-mt-4",
              onClick: () => actions.setMapStatusFilter("all")
            },
            "查看全部子票"
          ) : mapState.containers.length === 0 ? h(
            "button",
            {
              type: "button",
              className: "fd-btn is-sm fd-mt-4",
              "data-testid": "map-refresh-btn",
              disabled: mapState.loading || mapState.syncingLive,
              onClick: () => actions.refreshMapDetail()
            },
            h(Icon, { name: "refresh", size: "sm" }),
            mapState.loading || mapState.syncingLive ? " 同步中" : " 刷新"
          ) : null
        ) : null : waveNumbers.length > 1 ? waveNumbers.map((wn) => {
          const waveItems = filteredTickets.filter((t) => (t.wave || 1) === wn);
          return h(
            "section",
            { key: `wave-${wn}`, className: "fd-wave-group", "data-testid": `map-wave-group-${wn}` },
            h(
              "div",
              { className: "fd-wave-heading" },
              h("span", null, `波次 W${wn}`),
              h("span", null, `${waveItems.length} 张子票`)
            ),
            h(
              "div",
              { className: "fd-card-grid", "data-testid": `map-wave-grid-${wn}` },
              ...waveItems.map(renderTicketCard)
            )
          );
        }) : h(
          "div",
          { key: "map-grid", className: "fd-card-grid", "data-testid": "map-card-grid" },
          ...filteredTickets.map(renderTicketCard)
        )
      ]
    );
  }

  // packages/flowdeck/src/panel/components/WaterlineCooldownPanel.ts
  function WaterlineCooldownPanel(props) {
    const { prefix, state, actions } = props;
    const { config, concurrency, cooldowns, manualBreakOpen, manualBreakForm, catalog } = state.routing;
    const now = state.ui.now;
    const activeCooldowns = cooldowns.filter((c) => c.expiresAt === null || c.expiresAt > now);
    const agentsMap = getAgentDescriptors(catalog);
    const agentList = Object.values(agentsMap);
    const waterlineIds = ["claude", "antigravity", "codex", "dsh"].filter((id) => Boolean(agentsMap[id]));
    return h(
      Fragment,
      null,
      h(
        "div",
        { className: "fd-card", "data-testid": `${prefix}-waterline-card` },
        h(
          "div",
          { className: "fd-row-between" },
          h("span", { className: "fd-card-title" }, "跨工作区并发水位"),
          h("span", { className: "fd-muted" }, "working+starting / cap")
        ),
        waterlineIds.map((id) => {
          const load = getAgentLoad({ config, concurrency }, id);
          const pct = load.cap ? Math.min(100, Math.round(load.active / load.cap * 100)) : Math.min(100, load.active * 25);
          const isAgentCooled = activeCooldowns.some((c) => c.key === `agent:${id}`);
          const barClass = isAgentCooled ? "is-danger" : load.isFull ? "is-full" : "is-success";
          return h(
            "div",
            { key: id, className: "fd-waterline-row" },
            h(
              "div",
              { className: "fd-row-between" },
              h(
                "span",
                { className: "fd-row fd-gap-4" },
                h("strong", { className: "fd-mono fd-fs-115" }, id),
                isAgentCooled ? h("span", { className: "fd-pill is-danger" }, "整冷却") : load.isFull ? h("span", { className: "fd-pill is-warning" }, "满载溢出") : null
              ),
              h(
                "span",
                { className: "fd-row fd-gap-4" },
                h("span", { className: "fd-mono fd-fs-11" }, `${load.active}/${load.cap ?? "∞"}`),
                h(
                  "button",
                  {
                    type: "button",
                    className: "fd-btn is-sm",
                    "data-testid": `${prefix}-dec-${id}`,
                    title: "减少活跃",
                    onClick: () => actions.adjustConcurrencyPreview(id, -1)
                  },
                  "−"
                ),
                h(
                  "button",
                  {
                    type: "button",
                    className: "fd-btn is-sm",
                    "data-testid": `${prefix}-inc-${id}`,
                    title: "增加活跃",
                    onClick: () => actions.adjustConcurrencyPreview(id, 1)
                  },
                  "+"
                )
              )
            ),
            h(
              "div",
              { className: "fd-meter" },
              h("div", { className: `fd-meter-fill ${barClass}`, style: { width: `${pct}%` } })
            ),
            load.waiting > 0 ? h(
              "div",
              { className: "fd-muted" },
              `waiting: ${load.waiting} (${config.routing.concurrency.countWaitingAsActive ? "已计入" : "不计入水位"})`
            ) : null
          );
        }),
        state.workspace.omittedHostIds.length > 0 ? h(
          "div",
          { className: "fd-muted" },
          "已排除远端：",
          h("span", { className: "fd-code-chip" }, state.workspace.omittedHostIds.join(", ")),
          "（零 WSL 唤醒）"
        ) : null
      ),
      h(
        "div",
        {
          className: "fd-card",
          id: prefix === "env" ? "routing-cooldowns-anchor" : void 0,
          "data-testid": `${prefix}-cooldown-card`
        },
        h(
          "div",
          { className: "fd-row-between" },
          h("span", { className: "fd-card-title" }, "双粒度冷却与防误触熔断"),
          h(
            "button",
            {
              type: "button",
              className: "fd-btn is-sm is-danger-outline",
              "data-testid": `${prefix}-open-break-btn`,
              onClick: () => actions.toggleManualBreak()
            },
            manualBreakOpen ? "收起" : "+ 手动熔断"
          )
        ),
        manualBreakOpen ? h(
          "div",
          { className: "fd-callout is-danger", "data-testid": `${prefix}-manual-break-form` },
          h("div", { className: "fd-callout-head" }, h("span", null, "两步防误触熔断确认")),
          h(
            "div",
            { className: "fd-grid-2" },
            h(
              "div",
              { className: "fd-field" },
              h("label", { className: "fd-label" }, "目标 Agent"),
              h(
                "select",
                {
                  className: "fd-select",
                  "data-testid": `${prefix}-break-agent`,
                  value: manualBreakForm.agent,
                  onChange: (ev) => actions.setManualBreakField("agent", ev.target.value)
                },
                agentList.map((a) => h("option", { key: a.id, value: a.id }, a.name))
              )
            ),
            h(
              "div",
              { className: "fd-field" },
              h("label", { className: "fd-label" }, "冷却粒度"),
              h(
                "select",
                {
                  className: "fd-select",
                  "data-testid": `${prefix}-break-scope`,
                  value: manualBreakForm.scope,
                  onChange: (ev) => actions.setManualBreakField("scope", ev.target.value)
                },
                h("option", { value: "agent" }, "整 Agent (全模型)"),
                h("option", { value: "model" }, "单模型 (仅该模型)")
              )
            )
          ),
          manualBreakForm.scope === "model" ? h(
            "div",
            { className: "fd-field" },
            h("label", { className: "fd-label" }, "目标模型"),
            h(
              "select",
              {
                className: "fd-select",
                "data-testid": `${prefix}-break-model`,
                value: manualBreakForm.model,
                onChange: (ev) => actions.setManualBreakField("model", ev.target.value)
              },
              (agentsMap[manualBreakForm.agent]?.models || ["auto"]).map(
                (m) => h("option", { key: m, value: m }, m)
              )
            )
          ) : null,
          h(
            "div",
            { className: "fd-field" },
            h("label", { className: "fd-label" }, "熔断时长"),
            h(
              "select",
              {
                className: "fd-select",
                "data-testid": `${prefix}-break-duration`,
                value: String(manualBreakForm.durationMin),
                onChange: (ev) => actions.setManualBreakField("durationMin", Number(ev.target.value))
              },
              h("option", { value: "15" }, "15 分钟"),
              h("option", { value: "30" }, "30 分钟"),
              h("option", { value: "60" }, "60 分钟"),
              h("option", { value: "0" }, "直至手动恢复")
            )
          ),
          h(
            "div",
            { className: "fd-row" },
            h(
              "button",
              { type: "button", className: "fd-btn is-sm is-flex", onClick: () => actions.toggleManualBreak() },
              "取消"
            ),
            h(
              "button",
              {
                type: "button",
                className: "fd-btn is-sm is-danger is-flex",
                "data-testid": `${prefix}-confirm-break-btn`,
                onClick: () => actions.confirmManualBreak()
              },
              "确认熔断"
            )
          )
        ) : null,
        activeCooldowns.length === 0 ? h(
          "div",
          { className: "fd-muted" },
          "当前无活跃冷却；被动探针仅在 Structured Chat 确认限流/额度错误时静默记冷却（不弹重复桌面窗）。"
        ) : activeCooldowns.map(
          (c) => h(
            "div",
            {
              key: c.key,
              className: `fd-callout is-${c.scope === "agent" ? "danger" : "warning"}`,
              "data-testid": `${prefix}-cd-${c.key}`
            },
            h(
              "div",
              { className: "fd-row-between" },
              h(
                "span",
                { className: "fd-wrap" },
                h(
                  "span",
                  { className: `fd-pill is-${c.scope === "agent" ? "danger" : "warning"}` },
                  c.scope === "agent" ? "整 Agent 冷却" : "单模型冷却"
                ),
                h("strong", { className: "fd-mono" }, c.scope === "agent" ? c.agent : `${c.agent}/${c.model}`)
              ),
              h(
                "span",
                { className: "fd-mono fd-fw-700", "data-countdown-key": c.key },
                formatRemaining(c.expiresAt, now)
              )
            ),
            h("div", null, c.message || c.reasonKind),
            h(
              "div",
              { className: "fd-row-between" },
              h("span", { className: "fd-muted" }, c.scope === "agent" ? "覆盖全部模型" : "同 Agent 其他模型仍可用"),
              h(
                "button",
                {
                  type: "button",
                  className: "fd-btn is-sm",
                  "data-testid": `${prefix}-recover-${c.key}`,
                  onClick: () => actions.recoverCooldown(c.key)
                },
                "立即恢复"
              )
            )
          )
        )
      )
    );
  }

  // packages/flowdeck/src/panel/components/CodeHygieneStrip.ts
  function CodeHygieneStrip(props) {
    const { state, actions } = props;
    const effectiveEnabled = getEffectiveLeanCoding(state.routing.config, state.workspace.preset);
    if (!effectiveEnabled) return null;
    const { level } = resolveEffectiveLeanCodingLevel(state.routing.config, state.workspace.preset);
    const display = formatCodeHygieneDisplay({
      effectiveEnabled,
      effectiveLevel: level,
      snapshot: state.workroute.hygieneSnapshot,
      bandBridgeEnabled: Boolean(state.routing.config.leanCoding?.bandBridge),
      hostKind: state.workspace.hostKind,
      omittedHostIds: state.workspace.omittedHostIds
    });
    if (!display.mounted) return null;
    const expanded = state.workroute.hygieneExpanded;
    const isUnobserved = display.coverageState === "unobserved";
    return h(
      "section",
      {
        className: `fd-hygiene-card ${isUnobserved ? "is-unobserved" : ""}`,
        "data-testid": "wr-code-hygiene-strip",
        "data-lean-coding-dom": "true",
        "data-coverage": display.coverageState
      },
      h(
        "div",
        { className: "fd-hygiene-head" },
        h(
          "div",
          { className: "fd-hygiene-chips", "data-testid": "hygiene-collapsed-summary" },
          h(
            "span",
            { className: "fd-hchip is-level", "data-testid": "hygiene-chip-level" },
            `精简: ${display.level}`
          ),
          h(
            "span",
            { className: `fd-hchip is-${display.reuseTone}`, "data-testid": "hygiene-chip-reuse" },
            `复用 ${display.reuseDisplay}`
          ),
          h(
            "span",
            { className: `fd-hchip is-${display.testsTone}`, "data-testid": "hygiene-chip-tests" },
            display.testsChipText
          ),
          display.showCallersWarningPill ? h(
            "span",
            { className: "fd-hchip is-warning", "data-testid": "hygiene-chip-callers" },
            h(Icon, { name: "alertTriangle", size: "sm" }),
            ` 悬空 ${display.callersOpenCount}`
          ) : null,
          h(
            "span",
            { className: "fd-hchip is-muted", "data-testid": "hygiene-chip-debt" },
            display.debtChipText
          )
        ),
        h(
          "button",
          {
            type: "button",
            className: "fd-btn is-xs is-ghost",
            "data-testid": "toggle-hygiene-strip-btn",
            title: expanded ? "收起代码卫生快照" : "展开代码卫生快照",
            onClick: () => actions.toggleHygieneStrip()
          },
          h(Icon, { name: expanded ? "chevronUp" : "chevronDown", size: "sm" })
        )
      ),
      expanded ? [
        h("div", { key: "div", className: "fd-divider" }),
        h(
          "div",
          { key: "cov", className: "fd-row-between fd-align-start" },
          h(
            "span",
            {
              className: `fd-pill is-wrap is-${display.coverageTone} fd-flex-1`,
              "data-testid": "hygiene-coverage-badge"
            },
            `Observation Coverage: ${display.coverageBadge}`
          ),
          h(
            "button",
            {
              type: "button",
              className: "fd-btn is-xs fd-no-shrink",
              "data-testid": "hygiene-refresh-btn",
              disabled: state.workroute.hygieneLoading,
              title: "绕过 15s TTL 手动刷新本机 Git 代码卫生快照",
              onClick: () => actions.refreshHygiene()
            },
            h(Icon, { name: "refresh", size: "sm" }),
            state.workroute.hygieneLoading ? " 刷新中" : " 刷新"
          )
        ),
        display.coverageReasons.length > 0 ? h(
          "div",
          { key: "reasons", className: "fd-muted", "data-testid": "hygiene-coverage-reasons" },
          display.coverageReasons.join(" · ")
        ) : null,
        display.remoteBannerText ? h(
          "div",
          { key: "remote", className: "fd-callout is-warning", "data-testid": "hygiene-unobserved-banner" },
          h(
            "div",
            { className: "fd-row fd-gap-4" },
            h(Icon, { name: "alertTriangle", size: "sm" }),
            h("strong", null, display.remoteBannerText)
          ),
          h(
            "div",
            null,
            "所有未观测指标均诚实降级为 ",
            h("span", { className: "fd-code-chip" }, "—"),
            "，不展示虚假零值或通过状态。"
          )
        ) : null,
        // 1. reuse_pct
        h(
          "div",
          { key: "reuse", className: "fd-hygiene-section", "data-testid": "hygiene-reuse-box" },
          h(
            "div",
            { className: "fd-row-between" },
            h("span", { className: "fd-label" }, "reuse_pct（符号复用率）"),
            h("strong", { className: "fd-mono", "data-testid": "hygiene-reuse-value" }, display.reuseDisplay)
          ),
          display.reusePct !== null ? h(
            "div",
            { className: "fd-meter" },
            h("div", {
              className: `fd-meter-fill is-${display.reuseTone}`,
              style: { width: `${Math.min(100, Math.max(0, display.reusePct))}%` }
            })
          ) : null,
          h("div", { className: "fd-muted", "data-testid": "hygiene-reuse-note" }, display.reuseNote)
        ),
        // 2. tests
        h(
          "div",
          { key: "tests", className: "fd-hygiene-section", "data-testid": "hygiene-tests-box" },
          h(
            "div",
            { className: "fd-row-between" },
            h("span", { className: "fd-label" }, "tests（编辑后测试状态）"),
            h(
              "span",
              { className: `fd-pill is-${display.testsTone}`, "data-testid": "hygiene-tests-value" },
              display.testsChipText
            )
          ),
          h("div", { className: "fd-muted", "data-testid": "hygiene-tests-note" }, display.testsNote)
        ),
        // 3. callers_open
        h(
          "div",
          { key: "callers", className: "fd-hygiene-section", "data-testid": "hygiene-callers-box" },
          h(
            "div",
            { className: "fd-row-between" },
            h("span", { className: "fd-label" }, "callers_open（悬空调用点）"),
            h("strong", { className: "fd-mono", "data-testid": "hygiene-callers-count" }, display.callersDisplay)
          ),
          display.callersLocations.length > 0 ? display.callersLocations.map((loc, idx) => {
            const fileLine = `${loc.file}:${loc.line}`;
            return h(
              "button",
              {
                key: `${fileLine}-${loc.symbol}-${idx}`,
                type: "button",
                className: "fd-caller-btn",
                "data-testid": `hygiene-caller-${idx}`,
                title: `点击复制 ${fileLine}`,
                onClick: () => actions.copyText(fileLine, fileLine)
              },
              h(
                "span",
                { className: "fd-caller-meta" },
                h("span", { className: "fd-caller-path" }, fileLine),
                h("span", { className: "fd-muted fd-ellipsis" }, `${loc.symbol}()`)
              ),
              h(Icon, { name: "copy", size: "sm" })
            );
          }) : h(
            "div",
            { className: "fd-muted", "data-testid": "hygiene-callers-empty" },
            isUnobserved ? "—（未观测，跳过本地扫描）" : "当前无悬空调用点"
          )
        ),
        // 4. shortcut: debt
        h(
          "div",
          { key: "debt", className: "fd-hygiene-section", "data-testid": "hygiene-debt-box" },
          h(
            "div",
            { className: "fd-row-between" },
            h("span", { className: "fd-label" }, "shortcut: 技术债"),
            !isUnobserved ? h(
              "button",
              {
                type: "button",
                className: "fd-btn is-xs",
                "data-testid": "hygiene-run-debt-skill-btn",
                onClick: () => actions.runQuickSkill("ponytail-debt")
              },
              "/ponytail-debt"
            ) : null
          ),
          h(
            "div",
            { className: "fd-mono fd-fs-11 fd-fw-700", "data-testid": "hygiene-debt-summary" },
            display.debtSummary
          )
        ),
        // 5. Conditional 1-row Read-Only External Band Bridge
        display.bandBridge ? h(
          "div",
          { key: "band", className: "fd-band-box", "data-testid": "band-bridge-summary" },
          h(
            "div",
            { className: "fd-wrap" },
            h(
              "span",
              { className: "fd-pill is-wrap is-info", "data-testid": "band-bridge-readonly-label" },
              display.bandBridge.sourceLabelZh
            )
          ),
          h(
            "div",
            { className: "fd-muted fd-fs-105", "data-testid": "band-bridge-en-label" },
            display.bandBridge.sourceLabelEn
          ),
          h(
            "div",
            { className: "fd-wrap fd-row-between" },
            h(
              "span",
              { className: "fd-band-metrics", "data-testid": "band-bridge-metrics" },
              display.bandBridge.metricsLine
            ),
            display.bandBridge.boardHtmlPath ? h(
              "button",
              {
                type: "button",
                className: "fd-btn is-xs",
                "data-testid": "copy-band-board-btn",
                onClick: () => actions.copyText(display.bandBridge.boardHtmlPath, "board.html 路径")
              },
              h(Icon, { name: "copy", size: "sm" }),
              " 复制 board.html 路径"
            ) : null
          ),
          h(
            "div",
            { className: "fd-muted", "data-testid": "band-bridge-caveat" },
            `${display.bandBridge.twelveWeekText} · ${display.bandBridge.caveat}`
          )
        ) : null
      ] : null
    );
  }

  // packages/flowdeck/src/panel/views/WorkRouteView.ts
  function renderSkeletonCards2() {
    return h(
      "div",
      { className: "fd-card-grid", "aria-busy": "true", "data-testid": "wr-loading-skeleton" },
      [0, 1, 2].map(
        (idx) => h(
          "div",
          { key: `wr-skel-${idx}`, className: "fd-skeleton-card" },
          h("span", { className: "fd-skeleton-line", style: { width: "38%" } }),
          h("span", { className: "fd-skeleton-line", style: { width: "86%" } }),
          h("span", { className: "fd-skeleton-line", style: { width: "58%" } })
        )
      )
    );
  }
  function renderInlineDangerConfirm(req, busy, actions) {
    const confirmLabel = req.kind === "stop-worker" ? "确认停机" : "确认清理";
    return h(
      "div",
      {
        className: "fd-callout is-danger",
        role: "alertdialog",
        "aria-label": req.title,
        "data-testid": "wr-confirm-danger-dialog"
      },
      h("div", { className: "fd-callout-head" }, h("span", null, req.title)),
      h("div", null, req.detail),
      h(
        "div",
        { className: "fd-row" },
        h(
          "button",
          {
            type: "button",
            className: "fd-btn is-sm is-ghost",
            disabled: busy,
            "data-testid": "wr-confirm-danger-cancel",
            onClick: () => actions.cancelConfirmDanger()
          },
          "取消"
        ),
        h(
          "button",
          {
            type: "button",
            className: "fd-btn is-sm is-danger",
            disabled: busy,
            "data-testid": "wr-confirm-danger-submit",
            onClick: () => actions.confirmPendingDanger()
          },
          busy ? "处理中…" : confirmLabel
        )
      )
    );
  }
  function WorkRouteView(props) {
    const { state, summary, actions } = props;
    const wr = state.workroute;
    const smart = getEffectiveSmartRouting(state.routing.config, state.workspace.preset);
    const now = state.ui.now;
    const activeCooldowns = state.routing.cooldowns.filter((c) => c.expiresAt === null || c.expiresAt > now);
    const totalWorking = Object.values(state.routing.concurrency).reduce((s, v) => s + v.working + v.starting, 0);
    const totalCap = Object.values(state.routing.config.routing.agentPolicies).reduce(
      (s, p) => s + (p.maxConcurrent || 0),
      0
    );
    const pendingGates = wr.gates.filter((g) => isNonLegacyPendingGate(g, wr.runs));
    const coordAttentionRuns = selectCoordinatorAttentionRuns(wr.runs);
    const nonLegacyRuns = wr.runs.filter((r) => r.legacy !== true);
    const legacyRuns = wr.runs.filter((r) => r.legacy === true);
    const filter = wr.filter;
    const attentionCount = summary.counts.totalAttention;
    const liveWorkerByTicket = /* @__PURE__ */ new Map();
    for (const run of nonLegacyRuns) {
      for (const w of run.workers || []) {
        if (w.liveness === "live" && w.ticketKey) {
          const norm = normalizeTicketKey(w.ticketKey);
          if (norm && !liveWorkerByTicket.has(norm)) {
            liveWorkerByTicket.set(norm, w.dispatchId);
          }
        }
      }
    }
    const activeBlocked = wr.tickets.filter((t) => isActiveWorkRouteTicket(t) && t.state === "blocked");
    const activeWaiting = wr.tickets.filter((t) => isActiveWorkRouteTicket(t) && t.state === "waiting");
    const activeWorking = wr.tickets.filter((t) => isActiveWorkRouteTicket(t) && t.state === "working");
    const activeTickets = [...activeBlocked, ...activeWaiting, ...activeWorking];
    const finishedTickets = wr.tickets.filter((t) => !isActiveWorkRouteTicket(t));
    const attentionTickets = [...activeBlocked, ...activeWaiting];
    const attentionShownKeys = new Set(attentionTickets.map((t) => normalizeTicketKey(t.key)).filter(Boolean));
    const attentionWorkers = selectAttentionWorkers(wr.runs, attentionShownKeys);
    const orchestrationTickets = wr.tickets.filter((t) => Boolean(t.orchestrationRunId));
    const collapseFinished = (pendingGates.length > 0 || activeTickets.length > 0) && finishedTickets.length > 3 && !wr.finishedExpanded;
    const renderGateCard = (g) => {
      const conf = wr.gateConfirmations[g.id];
      const isLocated = wr.locatedTarget?.kind === "gate" && wr.locatedTarget.key === g.id;
      const isLocked = conf?.status === "sending" || conf?.status === "awaiting_confirm";
      const isUnconfirmed = conf?.status === "unconfirmed";
      const gateVisual = getRuntimeVisualState("gate");
      return h(
        "section",
        {
          key: g.id,
          className: `fd-callout is-danger${isLocated ? " fd-is-located is-located" : ""}`,
          "data-testid": `gate-card-${g.id}`
        },
        h(
          "div",
          { className: "fd-callout-head" },
          h(
            "span",
            { className: "fd-row" },
            h("span", { className: `fd-status-dot is-${gateVisual.tone}${gateVisual.pulse ? " is-pulse" : ""}` }),
            `${gateVisual.label} Gate · #${g.ticketKey}`
          ),
          h("span", { className: "fd-pill is-danger" }, "P0a 最高优")
        ),
        h("div", null, h("strong", null, g.title)),
        h("div", null, g.detail),
        conf?.status === "sending" ? h("div", { className: "fd-muted", "data-testid": `gate-status-${g.id}` }, `正在发送「${conf.optionText}」至 Coordinator Chat…`) : null,
        conf?.status === "awaiting_confirm" ? h(
          "div",
          { className: "fd-muted", "data-testid": `gate-status-${g.id}` },
          `已发送「${conf.optionText}」，待 Coordinator Chat 确认`
        ) : null,
        isUnconfirmed && conf ? h(
          "div",
          { className: "fd-row-between", "data-testid": `gate-status-${g.id}` },
          h("span", { className: "fd-text-warning" }, `「${conf.optionText}」未确认（超过 15 秒无响应）`),
          h(
            "div",
            { className: "fd-row fd-no-shrink" },
            h(
              "button",
              {
                type: "button",
                className: "fd-btn is-xs",
                "data-testid": `gate-retry-${g.id}`,
                onClick: () => actions.resolveGate(g.id, g.runId, conf.optionText)
              },
              "重试"
            ),
            h(
              "button",
              {
                type: "button",
                className: "fd-btn is-xs is-ghost",
                "data-testid": `gate-refresh-${g.id}`,
                onClick: () => actions.retryWorkRouteSync()
              },
              "刷新"
            )
          )
        ) : null,
        h(
          "div",
          { className: "fd-wrap" },
          g.options.map(
            (opt, idx) => h(
              "button",
              {
                key: `${g.id}-${idx}`,
                type: "button",
                className: `fd-btn is-sm ${idx === 0 ? "is-primary" : ""}`,
                disabled: isLocked,
                "data-testid": `resolve-gate-${g.id}-${idx}`,
                onClick: () => actions.resolveGate(g.id, g.runId, opt)
              },
              opt
            )
          )
        )
      );
    };
    const renderTicketCard = (t) => {
      const active = isActiveWorkRouteTicket(t);
      const visualKind = active ? t.state : t.state === "stale" ? "stale" : "done";
      const visual = getRuntimeVisualState(visualKind, { surface: t.surface });
      const isLocated = wr.locatedTarget?.kind === "ticket" && normalizeTicketKey(wr.locatedTarget.key) === normalizeTicketKey(t.key);
      const pendingLabel = wr.pendingActions[`ticket:${t.key}`] || null;
      const menuKey = `ticket:${t.key}`;
      const menuOpen = wr.openMenuKey === menuKey;
      const showDismissConfirm = wr.confirmDanger?.kind === "dismiss-ticket" && wr.confirmDanger.targetId === t.key;
      const liveDispatchId = liveWorkerByTicket.get(normalizeTicketKey(t.key));
      const showStopConfirm = Boolean(liveDispatchId && wr.confirmDanger?.kind === "stop-worker" && wr.confirmDanger.targetId === liveDispatchId);
      const explicitButtons = [];
      const menuItems = [];
      if (active && t.surface === "Terminal" && t.terminalId) {
        explicitButtons.push(
          h(
            "button",
            {
              key: "primary",
              type: "button",
              className: "fd-btn is-sm is-flex",
              disabled: Boolean(pendingLabel),
              "data-testid": `wr-focus-${t.key}`,
              onClick: () => actions.focusTicketSession(t.key, t.terminalId, t.workspaceId)
            },
            pendingLabel || visual.takeoverVerb || "切到终端"
          ),
          h(
            "button",
            {
              key: "detail",
              type: "button",
              className: "fd-btn is-sm is-ghost fd-no-shrink",
              "data-testid": `wr-detail-${t.key}`,
              onClick: () => actions.openTicketDetail(t.key, "board")
            },
            "查看工单"
          )
        );
        menuItems.push(
          h(
            "button",
            {
              key: "open-ws",
              type: "button",
              className: "fd-skill-row",
              "data-testid": `wr-menu-open-ws-${t.key}`,
              onClick: () => actions.reopenTicketWorkspace(t.key, t.workspaceId)
            },
            "打开工作区"
          )
        );
        if (t.pr) {
          menuItems.push(
            h(
              "button",
              {
                key: "checks",
                type: "button",
                className: "fd-skill-row",
                "data-testid": `wr-checks-${t.key}`,
                onClick: () => actions.openPrChecks(t.workspaceId)
              },
              "Orca Checks"
            )
          );
        }
        if (liveDispatchId) {
          menuItems.push(
            h(
              "button",
              {
                key: "stop",
                type: "button",
                className: "fd-skill-row fd-text-danger",
                "data-testid": `wr-menu-stop-${t.key}`,
                onClick: () => actions.requestConfirmDanger({
                  kind: "stop-worker",
                  targetId: liveDispatchId,
                  title: `确认停机 #${t.key} Worker？`,
                  detail: `停机将向 Worker ${liveDispatchId} 发送终止信号，操作不可撤销。`
                })
              },
              "停机"
            )
          );
        }
      } else if (active) {
        explicitButtons.push(
          h(
            "button",
            {
              key: "primary",
              type: "button",
              className: "fd-btn is-sm is-flex",
              disabled: Boolean(pendingLabel),
              "data-testid": `wr-open-chat-${t.key}`,
              onClick: () => actions.takeOverTicket(t.key, "workroute")
            },
            pendingLabel || visual.takeoverVerb || "打开会话"
          ),
          h(
            "button",
            {
              key: "detail",
              type: "button",
              className: "fd-btn is-sm is-ghost fd-no-shrink",
              "data-testid": `wr-detail-${t.key}`,
              onClick: () => actions.openTicketDetail(t.key, "board")
            },
            "查看工单"
          )
        );
        menuItems.push(
          h(
            "button",
            {
              key: "open-ws",
              type: "button",
              className: "fd-skill-row",
              "data-testid": `wr-menu-open-ws-${t.key}`,
              onClick: () => actions.reopenTicketWorkspace(t.key, t.workspaceId)
            },
            "打开工作区"
          )
        );
        if (t.pr) {
          menuItems.push(
            h(
              "button",
              {
                key: "checks",
                type: "button",
                className: "fd-skill-row",
                "data-testid": `wr-checks-${t.key}`,
                onClick: () => actions.openPrChecks(t.workspaceId)
              },
              "Orca Checks"
            )
          );
        }
      } else if (t.resumable === true) {
        explicitButtons.push(
          h(
            "button",
            {
              key: "resume",
              type: "button",
              className: "fd-btn is-sm is-flex",
              disabled: Boolean(pendingLabel),
              "data-testid": `wr-resume-${t.key}`,
              onClick: () => actions.resumeTicketSession(t.key, t.workspaceId)
            },
            pendingLabel || "恢复会话"
          ),
          h(
            "button",
            {
              key: "open-ws",
              type: "button",
              className: "fd-btn is-sm fd-no-shrink",
              disabled: Boolean(pendingLabel),
              "data-testid": `wr-open-ws-${t.key}`,
              onClick: () => actions.reopenTicketWorkspace(t.key, t.workspaceId)
            },
            "打开工作区"
          )
        );
        menuItems.push(
          h(
            "button",
            {
              key: "new-session",
              type: "button",
              className: "fd-skill-row",
              "data-testid": `wr-menu-new-session-${t.key}`,
              onClick: () => actions.reopenTicketNewSession(t.key, t.workspaceId)
            },
            "新开会话"
          ),
          h(
            "button",
            {
              key: "dismiss",
              type: "button",
              className: "fd-skill-row fd-text-danger",
              "data-testid": `wr-menu-dismiss-${t.key}`,
              onClick: () => actions.requestConfirmDanger({
                kind: "dismiss-ticket",
                targetId: t.key,
                title: `确认清理 #${t.key} 的运行记录？`,
                detail: "清理后该记录将从运行态列表移除，不可撤销。"
              })
            },
            "清理记录"
          )
        );
        if (t.releasable) {
          menuItems.push(
            h(
              "button",
              {
                key: "release",
                type: "button",
                className: "fd-skill-row",
                "data-testid": `wr-menu-release-${t.key}`,
                onClick: () => actions.releaseTicketRecord(t.key)
              },
              "释放误报"
            )
          );
        }
        menuItems.push(
          h(
            "button",
            {
              key: "detail",
              type: "button",
              className: "fd-skill-row",
              onClick: () => actions.openTicketDetail(t.key, "board")
            },
            "查看工单"
          )
        );
      } else {
        if (t.presence !== "worktree-deleted") {
          explicitButtons.push(
            h(
              "button",
              {
                key: "open-ws",
                type: "button",
                className: "fd-btn is-sm is-flex",
                disabled: Boolean(pendingLabel),
                "data-testid": `wr-open-ws-${t.key}`,
                onClick: () => actions.reopenTicketWorkspace(t.key, t.workspaceId)
              },
              pendingLabel || "打开工作区"
            )
          );
        } else {
          explicitButtons.push(
            h(
              "button",
              {
                key: "new-session",
                type: "button",
                className: "fd-btn is-sm is-flex",
                disabled: Boolean(pendingLabel),
                "data-testid": `wr-new-session-${t.key}`,
                onClick: () => actions.reopenTicketNewSession(t.key, t.workspaceId)
              },
              pendingLabel || "新开会话"
            )
          );
        }
        menuItems.push(
          h(
            "button",
            {
              key: "new-session",
              type: "button",
              className: "fd-skill-row",
              "data-testid": `wr-menu-new-session-${t.key}`,
              onClick: () => actions.reopenTicketNewSession(t.key, t.workspaceId)
            },
            "新开会话"
          ),
          h(
            "button",
            {
              key: "dismiss",
              type: "button",
              className: "fd-skill-row fd-text-danger",
              "data-testid": `wr-menu-dismiss-${t.key}`,
              onClick: () => actions.requestConfirmDanger({
                kind: "dismiss-ticket",
                targetId: t.key,
                title: `确认清理 #${t.key} 的运行记录？`,
                detail: "清理后该记录将从运行态列表移除，不可撤销。"
              })
            },
            "清理记录"
          )
        );
        if (t.releasable) {
          menuItems.push(
            h(
              "button",
              {
                key: "release",
                type: "button",
                className: "fd-skill-row",
                "data-testid": `wr-menu-release-${t.key}`,
                onClick: () => actions.releaseTicketRecord(t.key)
              },
              "释放误报"
            )
          );
        }
        menuItems.push(
          h(
            "button",
            {
              key: "detail",
              type: "button",
              className: "fd-skill-row",
              onClick: () => actions.openTicketDetail(t.key, "board")
            },
            "查看工单"
          )
        );
      }
      return h(
        "article",
        {
          key: t.key,
          className: `fd-card${isLocated ? " fd-is-located is-located" : ""}`,
          "data-testid": `wr-ticket-${t.key}`,
          "data-workroute-ticket": t.key
        },
        h(
          "div",
          { className: "fd-row-between" },
          h(
            "div",
            { className: "fd-row fd-flex-1" },
            h("span", { className: "fd-key" }, `#${t.key}`),
            h("span", { className: "fd-card-title" }, t.title)
          ),
          h(
            "span",
            { className: `fd-pill is-${visual.tone}` },
            h("span", {
              className: `fd-status-dot is-${visual.tone}${visual.pulse ? " is-pulse" : ""}`
            }),
            visual.label
          )
        ),
        h(
          "div",
          { className: "fd-card-sub" },
          `${t.agent} · ${t.surface} · ${t.branch}${t.pr ? ` · ${t.pr}` : ""} · ${t.updated}`
        ),
        h(
          "div",
          { className: "fd-card-actions", "data-testid": `wr-actions-${t.key}` },
          ...explicitButtons.slice(0, 2),
          h(
            "div",
            { className: "fd-card-menu-anchor" },
            h(
              "button",
              {
                type: "button",
                className: "fd-btn is-sm is-ghost fd-no-shrink",
                "aria-haspopup": "menu",
                "aria-expanded": menuOpen ? "true" : "false",
                "aria-label": `更多操作 #${t.key}`,
                "data-testid": `wr-more-${t.key}`,
                onClick: () => actions.toggleWorkRouteMenu(menuKey)
              },
              "···"
            ),
            menuOpen ? h(
              "div",
              { className: "fd-menu fd-card-menu", role: "menu", "data-testid": `wr-menu-${t.key}` },
              ...menuItems
            ) : null
          )
        ),
        showDismissConfirm && wr.confirmDanger ? renderInlineDangerConfirm(wr.confirmDanger, Boolean(pendingLabel), actions) : null,
        showStopConfirm && wr.confirmDanger ? renderInlineDangerConfirm(
          wr.confirmDanger,
          Boolean(wr.pendingActions[`worker:${liveDispatchId}`]),
          actions
        ) : null
      );
    };
    const renderCoordinatorFailoverBanner = (r) => {
      const cf = r.coordinatorFailover;
      if (!cf || cf.state === "active") return null;
      const coordBusy = Boolean(wr.pendingActions[`coord:${r.id}`]);
      const toneClass = cf.state === "succeeded" ? "is-info" : cf.state === "chain_exhausted" || cf.state === "successor_start_failed" ? "is-danger" : "is-warning";
      const heading = formatCoordinatorFailoverHeading(cf);
      const detail = cf.message || (cf.state === "succeeded" ? `原协调者已标为「已故障转移」，新对话已启动并接续运行${cf.reasonCode ? `（${cf.reasonCode}）` : ""}。` : cf.state === "chain_exhausted" ? "备用链无可用引擎，运行保持原样（Worker 照常运行，结果排在邮箱中），请选一个引擎接替。" : cf.state === "successor_start_failed" ? `接替协调者 ${cf.coordinatorAgent} 头一轮未能启动且已停止自动补发，可点击「补发交接提示词」重试或点击「立即接替」。` : cf.state === "pinned_blocked" ? `当前引擎 ${cf.coordinatorAgent} 已钉住，如需切换请点击「立即接替」。` : `未能确认错误类别${cf.reasonCode ? `（${cf.reasonCode}）` : ""}，如需切换请点击「立即接替」。`);
      const engines = cf.availableEngines ?? [];
      return h(
        "div",
        {
          className: `fd-callout ${toneClass}`,
          "data-testid": `wr-run-failover-banner-${r.id}`,
          "data-failover-state": cf.state
        },
        h(
          "div",
          { className: "fd-callout-head" },
          h("span", null, heading),
          cf.reasonCode ? h("span", { className: "fd-pill is-muted" }, cf.reasonCode) : null
        ),
        h("div", null, detail),
        cf.state === "successor_start_failed" ? h(
          "div",
          { className: "fd-row fd-wrap fd-mt-2", "data-testid": `wr-run-resend-actions-${r.id}` },
          h(
            "button",
            {
              type: "button",
              className: "fd-btn is-xs is-primary",
              disabled: coordBusy,
              "data-testid": `wr-coord-resend-handoff-${r.id}`,
              onClick: () => actions.resendCoordinatorHandoff(r.id)
            },
            "补发交接提示词"
          )
        ) : null,
        cf.state === "chain_exhausted" && engines.length > 0 ? h(
          "div",
          { className: "fd-row fd-wrap fd-mt-2", "data-testid": `wr-run-engine-pick-${r.id}` },
          h("span", { className: "fd-muted" }, "选一个引擎接替："),
          ...engines.map(
            (eng) => h(
              "button",
              {
                key: eng,
                type: "button",
                className: "fd-btn is-xs",
                disabled: coordBusy,
                "data-testid": `wr-coord-handover-engine-${r.id}-${eng}`,
                onClick: () => actions.handoverCoordinatorNow(r.id, eng)
              },
              `用 ${eng} 接替`
            )
          )
        ) : null
      );
    };
    const renderRunCard = (r) => {
      const isPendingPlaceholder = r.id.startsWith("pending-coordinator:");
      const coordPinned = r.coordinatorPinned === true || r.coordinatorFailover?.pinned === true;
      const coordBusy = Boolean(wr.pendingActions[`coord:${r.id}`]);
      const failedOverChats = r.coordinatorFailover?.failedOverChats ?? [];
      const agentLabel = r.coordinatorAgent || r.coordinatorFailover?.coordinatorAgent;
      const gen = r.coordinatorGeneration ?? r.coordinatorFailover?.generation;
      const showCoordControls = !r.legacy && !isPendingPlaceholder && (r.status === "running" || Boolean(r.coordinatorFailover));
      const isLocated = wr.locatedTarget?.kind === "run" && wr.locatedTarget.key === r.id;
      return h(
        "article",
        {
          key: r.id,
          className: `fd-card${isLocated ? " fd-is-located is-located" : ""}`,
          "data-testid": `wr-run-${r.id}`,
          "data-located": isLocated ? "true" : void 0
        },
        h(
          "div",
          { className: "fd-row-between" },
          h("span", { className: "fd-card-title" }, h(Icon, { name: "layers", size: "sm" }), " ", r.title),
          h("span", { className: `fd-pill is-${r.legacy ? "muted" : "info"}` }, r.legacy ? "历史" : r.wavesDone)
        ),
        h(
          "div",
          { className: "fd-card-sub" },
          `领队：${r.coordinator}${agentLabel ? ` (${agentLabel})` : ""}${gen && gen > 1 ? ` · 第 ${gen} 代` : ""} · 活跃 Worker ${r.activeWorkers}`
        ),
        renderCoordinatorFailoverBanner(r),
        failedOverChats.length > 0 ? h(
          "div",
          { className: "fd-hop-list", "data-testid": `wr-run-failed-over-chats-${r.id}` },
          failedOverChats.map(
            (oldChat) => h(
              "div",
              {
                key: oldChat.chatRef,
                className: "fd-row-between",
                "data-testid": `wr-run-old-coord-${oldChat.chatRef}`
              },
              h(
                "span",
                { className: "fd-muted fd-ellipsis" },
                `${oldChat.title}${oldChat.agent ? ` (${oldChat.agent})` : ""}`
              ),
              h("span", { className: "fd-pill is-muted" }, oldChat.statusLabel || "已故障转移")
            )
          )
        ) : null,
        showCoordControls ? h(
          "div",
          { className: "fd-card-actions", "data-testid": `wr-run-coord-actions-${r.id}` },
          h(
            "button",
            {
              type: "button",
              className: `fd-btn is-sm${coordPinned ? " is-primary" : ""}`,
              disabled: coordBusy,
              "aria-pressed": coordPinned ? "true" : "false",
              "data-testid": `wr-coord-pin-${r.id}`,
              onClick: () => actions.pinCoordinatorEngine(r.id, !coordPinned)
            },
            coordPinned ? "已钉住当前引擎" : "钉住当前引擎"
          ),
          h(
            "button",
            {
              type: "button",
              className: "fd-btn is-sm",
              disabled: coordBusy,
              "data-testid": `wr-coord-handover-${r.id}`,
              onClick: () => actions.handoverCoordinatorNow(r.id)
            },
            "立即接替"
          )
        ) : null,
        r.workers && r.workers.length > 0 ? h(
          "div",
          { className: "fd-hop-list" },
          r.workers.map((w) => {
            const workerBusy = Boolean(wr.pendingActions[`worker:${w.dispatchId}`]);
            const showStopDialog = wr.confirmDanger?.kind === "stop-worker" && wr.confirmDanger.targetId === w.dispatchId;
            return h(
              "div",
              { key: w.dispatchId, className: "fd-field" },
              h(
                "div",
                { className: "fd-row-between" },
                h(
                  "span",
                  { className: "fd-muted fd-ellipsis" },
                  `${w.ticketKey ? `#${w.ticketKey} · ` : ""}${w.state} (${w.liveness})`
                ),
                h(
                  "div",
                  { className: "fd-row fd-no-shrink" },
                  h(
                    "button",
                    {
                      type: "button",
                      className: "fd-btn is-sm",
                      disabled: workerBusy,
                      "data-testid": `wr-worker-read-${w.dispatchId}`,
                      onClick: () => actions.readOrchestrationWorker(w.dispatchId)
                    },
                    "预览"
                  ),
                  w.liveness === "live" ? h(
                    "button",
                    {
                      type: "button",
                      className: "fd-btn is-sm is-danger-outline",
                      disabled: workerBusy,
                      "data-testid": `wr-worker-stop-${w.dispatchId}`,
                      onClick: () => actions.requestConfirmDanger({
                        kind: "stop-worker",
                        targetId: w.dispatchId,
                        title: `确认停机 Worker ${w.ticketKey ? `#${w.ticketKey}` : w.dispatchId}？`,
                        detail: `停机将终止 Worker ${w.dispatchId} 的运行进程，操作不可撤销。`
                      })
                    },
                    "停机"
                  ) : h(
                    "button",
                    {
                      type: "button",
                      className: "fd-btn is-sm",
                      disabled: workerBusy,
                      "data-testid": `wr-worker-release-${w.dispatchId}`,
                      onClick: () => actions.releaseOrchestrationWorker(w.dispatchId)
                    },
                    "释放"
                  )
                )
              ),
              showStopDialog && wr.confirmDanger ? renderInlineDangerConfirm(wr.confirmDanger, workerBusy, actions) : null
            );
          })
        ) : null
      );
    };
    const renderMainStream = () => {
      if (wr.runtimeStatus === "loading" && wr.tickets.length === 0 && wr.runs.length === 0 && wr.gates.length === 0) {
        return [renderSkeletonCards2()];
      }
      if (wr.runtimeStatus === "error") {
        return [
          h(
            "section",
            { key: "wr-err", className: "fd-callout is-danger", "data-testid": "wr-error-callout" },
            h(
              "div",
              { className: "fd-callout-head" },
              h("span", null, "读取运行态失败"),
              h(
                "button",
                {
                  type: "button",
                  className: "fd-btn is-xs",
                  "data-testid": "wr-retry-btn",
                  onClick: () => actions.retryWorkRouteSync()
                },
                "重试"
              )
            ),
            h("div", null, wr.runtimeError || "无法获取运行态快照，请稍后重试")
          )
        ];
      }
      const nodes = [];
      if (!wr.liveStatusAvailable) {
        nodes.push(
          h(
            "section",
            { key: "wr-live-unavail", className: "fd-callout is-warning", "data-testid": "wr-live-unavailable-callout" },
            h(
              "div",
              { className: "fd-callout-head" },
              h("span", null, "实时会话状态可能不完整"),
              h(
                "button",
                {
                  type: "button",
                  className: "fd-btn is-xs",
                  onClick: () => actions.retryWorkRouteSync()
                },
                "重试"
              )
            ),
            h("div", null, "当前宿主未返回完整实时状态，部分运行态条目可能延迟或缺失。")
          )
        );
      }
      if (!wr.orchestrationAvailable && (filter === "orchestration" || filter === "attention")) {
        nodes.push(
          h(
            "section",
            { key: "wr-orch-unavail", className: "fd-callout is-warning", "data-testid": "wr-orch-unavailable-callout" },
            h("div", { className: "fd-callout-head" }, h("span", null, "编排状态不可用")),
            h("div", null, wr.orchestrationDetail || "当前无法读取 Orchestration Run 与 Decision Gate 状态。")
          )
        );
      }
      if (filter === "all") {
        const hasAny = pendingGates.length > 0 || coordAttentionRuns.length > 0 || activeTickets.length > 0 || finishedTickets.length > 0 || nonLegacyRuns.length > 0 || legacyRuns.length > 0;
        if (!hasAny) {
          nodes.push(
            h(
              "section",
              { key: "wr-empty-all", className: "fd-card fd-empty-state", "data-testid": "wr-empty-all" },
              h(Icon, { name: "activity" }),
              h("div", { className: "fd-card-title" }, "当前没有在办会话"),
              h("div", { className: "fd-card-sub" }, "派发工单或启动编排后，实时会话与裁决将在此同步呈现。"),
              h(
                "button",
                {
                  type: "button",
                  className: "fd-btn is-sm fd-mt-4",
                  "data-testid": "wr-empty-go-board-btn",
                  onClick: () => actions.switchTab("board")
                },
                "去看板"
              )
            )
          );
          return nodes;
        }
        if (coordAttentionRuns.length > 0) {
          nodes.push(h(CoordinatorAttentionCards, { key: "wr-coord-attention-all", state, actions }));
        }
        for (const g of pendingGates) nodes.push(renderGateCard(g));
        for (const t of activeTickets) nodes.push(renderTicketCard(t));
        for (const r of nonLegacyRuns) nodes.push(renderRunCard(r));
        if (finishedTickets.length > 0) {
          if (collapseFinished) {
            nodes.push(
              h(
                "button",
                {
                  key: "wr-finished-toggle",
                  type: "button",
                  className: "fd-btn is-sm is-ghost",
                  "data-testid": "wr-toggle-finished-btn",
                  onClick: () => actions.toggleFinishedTickets()
                },
                `展开已结束记录 (${finishedTickets.length}) `,
                h(Icon, { name: "chevronDown", size: "sm" })
              )
            );
          } else {
            if (pendingGates.length > 0 || activeTickets.length > 0) {
              nodes.push(
                h(
                  "div",
                  { key: "wr-finished-head", className: "fd-wave-heading" },
                  h("span", null, `已结束 / 历史记录 (${finishedTickets.length})`),
                  finishedTickets.length > 3 ? h(
                    "button",
                    {
                      type: "button",
                      className: "fd-btn is-xs is-ghost",
                      "data-testid": "wr-toggle-finished-btn",
                      onClick: () => actions.toggleFinishedTickets()
                    },
                    "收起"
                  ) : null
                )
              );
            }
            for (const t of finishedTickets) nodes.push(renderTicketCard(t));
          }
        }
        if (legacyRuns.length > 0) {
          nodes.push(
            h(
              "button",
              {
                key: "wr-legacy-toggle",
                type: "button",
                className: "fd-btn is-sm is-ghost",
                "data-testid": "wr-toggle-legacy-runs-btn",
                onClick: () => actions.toggleLegacyRuns()
              },
              wr.legacyRunsExpanded ? `收起历史编排 (${legacyRuns.length})` : `展开历史编排 (${legacyRuns.length})`
            )
          );
          if (wr.legacyRunsExpanded) {
            for (const r of legacyRuns) nodes.push(renderRunCard(r));
          }
        }
        return nodes;
      }
      if (filter === "attention") {
        const hasAttention = pendingGates.length > 0 || coordAttentionRuns.length > 0 || attentionTickets.length > 0 || attentionWorkers.length > 0;
        if (!hasAttention) {
          nodes.push(
            h(
              "section",
              { key: "wr-empty-attention", className: "fd-card fd-empty-state", "data-testid": "wr-empty-attention" },
              h(Icon, { name: "check" }),
              h("div", { className: "fd-card-title" }, "没有需要你处理的事项"),
              h("div", { className: "fd-card-sub" }, "所有待裁决 Gate、阻塞或待输入会话都已清空。")
            )
          );
          return nodes;
        }
        if (coordAttentionRuns.length > 0) {
          nodes.push(h(CoordinatorAttentionCards, { key: "wr-coord-attention-att", state, actions }));
        }
        for (const g of pendingGates) nodes.push(renderGateCard(g));
        for (const t of attentionTickets) nodes.push(renderTicketCard(t));
        for (const aw of attentionWorkers) {
          const visual = getRuntimeVisualState(aw.severity);
          const workerBusy = Boolean(wr.pendingActions[`worker:${aw.dispatchId}`]);
          const showStopDialog = wr.confirmDanger?.kind === "stop-worker" && wr.confirmDanger.targetId === aw.dispatchId;
          nodes.push(
            h(
              "article",
              { key: `aw-${aw.dispatchId}`, className: "fd-card", "data-testid": `wr-attention-worker-${aw.dispatchId}` },
              h(
                "div",
                { className: "fd-row-between" },
                h(
                  "div",
                  { className: "fd-row fd-flex-1" },
                  aw.ticketKey ? h("span", { className: "fd-key" }, `#${aw.ticketKey}`) : null,
                  h("span", { className: "fd-card-title" }, aw.runTitle)
                ),
                h(
                  "span",
                  { className: `fd-pill is-${visual.tone}` },
                  h("span", { className: `fd-status-dot is-${visual.tone}` }),
                  visual.label
                )
              ),
              h("div", { className: "fd-card-sub" }, `Worker ${aw.dispatchId} · ${aw.state} (${aw.liveness})`),
              h(
                "div",
                { className: "fd-card-actions" },
                h(
                  "button",
                  {
                    type: "button",
                    className: "fd-btn is-sm is-flex",
                    disabled: workerBusy,
                    onClick: () => actions.readOrchestrationWorker(aw.dispatchId)
                  },
                  "预览输出"
                ),
                aw.liveness === "live" ? h(
                  "button",
                  {
                    type: "button",
                    className: "fd-btn is-sm is-danger-outline fd-no-shrink",
                    disabled: workerBusy,
                    "data-testid": `wr-worker-stop-${aw.dispatchId}`,
                    onClick: () => actions.requestConfirmDanger({
                      kind: "stop-worker",
                      targetId: aw.dispatchId,
                      title: `确认停机 Worker ${aw.ticketKey ? `#${aw.ticketKey}` : aw.dispatchId}？`,
                      detail: `停机将终止 Worker ${aw.dispatchId} 的运行进程，操作不可撤销。`
                    })
                  },
                  "停机"
                ) : h(
                  "button",
                  {
                    type: "button",
                    className: "fd-btn is-sm fd-no-shrink",
                    disabled: workerBusy,
                    onClick: () => actions.releaseOrchestrationWorker(aw.dispatchId)
                  },
                  "释放"
                )
              ),
              showStopDialog && wr.confirmDanger ? renderInlineDangerConfirm(wr.confirmDanger, workerBusy, actions) : null
            )
          );
        }
        return nodes;
      }
      const hasOrch = pendingGates.length > 0 || coordAttentionRuns.length > 0 || nonLegacyRuns.length > 0 || orchestrationTickets.length > 0 || legacyRuns.length > 0;
      if (!hasOrch) {
        nodes.push(
          h(
            "section",
            { key: "wr-empty-orch", className: "fd-card fd-empty-state", "data-testid": "wr-empty-orchestration" },
            h(Icon, { name: "layers" }),
            h("div", { className: "fd-card-title" }, "暂无 Orchestration Run"),
            h("div", { className: "fd-card-sub" }, "前往 Map V2 选择规划地图即可预览并启动多 Worker 编排。"),
            h(
              "button",
              {
                type: "button",
                className: "fd-btn is-sm fd-mt-4",
                "data-testid": "wr-empty-go-map-btn",
                onClick: () => actions.switchTab("map-v2")
              },
              "去 Map V2"
            )
          )
        );
        return nodes;
      }
      if (coordAttentionRuns.length > 0) {
        nodes.push(h(CoordinatorAttentionCards, { key: "wr-coord-attention-orch", state, actions }));
      }
      for (const g of pendingGates) nodes.push(renderGateCard(g));
      for (const r of nonLegacyRuns) nodes.push(renderRunCard(r));
      for (const t of orchestrationTickets) nodes.push(renderTicketCard(t));
      if (legacyRuns.length > 0) {
        nodes.push(
          h(
            "button",
            {
              key: "wr-legacy-toggle-orch",
              type: "button",
              className: "fd-btn is-sm is-ghost",
              "data-testid": "wr-toggle-legacy-runs-btn",
              onClick: () => actions.toggleLegacyRuns()
            },
            wr.legacyRunsExpanded ? `收起历史编排 (${legacyRuns.length})` : `展开历史编排 (${legacyRuns.length})`
          )
        );
        if (wr.legacyRunsExpanded) {
          for (const r of legacyRuns) nodes.push(renderRunCard(r));
        }
      }
      return nodes;
    };
    return h(
      Fragment,
      null,
      h(
        "div",
        { className: "fd-row-between" },
        h(
          "div",
          { className: "fd-segbar fd-flex-1", "data-testid": "workroute-filter-bar", role: "group", "aria-label": "运行态筛选" },
          h(
            "button",
            {
              type: "button",
              className: `fd-seg ${filter === "all" ? "is-active" : ""}`,
              "data-testid": "wr-filter-all",
              onClick: () => actions.setWorkRouteFilter("all")
            },
            "全部"
          ),
          h(
            "button",
            {
              type: "button",
              className: `fd-seg ${filter === "attention" ? "is-active" : ""}`,
              "data-testid": "wr-filter-attention",
              onClick: () => actions.setWorkRouteFilter("attention")
            },
            attentionCount > 0 ? `需处理 ${attentionCount}` : "需处理"
          ),
          h(
            "button",
            {
              type: "button",
              className: `fd-seg ${filter === "orchestration" ? "is-active" : ""}`,
              "data-testid": "wr-filter-orchestration",
              onClick: () => actions.setWorkRouteFilter("orchestration")
            },
            nonLegacyRuns.length > 0 ? `编排 ${nonLegacyRuns.length}` : "编排"
          )
        )
      ),
      h(
        "div",
        { className: "fd-row-between fd-wr-sync-bar", "data-testid": "wr-sync-header" },
        h("span", { className: "fd-muted fd-num" }, formatSyncedAgo(wr.syncedAt, now)),
        h(
          "button",
          {
            type: "button",
            className: "fd-btn is-xs is-ghost fd-no-shrink",
            disabled: wr.runtimeStatus === "loading",
            "data-testid": "wr-refresh-btn",
            onClick: () => actions.retryWorkRouteSync()
          },
          h(Icon, { name: "refresh", size: "sm" }),
          wr.runtimeStatus === "loading" ? " 同步中" : " 刷新"
        )
      ),
      smart ? h(
        "div",
        { className: "fd-card", "data-testid": "wr-routing-health-strip" },
        h(
          "div",
          { className: "fd-row-between" },
          h(
            "div",
            { className: "fd-wrap" },
            h(
              "span",
              { className: `fd-pill is-${activeCooldowns.length > 0 ? "danger" : "success"}` },
              h("span", { className: `fd-status-dot is-${activeCooldowns.length > 0 ? "danger" : "success"}` }),
              activeCooldowns.length > 0 ? `冷却 ${activeCooldowns.length}` : "路由健康"
            ),
            h("span", { className: "fd-pill is-info" }, `并发 ${totalWorking}/${totalCap || "∞"}`)
          ),
          h(
            "button",
            {
              type: "button",
              className: "fd-btn is-sm is-ghost",
              "data-testid": "toggle-wr-strip-btn",
              onClick: () => actions.toggleWorkRouteStrip()
            },
            wr.stripExpanded ? "收起态势 " : "熔断/水位 ",
            h(Icon, { name: "chevronDown", size: "sm" })
          )
        ),
        wr.stripExpanded ? h(WaterlineCooldownPanel, { prefix: "wr", state, actions }) : null
      ) : null,
      h(CodeHygieneStrip, { state, actions }),
      ...renderMainStream(),
      wr.workerReadPreview ? h(
        "section",
        { className: "fd-card", "data-testid": "worker-read-preview" },
        h(
          "div",
          { className: "fd-row-between" },
          h("span", { className: "fd-card-title" }, `Worker 输出 · ${wr.workerReadPreview.dispatchId}`),
          h(
            "button",
            { type: "button", className: "fd-btn is-ghost is-sm", onClick: () => actions.closeWorkerPreview() },
            h(Icon, { name: "x", size: "sm" })
          )
        ),
        wr.workerReadPreview.messages.slice(-4).map(
          (m) => h("div", { key: m.id, className: "fd-card-sub" }, `[${m.role}] ${m.text}`)
        )
      ) : null
    );
  }

  // packages/flowdeck/src/panel/views/NewDemandView.ts
  function NewDemandView(props) {
    const { state, actions } = props;
    const smart = getEffectiveSmartRouting(state.routing.config, state.workspace.preset);
    const roster = getActiveRoster(state.routing.config, state.routing.rosterExtra, state.routing.rosterLive);
    const ctx = previewContextFromState(state);
    const form = state.ui.demandForm;
    const formError = state.ui.demandFormError;
    const isSubmitting = state.ui.busyAction === "submit-demand";
    const fakeTicket = {
      key: "NEW",
      title: form.title || "未命名需求",
      body: form.body || "",
      labels: []
    };
    const plan = resolveSingleTicketDispatch(ctx, fakeTicket, {
      track: form.trackOverride || void 0,
      roleKey: form.roleOverride || void 0,
      isolation: form.isolationOverride || void 0
    });
    return h(
      Fragment,
      null,
      h(
        "div",
        { className: "fd-subview-header" },
        h(
          "button",
          {
            type: "button",
            className: "fd-icon-btn",
            "data-testid": "subview-back-btn",
            disabled: isSubmitting,
            onClick: () => actions.closeSubview()
          },
          h(Icon, { name: "arrowLeft" })
        ),
        h("span", { className: "fd-subview-title" }, `新建需求 · ${smart ? "自动分配预览" : "单 Agent 派发"}`)
      ),
      h(
        "div",
        { className: "fd-main", "data-testid": "fd-main" },
        formError ? h(
          "div",
          { className: "fd-callout is-danger", "data-testid": "demand-form-error" },
          h("div", { className: "fd-callout-head" }, h("span", null, "创建工单失败")),
          h("div", null, formError)
        ) : null,
        h(
          "div",
          { className: "fd-field" },
          h("label", { className: "fd-label" }, "需求标题（实时触发 0-Token 分轨与角色匹配）"),
          h("input", {
            className: "fd-input",
            type: "text",
            "data-testid": "demand-title-input",
            disabled: isSubmitting,
            value: form.title,
            onInput: (ev) => actions.setDemandField("title", ev.target.value)
          })
        ),
        h(
          "div",
          { className: "fd-field" },
          h("label", { className: "fd-label" }, "需求说明"),
          h("textarea", {
            className: "fd-textarea",
            "data-testid": "demand-body-input",
            disabled: isSubmitting,
            value: form.body,
            onInput: (ev) => actions.setDemandField("body", ev.target.value)
          })
        ),
        smart && plan.trackInfo && plan.roleMatch && plan.chain ? h(
          "section",
          { className: "fd-card", "data-testid": "demand-auto-preview" },
          h(
            "div",
            { className: "fd-row-between" },
            h("span", { className: "fd-card-title" }, h(Icon, { name: "zap", size: "sm" }), " 自动分配预判 (0 LLM Token)"),
            h("span", { className: `fd-pill is-${TRACK_META[plan.trackInfo.track].tone}` }, TRACK_META[plan.trackInfo.track].label)
          ),
          h("div", { className: "fd-card-sub" }, `${plan.trackInfo.tier} · ${plan.trackInfo.reason}`),
          h(
            "div",
            { className: "fd-grid-2" },
            h(
              "div",
              { className: "fd-field" },
              h("label", { className: "fd-label" }, "轨道覆盖"),
              h(
                "select",
                {
                  className: "fd-select",
                  "data-testid": "demand-track-select",
                  value: form.trackOverride,
                  onChange: (ev) => actions.setDemandField("trackOverride", ev.target.value)
                },
                h("option", { value: "" }, `自动 (${TRACK_META[plan.trackInfo.track].short})`),
                h("option", { value: "deep" }, "Deep (深度)"),
                h("option", { value: "balanced" }, "Balanced (均衡)"),
                h("option", { value: "execution" }, "Exec (执行)")
              )
            ),
            h(
              "div",
              { className: "fd-field" },
              h("label", { className: "fd-label" }, "归属角色（默认优先）"),
              h(
                "select",
                {
                  className: "fd-select",
                  "data-testid": "demand-role-select",
                  value: form.roleOverride,
                  onChange: (ev) => actions.setDemandField("roleOverride", ev.target.value)
                },
                h("option", { value: "" }, `自动：${plan.roleMatch.role.name}`),
                state.routing.departmentIndex.departments.map(
                  (d) => h("option", { key: d.roleKey, value: d.roleKey }, `部门: ${d.name}`)
                ),
                roster.map((r) => h("option", { key: r.roleKey, value: r.roleKey }, `${r.name} (${r.layer})`))
              )
            )
          ),
          plan.autoEscalateWT ? h(
            "div",
            { className: "fd-callout is-warning", "data-testid": "demand-worktree-collision-callout" },
            h(
              "div",
              null,
              h("strong", null, h(Icon, { name: "gitBranch", size: "sm" }), " 碰撞避险 (Q2=A)"),
              `：检测到 #${plan.collisionTicket} 正在本仓运行，已自动升格为独立 `,
              h("strong", null, "Ticket Worktree"),
              " 避撞。"
            )
          ) : null,
          h("div", { className: "fd-label" }, "实时 4 跳备用链（主跳故障自动顺延）"),
          h(
            "div",
            { className: "fd-hop-list" },
            plan.chain.hops.map((hop) => {
              const isSelected = Boolean(plan.chain?.selected && plan.chain.selected.hopIndex === hop.hopIndex);
              const cls = isSelected ? "is-selected" : hop.health.includes("cooled") ? "is-cooled" : hop.health === "cap_full" ? "is-full" : "";
              return h(
                "div",
                { key: `${hop.hopIndex}-${hop.agent}-${hop.model}`, className: `fd-hop-row ${cls}` },
                h(
                  "div",
                  { className: "fd-row-between" },
                  h(
                    "span",
                    { className: "fd-row fd-gap-4 fd-flex-1" },
                    h("span", { className: "fd-hop-rank" }, hop.hopIndex === 0 ? "主" : `备${hop.hopIndex}`),
                    h("strong", { className: "fd-mono" }, hop.agent),
                    h("span", { className: "fd-muted fd-ellipsis" }, hop.model)
                  ),
                  h(
                    "span",
                    {
                      className: `fd-pill is-${isSelected ? "info" : hop.health.includes("cooled") ? "danger" : hop.health === "cap_full" ? "warning" : "muted"}`
                    },
                    isSelected ? "生效" : hop.healthLabel
                  )
                ),
                hop.fidelity.notes.length > 0 ? h("div", { className: "fd-muted" }, hop.fidelity.notes[0]) : null
              );
            })
          )
        ) : h(
          "section",
          { className: "fd-card" },
          h("div", { className: "fd-card-title" }, "纯净单 Agent 派发"),
          h(
            "div",
            { className: "fd-card-sub" },
            "智能路由已关闭：将直接提交工单并用 ",
            h("span", { className: "fd-code-chip" }, plan.selectedAgent),
            " 开启新会话。"
          )
        )
      ),
      h(
        "div",
        { className: "fd-sticky-actions" },
        h(
          "button",
          {
            type: "button",
            className: "fd-btn is-lg",
            "data-testid": "demand-cancel-btn",
            disabled: isSubmitting,
            onClick: () => actions.closeSubview()
          },
          "取消"
        ),
        h(
          "button",
          {
            type: "button",
            className: "fd-btn is-primary is-lg is-flex",
            "data-testid": "submit-demand-btn",
            disabled: isSubmitting,
            onClick: () => actions.submitDemand()
          },
          h(Icon, { name: "play", size: "sm" }),
          isSubmitting ? " 正在创建并派发…" : smart ? " 创建并自动分配" : " 创建并派发"
        )
      )
    );
  }

  // packages/flowdeck/src/panel/views/ConfirmDispatchView.ts
  function ConfirmDispatchView(props) {
    const { state, actions } = props;
    const draft = state.ui.confirmDraft;
    const found = draft.ticketKey ? state.board.tickets.find((t) => t.key === draft.ticketKey) || state.map.tickets.find((t) => t.key === draft.ticketKey) : void 0;
    const ticket = found || (draft.ticketKey && draft.ticketTitle ? { key: draft.ticketKey, title: draft.ticketTitle, body: draft.ticketBody, labels: [] } : null);
    const isSubmitting = state.ui.busyAction === "confirm-dispatch";
    if (!ticket) {
      return h(
        Fragment,
        null,
        h(
          "div",
          { className: "fd-subview-header" },
          h(
            "button",
            {
              type: "button",
              className: "fd-icon-btn",
              "data-testid": "subview-back-btn",
              disabled: isSubmitting,
              onClick: () => actions.closeSubview()
            },
            h(Icon, { name: "arrowLeft" })
          ),
          h("span", { className: "fd-subview-title" }, "确认派发")
        ),
        h(
          "div",
          { className: "fd-main", "data-testid": "fd-main" },
          h(
            "div",
            { className: "fd-callout is-danger", "data-testid": "confirm-missing-ticket-callout" },
            h("div", { className: "fd-callout-head" }, h("span", null, "目标工单缺失")),
            h(
              "div",
              null,
              draft.ticketKey ? `未在当前工作区找到工单 #${draft.ticketKey}，已禁用派发以避免误派其他工单。` : "未指定待派发工单，请返回列表重新选择。"
            )
          )
        ),
        h(
          "div",
          { className: "fd-sticky-actions" },
          h(
            "button",
            { type: "button", className: "fd-btn is-lg is-flex", onClick: () => actions.closeSubview() },
            "返回"
          )
        )
      );
    }
    const smart = getEffectiveSmartRouting(state.routing.config, state.workspace.preset);
    const effectiveLean = getEffectiveLeanCoding(state.routing.config, state.workspace.preset);
    const roster = getActiveRoster(state.routing.config, state.routing.rosterExtra, state.routing.rosterLive);
    const memberSkills = listMemberSkillsWithDepartment(state.routing.departmentIndex, state.routing.memberSkills);
    const ctx = previewContextFromState(state);
    const plan = resolveSingleTicketDispatch(ctx, ticket, {
      hopIndex: draft.hopIndex !== null ? draft.hopIndex : void 0,
      agent: draft.agentOverride || void 0,
      surface: draft.surface !== "auto" ? draft.surface : void 0,
      isolation: draft.isolation || void 0,
      roleKey: draft.roleKey || void 0
    });
    const selectedAgent = draft.agentOverride || plan.selectedAgent;
    const wsLean = resolveEffectiveLeanCodingLevel(state.routing.config, state.workspace.preset);
    const effectiveLeanResolved = resolveEffectiveLeanCodingLevel(
      state.routing.config,
      state.workspace.preset,
      draft.leanCodingLevel || null
    );
    const effectiveRoleKey = draft.roleKey || plan.roleMatch?.role.roleKey || "builtin/implementer";
    const leanBudget = getDifferentialRoleBudget(effectiveRoleKey, effectiveLeanResolved.level);
    return h(
      Fragment,
      null,
      h(
        "div",
        { className: "fd-subview-header" },
        h(
          "button",
          {
            type: "button",
            className: "fd-icon-btn",
            "data-testid": "subview-back-btn",
            disabled: isSubmitting,
            onClick: () => actions.closeSubview()
          },
          h(Icon, { name: "arrowLeft" })
        ),
        h("span", { className: "fd-subview-title" }, `确认派发 · #${ticket.key} ${ticket.title}`)
      ),
      h(
        "div",
        { className: "fd-main", "data-testid": "fd-main" },
        smart && plan.chain && plan.trackInfo ? h(
          "section",
          { className: "fd-card", "data-testid": "confirm-hops-card" },
          h(
            "div",
            { className: "fd-row-between" },
            h("span", { className: "fd-card-title" }, "4 跳候选快选（手动覆盖不自动跳链）"),
            h("span", { className: `fd-pill is-${TRACK_META[plan.trackInfo.track].tone}` }, TRACK_META[plan.trackInfo.track].short)
          ),
          h(
            "div",
            { className: "fd-hop-list" },
            plan.chain.hops.map((hop) => {
              const isSelected = draft.hopIndex !== null ? draft.hopIndex === hop.hopIndex : Boolean(plan.chain?.selected && plan.chain.selected.hopIndex === hop.hopIndex);
              const cls = isSelected ? "is-selected" : hop.health.includes("cooled") ? "is-cooled" : hop.health === "cap_full" ? "is-full" : "";
              return h(
                "button",
                {
                  key: `${hop.hopIndex}-${hop.agent}-${hop.model}`,
                  type: "button",
                  className: `fd-hop-row is-clickable fd-hop-btn ${cls}`,
                  "data-testid": `confirm-hop-${hop.hopIndex}`,
                  onClick: () => actions.pickConfirmHop(hop.hopIndex)
                },
                h(
                  "div",
                  { className: "fd-row-between" },
                  h(
                    "span",
                    { className: "fd-row fd-gap-4 fd-flex-1" },
                    h("span", { className: "fd-hop-rank" }, hop.hopIndex === 0 ? "主" : `备${hop.hopIndex}`),
                    h("strong", { className: "fd-mono" }, hop.agent),
                    h("span", { className: "fd-muted fd-ellipsis" }, `${hop.model} · ${hop.effort}`)
                  ),
                  h(
                    "span",
                    {
                      className: `fd-pill is-${isSelected ? "info" : hop.health.includes("cooled") ? "danger" : hop.health === "cap_full" ? "warning" : "muted"}`
                    },
                    isSelected ? "已选" : hop.healthLabel
                  )
                ),
                hop.fidelity.notes.length > 0 ? h("div", { className: "fd-muted" }, hop.fidelity.notes[0]) : null
              );
            })
          )
        ) : null,
        plan.autoEscalateWT ? h(
          "div",
          { className: "fd-callout is-warning", "data-testid": "confirm-wt-collision-callout" },
          h(
            "div",
            null,
            h("strong", null, h(Icon, { name: "gitBranch", size: "sm" }), " 碰撞避险 (Q2=A)"),
            `：检测到 #${plan.collisionTicket} 运行中，已自动升格为独立 Ticket Worktree。`
          )
        ) : null,
        h(
          "section",
          { className: "fd-card" },
          h("div", { className: "fd-card-title" }, "派发目标与参数"),
          h(
            "div",
            { className: "fd-grid-2" },
            h(
              "div",
              { className: "fd-field" },
              h("label", { className: "fd-label" }, "派发模式"),
              h(
                "select",
                {
                  className: "fd-select",
                  "data-testid": "confirm-isolation-select",
                  value: plan.isolation,
                  onChange: (ev) => actions.setConfirmDraft({ isolation: ev.target.value })
                },
                h("option", { value: "current" }, "当前工作区新会话"),
                h("option", { value: "new-child" }, "独立 Ticket Worktree")
              )
            ),
            h(
              "div",
              { className: "fd-field" },
              h("label", { className: "fd-label" }, "会话形态 (Surface)"),
              h(
                "select",
                {
                  className: "fd-select",
                  "data-testid": "confirm-surface-select",
                  value: draft.surface,
                  onChange: (ev) => actions.setConfirmDraft({
                    surface: ev.target.value
                  })
                },
                h("option", { value: "auto" }, "跟随 Orca 设置（自动）"),
                h("option", { value: "chat" }, "Chat 会话"),
                h("option", { value: "terminal" }, "终端会话")
              )
            )
          ),
          smart && plan.roleMatch || effectiveLean ? h(
            "div",
            { className: "fd-field" },
            h(
              "div",
              { className: "fd-row-between" },
              h("label", { className: "fd-label" }, "归属角色（默认优先 · 仅写入离线规格）"),
              plan.roleMatch ? h(
                "span",
                {
                  className: `fd-pill is-${plan.roleMatch.assignment.kind === "department" ? "purple" : plan.roleMatch.assignment.kind === "member_skill" ? "info" : "muted"}`,
                  "data-testid": "confirm-assignment-pill"
                },
                plan.roleMatch.assignment.kind === "department" ? `部门: ${plan.roleMatch.assignment.departmentName || plan.roleMatch.role.name}` : plan.roleMatch.assignment.kind === "member_skill" ? `成员: ${plan.roleMatch.role.name}` : `默认 (${plan.roleMatch.role.name})`
              ) : null
            ),
            h(
              "select",
              {
                className: "fd-select",
                "data-testid": "confirm-role-select",
                value: draft.roleKey,
                onChange: (ev) => actions.setConfirmDraft({ roleKey: ev.target.value })
              },
              h(
                "option",
                { value: "" },
                plan.roleMatch ? `自动：${plan.roleMatch.role.name} (${plan.roleMatch.matchSource})` : "默认：实现工程师 (builtin/implementer)"
              ),
              h("option", { value: "default" }, "指定：默认角色"),
              state.routing.departmentIndex.departments.map(
                (d) => h("option", { key: d.roleKey, value: d.roleKey }, `部门: ${d.name}`)
              ),
              roster.map((r) => h("option", { key: r.roleKey, value: r.roleKey }, `${r.name} (${r.roleKey.replace("builtin/", "")} · ${r.personaBytes} B)`)),
              memberSkills.map(
                (s) => h("option", { key: s.key, value: s.key }, `成员: ${s.name} (${s.departmentName})`)
              )
            ),
            plan.roleMatch ? h(
              "div",
              { className: "fd-muted", "data-testid": "confirm-assignment-reason" },
              `归属依据：${plan.roleMatch.assignment.reason}`
            ) : null
          ) : null,
          h("div", { className: "fd-muted" }, `生效解析：${plan.precedence}`)
        ),
        effectiveLean ? h(
          "section",
          { className: "fd-card", "data-testid": "confirm-lean-coding-card" },
          h(
            "div",
            { className: "fd-row-between" },
            h("span", { className: "fd-card-title" }, h(Icon, { name: "shield", size: "sm" }), " 精简编码单次覆写 (ADR-0012)"),
            h(
              "span",
              { className: `fd-pill is-${LEAN_LEVEL_META[effectiveLeanResolved.level].tone}` },
              effectiveLeanResolved.level
            )
          ),
          h(
            "div",
            { className: "fd-field" },
            h("label", { className: "fd-label" }, "本次派发档位（仅单次生效，永不回写预设）"),
            h(
              "select",
              {
                className: "fd-select",
                "data-testid": "confirm-lean-level-select",
                value: draft.leanCodingLevel,
                onChange: (ev) => actions.setConfirmDraft({
                  leanCodingLevel: ev.target.value
                })
              },
              h("option", { value: "" }, `跟随当前档位 (${wsLean.level})`),
              LEAN_CODING_LEVELS.map(
                (lv) => h("option", { key: lv, value: lv }, `${lv} — ${LEAN_LEVEL_META[lv].summaryZh}`)
              )
            )
          ),
          h(
            "div",
            { className: `fd-callout is-${leanBudget.tone}`, "data-testid": "confirm-lean-budget-indicator" },
            h(
              "div",
              { className: "fd-row-between" },
              h("strong", null, "差异化角色注入提示"),
              h("span", { className: "fd-code-chip", "data-testid": "confirm-lean-budget-label" }, leanBudget.label)
            ),
            h("div", null, leanBudget.note),
            h(
              "div",
              { className: "fd-muted" },
              "FLOWDECK-META v3: ",
              h(
                "span",
                { className: "fd-code-chip" },
                effectiveLeanResolved.level === "off" ? "省略 leanLevel" : `leanLevel="${effectiveLeanResolved.level}"`
              ),
              " · Coordinator 0 B"
            )
          )
        ) : null
      ),
      h(
        "div",
        { className: "fd-sticky-actions" },
        h(
          "button",
          {
            type: "button",
            className: "fd-btn is-lg",
            "data-testid": "confirm-dispatch-cancel-btn",
            disabled: isSubmitting,
            onClick: () => actions.closeSubview()
          },
          "取消"
        ),
        h(
          "button",
          {
            type: "button",
            className: "fd-btn is-primary is-lg is-flex",
            "data-testid": "confirm-dispatch-submit-btn",
            disabled: isSubmitting,
            onClick: () => actions.submitConfirmDispatch()
          },
          h(Icon, { name: "play", size: "sm" }),
          isSubmitting ? " 正在派发…" : ` 确认派发 (${selectedAgent})`
        )
      )
    );
  }

  // packages/flowdeck/src/panel/views/MapOrchestrationView.ts
  function renderPlanPrincipleChecklist(checklist, options = {}) {
    const testId = options.testId || "plan-principles-checklist";
    if (!checklist.hasBlocking && checklist.warningCount === 0) {
      return h(
        "section",
        {
          className: "fd-card",
          "data-testid": testId,
          "data-status": "pass"
        },
        h(
          "div",
          { className: "fd-row-between" },
          h("span", { className: "fd-card-title" }, checklist.summaryLine),
          h("span", { className: "fd-pill is-success" }, `${checklist.passedCount}/${checklist.items.length} 通过`)
        )
      );
    }
    const toneClass = checklist.hasBlocking ? "is-danger" : "is-warning";
    const statusAttr = checklist.hasBlocking ? "blocking" : "warning";
    const flaggedItems = checklist.items.filter((i) => i.status !== "pass");
    return h(
      "div",
      {
        className: `fd-callout ${toneClass}`,
        "data-testid": testId,
        "data-status": statusAttr
      },
      h(
        "div",
        { className: "fd-callout-head" },
        h("span", null, checklist.summaryLine),
        h(
          "span",
          { className: `fd-pill ${checklist.hasBlocking ? "is-danger" : "is-warning"}` },
          checklist.hasBlocking ? `${checklist.blockingCount} 项阻止` : `${checklist.warningCount} 项提示`
        )
      ),
      flaggedItems.map(
        (item) => h(
          "div",
          {
            key: item.id,
            className: "fd-row-between fd-wrap",
            "data-testid": `plan-principle-item-${item.id.toLowerCase()}`
          },
          h(
            "div",
            { className: "fd-flex-1" },
            h(
              "strong",
              null,
              `${item.id} [${item.status === "blocking" ? "阻止" : "提示"}] ${item.name}：`
            ),
            item.details.length > 0 ? item.details.join("；") : item.summary,
            item.quickFixHint ? h("div", { className: "fd-muted" }, `建议：${item.quickFixHint}`) : null
          ),
          item.id === "P4" && item.status === "warning" && options.onFixP4ToDefault && item.ticketKeys.length > 0 ? h(
            "div",
            { className: "fd-wrap" },
            item.ticketKeys.map(
              (tk) => h(
                "button",
                {
                  key: tk,
                  type: "button",
                  className: "fd-btn is-sm",
                  "data-testid": `plan-principle-fix-p4-${tk}`,
                  onClick: () => options.onFixP4ToDefault?.(tk)
                },
                `一键改默认 (#${tk})`
              )
            )
          ) : null
        )
      )
    );
  }
  function MapOrchestrationView(props) {
    const { state, actions } = props;
    const ctx = previewContextFromState(state);
    const mapTickets = state.map.containers.length > 0 ? state.map.tickets : state.map.tickets.length > 0 ? state.map.tickets : state.board.tickets;
    const openMapTickets = mapTickets.filter((t) => t.state !== "closed");
    const closedCount = mapTickets.length - openMapTickets.length;
    const isArchived = state.map.mapState === "closed";
    const canLaunch = !isArchived && openMapTickets.length > 0;
    const disabledReason = isArchived ? "当前容器已归档，无法启动编排领队。" : openMapTickets.length === 0 ? closedCount > 0 ? `已排除 ${closedCount} 张已关闭子票，当前无未关闭子票可编排。` : "当前容器暂无可编排子票。" : null;
    const preview = precomputeMapOrchestration(ctx, openMapTickets, state.map.overrides);
    const agents = Object.values(getAgentDescriptors(state.routing.catalog));
    const departments = state.routing.departmentIndex.departments;
    const memberSkills = listMemberSkillsWithDepartment(state.routing.departmentIndex, state.routing.memberSkills);
    const m = preview.metrics;
    const isLaunching = state.ui.busyAction === "launch-coordinator";
    const blockedByPrinciples = canLaunch && preview.checklist.hasBlocking;
    const effectiveDisabledReason = blockedByPrinciples ? preview.checklist.summaryLine : disabledReason;
    const settledStatuses = /* @__PURE__ */ new Set(["completed", "failed", "cancelled", "canceled"]);
    const activeRunTargetByTicket = /* @__PURE__ */ new Map();
    for (const run of state.workroute.runs) {
      if (run.legacy === true || run.id.startsWith("pending-coordinator:")) continue;
      const workersByTask = /* @__PURE__ */ new Map();
      for (const w of run.workers ?? []) {
        if (w.taskId && !workersByTask.has(w.taskId)) {
          workersByTask.set(w.taskId, { dispatchId: w.dispatchId, state: w.state, liveness: w.liveness });
        }
        if (w.ticketKey && !activeRunTargetByTicket.has(w.ticketKey)) {
          const activeTask = (run.tasks ?? []).find(
            (t) => t.id === w.taskId || t.ticketKey === w.ticketKey && !settledStatuses.has(t.status.toLowerCase())
          );
          if (w.liveness === "live" || w.terminalState === "retained" || activeTask) {
            activeRunTargetByTicket.set(w.ticketKey, {
              runId: run.id,
              taskId: activeTask?.id ?? w.taskId,
              dispatchId: w.dispatchId,
              state: activeTask?.status || w.state
            });
          }
        }
      }
      for (const t of run.tasks ?? []) {
        if (!t.ticketKey || t.title.trim() === "等待裁决") continue;
        if (settledStatuses.has(t.status.toLowerCase())) continue;
        if (!activeRunTargetByTicket.has(t.ticketKey)) {
          const w = workersByTask.get(t.id);
          activeRunTargetByTicket.set(t.ticketKey, {
            runId: run.id,
            taskId: t.id,
            dispatchId: w?.dispatchId,
            state: t.status
          });
        }
      }
    }
    const redispatchFeedback = state.map.redispatchFeedback ?? null;
    const redispatchBusyTicket = state.map.redispatchBusyTicket ?? null;
    const skillFollowUpTicket = state.map.skillFollowUpTicket ?? null;
    const skillFollowUpDraft = state.map.skillFollowUpDraft ?? { skillKey: "", text: "" };
    return h(
      Fragment,
      null,
      h(
        "div",
        { className: "fd-subview-header" },
        h(
          "button",
          {
            type: "button",
            className: "fd-icon-btn",
            "data-testid": "subview-back-btn",
            disabled: isLaunching,
            onClick: () => actions.closeSubview()
          },
          h(Icon, { name: "arrowLeft" })
        ),
        h(
          "span",
          { className: "fd-subview-title" },
          `${state.map.mapKey ? `Map #${state.map.mapKey}` : "Map"} · 一键自动分配编排预览`
        )
      ),
      h(
        "div",
        { className: "fd-main", "data-testid": "fd-main" },
        !canLaunch && disabledReason ? h(
          "div",
          { className: "fd-callout is-warning", "data-testid": "map-orch-disabled-callout" },
          h("div", { className: "fd-callout-head" }, h("span", null, "编排入口已禁用")),
          h("div", null, disabledReason)
        ) : null,
        canLaunch ? renderPlanPrincipleChecklist(preview.checklist, {
          onFixP4ToDefault: (ticketKey) => actions.setMapTicketAssignment(ticketKey, "default")
        }) : null,
        redispatchFeedback ? h(
          Fragment,
          null,
          h(
            "div",
            {
              className: `fd-callout ${redispatchFeedback.ok ? "is-info" : "is-danger"}`,
              "data-testid": "map-redispatch-feedback",
              "data-mode": redispatchFeedback.mode
            },
            h(
              "div",
              { className: "fd-callout-head" },
              h(
                "span",
                null,
                redispatchFeedback.mode === "redispatch_new_task" ? `#${redispatchFeedback.ticketKey} 改归属重派` : `#${redispatchFeedback.ticketKey} 同 Worker skill 补充`
              ),
              h(
                "span",
                { className: `fd-pill ${redispatchFeedback.ok ? "is-success" : "is-danger"}` },
                redispatchFeedback.ok ? "已发送" : "已阻止/失败"
              )
            ),
            h("div", null, redispatchFeedback.message),
            redispatchFeedback.followUpCommand ? h("div", { className: "fd-muted" }, `命令：${redispatchFeedback.followUpCommand}`) : null
          ),
          redispatchFeedback.principleChecklist ? renderPlanPrincipleChecklist(redispatchFeedback.principleChecklist, {
            testId: "redispatch-principles-checklist",
            onFixP4ToDefault: (ticketKey) => actions.setMapTicketAssignment(ticketKey, "default")
          }) : null
        ) : null,
        h(
          "section",
          { className: "fd-card", "data-testid": "map-precompute-summary" },
          h(
            "div",
            { className: "fd-row-between" },
            h("span", { className: "fd-card-title" }, h(Icon, { name: "zap", size: "sm" }), " Worker 确定性预计算完成"),
            h("span", { className: "fd-pill is-success" }, "0 路由 MCP")
          ),
          h(
            "div",
            { className: "fd-pills" },
            h("span", { className: "fd-pill is-info" }, `领队载荷 34.9k → ${(m.unifiedChars / 1e3).toFixed(1)}k 字 (-${m.savedPct}%)`),
            h("span", { className: "fd-pill is-muted" }, `约省 ~${(m.savedTokens / 1e3).toFixed(1)}k tok`),
            closedCount > 0 ? h("span", { className: "fd-pill is-muted", "data-testid": "map-orch-excluded-closed" }, `已排除 ${closedCount} 张已关闭子票`) : null
          ),
          h(
            "div",
            { className: "fd-card-sub" },
            "已离线落盘 ",
            h("span", { className: "fd-code-chip" }, "specs/*.md"),
            " + ",
            h("span", { className: "fd-code-chip" }, "plan.json (4跳)"),
            " + ",
            h("span", { className: "fd-code-chip" }, "coordinator-pack.md"),
            "（仅内联 ",
            h("span", { className: "fd-code-chip" }, "retry-1"),
            "；3 次失败触发人工硬门控 Q3=A）。"
          )
        ),
        preview.coordinator.switched ? h(
          "div",
          { className: "fd-callout is-warning", "data-testid": "coordinator-failover-preview" },
          h("div", { className: "fd-callout-head" }, h("span", null, "领队路由自动避险 (Q4=A 诚实披露)")),
          h(
            "div",
            null,
            "Balanced 主跳 ",
            h("strong", null, "claude"),
            " 不可用，启动 Coordinator Chat 时将自动切换至 ",
            h("strong", null, preview.coordinator.hop.agent),
            `（${preview.coordinator.reason}）。`
          )
        ) : h(
          "div",
          { className: "fd-card" },
          h(
            "div",
            { className: "fd-row-between" },
            h("span", { className: "fd-card-title" }, "Coordinator 领队路由 (Balanced)"),
            h("span", { className: "fd-pill is-success" }, `${preview.coordinator.hop.agent} · 就绪`)
          )
        ),
        preview.waves.map(
          (w) => h(
            "section",
            { key: w.waveNum, className: "fd-wave-box", "data-testid": `map-wave-${w.waveNum}` },
            h(
              "div",
              { className: "fd-row-between" },
              h("span", { className: "fd-card-title" }, `波次 ${w.waveNum} (${w.items.length} 票并行)`),
              h("span", { className: "fd-muted fd-nowrap" }, "Deep > Bal > Exec")
            ),
            w.items.map(
              (it) => h(
                "div",
                { key: it.ticket.key, className: "fd-wave-item", "data-testid": `map-wave-ticket-${it.ticket.key}` },
                h(
                  "div",
                  { className: "fd-row-between" },
                  h(
                    "div",
                    { className: "fd-row fd-flex-1" },
                    h("span", { className: "fd-key" }, `#${it.ticket.key}`),
                    h("span", { className: "fd-card-title" }, it.ticket.title)
                  )
                ),
                h(
                  "div",
                  { className: "fd-wrap" },
                  preview.smart ? h("span", { className: `fd-pill is-${TRACK_META[it.trackInfo.track].tone}` }, TRACK_META[it.trackInfo.track].short) : null,
                  it.assignment ? h(
                    "span",
                    {
                      className: `fd-pill is-${it.assignment.kind === "department" ? "purple" : it.assignment.kind === "member_skill" ? "info" : "muted"}`,
                      "data-testid": `map-assignment-pill-${it.ticket.key}`
                    },
                    it.assignment.kind === "department" ? `部门: ${it.assignment.departmentName || it.assignment.roleName}` : it.assignment.kind === "member_skill" ? `成员: ${it.assignment.roleName}` : `默认 (${it.assignment.roleName})`
                  ) : null,
                  h(
                    "span",
                    { className: `fd-pill is-${it.hopIndex > 0 ? "warning" : "info"}` },
                    `${it.selectedAgent}${it.hopIndex > 0 ? ` (备${it.hopIndex})` : ""}`
                  ),
                  h(
                    "span",
                    { className: `fd-pill is-${it.isolation === "new-child" ? "purple" : "muted"}` },
                    it.isolation === "new-child" ? "Ticket Worktree" : "当前工作区"
                  ),
                  it.writeTools ? h("span", { className: "fd-pill is-muted", "data-testid": `map-perm-${it.ticket.key}` }, "可写") : h("span", { className: "fd-pill is-success", "data-testid": `map-perm-${it.ticket.key}` }, "只读清单 ≤80 文件")
                ),
                it.assignment ? h(
                  "div",
                  { className: "fd-muted", "data-testid": `map-assignment-reason-${it.ticket.key}` },
                  `归属依据：${it.assignment.reason}`
                ) : null,
                it.writeConflictNote ? h("div", { className: "fd-muted fd-text-purple" }, it.writeConflictNote) : null,
                it.concEdgeNote ? h("div", { className: "fd-muted fd-text-warning" }, it.concEdgeNote) : null,
                it.fidelityNotes.length > 0 ? h("div", { className: "fd-muted" }, it.fidelityNotes[0]) : null,
                h(
                  "div",
                  { className: "fd-row-between fd-wrap" },
                  preview.smart ? h(
                    "select",
                    {
                      className: "fd-select fd-select-compact",
                      "data-testid": `map-assignment-${it.ticket.key}`,
                      value: state.map.overrides[it.ticket.key]?.roleKey || "",
                      onChange: (ev) => actions.setMapTicketAssignment(it.ticket.key, ev.target.value)
                    },
                    h(
                      "option",
                      { value: "" },
                      `归属: 自动 (${it.assignment?.kind === "department" ? it.assignment.departmentName : "默认"})`
                    ),
                    h("option", { value: "default" }, `指定: 默认 (${TRACK_META[it.trackInfo.track].short})`),
                    departments.map(
                      (d) => h("option", { key: d.roleKey, value: d.roleKey }, `指定部门: ${d.name}`)
                    ),
                    memberSkills.map(
                      (s) => h("option", { key: s.key, value: s.key }, `指定成员: ${s.name} (${s.departmentName})`)
                    )
                  ) : h(
                    "span",
                    { className: "fd-muted fd-ellipsis" },
                    it.retry1 ? `内联 retry-1: ${it.retry1.agent}` : "无次级备用"
                  ),
                  h(
                    "select",
                    {
                      className: "fd-select fd-select-compact",
                      "data-testid": `map-override-${it.ticket.key}`,
                      value: state.map.overrides[it.ticket.key]?.agent || "",
                      onChange: (ev) => actions.setMapTicketAgent(it.ticket.key, ev.target.value)
                    },
                    h("option", { value: "" }, `自动 (${it.selectedAgent})`),
                    agents.map((a) => h("option", { key: a.id, value: a.id }, `手动: ${a.name}`))
                  )
                ),
                (() => {
                  const activeTarget = activeRunTargetByTicket.get(it.ticket.key);
                  if (!activeTarget) return null;
                  const busyThis = redispatchBusyTicket === it.ticket.key;
                  const followUpOpen = skillFollowUpTicket === it.ticket.key;
                  return h(
                    "div",
                    { className: "fd-field", "data-testid": `map-active-task-${it.ticket.key}` },
                    h(
                      "div",
                      { className: "fd-row-between fd-wrap" },
                      h(
                        "span",
                        { className: "fd-muted" },
                        `活动任务：${activeTarget.taskId || activeTarget.runId}${activeTarget.dispatchId ? ` · ${activeTarget.dispatchId}` : ""}（换归属=取消旧任务并新建，不放宽写权限）`
                      ),
                      h(
                        "div",
                        { className: "fd-row fd-wrap" },
                        h(
                          "button",
                          {
                            type: "button",
                            className: "fd-btn is-sm is-primary",
                            disabled: Boolean(redispatchBusyTicket),
                            "data-testid": `map-redispatch-${it.ticket.key}`,
                            onClick: () => actions.redispatchMapTicket(it.ticket.key, {
                              runId: activeTarget.runId,
                              taskId: activeTarget.taskId,
                              dispatchId: activeTarget.dispatchId
                            })
                          },
                          busyThis ? "重派中…" : "改归属并重派"
                        ),
                        activeTarget.dispatchId ? h(
                          "button",
                          {
                            type: "button",
                            className: "fd-btn is-sm",
                            disabled: Boolean(redispatchBusyTicket),
                            "data-testid": `map-skill-followup-toggle-${it.ticket.key}`,
                            onClick: () => actions.toggleMapSkillFollowUp(it.ticket.key)
                          },
                          followUpOpen ? "收起 skill 补充" : "skill 补一句"
                        ) : null
                      )
                    ),
                    followUpOpen && activeTarget.dispatchId ? h(
                      "div",
                      {
                        className: "fd-callout is-info",
                        "data-testid": `map-skill-followup-form-${it.ticket.key}`
                      },
                      h(
                        "div",
                        { className: "fd-muted" },
                        `skill 加载不对时仅给同一 Worker（dispatch:${activeTarget.dispatchId}）补一句话，不新建任务。`
                      ),
                      h(
                        "div",
                        { className: "fd-row fd-wrap" },
                        h(
                          "select",
                          {
                            className: "fd-select fd-select-compact",
                            "data-testid": `map-skill-followup-skill-${it.ticket.key}`,
                            value: skillFollowUpDraft.skillKey,
                            onChange: (ev) => actions.setMapSkillFollowUpDraft({
                              skillKey: ev.target.value
                            })
                          },
                          h("option", { value: "" }, "选择成员 skill（可选）"),
                          memberSkills.map(
                            (s) => h("option", { key: s.key, value: s.key }, `${s.name} (${s.departmentName})`)
                          )
                        ),
                        h("input", {
                          type: "text",
                          className: "fd-input fd-flex-1",
                          placeholder: "补充一句要加载或更正的 skill 说明",
                          "data-testid": `map-skill-followup-input-${it.ticket.key}`,
                          value: skillFollowUpDraft.text,
                          onInput: (ev) => actions.setMapSkillFollowUpDraft({
                            text: ev.target.value
                          })
                        }),
                        h(
                          "button",
                          {
                            type: "button",
                            className: "fd-btn is-sm is-primary",
                            disabled: Boolean(redispatchBusyTicket),
                            "data-testid": `map-skill-followup-send-${it.ticket.key}`,
                            onClick: () => actions.sendMapWorkerSkillFollowUp(it.ticket.key, {
                              runId: activeTarget.runId,
                              dispatchId: activeTarget.dispatchId
                            })
                          },
                          "发给同 Worker"
                        )
                      )
                    ) : null
                  );
                })()
              )
            )
          )
        )
      ),
      h(
        "div",
        { className: "fd-sticky-actions" },
        h(
          "button",
          { type: "button", className: "fd-btn is-lg", disabled: isLaunching, onClick: () => actions.closeSubview() },
          "取消"
        ),
        h(
          "button",
          {
            type: "button",
            className: "fd-btn is-primary is-lg is-flex",
            "data-testid": "launch-coordinator-btn",
            disabled: isLaunching || !canLaunch || blockedByPrinciples,
            title: effectiveDisabledReason || void 0,
            onClick: () => actions.launchMapCoordinator()
          },
          h(Icon, { name: "play", size: "sm" }),
          isLaunching ? " 正在启动编排领队…" : ` 启动编排领队 (${m.ticketCount} 张)`
        )
      )
    );
  }

  // packages/flowdeck/src/panel/views/TicketDetailView.ts
  function renderInlineTokens(text, onLinkClick) {
    const out = [];
    const re = /`([^`\n]+)`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>"')]+)/g;
    let lastIndex = 0;
    let match;
    let idx = 0;
    while ((match = re.exec(text)) !== null) {
      if (match.index > lastIndex) {
        out.push(text.slice(lastIndex, match.index));
      }
      if (match[1] !== void 0) {
        out.push(h("code", { key: `ic-${idx++}` }, match[1]));
      } else if (match[2] !== void 0 && match[3] !== void 0) {
        const url = match[3];
        out.push(
          h(
            "a",
            {
              key: `lk-${idx++}`,
              href: url,
              className: "fd-doc-link",
              rel: "noopener noreferrer",
              title: url,
              onClick: (ev) => {
                ev.preventDefault();
                onLinkClick(url);
              }
            },
            match[2]
          )
        );
      } else if (match[4] !== void 0) {
        const url = match[4];
        out.push(
          h(
            "a",
            {
              key: `bl-${idx++}`,
              href: url,
              className: "fd-doc-link",
              rel: "noopener noreferrer",
              title: url,
              onClick: (ev) => {
                ev.preventDefault();
                onLinkClick(url);
              }
            },
            url
          )
        );
      }
      lastIndex = match.index + match[0].length;
    }
    if (lastIndex < text.length) {
      out.push(text.slice(lastIndex));
    }
    return out;
  }
  function renderStructuredTicketBody(raw, onLinkClick) {
    const normalized = raw.replace(/\r\n?/g, "\n");
    if (!normalized.trim()) {
      return [h("p", { key: "empty", className: "fd-muted" }, "（暂无正文内容）")];
    }
    const lines = normalized.split("\n");
    const blocks = [];
    let i = 0;
    let blockKey = 0;
    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();
      if (!trimmed) {
        i += 1;
        continue;
      }
      if (trimmed.startsWith("```")) {
        const codeLines = [];
        i += 1;
        while (i < lines.length && !lines[i].trim().startsWith("```")) {
          codeLines.push(lines[i]);
          i += 1;
        }
        if (i < lines.length) i += 1;
        blocks.push(
          h("pre", { key: `pre-${blockKey++}` }, h("code", null, codeLines.join("\n")))
        );
        continue;
      }
      const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
      if (headingMatch) {
        const tag = headingMatch[1].length === 1 ? "h1" : headingMatch[1].length === 2 ? "h2" : "h3";
        blocks.push(
          h(tag, { key: `h-${blockKey++}` }, ...renderInlineTokens(headingMatch[2].trim(), onLinkClick))
        );
        i += 1;
        continue;
      }
      if (/^\s*[-*]\s+/.test(line)) {
        const items = [];
        let itemIdx = 0;
        while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
          const text = lines[i].replace(/^\s*[-*]\s+/, "");
          items.push(h("li", { key: `uli-${itemIdx++}` }, ...renderInlineTokens(text, onLinkClick)));
          i += 1;
        }
        blocks.push(h("ul", { key: `ul-${blockKey++}` }, ...items));
        continue;
      }
      if (/^\s*\d+\.\s+/.test(line)) {
        const items = [];
        let itemIdx = 0;
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          const text = lines[i].replace(/^\s*\d+\.\s+/, "");
          items.push(h("li", { key: `oli-${itemIdx++}` }, ...renderInlineTokens(text, onLinkClick)));
          i += 1;
        }
        blocks.push(h("ol", { key: `ol-${blockKey++}` }, ...items));
        continue;
      }
      const paraLines = [trimmed];
      i += 1;
      while (i < lines.length && lines[i].trim() !== "" && !lines[i].trim().startsWith("```") && !/^#{1,3}\s+/.test(lines[i].trim()) && !/^\s*[-*]\s+/.test(lines[i]) && !/^\s*\d+\.\s+/.test(lines[i])) {
        paraLines.push(lines[i].trim());
        i += 1;
      }
      blocks.push(
        h("p", { key: `p-${blockKey++}` }, ...renderInlineTokens(paraLines.join(" "), onLinkClick))
      );
    }
    return blocks;
  }
  function TicketDetailView(props) {
    const { state, actions } = props;
    const detail = state.ui.ticketDetail;
    const smart = getEffectiveSmartRouting(state.routing.config, state.workspace.preset);
    const detailDepth = state.ui.subviewStack.filter((s) => s.kind === "ticket-detail").length;
    if (!detail) {
      return h(
        Fragment,
        null,
        h(
          "div",
          { className: "fd-subview-header" },
          h(
            "button",
            {
              type: "button",
              className: "fd-icon-btn",
              "data-testid": "subview-back-btn",
              onClick: () => actions.closeSubview()
            },
            h(Icon, { name: "arrowLeft" })
          ),
          h("span", { className: "fd-subview-title" }, "工单详情")
        ),
        h(
          "div",
          { className: "fd-main", "data-testid": "fd-main" },
          h("div", { className: "fd-card fd-empty-state" }, h("div", { className: "fd-muted" }, "未选择工单"))
        )
      );
    }
    const isClosed = detail.state === "closed";
    const runtimeVisual = isClosed ? null : getTicketRuntimeVisual(detail.ticketKey, state.workroute);
    const takeover = isClosed ? null : resolveTakeoverTarget(detail.ticketKey, state.workroute);
    const isBusy = Boolean(state.ui.dispatchBusyTickets[detail.ticketKey]);
    return h(
      Fragment,
      null,
      h(
        "div",
        { className: "fd-subview-header", "data-testid": "ticket-detail-header" },
        h(
          "button",
          {
            type: "button",
            className: "fd-icon-btn",
            "data-testid": "subview-back-btn",
            title: detailDepth > 1 ? "返回上一张工单详情" : "返回列表",
            onClick: () => actions.closeSubview()
          },
          h(Icon, { name: "arrowLeft" })
        ),
        h("span", { className: "fd-subview-title" }, `#${detail.ticketKey} · 工单详情`),
        detailDepth > 1 ? h(
          "span",
          { className: "fd-pill is-muted fd-no-shrink", "data-testid": "ticket-detail-depth" },
          `第 ${detailDepth}/${MAX_TICKET_DETAIL_DEPTH} 层`
        ) : null,
        detail.url ? h(
          "button",
          {
            type: "button",
            className: "fd-btn is-xs is-ghost fd-no-shrink",
            "data-testid": "ticket-detail-copy-url-btn",
            title: detail.url,
            onClick: () => actions.copyText(detail.url, "工单链接")
          },
          h(Icon, { name: "externalLink", size: "sm" }),
          " 复制链接"
        ) : null
      ),
      h(
        "div",
        { className: "fd-main", "data-testid": "ticket-detail-view" },
        h(
          "section",
          { className: "fd-card" },
          h(
            "div",
            { className: "fd-row-between" },
            h("span", { className: "fd-key" }, `#${detail.ticketKey}`),
            h(
              "div",
              { className: "fd-row" },
              runtimeVisual ? h(
                "span",
                { className: `fd-pill is-${runtimeVisual.tone}` },
                h("span", { className: `fd-status-dot is-${runtimeVisual.tone}${runtimeVisual.pulse ? " is-pulse" : ""}` }),
                runtimeVisual.label
              ) : null,
              h(
                "span",
                { className: `fd-pill is-${isClosed ? "muted" : "success"}` },
                isClosed ? "已关闭" : "进行中"
              )
            )
          ),
          h("div", { className: "fd-card-title fd-ws-normal" }, detail.title),
          detail.labels.length > 0 ? h(
            "div",
            { className: "fd-pills" },
            detail.labels.map(
              (lbl) => h("span", { key: lbl, className: "fd-pill is-muted" }, lbl)
            )
          ) : null,
          detail.blockedBy.length > 0 ? h(
            "div",
            { className: "fd-pills", "data-testid": "ticket-detail-blockers" },
            h("span", { className: "fd-muted" }, "前置依赖："),
            detail.blockedBy.map(
              (b) => h(
                "button",
                {
                  key: b.key,
                  type: "button",
                  className: `fd-btn is-xs ${b.state === "closed" ? "is-ghost" : ""}`,
                  "data-testid": `ticket-detail-blocker-${b.key}`,
                  title: b.title || `查看 #${b.key}`,
                  onClick: () => actions.openTicketDetail(b.key, detail.sourceTab)
                },
                `#${b.key}${b.state === "closed" ? " (已完成)" : ""}`
              )
            )
          ) : null,
          detail.commentsCount > 0 ? h("div", { className: "fd-muted" }, `评论数：${detail.commentsCount}`) : null
        ),
        detail.error ? h(
          "div",
          { className: "fd-callout is-danger", "data-testid": "ticket-detail-error" },
          h(
            "div",
            { className: "fd-callout-head" },
            h("span", null, "读取正文失败"),
            h(
              "button",
              {
                type: "button",
                className: "fd-btn is-xs",
                "data-testid": "ticket-detail-retry-btn",
                onClick: () => actions.refreshTicketDetail()
              },
              "重试"
            )
          ),
          h("div", null, detail.error)
        ) : null,
        h(
          "section",
          { className: "fd-card" },
          h(
            "div",
            { className: "fd-row-between" },
            h("span", { className: "fd-card-title" }, "正文与规格描述"),
            detail.loading ? h("span", { className: "fd-muted" }, "同步中…") : null
          ),
          detail.loading && !detail.body ? h(
            "div",
            { className: "fd-field", "aria-busy": "true", "data-testid": "ticket-detail-skeleton" },
            h("span", { className: "fd-skeleton-line", style: { width: "55%" } }),
            h("span", { className: "fd-skeleton-line", style: { width: "92%" } }),
            h("span", { className: "fd-skeleton-line", style: { width: "78%" } })
          ) : h(
            "div",
            { className: "fd-doc", "data-testid": "ticket-detail-body" },
            ...renderStructuredTicketBody(detail.body, (url) => actions.copyText(url, "链接"))
          )
        )
      ),
      h(
        "div",
        { className: "fd-sticky-actions" },
        takeover ? h(
          "button",
          {
            type: "button",
            className: "fd-btn is-primary is-flex",
            "data-testid": "ticket-detail-takeover-btn",
            onClick: () => actions.takeOverTicket(detail.ticketKey, "detail")
          },
          takeover.verb
        ) : [
          h(
            "button",
            {
              key: "quick",
              type: "button",
              className: "fd-btn is-primary is-flex",
              disabled: isBusy,
              "data-testid": "ticket-detail-dispatch-btn",
              onClick: () => actions.quickDispatch(detail.ticketKey)
            },
            h(Icon, { name: "play", size: "sm" }),
            isBusy ? " 派发中…" : smart ? " 自动派发" : " 派发"
          ),
          h(
            "button",
            {
              key: "confirm",
              type: "button",
              className: "fd-btn",
              disabled: isBusy,
              "data-testid": "ticket-detail-confirm-btn",
              onClick: () => actions.openConfirmDispatch(detail.ticketKey)
            },
            "覆盖参数"
          )
        ],
        h(
          "button",
          {
            type: "button",
            className: "fd-btn is-ghost",
            onClick: () => actions.copyText(`#${detail.ticketKey}`, "工单编号")
          },
          h(Icon, { name: "copy", size: "sm" })
        )
      )
    );
  }

  // packages/flowdeck/src/panel/views/EnvSettingsView.ts
  function RoleRosterCard(props) {
    const { state, actions } = props;
    const roster = getActiveRoster(state.routing.config, state.routing.rosterExtra, state.routing.rosterLive);
    const memberSkills = listMemberSkillsWithDepartment(state.routing.departmentIndex, state.routing.memberSkills);
    const q = state.routing.rosterQuery.trim().toLowerCase();
    const filtered = roster.filter(
      (r) => !q || r.name.toLowerCase().includes(q) || r.roleKey.toLowerCase().includes(q) || r.summary.toLowerCase().includes(q) || r.keywords.some((k) => k.toLowerCase().includes(q))
    );
    const filteredSkills = memberSkills.filter(
      (s) => !q || s.name.toLowerCase().includes(q) || s.key.toLowerCase().includes(q) || s.departmentName.toLowerCase().includes(q) || s.scope.toLowerCase().includes(q)
    );
    const primarySource = state.routing.config.prompts.sources[0];
    const packEnabled = Boolean(primarySource?.enabled);
    return h(
      "section",
      { className: "fd-card", id: "role-roster-anchor", "data-testid": "role-roster-card" },
      h(
        "div",
        { className: "fd-row-between" },
        h("span", { className: "fd-card-title" }, h(Icon, { name: "users", size: "sm" }), ` 角色名录 (${roster.length})`),
        h(
          "div",
          { className: "fd-row" },
          h(
            "button",
            {
              type: "button",
              className: "fd-btn is-sm is-ghost",
              "data-testid": "refresh-roster-btn",
              disabled: state.routing.rosterLoading,
              title: "重新扫描内置、外部角色包与自定义覆盖目录",
              onClick: () => actions.refreshRoster()
            },
            h(Icon, { name: "refresh", size: "sm" }),
            state.routing.rosterLoading ? " 刷新中" : " 刷新"
          ),
          h(
            "button",
            {
              type: "button",
              className: "fd-btn is-sm",
              "data-testid": "toggle-roster-btn",
              onClick: () => actions.toggleRoster()
            },
            state.routing.rosterExpanded ? "收起" : "展开管理"
          )
        )
      ),
      h(
        "div",
        { className: "fd-card-sub" },
        "默认优先（3 个轨道默认角色），受 ",
        h("span", { className: "fd-code-chip" }, "modules.smartRouting"),
        " 统一纳管；导入角色作为成员 skill 按部门索引，正文不动（≤3 KiB · 领队 0 B）。"
      ),
      state.routing.rosterExpanded ? [
        primarySource ? h(
          "div",
          { key: "pack-toggle", className: "fd-row-between" },
          h("span", { className: "fd-label" }, `挂载外部角色包 (${primarySource.label || primarySource.id})`),
          h("button", {
            type: "button",
            className: "fd-switch",
            role: "switch",
            "aria-checked": packEnabled ? "true" : "false",
            "data-testid": "toggle-pack-source-btn",
            onClick: () => actions.togglePackSource(primarySource.id)
          })
        ) : null,
        h(
          "div",
          { key: "roster-search", className: "fd-search-wrap" },
          h("span", { className: "fd-search-icon" }, h(Icon, { name: "search", size: "sm" })),
          h("input", {
            className: "fd-input",
            type: "text",
            placeholder: "搜索角色名 / 关键词…",
            "data-testid": "roster-search-input",
            value: state.routing.rosterQuery,
            onInput: (ev) => actions.setRosterQuery(ev.target.value)
          })
        ),
        ...filtered.length > 0 ? filtered.map((r) => {
          const safeId = r.roleKey.replace(/\//g, "-");
          const layerTone = r.layer === "workspace-override" ? "purple" : r.layer === "global-override" ? "success" : r.layer === "user-pack" ? "info" : "muted";
          return h(
            "div",
            { key: r.roleKey, className: "fd-hop-row", "data-testid": `roster-item-${safeId}` },
            h(
              "div",
              { className: "fd-row-between" },
              h("strong", { className: "fd-fs-115" }, r.name),
              h(
                "span",
                {
                  className: `fd-pill is-${layerTone}`
                },
                r.layer
              )
            ),
            h("div", { className: "fd-muted" }, r.summary),
            h(
              "div",
              { className: "fd-row-between" },
              h(
                "span",
                { className: "fd-mono fd-muted fd-ellipsis", title: r.roleKey },
                r.personaBytes > 0 ? `${r.roleKey} · ${r.personaBytes} B` : r.roleKey
              ),
              h(
                "select",
                {
                  className: "fd-select fd-select-compact",
                  "data-testid": `roster-track-${safeId}`,
                  value: r.track,
                  onChange: (ev) => actions.setRoleTrack(r.roleKey, ev.target.value)
                },
                h("option", { value: "deep" }, "Deep"),
                h("option", { value: "balanced" }, "Balanced"),
                h("option", { value: "execution" }, "Exec")
              )
            )
          );
        }) : [
          h(
            "div",
            { key: "roster-empty", className: "fd-muted" },
            "未匹配到角色，可调整关键词或点击右上角「刷新」重新扫描。"
          )
        ],
        state.routing.departmentIndex.departments.length > 0 ? h(
          "div",
          { key: "departments-section", className: "fd-mt-4", "data-testid": "departments-manage-list" },
          h(
            "div",
            { className: "fd-row-between" },
            h("span", { className: "fd-label" }, `部门管理 (${state.routing.departmentIndex.departments.length})`),
            h("span", { className: "fd-muted" }, "可改名、编辑管辖用词、解散或挪动成员")
          ),
          ...state.routing.departmentIndex.departments.map(
            (dept) => h(
              "div",
              {
                key: dept.id,
                className: "fd-hop-row",
                "data-testid": `department-row-${dept.id}`
              },
              h(
                "div",
                { className: "fd-row-between fd-gap-4" },
                h("input", {
                  type: "text",
                  className: "fd-input fd-flex-1",
                  "aria-label": `部门名称 ${dept.name}`,
                  "data-testid": `dept-rename-input-${dept.id}`,
                  value: dept.name,
                  onChange: (ev) => {
                    const nextName = ev.target.value.trim();
                    if (nextName && nextName !== dept.name) {
                      actions.renameDepartment(dept.id, nextName);
                    }
                  }
                }),
                h("span", { className: "fd-pill is-purple fd-nowrap" }, `${dept.members.length} 成员`),
                h(
                  "button",
                  {
                    type: "button",
                    className: "fd-btn is-sm is-ghost",
                    "data-testid": `dept-scope-edit-btn-${dept.id}`,
                    onClick: () => state.routing.scopeDraft.deptId === dept.id ? actions.closeDepartmentScopeEditor() : actions.openDepartmentScopeEditor(dept.id)
                  },
                  "编辑管辖用词"
                ),
                h(
                  "button",
                  {
                    type: "button",
                    className: "fd-btn is-sm is-ghost",
                    "data-testid": `dept-dissolve-btn-${dept.id}`,
                    onClick: () => actions.dissolveDepartment(dept.id)
                  },
                  "解散"
                )
              ),
              state.routing.scopeDraft.deptId === dept.id ? h(
                "div",
                { className: "fd-mt-2", "data-testid": `dept-scope-editor-${dept.id}` },
                h("div", { className: "fd-label" }, "中文管辖词（用「、」或换行分隔）"),
                h("textarea", {
                  className: "fd-input",
                  rows: 2,
                  "aria-label": `中文管辖词 ${dept.name}`,
                  "data-testid": `dept-scope-zh-${dept.id}`,
                  value: state.routing.scopeDraft.zh,
                  onChange: (ev) => actions.updateDepartmentScopeDraft({ zh: ev.target.value })
                }),
                h("div", { className: "fd-label fd-mt-2" }, "英文管辖词（用逗号或换行分隔）"),
                h("textarea", {
                  className: "fd-input",
                  rows: 2,
                  "aria-label": `英文管辖词 ${dept.name}`,
                  "data-testid": `dept-scope-en-${dept.id}`,
                  value: state.routing.scopeDraft.en,
                  onChange: (ev) => actions.updateDepartmentScopeDraft({ en: ev.target.value })
                }),
                h(
                  "div",
                  { className: "fd-row fd-gap-4 fd-mt-2" },
                  h(
                    "button",
                    {
                      type: "button",
                      className: "fd-btn is-sm",
                      "data-testid": `dept-scope-save-btn-${dept.id}`,
                      onClick: () => {
                        const zh = state.routing.scopeDraft.zh.split(/[、\n,;；]/).map((t) => t.trim()).filter((t) => t.length > 0);
                        const en = state.routing.scopeDraft.en.split(/[\n,;；]/).map((t) => t.trim()).filter((t) => t.length > 0);
                        actions.setDepartmentScope(dept.id, zh, en);
                        actions.closeDepartmentScopeEditor();
                      }
                    },
                    "保存"
                  ),
                  h(
                    "button",
                    {
                      type: "button",
                      className: "fd-btn is-sm is-ghost",
                      "data-testid": `dept-scope-cancel-btn-${dept.id}`,
                      onClick: () => actions.closeDepartmentScopeEditor()
                    },
                    "取消"
                  )
                )
              ) : null,
              dept.scopeTerms.length > 0 ? h("div", { className: "fd-muted" }, `管辖词：${dept.scopeTerms.join("、")}`) : null,
              (dept.scopeTermsEn?.length ?? 0) > 0 ? h("div", { className: "fd-muted" }, `管辖词（EN）：${dept.scopeTermsEn?.join(", ")}`) : null
            )
          )
        ) : null,
        h(
          "div",
          { key: "member-skills-section", className: "fd-mt-4", "data-testid": "member-skills-list" },
          h(
            "div",
            { className: "fd-row-between" },
            h("span", { className: "fd-label" }, `成员 skill (${memberSkills.length})`),
            h("span", { className: "fd-muted" }, "不直接参与名录匹配，按部门或「其他」归类")
          ),
          ...filteredSkills.length > 0 ? filteredSkills.map((s) => {
            const safeSkillId = s.key.replace(/\//g, "-");
            const deptTone = s.departmentId ? "purple" : "muted";
            return h(
              "div",
              {
                key: s.key,
                className: "fd-row-between fd-hop-row fd-gap-4",
                "data-testid": `member-skill-row-${safeSkillId}`
              },
              h(
                "span",
                { className: "fd-ellipsis fd-flex-1" },
                h("strong", { className: "fd-fs-115" }, s.name),
                " ",
                h("span", { className: "fd-mono fd-muted" }, s.key)
              ),
              h(
                "div",
                { className: "fd-row fd-gap-4 fd-nowrap" },
                h(
                  "span",
                  {
                    className: `fd-pill is-${deptTone} fd-nowrap`,
                    "data-testid": `member-skill-dept-${safeSkillId}`
                  },
                  s.departmentName || "其他"
                ),
                state.routing.departmentIndex.departments.length > 0 ? h(
                  "select",
                  {
                    className: "fd-select fd-select-compact",
                    "aria-label": `挪动成员 ${s.name}`,
                    "data-testid": `member-skill-move-${safeSkillId}`,
                    value: s.departmentId || "",
                    onChange: (ev) => {
                      const val = ev.target.value.trim();
                      actions.moveMemberSkill(s.key, val || null);
                    }
                  },
                  h("option", { value: "" }, "挪到: 其他"),
                  state.routing.departmentIndex.departments.map(
                    (d) => h("option", { key: d.id, value: d.id }, `挪到: ${d.name}`)
                  )
                ) : null
              )
            );
          }) : [
            h(
              "div",
              { key: "member-skills-empty", className: "fd-muted" },
              memberSkills.length === 0 ? "暂无已导入成员 skill。" : "未匹配到成员 skill。"
            )
          ]
        )
      ] : null
    );
  }
  function RoutingSection(props) {
    const { state, actions } = props;
    const ctx = previewContextFromState(state);
    const { config, catalog, trackEdit, capsExpanded, fidelityBannerExpanded } = state.routing;
    const rosterCount = getActiveRoster(config, state.routing.rosterExtra, state.routing.rosterLive).length;
    const agents = Object.values(getAgentDescriptors(catalog));
    const trackIds = ["deep", "balanced", "execution"];
    return h(
      Fragment,
      null,
      h(
        "section",
        { className: "fd-card", "data-testid": "routing-master-card" },
        h(
          "div",
          { className: "fd-row-between" },
          h("span", { className: "fd-card-title" }, h(Icon, { name: "zap", size: "sm" }), " 智能路由模块 (总开关)"),
          h("button", {
            type: "button",
            className: "fd-switch",
            role: "switch",
            "aria-checked": config.modules.smartRouting ? "true" : "false",
            "data-testid": "master-smart-routing-switch",
            onClick: () => actions.toggleMasterSmartRouting()
          })
        ),
        h(
          "div",
          { className: "fd-card-sub" },
          "关闭即无损退化为纯净工单/技能工作流；新开启的会话将不再加载 flowdeck_routing 工具，配置与冷却记录保留不删。"
        ),
        h(
          "div",
          { className: "fd-wrap" },
          h(
            "button",
            {
              type: "button",
              className: "fd-btn is-sm",
              "data-testid": "auto-recommend-tracks-btn",
              onClick: () => actions.autoRecommendTracks()
            },
            "智能推荐三轨"
          ),
          h(
            "button",
            {
              type: "button",
              className: "fd-btn is-sm",
              onClick: () => {
                if (!state.routing.rosterExpanded) actions.toggleRoster();
              }
            },
            `角色名录 (${rosterCount})`
          ),
          h(
            "button",
            {
              type: "button",
              className: "fd-btn is-sm is-ghost",
              onClick: () => actions.toggleFidelityBanner()
            },
            fidelityBannerExpanded ? "收起" : "Q3=B 保真说明"
          )
        ),
        fidelityBannerExpanded ? h(
          "div",
          { className: "fd-callout is-info" },
          "dsh 在 Path A 自动剥离模型/强度，Path B 锁 Chat；opencode 新建 Worktree 剥离模型，--retry-of 复用保留；claude ultracode 在 Path A 降档 high。"
        ) : null
      ),
      h(WaterlineCooldownPanel, { prefix: "env", state, actions }),
      h(
        "section",
        { className: "fd-card", "data-testid": "tracks-summary-card" },
        h("div", { className: "fd-card-title" }, "三轨主路由与 4 跳备用链"),
        trackIds.map((tid) => {
          const chain = compileFallbackChain(ctx, tid, null, "path-b", "current");
          const isEditing = trackEdit === tid;
          const trackCfg = config.routing.tracks[tid];
          return h(
            "div",
            { key: tid, className: "fd-hop-row", "data-testid": `track-summary-${tid}` },
            h(
              "div",
              { className: "fd-row-between" },
              h(
                "span",
                { className: "fd-wrap" },
                h("span", { className: `fd-pill is-${TRACK_META[tid].tone}` }, TRACK_META[tid].label),
                h("strong", { className: "fd-mono" }, chain.hops[0]?.agent || trackCfg.agent)
              ),
              h(
                "button",
                {
                  type: "button",
                  className: "fd-btn is-sm is-ghost",
                  "data-testid": `track-edit-btn-${tid}`,
                  onClick: () => actions.toggleTrackEdit(tid)
                },
                isEditing ? "完成" : "编辑"
              )
            ),
            h(
              "div",
              { className: "fd-muted" },
              `备链：${chain.hops.slice(1).map((hp) => `${hp.agent}${hp.health !== "ready" ? `(${hp.health === "cap_full" ? "满" : "冷"})` : ""}`).join(" → ") || "未配置"}`
            ),
            isEditing ? h(
              "div",
              { className: "fd-hop-list fd-mt-4", "data-testid": `track-editor-${tid}` },
              h(
                "div",
                { className: "fd-field" },
                h("label", { className: "fd-label" }, "主路由 Agent (跳 0)"),
                h(
                  "select",
                  {
                    className: "fd-select",
                    value: trackCfg.agent,
                    onChange: (ev) => actions.setTrackPrimaryAgent(tid, ev.target.value)
                  },
                  agents.map((a) => h("option", { key: a.id, value: a.id }, a.name))
                )
              ),
              (trackCfg.fallbacks || []).slice(0, 3).map(
                (fb, idx) => h(
                  "div",
                  { key: `${tid}-fb-${idx}`, className: "fd-field" },
                  h("label", { className: "fd-label" }, `备用跳 ${idx + 1}`),
                  h(
                    "select",
                    {
                      className: "fd-select",
                      value: fb.agent,
                      onChange: (ev) => actions.setTrackHop(tid, idx, { agent: ev.target.value })
                    },
                    agents.map((a) => h("option", { key: a.id, value: a.id }, `${a.name} (${a.models[0] || "auto"})`))
                  )
                )
              )
            ) : null
          );
        })
      ),
      h(
        "section",
        { className: "fd-card", "data-testid": "concurrency-policy-card" },
        h(
          "div",
          { className: "fd-row-between" },
          h("span", { className: "fd-card-title" }, "并发上限与溢出策略"),
          h(
            "button",
            {
              type: "button",
              className: "fd-btn is-sm is-ghost",
              onClick: () => actions.toggleCapsCard()
            },
            capsExpanded ? "收起" : "展开"
          )
        ),
        h(
          "div",
          { className: "fd-card-sub" },
          "默认策略：",
          h(
            "span",
            { className: "fd-code-chip" },
            config.routing.concurrency.overflowPolicy === "spillover" ? "满并发同波溢出分流" : "保守串行排队"
          )
        ),
        capsExpanded ? h(
          "div",
          { className: "fd-grid-2" },
          h(
            "div",
            { className: "fd-field" },
            h("label", { className: "fd-label" }, "溢出策略"),
            h(
              "select",
              {
                className: "fd-select",
                value: config.routing.concurrency.overflowPolicy,
                onChange: (ev) => actions.setOverflowPolicy(ev.target.value)
              },
              h("option", { value: "spillover" }, "同波溢出分流 (推荐)"),
              h("option", { value: "serial" }, "保守串行排队")
            )
          ),
          h(
            "div",
            { className: "fd-field" },
            h("label", { className: "fd-label" }, "claude 并发上限"),
            h(
              "select",
              {
                className: "fd-select",
                value: String(config.routing.agentPolicies.claude?.maxConcurrent ?? 0),
                onChange: (ev) => {
                  const n = Number(ev.target.value);
                  actions.setAgentMaxConcurrent("claude", n === 0 ? null : n);
                }
              },
              h("option", { value: "1" }, "1"),
              h("option", { value: "2" }, "2"),
              h("option", { value: "3" }, "3"),
              h("option", { value: "0" }, "不限")
            )
          )
        ) : null
      ),
      h(RoleRosterCard, { state, actions })
    );
  }
  function EnvSettingsView(props) {
    const { state, actions } = props;
    const smart = getEffectiveSmartRouting(state.routing.config, state.workspace.preset);
    const requestedSec = state.ui.subview?.kind === "env-settings" ? state.ui.subview.section : "env";
    const segments = smart ? [
      { id: "env", label: "环境" },
      { id: "routing", label: "路由" },
      { id: "skills", label: "技能" },
      { id: "settings", label: "设置" }
    ] : [
      { id: "env", label: "环境" },
      { id: "skills", label: "技能" },
      { id: "settings", label: "设置" }
    ];
    const activeSec = segments.some((s) => s.id === requestedSec) ? requestedSec : "env";
    const agents = Object.values(getAgentDescriptors(state.routing.catalog));
    const co = state.workspace.coexistence;
    const coexistenceDetected = co.legacyDeckInstalled || co.legacyTarInstalled;
    const effectiveLean = getEffectiveLeanCoding(state.routing.config, state.workspace.preset);
    const globalLeanEnabled = Boolean(state.routing.config.modules.leanCoding);
    const globalLeanLevel = state.routing.config.leanCoding?.defaultLevel || DEFAULT_LEAN_CODING_LEVEL;
    const bandBridgeEnabled = Boolean(state.routing.config.leanCoding?.bandBridge);
    const resolvedLean = resolveEffectiveLeanCodingLevel(state.routing.config, state.workspace.preset);
    const leanRules = state.workspace.leanRulesStatus;
    const leanRulesStatus = leanRules?.status || "absent";
    const leanRulesMeta = formatLeanRulesStatusMeta(leanRulesStatus, leanRules?.blockLevel, resolvedLean.level);
    const extPonytail = state.workspace.externalPonytailCoexistence;
    const extPonytailDetected = Boolean(extPonytail?.detected);
    const showLeanRulesCard = effectiveLean || leanRulesStatus !== "absent";
    const hygieneSnap = state.workroute.hygieneSnapshot;
    const covStateMeta = formatCoverageState(hygieneSnap?.coverage?.state || (effectiveLean ? "unobserved" : "unobserved"));
    let body;
    if (activeSec === "routing") {
      body = h(RoutingSection, { state, actions });
    } else if (activeSec === "env") {
      body = h(
        Fragment,
        null,
        h(
          "section",
          { className: "fd-card" },
          h(
            "div",
            { className: "fd-row-between" },
            h("span", { className: "fd-card-title" }, "工单后端与宿主兼容"),
            h(
              "span",
              { className: `fd-pill is-${state.workspace.checksSummary.status === "ok" ? "success" : "warning"}` },
              state.workspace.checksSummary.detail
            )
          ),
          h(
            "div",
            { className: "fd-card-sub" },
            "后端：",
            h("span", { className: "fd-code-chip" }, state.workspace.backendId)
          ),
          h(
            "div",
            { className: "fd-card-sub" },
            "Orca 兼容层：",
            h("span", { className: "fd-code-chip" }, "1.4.315 · Host API 1.10"),
            " · 8 权限 / 1 只观测 Hook · 已防护 ",
            h("span", { className: "fd-code-chip" }, "relayed-wsl:"),
            " · 工具前缀 ",
            h("span", { className: "fd-code-chip" }, "flowdeck_*")
          ),
          h(
            "div",
            { className: "fd-wrap" },
            h(
              "button",
              { type: "button", className: "fd-btn is-sm", onClick: () => actions.runChecks() },
              h(Icon, { name: "refresh", size: "sm" }),
              " 运行环境检查"
            ),
            h(
              "button",
              { type: "button", className: "fd-btn is-sm", onClick: () => actions.applyRulesOptIn("write") },
              "写入 AGENTS.md 规则"
            )
          )
        ),
        h(
          "section",
          { className: "fd-card", "data-testid": "env-lean-summary-card" },
          h(
            "div",
            { className: "fd-row-between" },
            h("span", { className: "fd-card-title" }, "AGENTS.md 双规则块与精简编码"),
            h(
              "button",
              {
                type: "button",
                className: "fd-btn is-xs",
                onClick: () => actions.openEnvSection("settings")
              },
              "前往设置"
            )
          ),
          h(
            "div",
            { className: "fd-card-sub" },
            "核心块 ",
            h("span", { className: "fd-code-chip" }, "flowdeck:rules"),
            " 独立运行 · 精简块 ",
            h("span", { className: "fd-code-chip" }, "flowdeck:lean-coding"),
            `：${leanRulesMeta.badge}（当前模块：${effectiveLean ? `开启 · ${resolvedLean.level}` : "关闭"}）。`
          )
        ),
        extPonytailDetected ? h(
          "section",
          { className: "fd-callout is-warning", "data-testid": "env-external-ponytail-callout" },
          h(
            "div",
            { className: "fd-callout-head" },
            h("span", null, h(Icon, { name: "alertTriangle", size: "sm" }), " 外部 Ponytail 只读共存提醒")
          ),
          h(
            "div",
            null,
            "检测到本机外部独立 Ponytail 技能或 ~/.claude/settings.json Hook；FlowDeck 仅只读探测，绝不改写外部配置。"
          )
        ) : null,
        coexistenceDetected ? h(
          "section",
          { className: "fd-callout is-warning", "data-testid": "env-coexistence-card" },
          h("div", { className: "fd-callout-head" }, h("span", null, "旧插件共存卸载建议 (ADR-0008 Q4=A)")),
          h(
            "div",
            { className: "fd-mono fd-fs-105" },
            h("div", null, "orca plugin uninstall mattpocock-deck"),
            h("div", null, "orca plugin uninstall team-agent-router")
          ),
          h(
            "div",
            { className: "fd-wrap" },
            h(
              "button",
              {
                type: "button",
                className: "fd-btn is-sm",
                onClick: () => actions.copyText(
                  "orca plugin uninstall mattpocock-deck && orca plugin uninstall team-agent-router",
                  "卸载命令"
                )
              },
              h(Icon, { name: "copy", size: "sm" }),
              " 复制卸载命令"
            ),
            h(
              "button",
              {
                type: "button",
                className: "fd-btn is-sm",
                onClick: () => actions.simulateUninstallLegacy()
              },
              "模拟已完成卸载"
            )
          )
        ) : null
      );
    } else if (activeSec === "skills") {
      body = h(
        Fragment,
        null,
        h(
          "section",
          { className: "fd-card" },
          h(
            "div",
            { className: "fd-row-between" },
            h("span", { className: "fd-card-title" }, "统一技能清单"),
            h("span", { className: "fd-pill is-success" }, "已同步")
          ),
          h(
            "div",
            { className: "fd-card-sub" },
            "真源：",
            h("span", { className: "fd-code-chip" }, "~/.agents/skills/.flowdeck-skills.json"),
            "（27 项核心双语技能；11 项模型可见，Onboarding 严格仅锚定此 27 项）。"
          ),
          h(
            "div",
            { className: "fd-wrap" },
            h(
              "button",
              { type: "button", className: "fd-btn is-sm is-primary", onClick: () => actions.syncSkills() },
              h(Icon, { name: "refresh", size: "sm" }),
              " 立即同步技能"
            ),
            h(
              "button",
              {
                type: "button",
                className: "fd-btn is-sm",
                onClick: () => actions.setSkillLang(state.workspace.skillLang === "zh" ? "en" : "zh")
              },
              `语言：${state.workspace.skillLang === "zh" ? "中文" : "English"}`
            ),
            co.canCleanLegacySkillManifests ? h(
              "button",
              { type: "button", className: "fd-btn is-sm", onClick: () => actions.cleanLegacySkillManifests() },
              "清理旧残留清单"
            ) : null
          )
        ),
        h(
          "section",
          { className: "fd-card", "data-testid": "skills-optional-pack-card" },
          h(
            "div",
            { className: "fd-row-between" },
            h("span", { className: "fd-card-title" }, PONYTAIL_OPTIONAL_SKILL_PACK.labelZh),
            h(
              "span",
              { className: `fd-pill is-${effectiveLean ? "purple" : "muted"}` },
              effectiveLean ? "已启用 · +0 tok" : "未启用 (0 残留)"
            )
          ),
          h(
            "div",
            { className: "fd-card-sub" },
            "物理隔离目录 ",
            h("span", { className: "fd-code-chip" }, "skills-packs/ponytail/{en,zh}"),
            " · 4 项技能全量强制 ",
            h("span", { className: "fd-code-chip" }, "disable-model-invocation: true"),
            "（关闭时走 SHA-256 哈希安全回收）。"
          ),
          effectiveLean ? h(
            "div",
            { className: "fd-wrap" },
            PONYTAIL_OPTIONAL_SKILL_PACK.includedSkills.map(
              (name) => h("span", { key: name, className: "fd-pill is-purple" }, `/${name}`)
            )
          ) : null
        )
      );
    } else {
      body = h(
        Fragment,
        null,
        h(
          "section",
          { className: "fd-card", "data-testid": "settings-master-switch-card" },
          h(
            "div",
            { className: "fd-row-between" },
            h("span", { className: "fd-card-title" }, "智能路由模块 (modules.smartRouting)"),
            h("button", {
              type: "button",
              className: "fd-switch",
              role: "switch",
              "aria-checked": state.routing.config.modules.smartRouting ? "true" : "false",
              "data-testid": "settings-smart-routing-switch",
              onClick: () => actions.toggleMasterSmartRouting()
            })
          ),
          h(
            "div",
            { className: "fd-card-sub" },
            state.routing.config.modules.smartRouting ? "已开启：三轨路由、并发溢出、双粒度冷却与角色名录生效中。" : "已关闭：已隐藏所有路由/冷却/角色界面与探针，新开启会话仅加载 10 个核心工单工具，可随时无损开启。"
          )
        ),
        // Lean Coding Module (v1.1 ADR-0011 / ADR-0012 / ADR-0013)
        h(
          "section",
          { className: "fd-card", "data-testid": "settings-lean-coding-card" },
          h(
            "div",
            { className: "fd-row-between" },
            h(
              "div",
              { className: "fd-flex-1" },
              h("div", { className: "fd-card-title" }, "Lean Coding Module（精简编码模块）"),
              h(
                "div",
                { className: "fd-card-sub" },
                "config.json ",
                h("span", { className: "fd-code-chip" }, "modules.leanCoding"),
                " · 默认关闭（显式启用）"
              )
            ),
            h("button", {
              type: "button",
              className: "fd-switch",
              role: "switch",
              "aria-checked": globalLeanEnabled ? "true" : "false",
              "data-testid": "settings-lean-coding-switch",
              onClick: () => actions.toggleLeanCodingModule()
            })
          ),
          !effectiveLean ? h(
            "div",
            { className: "fd-card-sub", "data-testid": "settings-lean-off-note" },
            "当前关闭（v1.0 纯净基线）：0 /ponytail* 入口、0 规则注入、0 WorkRoute 卫生扫描；已保存档位与 Band 开关保留不删，再次开启无损恢复。"
          ) : [
            h("div", { key: "lc-div", className: "fd-divider" }),
            h(
              "div",
              { key: "lc-level", className: "fd-field" },
              h("label", { className: "fd-label" }, "全局默认档位 (leanCoding.defaultLevel)"),
              h(
                "select",
                {
                  className: "fd-select",
                  "data-testid": "settings-lean-level-select",
                  value: globalLeanLevel,
                  onChange: (ev) => actions.setGlobalLeanCodingLevel(ev.target.value)
                },
                LEAN_CODING_LEVELS.map(
                  (lv) => h("option", { key: lv, value: lv }, `${lv} — ${LEAN_LEVEL_META[lv].summaryZh}`)
                )
              )
            ),
            h(
              "div",
              { key: "lc-band", className: "fd-row-between" },
              h(
                "div",
                { className: "fd-flex-1" },
                h("div", { className: "fd-label fd-fw-600" }, "External Band Bridge (只读外部账本)"),
                h(
                  "div",
                  { className: "fd-muted", "data-testid": "settings-band-dir-hint" },
                  state.workspace.bandDirDetected ? "检测到本机 ~/.config/ponytail/band/ 目录，可按需开启只读解析（绝不写入 CSV）" : "只读 ~/.config/ponytail/band/*.csv · 仅外部 Claude Code 账本，绝不写入"
                )
              ),
              h("button", {
                type: "button",
                className: "fd-switch",
                role: "switch",
                "aria-checked": bandBridgeEnabled ? "true" : "false",
                "data-testid": "settings-band-bridge-switch",
                onClick: () => actions.toggleBandBridge()
              })
            )
          ]
        ),
        showLeanRulesCard ? h(
          "section",
          { className: "fd-card", "data-testid": "agents-md-lean-card" },
          h(
            "div",
            { className: "fd-row-between" },
            h("span", { className: "fd-card-title" }, h(Icon, { name: "bookOpen", size: "sm" }), " AGENTS.md 独立精简编码规则块"),
            h(
              "span",
              { className: `fd-pill is-${leanRulesMeta.tone}`, "data-testid": "agents-md-status-pill" },
              `${leanRulesStatus} · ${leanRulesMeta.badge}`
            )
          ),
          h(
            "div",
            { className: "fd-card-sub" },
            "标记：",
            h("span", { className: "fd-code-chip" }, "flowdeck:lean-coding"),
            "（上限 900c，与既有 ",
            h("span", { className: "fd-code-chip" }, "flowdeck:rules"),
            " 100% 物理隔离互不干扰）。"
          ),
          h(
            "div",
            {
              className: `fd-callout is-${leanRulesMeta.tone === "muted" ? "info" : leanRulesMeta.tone}`,
              "data-testid": leanRulesStatus === "outdated" || leanRulesStatus === "stale_disabled" ? "agents-md-drift-callout" : leanRulesStatus === "present" ? "agents-md-synced-callout" : leanRulesStatus === "malformed" ? "agents-md-malformed-callout" : "agents-md-absent-callout"
            },
            h("div", null, leanRules?.message && leanRulesStatus === "malformed" ? leanRules.message : leanRulesMeta.detail),
            h(
              "div",
              { className: "fd-wrap" },
              effectiveLean && resolvedLean.level !== "off" ? h(
                "button",
                {
                  type: "button",
                  className: "fd-btn is-sm is-primary",
                  "data-testid": "sync-agents-lean-btn",
                  disabled: leanRulesStatus === "malformed",
                  onClick: () => actions.syncLeanCodingRules()
                },
                "写入 / 同步精简编码规则块"
              ) : null,
              leanRulesStatus !== "absent" ? h(
                "button",
                {
                  type: "button",
                  className: "fd-btn is-sm is-danger-outline",
                  "data-testid": "remove-agents-lean-btn",
                  disabled: leanRulesStatus === "malformed",
                  onClick: () => actions.removeLeanCodingRules()
                },
                "清理精简编码规则块"
              ) : null
            )
          )
        ) : null,
        extPonytailDetected ? h(
          "section",
          { className: "fd-callout is-warning", "data-testid": "external-ponytail-callout" },
          h(
            "div",
            { className: "fd-callout-head" },
            h("span", null, h(Icon, { name: "alertTriangle", size: "sm" }), " 外部 Ponytail 共存提醒 (只读探测)")
          ),
          h(
            "div",
            null,
            "检测到本机外部独立 Ponytail 技能或 ",
            h("span", { className: "fd-code-chip" }, "~/.claude/settings.json"),
            " Hook，开启时可能出现重复指令注入（FlowDeck 仅只读探测，绝不改写外部配置）。"
          )
        ) : null,
        effectiveLean ? [
          h(
            "section",
            { key: "dual-ch", className: "fd-card", "data-testid": "dual-channel-coverage-card" },
            h("div", { className: "fd-card-title" }, h(Icon, { name: "activity", size: "sm" }), " 双通道生效覆盖说明"),
            h(
              "div",
              { className: "fd-hop-row" },
              h(
                "div",
                { className: "fd-row-between" },
                h("strong", { className: "fd-fs-115" }, "派发链: 全 Agent 100%"),
                h("span", { className: "fd-pill is-success" }, "确定性注入")
              ),
              h(
                "div",
                { className: "fd-muted" },
                "覆盖 Claude / Codex / Antigravity / Gemini / DSH / OpenCode / Hermes；Path A 写离线 --spec-file，Coordinator 0 B。"
              )
            ),
            h(
              "div",
              { className: "fd-hop-row" },
              h(
                "div",
                { className: "fd-row-between" },
                h("strong", { className: "fd-fs-115" }, "自由对话: AGENTS.md 独立块"),
                h("span", { className: `fd-pill is-${leanRulesMeta.tone}` }, leanRulesMeta.badge)
              ),
              h(
                "div",
                { className: "fd-muted" },
                "无外部 Hook 依赖；也可在任意对话用 ",
                h("span", { className: "fd-code-chip" }, "/ponytail"),
                " 临时切换当前会话档位（零落盘）。"
              )
            )
          ),
          h(
            "section",
            { key: "obs-cov", className: "fd-card", "data-testid": "settings-observation-coverage-card" },
            h(
              "div",
              { className: "fd-row-between" },
              h("span", { className: "fd-card-title" }, h(Icon, { name: "shield", size: "sm" }), " 逐信号 Observation Coverage"),
              h("span", { className: `fd-pill is-${covStateMeta.tone}` }, covStateMeta.badge)
            ),
            h(
              "div",
              { className: "fd-hop-list" },
              h(
                "div",
                { className: "fd-row-between fd-fs-11" },
                h("span", null, "Git 符号复用 / 悬空调用 / shortcut:"),
                h(
                  "span",
                  { className: `fd-pill is-${hygieneSnap?.coverage?.gitObserved ? "success" : "muted"}` },
                  hygieneSnap?.coverage?.gitObserved ? "observed" : "unobserved"
                )
              ),
              h(
                "div",
                { className: "fd-row-between fd-fs-11" },
                h("span", null, "编辑后测试态 (Hook / worker-read)"),
                h(
                  "span",
                  { className: `fd-pill is-${hygieneSnap?.coverage?.testsObserved ? "success" : "muted"}` },
                  hygieneSnap?.coverage?.testsObserved ? "observed" : "unobserved"
                )
              ),
              h(
                "div",
                { className: "fd-row-between fd-fs-11" },
                h("span", null, "External Band Bridge (仅 Claude Code)"),
                h(
                  "span",
                  { className: `fd-pill is-${bandBridgeEnabled && hygieneSnap?.coverage?.externalBandObserved ? "info" : "muted"}` },
                  bandBridgeEnabled ? hygieneSnap?.coverage?.externalBandObserved ? "observed (只读)" : "未匹配 CSV" : "已关闭"
                )
              )
            )
          )
        ] : null,
        h(
          "section",
          { className: "fd-card" },
          h("div", { className: "fd-card-title" }, "统一配置真源 (config.json · dispatch)"),
          h(
            "div",
            { className: "fd-grid-2" },
            h(
              "div",
              { className: "fd-field" },
              h("label", { className: "fd-label" }, "全局默认 Agent"),
              h(
                "select",
                {
                  className: "fd-select",
                  "data-testid": "settings-global-agent-select",
                  value: state.routing.config.dispatch.agent,
                  onChange: (ev) => actions.setGlobalDispatch({ agent: ev.target.value })
                },
                agents.map((a) => h("option", { key: a.id, value: a.id }, a.name))
              )
            ),
            h(
              "div",
              { className: "fd-field" },
              h("label", { className: "fd-label" }, "默认会话形态"),
              h(
                "select",
                {
                  className: "fd-select",
                  "data-testid": "settings-global-surface-select",
                  value: state.routing.config.dispatch.launchSurface,
                  onChange: (ev) => actions.setGlobalDispatch({
                    launchSurface: ev.target.value
                  })
                },
                h("option", { value: "auto" }, "跟随 Orca (自动)"),
                h("option", { value: "chat" }, "Chat 会话"),
                h("option", { value: "terminal" }, "终端会话")
              )
            )
          ),
          h(
            "div",
            { className: "fd-field" },
            h("label", { className: "fd-label" }, "默认工作区隔离策略"),
            h(
              "select",
              {
                className: "fd-select",
                value: state.routing.config.dispatch.workspaceIsolation,
                onChange: (ev) => actions.setGlobalDispatch({
                  workspaceIsolation: ev.target.value
                })
              },
              h("option", { value: "current" }, "当前工作区（并发碰撞自动升格 Ticket Worktree）"),
              h("option", { value: "new-child" }, "总是创建独立 Ticket Worktree")
            )
          ),
          h("div", { className: "fd-divider" }),
          h(
            "div",
            { className: "fd-muted" },
            "宿主基础设施设置（仅 4 项，位于 Orca 设置 → 插件 → Orca FlowDeck）：",
            h("span", { className: "fd-code-chip" }, "dataDir"),
            " · ",
            h("span", { className: "fd-code-chip" }, "notificationsEnabled"),
            " · ",
            h("span", { className: "fd-code-chip" }, "dispatchAutoFocus"),
            " · ",
            h("span", { className: "fd-code-chip" }, "deliveryAutoEnter")
          )
        ),
        h(
          "section",
          { className: "fd-card", "data-testid": "usage-key-card" },
          h(
            "div",
            { className: "fd-row-between" },
            h("span", { className: "fd-card-title" }, "智谱用量 API Key"),
            h(
              "span",
              {
                className: `fd-pill is-${state.ui.usageKeySet ? "success" : "muted"}`,
                "data-testid": "usage-key-status"
              },
              state.ui.usageKeySet === null ? "查询中…" : state.ui.usageKeySet ? "已配置" : "未配置"
            )
          ),
          h(
            "div",
            { className: "fd-card-sub" },
            "用于每 5 分钟查询智谱官方用量接口；5 小时或周额度达到 80% 时提前把协调者交接给反重力备用引擎。密钥只存本机 usage-key.json（0600），绝不写入日志、快照或回显。"
          ),
          h(
            "div",
            { className: "fd-wrap" },
            h("input", {
              className: "fd-input fd-flex-1",
              type: "password",
              placeholder: "粘贴智谱 API Key",
              autocomplete: "off",
              "data-testid": "usage-key-input"
            }),
            h(
              "button",
              {
                type: "button",
                className: "fd-btn is-sm",
                "data-testid": "usage-key-save-btn",
                onClick: (ev) => {
                  const wrap = ev.currentTarget.closest(".fd-wrap");
                  const input = wrap?.querySelector("input");
                  const value = input instanceof HTMLInputElement ? input.value.trim() : "";
                  if (!value) return;
                  actions.saveUsageKey(value);
                }
              },
              "保存"
            ),
            h(
              "button",
              {
                type: "button",
                className: "fd-btn is-sm",
                "data-testid": "usage-key-clear-btn",
                onClick: () => actions.saveUsageKey(null)
              },
              "清除"
            )
          )
        )
      );
    }
    return h(
      Fragment,
      null,
      h(
        "div",
        { className: "fd-subview-header", "data-testid": "env-settings-header" },
        h(
          "button",
          {
            type: "button",
            className: "fd-icon-btn",
            "data-testid": "subview-back-btn",
            onClick: () => actions.closeSubview()
          },
          h(Icon, { name: "arrowLeft" })
        ),
        h("span", { className: "fd-subview-title" }, "环境与设置")
      ),
      h(
        "div",
        { className: "fd-tabbar-wrap" },
        h(
          "div",
          { className: "fd-segbar", "data-testid": "env-settings-segbar" },
          segments.map(
            (s) => h(
              "button",
              {
                key: s.id,
                type: "button",
                className: `fd-seg ${activeSec === s.id ? "is-active" : ""}`,
                "data-section": s.id,
                "data-testid": `env-seg-${s.id}`,
                onClick: () => actions.openEnvSection(s.id)
              },
              s.label
            )
          )
        )
      ),
      h("div", { className: "fd-main", "data-testid": "fd-main" }, body)
    );
  }

  // packages/flowdeck/src/panel/App.ts
  function createPanelActions(store, rpc) {
    const pushAutoToast = (msg, tone = "info") => {
      const id = store.pushToast(msg, tone);
      if (tone === "danger") return;
      const ttlMs = tone === "warning" ? 6e3 : 3200;
      if (typeof setTimeout === "function") {
        const t = setTimeout(() => store.removeToast(id), ttlMs);
        if (typeof t === "object" && t && "unref" in t && typeof t.unref === "function") {
          ;
          t.unref();
        }
      }
    };
    const isTimeoutLikeError = (err) => {
      if (err instanceof FlowDeckRpcError && err.code === "timeout") return true;
      if (err && typeof err === "object") {
        const rec = err;
        if (rec.code === "timeout") return true;
        if (typeof rec.message === "string" && /timeout|timed out|超时/i.test(rec.message)) return true;
      }
      return false;
    };
    let runtimeSyncSeq = 0;
    let inFlightRuntimeSync = null;
    let pendingFollowUpSync = null;
    const setWorkRoutePendingAction = (key, label) => {
      store.setSlice("workroute", (prev) => {
        const next = { ...prev.pendingActions };
        if (label) next[key] = label;
        else delete next[key];
        return { ...prev, pendingActions: next };
      });
    };
    const scrollLocatedIntoView = (testId) => {
      if (typeof document === "undefined" || typeof requestAnimationFrame !== "function") return;
      requestAnimationFrame(() => {
        const el = document.querySelector(`[data-testid="${testId}"]`);
        if (el && typeof el.scrollIntoView === "function") {
          ;
          el.scrollIntoView({ block: "nearest", behavior: "smooth" });
        }
      });
    };
    const syncRuntimeFromWorker = (cwdOverride, opts) => {
      const activeCwd = store.getState().workspace.path;
      const targetCwd = cwdOverride || activeCwd;
      if (!rpc?.isConnected || !targetCwd) return Promise.resolve();
      const normTarget = normalizeScopePath(targetCwd);
      const wantOrch = opts?.orchestration === true;
      const wantReconcile = opts?.reconcile === true;
      const scopeChangedFromInFlight = Boolean(inFlightRuntimeSync && inFlightRuntimeSync.normCwd !== normTarget);
      if (opts?.clearFirst || scopeChangedFromInFlight) {
        store.resetWorkRouteForScope();
        if (scopeChangedFromInFlight) {
          inFlightRuntimeSync = null;
          pendingFollowUpSync = null;
        }
      }
      if (inFlightRuntimeSync && inFlightRuntimeSync.normCwd === normTarget && !opts?.clearFirst) {
        if (wantOrch && !inFlightRuntimeSync.includeOrchestration || wantReconcile) {
          pendingFollowUpSync = {
            cwd: targetCwd,
            orchestration: Boolean(pendingFollowUpSync?.orchestration || wantOrch),
            reconcile: Boolean(pendingFollowUpSync?.reconcile || wantReconcile),
            reason: opts?.reason
          };
        }
        return inFlightRuntimeSync.promise;
      }
      const seq = ++runtimeSyncSeq;
      if (store.getState().workroute.runtimeStatus === "error") {
        store.setSlice("workroute", { runtimeStatus: "loading", runtimeError: null });
      }
      const flightPromise = (async () => {
        try {
          const wrReq = rpc.invoke("flowdeck.workroute.snapshot", {
            cwd: targetCwd,
            ...wantReconcile ? { reconcile: true } : {}
          });
          const orchReq = wantOrch ? rpc.invoke("flowdeck.orchestration.snapshot", { cwd: targetCwd }) : null;
          const [wrOutcome, orchOutcome] = await Promise.allSettled([
            wrReq,
            orchReq ?? Promise.resolve(null)
          ]);
          const curNorm = normalizeScopePath(store.getState().workspace.path);
          if (seq !== runtimeSyncSeq || curNorm && curNorm !== normTarget) {
            return;
          }
          if (wrOutcome.status === "rejected" || !wrOutcome.value) {
            const reason = wrOutcome.status === "rejected" ? wrOutcome.reason instanceof Error && wrOutcome.reason.message ? wrOutcome.reason.message : "读取运行态快照失败" : "运行态快照返回为空";
            store.applyWorkRouteError(reason);
            return;
          }
          store.batch(() => {
            store.applyWorkRouteSnapshot(wrOutcome.value, { expectedCwd: targetCwd, fromPush: false });
            if (wantOrch) {
              if (orchOutcome.status === "fulfilled" && orchOutcome.value) {
                store.applyOrchestrationSnapshot(orchOutcome.value, { fromPush: false });
              } else if (orchOutcome.status === "rejected") {
                const orchErr = orchOutcome.reason instanceof Error && orchOutcome.reason.message ? orchOutcome.reason.message : "读取编排状态失败";
                store.setSlice("workroute", {
                  orchestrationAvailable: false,
                  orchestrationDetail: orchErr
                });
              }
            }
          });
        } finally {
          if (inFlightRuntimeSync?.promise === flightPromise) {
            inFlightRuntimeSync = null;
          }
          const followUp = pendingFollowUpSync;
          if (followUp && normalizeScopePath(followUp.cwd) === normalizeScopePath(store.getState().workspace.path)) {
            pendingFollowUpSync = null;
            void syncRuntimeFromWorker(followUp.cwd, {
              orchestration: followUp.orchestration,
              reconcile: followUp.reconcile,
              reason: followUp.reason
            });
          }
        }
      })();
      inFlightRuntimeSync = {
        normCwd: normTarget,
        includeOrchestration: wantOrch,
        promise: flightPromise
      };
      return flightPromise;
    };
    const refreshRuntimeSnapshots = async (cwd) => {
      await syncRuntimeFromWorker(cwd, { orchestration: true, reason: "dispatch-followup" });
    };
    const syncWorkspacePresetFromWorker = (cwd) => {
      if (!rpc?.isConnected || !cwd) return;
      void rpc.invoke("flowdeck.workspace.preset.get", { cwd }).then((res) => {
        if (!res?.ok) return;
        if (store.getState().workspace.path && store.getState().workspace.path !== cwd) return;
        store.setSlice("workspace", { preset: res.preset ? { ...res.preset } : {} });
        recomputeLocalLeanRulesDrift();
      }).catch(() => {
      });
    };
    const applyLocalPresetPatch = (prev, patch) => {
      const next = { ...prev };
      if ("smartRouting" in patch) {
        if (patch.smartRouting === null || patch.smartRouting === void 0) delete next.smartRouting;
        else next.smartRouting = patch.smartRouting;
      }
      if ("agent" in patch) {
        const cleaned = typeof patch.agent === "string" ? patch.agent.trim() : "";
        if (!cleaned) delete next.agent;
        else next.agent = cleaned;
      }
      if ("leanCoding" in patch) {
        if (patch.leanCoding === null || patch.leanCoding === void 0) delete next.leanCoding;
        else next.leanCoding = patch.leanCoding;
      }
      if ("leanCodingLevel" in patch) {
        if (!patch.leanCodingLevel) delete next.leanCodingLevel;
        else next.leanCodingLevel = patch.leanCodingLevel;
      }
      return next;
    };
    const saveWorkspacePresetPatch = (patch, opts) => {
      const st = store.getState();
      const cwd = st.workspace.path;
      const prevPreset = st.workspace.preset;
      const optimisticPreset = applyLocalPresetPatch(prevPreset, patch);
      if (!rpc?.isConnected) {
        store.setSlice("workspace", { preset: optimisticPreset });
        if (opts?.syncLean) recomputeLocalLeanRulesDrift();
        return;
      }
      if (!cwd) {
        pushAutoToast("当前未选中工作区，无法保存预设", "danger");
        return;
      }
      store.batch(() => {
        store.setSlice("workspace", { preset: optimisticPreset });
        store.setSlice("ui", { presetSaving: true });
        if (opts?.syncLean) recomputeLocalLeanRulesDrift();
      });
      const run = async () => {
        try {
          const res = await rpc.invoke("flowdeck.workspace.preset.set", {
            cwd,
            patch
          });
          if (store.getState().workspace.path && store.getState().workspace.path !== cwd) {
            store.setSlice("ui", { presetSaving: false });
            return;
          }
          if (res?.ok) {
            store.batch(() => {
              store.setSlice("workspace", { preset: res.preset && !res.deleted ? { ...res.preset } : {} });
              store.setSlice("ui", { presetSaving: false });
              if (opts?.syncLean) recomputeLocalLeanRulesDrift();
            });
            if (opts?.syncLean) syncLeanStatusFromWorker();
          } else {
            const reason = res?.error || "写入工作区预设失败";
            store.batch(() => {
              store.setSlice("workspace", { preset: prevPreset });
              store.setSlice("ui", { presetSaving: false });
              if (opts?.syncLean) recomputeLocalLeanRulesDrift();
            });
            pushAutoToast(`保存工作区预设失败：${reason}`, "danger");
          }
        } catch (err) {
          const reason = err instanceof Error && err.message ? err.message : "写入工作区预设异常";
          store.batch(() => {
            if (!store.getState().workspace.path || store.getState().workspace.path === cwd) {
              store.setSlice("workspace", { preset: prevPreset });
              if (opts?.syncLean) recomputeLocalLeanRulesDrift();
            }
            store.setSlice("ui", { presetSaving: false });
          });
          pushAutoToast(`保存工作区预设失败：${reason}`, "danger");
        }
      };
      void run();
    };
    const persistConfigPatch = (patch) => {
      if (!rpc?.isConnected) return;
      void rpc.invoke("flowdeck.config.set", { patch }).catch(() => {
      });
    };
    const refreshUsageKeyStatus = () => {
      if (!rpc?.isConnected) return;
      void rpc.invoke("flowdeck.usageKey.get", {}).then((res) => {
        if (res?.ok) store.setSlice("ui", (prev) => ({ ...prev, usageKeySet: res.hasKey }));
      }).catch(() => {
      });
    };
    const syncLeanStatusFromWorker = () => {
      if (!rpc?.isConnected) return;
      const cwd = store.getState().workspace.path;
      void rpc.invoke("flowdeck.hygiene.get", { cwd }).then((res) => {
        if (res?.ok) store.applyHygieneResult(res);
      }).catch(() => {
      });
      void rpc.invoke("flowdeck.rules.leanCoding.status", { cwd }).then((res) => {
        if (res?.ok) store.applyLeanRulesStatus(res);
      }).catch(() => {
      });
    };
    let mapDetailReqSeq = 0;
    let ticketDetailReqSeq = 0;
    const findTicketByKey = (ticketKey) => {
      const st = store.getState();
      return st.board.tickets.find((t) => t.key === ticketKey) || st.map.tickets.find((t) => t.key === ticketKey) || null;
    };
    const loadSelectedMapDetail = (opts) => {
      const st = store.getState();
      const cwd = st.workspace.path;
      const container = st.map.containers.find((c) => c.id === st.map.selectedContainerId) || st.map.containers.find((c) => c.key === st.map.mapKey) || null;
      const key = container?.key || st.map.mapKey;
      const containerId = container?.id || st.map.selectedContainerId || key;
      if (!rpc?.isConnected) {
        if (opts?.notify) pushAutoToast("离线预览模式，无需同步远端地图", "info");
        return;
      }
      if (!cwd || !key) {
        store.setSlice("map", { loading: false, syncingLive: false });
        return;
      }
      const seq = ++mapDetailReqSeq;
      const scopePayload = {
        cwd,
        key,
        ...container?.effortId ? { effort: container.effortId } : {}
      };
      store.setSlice("map", (prev) => ({
        ...prev,
        loading: prev.tickets.length === 0 || opts?.forceLiveOnly === true,
        syncingLive: true,
        error: null
      }));
      const run = async () => {
        let projectionApplied = false;
        if (!opts?.forceLiveOnly) {
          const proj = await rpc.request("flowdeck.tickets.mapDetail", {
            ...scopePayload,
            mode: "projection"
          }).catch(() => null);
          if (seq !== mapDetailReqSeq) return;
          if (proj?.ok && proj.data) {
            projectionApplied = true;
            store.applyMapDetail(containerId, proj.data, { live: false });
          }
        }
        const live = await rpc.request("flowdeck.tickets.mapDetail", {
          ...scopePayload,
          mode: "live"
        }).catch(() => null);
        if (seq !== mapDetailReqSeq) return;
        if (live?.ok && live.data) {
          store.applyMapDetail(containerId, live.data, { live: true });
          if (opts?.notify) {
            const count = Array.isArray(live.data.children) ? live.data.children.length : 0;
            pushAutoToast(`已同步 #${key} 实时子票（共 ${count} 张）`, "success");
          }
        } else if (live && !live.ok) {
          if (projectionApplied) {
            store.setSlice("map", { syncingLive: false });
          } else {
            store.applyMapDetailError(containerId, live.error.message);
          }
          if (opts?.notify) pushAutoToast(`同步子票失败：${live.error.message}`, "warning");
        } else {
          store.setSlice("map", { loading: false, syncingLive: false });
        }
      };
      void run().catch(() => {
        if (seq === mapDetailReqSeq) {
          store.applyMapDetailError(containerId, "拉取地图子票失败，请重试");
        }
      });
    };
    const syncBoardSnapshotFromWorker = (cwd, opts) => {
      if (!rpc?.isConnected || !cwd) return;
      store.setSlice("board", (prev) => ({
        ...prev,
        loading: prev.tickets.length === 0 || opts?.refreshFirst === true,
        refreshing: opts?.refreshFirst === true ? true : prev.refreshing,
        error: null
      }));
      const run = async () => {
        if (opts?.refreshFirst) {
          const refreshRes = await rpc.request("flowdeck.snapshot.refresh", { cwd, force: true, reason: "manual" });
          if (!refreshRes.ok) {
            const msg = refreshRes.error?.message || "刷新远端工单快照失败";
            store.applySnapshotError(msg);
            if (opts?.notify) pushAutoToast(`刷新快照失败：${msg}`, "danger");
            return;
          }
        }
        const res = await rpc.request("flowdeck.snapshot.read", { cwd });
        if (res.ok && res.data) {
          store.applySnapshotRead(res.data);
          loadSelectedMapDetail();
          if (opts?.notify) pushAutoToast("已刷新当前工作区与并发快照", "success");
        } else if (!res.ok) {
          const msg = res.error?.message || "读取工单快照失败";
          store.applySnapshotError(msg);
          if (opts?.notify) pushAutoToast(`读取快照失败：${msg}`, "danger");
        } else {
          store.setSlice("board", { loading: false, refreshing: false });
          if (opts?.notify) pushAutoToast("读取快照返回空数据，请稍后重试", "warning");
        }
        if (opts?.backgroundRefresh && !opts?.refreshFirst) {
          const bgRefresh = await rpc.request("flowdeck.snapshot.refresh", { cwd, force: true, reason: "focus" }).catch(() => null);
          if (bgRefresh?.ok && store.getState().workspace.path === cwd) {
            const fresh = await rpc.request("flowdeck.snapshot.read", { cwd }).catch(() => null);
            if (fresh?.ok && fresh.data && store.getState().workspace.path === cwd) {
              store.applySnapshotRead(fresh.data);
              loadSelectedMapDetail();
            }
          }
        }
      };
      void run().catch((err) => {
        const msg = err instanceof Error && err.message ? err.message : "读取工单快照失败，请稍后重试";
        store.applySnapshotError(msg);
        if (opts?.notify) pushAutoToast(`刷新快照失败：${msg}`, "danger");
      });
    };
    const syncRosterFromWorker = (opts) => {
      if (!rpc?.isConnected) {
        if (opts?.notify) pushAutoToast("已刷新角色名录", "success");
        return;
      }
      store.setSlice("routing", { rosterLoading: true });
      void rpc.invoke("flowdeck.roster.search", {
        limit: 500,
        forceReload: opts?.forceReload === true
      }).then((res) => {
        if (res?.ok) {
          store.applyRosterResult(res);
          if (opts?.notify) {
            pushAutoToast(`已刷新角色名录（共 ${res.totalCatalogMembers} 个角色）`, "success");
          }
        } else {
          store.setSlice("routing", { rosterLoading: false });
          if (opts?.notify) pushAutoToast("刷新角色名录失败，请稍后重试", "warning");
        }
      }).catch(() => {
        store.setSlice("routing", { rosterLoading: false });
        if (opts?.notify) pushAutoToast("刷新角色名录失败，请稍后重试", "warning");
      });
    };
    const recomputeLocalLeanRulesDrift = () => {
      const st = store.getState();
      const cur = st.workspace.leanRulesStatus;
      if (!cur || cur.status === "absent" || cur.status === "malformed") return;
      const effectiveEnabled = getEffectiveLeanCoding(st.routing.config, st.workspace.preset);
      const { level } = resolveEffectiveLeanCodingLevel(st.routing.config, st.workspace.preset);
      let nextStatus = cur.status;
      if (!effectiveEnabled || level === "off") {
        nextStatus = "stale_disabled";
      } else if (cur.blockLevel && cur.blockLevel === level) {
        nextStatus = "present";
      } else {
        nextStatus = "outdated";
      }
      store.setSlice("workspace", {
        leanRulesStatus: {
          ...cur,
          status: nextStatus,
          effectiveEnabled,
          effectiveLevel: level
        }
      });
    };
    const buildInitialTicketDetail = (ticketKey, sourceTab, loading) => {
      const st = store.getState();
      const known = findTicketByKey(ticketKey);
      const container = st.map.containers.find((c) => c.key === ticketKey) || null;
      const initBlockers = (known?.deps || []).map((depKey) => {
        const depKnown = findTicketByKey(depKey);
        return { key: depKey, title: depKnown?.title, state: depKnown?.state };
      });
      return {
        ticketKey,
        title: known?.title || container?.title || `#${ticketKey}`,
        state: (known?.state || container?.state) === "closed" ? "closed" : "open",
        body: known?.body || "",
        url: known?.url || container?.url,
        labels: known?.labels || container?.labels || [],
        blockedBy: initBlockers,
        commentsCount: 0,
        loading,
        error: null,
        sourceTab
      };
    };
    const fetchTicketDetailFromWorker = (ticketKey, opts) => {
      const cwd = store.getState().workspace.path;
      if (!rpc?.isConnected || !cwd) return;
      const seq = ++ticketDetailReqSeq;
      void rpc.request("flowdeck.tickets.detail", { cwd, key: ticketKey }).then((res) => {
        if (res?.ok && res.data) {
          store.applyTicketDetail(res.data);
        } else if (seq === ticketDetailReqSeq && res && !res.ok && !opts?.background) {
          store.applyTicketDetailError(res.error.message);
        }
      }).catch(() => {
        if (seq === ticketDetailReqSeq && !opts?.background) {
          store.applyTicketDetailError("读取工单详情失败，请稍后重试");
        }
      });
    };
    const createEmptyConfirmDraft = (ticketKey = "", extra) => ({
      ticketKey,
      ...extra?.title ? { ticketTitle: extra.title } : {},
      ...extra?.body !== void 0 ? { ticketBody: extra.body } : {},
      hopIndex: null,
      agentOverride: "",
      surface: "auto",
      isolation: "",
      roleKey: "",
      leanCodingLevel: ""
    });
    const pushConfirmDispatchSubview = (ticketKey, extra) => {
      const st = store.getState();
      const sourceTab = st.ui.activeTab;
      const nextItem = { kind: "confirm-dispatch", ticketKey, sourceTab };
      const baseStack = st.ui.subviewStack.length > 0 && st.ui.subviewStack[st.ui.subviewStack.length - 1].kind === "confirm-dispatch" ? st.ui.subviewStack.slice(0, -1) : st.ui.subviewStack;
      const nextStack = [...baseStack, nextItem];
      store.setSlice("ui", (prev) => ({
        ...prev,
        popover: null,
        confirmDraft: createEmptyConfirmDraft(ticketKey, extra),
        subviewStack: nextStack,
        subview: nextItem
      }));
    };
    const setTicketDispatchBusy = (ticketKey, busy) => {
      store.setSlice("ui", (prev) => {
        const next = { ...prev.dispatchBusyTickets };
        if (busy) next[ticketKey] = true;
        else delete next[ticketKey];
        return { ...prev, dispatchBusyTickets: next };
      });
    };
    const dispatchCreatedDemand = async (payload, opts) => {
      const cwd = store.getState().workspace.path;
      if (!rpc?.isConnected || !cwd) {
        store.setSlice("ui", {
          busyAction: null,
          dispatchBanner: {
            tone: "warning",
            kind: "created_undispatched",
            ticketKey: payload.ticketKey,
            retryPayload: payload,
            title: `工单 #${payload.ticketKey} 已创建未派发`,
            detail: "插件后台未连接，请稍后重试派发或查看工单。"
          }
        });
        return;
      }
      setTicketDispatchBusy(payload.ticketKey, true);
      let res = null;
      let timedOut = false;
      let errMsg = "";
      try {
        res = await rpc.invoke("flowdeck.demand.dispatch", {
          cwd,
          objective: payload.title,
          tickets: [{
            ticketKey: payload.ticketKey,
            title: payload.title,
            body: payload.body,
            ...payload.track ? { track: payload.track } : {},
            ...payload.roleKey ? { roleKey: payload.roleKey } : {},
            ...payload.isolation ? { workspaceIsolation: payload.isolation } : {}
          }],
          autoFocus: true
        });
      } catch (err) {
        timedOut = isTimeoutLikeError(err);
        errMsg = err instanceof Error && err.message ? err.message : "派发请求异常";
      } finally {
        setTicketDispatchBusy(payload.ticketKey, false);
        if (opts.fromNewDemand) {
          store.setSlice("ui", { busyAction: null });
        }
      }
      const status = res?.status || "";
      if (res?.ok && (status === "dispatched" || status === "launched" || status === "sent" || status === "typed")) {
        await refreshRuntimeSnapshots(cwd);
        const isLiveNow = store.getState().workroute.tickets.some(
          (w) => w.key === payload.ticketKey && isActiveWorkRouteTicket(w)
        );
        const switched = Boolean(res.failoverDisclosure?.switched);
        const selectedAgent = res.failoverDisclosure?.to.agent || "";
        store.setSlice("ui", {
          subviewStack: [],
          subview: null,
          activeTab: "board",
          demandFormError: null,
          dispatchBanner: switched && res.failoverDisclosure ? {
            tone: "warning",
            kind: "failover",
            ticketKey: payload.ticketKey,
            showWorkRouteAction: true,
            title: `需求 #${payload.ticketKey} 已切备用 (${res.failoverDisclosure.from.agent} → ${selectedAgent}) · ${isLiveNow ? "已启动" : "已受理，等待会话出现"}`,
            detail: res.failoverDisclosure.reasonSummary || res.message || "已切换备用路由受理派发。"
          } : {
            tone: isLiveNow ? "success" : "info",
            kind: "dispatched",
            ticketKey: payload.ticketKey,
            showWorkRouteAction: true,
            title: isLiveNow ? `需求 #${payload.ticketKey} 已派发` : `需求 #${payload.ticketKey} 已受理，等待会话出现`,
            detail: res.message || "已交由 Worker 发起会话，待运行态快照出现后更新。"
          }
        });
        pushAutoToast(
          `需求 #${payload.ticketKey} 已受理`,
          switched ? "warning" : "success"
        );
        syncBoardSnapshotFromWorker(cwd);
        return;
      }
      if (res?.requiresConfirmation || status === "requires_confirmation" || status === "confirm_required" || status === "setup_decision_needed") {
        store.batch(() => {
          store.setSlice("ui", {
            subviewStack: [],
            subview: null,
            activeTab: "board",
            demandFormError: null,
            dispatchBanner: null
          });
          pushConfirmDispatchSubview(payload.ticketKey, { title: payload.title, body: payload.body });
        });
        pushAutoToast(res?.message || `工单 #${payload.ticketKey} 已创建，请确认派发参数`, "info");
        syncBoardSnapshotFromWorker(cwd);
        return;
      }
      if (res?.uncertain || status === "uncertain_halted" || timedOut) {
        store.setSlice("ui", {
          subviewStack: [],
          subview: null,
          activeTab: "board",
          demandFormError: null,
          dispatchBanner: {
            tone: "danger",
            kind: "uncertain",
            ticketKey: payload.ticketKey,
            showWorkRouteAction: true,
            title: `工单 #${payload.ticketKey} 派发结果未知 · 禁止自动切备用`,
            detail: res?.message || errMsg || "收到 outcome_unknown 或 RPC 超时，请前往运行态核实活跃会话后再决定是否重试。"
          }
        });
        pushAutoToast(`#${payload.ticketKey} 派发结果未知，请前往运行态核实`, "danger");
        void refreshRuntimeSnapshots(cwd);
        syncBoardSnapshotFromWorker(cwd);
        return;
      }
      const failReason = res?.message || errMsg || "派发未能启动，请检查 Agent 或重试派发";
      store.setSlice("ui", {
        subviewStack: [],
        subview: null,
        activeTab: "board",
        demandFormError: null,
        dispatchBanner: {
          tone: "warning",
          kind: "created_undispatched",
          ticketKey: payload.ticketKey,
          retryPayload: payload,
          title: `工单 #${payload.ticketKey} 已创建未派发`,
          detail: failReason
        }
      });
      pushAutoToast(`工单 #${payload.ticketKey} 已创建但派发失败：${failReason}`, "warning");
      syncBoardSnapshotFromWorker(cwd);
    };
    const actions = {
      switchTab(tab) {
        store.batch(() => {
          store.setSlice("ui", {
            activeTab: tab,
            subviewStack: [],
            subview: null,
            popover: null,
            demandFormError: null
          });
          store.setSlice("workroute", { openMenuKey: null, confirmDanger: null, locatedTarget: null });
        });
        const st = store.getState();
        if (tab === "map-v2") {
          if (rpc?.isConnected && st.map.containers.length > 0 && st.map.tickets.length === 0 && !st.map.loading) {
            loadSelectedMapDetail();
          }
        } else if (tab === "workroute" && rpc?.isConnected && st.workspace.path) {
          const stale = st.workroute.syncedAt === null || Date.now() - st.workroute.syncedAt > 5e3;
          if (stale || st.workroute.runtimeStatus === "error") {
            void syncRuntimeFromWorker(st.workspace.path, {
              orchestration: st.workroute.orchestrationAt === 0,
              reason: "tab-switch"
            });
          }
        }
      },
      togglePopover(popover) {
        const cur = store.getState().ui.popover;
        store.setSlice("ui", { popover: cur === popover ? null : popover });
      },
      closePopover() {
        store.setSlice("ui", { popover: null });
      },
      toggleEnvSettings() {
        const st = store.getState();
        if (st.ui.subview?.kind === "env-settings") {
          actions.closeSubview();
          return;
        }
        const smart = getEffectiveSmartRouting(st.routing.config, st.workspace.preset);
        const hasCd = st.routing.cooldowns.some((c) => c.expiresAt === null || c.expiresAt > st.ui.now);
        const next = {
          kind: "env-settings",
          section: smart && hasCd ? "routing" : "env",
          sourceTab: st.ui.activeTab
        };
        store.setSlice("ui", {
          popover: null,
          subviewStack: [next],
          subview: next
        });
      },
      openEnvSection(section) {
        const st = store.getState();
        const smart = getEffectiveSmartRouting(st.routing.config, st.workspace.preset);
        const next = {
          kind: "env-settings",
          section: !smart && section === "routing" ? "settings" : section,
          sourceTab: st.ui.activeTab
        };
        const baseStack = st.ui.subviewStack.length > 0 && st.ui.subviewStack[st.ui.subviewStack.length - 1].kind === "env-settings" ? st.ui.subviewStack.slice(0, -1) : [];
        store.setSlice("ui", {
          popover: null,
          subviewStack: [...baseStack, next],
          subview: next
        });
      },
      closeSubview() {
        const st = store.getState();
        const top = st.ui.subview;
        if (!top) return;
        if (top.kind === "confirm-dispatch" && st.ui.busyAction === "confirm-dispatch") return;
        if (top.kind === "new-demand" && st.ui.busyAction === "submit-demand") return;
        const nextStack = st.ui.subviewStack.slice(0, -1);
        const nextTop = nextStack[nextStack.length - 1] ?? null;
        store.batch(() => {
          store.setSlice("ui", (prev) => ({
            ...prev,
            subviewStack: nextStack,
            subview: nextTop,
            ...top.kind === "confirm-dispatch" ? { confirmDraft: createEmptyConfirmDraft() } : {},
            ...top.kind === "new-demand" ? { demandFormError: null } : {}
          }));
          if (nextTop?.kind === "ticket-detail") {
            const cached = store.getState().ui.ticketDetailCache[nextTop.ticketKey];
            const fallbackTab = nextTop.sourceTab === "board" ? "board" : "map-v2";
            if (cached) {
              store.setSlice("ui", { ticketDetail: { ...cached, loading: false, error: null } });
              fetchTicketDetailFromWorker(nextTop.ticketKey, { background: true });
            } else {
              store.setSlice("ui", {
                ticketDetail: buildInitialTicketDetail(nextTop.ticketKey, fallbackTab, Boolean(rpc?.isConnected))
              });
              fetchTicketDetailFromWorker(nextTop.ticketKey, { background: false });
            }
          }
        });
      },
      openNewDemand() {
        const st = store.getState();
        const next = { kind: "new-demand", sourceTab: st.ui.activeTab };
        store.setSlice("ui", {
          popover: null,
          demandFormError: null,
          subviewStack: [next],
          subview: next
        });
      },
      openConfirmDispatch(ticketKey) {
        pushConfirmDispatchSubview(ticketKey);
      },
      openMapOrchestration() {
        const st = store.getState();
        const next = { kind: "map-orchestration", sourceTab: st.ui.activeTab };
        store.setSlice("ui", {
          popover: null,
          subviewStack: [next],
          subview: next
        });
      },
      openStatusTarget(target) {
        store.setSlice("ui", { popover: null });
        if (target === "workroute#gates") {
          store.setSlice("ui", { subviewStack: [], subview: null, activeTab: "workroute" });
          store.setSlice("workroute", { filter: "attention" });
        } else if (target === "workroute#active") {
          store.setSlice("ui", { subviewStack: [], subview: null, activeTab: "workroute" });
          store.setSlice("workroute", { filter: "all" });
        } else if (target === "routing#cooldowns") {
          actions.openEnvSection("routing");
        } else {
          store.setSlice("ui", { subviewStack: [], subview: null, activeTab: "board" });
        }
      },
      toggleWorkspacePin() {
        const st = store.getState();
        const pinned = !st.workspace.pinned;
        const hostCwd = st.workspace.hostFocusedCwd;
        const needsFollowSwitch = !pinned && Boolean(hostCwd) && normalizeScopePath(hostCwd) !== normalizeScopePath(st.workspace.path);
        if (needsFollowSwitch && hostCwd) {
          const ws = st.workspace.workspaces.find((w) => normalizeScopePath(w.path) === normalizeScopePath(hostCwd));
          store.batch(() => {
            store.setSlice("workspace", {
              pinned: false,
              path: hostCwd,
              name: ws?.name || hostCwd.split("/").filter(Boolean).pop() || hostCwd
            });
            store.setSlice("ui", {
              popover: null,
              subviewStack: [],
              subview: null,
              ticketDetail: null,
              ticketDetailCache: {},
              demandFormError: null
            });
          });
          syncBoardSnapshotFromWorker(hostCwd, { backgroundRefresh: true });
          syncWorkspacePresetFromWorker(hostCwd);
          void syncRuntimeFromWorker(hostCwd, { orchestration: true, clearFirst: true, reason: "unpin-follow" });
          pushAutoToast("已恢复跟随 Orca 宿主并同步当前工作区");
          return;
        }
        store.setSlice("workspace", { pinned });
        store.setSlice("ui", { popover: null });
        pushAutoToast(pinned ? "已固定当前工作区" : "已恢复跟随 Orca 宿主");
      },
      selectWorkspace(cwd) {
        const ws = store.getState().workspace.workspaces.find((w) => w.path === cwd);
        store.batch(() => {
          store.setSlice("workspace", {
            path: cwd,
            name: ws?.name || cwd.split("/").filter(Boolean).pop() || cwd,
            pinned: true
          });
          store.setSlice("ui", {
            popover: null,
            subviewStack: [],
            subview: null,
            ticketDetail: null,
            ticketDetailCache: {},
            demandFormError: null
          });
        });
        syncBoardSnapshotFromWorker(cwd, { backgroundRefresh: true });
        syncWorkspacePresetFromWorker(cwd);
        void syncRuntimeFromWorker(cwd, { orchestration: true, clearFirst: true, reason: "workspace-switch" });
      },
      refreshSnapshot() {
        const cwd = store.getState().workspace.path;
        store.setSlice("ui", { popover: null });
        if (!rpc?.isConnected) {
          pushAutoToast("离线预览模式，无法从远端刷新快照", "info");
          return;
        }
        if (!cwd) {
          pushAutoToast("当前未选中本地工作区，无法刷新快照", "warning");
          return;
        }
        if (store.getState().board.refreshing) return;
        syncBoardSnapshotFromWorker(cwd, { refreshFirst: true, notify: true });
        void syncRuntimeFromWorker(cwd, { orchestration: true, reconcile: true, reason: "manual-refresh" });
        void rpc.invoke("flowdeck.routing.health", { cwd, forceRefresh: true }).then((h2) => {
          if (h2?.ok) store.applyRoutingHealth(h2);
        }).catch(() => {
        });
        syncRosterFromWorker({ forceReload: true });
      },
      dismissCoexistence() {
        store.setSlice("workspace", (prev) => ({
          ...prev,
          coexistenceDismissed: true,
          coexistence: { ...prev.coexistence, dismissedForSession: true }
        }));
        if (rpc?.isConnected) {
          void rpc.invoke("flowdeck.migration.dismissCoexistence", void 0).catch(() => {
          });
        }
      },
      confirmPostMigration() {
        store.setSlice("workspace", { needsPostMigrationConfirmation: false });
        pushAutoToast("已确认迁移后的默认派发配置", "success");
      },
      dismissOnboarding() {
        const st = store.getState();
        store.setSlice("workspace", { onboardingDismissed: true });
        if (rpc?.isConnected) {
          void rpc.invoke("flowdeck.onboarding.dismiss", {
            cwd: st.workspace.path,
            dismiss: true,
            stageHash: st.workspace.onboarding?.failingStageHash
          }).catch(() => {
          });
        }
      },
      updateWorkspaceSmartRouting(value) {
        saveWorkspacePresetPatch({ smartRouting: value === "inherit" ? null : value === "true" });
      },
      updateWorkspaceAgent(agent) {
        saveWorkspacePresetPatch({ agent: agent.trim() ? agent.trim() : null });
      },
      updateWorkspaceLeanCoding(value) {
        saveWorkspacePresetPatch(
          { leanCoding: value === "inherit" ? null : value === "true" },
          { syncLean: true }
        );
      },
      updateWorkspaceLeanCodingLevel(value) {
        saveWorkspacePresetPatch(
          { leanCodingLevel: value === "inherit" ? null : value },
          { syncLean: true }
        );
      },
      setBoardQuery(query) {
        store.setSlice("board", { query });
      },
      setBoardStateFilter(filter) {
        store.setSlice("board", { stateFilter: filter });
      },
      quickDispatch(ticketKey) {
        const st = store.getState();
        if (st.ui.dispatchBusyTickets[ticketKey]) return;
        const ticket = findTicketByKey(ticketKey);
        if (!ticket) {
          pushAutoToast(`未找到工单 #${ticketKey}，已中止派发`, "danger");
          return;
        }
        const plan = resolveSingleTicketDispatch(previewContextFromState(st), ticket);
        if (plan.decision === "degraded_all_cooled") {
          store.setSlice("ui", {
            dispatchBanner: {
              tone: "danger",
              kind: "all_cooled",
              ticketKey: ticket.key,
              title: "全部备用跳均在冷却 · 严禁自动盲派",
              detail: `#${ticketKey} 的 4 跳候选全部处于冷却，请手动恢复冷却或在确认派发中选择其他 Agent。`
            }
          });
          return;
        }
        if (!rpc?.isConnected) {
          store.setSlice("ui", {
            dispatchBanner: {
              tone: "danger",
              kind: "info",
              ticketKey: ticket.key,
              title: `无法派发 #${ticketKey}：插件后台未连接`,
              detail: "当前处于离线模式，未修改本地运行态。"
            }
          });
          pushAutoToast(`无法派发 #${ticketKey}：插件后台未连接`, "danger");
          return;
        }
        const cwd = st.workspace.path;
        if (!cwd) {
          pushAutoToast("当前未选中本地工作区，无法派发", "danger");
          return;
        }
        const cachedDetail = st.ui.ticketDetailCache[ticket.key];
        const ticketBody = typeof ticket.body === "string" && ticket.body.trim().length > 0 ? ticket.body : cachedDetail?.body?.trim() ? cachedDetail.body : ticket.body;
        const ticketLabels = Array.isArray(ticket.labels) && ticket.labels.length > 0 ? [...ticket.labels] : Array.isArray(cachedDetail?.labels) && cachedDetail.labels.length > 0 ? [...cachedDetail.labels] : [];
        setTicketDispatchBusy(ticketKey, true);
        const run = async () => {
          let res = null;
          let timedOut = false;
          let errMsg = "";
          try {
            res = await rpc.invoke("flowdeck.demand.dispatch", {
              cwd,
              objective: ticket.title,
              tickets: [{
                ticketKey: ticket.key,
                title: ticket.title,
                body: ticketBody,
                labels: ticketLabels,
                ...ticket.url || cachedDetail?.url ? { url: ticket.url || cachedDetail?.url } : {},
                ...Array.isArray(ticket.writeTargets) && ticket.writeTargets.length > 0 ? { files: [...ticket.writeTargets] } : {}
              }],
              autoFocus: true
            });
          } catch (err) {
            timedOut = isTimeoutLikeError(err);
            errMsg = err instanceof Error && err.message ? err.message : "派发请求异常";
          } finally {
            setTicketDispatchBusy(ticketKey, false);
          }
          const status = res?.status || "";
          if (res?.ok && (status === "dispatched" || status === "launched" || status === "sent" || status === "typed")) {
            await refreshRuntimeSnapshots(cwd);
            const isLiveNow = store.getState().workroute.tickets.some(
              (w) => w.key === ticketKey && isActiveWorkRouteTicket(w)
            );
            const switched = Boolean(res.failoverDisclosure?.switched);
            const selectedAgent = res.failoverDisclosure?.to.agent || plan.selectedAgent;
            store.setSlice("ui", {
              dispatchBanner: switched && res.failoverDisclosure ? {
                tone: "warning",
                kind: "failover",
                ticketKey: ticket.key,
                showWorkRouteAction: true,
                title: `已自动切换备用：${res.failoverDisclosure.from.agent} → ${selectedAgent} · ${isLiveNow ? "已启动" : "已受理，等待会话出现"}`,
                detail: res.failoverDisclosure.reasonSummary || res.message || `#${ticketKey} 已切换备用路由。`
              } : {
                tone: isLiveNow ? "success" : "info",
                kind: "dispatched",
                ticketKey: ticket.key,
                showWorkRouteAction: true,
                title: isLiveNow ? `已派发 #${ticketKey} → ${selectedAgent}` : `已受理 #${ticketKey}，等待会话出现`,
                detail: res.message || `${plan.smart && plan.roleMatch && plan.trackInfo ? `角色 ${plan.roleMatch.role.name} · 轨道 ${TRACK_META[plan.trackInfo.track].short}` : "纯净单 Agent"}${plan.autoEscalateWT ? " · 已自动升格 Ticket Worktree 避撞" : ""}`
              }
            });
            pushAutoToast(
              isLiveNow ? `已派发 #${ticketKey} 至 ${selectedAgent}` : `已受理 #${ticketKey}，等待会话出现`,
              switched ? "warning" : "success"
            );
            return;
          }
          if (res?.requiresConfirmation || status === "requires_confirmation" || status === "confirm_required" || status === "setup_decision_needed") {
            pushConfirmDispatchSubview(ticket.key);
            pushAutoToast(res?.message || `#${ticketKey} 需要确认派发参数`, "info");
            return;
          }
          if (res?.uncertain || status === "uncertain_halted" || timedOut) {
            store.setSlice("ui", {
              dispatchBanner: {
                tone: "danger",
                kind: "uncertain",
                ticketKey: ticket.key,
                showWorkRouteAction: true,
                title: "uncertain 硬停 · 禁止自动切备用且禁止写入冷却",
                detail: res?.message || errMsg || "收到 outcome_unknown 或超时，请先前往运行态核实活跃会话再决定是否重试。"
              }
            });
            pushAutoToast(`#${ticketKey} 派发结果未知，请前往运行态核实`, "danger");
            void refreshRuntimeSnapshots(cwd);
            return;
          }
          if (status === "jumped_busy" || status === "jumped_worktree" || status === "orphan_worktree") {
            store.setSlice("ui", {
              dispatchBanner: {
                tone: "info",
                kind: "info",
                ticketKey: ticket.key,
                showWorkRouteAction: true,
                title: `已跳转至 #${ticketKey} 已有会话或工作区`,
                detail: res?.message || "检测到已有进行中会话或独立工作区，已直接定位。"
              }
            });
            pushAutoToast(res?.message || `已跳转至 #${ticketKey} 已有会话`, "info");
            return;
          }
          const reason = res?.message || errMsg || "派发失败，请稍后重试";
          store.setSlice("ui", {
            dispatchBanner: {
              tone: "danger",
              kind: "info",
              ticketKey: ticket.key,
              title: `派发 #${ticketKey} 失败`,
              detail: reason
            }
          });
          pushAutoToast(`派发 #${ticketKey} 失败：${reason}`, "danger");
        };
        void run();
      },
      setDemandField(field, value) {
        store.setSlice("ui", (prev) => ({
          ...prev,
          demandFormError: field === "title" ? null : prev.demandFormError,
          demandForm: { ...prev.demandForm, [field]: value }
        }));
      },
      submitDemand() {
        const st = store.getState();
        if (st.ui.busyAction === "submit-demand") return;
        const form = st.ui.demandForm;
        const title = form.title.trim();
        if (!title) {
          store.setSlice("ui", { demandFormError: "请输入需求标题后再提交" });
          return;
        }
        if (!rpc?.isConnected) {
          store.setSlice("ui", { demandFormError: "插件后台未连接，无法创建真实工单" });
          pushAutoToast("插件后台未连接，无法创建工单", "danger");
          return;
        }
        const cwd = st.workspace.path;
        if (!cwd) {
          store.setSlice("ui", { demandFormError: "当前未选中本地工作区，无法创建工单" });
          pushAutoToast("当前未选中本地工作区，无法创建工单", "danger");
          return;
        }
        store.setSlice("ui", { busyAction: "submit-demand", demandFormError: null });
        const run = async () => {
          let createRes;
          try {
            createRes = await rpc.request("flowdeck.tickets.create", {
              cwd,
              kind: "issue",
              title,
              body: form.body
            });
          } catch (err) {
            const msg = err instanceof Error && err.message ? err.message : "建票请求异常";
            store.setSlice("ui", { busyAction: null, demandFormError: msg });
            pushAutoToast(`创建工单失败：${msg}`, "danger");
            return;
          }
          const realKey = createRes.ok && createRes.data?.key != null ? String(createRes.data.key).trim() : "";
          if (!createRes.ok || !realKey) {
            const msg = !createRes.ok ? createRes.error?.message || "创建工单失败" : "创建工单返回缺少工单号，已中止派发";
            store.setSlice("ui", { busyAction: null, demandFormError: msg });
            pushAutoToast(`创建工单失败：${msg}`, "danger");
            return;
          }
          await dispatchCreatedDemand(
            {
              ticketKey: realKey,
              title,
              body: form.body,
              track: form.trackOverride || void 0,
              roleKey: form.roleOverride || void 0,
              isolation: form.isolationOverride || void 0
            },
            { fromNewDemand: true }
          );
        };
        void run();
      },
      retryCreatedDemandDispatch(ticketKey) {
        const st = store.getState();
        const payload = st.ui.dispatchBanner?.retryPayload;
        if (!payload || payload.ticketKey !== ticketKey) return;
        if (st.ui.dispatchBusyTickets[ticketKey]) return;
        void dispatchCreatedDemand(payload, { fromNewDemand: false });
      },
      pickConfirmHop(hopIndex) {
        store.setSlice("ui", (prev) => ({
          ...prev,
          confirmDraft: { ...prev.confirmDraft, hopIndex, agentOverride: "" }
        }));
      },
      setConfirmDraft(patch) {
        store.setSlice("ui", (prev) => ({
          ...prev,
          confirmDraft: { ...prev.confirmDraft, ...patch }
        }));
      },
      submitConfirmDispatch() {
        const st = store.getState();
        if (st.ui.busyAction === "confirm-dispatch") return;
        const draft = st.ui.confirmDraft;
        const found = draft.ticketKey ? findTicketByKey(draft.ticketKey) : null;
        const ticket = found || (draft.ticketKey && draft.ticketTitle ? { key: draft.ticketKey, title: draft.ticketTitle, body: draft.ticketBody, labels: [] } : null);
        if (!draft.ticketKey || !ticket) {
          const msg = draft.ticketKey ? `未找到待派发工单 #${draft.ticketKey}，已中止发送` : "缺少待派发工单号，已中止发送";
          store.setSlice("ui", {
            dispatchBanner: {
              tone: "danger",
              kind: "info",
              title: "确认派发失败：目标工单缺失",
              detail: msg
            }
          });
          pushAutoToast(msg, "danger");
          return;
        }
        if (!rpc?.isConnected) {
          store.setSlice("ui", {
            dispatchBanner: {
              tone: "danger",
              kind: "info",
              ticketKey: ticket.key,
              title: `无法派发 #${ticket.key}：插件后台未连接`,
              detail: "当前处于离线模式，未修改本地运行态。"
            }
          });
          pushAutoToast(`无法派发 #${ticket.key}：插件后台未连接`, "danger");
          return;
        }
        const cwd = st.workspace.path;
        if (!cwd) {
          pushAutoToast("当前未选中本地工作区，无法派发", "danger");
          return;
        }
        const plan = resolveSingleTicketDispatch(previewContextFromState(st), ticket, {
          hopIndex: draft.hopIndex !== null ? draft.hopIndex : void 0,
          agent: draft.agentOverride || void 0,
          surface: draft.surface !== "auto" ? draft.surface : void 0,
          isolation: draft.isolation || void 0,
          roleKey: draft.roleKey || void 0
        });
        const effectiveAgent = draft.agentOverride || plan.selectedAgent;
        const effectiveModel = !draft.agentOverride && plan.selectedModel && plan.selectedModel !== "auto" ? plan.selectedModel : void 0;
        const effectiveEffort = !draft.agentOverride && plan.selectedEffort && plan.selectedEffort !== "auto" ? plan.selectedEffort : void 0;
        const effectiveLean = getEffectiveLeanCoding(st.routing.config, st.workspace.preset);
        const resolvedLean = effectiveLean ? resolveEffectiveLeanCodingLevel(st.routing.config, st.workspace.preset, draft.leanCodingLevel || null) : null;
        const cachedDetail = st.ui.ticketDetailCache[ticket.key];
        const ticketBody = typeof ticket.body === "string" && ticket.body.trim().length > 0 ? ticket.body : cachedDetail?.body?.trim() ? cachedDetail.body : ticket.body;
        const ticketLabels = Array.isArray(ticket.labels) && ticket.labels.length > 0 ? [...ticket.labels] : Array.isArray(cachedDetail?.labels) && cachedDetail.labels.length > 0 ? [...cachedDetail.labels] : [];
        const ticketUrl = ("url" in ticket && typeof ticket.url === "string" && ticket.url.trim() ? ticket.url : void 0) || (cachedDetail?.url?.trim() ? cachedDetail.url : void 0);
        const ticketFiles = "writeTargets" in ticket && Array.isArray(ticket.writeTargets) && ticket.writeTargets.length > 0 ? [...ticket.writeTargets] : void 0;
        store.setSlice("ui", { busyAction: "confirm-dispatch" });
        setTicketDispatchBusy(ticket.key, true);
        const run = async () => {
          let res = null;
          let timedOut = false;
          let errMsg = "";
          try {
            res = await rpc.invoke("flowdeck.demand.dispatch", {
              cwd,
              objective: ticket.title,
              tickets: [{
                ticketKey: ticket.key,
                title: ticket.title,
                body: ticketBody,
                labels: ticketLabels,
                ...ticketUrl ? { url: ticketUrl } : {},
                ...ticketFiles ? { files: ticketFiles } : {},
                ...draft.roleKey ? { roleKey: draft.roleKey } : {},
                agent: effectiveAgent,
                ...effectiveModel ? { model: effectiveModel } : {},
                ...effectiveEffort ? { effort: effectiveEffort } : {},
                ...draft.isolation ? { workspaceIsolation: draft.isolation } : {}
              }],
              ...draft.isolation ? { workspaceIsolation: draft.isolation } : {},
              ...draft.surface !== "auto" ? { surface: draft.surface } : plan.surface ? { surface: plan.surface } : {},
              ...effectiveLean && draft.leanCodingLevel ? { leanCodingLevel: draft.leanCodingLevel } : {},
              autoFocus: true,
              bypassAutoFailover: true
            });
          } catch (err) {
            timedOut = isTimeoutLikeError(err);
            errMsg = err instanceof Error && err.message ? err.message : "手动确认派发请求异常";
          } finally {
            setTicketDispatchBusy(ticket.key, false);
            store.setSlice("ui", { busyAction: null });
          }
          const status = res?.status || "";
          if (res?.ok && (status === "sent" || status === "typed" || status === "dispatched" || status === "launched" || !status)) {
            await refreshRuntimeSnapshots(cwd);
            const isLiveNow = store.getState().workroute.tickets.some(
              (w) => w.key === ticket.key && isActiveWorkRouteTicket(w)
            );
            const curStack = store.getState().ui.subviewStack;
            const nextStack = curStack.length > 0 && curStack[curStack.length - 1].kind === "confirm-dispatch" ? curStack.slice(0, -1) : curStack;
            const nextTop = nextStack[nextStack.length - 1] ?? null;
            store.setSlice("ui", (prev) => ({
              ...prev,
              subviewStack: nextStack,
              subview: nextTop,
              confirmDraft: createEmptyConfirmDraft(),
              dispatchBanner: {
                tone: isLiveNow ? "success" : "info",
                kind: "manual",
                ticketKey: ticket.key,
                showWorkRouteAction: true,
                title: isLiveNow ? `已按手动确认派发 #${ticket.key} → ${effectiveAgent}` : `已受理手动派发 #${ticket.key} → ${effectiveAgent}，等待会话出现`,
                detail: `bypassAutoFailover: true · ${plan.isolation === "new-child" ? "独立 Ticket Worktree" : "当前工作区"} · ${plan.surface}${resolvedLean ? ` · leanLevel=${resolvedLean.level}` : ""}`
              }
            }));
            pushAutoToast(
              isLiveNow ? `已手动派发 #${ticket.key} (${effectiveAgent})` : `已受理 #${ticket.key}，等待会话出现`,
              "success"
            );
            return;
          }
          const deliverDetail = res?.message || "";
          if (status === "confirm_required" || status === "setup_decision_needed" || status === "requires_confirmation") {
            store.setSlice("ui", {
              dispatchBanner: {
                tone: "warning",
                kind: "info",
                ticketKey: ticket.key,
                title: `派发 #${ticket.key} 仍需确认`,
                detail: deliverDetail || "请调整会话形态或隔离参数后重试。"
              }
            });
            pushAutoToast(deliverDetail || "请调整参数后确认派发", "warning");
            return;
          }
          if (res?.uncertain || status === "uncertain_halted" || timedOut) {
            store.setSlice("ui", {
              dispatchBanner: {
                tone: "danger",
                kind: "uncertain",
                ticketKey: ticket.key,
                showWorkRouteAction: true,
                title: `手动派发 #${ticket.key} 结果未知`,
                detail: deliverDetail || errMsg || "收到 uncertain_halted 或 RPC 超时，请前往运行态核实活跃会话。"
              }
            });
            pushAutoToast(`#${ticket.key} 派发结果未知，请前往运行态核实`, "danger");
            void refreshRuntimeSnapshots(cwd);
            return;
          }
          if (status === "jumped_busy" || status === "jumped_worktree" || status === "orphan_worktree") {
            const curStack = store.getState().ui.subviewStack;
            const nextStack = curStack.length > 0 && curStack[curStack.length - 1].kind === "confirm-dispatch" ? curStack.slice(0, -1) : curStack;
            const nextTop = nextStack[nextStack.length - 1] ?? null;
            store.setSlice("ui", (prev) => ({
              ...prev,
              subviewStack: nextStack,
              subview: nextTop,
              confirmDraft: createEmptyConfirmDraft(),
              dispatchBanner: {
                tone: "info",
                kind: "info",
                ticketKey: ticket.key,
                showWorkRouteAction: true,
                title: `已跳转至 #${ticket.key} 已有会话或工作区`,
                detail: deliverDetail || "检测到已有进行中会话或工作区，已直接定位。"
              }
            }));
            pushAutoToast(deliverDetail || `已跳转至 #${ticket.key} 已有会话`, "info");
            return;
          }
          const reason = deliverDetail || errMsg || "手动确认派发失败";
          store.setSlice("ui", {
            dispatchBanner: {
              tone: "danger",
              kind: "info",
              ticketKey: ticket.key,
              title: `手动派发 #${ticket.key} 失败`,
              detail: reason
            }
          });
          pushAutoToast(`派发 #${ticket.key} 失败：${reason}`, "danger");
        };
        void run();
      },
      dismissDispatchBanner() {
        store.setSlice("ui", { dispatchBanner: null });
      },
      dismissToast(id) {
        store.removeToast(id);
      },
      setMapArchiveMode(mode) {
        const st = store.getState();
        const pool = st.map.containers.filter((c) => mode === "archived" ? c.state === "closed" : c.state !== "closed");
        const next = pool.find((c) => c.id === st.map.selectedContainerId) || pool[0] || null;
        store.setSlice("map", (prev) => ({
          ...prev,
          archiveMode: mode,
          selectedContainerId: next?.id || "",
          mapKey: next?.key || "",
          mapTitle: next?.title || "",
          mapKind: next?.kind || "map",
          mapState: next?.state || (mode === "archived" ? "closed" : "open"),
          mapUrl: next?.url || null,
          tickets: next && next.id === prev.selectedContainerId ? prev.tickets : [],
          statusFilter: "all",
          error: null
        }));
        if (next) {
          loadSelectedMapDetail();
        }
      },
      selectMapContainer(containerId) {
        const st = store.getState();
        const next = st.map.containers.find((c) => c.id === containerId) || null;
        if (!next) return;
        store.setSlice("map", (prev) => ({
          ...prev,
          archiveMode: next.state === "closed" ? "archived" : "active",
          selectedContainerId: next.id,
          mapKey: next.key,
          mapTitle: next.title,
          mapKind: next.kind,
          mapState: next.state,
          mapUrl: next.url || null,
          tickets: next.id === prev.selectedContainerId ? prev.tickets : [],
          statusFilter: "all",
          error: null
        }));
        loadSelectedMapDetail();
      },
      setMapStatusFilter(filter) {
        store.setSlice("map", { statusFilter: filter });
      },
      refreshMapDetail() {
        if (!rpc?.isConnected) {
          pushAutoToast("离线预览模式，无需同步远端地图", "info");
          return;
        }
        const cwd = store.getState().workspace.path;
        if (!cwd) {
          pushAutoToast("当前未选中本地工作区，无法刷新地图", "warning");
          return;
        }
        store.setSlice("map", (prev) => ({
          ...prev,
          loading: prev.containers.length === 0 || prev.tickets.length === 0,
          syncingLive: true,
          error: null
        }));
        const run = async () => {
          const refreshRes = await rpc.request("flowdeck.snapshot.refresh", { cwd, force: true, reason: "manual" });
          if (!refreshRes.ok) {
            const msg = refreshRes.error?.message || "刷新远端地图列表失败";
            store.setSlice("map", { loading: false, syncingLive: false, error: msg });
            pushAutoToast(`刷新地图失败：${msg}`, "danger");
            return;
          }
          const readRes = await rpc.request("flowdeck.snapshot.read", { cwd });
          if (!readRes.ok || !readRes.data) {
            const msg = !readRes.ok && readRes.error?.message || "读取地图快照失败";
            store.setSlice("map", { loading: false, syncingLive: false, error: msg });
            pushAutoToast(`读取地图快照失败：${msg}`, "danger");
            return;
          }
          store.applySnapshotRead(readRes.data);
          const afterMap = store.getState().map;
          if (afterMap.mapKey) {
            loadSelectedMapDetail({ forceLiveOnly: true, notify: true });
            return;
          }
          store.setSlice("map", { loading: false, syncingLive: false, error: null });
          const activeCount = afterMap.containers.filter((c) => c.state !== "closed").length;
          const archivedCount = afterMap.containers.length - activeCount;
          pushAutoToast(`已同步远端地图列表（进行中 ${activeCount} · 已归档 ${archivedCount}）`, "success");
        };
        void run().catch((err) => {
          const msg = err instanceof Error && err.message ? err.message : "刷新地图列表失败，请稍后重试";
          store.setSlice("map", { loading: false, syncingLive: false, error: msg });
          pushAutoToast(`刷新地图失败：${msg}`, "danger");
        });
      },
      openTicketDetail(ticketKey, sourceTab) {
        const st = store.getState();
        const tab = sourceTab || (st.ui.activeTab === "board" ? "board" : "map-v2");
        const { stack: nextStack, replacedTop } = pushTicketDetailToStack(st.ui.subviewStack, ticketKey, tab);
        const cached = st.ui.ticketDetailCache[ticketKey];
        const nextDetail = cached ? { ...cached, loading: false, error: null } : buildInitialTicketDetail(ticketKey, tab, Boolean(rpc?.isConnected));
        store.setSlice("ui", (prev) => ({
          ...prev,
          popover: null,
          subviewStack: nextStack,
          subview: nextStack[nextStack.length - 1] ?? null,
          ticketDetail: nextDetail,
          ticketDetailCache: cached ? prev.ticketDetailCache : { ...prev.ticketDetailCache, [ticketKey]: nextDetail }
        }));
        if (replacedTop) {
          pushAutoToast("已达 3 层详情上限，已替换当前页；返回上级可回到上一张", "info");
        }
        fetchTicketDetailFromWorker(ticketKey, { background: Boolean(cached) });
      },
      refreshTicketDetail() {
        const detail = store.getState().ui.ticketDetail;
        if (!detail) return;
        store.setSlice("ui", {
          ticketDetail: { ...detail, loading: Boolean(rpc?.isConnected), error: null }
        });
        fetchTicketDetailFromWorker(detail.ticketKey, { background: false });
      },
      setMapTicketAgent(ticketKey, agent) {
        store.setSlice("map", (prev) => {
          const next = { ...prev.overrides };
          const cur = next[ticketKey] || {};
          const updated = { ...cur, agent: agent || void 0 };
          if (!updated.agent && !updated.track && !updated.roleKey) {
            delete next[ticketKey];
          } else {
            next[ticketKey] = updated;
          }
          return { ...prev, overrides: next };
        });
      },
      setMapTicketAssignment(ticketKey, assignmentValue) {
        store.setSlice("map", (prev) => {
          const next = { ...prev.overrides };
          const cur = next[ticketKey] || {};
          const clean = assignmentValue.trim();
          const updated = clean ? { agent: cur.agent, track: cur.track, roleKey: clean } : { agent: cur.agent, track: cur.track };
          if (!updated.agent && !updated.track && !updated.roleKey) {
            delete next[ticketKey];
          } else {
            next[ticketKey] = updated;
          }
          return { ...prev, overrides: next };
        });
      },
      launchMapCoordinator() {
        const st = store.getState();
        if (st.map.mapState === "closed") {
          pushAutoToast("当前容器已归档，无法启动编排领队", "warning");
          return;
        }
        const mapTickets = st.map.containers.length > 0 ? st.map.tickets : st.map.tickets.length > 0 ? st.map.tickets : st.board.tickets;
        const targetTickets = mapTickets.filter((t) => t.state !== "closed");
        if (targetTickets.length === 0) {
          pushAutoToast(
            mapTickets.length > 0 ? "当前容器内所有子票均已关闭，无可编排工单" : "当前地图没有可编排的工单",
            "warning"
          );
          return;
        }
        const preview = precomputeMapOrchestration(previewContextFromState(st), targetTickets, st.map.overrides);
        if (!rpc?.isConnected) {
          store.setSlice("ui", {
            dispatchBanner: {
              tone: "danger",
              kind: "info",
              title: "无法启动编排领队：插件后台未连接",
              detail: "已移除离线假运行路径，请连接宿主后台后再启动编排。"
            }
          });
          pushAutoToast("插件后台未连接，无法启动编排领队", "danger");
          return;
        }
        if (st.ui.busyAction === "launch-coordinator") return;
        const cwd = st.workspace.path;
        if (!cwd) {
          pushAutoToast("当前未选中本地工作区，无法启动编排领队", "warning");
          return;
        }
        store.setSlice("ui", { busyAction: "launch-coordinator" });
        pushAutoToast(`正在启动编排领队（${targetTickets.length} 张未关闭工单）…`, "info");
        const targetKeySet = new Set(targetTickets.map((t) => t.key));
        const payload = {
          cwd,
          objective: st.map.mapTitle || `Map #${st.map.mapKey}`,
          tickets: targetTickets.map((t) => {
            const ov = st.map.overrides[t.key];
            const cached = st.ui.ticketDetailCache[t.key];
            const body = typeof t.body === "string" && t.body.trim().length > 0 ? t.body : cached?.body?.trim() ? cached.body : void 0;
            const labels = Array.isArray(t.labels) && t.labels.length > 0 ? [...t.labels] : Array.isArray(cached?.labels) && cached.labels.length > 0 ? [...cached.labels] : void 0;
            return {
              ticketKey: t.key,
              title: t.title,
              ...body ? { body } : {},
              ...labels ? { labels } : {},
              ...Array.isArray(t.writeTargets) && t.writeTargets.length > 0 ? { files: [...t.writeTargets] } : {},
              ...t.url ? { url: t.url } : {},
              deps: (t.deps || []).filter((dep) => targetKeySet.has(dep)),
              ...ov?.agent ? { agent: ov.agent } : {},
              ...ov?.track ? { track: ov.track } : {},
              ...ov?.roleKey ? { roleKey: ov.roleKey } : {}
            };
          })
        };
        void rpc.invoke("flowdeck.orchestration.launch", payload).then(async (res) => {
          store.setSlice("ui", { busyAction: null });
          if (!res || !res.ok) {
            const reason = res?.message || "启动编排领队失败，请查看 FlowDeck 日志";
            const isPlanBlocked = res?.status === "plan_blocked";
            const bannerKind = res?.uncertain || res?.status === "uncertain_halted" ? "uncertain" : res?.requiresConfirmation || res?.status === "requires_confirmation" ? "all_cooled" : "info";
            store.setSlice("ui", {
              dispatchBanner: {
                tone: "danger",
                kind: bannerKind,
                title: isPlanBlocked ? "计划自检未通过，已阻止启动" : "启动编排领队失败",
                detail: reason
              }
            });
            pushAutoToast(
              isPlanBlocked ? `计划自检阻止启动：${reason}` : `启动编排领队失败：${reason}`,
              "danger"
            );
            return;
          }
          const orchSnap = await rpc.invoke("flowdeck.orchestration.snapshot", { cwd }).catch(() => null);
          store.batch(() => {
            if (orchSnap) {
              store.applyOrchestrationSnapshot(orchSnap);
            }
            const switched = Boolean(res.failoverDisclosure?.switched);
            store.setSlice("ui", {
              subviewStack: [],
              subview: null,
              activeTab: "workroute",
              dispatchBanner: switched && res.failoverDisclosure ? {
                tone: "warning",
                kind: "failover",
                title: `编排领队已从 ${res.failoverDisclosure.from.agent} 切至 ${res.failoverDisclosure.to.agent} (Q4=A)`,
                detail: res.failoverDisclosure.reasonSummary || res.message || "已自动切备用并启动领队会话。"
              } : {
                tone: "success",
                kind: "dispatched",
                title: `已启动编排领队${res.chatTitle ? ` · ${res.chatTitle}` : ""}`,
                detail: res.message || `已加载离线 coordinator-pack.md（${preview.metrics.waveCount} 波次 / ${targetTickets.length} 张票）。`
              }
            });
          });
          pushAutoToast(
            res.message || "Coordinator Chat 已启动，进入运行态观测",
            res.failoverDisclosure?.switched ? "warning" : "success"
          );
        }).catch((err) => {
          const msg = err instanceof Error && err.message ? err.message : "启动编排领队请求异常";
          store.setSlice("ui", {
            busyAction: null,
            dispatchBanner: {
              tone: "danger",
              kind: isTimeoutLikeError(err) ? "uncertain" : "info",
              title: isTimeoutLikeError(err) ? "启动编排领队超时 · 请核实运行态" : "启动编排领队失败",
              detail: msg
            }
          });
          pushAutoToast(`启动编排领队失败：${msg}`, "danger");
          if (isTimeoutLikeError(err)) void refreshRuntimeSnapshots(cwd);
        });
      },
      redispatchMapTicket(ticketKey, target) {
        const st = store.getState();
        if (!rpc?.isConnected) {
          pushAutoToast("插件后台未连接，无法发起改归属重派", "danger");
          return;
        }
        if (st.map.redispatchBusyTicket) return;
        const mapTickets = st.map.containers.length > 0 ? st.map.tickets : st.map.tickets.length > 0 ? st.map.tickets : st.board.tickets;
        const ticket = mapTickets.find((t) => t.key === ticketKey);
        if (!ticket) {
          pushAutoToast(`未找到工单 #${ticketKey}，无法重派`, "warning");
          return;
        }
        const ov = st.map.overrides[ticketKey];
        const roleKey = ov?.roleKey?.trim() || "default";
        const cached = st.ui.ticketDetailCache[ticketKey];
        const body = typeof ticket.body === "string" && ticket.body.trim().length > 0 ? ticket.body : cached?.body?.trim() ? cached.body : void 0;
        const labels = Array.isArray(ticket.labels) && ticket.labels.length > 0 ? [...ticket.labels] : Array.isArray(cached?.labels) && cached.labels.length > 0 ? [...cached.labels] : void 0;
        const openMapTickets = mapTickets.filter((t) => t.state !== "closed");
        const preview = precomputeMapOrchestration(previewContextFromState(st), openMapTickets, st.map.overrides);
        const plannedItem = preview.waves.flatMap((w) => w.items).find((it) => it.ticket.key === ticketKey);
        const cwd = st.workspace.path;
        store.setSlice("map", {
          redispatchBusyTicket: ticketKey,
          skillFollowUpTicket: null
        });
        void rpc.invoke("flowdeck.orchestration.steer", {
          runId: target.runId,
          kind: "redispatch_assignment",
          ticketKey,
          ...target.taskId ? { taskId: target.taskId } : {},
          ...target.dispatchId ? { dispatchId: target.dispatchId } : {},
          roleKey,
          cwd: cwd || void 0,
          integrationBranch: preview.integrationBranch,
          concurrencyCeiling: preview.concurrencyCeiling,
          ticket: {
            ticketKey: ticket.key,
            title: ticket.title,
            ...body ? { body } : {},
            ...labels ? { labels } : {},
            ...Array.isArray(ticket.writeTargets) && ticket.writeTargets.length > 0 ? { files: [...ticket.writeTargets] } : {},
            ...ticket.url ? { url: ticket.url } : {},
            ...ticket.deps ? { deps: [...ticket.deps] } : {},
            ...ov?.agent ? { agent: ov.agent } : {},
            ...ov?.track ? { track: ov.track } : {},
            roleKey,
            // Spec §4.3: never relax write permission during assignment re-dispatch
            ...plannedItem && plannedItem.writeTools === false ? { enableWriteTools: false } : {}
          },
          text: `改归属为 ${roleKey} 并重派`
        }).then(async (res) => {
          const ok = Boolean(res?.ok);
          const msg = res?.message || (ok ? `已发起 #${ticketKey} 改归属重派（${roleKey}；旧任务取消，新建任务）` : `改归属重派失败：${res?.status || "未知错误"}`);
          store.setSlice("map", {
            redispatchBusyTicket: null,
            redispatchFeedback: {
              ticketKey,
              mode: "redispatch_new_task",
              ok,
              message: msg,
              roleKey,
              ...res?.cancelledTaskId ? { cancelledTaskId: res.cancelledTaskId } : {},
              ...res?.stoppedDispatchId ? { stoppedDispatchId: res.stoppedDispatchId } : {},
              ...res?.principleChecklist ? { principleChecklist: res.principleChecklist } : {}
            }
          });
          pushAutoToast(msg, ok ? "success" : "danger");
          if (ok && cwd) {
            const orchSnap = await rpc.invoke("flowdeck.orchestration.snapshot", { cwd }).catch(() => null);
            if (orchSnap) store.applyOrchestrationSnapshot(orchSnap);
          }
        }).catch((err) => {
          const msg = err instanceof Error && err.message ? err.message : "改归属重派请求异常";
          store.setSlice("map", {
            redispatchBusyTicket: null,
            redispatchFeedback: {
              ticketKey,
              mode: "redispatch_new_task",
              ok: false,
              message: msg,
              roleKey
            }
          });
          pushAutoToast(`改归属重派失败：${msg}`, "danger");
        });
      },
      toggleMapSkillFollowUp(ticketKey) {
        store.setSlice("map", (prev) => ({
          ...prev,
          skillFollowUpTicket: prev.skillFollowUpTicket === ticketKey ? null : ticketKey,
          skillFollowUpDraft: prev.skillFollowUpTicket === ticketKey ? prev.skillFollowUpDraft : { skillKey: "", text: "" }
        }));
      },
      setMapSkillFollowUpDraft(patch) {
        store.setSlice("map", (prev) => ({
          ...prev,
          skillFollowUpDraft: {
            skillKey: patch.skillKey !== void 0 ? patch.skillKey : prev.skillFollowUpDraft?.skillKey ?? "",
            text: patch.text !== void 0 ? patch.text : prev.skillFollowUpDraft?.text ?? ""
          }
        }));
      },
      sendMapWorkerSkillFollowUp(ticketKey, target) {
        const st = store.getState();
        if (!rpc?.isConnected) {
          pushAutoToast("插件后台未连接，无法发送 skill 补充指令", "danger");
          return;
        }
        if (st.map.redispatchBusyTicket) return;
        const draft = st.map.skillFollowUpDraft ?? { skillKey: "", text: "" };
        const skillKey = draft.skillKey.trim();
        const text = draft.text.trim();
        if (!skillKey && !text) {
          pushAutoToast("请先选择成员 skill 或填写一句补充说明", "warning");
          return;
        }
        store.setSlice("map", { redispatchBusyTicket: ticketKey });
        void rpc.invoke("flowdeck.orchestration.steer", {
          runId: target.runId,
          kind: "skill_followup",
          ticketKey,
          dispatchId: target.dispatchId,
          ...skillKey ? { skillKey } : {},
          text: text || `请补充加载成员 skill ${skillKey}`
        }).then((res) => {
          const ok = Boolean(res?.ok);
          const msg = res?.message || (ok ? `已向同 Worker（dispatch:${target.dispatchId}）发送 skill 补充指令，未新建任务` : `发送 skill 补充指令失败：${res?.status || "未知错误"}`);
          store.setSlice("map", {
            redispatchBusyTicket: null,
            ...ok ? { skillFollowUpTicket: null } : {},
            redispatchFeedback: {
              ticketKey,
              mode: "skill_followup_same_worker",
              ok,
              message: msg,
              ...res?.followUpCommand ? { followUpCommand: res.followUpCommand } : {}
            }
          });
          pushAutoToast(msg, ok ? "success" : "danger");
        }).catch((err) => {
          const msg = err instanceof Error && err.message ? err.message : "发送 skill 补充指令异常";
          store.setSlice("map", {
            redispatchBusyTicket: null,
            redispatchFeedback: {
              ticketKey,
              mode: "skill_followup_same_worker",
              ok: false,
              message: msg
            }
          });
          pushAutoToast(`发送 skill 补充指令失败：${msg}`, "danger");
        });
      },
      syncRuntimeFromWorker,
      retryWorkRouteSync() {
        const cwd = store.getState().workspace.path;
        if (!rpc?.isConnected) {
          pushAutoToast("插件后台未连接，无法同步运行态", "danger");
          return;
        }
        if (!cwd) {
          pushAutoToast("当前未选中本地工作区，无法同步运行态", "warning");
          return;
        }
        void syncRuntimeFromWorker(cwd, { orchestration: true, reconcile: true, reason: "retry" });
      },
      takeOverTicket(ticketKey, origin) {
        const st = store.getState();
        const target = resolveTakeoverTarget(ticketKey, st.workroute);
        if (!target) return;
        const locateInWorkRoute = (kind, key, filter) => {
          store.batch(() => {
            store.setSlice("ui", {
              activeTab: "workroute",
              subviewStack: [],
              subview: null,
              popover: null
            });
            store.setSlice("workroute", {
              filter,
              openMenuKey: null,
              locatedTarget: { kind, key, locatedAt: Date.now() }
            });
          });
          scrollLocatedIntoView(kind === "gate" ? `gate-card-${key}` : `wr-ticket-${key}`);
        };
        if (target.kind === "gate") {
          locateInWorkRoute("gate", target.gate.id, "attention");
          return;
        }
        if (target.kind === "terminal") {
          if (origin === "detail") {
            store.setSlice("ui", { subviewStack: [], subview: null });
          }
          actions.focusTicketSession(target.ticketKey, target.terminalId, target.workspaceId);
          return;
        }
        if (target.kind === "resumable") {
          if (origin === "detail") {
            store.setSlice("ui", { subviewStack: [], subview: null });
          }
          actions.resumeTicketSession(target.ticketKey, target.workspaceId);
          return;
        }
        const activeWs = st.workspace.workspaces.find(
          (w) => normalizeScopePath(w.path) === normalizeScopePath(st.workspace.path)
        );
        const sameWorkspace = !target.workspaceId || activeWs && activeWs.id === target.workspaceId;
        const chatLabel = target.chatTitle || target.item.title;
        if (sameWorkspace) {
          locateInWorkRoute("ticket", target.ticketKey, "all");
          pushAutoToast(`已在运行态定位 #${target.ticketKey}，请在顶部页签打开 Chat「${chatLabel}」`, "info");
          return;
        }
        if (!rpc?.isConnected) {
          if (st.workspace.pinned) {
            pushAutoToast(`面板当前固定在「${st.workspace.name}」，取消固定后可在运行态定位`, "warning");
          } else {
            locateInWorkRoute("ticket", target.ticketKey, "all");
            pushAutoToast(`请在顶部页签打开 Chat「${chatLabel}」`, "info");
          }
          return;
        }
        const cwd = st.workspace.path;
        const actionKey = `ticket:${target.ticketKey}`;
        setWorkRoutePendingAction(actionKey, "打开中…");
        void rpc.invoke("flowdeck.workroute.reopen", {
          action: "openWorkspace",
          ticketKey: target.ticketKey,
          workspaceId: target.workspaceId,
          cwd
        }).then((res) => {
          setWorkRoutePendingAction(actionKey, null);
          if (res?.snapshot) {
            store.applyWorkRouteSnapshot(res.snapshot, { expectedCwd: cwd, fromPush: false });
          }
          const latest = store.getState();
          if (res?.status === "opened" || res?.ok && !res?.status) {
            if (latest.workspace.pinned) {
              pushAutoToast(
                `面板当前固定在「${latest.workspace.name}」，取消固定后可在运行态定位`,
                "warning"
              );
              return;
            }
            const targetWs = latest.workspace.workspaces.find((w) => w.id === target.workspaceId);
            const wsName = targetWs?.name || target.workspaceId || latest.workspace.name;
            locateInWorkRoute("ticket", target.ticketKey, "all");
            pushAutoToast(`已切到「${wsName}」，请在顶部页签打开 Chat「${chatLabel}」`, "info");
            return;
          }
          if (res?.status === "worktree-deleted") {
            pushAutoToast(res.message || "工作区已不存在", "warning");
            return;
          }
          if (!latest.workspace.pinned) {
            locateInWorkRoute("ticket", target.ticketKey, "all");
          }
          pushAutoToast(`无法打开工作区${res?.message ? `：${res.message}` : ""}`, "warning");
        }).catch((err) => {
          setWorkRoutePendingAction(actionKey, null);
          const msg = err instanceof Error && err.message ? err.message : "打开工作区请求异常";
          if (!store.getState().workspace.pinned) {
            locateInWorkRoute("ticket", target.ticketKey, "all");
          }
          pushAutoToast(`无法打开工作区：${msg}`, "warning");
        });
      },
      setWorkRouteFilter(filter) {
        store.setSlice("workroute", { filter, openMenuKey: null, locatedTarget: null });
      },
      toggleWorkRouteStrip() {
        store.setSlice("workroute", (prev) => ({ ...prev, stripExpanded: !prev.stripExpanded }));
      },
      toggleHygieneStrip() {
        store.setSlice("workroute", (prev) => ({ ...prev, hygieneExpanded: !prev.hygieneExpanded }));
      },
      refreshHygiene() {
        const cwd = store.getState().workspace.path;
        if (rpc?.isConnected) {
          store.setSlice("workroute", { hygieneLoading: true });
          void rpc.invoke("flowdeck.hygiene.refresh", { cwd }).then((res) => {
            if (res?.ok) store.applyHygieneResult(res);
            else store.setSlice("workroute", { hygieneLoading: false });
          }).catch(() => {
            store.setSlice("workroute", { hygieneLoading: false });
          });
        } else {
          store.setSlice("workroute", (prev) => ({
            ...prev,
            hygieneSnapshot: prev.hygieneSnapshot ? { ...prev.hygieneSnapshot, computedAt: Date.now() } : prev.hygieneSnapshot
          }));
        }
        pushAutoToast("已触发代码卫生快照手动刷新", "success");
      },
      resolveGate(gateId, runId, optionText) {
        if (!rpc?.isConnected) {
          pushAutoToast("插件后台未连接，无法发送裁决至 Coordinator Chat", "danger");
          return;
        }
        const actionKey = `gate:${gateId}`;
        const sentAt = Date.now();
        store.batch(() => {
          setWorkRoutePendingAction(actionKey, "发送中…");
          store.setSlice("workroute", (prev) => ({
            ...prev,
            locatedTarget: null,
            gateConfirmations: {
              ...prev.gateConfirmations,
              [gateId]: { status: "sending", optionText, sentAt }
            }
          }));
        });
        void rpc.invoke("flowdeck.orchestration.steer", {
          runId,
          kind: "gate_resolution",
          gateId,
          text: optionText
        }).then((res) => {
          setWorkRoutePendingAction(actionKey, null);
          if (res?.status === "sent" || res?.ok && !res?.status) {
            store.setSlice("workroute", (prev) => ({
              ...prev,
              gateConfirmations: {
                ...prev.gateConfirmations,
                [gateId]: { status: "awaiting_confirm", optionText, sentAt: Date.now() }
              }
            }));
            return;
          }
          store.setSlice("workroute", (prev) => {
            const next = { ...prev.gateConfirmations };
            delete next[gateId];
            return { ...prev, gateConfirmations: next };
          });
          const reason = res?.message || res?.status || "Coordinator 未接收裁决";
          pushAutoToast(`裁决发送失败：${reason}`, "danger");
        }).catch((err) => {
          setWorkRoutePendingAction(actionKey, null);
          store.setSlice("workroute", (prev) => {
            const next = { ...prev.gateConfirmations };
            delete next[gateId];
            return { ...prev, gateConfirmations: next };
          });
          const reason = err instanceof Error && err.message ? err.message : "发送裁决请求异常";
          pushAutoToast(`裁决发送失败：${reason}`, "danger");
        });
      },
      focusTicketSession(ticketKey, terminalId, workspaceId) {
        const st = store.getState();
        const cwd = st.workspace.path;
        const locateTicket = () => {
          store.batch(() => {
            store.setSlice("ui", {
              activeTab: "workroute",
              subviewStack: [],
              subview: null,
              popover: null
            });
            store.setSlice("workroute", {
              filter: "all",
              openMenuKey: null,
              locatedTarget: { kind: "ticket", key: ticketKey, locatedAt: Date.now() }
            });
          });
          scrollLocatedIntoView(`wr-ticket-${ticketKey}`);
        };
        if (!terminalId) {
          actions.takeOverTicket(ticketKey, "workroute");
          return;
        }
        if (!rpc?.isConnected) {
          pushAutoToast("插件后台未连接，无法聚焦终端", "danger");
          return;
        }
        const actionKey = `ticket:${ticketKey}`;
        setWorkRoutePendingAction(actionKey, "切换中…");
        void rpc.invoke("flowdeck.workroute.focus", {
          terminalId,
          ticketKey,
          workspaceId
        }).then((res) => {
          setWorkRoutePendingAction(actionKey, null);
          if (res?.snapshot) {
            store.applyWorkRouteSnapshot(res.snapshot, { expectedCwd: cwd, fromPush: false });
          }
          const status = res?.status || (res?.focused ? "focused" : "failed");
          if (status === "focused") {
            return;
          }
          if (status === "preempted") {
            locateTicket();
            pushAutoToast("焦点被宿主抢占，已在运行态定位", "warning");
            return;
          }
          if (status === "exited") {
            locateTicket();
            pushAutoToast(res?.message || `终端已退出，请检查 #${ticketKey} 是否可恢复会话`, "warning");
            if (!res?.snapshot && cwd) {
              void syncRuntimeFromWorker(cwd, { orchestration: false, reason: "focus-exited" });
            }
            return;
          }
          locateTicket();
          pushAutoToast(`无法聚焦终端${res?.message ? `：${res.message}` : ""}`, "danger");
        }).catch((err) => {
          setWorkRoutePendingAction(actionKey, null);
          const msg = err instanceof Error && err.message ? err.message : "聚焦终端请求异常";
          locateTicket();
          pushAutoToast(`无法聚焦终端：${msg}`, "danger");
        });
      },
      resumeTicketSession(ticketKey, workspaceId) {
        if (!rpc?.isConnected) {
          pushAutoToast("插件后台未连接，无法恢复会话", "danger");
          return;
        }
        const cwd = store.getState().workspace.path;
        const actionKey = `ticket:${ticketKey}`;
        setWorkRoutePendingAction(actionKey, "恢复中…");
        store.setSlice("workroute", { openMenuKey: null });
        void rpc.invoke("flowdeck.workroute.resume", {
          ticketKey,
          cwd,
          workspaceId
        }).then((res) => {
          setWorkRoutePendingAction(actionKey, null);
          if (res?.snapshot) {
            store.applyWorkRouteSnapshot(res.snapshot, { expectedCwd: cwd, fromPush: false });
          }
          const status = res?.status;
          if (status === "resumed") {
            pushAutoToast(
              res.focused === false ? `#${ticketKey} 会话已恢复，请在工作区查看` : `#${ticketKey} 会话已恢复`,
              "success"
            );
            return;
          }
          if (status === "already_running") {
            pushAutoToast(res?.message || "该工单已有运行中的会话，请使用「切到终端」", "warning");
            return;
          }
          if (status === "unresumable") {
            pushAutoToast(res?.message || "当前 Agent 不支持会话恢复，请使用「新开会话」", "warning");
            return;
          }
          pushAutoToast(`恢复 #${ticketKey} 会话失败${res?.message ? `：${res.message}` : ""}`, "danger");
        }).catch((err) => {
          setWorkRoutePendingAction(actionKey, null);
          const msg = err instanceof Error && err.message ? err.message : "恢复会话请求异常";
          pushAutoToast(`恢复 #${ticketKey} 会话失败：${msg}`, "danger");
        });
      },
      reopenTicketWorkspace(ticketKey, workspaceId) {
        if (!rpc?.isConnected) {
          pushAutoToast("插件后台未连接，无法打开工作区", "danger");
          return;
        }
        const cwd = store.getState().workspace.path;
        const actionKey = `ticket:${ticketKey}`;
        setWorkRoutePendingAction(actionKey, "打开中…");
        store.setSlice("workroute", { openMenuKey: null });
        void rpc.invoke("flowdeck.workroute.reopen", {
          action: "openWorkspace",
          ticketKey,
          workspaceId,
          cwd
        }).then((res) => {
          setWorkRoutePendingAction(actionKey, null);
          if (res?.snapshot) {
            store.applyWorkRouteSnapshot(res.snapshot, { expectedCwd: cwd, fromPush: false });
          }
          if (res?.status === "opened" || res?.ok && !res?.status) {
            pushAutoToast(res?.message || `已打开 #${ticketKey} 工作区`, "info");
            return;
          }
          if (res?.status === "worktree-deleted") {
            pushAutoToast(res?.message || "工作区已不存在", "warning");
            return;
          }
          pushAutoToast(`打开工作区失败${res?.message ? `：${res.message}` : ""}`, "danger");
        }).catch((err) => {
          setWorkRoutePendingAction(actionKey, null);
          const msg = err instanceof Error && err.message ? err.message : "打开工作区请求异常";
          pushAutoToast(`打开工作区失败：${msg}`, "danger");
        });
      },
      reopenTicketNewSession(ticketKey, workspaceId) {
        if (!rpc?.isConnected) {
          pushAutoToast("插件后台未连接，无法新开会话", "danger");
          return;
        }
        const cwd = store.getState().workspace.path;
        const actionKey = `ticket:${ticketKey}`;
        setWorkRoutePendingAction(actionKey, "启动中…");
        store.setSlice("workroute", { openMenuKey: null });
        void rpc.invoke("flowdeck.workroute.reopen", {
          action: "newSession",
          ticketKey,
          workspaceId,
          cwd
        }).then((res) => {
          setWorkRoutePendingAction(actionKey, null);
          if (res?.snapshot) {
            store.applyWorkRouteSnapshot(res.snapshot, { expectedCwd: cwd, fromPush: false });
          }
          if (res?.status === "launched" || res?.ok && !res?.status) {
            pushAutoToast(`已为 #${ticketKey} 新开会话`, "success");
            return;
          }
          if (res?.status === "worktree-deleted") {
            pushAutoToast(res?.message || "工作区已不存在", "warning");
            return;
          }
          pushAutoToast(`新开会话失败${res?.message ? `：${res.message}` : ""}`, "danger");
        }).catch((err) => {
          setWorkRoutePendingAction(actionKey, null);
          const msg = err instanceof Error && err.message ? err.message : "新开会话请求异常";
          pushAutoToast(`新开会话失败：${msg}`, "danger");
        });
      },
      dismissTicketRecord(ticketKey) {
        const st = store.getState();
        const existing = st.workroute.tickets.find((t) => t.key === ticketKey);
        if (existing && isActiveWorkRouteTicket(existing)) {
          pushAutoToast(`#${ticketKey} 仍有在办会话，无法清理记录`, "warning");
          return;
        }
        if (!rpc?.isConnected) {
          pushAutoToast("插件后台未连接，无法清理记录", "danger");
          return;
        }
        const cwd = st.workspace.path;
        const actionKey = `ticket:${ticketKey}`;
        setWorkRoutePendingAction(actionKey, "清理中…");
        store.setSlice("workroute", { openMenuKey: null, confirmDanger: null });
        void rpc.invoke("flowdeck.workroute.dismiss", {
          ticketKey,
          cwd
        }).then((res) => {
          setWorkRoutePendingAction(actionKey, null);
          if (res?.dismissed === true) {
            if (res.snapshot) {
              store.applyWorkRouteSnapshot(res.snapshot, { expectedCwd: cwd, fromPush: false });
            } else if (cwd) {
              void syncRuntimeFromWorker(cwd, { orchestration: false, reason: "dismiss-sync" });
            }
            pushAutoToast(`已清理 #${ticketKey} 的运行记录`, "success");
            return;
          }
          pushAutoToast(`清理 #${ticketKey} 记录失败${res?.message ? `：${res.message}` : ""}`, "warning");
        }).catch((err) => {
          setWorkRoutePendingAction(actionKey, null);
          const msg = err instanceof Error && err.message ? err.message : "清理记录请求异常";
          pushAutoToast(`清理 #${ticketKey} 记录失败：${msg}`, "warning");
        });
      },
      releaseTicketRecord(ticketKey) {
        if (!rpc?.isConnected) {
          pushAutoToast("插件后台未连接，无法释放误报绑定", "danger");
          return;
        }
        const cwd = store.getState().workspace.path;
        const actionKey = `ticket:${ticketKey}`;
        setWorkRoutePendingAction(actionKey, "释放中…");
        store.setSlice("workroute", { openMenuKey: null });
        void rpc.invoke("flowdeck.workroute.release", {
          ticketKey,
          cwd
        }).then((res) => {
          setWorkRoutePendingAction(actionKey, null);
          if (res?.snapshot) {
            store.applyWorkRouteSnapshot(res.snapshot, { expectedCwd: cwd, fromPush: false });
          }
          if (res?.released === true) {
            pushAutoToast(`已释放 #${ticketKey} 的误报绑定`, "success");
            return;
          }
          if (res?.blocked === "has-work") {
            pushAutoToast("该工单仍有进行中的会话，未释放", "warning");
            return;
          }
          pushAutoToast(res?.message || "没有可释放的记录", "warning");
        }).catch((err) => {
          setWorkRoutePendingAction(actionKey, null);
          const msg = err instanceof Error && err.message ? err.message : "释放绑定请求异常";
          pushAutoToast(`释放 #${ticketKey} 绑定失败：${msg}`, "warning");
        });
      },
      openPrChecks(workspaceId) {
        if (!rpc?.isConnected) {
          pushAutoToast("插件后台未连接，无法打开 Orca PR Checks", "danger");
          return;
        }
        store.setSlice("workroute", { openMenuKey: null });
        void rpc.invoke("flowdeck.desktop.openChecks", {
          cwd: store.getState().workspace.path,
          workspaceId
        }).then((res) => {
          if (res?.ok && (res.status === "opened" || !res.status)) {
            pushAutoToast("已打开 Orca PR Checks 面板", "info");
            return;
          }
          pushAutoToast(`无法打开 Orca PR Checks${res?.message ? `：${res.message}` : ""}`, "warning");
        }).catch((err) => {
          const msg = err instanceof Error && err.message ? err.message : "打开 PR Checks 异常";
          pushAutoToast(`无法打开 Orca PR Checks：${msg}`, "danger");
        });
      },
      readOrchestrationWorker(dispatchId) {
        if (!rpc?.isConnected) {
          pushAutoToast("插件后台未连接，无法预览 Worker 输出", "danger");
          return;
        }
        const actionKey = `worker:${dispatchId}`;
        setWorkRoutePendingAction(actionKey, "读取中…");
        void rpc.invoke("flowdeck.orchestration.workerRead", {
          dispatchId,
          limit: 6
        }).then((res) => {
          setWorkRoutePendingAction(actionKey, null);
          if (res?.ok) {
            store.setSlice("workroute", { workerReadPreview: res });
          } else {
            pushAutoToast(`读取 Worker 输出失败${res?.message ? `：${res.message}` : ""}`, "warning");
          }
        }).catch((err) => {
          setWorkRoutePendingAction(actionKey, null);
          const msg = err instanceof Error && err.message ? err.message : "读取 Worker 输出异常";
          pushAutoToast(`读取 Worker 输出失败：${msg}`, "danger");
        });
      },
      stopOrchestrationWorker(dispatchId) {
        if (!rpc?.isConnected) {
          pushAutoToast("插件后台未连接，无法停机 Worker", "danger");
          return;
        }
        const cwd = store.getState().workspace.path;
        const actionKey = `worker:${dispatchId}`;
        setWorkRoutePendingAction(actionKey, "停机中…");
        store.setSlice("workroute", { confirmDanger: null, openMenuKey: null });
        void rpc.invoke("flowdeck.orchestration.workerStop", { dispatchId }).then((res) => {
          setWorkRoutePendingAction(actionKey, null);
          if (res?.ok) {
            pushAutoToast(res.message || res.status || `Worker ${dispatchId} 停机已处理`, "info");
            if (cwd) {
              void syncRuntimeFromWorker(cwd, { orchestration: true, reason: "worker-stop" });
            }
            return;
          }
          pushAutoToast(`停机失败${res?.message ? `：${res.message}` : ""}`, "danger");
        }).catch((err) => {
          setWorkRoutePendingAction(actionKey, null);
          const msg = err instanceof Error && err.message ? err.message : "停机请求异常";
          pushAutoToast(`停机失败：${msg}`, "danger");
        });
      },
      releaseOrchestrationWorker(dispatchId) {
        if (!rpc?.isConnected) {
          pushAutoToast("插件后台未连接，无法释放 Worker", "danger");
          return;
        }
        const cwd = store.getState().workspace.path;
        const actionKey = `worker:${dispatchId}`;
        setWorkRoutePendingAction(actionKey, "释放中…");
        void rpc.invoke("flowdeck.orchestration.workerRelease", { dispatchId }).then((res) => {
          setWorkRoutePendingAction(actionKey, null);
          if (res?.ok) {
            pushAutoToast(res.message || res.status || `Worker ${dispatchId} 已释放`, "info");
            if (cwd) {
              void syncRuntimeFromWorker(cwd, { orchestration: true, reason: "worker-release" });
            }
            return;
          }
          pushAutoToast(`释放 Worker 失败${res?.message ? `：${res.message}` : ""}`, "danger");
        }).catch((err) => {
          setWorkRoutePendingAction(actionKey, null);
          const msg = err instanceof Error && err.message ? err.message : "释放 Worker 请求异常";
          pushAutoToast(`释放 Worker 失败：${msg}`, "danger");
        });
      },
      pinCoordinatorEngine(runId, pinned) {
        if (!rpc?.isConnected) {
          pushAutoToast("插件后台未连接，无法钉住当前引擎", "danger");
          return;
        }
        const cwd = store.getState().workspace.path;
        const actionKey = `coord:${runId}`;
        setWorkRoutePendingAction(actionKey, pinned ? "钉住中…" : "解除中…");
        void rpc.invoke("flowdeck.orchestration.steer", {
          runId,
          kind: "pin_coordinator_engine",
          pinned,
          text: ""
        }).then((res) => {
          setWorkRoutePendingAction(actionKey, null);
          if (res?.ok) {
            pushAutoToast(res.message || (res.pinned ? "已钉住当前协调者引擎" : "已取消钉住当前引擎"), "info");
            if (cwd) {
              void syncRuntimeFromWorker(cwd, { orchestration: true, reason: "coordinator-pin" });
            }
            return;
          }
          pushAutoToast(`钉住当前引擎失败${res?.message ? `：${res.message}` : ""}`, "danger");
        }).catch((err) => {
          setWorkRoutePendingAction(actionKey, null);
          const msg = err instanceof Error && err.message ? err.message : "钉住当前引擎请求异常";
          pushAutoToast(`钉住当前引擎失败：${msg}`, "danger");
        });
      },
      handoverCoordinatorNow(runId, targetAgent) {
        if (!rpc?.isConnected) {
          pushAutoToast("插件后台未连接，无法执行协调者立即接替", "danger");
          return;
        }
        const cwd = store.getState().workspace.path;
        const actionKey = `coord:${runId}`;
        setWorkRoutePendingAction(actionKey, "接替中…");
        void rpc.invoke("flowdeck.orchestration.steer", {
          runId,
          kind: "handover_coordinator_now",
          ...targetAgent ? { targetAgent } : {},
          text: ""
        }).then((res) => {
          setWorkRoutePendingAction(actionKey, null);
          if (res?.ok) {
            pushAutoToast(
              res.message || `协调者已交接至 ${res.toAgent || "备用引擎"}（第 ${res.generation ?? 2} 代）`,
              "success"
            );
            if (cwd) {
              void syncRuntimeFromWorker(cwd, { orchestration: true, reason: "coordinator-handover" });
            }
            return;
          }
          const tone = res?.status === "chain_exhausted" ? "warning" : "danger";
          pushAutoToast(res?.message || "立即接替失败", tone);
          if (cwd && res?.status === "chain_exhausted") {
            void syncRuntimeFromWorker(cwd, { orchestration: true, reason: "coordinator-chain-exhausted" });
          }
        }).catch((err) => {
          setWorkRoutePendingAction(actionKey, null);
          const msg = err instanceof Error && err.message ? err.message : "立即接替请求异常";
          pushAutoToast(`立即接替失败：${msg}`, "danger");
        });
      },
      resendCoordinatorHandoff(runId) {
        if (!rpc?.isConnected) {
          pushAutoToast("插件后台未连接，无法补发交接提示词", "danger");
          return;
        }
        const cwd = store.getState().workspace.path;
        const actionKey = `coord:${runId}`;
        setWorkRoutePendingAction(actionKey, "补发中…");
        void rpc.invoke("flowdeck.orchestration.steer", {
          runId,
          kind: "resend_coordinator_handoff",
          text: ""
        }).then((res) => {
          setWorkRoutePendingAction(actionKey, null);
          if (res?.ok) {
            pushAutoToast(res.message || "已补发交接提示词", "success");
            if (cwd) {
              void syncRuntimeFromWorker(cwd, { orchestration: true, reason: "coordinator-resend-handoff" });
            }
            return;
          }
          pushAutoToast(`补发交接提示词失败${res?.message ? `：${res.message}` : ""}`, "danger");
        }).catch((err) => {
          setWorkRoutePendingAction(actionKey, null);
          const msg = err instanceof Error && err.message ? err.message : "补发交接提示词请求异常";
          pushAutoToast(`补发交接提示词失败：${msg}`, "danger");
        });
      },
      closeWorkerPreview() {
        store.setSlice("workroute", { workerReadPreview: null });
      },
      toggleWorkRouteMenu(key) {
        store.setSlice("workroute", (prev) => ({
          ...prev,
          locatedTarget: null,
          openMenuKey: prev.openMenuKey === key ? null : key
        }));
      },
      closeWorkRouteMenu() {
        store.setSlice("workroute", { openMenuKey: null });
      },
      requestConfirmDanger(req) {
        store.setSlice("workroute", {
          openMenuKey: null,
          locatedTarget: null,
          confirmDanger: req
        });
      },
      cancelConfirmDanger() {
        store.setSlice("workroute", { confirmDanger: null });
      },
      confirmPendingDanger() {
        const req = store.getState().workroute.confirmDanger;
        if (!req) return;
        if (req.kind === "stop-worker") {
          actions.stopOrchestrationWorker(req.targetId);
        } else if (req.kind === "dismiss-ticket") {
          actions.dismissTicketRecord(req.targetId);
        }
      },
      toggleFinishedTickets() {
        store.setSlice("workroute", (prev) => ({ ...prev, finishedExpanded: !prev.finishedExpanded }));
      },
      toggleLegacyRuns() {
        store.setSlice("workroute", (prev) => ({ ...prev, legacyRunsExpanded: !prev.legacyRunsExpanded }));
      },
      locateCoordinatorRun(runId) {
        if (!runId) return;
        store.batch(() => {
          store.setSlice("ui", {
            activeTab: "workroute",
            subviewStack: [],
            subview: null,
            popover: null
          });
          store.setSlice("workroute", {
            filter: "orchestration",
            openMenuKey: null,
            locatedTarget: { kind: "run", key: runId, locatedAt: Date.now() }
          });
        });
        scrollLocatedIntoView(`wr-run-${runId}`);
      },
      clearLocatedTarget() {
        if (store.getState().workroute.locatedTarget) {
          store.setSlice("workroute", { locatedTarget: null });
        }
      },
      toggleMasterSmartRouting() {
        const st = store.getState();
        const nextSmart = !st.routing.config.modules.smartRouting;
        store.batch(() => {
          store.setSlice("routing", (prev) => ({
            ...prev,
            config: { ...prev.config, modules: { ...prev.config.modules, smartRouting: nextSmart } }
          }));
          store.setSlice("workspace", (prev) => ({
            ...prev,
            preset: { ...prev.preset, smartRouting: void 0 }
          }));
          if (!nextSmart && st.ui.subview?.kind === "env-settings" && st.ui.subview.section === "routing") {
            store.setSlice("ui", { subview: { kind: "env-settings", section: "settings" } });
          }
        });
        persistConfigPatch({ modules: { smartRouting: nextSmart } });
        pushAutoToast(
          nextSmart ? "已开启智能路由模块" : "已关闭智能路由模块（纯净态；新开启的会话将不再加载路由工具）"
        );
      },
      autoRecommendTracks() {
        if (rpc?.isConnected) {
          void rpc.invoke("flowdeck.routing.autoRecommend", { forceRefresh: true }).then((res) => {
            if (res?.ok && res.config) {
              store.setSlice("routing", (prev) => ({ ...prev, config: res.config }));
            }
          }).catch(() => {
          });
        }
        store.setSlice("routing", (prev) => ({
          ...prev,
          config: {
            ...prev.config,
            routing: {
              ...prev.config.routing,
              tracks: {
                ...prev.config.routing.tracks,
                deep: { ...prev.config.routing.tracks.deep, agent: "claude" },
                balanced: { ...prev.config.routing.tracks.balanced, agent: "antigravity" },
                execution: { ...prev.config.routing.tracks.execution, agent: "codex" }
              }
            }
          }
        }));
        pushAutoToast("已按本机已装 Agent 智能推荐三轨", "success");
      },
      toggleFidelityBanner() {
        store.setSlice("routing", (prev) => ({ ...prev, fidelityBannerExpanded: !prev.fidelityBannerExpanded }));
      },
      adjustConcurrencyPreview(agentId, delta) {
        store.setSlice("routing", (prev) => {
          const cur = prev.concurrency[agentId] || { working: 0, starting: 0, waiting: 0 };
          return {
            ...prev,
            concurrency: {
              ...prev.concurrency,
              [agentId]: { ...cur, working: Math.max(0, cur.working + delta) }
            }
          };
        });
      },
      toggleManualBreak() {
        store.setSlice("routing", (prev) => ({ ...prev, manualBreakOpen: !prev.manualBreakOpen }));
      },
      setManualBreakField(field, value) {
        store.setSlice("routing", (prev) => {
          const nextForm = { ...prev.manualBreakForm, [field]: value };
          if (field === "agent") {
            const desc = getAgentDescriptors(prev.catalog)[String(value)];
            nextForm.model = desc?.models[0] || "auto";
          }
          return { ...prev, manualBreakForm: nextForm };
        });
      },
      confirmManualBreak() {
        const st = store.getState();
        const f = st.routing.manualBreakForm;
        const key = f.scope === "agent" ? `agent:${f.agent}` : `model:${f.agent}:${f.model}`;
        const preset = f.durationMin === 15 ? "15m" : f.durationMin === 30 ? "30m" : f.durationMin === 60 ? "60m" : "manual";
        if (rpc?.isConnected) {
          void rpc.invoke("flowdeck.cooldown.set", {
            agent: f.agent,
            model: f.scope === "model" ? f.model : void 0,
            scope: f.scope,
            reasonKind: "manual",
            preset,
            message: "用户两步手动熔断 (manual)",
            cwd: st.workspace.path
          }).catch(() => {
          });
        }
        const entry = {
          key,
          scope: f.scope,
          agent: f.agent,
          model: f.scope === "model" ? f.model : null,
          reasonKind: "manual",
          source: "manual",
          expiresAt: f.durationMin > 0 ? st.ui.now + f.durationMin * 60 * 1e3 : null,
          remainingMs: f.durationMin > 0 ? f.durationMin * 60 * 1e3 : null,
          message: "用户两步手动熔断 (manual)"
        };
        store.setSlice("routing", (prev) => ({
          ...prev,
          manualBreakOpen: false,
          cooldowns: [entry, ...prev.cooldowns.filter((c) => c.key !== key)]
        }));
        pushAutoToast(`已熔断 ${key}`, "warning");
      },
      recoverCooldown(key) {
        if (rpc?.isConnected) {
          void rpc.invoke("flowdeck.cooldown.clear", {
            key,
            cwd: store.getState().workspace.path
          }).catch(() => {
          });
        }
        store.setSlice("routing", (prev) => ({
          ...prev,
          cooldowns: prev.cooldowns.filter((c) => c.key !== key)
        }));
        pushAutoToast(`已恢复 ${key}`, "success");
      },
      toggleTrackEdit(track) {
        store.setSlice("routing", (prev) => ({ ...prev, trackEdit: prev.trackEdit === track ? null : track }));
      },
      setTrackPrimaryAgent(track, agent) {
        store.setSlice("routing", (prev) => {
          const nextTracks = {
            ...prev.config.routing.tracks,
            [track]: { ...prev.config.routing.tracks[track], agent }
          };
          return {
            ...prev,
            config: { ...prev.config, routing: { ...prev.config.routing, tracks: nextTracks } }
          };
        });
        persistConfigPatch({ routing: { tracks: { [track]: { agent } } } });
      },
      setTrackHop(track, hopIndex, patch) {
        store.setSlice("routing", (prev) => {
          const existing = [...prev.config.routing.tracks[track].fallbacks || []];
          if (!existing[hopIndex]) return prev;
          const desc = patch.agent ? getAgentDescriptors(prev.catalog)[patch.agent] : void 0;
          existing[hopIndex] = {
            ...existing[hopIndex],
            ...patch,
            ...patch.agent && !patch.model && desc?.models[0] ? { model: desc.models[0] } : {}
          };
          const nextTracks = {
            ...prev.config.routing.tracks,
            [track]: { ...prev.config.routing.tracks[track], fallbacks: existing }
          };
          return {
            ...prev,
            config: { ...prev.config, routing: { ...prev.config.routing, tracks: nextTracks } }
          };
        });
        const updated = store.getState().routing.config.routing.tracks[track].fallbacks;
        persistConfigPatch({ routing: { tracks: { [track]: { fallbacks: updated } } } });
      },
      toggleCapsCard() {
        store.setSlice("routing", (prev) => ({ ...prev, capsExpanded: !prev.capsExpanded }));
      },
      setOverflowPolicy(policy) {
        store.setSlice("routing", (prev) => {
          const nextPolicies = { ...prev.config.routing.agentPolicies };
          for (const k of Object.keys(nextPolicies)) {
            nextPolicies[k] = { ...nextPolicies[k], overflowPolicy: policy };
          }
          return {
            ...prev,
            config: {
              ...prev.config,
              routing: {
                ...prev.config.routing,
                concurrency: { ...prev.config.routing.concurrency, overflowPolicy: policy },
                agentPolicies: nextPolicies
              }
            }
          };
        });
        persistConfigPatch({ routing: { concurrency: { overflowPolicy: policy } } });
      },
      setAgentMaxConcurrent(agentId, cap) {
        store.setSlice("routing", (prev) => {
          const cur = prev.config.routing.agentPolicies[agentId] || { fallbacks: [], maxConcurrent: null };
          return {
            ...prev,
            config: {
              ...prev.config,
              routing: {
                ...prev.config.routing,
                agentPolicies: {
                  ...prev.config.routing.agentPolicies,
                  [agentId]: { ...cur, maxConcurrent: cap }
                }
              }
            }
          };
        });
        persistConfigPatch({ routing: { agentPolicies: { [agentId]: { maxConcurrent: cap } } } });
      },
      toggleRoster() {
        store.setSlice("routing", (prev) => ({ ...prev, rosterExpanded: !prev.rosterExpanded }));
      },
      refreshRoster() {
        syncRosterFromWorker({ forceReload: true, notify: true });
      },
      togglePackSource(sourceId) {
        store.setSlice("routing", (prev) => {
          const nextSources = prev.config.prompts.sources.map(
            (s) => s.id === sourceId ? { ...s, enabled: !s.enabled } : s
          );
          return {
            ...prev,
            config: { ...prev.config, prompts: { ...prev.config.prompts, sources: nextSources } }
          };
        });
        const target = store.getState().routing.config.prompts.sources.find((s) => s.id === sourceId);
        if (rpc?.isConnected && target) {
          void rpc.invoke("flowdeck.roster.manage", {
            action: "toggle",
            sourceId,
            enabled: target.enabled
          }).then(() => {
            syncRosterFromWorker({ forceReload: true });
          }).catch(() => {
          });
        }
        pushAutoToast(target?.enabled ? `已挂载 ${target.label || sourceId} 角色包` : "已停用外部角色包，回退内置 3 角色");
      },
      setRosterQuery(query) {
        store.setSlice("routing", { rosterQuery: query });
      },
      setRoleTrack(roleKey, track) {
        store.setSlice("routing", (prev) => ({
          ...prev,
          config: {
            ...prev.config,
            routing: {
              ...prev.config.routing,
              agents: {
                ...prev.config.routing.agents,
                [roleKey]: { ...prev.config.routing.agents[roleKey] || {}, track }
              }
            }
          }
        }));
        persistConfigPatch({ routing: { agents: { [roleKey]: { track } } } });
        pushAutoToast(`已更新 ${roleKey} 默认轨道 → ${track}`);
      },
      renameDepartment(departmentId, name) {
        const cleanName = name.trim();
        if (!cleanName) {
          pushAutoToast("部门名称不能为空", "warning");
          return;
        }
        const prevRouting = store.getState().routing;
        const mutated = renameDepartmentInIndex(prevRouting.departmentIndex, departmentId, cleanName);
        if (!mutated.ok) {
          pushAutoToast(mutated.error, "warning");
          return;
        }
        store.setSlice("routing", {
          departmentIndex: mutated.index,
          memberSkills: listMemberSkillsWithDepartment(mutated.index, prevRouting.memberSkills)
        });
        if (rpc?.isConnected) {
          void rpc.invoke("flowdeck.roster.manage", {
            action: "rename_department",
            departmentId,
            name: cleanName
          }).then((res) => {
            if (res?.ok && res.departmentIndex) {
              store.setSlice("routing", {
                departmentIndex: res.departmentIndex,
                memberSkills: Array.isArray(res.memberSkills) ? res.memberSkills : listMemberSkillsWithDepartment(res.departmentIndex, prevRouting.memberSkills)
              });
              pushAutoToast(`部门已改名为「${cleanName}」`, "success");
            } else if (res && !res.ok) {
              store.setSlice("routing", {
                departmentIndex: prevRouting.departmentIndex,
                memberSkills: prevRouting.memberSkills
              });
              pushAutoToast(`部门改名失败：${res.error || "未知错误"}`, "danger");
            }
          }).catch(() => {
            store.setSlice("routing", {
              departmentIndex: prevRouting.departmentIndex,
              memberSkills: prevRouting.memberSkills
            });
            pushAutoToast("部门改名请求异常", "danger");
          });
        } else {
          pushAutoToast(`部门已改名为「${cleanName}」`, "success");
        }
      },
      setDepartmentScope(departmentId, scopeTerms, scopeTermsEn) {
        const cleanZh = scopeTerms.map((t) => t.trim()).filter((t) => t.length > 0);
        const cleanEn = scopeTermsEn.map((t) => t.trim()).filter((t) => t.length > 0);
        const prevRouting = store.getState().routing;
        const mutated = setDepartmentScopeInIndex(prevRouting.departmentIndex, departmentId, cleanZh, cleanEn);
        if (!mutated.ok) {
          pushAutoToast(mutated.error, "warning");
          return;
        }
        store.setSlice("routing", {
          departmentIndex: mutated.index,
          memberSkills: listMemberSkillsWithDepartment(mutated.index, prevRouting.memberSkills)
        });
        const applyServerResult = (res) => {
          if (res?.ok && res.departmentIndex) {
            store.setSlice("routing", {
              departmentIndex: res.departmentIndex,
              memberSkills: Array.isArray(res.memberSkills) ? res.memberSkills : listMemberSkillsWithDepartment(res.departmentIndex, prevRouting.memberSkills)
            });
            pushAutoToast(`部门管辖用词已更新`, "success");
          } else if (res && !res.ok) {
            store.setSlice("routing", {
              departmentIndex: prevRouting.departmentIndex,
              memberSkills: prevRouting.memberSkills
            });
            pushAutoToast(`管辖用词保存失败：${res.error || "未知错误"}`, "danger");
          }
        };
        if (rpc?.isConnected) {
          void rpc.invoke("flowdeck.roster.manage", {
            action: "set_department_scope",
            departmentId,
            scopeTerms: cleanZh,
            scopeTermsEn: cleanEn
          }).then(applyServerResult).catch(() => {
            store.setSlice("routing", {
              departmentIndex: prevRouting.departmentIndex,
              memberSkills: prevRouting.memberSkills
            });
            pushAutoToast("管辖用词保存请求异常", "danger");
          });
        } else {
          pushAutoToast(`部门管辖用词已更新`, "success");
        }
      },
      openDepartmentScopeEditor(departmentId) {
        const prevRouting = store.getState().routing;
        const dept = prevRouting.departmentIndex.departments.find((d) => d.id === departmentId);
        if (!dept) return;
        store.setSlice("routing", {
          scopeDraft: { deptId, zh: dept.scopeTerms.join("、"), en: (dept.scopeTermsEn ?? []).join(", ") }
        });
      },
      updateDepartmentScopeDraft(patch) {
        const prevRouting = store.getState().routing;
        if (!prevRouting.scopeDraft.deptId) return;
        store.setSlice("routing", {
          scopeDraft: { ...prevRouting.scopeDraft, ...patch }
        });
      },
      closeDepartmentScopeEditor() {
        store.setSlice("routing", { scopeDraft: { deptId: null, zh: "", en: "" } });
      },
      dissolveDepartment(departmentId) {
        const prevRouting = store.getState().routing;
        const target = prevRouting.departmentIndex.departments.find((d) => d.id === departmentId);
        const mutated = dissolveDepartmentInIndex(prevRouting.departmentIndex, departmentId);
        if (!mutated.ok) {
          pushAutoToast(mutated.error, "warning");
          return;
        }
        store.setSlice("routing", {
          departmentIndex: mutated.index,
          memberSkills: listMemberSkillsWithDepartment(mutated.index, prevRouting.memberSkills)
        });
        if (rpc?.isConnected) {
          void rpc.invoke("flowdeck.roster.manage", {
            action: "dissolve_department",
            departmentId
          }).then((res) => {
            if (res?.ok && res.departmentIndex) {
              store.setSlice("routing", {
                departmentIndex: res.departmentIndex,
                memberSkills: Array.isArray(res.memberSkills) ? res.memberSkills : listMemberSkillsWithDepartment(res.departmentIndex, prevRouting.memberSkills)
              });
              pushAutoToast(`已解散部门「${target?.name || departmentId}」，成员已移回「其他」`, "info");
            } else if (res && !res.ok) {
              store.setSlice("routing", {
                departmentIndex: prevRouting.departmentIndex,
                memberSkills: prevRouting.memberSkills
              });
              pushAutoToast(`解散部门失败：${res.error || "未知错误"}`, "danger");
            }
          }).catch(() => {
            store.setSlice("routing", {
              departmentIndex: prevRouting.departmentIndex,
              memberSkills: prevRouting.memberSkills
            });
            pushAutoToast("解散部门请求异常", "danger");
          });
        } else {
          pushAutoToast(`已解散部门「${target?.name || departmentId}」，成员已移回「其他」`, "info");
        }
      },
      moveMemberSkill(memberKey, targetDepartmentId) {
        const prevRouting = store.getState().routing;
        const fallback = prevRouting.memberSkills.find((s) => s.key === memberKey);
        const mutated = moveMemberInDepartmentIndex(
          prevRouting.departmentIndex,
          memberKey,
          targetDepartmentId,
          fallback ? {
            key: fallback.key,
            name: fallback.name,
            ...fallback.scope ? { scope: fallback.scope } : {},
            ...fallback.path ? { path: fallback.path } : {}
          } : null
        );
        if (!mutated.ok) {
          pushAutoToast(mutated.error, "warning");
          return;
        }
        const targetName = targetDepartmentId ? prevRouting.departmentIndex.departments.find((d) => d.id === targetDepartmentId)?.name || targetDepartmentId : "其他";
        store.setSlice("routing", {
          departmentIndex: mutated.index,
          memberSkills: listMemberSkillsWithDepartment(mutated.index, prevRouting.memberSkills)
        });
        if (rpc?.isConnected) {
          void rpc.invoke("flowdeck.roster.manage", {
            action: "move_member",
            memberKey,
            targetDepartmentId
          }).then((res) => {
            if (res?.ok && res.departmentIndex) {
              store.setSlice("routing", {
                departmentIndex: res.departmentIndex,
                memberSkills: Array.isArray(res.memberSkills) ? res.memberSkills : listMemberSkillsWithDepartment(res.departmentIndex, prevRouting.memberSkills)
              });
              pushAutoToast(`已将 ${fallback?.name || memberKey} 移至「${targetName}」`, "success");
            } else if (res && !res.ok) {
              store.setSlice("routing", {
                departmentIndex: prevRouting.departmentIndex,
                memberSkills: prevRouting.memberSkills
              });
              pushAutoToast(`挪动成员失败：${res.error || "未知错误"}`, "danger");
            }
          }).catch(() => {
            store.setSlice("routing", {
              departmentIndex: prevRouting.departmentIndex,
              memberSkills: prevRouting.memberSkills
            });
            pushAutoToast("挪动成员请求异常", "danger");
          });
        } else {
          pushAutoToast(`已将 ${fallback?.name || memberKey} 移至「${targetName}」`, "success");
        }
      },
      runQuickSkill(skillName) {
        store.setSlice("ui", { popover: null });
        store.setSlice("workspace", { skillDocPreview: null });
        if (rpc?.isConnected) {
          void rpc.invoke("flowdeck.deliver.send", {
            cwd: store.getState().workspace.path,
            text: `/${skillName}`,
            strategy: "auto"
          }).catch(() => {
          });
        }
        pushAutoToast(`已快捷派发 /${skillName}`, "success");
      },
      setQuickSkillQuery(query) {
        store.setSlice("workspace", { quickSkillQuery: query });
      },
      openQuickSkillDoc(skillName) {
        const st = store.getState();
        const lang = st.workspace.skillLang;
        const cat = getQuickSkillsCatalog();
        const found = [...cat.core, ...cat.ponytail].find((s) => s.name === skillName);
        const fallbackZh = found ? `/${found.name} — ${found.descZh}` : `/${skillName}`;
        const fallbackEn = found ? `/${found.name} — ${found.descEn}` : `/${skillName}`;
        store.setSlice("workspace", {
          skillDocPreview: {
            skillName,
            lang,
            zh: fallbackZh,
            en: fallbackEn,
            loading: Boolean(rpc?.isConnected)
          }
        });
        if (rpc?.isConnected) {
          void rpc.request("flowdeck.skills.readDoc", {
            skillName,
            cwd: st.workspace.path,
            lang: "both"
          }).then((res) => {
            if (res.ok && res.data) {
              store.setSlice("workspace", (prev) => {
                if (prev.skillDocPreview?.skillName !== skillName) return prev;
                return {
                  ...prev,
                  skillDocPreview: {
                    ...prev.skillDocPreview,
                    zh: res.data.zh || fallbackZh,
                    en: res.data.en || fallbackEn,
                    loading: false
                  }
                };
              });
            } else {
              store.setSlice("workspace", (prev) => prev.skillDocPreview?.skillName === skillName ? { ...prev, skillDocPreview: { ...prev.skillDocPreview, loading: false } } : prev);
            }
          }).catch(() => {
            store.setSlice("workspace", (prev) => prev.skillDocPreview?.skillName === skillName ? { ...prev, skillDocPreview: { ...prev.skillDocPreview, loading: false } } : prev);
          });
        }
      },
      setQuickSkillDocLang(lang) {
        store.setSlice("workspace", (prev) => prev.skillDocPreview ? { ...prev, skillDocPreview: { ...prev.skillDocPreview, lang } } : prev);
      },
      closeQuickSkillDoc() {
        store.setSlice("workspace", { skillDocPreview: null });
      },
      toggleLeanCodingModule() {
        const st = store.getState();
        const nextEnabled = !st.routing.config.modules.leanCoding;
        const savedLevel = st.routing.config.leanCoding?.defaultLevel || DEFAULT_LEAN_CODING_LEVEL;
        store.batch(() => {
          store.setSlice("routing", (prev) => ({
            ...prev,
            config: {
              ...prev.config,
              modules: { ...prev.config.modules, leanCoding: nextEnabled },
              leanCoding: {
                defaultLevel: prev.config.leanCoding?.defaultLevel || DEFAULT_LEAN_CODING_LEVEL,
                bandBridge: Boolean(prev.config.leanCoding?.bandBridge)
              }
            }
          }));
          recomputeLocalLeanRulesDrift();
        });
        persistConfigPatch({ modules: { leanCoding: nextEnabled } });
        syncLeanStatusFromWorker();
        pushAutoToast(
          nextEnabled ? `已开启精简编码模块（档位 ${savedLevel}）` : "已关闭精简编码模块（保留已保存档位与 Band 开关，绝不静默改仓）"
        );
      },
      setGlobalLeanCodingLevel(level) {
        store.setSlice("routing", (prev) => ({
          ...prev,
          config: {
            ...prev.config,
            leanCoding: {
              ...prev.config.leanCoding || {},
              defaultLevel: level
            }
          }
        }));
        recomputeLocalLeanRulesDrift();
        persistConfigPatch({ leanCoding: { defaultLevel: level } });
        syncLeanStatusFromWorker();
        pushAutoToast(`全局精简编码档位已设为 ${level}（AGENTS.md 绝不静默改写）`);
      },
      toggleBandBridge() {
        const st = store.getState();
        const nextBridge = !st.routing.config.leanCoding?.bandBridge;
        store.setSlice("routing", (prev) => ({
          ...prev,
          config: {
            ...prev.config,
            leanCoding: {
              defaultLevel: prev.config.leanCoding?.defaultLevel || DEFAULT_LEAN_CODING_LEVEL,
              bandBridge: nextBridge
            }
          }
        }));
        persistConfigPatch({ leanCoding: { bandBridge: nextBridge } });
        syncLeanStatusFromWorker();
        pushAutoToast(
          nextBridge ? "已开启 External Band Bridge（只读外部 Claude Code 账本）" : "已关闭 External Band Bridge"
        );
      },
      syncLeanCodingRules() {
        const st = store.getState();
        const cwd = st.workspace.path;
        const { level } = resolveEffectiveLeanCodingLevel(st.routing.config, st.workspace.preset);
        if (st.workspace.leanRulesStatus?.status === "malformed") {
          pushAutoToast("AGENTS.md 标记畸形，已硬拒绝写入，请先手动修复", "danger");
          return;
        }
        if (level === "off") {
          pushAutoToast("当前档位为 off，无法写入精简编码规则块", "warning");
          return;
        }
        if (rpc?.isConnected) {
          void rpc.invoke("flowdeck.rules.leanCoding.sync", { cwd }).then((res) => {
            if (res && typeof res.status === "string") {
              store.applyLeanRulesStatus(res);
              pushAutoToast(
                res.ok ? `已写入 / 同步 AGENTS.md flowdeck:lean-coding 块 (${res.blockLevel || level})` : res.message || "同步 AGENTS.md 失败",
                res.ok ? "success" : "danger"
              );
            }
          }).catch(() => {
            pushAutoToast("同步 AGENTS.md 精简编码规则块失败", "danger");
          });
        } else {
          const targetLevel = level;
          store.setSlice("workspace", {
            leanRulesStatus: {
              ok: true,
              status: "present",
              filePath: `${cwd}/AGENTS.md`,
              blockLevel: targetLevel,
              effectiveLevel: targetLevel,
              effectiveEnabled: true
            }
          });
          pushAutoToast(`已显式同步 AGENTS.md flowdeck:lean-coding 块至 ${targetLevel}（不影响 flowdeck:rules）`, "success");
        }
      },
      removeLeanCodingRules() {
        const st = store.getState();
        const cwd = st.workspace.path;
        if (st.workspace.leanRulesStatus?.status === "malformed") {
          pushAutoToast("AGENTS.md 标记畸形，已硬拒绝清理，请先手动修复", "danger");
          return;
        }
        if (rpc?.isConnected) {
          void rpc.invoke("flowdeck.rules.leanCoding.remove", { cwd }).then((res) => {
            if (res && typeof res.status === "string") {
              const effectiveEnabled = getEffectiveLeanCoding(store.getState().routing.config, store.getState().workspace.preset);
              const { level } = resolveEffectiveLeanCodingLevel(store.getState().routing.config, store.getState().workspace.preset);
              store.applyLeanRulesStatus({
                ok: res.ok,
                status: res.status,
                filePath: res.filePath,
                blockLevel: null,
                effectiveLevel: level,
                effectiveEnabled,
                message: res.message
              });
              pushAutoToast(
                res.ok ? "已安全清理 AGENTS.md flowdeck:lean-coding 块（flowdeck:rules 保持不变）" : res.message || "清理 AGENTS.md 失败",
                res.ok ? "info" : "danger"
              );
            }
          }).catch(() => {
            pushAutoToast("清理 AGENTS.md 精简编码规则块失败", "danger");
          });
        } else {
          const effectiveEnabled = getEffectiveLeanCoding(st.routing.config, st.workspace.preset);
          const { level } = resolveEffectiveLeanCodingLevel(st.routing.config, st.workspace.preset);
          store.setSlice("workspace", {
            leanRulesStatus: {
              ok: true,
              status: "absent",
              filePath: `${cwd}/AGENTS.md`,
              blockLevel: null,
              effectiveLevel: level,
              effectiveEnabled
            }
          });
          pushAutoToast("已安全清理 AGENTS.md flowdeck:lean-coding 块（flowdeck:rules 保持不变）", "info");
        }
      },
      syncSkills() {
        if (rpc?.isConnected) {
          void rpc.invoke("flowdeck.skills.install", {
            skills: [],
            targetId: "global-shared",
            cwd: store.getState().workspace.path,
            lang: store.getState().workspace.skillLang,
            updateOutdated: true
          }).catch(() => {
          });
        }
        pushAutoToast("已触发统一技能同步 (.flowdeck-skills.json)", "success");
      },
      setSkillLang(lang) {
        store.setSlice("workspace", { skillLang: lang });
        pushAutoToast(`技能语言已切换为 ${lang === "zh" ? "中文" : "English"}`);
      },
      cleanLegacySkillManifests() {
        if (rpc?.isConnected) {
          void rpc.invoke("flowdeck.skills.cleanLegacyManifests", void 0).catch(() => {
          });
        }
        store.setSlice("workspace", (prev) => ({
          ...prev,
          coexistence: { ...prev.coexistence, canCleanLegacySkillManifests: false, legacySkillManifestPaths: [] }
        }));
        pushAutoToast("已清理旧插件残留技能清单", "success");
      },
      runChecks() {
        if (rpc?.isConnected) {
          void rpc.request("flowdeck.checks.run", { cwd: store.getState().workspace.path }).catch(() => {
          });
        }
        pushAutoToast("环境健康检查已刷新", "success");
      },
      applyRulesOptIn(action) {
        if (rpc?.isConnected) {
          void rpc.invoke("flowdeck.rules.optIn", { action, cwd: store.getState().workspace.path }).catch(() => {
          });
        }
        pushAutoToast("已更新工作区 AGENTS.md 规则块", "success");
      },
      setGlobalDispatch(patch) {
        store.setSlice("routing", (prev) => ({
          ...prev,
          config: {
            ...prev.config,
            dispatch: { ...prev.config.dispatch, ...patch }
          }
        }));
        persistConfigPatch({ dispatch: patch });
      },
      refreshUsageKeyStatus() {
        refreshUsageKeyStatus();
      },
      saveUsageKey(key) {
        if (!rpc?.isConnected) return;
        const clean = typeof key === "string" ? key.trim() : "";
        void rpc.invoke("flowdeck.usageKey.set", { key: clean || null }).then((res) => {
          if (res?.ok) {
            refreshUsageKeyStatus();
            pushAutoToast(clean ? "智谱用量 API Key 已保存（本机 0600 文件）" : "已清除智谱用量 API Key", "success");
          } else {
            pushAutoToast(`智谱用量 API Key 保存失败${res?.error ? `：${res.error}` : ""}`, "warning");
          }
        }).catch(() => pushAutoToast("智谱用量 API Key 保存失败", "warning"));
      },
      copyText(text, label = "文本") {
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText(text).catch(() => {
          });
        }
        pushAutoToast(`已复制${label}`, "success");
      },
      simulateUninstallLegacy() {
        store.setSlice("workspace", (prev) => ({
          ...prev,
          coexistence: {
            ...prev.coexistence,
            legacyDeckInstalled: false,
            legacyTarInstalled: false,
            detectedPlugins: [],
            uninstallCommands: [],
            canCleanLegacySkillManifests: true
          }
        }));
        pushAutoToast("已确认卸载旧插件，共存提示已清除", "success");
      }
    };
    return actions;
  }
  function FlowDeckApp(props) {
    const { state, actions, showSimulatedStatusBar } = props;
    const smart = getEffectiveSmartRouting(state.routing.config, state.workspace.preset);
    const summary = computeStatusBarSummary({
      smart,
      gates: state.workroute.gates,
      cooldowns: state.routing.cooldowns,
      workRouteTickets: state.workroute.tickets,
      runs: state.workroute.runs,
      coexistenceDetected: state.workspace.coexistence.legacyDeckInstalled || state.workspace.coexistence.legacyTarInstalled,
      now: state.ui.now
    });
    const globalBanner = state.ui.dispatchBanner ? h(
      "div",
      { key: "global-dispatch-banner", className: "fd-banner-slot", "data-testid": "global-dispatch-banner-slot" },
      h(DispatchBanner, { state, actions })
    ) : null;
    const subview = state.ui.subview;
    let body;
    if (subview?.kind === "env-settings") {
      body = [
        ...globalBanner ? [globalBanner] : [],
        h(EnvSettingsView, { key: "env-settings", state, actions })
      ];
    } else if (subview?.kind === "new-demand") {
      body = [
        ...globalBanner ? [globalBanner] : [],
        h(NewDemandView, { key: "new-demand", state, actions })
      ];
    } else if (subview?.kind === "confirm-dispatch") {
      body = [
        ...globalBanner ? [globalBanner] : [],
        h(ConfirmDispatchView, { key: "confirm-dispatch", state, actions })
      ];
    } else if (subview?.kind === "map-orchestration") {
      body = [
        ...globalBanner ? [globalBanner] : [],
        h(MapOrchestrationView, { key: "map-orchestration", state, actions })
      ];
    } else if (subview?.kind === "ticket-detail") {
      body = [
        ...globalBanner ? [globalBanner] : [],
        h(TicketDetailView, { key: "ticket-detail", state, actions })
      ];
    } else {
      const mainView = state.ui.activeTab === "board" ? h(BoardView, { key: "board", state, actions }) : state.ui.activeTab === "map-v2" ? h(MapView, { key: "map", state, actions }) : h(WorkRouteView, { key: "workroute", state, summary, actions });
      body = [
        h(PrimaryTabs, { key: "tabs", state, summary, actions }),
        ...globalBanner ? [globalBanner] : [],
        h("main", { key: "main", className: "fd-main", "data-testid": "fd-main" }, mainView)
      ];
    }
    return h(
      "div",
      {
        className: "fd-shell",
        "data-testid": "fd-panel-shell",
        "data-active-tab": state.ui.activeTab,
        "data-subview": subview ? subview.kind : "",
        "data-theme": state.ui.theme
      },
      h(TopBar, { state, summary, actions }),
      ...body,
      h(Popovers, { state, actions }),
      showSimulatedStatusBar ? h(
        "footer",
        { className: "orca-statusbar", "data-testid": "orca-statusbar" },
        h(
          "button",
          {
            type: "button",
            className: `orca-sb-item ${summary.work.tone}`,
            "data-testid": "sb-flowdeck-work",
            title: summary.work.tooltip,
            onClick: () => actions.openStatusTarget(summary.work.target)
          },
          summary.work.label
        ),
        h(
          "button",
          {
            type: "button",
            className: `orca-sb-item ${summary.env.tone}`,
            "data-testid": "sb-flowdeck-env",
            title: summary.env.tooltip,
            onClick: () => actions.openEnvSection("env")
          },
          summary.env.label
        )
      ) : null,
      state.ui.toasts.length > 0 ? h(
        "div",
        { className: "fd-toast-layer", "data-testid": "toast-layer", "aria-live": "polite" },
        state.ui.toasts.map(
          (t) => h(
            "div",
            { key: t.id, className: `fd-toast is-${t.tone}` },
            h("span", null, t.message),
            t.tone === "danger" ? h(
              "button",
              {
                type: "button",
                className: "fd-btn is-xs is-ghost fd-no-shrink",
                "aria-label": "关闭提示",
                "data-testid": `dismiss-toast-${t.id}`,
                onClick: () => actions.dismissToast(t.id)
              },
              h(Icon, { name: "x", size: "sm" })
            ) : null
          )
        )
      ) : null
    );
  }

  // packages/flowdeck/src/panel/main.tsx
  function readHostTheme(doc) {
    const root = doc.documentElement;
    if (root.dataset.theme === "dark" || root.classList.contains("dark")) return "dark";
    if (root.dataset.theme === "light" || root.classList.contains("light")) return "light";
    return "dark";
  }
  function applyHostTheme(mode, store, doc) {
    doc.documentElement.dataset.theme = mode;
    store.setSlice("ui", { theme: mode });
  }
  async function hydrateSelectedMapDetail(store, rpc, cwd) {
    if (!rpc.isConnected || !cwd) return;
    const st = store.getState().map;
    const container = st.containers.find((c) => c.id === st.selectedContainerId) || st.containers.find((c) => c.key === st.mapKey) || null;
    const key = container?.key || st.mapKey;
    const containerId = container?.id || st.selectedContainerId || key;
    if (!key) return;
    const scope = {
      cwd,
      key,
      ...container?.effortId ? { effort: container.effortId } : {}
    };
    store.setSlice("map", (prev) => ({
      ...prev,
      loading: prev.tickets.length === 0,
      syncingLive: true,
      error: null
    }));
    const proj = await rpc.request("flowdeck.tickets.mapDetail", {
      ...scope,
      mode: "projection"
    }).catch(() => null);
    if (proj?.ok && proj.data) {
      store.applyMapDetail(containerId, proj.data, { live: false });
    }
    const live = await rpc.request("flowdeck.tickets.mapDetail", {
      ...scope,
      mode: "live"
    }).catch(() => null);
    if (live?.ok && live.data) {
      store.applyMapDetail(containerId, live.data, { live: true });
    } else if (live && !live.ok) {
      if (proj?.ok) store.setSlice("map", { syncingLive: false });
      else store.applyMapDetailError(containerId, live.error.message);
    } else {
      store.setSlice("map", { loading: false, syncingLive: false });
    }
  }
  var BACKGROUND_REFRESH_COOLDOWN_MS = 1e4;
  var bgRefreshInFlight = /* @__PURE__ */ new Set();
  var bgRefreshLastAt = /* @__PURE__ */ new Map();
  async function triggerBackgroundSnapshotRefresh(store, rpc, cwd, reason, opts) {
    if (!rpc.isConnected || !cwd) return;
    const now = Date.now();
    if (bgRefreshInFlight.has(cwd)) return;
    if (!opts?.bypassCooldown) {
      const lastAt = bgRefreshLastAt.get(cwd) ?? 0;
      if (now - lastAt < BACKGROUND_REFRESH_COOLDOWN_MS) return;
    }
    bgRefreshInFlight.add(cwd);
    bgRefreshLastAt.set(cwd, now);
    try {
      const refreshRes = await rpc.request("flowdeck.snapshot.refresh", {
        cwd,
        force: true,
        reason
      }).catch(() => null);
      if (!refreshRes?.ok) return;
      if (store.getState().workspace.path && store.getState().workspace.path !== cwd) return;
      const readRes = await rpc.request("flowdeck.snapshot.read", { cwd }).catch(() => null);
      if (!readRes?.ok || !readRes.data) return;
      if (store.getState().workspace.path && store.getState().workspace.path !== cwd) return;
      store.applySnapshotRead(readRes.data);
      void hydrateSelectedMapDetail(store, rpc, cwd);
    } finally {
      bgRefreshInFlight.delete(cwd);
    }
  }
  async function hydrateFromWorker(store, rpc, actions) {
    if (!rpc.isConnected) return;
    try {
      const locale = typeof window !== "undefined" && typeof window.orca?.locale === "string" && window.orca.locale.trim() ? window.orca.locale.trim() : "zh";
      const boot = await rpc.invoke("flowdeck.bootstrap", { locale });
      if (boot) {
        store.applyBootstrap(boot);
        if (boot.pendingNavigationIntent?.id) {
          void rpc.ackNavigationIntent(boot.pendingNavigationIntent.id);
        }
        const cwd = boot.focusedCwd || boot.workspaces?.[0]?.path;
        const rosterPromise = rpc.invoke("flowdeck.roster.search", { limit: 500 }).catch(() => null);
        if (cwd) {
          const runtimePromise = actions.syncRuntimeFromWorker(cwd, { orchestration: true, reason: "startup" });
          const [snapRes, health, hygieneRes, leanRulesRes, presetRes, rosterRes] = await Promise.all([
            rpc.request("flowdeck.snapshot.read", { cwd }).catch(() => null),
            rpc.invoke("flowdeck.routing.health", { cwd }).catch(() => null),
            rpc.invoke("flowdeck.hygiene.get", { cwd }).catch(() => null),
            rpc.invoke("flowdeck.rules.leanCoding.status", { cwd }).catch(() => null),
            rpc.invoke("flowdeck.workspace.preset.get", { cwd }).catch(() => null),
            rosterPromise
          ]);
          store.batch(() => {
            if (snapRes?.ok && snapRes.data) store.applySnapshotRead(snapRes.data);
            else if (snapRes && !snapRes.ok) store.applySnapshotError(snapRes.error.message);
            else store.setSlice("board", { loading: false });
            if (health?.ok) store.applyRoutingHealth(health);
            if (hygieneRes?.ok) store.applyHygieneResult(hygieneRes);
            if (leanRulesRes?.ok) store.applyLeanRulesStatus(leanRulesRes);
            if (presetRes?.ok) store.setSlice("workspace", { preset: presetRes.preset ? { ...presetRes.preset } : {} });
            if (rosterRes?.ok) store.applyRosterResult(rosterRes);
          });
          await runtimePromise;
          if (snapRes?.ok && snapRes.data) {
            void hydrateSelectedMapDetail(store, rpc, cwd);
          }
          void triggerBackgroundSnapshotRefresh(store, rpc, cwd, "startup", { bypassCooldown: true });
        } else {
          const rosterRes = await rosterPromise;
          store.batch(() => {
            if (rosterRes?.ok) store.applyRosterResult(rosterRes);
            store.setSlice("board", { loading: false });
          });
        }
      }
    } catch {
      store.setSlice("board", { loading: false });
      store.setSlice("ui", { booted: true });
    }
  }
  function mountPanel() {
    const container = document.getElementById("root");
    if (!container) return;
    const orcaBridge = window.orca;
    const harnessOpts = window.__FLOWDECK_HARNESS_OPTIONS__;
    const rpc = createFlowDeckRpcClient(orcaBridge?.plugin);
    const initialState = harnessOpts?.preset ? createPresetState(harnessOpts.preset) : rpc.isConnected ? createEmptyLiveState() : createPresetState("routing_normal");
    const store = createFlowDeckStore(initialState);
    const actions = createPanelActions(store, rpc);
    if (rpc.isConnected) actions.refreshUsageKeyStatus();
    const showSimulatedStatusBar = Boolean(harnessOpts?.showSimulatedStatusBar);
    applyHostTheme(readHostTheme(document), store, document);
    const paint = () => {
      const state = store.getState();
      renderToDom(
        /* @__PURE__ */ h(
          FlowDeckApp,
          {
            state,
            actions,
            showSimulatedStatusBar
          }
        ),
        container,
        document
      );
      scheduler.syncCountdownLoop(
        () => store.hasActiveCountdowns(),
        () => {
          store.tickCountdowns(Date.now());
        }
      );
    };
    const scheduler = createRenderScheduler(paint, { useRaf: true });
    store.subscribe(() => scheduler.schedule());
    if (orcaBridge?.theme && typeof orcaBridge.theme.onChange === "function") {
      orcaBridge.theme.onChange((ev) => {
        const next = ev?.colorScheme === "light" ? "light" : "dark";
        applyHostTheme(next, store, document);
      });
    }
    rpc.wireNavigationIntents((intent) => {
      store.applyNavigationIntent(intent);
    });
    rpc.on("flowdeck.workroute.changed", (snap) => {
      if (snap) store.applyWorkRouteSnapshot(snap, { fromPush: true });
    });
    rpc.on("flowdeck.hygiene.changed", (ev) => {
      if (ev) store.applyHygieneChanged(ev);
    });
    const rereadWorkspacePreset = (cwd) => {
      if (!cwd) return;
      void rpc.invoke("flowdeck.workspace.preset.get", { cwd }).then((res) => {
        if (!res?.ok) return;
        if (store.getState().workspace.path && store.getState().workspace.path !== cwd) return;
        store.setSlice("workspace", { preset: res.preset ? { ...res.preset } : {} });
      }).catch(() => {
      });
    };
    rpc.on("flowdeck.routing.updated", () => {
      const cwd = store.getState().workspace.path;
      rereadWorkspacePreset(cwd);
      void rpc.invoke("flowdeck.routing.health", { cwd }).then((h2) => {
        if (h2?.ok) store.applyRoutingHealth(h2);
      }).catch(() => {
      });
      void rpc.invoke("flowdeck.hygiene.get", { cwd }).then((res) => {
        if (res?.ok) store.applyHygieneResult(res);
      }).catch(() => {
      });
      void rpc.invoke("flowdeck.rules.leanCoding.status", { cwd }).then((res) => {
        if (res?.ok) store.applyLeanRulesStatus(res);
      }).catch(() => {
      });
      void rpc.invoke("flowdeck.roster.search", { limit: 500 }).then((res) => {
        if (res?.ok) store.applyRosterResult(res);
      }).catch(() => {
      });
    });
    rpc.on("flowdeck.migration.updated", (ev) => {
      if (ev?.coexistence) {
        store.setSlice("workspace", { coexistence: ev.coexistence });
      }
    });
    rpc.on("flowdeck.notice", (ev) => {
      if (ev?.message) {
        store.pushToast(ev.message, ev.level === "error" ? "danger" : ev.level);
      }
    });
    rpc.on("flowdeck.focus.changed", (ev) => {
      if (ev?.cwd) {
        const prevPath = store.getState().workspace.path;
        const isPinned = store.getState().workspace.pinned;
        store.setSlice("workspace", (prev) => ({
          ...prev,
          hostFocusedCwd: ev.cwd,
          path: prev.pinned ? prev.path : ev.cwd,
          name: prev.pinned ? prev.name : ev.cwd.split("/").filter(Boolean).pop() || prev.name
        }));
        if (isPinned) return;
        const cwd = store.getState().workspace.path;
        const scopeChanged = Boolean(prevPath && normalizeScopePath(prevPath) !== normalizeScopePath(cwd));
        if (scopeChanged) {
          store.setSlice("ui", {
            subviewStack: [],
            subview: null,
            ticketDetail: null,
            ticketDetailCache: {}
          });
        }
        void actions.syncRuntimeFromWorker(cwd, {
          orchestration: true,
          clearFirst: scopeChanged,
          reason: "focus-changed"
        });
        rereadWorkspacePreset(cwd);
        void rpc.request("flowdeck.snapshot.read", { cwd }).then((res) => {
          if (res?.ok && res.data) {
            store.applySnapshotRead(res.data);
            void hydrateSelectedMapDetail(store, rpc, cwd);
          } else if (res && !res.ok) {
            store.applySnapshotError(res.error.message);
          }
          void triggerBackgroundSnapshotRefresh(store, rpc, cwd, "focus");
        }).catch(() => {
        });
        void rpc.invoke("flowdeck.hygiene.get", { cwd }).then((res) => {
          if (res?.ok) store.applyHygieneResult(res);
        }).catch(() => {
        });
        void rpc.invoke("flowdeck.rules.leanCoding.status", { cwd }).then((res) => {
          if (res?.ok) store.applyLeanRulesStatus(res);
        }).catch(() => {
        });
        void rpc.invoke("flowdeck.roster.search", { limit: 500 }).then((res) => {
          if (res?.ok) store.applyRosterResult(res);
        }).catch(() => {
        });
      }
    });
    rpc.on("flowdeck.changed", (ev) => {
      if (ev?.cwd) {
        store.setSlice("board", { rev: ev.rev });
        const activeCwd = store.getState().workspace.path;
        if (!activeCwd || ev.cwd === activeCwd) {
          void rpc.request("flowdeck.snapshot.read", { cwd: ev.cwd }).then((res) => {
            if (res?.ok && res.data) {
              store.applySnapshotRead(res.data);
              void hydrateSelectedMapDetail(store, rpc, ev.cwd);
            }
          }).catch(() => {
          });
        }
      }
    });
    window.__FLOWDECK_PANEL__ = {
      store,
      actions,
      loadPreset(preset) {
        const theme = store.getState().ui.theme;
        const next = createPresetState(preset);
        store.replaceState({ ...next, ui: { ...next.ui, theme } });
        scheduler.flushSync();
      },
      setTheme(theme) {
        applyHostTheme(theme, store, document);
        scheduler.flushSync();
      },
      simulateAllCooled() {
        const now = Date.now();
        store.batch(() => {
          store.setSlice("routing", (prev) => ({
            ...prev,
            config: { ...prev.config, modules: { smartRouting: true } },
            cooldowns: ["claude", "antigravity", "codex", "dsh", "opencode"].map((id) => ({
              key: `agent:${id}`,
              scope: "agent",
              agent: id,
              model: null,
              reasonKind: "rate_limit_429",
              source: "manual",
              expiresAt: now + 10 * 60 * 1e3,
              remainingMs: 10 * 60 * 1e3,
              message: "全员限流测试"
            }))
          }));
          store.setSlice("workspace", (prev) => ({ ...prev, preset: { ...prev.preset, smartRouting: void 0 } }));
          store.setSlice("ui", {
            subview: null,
            activeTab: "board",
            dispatchBanner: {
              tone: "danger",
              kind: "all_cooled",
              title: "全部备用跳均在冷却 · 严禁自动盲派",
              detail: "已拦截自动派发，最早解锁约 10m 后；请手动恢复冷却或在确认派发中决策。"
            }
          });
        });
        scheduler.flushSync();
      },
      simulateUncertain() {
        store.setSlice("ui", {
          subview: null,
          activeTab: "board",
          dispatchBanner: {
            tone: "danger",
            kind: "uncertain",
            title: "uncertain 硬停 · 禁止自动切备用且禁止写入冷却",
            detail: "收到 outcome_unknown / agent_session_operation_unknown：为防止并发双跑，已硬停自动切备用，请先核查活跃会话再决定是否重试。"
          }
        });
        scheduler.flushSync();
      },
      simulateRemoteHost(remote) {
        const st = store.getState();
        store.batch(() => {
          store.setSlice("workspace", {
            hostKind: remote ? "relayed-wsl" : "local",
            omittedHostIds: ["relayed-wsl:Ubuntu"]
          });
          if (remote) {
            store.setSlice("workroute", {
              hygieneExpanded: true,
              hygieneSnapshot: {
                workspacePath: st.workspace.path,
                computedAt: Date.now(),
                level: st.workroute.hygieneSnapshot?.level || "ultra",
                coverage: {
                  state: "unobserved",
                  reasons: ["remote_host_skipped"],
                  gitObserved: false,
                  testsObserved: false,
                  externalBandObserved: false
                },
                reuse: { reusePct: null, reused: null, created: null },
                callers: { openCount: null, locations: [] },
                tests: { state: null },
                debt: { shortcutCount: null, noTriggerCount: null },
                externalBand: null
              }
            });
          }
        });
        scheduler.flushSync();
      },
      setHygieneTestState(testState) {
        store.setSlice("workroute", (prev) => {
          if (!prev.hygieneSnapshot) return prev;
          return {
            ...prev,
            hygieneSnapshot: {
              ...prev.hygieneSnapshot,
              tests: {
                ...prev.hygieneSnapshot.tests,
                state: testState,
                passed: testState === "pass" ? 18 : testState === "fail" ? 16 : prev.hygieneSnapshot.tests.passed,
                failed: testState === "fail" ? 2 : 0
              }
            }
          };
        });
        scheduler.flushSync();
      },
      flush() {
        scheduler.flushSync();
      }
    };
    scheduler.flushSync();
    window.__FD_BOOTED__ = true;
    if (rpc.isConnected && !harnessOpts?.preset) {
      void hydrateFromWorker(store, rpc, actions);
    }
    const workRoutePollTimer = rpc.isConnected && !harnessOpts?.preset ? setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      const st = store.getState();
      if (st.ui.activeTab !== "workroute" || st.ui.subview !== null || !st.workspace.path) return;
      void actions.syncRuntimeFromWorker(st.workspace.path, { orchestration: false, reason: "poll-6s" });
    }, 6e3) : null;
    window.addEventListener("beforeunload", () => {
      if (workRoutePollTimer !== null) clearInterval(workRoutePollTimer);
      scheduler.dispose();
      rpc.dispose();
    });
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mountPanel, { once: true });
  } else {
    mountPanel();
  }
})();
