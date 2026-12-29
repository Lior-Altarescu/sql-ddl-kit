import assert from "node:assert/strict";

// npm audit signatures verifies signatures. Also bind the attested build
// inputs to this release, including the repository after its migration.
export function verifySource(data, name, version, digest, sha) {
  const attestation = data.attestations.find(
    (entry) => entry.predicateType === "https://slsa.dev/provenance/v1",
  );
  assert.ok(attestation, "Missing npm build provenance");
  const statement = JSON.parse(
    Buffer.from(attestation.bundle.dsseEnvelope.payload, "base64").toString(
      "utf8",
    ),
  );
  const build = statement.predicate.buildDefinition;
  const repo = "https://github.com/Lior-Altarescu/sql-ddl-kit";
  const suffix = name.slice("sql-ddl-kit".length);
  const workflow = build.externalParameters.workflow;
  assert.equal(workflow.repository, repo);
  assert.equal(workflow.ref, "refs/heads/main");
  assert.equal(workflow.path, ".github/workflows/publish" + suffix + ".yml");
  assert.match(sha, /^[a-f0-9]{40}$/);
  assert.ok(
    build.resolvedDependencies.some(
      (dep) =>
        dep.uri === "git+" + repo + "@refs/heads/main" &&
        dep.digest.gitCommit === sha,
    ),
    "Unexpected release revision",
  );
  assert.ok(
    statement.subject.some(
      (item) =>
        item.name === "pkg:npm/" + name + "@" + version &&
        item.digest.sha512 === digest,
    ),
    "Unexpected release archive",
  );
}
