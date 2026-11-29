import { PANEL_FRAME_TEMPLATE_IDS, getPanelFrameTemplate } from '../../../../src/domain/constants/panelFrameTemplates.js';
import type { PanelFrameRecord } from '../types/api';

const labels: Record<string, string> = {
  standard_4: '標準の4コマ', stacked_wide_4: '横長の4段', top_wide_3: '上段を大きく',
  standard_6: '標準の6コマ', dense_8: '均等な8コマ', climax_2: '左右に2分割',
  splash_1: 'ページ全面', action_5: 'アクション向け5コマ', battle_7: '動きのある7コマ',
  vertical_2: '上下に2分割', bottom_wide_3: '下段を大きく', wide_top_4: '上段と下の3コマ',
  wide_bottom_4: '上の3コマと下段', tall_left_4: '左側を縦長に', right_tall_4: '右側を縦長に',
  balanced_5: '上2コマ・下3コマ', middle_wide_5: '中央を横長に', top_wide_5: '上段を広く',
  split_6: '左右3段の6コマ',
};

/** The same pure template definitions used by the existing layout APIs. */
export const frameTemplateChoices = PANEL_FRAME_TEMPLATE_IDS.map((id) => {
  const template = getPanelFrameTemplate(id);
  return { id, label: labels[id] ?? id, panelCount: template.panelCount, frames: template.frames };
});

export function findCurrentFrameTemplate(
  layoutConfig: Record<string, unknown>,
  frames: PanelFrameRecord[],
  panelCount: number,
): typeof frameTemplateChoices[number] | undefined {
  const candidates = frameTemplateChoices.filter((choice) => choice.panelCount === panelCount);
  const ordered = [...frames].sort((left, right) => left.reading_order - right.reading_order);
  const matches = (choice: typeof frameTemplateChoices[number]): boolean =>
    ordered.length === choice.frames.length && choice.frames.every((frame, index) =>
      frame.vertices.length === ordered[index]?.vertices.length && frame.vertices.every((vertex, vertexIndex) => {
        const actual = ordered[index]?.vertices[vertexIndex];
        return actual !== undefined && Math.abs(vertex.x - actual.x) <= 0.001 && Math.abs(vertex.y - actual.y) <= 0.001;
      }),
    );
  const configured = candidates.find((choice) => choice.id === layoutConfig.template_id && matches(choice));
  return configured ?? candidates.find(matches);
}

