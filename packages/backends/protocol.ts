import type { Model, ProviderStreams, SimpleStreamOptions } from '@earendil-works/pi-ai';
import { invariant, type GenerationProtocol, type Profile } from '../contracts/index.ts';
import { effectiveReasoning, selectedReasoning } from './model-metadata.ts';
import { withResponsesReplay } from './responses-replay.ts';

/** Normalize replay artifacts on the Responses wire without editing the durable transcript. */
export function responsesInputPayload(payload: unknown): unknown {
  const body = payload as { input?: unknown } | null;
  if (!body || !Array.isArray(body.input)) return payload;
  // Some gateways emit a standalone newline after a function call. On replay
  // Responses reads it as an intervening assistant message before the output.
  const pending = new Set<string>();
  let blanks: number[] = [];
  const redundant = new Set<number>();
  for (const [index, item] of (body.input as any[]).entries()) {
    if (pending.size && item?.type === 'message' && item.role === 'assistant' &&
        Array.isArray(item.content) && item.content.length && item.content.every((part: any) =>
          part?.type === 'output_text' && typeof part.text === 'string' && !part.text.trim() &&
          !part.annotations?.length && Object.keys(part).every(k => ['type','text','annotations'].includes(k)))) {
      blanks.push(index);
      continue;
    }
    const call = item?.type === 'function_call' || item?.type === 'custom_tool_call';
    const output = item?.type === 'function_call_output' || item?.type === 'custom_tool_call_output';
    if (output && pending.delete(item.call_id)) {
      for (const blank of blanks) redundant.add(blank);
      blanks = [];
    } else if (!call) { blanks = []; pending.clear(); }
    if (call && typeof item.call_id === 'string') pending.add(item.call_id);
  }
  return { ...body, input: body.input.filter((_, i) => !redundant.has(i)).map((item: any) => {
    if (item?.type !== 'message' || !Array.isArray(item.content)) return item;
    return { ...item, content: item.content.map((part: any) => {
      if (part?.type !== 'output_text' || !Array.isArray(part.annotations) || part.annotations.length) return part;
      const { annotations: _empty, ...text } = part;
      return text;
    }) };
  }) };
}

export function endpoint(profile: Profile, suffix: string) {
  const url = new URL(profile.endpoint);
  invariant(
    (url.protocol === 'https:' || (url.protocol === 'http:' && isLocal(url))) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash,
    'insecure_endpoint',
    '远程模型接口需要 HTTPS；本机接口可用 HTTP。',
  );
  url.pathname = url.pathname.replace(/\/$/, '') + suffix;
  return url;
}

function isLocal(url: URL) {
  return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

export const modelApiKey = (profile: Profile, key?: string) =>
  key || (isLocal(new URL(profile.endpoint)) ? 'echo-local-keyless' : undefined);

export function modelListRequest(
  profile: Profile,
  key?: string,
): { url: URL; headers: HeadersInit } {
  const anthropic = profile.protocol === 'anthropic-messages';
  const base = anthropic ? anthropicBase(profile) : profile.endpoint;
  return {
    url: endpoint({ ...profile, endpoint: base }, anthropic ? '/v1/models' : '/models'),
    headers: anthropic
      ? { 'anthropic-version': '2023-06-01', ...(key ? { 'x-api-key': key } : {}) }
      : key
        ? { Authorization: `Bearer ${key}` }
        : {},
  };
}

function anthropicBase(profile: Profile) {
  return endpoint(profile, '').href.replace(/\/$/, '').replace(/\/v1$/, '');
}

/** API and agent execution must interpret the same saved model options. */
export function outputTokensField(profile: Profile): 'max_tokens' | 'max_completion_tokens' {
  const field = profile.modelOptions.maxTokensField;
  return field === 'max_tokens' || field === 'max_completion_tokens'
    ? field
    : new URL(profile.endpoint).hostname === 'api.openai.com'
      ? 'max_completion_tokens'
      : 'max_tokens';
}

export function thinking(profile: Profile, override?: string) {
  if (profile.reasoningStyle === 'none') return {};
  profile = { ...profile, reasoningSupport: effectiveReasoning(profile, profile.reasoningSupport) };
  const { effort } = selectedReasoning(profile, override);
  const style =
    profile.reasoningStyle === 'auto'
      ? (profile.reasoningSupport?.style ?? 'effort')
      : profile.reasoningStyle;
  if (!effort || style === 'none') return {};
  if (style === 'enable_thinking') return { enable_thinking: effort !== 'off' };
  if (style === 'chat_template')
    return { chat_template_kwargs: { enable_thinking: effort !== 'off' } };
  if (style === 'deepseek')
    return {
      thinking: { type: effort === 'off' ? 'disabled' : 'enabled' },
      ...(effort === 'off' ? {} : { reasoning_effort: effort }),
    };
  const wire = profile.reasoningSupport?.wireValues?.[effort];
  return wire === null ? {} : { reasoning_effort: wire ?? (effort === 'off' ? 'none' : effort) };
}
export async function modelProtocol(profile: Profile, override?: string) {
  const api = profile.protocol;
  endpoint(profile, '');
  const providers: Record<GenerationProtocol, () => Promise<ProviderStreams>> = {
    'openai-completions': async () =>
      (await import('@earendil-works/pi-ai/api/openai-completions.lazy')).openAICompletionsApi(),
    'openai-responses': async () =>
      withResponsesReplay((await import('@earendil-works/pi-ai/api/openai-responses.lazy')).openAIResponsesApi()),
    'anthropic-messages': async () =>
      (await import('@earendil-works/pi-ai/api/anthropic-messages.lazy')).anthropicMessagesApi(),
  };
  const support = effectiveReasoning(profile, profile.reasoningSupport);
  const { effort } =
    profile.reasoningStyle === 'none'
      ? { effort: undefined }
      : selectedReasoning({ ...profile, reasoningSupport: support }, override);
  // Unknown capability metadata is not an instruction to discard an explicit
  // effort setting. Use the selected protocol's native parameter; custom APIs
  // can declare a different format without inventing supported effort levels.
  const style = profile.reasoningStyle === 'auto' ? (support?.style ?? 'effort') : profile.reasoningStyle;
  const nonChat = api !== 'openai-completions';
  const reasoning =
    effort && effort !== 'off' && (style === 'effort' || (nonChat && style === 'deepseek'))
      ? effort
      : undefined;
  const model: Model<GenerationProtocol> = {
    id: profile.model,
    name: profile.model,
    api,
    provider: 'echo-' + profile.id,
    baseUrl: api === 'anthropic-messages' ? anthropicBase(profile) : profile.endpoint,
    reasoning: Boolean(reasoning),
    ...(support?.wireValues ? { thinkingLevelMap: support.wireValues } : {}),
    input: profile.vision ? ['text', 'image'] : ['text'],
    contextWindow:
      typeof profile.modelOptions.contextWindowTokens === 'number'
        ? profile.modelOptions.contextWindowTokens
        : 0, // Unknown token capacity; contextChars is Echo's input character budget.
    maxTokens: profile.maxOutputTokens,
    ...(api === 'openai-completions'
      ? {
          compat: {
            supportsMidConvoSystemMessages: true,
            supportsStore: false,
            maxTokensField: outputTokensField(profile),
          },
        }
      : {}),
    ...(api === 'openai-responses'
      ? {
          compat: {
            supportsMidConvoSystemMessages: true,
            // Official Responses normalizes omitted strictness to a constrained
            // schema. Let Pi send strict:false for ordinary plugin functions.
            supportsStrictMode: new URL(profile.endpoint).origin === 'https://api.openai.com',
            // DeepSeek treats developer messages as user input, not system rules.
            // Preserve the authority of persona and channel instructions in thinking mode.
            ...(style === 'deepseek' ? { supportsDeveloperRole: false } : {}),
          },
        }
      : {}),
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  const onPayload: SimpleStreamOptions['onPayload'] = (payload) => {
    if (api === 'openai-completions') {
      const { reasoning_effort: _sdkEffort, ...body } = payload as Record<string, unknown>;
      return { ...body, ...thinking(profile, override) };
    }
    if (api === 'openai-responses') payload = responsesInputPayload(payload);
    if (
      api === 'openai-responses' &&
      effort === 'off' &&
      (style === 'effort' || style === 'deepseek')
    ) {
      const wire = support?.wireValues?.off;
      if (wire !== null) return { ...(payload as object), reasoning: { effort: wire ?? 'none' } };
    }
    if (api === 'anthropic-messages' && style === 'deepseek' && effort) {
      return {
        ...(payload as object),
        thinking: { type: effort === 'off' ? 'disabled' : 'enabled' },
        ...(effort === 'off'
          ? {}
          : { output_config: { effort: support?.wireValues?.[effort] ?? effort } }),
      };
    }
    return payload;
  };
  return { model, streams: await providers[api](), reasoning, onPayload };
}
