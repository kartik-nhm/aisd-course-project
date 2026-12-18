const { v4: uuidv4 } = require('uuid');
const { getConfig, verifyBearerToken } = require('./security');
const { listTools, executeDomainTool, formatToolResult } = require('./tools');
const { listResources, listResourceTemplates, readResource } = require('./resources');
const { listPrompts, getPrompt } = require('./prompts');

const SERVER_INFO = {
  name: 'smart-telehealth-mcp-server',
  version: '1.0.0',
};

const SUPPORTED_PROTOCOL_VERSION = '2025-03-26';

function jsonRpcResult(id, result) {
  return {
    jsonrpc: '2.0',
    id,
    result,
  };
}

function jsonRpcError(id, code, message, data = undefined) {
  return {
    jsonrpc: '2.0',
    id: id ?? null,
    error: {
      code,
      message,
      ...(data !== undefined ? { data } : {}),
    },
  };
}

function buildContext(rawCtx = {}) {
  const cfg = getConfig();
  let auth = rawCtx.auth || null;
  let token = rawCtx.token || '';
  let tokenError = null;

  if (!auth && rawCtx.authorization) {
    const verified = verifyBearerToken(rawCtx.authorization);
    if (verified.provided && !verified.valid) {
      tokenError = verified.error || 'Invalid or expired authentication token';
    } else if (verified.valid) {
      auth = verified.auth;
      token = verified.token;
    }
  } else if (token && !auth) {
    const verified = verifyBearerToken(token);
    if (verified.provided && !verified.valid) {
      tokenError = verified.error || 'Invalid or expired authentication token';
    } else if (verified.valid) {
      auth = verified.auth;
      token = verified.token;
    }
  }

  return {
    backendUrl: (rawCtx.backendUrl || cfg.BACKEND_API_URL).replace(/\/+$/, ''),
    token,
    auth,
    tokenError,
    requestId: rawCtx.requestId || uuidv4(),
    route: rawCtx.route || '/',
    vacpCapabilities: rawCtx.vacpCapabilities || null,
    vacpState: rawCtx.vacpState || null,
    confirmedWrite: Boolean(rawCtx.confirmedWrite),
  };
}

async function executeTool(toolName, args = {}, rawCtx = {}) {
  const ctx = buildContext(rawCtx);
  if (ctx.tokenError) {
    return {
      ok: false,
      status: 401,
      code: 'UNAUTHORIZED',
      error: ctx.tokenError,
    };
  }
  return executeDomainTool(toolName, args, ctx);
}

/**
 * Handles a single JSON-RPC 2.0 MCP request object.
 * Returns null for JSON-RPC notifications (requests without `id`).
 */
async function handleJsonRpcMessage(message, rawCtx = {}) {
  if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0' || !message.method) {
    return jsonRpcError(message?.id ?? null, -32600, 'Invalid Request: Expected JSON-RPC 2.0 payload with method');
  }

  const isNotification = message.id === undefined || message.id === null;
  const id = message.id;
  const method = String(message.method);
  const params = message.params && typeof message.params === 'object' ? message.params : {};
  const ctx = buildContext(rawCtx);

  // Reject explicitly invalid/expired JWTs immediately
  if (ctx.tokenError && method !== 'initialize' && method !== 'ping') {
    if (isNotification) return null;
    return jsonRpcError(id, -32001, ctx.tokenError, { status: 401 });
  }

  if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
    return null;
  }

  if (method === 'ping') {
    return isNotification ? null : jsonRpcResult(id, {});
  }

  if (method === 'initialize') {
    return isNotification
      ? null
      : jsonRpcResult(id, {
          protocolVersion: SUPPORTED_PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
            prompts: { listChanged: false },
          },
          serverInfo: SERVER_INFO,
        });
  }

  if (method === 'tools/list') {
    return isNotification ? null : jsonRpcResult(id, { tools: listTools(ctx.auth?.role) });
  }

  if (method === 'tools/call') {
    if (isNotification) return null;
    const toolName = String(params.name || '').trim();
    if (!toolName) {
      return jsonRpcError(id, -32602, 'Invalid params: "name" is required for tools/call');
    }

    const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
    const outcome = await executeDomainTool(toolName, args, ctx);

    if (outcome.code === 'TOOL_NOT_FOUND') {
      return jsonRpcError(id, -32601, outcome.error);
    }
    if (outcome.code === 'INVALID_PARAMS') {
      return jsonRpcError(id, -32602, outcome.error, { issues: outcome.issues });
    }

    if (!outcome.ok) {
      return jsonRpcResult(
        id,
        formatToolResult(
          {
            ok: false,
            status: outcome.status || 400,
            code: outcome.code || 'TOOL_ERROR',
            error: outcome.error || 'Tool execution failed',
            ...(outcome.result ? { details: outcome.result } : {}),
          },
          true
        )
      );
    }

    return jsonRpcResult(id, formatToolResult({ ok: true, ...outcome.result }, false));
  }

  if (method === 'resources/list') {
    return isNotification ? null : jsonRpcResult(id, { resources: listResources() });
  }

  if (method === 'resources/templates/list') {
    return isNotification ? null : jsonRpcResult(id, { resourceTemplates: listResourceTemplates() });
  }

  if (method === 'resources/read') {
    if (isNotification) return null;
    const uri = String(params.uri || '').trim();
    if (!uri) {
      return jsonRpcError(id, -32602, 'Invalid params: "uri" is required for resources/read');
    }
    const res = await readResource(uri, ctx);
    if (!res.ok) {
      const errCode = res.status === 401 || res.status === 403 ? -32001 : -32002;
      return jsonRpcError(id, errCode, res.error || 'Failed to read resource', { status: res.status });
    }
    return jsonRpcResult(id, { contents: res.contents });
  }

  if (method === 'prompts/list') {
    return isNotification ? null : jsonRpcResult(id, { prompts: listPrompts() });
  }

  if (method === 'prompts/get') {
    if (isNotification) return null;
    const name = String(params.name || '').trim();
    if (!name) {
      return jsonRpcError(id, -32602, 'Invalid params: "name" is required for prompts/get');
    }
    const promptRes = getPrompt(name, params.arguments || {});
    if (!promptRes.ok) {
      return jsonRpcError(id, -32602, promptRes.error);
    }
    return jsonRpcResult(id, {
      description: promptRes.description,
      messages: promptRes.messages,
    });
  }

  return isNotification ? null : jsonRpcError(id, -32601, `Method not found: ${method}`);
}

module.exports = {
  SERVER_INFO,
  SUPPORTED_PROTOCOL_VERSION,
  handleJsonRpcMessage,
  executeTool,
  listTools,
  listResources,
  listResourceTemplates,
  listPrompts,
};
