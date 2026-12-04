import type { ToolCallArgsParseError } from '../../stream/types';

const MAX_RAW_ARGUMENT_EXCERPT = 500;

/**
 * Builds the model-facing error for a tool call whose arguments could not be parsed.
 *
 * The call itself is still replayed with `{}` for provider compatibility (#28099), so the
 * tool result has to explain that the placeholder is not what the model sent. Keeping the
 * parser's own message and (a bounded excerpt of) the raw arguments lets the model fix the
 * actual problem instead of guessing from a contradiction.
 */
export function buildInvalidToolCallArgumentsMessage({
  toolName,
  argsParseError,
}: {
  toolName: string;
  argsParseError?: ToolCallArgsParseError;
}): string {
  if (!argsParseError) {
    // Stored calls from before parse diagnostics were kept have no raw text or reason.
    return `Tool "${toolName}" received invalid arguments — the provided JSON could not be parsed. Please provide valid JSON arguments.`;
  }

  const length = argsParseError.length;
  const reason = argsParseError.message.trim() || 'unknown JSON parse error';
  const raw = argsParseError.text;
  const truncated = raw.length < length;
  const rawLabel = truncated
    ? `The raw arguments (first ${raw.length} of ${length} characters) were`
    : 'The raw arguments were';

  return (
    `Tool "${toolName}" was not executed: its arguments (${length} character${length === 1 ? '' : 's'}) ` +
    `were not valid JSON (${reason}). The arguments shown for this call are a placeholder, not what you sent. ` +
    `${rawLabel}: ${JSON.stringify(raw)}`
  );
}

/** The raw text is diagnostic context for the model, not a transcript: keep it bounded. */
export function truncateToolCallArgsText(text: string): { text: string; truncated: boolean } {
  if (text.length <= MAX_RAW_ARGUMENT_EXCERPT) return { text, truncated: false };
  return { text: text.slice(0, MAX_RAW_ARGUMENT_EXCERPT), truncated: true };
}
