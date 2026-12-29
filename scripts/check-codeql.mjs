import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

// A successful scan can still produce high-severity alerts. Require both
// language analyses for this revision before evaluating open main alerts.
export function scanned(analyses, sha) {
  return ["javascript-typescript", "actions"].every((language) => {
    const latest = analyses.find(
      (a) =>
        a.commit_sha === sha &&
        a.ref === "refs/heads/main" &&
        a.tool.name === "CodeQL" &&
        a.category.split("/").includes("language:" + language),
    );
    return latest && !latest.error;
  });
}

export function requireClean(alerts) {
  if (
    alerts.some((a) =>
      ["high", "critical"].includes(a.rule.security_severity_level),
    )
  )
    throw Error(
      "Resolve high and critical code scanning alerts before publishing",
    );
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { GITHUB_REPOSITORY, GITHUB_SHA } = process.env;
  const base = "repos/" + GITHUB_REPOSITORY;
  function api(path, ...options) {
    return JSON.parse(
      execFileSync("gh", ["api", base + path, ...options], {
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
      }),
    );
  }
  const query = "?ref=refs/heads/main&per_page=100";
  for (let attempt = 0; ; attempt++) {
    const analyses = api(
      "/code-scanning/analyses" + query + "&tool_name=CodeQL",
    );
    if (scanned(analyses, GITHUB_SHA)) break;
    if (attempt >= 39)
      throw Error("Missing successful CodeQL analyses for this commit");
    await delay(15000);
  }
  requireClean(
    api(
      "/code-scanning/alerts" + query + "&state=open",
      "--paginate",
      "--slurp",
    ).flat(),
  );
  if (api("/git/ref/heads/main").object.sha !== GITHUB_SHA)
    throw Error("Main advanced during security checks");
}
