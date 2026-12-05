import { describe, expect, it } from 'vitest';
import { openMemoryDatabase } from '../src/core/db.js';
import { buildFtsQuery, ProjectMemoryRepository } from '../src/core/repository.js';

describe('Búsqueda Full-Text FTS5 y Triggers', () => {
  it('encuentra resultados ignorando tildes y soporta búsqueda por prefijo', () => {
    const db = openMemoryDatabase(':memory:');
    const repo = new ProjectMemoryRepository(db);
    const ws = repo.ensureWorkspace('/tmp/proyecto-fts');

    repo.createMemory({
      workspaceId: ws.id,
      kind: 'decision',
      title: 'Autenticación con OAuth2 y PKCE',
      content: 'Se usa flujo Authorization Code con PKCE para clientes de escritorio.',
      rationale: 'Evita exponer client_secret en el binario.',
      tags: ['seguridad', 'oauth'],
    });

    const accentHits = repo.search(ws.id, 'autenticacion');
    expect(accentHits).toHaveLength(1);
    expect(accentHits[0].title).toContain('Autenticación');

    const prefixHits = repo.search(ws.id, 'escritor');
    expect(prefixHits).toHaveLength(1);

    db.close();
  });

  it('sincroniza automáticamente el índice FTS5 en UPDATE y DELETE', () => {
    const db = openMemoryDatabase(':memory:');
    const repo = new ProjectMemoryRepository(db);
    const ws = repo.ensureWorkspace('/tmp/proyecto-fts-sync');

    const mem = repo.createMemory({
      workspaceId: ws.id,
      kind: 'note',
      title: 'Cache con Redis',
      content: 'TTL por defecto de 5 minutos.',
    });

    expect(repo.search(ws.id, 'Redis')).toHaveLength(1);

    repo.updateMemory(mem.id, {
      title: 'Cache en memoria LRU',
      content: 'Se reemplazó por mapa LRU local sin dependencias externas.',
    });

    expect(repo.search(ws.id, 'Redis')).toHaveLength(0);
    expect(repo.search(ws.id, 'LRU')).toHaveLength(1);

    repo.deleteMemory(mem.id);
    expect(repo.search(ws.id, 'LRU')).toHaveLength(0);

    db.close();
  });

  it('busca en recuerdos y handoffs simultáneamente respetando aislamiento por workspace', () => {
    const db = openMemoryDatabase(':memory:');
    const repo = new ProjectMemoryRepository(db);
    const ws1 = repo.ensureWorkspace('/tmp/ws-uno');
    const ws2 = repo.ensureWorkspace('/tmp/ws-dos');

    repo.createMemory({
      workspaceId: ws1.id,
      kind: 'gotcha',
      title: 'Deadlock en SQLite sin busy_timeout',
      content: 'Configurar PRAGMA busy_timeout = 5000 evita errores SQLITE_BUSY.',
    });

    repo.createHandoff({
      workspaceId: ws1.id,
      title: 'Ajuste de concurrencia SQLite',
      summary: 'Activado modo WAL y busy_timeout para el hook SessionStart.',
      filesTouched: ['src/core/db.ts'],
    });

    repo.createMemory({
      workspaceId: ws2.id,
      kind: 'note',
      title: 'SQLite en otro proyecto',
      content: 'Este recuerdo pertenece a ws2 y no debe aparecer en ws1.',
    });

    const allHits = repo.search(ws1.id, 'SQLite');
    expect(allHits).toHaveLength(2);
    expect(allHits.every((h) => h.workspaceId === ws1.id)).toBe(true);

    const onlyHandoffs = repo.search(ws1.id, 'SQLite', { kind: 'handoff' });
    expect(onlyHandoffs).toHaveLength(1);
    expect(onlyHandoffs[0].source).toBe('handoff');

    db.close();
  });

  it('sanitiza caracteres especiales sin lanzar errores de sintaxis FTS5', () => {
    const db = openMemoryDatabase(':memory:');
    const repo = new ProjectMemoryRepository(db);
    const ws = repo.ensureWorkspace('/tmp/ws-special');

    repo.createMemory({
      workspaceId: ws.id,
      kind: 'note',
      title: 'Ruta src/core/db.ts y C++',
      content: 'Evitar node-gyp y dependencias nativas C++ en Windows.',
    });

    expect(buildFtsQuery('   ')).toBeNull();
    expect(() => repo.search(ws.id, 'C++ "sin cerrar (test) foo:bar')).not.toThrow();
    expect(repo.search(ws.id, 'node-gyp')).toHaveLength(1);

    db.close();
  });
});
