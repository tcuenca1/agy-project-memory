import { openMemoryDatabase } from '../core/db.js';
import { formatDeltaUpdateMessage } from '../core/formatter.js';
import { resolveDbPath, resolveWorkspace } from '../core/paths.js';
import { ProjectMemoryRepository } from '../core/repository.js';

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

/**
 * Hook ligero de `PreInvocation`:
 * 1. Actualiza `last_accessed_at` cuando el usuario cambia a otro workspace (para el panel lateral).
 * 2. Sincronización por delta entre chats paralelos:
 *    - Si ningún otro chat modificó la memoria desde el último turno de esta conversación -> `{}` (0 tokens).
 *    - Si `workspaces.updated_at` avanzó -> inyecta un bloque delta compacto solo con lo nuevo.
 */
export function runTrackWorkspace(
  payload: PreInvocationHookInput,
  options?: { dbPath?: string; maxDeltaChars?: number },
): PreInvocationHookOutput {
  const targetPath = payload.workspacePaths?.find((p) => p.trim().length > 0) || payload.cwd;
  if (!targetPath) {
    return {};
  }

  const resolved = resolveWorkspace(targetPath);
  const dbPath = options?.dbPath ?? resolveDbPath();
  const db = openMemoryDatabase(dbPath);
  try {
    const repo = new ProjectMemoryRepository(db);
    const currentMostRecent = repo.getMostRecentWorkspace();
    const workspace =
      !currentMostRecent || currentMostRecent.id !== resolved.id
        ? repo.ensureWorkspace(targetPath)
        : currentMostRecent;

    const convId = payload.conversationId?.trim();
    if (!convId) {
      return {};
    }

    const lastSyncedAt = repo.getConversationSync(convId, workspace.id);
    if (!lastSyncedAt) {
      // Primera vez que este chat pasa por PreInvocation (ej. chat previo al plugin):
      // registrar marca de sincronización para recibir deltas a partir de aquí sin duplicar SessionStart.
      repo.upsertConversationSync(convId, workspace.id, workspace.updatedAt);
      return {};
    }

    if (workspace.updatedAt <= lastSyncedAt) {
      return {};
    }

    const delta = repo.getWorkspaceDeltaSince(workspace.id, lastSyncedAt, convId);
    repo.upsertConversationSync(convId, workspace.id, workspace.updatedAt);

    // Evitar eco propio: si el único cambio en este intervalo fue actividad registrada
    // por esta misma conversación (sin recuerdos, tareas, handoffs ni actividad de otros chats),
    // no inyectar nada.
    const hasExternalItems =
      delta.memories.length > 0 ||
      delta.tasks.length > 0 ||
      delta.handoffs.length > 0 ||
      delta.recentActivity.length > 0;

    if (!hasExternalItems) {
      const ownActivity = repo.getConversationActivityFiles(workspace.id, convId);
      if (ownActivity.length > 0) {
        return {};
      }
    }

    const deltaMessage = formatDeltaUpdateMessage(workspace, delta, options?.maxDeltaChars);

    return {
      injectSteps: [
        {
          systemMessage: {
            systemMessage: deltaMessage,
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
