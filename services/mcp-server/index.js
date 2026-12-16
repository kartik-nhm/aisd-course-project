const express = require('express');
const cors = require('cors');
const readline = require('readline');

const { getConfig } = require('./src/security');
const {
  SERVER_INFO,
  SUPPORTED_PROTOCOL_VERSION,
  handleJsonRpcMessage,
  executeTool,
  listTools,
  listResources,
  listPrompts,
} = require('./src/mcpDispatcher');

function createMcpRouter(options = {}) {
  const router = express.Router();
  router.use(express.json({ limit: '5mb' }));

  const getBackendUrl = (req) => {
    if (typeof options.resolveBackendUrl === 'function' && req) {
      return options.resolveBackendUrl(req).replace(/\/+$/, '');
    }
    return (options.backendUrl || getConfig().BACKEND_API_URL).replace(/\/+$/, '');
  };

  router.get('/health', (req, res) => {
    res.json({
      status: 'online',
      service: SERVER_INFO.name,
      version: SERVER_INFO.version,
      protocolVersion: SUPPORTED_PROTOCOL_VERSION,
      toolsCount: listTools().length,
      resourcesCount: listResources().length,
      promptsCount: listPrompts().length,
      backendUrl: getBackendUrl(req),
      timestamp: new Date().toISOString(),
    });
  });

  router.get('/', (_req, res) => {
    res.json({
      status: 'ready',
      transport: 'streamable-http',
      serverInfo: SERVER_INFO,
      protocolVersion: SUPPORTED_PROTOCOL_VERSION,
      endpoints: {
        rpc: 'POST /mcp',
        health: 'GET /mcp/health',
      },
    });
  });

  router.post('/', async (req, res) => {
    const authHeader = req.headers.authorization || req.headers.token || '';
    const ctx = {
      authorization: authHeader,
      backendUrl: getBackendUrl(req),
    };

    const payload = req.body;
    if (Array.isArray(payload)) {
      const responses = [];
      for (const item of payload) {
        const out = await handleJsonRpcMessage(item, ctx);
        if (out !== null) responses.push(out);
      }
      if (responses.length === 0) {
        return res.status(202).end();
      }
      return res.json(responses);
    }

    const response = await handleJsonRpcMessage(payload, ctx);
    if (response === null) {
      return res.status(202).end();
    }

    const accept = String(req.headers.accept || '');
    if (accept.includes('text/event-stream') && !accept.includes('application/json')) {
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.write(`event: message\ndata: ${JSON.stringify(response)}\n\n`);
      return res.end();
    }

    return res.json(response);
  });

  return router;
}

function createMcpApp(options = {}) {
  const app = express();
  app.use(cors({ origin: true, credentials: true }));
  app.use('/mcp', createMcpRouter(options));
  app.get('/health', (_req, res) => res.redirect('/mcp/health'));
  return app;
}

function startStdioTransport() {
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  const defaultAuth = process.env.MCP_AUTH_TOKEN ? `Bearer ${process.env.MCP_AUTH_TOKEN}` : '';

  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      const parseErr = {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error: Invalid JSON' },
      };
      process.stdout.write(`${JSON.stringify(parseErr)}\n`);
      return;
    }

    try {
      const res = await handleJsonRpcMessage(msg, { authorization: defaultAuth });
      if (res !== null) {
        process.stdout.write(`${JSON.stringify(res)}\n`);
      }
    } catch (err) {
      const internalErr = {
        jsonrpc: '2.0',
        id: msg?.id ?? null,
        error: { code: -32603, message: err?.message || 'Internal MCP server error' },
      };
      process.stdout.write(`${JSON.stringify(internalErr)}\n`);
    }
  });

  process.stderr.write(`[${SERVER_INFO.name}] Listening on stdio transport\n`);
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.includes('--stdio') || process.env.MCP_TRANSPORT === 'stdio') {
    startStdioTransport();
  } else {
    const port = getConfig().MCP_PORT;
    const app = createMcpApp();
    app.listen(port, () => {
      console.log(`[${SERVER_INFO.name}] Streamable HTTP MCP listening on http://localhost:${port}/mcp`);
    });
  }
}

module.exports = {
  createMcpRouter,
  createMcpApp,
  handleJsonRpcMessage,
  executeTool,
  listTools,
  listResources,
  listPrompts,
};
