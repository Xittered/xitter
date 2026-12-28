// Remote media held in memory is revalidated like a file: tagged by its bytes,
// answered 304, and only after the viewer checks. No other instance is contacted.
//   DATABASE_URL=... bun scripts/test-federated-media-etag.ts
import { createUser } from "../src/auth";
import { migrate, sql } from "../src/db";
import { remember } from "../src/federation-sync";
import { newId } from "../src/ids";
import { serveMedia } from "../src/media";

if (!process.env.DATABASE_URL?.includes("test")) throw new Error("Use a test database.");
await migrate();

let failures = 0;
function check(label: string, ok: boolean, detail: unknown = "") {
	if (!ok) failures++;
	console.log(`${ok ? "ok  " : "FAIL"} ${label}${detail === "" ? "" : `: ${JSON.stringify(detail)}`}`);
}

const stamp = Date.now() % 1e7;
const [owner, stranger] = await Promise.all(["fm", "fs"].map((p) => createUser(`${p}${stamp}`, p, "testpass123")));
const id = newId();
const bytes = new Uint8Array(200_000).fill(1);
const get = async (who: string, headers: Record<string, string> = {}) => {
	const r = await serveMedia(new Request(`http://localhost/media/${id}.jpg`, { headers }), `/media/${id}.jpg`, { id: who } as any);
	return { status: r.status, etag: r.headers.get("etag") ?? "", sent: (await r.bytes()).length };
};

try {
	await sql`insert into media (id, user_id, kind, mime, size, width, height) values (${id}::bigint, ${owner}::bigint, 'photo', 'image/jpeg', ${bytes.length}, 1, 1)`;
	// a profile picture is public, so the browser may keep it
	await sql`update users set avatar_url = ${`/media/${id}`} where id = ${owner}::bigint`;
	remember(id, bytes);

	const first = await get(stranger);
	check("first view is sent whole, tagged", first.status === 200 && first.sent === bytes.length && !!first.etag, first);
	const again = await get(stranger, { "if-none-match": first.etag });
	check("second view is a 304 with no body", again.status === 304 && again.sent === 0, again);
	const part = await get(stranger, { range: "bytes=0-99" });
	check("a range is answered", part.status === 206 && part.sent === 100, part);
	const resumed = await get(stranger, { range: "bytes=100-", "if-range": first.etag });
	check("a range under the current tag is answered", resumed.status === 206 && resumed.sent === bytes.length - 100, resumed);

	remember(id, new Uint8Array(bytes.length).fill(2));
	const swapped = await get(stranger, { "if-none-match": first.etag });
	check("other bytes of the same size get another tag", swapped.status === 200 && swapped.etag !== first.etag, swapped);
	const stale = await get(stranger, { range: "bytes=100-", "if-range": first.etag });
	check("a range under an old tag gets the whole file", stale.status === 200 && stale.sent === bytes.length, stale);

	await sql`update media set detached = true where id = ${id}::bigint`;
	const hidden = await get(stranger, { "if-none-match": swapped.etag });
	check("no 304 once the viewer may not see it", hidden.status === 404, hidden);
} finally {
	await sql`delete from media where id = ${id}::bigint`;
	await sql`delete from users where id in (${owner}::bigint, ${stranger}::bigint)`;
	await sql.close();
}
process.exit(failures ? 1 : 0);
