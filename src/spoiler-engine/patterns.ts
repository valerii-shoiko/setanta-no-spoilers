export const SPOILER_REGEXES: RegExp[] = [
  /\b\d{1,2}\s*[-:]\s*\d{1,2}\b/,
  /\b(FT|FINAL|LIVE|HALF[- ]TIME|HT|AGG|PEN)\b/i
];

export const SPOILER_KEYWORDS: string[] = [
  "SCORE", "HIGHLIGHTS", "STANDINGS", "TABLE", "LEAGUE TABLE", "TOP MOMENTS", "GOALS", "SUMMARY", "MATCH STATUS"
];