import type { P2PSwitch } from '@keetanetwork/keetanet-client/lib/p2p.js';

/**
 * Runs the switch's peer monitor once, as its timer would every 30 seconds:
 * it probes the representatives the node has reached and dials a few it has
 * only learned of [Keeta TS] index.js:75513-75515, 78464-78480. The switch's
 * typings leave the method out as internal, so it is checked to be there.
 */
export async function runPeerMonitorOnce(p2pSwitch: P2PSwitch): Promise<void> {
	const run: unknown = Reflect.get(p2pSwitch, 'runPeerMonitorOnce');
	if (typeof run !== 'function') {
		throw(new Error('the switch no longer has runPeerMonitorOnce'));
	}
	const running: unknown = Reflect.apply(run, p2pSwitch, []);
	await Promise.resolve(running);
}
