/** What an OpenAI-shape structured output setting becomes on a Claude request. */
export interface ClaudeOutputFormat {
  /** For `output_config.format`, which Claude enforces. */
  format?: Record<string, unknown>;
  /** For `withJsonInstruction`: Claude follows it as best it can. */
  instruction?: string;
}

const ONLY_JSON = 'and nothing else: no code fence, no text before or after it.';
const JSON_MODE = `Answer with one JSON object ${ONLY_JSON}`;
/** The schema follows on a line of its own. */
const FIT_SCHEMA = `Answer with JSON that fits this JSON schema, ${ONLY_JSON}\n`;

/**
 * Translate `response_format` (chat/completions) or `text.format` (Responses).
 *
 * Claude enforces a JSON schema, but answers 400 to one that leaves an object
 * open to other properties or limits a number or a length. A client that sets
 * `strict` asks for enforcement and gets it, with that 400 if its schema does
 * not fit. Without `strict` a schema is best effort and often breaks those
 * rules, so it goes as an instruction; so does JSON mode, which Claude does not
 * have. Plain text is the default and adds nothing. Any other type goes as it
 * is, for upstream to reject. Pure; exported for tests.
 */
export function toClaudeOutputFormat(format: unknown): ClaudeOutputFormat {
  if (format === null || typeof format !== 'object') return {};
  const f = format as { type?: unknown; json_schema?: Record<string, unknown> | null };
  if (f.type === undefined || f.type === 'text') return {};
  if (f.type === 'json_object') return { instruction: JSON_MODE };
  if (f.type !== 'json_schema') return { format: { ...f } };
  // chat/completions nests the schema under `json_schema`; Responses does not.
  const { schema, strict } = (f.json_schema ?? f) as { schema?: unknown; strict?: unknown };
  if (strict === true) return { format: { type: 'json_schema', schema } };
  return { instruction: FIT_SCHEMA + JSON.stringify(schema ?? {}) };
}

/**
 * A system prompt with the instruction above after the client's own text, in a
 * block of its own: `splitJsonInstruction` then finds it without guessing where
 * the client's text ends.
 */
export function withJsonInstruction(clientText: string, instruction: string): Array<{ type: string; text: string }> {
  const block = { type: 'text', text: instruction };
  return clientText ? [{ type: 'text', text: clientText }, block] : [block];
}

/** The two apart again. `system` is what the client sent, undefined if it sent none. */
export function splitJsonInstruction(system: unknown): { system: unknown; instruction?: string } {
  const last: unknown = Array.isArray(system) ? system[system.length - 1]?.text : undefined;
  if (typeof last !== 'string' || !isJsonInstruction(last)) return { system };
  const rest = (system as unknown[]).slice(0, -1);
  return { system: rest.length > 0 ? rest : undefined, instruction: last };
}

function isJsonInstruction(text: string): boolean {
  if (text === JSON_MODE) return true;
  if (!text.startsWith(FIT_SCHEMA)) return false;
  try { JSON.parse(text.slice(FIT_SCHEMA.length)); return true; } catch { return false; }
}
