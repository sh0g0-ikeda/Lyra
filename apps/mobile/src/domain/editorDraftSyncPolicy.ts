export function shouldHydrateEditorDraft(input: {
  hasServerSnapshot: boolean;
  hasUnsavedChanges: boolean;
  lastResourceId: string | null;
  resourceId: string | null;
}): boolean {
  if (!input.hasServerSnapshot) {
    return false;
  }
  return (
    input.lastResourceId !== input.resourceId ||
    !input.hasUnsavedChanges
  );
}

export function editorDraftHasUnsavedChanges(input: {
  hasServerSnapshot: boolean;
  lastResourceId: string | null;
  resourceId: string | null;
  valuesDiffer: boolean;
}): boolean {
  return (
    input.hasServerSnapshot &&
    input.lastResourceId === input.resourceId &&
    input.valuesDiffer
  );
}

export interface EditorDraftBaseline {
  scope: string;
  resourceId: string | null;
  draftRevision: string;
  /** Server projection observed when the local baseline was accepted. */
  serverDraftRevision?: string;
  /** Server concurrency token captured when draftRevision was hydrated. */
  serverRevision: string | null;
}

export function evaluateEditorDraftBaseline(input: {
  baseline: EditorDraftBaseline | null;
  hasServerSnapshot: boolean;
  localDraftRevision: string;
  resourceId: string | null;
  scope: string;
  serverDraftRevision: string;
  serverRevision: string | null;
}): {
  hasServerConflict: boolean;
  hasUnsavedChanges: boolean;
  shouldHydrate: boolean;
} {
  const baseline = input.baseline;
  const sameBaseline =
    baseline !== null &&
    baseline.scope === input.scope &&
    baseline.resourceId === input.resourceId;
  const differsFromBaseline =
    baseline !== null &&
    sameBaseline &&
    input.localDraftRevision !== baseline.draftRevision;
  const localMatchesServer =
    input.localDraftRevision === input.serverDraftRevision;
  const serverChanged =
    baseline !== null &&
    sameBaseline && (
      input.serverRevision !== baseline.serverRevision ||
      input.serverDraftRevision !== (baseline.serverDraftRevision ?? baseline.draftRevision)
    );

  return {
    hasServerConflict:
      differsFromBaseline && serverChanged && !localMatchesServer,
    hasUnsavedChanges: differsFromBaseline && !localMatchesServer,
    shouldHydrate:
      input.hasServerSnapshot &&
      (
        !sameBaseline ||
        (serverChanged && (!differsFromBaseline || localMatchesServer))
      ),
  };
}
