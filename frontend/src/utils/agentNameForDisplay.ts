export function pairedComputerShortName(name: string): string {
  const trimmed = name.trim();
  const stripped = trimmed.replace(/\.local$/i, '');
  return stripped || trimmed;
}

export function pairedComputerDisplayName(
  name: string,
  t: (key: string, fallback: string, values?: Record<string, unknown>) => string,
): string {
  return t('approvalRequest.onComputer', 'Paired computer "{{name}}"', {
    name: pairedComputerShortName(name),
  });
}

export function agentNameForDisplay(name: string, t: (key: string, fallback: string) => string): string {
  return name === '__system_hr__' ? t('handover.hrAgentName', 'HR assistant') : name;
}
