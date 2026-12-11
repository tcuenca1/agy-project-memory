import { openMemoryDatabase } from '../core/db.js';
import { resolveDbPath, resolveWorkspaceList } from '../core/paths.js';
import { ProjectMemoryRepository } from '../core/repository.js';

export interface StopHookInput {
  conversationId?: string;
  workspacePaths?: string[];
  cwd?: string;
  terminationReason?: string;
  continuationActive?: boolean;
  error?: string;
  hookEventName?: string;
}

export interface StopHookOutput {
  decision?: 'continue';
  reason?: string;
}

function getMinFilesThreshold(override?: number): number {
  if (override !== undefined) return override;
  const enabledFlag = process.env.AGY_MEMORY_AUTO_HANDOFF?.trim().toLowerCase();
  if (enabledFlag === 'false' || enabledFlag === '0' || enabledFlag === 'off') {
    return 0;
  }
  const envVal = process.env.AGY_MEMORY_AUTO_HANDOFF_MIN_FILES?.trim();
  if (envVal) {
    const parsed = Number.parseInt(envVal, 10);
    if (Number.isFinite(parsed)) {
      return Math.max(0, parsed);
    }
  }
  return 2;
}

/**
 * Hook selectivo de `Stop`:
 * Si la conversación termina normalmente tras editar >= N archivos (default 2) sin haber
 * registrado un `log_session_handoff`, pide una sola vez un resumen breve de 2 líneas.
 * Siempre revisa `continuationActive` para evitar bucles.
 */
export function runStopHook(
  payload: StopHookInput,
  options?: { dbPath?: string; minFiles?: number },
): StopHookOutput {
  const minFiles = getMinFilesThreshold(options?.minFiles);
  if (minFiles <= 0) {
    return {};
  }

  if (payload.continuationActive) {
    return {};
  }

  if (payload.terminationReason && payload.terminationReason !== 'NO_TOOL_CALL') {
    return {};
  }

  if (payload.error) {
    return {};
  }

  const allWorkspaces = resolveWorkspaceList(payload.workspacePaths, payload.cwd);
  const convId = payload.conversationId?.trim();
  if (allWorkspaces.length === 0 || !convId) {
    return {};
  }

  const dbPath = options?.dbPath ?? resolveDbPath();
  const db = openMemoryDatabase(dbPath);
  try {
    const repo = new ProjectMemoryRepository(db);
    const workspace = repo.getWorkspaceById(allWorkspaces[0].id);
    if (!workspace) {
      return {};
    }

    const editedFiles = repo.getConversationActivityFiles(workspace.id, convId);
    if (editedFiles.length < minFiles) {
      return {};
    }

    const shown = editedFiles.slice(0, 6).join(', ');
    const extra = editedFiles.length > 6 ? ` (+${editedFiles.length - 6} más)` : '';

    return {
      decision: 'continue',
      reason: `Editaste ${editedFiles.length} archivo(s) en este proyecto (${shown}${extra}) sin registrar una entrega en la memoria compartida. Llama una sola vez a \`log_session_handoff\` pasando \`workspace_path: "${workspace.path}"\` y \`conversation_id: "${convId}"\` con un resumen conciso de 2 líneas sobre qué cambió y los próximos pasos para que los demás chats se enteren.`,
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
    const payload: StopHookInput = raw.trim() ? JSON.parse(raw) : {};
    const output = runStopHook(payload);
    process.stdout.write(`${JSON.stringify(output)}\n`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[agy-project-memory] Stop hook error: ${msg}\n`);
    process.stdout.write('{}\n');
  }
}

const isDirectExecution =
  process.argv[1] &&
  (process.argv[1].endsWith('stop.js') || process.argv[1].endsWith('stop.ts'));

if (isDirectExecution) {
  void main();
}
