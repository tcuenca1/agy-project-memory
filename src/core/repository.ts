import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { resolveWorkspace } from './paths.js';
import type {
  ActivityAction,
  CompactMemoryOptions,
  CompactMemoryResult,
  MemoryKind,
  MemoryRecord,
  MemoryStatus,
  ProjectDashboard,
  RecentActivityRecord,
  SearchHit,
  SecondaryWorkspaceContext,
  SessionHandoffRecord,
  TaskPriority,
  TaskRecord,
  TaskStatus,
  WorkspaceRecord,
  WorkspaceStats,
} from './types.js';

function nowIso(): string {
  return new Date().toISOString();
}

function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

function parseJsonArray(raw: unknown): string[] {
  if (typeof raw !== 'string') return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function sanitizeTags(items?: string[]): string[] {
  if (!items) return [];
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const item of items) {
    const trimmed = item.trim();
    if (trimmed && !seen.has(trimmed.toLowerCase())) {
      seen.add(trimmed.toLowerCase());
      clean.push(trimmed);
    }
  }
  return clean;
}

/**
 * Construye una expresión MATCH segura para FTS5 a partir de texto libre.
 * Evita errores de sintaxis con caracteres especiales (como C++, rutas o guiones)
 * y habilita búsqueda por prefijo en términos alfanuméricos.
 */
export function buildFtsQuery(rawQuery: string): string | null {
  const trimmed = rawQuery.trim();
  if (!trimmed) return null;

  const tokens = trimmed
    .split(/\s+/)
    .map((t) => t.replace(/["'()*^:]/g, '').trim())
    .filter((t) => t.length > 0);

  if (tokens.length === 0) return null;

  return tokens
    .map((token) => {
      const escaped = token.replace(/"/g, '""');
      if (/^[\p{L}\p{N}_]+$/u.test(token) && token.length >= 2) {
        return `"${escaped}"*`;
      }
      return `"${escaped}"`;
    })
    .join(' ');
}

function mapWorkspace(row: Record<string, unknown>): WorkspaceRecord {
  return {
    id: String(row.id),
    path: String(row.path),
    name: String(row.name),
    summary: String(row.summary ?? ''),
    currentFocus: String(row.current_focus ?? ''),
    techStack: parseJsonArray(row.tech_stack),
    additionalPaths: parseJsonArray(row.additional_paths),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    lastAccessedAt: String(row.last_accessed_at),
  };
}

function mapMemory(row: Record<string, unknown>): MemoryRecord {
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    kind: String(row.kind) as MemoryKind,
    title: String(row.title),
    content: String(row.content),
    rationale: String(row.rationale ?? ''),
    tags: parseJsonArray(row.tags),
    status: String(row.status) as MemoryStatus,
    supersededBy: row.superseded_by ? String(row.superseded_by) : null,
    pinned: Number(row.pinned) === 1,
    sourceConversationId: row.source_conversation_id ? String(row.source_conversation_id) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapTask(row: Record<string, unknown>): TaskRecord {
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    title: String(row.title),
    description: String(row.description ?? ''),
    status: String(row.status) as TaskStatus,
    priority: String(row.priority) as TaskPriority,
    ownerConversationId: row.owner_conversation_id ? String(row.owner_conversation_id) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapHandoff(row: Record<string, unknown>): SessionHandoffRecord {
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    conversationId: row.conversation_id ? String(row.conversation_id) : null,
    title: String(row.title),
    summary: String(row.summary),
    filesTouched: parseJsonArray(row.files_touched),
    nextSteps: parseJsonArray(row.next_steps),
    createdAt: String(row.created_at),
  };
}

function mapRecentActivity(row: Record<string, unknown>): RecentActivityRecord {
  return {
    workspaceId: String(row.workspace_id),
    conversationId: String(row.conversation_id),
    filePath: String(row.file_path),
    action: String(row.action) as ActivityAction,
    touchedAt: String(row.touched_at),
  };
}

export class ProjectMemoryRepository {
  constructor(private readonly db: DatabaseSync) {}

  ensureWorkspace(rawPath: string): WorkspaceRecord {
    const resolved = resolveWorkspace(rawPath);
    const now = nowIso();

    const existing = this.db
      .prepare('SELECT * FROM workspaces WHERE id = ?')
      .get(resolved.id) as Record<string, unknown> | undefined;

    if (existing) {
      this.db
        .prepare('UPDATE workspaces SET last_accessed_at = ?, path = ?, name = ? WHERE id = ?')
        .run(now, resolved.path, resolved.name, resolved.id);
      return this.getWorkspaceById(resolved.id)!;
    }

    this.db
      .prepare(
        `INSERT INTO workspaces (id, path, name, summary, current_focus, tech_stack, created_at, updated_at, last_accessed_at)
         VALUES (?, ?, ?, '', '', '[]', ?, ?, ?)`,
      )
      .run(resolved.id, resolved.path, resolved.name, now, now, now);

    return this.getWorkspaceById(resolved.id)!;
  }

  getWorkspaceById(workspaceId: string): WorkspaceRecord | null {
    const row = this.db
      .prepare('SELECT * FROM workspaces WHERE id = ?')
      .get(workspaceId) as Record<string, unknown> | undefined;
    return row ? mapWorkspace(row) : null;
  }

  getWorkspaceByPath(rawPath: string): WorkspaceRecord | null {
    const resolved = resolveWorkspace(rawPath);
    return this.getWorkspaceById(resolved.id);
  }

  getMostRecentWorkspace(): WorkspaceRecord | null {
    const row = this.db
      .prepare('SELECT * FROM workspaces ORDER BY last_accessed_at DESC, updated_at DESC LIMIT 1')
      .get() as Record<string, unknown> | undefined;
    return row ? mapWorkspace(row) : null;
  }

  listWorkspaces(): WorkspaceRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM workspaces ORDER BY last_accessed_at DESC, name ASC')
      .all() as Record<string, unknown>[];
    return rows.map(mapWorkspace);
  }

  touchWorkspace(workspaceId: string): void {
    this.db
      .prepare('UPDATE workspaces SET last_accessed_at = ? WHERE id = ?')
      .run(nowIso(), workspaceId);
  }

  /**
   * Persiste las carpetas secundarias adjuntas al proyecto principal.
   * No modifica `updated_at` para evitar disparar falsos deltas en chats paralelos.
   */
  setAdditionalPaths(workspaceId: string, paths: string[]): void {
    const existing = this.getWorkspaceById(workspaceId);
    if (!existing) return;

    const clean = sanitizeTags(paths).filter((p) => p !== existing.path);
    const nextJson = JSON.stringify(clean);
    const prevJson = JSON.stringify(existing.additionalPaths);
    if (nextJson === prevJson) return;

    this.db
      .prepare('UPDATE workspaces SET additional_paths = ? WHERE id = ?')
      .run(nextJson, workspaceId);
  }

  getSecondaryWorkspaceContexts(secondaryWorkspaceIds: string[]): SecondaryWorkspaceContext[] {
    const results: SecondaryWorkspaceContext[] = [];
    for (const id of secondaryWorkspaceIds) {
      const ws = this.getWorkspaceById(id);
      if (!ws) continue;

      const pinnedMemories = this.listMemories(ws.id, {
        status: 'active',
        pinnedOnly: true,
        limit: 4,
      });
      const handoffs = this.listHandoffs(ws.id, 1);
      const latestHandoff = handoffs[0] ?? null;

      const hasUsefulData =
        Boolean(ws.summary) ||
        Boolean(ws.currentFocus) ||
        pinnedMemories.length > 0 ||
        Boolean(latestHandoff);

      if (hasUsefulData) {
        results.push({ workspace: ws, pinnedMemories, latestHandoff });
      }
    }
    return results;
  }

  private markWorkspaceModified(workspaceId: string, timestamp = nowIso()): void {
    this.db
      .prepare('UPDATE workspaces SET updated_at = ?, last_accessed_at = ? WHERE id = ?')
      .run(timestamp, timestamp, workspaceId);
  }

  getConversationSync(conversationId: string, workspaceId: string): string | null {
    const row = this.db
      .prepare(
        'SELECT last_synced_at FROM conversation_sync WHERE conversation_id = ? AND workspace_id = ?',
      )
      .get(conversationId, workspaceId) as { last_synced_at: string } | undefined;
    return row?.last_synced_at ?? null;
  }

  upsertConversationSync(conversationId: string, workspaceId: string, syncedAt = nowIso()): void {
    this.db
      .prepare(
        `INSERT INTO conversation_sync (conversation_id, workspace_id, last_synced_at)
         VALUES (?, ?, ?)
         ON CONFLICT(conversation_id, workspace_id) DO UPDATE SET last_synced_at = excluded.last_synced_at`,
      )
      .run(conversationId, workspaceId, syncedAt);
  }

  getWorkspaceDeltaSince(
    workspaceId: string,
    sinceIso: string,
    excludeConversationId?: string,
  ): {
    memories: MemoryRecord[];
    tasks: TaskRecord[];
    handoffs: SessionHandoffRecord[];
    recentActivity: RecentActivityRecord[];
  } {
    const memRows = this.db
      .prepare(
        `SELECT * FROM memories
         WHERE workspace_id = ? AND updated_at > ? AND status != 'archived'
         ORDER BY pinned DESC, updated_at DESC
         LIMIT 10`,
      )
      .all(workspaceId, sinceIso) as Record<string, unknown>[];

    const taskRows = this.db
      .prepare(
        `SELECT * FROM tasks
         WHERE workspace_id = ? AND updated_at > ?
         ORDER BY updated_at DESC
         LIMIT 10`,
      )
      .all(workspaceId, sinceIso) as Record<string, unknown>[];

    const handoffRows = this.db
      .prepare(
        `SELECT * FROM session_handoffs
         WHERE workspace_id = ? AND created_at > ?
         ORDER BY created_at DESC
         LIMIT 5`,
      )
      .all(workspaceId, sinceIso) as Record<string, unknown>[];

    const recentActivity = this.listRecentActivity(workspaceId, {
      excludeConversationId,
      sinceIso,
      limit: 12,
    });

    return {
      memories: memRows.map(mapMemory),
      tasks: taskRows.map(mapTask),
      handoffs: handoffRows.map(mapHandoff),
      recentActivity,
    };
  }

  recordFileActivity(input: {
    workspaceId: string;
    conversationId: string;
    filePath: string;
    action: ActivityAction;
    touchedAt?: string;
    maxAgeHours?: number;
    maxEntries?: number;
  }): RecentActivityRecord {
    const now = input.touchedAt ?? nowIso();
    const cleanFile = input.filePath.replace(/\\/g, '/').trim();
    const maxAgeHours = input.maxAgeHours ?? 24;
    const maxEntries = input.maxEntries ?? 20;
    const cutoffIso = new Date(Date.now() - maxAgeHours * 3600 * 1000).toISOString();

    this.db.exec('BEGIN IMMEDIATE;');
    try {
      this.db
        .prepare(
          `INSERT INTO recent_activity (workspace_id, conversation_id, file_path, action, touched_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(workspace_id, conversation_id, file_path)
           DO UPDATE SET action = excluded.action, touched_at = excluded.touched_at`,
        )
        .run(input.workspaceId, input.conversationId, cleanFile, input.action, now);

      // Auto-poda por antigüedad (> 24h)
      this.db
        .prepare('DELETE FROM recent_activity WHERE workspace_id = ? AND touched_at < ?')
        .run(input.workspaceId, cutoffIso);

      // Mantener como máximo las N entradas más recientes por workspace
      this.db
        .prepare(
          `DELETE FROM recent_activity
           WHERE workspace_id = ?
             AND rowid NOT IN (
               SELECT rowid FROM recent_activity
               WHERE workspace_id = ?
               ORDER BY touched_at DESC
               LIMIT ?
             )`,
        )
        .run(input.workspaceId, input.workspaceId, maxEntries);

      this.markWorkspaceModified(input.workspaceId, now);
      this.db.exec('COMMIT;');
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }

    return {
      workspaceId: input.workspaceId,
      conversationId: input.conversationId,
      filePath: cleanFile,
      action: input.action,
      touchedAt: now,
    };
  }

  listRecentActivity(
    workspaceId: string,
    options?: {
      excludeConversationId?: string;
      sinceIso?: string;
      limit?: number;
    },
  ): RecentActivityRecord[] {
    const conditions = ['workspace_id = ?'];
    const params: (string | number)[] = [workspaceId];

    if (options?.excludeConversationId) {
      conditions.push('conversation_id != ?');
      params.push(options.excludeConversationId);
    }
    if (options?.sinceIso) {
      conditions.push('touched_at > ?');
      params.push(options.sinceIso);
    }

    const limit = Math.min(Math.max(options?.limit ?? 15, 1), 100);
    params.push(limit);

    const rows = this.db
      .prepare(
        `SELECT * FROM recent_activity
         WHERE ${conditions.join(' AND ')}
         ORDER BY touched_at DESC
         LIMIT ?`,
      )
      .all(...params) as Record<string, unknown>[];

    return rows.map(mapRecentActivity);
  }

  getConversationActivityFiles(workspaceId: string, conversationId: string): string[] {
    const rows = this.db
      .prepare(
        `SELECT file_path FROM recent_activity
         WHERE workspace_id = ? AND conversation_id = ?
         ORDER BY touched_at DESC`,
      )
      .all(workspaceId, conversationId) as Array<{ file_path: string }>;
    return rows.map((r) => String(r.file_path));
  }

  clearConversationActivity(workspaceId: string, conversationId?: string): number {
    if (conversationId) {
      const res = this.db
        .prepare('DELETE FROM recent_activity WHERE workspace_id = ? AND conversation_id = ?')
        .run(workspaceId, conversationId);
      return Number(res.changes);
    }
    const res = this.db
      .prepare('DELETE FROM recent_activity WHERE workspace_id = ?')
      .run(workspaceId);
    return Number(res.changes);
  }

  compactWorkspace(workspaceId: string, options?: CompactMemoryOptions): CompactMemoryResult {
    const existing = this.getWorkspaceById(workspaceId);
    if (!existing) {
      throw new Error(`Workspace no encontrado: ${workspaceId}`);
    }

    const doneTaskMaxAgeDays = options?.doneTaskMaxAgeDays ?? 14;
    const keepRecentHandoffs = Math.max(options?.keepRecentHandoffs ?? 5, 1);
    const activityMaxAgeHours = options?.activityMaxAgeHours ?? 24;

    const now = nowIso();
    const activityCutoff = new Date(Date.now() - activityMaxAgeHours * 3600 * 1000).toISOString();
    const taskCutoff = new Date(Date.now() - doneTaskMaxAgeDays * 86400 * 1000).toISOString();

    let purgedActivity = 0;
    let deletedDoneTasks = 0;
    let consolidatedHandoffs = 0;
    let createdMilestoneId: string | null = null;

    this.db.exec('BEGIN IMMEDIATE;');
    try {
      // 1. Purgar actividad expirada
      const actRes = this.db
        .prepare('DELETE FROM recent_activity WHERE workspace_id = ? AND touched_at < ?')
        .run(workspaceId, activityCutoff);
      purgedActivity = Number(actRes.changes);

      // 2. Eliminar tareas completadas antiguas
      const taskRes = this.db
        .prepare("DELETE FROM tasks WHERE workspace_id = ? AND status = 'done' AND updated_at < ?")
        .run(workspaceId, taskCutoff);
      deletedDoneTasks = Number(taskRes.changes);

      // 3. Consolidar handoffs antiguos manteniendo los últimos N intactos
      const allHandoffs = this.db
        .prepare(
          `SELECT * FROM session_handoffs
           WHERE workspace_id = ?
           ORDER BY created_at DESC`,
        )
        .all(workspaceId) as Record<string, unknown>[];

      if (allHandoffs.length > keepRecentHandoffs) {
        const oldHandoffs = allHandoffs.slice(keepRecentHandoffs).map(mapHandoff);
        consolidatedHandoffs = oldHandoffs.length;

        const oldestDate = oldHandoffs[oldHandoffs.length - 1].createdAt.slice(0, 10);
        const newestDate = oldHandoffs[0].createdAt.slice(0, 10);
        const title = `Historial consolidado (${consolidatedHandoffs} entregas · ${oldestDate} a ${newestDate})`;

        const summaryLines = oldHandoffs.map((h) => {
          const filesPart =
            h.filesTouched.length > 0 ? ` [${h.filesTouched.slice(0, 4).join(', ')}]` : '';
          return `- (${h.createdAt.slice(0, 10)}) ${h.title}: ${h.summary.replace(/\s+/g, ' ').slice(0, 180)}${filesPart}`;
        });

        const milestoneId = newId('mem');
        this.db
          .prepare(
            `INSERT INTO memories (
               id, workspace_id, kind, title, content, rationale, tags, status, superseded_by, pinned, source_conversation_id, created_at, updated_at
             ) VALUES (?, ?, 'milestone', ?, ?, ?, ?, 'active', NULL, 0, NULL, ?, ?)`,
          )
          .run(
            milestoneId,
            workspaceId,
            title,
            summaryLines.join('\n'),
            'Compactación automática de entregas históricas para mantener ágil la memoria del proyecto.',
            JSON.stringify(['compactado', 'historial']),
            now,
            now,
          );
        createdMilestoneId = milestoneId;

        const delStmt = this.db.prepare('DELETE FROM session_handoffs WHERE id = ?');
        for (const h of oldHandoffs) {
          delStmt.run(h.id);
        }
      }

      if (purgedActivity > 0 || deletedDoneTasks > 0 || consolidatedHandoffs > 0) {
        this.markWorkspaceModified(workspaceId, now);
      }

      this.db.exec('COMMIT;');
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }

    try {
      this.db.exec('PRAGMA optimize;');
    } catch {
      // Ignorar si optimize no está disponible.
    }

    return {
      purgedActivity,
      deletedDoneTasks,
      consolidatedHandoffs,
      createdMilestoneId,
    };
  }

  updateWorkspaceState(
    workspaceId: string,
    patch: {
      name?: string;
      summary?: string;
      currentFocus?: string;
      techStack?: string[];
    },
  ): WorkspaceRecord {
    const existing = this.getWorkspaceById(workspaceId);
    if (!existing) {
      throw new Error(`Workspace no encontrado: ${workspaceId}`);
    }

    const now = nowIso();
    this.db
      .prepare(
        `UPDATE workspaces
         SET name = ?, summary = ?, current_focus = ?, tech_stack = ?, updated_at = ?, last_accessed_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.name?.trim() || existing.name,
        patch.summary !== undefined ? patch.summary.trim() : existing.summary,
        patch.currentFocus !== undefined ? patch.currentFocus.trim() : existing.currentFocus,
        JSON.stringify(patch.techStack !== undefined ? sanitizeTags(patch.techStack) : existing.techStack),
        now,
        now,
        workspaceId,
      );

    return this.getWorkspaceById(workspaceId)!;
  }

  createMemory(input: {
    workspaceId: string;
    kind: MemoryKind;
    title: string;
    content: string;
    rationale?: string;
    tags?: string[];
    pinned?: boolean;
    sourceConversationId?: string;
    supersedesId?: string;
  }): MemoryRecord {
    const id = newId('mem');
    const now = nowIso();

    this.db.exec('BEGIN IMMEDIATE;');
    try {
      this.db
        .prepare(
          `INSERT INTO memories (
             id, workspace_id, kind, title, content, rationale, tags, status, superseded_by, pinned, source_conversation_id, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', NULL, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.workspaceId,
          input.kind,
          input.title.trim(),
          input.content.trim(),
          (input.rationale ?? '').trim(),
          JSON.stringify(sanitizeTags(input.tags)),
          input.pinned ? 1 : 0,
          input.sourceConversationId ?? null,
          now,
          now,
        );

      if (input.supersedesId) {
        this.db
          .prepare(
            `UPDATE memories
             SET status = 'superseded', superseded_by = ?, pinned = 0, updated_at = ?
             WHERE id = ? AND workspace_id = ?`,
          )
          .run(id, now, input.supersedesId, input.workspaceId);
      }

      this.db
        .prepare('UPDATE workspaces SET updated_at = ?, last_accessed_at = ? WHERE id = ?')
        .run(now, now, input.workspaceId);

      this.db.exec('COMMIT;');
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }

    return this.getMemoryById(id)!;
  }

  getMemoryById(id: string): MemoryRecord | null {
    const row = this.db
      .prepare('SELECT * FROM memories WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapMemory(row) : null;
  }

  updateMemory(
    id: string,
    patch: {
      kind?: MemoryKind;
      title?: string;
      content?: string;
      rationale?: string;
      tags?: string[];
      status?: MemoryStatus;
      pinned?: boolean;
    },
  ): MemoryRecord {
    const existing = this.getMemoryById(id);
    if (!existing) {
      throw new Error(`Recuerdo no encontrado: ${id}`);
    }

    const now = nowIso();
    this.db
      .prepare(
        `UPDATE memories
         SET kind = ?, title = ?, content = ?, rationale = ?, tags = ?, status = ?, pinned = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.kind ?? existing.kind,
        patch.title !== undefined ? patch.title.trim() : existing.title,
        patch.content !== undefined ? patch.content.trim() : existing.content,
        patch.rationale !== undefined ? patch.rationale.trim() : existing.rationale,
        JSON.stringify(patch.tags !== undefined ? sanitizeTags(patch.tags) : existing.tags),
        patch.status ?? existing.status,
        patch.pinned !== undefined ? (patch.pinned ? 1 : 0) : existing.pinned ? 1 : 0,
        now,
        id,
      );

    this.markWorkspaceModified(existing.workspaceId, now);
    return this.getMemoryById(id)!;
  }

  togglePin(id: string, pinned?: boolean): MemoryRecord {
    const existing = this.getMemoryById(id);
    if (!existing) {
      throw new Error(`Recuerdo no encontrado: ${id}`);
    }
    const nextPinned = pinned !== undefined ? pinned : !existing.pinned;
    return this.updateMemory(id, { pinned: nextPinned });
  }

  deleteMemory(id: string): boolean {
    const existing = this.getMemoryById(id);
    if (!existing) return false;
    const result = this.db.prepare('DELETE FROM memories WHERE id = ?').run(id);
    this.markWorkspaceModified(existing.workspaceId);
    return Number(result.changes) > 0;
  }

  listMemories(
    workspaceId: string,
    options?: {
      kind?: MemoryKind;
      status?: MemoryStatus | 'all';
      pinnedOnly?: boolean;
      limit?: number;
    },
  ): MemoryRecord[] {
    const conditions = ['workspace_id = ?'];
    const params: (string | number)[] = [workspaceId];

    if (options?.kind) {
      conditions.push('kind = ?');
      params.push(options.kind);
    }

    if (options?.status && options.status !== 'all') {
      conditions.push('status = ?');
      params.push(options.status);
    } else if (!options?.status) {
      conditions.push("status != 'archived'");
    }

    if (options?.pinnedOnly) {
      conditions.push('pinned = 1');
    }

    const limit = Math.min(Math.max(options?.limit ?? 100, 1), 500);
    params.push(limit);

    const rows = this.db
      .prepare(
        `SELECT * FROM memories
         WHERE ${conditions.join(' AND ')}
         ORDER BY pinned DESC, updated_at DESC
         LIMIT ?`,
      )
      .all(...params) as Record<string, unknown>[];

    return rows.map(mapMemory);
  }

  createTask(input: {
    workspaceId: string;
    title: string;
    description?: string;
    status?: TaskStatus;
    priority?: TaskPriority;
    ownerConversationId?: string;
  }): TaskRecord {
    const id = newId('tsk');
    const now = nowIso();

    this.db
      .prepare(
        `INSERT INTO tasks (id, workspace_id, title, description, status, priority, owner_conversation_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.workspaceId,
        input.title.trim(),
        (input.description ?? '').trim(),
        input.status ?? 'todo',
        input.priority ?? 'medium',
        input.ownerConversationId ?? null,
        now,
        now,
      );

    this.markWorkspaceModified(input.workspaceId, now);
    return this.getTaskById(id)!;
  }

  getTaskById(id: string): TaskRecord | null {
    const row = this.db
      .prepare('SELECT * FROM tasks WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapTask(row) : null;
  }

  updateTask(
    id: string,
    patch: {
      title?: string;
      description?: string;
      status?: TaskStatus;
      priority?: TaskPriority;
      ownerConversationId?: string | null;
    },
  ): TaskRecord {
    const existing = this.getTaskById(id);
    if (!existing) {
      throw new Error(`Tarea no encontrada: ${id}`);
    }

    const now = nowIso();
    this.db
      .prepare(
        `UPDATE tasks
         SET title = ?, description = ?, status = ?, priority = ?, owner_conversation_id = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.title !== undefined ? patch.title.trim() : existing.title,
        patch.description !== undefined ? patch.description.trim() : existing.description,
        patch.status ?? existing.status,
        patch.priority ?? existing.priority,
        patch.ownerConversationId !== undefined ? patch.ownerConversationId : existing.ownerConversationId,
        now,
        id,
      );

    this.markWorkspaceModified(existing.workspaceId, now);
    return this.getTaskById(id)!;
  }

  deleteTask(id: string): boolean {
    const existing = this.getTaskById(id);
    if (!existing) return false;
    const result = this.db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
    this.markWorkspaceModified(existing.workspaceId);
    return Number(result.changes) > 0;
  }

  listTasks(
    workspaceId: string,
    options?: {
      includeDone?: boolean;
      limit?: number;
    },
  ): TaskRecord[] {
    const includeDone = options?.includeDone ?? true;
    const limit = Math.min(Math.max(options?.limit ?? 100, 1), 500);

    const statusClause = includeDone ? '' : "AND status != 'done'";
    const rows = this.db
      .prepare(
        `SELECT * FROM tasks
         WHERE workspace_id = ? ${statusClause}
         ORDER BY
           CASE status
             WHEN 'in_progress' THEN 1
             WHEN 'blocked' THEN 2
             WHEN 'todo' THEN 3
             ELSE 4
           END,
           CASE priority
             WHEN 'high' THEN 1
             WHEN 'medium' THEN 2
             ELSE 3
           END,
           updated_at DESC
         LIMIT ?`,
      )
      .all(workspaceId, limit) as Record<string, unknown>[];

    return rows.map(mapTask);
  }

  createHandoff(input: {
    workspaceId: string;
    title: string;
    summary: string;
    conversationId?: string;
    filesTouched?: string[];
    nextSteps?: string[];
    completeTaskIds?: string[];
  }): SessionHandoffRecord {
    const id = newId('hnd');
    const now = nowIso();

    this.db.exec('BEGIN IMMEDIATE;');
    try {
      this.db
        .prepare(
          `INSERT INTO session_handoffs (id, workspace_id, conversation_id, title, summary, files_touched, next_steps, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.workspaceId,
          input.conversationId ?? null,
          input.title.trim(),
          input.summary.trim(),
          JSON.stringify(sanitizeTags(input.filesTouched)),
          JSON.stringify(sanitizeTags(input.nextSteps)),
          now,
        );

      if (input.completeTaskIds && input.completeTaskIds.length > 0) {
        const stmt = this.db.prepare(
          `UPDATE tasks SET status = 'done', updated_at = ? WHERE id = ? AND workspace_id = ?`,
        );
        for (const taskId of input.completeTaskIds) {
          stmt.run(now, taskId, input.workspaceId);
        }
      }

      // Purgar actividad cruda ya resumida por este handoff (y actividad expirada > 24h)
      if (input.conversationId) {
        this.db
          .prepare('DELETE FROM recent_activity WHERE workspace_id = ? AND conversation_id = ?')
          .run(input.workspaceId, input.conversationId);
        this.db
          .prepare(
            `INSERT INTO conversation_sync (conversation_id, workspace_id, last_synced_at)
             VALUES (?, ?, ?)
             ON CONFLICT(conversation_id, workspace_id) DO UPDATE SET last_synced_at = excluded.last_synced_at`,
          )
          .run(input.conversationId, input.workspaceId, now);
      }
      const cutoffIso = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
      this.db
        .prepare('DELETE FROM recent_activity WHERE workspace_id = ? AND touched_at < ?')
        .run(input.workspaceId, cutoffIso);

      this.db
        .prepare('UPDATE workspaces SET updated_at = ?, last_accessed_at = ? WHERE id = ?')
        .run(now, now, input.workspaceId);

      this.db.exec('COMMIT;');
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }

    return this.getHandoffById(id)!;
  }

  getHandoffById(id: string): SessionHandoffRecord | null {
    const row = this.db
      .prepare('SELECT * FROM session_handoffs WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapHandoff(row) : null;
  }

  deleteHandoff(id: string): boolean {
    const existing = this.getHandoffById(id);
    if (!existing) return false;
    const result = this.db.prepare('DELETE FROM session_handoffs WHERE id = ?').run(id);
    this.markWorkspaceModified(existing.workspaceId);
    return Number(result.changes) > 0;
  }

  listHandoffs(workspaceId: string, limit = 20): SessionHandoffRecord[] {
    const safeLimit = Math.min(Math.max(limit, 1), 200);
    const rows = this.db
      .prepare(
        `SELECT * FROM session_handoffs
         WHERE workspace_id = ?
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .all(workspaceId, safeLimit) as Record<string, unknown>[];

    return rows.map(mapHandoff);
  }

  search(
    workspaceId: string,
    rawQuery: string,
    options?: {
      kind?: MemoryKind | 'handoff' | 'all';
      includeArchived?: boolean;
      limit?: number;
    },
  ): SearchHit[] {
    const ftsQuery = buildFtsQuery(rawQuery);
    if (!ftsQuery) return [];

    const limit = Math.min(Math.max(options?.limit ?? 20, 1), 100);
    const kindFilter = options?.kind ?? 'all';
    const includeArchived = options?.includeArchived ?? false;
    const hits: SearchHit[] = [];

    if (kindFilter !== 'handoff') {
      const extraConditions: string[] = ['m.workspace_id = ?'];
      const params: (string | number)[] = [ftsQuery, workspaceId];

      if (kindFilter !== 'all') {
        extraConditions.push('m.kind = ?');
        params.push(kindFilter);
      }
      if (!includeArchived) {
        extraConditions.push("m.status != 'archived'");
      }
      params.push(limit);

      const memRows = this.db
        .prepare(
          `SELECT
             m.*,
             bm25(memories_fts, 4.0, 2.0, 1.5, 1.0) AS rank_score,
             snippet(memories_fts, 1, '«', '»', '…', 20) AS snippet_text
           FROM memories_fts
           JOIN memories m ON memories_fts.rowid = m.rowid
           WHERE memories_fts MATCH ?
             AND ${extraConditions.join(' AND ')}
           ORDER BY rank_score ASC
           LIMIT ?`,
        )
        .all(...params) as Record<string, unknown>[];

      for (const row of memRows) {
        const mem = mapMemory(row);
        hits.push({
          source: 'memory',
          id: mem.id,
          workspaceId: mem.workspaceId,
          kind: mem.kind,
          title: mem.title,
          snippet: String(row.snippet_text ?? mem.content.slice(0, 180)),
          content: mem.content,
          rationale: mem.rationale,
          tags: mem.tags,
          pinned: mem.pinned,
          status: mem.status,
          rank: Number(row.rank_score ?? 0),
          createdAt: mem.createdAt,
          updatedAt: mem.updatedAt,
        });
      }
    }

    if (kindFilter === 'all' || kindFilter === 'handoff') {
      const handoffRows = this.db
        .prepare(
          `SELECT
             h.*,
             bm25(handoffs_fts, 3.0, 2.0, 1.0, 1.0) AS rank_score,
             snippet(handoffs_fts, 1, '«', '»', '…', 20) AS snippet_text
           FROM handoffs_fts
           JOIN session_handoffs h ON handoffs_fts.rowid = h.rowid
           WHERE handoffs_fts MATCH ?
             AND h.workspace_id = ?
           ORDER BY rank_score ASC
           LIMIT ?`,
        )
        .all(ftsQuery, workspaceId, limit) as Record<string, unknown>[];

      for (const row of handoffRows) {
        const handoff = mapHandoff(row);
        hits.push({
          source: 'handoff',
          id: handoff.id,
          workspaceId: handoff.workspaceId,
          kind: 'handoff',
          title: handoff.title,
          snippet: String(row.snippet_text ?? handoff.summary.slice(0, 180)),
          content: handoff.summary,
          filesTouched: handoff.filesTouched,
          nextSteps: handoff.nextSteps,
          rank: Number(row.rank_score ?? 0),
          createdAt: handoff.createdAt,
          updatedAt: handoff.createdAt,
        });
      }
    }

    hits.sort((a, b) => a.rank - b.rank);
    return hits.slice(0, limit);
  }

  getWorkspaceStats(workspaceId: string): WorkspaceStats {
    const memRow = this.db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN pinned = 1 THEN 1 ELSE 0 END) AS pinned,
           SUM(CASE WHEN kind = 'decision' THEN 1 ELSE 0 END) AS decisions
         FROM memories
         WHERE workspace_id = ? AND status != 'archived'`,
      )
      .get(workspaceId) as Record<string, unknown> | undefined;

    const taskRow = this.db
      .prepare(
        `SELECT
           SUM(CASE WHEN status != 'done' THEN 1 ELSE 0 END) AS active,
           SUM(CASE WHEN status = 'blocked' THEN 1 ELSE 0 END) AS blocked
         FROM tasks
         WHERE workspace_id = ?`,
      )
      .get(workspaceId) as Record<string, unknown> | undefined;

    const handoffRow = this.db
      .prepare('SELECT COUNT(*) AS total FROM session_handoffs WHERE workspace_id = ?')
      .get(workspaceId) as Record<string, unknown> | undefined;

    return {
      totalMemories: Number(memRow?.total ?? 0),
      pinnedMemories: Number(memRow?.pinned ?? 0),
      decisionsCount: Number(memRow?.decisions ?? 0),
      activeTasksCount: Number(taskRow?.active ?? 0),
      blockedTasksCount: Number(taskRow?.blocked ?? 0),
      handoffsCount: Number(handoffRow?.total ?? 0),
    };
  }

  getDashboard(workspaceId?: string): ProjectDashboard {
    const workspaces = this.listWorkspaces();
    const activeWorkspace = workspaceId
      ? this.getWorkspaceById(workspaceId)
      : workspaces[0] ?? null;

    if (!activeWorkspace) {
      return {
        workspaces: [],
        activeWorkspace: null,
        memories: [],
        tasks: [],
        handoffs: [],
        stats: {
          totalMemories: 0,
          pinnedMemories: 0,
          decisionsCount: 0,
          activeTasksCount: 0,
          blockedTasksCount: 0,
          handoffsCount: 0,
        },
      };
    }

    return {
      workspaces,
      activeWorkspace,
      memories: this.listMemories(activeWorkspace.id, { status: 'all', limit: 200 }),
      tasks: this.listTasks(activeWorkspace.id, { includeDone: true, limit: 200 }),
      handoffs: this.listHandoffs(activeWorkspace.id, 30),
      stats: this.getWorkspaceStats(activeWorkspace.id),
    };
  }
}
