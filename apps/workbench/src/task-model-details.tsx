import { useEffect, useState } from 'react';
import { rpc } from './client.ts';
import type { AutomationField } from '../../../packages/kernel/automation.ts';
import { modelEligible } from './model-eligibility.ts';
import { configuredTaskModel, modelFieldsForTask, type TaskModelReceipt } from '../../../packages/contracts/task-model.ts';
import { t } from './i18n.ts';

export const modelSources = {
  route: '伙伴任务设置',
  binding: '本次会话绑定',
  policy: '伙伴委派设置',
  main: '使用主会话模型',
  task: '任务指定',
  resume: '本次续跑指定',
  legacy: '旧版默认',
};

export function TaskModelDetails({ model, label = '执行模型' }: { model: TaskModelReceipt; label?: string }) {
  return <small className="muted">{t(label)}：{[model.model, model.connectionName, model.protocol, t(modelSources[model.source])].filter(Boolean).join(' · ')}</small>;
}

type PreviewProps = {
  fields: AutomationField[]; settings: Record<string, any>; data?: any;
  main?: string; routes?: Record<string, string>; policy?: any; personaId?: string;
};
export function TaskModelPreview({ fields, settings, data, main, routes, policy, personaId }: PreviewProps) {
  const modelFields = modelFieldsForTask(fields, settings);
  const needsPolicy = modelFields.some(f => f.kind === 'execution') && !policy && !!personaId;
  const needsOptions = modelFields.length > 0 && !data;
  const [loaded, setLoaded] = useState<any>();
  useEffect(() => {
    if (!needsOptions && !needsPolicy) return;
    let current = true;
    let revision = 0;
    const load = async () => {
      const ticket = ++revision;
      try {
        const [options, role] = await Promise.all([
          needsOptions ? rpc('inference.options') : undefined,
          needsPolicy ? rpc('persona.character.read', { id: personaId }) : undefined,
        ]);
        if (current && ticket === revision) setLoaded({ personaId, options, policy: role?.configurations?.delegation });
      } catch (error) {
        if (current && ticket === revision) setLoaded({ personaId, error: (error as Error).message });
      }
    };
    void load();
    const changed = (event: Event) => {
      if (/^(characters|connections|models|plugins|binding)\./.test((event as CustomEvent).detail.type)) void load();
    };
    window.addEventListener('echo-event', changed);
    return () => { current = false; window.removeEventListener('echo-event', changed); };
  }, [needsOptions, needsPolicy, personaId]);
  const live = loaded?.personaId === personaId ? loaded : undefined;
  const options = data?.inference ?? live?.options;
  const delegation = policy ?? live?.policy;
  if (!modelFields.length) return null;
  if (live?.error && (needsPolicy || needsOptions)) return <small role="alert">{live.error}</small>;
  if (!options || (needsPolicy && !delegation)) return <small>{t('正在读取模型配置…')}</small>;
  const profiles = data?.profiles ?? options.profiles;
  const defaults = options.defaults?.[personaId ?? ''];
  const parent = main ?? defaults?.main;
  return <div className="task-model-preview">{modelFields.map(field => {
    const choice = configuredTaskModel(field, settings, parent, routes ?? defaults?.routes, delegation);
    const profile = profiles.find((p: any) => p.id === choice.profileId);
    const source = modelSources[choice.source];
    const available = modelEligible(profile, { taskId: field.inferenceTask, executor: field.kind !== 'model' });
    const conflict = field.kind === 'execution' && delegation?.selectionMode === 'fixed' &&
      settings[field.key]?.profileId && settings[field.key].profileId !== choice.profileId;
    const denied = field.kind === 'execution' && choice.profileId !== parent &&
      !delegation?.allowedProfileIds?.includes(choice.profileId);
    return <p key={field.key}><strong>{t('下次执行模型')}</strong>{' · '}
      {[profile?.model || profile?.name || t('未配置'), profile?.connectionName, t(source)].filter(Boolean).join(' · ')}
      {(!available || conflict || denied) && <small className="warning"> · {t('当前不可用')}</small>}
    </p>;
  })}</div>;
}
