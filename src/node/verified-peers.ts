import type { KVGenericOptionsType, KVSetOptionsType, KVStorageProviderAPI } from '@keetanetwork/keetanet-client/lib/kv/index.js';
import type { BufferStorage } from '@keetanetwork/keetanet-client/lib/utils/buffer.js';
import type { JSONSerializable, JSONSerializableObject } from '@keetanetwork/keetanet-client/lib/utils/conversion.js';
import { manualPeerOf } from './config.js';

/** The arenas a peer's signed advertisement is kept in: known once the node reached it, potential while it was only learned [Keeta TS] index.js:79417-79449, 79365. */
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
 * switch would keep an unsigned record.
 *
 * A manual peer given without a signature is dialed, and the switch records
 * it as it was given once it answers [Keeta TS] index.js:75865-75874,
 * 79417-79449, which it never lists as known
 * [Keeta TS] index.js:79639-79643, 78886-78908, 78739-78742. The peer's own
 * advertisement, signed by its key, proves the record as a signature in the
 * setting would, so it is kept instead. The node learns it when the peer
 * greets it, which the switch keeps as a potential peer, dropping the
 * unsigned record [Keeta TS] index.js:76190, 79300-79305, 79365: the answer
 * to the node's own greeting names only other peers
 * [Keeta TS] index.js:79498-79512. So a manual peer that cannot dial the
 * node back, or whose address policy refuses the node's endpoints, stays
 * unlisted until another peer lists it, and is given with its signature
 * instead. A later dial of the manual peer records it as given again, which
 * this store then takes from that greeting.
 */
export class VerifiedPeerStore implements KVStorageProviderAPI {
	readonly #store: KVStorageProviderAPI;
	/** The arenas the store keeps for values with a TTL, as the switch reads them (lib/kv/index.d.ts). */
	readonly ttlArenas?: ReadonlySet<string>;

	constructor(store: KVStorageProviderAPI) {
		this.#store = store;
		if (store.ttlArenas !== undefined) {
			this.ttlArenas = store.ttlArenas;
		}
	}

	/**
	 * Records anew each known peer without a signature, for a store whose
	 * records were written before this one kept greetings: the switch dials
	 * no manual peer it is still connected to [Keeta TS] index.js:75544-75552,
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

	async set(arena: string, key: string, value: JSONSerializable | undefined, options?: KVSetOptionsType): Promise<void> {
		await this.#store.set(arena, key, await this.#recorded(arena, key, value), options);
	}

	/** The record to keep: the greeting signed by the peer's key, in place of a known peer's record without a signature. */
	async #recorded(arena: string, key: string, value: JSONSerializable | undefined): Promise<JSONSerializable | undefined> {
		if (arena !== 'knownPeers' || value === undefined || signedBy(key, value) !== undefined) {
			return(value);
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

