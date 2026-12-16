// Structured output on a Claude model. A request's format travels in
// `output_config.format`, whichever route it came in on, and becomes text only
// as the request goes out: the client's system prompt is never searched for it,
// and a resume that drops the field drops all of it.

const ONLY_JSON = 'and nothing else: no code fence, no text before or after it.';
/** JSON mode for a model that has none. */
export const JSON_MODE = `Answer with one JSON object ${ONLY_JSON}`;
/** The schema follows on a line of its own. */
const FIT_SCHEMA = `Answer with JSON that fits this JSON schema, ${ONLY_JSON}\n`;

/**
 * `response_format` (chat/completions) or `text.format` (Responses) as the
 * `output_config.format` of a Messages request. `strict` is always stated, false
 * where the client left it out, and is for dario to read: Claude's format has no
 * such field, and ChatGPT's has (a request may fall back there). Plain text is
 * the default and is undefined here. Any other type stays as it is, for upstream to
 * reject. Pure; exported for tests.
 */
export function toOutputFormat(format: unknown): Record<string, unknown> | undefined {
  if (format === null || typeof format !== 'object') return undefined;
  const f = format as { type?: unknown; json_schema?: Record<string, unknown> | null };
  if (f.type === undefined || f.type === 'text') return undefined;
  if (f.type !== 'json_schema') return { ...f };
  // chat/completions nests the schema under `json_schema`; Responses does not.
  const { schema, strict } = (f.json_schema ?? f) as { schema?: unknown; strict?: unknown };
  return { type: 'json_schema', strict: strict === true, schema };
}

/**
 * What Claude gets for an `output_config.format`: the format itself, which it
 * enforces, or an instruction for the end of the system prompt, which it
 * follows as best it can.
 *
 * Claude answers 400 to a schema that leaves an object open to other properties
 * or limits a number or a length. A client that asked for enforcement gets that
 * 400. A best effort schema often breaks those rules, so it goes as an
 * instruction; so does JSON mode, which Claude does not have.
 */
export function claudeFormat(format: unknown): { format?: unknown; instruction?: string } {
  if (format === null || format === undefined) return {};
  const f = format as { type?: unknown; strict?: unknown; schema?: unknown };
  if (f.type === 'json_object') return { instruction: JSON_MODE };
  if (f.type === 'json_schema' && f.strict === false) return { instruction: FIT_SCHEMA + JSON.stringify(f.schema ?? {}) };
  if (f.type !== 'json_schema' || f.strict !== true) return { format };
  const enforced = { ...f };
  delete enforced.strict;
  return { format: enforced };
}

/** The same for a Messages body that goes out without the Claude Code template. Changes it in place. */
export function applyClaudeFormat(body: Record<string, unknown>): void {
  const { format: asked, ...rest } = (body.output_config ?? {}) as Record<string, unknown>;
  const { format, instruction } = claudeFormat(asked);
  if (format !== undefined) body.output_config = { ...(body.output_config as Record<string, unknown>), format };
  if (instruction === undefined) return;
  if (Object.keys(rest).length > 0) body.output_config = rest;
  else delete body.output_config;
  if (Array.isArray(body.system)) body.system = [...body.system as unknown[], { type: 'text', text: instruction }];
  else body.system = body.system ? `${body.system as string}\n\n${instruction}` : instruction;
}
