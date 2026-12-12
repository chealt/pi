import { sqlStorage } from "../../harness-cloud/test/fakes.js";

/**
 * `ctx` of a SQLite-backed Durable Object, on harness-cloud's in-memory
 * `ctx.storage.sql` fake, with `transactionSync` and alarms. Pass `sql` to
 * reopen the same storage, as a new instance after an eviction.
 */
const durableObjectContext = ({ sql = sqlStorage(), alarm = { at: null } } = {}) => ({
  sql,
  alarm,
  blockConcurrencyWhile: (work) => work(),
  storage: {
    sql,
    transactionSync: (work) => {
      sql.exec("BEGIN");
      try {
        const result = work();
        sql.exec("COMMIT");
        return result;
      } catch (error) {
        sql.exec("ROLLBACK");
        throw error;
      }
    },
    getAlarm: async () => alarm.at,
    setAlarm: async (at) => {
      alarm.at = typeof at === "number" ? at : at.getTime();
    },
    deleteAlarm: async () => {
      alarm.at = null;
    },
  },
});

export { durableObjectContext };
