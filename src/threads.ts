import type { PostRow } from "./model";

const CHAIN_SIZE = 6;
const SELF_THREAD_SIZE = 50;
export const THREADS_PER_PAGE = 30;
export const MORE_PER_PAGE = 20;

export type RankedPost = Pick<PostRow, "id" | "reply_to_id" | "like_count" | "reply_count"> & { author: { id: string } };
export type Placed<P = PostRow> = { post: P; parent?: string; indent?: boolean };

const engagement = (p: RankedPost) => p.like_count + p.reply_count;
const older = (a: RankedPost, b: RankedPost) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1);

export function conversationThreads<P extends RankedPost>(focal: RankedPost, below: P[], pinned: string | null) {
	const kids = new Map<string, P[]>();
	for (const p of below) if (p.reply_to_id) kids.set(p.reply_to_id, [...(kids.get(p.reply_to_id) ?? []), p]);
	const childrenOf = (id: string) => kids.get(id) ?? [];
	const op = focal.author.id;

	const selfChain: P[] = [];
	for (let at: RankedPost = focal; ; ) {
		const next = childrenOf(at.id)
			.filter((p) => p.author.id === op)
			.sort(older)[0];
		if (!next) break;
		selfChain.push(next);
		at = next;
	}
	const self = selfChain[0];

	const rank = (p: P) => (p.id === pinned ? 0 : p === self ? 1 : p.author.id === op ? 2 : 3);
	const roots = [...childrenOf(focal.id)].sort((a, b) => rank(a) - rank(b) || engagement(b) - engagement(a) || older(b, a));

	const thread = (root: P): { root: P; shown: Placed<P>[]; rest: Placed<P>[] } => {
		if (root === self) {
			const placed = selfChain.map((post, i) => ({ post, parent: i ? selfChain[i - 1].id : undefined }));
			return { root, shown: placed.slice(0, SELF_THREAD_SIZE), rest: placed.slice(SELF_THREAD_SIZE) };
		}
		const party = new Set([op, root.author.id]);
		const order = (list: P[]) =>
			[...list].sort((a, b) => Number(party.has(b.author.id)) - Number(party.has(a.author.id)) || engagement(b) - engagement(a) || older(a, b));
		const place = (post: P): Placed<P> =>
			post === root ? { post } : { post, parent: post.reply_to_id ?? undefined, indent: childrenOf(post.reply_to_id ?? "").length > 1 };
		const shown = [place(root)];
		for (let at = root; shown.length < CHAIN_SIZE; ) {
			const [next, ...others] = order(childrenOf(at.id));
			if (!next) break;
			shown.push(place(next));
			at = next;
			if (others.length && !party.has(next.author.id)) break;
		}
		const seen = new Set(shown.map((s) => s.post.id));
		const rest: Placed<P>[] = [];
		const walk = (p: P) => {
			for (const k of order(childrenOf(p.id))) {
				if (!seen.has(k.id)) rest.push(place(k));
				walk(k);
			}
		};
		walk(root);
		return { root, shown, rest };
	};

	return { roots, thread };
}
