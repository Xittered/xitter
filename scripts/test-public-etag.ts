// Public images answer 304 to a tag they sent, and a replaced or reset upload
// gets a new one. Against a running server with the same BRANDING_DIR.
// usage: bun scripts/test-public-etag.ts

import { brandingState, resetBranding, saveBranding } from "../src/branding";

const origin = process.env.TEST_ORIGIN ?? `http://localhost:${process.env.PORT ?? 3000}`;
// it uploads and resets a favicon
if (brandingState().favicon) throw new Error("A favicon is uploaded here; point BRANDING_DIR at a scratch directory.");

let failed = 0;
const check = (ok: boolean, what: string) => {
	console.log(`${ok ? "ok" : "FAIL"} ${what}`);
	if (!ok) failed++;
};
async function get(path: string, tag?: string) {
	const r = await fetch(origin + path, { headers: tag ? { "if-none-match": tag } : {} });
	return { status: r.status, etag: r.headers.get("etag") ?? "", type: r.headers.get("content-type"), size: (await r.arrayBuffer()).byteLength };
}

for (const path of ["/public/logo-dark.png", "/public/globe.svg", "/public/doug.webp", "/favicon.ico"]) {
	const first = await get(path);
	check(first.status === 200 && !!first.etag && first.size > 0, `${path} is tagged`);
	for (const sent of [first.etag, `W/${first.etag}`]) {
		const again = await get(path, sent);
		check(again.status === 304 && again.size === 0, `${path} answers 304 to ${sent}`);
	}
}
check(!(await get("/public/pirate.mp4")).etag, "video is left alone");

const png = (length: number) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, ...new Array(length).fill(0)]);
const shipped = await get("/public/favicon.png");
await saveBranding("favicon", png(10));
const uploaded = await get("/public/favicon.png", shipped.etag);
check(uploaded.status === 200 && uploaded.size === 14 && uploaded.type === "image/png", "an upload is sent instead of the shipped file");
await Bun.sleep(20);
await saveBranding("favicon", png(11));
const replaced = await get("/public/favicon.png", uploaded.etag);
check(replaced.status === 200 && replaced.size === 15 && replaced.etag !== uploaded.etag, "a replaced upload gets a new tag");
resetBranding("favicon");
const back = await get("/public/favicon.png", replaced.etag);
check(back.status === 200 && back.etag === shipped.etag, "a reset goes back to the shipped file");

process.exit(failed ? 1 : 0);
