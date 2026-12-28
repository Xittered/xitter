// The page names the client's runtime as a file instead of carrying it.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withClientDir } from "../src/client-cache";
import { runtimeScript, shell } from "../src/shell";

function pageFor(runtime: string, extra: object = {}) {
	const dir = mkdtempSync(join(tmpdir(), "xitter-runtime-"));
	const build = { sha: "test", scripts: ["/main.js"], featureSwitch: { defaultConfig: {}, config: {}, featureSetToken: "", settingsVersion: "" }, meta: {}, fetchedAt: "", ...extra };
	writeFileSync(join(dir, "build.json"), JSON.stringify(build));
	writeFileSync(join(dir, "runtime.js"), runtime);
	try {
		return withClientDir(dir, () => shell(null))!;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
const srcIn = (page: string) => /<script src="(\/i\/xitter\/runtime-\w+\.js)"><\/script>/.exec(page)?.[1];

test("the runtime is a classic script before the client's own, one address per content", () => {
	const page = pageFor("window.__runtime=1");
	const src = srcIn(page)!;
	expect(page).not.toContain("window.__runtime=1");
	expect(page.indexOf(src)).toBeLessThan(page.indexOf("/abs/main.js"));
	expect(runtimeScript(src)?.toString()).toBe("window.__runtime=1");
	expect(srcIn(pageFor("window.__runtime=1"))).toBe(src);
	const other = srcIn(pageFor("window.__runtime=2"))!;
	expect(other).not.toBe(src);
	expect(runtimeScript(other)?.toString()).toBe("window.__runtime=2");
	expect(runtimeScript(src)?.toString()).toBe("window.__runtime=1");
});

test("an old build keeps its runtime in the page", () => {
	const page = pageFor("window.__old=1", { stateBase: { featureSwitch: {}, settings: { local: {} } } });
	expect(page).toContain("<script>window.__old=1</script>");
	expect(srcIn(page)).toBeUndefined();
});
