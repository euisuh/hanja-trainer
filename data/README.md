# Seed data format

`npm run seed:local -- <file...>` validates and loads seed files into local D1. Use `npm run seed:remote -- <file...>` only after reviewing the same files locally. Both commands are idempotent.

A simple seed file is an array of character entries, as in `characters.sample.json`:

```json
[
  {
    "key": "學",
    "meaningEn": "learn",
    "meaningKo": "배울",
    "variants": { "kr": "學", "jp": "学", "cn": "学" },
    "strokeCount": 16,
    "tracks": [
      {
        "track": "kr",
        "glyph": "學",
        "reading": "배울 학",
        "level": "8급",
        "levelOrd": 1,
        "sentences": [
          {
            "text": "學校에서 공부한다.",
            "reading": null,
            "translationKo": "학교에서 공부한다.",
            "source": "8급 기출 어휘",
            "sourceKind": "past_paper",
            "targetIndex": 0,
            "rank": 0
          }
        ]
      }
    ]
  }
]
```

`tracks` may contain any subset of `kr`, `jp`, and `cn`. The glyph must equal `variants[track]`, falling back to `key`. Track-specific fields are:

- `kr`: `reading`, `level`
- `jp`: `on`, `kun`, `kanken`, `jlpt`
- `cn`: `pinyin`, `meaning`, `hsk`, `tier`

`sourceKind` is `textbook`, `past_paper`, or `corpus`. `targetIndex` is a zero-based Unicode codepoint offset, not a UTF-16 string index; Korean sentences may use `null` when the target Hanja is displayed separately, while Japanese and Chinese require an offset.
Sentence `reading` is `null` for Korean, hiragana for Japanese, and tone-marked pinyin for Chinese. Run `npm run sentences:readings` after adding rows; it fills missing values while preserving reviewed edits, and seed commands run it automatically. `npm run sentences:readings -- --force` refreshes all readings, using Tatoeba transcriptions plus curated corrections for Japanese.

Files that also define curriculum use `{ "characters": [...], "curriculumUnits": [...] }`. Each unit contains `track`, `level`, `ord`, `title`, `subtitle`, and `members: [{ "key", "ord" }]`. Every member key must occur in that file's `characters` array.

Compound files use `{ "words": [...] }`. Each row contains a `kr`, `jp`, or
`cn` track, the exact two-character `glyph`, its track-specific `reading`
(two Hangul syllables, kana, or two-syllable tone-marked pinyin), the highest
constituent `level` and `levelOrd`, an immutable same-language Wiktionary
`sourceUrl`, and the two canonical character keys in `members`. Word rows are
seeded after character rows.

## Conversation seeds

`data/conversation/*.json` contains one self-contained Talk unit. A document
has `units`, `chunks`, and `scenes`. `unitOrd` links chunks and scenes to a
unit; `chunkOrds` on a scene turn resolve to chunks in that same unit. The seed
stores resolved chunk IDs in `conv_scene_turns.chunk_ids`.

Chunks require `text`, kana `kana`, Korean `cueKo`, `register` (`polite`,
`casual`, or `keigo`), `role` (`say` or `hear`), `sourceKind`, and `audioKey`.
`sourceRef` is required unless `sourceKind` is `authored`. Scenes require at
least one turn; every turn needs one or more existing `chunkOrds` targets.

Run `npm run validate:conversation` before seeding. `scripts/seed.ts` seeds
conversation files idempotently when they are passed as arguments; the
`seed:local`/`seed:remote` globs add `data/conversation/*.json` with the first
real unit. `scripts/fixtures/conversation-sample.json` is a test fixture only
and its Japanese must never ship.

## Level ordinals

Ascending values mean harder material.

| KR level | 8급 | 7급II | 7급 | 6급II | 6급 | 5급II | 5급 | 4급II | 4급 | 3급II | 3급 | 2급 | 1급 | 특급II | 특급 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `levelOrd` | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 |

| JP level | N5 | N4 | N3 | N2 | N1 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `levelOrd` | 1 | 2 | 3 | 4 | 5 |

Japanese `jlpt` is the curriculum level. `kanken` is secondary metadata and
is `未指定` when the source cannot identify one exact Kanken level.

| CN level | HSK 1 | HSK 2 | HSK 3 | HSK 4 | HSK 5 | HSK 6 | HSK 7-9 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `levelOrd` | 1 | 2 | 3 | 4 | 5 | 6 | 7 |

## Files that share a character key

A key may appear in several `data/characters/*.json` files (one per curriculum level). `variants` and `tracks` merge across files, but `meaningEn`, `meaningKo` and `strokeCount` do not: the file that sorts last wins, in both the D1 seed and `cjk-v1.json`. A correction to those fields must therefore edit the last file containing the key. `fieldSources` in the exported dataset names that file for each key. Many keys currently carry differing values in earlier files; those values are ignored.
