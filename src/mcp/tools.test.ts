import { describe, expect, it } from "vitest";
import { sqlReadOnly } from "./tools";

describe("sqlReadOnly (chặn ghi trên PROD)", () => {
  it("cho phép câu đọc", () => {
    for (const q of ["SELECT 1", "select * from t where a = 'x; delete'", "SHOW TABLES", "EXPLAIN SELECT 1", "WITH x AS (SELECT 1) SELECT * FROM x", "SELECT 1; SELECT 2", "select a #>> '{x}' from t", "PRAGMA table_info(t)", "-- note\nSELECT 1"]) {
      expect(sqlReadOnly(q), q).toBe(true);
    }
  });
  it("chặn câu ghi / lách", () => {
    for (const q of ["DELETE FROM t", "update t set a=1", "SELECT 1; DROP TABLE t", "select a #>> '{x}'; delete from t", "SELECT 1 /*!; DELETE FROM t */", "SELECT * INTO t2 FROM t", "select * from t into outfile '/tmp/x'", "SELECT * FROM t FOR UPDATE", "WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d", "PRAGMA journal_mode = WAL", "# c\nDELETE FROM t", "CALL p()", "TRUNCATE t"]) {
      expect(sqlReadOnly(q), q).toBe(false);
    }
  });
});
