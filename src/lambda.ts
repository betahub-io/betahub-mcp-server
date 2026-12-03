import { IncomingMessage, ServerResponse } from 'node:http';
import * as Sentry from '@sentry/aws-serverless';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { agentSessionFor, isInitialize, MCP_SESSION_HEADER } from './lib/agentSession.js';
import { validateToken } from './lib/auth.js';
import { AuthenticationError } from './errors.js';
import { createServer } from './server.js';

// Reporting is opt-in via SENTRY_DSN, supplied as a Lambda environment variable — no DSN
// is committed to this repository. Left unset (the default for anyone running their own
// copy) nothing is initialized, and captureException/flush below degrade to no-ops.
//
// This is deliberately handler-level only. Errors raised inside MCP tools never arrive
// here: the SDK catches them during tool dispatch and turns them into `isError` results,
// so what this sees is the crash class that would otherwise surface as a bare 502 with
// nothing but a CloudWatch line behind it.
if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    // Error reporting only — this endpoint is per-request and cold-start sensitive.
    tracesSampleRate: 0,
  });
}

export interface ApiGatewayEvent {
  version: string;
  headers: Record<string, string | undefined>;
  requestContext: {
    http: {
      method: string;
      path: string;
    };
  };
  body?: string;
  isBase64Encoded: boolean;
}

export interface ApiGatewayResult {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

function extractToken(headers: Record<string, string | undefined>): string | undefined {
  const auth = headers['authorization'] || headers['Authorization'];
  if (!auth) return undefined;

  if (auth.startsWith('Bearer ')) {
    return auth.slice(7);
  }
  return auth;
}

type MockAuth = { token: string; clientId: string; scopes: string[]; extra?: { agentSession?: string } };

function createMockRequest(
  method: string,
  headers: Record<string, string | undefined>,
  token?: string,
  agentSession?: string,
): IncomingMessage & { auth?: MockAuth } {
  const req = {
    method,
    headers: headers as Record<string, string>,
  } as IncomingMessage & { auth?: MockAuth };

  if (token) {
    req.auth = { token, clientId: '', scopes: [], extra: agentSession ? { agentSession } : undefined };
  }

  return req;
}

function createMockResponse(): {
  res: ServerResponse;
  getResult: () => Promise<{ statusCode: number; headers: Record<string, string>; body: string }>;
} {
  let statusCode = 200;
  let responseHeaders: Record<string, string> = {};
  let body = '';
  let resolvePromise: (value: { statusCode: number; headers: Record<string, string>; body: string }) => void;

  const resultPromise = new Promise<{ statusCode: number; headers: Record<string, string>; body: string }>(
    (resolve) => { resolvePromise = resolve; }
  );

  const closeHandlers: Array<() => void> = [];

  const res = {
    writeHead(status: number, headers?: Record<string, string>) {
      statusCode = status;
      if (headers) {
        responseHeaders = { ...responseHeaders, ...headers };
      }
      return res;
    },
    end(data?: string) {
      if (data) body += data;
      resolvePromise!({ statusCode, headers: responseHeaders, body });
      for (const handler of closeHandlers) handler();
      return res;
    },
    write(data: string) {
      body += data;
      return true;
    },
    on(event: string, callback: () => void) {
      if (event === 'close') closeHandlers.push(callback);
      return res;
    },
    flushHeaders() {},
  } as unknown as ServerResponse;

  return { res, getResult: () => resultPromise };
}

// HTTP header names are case-insensitive; the transport writes "Content-Type", the defaults
// "content-type". Kept as two keys, both are sent and a client reads the values joined.
function lowercaseKeys(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));
}

// A JSON-RPC server error, like the other refusals here (-32000).
const TOKEN_REFUSED_CODE = -32001;

/** Why BetaHub refuses the token, or nothing when it accepts it. A BetaHub outage throws. */
async function tokenRefusal(token: string): Promise<string | undefined> {
  try {
    await validateToken(token);
    return undefined;
  } catch (error) {
    if (error instanceof AuthenticationError) return `BetaHub did not accept the token: ${error.message}`;
    throw error;
  }
}

// HTTP 200, not 401: on a 401 mcp-remote starts an OAuth sign-in this server does not offer,
// and the client would never show why.
function refusedSession(message: string, id: unknown): ApiGatewayResult {
  return {
    statusCode: 200,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', error: { code: TOKEN_REFUSED_CODE, message }, id }),
  };
}

function initializeId(body: unknown): unknown {
  const messages: unknown[] = Array.isArray(body) ? body : [body];
  const initialize = messages.find((message) => isInitialize(message)) as { id?: unknown } | undefined;
  return initialize?.id ?? null;
}

export async function handler(event: ApiGatewayEvent): Promise<ApiGatewayResult> {
  try {
    return await handleRequest(event);
  } catch (error) {
    Sentry.captureException(error);
    // Lambda freezes the process as soon as the handler settles, so an unflushed event
    // is a lost event. Bounded well inside the function's 30s timeout.
    await Sentry.flush(2000);
    // Rethrow unchanged: the 502 this produces is the pre-existing contract, and
    // swallowing it here would turn a crash into a silent success.
    throw error;
  }
}

async function handleRequest(event: ApiGatewayEvent): Promise<ApiGatewayResult> {
  const method = event.requestContext.http.method;

  if (method !== 'POST') {
    return {
      statusCode: 405,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Method not allowed' },
        id: null,
      }),
    };
  }

  const token = extractToken(event.headers);
  if (!token) {
    return {
      statusCode: 401,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Authorization header required' },
        id: null,
      }),
    };
  }

  let parsedBody: unknown;
  try {
    const rawBody = event.isBase64Encoded && event.body
      ? Buffer.from(event.body, 'base64').toString('utf-8')
      : event.body;

    if (!rawBody) {
      return {
        statusCode: 400,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          error: { code: -32700, message: 'Parse error: empty body' },
          id: null,
        }),
      };
    }

    parsedBody = JSON.parse(rawBody);
  } catch {
    return {
      statusCode: 400,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        error: { code: -32700, message: 'Parse error: invalid JSON' },
        id: null,
      }),
    };
  }

  // A token BetaHub does not accept is refused as the session starts (2026-12-03: a client with a
  // mistyped token was served as a signed-out visitor and took the public project list for its own).
  if (isInitialize(parsedBody)) {
    const refusal = await tokenRefusal(token);
    if (refusal) return refusedSession(refusal, initializeId(parsedBody));
  }

  const server = createServer();
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  try {
    await server.connect(transport);

    const agentSession = agentSessionFor(parsedBody, event.headers);
    const req = createMockRequest(method, event.headers, token, agentSession);
    const { res, getResult } = createMockResponse();

    await transport.handleRequest(req, res, parsedBody);

    const result = await getResult();
    const headers: Record<string, string> = { 'content-type': 'application/json', ...lowercaseKeys(result.headers) };
    // The client sends it back on every request, so the backend can tell this session from others.
    if (agentSession && isInitialize(parsedBody)) headers[MCP_SESSION_HEADER] = agentSession;

    return {
      statusCode: result.statusCode,
      headers,
      body: result.body,
    };
  } finally {
    await transport.close();
    await server.close();
  }
}
