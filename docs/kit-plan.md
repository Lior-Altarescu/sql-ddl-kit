# One configured DDLKit instance

1. Move shared config, syntax tree, schema and diagnostic contracts into a declaration-only package.
2. Keep current exports and add database configuration aliases.
3. Configure one DDLKit instance with an immutable copy of database settings.
4. Register optional capabilities with typed plugins and reject collisions.
5. Reuse prepared schema models in validation and preserve the original SQL for replay.
6. Adapt JSON Schema generation to SQL and prepared schemas.
7. Adapt diff planning to both inputs and independently verify generated SQL.
8. Preserve functional entry points, TypeScript consumers and package boundaries.
9. Exercise both dialects, benchmark reuse and check local package installations.
10. Recheck database compatibility and document remaining limits before publication.

## Release order

Publish types first, then core, then either plugin. Each plugin depends on core. Core has no imports from plugins. Releases remain separate from these local checks.
