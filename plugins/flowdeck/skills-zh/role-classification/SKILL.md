---
name: role-classification
description: 将新导入或未归类的成员 skill 分类并写入插件自有索引（<数据目录>/prompts/departments.json）。三个以上同类且功能不同的角色成一个部门，其余留在「其他」，不改写任何用户角色文件。
disable-model-invocation: true
---

对新加入或尚未归类的成员 skill 进行分类，并更新 `<数据目录>/prompts/departments.json`。

本流程是纯 Markdown 加 JSON 索引操作，不要求引擎具备原生 skill 机制：直接按本文件步骤执行即可。

## 硬性规则

1. **绝不修改、重命名或删除 `<数据目录>/prompts/` 下的任何用户角色文件**（包括角色包、覆盖目录或链接目录）。只读取这些文件，并只写入 `<数据目录>/prompts/departments.json`。
2. **保留人工调整**：保留用户在设置页中已改名的部门、手动挪动过的成员与既有归类结果，不无故覆盖。
3. **成部门门槛**：只有**三个以上（含三个）同类且功能不同**的角色，才归成一个部门并生成或更新部门角色；功能重复的角色不重复计入。
4. **其余留在「其他」**：不足三个的同类角色、独立专长角色，以及特定平台/集成专职角色（如飞书、钉钉等）均留在 `other`（「其他」）。

## 执行步骤

1. 读取 `<数据目录>/prompts/departments.json`；若文件不存在，则从 `{"schemaVersion":1,"departments":[],"other":[]}` 开始。
2. 读取任务中列出的每个未归类成员 skill 文件的 frontmatter 与开头正文。
3. 为每个新角色写一句简洁的适用范围（`scope`），说明它适合在什么任务下被加载。
4. 结合既有 `other` 成员与本次新角色重新评估分组：
   - 某个领域若已凑齐 **3 个及以上功能各异** 的角色，则新建或更新对应部门：
     - `id`：简短小写 ASCII 标识（如 `design`）
     - `roleKey`：固定为 `dept/<id>`
     - `name`：部门名称（如 `设计部`）
     - `scopeTerms`：从成员适用范围中归纳出的管辖范围关键词，用于编排时对标题、正文目标段与标签的确定性词面匹配：
       - **优先使用明确领域的复合词**（如 `视觉设计`、`视觉令牌`、`视觉贴合`、`视觉升级`、`界面设计`、`交互设计`、`交互原型`、`设计系统`、`设计稿`、`配色`、`排版`、`品牌视觉`、`Surface Tier`、`UI设计`、`UX设计`）。
       - **禁用宽泛工程词**：严禁放入 `卡片`、`构建`、`测试`、`修复`、`操作`、`同步`、`门禁`、`验收`、`矩阵`、`导航`、`build`、`test`、`fix`。
       - **禁用裸露的二字泛化词**：不要单独使用 `视觉`、`交互`、`原型`、`样式`、`布局`（这些词频繁出现在「运行态视觉映射表」「交互操作闭环」等普通工程正文中），应写成明确领域复合词（如 `视觉设计`、`视觉令牌`、`视觉贴合`、`交互原型`、`界面设计`、`配色`、`排版`）。
       - 匹配器约定说明：长度 `<= 2` 的纯 ASCII 缩写（如 `UI`、`UX`）只在标题和标签里生效；正文匹配聚焦工单目标段（`## 目标` / `## What to build` / `## Question`），自动跳过 `## Parent`、`## Acceptance criteria` / `## 验收标准`、`## 进度` 及 URL/文件路径。
       - **双语匹配**：每个部门携带两组管辖用词——中文 `scopeTerms` 与英文 `scopeTermsEn`。匹配对**两组用词执行同一套规则**，任一组命中即算该部门命中，英文写的票（例如 `## Goal` 里写 `visual design system`）不再落到默认角色。
       - **英文 `scopeTermsEn` 用词规则**：从成员适用范围归纳出 3–8 个英文领域复合词（如设计部可用 `visual design system`、`visual tokens`、`typography`、`color tokens`、`interface design`、`interaction prototype`、`brand visuals`）。与中文清单同样禁用工程泛词（`build`、`test`、`fix`、`sync`、`pipeline`、`gate`、`acceptance`、`navigation`）与过宽的裸词（如单独的 `design`），必须写成复合词。确定性匹配器对英文用词与中文用词一视同仁（`<= 2` 字符的纯 ASCII 缩写仍只在标题和标签里生效）。
     - `scopeTermsEn`：上文所述的英文用词组；向后兼容的可选字段——只有归纳不出有意义的英文用词时才可省略。
     - `members`：`{ "key", "name", "scope", "path" }` 列表
   - 其余角色全部写入 `other` 数组，每项包含 `{ "key", "name", "scope", "path" }`。
5. 将结果写入 `<数据目录>/prompts/departments.json`，格式如下：

```json
{
  "schemaVersion": 1,
  "departments": [
    {
      "id": "design",
      "roleKey": "dept/design",
      "name": "设计部",
      "scopeTerms": ["视觉设计", "视觉令牌", "视觉贴合", "视觉升级", "界面设计", "交互设计", "交互原型", "UI设计", "UX设计", "设计系统", "设计稿", "配色", "排版", "品牌视觉", "Surface Tier", "UI", "UX"],
      "scopeTermsEn": ["visual design system", "visual tokens", "visual upgrade", "interface design", "interaction prototype", "design system", "typography", "color tokens"],
      "members": [
        {
          "key": "design/design-ui-designer",
          "name": "UI 设计师",
          "scope": "界面视觉、视觉令牌、组件样式与主题设计",
          "path": "/abs/path/to/design-ui-designer.md"
        }
      ]
    }
  ],
  "other": [
    {
      "key": "custom/feishu-integration-developer",
      "name": "飞书集成开发工程师",
      "scope": "飞书开放平台、机器人、消息卡片与多维表格集成开发",
      "path": "/abs/path/to/feishu-integration-developer.md"
    }
  ]
}
```

6. 结束时输出简短汇总：本次归类了多少个新角色、新建或更新了哪些部门、哪些角色放入了「其他」。
