# SQL migration review for GitHub Actions

The Docker action lives in the integrations directory. Use a Linux runner with Docker. It needs read-only checkout access and no database service. This example uses the local action after checking out this repository. In another repository use the action path Lior-Altarescu/sql-ddl-kit/integrations pinned to a reviewed commit SHA.

```yaml
name: Review migrations
on: pull_request
permissions:
  contents: read
jobs:
  review:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - uses: ./integrations
        id: review
        with:
          schema: integrations/test/action/current.sql
          migrations: integrations/test/action/pending
          dialect: mysql
          version: "8.4"
          fail-on: critical
          replay: "true"
```

## Choose a review mode

- **Migrations** — supply the complete current schema and only the pending DDL. Provide one file or a flat directory of .sql files sorted by filename. Use zero-padded numbers. The action checks the supplied files on every run. It does not infer applied migrations from Git history. Keep previous migrations out of this directory.
- **Snapshots** — replace migrations with desired pointing at the complete proposed .sql file. Omit replay. Annotations for a snapshot comparison refer to the file as a whole. Intermediate changes are unavailable.
- **Target** — mysql 8.4 (default), 9.7, 26.7 or 26.10. For postgresql choose 18 (default) or 19. Quote versions. Optional replay applies the baseline and pending scripts inside a disposable MyLiteDB database for MySQL only. Use DDL fixtures without secrets or production data.

## Policy and reporting

The default critical threshold blocks destructive changes. Set fail-on to low, medium, high, critical or never. Invalid input, incomplete validation and unsupported changes requiring manual review still fail. Step summaries show per-statement changes and reasons including locking and rewrite risks where the library supplies them. Source annotations point to the statement start, with line 1 as fallback. Review generated SQL manually. Replaying the final diff can lose intermediate behavior.

Outputs are risk (none through critical), changes (logical changes, not statement count), blocked and sql (JSON-encoded net SQL). On invalid input outputs may be absent. Treat SQL and summaries as untrusted PR content. Never interpolate them into a shell script. Use pull_request with no secrets and keep the action itself pinned outside untrusted code for enforced reviews.

Only workspace-relative regular .sql files are accepted. No symlinks. Limits are 128,000 bytes total, 100 files and 100 statements per migration file. No comments are posted. To test locally run npm ci --ignore-scripts and npm test inside integrations, then build the Dockerfile or run the included PR workflow.
