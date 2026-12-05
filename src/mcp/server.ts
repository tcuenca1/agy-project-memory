import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { openMemoryDatabase } from '../core/db.js';
import { resolveDbPath } from '../core/paths.js';
import { ProjectMemoryRepository } from '../core/repository.js';
import { APP_MIME_TYPE, APP_RESOURCE_URI, loadAppHtml } from './helpers.js';
import { registerAppTools } from './tools-app.js';
import { registerModelTools } from './tools-model.js';

export function createMemoryMcpServer(repo: ProjectMemoryRepository): McpServer {
  const server = new McpServer({
    name: 'agy-project-memory',
    version: '1.0.0',
  });

  server.registerResource(
    'project-memory-app',
    APP_RESOURCE_URI,
    {
      title: 'Panel de Memoria de Proyecto',
      description: 'Interfaz interactiva para consultar y editar la memoria compartida del proyecto.',
      mimeType: APP_MIME_TYPE,
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
    },
    async () => ({
      contents: [
        {
          uri: APP_RESOURCE_URI,
          mimeType: APP_MIME_TYPE,
          text: loadAppHtml(),
        },
      ],
    }),
  );

  registerModelTools(server, repo);
  registerAppTools(server, repo);

  return server;
}

function parseDataDirArg(argv: string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--data-dir=')) {
      return arg.slice('--data-dir='.length);
    }
    if (arg === '--data-dir' && argv[i + 1]) {
      return argv[i + 1];
    }
  }
  return undefined;
}

async function main(): Promise<void> {
  const explicitDataDir = parseDataDirArg(process.argv.slice(2));
  const dbPath = resolveDbPath(explicitDataDir);
  const db = openMemoryDatabase(dbPath);
  const repo = new ProjectMemoryRepository(db);
  const server = createMemoryMcpServer(repo);
  const transport = new StdioServerTransport();

  const cleanup = () => {
    try {
      db.close();
    } catch {
      // Ignorar si ya estaba cerrada.
    }
  };

  process.on('SIGINT', () => {
    cleanup();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    cleanup();
    process.exit(0);
  });

  await server.connect(transport);
}

const isDirectExecution =
  process.argv[1] &&
  (process.argv[1].endsWith('server.js') || process.argv[1].endsWith('server.ts'));

if (isDirectExecution) {
  main().catch((err) => {
    const msg = err instanceof Error ? err.stack ?? err.message : String(err);
    process.stderr.write(`[agy-project-memory] Fatal MCP server error: ${msg}\n`);
    process.exit(1);
  });
}
