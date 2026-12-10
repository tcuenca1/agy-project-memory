import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ProjectMemoryRepository } from '../core/repository.js';
import { resolveActiveWorkspaceFromHost } from './helpers.js';

const APP_ONLY_META = { ui: { visibility: ['app'] } };

const memoryKindSchema = z.enum(['decision', 'note', 'convention', 'gotcha', 'milestone']);
const memoryStatusSchema = z.enum(['active', 'superseded', 'archived']);
const taskStatusSchema = z.enum(['todo', 'in_progress', 'blocked', 'done']);
const taskPrioritySchema = z.enum(['low', 'medium', 'high']);

export function registerAppTools(server: McpServer, repo: ProjectMemoryRepository): void {
  server.registerTool(
    'app_get_dashboard',
    {
      title: 'Cargar panel de memoria',
      description: 'Devuelve workspaces, recuerdos, tareas y entregas para la interfaz visual.',
      inputSchema: {
        workspace_id: z.string().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const workspace = await resolveActiveWorkspaceFromHost(server, repo, args);
      const dashboard = repo.getDashboard(workspace?.id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: dashboard as unknown as Record<string, unknown>,
      };
    },
  );

  server.registerTool(
    'app_search_memory',
    {
      title: 'Buscar memoria desde la UI',
      description: 'Ejecuta búsqueda FTS5 para la interfaz visual.',
      inputSchema: {
        workspace_id: z.string().min(1),
        query: z.string(),
        kind: z.enum(['all', 'decision', 'note', 'convention', 'gotcha', 'milestone', 'handoff']).optional(),
        include_archived: z.boolean().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const hits = repo.search(args.workspace_id, args.query, {
        kind: args.kind ?? 'all',
        includeArchived: args.include_archived ?? true,
        limit: 50,
      });
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { hits } as Record<string, unknown>,
      };
    },
  );

  server.registerTool(
    'app_upsert_memory',
    {
      title: 'Crear o editar recuerdo desde la UI',
      description: 'Crea o actualiza un recuerdo/decisión y devuelve el dashboard actualizado.',
      inputSchema: {
        workspace_id: z.string().min(1),
        id: z.string().optional(),
        kind: memoryKindSchema,
        title: z.string().min(1),
        content: z.string().min(1),
        rationale: z.string().optional(),
        tags: z.array(z.string()).optional(),
        status: memoryStatusSchema.optional(),
        pinned: z.boolean().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const memory = args.id
        ? repo.updateMemory(args.id, {
            kind: args.kind,
            title: args.title,
            content: args.content,
            rationale: args.rationale,
            tags: args.tags,
            status: args.status,
            pinned: args.pinned,
          })
        : repo.createMemory({
            workspaceId: args.workspace_id,
            kind: args.kind,
            title: args.title,
            content: args.content,
            rationale: args.rationale,
            tags: args.tags,
            pinned: args.pinned,
          });

      const dashboard = repo.getDashboard(args.workspace_id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { memory, dashboard } as unknown as Record<string, unknown>,
      };
    },
  );

  server.registerTool(
    'app_toggle_pin',
    {
      title: 'Fijar o desfijar recuerdo',
      description: 'Alterna el estado pinned de un recuerdo.',
      inputSchema: {
        workspace_id: z.string().min(1),
        id: z.string().min(1),
        pinned: z.boolean().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const memory = repo.togglePin(args.id, args.pinned);
      const dashboard = repo.getDashboard(args.workspace_id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { memory, dashboard } as unknown as Record<string, unknown>,
      };
    },
  );

  server.registerTool(
    'app_delete_memory',
    {
      title: 'Eliminar recuerdo',
      description: 'Elimina un recuerdo o decisión por ID.',
      inputSchema: {
        workspace_id: z.string().min(1),
        id: z.string().min(1),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const deleted = repo.deleteMemory(args.id);
      const dashboard = repo.getDashboard(args.workspace_id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { deleted, dashboard } as unknown as Record<string, unknown>,
      };
    },
  );

  server.registerTool(
    'app_update_project_state',
    {
      title: 'Actualizar estado del proyecto desde la UI',
      description: 'Actualiza resumen, foco actual y stack tecnológico del workspace.',
      inputSchema: {
        workspace_id: z.string().min(1),
        name: z.string().optional(),
        summary: z.string().optional(),
        current_focus: z.string().optional(),
        tech_stack: z.array(z.string()).optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      repo.updateWorkspaceState(args.workspace_id, {
        name: args.name,
        summary: args.summary,
        currentFocus: args.current_focus,
        techStack: args.tech_stack,
      });
      const dashboard = repo.getDashboard(args.workspace_id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { dashboard } as unknown as Record<string, unknown>,
      };
    },
  );

  server.registerTool(
    'app_upsert_task',
    {
      title: 'Crear o editar tarea desde la UI',
      description: 'Crea o actualiza una tarea del workspace.',
      inputSchema: {
        workspace_id: z.string().min(1),
        id: z.string().optional(),
        title: z.string().min(1),
        description: z.string().optional(),
        status: taskStatusSchema.optional(),
        priority: taskPrioritySchema.optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const task = args.id
        ? repo.updateTask(args.id, {
            title: args.title,
            description: args.description,
            status: args.status,
            priority: args.priority,
          })
        : repo.createTask({
            workspaceId: args.workspace_id,
            title: args.title,
            description: args.description,
            status: args.status,
            priority: args.priority,
          });

      const dashboard = repo.getDashboard(args.workspace_id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { task, dashboard } as unknown as Record<string, unknown>,
      };
    },
  );

  server.registerTool(
    'app_delete_task',
    {
      title: 'Eliminar tarea desde la UI',
      description: 'Elimina una tarea por ID.',
      inputSchema: {
        workspace_id: z.string().min(1),
        id: z.string().min(1),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const deleted = repo.deleteTask(args.id);
      const dashboard = repo.getDashboard(args.workspace_id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { deleted, dashboard } as unknown as Record<string, unknown>,
      };
    },
  );

  server.registerTool(
    'app_delete_handoff',
    {
      title: 'Eliminar entrega de sesión',
      description: 'Elimina un handoff histórico por ID.',
      inputSchema: {
        workspace_id: z.string().min(1),
        id: z.string().min(1),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const deleted = repo.deleteHandoff(args.id);
      const dashboard = repo.getDashboard(args.workspace_id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { deleted, dashboard } as unknown as Record<string, unknown>,
      };
    },
  );

  server.registerTool(
    'app_compact_memory',
    {
      title: 'Compactar memoria desde la UI',
      description: 'Ejecuta la limpieza y consolidación de historial del workspace activo.',
      inputSchema: {
        workspace_id: z.string().min(1),
        done_task_max_age_days: z.number().int().min(1).max(365).optional(),
        keep_recent_handoffs: z.number().int().min(1).max(50).optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const result = repo.compactWorkspace(args.workspace_id, {
        doneTaskMaxAgeDays: args.done_task_max_age_days,
        keepRecentHandoffs: args.keep_recent_handoffs,
      });
      const dashboard = repo.getDashboard(args.workspace_id);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { result, dashboard } as unknown as Record<string, unknown>,
      };
    },
  );
}
