---
name: project-memory
description: >-
  Flujos de trabajo para coordinar múltiples chats en un mismo proyecto usando
  la memoria persistente de agy-project-memory: inicialización de proyecto,
  registro de decisiones de arquitectura (ADRs), recuperación de contexto
  histórico con FTS5 y entregas limpias de sesión (handoffs).
---

# Guía Operativa de Memoria de Proyecto

Usa esta skill cuando necesites inicializar la memoria de un repositorio, consolidar decisiones de arquitectura o coordinar trabajo entre múltiples conversaciones del mismo proyecto.

## 1. Inicializar memoria en un proyecto nuevo

Cuando `SessionStart` indique que el proyecto aún no tiene memoria guardada y el usuario te pida inicializarla (o al completar el primer hito):

1. Inspecciona brevemente la estructura y archivos clave del repositorio (`README.md`, `package.json`, `pyproject.toml`, etc.).
2. Llama a `update_project_state` pasando:
   - `workspace_path`: la ruta exacta mostrada en el encabezado de `SessionStart`.
   - `summary`: descripción concisa en 2–3 frases de qué hace el proyecto.
   - `current_focus`: objetivo actual.
   - `tech_stack`: tecnologías principales detectadas.
   - `upsert_tasks`: tareas abiertas prioritarias si aplica.
3. Registra convenciones o decisiones clave ya establecidas con `save_decision` o `save_memory`.

## 2. Registrar decisiones de arquitectura (ADR ligero)

Usa `save_decision` cuando una elección técnica afecte a futuros chats (estructura de datos, librería clave, contrato de API, estrategia de despliegue):

- `title`: conciso y buscable (ej. *"Usar SQLite WAL con node:sqlite"*).
- `decision`: qué se eligió y cómo debe aplicarse.
- `rationale`: por qué se eligió y qué alternativas se descartaron.
- `pinned`: `true` únicamente para decisiones troncales que todo chat nuevo deba ver de inmediato.
- `supersedes_id`: si sustituye una decisión previa, pasa su ID para mantener trazabilidad sin ruido.

## 3. Recuperar contexto histórico con `search_memory`

Antes de rediseñar un módulo o responder preguntas sobre por qué existe un patrón:

1. Ejecuta `search_memory` con 2–4 palabras clave relevantes (la búsqueda FTS5 ignora tildes y soporta prefijos).
2. Filtra por `kind: "decision"` si buscas acuerdos de arquitectura o `kind: "handoff"` si buscas qué hizo un chat anterior.
3. Si necesitas la foto completa del proyecto, llama a `get_project_context`.

## 4. Cierre limpio de sesión (`log_session_handoff`)

Al concluir una tarea significativa, deja la mesa puesta para el siguiente chat:

1. Llama a `log_session_handoff` con:
   - `title`: nombre corto del entregable.
   - `summary`: qué cambió, qué quedó verificado y cualquier limitación conocida.
   - `files_touched`: rutas relativas de los archivos más relevantes.
   - `next_steps`: 1–3 pasos concretos recomendados para continuar.
   - `complete_task_ids`: IDs de tareas que acabas de terminar.
2. Si el foco del proyecto cambió, actualiza `current_focus` con `update_project_state`.

## 5. Gestión visual en el panel lateral

Si el usuario desea explorar, editar, fijar o eliminar recuerdos interactivamente, invoca `open_memory_panel` (opcionalmente pasando `query` si pidió buscar algo específico).
