import { useContext, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Avatar } from '../../components/ui';
import { AgentIdentityContext } from '../session-workbench/SessionWorkbenchChrome';
import './HelloGreeting.css';

/**
 * First thing in an empty conversation (design.html hello-s1, hello-s2): the colleague says hello, and for
 * "我的助理" offers three example tasks. An example only fills the input box; it never starts anything.
 */
export default function HelloGreeting({ inputValue, onPickExample, fallback = null }: {
  /** Current text of the input box; the example that matches it shows as chosen. */
  inputValue: string;
  onPickExample: (text: string) => void;
  /** Shown when the conversation is mounted without a colleague identity (bare mounts, tests). */
  fallback?: ReactNode;
}) {
  const { t } = useTranslation();
  const identity = useContext(AgentIdentityContext);
  if (!identity) return <>{fallback}</>;
  const examples = identity.isAssistant ? [
    t('v3Shell.hello.example1', 'Turn this sales sheet into a one-page summary'),
    t('v3Shell.hello.example2', 'Write this week\'s weekly report'),
    t('v3Shell.hello.example3', 'Check what competitors did in the last month'),
  ] : [];
  return (
    <div className="v3-hello" data-testid="hello-greeting">
      <Avatar id={identity.id} name={identity.name} tone={identity.isAssistant ? 'ink' : undefined} />
      <div className="v3-hello-body">
        <div className="v3-hello-name">{identity.name}</div>
        {identity.isAssistant ? (
          <>
            <p className="v3-hello-title">{t('v3Shell.hello.assistantTitle', 'Hi, I am your assistant.')}</p>
            <p>{t('v3Shell.hello.assistantBody', 'Just hand me the work: reading files, writing reports, looking things up, sending notices. I will tell you the result when it is done, and ask you first when I need your call.')}</p>
          </>
        ) : (
          <>
            <p className="v3-hello-title">{t('v3Shell.hello.colleagueTitle', 'Hi, I am {{name}}.', { name: identity.name })}</p>
            <p>{identity.role
              ? t('v3Shell.hello.colleagueBody', '{{role}}. Hand me the work; I will tell you the result when it is done, and ask you first when I need your call.', { role: identity.role.replace(/[。.]+$/, '') })
              : t('v3Shell.hello.colleagueBodyBare', 'Hand me the work; I will tell you the result when it is done, and ask you first when I need your call.')}</p>
          </>
        )}
        {examples.length > 0 && (
          <div className="v3-hello-chips">
            {examples.map((example) => (
              <button
                key={example}
                type="button"
                className="v3-chip-btn"
                aria-pressed={inputValue === example}
                onClick={() => onPickExample(example)}
              >
                {example}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
