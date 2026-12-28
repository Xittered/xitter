import assert from "node:assert/strict";
import { createUser } from "../src/auth";
import { sql } from "../src/db";
import { setFollow, suggestedUsers } from "../src/users";

const database = new URL(process.env.DATABASE_URL ?? "postgres://localhost/xitter");
assert(["localhost", "127.0.0.1"].includes(database.hostname) && /test|codex/.test(database.pathname), "Use a disposable local test database.");

const created: string[] = [];
async function make() {
	const name = `su${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
	const id = await createUser(name, name, "suggested-test-only");
	created.push(id);
	return { id, name };
}
try {
	const viewer = await make(), friend = await make(), target = await make(), fan = await make(), other = await make();
	// created oldest first, so the newest of two equals comes first
	const older = await make(), newer = await make(), big = await make(), mutual = await make(), alike = await make(), contact = await make();
	await setFollow(viewer.id, friend.id, true);
	await setFollow(friend.id, mutual.id, true);
	await setFollow(fan.id, target.id, true);
	await setFollow(fan.id, alike.id, true);
	await setFollow(fan.id, big.id, true);
	await setFollow(other.id, big.id, true);
	await setFollow(other.id, fan.id, true);
	const email = `${contact.name}@example.test`;
	await sql`update users set email = ${email}, preferences = preferences || '{"discoverable_by_email": "true"}'::jsonb where id = ${contact.id}::bigint`;
	await sql`insert into contacts (id, user_id, vcard, emails) values (${viewer.id}::bigint, ${viewer.id}::bigint, '', ${sql.array([email], "TEXT")})`;

	const wanted = [contact, alike, mutual, big, newer, older].map((u) => u.id);
	const order = async (similarTo?: string) => (await suggestedUsers(viewer.id, 1_000_000, [], similarTo)).map((u) => u.id).filter((id) => wanted.includes(id));
	// followers of the target come before the viewer's network
	assert.deepEqual(await order(target.id), [contact, big, alike, mutual, newer, older].map((u) => u.id));
	// the viewer's network comes before size
	assert.deepEqual(await order(), [contact, mutual, big, alike, newer, older].map((u) => u.id));
	console.log("ok suggested users keep their ranking");
} finally {
	if (created.length) await sql`delete from users where id = any(${sql.array(created, "INT8")})`;
	await sql.close();
}
