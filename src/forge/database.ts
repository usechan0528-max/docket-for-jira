import { sql, type UpdateQueryResponse } from "@forge/sql";
import { kvs } from "@forge/kvs";
import { z } from "zod";
import { RevisionStore, schema, scopeKey, type DisplaySettings } from "./storage";

export const revisions = new RevisionStore({
  dialect: "mysql",
  async read(query, args) {
    const result = await sql.prepare<{version:number;body:string}>(query).bindParams(...args).execute();
    return result.rows[0];
  },
  async write(query, args) {
    const result = await sql.prepare<UpdateQueryResponse>(query).bindParams(...args).execute();
    return result.rows.affectedRows;
  }
});

export async function migrate() {
  await sql.executeDDL(schema);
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
