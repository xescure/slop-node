import type { RequestTiming } from '@keetanetwork/keetanet-client/lib/node/timing.js';

function recordNothing(): void {
	// No section was recorded, so ending one has nothing to change.
}

/**
 * Makes the timing record no section of work, for a node that lives as long
 * as its process. A request's timing is read from the copy of the node the
 * request runs on, which upstream builds with a timing of its own
 * [Keeta TS] index.js:74414-74416; a long-lived node's is never read, yet
 * every transaction of the work it does itself, catching up, its garbage
 * collection, messages from peers, a replay, would add sections to it until
 * the process ends [Keeta TS] index.js:72262-72274, 73197, 73239,
 * 74775-74800, 74818-74824, 74870-74877: about 20,000 a minute while a node
 * catches up on the main network.
 */
export function recordNoTiming(timing: RequestTiming): void {
	timing.startTime = function(section) {
		return({ id: Symbol(section), end: recordNothing, [Symbol.dispose]: recordNothing });
	};
	timing.runTimer = function<Result>(_section: string, code: () => Promise<Result>): Promise<Result> {
		return(code());
	};
}
