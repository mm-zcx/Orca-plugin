/**
 * Compact in-memory BM25F inverted index over Active Role Roster metadata.
 * Zero external dependencies; handles ASCII alnum, Unicode letters, and CJK unigrams / bigrams
 * with reusable scratch buffers for fast synchronous search.
 */

const NON_ASCII_RE = /[^\x00-\x7f]/
const OTHER_LETTER_NUM_RE = /^[\p{L}\p{N}]$/u

export const FIELD_WEIGHTS = Object.freeze({
  keySlug: 4.0,
  name: 3.5,
  division: 2.0,
  whenToUse: 1.8,
  description: 1.2,
})

const FIELD_WEIGHT_VALUES: readonly number[] = [
  FIELD_WEIGHTS.keySlug,
  FIELD_WEIGHTS.name,
  FIELD_WEIGHTS.division,
  FIELD_WEIGHTS.whenToUse,
  FIELD_WEIGHTS.description,
]

const FIELD_B_VALUES: readonly number[] = [0.1, 0.15, 0.1, 0.25, 0.35]

const BM25_K1 = 1.2
const PHRASE_BONUS_MULTIPLIER = 1.5
const EXACT_KEY_SLUG_BONUS = 100
const EXACT_NAME_BONUS = 90

export interface RosterIndexableMember {
  key: string
  slug?: string
  name?: string
  division?: string
  namespace?: string
  whenToUse?: string
  description?: string
}

export interface QueryClause {
  raw: string
  tokens: string[]
  isSingleCharCjk: boolean
  isSingleChar: boolean
}

export interface RosterSearchOptions {
  division?: string
  limit?: number
}

export interface RosterIndexSearchResult<T extends RosterIndexableMember> {
  total: number
  members: T[]
  scores: number[]
  rawScores: number[]
}

export interface RosterIndex<T extends RosterIndexableMember> {
  readonly size: number
  readonly termCount: number
  search(query?: string, options?: RosterSearchOptions): RosterIndexSearchResult<T>
}

function normalizeText(text: unknown): string {
  const s = String(text ?? '')
  if (!s) return ''
  return (NON_ASCII_RE.test(s) ? s.normalize('NFKC') : s).toLowerCase()
}

function isAsciiAlnum(code: number): boolean {
  return (code >= 97 && code <= 122) || (code >= 48 && code <= 57)
}

function isHanCode(code: number): boolean {
  return (
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0xf900 && code <= 0xfaff)
  )
}

function isOtherWordCode(code: number, str: string, idx: number): boolean {
  if (code < 0x80) return false
  if (isHanCode(code)) return false
  return OTHER_LETTER_NUM_RE.test(str[idx] ?? '')
}

function pushCjkTokensFromSlice(norm: string, start: number, end: number, out: string[]): void {
  if (end - start === 1) {
    out.push(norm.slice(start, end))
    return
  }
  for (let i = start; i <= end - 2; i += 1) {
    out.push(norm.slice(i, i + 2))
  }
}

function tokenizeNormalizedInto(norm: string, out: string[]): void {
  const len = norm.length
  let i = 0
  while (i < len) {
    const code = norm.charCodeAt(i)
    if (isAsciiAlnum(code)) {
      const start = i
      i += 1
      while (i < len && isAsciiAlnum(norm.charCodeAt(i))) i += 1
      out.push(norm.slice(start, i))
    } else if (isHanCode(code)) {
      const start = i
      i += 1
      while (i < len && isHanCode(norm.charCodeAt(i))) i += 1
      pushCjkTokensFromSlice(norm, start, i, out)
    } else if (isOtherWordCode(code, norm, i)) {
      const start = i
      i += 1
      while (i < len && isOtherWordCode(norm.charCodeAt(i), norm, i)) i += 1
      out.push(norm.slice(start, i))
    } else {
      i += 1
    }
  }
}

function internToken(tok: string, termMap: Map<string, number>, rawTermIds: number[]): void {
  let termId = termMap.get(tok)
  if (termId === undefined) {
    termId = termMap.size
    termMap.set(tok, termId)
  }
  rawTermIds.push(termId)
}

function tokenizeAndIntern(
  norm: string,
  termMap: Map<string, number>,
  bigramTermIds: Map<number, number>,
  rawTermIds: number[],
): number {
  const len = norm.length
  const startCount = rawTermIds.length
  let i = 0
  while (i < len) {
    const code = norm.charCodeAt(i)
    if (isAsciiAlnum(code)) {
      const start = i
      i += 1
      while (i < len && isAsciiAlnum(norm.charCodeAt(i))) i += 1
      internToken(norm.slice(start, i), termMap, rawTermIds)
    } else if (isHanCode(code)) {
      const start = i
      i += 1
      while (i < len && isHanCode(norm.charCodeAt(i))) i += 1
      if (i - start === 1) {
        internToken(norm.slice(start, i), termMap, rawTermIds)
      } else {
        let prevCode = norm.charCodeAt(start)
        for (let j = start + 1; j < i; j += 1) {
          const curCode = norm.charCodeAt(j)
          const packed = (prevCode << 16) | curCode
          let termId = bigramTermIds.get(packed)
          if (termId === undefined) {
            const tok = norm.slice(j - 1, j + 1)
            termId = termMap.get(tok)
            if (termId === undefined) {
              termId = termMap.size
              termMap.set(tok, termId)
            }
            bigramTermIds.set(packed, termId)
          }
          rawTermIds.push(termId)
          prevCode = curCode
        }
      }
    } else if (isOtherWordCode(code, norm, i)) {
      const start = i
      i += 1
      while (i < len && isOtherWordCode(norm.charCodeAt(i), norm, i)) i += 1
      internToken(norm.slice(start, i), termMap, rawTermIds)
    } else {
      i += 1
    }
  }
  return rawTermIds.length - startCount
}

export function tokenizeForIndex(text: unknown): string[] {
  const norm = normalizeText(text)
  if (!norm) return []
  const tokens: string[] = []
  tokenizeNormalizedInto(norm, tokens)
  return tokens
}

export function parseQueryClauses(query: unknown): QueryClause[] {
  const norm = normalizeText(query).trim()
  if (!norm) return []

  const clauses: QueryClause[] = []
  const seenRaw = new Set<string>()
  const len = norm.length
  let i = 0

  while (i < len) {
    const code = norm.charCodeAt(i)
    if (isAsciiAlnum(code)) {
      const start = i
      i += 1
      while (i < len && isAsciiAlnum(norm.charCodeAt(i))) i += 1
      const raw = norm.slice(start, i)
      if (!seenRaw.has(raw)) {
        seenRaw.add(raw)
        clauses.push({
          raw,
          tokens: [raw],
          isSingleCharCjk: false,
          isSingleChar: raw.length === 1,
        })
      }
    } else if (isHanCode(code)) {
      const start = i
      i += 1
      while (i < len && isHanCode(norm.charCodeAt(i))) i += 1
      const raw = norm.slice(start, i)
      if (!seenRaw.has(raw)) {
        seenRaw.add(raw)
        const tokens: string[] = []
        pushCjkTokensFromSlice(norm, start, i, tokens)
        clauses.push({
          raw,
          tokens,
          isSingleCharCjk: raw.length === 1,
          isSingleChar: raw.length === 1,
        })
      }
    } else if (isOtherWordCode(code, norm, i)) {
      const start = i
      i += 1
      while (i < len && isOtherWordCode(norm.charCodeAt(i), norm, i)) i += 1
      const raw = norm.slice(start, i)
      if (!seenRaw.has(raw)) {
        seenRaw.add(raw)
        clauses.push({
          raw,
          tokens: [raw],
          isSingleCharCjk: false,
          isSingleChar: raw.length === 1,
        })
      }
    } else {
      i += 1
    }
  }

  return clauses
}

function compareKeys<T extends RosterIndexableMember>(a: T, b: T): number {
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0
}

export function buildRosterIndex<T extends RosterIndexableMember>(members: Iterable<T>): RosterIndex<T> {
  const docs = [...members]
  docs.sort(compareKeys)
  const docCount = docs.length

  const keyNorm = new Array<string>(docCount)
  const slugNorm = new Array<string>(docCount)
  const nameNorm = new Array<string>(docCount)
  const divNorm = new Array<string>(docCount)
  const whenNorm = new Array<string>(docCount)
  const descNorm = new Array<string>(docCount)

  const fieldLens = new Uint16Array(docCount * 5)
  const totalFieldLens = [0, 0, 0, 0, 0]
  const termMap = new Map<string, number>()
  const bigramTermIds = new Map<number, number>()
  const rawTermIds: number[] = []

  for (let i = 0; i < docCount; i += 1) {
    const entry = docs[i]
    const k = normalizeText(entry.key)
    const s = normalizeText(entry.slug)
    const n = normalizeText(entry.name)
    const d = normalizeText(entry.division ?? entry.namespace)
    const w = normalizeText(entry.whenToUse)
    const desc = normalizeText(entry.description)

    keyNorm[i] = k
    slugNorm[i] = s
    nameNorm[i] = n
    divNorm[i] = d
    whenNorm[i] = w
    descNorm[i] = desc

    let keySlugStr: string
    if (s && d && k === `${d}/${s}`) {
      keySlugStr = s
    } else if (!s || k.includes(s)) {
      keySlugStr = k
    } else {
      keySlugStr = `${k} ${s}`
    }

    const base = i * 5
    if (keySlugStr) {
      const c0 = tokenizeAndIntern(keySlugStr, termMap, bigramTermIds, rawTermIds)
      fieldLens[base] = c0
      totalFieldLens[0] += c0
    }
    if (n) {
      const c1 = tokenizeAndIntern(n, termMap, bigramTermIds, rawTermIds)
      fieldLens[base + 1] = c1
      totalFieldLens[1] += c1
    }
    if (d) {
      const c2 = tokenizeAndIntern(d, termMap, bigramTermIds, rawTermIds)
      fieldLens[base + 2] = c2
      totalFieldLens[2] += c2
    }
    if (w) {
      const c3 = tokenizeAndIntern(w, termMap, bigramTermIds, rawTermIds)
      fieldLens[base + 3] = c3
      totalFieldLens[3] += c3
    }
    if (desc) {
      const c4 = tokenizeAndIntern(desc, termMap, bigramTermIds, rawTermIds)
      fieldLens[base + 4] = c4
      totalFieldLens[4] += c4
    }
  }

  const numTerms = termMap.size
  const avgdl = new Float64Array(5)
  for (let f = 0; f < 5; f += 1) {
    avgdl[f] = docCount > 0 ? Math.max(1, totalFieldLens[f] / docCount) : 1
  }

  const maxRaw = rawTermIds.length
  const pDoc = new Uint32Array(maxRaw)
  const pTid = new Uint32Array(maxRaw)
  const pWtf = new Float32Array(maxRaw)
  const docWtf = new Float32Array(numTerms)
  const termDf = new Uint32Array(numTerms)
  const docSeen: number[] = []

  let totalPostings = 0
  let rawCursor = 0

  for (let i = 0; i < docCount; i += 1) {
    docSeen.length = 0
    const base = i * 5
    for (let f = 0; f < 5; f += 1) {
      const len = fieldLens[base + f]
      if (len === 0) continue
      const bParam = FIELD_B_VALUES[f]
      const weightNorm = FIELD_WEIGHT_VALUES[f] / (1 - bParam + bParam * (len / avgdl[f]))
      for (let k = 0; k < len; k += 1) {
        const tid = rawTermIds[rawCursor++]
        if (docWtf[tid] === 0) {
          docSeen.push(tid)
          termDf[tid] += 1
        }
        docWtf[tid] += weightNorm
      }
    }

    for (let j = 0; j < docSeen.length; j += 1) {
      const tid = docSeen[j]
      pDoc[totalPostings] = i
      pTid[totalPostings] = tid
      pWtf[totalPostings] = docWtf[tid]
      docWtf[tid] = 0
      totalPostings += 1
    }
  }

  const termStarts = new Uint32Array(numTerms + 1)
  const writeCursor = new Uint32Array(numTerms)
  const termIdfs = new Float32Array(numTerms)
  let offset = 0
  for (let tid = 0; tid < numTerms; tid += 1) {
    const df = termDf[tid]
    termStarts[tid] = offset
    writeCursor[tid] = offset
    termIdfs[tid] = Math.log(1 + (docCount - df + 0.5) / (df + 0.5))
    offset += df
  }
  termStarts[numTerms] = offset

  const allDocIds = new Uint32Array(totalPostings)
  const allWtfs = new Float32Array(totalPostings)
  for (let p = 0; p < totalPostings; p += 1) {
    const tid = pTid[p]
    const pos = writeCursor[tid]++
    allDocIds[pos] = pDoc[p]
    allWtfs[pos] = pWtf[p]
  }

  const scoresBuf = new Float64Array(docCount)
  const lastClauseBuf = new Int32Array(docCount).fill(-1)
  const clauseCountBuf = new Uint16Array(docCount)
  const matchedFlagsBuf = new Uint8Array(docCount)
  const touchedBuf = new Uint32Array(docCount)

  function fieldsIncludePhrase(docId: number, phrase: string): boolean {
    return (
      keyNorm[docId].includes(phrase) ||
      slugNorm[docId].includes(phrase) ||
      nameNorm[docId].includes(phrase) ||
      divNorm[docId].includes(phrase) ||
      whenNorm[docId].includes(phrase) ||
      descNorm[docId].includes(phrase)
    )
  }

  function search(query = '', options: RosterSearchOptions = {}): RosterIndexSearchResult<T> {
    const divFilter = normalizeText(options.division ?? '').trim()
    const rawQuery = normalizeText(query).trim()
    const safeLimit =
      typeof options.limit === 'number' && Number.isInteger(options.limit) && options.limit > 0
        ? options.limit
        : 10

    if (docCount === 0) {
      return { total: 0, members: [], scores: [], rawScores: [] }
    }

    if (!rawQuery) {
      const matched: T[] = []
      for (let i = 0; i < docCount; i += 1) {
        if (!divFilter || divNorm[i] === divFilter) {
          matched.push(docs[i])
        }
      }
      const sliced = matched.slice(0, safeLimit)
      return {
        total: matched.length,
        members: sliced,
        scores: sliced.map(() => 0),
        rawScores: sliced.map(() => 0),
      }
    }

    const clauses = parseQueryClauses(rawQuery)
    if (clauses.length === 0) {
      const exactMatches: Array<{ docId: number; score: number }> = []
      for (let i = 0; i < docCount; i += 1) {
        if (divFilter && divNorm[i] !== divFilter) continue
        let score = 0
        if (keyNorm[i] === rawQuery || slugNorm[i] === rawQuery) score += EXACT_KEY_SLUG_BONUS
        if (nameNorm[i] === rawQuery) score += EXACT_NAME_BONUS
        if (score === 0 && fieldsIncludePhrase(i, rawQuery)) score = 1
        if (score > 0) exactMatches.push({ docId: i, score })
      }
      exactMatches.sort((a, b) => b.score - a.score || a.docId - b.docId)
      const top = exactMatches.slice(0, safeLimit)
      return {
        total: exactMatches.length,
        members: top.map((r) => docs[r.docId]),
        scores: top.map((r) => Number(r.score.toFixed(3))),
        rawScores: top.map((r) => r.score),
      }
    }

    const totalClauses = clauses.length
    const hasMultiCharClause = clauses.some((c) => !c.isSingleChar)
    const scoredTerms = new Set<string>()
    let touchedCount = 0

    try {
      for (let c = 0; c < totalClauses; c += 1) {
        const clause = clauses[c]
        const toks = clause.tokens
        for (let t = 0; t < toks.length; t += 1) {
          const tok = toks[t]
          const termId = termMap.get(tok)
          if (termId === undefined) continue

          const scoreBm25 = !scoredTerms.has(tok)
          if (scoreBm25) scoredTerms.add(tok)

          const idf = termIdfs[termId]
          const start = termStarts[termId]
          const end = termStarts[termId + 1]
          const flag = tok.length >= 2 ? 1 : clause.isSingleCharCjk ? 4 : 2

          for (let p = start; p < end; p += 1) {
            const docId = allDocIds[p]
            if (clauseCountBuf[docId] === 0 && matchedFlagsBuf[docId] === 0) {
              touchedBuf[touchedCount++] = docId
            }
            if (scoreBm25) {
              const wtf = allWtfs[p]
              scoresBuf[docId] += idf * ((wtf * (BM25_K1 + 1)) / (wtf + BM25_K1))
            }
            if (lastClauseBuf[docId] !== c) {
              lastClauseBuf[docId] = c
              clauseCountBuf[docId] += 1
            }
            matchedFlagsBuf[docId] |= flag
          }
        }
      }

      const ranked: Array<{ docId: number; score: number }> = []
      const checkPhrase = rawQuery.length >= 2
      for (let i = 0; i < touchedCount; i += 1) {
        const docId = touchedBuf[i]
        if (divFilter && divNorm[docId] !== divFilter) continue

        let exactBonus = 0
        if (keyNorm[docId] === rawQuery || slugNorm[docId] === rawQuery) exactBonus += EXACT_KEY_SLUG_BONUS
        if (nameNorm[docId] === rawQuery) exactBonus += EXACT_NAME_BONUS

        const flags = matchedFlagsBuf[docId]
        if (exactBonus === 0 && hasMultiCharClause && (flags & 1) === 0) {
          if ((flags & 2) === 0) continue
          if (scoresBuf[docId] / totalClauses < 0.5) continue
        }

        const coverageRatio = clauseCountBuf[docId] / totalClauses
        const phraseMultiplier =
          checkPhrase && fieldsIncludePhrase(docId, rawQuery) ? PHRASE_BONUS_MULTIPLIER : 1.0
        const finalScore = scoresBuf[docId] * coverageRatio * phraseMultiplier + exactBonus
        if (finalScore > 0) {
          ranked.push({ docId, score: finalScore })
        }
      }

      ranked.sort((a, b) => b.score - a.score || a.docId - b.docId)
      const top = ranked.slice(0, safeLimit)
      return {
        total: ranked.length,
        members: top.map((r) => docs[r.docId]),
        scores: top.map((r) => Number(r.score.toFixed(3))),
        rawScores: top.map((r) => r.score),
      }
    } finally {
      for (let i = 0; i < touchedCount; i += 1) {
        const docId = touchedBuf[i]
        scoresBuf[docId] = 0
        lastClauseBuf[docId] = -1
        clauseCountBuf[docId] = 0
        matchedFlagsBuf[docId] = 0
      }
    }
  }

  return {
    size: docCount,
    termCount: numTerms,
    search,
  }
}
