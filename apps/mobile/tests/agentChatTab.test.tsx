import React from 'react';
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { MainTabs } from '@/navigation/tabs';

const screens: string[] = [];
vi.mock('@react-navigation/bottom-tabs', () => ({ createBottomTabNavigator: () => ({ Navigator: ({ children }: { children?: React.ReactNode }) => <>{children}</>, Screen: ({ name }: { name: string }) => { screens.push(name); return null; } }) }));
vi.mock('lucide-react-native', () => ({ BookOpenText: () => null, PenLine: () => null, Settings: () => null, MessageCircle: () => null }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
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
    expect(screens).toEqual(['Story', 'Characters', 'Chat', 'Account']);
  });
});
