import { readWithSchema } from "./bootstrap";
import { getAppContext } from "@forge/api";
import { InstallationStore } from "./installation-store";
import { sql, type UpdateQueryResponse } from "@forge/sql";
import { kvs } from "@forge/kvs";
import { z } from "zod";
import { schema, scopeKey, type DisplaySettings } from "./storage";

export const revisions = new InstallationStore({
  dialect: "mysql",
  async read(query, args) {
    const readRow = async () => {
      const result = await sql.prepare<{version:number;body:string}>(query).bindParams(...args).execute();
      return result.rows[0];
    };
    try {
      return await readWithSchema(readRow, () => sql.executeDDL(schema));
    } catch (cause) {
      const code = cause && typeof cause === "object" && "code" in cause ? cause.code : null;
      const known = ["SQL_EXECUTION_ERROR", "APP_NOT_ENABLED", "INVALID_SQL_QUERY", "QUERY_TIMED_OUT"];
      console.warn("Docket storage read failed", typeof code === "string" && known.includes(code) ? code : "UNKNOWN");
      throw cause;
    }
  },
  async write(query, args) {
    const result = await sql.prepare<UpdateQueryResponse>(query).bindParams(...args).execute();
    return result.rows.affectedRows;
  }
});

export async function migrate() {
  await sql.executeDDL(schema);
  await revisions.read({area:"execution", installationId:getAppContext().installationAri.installationId},"ledger");
}

const display = z.strictObject({
  density: z.enum(["compact", "comfortable"]),
  widgets: z.array(z.string().max(80)).max(40)
});

export function displayPreferences(installationId:string, ownerId:string) {
  const key = scopeKey({installationId, area:"personal", ownerId},"display");
  return {
    async read() { return display.safeParse(await kvs.get(key)).data; },
    async save(value:DisplaySettings) { await kvs.set(key,display.parse(value)); }
  };
}
