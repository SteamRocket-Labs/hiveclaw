/** The mailbox account form's labels. The backend schema (`personal_config_schema`) sends them in English; the form
 * shows them in the interface language by field key and provider value. A field or provider this list does not know
 * keeps the label the schema sent. */
type Translate = (key: string, fallback: string) => string;
type SchemaField = { key: string; label?: string };
type SchemaOption = { value: string; label?: string };

/** True for the mailbox account schema, so `auth_code` of some other tool is never renamed. */
export function isMailboxSchema(fields: SchemaField[]): boolean {
  return fields.some((field) => field.key === 'email_address') && fields.some((field) => field.key === 'auth_code');
}

export function mailboxFieldLabel(field: SchemaField, t: Translate): string {
  switch (field.key) {
    case 'email_provider': return t('agent.configuration.mailbox.provider', 'Email provider');
    case 'email_address': return t('agent.configuration.mailbox.address', 'Email address');
    case 'auth_code': return t('agent.configuration.mailbox.password', 'App password');
    default: return field.label ?? field.key;
  }
}

export function mailboxProviderLabel(option: SchemaOption, t: Translate): string {
  switch (option.value) {
    case 'qq': return t('agent.configuration.mailbox.providers.qq', 'QQ Mail');
    case '163': return t('agent.configuration.mailbox.providers.163', '163 Mail');
    case 'gmail': return t('agent.configuration.mailbox.providers.gmail', 'Gmail');
    case 'outlook': return t('agent.configuration.mailbox.providers.outlook', 'Outlook / Microsoft 365');
    case 'qq_enterprise': return t('agent.configuration.mailbox.providers.qq_enterprise', 'Tencent Enterprise Mail');
    case 'aliyun': return t('agent.configuration.mailbox.providers.aliyun', 'Alibaba Enterprise Mail');
    case 'custom': return t('agent.configuration.mailbox.providers.custom', 'Company mail server');
    default: return option.label ?? option.value;
  }
}
