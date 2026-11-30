export interface OrihimeScreenplay {
  title: string;
  body: string;
  filenameStem: string;
}

const TITLE_HEADING = /^(?:#\s*)?(?:タイトル|題名|作品名)\s*[:：]\s*(.+?)\s*$/u;
const AUTHOR_CREDIT = /^(?:作|作者|原作|by)\s*[:：]\s*.+?\s*$/iu;
const MAX_TITLE_LENGTH = 100;

function isLikelyNarrativeOrSceneLine(line: string): boolean {
  return /[。！？!?「」]|^(?:[○〇●■◆]|【.*】|［.*］|\[.*\]|（.*）|\(.*\)|(?:登場人物|キャラクター|キャラ紹介|外見|場面|シーン|場所|時刻|朝|昼|夜|夕方|室内|屋外|第.+(?:場|幕|話)))/u.test(line)
    || /^[^：:]{1,40}[：:]$/u.test(line);
}

/**
 * Extracts only explicitly supplied manuscript metadata. The remaining lines
 * are returned verbatim (apart from a title line and standalone author credit).
 */
export function parseOrihimeScreenplay(script: string): OrihimeScreenplay {
  const lines = script.split(/\r?\n/u);
  const firstContentIndex = lines.findIndex((line) => line.trim().length > 0);
  let title = '';
  let titleIndex = -1;

  if (firstContentIndex >= 0) {
    const rawFirst = lines[firstContentIndex]!.trim();
    const isMarkdownHeading = /^#{1,6}\s+/u.test(rawFirst);
    const first = rawFirst.replace(/^#{1,6}\s+/u, '').replace(/^\*\*(.+)\*\*$/u, '$1').replace(/^\*\*(タイトル|題名|作品名)\*\*\s*[:：]/u, '$1：').trim();
    const heading = TITLE_HEADING.exec(first);
    if (heading?.[1] !== undefined) {
      title = heading[1].trim();
      titleIndex = firstContentIndex;
    } else {
      const next = lines.slice(firstContentIndex + 1).find((line) => line.trim().length > 0)?.trim() ?? '';
      const isPlainTitle = first.length > 0
        && first.length <= MAX_TITLE_LENGTH
        && !isLikelyNarrativeOrSceneLine(first)
        && (isMarkdownHeading || next === '' || AUTHOR_CREDIT.test(next) || lines[firstContentIndex + 1]?.trim() === '');
      if (isPlainTitle) {
        title = first;
        titleIndex = firstContentIndex;
      }
    }
  }

  const body = lines.filter((line, index) => index !== titleIndex && !AUTHOR_CREDIT.test(line.trim())).join('\n');
  return { title, body, filenameStem: filenameStemForTitle(title) };
}

export function filenameStemForTitle(title: string): string {
  const stem = Array.from(title).filter(char => char.charCodeAt(0) > 31).join('').replace(/[\\/:*?"<>|]/gu, '').trim().replace(/\s+/gu, ' ');
  return stem.length > 0 ? stem.slice(0, MAX_TITLE_LENGTH) : '作品';
}

export function splitScreenplayForPrint(body: string): readonly [string, string] {
  const midpoint = Math.floor(body.length / 2);
  const after = body.indexOf('\n', midpoint);
  const before = body.lastIndexOf('\n', midpoint);
  // Do not split an authored line merely to balance the bands: that would
  // alter the text-node sequence and can separate a dialogue token visually.
  const splitAt = after >= 0 ? after + 1 : before >= 0 ? before + 1 : body.length;
  return [body.slice(0, splitAt), body.slice(splitAt)];
}
