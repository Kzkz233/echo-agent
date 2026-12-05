/** Resolve the visible task setting without consulting a hidden role route. */
export function taskModelChoice(explicit?: string, main?: string) {
  return { profileId: explicit || main, source: explicit ? 'task' as const : 'main' as const };
}

export type TaskModelReceipt = {
  profileId: string;
  model: string;
  connectionId?: string;
  connectionName?: string;
  protocol?: string;
  source: 'task' | 'main' | 'resume' | 'legacy' | 'binding' | 'policy';
};

/** Match the delegation policy's precedence; authorization is still checked by its owner. */
export function workerModelChoice(explicit: string | undefined, main: string | undefined,
  policy: { selectionMode?: string; fixedProfileId?: string; allowedProfileIds?: string[] } = {}) {
  if (policy.selectionMode === 'fixed' && policy.fixedProfileId)
    return { profileId: policy.fixedProfileId, source: 'policy' as const };
  const selected = taskModelChoice(policy.selectionMode === 'fixed' ? undefined : explicit, main);
  return selected.profileId ? selected : { profileId: policy.allowedProfileIds?.[0], source: 'policy' as const };
}

type SelectionField = {
  key: string; kind: string; inferenceTask?: string; modelFallback?: string;
  when?: { key: string; value: string | boolean | string[] } | { key: string; value: string | boolean | string[] }[];
};
export function modelFieldsForTask<T extends SelectionField>(fields: T[], settings: Record<string, unknown>) {
  return fields.filter(field => ['model', 'executor', 'execution'].includes(field.kind) &&
    [field.when ?? []].flat().every(rule => {
      const actual = settings[rule.key];
      return [rule.value].flat().some(v => Array.isArray(actual) ? actual.includes(v) :
        (actual ?? (v === false ? false : undefined)) === v);
    }));
}
export function configuredTaskModel(field: SelectionField, settings: Record<string, any>, main?: string,
  routes?: Record<string, string>, policy?: Parameters<typeof workerModelChoice>[2]) {
  if (field.kind === 'execution') return workerModelChoice(settings[field.key]?.profileId, main, policy);
  const route = field.modelFallback !== 'main' && field.inferenceTask ? routes?.[field.inferenceTask] : undefined;
  const choice = taskModelChoice(settings[field.key], route || main);
  return route && choice.source === 'main' ? { ...choice, source: 'route' as const } : choice;
}
