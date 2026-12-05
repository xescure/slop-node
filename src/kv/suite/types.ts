import type { KVStorageProviderAPI } from '@keetanetwork/keetanet-client/lib/kv/index.js';

/**
 * What a store does with an entry whose expiry has passed. Upstream's memory
 * store forgets such an entry only when get reads it, so until then list
 * still names it, though an exclusive create takes its key
 * [Keeta TS] index.js:69541-69566. A database store treats it as absent
 * everywhere.
 */
export type ExpiredEntryHandling = 'forgotten-on-read' | 'absent';

/**
 * Whether other processes can open the store an instance keeps: a sibling on
 * the same database, with its own pool, stands for another process of the
 * same node.
 */
export type KVStoreSharing =
	| { readonly kind: 'process-local' }
	| { readonly kind: 'shared'; openSibling(store: KVStorageProviderAPI): Promise<KVStorageProviderAPI> };

/** What an exclusive create of a key that exists is refused with [Keeta TS] index.js:69545-69552. */
export type ExistingKeyRefusal = { readonly code: 'KV_KEY_ALREADY_EXISTS' };

/**
 * Whether the store refuses a value with a TTL in an arena not made for
 * them, and one without in an arena that is, as upstream's memory store does
 * [Keeta TS] index.js:69476-69484, 69543-69545; a store that does not keeps
 * either in any arena.
 */
export type TTLArenaRule = 'declared' | 'any';

/** One entry of the shared key-value suite. */
export type KVProviderUnderTest = {
	readonly name: string;
	readonly expiredEntries: ExpiredEntryHandling;
	readonly existingKeyRefusal: ExistingKeyRefusal;
	readonly ttlArenas: TTLArenaRule;
	/** A sibling is released with the instance it was opened beside. */
	readonly sharing: KVStoreSharing;
	create(): Promise<KVStorageProviderAPI>;
	destroy(store: KVStorageProviderAPI): Promise<void>;
};
