---
name: role-classification
description: Classify newly imported member skill files into FlowDeck's plugin-owned department index (<dataDir>/prompts/departments.json). Groups 3 or more same-domain roles with distinct functions into a department and keeps the rest in other, without modifying any user role file.
disable-model-invocation: true
---

Classify newly added or unclassified Member Skill files and update `<dataDir>/prompts/departments.json`.

This procedure is pure Markdown plus JSON index editing and works on engines without a native skill mechanism: read this file and execute the steps directly.

## Hard Rules

1. **Never modify, rename, or delete user role files** under `<dataDir>/prompts/` (packs, overrides, or linked directories). Only read them and write `<dataDir>/prompts/departments.json`.
2. **Preserve existing manual edits**: keep user-renamed departments, manually moved members, and already-classified entries unless new roles clearly expand a group.
3. **Department formation threshold**: create or update a department **only when 3 or more roles belong to the same domain AND cover distinct functions/responsibilities**. Duplicate copies of the same function do not count as distinct functions.
4. **Everything else stays in `other`**: standalone roles, domains with fewer than 3 distinct roles, and platform/integration specialists (such as Feishu/Lark/Slack) stay in `other`.

## Steps

1. Read `<dataDir>/prompts/departments.json` if it exists; otherwise start from `{"schemaVersion":1,"departments":[],"other":[]}`.
2. Read the frontmatter and opening sections of each unclassified member skill file listed in the task prompt.
3. Write one concise sentence describing each new role's applicability `scope` (what tasks it should be loaded for).
4. Evaluate grouping across existing `other` entries plus newly added roles:
   - If a domain now has **3 or more roles with distinct functions**, form or update a department entry:
     - `id`: short lowercase ASCII slug (e.g. `design`)
     - `roleKey`: `dept/<id>`
     - `name`: human-readable department name (e.g. `设计部`)
     - `scopeTerms`: concise domain-compound keywords induced from member scopes for deterministic ticket matching across title, objective body, and labels:
       - **Prefer specific domain-compound terms** (e.g. `视觉设计`, `视觉令牌`, `视觉贴合`, `界面设计`, `交互设计`, `交互原型`, `设计系统`, `设计稿`, `配色`, `排版`, `品牌视觉`, `Surface Tier`, `UI设计`, `UX设计`).
       - **Forbidden generic engineering words**: never include `卡片`, `构建`, `测试`, `修复`, `操作`, `同步`, `门禁`, `验收`, `矩阵`, `导航`, `build`, `test`, `fix`.
       - **Forbidden overly-broad 2-char umbrella words**: do not use bare `视觉`, `交互`, `原型`, `样式`, `布局` on their own (they routinely appear inside engineering prose like "运行态视觉映射表" or "交互操作闭环"); always qualify them into compound domain terms (`视觉设计`, `视觉令牌`, `交互原型`, `样式规范`, etc.).
       - Note on deterministic matcher behavior: short ASCII acronyms (`<= 2` chars like `UI`, `UX`) only match titles and labels (never body prose), and body matching reads the ticket's objective section (`## 目标` / `## What to build` / `## Question`) while ignoring `## Parent`, `## Acceptance criteria` / `## 验收标准`, `## 进度`, URLs, and file paths.
       - **Bilingual matching**: every department carries two scope-term groups — Chinese `scopeTerms` and English `scopeTermsEn`. Matching runs over **both groups with identical rules**, and a hit in either group assigns the department, so English tickets (for example `visual design system` in `## Goal`) no longer fall back to the default role.
       - **English `scopeTermsEn` rules**: induce 3–8 English domain-compound terms per department from member scopes (e.g. for a design department: `visual design system`, `visual tokens`, `typography`, `color tokens`, `interface design`, `interaction prototype`, `brand visuals`). Same bans as the Chinese list: no generic engineering words (`build`, `test`, `fix`, `sync`, `pipeline`, `gate`, `acceptance`, `navigation`) and no overly broad bare words such as `design` on its own — always compound them. The deterministic matcher treats each English term exactly like a Chinese term (short `<= 2`-char acronyms only match titles and labels).
     - `scopeTermsEn`: the English group described above; optional for backward compatibility — omit it only when no meaningful English terms can be induced.
     - `members`: array of `{ "key", "name", "scope", "path" }`
   - Place all remaining roles into `other` as `{ "key", "name", "scope", "path" }`.
5. Write the updated index atomically to `<dataDir>/prompts/departments.json` matching this schema:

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

6. Report a concise summary: how many new roles were classified, which departments were created or updated, and which roles were placed in `other`.
