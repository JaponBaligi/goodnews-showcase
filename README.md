# GoodNews Showcase

> **Portfolio showcase — not a turnkey production deployment**

This repository demonstrates an automated short-form news video pipeline: ingest and scrape sources, rank and shortlist stories, route candidates through human approval, then run the content agent to produce script, voice, visuals, and final video—with human-in-the-loop (HITL) checkpoints along the way. It is a portfolio artifact illustrating workflow design and integration patterns, not a drop-in product you can self-host without substantial customization.

## Stack

- **n8n** — workflow orchestration (scrape, rank, approval, content agent, dictionary grower)
- **NocoDB** — structured tables for news, create queue, dumps, platforms
- **Docker** — containerized n8n and companion services
- **Image dictionary** — manifest-driven visual asset matching for segments
- **ASR / TTS helpers** — alignment and voice generation around scripted narration

## Pipeline overview

```mermaid
flowchart LR
  scrape[NewScraper] --> rank[rank-contents]
  rank --> approve[content-approval]
  approve --> agent[content-agent]
  agent --> dict[dict-grower]
```

## Workflow map

| Workflow | Role |
| --- | --- |
| `NewScraper` | Fetch and normalize content from configured sources into NocoDB |
| `rank-contents` | Score and shortlist candidates for editorial review |
| `content-approval` | Human gate: approve, reject, or defer items before production |
| `content-agent` | Script, ASR alignment, visual segmentation, dictionary match, Telegram HITL, render and upload |
| `dict-grower` | Propose and register new dictionary entries from unmatched visuals |

NocoDB link workflows under `nocodb/workflows/` connect tables (for example platform linking and news-to-create routing).

## Placeholder identifiers

Exported workflows and configs use synthetic placeholders instead of private IDs or tokens. When adapting this showcase, replace them with your own values:

| Placeholder | Typical use |
| --- | --- |
| `TABLE_CREATE` | NocoDB table for the create / production queue |
| `TABLE_NEWS` | NocoDB table for ingested news rows |
| `TABLE_DUMP` | NocoDB table for debug or dump records |
| `TABLE_PLATFORMS` | NocoDB table for publishing platforms |
| `DRIVE_FOLDER_EXAMPLE` | Google Drive folder id for outputs |
| `NOCODB_TOKEN_PLACEHOLDER` | API token reference (use env vars in real deployments) |

## Sample image dictionary

The bundled `image_dictionary/` directory is **synthetic**: it uses **fictional brands only** (for example Acme Gadgets, Northwind FC, Ada Example) with placeholder PNG tiles. It illustrates manifest structure and matching—not a licensed media pack or production asset library.

## Configuration

Copy and edit the example environment files before running anything against real infrastructure:

- `n8n/.env.example`
- `nocodb/.env.example`

This project does **not** document or guarantee full self-host support, production hardening, or operational runbooks. Expect to wire credentials, hosts, table schemas, and platform-specific settings yourself.

## Further reading

- [ARCHITECTURE.md](./ARCHITECTURE.md) — pipeline stages and repo layout
- [SECURITY.md](./SECURITY.md) — secrets and placeholders
- [LICENSE](./LICENSE) — MIT