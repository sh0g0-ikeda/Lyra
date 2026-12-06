export const appearanceChangeDescriptionId = (stateId: string): string => 'ori-appearance-change-' + stateId;

export function editAppearanceChange(stateId: string): void {
  const input = document.getElementById(appearanceChangeDescriptionId(stateId));
  if (!(input instanceof HTMLTextAreaElement) || input.disabled) return;
  input.focus({ preventScroll: true });
  input.closest('fieldset')?.scrollIntoView({ block: 'center', behavior: 'instant' });
}
