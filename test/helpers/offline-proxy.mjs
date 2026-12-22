const INHERITED_PREFIXES = ['DARIO_', 'ANTHROPIC_', 'OPENAI_', 'CLAUDE_'];
const ANTHROPIC_ORIGIN = 'https://api.anthropic.com';

// Not an operator's setting but the suite's: where all.test.mjs has its files reserve their ports.
const KEPT = 'DARIO_TEST_PORT_DIR';

export function isolateProxyEnv() {
  for (const key of Object.keys(process.env)) {
    if (key !== KEPT && INHERITED_PREFIXES.some((prefix) => key.startsWith(prefix))) delete process.env[key];
  }
  // The session presence pulse goes through a test's stand-in for the API, which would count it as a request.
  process.env.DARIO_PRESENCE = '0';
}

export function refuseOutboundFetch({ claudeModels = ['claude-sonnet-5'] } = {}) {
  const loopbackFetch = globalThis.fetch;
  const refused = [];
  globalThis.fetch = async (input, init) => {
    const raw = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
    const url = new URL(raw);
    if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return loopbackFetch(input, init);
    if (url.origin === ANTHROPIC_ORIGIN && url.pathname === '/v1/models') {
      return new Response(JSON.stringify({ data: claudeModels.map((id) => ({ id, type: 'model' })) }), {
        status: 200, headers: { 'content-type': 'application/json' },
      });
    }
    refused.push(`${url.origin}${url.pathname}`);
    throw new TypeError(`outbound request refused by the test: ${url.origin}${url.pathname}`);
  };
  return refused;
}
