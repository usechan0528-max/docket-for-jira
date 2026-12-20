// Scheduled migrations can run after a newly installed app receives its first read.
// The callback only issues CREATE TABLE IF NOT EXISTS for the current installation.
export async function readWithSchema<T>(read: () => Promise<T>, initialize: () => Promise<unknown>): Promise<T> {
  try {
    return await read();
  } catch (cause) {
    if (!cause || typeof cause !== "object" || !("code" in cause) || cause.code !== "SQL_EXECUTION_ERROR") {
      throw cause;
    }
    await initialize();
    return read();
  }
}
