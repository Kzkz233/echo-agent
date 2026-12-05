import type { Api, AssistantMessage, Model, ProviderStreams, StreamOptions, TranscriptContext } from '@earendil-works/pi-ai';
import {
  createAssistantMessageEventStream,
  type AssistantMessageEventStream,
} from '@earendil-works/pi-ai/utils/event-stream';

type ReasoningText = { type: 'reasoning_text'; text: string };
type ReasoningItem = {
  type: 'reasoning';
  id: string;
  content?: ReasoningText[] | null;
  encrypted_content?: string | null;
};
type ResponsesEvent = {
  type: string;
  output_index?: number;
  content_index?: number;
  item_id?: string;
  item?: ReasoningItem;
  delta?: string;
  text?: string;
  response?: { output?: ReasoningItem[] };
};

function rawText(parts: ReasoningItem['content']): parts is ReasoningText[] {
  return Array.isArray(parts) && parts.length > 0 &&
    parts.every(part => part?.type === 'reasoning_text' && typeof part.text === 'string') &&
    parts.some(part => part.text.length > 0);
}

/** Keep Responses replay data separate from the display text in a Pi thinking block. */
function captureReasoning() {
  const ids = new Map<number, string>();
  const items = new Map<string, ReasoningText[]>();
  const streamed = new Map<string, Map<number, { chunks: string[]; text?: string }>>();
  const save = (item?: ReasoningItem) => {
    if (item?.type === 'reasoning' && item.id && rawText(item.content)) items.set(item.id, item.content);
  };
  return {
    observe(value: unknown) {
      const event = value as ResponsesEvent;
      if (event.type === 'response.output_item.added' && event.item?.type === 'reasoning' &&
          event.item.id && event.output_index !== undefined) {
        ids.set(event.output_index, event.item.id);
      }
      if (event.type === 'response.output_item.done') save(event.item);
      if (event.type === 'response.completed' || event.type === 'response.incomplete')
        for (const item of event.response?.output ?? []) save(item);
      if (event.type !== 'response.reasoning_text.delta' && event.type !== 'response.reasoning_text.done') return;
      const id = event.item_id || (event.output_index === undefined ? undefined : ids.get(event.output_index));
      if (!id) return;
      const index = event.content_index ?? 0;
      const contents = streamed.get(id) ?? new Map();
      const part = contents.get(index) ?? { chunks: [] };
      if (typeof event.delta === 'string') part.chunks.push(event.delta);
      if (typeof event.text === 'string') part.text = event.text;
      contents.set(index, part);
      streamed.set(id, contents);
    },
    finish(message: AssistantMessage) {
      if (!items.size && !streamed.size) return message;
      return {
        ...message,
        content: message.content.map(block => {
          if (block.type !== 'thinking' || !block.thinkingSignature) return block;
          let item: ReasoningItem;
          try { item = JSON.parse(block.thinkingSignature); } catch { return block; }
          // Native content and opaque signatures already carry their own replay contract.
          if (item?.type !== 'reasoning' || !item.id || item.encrypted_content || rawText(item.content)) return block;
          const parts = streamed.get(item.id);
          const content = items.get(item.id) ?? (parts && [...parts.entries()]
            .sort(([a], [b]) => a - b)
            .map(([, { text, chunks }]) => ({ type: 'reasoning_text' as const, text: text ?? chunks.join('') })));
          return rawText(content)
            ? { ...block, thinkingSignature: JSON.stringify({ ...item, content }) }
            : block;
        }),
      };
    },
  };
}

export function withResponsesReplay(provider: ProviderStreams): ProviderStreams {
  function wrap<Options extends StreamOptions>(
    open: (model: Model<Api>, context: TranscriptContext, options?: Options) => AssistantMessageEventStream,
  ) {
    return (model: Model<Api>, context: TranscriptContext, options?: Options) => {
      const capture = captureReasoning();
      const source = open(model, context, {
        ...options,
        async onProviderStreamEvent(event, model) {
          capture.observe(event);
          await options?.onProviderStreamEvent?.(event, model);
        },
      } as Options);
      const output = createAssistantMessageEventStream();
      void (async () => {
        for await (const event of source) {
          if (event.type === 'done') {
            output.push({ ...event, message: capture.finish(event.message) });
            return;
          }
          output.push(event);
          if (event.type === 'error') return;
        }
        output.end(capture.finish(await source.result()));
      })().catch(error => {
        // Keep the provider's usual non-throwing stream contract.
        const reason = options?.signal?.aborted ? 'aborted' : 'error';
        output.push({ type: 'error', reason, error: {
          role: 'assistant', content: [], api: model.api, provider: model.provider, model: model.id,
          timestamp: Date.now(), stopReason: reason, errorMessage: String(error),
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        } });
      });
      return output;
    };
  }
  return { ...provider, stream: wrap(provider.stream), streamSimple: wrap(provider.streamSimple) };
}

export const reasoningReplayRejected = (message: string) =>
  /(?:reasoning_text|reasoning_content).{0,110}(?:pass(?:ed)? back|required|missing)|(?:missing|required).{0,70}(?:reasoning_text|reasoning_content)/i.test(message);

export const reasoningReplayIssue = '模型接口拒绝续接工具结果，要求回传完整思考数据。请测试此模型连接的协议兼容性。';

export function responsesReplayMaterial(message: AssistantMessage): 'native' | 'summary' | 'absent' {
  let hasNative = false;
  for (const block of message.content) {
    if (block.type !== 'thinking' || !block.thinkingSignature) continue;
    try {
      const item = JSON.parse(block.thinkingSignature);
      if (item?.type !== 'reasoning') continue;
      if (item.encrypted_content || rawText(item.content)) hasNative = true;
      else if (Array.isArray(item.summary) && item.summary.some((part: { text?: string }) => !!part?.text))
        return 'summary';
    } catch { /* Keep unsupported historical signatures opaque. */ }
  }
  return hasNative ? 'native' : 'absent';
}
