import { describe, expect, it } from 'vitest';

import {
  evaluateEditorDraftBaseline,
  editorDraftHasUnsavedChanges,
  shouldHydrateEditorDraft
} from '@/domain/editorDraftSyncPolicy';

describe('editor draft synchronization', () => {
  it('サーバー値の取得前は空のdraftを同期済みにしない', () => {
    expect(
      shouldHydrateEditorDraft({
        hasServerSnapshot: false,
        hasUnsavedChanges: false,
        lastResourceId: null,
        resourceId: 'page-1'
      })
    ).toBe(false);
  });

  it('初回のサーバー値到着時は見かけ上の差分があっても同期する', () => {
    expect(
      shouldHydrateEditorDraft({
        hasServerSnapshot: true,
        hasUnsavedChanges: true,
        lastResourceId: null,
        resourceId: 'page-1'
      })
    ).toBe(true);
  });

  it('同じ対象に実際の未保存変更がある場合は上書きしない', () => {
    expect(
      shouldHydrateEditorDraft({
        hasServerSnapshot: true,
        hasUnsavedChanges: true,
        lastResourceId: 'page-1',
        resourceId: 'page-1'
      })
    ).toBe(false);
  });

  it('別ページのdraftが一時的に残っていても未保存扱いにしない', () => {
    expect(
      editorDraftHasUnsavedChanges({
        hasServerSnapshot: true,
        lastResourceId: 'page-1',
        resourceId: 'page-2',
        valuesDiffer: true
      })
    ).toBe(false);
  });

  it('新しいページのサーバー値を待つ間は未保存扱いにしない', () => {
    expect(
      editorDraftHasUnsavedChanges({
        hasServerSnapshot: false,
        lastResourceId: 'page-1',
        resourceId: 'page-2',
        valuesDiffer: true
      })
    ).toBe(false);
  });

  it('同期済みの同じページを編集した場合だけ未保存扱いにする', () => {
    expect(
      editorDraftHasUnsavedChanges({
        hasServerSnapshot: true,
        lastResourceId: 'page-2',
        resourceId: 'page-2',
        valuesDiffer: true
      })
    ).toBe(true);
  });

  it.each(['character', 'page', 'story'] as const)(
    '%s のclean draftはserverだけ更新された場合に再同期する',
    (scope) => {
      expect(evaluateEditorDraftBaseline({
        baseline: {
          draftRevision: 'old',
          resourceId: `${scope}-1`,
          scope,
          serverRevision: 'server-v1',
        },
        hasServerSnapshot: true,
        localDraftRevision: 'old',
        resourceId: `${scope}-1`,
        scope,
        serverDraftRevision: 'new',
        serverRevision: 'server-v2',
      })).toEqual({
        hasServerConflict: false,
        hasUnsavedChanges: false,
        shouldHydrate: true,
      });
    },
  );

  it.each(['character', 'page', 'story'] as const)(
    '%s の実local編集はserverが更新されても保持する',
    (scope) => {
      expect(evaluateEditorDraftBaseline({
        baseline: {
          draftRevision: 'old',
          resourceId: `${scope}-1`,
          scope,
          serverRevision: 'server-v1',
        },
        hasServerSnapshot: true,
        localDraftRevision: 'local-edit',
        resourceId: `${scope}-1`,
        scope,
        serverDraftRevision: 'agent-edit',
        serverRevision: 'server-v2',
      })).toEqual({
        hasServerConflict: true,
        hasUnsavedChanges: true,
        shouldHydrate: false,
      });
    },
  );

  it('保存結果がlocal draftと一致する場合は新しいbaselineへ進める', () => {
    expect(evaluateEditorDraftBaseline({
      baseline: {
        draftRevision: 'old',
        resourceId: 'episode-1',
        scope: 'story',
        serverRevision: 'server-v1',
      },
      hasServerSnapshot: true,
      localDraftRevision: 'saved-edit',
      resourceId: 'episode-1',
      scope: 'story',
      serverDraftRevision: 'saved-edit',
      serverRevision: 'server-v2',
    })).toEqual({
      hasServerConflict: false,
      hasUnsavedChanges: false,
      shouldHydrate: true,
    });
  });

  it('server snapshotが変わらないclean draftは再hydrateしない', () => {
    expect(evaluateEditorDraftBaseline({
      baseline: {
        draftRevision: 'same',
        resourceId: 'state-1',
        scope: 'state',
        serverRevision: 'server-v1',
      },
      hasServerSnapshot: true,
      localDraftRevision: 'same',
      resourceId: 'state-1',
      scope: 'state',
      serverDraftRevision: 'same',
      serverRevision: 'server-v1',
    }).shouldHydrate).toBe(false);
  });
});
