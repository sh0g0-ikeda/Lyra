import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CharacterEditor } from '../src/orihime/CharacterEditor.js';
import type { EntityRecord } from '../src/types/api.js';

/** Render the real form without starting a browser or making network requests. */
export function renderCharacterEditor(entity: EntityRecord): string {
  return renderToStaticMarkup(createElement(CharacterEditor, {
    entity, states: [], busy: false,
    onSaveAndRegenerate: () => Promise.resolve(),
    onSaveState: () => Promise.resolve(),
  }));
}
