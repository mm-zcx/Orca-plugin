const INFRA_NOISE_PATTERNS = [
  /stream reading error:\s*unexpected eof/i,
  /api error\s*\(attempt/i,
  /\beconnreset\b/i,
  /\beconnrefused\b/i,
  /\betimedout\b/i,
  /\b(?:429|502|503|504)\b/,
  /\bsidecar-unreachable\b/i,
  /\btoo many requests\b/i,
  /\bservice unavailable\b/i,
  /\bquota\s+exceeded\b/i,
  /\brate\s*limit(?:ed|\s+exceeded)?\b/i,
  /\b(?:authentication|auth)\s+(?:failed|expired|error)\b/i,
  /\binvalid\s+api\s+key\b/i,
  /\b(?:host|gateway|context\s+deadline)\s+(?:timeout|timed\s+out|exceeded)\b/i,
  /\bdeadline\s+exceeded\b/i,
];

const SECRET_PATTERNS = [
  { re: /\b(Authorization\s*:\s*Bearer\s+)([^\s"'`,;]+)/gi, replace: '$1[REDACTED]' },
  { re: /\b(Bearer\s+)([A-Za-z0-9._~+/-]{8,}=*)/gi, replace: '$1[REDACTED]' },
  { re: /\b(x-api-key\s*:\s*)([^\s"'`,;]+)/gi, replace: '$1[REDACTED]' },
  { re: /\b((?:api[_-]?key|access[_-]?token|auth[_-]?token|secret|password)\s*[:=]\s*["']?)([^\s"',;]+)/gi, replace: '$1[REDACTED]' },
  { re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, replace: '[REDACTED]' },
  { re: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{12,}\b/g, replace: '[REDACTED]' },
  { re: /\bAIza[0-9A-Za-z_-]{20,}\b/g, replace: '[REDACTED]' },
  { re: /\bgh[pousr]_[A-Za-z0-9]{16,}\b/g, replace: '[REDACTED]' },
  { re: /\bglpat-[A-Za-z0-9_-]{12,}\b/g, replace: '[REDACTED]' },
  { re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, replace: '[REDACTED]' },
  { re: /\bAKIA[0-9A-Z]{16}\b/g, replace: '[REDACTED]' },
];

const EXCERPT_OPEN = '<untrusted_transcript_excerpt>\n';
const EXCERPT_CLOSE = '\n</untrusted_transcript_excerpt>';
const TRUNCATED_SUFFIX = '\n...[truncated]';

/**
 * Identify transient infrastructure/network errors that must not be attributed to Skill or Prompt quality.
 */
export function isInfraNoise(errorText) {
  if (typeof errorText !== 'string' || !errorText.trim()) return false;
  return INFRA_NOISE_PATTERNS.some((re) => re.test(errorText));
}

function redactSecrets(text) {
  let out = String(text ?? '');
  for (const { re, replace } of SECRET_PATTERNS) {
    out = out.replace(re, replace);
  }
  // Neutralize embedded wrapper tags to prevent tag-breakout injection
  out = out.replace(/<\/?untrusted_transcript_excerpt>/gi, (tag) =>
    tag.startsWith('</') ? '&lt;/untrusted_transcript_excerpt&gt;' : '&lt;untrusted_transcript_excerpt&gt;',
  );
  return out;
}

function truncateUtf8Safe(text, maxBytes) {
  if (maxBytes <= 0) return '';
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;

  const buf = Buffer.from(text, 'utf8');
  let end = Math.min(maxBytes, buf.length);
  // Walk back from any UTF-8 continuation byte (10xxxxxx) or incomplete multi-byte leader
  while (end > 0 && (buf[end] & 0xc0) === 0x80) {
    end -= 1;
  }
  let sliced = buf.subarray(0, end).toString('utf8');
  while (sliced.endsWith('\uFFFD')) {
    sliced = sliced.slice(0, -1);
  }
  while (Buffer.byteLength(sliced, 'utf8') > maxBytes && sliced.length > 0) {
    sliced = sliced.slice(0, -1);
  }
  return sliced;
}

/**
 * Redact common credentials/tokens, truncate safely to <= maxBytes UTF-8 bytes,
 * and wrap in <untrusted_transcript_excerpt> tags to guard against indirect prompt injection.
 */
export function redactAndWrapExcerpt(text, maxBytes = 8192) {
  const limit = Number.isInteger(maxBytes) && maxBytes > 0 ? maxBytes : 8192;
  const cleaned = redactSecrets(text);
  const overhead = Buffer.byteLength(EXCERPT_OPEN + EXCERPT_CLOSE, 'utf8');

  if (limit <= overhead) {
    return truncateUtf8Safe(`${EXCERPT_OPEN}${EXCERPT_CLOSE}`, limit);
  }

  const maxInnerBytes = limit - overhead;
  if (Buffer.byteLength(cleaned, 'utf8') <= maxInnerBytes) {
    return `${EXCERPT_OPEN}${cleaned}${EXCERPT_CLOSE}`;
  }

  const suffixBytes = Buffer.byteLength(TRUNCATED_SUFFIX, 'utf8');
  const budget = Math.max(0, maxInnerBytes - suffixBytes);
  const head = truncateUtf8Safe(cleaned, budget);
  const inner = budget > 0 ? `${head}${TRUNCATED_SUFFIX}` : truncateUtf8Safe(cleaned, maxInnerBytes);
  return `${EXCERPT_OPEN}${inner}${EXCERPT_CLOSE}`;
}
