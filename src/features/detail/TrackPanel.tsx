import { useState, type CSSProperties } from "react";
import type { ApiTrackDetail } from "../../../shared/api";
import { toHiragana } from "../../../shared/kana";
import type { OnyomiScript } from "../../../shared/settings";
import { HighlightedSentence } from "../source/HighlightedSentence";
import { SourceAttribution } from "../source/SourceAttribution";
import { trackThemes } from "../tracks/trackTheme";

export function TrackPanel({ entry, onyomiScript, sourceFile }: { entry: ApiTrackDetail; onyomiScript: OnyomiScript; sourceFile?: string }) {
  const [expanded, setExpanded] = useState(false);
  const theme = trackThemes[entry.track];
  const visible = expanded ? entry.sentences : entry.sentences.slice(0, 1);
  const style: CSSProperties & Record<"--detail-accent" | "--detail-accent-text" | "--detail-soft" | "--detail-font", string> = {
    "--detail-accent": theme.accent,
    "--detail-accent-text": theme.accentText,
    "--detail-soft": theme.soft,
    "--detail-font": theme.font,
  };
  return (
    <article className="track-panel" lang={theme.lang} style={style}>
      <header>{theme.badge}</header>
      <strong>{entry.track === "jp" && onyomiScript === "hiragana" ? toHiragana(entry.reading) : entry.reading}</strong>
      {entry.subreading && <p className="track-panel__subreading">{entry.subreading}</p>}
      <p className="track-panel__meaning" lang={entry.track === "kr" ? "ko" : "en"}>{entry.meaning}</p>
      <div className="track-panel__badges">{entry.level_badges.map((badge) => <span key={badge}>{badge}</span>)}</div>
      {visible.length === 0 ? <p className="track-panel__empty" lang={trackThemes.kr.lang}>확인된 예문이 없습니다.</p> : visible.map((sentence) => (
        <div className="track-panel__sentence" key={`${sentence.target_index}:${sentence.text}`}>
          <p><HighlightedSentence glyph={entry.glyph} targetIndex={sentence.target_index} text={sentence.text} /></p>
          {sentence.reading && <small lang={theme.lang}>{sentence.reading}</small>}
          {sentence.translation !== sentence.text && <small lang={trackThemes.kr.lang}>{sentence.translation}</small>}
          <small className="track-panel__source" lang={trackThemes.kr.lang}>예문 · <SourceAttribution source={sentence.source} /></small>
        </div>
      ))}
      {sourceFile && <p lang="ko"><a className="track-panel__correction" href={`https://github.com/euisuh/hanja-trainer/edit/main/${sourceFile}`} rel="noopener noreferrer" target="_blank">글자·읽기 수정 제안</a></p>}
      {entry.sentences.length > 1 && <button className="track-panel__more" lang={trackThemes.kr.lang} onClick={() => setExpanded((value) => !value)} type="button">{expanded ? "예문 접기" : `+${entry.sentences.length - 1} 예문`}</button>}
    </article>
  );
}
