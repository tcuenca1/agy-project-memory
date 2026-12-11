import { openMemoryDatabase } from '../core/db.js';
import { formatSessionStartMessage } from '../core/formatter.js';
import { resolveDbPath, resolveWorkspaceList } from '../core/paths.js';
import { ProjectMemoryRepository } from '../core/repository.js';

export interface SessionStartHookInput {
  conversationId?: string;
  workspacePaths?: string[];
  cwd?: string;
  modelName?: string;
  hookEventName?: string;
}

export interface SessionStartHookOutput {
  injectSteps?: Array<{
    systemMessage: {
      systemMessage: string;
    };
  }>;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function runSessionStart(
  payload: SessionStartHookInput,
  options?: { dbPath?: string; maxChars?: number },
): SessionStartHookOutput {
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
    repo.ensureWorkspace(primaryResolved.path);
    repo.setAdditionalPaths(
      primaryResolved.id,
      secondaryResolved.map((w) => w.path),
    );
    const workspace = repo.getWorkspaceById(primaryResolved.id)!;

    const memories = repo.listMemories(workspace.id, { status: 'active', limit: 30 });
    const tasks = repo.listTasks(workspace.id, { includeDone: false, limit: 20 });
    const handoffs = repo.listHandoffs(workspace.id, 5);
    const recentActivity = repo.listRecentActivity(workspace.id, {
      excludeConversationId: payload.conversationId?.trim(),
      limit: 10,
    });
    const secondaryContexts = repo.getSecondaryWorkspaceContexts(
      secondaryResolved.map((w) => w.id),
    );

    const convId = payload.conversationId?.trim();
    if (convId) {
      repo.upsertConversationSync(convId, workspace.id, workspace.updatedAt);
      for (const sec of secondaryContexts) {
        repo.upsertConversationSync(convId, sec.workspace.id, sec.workspace.updatedAt);
      }
    }

    const message = formatSessionStartMessage(workspace, memories, tasks, handoffs, {
      maxChars: options?.maxChars,
      recentActivity,
      secondaryContexts,
    });

    if (!message.trim()) {
      return {};
    }

    return {
      injectSteps: [
        {
          systemMessage: {
            systemMessage: message,
          },
        },
      ],
    };
  } finally {
    db.close();
  }
}

async function main(): Promise<void> {
  try {
    const raw = await readStdin();
    const payload: SessionStartHookInput = raw.trim() ? JSON.parse(raw) : {};
    const maxCharsEnv = process.env.AGY_MEMORY_MAX_INJECT_CHARS
      ? Number.parseInt(process.env.AGY_MEMORY_MAX_INJECT_CHARS, 10)
      : undefined;

    const output = runSessionStart(payload, {
      maxChars: Number.isFinite(maxCharsEnv) ? maxCharsEnv : undefined,
    });
    process.stdout.write(`${JSON.stringify(output)}\n`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[agy-project-memory] SessionStart hook error: ${msg}\n`);
    // Fail-safe: nunca bloquear el inicio de sesión si falla la lectura de memoria.
    process.stdout.write('{}\n');
  }
}

const isDirectExecution =
  process.argv[1] &&
  (process.argv[1].endsWith('session-start.js') || process.argv[1].endsWith('session-start.ts'));

if (isDirectExecution) {
  void main();
}
