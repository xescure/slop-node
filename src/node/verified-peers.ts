import type { KVGenericOptionsType, KVSetOptionsType, KVStorageProviderAPI } from '@keetanetwork/keetanet-client/lib/kv/index.js';
import type { BufferStorage } from '@keetanetwork/keetanet-client/lib/utils/buffer.js';
import type { P2PConnection, P2PSwitch } from '@keetanetwork/keetanet-client/lib/p2p.js';
import type { JSONSerializable, JSONSerializableObject } from '@keetanetwork/keetanet-client/lib/utils/conversion.js';
import * as KeetaNet from '@keetanetwork/keetanet-client';
import { wrapSwitchReceive } from '../upstream/internals.js';
import type { SwitchReceiveMethod } from '../upstream/internals.js';
import { manualPeerOf } from './config.js';

const lib = KeetaNet.lib;

/** The most greetings of dialed peers kept for their records; the one kept longest is forgotten first. */
const MAX_DIALED_GREETINGS = 1024;

/** The arenas a peer's signed advertisement is kept in: known once the node reached it, potential while it was only learned [Keeta TS] index.js:77800-77819, 77720. */
const GREETING_ARENAS = ['knownPeers', 'potentialPeers'] as const;

function isObject(value: JSONSerializable | undefined): value is JSONSerializableObject {
	return(typeof value === 'object' && value !== null && !Array.isArray(value));
}

/** The record, if it is a representative's advertisement signed by the key it is filed under. */
export function signedBy(key: string, value: JSONSerializable | undefined): JSONSerializableObject | undefined {
	if (!isObject(value)) {
		return(undefined);
	}
	const peer = manualPeerOf(value);
	if (peer === undefined || peer.key.publicKeyString.get() !== key) {
		return(undefined);
	}
	return(value);
}

/**
 * The switch's store, which keeps a peer's signed advertisement where the
 * switch would replace it with an unsigned record.
 *
 * A manual peer given without a signature is dialed, greets back with its
 * advertisement signed by its own key, and the switch then records the
 * manual peer as it was given [Keeta TS] index.js:78420-78425,
 * 77800-77819, which it never lists as known
 * [Keeta TS] index.js:76652-76656, 75709-75720, 75571-75574. The greeting
 * proves the record as a signature in the setting would, so it is kept
 * instead: the greeting of a peer the node dialed, which the switch does not
 * keep (recordDialedGreetings), or one the peer sent when it reached the
 * node, which the switch keeps as a potential peer
 * [Keeta TS] index.js:78427-78433.
 */
export class VerifiedPeerStore implements KVStorageProviderAPI {
	readonly #store: KVStorageProviderAPI;
	/** The latest greeting of each peer the node dialed, by its key, in the order they arrived. */
	readonly #dialedGreetings = new Map<string, JSONSerializableObject>();

	constructor(store: KVStorageProviderAPI) {
		this.#store = store;
	}

	/**
	 * Records anew each known peer without a signature, for a store whose
	 * records were written before this one kept greetings: the switch dials
	 * no manual peer it is still connected to [Keeta TS] index.js:76719-76727,
	 * so such a record would otherwise be kept as it is.
	 */
	async repair(): Promise<void> {
		const known = await this.#store.getAll('knownPeers');
		for (const [key, value] of Object.entries(known)) {
			if (signedBy(key, value) === undefined) {
				await this.set('knownPeers', key, value);
			}
		}
	}

	/** Keeps the advertisement a peer the node dialed under that key greeted with, if that key signed it. */
	dialedGreeting(key: string, advertisement: JSONSerializable | undefined): void {
		const signed = signedBy(key, advertisement);
		if (signed === undefined) {
			return;
		}
		this.#dialedGreetings.delete(key);
		this.#dialedGreetings.set(key, signed);
		for (const oldest of this.#dialedGreetings.keys()) {
			if (this.#dialedGreetings.size <= MAX_DIALED_GREETINGS) {
				break;
			}
			this.#dialedGreetings.delete(oldest);
		}
	}

	async set(arena: string, key: string, value: JSONSerializable | undefined, options?: KVSetOptionsType): Promise<void> {
		await this.#store.set(arena, key, await this.#recorded(arena, key, value), options);
	}

	/** The record to keep: the greeting signed by the peer's key, in place of a known peer's record without a signature. */
	async #recorded(arena: string, key: string, value: JSONSerializable | undefined): Promise<JSONSerializable | undefined> {
		if (arena !== 'knownPeers' || value === undefined || signedBy(key, value) !== undefined) {
			return(value);
		}
		const dialed = this.#dialedGreetings.get(key);
		if (dialed !== undefined) {
			return(dialed);
		}
		for (const greetingArena of GREETING_ARENAS) {
			const greeting = signedBy(key, await this.#store.get(greetingArena, key));
			if (greeting !== undefined) {
				return(greeting);
			}
		}
		return(value);
	}

	get(arena: string | null, key: string, options?: KVGenericOptionsType): Promise<JSONSerializable | undefined> {
		return(this.#store.get(arena, key, options));
	}

	getAll(arena: string, options?: KVGenericOptionsType): Promise<{ [key: string]: JSONSerializable }> {
		return(this.#store.getAll(arena, options));
	}

	list(arena: string, options?: KVGenericOptionsType): Promise<string[]> {
		return(this.#store.list(arena, options));
	}

	incr(arena: string, key: string, change: number, options?: KVGenericOptionsType): Promise<bigint> {
		return(this.#store.incr(arena, key, change, options));
	}

	xor(arena: null, key: string, change: BufferStorage, options?: KVGenericOptionsType): Promise<void> {
		return(this.#store.xor(arena, key, change, options));
	}
}

/** The message's type and data, if it is a peer-to-peer message the switch reads [Keeta TS] index.js:76869-76902. */
function greetingData(buffer: Buffer | ArrayBuffer): { readonly type: string; readonly data: unknown } | undefined {
	try {
		const message = lib.P2P.parseJSONMessage(Buffer.from(buffer));
		if (!message.valid) {
			return(undefined);
		}
		return({ type: message.type, data: message.data });
	} catch {
		return(undefined);
	}
}

/**
 * Hands the store the greeting of each peer the node dialed, before the
 * switch handles it: the switch checks that it names the key it dialed and
 * then records the peer as it dialed it, without the greeting
 * [Keeta TS] index.js:78399-78425.
 */
export function recordDialedGreetings(p2pSwitch: P2PSwitch, store: VerifiedPeerStore): void {
	wrapSwitchReceive(p2pSwitch, function(upstream: SwitchReceiveMethod): SwitchReceiveMethod {
		return({
			recvMessageFromPeer: function(from: P2PConnection, buffer: Buffer | ArrayBuffer): ReturnType<SwitchReceiveMethod['recvMessageFromPeer']> {
				const dialed = from.validatedPeer;
				if (dialed !== null && dialed.kind === lib.Node.Kind.REPRESENTATIVE) {
					const message = greetingData(buffer);
					if (message?.type === 'greeting' && isAdvertisement(message.data)) {
						store.dialedGreeting(dialed.key.publicKeyString.get(), message.data);
					}
				}
				return(upstream.recvMessageFromPeer(from, buffer));
			}
		});
	});
}

function isAdvertisement(value: unknown): value is JSONSerializableObject {
	return(typeof value === 'object' && value !== null && !Array.isArray(value));
}
