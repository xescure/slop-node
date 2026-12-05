import type http from 'node:http';
import * as KeetaNet from '@keetanetwork/keetanet-client';
import type { LedgerStorageBase, computeLedgerEffect, addTimeStatistic } from '@keetanetwork/keetanet-client/lib/ledger/common.js';
import type { computeEffectOfBlocks } from '@keetanetwork/keetanet-client/lib/ledger/effects.js';
import type { KVStorageProviderMemory } from '@keetanetwork/keetanet-client/lib/kv/kv_memory.js';
import type { IdempotentKey } from '@keetanetwork/keetanet-client/lib/ledger/index.js';
import type { P2PHttpConnection as HTTPConnectionClass, P2PPeerFromJSO, P2PPeerToJSO, P2PSwitch, P2PWebSocket } from '@keetanetwork/keetanet-client/lib/p2p.js';
import type { StatsPending as StatsPendingClass } from '@keetanetwork/keetanet-client/lib/stats.js';
import type { checkPeerEndpoints } from '@keetanetwork/keetanet-client/lib/utils/peer-endpoint.js';
import type { P2PTransportHost } from '@keetanetwork/keetanet-client/lib/p2p/transport.js';

export type LedgerInternalsAPI = {
	readonly LedgerStorageBase: typeof LedgerStorageBase;
	readonly computeEffectOfBlocks: typeof computeEffectOfBlocks;
	readonly computeLedgerEffect: typeof computeLedgerEffect;
	readonly addTimeStatistic: typeof addTimeStatistic;
	readonly IdempotentKey: typeof IdempotentKey;
};

const requiredInternals = {
	LedgerStorageBase: true,
	computeEffectOfBlocks: true,
	computeLedgerEffect: true,
	addTimeStatistic: true,
	IdempotentKey: true
} satisfies Record<keyof LedgerInternalsAPI, true>;

function findMissingInternals(candidate: object | undefined, required: object): string[] {
	return(Object.keys(required).filter(function(name) {
		return(candidate === undefined || Reflect.get(candidate, name) === undefined);
	}));
}

// The published package does not export these; patches/ adds them to lib.
const exposed: object | undefined = KeetaNet.lib.LedgerInternals;
const missing = findMissingInternals(exposed, requiredInternals);
if (missing.length > 0) {
	throw(new Error(`upstream ledger internals are not exposed: ${missing.join(', ')}`));
}

export const LedgerInternals: LedgerInternalsAPI = KeetaNet.lib.LedgerInternals;

export type KVInternalsAPI = {
	readonly KVStorageProviderMemory: typeof KVStorageProviderMemory;
};

const requiredKVInternals = {
	KVStorageProviderMemory: true
} satisfies Record<keyof KVInternalsAPI, true>;

// The published package exports no key-value store; patches/ adds the memory one to lib.
const exposedKV: object | undefined = KeetaNet.lib.KVInternals;
const missingKV = findMissingInternals(exposedKV, requiredKVInternals);
if (missingKV.length > 0) {
	throw(new Error(`upstream key-value internals are not exposed: ${missingKV.join(', ')}`));
}

export const KVInternals: KVInternalsAPI = KeetaNet.lib.KVInternals;

/** The parts of a socket of the bundled "ws" server that the node and its tests use. */
export type BundledWebSocket = {
	once(event: 'message', listener: () => void): unknown;
	terminate(): void;
};

/** What the server is told of a socket asking to upgrade. */
export type BundledUpgradeInfo = { readonly req: http.IncomingMessage };

export type BundledWebSocketServerOptions = {
	readonly server: http.Server;
	readonly path: string;
	readonly maxPayload: number;
	/** With two parameters, the server upgrades once told so, and otherwise answers with the status given. */
	readonly verifyClient?: (info: BundledUpgradeInfo, callback: (verified: boolean, code?: number) => void) => void;
};

/** The parts of the bundled "ws" 8 WebSocketServer that the node uses. */
export type BundledWebSocketServer = {
	readonly clients: ReadonlySet<BundledWebSocket>;
	on(event: 'connection', listener: (socket: BundledWebSocket, request: http.IncomingMessage) => void): unknown;
	on(event: 'error', listener: (error: Error) => void): unknown;
	close(callback: (error?: Error) => void): void;
};

export type BundledWebSocketServerConstructor = new (options: BundledWebSocketServerOptions) => BundledWebSocketServer;

export type P2PInternalsAPI = {
	readonly P2PWebSocket: typeof P2PWebSocket;
	readonly HTTPConnection: typeof HTTPConnectionClass;
	readonly P2PPeerFromJSO: typeof P2PPeerFromJSO;
	readonly P2PPeerToJSO: typeof P2PPeerToJSO;
	readonly P2P_WEBSOCKET_MAX_PAYLOAD_BYTES: number;
	readonly WebSocketServer: BundledWebSocketServerConstructor;
	readonly checkPeerEndpoints: typeof checkPeerEndpoints;
	readonly P2P_TTL_ARENAS: readonly string[];
};

const requiredP2PInternals = {
	P2PWebSocket: true,
	HTTPConnection: true,
	P2PPeerFromJSO: true,
	P2PPeerToJSO: true,
	P2P_WEBSOCKET_MAX_PAYLOAD_BYTES: true,
	WebSocketServer: true,
	checkPeerEndpoints: true,
	P2P_TTL_ARENAS: true
} satisfies Record<keyof P2PInternalsAPI, true>;

// The published package exports only the switch; patches/ adds its connection classes, the "ws" it bundles and its peer address check to lib.
const exposedP2P: object | undefined = KeetaNet.lib.P2PInternals;
const missingP2P = findMissingInternals(exposedP2P, requiredP2PInternals);
if (missingP2P.length > 0) {
	throw(new Error(`upstream peer-to-peer internals are not exposed: ${missingP2P.join(', ')}`));
}

/*
 * The client's typings name the server through "ws", whose types the package
 * does not ship, so it is checked to be the server class before it is given
 * the type of the parts the node uses.
 */
function isWebSocketServerConstructor(candidate: unknown): candidate is BundledWebSocketServerConstructor {
	return(typeof candidate === 'function' && candidate.name === 'WebSocketServer');
}

const exposedWebSocketServer: unknown = KeetaNet.lib.P2PInternals.WebSocketServer;
if (!isWebSocketServerConstructor(exposedWebSocketServer)) {
	throw(new Error('the exposed WebSocketServer is not the bundled "ws" server'));
}

export const P2PInternals: P2PInternalsAPI = {
	P2PWebSocket: KeetaNet.lib.P2PInternals.P2PWebSocket,
	HTTPConnection: KeetaNet.lib.P2PInternals.HTTPConnection,
	P2PPeerFromJSO: KeetaNet.lib.P2PInternals.P2PPeerFromJSO,
	P2PPeerToJSO: KeetaNet.lib.P2PInternals.P2PPeerToJSO,
	P2P_WEBSOCKET_MAX_PAYLOAD_BYTES: KeetaNet.lib.P2PInternals.P2P_WEBSOCKET_MAX_PAYLOAD_BYTES,
	WebSocketServer: exposedWebSocketServer,
	checkPeerEndpoints: KeetaNet.lib.P2PInternals.checkPeerEndpoints,
	P2P_TTL_ARENAS: KeetaNet.lib.P2PInternals.P2P_TTL_ARENAS
};

export type { P2PTransportHost };

/** The members of the switch its connection classes call, which its typings leave out as internal. */
const TRANSPORT_HOST_METHODS = ['_countPeerFailure', '_postToPeer', '_ownKeyString', '_recordSelfEndpoint', '_webSocketPingInterval', '_connectionAlive', 'registerConnection', 'unregisterConnection', 'recvMessageFromPeer'] as const satisfies readonly (keyof P2PTransportHost)[];

function isTransportHost(candidate: P2PSwitch): candidate is P2PSwitch & P2PTransportHost {
	const log: unknown = Reflect.get(candidate, '_log');
	if (typeof log !== 'object' || log === null) {
		return(false);
	}
	return(TRANSPORT_HOST_METHODS.every(function(name): boolean {
		return(typeof Reflect.get(candidate, name) === 'function');
	}));
}

/**
 * The switch as its connection classes take it: the switch is the host
 * they serve, but its typings leave out the members they call, so the
 * switch is checked to have them.
 */
export function transportHostOf(p2pSwitch: P2PSwitch): P2PTransportHost {
	if (!isTransportHost(p2pSwitch)) {
		throw(new Error('the switch no longer has the members its connection classes call'));
	}
	return(p2pSwitch);
}

/** How a switch takes and lets go of its connections; both are public in lib/p2p.d.ts. */
export type SwitchConnectionMethods = Pick<P2PSwitch, 'registerConnection' | 'unregisterConnection'>;

/** How a switch takes each message a connection delivers; public in lib/p2p.d.ts. */
export type SwitchReceiveMethod = Pick<P2PSwitch, 'recvMessageFromPeer'>;

const requiredSwitchMethods = {
	registerConnection: true,
	unregisterConnection: true,
	recvMessageFromPeer: true
} satisfies Record<keyof (SwitchConnectionMethods & SwitchReceiveMethod), true>;

const missingSwitchMethods = Object.keys(requiredSwitchMethods).filter(function(name): boolean {
	return(typeof Reflect.get(KeetaNet.lib.P2P.prototype, name) !== 'function');
});
if (missingSwitchMethods.length > 0) {
	throw(new Error(`the switch no longer has the methods the node wraps: ${missingSwitchMethods.join(', ')}`));
}

/**
 * Replaces, on this switch alone, the methods by which it takes and lets go
 * of connections with those the wrapper builds around its own; every caller,
 * upstream's connections included, then goes through them
 * [Keeta TS] index.js:76113-76131, 78540.
 */
export function wrapSwitchConnections(p2pSwitch: P2PSwitch, wrap: (upstream: SwitchConnectionMethods) => SwitchConnectionMethods): void {
	const wrapped = wrap({
		registerConnection: p2pSwitch.registerConnection.bind(p2pSwitch),
		unregisterConnection: p2pSwitch.unregisterConnection.bind(p2pSwitch)
	});
	p2pSwitch.registerConnection = wrapped.registerConnection;
	p2pSwitch.unregisterConnection = wrapped.unregisterConnection;
}

/**
 * Replaces, on this switch alone, the method by which it takes a message
 * with the one the wrapper builds around its own; a WebSocket hands it
 * every message [Keeta TS] index.js:76151-76158, as the route peers post
 * messages to does.
 */
export function wrapSwitchReceive(p2pSwitch: P2PSwitch, wrap: (upstream: SwitchReceiveMethod) => SwitchReceiveMethod): void {
	const wrapped = wrap({ recvMessageFromPeer: p2pSwitch.recvMessageFromPeer.bind(p2pSwitch) });
	p2pSwitch.recvMessageFromPeer = wrapped.recvMessageFromPeer;
}

function isStatsPendingConstructor(candidate: unknown): candidate is typeof StatsPendingClass {
	return(typeof candidate === 'function' && candidate.name === 'StatsPending' && KeetaNet.lib.Stats.prototype instanceof candidate);
}

/*
 * Every storage transaction carries upstream's own pending-statistics
 * accumulator, which Stats.merge consumes on commit. The package exports only
 * its subclass Stats, so the class is reached as that export's parent.
 * [Keeta TS] index.js:81003-81051, 71817-71825
 */
const statsParent: unknown = Object.getPrototypeOf(KeetaNet.lib.Stats);
if (!isStatsPendingConstructor(statsParent)) {
	throw(new Error('upstream StatsPending is no longer the parent class of lib.Stats'));
}

export const StatsPending: typeof StatsPendingClass = statsParent;
