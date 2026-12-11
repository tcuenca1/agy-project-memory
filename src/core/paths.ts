import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface ResolvedWorkspace {
  id: string;
  path: string;
  name: string;
}

/**
 * Resuelve el directorio persistente donde vive `memory.sqlite`.
 * Prioridad: argumento explícito > AGY_MEMORY_DATA_DIR > PLUGIN_DATA > fallback en ~/.gemini/config/plugin-data/.
 */
export function resolveDataDir(explicitDir?: string): string {
  const candidate =
    explicitDir?.trim() ||
    process.env.AGY_MEMORY_DATA_DIR?.trim() ||
    process.env.PLUGIN_DATA?.trim();

  if (candidate) {
    return path.resolve(candidate);
  }

  return path.join(os.homedir(), '.gemini', 'config', 'plugin-data', 'agy-project-memory');
}

export function resolveDbPath(explicitDataDir?: string): string {
  return path.join(resolveDataDir(explicitDataDir), 'memory.sqlite');
}

/**
 * Normaliza una ruta de workspace para garantizar un hash determinista entre
 * Windows (barras invertidas, letra de unidad) y Unix.
 */
export function normalizeWorkspacePath(inputPath: string): string {
  let resolved = path.resolve(inputPath);
  try {
    if (fs.existsSync(resolved)) {
      resolved = fs.realpathSync.native(resolved);
    }
  } catch {
    // Mantener la ruta resuelta si realpath falla por permisos o ruta virtual.
  }

  let normalized = resolved.replace(/\\/g, '/');

  // Quitar barra final salvo en raíz ("/" o "c:/")
  if (normalized.length > 1 && normalized.endsWith('/') && !/^[a-zA-Z]:\/$/.test(normalized)) {
    normalized = normalized.slice(0, -1);
  }

  // En Windows, unificar la letra de unidad en minúscula
  if (/^[A-Z]:\//.test(normalized)) {
    normalized = normalized[0].toLowerCase() + normalized.slice(1);
  }

  return normalized;
}

/**
 * Sube por la jerarquía de carpetas buscando `.git` (archivo o directorio).
 * Si lo encuentra, devuelve la raíz del repositorio Git para que todos los chats
 * dentro del mismo repo compartan memoria aunque se abran en subcarpetas.
 */
export function findGitRoot(startPath: string): string | null {
  let current = path.resolve(startPath);
  try {
    if (fs.existsSync(current)) {
      const stat = fs.statSync(current);
      if (stat.isFile()) {
        current = path.dirname(current);
      }
    }
  } catch {
    return null;
  }

  while (true) {
    const gitMarker = path.join(current, '.git');
    try {
      if (fs.existsSync(gitMarker)) {
        return current;
      }
    } catch {
      return null;
    }

    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

export function computeWorkspaceId(normalizedPath: string): string {
  return crypto.createHash('sha256').update(normalizedPath).digest('hex').slice(0, 16);
}

export function resolveWorkspace(rawPath: string): ResolvedWorkspace {
  const gitRoot = findGitRoot(rawPath);
  const canonicalPath = normalizeWorkspacePath(gitRoot ?? rawPath);
  const id = computeWorkspaceId(canonicalPath);
  const baseName = path.posix.basename(canonicalPath) || canonicalPath;
  return {
    id,
    path: canonicalPath,
    name: baseName,
  };
}

/**
 * Resuelve y deduplica todas las carpetas de un workspace multi-carpeta.
 * El índice 0 corresponde siempre a la carpeta principal del proyecto;
 * los índices 1..N son carpetas secundarias adjuntas.
 */
export function resolveWorkspaceList(workspacePaths?: string[], cwd?: string): ResolvedWorkspace[] {
  const rawList = (workspacePaths ?? []).filter((p): p is string => typeof p === 'string' && p.trim().length > 0);
  if (rawList.length === 0 && cwd?.trim()) {
    rawList.push(cwd.trim());
  }

  const seen = new Set<string>();
  const resolved: ResolvedWorkspace[] = [];
  for (const raw of rawList) {
    const ws = resolveWorkspace(raw);
    if (!seen.has(ws.id)) {
      seen.add(ws.id);
      resolved.push(ws);
    }
  }
  return resolved;
}

const IGNORED_PATH_SEGMENTS = new Set([
  '.gemini',
  'node_modules',
  'dist',
  '.git',
  '.next',
  'build',
  'coverage',
]);

export interface MatchedWorkspaceFile {
  workspace: ResolvedWorkspace;
  isPrimary: boolean;
  /** Ruta relativa normal para la carpeta principal, o `[<nombre>]/<rel>` para carpetas secundarias. */
  displayPath: string;
  /** Ruta relativa pura respecto a la carpeta donde vive el archivo. */
  rawRelativePath: string;
}

/**
 * Determina en cuál de las carpetas adjuntas del proyecto cae un archivo editado,
 * descartando rutas externas o directorios internos/generados.
 */
export function matchFileToWorkspaces(
  rawFilePath: string,
  workspaces: ResolvedWorkspace[],
  fallbackBaseDir?: string,
): MatchedWorkspaceFile | null {
  if (workspaces.length === 0) return null;

  const baseDir = fallbackBaseDir || workspaces[0].path;
  const absoluteFile = path.isAbsolute(rawFilePath) ? rawFilePath : path.resolve(baseDir, rawFilePath);
  const normalizedFile = normalizeWorkspacePath(absoluteFile);

  // Ordenar por longitud de ruta descendente para preferir la carpeta más específica si hay anidamiento
  const indexed = workspaces
    .map((ws, idx) => ({ ws, idx }))
    .sort((a, b) => b.ws.path.length - a.ws.path.length);

  for (const { ws, idx } of indexed) {
    const prefix = ws.path.endsWith('/') ? ws.path : `${ws.path}/`;
    if (!normalizedFile.startsWith(prefix)) continue;

    const relative = normalizedFile.slice(prefix.length);
    if (!relative || relative.startsWith('..')) continue;

    const segments = relative.split('/');
    if (segments.some((seg) => IGNORED_PATH_SEGMENTS.has(seg))) {
      return null;
    }

    const isPrimary = idx === 0;
    return {
      workspace: ws,
      isPrimary,
      displayPath: isPrimary ? relative : `[${ws.name}]/${relative}`,
      rawRelativePath: relative,
    };
  }

  return null;
}
