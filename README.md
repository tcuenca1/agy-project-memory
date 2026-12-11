# Agy Project Memory

[![Licencia: MIT](https://img.shields.io/badge/Licencia-MIT-blue.svg?style=flat)](./LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6.svg?style=flat)](https://www.typescriptlang.org/)
[![Node.js >= 22.5](https://img.shields.io/badge/Node.js-%3E%3D22.5-339933.svg?style=flat)](https://nodejs.org/)
[![SQLite FTS5](https://img.shields.io/badge/SQLite-FTS5%20%2B%20WAL-003B57.svg?style=flat)](https://www.sqlite.org/fts5.html)
[![MCP Apps](https://img.shields.io/badge/MCP%20Apps-SEP--1865-6E56CF.svg?style=flat)](https://github.com/modelcontextprotocol/ext-apps)

Plugin open-source para **Antigravity** que elimina el aislamiento entre chats de un mismo proyecto. Combina hooks (`SessionStart` y `PreInvocation`), un servidor MCP respaldado por SQLite nativo (`node:sqlite`) con búsqueda full-text FTS5 y una **MCP App** interactiva en el panel lateral (`aux_pane`) para compartir decisiones, tareas y entregas entre sesiones.

---

## Características principales

- **Inyección automática en `SessionStart`:** cada nuevo chat recibe un `systemMessage` compacto con el resumen del proyecto, foco actual, recuerdos fijados (`pinned`), decisiones recientes, tareas activas y últimas entregas de otros chats.
- **Aislamiento por proyecto y soporte multi-carpeta:** resuelve la identidad del workspace a la raíz del repositorio Git (`.git`) cuando existe, y rastrea automáticamente carpetas adicionales adjuntas al proyecto (capturando ediciones, inyectando contexto y sincronizando deltas entre ellas).
- **Búsqueda histórica con SQLite FTS5 + BM25:** motor nativo `node:sqlite` (cero compilación C++ / `node-gyp`), modo WAL para concurrencia entre hook y servidor MCP, triggers automáticos y tokenizador `unicode61 remove_diacritics 2` (ignora tildes).
- **Panel visual en tiempo real (`aux_pane` y `global`):** MCP App autocontenida (React + `vite-plugin-singlefile`) con soporte dinámico de tema claro/oscuro para buscar, fijar, editar o eliminar recuerdos, tareas y entregas, además de adjuntar recuerdos al próximo prompt.
- **Regla y skill integradas:** `rules/AGENTS.md` y `skills/project-memory/SKILL.md` guían automáticamente a cualquier chat para consultar la memoria antes de asumir detalles y registrar handoffs al concluir un bloque de trabajo.

---

## Arquitectura

### Capas del sistema

| Componente | Ubicación | Responsabilidad |
| :--- | :--- | :--- |
| **Core SQLite + FTS5** | `src/core/` | Normalización de workspaces (resolución a raíz Git), migraciones WAL, repositorio CRUD, búsqueda BM25 y formateador compacto con límite de caracteres. |
| **Hooks (`SessionStart`, `PreInvocation`, `PostToolUse`, `Stop`)** | `hooks.json` + `src/hooks/` | `SessionStart` inyecta contexto inicial; `PreInvocation` sincroniza deltas sin eco (0 tokens si no hubo cambios); `PostToolUse` registra archivos editados (`write_file`/`edit_file`); `Stop` solicita un handoff breve si se editaron ≥ 2 archivos sin resumen. |
| **Servidor MCP** | `mcp_config.json` + `src/mcp/` | Expone 8 herramientas para el agente, 10 herramientas `app-only` (`visibility: ["app"]`) y el recurso `ui://agy-project-memory/app.html`. |
| **MCP App (UI)** | `ui/` → `dist/ui/index.html` | Interfaz React conectada con `@modelcontextprotocol/ext-apps` (entrypoints `aux_pane` y `global`), con persistencia inmediata vía `app.callServerTool()`. |
| **Regla y Skill** | `rules/AGENTS.md`, `skills/project-memory/SKILL.md` | Definen el protocolo de lectura, registro de ADRs y cierre limpio de sesiones entre chats. |

### Herramientas MCP para el agente

| Herramienta | Propósito |
| :--- | :--- |
| `get_project_context` | Devuelve el estado completo del workspace (resumen, decisiones, tareas y handoffs). |
| `update_project_state` | Actualiza resumen, foco actual, stack tecnológico y crea/actualiza tareas compartidas. |
| `save_decision` | Registra una decisión de arquitectura (con `rationale`, `pinned` y soporte para `supersedes_id`). |
| `save_memory` | Guarda convenciones, notas técnicas, advertencias (`gotcha`) o hitos (`milestone`). |
| `log_session_handoff` | Registra el resumen de entrega de un chat, archivos tocados, próximos pasos y completa tareas atómicamente. |
| `search_memory` | Búsqueda full-text FTS5 con ranking BM25, *snippets* y filtro por tipo. |
| `open_memory_panel` | Abre o refresca el panel visual **Memoria de Proyecto** en el panel lateral (`aux_pane`). |
| `compact_memory` | Purga actividad expirada (> 24 h), elimina tareas `done` antiguas (> 14 días) y consolida entregas viejas en un hito (`milestone`) conservando las últimas 5 intactas. |

---

## Puesta en marcha

### Requisitos

- **Node.js ≥ 22.5.0** (incluye `node:sqlite` con soporte FTS5 integrado).
- **npm** (incluido con Node.js).
- **Antigravity** instalado en el equipo.

### Instalación y ejecución

```bash
git clone https://github.com/tcuenca1/agy-project-memory.git
cd agy-project-memory
npm install
npm run install:plugin
```

El comando `npm run install:plugin` compila el servidor, el hook y el HTML autocontenido de la MCP App, e instala el paquete listo para usar en `~/.gemini/config/plugins/agy-project-memory/`.

Opciones adicionales del instalador:

```bash
# Vista previa sin escribir en disco
node scripts/install.mjs --dry-run

# Instalar como enlace simbólico/junction (útil durante desarrollo local)
node scripts/install.mjs --symlink

# Instalar en un directorio personalizado
node scripts/install.mjs --target /ruta/personalizada/agy-project-memory
```

### Pruebas y verificación

```bash
# Verificación de tipos (servidor + UI)
npm run typecheck

# Compilación completa
npm run build

# Suite de tests unitarios e integración (SQLite, FTS5, hook SessionStart E2E y MCP)
npm test
```

### Variables de entorno opcionales

| Variable | Uso |
| :--- | :--- |
| `AGY_MEMORY_DATA_DIR` | Sobrescribe el directorio donde se guarda `memory.sqlite` (por defecto usa `${PLUGIN_DATA}`). |
| `AGY_MEMORY_MAX_INJECT_CHARS` | Límite máximo de caracteres del `systemMessage` inyectado en `SessionStart` (por defecto `3200`). |
| `AGY_MEMORY_APP_HTML` | Ruta a un `index.html` alternativo para iterar la interfaz de la MCP App sin recompilar el servidor. |
| `AGY_MEMORY_AUTO_HANDOFF` | Activa o desactiva (`false`) el recordatorio automático de handoff en el hook `Stop` (por defecto activado). |
| `AGY_MEMORY_AUTO_HANDOFF_MIN_FILES` | Mínimo de archivos editados sin handoff para disparar el hook `Stop` (por defecto `2`). |

---

## Estructura del proyecto

```text
agy-project-memory/
├── plugin.json                  # Manifiesto oficial del plugin
├── hooks.json                   # Registro del hook SessionStart
├── mcp_config.json              # Configuración Stdio del servidor MCP
├── assets/logo.svg              # Ícono del plugin
├── rules/AGENTS.md              # Regla activa para todos los chats
├── skills/project-memory/       # Skill operativa bajo demanda
├── src/
│   ├── core/                    # SQLite WAL, FTS5, paths y formateador
│   ├── hooks/                   # Script ejecutable SessionStart
│   └── mcp/                     # Servidor MCP y herramientas modelo/app
├── ui/                          # MCP App en React + Vite singlefile
├── scripts/install.mjs          # Instalador multiplataforma del plugin
└── tests/                       # Pruebas de DB, FTS5, hook E2E y MCP
```

---

## Licencia y autoría

Distribuido bajo licencia **MIT**. Consulta el archivo [LICENSE](./LICENSE) para más detalles.

Desarrollado por **Terry Cuenca** ([@tcuenca1](https://github.com/tcuenca1)).
