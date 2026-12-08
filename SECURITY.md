# Security

## Secrets

- **Do not commit secrets** — API tokens, personal access tokens (for example NocoDB `nc_pat_*`), OAuth refresh tokens, private keys, or live webhook URLs belong in environment variables or a secrets manager, not in git.
- **Use `.env.example` as a template only** — copy to `.env` locally; keep `.env` out of version control (see `gitignore` in the export root).
- **Rotate if exposed** — if a token ever appears in a commit, log, or exported bundle, revoke and rotate it immediately, including production credentials that may have been mirrored from a private repo.

## This showcase

- Exported workflows and docs use **placeholders** (`NOCODB_TOKEN_PLACEHOLDER`, `TABLE_*`, `DRIVE_FOLDER_EXAMPLE`, example credential ids) instead of real values.
- The sample **image dictionary** uses fictional brands only; do not replace sample assets with third-party trademarks or personal likenesses without rights clearance.
- Scrub and secret-gate tooling in the private export pipeline is meant to fail closed before publish; still review the public tree manually before pushing to GitHub.

## Reporting

If you discover a secret in a published showcase revision, open a private security advisory or contact the maintainer per repository policy; do not file a public issue with the secret text.