import React from 'react';
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { MainTabs } from '@/navigation/tabs';

const screens: { name: string; options?: { tabBarIcon?: (props: { color: string }) => React.ReactNode } }[] = [];
vi.mock('@react-navigation/bottom-tabs', () => ({ createBottomTabNavigator: () => ({ Navigator: ({ children }: { children?: React.ReactNode }) => <>{children}</>, Screen: ({ name, options }: { name: string; options?: { tabBarIcon?: (props: { color: string }) => React.ReactNode } }) => { screens.push({ name, options }); return null; } }) }));
vi.mock('lucide-react-native', () => ({ BookOpenText: () => null, PenLine: () => null, Settings: () => null, MessageCircle: () => null }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock('react-native', () => ({ Image: 'image' }));
vi.mock('@/components/agent/OrihimeAvatar', () => ({ orihimeAvatar: 321 }));
vi.mock('@/screens/MangaScreen', () => ({ MangaScreen: () => null }));
vi.mock('@/screens/AssetsScreen', () => ({ AssetsScreen: () => null }));
vi.mock('@/screens/AccountScreen', () => ({ AccountScreen: () => null }));
vi.mock('@/screens/AgentChatScreen', () => ({ AgentChatScreen: () => null }));
vi.mock('@/state/appState', () => ({ useAppState: () => ({ hasCapability: () => true, language: 'ja' }) }));
vi.mock('@/state/dirtyState', () => ({ useDirtyState: () => ({ hasNavigationBlockingEditors: false, resolveDirtyEditors: vi.fn() }) }));

describe('agent chat tab', () => {
  it('編集・アセットと同じ階層にチャットを表示する', async () => {
    screens.length = 0;
    await act(async () => { create(<MainTabs />); });
    expect(screens.map((screen) => screen.name)).toEqual(['Story', 'Characters', 'Chat', 'Account']);
  });

  it('uses the same bundled Orihime portrait for the chat tab icon', async () => {
    screens.length = 0;
    await act(async () => { create(<MainTabs />); });
    const chat = screens.find((screen) => screen.name === 'Chat');
    const icon = chat?.options?.tabBarIcon?.({ color: '#D9C7FF' });
    expect((icon as React.ReactElement<{ source: number }>).props.source).toBe(321);
  });
});
