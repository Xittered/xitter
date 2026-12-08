// What staff sent an account (messages, warnings, strikes) and its appeals.
// New ones arrive in the Notifications tab (notifications.ts), which links
// here. A suspended account signs in to /account/suspended and nothing
// else; /appeal also takes the handle and password, for a link from outside.

import { newerReason } from "./restricted-page";
import { passwordTry } from "./ratelimit";
import { randomBytes } from "node:crypto";
import { accountPage, esc, scriptNonce } from "./account-page";
import type { Viewer } from "./auth";
import { SECURE, clearedCookies } from "./auth";
import { PUBLIC_ORIGIN } from "./config";
import { sql } from "./db";
import { isId, newId } from "./ids";
import { settings } from "./settings";

const KIND = { message: "Message", warning: "Warning", strike: "Strike" } as Record<string, string>;
const OUTCOME = { open: "Waiting for staff", accepted: "Accepted", rejected: "Turned down" } as Record<string, string>;
const date = (d: Date) => new Date(d).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }) + " UTC";

async function submitAppeal(userId: string, body: unknown, messageId?: unknown) {
	const text = typeof body === "string" ? body.trim() : "";
	if (!text || [...text].length > 2000) throw new Error("Write an appeal of 1–2000 characters.");
	let message: string | null = null;
	if (messageId) {
		if (!isId(messageId)) throw new Error("Invalid message.");
		const [row] = await sql`select m.id::text, exists (select 1 from moderation_appeals ap where ap.message_id = m.id) as appealed
			from staff_messages m where m.id = ${messageId}::bigint and m.user_id = ${userId}::bigint and m.kind <> 'message' and m.revoked_at is null`;
		if (!row) throw new Error("No such message.");
		if (row.appealed) throw new Error("You already appealed this.");
		message = row.id;
	}
	const rows = await sql`insert into moderation_appeals (id, user_id, message_id, body) values (${newId()}::bigint, ${userId}::bigint, ${message}::bigint, ${text})
		on conflict (user_id) where status = 'open' do nothing returning id::text`;
	if (!rows.length) throw new Error("You already have an open appeal.");
	return { id: rows[0].id };
}

const messagesOf = (userId: string) =>
	sql`select m.id::text, m.kind, m.body, m.created_at, m.read_at,
		coalesce(m.revoked_at, (select max(ap.resolved_at) from moderation_appeals ap where ap.message_id = m.id and ap.status = 'accepted')) as revoked_at,
		exists (select 1 from moderation_appeals ap where ap.message_id = m.id) as appealed
		from staff_messages m where m.user_id = ${userId}::bigint order by m.id desc limit 100`;
const appealsOf = (userId: string) =>
	sql`select id::text, body, status, staff_reply, created_at, resolved_at from moderation_appeals where user_id = ${userId}::bigint order by id desc limit 30`;

// GET: the viewer's messages and appeals; POST: appeal, or mark a message read
export async function noticesApi(req: Request, v: Viewer) {
	if (req.method === "GET") return Response.json({ messages: await messagesOf(v.id), appeals: await appealsOf(v.id) }, { headers: { "cache-control": "no-store" } });
	if (req.method !== "POST") return new Response(null, { status: 405 });
	const b = await req.json().catch(() => ({}));
	try {
		if (b.action === "appeal") return Response.json(await submitAppeal(v.id, b.body, b.messageId));
		if (b.action === "read" && isId(b.id)) {
			await sql`update staff_messages set read_at = coalesce(read_at, now()) where id = ${b.id}::bigint and user_id = ${v.id}::bigint`;
			return Response.json({});
		}
		return Response.json({ error: "Unknown action." }, { status: 400 });
	} catch (e) {
		return Response.json({ error: (e as Error).message }, { status: 400 });
	}
}

export async function noticesPage(req: Request, v: Viewer) {
	const [messages, appeals] = await Promise.all([messagesOf(v.id), appealsOf(v.id)]);
	// opening the page reads them
	const site = req.headers.get("sec-fetch-site");
	if (site === "same-origin" || site === "none") await sql`update staff_messages set read_at = now() where user_id = ${v.id}::bigint and read_at is null`;
	const open = appeals.some((a: any) => a.status === "open");
	const list = messages.length
		? messages.map((m: any) => `<div class="card ${esc(m.kind)}">
		<div class="meta">${esc(KIND[m.kind] ?? m.kind)}${m.revoked_at ? " · withdrawn by staff" : ""} · ${esc(date(m.created_at))}</div>
		<p>${esc(m.body)}</p>
		${m.kind !== "message" && !m.revoked_at && !m.appealed && !open ? `<button class="secondary small" type="button" data-appeal="${m.id}">Appeal</button>` : ""}
	</div>`).join("")
		: `<p class="dim">Nothing from staff.</p>`;
	const appealList = appeals.map((a: any) => `<div class="card">
		<div class="meta">${esc(OUTCOME[a.status] ?? a.status)} · ${esc(date(a.created_at))}</div>
		<p>${esc(a.body)}</p>
		${a.staff_reply ? `<div class="meta">Staff replied</div><p>${esc(a.staff_reply)}</p>` : ""}
	</div>`).join("");
	const body = `<h1>From the ${esc(settings().instance_name)} team</h1>
	${list}
	${appealList ? `<h2>Your appeals</h2>${appealList}` : ""}
	${open ? "" : `<form id="appeal" hidden>
		<label for="appeal-body">Why should staff reconsider?</label>
		<textarea id="appeal-body" maxlength="2000" required></textarea>
		<p class="error" id="appeal-error" role="alert"></p>
		<button type="submit">Send appeal</button>
	</form>`}
<script nonce="${scriptNonce(req)}">
(function(){
	var csrf=(document.cookie.match(/(?:^|;\\s*)ct0=([^;]+)/)||[])[1]||"",form=document.getElementById("appeal"),message;
	document.querySelectorAll("[data-appeal]").forEach(function(b){b.onclick=function(){message=b.dataset.appeal;form.hidden=false;form.querySelector("textarea").focus()}});
	if(form)form.onsubmit=function(e){
		e.preventDefault();
		var button=form.querySelector("button");button.disabled=true;
		fetch("/i/api/xitter/moderation",{method:"POST",headers:{"content-type":"application/json","x-csrf-token":csrf},body:JSON.stringify({action:"appeal",messageId:message,body:form.querySelector("textarea").value})})
			.then(function(r){return r.json().then(function(d){if(!r.ok)throw new Error(d.error);location.reload()})})
			.catch(function(err){document.getElementById("appeal-error").textContent=err.message;button.disabled=false});
	};
})();
</script>`;
	return accountPage({ req, viewer: v, title: "From staff", body, referrer: null, back: { href: "/notifications", label: "Back" } });
}

// failed attempts per address, so the password field can't be guessed at
const dummyHash = Bun.password.hash(randomBytes(32).toString("hex"));
const attempts = new Map<string, { count: number; until: number }>();

const appealForm = (csrf: string, error = "") => `<form method="post" action="/appeal">
	<div class="logo" role="img" aria-label="${esc(settings().instance_name)}"></div>
	<h1>Appeal a decision</h1>
	<p class="dim">If your account was restricted or suspended, sign in here to ask staff to look again.</p>
	<input type="hidden" name="csrf" value="${csrf}">
	<label for="handle">Handle</label><input id="handle" name="username" autocomplete="username" required maxlength="15">
	<label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required>
	<label for="body">Why should staff reconsider?</label><textarea id="body" name="body" maxlength="2000" required></textarea>
	${error ? `<p class="error" role="alert">${esc(error)}</p>` : ""}
	<button type="submit">Send appeal</button>
	<p class="dim"><a href="/">Back</a></p>
</form>`;

export async function appealRoute(req: Request, address: string) {
	const page = async (error = "", status = 200) => {
		const csrf = randomBytes(24).toString("hex");
		const res = await accountPage({ req, title: "Appeal", body: appealForm(csrf, error), status, referrer: null });
		res.headers.set("set-cookie", `appeal_csrf=${csrf}; Path=/appeal; Max-Age=1800; HttpOnly; SameSite=Lax${SECURE}`);
		return res;
	};
	if (req.method === "GET") return page();
	if (req.method !== "POST") return new Response(null, { status: 405 });
	if (req.headers.get("origin") !== PUBLIC_ORIGIN) return new Response("Invalid origin.", { status: 403 });

	const key = address || "unknown";
	const old = attempts.get(key);
	const bucket = old && old.until > Date.now() ? old : { count: 0, until: Date.now() + 5 * 60_000 };
	if (bucket.count++ >= 5) return page("Too many tries. Wait five minutes.", 429);
	attempts.set(key, bucket);
	if (attempts.size > 10_000) for (const [k, b] of attempts) if (b.until < Date.now()) attempts.delete(k);

	if (Number(req.headers.get("content-length") ?? Infinity) > 8192) return page("That's too long.", 413);
	const raw = await req.text();
	const form = new URLSearchParams(raw);
	const cookie = /(?:^|;\s*)appeal_csrf=([^;]+)/.exec(req.headers.get("cookie") ?? "")?.[1];
	if (!cookie || form.get("csrf") !== cookie) return page("The form expired. Try again.", 403);
	const handle = String(form.get("username") ?? "").trim().replace(/^@/, "").toLowerCase().slice(0, 15);
	const refund = passwordTry(handle, address);
	if (!refund) return page("Too many tries for that account. Wait 15 minutes.", 429);
	const [user] = await sql`select id::text, password_hash from users where lower(screen_name) = ${handle} and instance is null`;
	const valid = await Bun.password.verify(String(form.get("password") ?? "").slice(0, 1024), user?.password_hash ?? (await dummyHash)).catch(() => false);
	if (!user || !valid) return page("Wrong handle or password.", 400);
	refund();
	try {
		await submitAppeal(user.id, form.get("body"));
	} catch (e) {
		return page((e as Error).message, 400);
	}
	return accountPage({
		req,
		title: "Appeal sent",
		referrer: null,
		body: `<form>
	<div class="logo" role="img" aria-label="${esc(settings().instance_name)}"></div>
	<h1>Appeal sent</h1>
	<p class="dim">Staff will look at it. If they lift the suspension, you can sign in again.</p>
	<p class="dim"><a href="/">Back</a></p>
</form>`,
	});
}

export async function suspendedPage(req: Request, who: { id: string; screen_name: string; csrf: string }): Promise<Response> {
	let error = "";
	if (req.method === "POST") {
		if (Number(req.headers.get("content-length") ?? Infinity) > 8192) error = "That's too long.";
		const form = error ? undefined : await req.formData().catch(() => undefined);
		if (!error && String(form?.get("csrf") ?? "") !== who.csrf) error = "That form is out of date. Try again.";
		else if (form?.get("action") === "signout") {
			await sql`delete from sessions where user_id = ${who.id}::bigint and csrf = ${who.csrf}`;
			const headers = new Headers({ location: "/" });
			for (const c of clearedCookies()) headers.append("set-cookie", c);
			return new Response(null, { status: 303, headers });
		} else if (!error) {
			try {
				await submitAppeal(who.id, form?.get("body"));
				return new Response(null, { status: 303, headers: { location: "/account/suspended" } });
			} catch (e) {
				error = (e as Error).message;
			}
		}
	} else if (req.method !== "GET") return new Response(null, { status: 405 });
	const [appeals, [message], [sanction]] = await Promise.all([
		appealsOf(who.id),
		sql`select body, created_at from staff_messages where user_id = ${who.id}::bigint and revoked_at is null order by id desc limit 1`,
		sql`select detail->>'reason' as reason, created_at from audit_log where target = ${who.id} and action in ('set_status', 'temporary_status', 'escalate', 'bulk_status')
			and detail->>'reason' is not null order by id desc limit 1`,
	]);
	const [until] = await sql`select status_until from users where id = ${who.id}::bigint`;
	const open = appeals.some((a: any) => a.status === "open");
	const reason = newerReason(message, sanction) || "The instance team suspended this account.";
	const appealList = appeals.map((a: any) => `<div class="card">
		<div class="meta">${esc(OUTCOME[a.status] ?? a.status)} · ${esc(date(a.created_at))}</div>
		<p>${esc(a.body)}</p>
		${a.staff_reply ? `<div class="meta">Staff replied</div><p>${esc(a.staff_reply)}</p>` : ""}
	</div>`).join("");
	const body = `<h1>Your account is suspended</h1>
	<p class="dim">@${esc(who.screen_name)} can't use ${esc(settings().instance_name)} ${until?.status_until ? `until ${esc(date(until.status_until))}` : "until staff lift the suspension"}.</p>
	<div class="card strike"><strong>Reason</strong><p>${esc(reason)}</p></div>
	${appealList ? `<h2>Your appeals</h2>${appealList}` : ""}
	${open ? `<p class="dim">Staff have your appeal. You'll see their answer here, and if they lift the suspension this page opens the app again.</p>` : `<form method="post" action="/account/suspended">
		<input type="hidden" name="csrf" value="${esc(who.csrf)}">
		<label for="appeal-body">Why should staff reconsider?</label>
		<textarea id="appeal-body" name="body" maxlength="2000" required></textarea>
		${error ? `<p class="error" role="alert">${esc(error)}</p>` : ""}
		<button type="submit">Send appeal</button>
	</form>`}
	<form method="post" action="/account/suspended">
		<input type="hidden" name="csrf" value="${esc(who.csrf)}">
		<input type="hidden" name="action" value="signout">
		<button class="secondary" type="submit">Sign out</button>
	</form>`;
	return accountPage({ req, title: "Account suspended", body, status: error ? 400 : 200, referrer: null, css: ".bar .back{display:none}" });
}
