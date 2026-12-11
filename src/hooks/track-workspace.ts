import { openMemoryDatabase } from '../core/db.js';
import { formatDeltaUpdateMessage } from '../core/formatter.js';
import { resolveDbPath, resolveWorkspaceList } from '../core/paths.js';
import { ProjectMemoryRepository } from '../core/repository.js';
import type { WorkspaceRecord } from '../core/types.js';

export interface PreInvocationHookInput {
  conversationId?: string;
  workspacePaths?: string[];
  cwd?: string;
  invocationNum?: number;
  hookEventName?: string;
}

export interface PreInvocationHookOutput {
  injectSteps?: Array<{
    systemMessage: {
      systemMessage: string;
    };
  }>;
}

function collectDeltaForWorkspace(
  repo: ProjectMemoryRepository,
  workspace: WorkspaceRecord,
  convId: string,
  maxDeltaChars?: number,
): string | null {
  const lastSyncedAt = repo.getConversationSync(convId, workspace.id);
  if (!lastSyncedAt) {
    repo.upsertConversationSync(convId, workspace.id, workspace.updatedAt);
    return null;
  }

  if (workspace.updatedAt <= lastSyncedAt) {
    return null;
  }

  const delta = repo.getWorkspaceDeltaSince(workspace.id, lastSyncedAt, convId);
  repo.upsertConversationSync(convId, workspace.id, workspace.updatedAt);

  const hasExternalItems =
    delta.memories.length > 0 ||
    delta.tasks.length > 0 ||
    delta.handoffs.length > 0 ||
    delta.recentActivity.length > 0;

  if (!hasExternalItems) {
    const ownActivity = repo.getConversationActivityFiles(workspace.id, convId);
    if (ownActivity.length > 0) {
      return null;
    }
  }

  return formatDeltaUpdateMessage(workspace, delta, maxDeltaChars);
}

/**
 * Hook ligero de `PreInvocation`:
 * 1. Actualiza `last_accessed_at` y `additionalPaths` del workspace principal.
 * 2. Sincronización por delta entre chats paralelos (incluyendo carpetas secundarias vinculadas):
 *    - Si ningún otro chat modificó la memoria desde el último turno -> `{}` (0 tokens).
 *    - Si el workspace principal o alguna carpeta secundaria existente avanzó -> inyecta solo el delta.
 */
export function runTrackWorkspace(
  payload: PreInvocationHookInput,
  options?: { dbPath?: string; maxDeltaChars?: number },
): PreInvocationHookOutput {
  const allWorkspaces = resolveWorkspaceList(payload.workspacePaths, payload.cwd);
  if (allWorkspaces.length === 0) {
    return {};
  }

  const primaryResolved = allWorkspaces[0];
  const secondaryResolved = allWorkspaces.slice(1);

  const dbPath = options?.dbPath ?? resolveDbPath();
  const db = openMemoryDatabase(dbPath);
  try {
    const repo = new ProjectMemoryRepository(db);
    const currentMostRecent = repo.getMostRecentWorkspace();
    const primaryWs =
      !currentMostRecent || currentMostRecent.id !== primaryResolved.id
        ? repo.ensureWorkspace(primaryResolved.path)
        : currentMostRecent;

    repo.setAdditionalPaths(
      primaryWs.id,
      secondaryResolved.map((w) => w.path),
    );

    const convId = payload.conversationId?.trim();
    if (!convId) {
      return {};
    }

    const deltaBlocks: string[] = [];

    const primaryDelta = collectDeltaForWorkspace(repo, primaryWs, convId, options?.maxDeltaChars);
    if (primaryDelta) {
      deltaBlocks.push(primaryDelta);
    }

    // Revisar también deltas en carpetas secundarias que ya tengan memoria propia en SQLite
    for (const secResolved of secondaryResolved) {
      const secWs = repo.getWorkspaceById(secResolved.id);
      if (!secWs) continue;
      const secDelta = collectDeltaForWorkspace(repo, secWs, convId, 800);
      if (secDelta) {
        deltaBlocks.push(secDelta);
      }
    }

    if (deltaBlocks.length === 0) {
      return {};
    }

    return {
      injectSteps: [
        {
          systemMessage: {
            systemMessage: deltaBlocks.join('\n\n'),
          },
        },
      ],
    };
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
    const payload: PreInvocationHookInput = raw.trim() ? JSON.parse(raw) : {};
    const output = runTrackWorkspace(payload);
    process.stdout.write(`${JSON.stringify(output)}\n`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[agy-project-memory] PreInvocation track-workspace error: ${msg}\n`);
    process.stdout.write('{}\n');
  }
}

const isDirectExecution =
  process.argv[1] &&
  (process.argv[1].endsWith('track-workspace.js') || process.argv[1].endsWith('track-workspace.ts'));

if (isDirectExecution) {
  void main();
}
