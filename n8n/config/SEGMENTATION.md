# Visual Segmentation Specification

Contract for turning a narrated news script into a timed sequence of on-screen visuals,
for any topic and any channel. Consumed by the Content Agent workflow
(`Build Planner User Prompt` → `Plan Visual Segments` → `Parse Visual Segments` →
`Expand Visual Segments`).

Two design constraints govern everything below.

**Topic knowledge lives in data, never in code.** Adding a channel must be a JSON edit,
not a code edit. No story, person, club, company, or product is named anywhere in this
document, in any Code node, or in the planner prompt. Entity-specific facts belong in
`image_dictionary/manifest.json`; per-channel parameters belong in `categories.json`.
This is checkable: grep the Code nodes and the prompt for proper nouns, and any hit is
a bug.

**Selection and pacing are separate passes.** Classification, candidate generation,
scoring, and budget decide *what* appears. Pacing decides *when*, and runs last, only on
what survived. No stage may delete an asset as a side effect of timing repair.

---

## 1. Vocabulary

| Term | Meaning |
|---|---|
| **Segment** | One showable unit of narration. Not a sentence — a sentence may hold several. |
| **Class** | What kind of claim a segment makes. A segment may carry several classes at once. |
| **Candidate** | One proposed asset for one class of one segment. |
| **Asset class** | The visual form: `PHOTO`, `LOGO`, `CHART`, `MAP`, `MOCKUP`. |
| **Tier** | The sourcing backend: `dictionary`, `wikimedia`, `stock`, `hitl`. |
| **Pool** | A dedup namespace. `PHOTO` and `CHART` are separate pools. |
| **Beat** | A selected asset bound to a `[start, end)` time range after pacing. |
| **Story type** | `NEWS`, `LIST`, `TUTORIAL`, … — drives budget, not classification. |
| **Vertical** | A channel configuration supplying lexicon and fallbacks only. |

Asset class and tier are **orthogonal**. A `LOGO` may come from `dictionary` or
`wikimedia`; a `PHOTO` from `wikimedia`, `stock`, or `hitl`. Earlier revisions of this
spec conflated the two; they must stay separate axes.

A beat's job is the **mute test**: with audio off, the image alone should identify what
the sentence is about.

---

## 2. Stage ownership

| Stage | Owns | Must not |
|---|---|---|
| `Resolve Category` | Load vertical config, resolve aliases | Hold fallback queries inline |
| `Correct ASR Names` | Entity spelling repair against the story's own text | Story-specific patches |
| `Build Planner User Prompt` | Assemble story context + these rules | Encode per-story beat maps |
| `Plan Visual Segments` (LLM) | Stages 1–7 below: safety, classify, relations, modifiers, candidates | Own budget or timing |
| `Parse Visual Segments` | Stages 8–13: consolidation, dedup, scoring, budget, diversity, pacing | Re-plan the story, invent claims |
| `Expand Visual Segments` | Fan out one item per beat | Change beat boundaries |

**Single source of truth:** `n8n/config/categories.json`. No node may inline a second
copy of vertical data.

---

## 3. Pipeline order

The order is normative. Stages must run exactly as listed, because several stages are
only correct given the guarantees of the ones before them.

1. **Safety gate** — harm/abuse screen.
2. **Classification** — multi-class, per segment.
3. **Relation layer** — subject, object, verb type, superlative, conflict/collaboration.
4. **Modifiers** — historical superlative, hypothetical, caveat, memorial.
5. **Candidate generation** — one candidate per class, no elimination.
6. **Consolidation** — merge candidates sharing `entity + event + subtype`.
7. **Dedup** — per pool, pools independent.
8. **Scoring** — evidentiary priority.
9. **Budget** — limits by story type.
10. **Diversity** — consecutive-repetition penalty and reselection.
11. **Pacing** — spacing and timing of survivors only.
12. **Coverage** — close gaps by extension.
13. **Reporting** — per-segment outcome with reasons.

---

## 4. Safety gate

Runs first. Overrides every other rule in this document, including memorial (§7.4).

If a segment describes harm, abuse, violence against a person, self-harm, or sexual
content involving a minor: emit **no asset** for that segment and mark it
`SAFETY_BLOCKED`. Do not substitute a euphemistic or contextual image. The narration
still plays; the preceding asset extends over it per §12.

Safety blocking is never a budget decision and is never scored. It is not appealable by
any later stage.

---

## 5. Classification

A segment may carry **multiple classes simultaneously**. This is the point of the pass —
"the company's shares fell 12 percent" is both `ENTITY` and `DATA`, and both are
showable. Forcing a single class silently discards one.

Closed class set:

| Class | The segment makes a claim about | Typical asset class |
|---|---|---|
| `ENTITY` | A named subject. Requires a subtype. | `LOGO`, `PHOTO`, `MAP` |
| `DATA` | A number, trend, comparison, or measurement | `CHART` |
| `ATTRIBUTION` | Who reported or announced it | `LOGO` for outlets; `PHOTO` for named people |
| `SCENE` | A concrete action or setting with no named subject | `PHOTO` |
| `CONTEXTUAL` | Fallback when no other class applies | `PHOTO` |

`ENTITY` subtypes: `PERSON`, `ORG`, `PRODUCT`, `PLACE`, `ARTIFACT`.

Rules:

1. Read TITLE and SUMMARY first — they define what the story *is about*. The spoken
   script and transcript are secondary; the transcript supplies timing only.
2. Assign every applicable class. Do not rank or choose between them here.
3. If no class applies, assign `CONTEXTUAL`. Never leave a segment unclassified.
4. There is no `ABSTRACT` class. A segment that seems abstract (risk, strategy,
   innovation, collaboration) is reduced to whichever class is nearest the spoken
   object. If no reduction exists, it is `CONTEXTUAL`.
5. **Split compounds.** A sentence naming two subjects (`X and Y`, comma lists,
   `as well as`) yields two segments. Never let one asset stand for two named subjects.
6. **Do not split modifiers.** An adjective, subordinate clause, or restatement of the
   same subject is not a second segment.
7. Repeated mention of the same subject is a new segment only if separated by at least
   one intervening segment.
8. Segment count is whatever the story yields. No target, no maximum.
9. **ORG vs PLACE.** A named organisation is `ORG`/`LOGO` unless the spoken claim is
   about a location as the object: a named site, launch site, building, campus, factory,
   store, stadium, or a physical event at that site (fire, flood, protest, launch from).
   Headquarters or campus photos must not stand in for a corporate decision, product
   launch, or statement. When the claim *is* the site, emit `PLACE` only — do not also
   emit `ORG`/`LOGO` for that segment.
10. **Incidental geography is not MAP.** A city, state, or country named as where a
    product or company operates is a setting, not a map beat. Emit MAP only when the
    mute-test object is geography itself (route, border, launch site, facility
    location). Do not ask HITL for a region map on a non-map story.
11. **Process / role nouns are not PLACE or SCENE.** Unnamed institutional roles used as
    a process gate ("regulators", "authorities", "officials", "lawmakers" approve /
    review / clear a deal) fail the mute test as buildings or hearings. Do not invent
    anonymous government / regulator / hearing visuals for those clauses. Keep the
    visual on the named claim subjects; mark the clause `HYPOTHETICAL` when conditional;
    do not split it into a filler `SCENE` beat. A *named* regulator or agency with a
    claim about that body (blocks, approves, investigates, fines) is `ORG`/`LOGO` of
    that named body — not a generic building.
12. **Attribution person vs outlet.** A named outlet, newsroom, wire, or publication
    that reported the story is `ATTRIBUTION`/`LOGO`. A named person who reported,
    wrote, or announced it (journalist, reporter, correspondent, author, editor named
    by personal name) is `ENTITY`/`PERSON`/`PHOTO`. Never emit `LOGO` for a personal
    name. Use that person's outlet logo only when the spoken claim is about the outlet
    as an organisation, not the person.
13. **Named person's identity document is not the visual.** When the spoken claim is
    that a named person's driver's license, passport, ID card, medical card, or similar
    personal credential was leaked, stolen, scanned, or exposed, the mute-test object is
    that **person** (`ENTITY`/`PERSON`/`PHOTO`). Do not emit `SCENE`, `ARTIFACT`, or
    `CONTEXTUAL` asking for that person's actual document, and do not ask HITL for
    "[Name] license" / "[Name] passport". Never depict a real personal ID of a named
    living person as the SHOW.
14. **Abstract document laundry lists are not mute-test beats.** A spoken list of
    unlabeled document types (medical cards, employment records, residence cards,
    invoices, statements) without a named holder fails the mute test as separate
    scenes. Do not invent one `SCENE`/`CONTEXTUAL` beat per noun. Keep the visual on
    named subjects in the sentence (reporter, victim, platform) or omit those nouns as
    their own segments. Non-identity filler never escalates to HITL — it uses vertical
    fallback imagery only.
15. **Anchor-clause mute test.** The visual must identify the claim at the segment
    anchor, not a later clause that only shares the spoken window. A following sentence
    about the buyer's league form must not steal a beat whose anchor is the sale / fee /
    record outgoing transfer.
16. **Transfer economics ≠ buyer squad SCENE.** "Record outgoing transfer", "biggest
    sale", "fee", or the selling club's sale of a named player is `ENTITY` of that
    player (`PHOTO`) or the selling club (`LOGO`) when framed as the club's record.
    Do not emit `SCENE`/`CONTEXTUAL` of the buying club's players, team, match, or
    squad for that clause.
17. **Sport transfer news — team → LOGO; explicit squad → wiki then HITL.** On a
    transfer / signing / fee story: a club named as the topic (buyer, seller, league
    position, "the club") is `ENTITY`/`ORG`/`LOGO`, not a players/match SCENE. Emit
    squad/group `PHOTO` only when the anchor claim is specifically about players,
    squad, lineup, or matchday appearance. That squad beat is identity-resolved
    (Wikimedia/Wikipedia first, then HITL), never silent ambient omit.
18. **Obscure wiki / forum / message-board as setting is not an ORG crest.** When the
    spoken claim is that messages or posts appeared on a named wiki, forum, or similar
    site that is not a widely branded publisher, do not emit `ENTITY`/`ORG`/`LOGO` of
    that site and do not escalate that crest to HITL. Prefer `SCENE` of the site / posts,
    or `LOGO` of the well-known org the claim is about. Wikimedia must not bind a
    same-acronym historical badge from an unrelated entity.
19. **Product SHOW specificity blocks parent pins.** A more-specific product claim
    (foldable phone, Mac mini, Watch Ultra) must not resolve to the parent product or
    brand crest (plain iPhone, plain Mac, Apple logo) via dictionary substring match.
20. **Brand/logo assets must be crests.** Wikimedia/dictionary hits for `LOGO` /
    `brand` must be logo/crest/wordmark files — not crowd photos, tournament patrons,
    HQ towers, or same-country unrelated org logos (geo tokens alone do not bind).
21. **Filing / court-document ambient is not catchall.** Chapter 11 / petition /
    bankruptcy / legal-paper beats omit when no concrete document pin exists — never
    athlete silhouette or studio catchall.

---

## 6. Relation layer

Classification says *what*; relations say *who does what to whom*. Without this, split
compounds are timed correctly but visually meaningless — two logos in sequence with no
indication of which party acted.

Determine per segment:

- **Subject** and **object** — which entity acts, which is acted upon.
- **Verb type** — acquisition, appointment, launch, ruling, defeat, statement, filing.
- **Superlative** — is this framed as first/biggest/fastest/record.
- **Valence** — `CONFLICT` (dispute, defeat, sanction, rivalry) or `COLLABORATION`
  (deal, partnership, merger, signing).

Consequences:

- Subject leads. When both parties are showable, the subject's asset precedes the
  object's.
- `CONFLICT` between two entities may resolve to a single split/versus composition
  rather than two sequential assets. `COLLABORATION` may resolve to a joint asset.
- Superlative is an input to §7.1, not a visual by itself.

---

## 7. Modifiers

Applied after relations, before candidate generation. Modifiers add or constrain
candidates; they never delete a segment.

### 7.1 Historical superlative

A segment framed as a record, a first, or a longest-since generates an **additional
`CHART` candidate** alongside its entity candidate. The chart carries the historical
comparison; the entity asset carries identity. Both compete on score.

### 7.2 Hypothetical

A segment in conditional, rumoured, projected, or proposed mood must not be presented as
fact. Its candidate is **weakened**: prefer `MOCKUP`, or an asset of the **named**
subject of the clause that does not depict the hypothetical state as having occurred.
Do not invent a generic process setting (government building, regulatory office,
hearing room, boardroom) solely because approval or review is conditional.

A `MOCKUP` must be visually distinguishable from documentary footage — non-photoreal
rendering, or an explicit on-screen marker. A photoreal mockup of an unannounced product
or unconfirmed event is a fabrication and is forbidden.

### 7.3 Caveat

A segment carrying a hedge, correction, denial, or disputed status is flagged
`CAVEAT`. It keeps its asset but must not receive a superlative chart (§7.1) and must not
resolve to a triumphal or celebratory scene.

### 7.4 Memorial

A segment reporting a death or tribute resolves to **one simple `PHOTO`** of the subject.

- Exempt from budget (§10).
- Subject to pacing (§11).
- Overrides diversity (§11) and scoring (§9).
- Overridden only by the safety gate (§4).
- No chart, no montage, no logo substitution, no stock crowd.

---

## 8. Candidate generation and consolidation

### 8.1 Generation

Each class of each segment generates **its own candidate**, independently. No early
elimination: a candidate is never suppressed because another candidate for the same
segment looks stronger. Ranking happens once, in scoring.

Tier order by class and subtype:

| Class / subtype | Tier order |
|---|---|
| `ENTITY`/`ORG`, outlet `ATTRIBUTION` | `dictionary` → `wikimedia` → `hitl` |
| `ENTITY`/`PRODUCT` | `dictionary` → `wikimedia` → `stock` |
| `ENTITY`/`PERSON` | `dictionary` → `wikimedia` → `hitl` |
| `ENTITY`/`PLACE` | `wikimedia` → `stock` |
| `ENTITY`/`ARTIFACT`, `SCENE`, `CONTEXTUAL` | `stock` → `dictionary` |
| `DATA` | generated `CHART` from the spoken figures |

Rules:

- **Dictionary first for identity.** If the manifest holds the asset, it wins. Never
  promote a dictionary hit to `wikimedia` because a query contains a capitalised word.
- **Identity claims never degrade to stock.** `ENTITY`/`PERSON`, `ENTITY`/`ORG`,
  `ENTITY`/`PRODUCT`, and `ATTRIBUTION` escalate to `hitl` when no tier resolves them.
  A generic stock image in an identity slot is a failure, not a fallback.
- **Non-identity claims never escalate to `hitl`.** They fall through to the vertical's
  `pad_query`, then `ultimate_query`.
- **No sibling substitution.** A different product from the same brand, a different
  person from the same organisation, or a headquarters photo standing in for a corporate
  decision are all wrong. Escalate instead. When the spoken claim *is* the physical site,
  `ENTITY`/`PLACE` is the correct class and Wikimedia must source that place, not the
  organisation mark.

### 8.2 Consolidation

Merge candidates whose `entity + event + subtype` key is identical. All three components
are required: the same entity in two different events stays two candidates, and the same
entity as `LOGO` and as `PHOTO` stays two candidates.

Consolidation merges candidates, never segments. A merged candidate inherits the union of
the source segments' spans.

---

## 9. Dedup and scoring

### 9.1 Dedup pools

Dedup runs **per pool**. `PHOTO` and `CHART` are separate pools; `LOGO`, `MAP`, and
`MOCKUP` are their own pools. A photo of a subject does not eliminate a chart about the
same subject, and vice versa.

Within a pool, a repeat is permitted when the narration genuinely returns to that subject
as the claim, up to `reuse.max_per_visual`. Consecutive identical assets merge into one
beat rather than cutting between them.

### 9.2 Scoring

Every surviving candidate receives an **evidentiary priority** score before any budget is
applied. Scoring ranks; it does not delete.

Ranking inputs, strongest first:

1. Identity specificity — a named subject's own asset outranks any stand-in.
2. Tier confidence — `dictionary` outranks `wikimedia` outranks `stock`.
3. Claim centrality — a claim from TITLE/SUMMARY outranks one from the script tail.
4. Relation role — subject outranks object (§6).
5. Asset class fit — the class's typical asset (§5) outranks an atypical one.

Memorial candidates (§7.4) bypass scoring.

---

## 10. Budget

Budget applies after scoring, by story type. It is the **only** stage permitted to reject
a candidate for reasons of quantity.

- `NEWS` — density follows claim count; no fixed cap.
- `LIST` — one asset per list item, plus one for the frame.
- `TUTORIAL` — one asset per step; steps may share a continuing asset.

Rules:

- Rejections are recorded as `BUDGET_REJECTED` (§13), never dropped silently.
- Memorial candidates are exempt.
- Safety blocks are not budget decisions and never appear here.
- Story type is resolved per story, not per channel. A channel may produce all three.

---

## 11. Diversity and pacing

### 11.1 Diversity

If the same **asset class** appears 3 or more times consecutively, apply a penalty and
reselect from the next-best candidate for the affected segments. Measured on the asset
class sequence, so three consecutive `PHOTO` beats trigger it even when they come from
different dedup pools.

Reselection re-enters budget (§10). It must not produce a fourth consecutive instance.

Memorial beats are exempt.

### 11.2 Pacing

Pacing runs **last**, on selected assets only.

- Spacing is measured in **words**, not seconds, so it is invariant to speech rate.
  Consecutive assets must be at least `pacing.min_word_gap` words apart.
- A word gap is not a duration. An asset must also hold for at least
  `pacing.min_beat_seconds`, or it registers as a flash rather than an image. Execution
  9928 put a correctly chosen club crest on exactly the right word for 0.74s; being
  right for less than a second is indistinguishable from being wrong.
- Each asset anchors to the **first word** that names its subject, snapped to the nearest
  word boundary within `timing.snap_window`. Word timings come from the ASR
  (`words[]`, already produced with `word_timestamps=True`).
- Sentence-edge snapping is a fallback, used only when the subject word cannot be located.
- An asset starts at its anchor and ends where the next asset starts.

**An asset must stay on the words that justify it.** Displacement is capped at
`pacing.max_drift_seconds`, which is below the threshold of perception. If two assets
cannot both satisfy `min_word_gap` within that cap, the lower-scoring one is dropped as
`BUDGET_REJECTED` / `pacing_crowded`, recorded as such. Placement is decided highest
score first, so drops fall on the weakest claims rather than the latest ones.

Fewer assets on the right words beat every asset on the wrong ones. Execution 9926
demonstrated the alternative: pacing displaced each crowded beat forward and then
measured the next beat from that displaced position, so error accumulated down the
timeline. Nine entities named across thirteen seconds drifted progressively until a
portrait appeared four seconds late, on a different entity's name. Any pacing rule that
shifts a beat and then treats the shifted position as the new baseline will reproduce it.

An earlier defect in the same stage, now removed: `deOverlap()` inflated short beats to a
minimum, clipped them back to the next beat's start, then filtered out anything under
0.35s — so the second half of a split compound vanished with no record.

---

## 12. Coverage invariants

Assert on the final beat list; do not assume.

1. `beats[0].start ≤ 0.05`
2. `beats[last].end ≥ duration`
3. `beats[i].end == beats[i+1].start` for all `i` — no gaps, no overlaps
4. `beats` sorted, `segment_index` dense from 0
5. Every asset reference resolves
6. Selected count equals candidate count minus recorded `SAFETY_BLOCKED`,
   `NO_ELIGIBILITY`, and `BUDGET_REJECTED`

Gaps are closed by **extending the preceding beat**, never by inserting filler and never
by stretching a beat across a `SAFETY_BLOCKED` span with a euphemistic image. Extending
the preceding asset over a blocked span is the intended behaviour.

---

## 13. Outcome reporting

Every segment ends in exactly one outcome, recorded per run:

| Outcome | Meaning |
|---|---|
| `SELECTED` | Asset chosen and timed |
| `SAFETY_BLOCKED` | §4 — no asset, not appealable |
| `NO_ELIGIBILITY` | No candidate resolved in any tier |
| `BUDGET_REJECTED` | Candidate existed and scored, rejected by §10 or §11.2 |
| `HITL_PENDING` | Identity claim escalated, awaiting Telegram response |

`NO_ELIGIBILITY` and `BUDGET_REJECTED` must stay distinguishable. They demand opposite
fixes: the first means sourcing failed and needs a dictionary entry or better query; the
second means the story had more showable claims than the format allows.

Additional per-run report contents: segment count, class distribution, per-beat asset
class and tier, consolidation merges, diversity reselections, and pacing moves.

If the planner returns unparseable JSON, that is an **error**, not a fallback. Fail the
run visibly. The current silent path — regex-extracting capitalised words from the title
and chunking them evenly — produces a well-formed but meaningless timeline
indistinguishable from a bad plan. `plan_fallback` must be consumed by a branch, not
merely set.

---

## 14. Query craft

Per candidate, exactly three queries: primary, secondary, fallback.

- `queries[0]` is the claim object itself — the thing the sentence is about.
- Maximum four words. Visible nouns only.
- Banned as a lone query: any word naming a concept rather than a thing
  (`announcement`, `collaboration`, `controversy`, `statement`, `technology`,
  `innovation`, `algorithm`, `strategy`). Banned regardless of vertical.
- Never turn a metaphor, idiom, or quoted phrase into a query.
- Disambiguate names that collide across domains by appending the domain noun.
- Scene types (newsroom, laboratory, stadium, boardroom, government building,
  regulatory office, hearing) are valid when the claim *is* that scene or place, and
  filler when it is only a process gate or setting. Never use them as the SHOW for
  "if regulators approve" style clauses. The distinction is the class, not a global ban.

---

## 15. Vertical configuration contract

The only per-topic surface. Everything above is shared by all channels.

```jsonc
{
  "schema_version": 2,
  "default_category_id": "goodnews_technews",
  "defaults": {
    "timing": { "snap_window": 0.12, "merge_gap": 1.5 },
    "pacing": { "min_word_gap": 3, "max_drift_seconds": 0.35, "min_beat_seconds": 1.2 },
    "reuse": { "max_per_visual": 3 },
    "budget": {
      "NEWS": { "per_claim": true },
      "LIST": { "per_item": 1, "frame": 1 },
      "TUTORIAL": { "per_step": 1 }
    },
    "diversity": { "max_consecutive_same_class": 2 }
  },
  "categories": {
    "<category_id>": {
      "vertical": "<short name>",
      "platform_name": "<nocodb Platforms.Name>",
      "legacy_aliases": ["<older ids>"],
      "drive": { "qa_folder_id": "<google drive folder>" },

      // Lexicon biases classification only. Noun classes, never entity names,
      // never used as search queries.
      "lexicon": {
        "org_nouns": [],
        "product_nouns": [],
        "person_roles": [],
        "place_nouns": []
      },

      // Terminal fallbacks for non-identity claims only. Must name a concrete
      // visible object or scene.
      "fallback": { "pad_query": "", "ultimate_query": "" },

      // Optional overrides; omit to inherit defaults.
      "timing": {},
      "pacing": {},
      "budget": {}
    }
  }
}
```

---

## 16. Implementation status

The spec is complete; the pipeline is not. Current gaps, all visible in the run report
rather than silent:

| Item | Status |
|---|---|
| Safety gate, classification, relations, modifiers | Planner prompt, live |
| Consolidation, dedup pools, scoring, budget, diversity | `parse-visual-segments.js`, live |
| Word-anchored pacing, coverage invariants, reporting | `parse-visual-segments.js`, live |
| `PHOTO`, `LOGO`, `MAP` sourcing | Live via dictionary / wikimedia / HITL |
| `CHART` (§5 `DATA`) | **No generator.** The prompt no longer emits it: `DATA` routes to a `PHOTO` of the subject the figure concerns. The allocator still rejects it defensively as `NO_ELIGIBILITY` / `unsupported_asset_class` |
| `MOCKUP` (§7.2 hypothetical) | **No generator.** Same treatment as `CHART`; hypotheticals route to a `PHOTO` that does not depict the state as having happened |
| Story type detection | Planner infers it; no NocoDB field yet |

`CHART` is the larger gap: `DATA` is a first-class class in §5, and every `DATA` segment
currently reports as ineligible. `n8n/Dockerfile.rsvg-helper` already renders SVG, which
is the likely enabler.

Node sources live in `n8n/nodes/` and are injected into the workflow JSON by
`agent-notes/build-nodes.js`. Do not hand-edit the copies inside `content-agent.json`.
Checks: `agent-notes/test-allocator.js`, `agent-notes/verify-config-source.js`,
`agent-notes/verify-plan-contract.js`.

---

## 17. Adding a channel

1. Add a `categories.<id>` block to `n8n/config/categories.json`.
2. Add the matching row to NocoDB `Platforms` (`Name`, `folderId`, `Avatar_Name`,
   `Voice_ID`, `speaker_id`).
3. Create the Drive QA folder and set `drive.qa_folder_id`.
4. Add channel art under `channel_imgs/<id>/`.
5. Seed any channel-specific logos into `image_dictionary/manifest.json`.

No workflow node is edited. If a step here requires touching a Code node, the
single-source-of-truth rule in §2 has been violated.

**Currently unwired:** `channel_imgs/` holds `goodnews_beauty` and `goodnews_style`, but
`categories.json`, the `Resolve Category` node, and NocoDB `Platforms` (3 rows) know only
game, sport, and tech. Those two channels silently resolve to the tech defaults today.
