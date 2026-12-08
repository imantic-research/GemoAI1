// Pure helpers for the Archil cloud integration: path safety and wire
// parsing. No Env / runtime dependencies, so unit tests compile this file
// standalone (tests/unit.test.mjs).

export interface WorkspaceFile {
  key: string;
  path: string;
  size: number;
}

/**
 * Session ids and uids arrive from the client; they may only name a segment
 * inside the caller's own workspace subtree. Anything else is rejected.
 */
export const sanitizeSegment = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 80) return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(trimmed)) return null;
  if (trimmed.includes('..')) return null;
  return trimmed;
};

/**
 * Validate a client-supplied path INSIDE a session workspace: relative, no
 * '..' segments, no control characters, bounded length. Returns the cleaned
 * relative path or null.
 */
export const sanitizeRelativePath = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 400) return null;
  if (/[\0\r\n]/.test(trimmed)) return null;
  if (trimmed.startsWith('/')) return null;
  const parts = trimmed.split('/');
  if (parts.some((part) => part === '..' || part === '')) return null;
  return trimmed;
};

/** Relative workspace key on the disk for one chat session (no leading slash). */
export const workspaceKeyFor = (uid: string, sessionId: string): string =>
  `gemo-workspaces/${sanitizeSegment(uid) ?? 'uid'}/${sanitizeSegment(sessionId) ?? 'session'}`;

/** Absolute guest path of that workspace inside a mounted disk (sandbox / exec VMs). */
export const workspaceMountPathFor = (uid: string, sessionId: string): string =>
  `/mnt/archil/${workspaceKeyFor(uid, sessionId)}`;

export const decodeXmlEntities = (value: string): string =>
  value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, '&');

/** Parse one S3 ListObjectsV2 XML body into workspace files under `root`. */
export const parseListV2 = (
  xml: string,
  root: string,
): { files: WorkspaceFile[]; truncated: boolean; nextToken: string | null } => {
  const files: WorkspaceFile[] = [];
  const contents = /<Contents>[\s\S]*?<\/Contents>/g;
  let match: RegExpExecArray | null;
  while ((match = contents.exec(xml)) !== null) {
    const entry = match[0];
    const key = /<Key>([\s\S]*?)<\/Key>/.exec(entry)?.[1];
    const size = /<Size>(\d+)<\/Size>/.exec(entry)?.[1];
    if (!key) continue;
    const decoded = decodeXmlEntities(key);
    if (!decoded.startsWith(root)) continue;
    files.push({
      key: decoded,
      path: decoded.slice(root.length),
      size: size ? Number(size) : 0,
    });
  }
  return {
    files,
    truncated: /<IsTruncated>true<\/IsTruncated>/.test(xml),
    nextToken: (() => {
      const raw = /<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml)?.[1] ?? null;
      return raw === null ? null : decodeXmlEntities(raw);
    })(),
  };
};
