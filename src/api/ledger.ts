import * as KeetaNet from '@keetanetwork/keetanet-client';
import type { Account } from '@keetanetwork/keetanet-client/lib/account.js';
import type { Endpoints } from '@keetanetwork/keetanet-client/config/index.js';
import type { P2PPeerReachability } from '@keetanetwork/keetanet-client/lib/p2p.js';
import { assertNever } from '../util/assert-never.js';
import { accountStates, requestedAccount } from './account.js';
import type { DeclaredLedgerGroup, DeclaredResult } from './declared.js';
import { historyPage } from './history.js';
import type { HistoryPage } from './history.js';
import { apiError, parseBlockHash, parseKeyAccount, parseLedgerSelector, readLedger } from './parameters.js';
import { defineGET } from './route.js';
import type { APIRequest, Route } from './route.js';

const lib = KeetaNet.lib;

/** [node-lite] adapted from getBlockByHash. */
function getBlockByHash(request: APIRequest, text: string): Promise<DeclaredResult<DeclaredLedgerGroup['block'][':blockhash']['GET']>> {
	const blockhash = parseBlockHash(text);
	const side = parseLedgerSelector(request.query);
	return(readLedger(request, 'block', async function(ledger) {
		return({ blockhash: blockhash.toString(), block: await ledger.getBlock(blockhash, side) });
	}));
}

/**
 * The block on the main ledger whose previous is the block named
 * [Keeta TS] index.js:60253-60261.
 * [node-lite] adapted from getBlockSuccessor.
 */
async function getBlockSuccessor(request: APIRequest, text: string): Promise<DeclaredResult<DeclaredLedgerGroup['block'][':blockhash']['successor']['GET']>> {
	const blockhash = parseBlockHash(text);
	return({ blockhash: blockhash.toString(), successorBlock: await request.node.ledger.getBlockFromPrevious(blockhash, 'main') });
}

type RepresentativeWeight = DeclaredResult<DeclaredLedgerGroup['representative']['GET']>;

async function representativeWeight(request: APIRequest, representative: Account): Promise<RepresentativeWeight> {
	return({ representative: representative.publicKeyString.get(), weight: await request.node.ledger.votingPower(representative) });
}

/** The node's own representative and its weight. [node-lite] adapted from getRepresentative. */
function getRepresentative(request: APIRequest): Promise<RepresentativeWeight> {
	const representative = request.node.config.ledgerPrivateKey;
	if (representative === undefined) {
		throw(apiError('API_REP_MISSING', 'This node has no representative'));
	}
	return(representativeWeight(request, representative));
}

/** [node-lite] adapted from getRepresentative. */
function getRepresentativeByAccount(request: APIRequest, text: string): Promise<RepresentativeWeight> {
	return(representativeWeight(request, parseKeyAccount(text)));
}

type RepresentativeEntry = DeclaredResult<DeclaredLedgerGroup['representatives']['GET']>['representatives'][number];

/**
 * How a representative the node lists answers: the node itself always does,
 * and a peer as the switch tells.
 */
type Answering = { readonly kind: 'self' } | { readonly kind: 'peer'; readonly reachability: P2PPeerReachability | null };

type AdvertisedRepresentative = { readonly key: Account; readonly endpoints: Endpoints; readonly answering: Answering };

/**
 * The smallest share of the peer monitor's probes a representative without
 * voting weight must have answered to be listed, as upstream's default has it
 * (representativesMinSuccessRate in [Keeta TS] lib/node/index.d.ts).
 */
export const REPRESENTATIVES_MIN_SUCCESS_RATE = 0.8;

/**
 * The representatives the node can name with their endpoints: itself first,
 * then each representative peer it holds a record of and has seen, however
 * long ago and whether or not it has reached the peer itself, with how the
 * peer answers [Keeta TS] index.js:76494-76531.
 */
async function advertisedRepresentatives(request: APIRequest): Promise<AdvertisedRepresentative[]> {
	const advertised: AdvertisedRepresentative[] = [];
	const { ledgerPrivateKey, endpoints } = request.node.config;
	if (ledgerPrivateKey !== undefined && endpoints?.api !== undefined && endpoints.p2p !== undefined) {
		advertised.push({ key: ledgerPrivateKey, endpoints: { api: endpoints.api, p2p: endpoints.p2p }, answering: { kind: 'self' } });
	}
	const peers = (await request.node.switch.peers({ includeStale: true, includeUnverified: true })).filter(function(peer) {
		return(peer.kind === lib.Node.Kind.REPRESENTATIVE);
	});
	const reachability = await request.node.switch.peerReachability(peers);
	for (const [index, peer] of peers.entries()) {
		if (peer.kind === lib.Node.Kind.REPRESENTATIVE) {
			advertised.push({ key: peer.key, endpoints: peer.endpoints, answering: { kind: 'peer', reachability: reachability[index] ?? null } });
		}
	}
	return(advertised);
}

/**
 * Whether a representative without voting weight is listed: anyone can make
 * a key and advertise it, so a peer is listed only once the peer monitor
 * has seen it answer at least REPRESENTATIVES_MIN_SUCCESS_RATE of its probes
 * and it answered the last time it was tried
 * (representativesMinSuccessRate in [Keeta TS] lib/node/index.d.ts,
 * index.js:75655-75657). A client adds such a representative only when the
 * list holds none with weight [Keeta TS] index.js:61353-61373.
 */
function listedWithoutWeight(answering: Answering): boolean {
	switch (answering.kind) {
		case 'self':
			return(true);
		case 'peer': {
			const { reachability } = answering;
			if (reachability === null || reachability.successRate === null) {
				return(false);
			}
			return(reachability.successRate >= REPRESENTATIVES_MIN_SUCCESS_RATE && reachability.answeredLastTime);
		}
		default:
			return(assertNever(answering));
	}
}

/**
 * Every representative the node knows of, with its weight and endpoints,
 * each once: itself and the representatives among its peers, current or
 * not, since a client takes this list to find representatives it does not
 * know yet [Keeta TS] index.js:61351-61396, leaving out a peer without
 * voting weight that has not answered reliably (listedWithoutWeight).
 * [node-lite] adapted from getAllRepresentatives.
 */
async function getAllRepresentatives(request: APIRequest): Promise<DeclaredResult<DeclaredLedgerGroup['representatives']['GET']>> {
	const advertised = await advertisedRepresentatives(request);
	return(readLedger(request, 'representatives', async function(ledger) {
		const seen = new Set<string>();
		const representatives: RepresentativeEntry[] = [];
		for (const { key, endpoints, answering } of advertised) {
			const representative = key.publicKeyString.get();
			if (seen.has(representative)) {
				continue;
			}
			seen.add(representative);
			const weight = await ledger.votingPower(key);
			if (weight > 0n || listedWithoutWeight(answering)) {
				representatives.push({ representative, weight, endpoints });
			}
		}
		return({ representatives });
	}));
}

/** The history of the whole ledger. [node-lite] adapted from getAccountHistory. */
function getHistory(request: APIRequest): Promise<HistoryPage> {
	return(historyPage(request, null, request.query['start']));
}

/**
 * The state of each account, in the order requested; a malformed account is
 * answered with its error in place of its state, and the client matches the
 * states to accounts by "account" [Keeta TS] index.js:59575-59578.
 * [node-lite] adapted from getAccountStates.
 */
function getAccountStates(request: APIRequest, list: string): Promise<DeclaredResult<DeclaredLedgerGroup['accounts'][':accounts']['GET']>> {
	const requested = list.split(',').map(requestedAccount);
	return(readLedger(request, 'account-states', function(ledger) {
		return(accountStates(ledger, requested));
	}));
}

/** The routes about the ledger as a whole, below /node/ledger, other than one account's. */
export const ledgerRoutes: readonly Route[] = [
	defineGET('/node/ledger/block/:blockhash', getBlockByHash),
	defineGET('/node/ledger/block/:blockhash/successor', getBlockSuccessor),
	defineGET('/node/ledger/representative', getRepresentative),
	defineGET('/node/ledger/representative/:rep', getRepresentativeByAccount),
	defineGET('/node/ledger/representatives', getAllRepresentatives),
	defineGET('/node/ledger/history', getHistory),
	defineGET('/node/ledger/accounts/:accounts', getAccountStates)
];
