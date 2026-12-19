/**
 * src/panel/features/skills/index.tsx —— 原生双语技能阅读页签入口
 *
 * 严格遵循单向依赖与零闭包隔离规范：
 *   - 技能清单与重要程度唯一消费 `src/shared/matt-skills.ts`，文案消费中央词表 `tr('skilldesc.' + name)`；
 *   - 列表态展示顶部通用建议 `/ask-matt` 药丸；打开详情后隐藏推荐条释放阅读器满高（DOM 常驻保活）；
 *   - 严禁 import `*.css`、`src/client/`、`src/server/`、`node:*` 或做 JS 几何量改循环。
 */

import * as React from 'react'

import type { FeatureTabProps } from '../../shell/feature-props.js'
import { Callout } from '../../shared/Callout.js'
import { SkillDetailReader } from './SkillDetailReader.js'
import { RECOMMENDED_SKILL_NAME, workspaceSkillDocRelativePath } from './skills-model.js'
import { SkillsList } from './SkillsList.js'
import { useSkillsController } from './useSkillsController.js'

export function SkillsFeature({
  store,
  api,
  host,
  locale,
  tr,
  activeCwd,
  flashToast,
  deliverPrompt,
}: FeatureTabProps) {
  const ctrl = useSkillsController({
    api,
    store,
    locale,
    tr,
    activeCwd,
    flashToast,
    deliverPrompt,
  })

  const detailOpen = ctrl.activeLayer !== null

  const handleOpenExternalUrl = React.useCallback((url: string) => {
    host.openExternal(url)
  }, [host])

  // v0.2 §7.4：只有工作区内技能的 SKILL.md 才给「在编辑器中打开」（走 deck.desktop.openFile 白名单，
  // 桥接层把绝对路径折成工作区相对路径）；用户级技能文档只在这个内置阅读器里看，复制路径按钮照旧。
  const activeDocPath = ctrl.activeLayer && ctrl.activeLayer.phase === 'ready' ? ctrl.activeLayer.path : null
  const openInEditorDoc =
    activeDocPath && workspaceSkillDocRelativePath(activeCwd, activeDocPath) ? activeDocPath : null
  const handleOpenInEditor = React.useCallback(() => {
    if (openInEditorDoc) host.openFile(openInEditorDoc)
  }, [host, openInEditorDoc])

  return (
    <section
      className={`ms-skills-root${detailOpen ? ' is-detail-open' : ''}`}
      data-feature-tab="skills"
      aria-label={tr('panel.tabSkills')}
    >
      {/* 3-23a：通用建议卡 → 中性 Callout（不再是描边卡），动作是链接样式的 /ask-matt */}
      {!detailOpen && (
        <Callout
          tone="info"
          icon={null}
          compact
          className="ms-skills-rec-callout"
          testId="skills-recommended-bar"
          actions={(
            <button
              type="button"
              className="ms-btn is-ghost ms-skills-rec-link"
              data-testid="skill-rec-ask-matt"
              onClick={() => ctrl.openSkill(RECOMMENDED_SKILL_NAME)}
            >
              /{RECOMMENDED_SKILL_NAME}
            </button>
          )}
        >
          <span data-testid="skills-recommended-title">{tr('skill.generic')}</span>
        </Callout>
      )}

      {ctrl.activeLayer ? (
        <SkillDetailReader
          layer={ctrl.activeLayer}
          stackDepth={ctrl.stack.length}
          locale={locale}
          tr={tr}
          onClose={ctrl.closeTopLayer}
          onRetry={ctrl.retryActiveLayer}
          onToggleLang={ctrl.toggleBodyLang}
          onCopyPath={ctrl.copyActivePath}
          onOpenInEditor={openInEditorDoc ? handleOpenInEditor : undefined}
          onTrigger={ctrl.triggerSkill}
          onOpenSkill={ctrl.openSkill}
          onOpenExternalUrl={handleOpenExternalUrl}
        />
      ) : (
        <SkillsList
          items={ctrl.catalog}
          locale={locale}
          tr={tr}
          loading={ctrl.listLoading}
          error={ctrl.listError}
          onReload={() => void ctrl.reloadList()}
          onOpenDetail={ctrl.openSkill}
          onTrigger={(name) => void ctrl.triggerSkill(name)}
        />
      )}
    </section>
  )
}

export default SkillsFeature
