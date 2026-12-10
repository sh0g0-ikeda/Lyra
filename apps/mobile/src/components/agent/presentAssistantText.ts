/**
 * The agent returns ordinary prose, but old and new servers can still include
 * lightweight Markdown. Keep the meaning and URLs while not exposing authoring
 * markers in the conversation UI. User-authored text intentionally bypasses it.
 */
export function presentAssistantText(text: string): string {
  const withoutFences = text
    .replace(/\\([*_`#[\]])/gu, "$1")
    .replace(/```[^\n]*\n?([\s\S]*?)```/gu, "$1");
  return withoutFences
    .split("\n")
    .map((line) =>
      line
        .replace(/^\s{0,3}#{1,6}\s+/u, "")
        .replace(/^\s*(?:[-+*]|\d+[.)])\s+/u, "")
        .replace(/!?(?:\[([^\]]+)\])\(([^)\s]+)(?:\s+"[^"]*")?\)/gu, "$1 ($2)")
        .replace(/(?:\*\*|__)(.+?)(?:\*\*|__)/gu, "$1")
        .replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/gu, "$1")
        .replace(/`([^`\n]+)`/gu, "$1")
    )
    .join("\n");
}
