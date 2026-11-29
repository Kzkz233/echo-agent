import { z } from 'zod';
import type { DeliveryPlan } from '../contracts/delivery.ts';
import { invariant, replyImageSchema, type Message, type ReplyImage, type Run } from '../contracts/index.ts';
import type { Capabilities } from './capabilities.ts';

type Scope = ReturnType<Capabilities['forOwner']>;
export const maxReplyImageBytes = 2 * 1024 * 1024;
export const replyImageBase64 = z.string().max(Math.ceil(maxReplyImageBytes / 3) * 4);

export function defineReplyImages(scope: Scope) {
  scope.define({
    id: 'core.reply-image@1',
    description: 'Read a stored image attached to a canonical assistant reply',
    input: replyImageSchema,
    output: replyImageBase64,
    providePermission: 'reply-image.provide',
    consumePermission: 'reply-image.read',
    cardinality: 'one',
  });
}

export async function readReplyImage(scope: Scope, value: unknown, signal?: AbortSignal) {
  const image = replyImageSchema.safeParse(value);
  if (!image.success) return;
  try {
    return replyImageBase64.parse(await scope.invoke('core.reply-image@1', 'files.reply-image', image.data, signal));
  } catch {
    // Optional media may disappear while plugins are unloading. Text remains deliverable.
  }
}

type Target = DeliveryPlan['targets'][number];
type ImageSource = {
  keys(personaId: string, source: Message['source'], targets: Target[]): string[];
  resolve(run: Run, target: Target, key: string, explicit: boolean): ReplyImage | undefined;
  legacy?(parts: string[]): { parts: string[]; key?: string };
};

/** Plugins own image selection and authorization. Delivery adapters consume the resolved image. */
export class ReplyImageCatalog {
  private sources = new Map<string, ImageSource>();

  register(id: string, source: ImageSource) {
    invariant(/^[a-z][a-z0-9.-]*$/.test(id) && !this.sources.has(id), 'reply_image_source', '回复图片来源无效或已注册。');
    this.sources.set(id, source);
    return () => { this.sources.delete(id); };
  }

  keys(personaId: string, source: Message['source'], targets: Target[]) {
    return Array.from(this.sources).flatMap(([id, provider]) =>
      provider.keys(personaId, source, targets).map(key => id + ':' + key));
  }

  render(run: Run, messages: string[], target?: Target, imageKey?: string): { text: string; parts: string[]; image?: ReplyImage } {
    let parts = messages;
    const legacyKeys: string[] = [];
    for (const [id, source] of this.sources) {
      if (!source.legacy) continue;
      const parsed = source.legacy(parts);
      parts = parsed.parts;
      if (parsed.key) legacyKeys.push(id + ':' + parsed.key);
    }
    const selected = imageKey ?? (legacyKeys.length === 1 ? legacyKeys[0] : undefined);
    let image: ReplyImage | undefined;
    if (selected && target?.supportsImages) {
      const offset = selected.indexOf(':');
      const source = offset > 0 ? this.sources.get(selected.slice(0, offset)) : undefined;
      image = source?.resolve(run, target, selected.slice(offset + 1), Boolean(imageKey));
    }
    invariant(!imageKey || image, 'reply_image_unavailable', '该图片在当前目标不可用。请选用该目标已启用的图片，或省略 imageKey。');
    return { text: parts.join('\n\n'), parts, image };
  }
}
