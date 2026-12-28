import type { SessionCard, SessionCompareEntry } from "../../../shared/api";
import { TRACKS, type CharacterEntry, type ExampleSentence, type Track, type TrackEntry, type WordEntry } from "../../../shared/types";
import type { SessionQueueItem } from "../../../shared/buildQueue";

function trackEntry(track: Track, card: Pick<SessionCard, "glyph" | "kun" | "levelBadge" | "levelOrd" | "meaning" | "reading">, characterId: number): TrackEntry {
  if (track === "kr") return { characterId, track, glyph: card.glyph, reading: card.reading, level: card.levelBadge.replace(/^한자 /u, ""), levelOrd: card.levelOrd };
  if (track === "jp") {
    const [jlpt = "—", kanken = "未指定"] = card.levelBadge.split(" · 漢検 ");
    return { characterId, track, glyph: card.glyph, on: card.reading || null, kun: card.kun ?? null, kanken, jlpt, levelOrd: card.levelOrd };
  }
  const [hsk = "—", tier = "—"] = card.levelBadge.split(" · ");
  return { characterId, track, glyph: card.glyph, pinyin: card.reading, meaning: card.meaning, hsk, tier, levelOrd: card.levelOrd };
}

function compareTrack(track: Track, entry: SessionCompareEntry, characterId: number): TrackEntry {
  return trackEntry(track, { glyph: entry.glyph, levelBadge: entry.levelBadge, levelOrd: 1, meaning: "", reading: entry.reading, kun: entry.kun }, characterId);
}

function characterFor(card: SessionCard, characterId: number): CharacterEntry {
  const tracks = card.kind === "compare"
    ? TRACKS.flatMap((track) => {
      const entry = card.compare?.[track];
      return entry ? [compareTrack(track, entry, characterId)] : [];
    })
    : card.kind === "word"
      ? [wordTrackEntry(card, characterId)]
      : [trackEntry(card.track, card, characterId)];
  const sentences: ExampleSentence[] = card.sentence ? [{
    id: characterId,
    characterId,
    track: card.track,
    text: card.sentence.text,
    reading: card.sentence.reading,
    translationKo: card.sentence.translation,
    source: card.sentence.source,
    sourceKind: "corpus",
    targetIndex: card.sentence.targetIndex,
    rank: 0,
  }] : [];
  return { id: characterId, key: card.characterKey, meaningEn: card.meaning, meaningKo: card.meaningKo, variants: {}, strokeCount: null, createdAt: 0, tracks, sentences };
}

function wordTrackEntry(card: SessionCard, characterId: number): TrackEntry {
  const level = card.levelBadge.replace(/^(?:한자어|熟語|词语) /u, "");
  if (card.track === "kr") return { characterId, track: "kr", glyph: card.glyph, reading: card.reading, level, levelOrd: card.levelOrd };
  if (card.track === "jp") return { characterId, track: "jp", glyph: card.glyph, on: card.reading, kun: null, kanken: "未指定", jlpt: level, levelOrd: card.levelOrd };
  return { characterId, track: "cn", glyph: card.glyph, pinyin: card.reading, meaning: "", hsk: level, tier: "—", levelOrd: card.levelOrd };
}

export function apiCardsToQueue(cards: SessionCard[]): SessionQueueItem[] {
  return cards.map((card, index) => {
    const character = characterFor(card, index + 1);
    if (card.kind === "compare") return { kind: "compare", character, track: card.track };
    if (card.kind === "word") {
      const word: WordEntry = {
        id: card.wordId ?? index + 1,
        track: card.track,
        glyph: card.glyph,
        reading: card.reading,
        level: card.levelBadge.replace(/^(?:한자어|熟語|词语) /u, ""),
        levelOrd: card.levelOrd,
        sourceUrl: card.wordSourceUrl ?? "",
        members: (card.memberKeys ?? [card.characterKey]).map((key, position) => ({ characterId: (index + 1) * 100 + position, key, position })),
      };
      return { kind: "word", word, character, track: card.track, options: card.options.map((option) => ({ label: option.label })), answerIndex: card.answerIndex };
    }
    return { kind: card.kind, character, track: card.track, options: card.options.map((option) => ({ label: option.label })), answerIndex: card.answerIndex };
  });
}

export function queueCharacters(queue: SessionQueueItem[]): CharacterEntry[] {
  return queue.map((item) => item.character);
}
