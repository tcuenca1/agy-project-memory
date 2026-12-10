import path from 'node:path';
import { openMemoryDatabase } from '../core/db.js';
import { normalizeWorkspacePath, resolveDbPath, resolveWorkspace } from '../core/paths.js';
import { ProjectMemoryRepository } from '../core/repository.js';
import type { ActivityAction } from '../core/types.js';

export interface PostToolUseHookInput {
  conversationId?: string;
  workspacePaths?: string[];
  cwd?: string;
  error?: string;
  toolCall?: {
    id?: string;
    name?: string;
    args?: Record<string, unknown>;
  };
  hookEventName?: string;
}

const IGNORED_SEGMENTS = new Set(['.gemini', 'node_modules', 'dist', '.git', '.next', 'build', 'coverage']);

function extractFilePath(args?: Record<string, unknown>): string | null {
  if (!args) return null;
  const candidate =
    args.Path ??
    args.path ??
    args.TargetFile ??
    args.targetFile ??
    args.filePath ??
    args.file_path;
  return typeof candidate === 'string' && candidate.trim().length > 0 ? candidate.trim() : null;
}

function toRelativeWorkspaceFile(workspaceRootNormalized: string, rawFilePath: string): string | null {
  const normalizedFile = normalizeWorkspacePath(rawFilePath);
  const prefix = workspaceRootNormalized.endsWith('/')
    ? workspaceRootNormalized
    : `${workspaceRootNormalized}/`;

  if (!normalizedFile.startsWith(prefix)) {
    return null;
  }

  const relative = normalizedFile.slice(prefix.length);
  if (!relative || relative.startsWith('..')) {
    return null;
  }

  const segments = relative.split('/');
  if (segments.some((seg) => IGNORED_SEGMENTS.has(seg))) {
    return null;
  }

  return relative;
}

export function runPostToolUse(
  payload: PostToolUseHookInput,
  options?: { dbPath?: string },
): Record<string, never> {
  if (payload.error) {
    return {};
  }

  const toolName = payload.toolCall?.name?.toLowerCase() ?? '';
  let action: ActivityAction | null = null;
  if (toolName === 'write_file') action = 'write';
  else if (toolName === 'edit_file') action = 'edit';

  if (!action) {
    return {};
  }

  const targetWs = payload.workspacePaths?.find((p) => p.trim().length > 0) || payload.cwd;
  const convId = payload.conversationId?.trim();
  const rawFile = extractFilePath(payload.toolCall?.args);

  if (!targetWs || !convId || !rawFile) {
    return {};
  }

  const resolvedWs = resolveWorkspace(targetWs);
  const absoluteFile = path.isAbsolute(rawFile) ? rawFile : path.resolve(targetWs, rawFile);
  const relativeFile = toRelativeWorkspaceFile(resolvedWs.path, absoluteFile);
  if (!relativeFile) {
    return {};
  }

  const dbPath = options?.dbPath ?? resolveDbPath();
  const db = openMemoryDatabase(dbPath);
  try {
    const repo = new ProjectMemoryRepository(db);
    const workspace = repo.ensureWorkspace(targetWs);
    repo.recordFileActivity({
      workspaceId: workspace.id,
      conversationId: convId,
      filePath: relativeFile,
      action,
    });
    return {};
  } finally {
    db.close();
  }
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function main(): Promise<void> {
  try {
    const raw = await readStdin();
    const payload: PostToolUseHookInput = raw.trim() ? JSON.parse(raw) : {};
    runPostToolUse(payload);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[agy-project-memory] PostToolUse hook error: ${msg}\n`);
  }
  process.stdout.write('{}\n');
}

const isDirectExecution =
  process.argv[1] &&
  (process.argv[1].endsWith('post-tool-use.js') || process.argv[1].endsWith('post-tool-use.ts'));

if (isDirectExecution) {
  void main();
}
