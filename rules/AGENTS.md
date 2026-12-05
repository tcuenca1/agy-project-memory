# Memoria Compartida de Proyecto (`agy-project-memory`)

Este proyecto cuenta con memoria persistente compartida entre todos los chats mediante el plugin `agy-project-memory`.

## Reglas de uso

1. **Respeta el contexto inyectado en `SessionStart`:** Al comenzar la sesión, revisa el bloque `[Memoria de Proyecto · ...]` para conocer el foco actual, decisiones fijadas, tareas activas y entregas recientes de otros chats. Usa siempre el `workspace_path` indicado en ese encabezado cuando invoques las herramientas MCP de memoria.
2. **Consulta antes de asumir:** Si necesitas contexto histórico, decisiones de arquitectura previas o por qué se implementó algo de cierta forma, llama a `search_memory` (o `get_project_context` para un refresco completo) antes de proponer cambios contradictorios.
3. **Registra decisiones importantes:** Cuando se acuerde una decisión técnica o de arquitectura duradera, guárdala con `save_decision` (incluye `rationale` y marca `pinned: true` solo si debe estar presente en todos los chats futuros). Si reemplaza una decisión anterior, pasa `supersedes_id`.
4. **Mantén vivo el estado y cierra con handoff:** Al terminar un bloque relevante de trabajo (nueva funcionalidad, refactor importante, corrección compleja o cambio de alcance), actualiza las tareas/foco con `update_project_state` y registra un resumen breve con `log_session_handoff` indicando archivos clave y próximos pasos.
5. **No satures la memoria:** Guarda únicamente conocimiento reutilizable entre sesiones; evita registrar detalles triviales, logs efímeros o secretos/credenciales.
6. **Panel visual bajo demanda:** Si el usuario pide ver, gestionar o revisar la memoria del proyecto de forma visual, llama a `open_memory_panel` para abrir la MCP App en el panel lateral.
