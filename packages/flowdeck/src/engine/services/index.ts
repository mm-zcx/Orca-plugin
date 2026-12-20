// src/server/services/index.ts —— Sidecar 7 大强类型应用服务域聚合导出。

import type { SidecarAssembly } from '../assembly.js'
import { createChecksSkillsService, type ChecksSkillsService } from './checks-skills-service.js'
import { createHealthService, type HealthService } from './health-service.js'
import {
  createSettingsLogsService,
  type SettingsLogsService,
  type SettingsLogsServiceOptions,
} from './settings-logs-service.js'
import { createSnapshotService, type SnapshotChangesContext, type SnapshotService } from './snapshot-service.js'
import { createTicketsService, type TicketsService } from './tickets-service.js'
import { createWorkspaceService, type WorkspaceService } from './workspace-service.js'

// v0.2 §6.7 / §7.4：旧的 shell 服务（`deck.shell.openPath`，静默调起系统 `open`）已整体删除；
// 打开链接只在面板侧经 `orca.shell.openExternal`，打开文件由插件 worker 的 `desktop-actions.ts`
// 以 `editor.open` 白名单承接，引擎不再拥有任何调起系统打开器的服务。

export interface SidecarServicesOptions {
  settingsLogs?: SettingsLogsServiceOptions
}

export interface SidecarServices {
  readonly assembly: SidecarAssembly
  readonly health: HealthService
  readonly workspace: WorkspaceService
  readonly snapshot: SnapshotService
  readonly tickets: TicketsService
  readonly checksSkills: ChecksSkillsService
  readonly settingsLogs: SettingsLogsService
}

/** 基于唯一 Sidecar 静态装配点构建全部应用服务域实例。 */
export function createSidecarServices(
  assembly: SidecarAssembly,
  options: SidecarServicesOptions = {},
): SidecarServices {
  return {
    assembly,
    health: createHealthService(assembly),
    workspace: createWorkspaceService(assembly),
    snapshot: createSnapshotService(assembly),
    tickets: createTicketsService(assembly),
    checksSkills: createChecksSkillsService(assembly),
    settingsLogs: createSettingsLogsService(assembly, options.settingsLogs),
  }
}

export type {
  HealthService,
  WorkspaceService,
  SnapshotService,
  SnapshotChangesContext,
  TicketsService,
  ChecksSkillsService,
  SettingsLogsService,
  SettingsLogsServiceOptions,
}
