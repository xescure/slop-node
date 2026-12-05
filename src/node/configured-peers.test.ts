import { describe, expect, onTestFinished, test, vi } from 'vitest';
import * as KeetaNet from '@keetanetwork/keetanet-client';
import type { Account } from '@keetanetwork/keetanet-client/lib/account.js';
import type { P2PPeer } from '@keetanetwork/keetanet-client/lib/p2p.js';
import { NO_REPRESENTATIVES } from '../testing/network.js';
import { useSDKNodes } from '../testing/sdk.js';
import type { ServingNode } from '../testing/sdk.js';
import { runPeerMonitorOnce } from '../testing/peer-monitor.js';
import { P2PInternals } from '../upstream/internals.js';
import { MemoryLedgerStorage } from '../ledger/storage/memory/driver.js';
import { formatManualPeer, getConfigFromEnv, localNodeConfig, manualPeerOf } from './config.js';
import type { Environment } from './config.js';
import { LocalNode } from './local.js';
import { closeStorage, openStorage } from './storage.js';

const lib = KeetaNet.lib;

const nodes = useSDKNodes();

/** A second representative of the seed the first node votes with. */
const SECOND: Environment = { KEETANET_LOCAL_NODE_SEED_INDEX: '1' };

function keyOf(account: Account): string {
	return(account.publicKeyString.get());
}

function representativeKeys(peers: readonly P2PPeer[]): string[] {
	return(peers.flatMap(function(peer): string[] {
		if (peer.kind !== lib.Node.Kind.REPRESENTATIVE) {
			return([]);
		}
		return([keyOf(peer.key)]);
	}).sort());
}

/** The node as another names it in KEETANET_LOCAL_NODE_MANUAL_PEERS, signed or not. */
async function peerSettingOf(serving: ServingNode, signed: boolean): Promise<string> {
	const peer = manualPeerOf(await serving.node.switch.getOutgoingGreetingInfo());
	if (peer === undefined) {
		throw(new Error('the node advertises no valid peer record'));
	}
	if (signed) {
		return(formatManualPeer(peer));
	}
	return(`${keyOf(peer.key)}@${peer.endpoints.api}|${peer.endpoints.p2p}`);
}

describe('peers configured through the environment', function() {
	test('are dialed only once the node runs, so that it greets them with where it listens', async function() {
		const first = await nodes.start(await nodes.environmentFor('memory'));
		const config = getConfigFromEnv(await nodes.environmentFor('memory', { ...SECOND, KEETANET_LOCAL_NODE_MANUAL_PEERS: await peerSettingOf(first, true) }), NO_REPRESENTATIVES);
		const second = new LocalNode(localNodeConfig(config, { storageDriver: new MemoryLedgerStorage(), kv: null, log: new lib.Log() }));
		onTestFinished(function() {
			return(second.stop());
		});

		await second.switch.wait();
		expect(await second.switch.config.kv.getAll('knownPeers')).toEqual({});
		expect(await first.node.switch.config.kv.getAll('potentialPeers')).toEqual({});

		await second.run();
		await second.switch.wait();
		expect(representativeKeys(await second.switch.peers())).toEqual([keyOf(first.representative)]);
		const [greeted, ...others] = await first.node.switch.peers({ includeUnverified: true });
		expect(others).toEqual([]);
		expect(greeted).toMatchObject({ endpoints: second.config.endpoints });
		expect(representativeKeys([greeted ?? { kind: lib.Node.Kind.PARTICIPANT, id: '' }])).toEqual([keyOf(config.representative)]);
	});

	/*
	 * After dialing, the switch records a manual peer as given
	 * [Keeta TS] index.js:75865-75874, 79417-79449, and reads back as known
	 * only a record that carries a valid signature
	 * [Keeta TS] index.js:79639-79643, 78735-78774. The peer's own greeting
	 * reaches the node when the peer's monitor dials the node it learned of
	 * [Keeta TS] index.js:78464-78480; the switch then drops the unsigned
	 * record for the signed one [Keeta TS] index.js:79300-79305, 79365, and
	 * its own monitor reaches the peer by that.
	 */
	test('without a signature are reached, and verified by the advertisement they greet with', async function() {
		const first = await nodes.start(await nodes.environmentFor('memory'));
		const second = await nodes.start(await nodes.environmentFor('memory', { ...SECOND, KEETANET_LOCAL_NODE_MANUAL_PEERS: await peerSettingOf(first, false) }));
		await second.node.switch.wait();
		// The greeting is learned once the switch has read the sender's voting weight [Keeta TS] index.js:79799-79805.
		await vi.waitFor(async function() {
			expect(representativeKeys(await first.node.switch.peers({ includeUnverified: true }))).toEqual([keyOf(second.representative)]);
		}, { timeout: 5000, interval: 50 });

		await runPeerMonitorOnce(first.node.switch);
		await runPeerMonitorOnce(second.node.switch);

		await vi.waitFor(async function() {
			const [verified, ...others] = await second.node.switch.peers();
			expect(others).toEqual([]);
			expect(verified).toEqual(manualPeerOf(await first.node.switch.getOutgoingGreetingInfo()));
		}, { timeout: 5000, interval: 50 });
	});

	test('are dialed by a node voting on the test network, where this node may vote with peers, and greet it back', async function() {
		const onTest: Environment = { KEETANET_LOCAL_NODE_NETWORK: 'test', KEETANET_LOCAL_NODE_LEDGER_WRITE_MODE: 'read-write' };
		const first = await nodes.start(await nodes.environmentFor('postgres', onTest));
		const second = await nodes.start(await nodes.environmentFor('postgres', { ...onTest, ...SECOND, KEETANET_LOCAL_NODE_MANUAL_PEERS: await peerSettingOf(first, true) }));

		await second.node.switch.wait();

		expect(representativeKeys(await second.node.switch.peers())).toEqual([keyOf(first.representative)]);
		// The greeting is learned once the switch has read the sender's voting weight [Keeta TS] index.js:79311-79313.
		await vi.waitFor(async function() {
			expect(representativeKeys(await first.node.switch.peers({ includeUnverified: true }))).toEqual([keyOf(second.representative)]);
		}, { timeout: 5000, interval: 50 });
	});

	test('are remembered across a restart when the node keeps its state in Postgres', async function() {
		const first = await nodes.start(await nodes.environmentFor('memory'));
		const environment = await nodes.environmentFor('postgres', SECOND);
		const second = await nodes.start({ ...environment, KEETANET_LOCAL_NODE_MANUAL_PEERS: await peerSettingOf(first, true) });
		await second.node.switch.wait();
		await second.stop();

		const restarted = await nodes.start(environment);

		expect(restarted.node.config.manualPeers).toEqual([]);
		expect(representativeKeys(await restarted.node.switch.peers())).toEqual([keyOf(first.representative)]);
	});

	test('are listed after a restart that finds a record without a signature beside the greeting signed by the peer', async function() {
		const first = await nodes.start(await nodes.environmentFor('memory'));
		const environment = await nodes.environmentFor('postgres', SECOND);
		const second = await nodes.start({ ...environment, KEETANET_LOCAL_NODE_MANUAL_PEERS: await peerSettingOf(first, true) });
		await second.node.switch.wait();
		await second.stop();

		// As a node that recorded the peer before it kept greetings left its store.
		const advertisement = await first.node.switch.getOutgoingGreetingInfo();
		const peer = manualPeerOf(advertisement);
		if (peer === undefined) {
			throw(new Error('the node advertises no valid peer record'));
		}
		const key = keyOf(peer.key);
		const storage = openStorage(getConfigFromEnv(environment, NO_REPRESENTATIVES).storage);
		if (storage.kind !== 'postgres') {
			throw(new Error('the node keeps no store of its own'));
		}
		await storage.kv.set('knownPeers', key, P2PInternals.P2PPeerToJSO({ kind: peer.kind, key: peer.key, endpoints: peer.endpoints, preferUpdates: peer.preferUpdates, certificate: null }));
		await storage.kv.set('potentialPeers', key, advertisement);
		await closeStorage(storage);
		// Gone, so that no new greeting records it again.
		await first.stop();

		const restarted = await nodes.start(environment);

		expect(representativeKeys(await restarted.node.switch.peers())).toEqual([keyOf(first.representative)]);
	});

	/*
	 * The peer monitor dials a few of the peers the node learned of but has
	 * not reached, each run [Keeta TS] index.js:78464-78480, and keeps one as
	 * known once it answers the greeting with the key it was dialed for
	 * [Keeta TS] index.js:76110-76143, 75865-75874.
	 */
	test('learned of are dialed by the peer monitor, and known once they answer', async function() {
		const first = await nodes.start(await nodes.environmentFor('memory'));
		const second = await nodes.start(await nodes.environmentFor('memory', SECOND));

		// As the peers' exchange of advertisements leaves one.
		await second.node.switch.config.kv.set('potentialPeers', keyOf(first.representative), await first.node.switch.getOutgoingGreetingInfo());
		expect(representativeKeys(await second.node.switch.peers())).toEqual([]);
		await runPeerMonitorOnce(second.node.switch);

		expect(representativeKeys(await second.node.switch.peers())).toEqual([keyOf(first.representative)]);
	});

	/*
	 * The node answers at its own address with the key it holds now, so a
	 * dial of an advertisement a key it had before signed there is never
	 * confirmed: the answer names another key, and the switch remembers the
	 * address as its own [Keeta TS] index.js:80126-80152, 75257-75272.
	 */
	test('learned of at the node\'s own address, under a key it had before, are never known', async function() {
		const first = await nodes.start(await nodes.environmentFor('memory'));
		const before = await nodes.start(await nodes.environmentFor('memory', { KEETANET_LOCAL_NODE_SEED_INDEX: '2' }));
		const pastSelf = await before.node.switch.getOutgoingGreetingInfo();
		const port = new URL(before.node.config.endpoints?.p2p ?? '').port;
		await before.stop();
		const second = await nodes.start(await nodes.environmentFor('memory', { ...SECOND, KEETANET_LOCAL_NODE_LISTEN_PORT: port }));

		// As the peers' exchange of advertisements leaves them, the node's own before it changed keys among them.
		await second.node.switch.config.kv.set('potentialPeers', keyOf(before.representative), pastSelf);
		await second.node.switch.config.kv.set('potentialPeers', keyOf(first.representative), await first.node.switch.getOutgoingGreetingInfo());
		await runPeerMonitorOnce(second.node.switch);

		expect(representativeKeys(await second.node.switch.peers())).toEqual([keyOf(first.representative)]);
		expect(Object.keys(await second.node.switch.config.kv.getAll('knownPeers'))).not.toContain(keyOf(before.representative));
	});

	test('are told to post staples over HTTP when the node prefers it', async function() {
		const first = await nodes.start(await nodes.environmentFor('memory'));
		const second = await nodes.start(await nodes.environmentFor('memory', { ...SECOND, KEETANET_LOCAL_NODE_PREFER_UPDATES: 'http', KEETANET_LOCAL_NODE_MANUAL_PEERS: await peerSettingOf(first, true) }));

		await second.node.switch.wait();

		expect(representativeKeys(await first.node.switch.peers({ includeUnverified: true }))).toEqual([keyOf(second.representative)]);
		expect(await first.node.switch.peers({ includeUnverified: true })).toMatchObject([{ preferUpdates: 'http' }]);
	});
});
