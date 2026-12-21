import type { Expression, Subquery } from "sql-ddl-kit-types";
import type { Stream } from "./stream.js";

type Tail = Pick<Subquery, "limit" | "offset" | "limitAll" | "fetch" | "locks">;

export function queryTail(
  s: Stream,
  pg: boolean,
  read: () => Expression,
  sorted: boolean,
): Tail {
  const { eat, need, is, fail, qualified, list } = s;
  const tail: Tail = {};
  function locks() {
    while (eat("FOR")) {
      const lock: NonNullable<Tail["locks"]>[number] = { strength: "UPDATE" };
      if (pg && eat("READ")) {
        need("ONLY");
        if (tail.locks) fail("Conflicting locking clauses");
        tail.locks = [{ strength: "READ ONLY" }];
        return;
      }
      if (pg && eat("NO")) {
        need("KEY");
        need("UPDATE");
        lock.strength = "NO KEY UPDATE";
      } else if (pg && eat("KEY")) {
        need("SHARE");
        lock.strength = "KEY SHARE";
      } else if (eat("SHARE")) lock.strength = "SHARE";
      else need("UPDATE");
      if (eat("OF")) lock.tables = list(qualified);
      if (eat("NOWAIT")) lock.wait = "NOWAIT";
      else if (eat("SKIP")) {
        need("LOCKED");
        lock.wait = "SKIP LOCKED";
      }
      (tail.locks ??= []).push(lock);
    }
    if (!pg && eat("LOCK")) {
      need("IN");
      need("SHARE");
      need("MODE");
      (tail.locks ??= []).push({ strength: "LOCK IN SHARE MODE" });
    }
  }
  function offset() {
    tail.offset = read();
    if (pg && !eat("ROW")) eat("ROWS");
  }
  function count() {
    const n = read();
    if (
      !pg &&
      n.kind !== "Parameter" &&
      n.kind !== "Reference" &&
      !(n.kind === "Literal" && /^\d+$/.test(n.text))
    )
      fail("Expected unsigned LIMIT count");
    return n;
  }
  if (pg) locks();
  if (pg && eat("OFFSET")) offset();
  if (eat("LIMIT")) {
    if (pg && eat("ALL")) tail.limitAll = true;
    else tail.limit = count();
    if (!pg && eat(",")) {
      tail.offset = tail.limit;
      tail.limit = count();
    }
  } else if (pg && eat("FETCH")) {
    if (!eat("FIRST")) need("NEXT");
    if (!is("ROW") && !is("ROWS")) tail.limit = read();
    if (!eat("ROW")) need("ROWS");
    if (eat("ONLY")) tail.fetch = "ONLY";
    else {
      need("WITH");
      need("TIES");
      if (!sorted) fail("WITH TIES requires ORDER BY");
      tail.fetch = "WITH TIES";
    }
  }
  if (!tail.offset && (pg || tail.limit) && eat("OFFSET")) {
    if (pg) offset();
    else tail.offset = count();
  }
  if (!tail.locks) locks();
  return tail;
}

export function tailSQL(
  q: Tail,
  expr: (e: Expression) => string,
  id: (name: string) => string,
) {
  let sql = "";
  if (q.limitAll) sql += " LIMIT ALL";
  else if (!q.fetch && q.limit) sql += " LIMIT " + expr(q.limit);
  if (q.offset) sql += " OFFSET " + expr(q.offset);
  if (q.fetch)
    sql +=
      " FETCH FIRST " +
      (q.limit ? expr(q.limit) + " " : "") +
      "ROWS " +
      q.fetch;
  for (const lock of q.locks ?? []) {
    sql +=
      (lock.strength === "LOCK IN SHARE MODE" ? " " : " FOR ") + lock.strength;
    if (lock.tables)
      sql += " OF " + lock.tables.map((t) => t.map(id).join(".")).join(", ");
    if (lock.wait) sql += " " + lock.wait;
  }
  return sql;
}
