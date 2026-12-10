import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openMemoryDatabase } from '../src/core/db.js';
import { resolveWorkspace } from '../src/core/paths.js';
import { ProjectMemoryRepository } from '../src/core/repository.js';

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('SQLite Core & Aislamiento por Workspace', () => {
  it('resuelve subcarpetas dentro de un repo Git al mismo workspace_id', () => {
    const repoDir = createTempDir('agy-mem-git-');
    fs.mkdirSync(path.join(repoDir, '.git'));
    const nestedDir = path.join(repoDir, 'packages', 'api', 'src');
    fs.mkdirSync(nestedDir, { recursive: true });

    const rootWs = resolveWorkspace(repoDir);
    const nestedWs = resolveWorkspace(nestedDir);

    expect(nestedWs.id).toBe(rootWs.id);
    expect(nestedWs.path).toBe(rootWs.path);
    expect(nestedWs.name).toBe(rootWs.name);
  });

  it('aisla estrictamente recuerdos, tareas y entregas entre dos workspaces', () => {
    const db = openMemoryDatabase(':memory:');
    const repo = new ProjectMemoryRepository(db);

    const wsA = repo.ensureWorkspace('/tmp/proyecto-alpha');
    const wsB = repo.ensureWorkspace('/tmp/proyecto-beta');

    repo.updateWorkspaceState(wsA.id, {
      summary: 'API de pagos en TypeScript',
      currentFocus: 'Checkout v2',
      techStack: ['TypeScript', 'Node.js'],
    });

    repo.createMemory({
      workspaceId: wsA.id,
      kind: 'decision',
      title: 'Usar idempotency keys',
      content: 'Todos los POST de cobro requieren header Idempotency-Key.',
      pinned: true,
    });

    repo.createMemory({
      workspaceId: wsB.id,
      kind: 'note',
      title: 'Nota solo de Beta',
      content: 'Configuración exclusiva de proyecto Beta.',
    });

    repo.createTask({ workspaceId: wsA.id, title: 'Implementar webhook', priority: 'high' });
    repo.createHandoff({
      workspaceId: wsA.id,
      title: 'Setup inicial Alpha',
      summary: 'Estructura base lista.',
    });

    expect(repo.listMemories(wsA.id)).toHaveLength(1);
    expect(repo.listMemories(wsB.id)).toHaveLength(1);
    expect(repo.listMemories(wsB.id)[0].title).toBe('Nota solo de Beta');
    expect(repo.listTasks(wsB.id)).toHaveLength(0);
    expect(repo.listHandoffs(wsB.id)).toHaveLength(0);

    db.close();
  });

  it('marca una decisión anterior como superseded al crear su reemplazo', () => {
    const db = openMemoryDatabase(':memory:');
    const repo = new ProjectMemoryRepository(db);
    const ws = repo.ensureWorkspace('/tmp/proyecto-adr');

    const oldDec = repo.createMemory({
      workspaceId: ws.id,
      kind: 'decision',
      title: 'Usar REST para todo',
      content: 'Endpoints REST v1.',
      pinned: true,
    });

    const newDec = repo.createMemory({
      workspaceId: ws.id,
      kind: 'decision',
      title: 'Migrar consultas complejas a GraphQL',
      content: 'Usar GraphQL para pantallas analíticas.',
      rationale: 'Reduce over-fetching en dashboards.',
      pinned: true,
      supersedesId: oldDec.id,
    });

    const reloadedOld = repo.getMemoryById(oldDec.id)!;
    expect(reloadedOld.status).toBe('superseded');
    expect(reloadedOld.supersededBy).toBe(newDec.id);
    expect(reloadedOld.pinned).toBe(false);

    db.close();
  });

  it('completa tareas atómicamente al registrar un handoff de sesión', () => {
    const db = openMemoryDatabase(':memory:');
    const repo = new ProjectMemoryRepository(db);
    const ws = repo.ensureWorkspace('/tmp/proyecto-tasks');

    const t1 = repo.createTask({ workspaceId: ws.id, title: 'Crear migración', status: 'in_progress' });
    const t2 = repo.createTask({ workspaceId: ws.id, title: 'Escribir docs', status: 'todo' });

    repo.createHandoff({
      workspaceId: ws.id,
      title: 'Migración completada',
      summary: 'Esquema v1 aplicado y verificado.',
      filesTouched: ['src/core/db.ts'],
      nextSteps: ['Escribir documentación'],
      completeTaskIds: [t1.id],
    });

    expect(repo.getTaskById(t1.id)?.status).toBe('done');
    expect(repo.getTaskById(t2.id)?.status).toBe('todo');
    expect(repo.listTasks(ws.id, { includeDone: false })).toHaveLength(1);

    db.close();
  });

  it('deduplica recent_activity, aplica límite máximo y purga al registrar un handoff', () => {
    const db = openMemoryDatabase(':memory:');
    const repo = new ProjectMemoryRepository(db);
    const ws = repo.ensureWorkspace('/tmp/proyecto-activity');

    repo.recordFileActivity({ workspaceId: ws.id, conversationId: 'conv-a', filePath: 'src/a.ts', action: 'edit' });
    repo.recordFileActivity({ workspaceId: ws.id, conversationId: 'conv-a', filePath: 'src/a.ts', action: 'write' });
    repo.recordFileActivity({ workspaceId: ws.id, conversationId: 'conv-a', filePath: 'src/b.ts', action: 'edit' });

    expect(repo.getConversationActivityFiles(ws.id, 'conv-a')).toHaveLength(2);

    // Al registrar un handoff con esa conversación, se limpia su actividad cruda
    repo.createHandoff({
      workspaceId: ws.id,
      conversationId: 'conv-a',
      title: 'Cambios en a y b',
      summary: 'Refactor completado.',
    });
    expect(repo.getConversationActivityFiles(ws.id, 'conv-a')).toHaveLength(0);

    db.close();
  });

  it('compactWorkspace purga actividad expirada, elimina tareas done viejas y consolida handoffs antiguos en un milestone', () => {
    const db = openMemoryDatabase(':memory:');
    const repo = new ProjectMemoryRepository(db);
    const ws = repo.ensureWorkspace('/tmp/proyecto-compact');

    // Insertar una tarea done antigua (> 14d), una done reciente y una todo
    const oldTaskDate = new Date(Date.now() - 20 * 86400 * 1000).toISOString();
    const oldTask = repo.createTask({ workspaceId: ws.id, title: 'Vieja done', status: 'done' });
    db.prepare('UPDATE tasks SET updated_at = ? WHERE id = ?').run(oldTaskDate, oldTask.id);
    const recentDone = repo.createTask({ workspaceId: ws.id, title: 'Reciente done', status: 'done' });
    const openTask = repo.createTask({ workspaceId: ws.id, title: 'Abierta', status: 'todo' });

    // Crear 7 handoffs con timestamps crecientes
    for (let i = 1; i <= 7; i++) {
      const h = repo.createHandoff({
        workspaceId: ws.id,
        title: `Entrega ${i}`,
        summary: `Resumen de entrega ${i}.`,
        filesTouched: [`src/f${i}.ts`],
      });
      const ts = new Date(Date.now() - (10 - i) * 3600 * 1000).toISOString();
      db.prepare('UPDATE session_handoffs SET created_at = ? WHERE id = ?').run(ts, h.id);
    }

    // Insertar actividad antigua (> 24h) después de los handoffs (ya que createHandoff auto-poda > 24h)
    const oldActivityDate = new Date(Date.now() - 48 * 3600 * 1000).toISOString();
    db.prepare(
      'INSERT INTO recent_activity (workspace_id, conversation_id, file_path, action, touched_at) VALUES (?, ?, ?, ?, ?)',
    ).run(ws.id, 'conv-old', 'src/old.ts', 'edit', oldActivityDate);

    const res = repo.compactWorkspace(ws.id, {
      doneTaskMaxAgeDays: 14,
      keepRecentHandoffs: 5,
      activityMaxAgeHours: 24,
    });

    expect(res.purgedActivity).toBe(1);
    expect(res.deletedDoneTasks).toBe(1);
    expect(res.consolidatedHandoffs).toBe(2);
    expect(res.createdMilestoneId).toMatch(/^mem_/);

    expect(repo.getTaskById(oldTask.id)).toBeNull();
    expect(repo.getTaskById(recentDone.id)).not.toBeNull();
    expect(repo.getTaskById(openTask.id)).not.toBeNull();
    expect(repo.listHandoffs(ws.id, 20)).toHaveLength(5);

    const milestone = repo.getMemoryById(res.createdMilestoneId!)!;
    expect(milestone.kind).toBe('milestone');
    expect(milestone.content).toContain('Entrega 1');
    expect(milestone.content).toContain('Entrega 2');

    db.close();
  });
});
