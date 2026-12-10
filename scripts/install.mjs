#!/usr/bin/env node
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const useSymlink = args.includes('--symlink');
const targetIdx = args.indexOf('--target');
const targetDir =
  targetIdx !== -1 && args[targetIdx + 1]
    ? path.resolve(args[targetIdx + 1])
    : path.join(os.homedir(), '.gemini', 'config', 'plugins', 'agy-project-memory');

const REQUIRED_BUILD_FILES = [
  'dist/mcp/server.js',
  'dist/hooks/session-start.js',
  'dist/hooks/track-workspace.js',
  'dist/hooks/post-tool-use.js',
  'dist/hooks/stop.js',
  'dist/ui/index.html',
];

const COPY_ENTRIES = [
  'plugin.json',
  'hooks.json',
  'mcp_config.json',
  'package.json',
  'package-lock.json',
  'rules',
  'skills',
  'assets',
  'dist',
];

function log(msg) {
  console.log(`[install] ${msg}`);
}

for (const rel of REQUIRED_BUILD_FILES) {
  const full = path.join(repoRoot, rel);
  if (!fs.existsSync(full)) {
    console.error(`[install] Falta el artefacto compilado: ${rel}. Ejecuta "npm run build" primero.`);
    process.exit(1);
  }
}

log(`Origen:  ${repoRoot}`);
log(`Destino: ${targetDir}`);
log(`Modo:    ${useSymlink ? 'symlink/junction' : 'copia autónoma'}${dryRun ? ' (dry-run)' : ''}`);

if (dryRun) {
  if (useSymlink) {
    log(`Crearía enlace simbólico/junction: ${targetDir} -> ${repoRoot}`);
  } else {
    log(`Copiaría: ${COPY_ENTRIES.join(', ')}`);
    log(`Instalaría dependencias de producción en: ${targetDir}`);
  }
  process.exit(0);
}

fs.mkdirSync(path.dirname(targetDir), { recursive: true });

if (useSymlink) {
  if (fs.existsSync(targetDir)) {
    const stat = fs.lstatSync(targetDir);
    if (stat.isSymbolicLink()) {
      fs.unlinkSync(targetDir);
    } else {
      fs.rmSync(targetDir, { recursive: true, force: true });
    }
  }
  const type = process.platform === 'win32' ? 'junction' : 'dir';
  fs.symlinkSync(repoRoot, targetDir, type);
  log('Enlace creado correctamente.');
} else {
  if (fs.existsSync(targetDir) && fs.lstatSync(targetDir).isSymbolicLink()) {
    fs.unlinkSync(targetDir);
  }
  fs.mkdirSync(targetDir, { recursive: true });

  const prevLockPath = path.join(targetDir, 'package-lock.json');
  const nextLockPath = path.join(repoRoot, 'package-lock.json');
  const prevLock = fs.existsSync(prevLockPath) ? fs.readFileSync(prevLockPath, 'utf8') : '';
  const nextLock = fs.existsSync(nextLockPath) ? fs.readFileSync(nextLockPath, 'utf8') : '';
  const needsNpmInstall =
    !fs.existsSync(path.join(targetDir, 'node_modules')) || prevLock !== nextLock;

  for (const entry of COPY_ENTRIES) {
    const src = path.join(repoRoot, entry);
    if (!fs.existsSync(src)) continue;
    const dst = path.join(targetDir, entry);
    fs.cpSync(src, dst, { recursive: true, force: true });
  }

  if (needsNpmInstall) {
    log('Instalando dependencias de producción en el directorio del plugin...');
    execSync('npm install --omit=dev --no-audit --no-fund', {
      cwd: targetDir,
      stdio: 'inherit',
    });
  } else {
    log('Dependencias sin cambios; archivos del plugin actualizados in-place.');
  }
}

log('Instalación completada. Antigravity descubrirá el plugin automáticamente.');
