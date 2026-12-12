export const DEFAULT_AUTOMATION_TIMEZONE_FALLBACK = 'Asia/Shanghai';

export function resolveSystemTimezone() {
  let systemTimezone = '';
  try {
    systemTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    systemTimezone = '';
  }
  return systemTimezone || DEFAULT_AUTOMATION_TIMEZONE_FALLBACK;
}

export function buildWeeklyAutomationTemplate({
  name = 'Team Agent Router Weekly SkillOpt Review',
  agent = 'claude',
  schedule = '0 9 * * 1',
  timezone = '',
  projectId = null,
  workspaceId = null,
} = {}) {
  const resolvedTimezone = typeof timezone === 'string' && timezone.trim()
    ? timezone.trim()
    : resolveSystemTimezone();
  const prompt = [
    '执行 Team Agent Router 每周 SkillOpt 体检（自包含流程，无需任何斜杠命令）：',
    '1. 调用只读工具 tar_skillopt(action="harvest", windowDays=7, minTriggers=3, maxTargets=2) 执行 $0 Token SkillLens 增量诊断；',
    '2. 严格按 P0→P3 分流短路：P0 直接结束，P1 仅报 POST_ADOPT_REGRESSION 回归告警并建议人工在面板一键回滚，P2 仅报路由升轨建议，仅对 P3 Top 2 执行 3 维 Meta-Skill 反思改写与独立 AB/BA 双盲 Gate 3；',
    '3. 通过三道硬门禁后，仅调用只读工具 tar_skillopt(action="stage_proposal", ...) 暂存提案，提案状态为 staged，不会生效；',
    '4. 审批与采纳必须由用户本人打开 Team Agent Router 面板，核对提案后手动确认；自动化任务不得代替用户审批，也不得宣称提案已生效；',
    '5. 安全红线：严禁调用 tar_skillopt_apply，严禁直接修改任何本地技能或提示词文件，全周 LLM 调用不超过 10 次。',
  ].join('\n');

  return {
    ok: true,
    automationSpec: {
      name,
      agent,
      schedule,
      timezone: resolvedTimezone,
      // Safety rule: never auto-enable scheduled automations; human must explicitly enable in Orca Automations.
      enabled: false,
      ...(projectId ? { projectId } : {}),
      ...(workspaceId ? { workspaceId } : {}),
      prompt,
    },
    safetyGuarantees: [
      'enabled 强制为 false，需人工在 Orca Automations 页面审核后手动开启',
      '仅指导调用 tar_skillopt（采集与暂存），严禁调用特权工具 tar_skillopt_apply',
      '提案采纳/回滚需用户在 Team Agent Router 面板手动确认，自动化仅暂存提案',
      '严禁读取 ~/.claude/projects/ 原始私密会话日志，仅基于 Orca 观测事件与会话摘要',
    ],
  };
}
