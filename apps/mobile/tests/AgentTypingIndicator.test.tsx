import React from "react";
import { act, create } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({
  AccessibilityInfo: { isReduceMotionEnabled: vi.fn().mockResolvedValue(true) },
  Animated: {
    Value: class {
      setValue(): void {}
    },
    Text: "animated-text",
    loop: () => ({ start: (): void => undefined, stop: (): void => undefined }),
    sequence: (): object => ({}),
    stagger: (): object => ({}),
    timing: (): object => ({}),
  },
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: "text",
  View: "view",
}));

import { AgentTypingIndicator } from "@/components/agent/AgentTypingIndicator";

describe("AgentTypingIndicator", () => {
  it("入力中の状態を支援技術へ伝える", () => {
    let tree: ReturnType<typeof create> | undefined;
    act(() => {
      tree = create(<AgentTypingIndicator />);
    });
    expect(
      tree?.root.findByProps({ accessibilityLabel: "OrihimeAIが入力中" }),
    ).toBeDefined();
  });
});
