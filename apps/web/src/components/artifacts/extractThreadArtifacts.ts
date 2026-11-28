import {
  parseFileUrlHref,
  resolvePathLinkTarget,
  splitFilePathPosition,
} from "@t3tools/shared/fileLinks";
import {
  absoluteFilePathMatches,
  extractInlineCodeSpans,
  extractMarkdownLinkHrefs,
  inlineCodeFilePathCandidate,
  parseMarkdownFileLink,
  safeDecodeURIComponent,
} from "@t3tools/shared/markdownLinks";
import {
  fileBasename,
  isAbsolutePath,
  isNetworkPath,
  isUncPath,
  isWindowsAbsolutePath,
  normalizeProjectPathForComparison,
  stripSlashPrefixedWindowsDrive,
  workspaceRelativeFilePath,
} from "@t3tools/shared/path";

export type ArtifactFileKind = "image" | "web" | "document" | "package" | "file";

export interface ArtifactTurnItemInput {
  readonly id?: string | undefined;
  readonly runId?: string | null | undefined;
  readonly type: string;
  readonly text?: string | undefined;
  readonly messageId?: string | undefined;
  readonly fileName?: string | undefined;
  readonly additions?: number | undefined;
  readonly deletions?: number | undefined;
  readonly changes?:
    | ReadonlyArray<{
        readonly path?: string | undefined;
        readonly fileName?: string | undefined;
      }>
    | undefined;
  readonly files?:
    | ReadonlyArray<{
        readonly path: string;
        readonly kind?: string | undefined;
        readonly additions?: number | undefined;
        readonly deletions?: number | undefined;
      }>
    | undefined;
}

export interface ArtifactCheckpointInput {
  readonly runId?: string | undefined;
  readonly checkpointTurnCount?: number | undefined;
  readonly files: ReadonlyArray<{
    readonly path: string;
    readonly kind?: string | undefined;
    readonly additions?: number | undefined;
    readonly deletions?: number | undefined;
  }>;
}

export interface ArtifactExtractionLimits {
  readonly maxChangedFiles?: number;
  readonly maxGeneratedFiles?: number;
  readonly maxExternalLinks?: number;
  readonly maxTurnSummaries?: number;
}

export interface ExtractThreadArtifactsInput {
  readonly turnItems: ReadonlyArray<ArtifactTurnItemInput>;
  readonly checkpoints?: ReadonlyArray<ArtifactCheckpointInput>;
  readonly workspaceRoot?: string | null;
  readonly limits?: ArtifactExtractionLimits;
}

export interface ChangedFileArtifact {
  readonly id: string;
  readonly path: string;
  readonly fullPath: string;
  readonly relativePath: string | null;
  readonly fileName: string;
  readonly directory: string;
  readonly kind: string;
  readonly additions: number;
  readonly deletions: number;
  readonly runId: string | null;
}

export interface GeneratedFileArtifact {
  readonly id: string;
  readonly path: string;
  readonly fullPath: string;
  readonly relativePath: string | null;
  readonly fileName: string;
  readonly directory: string;
  readonly kind: ArtifactFileKind;
  readonly line?: number;
  readonly source: "markdown-link" | "inline-code" | "plain-path";
  readonly messageId: string | null;
  readonly runId: string | null;
}

export interface ExternalLinkArtifact {
  readonly id: string;
  readonly url: string;
  readonly label: string | null;
  readonly host: string;
  readonly messageId: string | null;
  readonly runId: string | null;
}

export interface TurnSummaryArtifact {
  readonly id: string;
  readonly messageId: string;
  readonly runId: string | null;
  readonly turnNumber: number;
  readonly summary: string;
  readonly quote: string;
}

export interface ThreadArtifactsResult {
  readonly changedFiles: ReadonlyArray<ChangedFileArtifact>;
  readonly generatedFiles: ReadonlyArray<GeneratedFileArtifact>;
  readonly externalLinks: ReadonlyArray<ExternalLinkArtifact>;
  readonly turnSummaries: ReadonlyArray<TurnSummaryArtifact>;
  readonly totalCount: number;
  readonly truncated: {
    readonly changedFiles: boolean;
    readonly generatedFiles: boolean;
    readonly externalLinks: boolean;
    readonly turnSummaries: boolean;
  };
}

const DEFAULT_LIMITS = {
  maxChangedFiles: 80,
  maxGeneratedFiles: 60,
  maxExternalLinks: 50,
  maxTurnSummaries: 30,
} as const;

const MAX_SAFE_PATH_LENGTH = 512;
const MAX_SUMMARY_LENGTH = 200;
const MAX_QUOTE_LENGTH = 120;

const IMAGE_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".svg",
  ".bmp",
  ".ico",
  ".avif",
]);
const WEB_EXTENSIONS = new Set([".html", ".htm"]);
const DOCUMENT_EXTENSIONS = new Set([
  ".md",
  ".mdx",
  ".pdf",
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
  ".csv",
  ".txt",
  ".rtf",
  ".ppt",
  ".pptx",
]);
const PACKAGE_EXTENSIONS = new Set([
  ".apk",
  ".aab",
  ".exe",
  ".msi",
  ".dmg",
  ".pkg",
  ".zip",
  ".tar",
  ".gz",
  ".tgz",
  ".7z",
  ".whl",
  ".deb",
  ".rpm",
  ".appimage",
  ".vsix",
]);

const IGNORED_PATH_SEGMENT_PATTERN = /(?:^|[\\/])(?:node_modules|\.git)(?:[\\/]|$)/i;
const FENCED_CODE_BLOCK_PATTERN = /```[\s\S]*?(?:```|$)/g;
const MARKDOWN_LINK_PATTERN = /!?\[([^\]\r\n]*)\]\(([^)\r\n]+)\)/g;
const BARE_URL_PATTERN = /(?:^|[\s([<"'])(https?:\/\/[^\s<>()[\]"'`]+)/gi;
const PLAIN_WINDOWS_PATH_PATTERN =
  /(?:^|[\s([<"'：:，,、；;（【])([A-Za-z]:\\[^\s<>"'`|*?（）【】，,。；;：:]+(?:\.[A-Za-z0-9_-]+)(?::\d+(?::\d+|-\d+)?)?)/g;
const PLAIN_FILE_URL_PATTERN =
  /(?:^|[\s([<"'：:，,、；;（【])(file:\/\/\/[^\s<>"'`）)】】，,。；;]+)/gi;
const WINDOWS_FILE_EXT_PATTERN = /\.([A-Za-z0-9_-]+)$/;
const TRAILING_URL_PUNCTUATION = /[.,;:!?。，；：！？）)】\]]+$/;
const TRAILING_PATH_PUNCTUATION = /[.,;:!?。，；：！？）)】\]]+$/;

function stripFencedCodeBlocks(markdown: string): string {
  return markdown.replace(FENCED_CODE_BLOCK_PATTERN, "\n");
}

function fileExtensionLower(filePath: string): string {
  const base = fileBasename(filePath);
  const match = WINDOWS_FILE_EXT_PATTERN.exec(base);
  return match ? `.${match[1]!.toLowerCase()}` : "";
}

function classifyArtifactFileKind(filePath: string): ArtifactFileKind {
  const ext = fileExtensionLower(filePath);
  if (IMAGE_EXTENSIONS.has(ext)) return "image";
  if (WEB_EXTENSIONS.has(ext)) return "web";
  if (DOCUMENT_EXTENSIONS.has(ext)) return "document";
  if (PACKAGE_EXTENSIONS.has(ext)) return "package";
  return "file";
}

function isSafeNonNoiseFilePath(filePath: string): boolean {
  const trimmed = filePath.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_SAFE_PATH_LENGTH) return false;
  if (trimmed.includes("\0") || /[\r\n\t]/.test(trimmed)) return false;
  if (isNetworkPath(trimmed) || isUncPath(trimmed)) return false;
  if (IGNORED_PATH_SEGMENT_PATTERN.test(trimmed)) return false;
  if (/[\\/]$/.test(trimmed)) return false;
  return true;
}

function parentDirectoryOf(displayPath: string): string {
  const trimmed = displayPath.replace(/[\\/]+$/, "");
  const sepIndex = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return sepIndex > 0 ? trimmed.slice(0, sepIndex) : "";
}

function normalizeResolvedFile(
  rawInput: string,
  workspaceRoot: string | null | undefined,
): {
  readonly canonicalKey: string;
  readonly fullPath: string;
  readonly relativePath: string | null;
  readonly displayPath: string;
  readonly fileName: string;
  readonly directory: string;
  readonly line?: number;
} | null {
  const trimmed = rawInput.trim().replace(TRAILING_PATH_PUNCTUATION, "");
  if (trimmed.length === 0 || trimmed.length > MAX_SAFE_PATH_LENGTH * 2) return null;

  let decodedPath: string;
  let line: number | undefined;

  if (/^file:/i.test(trimmed)) {
    const parsedFileUrl = parseFileUrlHref(trimmed);
    if (!parsedFileUrl) return null;
    const rawDecoded = stripSlashPrefixedWindowsDrive(safeDecodeURIComponent(parsedFileUrl.path));
    if (!isSafeNonNoiseFilePath(rawDecoded)) return null;
    const pos = splitFilePathPosition(rawDecoded, safeDecodeURIComponent(parsedFileUrl.hash));
    decodedPath = pos.path;
    line = pos.line;
  } else {
    const hashIndex = trimmed.indexOf("#");
    const pathPart = hashIndex >= 0 ? trimmed.slice(0, hashIndex) : trimmed;
    const hashPart = hashIndex >= 0 ? trimmed.slice(hashIndex) : "";
    const pos = splitFilePathPosition(
      stripSlashPrefixedWindowsDrive(safeDecodeURIComponent(pathPart)),
      safeDecodeURIComponent(hashPart),
    );
    decodedPath = pos.path;
    line = pos.line;
  }

  if (!isSafeNonNoiseFilePath(decodedPath)) return null;

  let fullPath: string;
  if (
    isAbsolutePath(decodedPath) ||
    decodedPath.startsWith("~/") ||
    decodedPath.startsWith("~\\")
  ) {
    fullPath = decodedPath;
  } else if (workspaceRoot) {
    fullPath = splitFilePathPosition(resolvePathLinkTarget(decodedPath, workspaceRoot)).path;
  } else {
    fullPath = decodedPath;
  }

  if (!isSafeNonNoiseFilePath(fullPath)) return null;

  const fileName = fileBasename(fullPath);
  if (!fileName || fileName === "." || fileName === "..") return null;

  const relativePath = workspaceRelativeFilePath(fullPath, workspaceRoot);
  if (relativePath === ".") return null;
  if (relativePath && IGNORED_PATH_SEGMENT_PATTERN.test(relativePath)) return null;

  const displayPath = relativePath ?? fullPath;
  const canonicalKey = normalizeProjectPathForComparison(fullPath);

  return {
    canonicalKey,
    fullPath,
    relativePath,
    displayPath,
    fileName,
    directory: parentDirectoryOf(displayPath),
    ...(line !== undefined ? { line } : {}),
  };
}

function isLikelyGeneratedFilePath(filePath: string, fromMarkdownLink: boolean): boolean {
  const ext = fileExtensionLower(filePath);
  if (!ext) return false;
  if (classifyArtifactFileKind(filePath) !== "file") return true;
  // For plain source files, only include if explicitly linked or absolute path.
  return fromMarkdownLink && (isAbsolutePath(filePath) || filePath.includes("/"));
}

function isLocalhostOrLoopbackHost(hostname: string): boolean {
  const lowered = hostname.toLowerCase();
  return (
    lowered === "localhost" ||
    lowered === "127.0.0.1" ||
    lowered === "0.0.0.0" ||
    lowered === "::1" ||
    lowered === "[::1]" ||
    lowered.endsWith(".local") ||
    lowered.endsWith(".localhost")
  );
}

function normalizeExternalUrl(rawUrl: string): {
  readonly canonicalKey: string;
  readonly url: string;
  readonly host: string;
} | null {
  const cleaned = rawUrl.trim().replace(TRAILING_URL_PUNCTUATION, "");
  if (!/^https?:\/\//i.test(cleaned)) return null;
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!parsed.hostname || isLocalhostOrLoopbackHost(parsed.hostname)) return null;
    const normalizedHref =
      parsed.pathname === "/" && !parsed.search && !parsed.hash ? `${parsed.origin}` : parsed.href;
    return {
      canonicalKey: normalizedHref.toLowerCase(),
      url: normalizedHref,
      host: parsed.hostname,
    };
  } catch {
    return null;
  }
}

function cleanMarkdownLineForSummary(rawLine: string): string {
  return rawLine
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/, "")
    .replace(/^>\s?/, "")
    .replace(/^[-*+]\s+/, "")
    .replace(/^\d+\.\s+/, "")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/_([^_]+)_/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function extractSummaryFromAssistantText(
  text: string,
): { readonly summary: string; readonly quote: string } | null {
  const withoutFences = stripFencedCodeBlocks(text);
  const lines = withoutFences.split(/\r?\n/);

  for (const rawLine of lines) {
    const trimmedRaw = rawLine.trim();
    if (!trimmedRaw || /^[-*_]{3,}$/.test(trimmedRaw)) continue;
    const cleaned = cleanMarkdownLineForSummary(trimmedRaw);
    if (cleaned.length < 4) continue;
    const summary =
      cleaned.length > MAX_SUMMARY_LENGTH
        ? `${cleaned.slice(0, MAX_SUMMARY_LENGTH - 1).trimEnd()}…`
        : cleaned;
    const quote =
      cleaned.length > MAX_QUOTE_LENGTH ? cleaned.slice(0, MAX_QUOTE_LENGTH).trimEnd() : cleaned;
    return { summary, quote };
  }
  return null;
}

function capList<T>(
  items: readonly T[],
  limit: number,
): { readonly items: readonly T[]; readonly truncated: boolean } {
  const safeLimit = Math.max(0, limit);
  if (items.length <= safeLimit) {
    return { items, truncated: false };
  }
  return { items: items.slice(0, safeLimit), truncated: true };
}

export function extractThreadArtifacts(input: ExtractThreadArtifactsInput): ThreadArtifactsResult {
  const limits = {
    maxChangedFiles: input.limits?.maxChangedFiles ?? DEFAULT_LIMITS.maxChangedFiles,
    maxGeneratedFiles: input.limits?.maxGeneratedFiles ?? DEFAULT_LIMITS.maxGeneratedFiles,
    maxExternalLinks: input.limits?.maxExternalLinks ?? DEFAULT_LIMITS.maxExternalLinks,
    maxTurnSummaries: input.limits?.maxTurnSummaries ?? DEFAULT_LIMITS.maxTurnSummaries,
  };
  const workspaceRoot = input.workspaceRoot ?? null;

  // 1. Changed files from checkpoints + file_change/checkpoint turn items (most recently touched first).
  const changedByKey = new Map<string, ChangedFileArtifact>();
  const recordChangedFile = (
    rawPath: string,
    kind: string,
    additions: number,
    deletions: number,
    runId: string | null,
  ) => {
    const normalized = normalizeResolvedFile(rawPath, workspaceRoot);
    if (!normalized) return;
    const existing = changedByKey.get(normalized.canonicalKey);
    if (existing) {
      changedByKey.delete(normalized.canonicalKey);
      changedByKey.set(normalized.canonicalKey, {
        ...existing,
        kind: kind || existing.kind,
        additions: existing.additions + Math.max(0, additions),
        deletions: existing.deletions + Math.max(0, deletions),
        runId: runId ?? existing.runId,
      });
      return;
    }
    changedByKey.set(normalized.canonicalKey, {
      id: `changed:${normalized.canonicalKey}`,
      path: normalized.displayPath,
      fullPath: normalized.fullPath,
      relativePath: normalized.relativePath,
      fileName: normalized.fileName,
      directory: normalized.directory,
      kind: kind || "modified",
      additions: Math.max(0, additions),
      deletions: Math.max(0, deletions),
      runId,
    });
  };

  const seenCheckpointRuns = new Set<string>();
  const seenFileChangeKeys = new Set<string>();

  for (const checkpoint of input.checkpoints ?? []) {
    if (checkpoint.runId) {
      seenCheckpointRuns.add(checkpoint.runId);
    }
    for (const file of checkpoint.files) {
      const normalized = normalizeResolvedFile(file.path, workspaceRoot);
      if (normalized && checkpoint.runId) {
        seenFileChangeKeys.add(`${checkpoint.runId}:${normalized.canonicalKey}`);
      }
      recordChangedFile(
        file.path,
        file.kind ?? "modified",
        file.additions ?? 0,
        file.deletions ?? 0,
        checkpoint.runId ?? null,
      );
    }
  }

  for (const item of input.turnItems) {
    if (item.type === "checkpoint" && Array.isArray(item.files)) {
      if (item.runId && seenCheckpointRuns.has(item.runId)) {
        continue;
      }
      if (item.runId) {
        seenCheckpointRuns.add(item.runId);
      }
      for (const file of item.files) {
        const normalized = normalizeResolvedFile(file.path, workspaceRoot);
        if (normalized && item.runId) {
          seenFileChangeKeys.add(`${item.runId}:${normalized.canonicalKey}`);
        }
        recordChangedFile(
          file.path,
          file.kind ?? "modified",
          file.additions ?? 0,
          file.deletions ?? 0,
          item.runId ?? null,
        );
      }
    } else if (item.type === "file_change") {
      if (typeof item.fileName === "string" && item.fileName.trim().length > 0) {
        const normalized = normalizeResolvedFile(item.fileName, workspaceRoot);
        const dedupKey =
          normalized && item.runId ? `${item.runId}:${normalized.canonicalKey}` : null;
        if (!dedupKey || !seenFileChangeKeys.has(dedupKey)) {
          recordChangedFile(
            item.fileName,
            "modified",
            item.additions ?? 0,
            item.deletions ?? 0,
            item.runId ?? null,
          );
        }
      }
      if (Array.isArray(item.changes)) {
        for (const change of item.changes) {
          const pathValue = change.path ?? change.fileName;
          if (typeof pathValue === "string" && pathValue.trim().length > 0) {
            const normalized = normalizeResolvedFile(pathValue, workspaceRoot);
            const dedupKey =
              normalized && item.runId ? `${item.runId}:${normalized.canonicalKey}` : null;
            if (!dedupKey || !seenFileChangeKeys.has(dedupKey)) {
              recordChangedFile(pathValue, "modified", 0, 0, item.runId ?? null);
            }
          }
        }
      }
    }
  }

  // 2. Generated files, external links, and per-turn summaries from assistant messages.
  const generatedByKey = new Map<string, GeneratedFileArtifact>();
  const linksByKey = new Map<string, ExternalLinkArtifact>();
  const summaryByTurnKey = new Map<string, TurnSummaryArtifact>();
  let nextTurnNumber = 0;

  const recordGeneratedFile = (
    rawPath: string,
    source: GeneratedFileArtifact["source"],
    messageId: string | null,
    runId: string | null,
  ) => {
    const normalized = normalizeResolvedFile(rawPath, workspaceRoot);
    if (!normalized) return;
    const fromMarkdownLink = source === "markdown-link";
    if (!isLikelyGeneratedFilePath(normalized.fullPath, fromMarkdownLink)) return;

    const kind = classifyArtifactFileKind(normalized.fullPath);
    // Avoid duplicating plain source files that are already tracked in changedFiles.
    if (kind === "file" && changedByKey.has(normalized.canonicalKey)) return;

    generatedByKey.delete(normalized.canonicalKey);
    generatedByKey.set(normalized.canonicalKey, {
      id: `generated:${normalized.canonicalKey}`,
      path: normalized.displayPath,
      fullPath: normalized.fullPath,
      relativePath: normalized.relativePath,
      fileName: normalized.fileName,
      directory: normalized.directory,
      kind,
      ...(normalized.line !== undefined ? { line: normalized.line } : {}),
      source,
      messageId,
      runId,
    });
  };

  const recordExternalLink = (
    rawUrl: string,
    label: string | null,
    messageId: string | null,
    runId: string | null,
  ) => {
    const normalized = normalizeExternalUrl(rawUrl);
    if (!normalized) return;
    const trimmedLabel = label?.trim() || null;
    const existing = linksByKey.get(normalized.canonicalKey);
    linksByKey.delete(normalized.canonicalKey);
    linksByKey.set(normalized.canonicalKey, {
      id: `link:${normalized.canonicalKey}`,
      url: normalized.url,
      label: trimmedLabel ?? existing?.label ?? null,
      host: normalized.host,
      messageId,
      runId,
    });
  };

  for (const item of input.turnItems) {
    if (item.type !== "assistant_message") continue;
    const text = typeof item.text === "string" ? item.text : "";
    if (!text.trim()) continue;

    const messageId = item.messageId ?? item.id ?? null;
    const runId = item.runId ?? null;
    const prose = stripFencedCodeBlocks(text);

    // 2a. Markdown links with labels (captures both external URLs with labels and local file links).
    for (const match of prose.matchAll(MARKDOWN_LINK_PATTERN)) {
      const label = match[1]?.trim() || null;
      const rawHref = match[2]?.trim() ?? "";
      if (!rawHref) continue;
      if (/^https?:\/\//i.test(rawHref)) {
        recordExternalLink(rawHref, label, messageId, runId);
      } else if (/^file:/i.test(rawHref) || parseMarkdownFileLink(rawHref) !== null) {
        recordGeneratedFile(rawHref, "markdown-link", messageId, runId);
      }
    }

    // Also scan with shared parser for nested-bracket markdown links.
    for (const href of extractMarkdownLinkHrefs(prose)) {
      if (/^https?:\/\//i.test(href)) {
        recordExternalLink(href, null, messageId, runId);
      } else if (/^file:/i.test(href) || parseMarkdownFileLink(href) !== null) {
        recordGeneratedFile(href, "markdown-link", messageId, runId);
      }
    }

    // 2b. Inline code spans (handles Chinese Windows paths & workspace relative file paths).
    for (const span of extractInlineCodeSpans(text)) {
      if (/^https?:\/\//i.test(span)) {
        recordExternalLink(span, null, messageId, runId);
        continue;
      }
      if (/^file:/i.test(span)) {
        recordGeneratedFile(span, "inline-code", messageId, runId);
        continue;
      }
      if (isWindowsAbsolutePath(span) && !isNetworkPath(span)) {
        recordGeneratedFile(span, "inline-code", messageId, runId);
        continue;
      }
      const candidate = inlineCodeFilePathCandidate(span);
      if (candidate) {
        recordGeneratedFile(candidate, "inline-code", messageId, runId);
      }
    }

    // 2c. Plain Windows paths, file:/// URLs, and POSIX absolute paths in prose.
    for (const match of prose.matchAll(PLAIN_FILE_URL_PATTERN)) {
      const rawHref = match[1];
      if (rawHref) recordGeneratedFile(rawHref, "plain-path", messageId, runId);
    }
    for (const match of prose.matchAll(PLAIN_WINDOWS_PATH_PATTERN)) {
      const rawPath = match[1];
      if (rawPath) recordGeneratedFile(rawPath, "plain-path", messageId, runId);
    }
    for (const match of absoluteFilePathMatches(prose)) {
      recordGeneratedFile(match.path, "plain-path", messageId, runId);
    }

    // 2d. Bare external HTTP(S) URLs in prose.
    for (const match of prose.matchAll(BARE_URL_PATTERN)) {
      const rawUrl = match[1];
      if (rawUrl) recordExternalLink(rawUrl, null, messageId, runId);
    }

    // 2e. Per-turn conclusion summary (latest non-empty answer per runId).
    const extractedSummary = extractSummaryFromAssistantText(text);
    if (extractedSummary && messageId) {
      const turnKey = runId ? `run:${runId}` : `msg:${messageId}`;
      const existing = summaryByTurnKey.get(turnKey);
      const turnNumber = existing ? existing.turnNumber : (nextTurnNumber += 1);
      summaryByTurnKey.delete(turnKey);
      summaryByTurnKey.set(turnKey, {
        id: `summary:${turnKey}`,
        messageId,
        runId,
        turnNumber,
        summary: extractedSummary.summary,
        quote: extractedSummary.quote,
      });
    }
  }

  // Reverse maps so newest / most recently referenced items appear first.
  const changedCapped = capList([...changedByKey.values()].reverse(), limits.maxChangedFiles);
  const generatedCapped = capList([...generatedByKey.values()].reverse(), limits.maxGeneratedFiles);
  const linksCapped = capList([...linksByKey.values()].reverse(), limits.maxExternalLinks);
  const summariesCapped = capList(
    [...summaryByTurnKey.values()].reverse(),
    limits.maxTurnSummaries,
  );

  const totalCount =
    changedCapped.items.length +
    generatedCapped.items.length +
    linksCapped.items.length +
    summariesCapped.items.length;

  return {
    changedFiles: changedCapped.items,
    generatedFiles: generatedCapped.items,
    externalLinks: linksCapped.items,
    turnSummaries: summariesCapped.items,
    totalCount,
    truncated: {
      changedFiles: changedCapped.truncated,
      generatedFiles: generatedCapped.truncated,
      externalLinks: linksCapped.truncated,
      turnSummaries: summariesCapped.truncated,
    },
  };
}
