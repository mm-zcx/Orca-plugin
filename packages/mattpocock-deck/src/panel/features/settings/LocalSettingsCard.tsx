/**
 * src/panel/features/settings/LocalSettingsCard.tsx —— 整机本机设置（settings.yaml）只读概览与调试摘要卡片
 */

import * as React from 'react'

import type { LocaleCode } from '../../state/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import { Callout } from '../../shared/Callout.js'
import { extractTemplatesMap } from './settings-utils.js'

export interface LocalSettingsCardProps {
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly settings: Record<string, unknown> | null
  readonly loading: boolean
  readonly error: string | null
  readonly onRefresh: () => Promise<void>
}

export function LocalSettingsCard({
  locale,
  tr,
  settings,
  loading,
  error,
  onRefresh,
}: LocalSettingsCardProps) {
  const isZh = locale === 'zh'
  const [showRaw, setShowRaw] = React.useState(false)

  const version = settings && typeof settings.version === 'number' ? settings.version : 1
  const debugObj = settings && settings.debug && typeof settings.debug === 'object'
    ? (settings.debug as Record<string, unknown>)
    : {}
  const debugEnabled = debugObj.enabled === true
  const sampleRate = typeof debugObj.sampleRate === 'number' ? debugObj.sampleRate : 1
  const workspacesObj = settings && settings.workspaces && typeof settings.workspaces === 'object'
    ? (settings.workspaces as Record<string, Record<string, unknown>>)
    : {}
  const wsEntries = Object.entries(workspacesObj)
  const templateCount = Object.keys(extractTemplatesMap(settings)).length

  return (
    <section
      className="ms-pixel-card"
      aria-label={tr('cfg.localTitle')}
      data-testid="local-settings-card"
    >
      {/* 3-25b：卡头改文字标题 14/600；3-25i：刷新用按钮内 Spinner */}
      <div className="ms-pixel-card-hd">
        <span className="ms-settings-card-title">{tr('cfg.localTitle')}</span>
        <div className="ms-settings-hd-trailing">
          <span className="ms-pixel-num">v{version}</span>
          <button
            type="button"
            className="ms-btn"
            data-testid="settings-refresh-btn"
            aria-label={loading ? tr('cfg.wsLoading') : undefined}
            disabled={loading}
            onClick={() => void onRefresh()}
          >
            {loading ? <span className="ms-spinner" aria-hidden="true" /> : tr('cfg.wsRefresh')}
          </button>
        </div>
      </div>

      {error && (
        <Callout
          tone="danger"
          title={tr('cfg.loadErrorTitle')}
          className="ms-settings-error"
          testId="local-settings-error"
          action={{ label: tr('cfg.retry'), onAction: () => void onRefresh(), testId: 'local-settings-retry-btn' }}
        >
          <details className="ms-settings-error-details" data-testid="local-settings-error-details">
            <summary>{tr('cfg.errorDetails')}</summary>
            <span className="ms-settings-error-text">{error}</span>
          </details>
        </Callout>
      )}

      {/* 3-25i：首次加载（尚无数据）画骨架 —— 标题行 + 两行 */}
      {loading && !settings ? (
        <div
          className="ms-settings-skeleton"
          role="status"
          aria-label={tr('cfg.wsLoading')}
          data-testid="local-settings-skeleton"
        >
          <div className="ms-skeleton ms-settings-skeleton-row" aria-hidden="true">
            <span className="ms-skeleton-line is-w25" />
            <span className="ms-skeleton-line is-w50" />
          </div>
          {[0, 1].map((i) => (
            <div key={i} className="ms-skeleton ms-settings-skeleton-row" aria-hidden="true">
              <span className="ms-skeleton-line is-w25" />
              <span className="ms-skeleton-line is-w75" />
            </div>
          ))}
        </div>
      ) : (
      /* 3-25e：键值改两列文字（键 12 灰、值 14），非零覆盖计数用带点的 warning Badge */
      <dl className="ms-settings-kv" data-testid="local-settings-summary">
        <div className="ms-settings-kv-item">
          <dt className="ms-settings-kv-key">{isZh ? '调试开关' : 'Debug'}</dt>
          <dd className="ms-settings-kv-val">{debugEnabled ? 'ON' : 'OFF'}</dd>
        </div>
        <div className="ms-settings-kv-item">
          <dt className="ms-settings-kv-key">{isZh ? '采样率' : 'Sample rate'}</dt>
          <dd className="ms-settings-kv-val">{sampleRate}</dd>
        </div>
        <div className="ms-settings-kv-item">
          <dt className="ms-settings-kv-key">{isZh ? '工作区记录' : 'Workspaces'}</dt>
          <dd className="ms-settings-kv-val">{wsEntries.length}</dd>
        </div>
        <div className="ms-settings-kv-item">
          <dt className="ms-settings-kv-key">{isZh ? '模板覆盖' : 'Overrides'}</dt>
          <dd className="ms-settings-kv-val">
            {templateCount > 0 ? (
              <span className="ms-settings-kv-badge" data-testid="local-overrides-badge">
                <span className="ms-badge-dot is-pending" aria-hidden="true" />
                {templateCount}
              </span>
            ) : (
              String(templateCount)
            )}
          </dd>
        </div>
      </dl>
      )}

      {wsEntries.length > 0 && (
        <div className="ms-local-ws-list">
          {wsEntries.slice(0, 4).map(([wsPath, wsCfg]) => (
            <div key={wsPath} className="ms-local-ws-item">
              <div className="ms-local-ws-path">{wsPath}</div>
              <div className="ms-local-ws-meta">
                bar={String(wsCfg?.statusBar ?? 'hide')} · tools={String(wsCfg?.deckTools ?? 'on')} · suggest={String(wsCfg?.suggest ?? 'on')}
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="ms-action-row">
        <button
          type="button"
          className="ms-btn is-ghost"
          data-testid="toggle-raw-settings-btn"
          aria-expanded={showRaw}
          onClick={() => setShowRaw((prev) => !prev)}
        >
          {showRaw
            ? (isZh ? '收起原始设置 JSON' : 'Hide Raw JSON')
            : (isZh ? '查看原始设置 JSON' : 'Inspect Raw JSON')}
        </button>
      </div>

      {showRaw && (
        <pre className="ms-settings-pre" data-testid="local-settings-raw-json">
          {JSON.stringify(settings ?? {}, null, 2)}
        </pre>
      )}
    </section>
  )
}
