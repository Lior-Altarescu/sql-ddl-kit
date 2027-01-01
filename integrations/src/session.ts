import { MyLiteDB, type Version } from "mylitedb";
export class Session {
  private versions = new Map<string, Version>();
  private dbs = new Map<string, MyLiteDB>();
  private get(id: string) {
    const db = this.dbs.get(id);
    if (!db) throw Error("Unknown database " + id);
    return db;
  }
  private add(id: string, version: Version, create: () => MyLiteDB) {
    if (this.dbs.has(id)) throw Error("Database already exists");
    if (this.dbs.size >= 8)
      throw Error("Limit of 8 databases. Close one first.");
    const db = create();
    this.dbs.set(id, db);
    this.versions.set(id, version);
    return { databaseId: id };
  }
  create(id: string, version: Version, sql = "") {
    return this.add(id, version, () => {
      const db = new MyLiteDB({ version });
      try {
        if (sql.trim()) db.exec(sql);
        return db;
      } catch (e) {
        db.close();
        throw e;
      }
    });
  }
  fork(source: string, id: string) {
    const db = this.get(source);
    return this.add(id, this.versions.get(source)!, () => db.fork());
  }
  execute(id: string, sql: string) {
    if (!sql.trim() || sql.length > 128000)
      throw Error("Expected 1–128000 SQL characters");
    const result = this.get(id).exec(sql);
    let left = 100;
    const results = result.slice(-20).map((r) => {
      if (!r.rows) return r;
      const rows = r.rows.slice(0, left);
      left -= rows.length;
      return {
        rows,
        rowCount: r.rows.length,
        truncated: rows.length !== r.rows.length,
      };
    });
    return {
      results,
      statementCount: result.length,
      truncated:
        result.length > 20 ||
        results.some((r) => "truncated" in r && r.truncated),
    };
  }
  reset(id: string) {
    const old = this.get(id);
    this.dbs.set(id, new MyLiteDB({ version: this.versions.get(id) }));
    old.close();
    return { databaseId: id, empty: true };
  }
  close(id: string) {
    this.get(id).close();
    this.dbs.delete(id);
    this.versions.delete(id);
    return { closed: id };
  }
  dispose() {
    for (const id of this.dbs.keys()) this.close(id);
  }
}
