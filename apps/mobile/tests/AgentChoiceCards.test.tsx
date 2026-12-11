import React from 'react';
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { AgentChoiceCards } from '@/components/agent/AgentChoiceCards';

vi.mock('react-native', () => ({
  Pressable: ({ children, ...props }: { children: React.ReactNode }) => React.createElement('pressable', props, children),
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: 'text',
  View: 'view',
}));

const card = {
  id: '11111111-1111-4111-8111-111111111111',
  run_id: '22222222-2222-4222-8222-222222222222',
  version: 1,
  digest: 'a'.repeat(64),
  prompt: '既に表示した質問',
  options: [{ id: '33333333-3333-4333-8333-333333333333', label: '静かな夜' }],
  expires_at: '2026-12-12T00:00:00.000Z',
};

describe('AgentChoiceCards', () => {
  it('assistant messageに紐づく選択肢では質問本文を複製せず、選択肢だけを表示する', () => {
    let renderer: ReturnType<typeof create>;
    act(() => {
      renderer = create(<AgentChoiceCards busy={() => false} cards={[card]} isActive={() => true} onChoose={vi.fn()} showPrompt={false} />);
    });
    const texts = renderer!.root.findAllByType('text').map((node) => node.children.join(''));
    expect(texts).not.toContain('既に表示した質問');
    expect(texts).toEqual(['静かな夜']);
  });

  it('messageに紐づかない選択グループでは質問と選択肢を一度ずつ表示する', () => {
    let renderer: ReturnType<typeof create>;
    act(() => {
      renderer = create(<AgentChoiceCards busy={() => false} cards={[card]} isActive={() => true} onChoose={vi.fn()} />);
    });
    const texts = renderer!.root.findAllByType('text').map((node) => node.children.join(''));
    expect(texts).toEqual(['既に表示した質問', '静かな夜']);
  });
});
