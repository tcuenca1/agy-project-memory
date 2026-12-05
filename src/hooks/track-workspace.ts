import { openMemoryDatabase } from '../core/db.js';
import { resolveDbPath, resolveWorkspace } from '../core/paths.js';
import { ProjectMemoryRepository } from '../core/repository.js';

export interface PreInvocationHookInput {
  conversationId?: string;
  workspacePaths?: string[];
  cwd?: string;
  invocationNum?: number;
  hookEventName?: string;
}

/**
 * Hook ligero de `PreInvocation` (cero tokens inyectados):
 * actualiza `last_accessed_at` únicamente cuando el usuario cambia a otro workspace,
 * garantizando que el panel lateral (`aux_pane`) siempre muestre el proyecto activo
 * aunque el chat ya estuviera abierto de antes.
 */
export function runTrackWorkspace(
  payload: PreInvocationHookInput,
  options?: { dbPath?: string },
): Record<string, never> {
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
    if (!currentMostRecent || currentMostRecent.id !== resolved.id) {
      repo.ensureWorkspace(targetPath);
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
    const payload: PreInvocationHookInput = raw.trim() ? JSON.parse(raw) : {};
    runTrackWorkspace(payload);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[agy-project-memory] PreInvocation track-workspace error: ${msg}\n`);
  }
  process.stdout.write('{}\n');
}

const isDirectExecution =
  process.argv[1] &&
  (process.argv[1].endsWith('track-workspace.js') || process.argv[1].endsWith('track-workspace.ts'));

if (isDirectExecution) {
  void main();
}
