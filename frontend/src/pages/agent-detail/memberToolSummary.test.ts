import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';
import en from '../../i18n/en.json';
import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import { memberToolSummarySentence } from './memberToolSummary';
import { isArgumentErrorClass } from './toolFailurePresentation';

const tIn = (catalog: Record<string, unknown>) =>
  ((key: string, fallback?: string, values?: Record<string, unknown>) =>
    translateFromCatalog(catalog, key, fallback, values)) as unknown as TFunction;

// v3 w4: which sentence a not-done file edit/write row shows is decided by its typed error class only.
describe('a not-done file edit or write row', () => {
  for (const [name, catalog] of [['zh', zh], ['en', en]] as const) {
    const t = tIn(catalog);
    const copy = catalog.agent.chat.disclosure.failure;
    for (const kind of ['file_edit', 'file_write']) {
      it(`${name} ${kind}: every argument-group class shows the argument-error sentence`, () => {
        for (const errorClass of ['invalid_tool_arguments', 'bad_arguments', 'invalid_arguments', 'invalid_input']) {
          expect(memberToolSummarySentence({ kind, state: 'not_done', errorClass }, t)).toBe(copy.arguments);
        }
      });

      it(`${name} ${kind}: a permission class shows the permission sentence`, () => {
        expect(memberToolSummarySentence({ kind, state: 'not_done', errorClass: 'auth_or_permission' }, t)).toBe(copy.permission);
      });

      it(`${name} ${kind}: no class keeps today's generic failed sentence`, () => {
        const generic = catalog.agent.chat.toolResults.memberSummary[kind === 'file_edit' ? 'fileEditFailed' : 'fileWriteFailed'];
        expect(memberToolSummarySentence({ kind, state: 'not_done' }, t)).toBe(generic);
      });

      it(`${name} ${kind}: a done row never shows a failure sentence`, () => {
        expect(memberToolSummarySentence({ kind, state: 'done', errorClass: 'invalid_tool_arguments' }, t)).not.toBe(copy.arguments);
      });
    }
  }
});

it('the argument group is exactly the failure presentation group, and nothing else', () => {
  for (const errorClass of ['bad_arguments', 'invalid_arguments', 'invalid_input', 'invalid_tool_arguments',
    'invalid_approval_form', 'provider_bad_request', 'wrong_tool']) expect(isArgumentErrorClass(errorClass)).toBe(true);
  for (const errorClass of ['auth_or_permission', 'timeout', 'not_found', '', 'constructor', '__proto__', undefined, null, 3]) {
    expect(isArgumentErrorClass(errorClass)).toBe(false);
  }
});
