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
