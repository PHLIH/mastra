import { describe, expect, it } from 'vitest';
import { buildInvalidToolCallArgumentsMessage, truncateToolCallArgsText } from './tool-call-arguments-error';

describe('buildInvalidToolCallArgumentsMessage', () => {
  it('includes the parse reason, full length, placeholder notice and raw arguments', () => {
    const raw = '{"note": "half a sent';
    const message = buildInvalidToolCallArgumentsMessage({
      toolName: 'update_status',
      argsParseError: {
        message: 'Unexpected end of JSON input',
        text: raw,
        length: raw.length,
      },
    });

    expect(message).toContain('Tool "update_status" was not executed');
    expect(message).toContain(`(${raw.length} characters)`);
    expect(message).toContain('(Unexpected end of JSON input)');
    expect(message).toContain('The arguments shown for this call are a placeholder, not what you sent');
    expect(message).toContain(`The raw arguments were: ${JSON.stringify(raw)}`);
    expect(message).not.toContain('{}');
  });

  it('reports the full length and marks a bounded excerpt as truncated', () => {
    const raw = 'x'.repeat(1200);
    const { text, truncated } = truncateToolCallArgsText(raw);
    const message = buildInvalidToolCallArgumentsMessage({
      toolName: 'big_payload',
      argsParseError: { message: 'Unterminated string in JSON at position 1199', text, length: raw.length },
    });

    expect(truncated).toBe(true);
    expect(text).toHaveLength(500);
    expect(message).toContain('(1200 characters)');
    expect(message).toContain(`(first 500 of 1200 characters)`);
    expect(message).toContain(JSON.stringify(text));
    expect(message).not.toContain(raw);
  });

  it('keeps the legacy reason-less message for stored calls without parse diagnostics', () => {
    expect(buildInvalidToolCallArgumentsMessage({ toolName: 'team_status' })).toBe(
      'Tool "team_status" received invalid arguments — the provided JSON could not be parsed. Please provide valid JSON arguments.',
    );
  });
});
