import { describe, expect, it } from "vitest";

import { presentAssistantText } from "@/components/agent/presentAssistantText";

describe("presentAssistantText", () => {
  it("assistant prose のMarkdown強調と箇条書き記号を表示しない", () => {
    expect(presentAssistantText("**提案**\n- 最初の案\n* 次の案")).toBe(
      "提案\n最初の案\n次の案",
    );
  });

  it("URLを含む本文は保持する", () => {
    expect(presentAssistantText("- 詳細: https://example.com/plan")).toBe(
      "詳細: https://example.com/plan",
    );
  });

  it("見出し・code・リンク・escapeも意味を保ったplain textにする", () => {
    expect(
      presentAssistantText(
        "# 方針\n`保存`して [詳細](https://example.com/plan) を見る\n\\*注記\\*\n```ts\nconst x = 1;\n```",
      ),
    ).toBe(
        "方針\n保存して 詳細 (https://example.com/plan) を見る\n注記\nconst x = 1;\n",
    );
  });
});
