import { useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { AgentTool } from '../../api/domains/tools';
import { useAuthStore } from '../../stores';
import { isMailboxSchema, mailboxFieldLabel, mailboxProviderLabel } from './mailboxFormLabels';
import './ToolsManager.css';

const MASKED_SECRET = '__HIVE_SECRET_SET__';

export default function ToolConfigurationForm({ tool, onSave, onCancel, submitLabel }: {
  tool: AgentTool;
  onSave: (config: Record<string, unknown>) => Promise<void>;
  onCancel?: () => void;
  submitLabel?: string;
}) {
  const { t } = useTranslation();
  const formId = useId();
  const fields = (tool.config_schema?.fields || []).filter((field: any) => tool.type !== 'mcp' || field.key !== 'api_key');
  const mailbox = isMailboxSchema(fields as any[]);
  const inherited = { ...tool.global_config, ...tool.agent_config };
  const structuredFields = (fields as any[]).filter((field: any) => ['object', 'array'].includes(field.type));
  const structuredValue = (field: any) => [MASKED_SECRET, ''].includes(inherited[field.key] as string) ? '' : JSON.stringify(inherited[field.key] ?? (field.type === 'array' ? [] : {}), null, 2);
  const [data, setData] = useState<Record<string, any>>(() => ({ ...tool.global_config, ...tool.agent_config }));
  const [structured, setStructured] = useState<Record<string, string>>(() => Object.fromEntries(structuredFields.map((field: any) => [field.key, structuredValue(field)])));
  const [json, setJson] = useState(() => JSON.stringify(tool.agent_config || {}, null, 2));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      const hasSchema = !!tool.config_schema?.fields?.length;
      const payload = hasSchema ? { ...tool.agent_config } : JSON.parse(json || '{}');
      if (hasSchema) {
        const inherited = { ...tool.global_config, ...tool.agent_config };
        for (const [key, value] of Object.entries(data)) {
          if (!Object.is(value, inherited[key])) payload[key] = value;
        }
        for (const field of structuredFields) {
          if (structured[field.key] !== structuredValue(field)) payload[field.key] = JSON.parse(structured[field.key] || '""');
        }
      }
      if (tool.type === 'mcp') delete payload.api_key;
      await onSave(payload);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('agent.configuration.saveFailed', 'Could not save configuration.'));
    } finally {
      setSaving(false);
    }
  };
  return <form onSubmit={(event) => void save(event)}>
    {fields.length > 0 ? (
      <div className="tools-manager-fields">
        {(fields as any[])
          .filter((field: any) => {
            if (!field.depends_on) return true;
            return Object.entries(field.depends_on).every(([dependencyKey, dependencyValues]: [string, any]) =>
              (dependencyValues as string[]).includes(data[dependencyKey] ?? ''),
            );
          })
          .map((field: any) => {
            const userFromStore = useAuthStore.getState().user;
            const currentUserRole = userFromStore?.role;
            const isReadOnly = field.read_only_for_roles?.includes(currentUserRole);
            return (
              <div key={field.key}>
                <label className="tools-manager-field-label" htmlFor={`${formId}-${field.key}`}>
                  {mailbox ? mailboxFieldLabel(field, t) : field.label}
                  {isReadOnly && <span className="tools-manager-field-note">(Admin only)</span>}
                </label>
                {['object', 'array'].includes(field.type) ? (
                  <textarea
                    id={`${formId}-${field.key}`}
                    disabled={saving}
                    className="form-input tools-manager-json-input"
                    value={structured[field.key]}
                    placeholder={data[field.key] === MASKED_SECRET ? '••••••' : field.placeholder || '{}'}
                    onChange={(event) => setStructured((previous) => ({ ...previous, [field.key]: event.target.value }))}
                  />
                ) : field.type === 'password' || field.format === 'password' || field.writeOnly ? (
                  <input
                    id={`${formId}-${field.key}`}
                    type="password"
                    disabled={saving}
                    autoComplete="new-password"
                    className="form-input"
                    value={data[field.key] ?? ''}
                    placeholder={field.placeholder || t('agent.configuration.valuePlaceholder', 'Enter a value')}
                    onChange={(event) => setData((previous) => ({ ...previous, [field.key]: event.target.value }))}
                  />
                ) : field.type === 'select' ? (
                  <select id={`${formId}-${field.key}`} disabled={saving} className="form-input" value={data[field.key] ?? field.default ?? ''} onChange={(event) => setData((previous) => ({ ...previous, [field.key]: event.target.value }))}>
                    {data[field.key] === MASKED_SECRET && <option value={MASKED_SECRET}>••••••</option>}
                    {(field.options || []).map((option: any) => (
                      <option key={option.value} value={option.value}>
                        {mailbox && field.key === 'email_provider' ? mailboxProviderLabel(option, t) : option.label}
                      </option>
                    ))}
                  </select>
                ) : field.type === 'number' ? (
                  <input
                    id={`${formId}-${field.key}`}
                    type={data[field.key] === MASKED_SECRET ? 'text' : 'number'}
                    disabled={saving}
                    className="form-input"
                    value={data[field.key] === MASKED_SECRET ? '' : data[field.key] ?? field.default ?? ''}
                    placeholder={data[field.key] === MASKED_SECRET ? '••••••' : field.placeholder || ''}
                    min={field.min}
                    max={field.max}
                    onChange={(event) => setData((previous) => ({ ...previous, [field.key]: event.target.value ? Number(event.target.value) : '' }))}
                  />
                ) : (
                  <input
                    id={`${formId}-${field.key}`}
                    type={data[field.key] === MASKED_SECRET ? 'password' : 'text'}
                    disabled={saving}
                    className="form-input"
                    value={data[field.key] ?? ''}
                    placeholder={field.placeholder || t('agent.configuration.valuePlaceholder', 'Enter a value')}
                    onChange={(event) => setData((previous) => ({ ...previous, [field.key]: event.target.value }))}
                  />
                )}
              </div>
            );
          })}
      </div>
    ) : (
      <div>
        <label className="tools-manager-field-label" htmlFor={formId}>{t('agent.configuration.configContent', 'Configuration')}</label>
        <textarea
          disabled={saving}
          id={formId}
          className="form-input tools-manager-json-input"
          value={json}
          onChange={(event) => setJson(event.target.value)}
          placeholder="{}"
        />
      </div>
    )}

    {error && <p role="alert">{error}</p>}
    <div className="tools-manager-modal-footer">
      {onCancel && <button type="button" className="btn btn-secondary" onClick={onCancel} disabled={saving}>{t('common.cancel', 'Cancel')}</button>}
      <button type="submit" className="btn btn-primary" disabled={saving}>
        {saving ? t('common.saving', 'Saving…') : submitLabel || t('common.save', 'Save')}
      </button>
    </div>
  </form>;
}
