# Public data, MCP server and flashcards

[Documentation index](README.md)

## Public CJK data

The web build publishes a roughly 1 MB `/datasets/cjk-v1.json` snapshot with
characters, variants, readings, compounds, sentences, and structured license
metadata. Japanese readings use JSON `null` for a missing on or kun reading.
梨 retains its kun reading `なし`. Source terms include Unicode data terms, CC BY-SA 4.0 for KANJIDIC2
and Wiktionary, and CC BY 2.0 FR or CC0 for Tatoeba sentences. Follow the field
and row attribution in [data/SOURCES.md](../data/SOURCES.md). Dictionary endpoints
allow approximately 120 cache misses per minute per client IP at each Cloudflare location.

```sh
curl http://localhost:8787/api/v1/characters/%E5%AD%B8
```

Use `/api/v1/search?reading=がく` to find canonical keys by reading. Results
come 50 per page; pass `nextAfter` as `after` for the next page.
Character and compounds lookups accept any track glyph (`学` resolves to 學,
reported as `canonicalKey`) and return 404 for unknown keys.
Korean search matches every listed Hanja sound (e.g. `적` for 籍). Japanese
search accepts either kana script and ignores reading markers. Use kana for
Japanese input. Mandarin search accepts tone
marks, tone numbers, or bare pinyin and matches across tones.
Use `/api/v1/characters?track=jp&level=N3` to list the first 100 entries for a
JLPT level, then pass `nextAfter` as `after` to fetch the next page. Use
`/api/v1/characters/學/compounds` to retrieve compounds with their source links.

The snapshot includes a versioned CJK graph in `graph`. Each
`glyphEdges` entry connects a canonical `characterKey` to a `glyph` used
in a specific `track` and identifies the repository seed file that supplies
that mapping. `sharedCompounds` groups compounds built from the same canonical
characters in two or more tracks, with each track's glyph, reading and level, so
you can compare cognates and spot false friends (the dictionary does not store
meanings for compounds). The character records, compound member keys and sentence
target keys provide the rest of the graph. Source terms remain listed in
`licenses` and `sources`. Use the archive from a release tag to match seed
paths to the corresponding revision.

`graph.soundRules` lists, for each Korean final consonant (`krCoda`), how often the
first Japanese on'yomi of the same character ends in each kana (`jpEndings`, with
`count` and `share`). It predicts a Japanese ending from a Korean reading by odds
alone. Top-level `generatedAt` is the commit time (or `SOURCE_DATE_EPOCH`), and
`contentHash` is a SHA-256 of the snapshot without `generatedAt`, so builds of one
commit compare equal. Deploys run the seed with `--prune`, which removes words and
unit members no longer in the seed JSON (members a learner completed are kept).

To propose a correction, open a pull request against the listed seed file
with a source link and explain which track and glyph the evidence supports.
See [the seed data format](../data/README.md) for validation rules.

Each GitHub release includes a versioned `hanja-trainer-cjk-dataset-<version>.tgz`.
Install a downloaded archive with `npm install ./hanja-trainer-cjk-dataset-<version>.tgz`
and import the snapshot from `@hanja-trainer/cjk-dataset/cjk-v1.json`.
The archive includes source attribution and the release changelog.

The [OpenAPI definition](openapi.yaml) is served at `/api/v1/openapi.yaml`.
Open `/embed/` on the same deployment to try three cards.
On a blog or dictionary page, load the module from a deployment that includes
this release and pass it a canonical character key. The public API and embed
module allow cross-origin requests. The hosted snippet will work after deployment.

```html
<script type="module" src="https://hanja.uiseoya.com/embed/hanja-card.js"></script>
<hanja-card key="學"></hanja-card>
```

### Dictionary MCP server

Set the Streamable HTTP server URL to `http://localhost:8787/mcp` for local
development. The hosted URL will be `https://hanja.uiseoya.com/mcp` after
deployment. The server provides reading lookup, attributed compounds, and
curriculum lists without a profile.

For offline stdio, install the downloaded dataset archive with npm and run
`npx --no-install hanja-dictionary-mcp`. The installed command reads the bundled
snapshot and handles all three tools locally. For a checkout, run `npm run build`
and set `HANJA_DATASET_PATH=dist/client/datasets/cjk-v1.json` before starting the
script. Set `HANJA_API_ORIGIN=http://localhost:8787` instead to query a local Worker.

```json
{
  "mcpServers": {
    "hanja-dictionary": {
      "command": "node",
      "args": ["/path/to/hanja-trainer/scripts/dictionary-mcp.mjs"],
      "env": { "HANJA_DATASET_PATH": "/path/to/cjk-v1.json" }
    }
  }
}
```

The server exposes `lookup_reading`, `compounds`, and `level_list` over stdio.
Results identify the snapshot or API URL. Compound entries retain their source URLs.
No account or local study history is required.

### Flashcards for Anki and Pleco

Generate the release files with `npm run export:flashcards`. In Anki, use
**File → Import** with the `cjk-v1-anki-*.txt` file for each track you want.
Each deck prompts with a track-qualified character and shows its reading and gloss.
If you imported an older unqualified deck, remove it before importing the new cards
to avoid keeping both versions.
In Pleco, import `cjk-v1-pleco.tsv` as a UTF-8 text flashcard file.
Keep `CJK-SOURCES.md` with the files when sharing them.
[Anki text import](https://docs.ankiweb.net/manual/importing/text-files) ·
[Pleco flashcard import](https://android.pleco.com/manual/240/flash.html)

On a character detail page, **글자·읽기 수정 제안** opens the source seed in
GitHub for a correction. See [the contribution guide](../CONTRIBUTING.md#glyph-and-reading-corrections).
