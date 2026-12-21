/**
 * src/shared/optional-skill-packs.ts — Isolated metadata for multi-upstream Optional Skill Packs
 * (ADR-0011 §3.1). Kept strictly decoupled from `matt-skills.ts` (core 27 skills).
 */

import type { MattSkillImportance } from './matt-skills.js'

export const PONYTAIL_OPTIONAL_PACK_ID = 'ponytail' as const

export const PONYTAIL_INCLUDED_SKILLS = Object.freeze([
  'ponytail',
  'ponytail-review',
  'ponytail-audit',
  'ponytail-debt',
] as const)

export const PONYTAIL_EXCLUDED_SKILLS = Object.freeze([
  'ponytail-task-to-pr',
  'ponytail-gain',
  'ponytail-help',
] as const)

export type PonytailIncludedSkillName = (typeof PONYTAIL_INCLUDED_SKILLS)[number]

export interface OptionalSkillPackSkillMeta {
  readonly name: string
  readonly importance: MattSkillImportance
  readonly disableModelInvocation: true
}

export interface OptionalSkillPackMeta {
  readonly id: string
  readonly moduleKey: 'leanCoding'
  readonly labelZh: string
  readonly labelEn: string
  readonly upstreamRepo: string
  readonly version: string
  readonly commitSha: string
  readonly includedSkills: readonly string[]
  readonly excludedSkills: readonly string[]
  readonly skills: readonly OptionalSkillPackSkillMeta[]
}

export const PONYTAIL_OPTIONAL_SKILL_PACK: OptionalSkillPackMeta = Object.freeze({
  id: PONYTAIL_OPTIONAL_PACK_ID,
  moduleKey: 'leanCoding',
  labelZh: '可选技能包 · Ponytail',
  labelEn: 'Optional Skill Pack · Ponytail',
  upstreamRepo: 'https://github.com/DietrichGebert/ponytail',
  version: 'v5.4.0',
  commitSha: 'c018488',
  includedSkills: PONYTAIL_INCLUDED_SKILLS,
  excludedSkills: PONYTAIL_EXCLUDED_SKILLS,
  skills: Object.freeze([
    { name: 'ponytail', importance: 'core', disableModelInvocation: true },
    { name: 'ponytail-review', importance: 'common', disableModelInvocation: true },
    { name: 'ponytail-audit', importance: 'common', disableModelInvocation: true },
    { name: 'ponytail-debt', importance: 'rare', disableModelInvocation: true },
  ] as const),
})

export const OPTIONAL_SKILL_PACKS: readonly OptionalSkillPackMeta[] = Object.freeze([
  PONYTAIL_OPTIONAL_SKILL_PACK,
])

export function getOptionalSkillPack(packId: string): OptionalSkillPackMeta | undefined {
  return OPTIONAL_SKILL_PACKS.find((p) => p.id === packId)
}
