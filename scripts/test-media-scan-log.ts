// A broken edge fails every photo the same way: each scan pass logs that once.
import assert from "node:assert/strict";
import { sql } from "../src/db";
import { newId } from "../src/ids";
import { recheckScanCopies, warmScanCopies } from "../src/media-scan";

const database = new URL(process.env.DATABASE_URL ?? "postgres://localhost/xitter");
assert(["localhost", "127.0.0.1"].includes(database.hostname) && /test|codex/.test(database.pathname), "Use a disposable local test database.");
process.env.MEDIA_SCAN = "1";
process.env.MEDIA_SCAN_SECRET = "test";

const user = newId();
await sql`insert into users (id, screen_name, name, password_hash) values (${user}::bigint, ${`ms_${user}`}, 'ms', 'unusable')`;
const ids = Array.from({ length: 50 }, () => newId());
const realFetch = globalThis.fetch;
const realError = console.error;
try {
	for (const id of ids) await sql`insert into media (id, user_id, kind, mime, size, width, height) values (${id}::bigint, ${user}::bigint, 'photo', 'image/png', 1, 1, 1)`;

	let calls = 0;
	globalThis.fetch = (async () => {
		if (calls++ % 2) return new Response("bad gateway", { status: 502 });
		throw new Error("unreachable");
	}) as unknown as typeof fetch;
	const lines: string[] = [];
	console.error = (...args: unknown[]) => void lines.push(args.join(" "));

	const pass = async (name: string, run: () => Promise<unknown>) => {
		lines.length = calls = 0;
		await run();
		console.log(`${name}: ${calls} fetches, ${lines.length} log lines, first: ${lines[0]}`);
		assert.equal(calls, ids.length);
		assert.equal(lines.length, 1);
		assert.match(lines[0], /50 of 50 failed.*unreachable/);
	};
	await pass("warm", warmScanCopies);
	// failures stay unwarmed, so the next pass retries all of them
	await pass("warm again", warmScanCopies);
	await sql`update media set scan_warmed_at = now(), scan_checked_at = now() - interval '1 day' where user_id = ${user}::bigint`;
	await pass("recheck", recheckScanCopies);
} finally {
	globalThis.fetch = realFetch;
	console.error = realError;
	await sql`delete from users where id = ${user}::bigint`;
	await sql.close();
}
