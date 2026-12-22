/**
 * Single helper for prompt sections: wraps each section in one real XML tag.
 * Every static module uses this helper instead of repeating open/close tags.
 */
export const xml = (tag: string, lines: string[]): string =>
  [`<${tag}>`, ...lines.filter((line) => line.length > 0), `</${tag}>`].join('\n')
