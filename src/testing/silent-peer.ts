import http from 'node:http';
import { onTestFinished } from 'vitest';
import type { Account } from '@keetanetwork/keetanet-client/lib/account.js';
import { P2P_PATH } from '../node/peers.js';

/**
 * A representative's endpoint that takes a node's greeting, posted over HTTP
 * as representatives reach each other [Keeta TS] index.js:76280-76311,
 * 75456-75480, and never answers it.
 */
export type SilentPeer = {
	/** The peer as KEETANET_LOCAL_NODE_MANUAL_PEERS names it, unsigned. */
	readonly setting: string;
	/** Resolves once a node that dialed the peer has posted its greeting, and so waits for the answer. */
	readonly greeted: Promise<void>;
};

const MESSAGE_PATH = '/api/p2p/message';

/** Listens on the loopback interface until the test ends. */
export async function startSilentPeer(key: Account): Promise<SilentPeer> {
	const server = http.createServer();
	const greeted = new Promise<void>(function(resolve) {
		server.on('request', function(request: http.IncomingMessage): void {
			if (request.method === 'POST' && request.url === MESSAGE_PATH) {
				// Read, so that the sender's whole post arrives, and never answered.
				request.resume();
				resolve();
			}
		});
	});
	await new Promise<void>(function(resolve, reject) {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', resolve);
	});
	onTestFinished(async function() {
		server.closeAllConnections();
		await new Promise<void>(function(resolve) {
			server.close(function() {
				resolve();
			});
		});
	});
	const address = server.address();
	if (address === null || typeof address === 'string') {
		throw(new Error('the silent peer has no port'));
	}
	const origin = `127.0.0.1:${String(address.port)}`;
	return({ setting: `${key.publicKeyString.get()}@http://${origin}/api|ws://${origin}${P2P_PATH}`, greeted });
}
