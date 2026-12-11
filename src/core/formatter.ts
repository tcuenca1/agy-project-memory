import type {
  MemoryRecord,
  RecentActivityRecord,
  SecondaryWorkspaceContext,
  SessionHandoffRecord,
  TaskRecord,
  WorkspaceRecord,
} from './types.js';

const KIND_LABELS: Record<MemoryRecord['kind'], string> = {
  decision: 'Decisión',
  note: 'Nota',
  convention: 'Convención',
  gotcha: 'Advertencia',
  milestone: 'Hito',
};

const TASK_STATUS_ICONS: Record<TaskRecord['status'], string> = {
  in_progress: '🔄',
  blocked: '⛔',
  todo: '⬜',
  done: '✅',
};

function clip(text: string, maxLen: number): string {
  const singleLine = text.replace(/\s+/g, ' ').trim();
  if (singleLine.length <= maxLen) return singleLine;
  return `${singleLine.slice(0, Math.max(0, maxLen - 1)).trimEnd()}…`;
}

function shortDate(iso: string): string {
  return iso.slice(0, 10);
}

export interface FormatContextOptions {
  maxChars?: number;
  maxDecisions?: number;
  maxTasks?: number;
  maxHandoffs?: number;
}

/**
 * Construye el `systemMessage` compacto que inyecta el hook `SessionStart`.
 * Prioriza elementos fijados (pinned), decisiones activas, tareas abiertas y handoffs recientes,
 * respetando un presupuesto estricto de caracteres para no inflar la ventana de contexto.
 */
export function formatSessionStartMessage(
  workspace: WorkspaceRecord,
  memories: MemoryRecord[],
  tasks: TaskRecord[],
  handoffs: SessionHandoffRecord[],
  options?: FormatContextOptions & {
    recentActivity?: RecentActivityRecord[];
    secondaryContexts?: SecondaryWorkspaceContext[];
  },
): string {
  const maxChars = options?.maxChars ?? 3200;
  const maxDecisions = options?.maxDecisions ?? 6;
  const maxTasks = options?.maxTasks ?? 8;
  const maxHandoffs = options?.maxHandoffs ?? 3;
  const recentActivity = options?.recentActivity ?? [];
  const secondaryContexts = options?.secondaryContexts ?? [];

  const activeMemories = memories.filter((m) => m.status === 'active');
  const activeTasks = tasks.filter((t) => t.status !== 'done');

  const isEmpty =
    !workspace.summary &&
    !workspace.currentFocus &&
    workspace.techStack.length === 0 &&
    activeMemories.length === 0 &&
    activeTasks.length === 0 &&
    handoffs.length === 0 &&
    recentActivity.length === 0 &&
    secondaryContexts.length === 0;

  const header = `[Memoria de Proyecto · ${workspace.name} | workspace_path: ${workspace.path}]`;

  if (isEmpty) {
    return [
      header,
      'Aún no hay memoria guardada para este proyecto. Si completas un hito, tomas una decisión de arquitectura o defines tareas clave, inicialízala con `update_project_state`, `save_decision` o `log_session_handoff`.',
    ].join('\n');
  }

  const sections: string[] = [header];

  // 1. Estado vivo del proyecto
  const stateLines: string[] = [];
  if (workspace.summary) {
    stateLines.push(`- **Resumen:** ${clip(workspace.summary, 280)}`);
  }
  if (workspace.currentFocus) {
    stateLines.push(`- **Foco actual:** ${clip(workspace.currentFocus, 220)}`);
  }
  if (workspace.techStack.length > 0) {
    stateLines.push(`- **Stack:** ${workspace.techStack.join(', ')}`);
  }
  if (workspace.additionalPaths.length > 0) {
    stateLines.push(`- **Carpetas vinculadas:** ${workspace.additionalPaths.join(', ')}`);
  }
  if (stateLines.length > 0) {
    sections.push(stateLines.join('\n'));
  }

  // 2. Recuerdos fijados y decisiones recientes
  const pinned = activeMemories.filter((m) => m.pinned);
  const nonPinnedDecisions = activeMemories.filter((m) => !m.pinned && m.kind === 'decision');
  const nonPinnedOthers = activeMemories.filter((m) => !m.pinned && m.kind !== 'decision');

  const highlighted: MemoryRecord[] = [
    ...pinned,
    ...nonPinnedDecisions.slice(0, maxDecisions),
  ];

  if (highlighted.length < maxDecisions && nonPinnedOthers.length > 0) {
    highlighted.push(...nonPinnedOthers.slice(0, maxDecisions - highlighted.length));
  }

  if (highlighted.length > 0) {
    const lines = ['**Decisiones y recuerdos clave:**'];
    for (const mem of highlighted) {
      const pinBadge = mem.pinned ? '📌 ' : '';
      const kindLabel = KIND_LABELS[mem.kind];
      const rationaleSnippet = mem.rationale ? ` (Motivo: ${clip(mem.rationale, 100)})` : '';
      lines.push(
        `- ${pinBadge}[${kindLabel}] **${clip(mem.title, 90)}**: ${clip(mem.content, 160)}${rationaleSnippet}`,
      );
    }
    sections.push(lines.join('\n'));
  }

  // 3. Tareas activas / pendientes / bloqueadas
  if (activeTasks.length > 0) {
    const lines = ['**Tareas activas:**'];
    for (const task of activeTasks.slice(0, maxTasks)) {
      const icon = TASK_STATUS_ICONS[task.status];
      const prio = task.priority === 'high' ? ' [Alta]' : '';
      const desc = task.description ? ` — ${clip(task.description, 100)}` : '';
      lines.push(`- ${icon} ${clip(task.title, 90)}${prio}${desc}`);
    }
    if (activeTasks.length > maxTasks) {
      lines.push(`- … y ${activeTasks.length - maxTasks} tarea(s) adicional(es).`);
    }
    sections.push(lines.join('\n'));
  }

  // 4. Últimas entregas de otros chats (handoffs)
  if (handoffs.length > 0) {
    const lines = ['**Últimas entregas de otros chats:**'];
    for (const h of handoffs.slice(0, maxHandoffs)) {
      const next = h.nextSteps.length > 0 ? ` | Siguiente: ${clip(h.nextSteps[0], 90)}` : '';
      lines.push(`- (${shortDate(h.createdAt)}) **${clip(h.title, 80)}**: ${clip(h.summary, 150)}${next}`);
    }
    sections.push(lines.join('\n'));
  }

  // 5. Actividad reciente sin handoff (< 24h)
  if (recentActivity.length > 0) {
    const uniqueFiles = [...new Set(recentActivity.map((a) => a.filePath))];
    const shown = uniqueFiles.slice(0, 8).join(', ');
    const extra = uniqueFiles.length > 8 ? ` (+${uniqueFiles.length - 8} más)` : '';
    sections.push(`**Archivos modificados recientemente en otros chats:** ${shown}${extra}`);
  }

  // 6. Contexto compacto de carpetas secundarias con memoria propia
  if (secondaryContexts.length > 0) {
    const lines = ['**Contexto de carpetas adicionales vinculadas:**'];
    for (const sec of secondaryContexts.slice(0, 3)) {
      const parts: string[] = [];
      if (sec.workspace.currentFocus) parts.push(`Foco: ${clip(sec.workspace.currentFocus, 110)}`);
      else if (sec.workspace.summary) parts.push(clip(sec.workspace.summary, 130));
      if (sec.latestHandoff) {
        parts.push(`Última entrega: ${clip(sec.latestHandoff.title, 70)}`);
      }
      if (sec.pinnedMemories.length > 0) {
        parts.push(`Fijado: ${clip(sec.pinnedMemories[0].title, 60)}`);
      }
      lines.push(`- **${sec.workspace.name}** (${sec.workspace.path}): ${parts.join(' · ')}`);
    }
    sections.push(lines.join('\n'));
  }

  const footer =
    'Usa `search_memory` para consultar detalles históricos y registra decisiones o entregas con `save_decision`, `update_project_state` y `log_session_handoff`.';
  sections.push(footer);

  const fullText = sections.join('\n\n');
  if (fullText.length <= maxChars) {
    return fullText;
  }

  const truncationSuffix = `\n… (contexto truncado; usa \`search_memory\` o \`get_project_context\` para ver el detalle completo)\n\n${footer}`;
  const budget = Math.max(200, maxChars - truncationSuffix.length);
  return `${fullText.slice(0, budget).trimEnd()}${truncationSuffix}`;
}

/**
 * Formatea un bloque delta ultracompacto para `PreInvocation` cuando otro chat
 * (o el usuario desde la UI) modificó la memoria del proyecto desde el último turno.
 */
export function formatDeltaUpdateMessage(
  workspace: WorkspaceRecord,
  delta: {
    memories: MemoryRecord[];
    tasks: TaskRecord[];
    handoffs: SessionHandoffRecord[];
    recentActivity?: RecentActivityRecord[];
  },
  maxChars = 1500,
): string {
  const sections: string[] = [
    `[Actualización de Memoria · ${workspace.name} | workspace_path: ${workspace.path}]`,
  ];

  const recentActivity = delta.recentActivity ?? [];
  const hasSpecificItems =
    delta.memories.length > 0 ||
    delta.tasks.length > 0 ||
    delta.handoffs.length > 0 ||
    recentActivity.length > 0;

  if (!hasSpecificItems) {
    const stateLines: string[] = [];
    if (workspace.currentFocus) {
      stateLines.push(`- **Foco actual:** ${clip(workspace.currentFocus, 200)}`);
    }
    if (workspace.summary) {
      stateLines.push(`- **Resumen:** ${clip(workspace.summary, 220)}`);
    }
    if (stateLines.length > 0) {
      sections.push(stateLines.join('\n'));
    } else {
      sections.push('El estado o los registros de este proyecto fueron modificados en otro chat o desde el panel lateral.');
    }
  } else {
    if (workspace.currentFocus) {
      sections.push(`- **Foco actual:** ${clip(workspace.currentFocus, 180)}`);
    }

    if (delta.memories.length > 0) {
      const lines = ['**Decisiones/recuerdos nuevos o actualizados:**'];
      for (const mem of delta.memories.slice(0, 5)) {
        const pin = mem.pinned ? '📌 ' : '';
        lines.push(`- ${pin}[${KIND_LABELS[mem.kind]}] **${clip(mem.title, 80)}**: ${clip(mem.content, 130)}`);
      }
      sections.push(lines.join('\n'));
    }

    if (delta.tasks.length > 0) {
      const lines = ['**Tareas actualizadas:**'];
      for (const t of delta.tasks.slice(0, 5)) {
        lines.push(`- ${TASK_STATUS_ICONS[t.status]} ${clip(t.title, 90)} (${t.status})`);
      }
      sections.push(lines.join('\n'));
    }

    if (delta.handoffs.length > 0) {
      const lines = ['**Nuevas entregas de otros chats:**'];
      for (const h of delta.handoffs.slice(0, 3)) {
        lines.push(`- **${clip(h.title, 80)}**: ${clip(h.summary, 140)}`);
      }
      sections.push(lines.join('\n'));
    }

    if (recentActivity.length > 0) {
      const uniqueFiles = [...new Set(recentActivity.map((a) => a.filePath))];
      const shown = uniqueFiles.slice(0, 8).join(', ');
      const extra = uniqueFiles.length > 8 ? ` (+${uniqueFiles.length - 8} más)` : '';
      sections.push(`**Actividad reciente en otros chats:** editó ${shown}${extra}`);
    }
  }

  const fullText = sections.join('\n\n');
  if (fullText.length <= maxChars) {
    return fullText;
  }

  const suffix = '\n… (usa `get_project_context` para ver el detalle completo)';
  return `${fullText.slice(0, Math.max(150, maxChars - suffix.length)).trimEnd()}${suffix}`;
}
