import { describe, expect, test } from 'vitest';
import { advanceClock, freezeClock } from '../../testing/network.js';
import { assertNever } from '../../util/assert-never.js';
import { EXPIRING_ARENA, START_MOMENT, sorted, useStores } from './support.js';
import type { KVProviderUnderTest } from './types.js';

const TTL = 60000;

export function defineExpiryCases(provider: KVProviderUnderTest): void {
	describe('expiry', function() {
		const openStore = useStores(provider);

		test('an entry reads back until its expiry and is absent after it, in get and getAll', async function() {
			freezeClock(START_MOMENT);
			const store = await openStore();
			await store.set(EXPIRING_ARENA, 'message-1', START_MOMENT.valueOf(), { ttl: TTL });
			await store.set(EXPIRING_ARENA, 'message-2', 'kept', { ttl: TTL * 10 });

			advanceClock(TTL);
			expect(await store.get(EXPIRING_ARENA, 'message-1')).toBe(START_MOMENT.valueOf());

			advanceClock(1);
			expect(await store.get(EXPIRING_ARENA, 'message-1')).toBeUndefined();
			expect(await store.getAll(EXPIRING_ARENA)).toEqual({ 'message-2': 'kept' });
		});

		test('an entry stored with a ttl of zero expires once the clock moves on', async function() {
			freezeClock(START_MOMENT);
			const store = await openStore();
			await store.set(EXPIRING_ARENA, 'message-1', 1, { ttl: 0 });

			expect(await store.get(EXPIRING_ARENA, 'message-1')).toBe(1);
			advanceClock(1);
			expect(await store.get(EXPIRING_ARENA, 'message-1')).toBeUndefined();
		});

		test('a later set without a ttl keeps the entry for good, where the store keeps both in one arena', async function() {
			freezeClock(START_MOMENT);
			const store = await openStore();
			const rule = provider.ttlArenas;
			switch (rule) {
				case 'any':
					await store.set('knownPeers', 'peer', 'first', { ttl: TTL });
					await store.set('knownPeers', 'peer', 'second');
					advanceClock(TTL * 10);
					expect(await store.get('knownPeers', 'peer')).toBe('second');
					break;
				case 'declared':
					await store.set(EXPIRING_ARENA, 'peer', 'first', { ttl: TTL });
					await expect(store.set(EXPIRING_ARENA, 'peer', 'second')).rejects.toEqual(expect.objectContaining({ code: 'KV_TTL_ARENA_MISMATCH' }));
					await expect(store.set('knownPeers', 'peer', 'first', { ttl: TTL })).rejects.toEqual(expect.objectContaining({ code: 'KV_TTL_ARENA_MISMATCH' }));
					expect(await store.get(EXPIRING_ARENA, 'peer')).toBe('first');
					break;
				default:
					assertNever(rule);
			}
		});

		test('a later set with a ttl moves the expiry', async function() {
			freezeClock(START_MOMENT);
			const store = await openStore();
			await store.set(EXPIRING_ARENA, 'peer', 'first', { ttl: TTL });
			advanceClock(TTL);
			await store.set(EXPIRING_ARENA, 'peer', 'second', { ttl: TTL });

			advanceClock(TTL);
			expect(await store.get(EXPIRING_ARENA, 'peer')).toBe('second');
			advanceClock(1);
			expect(await store.get(EXPIRING_ARENA, 'peer')).toBeUndefined();
		});

		test('list leaves an expired entry out', async function() {
			freezeClock(START_MOMENT);
			const store = await openStore();
			await store.set(EXPIRING_ARENA, 'expiring', 1, { ttl: TTL });
			await store.set(EXPIRING_ARENA, 'lasting', 2, { ttl: TTL * 10 });
			advanceClock(TTL + 1);

			const expected = provider.expiredEntries;
			switch (expected) {
				case 'forgotten-on-read':
					expect(sorted(await store.list(EXPIRING_ARENA))).toEqual(['expiring', 'lasting']);
					expect(await store.get(EXPIRING_ARENA, 'expiring')).toBeUndefined();
					break;
				case 'absent':
					break;
				default:
					assertNever(expected);
			}
			expect(await store.list(EXPIRING_ARENA)).toEqual(['lasting']);
		});

		test('an exclusive create takes the key of an expired entry', async function() {
			freezeClock(START_MOMENT);
			const store = await openStore();
			await store.set(EXPIRING_ARENA, 'message-1', 1, { exclusiveCreate: true, ttl: TTL });
			advanceClock(TTL + 1);

			await store.set(EXPIRING_ARENA, 'message-1', 2, { exclusiveCreate: true, ttl: TTL });

			expect(await store.get(EXPIRING_ARENA, 'message-1')).toBe(2);
			advanceClock(TTL + 1);
			expect(await store.get(EXPIRING_ARENA, 'message-1')).toBeUndefined();
		});
	});
}
