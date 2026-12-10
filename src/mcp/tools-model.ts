import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { formatSessionStartMessage } from '../core/formatter.js';
import type { ProjectMemoryRepository } from '../core/repository.js';
import { APP_RESOURCE_URI, resolveActiveWorkspaceFromHost, resolveTargetWorkspace } from './helpers.js';

const memoryKindSchema = z.enum(['decision', 'note', 'convention', 'gotcha', 'milestone']);
const taskStatusSchema = z.enum(['todo', 'in_progress', 'blocked', 'done']);
const taskPrioritySchema = z.enum(['low', 'medium', 'high']);

export function registerModelTools(server: McpServer, repo: ProjectMemoryRepository): void {
  // 1. Obtener el estado completo del proyecto
  server.registerTool(
    'get_project_context',
    {
      title: 'Obtener contexto del proyecto',
      description:
        'Devuelve el estado vivo del proyecto: resumen, foco actual, stack, decisiones activas/fijadas, tareas y últimas entregas de otros chats.',
      inputSchema: {
        workspace_path: z
          .string()
          .optional()
          .describe('Ruta del proyecto actual (usa la indicada en el mensaje de SessionStart).'),
        workspace_id: z.string().optional().describe('ID interno del workspace si ya se conoce.'),
      },
    },
    async (args) => {
      const workspace = resolveTargetWorkspace(repo, args);
      const dashboard = repo.getDashboard(workspace.id);
      const summaryText = formatSessionStartMessage(
        workspace,
        dashboard.memories,
        dashboard.tasks,
        dashboard.handoffs,
        { maxChars: 6000, maxDecisions: 12, maxTasks: 15, maxHandoffs: 6 },
      );

      return {
        content: [{ type: 'text', text: summaryText }],
        structuredContent: dashboard as unknown as Record<string, unknown>,
      };
    },
  );

  // 2. Actualizar estado vivo y tareas del proyecto
  server.registerTool(
    'update_project_state',
    {
      title: 'Actualizar estado del proyecto',
      description:
        'Actualiza el resumen del proyecto, foco actual, stack tecnológico y/o crea o actualiza tareas compartidas entre chats.',
      inputSchema: {
        workspace_path: z.string().optional().describe('Ruta del proyecto actual.'),
        workspace_id: z.string().optional().describe('ID del workspace.'),
        summary: z.string().optional().describe('Resumen ejecutivo del proyecto.'),
        current_focus: z.string().optional().describe('Objetivo o foco actual del equipo/chats.'),
        tech_stack: z.array(z.string()).optional().describe('Lista de tecnologías principales.'),
        upsert_tasks: z
          .array(
            z.object({
              id: z.string().optional().describe('Si se indica, actualiza la tarea existente.'),
              title: z.string().min(1).describe('Título conciso de la tarea.'),
              description: z.string().optional().describe('Detalle breve o criterio de terminado.'),
              status: taskStatusSchema.optional().describe('Estado: todo, in_progress, blocked o done.'),
              priority: taskPrioritySchema.optional().describe('Prioridad: low, medium o high.'),
            }),
          )
          .optional()
          .describe('Tareas a crear o actualizar en esta misma operación.'),
        conversation_id: z.string().optional().describe('ID opcional de la conversación actual.'),
      },
    },
    async (args) => {
      const workspace = resolveTargetWorkspace(repo, args);
      const updatedWorkspace = repo.updateWorkspaceState(workspace.id, {
        summary: args.summary,
        currentFocus: args.current_focus,
        techStack: args.tech_stack,
      });

      const touchedTasks = [];
      if (args.upsert_tasks) {
        for (const t of args.upsert_tasks) {
          if (t.id) {
            touchedTasks.push(
              repo.updateTask(t.id, {
                title: t.title,
                description: t.description,
                status: t.status,
                priority: t.priority,
                ownerConversationId: args.conversation_id,
              }),
            );
          } else {
            touchedTasks.push(
              repo.createTask({
                workspaceId: workspace.id,
                title: t.title,
                description: t.description,
                status: t.status,
                priority: t.priority,
                ownerConversationId: args.conversation_id,
              }),
            );
          }
        }
      }

      const textLines = [
        `Estado actualizado para **${updatedWorkspace.name}** (${updatedWorkspace.path}).`,
        updatedWorkspace.summary ? `- Resumen: ${updatedWorkspace.summary}` : null,
        updatedWorkspace.currentFocus ? `- Foco actual: ${updatedWorkspace.currentFocus}` : null,
        touchedTasks.length > 0 ? `- Tareas actualizadas/creadas: ${touchedTasks.length}` : null,
      ].filter(Boolean);

      return {
        content: [{ type: 'text', text: textLines.join('\n') }],
        structuredContent: {
          workspace: updatedWorkspace,
          tasks: touchedTasks,
        } as Record<string, unknown>,
      };
    },
  );

  // 3. Guardar decisión de arquitectura (ADR ligero)
  server.registerTool(
    'save_decision',
    {
      title: 'Guardar decisión de arquitectura',
      description:
        'Registra una decisión técnica o de arquitectura persistente para que futuros chats la respeten. Permite reemplazar (supersede) una decisión previa y fijarla en SessionStart.',
      inputSchema: {
        workspace_path: z.string().optional().describe('Ruta del proyecto actual.'),
        workspace_id: z.string().optional().describe('ID del workspace.'),
        title: z.string().min(1).describe('Título corto de la decisión (ej. "Usar SQLite WAL con node:sqlite").'),
        decision: z.string().min(1).describe('Qué se decidió y cómo aplica en el proyecto.'),
        rationale: z.string().optional().describe('Por qué se eligió esta opción y qué alternativas se descartaron.'),
        tags: z.array(z.string()).optional().describe('Etiquetas temáticas (ej. ["arquitectura", "db"]).'),
        pinned: z
          .boolean()
          .optional()
          .describe('Si es true, la decisión se inyecta siempre al inicio de cada nuevo chat.'),
        supersedes_id: z
          .string()
          .optional()
          .describe('ID de una decisión anterior que queda marcada como reemplazada (superseded).'),
        conversation_id: z.string().optional().describe('ID opcional del chat que registra la decisión.'),
      },
    },
    async (args) => {
      const workspace = resolveTargetWorkspace(repo, args);
      const memory = repo.createMemory({
        workspaceId: workspace.id,
        kind: 'decision',
        title: args.title,
        content: args.decision,
        rationale: args.rationale,
        tags: args.tags,
        pinned: args.pinned ?? false,
        supersedesId: args.supersedes_id,
        sourceConversationId: args.conversation_id,
      });

      return {
        content: [
          {
            type: 'text',
            text: `Decisión guardada (${memory.id}): **${memory.title}**${memory.pinned ? ' [Fijada]' : ''}.`,
          },
        ],
        structuredContent: { memory } as Record<string, unknown>,
      };
    },
  );

  // 4. Guardar recuerdo general (nota, convención, gotcha, hito)
  server.registerTool(
    'save_memory',
    {
      title: 'Guardar recuerdo del proyecto',
      description:
        'Guarda una convención, nota técnica, advertencia (gotcha) o hito relevante en la memoria compartida del proyecto.',
      inputSchema: {
        workspace_path: z.string().optional().describe('Ruta del proyecto actual.'),
        workspace_id: z.string().optional().describe('ID del workspace.'),
        kind: memoryKindSchema.default('note').describe('Tipo: note, convention, gotcha, milestone o decision.'),
        title: z.string().min(1).describe('Título claro y buscable.'),
        content: z.string().min(1).describe('Contenido detallado del recuerdo.'),
        rationale: z.string().optional().describe('Contexto o motivo adicional.'),
        tags: z.array(z.string()).optional().describe('Etiquetas para facilitar el filtrado.'),
        pinned: z.boolean().optional().describe('Fijar para que aparezca siempre en SessionStart.'),
        conversation_id: z.string().optional().describe('ID opcional del chat.'),
      },
    },
    async (args) => {
      const workspace = resolveTargetWorkspace(repo, args);
      const memory = repo.createMemory({
        workspaceId: workspace.id,
        kind: args.kind,
        title: args.title,
        content: args.content,
        rationale: args.rationale,
        tags: args.tags,
        pinned: args.pinned ?? false,
        sourceConversationId: args.conversation_id,
      });

      return {
        content: [
          {
            type: 'text',
            text: `Recuerdo [${memory.kind}] guardado (${memory.id}): **${memory.title}**.`,
          },
        ],
        structuredContent: { memory } as Record<string, unknown>,
      };
    },
  );

  // 5. Registrar resumen de entrega de un chat (handoff)
  server.registerTool(
    'log_session_handoff',
    {
      title: 'Registrar entrega de sesión',
      description:
        'Registra el resumen de lo logrado en este chat (archivos modificados, próximos pasos y tareas completadas) para que el siguiente chat retome sin fricción.',
      inputSchema: {
        workspace_path: z.string().optional().describe('Ruta del proyecto actual.'),
        workspace_id: z.string().optional().describe('ID del workspace.'),
        title: z.string().min(1).describe('Título corto de la entrega (ej. "Implementación de login OAuth").'),
        summary: z.string().min(1).describe('Resumen conciso de cambios, hallazgos y estado final.'),
        files_touched: z.array(z.string()).optional().describe('Rutas relativas de archivos clave modificados.'),
        next_steps: z.array(z.string()).optional().describe('Próximos pasos sugeridos para futuros chats.'),
        complete_task_ids: z
          .array(z.string())
          .optional()
          .describe('IDs de tareas existentes que se deben marcar como done.'),
        conversation_id: z.string().optional().describe('ID opcional de la conversación actual.'),
      },
    },
    async (args) => {
      const workspace = resolveTargetWorkspace(repo, args);
      const handoff = repo.createHandoff({
        workspaceId: workspace.id,
        title: args.title,
        summary: args.summary,
        filesTouched: args.files_touched,
        nextSteps: args.next_steps,
        completeTaskIds: args.complete_task_ids,
        conversationId: args.conversation_id,
      });

      return {
        content: [
          {
            type: 'text',
            text: `Entrega registrada (${handoff.id}): **${handoff.title}**.`,
          },
        ],
        structuredContent: { handoff } as Record<string, unknown>,
      };
    },
  );

  // 6. Búsqueda full-text FTS5 en memoria histórica
  server.registerTool(
    'search_memory',
    {
      title: 'Buscar en la memoria del proyecto',
      description:
        'Realiza una búsqueda full-text (SQLite FTS5 con ranking BM25) sobre decisiones, notas, convenciones, advertencias y entregas históricas del proyecto.',
      inputSchema: {
        query: z.string().min(1).describe('Términos de búsqueda en lenguaje natural o palabras clave.'),
        workspace_path: z.string().optional().describe('Ruta del proyecto actual.'),
        workspace_id: z.string().optional().describe('ID del workspace.'),
        kind: z
          .enum(['all', 'decision', 'note', 'convention', 'gotcha', 'milestone', 'handoff'])
          .optional()
          .describe('Filtrar por tipo de registro.'),
        include_archived: z.boolean().optional().describe('Incluir recuerdos archivados.'),
        limit: z.number().int().min(1).max(50).optional().describe('Máximo de resultados (por defecto 15).'),
      },
    },
    async (args) => {
      const workspace = resolveTargetWorkspace(repo, args);
      const hits = repo.search(workspace.id, args.query, {
        kind: args.kind ?? 'all',
        includeArchived: args.include_archived ?? false,
        limit: args.limit ?? 15,
      });

      if (hits.length === 0) {
        return {
          content: [
            {
              type: 'text',
              text: `No se encontraron coincidencias para "${args.query}" en **${workspace.name}**.`,
            },
          ],
          structuredContent: { workspace, query: args.query, hits: [] } as Record<string, unknown>,
        };
      }

      const formatted = hits
        .map(
          (hit, idx) =>
            `${idx + 1}. [${hit.kind}] **${hit.title}** (${hit.id})${hit.pinned ? ' 📌' : ''}\n   ${hit.snippet}`,
        )
        .join('\n');

      return {
        content: [
          {
            type: 'text',
            text: `Se encontraron ${hits.length} resultado(s) para "${args.query}" en **${workspace.name}**:\n\n${formatted}`,
          },
        ],
        structuredContent: { workspace, query: args.query, hits } as Record<string, unknown>,
      };
    },
  );

  // 7. Abrir panel visual de Memoria de Proyecto (MCP App en aux_pane y global)
  server.registerTool(
    'open_memory_panel',
    {
      title: 'Memoria de Proyecto',
      description:
        'Abre el panel visual interactivo de Memoria de Proyecto en el panel lateral para ver, buscar, fijar, editar o eliminar recuerdos, decisiones y tareas en tiempo real.',
      inputSchema: {
        workspace_path: z.string().optional().describe('Ruta opcional del proyecto a inspeccionar.'),
        workspace_id: z.string().optional().describe('ID opcional del workspace a inspeccionar.'),
        query: z.string().optional().describe('Búsqueda inicial opcional para prefiltrar el panel.'),
      },
      _meta: {
        ui: { resourceUri: APP_RESOURCE_URI },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'Memoria de Proyecto' },
            { type: 'global', title: 'Memoria de Proyecto' },
          ],
        },
      },
    },
    async (args) => {
      const workspace = await resolveActiveWorkspaceFromHost(server, repo, args);

      const dashboard = repo.getDashboard(workspace?.id);
      const initialHits =
        args.query && dashboard.activeWorkspace
          ? repo.search(dashboard.activeWorkspace.id, args.query, { limit: 30 })
          : null;

      const summary = dashboard.activeWorkspace
        ? `Panel de Memoria de Proyecto abierto para **${dashboard.activeWorkspace.name}** (${dashboard.stats.totalMemories} recuerdos, ${dashboard.stats.activeTasksCount} tareas activas, ${dashboard.stats.handoffsCount} entregas).`
        : 'Panel de Memoria de Proyecto abierto. Aún no hay proyectos registrados.';

      return {
        content: [{ type: 'text', text: summary }],
        structuredContent: {
          ...dashboard,
          initialQuery: args.query ?? '',
          initialHits,
        } as unknown as Record<string, unknown>,
      };
    },
  );

  // 8. Compactar e higienizar la memoria del proyecto
  server.registerTool(
    'compact_memory',
    {
      title: 'Compactar memoria del proyecto',
      description:
        'Limpia actividad expirada (>24h), elimina tareas completadas antiguas (>14 días) y consolida entregas antiguas en un único hito (milestone) conservando las últimas 5 intactas.',
      inputSchema: {
        workspace_path: z.string().optional().describe('Ruta del proyecto actual.'),
        workspace_id: z.string().optional().describe('ID del workspace.'),
        done_task_max_age_days: z
          .number()
          .int()
          .min(1)
          .max(365)
          .optional()
          .describe('Antigüedad en días para purgar tareas done (por defecto 14).'),
        keep_recent_handoffs: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe('Cantidad de entregas recientes a conservar intactas (por defecto 5).'),
        activity_max_age_hours: z
          .number()
          .int()
          .min(1)
          .max(168)
          .optional()
          .describe('Antigüedad en horas para purgar actividad reciente (por defecto 24).'),
      },
    },
    async (args) => {
      const workspace = resolveTargetWorkspace(repo, args);
      const result = repo.compactWorkspace(workspace.id, {
        doneTaskMaxAgeDays: args.done_task_max_age_days,
        keepRecentHandoffs: args.keep_recent_handoffs,
        activityMaxAgeHours: args.activity_max_age_hours,
      });

      const nothingToClean =
        result.purgedActivity === 0 &&
        result.deletedDoneTasks === 0 &&
        result.consolidatedHandoffs === 0;

      const text = nothingToClean
        ? `La memoria de **${workspace.name}** ya está compacta (no había elementos antiguos por limpiar).`
        : [
            `Memoria compactada para **${workspace.name}**:`,
            `- Actividad expirada purgada: ${result.purgedActivity}`,
            `- Tareas completadas antiguas eliminadas: ${result.deletedDoneTasks}`,
            `- Entregas consolidadas en hito: ${result.consolidatedHandoffs}${result.createdMilestoneId ? ` (${result.createdMilestoneId})` : ''}`,
          ].join('\n');

      return {
        content: [{ type: 'text', text }],
        structuredContent: { workspace, result } as Record<string, unknown>,
      };
    },
  );
}
