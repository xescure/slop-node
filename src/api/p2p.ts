import * as KeetaNet from '@keetanetwork/keetanet-client';
import type { Node } from '@keetanetwork/keetanet-client/lib/node/index.js';
import type { P2PConnection, P2PPeer, P2PPeerRep, P2PSwitch } from '@keetanetwork/keetanet-client/lib/p2p.js';
import type { JSONSerializableObject } from '@keetanetwork/keetanet-client/lib/utils/conversion.js';
import { nodeNetworkClosedToP2P } from '../node/config.js';
import { P2PInternals, transportHostOf } from '../upstream/internals.js';
import { assertNever } from '../util/assert-never.js';
import type { DeclaredP2PGroup, DeclaredResult } from './declared.js';
import { asPayload, requiredObject, requiredString } from './payload.js';
import { definePOST } from './route.js';
import type { APIRequest, Route } from './route.js';

const lib = KeetaNet.lib;

/** How many messages posted over HTTP each switch is handling; every copy of a node shares the node's switch. */
const postedHandled = new WeakMap<P2PSwitch, number>();

function postedHandledBy(p2pSwitch: P2PSwitch): number {
	return(postedHandled.get(p2pSwitch) ?? 0);
}

/**
 * A representative's advertisement, kept to what its signature covers
 * [Keeta TS] index.js:78718-78734, and that advertisement as the switch
 * serializes one [Keeta TS] index.js:78923-78954.
 */
type SignedAdvertisement = {
	readonly peer: P2PPeerRep;
	readonly serialized: JSONSerializableObject;
};

/**
 * The advertisement, if it is a representative's whose signature covers it
 * [Keeta TS] index.js:78817-78922, 78735-78784. Only a representative sends
 * over HTTP [Keeta TS] index.js:76289-76293, 80130-80132, and the switch
 * keeps only a representative's advertisement as a peer
 * [Keeta TS] index.js:79806-79809.
 *
 * The parser passes on the advertisement's endpoints object as it is
 * [Keeta TS] index.js:78859, and the switch reads a "filter" beside the
 * advertisement [Keeta TS] index.js:76164-76168; neither is signed, so they
 * are dropped. The switch keeps a filter under the connection's name
 * [Keeta TS] index.js:76199-76202, which for an HTTP connection is
 * the representative and its API endpoint [Keeta TS] index.js:80089-80100,
 * the name of the node's own connection to that representative too: anyone
 * replaying a representative's advertisement with a filter would otherwise
 * stop the node sending it every staple outside the filter. A peer that
 * filters does so on its own WebSocket, whose name is its socket's
 * [Keeta TS] index.js:80282-80289.
 */
function signedAdvertisementOf(advertisement: unknown): SignedAdvertisement | undefined {
	let parsed: P2PPeer | null;
	try {
		parsed = P2PInternals.P2PPeerFromJSO(advertisement);
	} catch {
		return(undefined);
	}
	if (parsed === null || parsed.kind !== lib.Node.Kind.REPRESENTATIVE) {
		return(undefined);
	}
	const peer: P2PPeerRep = { ...parsed, endpoints: { p2p: parsed.endpoints.p2p, api: parsed.endpoints.api } };
	return({ peer, serialized: P2PInternals.P2PPeerToJSO(peer) });
}

/** A message as the switch reads it [Keeta TS] index.js:80332-80370. */
type ReadMessage = {
	readonly id: string;
	readonly type: string;
	readonly data: unknown;
	readonly ttl: number | undefined;
};

function readMessage(message: Buffer): ReadMessage | undefined {
	let read: ReturnType<typeof lib.P2P.parseJSONMessage>;
	try {
		read = lib.P2P.parseJSONMessage(message);
	} catch {
		return(undefined);
	}
	if (!read.valid) {
		return(undefined);
	}
	const data: unknown = read.data;
	return({ id: read.id, type: read.type, data, ttl: read.ttl });
}

/** Whether the message asks to be passed on to the receiver's other peers [Keeta TS] index.js:74587-74595. */
function isRelayed(message: ReadMessage): boolean {
	return(message.ttl !== undefined && message.ttl >= 1);
}

/**
 * A peer a representative passes on, with only what its signature covers
 * [Keeta TS] index.js:78718-78734. The switch keeps a peer it may use as a
 * potential peer [Keeta TS] index.js:76466-76478, 79365, its monitor dials
 * it, and it keeps it as a known peer once it is reached
 * [Keeta TS] index.js:78464-78480, 79417-79449. A representative of
 * 0.19.5 or later passes peers on only on a WebSocket, and to another
 * representative only in its answer to a greeting
 * [Keeta TS] index.js:75943-75958, so none posts one here; the route takes
 * one as the switch takes one from any connection it has identified
 * [Keeta TS] index.js:76466-76478, and always with a TTL of 0, so one asking
 * to be passed on is refused.
 */
function republishedPeer(message: ReadMessage): Buffer | undefined {
	const advertisement = signedAdvertisementOf(message.data);
	if (advertisement === undefined || isRelayed(message)) {
		return(undefined);
	}
	return(Buffer.from(JSON.stringify({ id: message.id, peer: advertisement.serialized, ttl: message.ttl })));
}

/** What a representative posts over HTTP, as the node takes it. */
type PostedMessage =
	/** A staple or a peer it passes on, to hand the switch. */
	| { readonly kind: 'message'; readonly buffer: Buffer }
	/** Its greeting as the message, which it sends to greet the node and to probe it. */
	| { readonly kind: 'greeting' }
	| { readonly kind: 'refused' };

/**
 * The message as the node takes it, if it is one a representative posts
 * over HTTP: a staple [Keeta TS] index.js:74699-74704, 74600, a peer it
 * passes on, which only representatives before 0.19.5 post, or its greeting
 * [Keeta TS] index.js:76110-76118, 78558-78559. The sender's greeting
 * arrives as the greeting field too, of which the signed part is taken; a
 * greeting as the message is not handed to the switch, which would handle
 * it as it comes [Keeta TS] index.js:76431-76455, 76146-76220, filter
 * included, and under whatever advertisement it carries.
 * No node sends a test message, which the switch only answers
 * [Keeta TS] index.js:76485-76488, and the node acts on no other type
 * [Keeta TS] index.js:74510-74606.
 */
function postedMessage(text: string): PostedMessage {
	const buffer = Buffer.from(text);
	const message = readMessage(buffer);
	if (message === undefined) {
		return({ kind: 'refused' });
	}
	switch (message.type) {
		case 'add':
			return({ kind: 'message', buffer });
		case 'peer': {
			const peer = republishedPeer(message);
			if (peer === undefined) {
				return({ kind: 'refused' });
			}
			return({ kind: 'message', buffer: peer });
		}
		case 'greeting':
			return({ kind: 'greeting' });
		default:
			return({ kind: 'refused' });
	}
}

/**
 * The sender's greeting, as the switch receives one on a connection
 * [Keeta TS] index.js:76100-76104. Its ID is the hash of what the
 * advertisement's signature covers [Keeta TS] index.js:78718-78734 rather
 * than a fresh one, so that the switch's check for messages it has seen
 * [Keeta TS] index.js:76403-76423 handles a sender's greeting once while that
 * check remembers it, not once for every message the sender posts, nor once
 * for every encoding of its signature: handling a greeting reads the
 * sender's voting weight to decide whether to keep it
 * [Keeta TS] index.js:76190, 79311-79313.
 */
function greetingMessage(advertisement: SignedAdvertisement): Buffer {
	const { peer, serialized } = advertisement;
	const signed = [peer.kind, peer.endpoints.p2p, peer.endpoints.api, peer.preferUpdates, peer.key.publicKeyString.get(), peer.network?.toString() ?? null];
	const digest = Buffer.from(lib.Utils.Hash.Hash(Buffer.from(JSON.stringify(signed)))).toString('hex');
	return(Buffer.from(JSON.stringify({ id: `greeting-${digest}`, greeting: serialized, ttl: 0 })));
}

/**
 * A failure here has no request left to answer, so it is logged. The node
 * waits for the message as it stops, as for one that arrived on a WebSocket,
 * since both reach the same switch (src/node/messages.ts).
 */
async function receive(node: Node, connection: P2PConnection, message: Buffer): Promise<void> {
	const p2pSwitch = node.switch;
	postedHandled.set(p2pSwitch, postedHandledBy(p2pSwitch) + 1);
	try {
		await p2pSwitch.recvMessageFromPeer(connection, message);
	} catch (error) {
		node.log.error('P2P', 'Handling a message posted over HTTP failed:', error);
	} finally {
		postedHandled.set(p2pSwitch, postedHandledBy(p2pSwitch) - 1);
	}
}

function deliver(node: Node, connection: P2PConnection, message: Buffer): void {
	void receive(node, connection, message);
}

type MessageAnswer = DeclaredResult<DeclaredP2PGroup['message']['POST']>;

/**
 * Every answer names the key the node holds, as a representative's does
 * [Keeta TS] api/p2p.d.ts, since the sender takes an answer without it, or
 * with another key, as the peer not reached: anyone can sign an
 * advertisement naming another node's endpoints
 * [Keeta TS] index.js:80126-80152.
 */
function answer(node: Node, success: boolean, peers?: JSONSerializableObject[]): MessageAnswer {
	const answered: MessageAnswer = { success };
	const key = node.config.ledgerPrivateKey;
	if (key !== undefined) {
		answered.key = key.publicKeyString.get();
	}
	if (peers !== undefined) {
		answered.peers = peers;
	}
	return(answered);
}

/**
 * A peer-to-peer message a representative posts over HTTP, with its own
 * advertisement as the greeting [Keeta TS] index.js:75467-75471. The message
 * reaches the switch on a connection to the sender, as the sender's greeting
 * and then the message, since the switch handles a greeting on an HTTP
 * connection even from a peer it knows [Keeta TS] index.js:76431-76445. The
 * connection is inbound, so the switch never sends on it
 * [Keeta TS] index.js:80126-80129, 75943-75950.
 *
 * A valid advertisement reaches the switch as the sender's greeting whatever
 * the message is. A sender greets the node with its greeting as the message,
 * both when it dials the node and when it probes it, and learns from the
 * answer the peers the node lists [Keeta TS] index.js:76118-76143,
 * 78552-78575, which the switch names [Keeta TS] index.js:75236-75242: the
 * answer lists them, and takes the greeting.
 *
 * The answer says whether the message was taken: the greeting a valid
 * advertisement and the message one a representative posts over HTTP. The
 * switch handles it after the answer, as it handles a message on a WebSocket
 * without the sender waiting [Keeta TS] index.js:80222-80229. It must:
 * handling a staple syncs the node [Keeta TS] index.js:74578, which waits
 * for the node's own posts to peers [Keeta TS] index.js:74483-74489,
 * 75642-75645, so two nodes each handling the other's post before answering
 * it would each wait for the other.
 *
 * The message does not wait for the greeting: the connection already carries
 * the sender's advertisement [Keeta TS] index.js:80079-80088, and the
 * messages one sender posts are handled in the order they arrive, as on a
 * WebSocket, rather than a message whose greeting the switch has already
 * seen overtaking the one before it.
 *
 * A node whose network is closed to its peer-to-peer surface
 * (networkClosedToP2P) refuses every message unread: the greeting alone
 * would make the sender a candidate peer the node remembers
 * [Keeta TS] index.js:76190, 79365. So does a node handling as
 * many messages posted over HTTP as its peer limits allow.
 */
async function handleMessage(request: APIRequest, body: unknown): Promise<MessageAnswer> {
	const node = request.node;
	if (nodeNetworkClosedToP2P(node.config.network, node.ledger.ledgerWriteMode) !== undefined || postedHandledBy(node.switch) >= request.peerLimits.postedMessages) {
		return(answer(node, false));
	}
	const payload = asPayload(body);
	const text = requiredString(payload, 'message');
	const advertisement = signedAdvertisementOf(requiredObject(payload, 'greeting'));
	if (advertisement === undefined || advertisement.peer.network !== node.config.network) {
		return(answer(node, false));
	}
	const connection = new P2PInternals.HTTPConnection(advertisement.peer, transportHostOf(node.switch));
	deliver(node, connection, greetingMessage(advertisement));
	const message = postedMessage(text);
	switch (message.kind) {
		case 'greeting':
			return(answer(node, true, await node.switch.greetingPeerList()));
		case 'message':
			deliver(node, connection, message.buffer);
			return(answer(node, true));
		case 'refused':
			return(answer(node, false));
		default:
			return(assertNever(message));
	}
}

/** The routes peers use to reach the node over HTTP, below /p2p. */
export const p2pRoutes: readonly Route[] = [
	definePOST('/p2p/message', handleMessage, 'none')
];
