import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it } from 'vitest';
import { openMemoryDatabase } from '../src/core/db.js';
import { ProjectMemoryRepository } from '../src/core/repository.js';
import { APP_MIME_TYPE, APP_RESOURCE_URI } from '../src/mcp/helpers.js';
import { createMemoryMcpServer } from '../src/mcp/server.js';

describe('Servidor MCP y Herramientas Modelo/App', () => {
  it('expone herramientas, metadatos de MCP App (aux_pane/global), app-only y recurso HTML', async () => {
    const db = openMemoryDatabase(':memory:');
    const repo = new ProjectMemoryRepository(db);
    const server = createMemoryMcpServer(repo);

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '1.0.0' });

    await server.connect(serverTransport);
    await client.connect(clientTransport);

    // 1. Verificar listado de herramientas y metadatos
    const { tools } = await client.listTools();
    const openPanelTool = tools.find((t) => t.name === 'open_memory_panel');
    expect(openPanelTool).toBeDefined();
    expect(openPanelTool?._meta).toMatchObject({
      ui: { resourceUri: APP_RESOURCE_URI },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'Memoria de Proyecto' },
          { type: 'global', title: 'Memoria de Proyecto' },
        ],
      },
    });

    const appOnlyTool = tools.find((t) => t.name === 'app_toggle_pin');
    expect(appOnlyTool?._meta).toEqual({ ui: { visibility: ['app'] } });

    // 2. Verificar recurso UI single-file
    const resource = await client.readResource({ uri: APP_RESOURCE_URI });
    expect(resource.contents).toHaveLength(1);
    expect(resource.contents[0].mimeType).toBe(APP_MIME_TYPE);
    const html = 'text' in resource.contents[0] ? resource.contents[0].text : '';
    expect(html.toLowerCase()).toContain('<!doctype html>');

    // 3. Flujo completo de herramientas de agente
    const wsPath = '/tmp/mcp-integration-project';
    await client.callTool({
      name: 'update_project_state',
      arguments: {
        workspace_path: wsPath,
        summary: 'Proyecto de prueba MCP.',
        current_focus: 'Pruebas de integración',
        tech_stack: ['TypeScript', 'MCP'],
        upsert_tasks: [{ title: 'Verificar FTS5', priority: 'high', status: 'in_progress' }],
      },
    });

    const decRes = await client.callTool({
      name: 'save_decision',
      arguments: {
        workspace_path: wsPath,
        title: 'Empaquetar UI con vite-plugin-singlefile',
        decision: 'Generar un solo HTML autocontenido para cumplir la CSP del iframe.',
        rationale: 'La CSP por defecto bloquea scripts externos.',
        tags: ['ui', 'csp'],
        pinned: true,
      },
    });
    const savedMem = (decRes.structuredContent as { memory: { id: string; workspaceId: string } }).memory;
    expect(savedMem.id).toMatch(/^mem_/);

    await client.callTool({
      name: 'log_session_handoff',
      arguments: {
        workspace_path: wsPath,
        title: 'Integración MCP completada',
        summary: 'Todas las herramientas y recursos validados.',
        files_touched: ['src/mcp/server.ts'],
        next_steps: ['Publicar en GitHub'],
      },
    });

    const searchRes = await client.callTool({
      name: 'search_memory',
      arguments: { workspace_path: wsPath, query: 'singlefile' },
    });
    const hits = (searchRes.structuredContent as { hits: Array<{ id: string }> }).hits;
    expect(hits).toHaveLength(1);
    expect(hits[0].id).toBe(savedMem.id);

    // 4. Entrypoint open_memory_panel llamado con {} (como hace Antigravity)
    const panelRes = await client.callTool({
      name: 'open_memory_panel',
      arguments: {},
    });
    const panelData = panelRes.structuredContent as {
      activeWorkspace: { id: string } | null;
      memories: unknown[];
    };
    expect(panelData.activeWorkspace?.id).toBe(savedMem.workspaceId);
    expect(panelData.memories).toHaveLength(1);

    // 5. Herramientas app-only: toggle pin + delete
    const pinRes = await client.callTool({
      name: 'app_toggle_pin',
      arguments: { workspace_id: savedMem.workspaceId, id: savedMem.id, pinned: false },
    });
    expect((pinRes.structuredContent as { memory: { pinned: boolean } }).memory.pinned).toBe(false);

    const delRes = await client.callTool({
      name: 'app_delete_memory',
      arguments: { workspace_id: savedMem.workspaceId, id: savedMem.id },
    });
    expect((delRes.structuredContent as { deleted: boolean }).deleted).toBe(true);

    // 6. Herramientas de compactación (modelo + app-only)
    const compactModelRes = await client.callTool({
      name: 'compact_memory',
      arguments: { workspace_path: wsPath },
    });
    expect((compactModelRes.structuredContent as { result: { consolidatedHandoffs: number } }).result.consolidatedHandoffs).toBe(0);

    const compactAppRes = await client.callTool({
      name: 'app_compact_memory',
      arguments: { workspace_id: savedMem.workspaceId },
    });
    expect((compactAppRes.structuredContent as { result: { purgedActivity: number } }).result.purgedActivity).toBe(0);

    await client.close();
    await server.close();
    db.close();
  });
});
