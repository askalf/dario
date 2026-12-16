/** What an OpenAI-shape structured output setting becomes on a Claude request. */
export interface ClaudeOutputFormat {
  /** For `output_config.format`, which Claude enforces. */
  format?: Record<string, unknown>;
  /** For the end of the system prompt, which Claude follows as best it can. */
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

/** A system prompt without the instruction above at its end. */
export function withoutJsonInstruction(system: string): string {
  const at = Math.max(system.lastIndexOf(JSON_MODE), system.lastIndexOf(FIT_SCHEMA));
  return at < 0 ? system : system.slice(0, at).trimEnd();
}
