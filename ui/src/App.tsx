import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  App as McpApp,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import type {
  MemoryKind,
  MemoryRecord,
  MemoryStatus,
  ProjectDashboard,
  SearchHit,
  TaskPriority,
  TaskRecord,
  TaskStatus,
} from './types';

type TabKey = 'memories' | 'state' | 'handoffs';

const KIND_LABELS: Record<MemoryKind | 'handoff', string> = {
  decision: 'Decisión',
  convention: 'Convención',
  note: 'Nota',
  gotcha: 'Advertencia',
  milestone: 'Hito',
  handoff: 'Entrega',
};

const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  todo: 'Pendiente',
  in_progress: 'En curso',
  blocked: 'Bloqueada',
  done: 'Completada',
};

interface MemoryDraft {
  id?: string;
  kind: MemoryKind;
  title: string;
  content: string;
  rationale: string;
  tagsText: string;
  pinned: boolean;
  status: MemoryStatus;
}

function emptyDraft(): MemoryDraft {
  return {
    kind: 'decision',
    title: '',
    content: '',
    rationale: '',
    tagsText: '',
    pinned: false,
    status: 'active',
  };
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString('es-ES', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso.slice(0, 16);
  }
}

export function App(): React.ReactElement {
  const mcpAppRef = useRef<McpApp | null>(null);
  const receivedToolResultRef = useRef(false);
  const [connected, setConnected] = useState(false);
  const [canAttachContext, setCanAttachContext] = useState(false);

  const [dashboard, setDashboard] = useState<ProjectDashboard | null>(null);
  const [activeTab, setActiveTab] = useState<TabKey>('memories');
  const [kindFilter, setKindFilter] = useState<MemoryKind | 'all' | 'pinned'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchHits, setSearchHits] = useState<SearchHit[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [toast, setToast] = useState<{ text: string; isError?: boolean } | null>(null);

  // Estado editable del proyecto
  const [summaryDraft, setSummaryDraft] = useState('');
  const [focusDraft, setFocusDraft] = useState('');
  const [stackDraft, setStackDraft] = useState('');

  // Nueva tarea rápida
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskPriority, setNewTaskPriority] = useState<TaskPriority>('medium');

  // Modal de recuerdo
  const [editorOpen, setEditorOpen] = useState(false);
  const [memoryDraft, setMemoryDraft] = useState<MemoryDraft>(emptyDraft());

  const showToast = useCallback((text: string, isError = false) => {
    setToast({ text, isError });
    window.setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 2800);
  }, []);

  const syncProjectDrafts = useCallback((data: ProjectDashboard) => {
    setSummaryDraft(data.activeWorkspace?.summary ?? '');
    setFocusDraft(data.activeWorkspace?.currentFocus ?? '');
    setStackDraft(data.activeWorkspace?.techStack.join(', ') ?? '');
  }, []);

  const callTool = useCallback(
    async <T = Record<string, unknown>>(
      name: string,
      args: Record<string, unknown>,
    ): Promise<T | null> => {
      const app = mcpAppRef.current;
      if (!app) return null;
      setLoading(true);
      try {
        const res = await app.callServerTool({ name, arguments: args });
        if (res.isError) {
          showToast('Error al ejecutar la operación en el servidor.', true);
          return null;
        }
        return (res.structuredContent ?? null) as T | null;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Error de comunicación';
        showToast(msg, true);
        return null;
      } finally {
        setLoading(false);
      }
    },
    [showToast],
  );

  const loadDashboard = useCallback(
    async (workspaceId?: string) => {
      const data = await callTool<ProjectDashboard>('app_get_dashboard', {
        ...(workspaceId ? { workspace_id: workspaceId } : {}),
      });
      if (data) {
        setDashboard(data);
        syncProjectDrafts(data);
      }
    },
    [callTool, syncProjectDrafts],
  );

  // Conexión inicial con el host de Antigravity (registrar handlers antes de connect)
  useEffect(() => {
    const app = new McpApp({ name: 'Memoria de Proyecto', version: '1.0.0' }, {});
    mcpAppRef.current = app;

    app.ontoolinput = () => {
      setLoading(true);
    };

    app.ontoolresult = (result) => {
      setLoading(false);
      const sc = result.structuredContent as ProjectDashboard | undefined;
      if (sc && 'workspaces' in sc) {
        receivedToolResultRef.current = true;
        setDashboard(sc);
        syncProjectDrafts(sc);
        if (sc.initialQuery) {
          setSearchQuery(sc.initialQuery);
          setSearchHits(sc.initialHits ?? null);
        }
      }
    };

    app.onhostcontextchanged = (ctx) => {
      if (ctx.theme) applyDocumentTheme(ctx.theme);
      if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    };

    void app
      .connect()
      .then(async () => {
        setConnected(true);
        const ctx = app.getHostContext();
        if (ctx?.theme) applyDocumentTheme(ctx.theme);
        if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

        const caps = app.getHostCapabilities();
        setCanAttachContext(Boolean(caps?.updateModelContext));

        // Si el host aún no envió structuredContent vía ontoolresult, cargar dashboard del workspace activo
        if (!receivedToolResultRef.current) {
          const data = await app.callServerTool({ name: 'app_get_dashboard', arguments: {} });
          const sc = data.structuredContent as ProjectDashboard | undefined;
          if (!receivedToolResultRef.current && sc && 'workspaces' in sc) {
            setDashboard(sc);
            syncProjectDrafts(sc);
          }
        }
      })
      .catch(() => {
        showToast('No se pudo conectar con el host de Antigravity.', true);
      });
  }, [showToast, syncProjectDrafts]);

  // Búsqueda FTS5 con debounce
  useEffect(() => {
    const wsId = dashboard?.activeWorkspace?.id;
    const trimmed = searchQuery.trim();
    if (!wsId || !trimmed) {
      setSearchHits(null);
      return;
    }

    const timer = window.setTimeout(async () => {
      const res = await callTool<{ hits: SearchHit[] }>('app_search_memory', {
        workspace_id: wsId,
        query: trimmed,
        kind: kindFilter === 'all' || kindFilter === 'pinned' ? 'all' : kindFilter,
        include_archived: false,
      });
      if (res) {
        setSearchHits(res.hits);
      }
    }, 220);

    return () => window.clearTimeout(timer);
  }, [searchQuery, kindFilter, dashboard?.activeWorkspace?.id, callTool]);

  const activeWorkspace = dashboard?.activeWorkspace ?? null;

  const filteredMemories = useMemo(() => {
    const list = dashboard?.memories ?? [];
    return list.filter((m) => {
      if (m.status === 'archived') return false;
      if (kindFilter === 'pinned') return m.pinned;
      if (kindFilter !== 'all') return m.kind === kindFilter;
      return true;
    });
  }, [dashboard?.memories, kindFilter]);

  const handleTogglePin = async (memory: MemoryRecord) => {
    if (!activeWorkspace) return;
    const res = await callTool<{ dashboard: ProjectDashboard }>('app_toggle_pin', {
      workspace_id: activeWorkspace.id,
      id: memory.id,
      pinned: !memory.pinned,
    });
    if (res?.dashboard) {
      setDashboard(res.dashboard);
      showToast(memory.pinned ? 'Recuerdo desfijado' : 'Recuerdo fijado para SessionStart');
    }
  };

  const handleDeleteMemory = async (id: string) => {
    if (!activeWorkspace) return;
    const res = await callTool<{ dashboard: ProjectDashboard }>('app_delete_memory', {
      workspace_id: activeWorkspace.id,
      id,
    });
    if (res?.dashboard) {
      setDashboard(res.dashboard);
      if (searchHits) {
        setSearchHits(searchHits.filter((h) => h.id !== id));
      }
      showToast('Recuerdo eliminado');
    }
  };

  const handleSaveMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeWorkspace || !memoryDraft.title.trim() || !memoryDraft.content.trim()) return;

    const tags = memoryDraft.tagsText
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);

    const res = await callTool<{ dashboard: ProjectDashboard }>('app_upsert_memory', {
      workspace_id: activeWorkspace.id,
      ...(memoryDraft.id ? { id: memoryDraft.id } : {}),
      kind: memoryDraft.kind,
      title: memoryDraft.title.trim(),
      content: memoryDraft.content.trim(),
      rationale: memoryDraft.rationale.trim(),
      tags,
      pinned: memoryDraft.pinned,
      status: memoryDraft.status,
    });

    if (res?.dashboard) {
      setDashboard(res.dashboard);
      setEditorOpen(false);
      setMemoryDraft(emptyDraft());
      showToast(memoryDraft.id ? 'Recuerdo actualizado' : 'Recuerdo guardado');
    }
  };

  const handleSaveProjectState = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeWorkspace) return;
    const stack = stackDraft
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const res = await callTool<{ dashboard: ProjectDashboard }>('app_update_project_state', {
      workspace_id: activeWorkspace.id,
      summary: summaryDraft,
      current_focus: focusDraft,
      tech_stack: stack,
    });

    if (res?.dashboard) {
      setDashboard(res.dashboard);
      syncProjectDrafts(res.dashboard);
      showToast('Estado del proyecto guardado');
    }
  };

  const handleCreateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeWorkspace || !newTaskTitle.trim()) return;
    const res = await callTool<{ dashboard: ProjectDashboard }>('app_upsert_task', {
      workspace_id: activeWorkspace.id,
      title: newTaskTitle.trim(),
      priority: newTaskPriority,
      status: 'todo',
    });
    if (res?.dashboard) {
      setDashboard(res.dashboard);
      setNewTaskTitle('');
      showToast('Tarea agregada');
    }
  };

  const handleTaskStatusChange = async (task: TaskRecord, status: TaskStatus) => {
    if (!activeWorkspace) return;
    const res = await callTool<{ dashboard: ProjectDashboard }>('app_upsert_task', {
      workspace_id: activeWorkspace.id,
      id: task.id,
      title: task.title,
      description: task.description,
      priority: task.priority,
      status,
    });
    if (res?.dashboard) {
      setDashboard(res.dashboard);
    }
  };

  const handleDeleteTask = async (id: string) => {
    if (!activeWorkspace) return;
    const res = await callTool<{ dashboard: ProjectDashboard }>('app_delete_task', {
      workspace_id: activeWorkspace.id,
      id,
    });
    if (res?.dashboard) {
      setDashboard(res.dashboard);
      showToast('Tarea eliminada');
    }
  };

  const handleDeleteHandoff = async (id: string) => {
    if (!activeWorkspace) return;
    const res = await callTool<{ dashboard: ProjectDashboard }>('app_delete_handoff', {
      workspace_id: activeWorkspace.id,
      id,
    });
    if (res?.dashboard) {
      setDashboard(res.dashboard);
      showToast('Entrega eliminada');
    }
  };

  const handleCompactMemory = async () => {
    if (!activeWorkspace) return;
    const res = await callTool<{
      result: {
        purgedActivity: number;
        deletedDoneTasks: number;
        consolidatedHandoffs: number;
      };
      dashboard: ProjectDashboard;
    }>('app_compact_memory', {
      workspace_id: activeWorkspace.id,
    });
    if (res?.dashboard) {
      setDashboard(res.dashboard);
      const { purgedActivity, deletedDoneTasks, consolidatedHandoffs } = res.result;
      const total = purgedActivity + deletedDoneTasks + consolidatedHandoffs;
      showToast(
        total === 0
          ? 'La memoria ya está compacta'
          : `Compactado: ${consolidatedHandoffs} entregas, ${deletedDoneTasks} tareas, ${purgedActivity} actividad`,
      );
    }
  };

  const handleAttachToPrompt = async (title: string, content: string, rationale?: string) => {
    const app = mcpAppRef.current;
    if (!app || !canAttachContext) return;
    const block = [
      `[Memoria del proyecto: ${title}]`,
      content,
      rationale ? `Motivo: ${rationale}` : null,
    ]
      .filter(Boolean)
      .join('\n');

    try {
      await app.updateModelContext({
        content: [{ type: 'text', text: block }],
      });
      showToast('Adjuntado al próximo mensaje del chat');
    } catch {
      showToast('No se pudo adjuntar contexto en esta vista.', true);
    }
  };

  const openEditModal = (memory: MemoryRecord) => {
    setMemoryDraft({
      id: memory.id,
      kind: memory.kind,
      title: memory.title,
      content: memory.content,
      rationale: memory.rationale,
      tagsText: memory.tags.join(', '),
      pinned: memory.pinned,
      status: memory.status,
    });
    setEditorOpen(true);
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-row">
          <span className="brand-title">🧠 Memoria de Proyecto</span>
          <select
            className="workspace-select"
            value={activeWorkspace?.id ?? ''}
            onChange={(e) => {
              setSearchQuery('');
              setSearchHits(null);
              void loadDashboard(e.target.value);
            }}
            disabled={!dashboard || dashboard.workspaces.length === 0}
            aria-label="Seleccionar proyecto"
          >
            {!dashboard || dashboard.workspaces.length === 0 ? (
              <option value="">Sin proyectos registrados</option>
            ) : (
              dashboard.workspaces.map((ws) => (
                <option key={ws.id} value={ws.id}>
                  {ws.name}
                </option>
              ))
            )}
          </select>
          <button
            type="button"
            className="btn"
            onClick={() => void loadDashboard(activeWorkspace?.id)}
            disabled={loading || !connected}
            title="Actualizar"
          >
            ↻
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => void handleCompactMemory()}
            disabled={loading || !connected || !activeWorkspace}
            title="Compactar memoria (limpiar tareas antiguas y consolidar entregas)"
          >
            🧹
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              setMemoryDraft(emptyDraft());
              setEditorOpen(true);
            }}
            disabled={!activeWorkspace}
          >
            + Nuevo
          </button>
        </div>

        {activeWorkspace && (
          <>
            <div className="workspace-path" title={activeWorkspace.path}>
              {activeWorkspace.path}
              {activeWorkspace.additionalPaths && activeWorkspace.additionalPaths.length > 0 && (
                <span
                  className="tag"
                  style={{ marginLeft: 6 }}
                  title={`Carpetas adicionales:\n${activeWorkspace.additionalPaths.join('\n')}`}
                >
                  +{activeWorkspace.additionalPaths.length}{' '}
                  {activeWorkspace.additionalPaths.length === 1 ? 'carpeta' : 'carpetas'}
                </span>
              )}
            </div>
            <div className="stats-strip">
              <span className="stat-chip">
                <strong>{dashboard?.stats.totalMemories ?? 0}</strong> recuerdos
              </span>
              <span className="stat-chip">
                <strong>{dashboard?.stats.pinnedMemories ?? 0}</strong> fijados
              </span>
              <span className="stat-chip">
                <strong>{dashboard?.stats.decisionsCount ?? 0}</strong> decisiones
              </span>
              <span className="stat-chip">
                <strong>{dashboard?.stats.activeTasksCount ?? 0}</strong> tareas activas
              </span>
              <span className="stat-chip">
                <strong>{dashboard?.stats.handoffsCount ?? 0}</strong> entregas
              </span>
            </div>
          </>
        )}
      </header>

      <nav className="tabs-row">
        <button
          type="button"
          className={`tab-btn ${activeTab === 'memories' ? 'active' : ''}`}
          onClick={() => setActiveTab('memories')}
        >
          Recuerdos y Decisiones
        </button>
        <button
          type="button"
          className={`tab-btn ${activeTab === 'state' ? 'active' : ''}`}
          onClick={() => setActiveTab('state')}
        >
          Estado y Tareas
        </button>
        <button
          type="button"
          className={`tab-btn ${activeTab === 'handoffs' ? 'active' : ''}`}
          onClick={() => setActiveTab('handoffs')}
        >
          Entregas ({dashboard?.handoffs.length ?? 0})
        </button>
      </nav>

      <main className="main-content">
        {!activeWorkspace ? (
          <div className="empty-state">
            <p>
              <strong>Aún no hay ningún proyecto en la memoria.</strong>
            </p>
            <p>
              Inicia un chat en cualquier workspace o pide al agente que guarde el estado inicial con{' '}
              <code>update_project_state</code>.
            </p>
          </div>
        ) : activeTab === 'memories' ? (
          <>
            <div className="search-bar">
              <input
                type="search"
                className="input"
                placeholder="Buscar en memoria histórica (FTS5)…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              {searchQuery && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setSearchQuery('');
                    setSearchHits(null);
                  }}
                >
                  Limpiar
                </button>
              )}
            </div>

            <div className="filter-pills">
              {(
                [
                  ['all', 'Todos'],
                  ['pinned', '📌 Fijados'],
                  ['decision', 'Decisiones'],
                  ['convention', 'Convenciones'],
                  ['gotcha', 'Advertencias'],
                  ['note', 'Notas'],
                  ['milestone', 'Hitos'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={`pill ${kindFilter === key ? 'active' : ''}`}
                  onClick={() => setKindFilter(key)}
                >
                  {label}
                </button>
              ))}
            </div>

            {searchHits !== null ? (
              searchHits.length === 0 ? (
                <div className="empty-state">
                  No hay coincidencias para <strong>"{searchQuery}"</strong>.
                </div>
              ) : (
                searchHits.map((hit) => (
                  <article key={`${hit.source}-${hit.id}`} className={`card ${hit.pinned ? 'pinned' : ''}`}>
                    <div className="card-header">
                      <h3 className="card-title">{hit.title}</h3>
                      <div className="card-actions">
                        {canAttachContext && (
                          <button
                            type="button"
                            className="btn btn-ghost"
                            title="Adjuntar al próximo mensaje"
                            onClick={() => void handleAttachToPrompt(hit.title, hit.content, hit.rationale)}
                          >
                            📎
                          </button>
                        )}
                      </div>
                    </div>
                    <p className="card-body">{hit.snippet || hit.content}</p>
                    <div className="card-meta">
                      <span className={`badge badge-${hit.kind}`}>{KIND_LABELS[hit.kind]}</span>
                      <span>{formatDate(hit.updatedAt)}</span>
                      {hit.tags?.map((t) => (
                        <span key={t} className="tag">
                          #{t}
                        </span>
                      ))}
                    </div>
                  </article>
                ))
              )
            ) : filteredMemories.length === 0 ? (
              <div className="empty-state">
                <p>No hay recuerdos en esta categoría.</p>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    setMemoryDraft(emptyDraft());
                    setEditorOpen(true);
                  }}
                >
                  + Registrar primera decisión o recuerdo
                </button>
              </div>
            ) : (
              filteredMemories.map((memory) => (
                <article key={memory.id} className={`card ${memory.pinned ? 'pinned' : ''}`}>
                  <div className="card-header">
                    <h3 className="card-title">{memory.title}</h3>
                    <div className="card-actions">
                      <button
                        type="button"
                        className="btn btn-ghost"
                        title={memory.pinned ? 'Desfijar de SessionStart' : 'Fijar en SessionStart'}
                        onClick={() => void handleTogglePin(memory)}
                      >
                        {memory.pinned ? '📌' : '📍'}
                      </button>
                      {canAttachContext && (
                        <button
                          type="button"
                          className="btn btn-ghost"
                          title="Adjuntar al próximo mensaje"
                          onClick={() =>
                            void handleAttachToPrompt(memory.title, memory.content, memory.rationale)
                          }
                        >
                          📎
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-ghost"
                        title="Editar"
                        onClick={() => openEditModal(memory)}
                      >
                        ✏️
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-danger"
                        title="Eliminar"
                        onClick={() => void handleDeleteMemory(memory.id)}
                      >
                        🗑️
                      </button>
                    </div>
                  </div>
                  <p className="card-body">{memory.content}</p>
                  {memory.rationale && (
                    <p className="card-rationale">
                      <strong>Motivo:</strong> {memory.rationale}
                    </p>
                  )}
                  <div className="card-meta">
                    <span className={`badge badge-${memory.kind}`}>{KIND_LABELS[memory.kind]}</span>
                    {memory.status === 'superseded' && <span className="badge badge-blocked">Reemplazada</span>}
                    <span>{formatDate(memory.updatedAt)}</span>
                    {memory.tags.map((tag) => (
                      <span key={tag} className="tag">
                        #{tag}
                      </span>
                    ))}
                  </div>
                </article>
              ))
            )}
          </>
        ) : activeTab === 'state' ? (
          <>
            <form className="section-card" onSubmit={(e) => void handleSaveProjectState(e)}>
              <strong>Estado vivo del proyecto</strong>
              <label className="field-label">
                Resumen ejecutivo
                <textarea
                  className="textarea"
                  value={summaryDraft}
                  onChange={(e) => setSummaryDraft(e.target.value)}
                  placeholder="Describe brevemente el propósito y arquitectura del proyecto…"
                />
              </label>
              <label className="field-label">
                Foco actual
                <input
                  type="text"
                  className="input"
                  value={focusDraft}
                  onChange={(e) => setFocusDraft(e.target.value)}
                  placeholder="Ej. Migración de autenticación y pruebas E2E"
                />
              </label>
              <label className="field-label">
                Stack tecnológico (separado por comas)
                <input
                  type="text"
                  className="input"
                  value={stackDraft}
                  onChange={(e) => setStackDraft(e.target.value)}
                  placeholder="TypeScript, Node.js, SQLite, React"
                />
              </label>
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button type="submit" className="btn btn-primary" disabled={loading}>
                  Guardar estado
                </button>
              </div>
            </form>

            <section className="section-card">
              <strong>Tareas compartidas ({dashboard?.tasks.length ?? 0})</strong>
              <form className="search-bar" onSubmit={(e) => void handleCreateTask(e)}>
                <input
                  type="text"
                  className="input"
                  value={newTaskTitle}
                  onChange={(e) => setNewTaskTitle(e.target.value)}
                  placeholder="Nueva tarea compartida entre chats…"
                />
                <select
                  className="select"
                  style={{ width: '110px' }}
                  value={newTaskPriority}
                  onChange={(e) => setNewTaskPriority(e.target.value as TaskPriority)}
                >
                  <option value="high">Alta</option>
                  <option value="medium">Media</option>
                  <option value="low">Baja</option>
                </select>
                <button type="submit" className="btn btn-primary" disabled={loading || !newTaskTitle.trim()}>
                  Agregar
                </button>
              </form>

              {(dashboard?.tasks ?? []).length === 0 ? (
                <div className="empty-state">No hay tareas registradas en este proyecto.</div>
              ) : (
                dashboard!.tasks.map((task) => (
                  <div key={task.id} className={`task-row ${task.status === 'done' ? 'done' : ''}`}>
                    <div className="task-main">
                      <div className="task-title">{task.title}</div>
                      {task.description && (
                        <div style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>
                          {task.description}
                        </div>
                      )}
                      <div className="card-meta" style={{ marginTop: 4 }}>
                        <span className="tag">Prioridad: {task.priority}</span>
                        <span>{formatDate(task.updatedAt)}</span>
                      </div>
                    </div>
                    <div className="card-actions">
                      <select
                        className="select"
                        style={{ width: '115px', padding: '3px 6px', fontSize: '11.5px' }}
                        value={task.status}
                        onChange={(e) => void handleTaskStatusChange(task, e.target.value as TaskStatus)}
                      >
                        {(['todo', 'in_progress', 'blocked', 'done'] as TaskStatus[]).map((st) => (
                          <option key={st} value={st}>
                            {TASK_STATUS_LABELS[st]}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="btn btn-ghost btn-danger"
                        title="Eliminar tarea"
                        onClick={() => void handleDeleteTask(task.id)}
                      >
                        🗑️
                      </button>
                    </div>
                  </div>
                ))
              )}
            </section>
          </>
        ) : (dashboard?.handoffs ?? []).length === 0 ? (
          <div className="empty-state">
            Aún no hay entregas de sesiones registradas. Los chats pueden usar{' '}
            <code>log_session_handoff</code> al finalizar un bloque de trabajo.
          </div>
        ) : (
          dashboard!.handoffs.map((handoff) => (
            <article key={handoff.id} className="card">
              <div className="card-header">
                <h3 className="card-title">{handoff.title}</h3>
                <div className="card-actions">
                  {canAttachContext && (
                    <button
                      type="button"
                      className="btn btn-ghost"
                      title="Adjuntar entrega al próximo mensaje"
                      onClick={() => void handleAttachToPrompt(handoff.title, handoff.summary)}
                    >
                      📎
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-ghost btn-danger"
                    title="Eliminar entrega"
                    onClick={() => void handleDeleteHandoff(handoff.id)}
                  >
                    🗑️
                  </button>
                </div>
              </div>
              <p className="card-body">{handoff.summary}</p>
              {handoff.filesTouched.length > 0 && (
                <div className="card-meta">
                  <strong>Archivos:</strong>
                  {handoff.filesTouched.map((f) => (
                    <span key={f} className="tag">
                      {f}
                    </span>
                  ))}
                </div>
              )}
              {handoff.nextSteps.length > 0 && (
                <div className="card-rationale">
                  <strong>Próximos pasos:</strong>
                  <ul style={{ margin: '4px 0 0 16px', padding: 0 }}>
                    {handoff.nextSteps.map((step, i) => (
                      <li key={i}>{step}</li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="card-meta">
                <span className="badge badge-handoff">Entrega</span>
                <span>{formatDate(handoff.createdAt)}</span>
              </div>
            </article>
          ))
        )}
      </main>

      {editorOpen && (
        <div className="modal-backdrop" onClick={() => setEditorOpen(false)}>
          <form
            className="modal-panel"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleSaveMemory(e)}
          >
            <h3 style={{ margin: 0 }}>{memoryDraft.id ? 'Editar recuerdo' : 'Nuevo recuerdo'}</h3>
            <div className="form-grid">
              <label className="field-label">
                Tipo
                <select
                  className="select"
                  value={memoryDraft.kind}
                  onChange={(e) =>
                    setMemoryDraft((prev) => ({ ...prev, kind: e.target.value as MemoryKind }))
                  }
                >
                  <option value="decision">Decisión de arquitectura</option>
                  <option value="convention">Convención</option>
                  <option value="gotcha">Advertencia (Gotcha)</option>
                  <option value="note">Nota técnica</option>
                  <option value="milestone">Hito</option>
                </select>
              </label>
              <label className="field-label">
                Estado
                <select
                  className="select"
                  value={memoryDraft.status}
                  onChange={(e) =>
                    setMemoryDraft((prev) => ({ ...prev, status: e.target.value as MemoryStatus }))
                  }
                >
                  <option value="active">Activo</option>
                  <option value="superseded">Reemplazado</option>
                  <option value="archived">Archivado</option>
                </select>
              </label>
            </div>

            <label className="field-label">
              Título
              <input
                type="text"
                className="input"
                required
                value={memoryDraft.title}
                onChange={(e) => setMemoryDraft((prev) => ({ ...prev, title: e.target.value }))}
                placeholder="Ej. Usar WAL mode en SQLite para concurrencia hook/MCP"
              />
            </label>

            <label className="field-label">
              Contenido / Decisión
              <textarea
                className="textarea"
                required
                value={memoryDraft.content}
                onChange={(e) => setMemoryDraft((prev) => ({ ...prev, content: e.target.value }))}
                placeholder="Explica la decisión, regla o hallazgo de forma concreta…"
              />
            </label>

            <label className="field-label">
              Motivo / Contexto (opcional)
              <textarea
                className="textarea"
                style={{ minHeight: 50 }}
                value={memoryDraft.rationale}
                onChange={(e) => setMemoryDraft((prev) => ({ ...prev, rationale: e.target.value }))}
                placeholder="Por qué se eligió esta opción o qué se descartó…"
              />
            </label>

            <label className="field-label">
              Etiquetas (separadas por comas)
              <input
                type="text"
                className="input"
                value={memoryDraft.tagsText}
                onChange={(e) => setMemoryDraft((prev) => ({ ...prev, tagsText: e.target.value }))}
                placeholder="arquitectura, sqlite, hooks"
              />
            </label>

            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5 }}>
              <input
                type="checkbox"
                checked={memoryDraft.pinned}
                onChange={(e) => setMemoryDraft((prev) => ({ ...prev, pinned: e.target.checked }))}
              />
              Fijar en <code>SessionStart</code> (siempre visible al iniciar nuevos chats)
            </label>

            <div className="modal-footer">
              <button type="button" className="btn" onClick={() => setEditorOpen(false)}>
                Cancelar
              </button>
              <button type="submit" className="btn btn-primary" disabled={loading}>
                {memoryDraft.id ? 'Guardar cambios' : 'Crear recuerdo'}
              </button>
            </div>
          </form>
        </div>
      )}

      {toast && <div className={`toast ${toast.isError ? 'error' : ''}`}>{toast.text}</div>}
    </div>
  );
}
