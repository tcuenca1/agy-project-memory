import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { resolveWorkspaceList } from '../core/paths.js';
import type { ProjectMemoryRepository } from '../core/repository.js';
import type { WorkspaceRecord } from '../core/types.js';

export const APP_RESOURCE_URI = 'ui://agy-project-memory/app.html';
export const APP_MIME_TYPE = 'text/html;profile=mcp-app';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function resolveTargetWorkspace(
  repo: ProjectMemoryRepository,
  input?: { workspace_id?: string; workspace_path?: string },
): WorkspaceRecord {
  if (input?.workspace_id?.trim()) {
    const byId = repo.getWorkspaceById(input.workspace_id.trim());
    if (!byId) {
      throw new Error(`No se encontró un proyecto con workspace_id="${input.workspace_id}".`);
    }
    repo.touchWorkspace(byId.id);
    return byId;
  }

  if (input?.workspace_path?.trim()) {
    return repo.ensureWorkspace(input.workspace_path.trim());
  }

  const recent = repo.getMostRecentWorkspace();
  if (recent) {
    return recent;
  }

  return repo.ensureWorkspace(process.cwd());
}

/**
 * Resuelve el workspace activo para el panel visual (`open_memory_panel` y `app_get_dashboard`).
 * Prioridad:
 * 1. `workspace_id` o `workspace_path` explícitos.
 * 2. MCP `roots/list` del host (si Antigravity expone las raíces del workspace activo).
 * 3. Último workspace activo registrado por `SessionStart` o `PreInvocation`.
 */
export async function resolveActiveWorkspaceFromHost(
  server: McpServer,
  repo: ProjectMemoryRepository,
  input?: { workspace_id?: string; workspace_path?: string },
): Promise<WorkspaceRecord | null> {
  if (input?.workspace_id?.trim() || input?.workspace_path?.trim()) {
    return resolveTargetWorkspace(repo, input);
  }

  try {
    const caps = server.server.getClientCapabilities();
    if (caps?.roots) {
      const { roots } = await server.server.listRoots();
      const filePaths = (roots ?? [])
        .filter((r) => r.uri?.startsWith('file://'))
        .map((r) => {
          try {
            return fileURLToPath(r.uri);
          } catch {
            return '';
          }
        })
        .filter(Boolean);

      const resolvedList = resolveWorkspaceList(filePaths);
      if (resolvedList.length > 0) {
        const primary = repo.ensureWorkspace(resolvedList[0].path);
        repo.setAdditionalPaths(
          primary.id,
          resolvedList.slice(1).map((w) => w.path),
        );
        return repo.getWorkspaceById(primary.id);
      }
    }
  } catch {
    // Si el host no responde roots/list, continuar al fallback de último workspace activo.
  }

  return repo.getMostRecentWorkspace();
}

export function loadAppHtml(): string {
  const overridePath = process.env.AGY_MEMORY_APP_HTML?.trim();
  const candidates = [
    overridePath,
    path.resolve(__dirname, '../ui/index.html'),
    path.resolve(__dirname, '../../dist/ui/index.html'),
  ].filter((p): p is string => Boolean(p));

  for (const filePath of candidates) {
    if (fs.existsSync(filePath)) {
      return fs.readFileSync(filePath, 'utf8');
    }
  }

  return `<!doctype html>
<html lang="es">
  <head><meta charset="utf-8" /><title>Memoria de Proyecto</title></head>
  <body style="font-family: system-ui, sans-serif; padding: 20px;">
    <h2>Interfaz de Memoria de Proyecto no compilada</h2>
    <p>Ejecuta <code>npm run build</code> para generar <code>dist/ui/index.html</code>.</p>
  </body>
</html>`;
}
