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
 * `output_config.format` of a Messages request. Best effort is marked with
 * `strict: false`, also where the client left `strict` out. Plain text is the
 * default and is undefined here. Any other type stays as it is, for upstream to
 * reject. Pure; exported for tests.
 */
export function toOutputFormat(format: unknown): Record<string, unknown> | undefined {
  if (format === null || typeof format !== 'object') return undefined;
  const f = format as { type?: unknown; json_schema?: Record<string, unknown> | null };
  if (f.type === undefined || f.type === 'text') return undefined;
  if (f.type !== 'json_schema') return { ...f };
  // chat/completions nests the schema under `json_schema`; Responses does not.
  const { schema, strict } = (f.json_schema ?? f) as { schema?: unknown; strict?: unknown };
  return strict === true ? { type: 'json_schema', schema } : { type: 'json_schema', strict: false, schema };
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
  return { format };
}

/** The same for a Messages body that goes out without the Claude Code template. Changes it in place. */
export function applyClaudeFormat(body: Record<string, unknown>): void {
  const { format, ...rest } = (body.output_config ?? {}) as Record<string, unknown>;
  const { instruction } = claudeFormat(format);
  if (instruction === undefined) return;
  if (Object.keys(rest).length > 0) body.output_config = rest;
  else delete body.output_config;
  if (Array.isArray(body.system)) body.system = [...body.system as unknown[], { type: 'text', text: instruction }];
  else body.system = body.system ? `${body.system as string}\n\n${instruction}` : instruction;
}
