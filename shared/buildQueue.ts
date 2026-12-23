import { isDue, type ReviewState } from "./fsrs";
import { toHiragana } from "./kana";
import type { CharacterEntry, Track, TrackEntry, WordEntry } from "./types";

// Compare cards are ungraded interstitials. After each cadence block in lesson
// and review, prefer a character just answered; one known enabled track is enough
// to qualify when the character is available in at least two enabled tracks.
export const COMPARE_CADENCE = 4;
export const WORD_CADENCE = 4;

export type AnswerOption = {
  label: string;
};

export type ReadingQueueItem = {
  kind: "reading";
  character: CharacterEntry;
  track: Track;
  options: AnswerOption[];
  answerIndex: number;
};

export type RecallQueueItem = {
  kind: "reading" | "meaning" | "kun";
  character: CharacterEntry;
  track: Track;
  options: AnswerOption[];
  answerIndex: number;
};

export type CompareQueueItem = {
  kind: "compare";
  character: CharacterEntry;
  track: Track;
};

export type WordQueueItem = {
  kind: "word";
  word: WordEntry;
  character: CharacterEntry;
  track: Track;
  options: AnswerOption[];
  answerIndex: number;
};

export type SessionQueueItem = RecallQueueItem | CompareQueueItem | WordQueueItem;

export type BuildQueueOptions = {
  characters: CharacterEntry[];
  enabledTracks: Track[];
  length: number;
  mode: "lesson" | "review" | "level-review" | "placement";
  reviewStates?: ReadonlyMap<string, ReviewState>;
  freshKeys?: ReadonlySet<string>;
  levelReviewKeys?: ReadonlySet<string>;
  placementKeys?: ReadonlySet<string>;
  now?: Date;
  random?: () => number;
  words?: WordEntry[];
};

type QueuePair = {
  character: CharacterEntry;
  track: Track;
  levelOrd: number;
  state: ReviewState | undefined;
};

export function reviewKey(characterId: number, track: Track): string {
  // Recall kinds intentionally share one FSRS state. One pair yields one graded
  // card per session, so meaning/reading variation never double-schedules it.
  return `${characterId}:${track}`;
}

export function readingFor(entry: TrackEntry): AnswerOption {
  if (entry.track === "kr") return { label: entry.reading };
  if (entry.track === "jp") return { label: entry.on ?? "" };
  return { label: entry.pinyin };
}

export function meaningFor(character: CharacterEntry, track: Track): AnswerOption {
  const entry = character.tracks.find((candidate) => candidate.track === track);
  if (!entry) throw new Error(`Character ${character.key} has no ${track} track`);
  return { label: entry.track === "cn" ? entry.meaning : character.meaningKo };
}

function tonelessPinyin(value: string): string {
  return value.normalize("NFD").replace(/u\u0308/gu, "v").replace(/\p{Mn}/gu, "").toLowerCase();
}

function pinyinParts(value: string): { initial: string; final: string } {
  const base = tonelessPinyin(value);
  const vowel = base.search(/[aeiouv]/u);
  return vowel < 0 ? { initial: base, final: "" } : { initial: base.slice(0, vowel), final: base.slice(vowel) };
}

function pinyinRime(final: string): string {
  return final.replace(/ng$/u, "n").replace(/^v/u, "i");
}

function koreanSounds(value: string): string[] {
  return value.split("/").flatMap((part) => {
    const sound = part.trim().split(/\s+/u).at(-1) ?? "";
    return sound.replace(/[()]/gu, " ").split(/\s+/u).filter(Boolean);
  });
}

function hangulDistance(left: string, right: string): number {
  const a = left.codePointAt(0) ?? 0;
  const b = right.codePointAt(0) ?? 0;
  if (Array.from(left).length !== 1 || Array.from(right).length !== 1 || a < 0xac00 || a > 0xd7a3 || b < 0xac00 || b > 0xd7a3) return 3;
  const parts = (code: number) => [Math.floor((code - 0xac00) / 588), Math.floor((code - 0xac00) % 588 / 28), (code - 0xac00) % 28];
  const aa = parts(a);
  const bb = parts(b);
  return aa.filter((part, index) => part !== bb[index]).length;
}

function hangulSequenceDistance(left: string, right: string): number {
  const a = Array.from(left);
  const b = Array.from(right);
  return Math.abs(a.length - b.length) * 3 + a.slice(0, b.length).reduce((total, syllable, index) => total + hangulDistance(syllable, b[index]), 0);
}

function koreanTier(left: string, right: string): number {
  return Math.min(...koreanSounds(left).flatMap((a) => koreanSounds(right).map((b) => a === b ? 0 : hangulSequenceDistance(a, b))), 6);
}

const VOICING_GROUPS = ["カガ", "キギ", "クグ", "ケゲ", "コゴ", "サザ", "シジ", "スズ", "セゼ", "ソゾ", "タダ", "チヂ", "ツヅ", "テデ", "トド", "ハバパ", "ヒビピ", "フブプ", "ヘベペ", "ホボポ"];
const FINAL_MORA = "ツチクキ";

function oneChangedSegment(left: string, right: string, matches: (a: string, b: string) => boolean): boolean {
  const a = left.split("・");
  const b = right.split("・");
  if (a.length !== b.length) return false;
  const changed = a.flatMap((segment, index) => segment === b[index] ? [] : [[segment, b[index]] as const]);
  return changed.length === 1 && matches(...changed[0]);
}

function voicingSwap(left: string, right: string): boolean {
  return oneChangedSegment(left, right, (a, b) => {
    const aa = Array.from(a);
    const bb = Array.from(b);
    const changed = aa.flatMap((mora, index) => mora === bb[index] ? [] : [[mora, bb[index]] as const]);
    return aa.length === bb.length && changed.length === 1 && VOICING_GROUPS.some((group) => group.includes(changed[0][0]) && group.includes(changed[0][1]));
  });
}

function longVowelSwap(left: string, right: string): boolean {
  return oneChangedSegment(left, right, (a, b) => a === b.slice(0, -1) && /[ウイ]$/u.test(b) || b === a.slice(0, -1) && /[ウイ]$/u.test(a));
}

function finalMoraSwap(left: string, right: string): boolean {
  return oneChangedSegment(left, right, (a, b) => a.slice(0, -1) === b.slice(0, -1) && FINAL_MORA.includes(a.at(-1) ?? "") && FINAL_MORA.includes(b.at(-1) ?? ""));
}

function oneMoraSubstitution(left: string, right: string): boolean {
  return oneChangedSegment(left, right, (a, b) => {
    const aa = Array.from(a);
    const bb = Array.from(b);
    return aa.length === bb.length && aa.filter((mora, index) => mora !== bb[index]).length === 1;
  });
}

function phoneticTier(correct: TrackEntry, candidate: TrackEntry): number {
  if (correct.track === "kr" && candidate.track === "kr") return koreanTier(correct.reading, candidate.reading);
  if (correct.track === "cn" && candidate.track === "cn") {
    const base = tonelessPinyin(correct.pinyin);
    const other = tonelessPinyin(candidate.pinyin);
    if (base === other) return 0;
    const a = pinyinParts(correct.pinyin);
    const b = pinyinParts(candidate.pinyin);
    if (a.final === b.final || a.initial === b.initial && pinyinRime(a.final) === pinyinRime(b.final)) return 1;
    return 2;
  }
  if (correct.track === "jp" && candidate.track === "jp" && correct.on !== null && candidate.on !== null) {
    if (voicingSwap(correct.on, candidate.on)) return 0;
    if (longVowelSwap(correct.on, candidate.on)) return 1;
    if (finalMoraSwap(correct.on, candidate.on)) return 2;
    if (oneMoraSubstitution(correct.on, candidate.on)) return 3;
    if (correct.kanken === candidate.kanken) return 4;
    return 5;
  }
  return 0;
}

function sampleDistractors(correctEntry: TrackEntry, entries: TrackEntry[], random: () => number, excluded = new Set<string>()): AnswerOption[] {
  const seen = new Set([readingFor(correctEntry).label]);
  const allCandidates = entries.flatMap((entry) => {
    if (entry.track === "jp" && entry.on === null) return [];
    const option = readingFor(entry);
    if (seen.has(option.label)) return [];
    seen.add(option.label);
    return [{ entry, option }];
  });
  const alternatives = allCandidates.filter(({ option }) => !excluded.has(option.label));
  const candidates = alternatives.length >= 3 ? alternatives : allCandidates;

  const separator = correctEntry.track === "kr" ? "/" : "・";
  const segmentCount = readingFor(correctEntry).label.split(separator).length;
  const ranked = candidates
    .map((candidate) => ({
      ...candidate,
      tier: phoneticTier(correctEntry, candidate.entry),
      segmentPenalty: candidate.option.label.split(separator).length === segmentCount ? 0 : 1,
    }))
    .sort((a, b) => a.tier - b.tier || a.segmentPenalty - b.segmentPenalty || Math.abs(a.entry.levelOrd - correctEntry.levelOrd) - Math.abs(b.entry.levelOrd - correctEntry.levelOrd) || a.entry.characterId - b.entry.characterId);
  if (alternatives.length > 0 && alternatives.length < 3) {
    const picked = [...ranked.filter(({ option }) => !excluded.has(option.label)), ...ranked.filter(({ option }) => excluded.has(option.label))].slice(0, 3);
    if (correctEntry.track === "jp" && !picked.some((candidate) => candidate.segmentPenalty === 0)) {
      const sameSegmentCount = ranked.find((candidate) => candidate.segmentPenalty === 0);
      if (sameSegmentCount) picked[picked.length - 1] = sameSegmentCount;
    }
    return picked.map(({ option }) => option);
  }
  if (correctEntry.track === "kr") return ranked.slice(0, 3).map(({ option }) => option);
  if (ranked.length < 3) return ranked.map(({ option }) => option);

  const bestTier = ranked[0].tier;
  const best = ranked.filter((candidate) => candidate.tier === bestTier);
  const first = best[Math.floor(random() * best.length)];
  const pool = ranked.filter((candidate) => candidate !== first).slice(0, 8);
  for (let index = pool.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    [pool[index], pool[swap]] = [pool[swap], pool[index]];
  }
  const picked = [first, ...pool.slice(0, 2)];
  if (correctEntry.track === "jp" && !picked.some((candidate) => candidate.segmentPenalty === 0)) {
    const sameSegmentCount = ranked.find((candidate) => candidate.segmentPenalty === 0 && !picked.includes(candidate));
    if (sameSegmentCount) picked[2] = sameSegmentCount;
  }
  return picked.map(({ option }) => option);
}

function rotatedAnswer(correct: AnswerOption, distractors: AnswerOption[], offset: number): { options: AnswerOption[]; answerIndex: number } | undefined {
  if (distractors.length < 3) return undefined;
  const options = [correct, ...distractors.slice(0, 3)];
  const shift = offset % options.length;
  const rotated = [...options.slice(shift), ...options.slice(0, shift)];
  return { options: rotated, answerIndex: rotated.findIndex((option) => option.label === correct.label) };
}

function optionsFor(character: CharacterEntry, track: Track, characters: CharacterEntry[], offset: number, random: () => number, excluded?: Set<string>): { options: AnswerOption[]; answerIndex: number } | undefined {
  const correctEntry = character.tracks.find((entry) => entry.track === track);
  if (!correctEntry) throw new Error(`Character ${character.key} has no ${track} track`);
  if (correctEntry.track === "jp" && correctEntry.on === null) return undefined;
  const correct = readingFor(correctEntry);
  const distractors = sampleDistractors(correctEntry, characters
    .filter((candidate) => candidate.id !== character.id)
    .flatMap((candidate) => candidate.tracks.filter((entry) => entry.track === track)), random, excluded);
  return rotatedAnswer(correct, distractors, offset);
}

export function buildReadingItem(character: CharacterEntry, track: Track, characters: CharacterEntry[], offset: number, random: () => number = () => 0.5): ReadingQueueItem | undefined {
  const answer = optionsFor(character, track, characters, offset, random);
  return answer ? { kind: "reading", character, track, ...answer } : undefined;
}

function alternateAnswer(kind: "meaning" | "kun", character: CharacterEntry, entry: TrackEntry): AnswerOption | undefined {
  if (kind === "meaning") return meaningFor(character, entry.track);
  return entry.track === "jp" && entry.kun !== null ? { label: entry.kun } : undefined;
}

function buildAlternateItem(kind: "meaning" | "kun", character: CharacterEntry, track: Track, characters: CharacterEntry[], offset: number, random: () => number, excluded?: Set<string>): RecallQueueItem | undefined {
  const correctEntry = character.tracks.find((entry) => entry.track === track);
  if (!correctEntry) throw new Error(`Character ${character.key} has no ${track} track`);
  const correct = alternateAnswer(kind, character, correctEntry);
  if (!correct) return undefined;
  const seen = new Set([correct.label]);
  const distractors = characters
    .filter((candidate) => candidate.id !== character.id)
    .flatMap((candidate) => {
      const entry = candidate.tracks.find((item) => item.track === track);
      const option = entry && alternateAnswer(kind, candidate, entry);
      if (!entry || !option || seen.has(option.label)) return [];
      seen.add(option.label);
      return [{ option, levelOrd: entry.levelOrd, characterId: candidate.id, tie: random() }];
    })
    .sort((left, right) => Math.abs(left.levelOrd - correctEntry.levelOrd) - Math.abs(right.levelOrd - correctEntry.levelOrd) || left.tie - right.tie || left.characterId - right.characterId)
    .map(({ option }) => option);
  const alternatives = excluded ? distractors.filter((option) => !excluded.has(option.label)) : distractors;
  const answer = rotatedAnswer(correct, alternatives.length >= 3 ? alternatives : distractors, offset);
  return answer ? { kind, character, track, ...answer } : undefined;
}

export function buildMeaningItem(character: CharacterEntry, track: Track, characters: CharacterEntry[], offset: number, random: () => number = () => 0.5): RecallQueueItem | undefined {
  return buildAlternateItem("meaning", character, track, characters, offset, random);
}

export function buildKunItem(character: CharacterEntry, characters: CharacterEntry[], offset: number, random: () => number = () => 0.5): RecallQueueItem | undefined {
  return buildAlternateItem("kun", character, "jp", characters, offset, random);
}

function editDistance(left: string, right: string): number {
  const a = Array.from(left);
  const b = Array.from(right);
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let x = 1; x <= a.length; x += 1) {
    let diagonal = row[0];
    row[0] = x;
    for (let y = 1; y <= b.length; y += 1) {
      const previous = row[y];
      row[y] = Math.min(row[y] + 1, row[y - 1] + 1, diagonal + Number(a[x - 1] !== b[y - 1]));
      diagonal = previous;
    }
  }
  return row[b.length];
}

function normalizedWordReading(word: WordEntry): string {
  if (word.track === "jp") return toHiragana(word.reading);
  if (word.track === "cn") return tonelessPinyin(word.reading).replaceAll(" ", "");
  return word.reading;
}

function wordDistractors(word: WordEntry, words: WordEntry[], random: () => number): AnswerOption[] {
  const seen = new Set([word.reading]);
  const correct = normalizedWordReading(word);
  return words.flatMap((candidate) => {
    if (candidate.track !== word.track || candidate.id === word.id || seen.has(candidate.reading)) return [];
    seen.add(candidate.reading);
    return [{
      candidate,
      distance: editDistance(correct, normalizedWordReading(candidate)),
      levelDistance: Math.abs(word.levelOrd - candidate.levelOrd),
      tie: random(),
    }];
  })
    .sort((left, right) => left.distance - right.distance || left.levelDistance - right.levelDistance || left.tie - right.tie || left.candidate.id - right.candidate.id)
    .slice(0, 3)
    .map(({ candidate }) => ({ label: candidate.reading }));
}

export function buildWordItem(word: WordEntry, words: WordEntry[], character: CharacterEntry, offset: number, random: () => number = () => 0.5): WordQueueItem | undefined {
  const correct = { label: word.reading };
  const answer = rotatedAnswer(correct, wordDistractors(word, words, random), offset);
  return answer ? { kind: "word", word, character, track: word.track, ...answer } : undefined;
}

function shuffle<T>(items: T[], random: () => number): T[] {
  const shuffled = [...items];
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    [shuffled[index], shuffled[swap]] = [shuffled[swap], shuffled[index]];
  }
  return shuffled;
}

export function buildUnitTestQueue({
  targets,
  characters,
  track,
  random = () => 0.5,
}: {
  targets: CharacterEntry[];
  characters: CharacterEntry[];
  track: Track;
  random?: () => number;
}): RecallQueueItem[] {
  if (targets.length < 2) return [];
  const firstTargets = shuffle(targets, random);
  function question(character: CharacterEntry, offset: number, excluded?: Set<string>): RecallQueueItem | undefined {
    const entry = character.tracks.find((candidate) => candidate.track === track);
    if (entry?.track === "jp" && entry.on === null) {
      return buildAlternateItem("kun", character, track, characters, offset, random, excluded)
        ?? buildAlternateItem("meaning", character, track, characters, offset, random, excluded);
    }
    const answer = optionsFor(character, track, characters, offset, random, excluded);
    return answer ? { kind: "reading", character, track, ...answer } : undefined;
  }
  const first = firstTargets.map((character, index) => question(character, character.id + index));
  if (first.some((item) => item === undefined)) return [];

  const firstById = new Map(first.map((item) => [item!.character.id, item!]));
  const secondTargets = shuffle(targets, random);
  if (secondTargets[0].id === firstTargets.at(-1)?.id) [secondTargets[0], secondTargets[1]] = [secondTargets[1], secondTargets[0]];
  const second = secondTargets.map((character, index) => {
    const previous = firstById.get(character.id)!;
    const excluded = new Set(previous.options.filter((_, optionIndex) => optionIndex !== previous.answerIndex).map((option) => option.label));
    const answer = question(character, character.id + targets.length + index, excluded);
    if (!answer) return undefined;
    if (answer.answerIndex === previous.answerIndex) {
      answer.options.push(answer.options.shift()!);
      answer.answerIndex = (answer.answerIndex + answer.options.length - 1) % answer.options.length;
    }
    return answer;
  });
  return first.every((item) => item !== undefined) && second.every((item) => item !== undefined) ? [...first, ...second] : [];
}

function placementPairs(pairs: QueuePair[], enabledTracks: Track[], length: number): QueuePair[] {
  const candidates = new Map(enabledTracks.map((track) => [track, pairs
    .filter((pair) => pair.track === track)
    .sort((a, b) => a.levelOrd - b.levelOrd || a.character.id - b.character.id)]));
  return Array.from({ length }, (_, index) => {
    const trackIndex = index % enabledTracks.length;
    const track = enabledTracks[trackIndex];
    const available = candidates.get(track) ?? [];
    const slots = Math.ceil((length - trackIndex) / enabledTracks.length);
    const slot = Math.floor(index / enabledTracks.length);
    return available[slots === 1 ? 0 : Math.round(slot * (available.length - 1) / (slots - 1))];
  }).filter((pair): pair is QueuePair => pair !== undefined);
}

export function buildQueue({
  characters,
  enabledTracks,
  length,
  mode,
  reviewStates = new Map(),
  freshKeys,
  levelReviewKeys,
  placementKeys,
  now = new Date(),
  random = () => 0.5,
  words = [],
}: BuildQueueOptions): SessionQueueItem[] {
  if (length <= 0 || enabledTracks.length === 0) return [];
  const enabled = new Set(enabledTracks);
  const pairs = characters.flatMap((character) => character.tracks
    .filter((entry) => enabled.has(entry.track))
    .map((entry) => ({ character, track: entry.track, levelOrd: entry.levelOrd, state: reviewStates.get(reviewKey(character.id, entry.track)) })));
  const due = pairs
    .filter((pair) => pair.state && isDue(pair.state, now))
    .sort((a, b) => a.state!.due.getTime() - b.state!.due.getTime());
  const fresh = pairs.filter((pair) => !pair.state && (!freshKeys || freshKeys.has(reviewKey(pair.character.id, pair.track))));
  const levelReview = levelReviewKeys ? shuffle(pairs.filter((pair) => levelReviewKeys.has(reviewKey(pair.character.id, pair.track))), random) : [];
  const placement = pairs.filter((pair) => (!placementKeys || placementKeys.has(reviewKey(pair.character.id, pair.track)))
    && pair.character.tracks.some((entry) => entry.track === pair.track && (entry.track !== "jp" || entry.on !== null)));
  const available = mode === "review" ? due : mode === "lesson" ? [...due, ...fresh] : mode === "level-review" ? levelReview : placementPairs(placement, enabledTracks, length);
  if (available.length === 0) return [];

  const compareCharacters = characters
    .filter((character) => {
      const enabledEntries = character.tracks.filter((entry) => enabled.has(entry.track));
      return enabledEntries.length >= 2 && enabledEntries.some((entry) => (reviewStates.get(reviewKey(character.id, entry.track))?.correctCount ?? 0) > 0);
    })
    .sort((a, b) => Math.max(...b.tracks.map((entry) => reviewStates.get(reviewKey(b.id, entry.track))?.lastReview?.getTime() ?? 0)) - Math.max(...a.tracks.map((entry) => reviewStates.get(reviewKey(a.id, entry.track))?.lastReview?.getTime() ?? 0)));
  const compareIds = new Set(compareCharacters.map((character) => character.id));

  const recalls: RecallQueueItem[] = [];
  const considered = new Set<string>();
  const kindOffsets = new Map<Track, number>();
  let dueIndex = 0;
  let freshIndex = 0;
  let fallbackIndex = 0;
  let readingIndex = 0;
  while (recalls.length < length) {
    const preferred = mode === "lesson"
      ? (readingIndex % 2 === 0 ? fresh[freshIndex++] : due[dueIndex++])
      : undefined;
    readingIndex += 1;
    let pair = preferred;
    if (pair && considered.has(reviewKey(pair.character.id, pair.track))) pair = undefined;
    while (!pair && fallbackIndex < available.length) {
      const candidate = available[fallbackIndex++];
      if (!considered.has(reviewKey(candidate.character.id, candidate.track))) pair = candidate;
    }
    if (!pair) break;
    const key = reviewKey(pair.character.id, pair.track);
    considered.add(key);
    const entry = pair.character.tracks.find((candidate) => candidate.track === pair.track)!;
    const kinds: RecallQueueItem["kind"][] = ["meaning"];
    if (entry.track !== "jp" || entry.on !== null) kinds.unshift("reading");
    if (entry.track === "jp" && entry.kun !== null) kinds.push("kun");
    const kindOffset = kindOffsets.get(pair.track) ?? Math.floor(random() * kinds.length);
    kindOffsets.set(pair.track, kindOffset + 1);
    const kind = mode === "placement" ? "reading" : kinds[kindOffset % kinds.length];
    const item = kind === "reading"
      ? buildReadingItem(pair.character, pair.track, characters, recalls.length + pair.character.id, random)
      : kind === "meaning"
        ? buildMeaningItem(pair.character, pair.track, characters, recalls.length + pair.character.id, random)
        : buildKunItem(pair.character, characters, recalls.length + pair.character.id, random);
    // Falls back to the reading-kind item rather than dropping this pair for the session:
    // meaning/kun builds need 3+ distractors and can fail on a small enabled-track set.
    const built = item ?? (kind !== "reading" ? buildReadingItem(pair.character, pair.track, characters, recalls.length + pair.character.id, random) : undefined);
    if (!built) continue;
    recalls.push(built);
  }
  if (mode === "placement") return recalls;

  const charactersById = new Map(characters.map((character) => [character.id, character]));
  const eligibleWords = words.filter((word) => enabled.has(word.track)
    && word.members.every((member) => reviewStates.has(reviewKey(member.characterId, word.track))));

  const queue: SessionQueueItem[] = [];
  const compared = new Set<number>();
  const usedWords = new Set<number>();
  for (let index = 0; index < recalls.length; index += 1) {
    queue.push(recalls[index]);
    if ((index + 1) % WORD_CADENCE === 0) {
      const recent = recalls.slice(index + 1 - WORD_CADENCE, index + 1);
      const recentKeys = new Set(recent.map((item) => reviewKey(item.character.id, item.track)));
      const wordCandidates = eligibleWords.filter((word) => !usedWords.has(word.id));
      const relevantWords = wordCandidates.filter((word) => word.members.some((member) => recentKeys.has(reviewKey(member.characterId, word.track))));
      const sameTrackWords = wordCandidates.filter((word) => word.track === recent.at(-1)?.track);
      const word = (relevantWords.length > 0 ? relevantWords : sameTrackWords.length > 0 ? sameTrackWords : wordCandidates)[0];
      const firstMember = word ? charactersById.get(word.members[0].characterId) : undefined;
      const wordItem = word && firstMember ? buildWordItem(word, words, firstMember, index + word.id, random) : undefined;
      if (wordItem) {
        usedWords.add(word.id);
        queue.push(wordItem);
      }
    }
    if ((index + 1) % COMPARE_CADENCE !== 0) continue;
    if (compareCharacters.length === 0) continue;
    const recentComparisons = recalls.slice(index + 1 - COMPARE_CADENCE, index + 1)
      .filter((item, itemIndex, items) => compareIds.has(item.character.id) && !compared.has(item.character.id) && items.findIndex((candidate) => candidate.character.id === item.character.id) === itemIndex);
    const candidates = recentComparisons.length > 0 ? recentComparisons : mode === "lesson" ? compareCharacters
      .filter((character) => !compared.has(character.id))
      .slice(0, COMPARE_CADENCE)
      .map((character) => ({ character, track: character.tracks.find((entry) => enabled.has(entry.track))!.track })) : [];
    if (candidates.length === 0) continue;
    const candidate = candidates[Math.floor(random() * candidates.length)];
    compared.add(candidate.character.id);
    queue.push({
      kind: "compare",
      character: { ...candidate.character, tracks: candidate.character.tracks.filter((entry) => enabled.has(entry.track)) },
      track: candidate.track,
    });
  }
  return queue;
}
