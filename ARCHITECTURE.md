# Architecture

GoodNews Showcase models a linear editorial and production pipeline implemented primarily as n8n workflows, with NocoDB as the system of record and Docker for local or staged execution. The sections below follow data and control flow in execution order.

## 1. Scrape sources

The **NewScraper** workflow pulls from configured feeds or APIs, normalizes fields, and writes rows into NocoDB (news and related tables). Source lists, category rules, and segmentation hints live under `n8n/config/` (for example categories, planner prompts, segmentation notes).

## 2. Rank and shortlist

**rank-contents** reads candidate items, applies scoring or ranking logic, and surfaces a shortlist for humans. Rank thresholds and metadata are workflow- and config-driven rather than hardcoded in application code.

## 3. Human approval

**content-approval** is the editorial gate: reviewers accept, reject, or defer items before expensive media work runs. Approved rows become inputs to the content agent; rejected rows stop or recycle per your table design.

## 4. Content agent (production)

**content-agent** is the largest stage. In order of concern:

1. **Script** — planner prompts and user prompt builders (`n8n/config/`, mirrored logic in `n8n/nodes/`) produce narration and structure.
2. **ASR alignment** — speech or timing alignment against the script (helper scripts and workflow branches).
3. **Visual segmentation** — split the story into visual beats for image lookup.
4. **Dictionary match** — resolve segments to entries in `image_dictionary/manifest.json` (synthetic sample in this showcase).
5. **Telegram HITL** — optional human confirmation for images, copy, or publish decisions.
6. **Render and upload** — assemble audio, visuals, and video; upload to configured storage (placeholder folder ids in export).

Custom workflow logic is split between exported workflow JSON under `n8n/workflows/` and reusable JavaScript in `n8n/nodes/` (parse segments, build prompts, resolve identities, and similar steps).

## 5. Dictionary grower

**dict-grower** handles gaps: when segmentation finds no suitable asset, the grower workflow proposes new dictionary keys, fetches or registers placeholders, and updates the manifest—subject to your approval policies in production.

## Repository layout (showcase)

| Path | Purpose |
| --- | --- |
| `n8n/workflows/` | Exported workflow definitions |
| `n8n/nodes/` | Code node sources mirrored from the private pipeline |
| `n8n/config/` | Prompts, categories, segmentation documentation |
| `n8n/docker-compose.yml`, `Dockerfile*` | Container entrypoints |
| `n8n/server.py`, `n8n/server_piper.py` | Optional TTS/ASR sidecars |
| `nocodb/workflows/` | Table-link automation |
| `image_dictionary/` | Synthetic sample manifest and images |

## Design notes

- **Portfolio scope** — IDs, hosts, and tokens in this tree are scrubbed or placeholder. Wiring a real deployment is intentional engineering work.
- **Config vs. code** — Prefer `n8n/config/` and workflow parameters for editorial change; reserve `n8n/nodes/` for logic that is awkward to express in pure n8n UI.
- **Failure modes** — Production deployments should add monitoring, retries, and secret rotation; this showcase omits those for clarity.