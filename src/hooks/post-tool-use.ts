import { openMemoryDatabase } from '../core/db.js';
import { matchFileToWorkspaces, resolveDbPath, resolveWorkspaceList } from '../core/paths.js';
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

  const allWorkspaces = resolveWorkspaceList(payload.workspacePaths, payload.cwd);
  const convId = payload.conversationId?.trim();
  const rawFile = extractFilePath(payload.toolCall?.args);

  if (allWorkspaces.length === 0 || !convId || !rawFile) {
    return {};
  }

  const matched = matchFileToWorkspaces(rawFile, allWorkspaces, payload.cwd || allWorkspaces[0].path);
  if (!matched) {
    return {};
  }

  const primaryResolved = allWorkspaces[0];
  const secondaryPaths = allWorkspaces.slice(1).map((w) => w.path);

  const dbPath = options?.dbPath ?? resolveDbPath();
  const db = openMemoryDatabase(dbPath);
  try {
    const repo = new ProjectMemoryRepository(db);
    const primaryWs = repo.ensureWorkspace(primaryResolved.path);
    repo.setAdditionalPaths(primaryWs.id, secondaryPaths);

    // Registrar siempre en el workspace principal (con prefijo `[carpeta]/...` si fue en una carpeta secundaria)
    repo.recordFileActivity({
      workspaceId: primaryWs.id,
      conversationId: convId,
      filePath: matched.displayPath,
      action,
    });

    // Si la edición ocurrió en una carpeta secundaria que ya tiene su propia memoria en SQLite,
    // reflejar también la actividad allí para chats abiertos directamente en esa carpeta.
    if (!matched.isPrimary) {
      const existingSecondary = repo.getWorkspaceById(matched.workspace.id);
      if (existingSecondary) {
        repo.recordFileActivity({
          workspaceId: existingSecondary.id,
          conversationId: convId,
          filePath: matched.rawRelativePath,
          action,
        });
      }
    }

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
