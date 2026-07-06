import Anthropic from '@anthropic-ai/sdk';
import { env } from '../env';

let client: Anthropic | null = null;

export function anthropic(): Anthropic {
  if (!client) client = new Anthropic({ apiKey: env('ANTHROPIC_API_KEY') });
  return client;
}

/**
 * Call Claude with a single forced tool so the response is schema-validated
 * JSON rather than free text.
 */
export async function structuredCall<T>(params: {
  model: string;
  system: string;
  user: string;
  toolName: string;
  schema: Record<string, unknown>;
  maxTokens?: number;
}): Promise<T> {
  const response = await anthropic().messages.create({
    model: params.model,
    max_tokens: params.maxTokens ?? 1024,
    system: params.system,
    messages: [{ role: 'user', content: params.user }],
    tools: [
      {
        name: params.toolName,
        description: 'Record the result of the analysis.',
        input_schema: params.schema as Anthropic.Tool.InputSchema,
      },
    ],
    tool_choice: { type: 'tool', name: params.toolName },
  });
  for (const block of response.content) {
    if (block.type === 'tool_use' && block.name === params.toolName) {
      return block.input as T;
    }
  }
  throw new Error(`Model did not return a ${params.toolName} tool call`);
}

export async function textCall(params: {
  model: string;
  system: string;
  user: string;
  maxTokens?: number;
}): Promise<string> {
  const response = await anthropic().messages.create({
    model: params.model,
    max_tokens: params.maxTokens ?? 1024,
    system: params.system,
    messages: [{ role: 'user', content: params.user }],
  });
  return response.content
    .filter((block): block is Anthropic.TextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('')
    .trim();
}
