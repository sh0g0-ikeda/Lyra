import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const readSource = (relativePath: string): string =>
  readFileSync(resolve(process.cwd(), relativePath), 'utf8').replace(/\r\n/gu, '\n');

describe('MOB-ENTITY-002 latest character UI contract', () => {
  it('新しいキャラクターを独立ボタンで作成しpickerのdraft表示はハイフンにする', () => {
    const source = readSource('src/screens/CharactersScreen.tsx');
    const renderSource = source.slice(source.indexOf('  return (\n    <Screen'));

    expect(source).toContain("const NEW_ENTITY_PICKER_ID = 'new-entity'");
    expect(renderSource).toContain("refreshMessage(language, 'createCharacter')");
    expect(renderSource).toContain('onPress={beginNewEntityDraft}');
    expect(renderSource).toContain('id: NEW_ENTITY_PICKER_ID');
    expect(renderSource).toContain("label: '-'");
    expect(renderSource).toContain('onSelect={selectEntityPickerOption}');
    expect(renderSource).not.toContain(
      'label={t(language, "generated.screens.CharactersScreen.new.character.899f7080")}'
    );
  });

  it('renders list, name, type, import and integrated details/save before references', () => {
    const source = readSource('src/screens/CharactersScreen.tsx');
    const renderSource = source.slice(source.indexOf('  return (\n    <Screen'));
    const orderedMarkers = [
      'persistKey="characters:list"',
      "label={t(language, 'name')}",
      '<SegmentedControl onChange={changeEntityType}',
      "onLayout={recordSectionOffset('import')}",
      "editorMessage(language, 'additionalDetails')",
      "label={refreshMessage(language, 'inspectCharacter')}"
    ];
    const positions = orderedMarkers.map((marker) => renderSource.indexOf(marker));

    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((left, right) => left - right));
  });

  it('脚本抽出と画像importは独立した要求文言で表示する', () => {
    const screen = readSource('src/screens/CharactersScreen.tsx');
    const importer = readSource('src/components/QuotedEntityImport.tsx');

    expect(screen).toContain('character-autofill-save-all');
    expect(screen).toContain("continuationPrompt={refreshMessage(language, 'extractImagesQuestion')}");
    expect(importer).toContain("refreshMessage(language, 'uploadCharacter')");
  });

  it('keeps AI-only and deprecated detail fields out of rendered UI', () => {
    const source = readSource('src/screens/CharactersScreen.tsx');
    const renderSource = source.slice(source.indexOf('  return (\n    <Screen'));

    expect(renderSource).not.toContain('promptSupplement');
    expect(renderSource).not.toContain('visual_anchor');
    expect(renderSource).not.toContain('reappearance_anchor');
    expect(renderSource).not.toContain('silhouette_keywords');
    expect(renderSource).not.toContain('distinguishing_features');
    expect(renderSource).not.toContain(
      'generated.screens.CharactersScreen.speech.profile.84432725'
    );
  });

  it('uses the required Japanese import and free-description guidance', () => {
    const translations = readSource('src/lib/editorUiMessages.ts');

    expect(translations).toContain(
      'アップロードした画像のキャラクターを漫画に登場させられます！'
    );
    expect(translations).toContain(
      '選択肢にない特徴などを記入出来ます'
    );
    expect(translations).toContain('すべての項目を埋める必要はありません');
  });
});
