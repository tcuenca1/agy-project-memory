import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openMemoryDatabase } from '../src/core/db.js';
import { ProjectMemoryRepository } from '../src/core/repository.js';
import { runPostToolUse } from '../src/hooks/post-tool-use.js';
import { runSessionStart } from '../src/hooks/session-start.js';
import { runStopHook } from '../src/hooks/stop.js';
import { runTrackWorkspace } from '../src/hooks/track-workspace.js';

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

describe('Hook SessionStart', () => {
  it('inyecta mensaje mínimo de bootstrap cuando el proyecto aún no tiene memoria', () => {
    const dataDir = createTempDir('agy-mem-data-');
    const wsDir = createTempDir('agy-mem-ws-');
    const dbPath = path.join(dataDir, 'memory.sqlite');

    const output = runSessionStart(
      { workspacePaths: [wsDir], conversationId: 'conv-1', hookEventName: 'SessionStart' },
      { dbPath },
    );

    expect(output.injectSteps).toHaveLength(1);
    const msg = output.injectSteps![0].systemMessage.systemMessage;
    expect(msg).toContain('Aún no hay memoria guardada');
    expect(msg).toContain('workspace_path:');
  });

  it('inyecta resumen, decisiones fijadas, tareas activas y handoffs recientes respetando el límite de caracteres', () => {
    const dataDir = createTempDir('agy-mem-data-');
    const wsDir = createTempDir('agy-mem-ws-');
    const dbPath = path.join(dataDir, 'memory.sqlite');

    const db = openMemoryDatabase(dbPath);
    const repo = new ProjectMemoryRepository(db);
    const ws = repo.ensureWorkspace(wsDir);
    repo.updateWorkspaceState(ws.id, {
      summary: 'Plataforma de analítica académica.',
      currentFocus: 'Integrar FTS5 y panel visual.',
      techStack: ['TypeScript', 'SQLite'],
    });
    repo.createMemory({
      workspaceId: ws.id,
      kind: 'decision',
      title: 'Usar node:sqlite nativo',
      content: 'Cero dependencias C++ nativas.',
      rationale: 'Instalación limpia en Windows/macOS/Linux.',
      pinned: true,
    });
    repo.createTask({ workspaceId: ws.id, title: 'Tarea pendiente', status: 'in_progress', priority: 'high' });
    repo.createTask({ workspaceId: ws.id, title: 'Tarea terminada', status: 'done' });
    repo.createHandoff({
      workspaceId: ws.id,
      title: 'Core DB listo',
      summary: 'Migraciones y triggers FTS5 verificados.',
      nextSteps: ['Conectar UI'],
    });
    db.close();

    const output = runSessionStart({ workspacePaths: [wsDir] }, { dbPath, maxChars: 2500 });
    const msg = output.injectSteps![0].systemMessage.systemMessage;

    expect(msg).toContain('Plataforma de analítica académica.');
    expect(msg).toContain('📌 [Decisión] **Usar node:sqlite nativo**');
    expect(msg).toContain('Tarea pendiente');
    expect(msg).not.toContain('Tarea terminada');
    expect(msg).toContain('Core DB listo');
    expect(msg.length).toBeLessThanOrEqual(2500);
  });

  it('ejecuta el binario compilado dist/hooks/session-start.js vía stdin/stdout JSON', () => {
    const dataDir = createTempDir('agy-mem-e2e-data-');
    const wsDir = createTempDir('agy-mem-e2e-ws-');
    const hookScript = path.resolve('dist/hooks/session-start.js');

    const payload = JSON.stringify({
      conversationId: 'conv-e2e',
      workspacePaths: [wsDir],
      cwd: wsDir,
      hookEventName: 'SessionStart',
    });

    const result = spawnSync(process.execPath, [hookScript], {
      input: payload,
      encoding: 'utf8',
      env: { ...process.env, PLUGIN_DATA: dataDir },
    });

    expect(result.status).toBe(0);
    const parsed = JSON.parse(result.stdout);
    expect(parsed.injectSteps).toHaveLength(1);
    expect(parsed.injectSteps[0].systemMessage.systemMessage).toContain('workspace_path:');
  });

  it('es fail-safe ante JSON malformado en stdin (retorna {} y exit code 0)', () => {
    const hookScript = path.resolve('dist/hooks/session-start.js');
    const result = spawnSync(process.execPath, [hookScript], {
      input: '{invalid json',
      encoding: 'utf8',
    });

    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({});
  });

  it('PreInvocation track-workspace actualiza el proyecto activo al cambiar de X a Y sin inyectar pasos', () => {
    const dataDir = createTempDir('agy-mem-switch-data-');
    const wsX = createTempDir('agy-mem-proj-x-');
    const wsY = createTempDir('agy-mem-proj-y-');
    const dbPath = path.join(dataDir, 'memory.sqlite');

    // Abrir primero proyecto X y guardar memoria en X
    runSessionStart({ workspacePaths: [wsX] }, { dbPath });
    const db = openMemoryDatabase(dbPath);
    const repo = new ProjectMemoryRepository(db);
    const recX = repo.ensureWorkspace(wsX);
    repo.createMemory({
      workspaceId: recX.id,
      kind: 'note',
      title: 'Memoria de X',
      content: 'Solo pertenece al proyecto X.',
    });
    db.close();

    // Cambiar al proyecto Y vía PreInvocation (simula chat existente o cambio de ventana)
    const trackOut = runTrackWorkspace({ workspacePaths: [wsY], invocationNum: 2 }, { dbPath });
    expect(trackOut).toEqual({});

    const db2 = openMemoryDatabase(dbPath);
    const repo2 = new ProjectMemoryRepository(db2);
    const active = repo2.getMostRecentWorkspace();
    expect(active?.name).toBe(path.basename(wsY));
    expect(repo2.listMemories(active!.id)).toHaveLength(0);
    db2.close();
  });

  it('PreInvocation inyecta delta en vivo en Chat A cuando Chat B modifica la memoria, y 0 tokens si no hay cambios', async () => {
    const dataDir = createTempDir('agy-mem-delta-data-');
    const wsDir = createTempDir('agy-mem-delta-ws-');
    const dbPath = path.join(dataDir, 'memory.sqlite');

    // 1. Chat A inicia sesión
    runSessionStart({ workspacePaths: [wsDir], conversationId: 'chat-A' }, { dbPath });

    // 2. Sin cambios externos -> PreInvocation devuelve {} (0 tokens)
    const noChange = runTrackWorkspace({ workspacePaths: [wsDir], conversationId: 'chat-A' }, { dbPath });
    expect(noChange).toEqual({});

    // Esperar 5ms para garantizar timestamp estrictamente posterior
    await new Promise((r) => setTimeout(r, 5));

    // 3. Chat B (o el usuario desde la UI) guarda una decisión y una tarea
    const db = openMemoryDatabase(dbPath);
    const repo = new ProjectMemoryRepository(db);
    const ws = repo.ensureWorkspace(wsDir);
    repo.createMemory({
      workspaceId: ws.id,
      kind: 'decision',
      title: 'Cambiar puerto API a 4000',
      content: 'El servidor backend ahora escucha en el puerto 4000.',
      pinned: true,
    });
    repo.createTask({
      workspaceId: ws.id,
      title: 'Actualizar proxy en frontend',
      status: 'todo',
      priority: 'high',
    });
    db.close();

    // 4. Siguiente turno de Chat A recibe el delta automáticamente
    const withDelta = runTrackWorkspace({ workspacePaths: [wsDir], conversationId: 'chat-A' }, { dbPath });
    expect(withDelta.injectSteps).toHaveLength(1);
    const msg = withDelta.injectSteps![0].systemMessage.systemMessage;
    expect(msg).toContain('[Actualización de Memoria');
    expect(msg).toContain('Cambiar puerto API a 4000');
    expect(msg).toContain('Actualizar proxy en frontend');

    // 5. Turno posterior sin nuevos cambios vuelve a devolver {} (sin duplicar)
    const afterSync = runTrackWorkspace({ workspacePaths: [wsDir], conversationId: 'chat-A' }, { dbPath });
    expect(afterSync).toEqual({});
  });

  it('PostToolUse captura ediciones, evita eco en el mismo chat, notifica a otros chats y activa Stop selectivo', async () => {
    const dataDir = createTempDir('agy-mem-post-data-');
    const wsDir = createTempDir('agy-mem-post-ws-');
    const dbPath = path.join(dataDir, 'memory.sqlite');

    // Chat A y Chat B inician sesión en el mismo proyecto
    runSessionStart({ workspacePaths: [wsDir], conversationId: 'chat-A' }, { dbPath });
    runSessionStart({ workspacePaths: [wsDir], conversationId: 'chat-B' }, { dbPath });

    await new Promise((r) => setTimeout(r, 5));

    // Chat A edita 2 archivos reales y 1 archivo ignorado (node_modules)
    runPostToolUse(
      {
        conversationId: 'chat-A',
        workspacePaths: [wsDir],
        toolCall: { name: 'edit_file', args: { Path: path.join(wsDir, 'src', 'auth.ts') } },
      },
      { dbPath },
    );
    runPostToolUse(
      {
        conversationId: 'chat-A',
        workspacePaths: [wsDir],
        toolCall: { name: 'write_file', args: { Path: path.join(wsDir, 'tests', 'auth.test.ts') } },
      },
      { dbPath },
    );
    runPostToolUse(
      {
        conversationId: 'chat-A',
        workspacePaths: [wsDir],
        toolCall: { name: 'write_file', args: { Path: path.join(wsDir, 'node_modules', 'x.js') } },
      },
      { dbPath },
    );
    // Error en herramienta debe ignorarse
    runPostToolUse(
      {
        conversationId: 'chat-A',
        workspacePaths: [wsDir],
        error: 'failed',
        toolCall: { name: 'edit_file', args: { Path: path.join(wsDir, 'src', 'ignored.ts') } },
      },
      { dbPath },
    );

    // Chat A NO debe recibir eco propio en PreInvocation
    const chatADelta = runTrackWorkspace({ workspacePaths: [wsDir], conversationId: 'chat-A' }, { dbPath });
    expect(chatADelta).toEqual({});

    // Chat B SÍ recibe el delta con los 2 archivos editados por Chat A (sin node_modules ni error)
    const chatBDelta = runTrackWorkspace({ workspacePaths: [wsDir], conversationId: 'chat-B' }, { dbPath });
    expect(chatBDelta.injectSteps).toHaveLength(1);
    const bMsg = chatBDelta.injectSteps![0].systemMessage.systemMessage;
    expect(bMsg).toContain('src/auth.ts');
    expect(bMsg).toContain('tests/auth.test.ts');
    expect(bMsg).not.toContain('node_modules');
    expect(bMsg).not.toContain('ignored.ts');

    // Stop en Chat A (2 archivos sin handoff, continuationActive=false) -> pide continue
    const stopRes = runStopHook(
      {
        conversationId: 'chat-A',
        workspacePaths: [wsDir],
        terminationReason: 'NO_TOOL_CALL',
        continuationActive: false,
      },
      { dbPath, minFiles: 2 },
    );
    expect(stopRes.decision).toBe('continue');
    expect(stopRes.reason).toContain('log_session_handoff');

    // Stop con continuationActive=true -> no vuelve a insistir (cero bucles)
    expect(
      runStopHook(
        {
          conversationId: 'chat-A',
          workspacePaths: [wsDir],
          terminationReason: 'NO_TOOL_CALL',
          continuationActive: true,
        },
        { dbPath, minFiles: 2 },
      ),
    ).toEqual({});

    // Stop desactivado (minFiles: 0) -> {}
    expect(
      runStopHook(
        {
          conversationId: 'chat-A',
          workspacePaths: [wsDir],
          terminationReason: 'NO_TOOL_CALL',
          continuationActive: false,
        },
        { dbPath, minFiles: 0 },
      ),
    ).toEqual({});
  });

  it('soporta proyectos multi-carpeta: captura ediciones en carpeta secundaria, propaga contexto y cuenta en Stop', async () => {
    const dataDir = createTempDir('agy-mem-multi-data-');
    const folderA = createTempDir('agy-mem-folder-a-');
    const folderB = createTempDir('agy-mem-folder-b-');
    const dbPath = path.join(dataDir, 'memory.sqlite');
    const folderBName = path.basename(folderB);

    // 1. Pre-poblar memoria propia en folderB (ej. carpeta de documentación o backend existente)
    const db = openMemoryDatabase(dbPath);
    const repo = new ProjectMemoryRepository(db);
    const wsB = repo.ensureWorkspace(folderB);
    repo.updateWorkspaceState(wsB.id, {
      summary: 'Repositorio de documentación técnica compartida.',
      currentFocus: 'Actualizar manual de arquitectura.',
    });
    repo.createMemory({
      workspaceId: wsB.id,
      kind: 'decision',
      title: 'Usar Markdown estándar en docs',
      content: 'Todos los manuales se escriben en GFM.',
      pinned: true,
    });
    db.close();

    // 2. Chat 1 y Chat 2 abren el proyecto con 2 carpetas: [folderA, folderB]
    const startOut = runSessionStart(
      { workspacePaths: [folderA, folderB], conversationId: 'chat-1' },
      { dbPath },
    );
    const startMsg = startOut.injectSteps![0].systemMessage.systemMessage;
    expect(startMsg).toContain('Contexto de carpetas adicionales vinculadas');
    expect(startMsg).toContain(folderBName);
    expect(startMsg).toContain('Actualizar manual de arquitectura.');

    runSessionStart({ workspacePaths: [folderA, folderB], conversationId: 'chat-2' }, { dbPath });
    // Chat 3 está abierto directamente en folderB
    runSessionStart({ workspacePaths: [folderB], conversationId: 'chat-3' }, { dbPath });

    await new Promise((r) => setTimeout(r, 5));

    // 3. Chat 1 edita 1 archivo en folderA y 1 archivo en folderB
    runPostToolUse(
      {
        conversationId: 'chat-1',
        workspacePaths: [folderA, folderB],
        toolCall: { name: 'edit_file', args: { Path: path.join(folderA, 'src', 'index.ts') } },
      },
      { dbPath },
    );
    runPostToolUse(
      {
        conversationId: 'chat-1',
        workspacePaths: [folderA, folderB],
        toolCall: { name: 'write_file', args: { Path: path.join(folderB, 'docs', 'guia.md') } },
      },
      { dbPath },
    );

    // Chat 1 NO recibe eco propio
    expect(
      runTrackWorkspace({ workspacePaths: [folderA, folderB], conversationId: 'chat-1' }, { dbPath }),
    ).toEqual({});

    // Chat 2 (mismo proyecto multi-carpeta) recibe ambos archivos en el delta
    const chat2Delta = runTrackWorkspace(
      { workspacePaths: [folderA, folderB], conversationId: 'chat-2' },
      { dbPath },
    );
    expect(chat2Delta.injectSteps).toHaveLength(1);
    const msg2 = chat2Delta.injectSteps![0].systemMessage.systemMessage;
    expect(msg2).toContain('src/index.ts');
    expect(msg2).toContain(`[${folderBName}]/docs/guia.md`);

    // Chat 3 (abierto directamente en folderB) también recibe la edición en docs/guia.md
    const chat3Delta = runTrackWorkspace(
      { workspacePaths: [folderB], conversationId: 'chat-3' },
      { dbPath },
    );
    expect(chat3Delta.injectSteps).toHaveLength(1);
    expect(chat3Delta.injectSteps![0].systemMessage.systemMessage).toContain('docs/guia.md');

    // Stop en Chat 1 cuenta 2 archivos (1 en A + 1 en B) y solicita handoff
    const stopOut = runStopHook(
      {
        conversationId: 'chat-1',
        workspacePaths: [folderA, folderB],
        terminationReason: 'NO_TOOL_CALL',
        continuationActive: false,
      },
      { dbPath, minFiles: 2 },
    );
    expect(stopOut.decision).toBe('continue');

    // 4. Si Chat 3 guarda una nueva decisión en folderB, Chat 2 ([folderA, folderB]) recibe ese delta
    await new Promise((r) => setTimeout(r, 5));
    const db2 = openMemoryDatabase(dbPath);
    const repo2 = new ProjectMemoryRepository(db2);
    repo2.createMemory({
      workspaceId: wsB.id,
      kind: 'note',
      title: 'Cambio reciente en carpeta B',
      content: 'Se agregó nueva sección al manual.',
    });
    db2.close();

    const chat2SecDelta = runTrackWorkspace(
      { workspacePaths: [folderA, folderB], conversationId: 'chat-2' },
      { dbPath },
    );
    expect(chat2SecDelta.injectSteps).toHaveLength(1);
    expect(chat2SecDelta.injectSteps![0].systemMessage.systemMessage).toContain('Cambio reciente en carpeta B');
  });
});
