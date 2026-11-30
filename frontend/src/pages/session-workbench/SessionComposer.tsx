import React from 'react';
import { useTranslation } from 'react-i18next';
import {
  IconChecklist,
  IconFileText,
  IconFolder,
  IconLoader2,
  IconPaperclip,
  IconShieldCheck,
  IconTargetArrow,
  IconWorld,
  IconX,
} from '@tabler/icons-react';

import InflightBar from '../layout/InflightBar';

import {
  SessionRunControls,
  type SessionPermissionMode,
  type SessionPermissionOption,
} from './SessionRunControls';
import './SessionComposer.css';

// 'schedule' stays in the type for callers; v3 no longer offers it in the "+" menu (you say it in the conversation and get a card to confirm).
export type ComposerActionKey = 'upload' | 'plan' | 'goal' | 'schedule' | 'project' | 'permission' | 'remote';

export interface ComposerAttachment {
  name: string;
  imageUrl?: string;
}

export function shouldSubmitComposerKey(event: { key: string; shiftKey: boolean; isComposing: boolean }): boolean {
  return event.key === 'Enter' && !event.shiftKey && !event.isComposing;
}

export interface SessionComposerProps {
  value: string;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  placeholder: string;
  disabled: boolean;
  sendDisabled?: boolean;
  attachments: ComposerAttachment[];
  permissionMode: SessionPermissionMode;
  permissionModeLabel: string;
  permissionModeVisible?: boolean;
  permissionOptions: SessionPermissionOption[];
  projectContextAvailable?: boolean;
  remoteWorkAvailable?: boolean;
  remoteWorkOpen?: boolean;
  modelLabel: string;
  modelTitle?: string;
  runtimeUsageLabel?: string;
  intentLabel?: string | null;
  planModeRequested: boolean;
  goalModeRequested: boolean;
  goalModeAvailable?: boolean;
  uploading: boolean;
  uploadProgress: number;
  running: boolean;
  onChange: (value: string) => void;
  onPaste: React.ClipboardEventHandler<HTMLTextAreaElement>;
  onSubmit: () => void;
  canStop?: boolean;
  onStop: () => void;
  onAction: (action: ComposerActionKey) => void;
  onPermissionModeChange: (mode: SessionPermissionMode) => void;
  onFilesSelected: React.ChangeEventHandler<HTMLInputElement>;
  onRemoveAttachment: (index: number) => void;
  onCancelUpload: () => void;
}

export function SessionComposer({
  value,
  inputRef,
  fileInputRef,
  placeholder,
  disabled,
  sendDisabled = false,
  attachments,
  permissionMode,
  permissionModeLabel,
  permissionModeVisible = true,
  permissionOptions,
  projectContextAvailable = false,
  remoteWorkAvailable = false,
  remoteWorkOpen = false,
  modelLabel,
  modelTitle,
  runtimeUsageLabel,
  intentLabel,
  planModeRequested,
  goalModeRequested,
  goalModeAvailable = true,
  uploading,
  uploadProgress,
  running,
  onChange,
  onPaste,
  onSubmit,
  canStop = true,
  onStop,
  onAction,
  onPermissionModeChange,
  onFilesSelected,
  onRemoveAttachment,
  onCancelUpload,
}: SessionComposerProps) {
  const { t } = useTranslation();
  const [composerMenuOpen, setComposerMenuOpen] = React.useState(false);
  const [permissionMenuOpen, setPermissionMenuOpen] = React.useState(false);
  const canSend = !disabled && !sendDisabled && !uploading && (Boolean(value.trim()) || attachments.length > 0);
  // v3 "+" menu (design.html 功能地图): 上传, 项目文件, 先给我看计划, 一直做到完成, 这次怎么办事.
  // Each is an existing capability: upload, project files, Plan Mode, Goal mode, session permissions.
  // Project files is an action that opens the project picker (no switch; the picker panel shows the chosen project with its remove control).
  // Remote tasks stay reachable here while they exist (the 在办清单 is not the place that can reply to or recover them yet).
  const actions = [
    {
      key: 'upload' as const,
      label: t('v3Shell.composer.upload', 'Upload'),
      description: t('v3Shell.composer.uploadDesc', 'Add files or screenshots to this message'),
      icon: uploading ? <IconLoader2 size={16} /> : <IconPaperclip size={16} />,
      disabled: disabled || uploading || attachments.length >= 10,
    },
    {
      key: 'project' as const,
      label: t('agent.chat.composer.projectContext', 'Project files'),
      description: t('agent.chat.composer.projectContextDesc', 'Reference files from a project in the next message'),
      icon: <IconFolder size={16} />,
      disabled: disabled,
    },
    {
      key: 'plan' as const,
      label: t('v3Shell.composer.plan', 'Show me the plan first'),
      description: planModeRequested
        ? t('v3Shell.composer.planOnDesc', 'The next message will start with a plan for you')
        : t('v3Shell.composer.planDesc', 'Say how it will be done, and wait for your go-ahead'),
      icon: <IconChecklist size={16} />,
      selected: planModeRequested,
      disabled: disabled || running,
    },
    {
      key: 'goal' as const,
      label: t('v3Shell.composer.goal', 'Keep going until done'),
      description: goalModeRequested
        ? t('v3Shell.composer.goalOnDesc', 'The next message becomes a goal that runs until it is finished')
        : t('v3Shell.composer.goalDesc', 'Treat the next thing as a goal, no need to watch over it'),
      icon: <IconTargetArrow size={16} />,
      selected: goalModeRequested,
      disabled: disabled || running,
    },
    {
      // Session permissions stay reachable from "+" while the badge is hidden
      // on the agent's default mode (product definition P3).
      key: 'permission' as const,
      label: t('v3Shell.composer.permission', 'How to work this time'),
      description: t('v3Shell.composer.permissionDesc', 'See or change what it may do in this conversation without asking you'),
      icon: <IconShieldCheck size={16} />,
      disabled: disabled,
    },
    {
      key: 'remote' as const,
      label: t('agent.chat.composer.remoteWork', 'Remote tasks'),
      description: t('agent.chat.composer.remoteWorkDesc', 'Reply to, cancel, or recover files from this conversation’s remote tasks'),
      icon: <IconWorld size={16} />,
      selected: remoteWorkOpen,
      // Task recovery stays operable while message sending is paused (retirement-pending).
      disabled: false,
    },
  ];
  const visibleActions = actions.filter((action) => (goalModeAvailable || action.key !== 'goal')
    && (projectContextAvailable || action.key !== 'project') && (remoteWorkAvailable || action.key !== 'remote'));

  return (
    <div
      className="session-composer-module"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        setComposerMenuOpen(false);
        setPermissionMenuOpen(false);
      }}
    >
      {attachments.length > 0 && (
        <div data-testid="session-composer-attachments" className="session-composer-attachments">
          {attachments.map((file, index) => (
            <div key={`${file.name}:${index}`} className="session-composer-attachment">
              {file.imageUrl ? <img src={file.imageUrl} alt="" /> : <IconFileText size={14} aria-hidden="true" />}
              <span title={file.name}>{file.name}</span>
              <button type="button" onClick={() => onRemoveAttachment(index)} aria-label={`${t('agent.chat.removeAttachment', 'Remove attachment')}: ${file.name}`}>
                <IconX size={13} aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
      )}
      <InflightBar />
      <div data-testid="session-composer-shell" className="session-composer-shell">
        <div
          id="session-composer-actions"
          data-testid="session-composer-plus-menu"
          className="session-composer-menu session-composer-actions"
          role="menu"
          hidden={!composerMenuOpen}
        >
          {visibleActions.map((action) => (
            <button
              key={action.key}
              type="button"
              role="menuitem"
              aria-pressed={action.selected}
              disabled={action.disabled}
              onClick={() => {
                setComposerMenuOpen(false);
                if (action.key === 'permission') {
                  setPermissionMenuOpen(true);
                  // The chosen menu item disappears; focus moves into the picker.
                  setTimeout(() => document.getElementById('session-composer-permission-menu')
                    ?.querySelector<HTMLButtonElement>('[role="radio"]')?.focus(), 0);
                  return;
                }
                onAction(action.key);
              }}
            >
              <span>{action.icon}</span>
              <span>
                <strong>{action.label}</strong>
                <small>{action.description}</small>
              </span>
              {action.selected !== undefined && (
                <span
                  data-testid={`session-composer-action-${action.key}-switch`}
                  className="session-composer-action-switch"
                  role="switch"
                  aria-checked={action.selected}
                  aria-label={action.label}
                >
                  <span />
                </span>
              )}
            </button>
          ))}
        </div>
        <input type="file" multiple ref={fileInputRef} onChange={onFilesSelected} hidden />
        <textarea
          data-testid="session-composer-input"
          ref={inputRef}
          className="chat-input"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (!shouldSubmitComposerKey({ key: event.key, shiftKey: event.shiftKey, isComposing: event.nativeEvent.isComposing })) return;
            event.preventDefault();
            if (canSend) onSubmit();
          }}
          onPaste={onPaste}
          placeholder={placeholder}
          disabled={disabled}
          rows={1}
          autoFocus
        />
        <SessionRunControls
          disabled={disabled}
          canSend={canSend}
          running={running}
          composerMenuOpen={composerMenuOpen}
          plusButtonDisabled={disabled && !remoteWorkAvailable}
          permissionMenuOpen={permissionMenuOpen}
          permissionMode={permissionMode}
          permissionModeLabel={permissionModeLabel}
          permissionModeVisible={permissionModeVisible}
          permissionOptions={permissionOptions}
          intentLabel={intentLabel}
          modelLabel={modelLabel}
          modelTitle={modelTitle}
          runtimeUsageLabel={runtimeUsageLabel}
          onAttach={() => onAction('upload')}
          attachDisabled={disabled || uploading || attachments.length >= 10}
          uploading={uploading}
          uploadProgress={uploadProgress}
          onToggleComposerMenu={() => {
            setComposerMenuOpen((open) => !open);
            setPermissionMenuOpen(false);
          }}
          onTogglePermissionMenu={() => {
            setPermissionMenuOpen((open) => !open);
            setComposerMenuOpen(false);
          }}
          onPermissionModeChange={(mode) => {
            onPermissionModeChange(mode);
            setPermissionMenuOpen(false);
          }}
          onCancelUpload={onCancelUpload}
          canStop={canStop}
          onStop={onStop}
          onSubmit={onSubmit}
        />
      </div>
    </div>
  );
}
