/**
 * src/mcp/tool-schemas.ts — Converged 11/10-tool `flowdeck_*` MCP tool definitions (ADR-0010 Q1=A, Q2=A).
 *
 * Strictly zero imports from `src/engine/` (`mcp-no-domain-import`):
 * - 10 unconditional core issue / map / work-route tools (`<= 9,500 chars / <= 2,900 seg tok`, 0 routing terms)
 * - 1 conditional runtime failover tool `flowdeck_routing` (exposed ONLY when `modules.smartRouting === true`;
 *   total 11 tools `<= 10,500 chars / <= 3,200 seg tok`)
 * - Permanently removes legacy `suggest_next_steps`, `tar_plan_team`, `tar_catalog_search`, `tar_prompt_manage`
 */

export interface FlowDeckMcpToolDef {
  readonly name: string
  readonly description: string
  readonly inputSchema: Readonly<Record<string, unknown>>
}

const CWD_PROP = Object.freeze({
  type: 'string',
  description: '工作区绝对路径（省略自动解析）',
})

const EFFORT_PROP = Object.freeze({
  type: 'string',
  description: '本地地图目录名（远端忽略）',
})

const FEATURE_PROP = Object.freeze({
  type: 'string',
  description: '本地规格/票目录名（远端忽略）',
})

const MD_SCOPE_AND_CWD = Object.freeze({
  effort: EFFORT_PROP,
  feature: FEATURE_PROP,
  cwd: CWD_PROP,
})

const ORIGINAL_WORDS_SCHEMA = Object.freeze({
  type: 'object',
  description: '一字不改追加原话（<=60KB，同源幂等）',
  properties: Object.freeze({
    text: Object.freeze({ type: 'string', description: '原话正文' }),
    source: Object.freeze({ type: 'string', description: '出处' }),
  }),
  required: Object.freeze(['text', 'source']),
  additionalProperties: false,
})

const MAP_TICKET_LABEL_ENUM = Object.freeze([
  'wayfinder:research',
  'wayfinder:prototype',
  'wayfinder:grilling',
  'wayfinder:task',
])

/** 10 unconditional core issue / map / work-route tools (0 routing keywords). */
export const FLOWDECK_CORE_TOOL_DEFS: readonly FlowDeckMcpToolDef[] = Object.freeze([
  Object.freeze({
    name: 'flowdeck_context',
    description: '确认当前工作区、后端与地图清单；读写票前先调用。未选后端则停调其余工具。',
    inputSchema: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        cwd: CWD_PROP,
      }),
      additionalProperties: false,
    }),
  }),
  Object.freeze({
    name: 'flowdeck_issue_get',
    description: '读单票详情、评论与 parent/blockedBy/blocking 关系（先调 flowdeck_context）。',
    inputSchema: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        key: Object.freeze({ type: 'string', description: '票号' }),
        body: Object.freeze({
          type: 'string',
          enum: Object.freeze(['excerpt', 'full']),
          description: 'excerpt（默认前2000字）或 full（全文+bodyDigest）',
        }),
        comments: Object.freeze({ type: 'number', description: '评论数（默认0，最大200）' }),
        section: Object.freeze({ type: 'string', description: '按 ## 标题子串读单节' }),
        blocking: Object.freeze({ type: 'boolean', description: '查反向阻塞边（默认true；false更快）' }),
        ...MD_SCOPE_AND_CWD,
      }),
      required: Object.freeze(['key']),
      additionalProperties: false,
    }),
  }),
  Object.freeze({
    name: 'flowdeck_issue_list',
    description: '按状态/类型/标签/认领人/关键词列薄行；hasOriginalWords:true 含维护者原话。',
    inputSchema: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        state: Object.freeze({ type: 'string', enum: Object.freeze(['open', 'closed', 'all']), description: '默认open' }),
        type: Object.freeze({ type: 'string', enum: Object.freeze(['issue', 'map', 'spec', 'all']), description: '默认all' }),
        labels: Object.freeze({ type: 'array', items: Object.freeze({ type: 'string' }), description: '标签（AND）' }),
        assignee: Object.freeze({ type: 'string', description: '认领人' }),
        query: Object.freeze({ type: 'string', description: '子串过滤' }),
        limit: Object.freeze({ type: 'number', description: '上限（默认50，最大200）' }),
        ...MD_SCOPE_AND_CWD,
      }),
      required: Object.freeze([]),
      additionalProperties: false,
    }),
  }),
  Object.freeze({
    name: 'flowdeck_issue_create',
    description: '建票/地图/规格；自动补标签、进度与本地编号。',
    inputSchema: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        title: Object.freeze({ type: 'string', description: '标题' }),
        body: Object.freeze({ type: 'string', description: '正文' }),
        originalWords: ORIGINAL_WORDS_SCHEMA,
        kind: Object.freeze({
          type: 'string',
          enum: Object.freeze(['map', 'map-ticket', 'spec', 'spec-ticket', 'bug', 'issue']),
          description: '必填：map/spec无parentKey；map-ticket需label挂map；spec-ticket挂spec',
        }),
        label: Object.freeze({
          type: 'string',
          enum: MAP_TICKET_LABEL_ENUM,
          description: '仅map-ticket必填',
        }),
        parentKey: Object.freeze({ type: 'string', description: '父票号（子票必填；容器禁填）' }),
        blockedBy: Object.freeze({ type: 'array', items: Object.freeze({ type: 'string' }), description: '本仓阻塞票号（整批替换）' }),
        labels: Object.freeze({ type: 'array', items: Object.freeze({ type: 'string' }), description: '附加标签' }),
        assignees: Object.freeze({ type: 'array', items: Object.freeze({ type: 'string' }), description: '认领人' }),
        idempotencyKey: Object.freeze({ type: 'string', description: '幂等锚' }),
        ...MD_SCOPE_AND_CWD,
      }),
      required: Object.freeze(['title', 'kind']),
      additionalProperties: false,
    }),
  }),
  Object.freeze({
    name: 'flowdeck_issue_patch',
    description: '改单票（仅动点名字段）；禁重开；关规格须带 comment 且实施票全关。',
    inputSchema: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        key: Object.freeze({ type: 'string', description: '票号' }),
        comment: Object.freeze({ type: 'string', description: '评论' }),
        addLabels: Object.freeze({ type: 'array', items: Object.freeze({ type: 'string' }), description: '加标签' }),
        removeLabels: Object.freeze({ type: 'array', items: Object.freeze({ type: 'string' }), description: '删标签' }),
        assignees: Object.freeze({ type: 'array', items: Object.freeze({ type: 'string' }), description: '整批替换认领（[]清空）' }),
        title: Object.freeze({ type: 'string', description: '新标题' }),
        body: Object.freeze({ type: 'string', description: '整段替换正文（须配bodyDigest）' }),
        bodyDigest: Object.freeze({ type: 'string', description: 'body="full" 乐观锁指纹' }),
        originalWords: ORIGINAL_WORDS_SCHEMA,
        progress: Object.freeze({
          type: 'object',
          description: '追加进度（<=60KB）',
          properties: Object.freeze({
            percent: Object.freeze({ type: 'integer', description: '0..100' }),
            note: Object.freeze({ type: 'string', description: '单行说明' }),
          }),
          required: Object.freeze(['percent', 'note']),
          additionalProperties: false,
        }),
        close: Object.freeze({ type: 'boolean', description: 'true关闭（禁false重开）' }),
        closeReason: Object.freeze({ type: 'string', description: '关闭原因（须配close:true）' }),
        resolveStatus: Object.freeze({
          type: 'string',
          enum: Object.freeze(['visible', 'hidden']),
          description: '本地状态冲突归一',
        }),
        ...MD_SCOPE_AND_CWD,
      }),
      required: Object.freeze(['key']),
      additionalProperties: false,
    }),
  }),
  Object.freeze({
    name: 'flowdeck_issue_report',
    description: '上报本会话开始/切换/完成处理某票（改内容用 flowdeck_issue_patch）。',
    inputSchema: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        key: Object.freeze({ type: 'string', description: '票号' }),
        note: Object.freeze({ type: 'string', description: '备注（仅回显）' }),
        release: Object.freeze({ type: 'boolean', description: 'true撤销未改动票的误报' }),
        ...MD_SCOPE_AND_CWD,
      }),
      required: Object.freeze(['key']),
      additionalProperties: false,
    }),
  }),
  Object.freeze({
    name: 'flowdeck_map_snapshot',
    description: '读地图子票、进度与五区块；票多传 detail="thin" 防截断。',
    inputSchema: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        key: Object.freeze({ type: 'string', description: '地图票号' }),
        frontierOnly: Object.freeze({ type: 'boolean', description: '仅可接子票' }),
        detail: Object.freeze({
          type: 'string',
          enum: Object.freeze(['full', 'thin']),
          description: 'full（默认）或 thin（薄行，统计不变）',
        }),
        ...MD_SCOPE_AND_CWD,
      }),
      required: Object.freeze(['key']),
      additionalProperties: false,
    }),
  }),
  Object.freeze({
    name: 'flowdeck_map_plan_create',
    description: '原子建地图+子票+依赖边，支持 planId 幂等续跑与校验。',
    inputSchema: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        title: Object.freeze({ type: 'string', description: '地图标题' }),
        body: Object.freeze({ type: 'string', description: '地图正文' }),
        planId: Object.freeze({ type: 'string', description: '幂等计划ID' }),
        children: Object.freeze({
          type: 'array',
          description: '子票列表',
          items: Object.freeze({
            type: 'object',
            properties: Object.freeze({
              key: Object.freeze({ type: 'string', description: '计划短ID' }),
              title: Object.freeze({ type: 'string' }),
              body: Object.freeze({ type: 'string' }),
              kind: Object.freeze({ type: 'string', enum: Object.freeze(['map-ticket', 'bug', 'issue']) }),
              label: Object.freeze({ type: 'string', enum: MAP_TICKET_LABEL_ENUM }),
              labels: Object.freeze({ type: 'array', items: Object.freeze({ type: 'string' }) }),
              assignees: Object.freeze({ type: 'array', items: Object.freeze({ type: 'string' }) }),
            }),
            required: Object.freeze(['key', 'title', 'kind']),
            additionalProperties: false,
          }),
        }),
        edges: Object.freeze({
          type: 'array',
          description: '边（@map指本次地图）',
          items: Object.freeze({
            type: 'object',
            properties: Object.freeze({
              from: Object.freeze({ type: 'string', description: '被阻塞方/子票' }),
              to: Object.freeze({ type: 'string', description: '阻塞方/父票(@map)' }),
              type: Object.freeze({ type: 'string', enum: Object.freeze(['blocked-by', 'parent']), description: '默认blocked-by' }),
            }),
            required: Object.freeze(['from', 'to']),
            additionalProperties: false,
          }),
        }),
        labels: Object.freeze({ type: 'array', items: Object.freeze({ type: 'string' }) }),
        ...MD_SCOPE_AND_CWD,
      }),
      required: Object.freeze(['title', 'children']),
      additionalProperties: false,
    }),
  }),
  Object.freeze({
    name: 'flowdeck_map_link',
    description: '补/改已有票的 parent 或 blockedBy 边并读回落点。',
    inputSchema: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        key: Object.freeze({ type: 'string', description: '目标票号' }),
        parentKey: Object.freeze({ type: 'string', description: '父票号' }),
        blockedBy: Object.freeze({ type: 'array', items: Object.freeze({ type: 'string' }), description: '阻塞票号（整批替换）' }),
        edges: Object.freeze({
          type: 'array',
          description: '批量边（与单票二选一）',
          items: Object.freeze({
            type: 'object',
            properties: Object.freeze({
              key: Object.freeze({ type: 'string' }),
              parentKey: Object.freeze({ type: 'string' }),
              blockedBy: Object.freeze({ type: 'array', items: Object.freeze({ type: 'string' }) }),
            }),
            required: Object.freeze(['key']),
            additionalProperties: false,
          }),
        }),
        ...MD_SCOPE_AND_CWD,
      }),
      additionalProperties: false,
    }),
  }),
  Object.freeze({
    name: 'flowdeck_work_route',
    description: '查本工作区在办表；running:true 表示会话此刻在跑。',
    inputSchema: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        includeStale: Object.freeze({ type: 'boolean', description: 'false仅24h；true含30天' }),
        limit: Object.freeze({ type: 'number', description: '上限（默认100，最大200）' }),
        cwd: CWD_PROP,
      }),
      required: Object.freeze([]),
      additionalProperties: false,
    }),
  }),
])

/** 1 conditional runtime failover tool (registered ONLY when `modules.smartRouting === true`). */
export const FLOWDECK_ROUTING_TOOL_DEF: FlowDeckMcpToolDef = Object.freeze({
  name: 'flowdeck_routing',
  description: '运行期路由容灾：health查并发/冷却/可用Agent；cooldown_set经服务端校验写冷却；cooldown_clear清冷却。',
  inputSchema: Object.freeze({
    type: 'object',
    properties: Object.freeze({
      action: Object.freeze({
        type: 'string',
        enum: Object.freeze(['health', 'cooldown_set', 'cooldown_clear']),
        description: '操作',
      }),
      agent: Object.freeze({ type: 'string', description: 'Agent ID' }),
      model: Object.freeze({ type: 'string', description: '模型ID' }),
      failureKind: Object.freeze({ type: 'string', description: '失败类型' }),
      detailText: Object.freeze({ type: 'string', description: '错误详情' }),
      httpStatus: Object.freeze({ type: 'integer', description: 'HTTP状态码' }),
      resetsAt: Object.freeze({ oneOf: Object.freeze([{ type: 'string' }, { type: 'number' }]), description: '重置时间' }),
      dispatchId: Object.freeze({ type: 'string', description: '幂等dispatchId' }),
      planId: Object.freeze({ type: 'string', description: '关联planId' }),
      key: Object.freeze({ type: 'string', description: '冷却键' }),
      includeModels: Object.freeze({ type: 'boolean', description: '连带清模型冷却' }),
      all: Object.freeze({ type: 'boolean', description: '清除全部冷却' }),
      cwd: CWD_PROP,
    }),
    required: Object.freeze(['action']),
    additionalProperties: false,
  }),
})

export const FLOWDECK_CORE_TOOL_NAMES: ReadonlySet<string> = new Set(
  FLOWDECK_CORE_TOOL_DEFS.map((d) => d.name),
)

export function getFlowDeckToolDefs(smartRoutingEnabled: boolean): readonly FlowDeckMcpToolDef[] {
  return smartRoutingEnabled
    ? [...FLOWDECK_CORE_TOOL_DEFS, FLOWDECK_ROUTING_TOOL_DEF]
    : [...FLOWDECK_CORE_TOOL_DEFS]
}
