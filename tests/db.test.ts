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
});
