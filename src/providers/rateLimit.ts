export interface RateLimitDetection {
  isRateLimited: boolean;
  retryAfterText?: string;
}

const RATE_LIMIT_PATTERNS: RegExp[] = [
  /rate[\s_-]?limit/i,
  /5[\s-]?hour\s+(?:usage\s+)?limit/i,
  /usage\s+limit\s+(?:reached|exceeded)/i,
  /quota\s+(?:reached|exceeded|exhausted)/i,
  /too\s+many\s+requests/i,
  /\bhttp\s*429\b|\bstatus\s*429\b|\b429\s+too\s+many/i,
  /hit\s+your\s+(?:usage\s+)?limit/i,
  /weekly\s+(?:usage\s+)?limit/i,
];

const RETRY_PATTERNS: RegExp[] = [
  /(?:try\s+again|retry|resets?)\s+(?:in|at|after)\s+([^\n.,;]+)/i,
  /(?:wait|available\s+again)\s+(?:in|at|after)\s+([^\n.,;]+)/i,
];

export function detectRateLimit(text: string): RateLimitDetection {
  if (!text) {
    return { isRateLimited: false };
  }

  const matched = RATE_LIMIT_PATTERNS.some((pattern) => pattern.test(text));
  if (!matched) {
    return { isRateLimited: false };
  }

  for (const retryPattern of RETRY_PATTERNS) {
    const match = text.match(retryPattern);
    if (match?.[1]) {
      return { isRateLimited: true, retryAfterText: match[1].trim() };
    }
  }

  return { isRateLimited: true };
}
