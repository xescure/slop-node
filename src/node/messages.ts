import type { Logger } from '@keetanetwork/keetanet-client/lib/log/index.js';
import type { P2PConnection, P2PSwitch } from '@keetanetwork/keetanet-client/lib/p2p.js';
import { wrapSwitchReceive } from '../upstream/internals.js';
import type { SwitchReceiveMethod } from '../upstream/internals.js';

const LOG_SOURCE = 'P2P';

/** What the switch answers for a message it handled: whether it took it, and its type, or null if it could not read one. */
type Receipt = Awaited<ReturnType<SwitchReceiveMethod['recvMessageFromPeer']>>;

/** The answer for a message the node did not hand to the switch, or whose handling failed. */
const NOT_TAKEN: Receipt = { accepted: false, type: null };

/**
 * How long stopping waits for the messages the switch is handling: handling
 * one can wait on the node's own messages to peers, each of which may take
 * 10 seconds over HTTP [Keeta TS] index.js:76428, 75468 and has no time limit
 * on a WebSocket [Keeta TS] index.js:76186-76205, so a peer that never
 * answers could otherwise keep the node from stopping.
 */
export const MESSAGE_SETTLE_MILLISECONDS = 5000;

/**
 * The messages a switch is handling. A WebSocket hands each one to the switch
 * without waiting for it, and a failure then has no one to catch it
 * [Keeta TS] index.js:76151-76158; handling one adds to the ledger and writes
 * the node's statistics last [Keeta TS] index.js:76934-76936, 74528-74554. So
 * the node waits for them before its storage closes, and a failure is logged
 * and answered as a message not taken, rather than ending the process.
 */
export class SwitchMessages {
	readonly #log: Logger;
	readonly #handling = new Set<Promise<Receipt>>();
	#refusing = false;

	constructor(p2pSwitch: P2PSwitch, log: Logger) {
		this.#log = log;
		wrapSwitchReceive(p2pSwitch, (upstream: SwitchReceiveMethod): SwitchReceiveMethod => {
			return({
				recvMessageFromPeer: (from: P2PConnection, buffer: Buffer | ArrayBuffer): Promise<Receipt> => {
					if (this.#refusing) {
						return(Promise.resolve(NOT_TAKEN));
					}
					return(this.#track(upstream.recvMessageFromPeer(from, buffer)));
				}
			});
		});
	}

	/**
	 * Waits as settled does, then refuses every message until opened again:
	 * a socket the switch dials after the node stopped, with work nothing
	 * waits for [Keeta TS] index.js:77257-77283, 77484, still delivers what
	 * the peer sends before it closes, and handling a message writes the
	 * node's statistics [Keeta TS] index.js:76934-76936.
	 */
	async closed(): Promise<void> {
		await this.settled();
		this.#refusing = true;
	}

	/** Hands messages to the switch again, as the node runs. */
	open(): void {
		this.#refusing = false;
	}

	#track(handling: Promise<Receipt>): Promise<Receipt> {
		const tracked = handling.catch((error: unknown): Receipt => {
			this.#log.error(LOG_SOURCE, 'Handling a message from a peer failed:', error);
			return(NOT_TAKEN);
		}).finally((): void => {
			this.#handling.delete(tracked);
		});
		this.#handling.add(tracked);
		return(tracked);
	}

	/** Resolves once no message is being handled, those that arrive meanwhile included, or once the bound has passed. */
	async settled(): Promise<void> {
		if (this.#handling.size === 0) {
			return;
		}
		let timer: ReturnType<typeof setTimeout> | undefined;
		const timedOut = new Promise<'timed out'>(function(resolve) {
			timer = setTimeout(function() {
				resolve('timed out');
			}, MESSAGE_SETTLE_MILLISECONDS);
		});
		try {
			const outcome = await Promise.race([this.#allHandled(), timedOut]);
			if (outcome === 'timed out') {
				this.#log.warn(LOG_SOURCE, `Stopped waiting for ${String(this.#handling.size)} messages from peers after ${String(MESSAGE_SETTLE_MILLISECONDS)} ms`);
			}
		} finally {
			clearTimeout(timer);
		}
	}

	async #allHandled(): Promise<'handled'> {
		while (this.#handling.size > 0) {
			await Promise.all(this.#handling);
		}
		return('handled');
	}
}
