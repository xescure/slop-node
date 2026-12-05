import { inspect } from 'node:util';
import * as KeetaNet from '@keetanetwork/keetanet-client';
import { assertNever } from '../util/assert-never.js';
import { NODE_VERSION } from '../version.js';
import { logUnhandledRejections, noteRejectionsHandledLate } from './background-failures.js';
import { CLIENT_REPRESENTATIVES, ConfigError, DEFAULT_KEETA_BOOTSTRAP_MIN_INTERVAL_MILLISECONDS, formatManualPeer, GENESIS_VARIABLES, getConfigFromEnv, localNodeConfig, MANUAL_PEER_FORM, manualPeerOf, MAX_BOOTSTRAP_MIN_INTERVAL_MILLISECONDS, MAX_FEE_SEED_ACCOUNTS, NODE_VARIABLES, TRUSTED_ACCOUNT_VARIABLE } from './config.js';
import type { ConfigVariable, Environment, EnvironmentConfig, LedgerWriteMode, LogFormat, LogSettings, NetworkSelection } from './config.js';
import { LocalNodeError } from './errors.js';
import { describeOperationalFailure, operationalFailureOf } from './failure.js';
import { addGenesis, GenesisError, getGenesisConfigFromEnv } from './genesis.js';
import { LocalNode } from './local.js';
import { jsonLogLine, logMessageOf, logTargetOf } from './log-format.js';
import type { JSONLogAttributes, JSONLogLevel } from './log-format.js';
import { DEFAULT_PEER_LIMITS, MAX_PEER_LIMIT } from './peer-limits.js';
import { forgetPeers, PEER_ARENAS, refuseRememberedPeers } from './peer-store.js';
import { P2P_PATH } from './peers.js';
import { pause, ProjectionBackfillRunner } from './projection-backfill.js';
import { closeStorage, nodeResourcesOf, openStorage } from './storage.js';
import type { OpenedStorage } from './storage.js';

const lib = KeetaNet.lib;

type Log = InstanceType<typeof lib.Log>;

/** 2 marks a command line that names no command, as is usual for command-line tools. */
export type ExitCode = 0 | 1 | 2;

/** Where the command writes; the process's own streams when it runs as a program. */
export type Output = {
	readonly out: (text: string) => void;
	readonly error: (text: string) => void;
};

const COMMANDS = ['run', 'genesis', 'clear-peers', 'reindex-history', 'backfill-projection', 'help'] as const;

type Command = typeof COMMANDS[number];

const COMMAND_HELP: Readonly<Record<Command, string>> = {
	run: 'serve the API as a representative until SIGINT or SIGTERM',
	genesis: 'add the first staple of a new network to the ledger in Postgres',
	'clear-peers': 'make the node in Postgres forget every peer it remembers; run it while the node is stopped',
	'reindex-history': 'list each staple of the ledger in Postgres in the history of the accounts it involves, as this build does; run it while the node is stopped',
	'backfill-projection': 'fill in the decoded blocks and operations of the staples the ledger in Postgres stored before it kept them; it may run beside the node',
	help: 'print this text'
};

const VARIABLE_HELP: Readonly<Record<ConfigVariable, string>> = {
	KEETANET_LOCAL_NODE_SEED: 'the representative\'s seed, 64 hexadecimal digits (required, except in read-only or bootstrap-only mode on main or test: a random key)',
	KEETANET_LOCAL_NODE_SEED_INDEX: 'the index of its key under the seed (0)',
	KEETANET_LOCAL_NODE_LOG_LEVEL: 'ALL, DEBUG, INFO, WARN, ERROR or NONE (INFO)',
	KEETANET_LOCAL_NODE_LOG_FILTER: 'log only entries matching this regular expression',
	KEETANET_LOCAL_NODE_LOG_FORMAT: 'text, or json: each log entry and line of its own as one JSON object with its level and message (text)',
	KEETANET_LOCAL_NODE_LEDGER_WRITE_MODE: 'read-write, read-only, bootstrap-only or no-voting (read-write)',
	KEETANET_INITIAL_TRUSTED_ACCOUNT: 'the public key of the network\'s trusted account (required on local)',
	KEETANET_LOCAL_NODE_FEE_SCHEDULE: 'free, or flat:<base units per block> (free)',
	KEETANET_LOCAL_NODE_FEE_SEED: 'with the two indexes below, derives the accounts fees are paid to',
	KEETANET_LOCAL_NODE_FEE_SEED_MIN_INDEX: 'the first index of the fee accounts',
	KEETANET_LOCAL_NODE_FEE_SEED_MAX_INDEX: `the last index of the fee accounts; the range holds at most ${String(MAX_FEE_SEED_ACCOUNTS)}`,
	KEETANET_LOCAL_NODE_FEE_ACCOUNTS: 'or: the public keys fees are paid to, separated by commas (the representative)',
	KEETANET_LOCAL_NODE_FEE_TOKEN: 'the public key of the token fees are paid in (the base token)',
	KEETANET_LOCAL_NODE_NETWORK: 'local, dev, staging, test, main, or a network ID (local); never read-write on main, nor with peers on dev and staging, nor on test without KEETANET_LOCAL_NODE_POSTGRES_URL',
	KEETANET_LOCAL_NODE_POSTGRES_URL: 'keep the ledger in this Postgres database (in memory, lost on stop)',
	KEETANET_LOCAL_NODE_LISTEN_IP: 'the address to serve on (127.0.0.1); 0.0.0.0 or :: needs both endpoints below',
	KEETANET_LOCAL_NODE_LISTEN_PORT: 'the port to serve on (0: any free port)',
	KEETANET_LOCAL_NODE_ENDPOINT_API: 'the http:// or https:// URL clients and peers reach the API at (where it listens, below /api)',
	KEETANET_LOCAL_NODE_ENDPOINT_P2P: `the ws:// or wss:// URL peers reach it at, with the path ${P2P_PATH} (where it listens)`,
	KEETANET_LOCAL_NODE_PREFER_UPDATES: 'http or websocket, still accepted but changing nothing: representatives send each other staples over HTTP',
	KEETANET_LOCAL_NODE_MANUAL_PEERS: `the peers it dials, separated by commas, each ${MANUAL_PEER_FORM}, as a node prints on its "peer:" line, or auto for the representatives the client knows for the network (auto on Keeta's networks where the node peers, none elsewhere)`,
	KEETANET_LOCAL_NODE_ALLOW_PRIVATE_PEER_ENDPOINTS: 'true lets it dial and keep peers at any scheme, port and address, loopback and private networks included, as a network of your own needs; never on main (false: https and wss on port 443 at public addresses, or private ones for its manual peers)',
	KEETANET_LOCAL_NODE_BOOTSTRAP_PEERS: 'the API URLs of representatives it catches up from besides its peers, without dialing them, separated by commas, or auto for those of the representatives the client knows for the network (auto on Keeta\'s networks, except where the node votes alone; none on local)',
	KEETANET_LOCAL_NODE_BOOTSTRAP_MIN_INTERVAL_MS: `the milliseconds each representative it catches up from is left without a request between two, from 0 to ${String(MAX_BOOTSTRAP_MIN_INTERVAL_MILLISECONDS)} (${String(DEFAULT_KEETA_BOOTSTRAP_MIN_INTERVAL_MILLISECONDS)} on Keeta's networks, 0 on local)`,
	KEETANET_LOCAL_NODE_MAX_PEER_SOCKETS: `the most sockets listeners hold open on ${P2P_PATH} at once, from 1 to ${String(MAX_PEER_LIMIT)} (${String(DEFAULT_PEER_LIMITS.sockets)})`,
	KEETANET_LOCAL_NODE_MAX_POSTED_MESSAGES: `the most messages peers post over HTTP that it handles at once, from 1 to ${String(MAX_PEER_LIMIT)} (${String(DEFAULT_PEER_LIMITS.postedMessages)})`,
	KEETANET_LOCAL_NODE_ENABLE_TOKEN_ADMIN_MODIFY_BALANCE: 'true lets the node vote for TOKEN_ADMIN_MODIFY_BALANCE (false)',
	KEETANET_LOCAL_NODE_BACKFILL_PROJECTION: 'on lets the node do what backfill-projection does, once, after it has caught up with its peers; it needs KEETANET_LOCAL_NODE_POSTGRES_URL and a write mode other than read-only (off)',
	KEETANET_GENESIS_TRUSTED_SEED: 'the seed of the trusted account (required)',
	KEETANET_GENESIS_TRUSTED_SEED_INDEX: 'the index of its key under the seed (0)',
	KEETANET_GENESIS_SUPPLY: 'the base token supply, in base units, held by the trusted account (required)',
	KEETANET_GENESIS_DELEGATE_TO: 'the representative the supply is delegated to (this node\'s)',
	KEETANET_GENESIS_NETWORK_DEFAULT_PERMISSION: 'base flags, separated by commas, that anyone holds on the network address (STORAGE_CREATE); TOKEN_ADMIN_CREATE lets anyone create tokens'
};

const NODE_SETTINGS: readonly ConfigVariable[] = [...NODE_VARIABLES, TRUSTED_ACCOUNT_VARIABLE];

function describeVariables(variables: readonly ConfigVariable[]): string {
	const width = Math.max(...variables.map(function(variable): number {
		return(variable.length);
	}));
	return(variables.map(function(variable): string {
		return(`  ${variable.padEnd(width)}  ${VARIABLE_HELP[variable]}\n`);
	}).join(''));
}

function usage(): string {
	const width = Math.max(...COMMANDS.map(function(command): number {
		return(command.length);
	}));
	const commands = COMMANDS.map(function(command): string {
		return(`  ${command.padEnd(width)}  ${COMMAND_HELP[command]}\n`);
	}).join('');
	return([
		'Usage: slop-node <command>\n\n',
		`Commands:\n${commands}\n`,
		`Settings, read from the environment, with defaults in parentheses:\n${describeVariables(NODE_SETTINGS)}\n`,
		`genesis also reads:\n${describeVariables(GENESIS_VARIABLES)}`
	].join(''));
}

/** The spellings of help that command-line tools conventionally accept. */
const HELP_OPTIONS: ReadonlySet<string> = new Set(['--help', '-h']);

function parseCommand(argv: readonly string[]): Command | undefined {
	const [name, ...rest] = argv;
	if (rest.length > 0) {
		return(undefined);
	}
	if (name !== undefined && HELP_OPTIONS.has(name)) {
		return('help');
	}
	return(COMMANDS.find(function(command): boolean {
		return(command === name);
	}));
}

function consoleLog(settings: LogSettings): Log {
	const log = new lib.Log();
	log.registerTarget(logTargetOf(settings, console, function(): Date {
		return(new Date());
	}));
	return(log);
}

/** A line of the command's own, written in the log's format so that it reads as the log's entries do. */
function ownLine(format: LogFormat, text: string, level: JSONLogLevel, message: string, attributes: JSONLogAttributes = {}): string {
	switch (format) {
		case 'text':
			return(text);
		case 'json':
			return(`${jsonLogLine(level, message, new Date(), attributes)}\n`);
		default:
			return(assertNever(format));
	}
}

type SignalWait = {
	readonly received: Promise<NodeJS.Signals>;
	readonly release: () => void;
};

/**
 * Resolves on the first of the signals. Its handlers are removed then, so a
 * second signal ends the process at once if stopping hangs.
 */
function firstSignal(signals: readonly NodeJS.Signals[]): SignalWait {
	let resolveReceived: ((signal: NodeJS.Signals) => void) | undefined;
	const received = new Promise<NodeJS.Signals>(function(resolve) {
		resolveReceived = resolve;
	});
	const release = function(): void {
		for (const signal of signals) {
			process.off(signal, handle);
		}
	};
	const handle = function(signal: NodeJS.Signals): void {
		release();
		resolveReceived?.(signal);
	};
	for (const signal of signals) {
		process.on(signal, handle);
	}
	return({ received, release });
}

function describeNetwork(selection: NetworkSelection): string {
	switch (selection.kind) {
		case 'local':
			return('local (0)');
		case 'known':
			return(`${selection.alias} (${String(selection.network)})`);
		default:
			return(assertNever(selection));
	}
}

/** How other nodes name this one in KEETANET_LOCAL_NODE_MANUAL_PEERS: its advertisement, signed as it greets peers. */
async function ownPeer(node: LocalNode): Promise<string> {
	const peer = manualPeerOf(await node.switch.getOutgoingGreetingInfo());
	if (peer === undefined) {
		throw(new Error('the node does not advertise itself as a representative'));
	}
	return(formatManualPeer(peer));
}

/** What the node says once it serves; nothing secret, as the connection string may hold a password. */
type StartupSummary = {
	readonly representative: string;
	readonly network: string;
	readonly ledgerWriteMode: LedgerWriteMode;
	readonly storage: OpenedStorage['kind'];
	readonly manualPeers: number;
	readonly bootstrapPeers: number;
	readonly bootstrapMinIntervalMilliseconds: number;
	/** Undefined when the node serves no API. */
	readonly api: string | undefined;
	readonly peer: string;
};

async function startupSummary(config: EnvironmentConfig, storage: OpenedStorage, node: LocalNode): Promise<StartupSummary> {
	return({
		representative: config.representative.publicKeyString.get(),
		network: describeNetwork(config.network),
		ledgerWriteMode: config.ledgerWriteMode,
		storage: storage.kind,
		manualPeers: config.manualPeers.length,
		bootstrapPeers: config.bootstrapPeers.length,
		bootstrapMinIntervalMilliseconds: config.bootstrapMinIntervalMilliseconds,
		api: node.config.endpoints?.api,
		peer: await ownPeer(node)
	});
}

/** The summary as lines of text, or as one JSON line whose fields are the summary's. */
function startupSummaryLines(format: LogFormat, summary: StartupSummary): string {
	const text = [
		`slop-node ${NODE_VERSION}\n`,
		`representative: ${summary.representative}\n`,
		`network: ${summary.network}\n`,
		`ledger write mode: ${summary.ledgerWriteMode}\n`,
		`storage: ${summary.storage}\n`,
		`manual peers: ${String(summary.manualPeers)}\n`,
		`bootstrap peers: ${String(summary.bootstrapPeers)}, each left ${String(summary.bootstrapMinIntervalMilliseconds)} ms between requests\n`,
		`api: ${summary.api ?? 'not served'}\n`,
		`peer: ${summary.peer}\n`
	].join('');
	return(ownLine(format, text, 'info', `slop-node ${NODE_VERSION}`, { ...summary, api: summary.api ?? null }));
}

/** A store in memory starts empty, so it remembers no peer. */
async function refuseRememberedPeersIn(config: EnvironmentConfig, storage: OpenedStorage): Promise<void> {
	switch (storage.kind) {
		case 'memory':
			return;
		case 'postgres':
			await refuseRememberedPeers(config, storage.kv);
			return;
		default:
			assertNever(storage);
	}
}

/** The backfill the configuration asks for, which counts the node caught up once an update of its bootstrap has been complete. */
function projectionBackfillRunnerOf(config: EnvironmentConfig, storage: OpenedStorage, node: LocalNode): ProjectionBackfillRunner | undefined {
	if (!config.backfillProjection) {
		return(undefined);
	}
	switch (storage.kind) {
		case 'memory':
			throw(new ConfigError({ kind: 'backfill-in-memory' }));
		case 'postgres': {
			const { ledger } = storage;
			return(new ProjectionBackfillRunner({
				caughtUp: async function(): Promise<boolean> {
					return(((await node.bootstrap?.stats())?.completeCount ?? 0) > 0);
				},
				backfill: function(progress, signal) {
					return(ledger.backfillProjection(progress, signal));
				},
				log: node.log,
				pause
			}));
		}
		default:
			return(assertNever(storage));
	}
}

/**
 * Serves until a signal, beside the projection backfill if the configuration
 * asks for it, then stops it and serving, waiting for the requests in
 * flight, and closes the storage. While it serves, a rejection nothing
 * handles is logged and the node carries on; while it starts or stops, one
 * still ends the process with a failure, since the node is then not known to
 * be whole.
 */
async function run(config: EnvironmentConfig, output: Output): Promise<void> {
	const stopping = firstSignal(['SIGINT', 'SIGTERM']);
	const log = consoleLog(config.log);
	const quiet = noteRejectionsHandledLate(log);
	const storage = openStorage(config.storage);
	try {
		if (storage.kind === 'memory') {
			const warning = 'the ledger is kept in memory, so it is lost when the node stops; set KEETANET_LOCAL_NODE_POSTGRES_URL to keep it';
			output.error(ownLine(config.log.format, `warning: ${warning}\n`, 'warn', warning));
		}
		await refuseRememberedPeersIn(config, storage);
		const node = new LocalNode(localNodeConfig(config, nodeResourcesOf(storage, log)));
		try {
			// A database that cannot be reached or migrated fails the start rather than the first request.
			await node.ledger.getHeadBlock(node.networkAddress, 'main');
			log.startAutoSync();
			await node.run();
			const backfill = projectionBackfillRunnerOf(config, storage, node);
			try {
				const uninstall = logUnhandledRejections(log);
				try {
					output.out(startupSummaryLines(config.log.format, await startupSummary(config, storage, node)));
					const signal = await stopping.received;
					output.out(ownLine(config.log.format, `stopping on ${signal}\n`, 'info', `stopping on ${signal}`));
				} finally {
					uninstall();
				}
			} finally {
				await backfill?.stop();
			}
		} finally {
			await node.stop();
		}
	} finally {
		stopping.release();
		quiet();
		log.stopAutoSync();
		await log.sync();
		await closeStorage(storage);
	}
}

async function genesis(config: EnvironmentConfig, environment: Environment, output: Output): Promise<void> {
	const settings = getGenesisConfigFromEnv(environment, config);
	const log = consoleLog(config.log);
	const storage = openStorage(config.storage);
	try {
		const node = new LocalNode(localNodeConfig(config, nodeResourcesOf(storage, log)));
		try {
			const staple = await addGenesis(node, settings);
			output.out([
				`genesis: ${staple.blocksHash.toString()}\n`,
				`network: ${describeNetwork(config.network)}\n`,
				`network address: ${node.networkAddress.publicKeyString.get()}\n`,
				`base token: ${node.baseToken.publicKeyString.get()}\n`,
				`supply: ${String(settings.supply)}, held by ${settings.trustedSigner.publicKeyString.get()}, delegated to ${settings.delegateTo.publicKeyString.get()}\n`
			].join(''));
		} finally {
			await node.stop();
		}
	} finally {
		await log.sync();
		await closeStorage(storage);
	}
}

/** Touches only the store's peer arenas, so the ledger and the statistics stay. */
async function clearPeers(config: EnvironmentConfig, output: Output): Promise<void> {
	const storage = openStorage(config.storage);
	try {
		switch (storage.kind) {
			case 'memory':
				throw(new ConfigError({ kind: 'peers-in-memory' }));
			case 'postgres': {
				const removed = await forgetPeers(storage.kv);
				output.out(PEER_ARENAS.map(function(arena): string {
					return(`cleared ${arena}: ${String(removed[arena])}\n`);
				}).join(''));
				return;
			}
			default:
				assertNever(storage);
		}
	} finally {
		await closeStorage(storage);
	}
}

/**
 * Rewrites the ledger's history under the build's rule (schema/CONTRACT.md,
 * D18), with the network's own base addresses and trusted account, which the
 * effects of genesis depend on.
 */
async function reindexHistory(config: EnvironmentConfig, output: Output): Promise<void> {
	const storage = openStorage(config.storage);
	try {
		switch (storage.kind) {
			case 'memory':
				throw(new ConfigError({ kind: 'history-in-memory' }));
			case 'postgres': {
				const { baseToken, networkAddress } = lib.Account.generateBaseAddresses(config.network.network);
				const done = await storage.ledger.reindexHistory({ initialTrustedAccount: config.initialTrustedAccount, baseToken, networkAddress }, function(progress) {
					output.out(`reindexed ${String(progress.staples)} staples: ${String(progress.removed)} history entries removed, ${String(progress.added)} added\n`);
				});
				let resumed = '';
				if (done.after > 0n) {
					resumed = `, resuming after the staple stored as ${done.after.toString()}`;
				}
				output.out(`done: ${String(done.staples)} staples, ${String(done.removed)} history entries removed, ${String(done.added)} added${resumed}\n`);
				return;
			}
			default:
				assertNever(storage);
		}
	} finally {
		await closeStorage(storage);
	}
}

/** Fills in the rows of the ledger's staples stored before it kept them, beside a node or without one. */
async function backfillProjection(config: EnvironmentConfig, output: Output): Promise<void> {
	const storage = openStorage(config.storage);
	try {
		switch (storage.kind) {
			case 'memory':
				throw(new ConfigError({ kind: 'projection-in-memory' }));
			case 'postgres': {
				const done = await storage.ledger.backfillProjection(function(progress) {
					output.out(`backfilled ${String(progress.staples)} staples, ${String(progress.operations)} operations\n`);
					return(Promise.resolve());
				});
				output.out(`done: ${String(done.staples)} staples, ${String(done.operations)} operations backfilled; every staple from the one stored as ${done.completeFrom.toString()} has its rows\n`);
				return;
			}
			default:
				assertNever(storage);
		}
	} finally {
		await closeStorage(storage);
	}
}

/** The log levels that ask for the details of a failure. */
const DETAILED_LOG_LEVELS: ReadonlySet<string> = new Set(['DEBUG', 'ALL']);

/** The refusals this node words itself and the failures of its surroundings that an operator can fix, in one line. */
function knownFailureLine(error: unknown, environment: Environment): string | undefined {
	if (error instanceof ConfigError || error instanceof GenesisError || error instanceof LocalNodeError) {
		return(error.message);
	}
	const operational = operationalFailureOf(error);
	if (operational === undefined) {
		return(undefined);
	}
	return(describeOperationalFailure(operational, environment));
}

/**
 * The format the failure is written in. The configuration may be what
 * failed, so the variable is read as it stands, as the level is below.
 */
function failureFormat(environment: Environment): LogFormat {
	if (environment['KEETANET_LOCAL_NODE_LOG_FORMAT'] === 'json') {
		return('json');
	}
	return('text');
}

/**
 * A known failure is one line, followed by its stack only at a log level of
 * DEBUG or below. Anything else is a bug, and is shown in full, for its stack.
 */
function failureOutput(error: unknown, environment: Environment): string {
	const format = failureFormat(environment);
	const line = knownFailureLine(error, environment);
	if (line === undefined) {
		return(ownLine(format, `slop-node: ${inspect(error)}\n`, 'error', logMessageOf([error]), { stack: inspect(error) }));
	}
	const level = environment['KEETANET_LOCAL_NODE_LOG_LEVEL']?.toUpperCase();
	if (level !== undefined && DETAILED_LOG_LEVELS.has(level)) {
		return(ownLine(format, `slop-node: ${line}\n${inspect(error)}\n`, 'error', line, { stack: inspect(error) }));
	}
	return(ownLine(format, `slop-node: ${line}\n`, 'error', line));
}

async function runCommand(command: Command, environment: Environment, output: Output): Promise<void> {
	switch (command) {
		case 'help':
			output.out(usage());
			return;
		case 'run':
			await run(getConfigFromEnv(environment, CLIENT_REPRESENTATIVES), output);
			return;
		case 'genesis':
			await genesis(getConfigFromEnv(environment, CLIENT_REPRESENTATIVES), environment, output);
			return;
		case 'clear-peers':
			await clearPeers(getConfigFromEnv(environment, CLIENT_REPRESENTATIVES), output);
			return;
		case 'reindex-history':
			await reindexHistory(getConfigFromEnv(environment, CLIENT_REPRESENTATIVES), output);
			return;
		case 'backfill-projection':
			await backfillProjection(getConfigFromEnv(environment, CLIENT_REPRESENTATIVES), output);
			return;
		default:
			assertNever(command);
	}
}

/** Runs the command the arguments name, configured from the environment, and answers the process's exit code. */
export async function main(argv: readonly string[], environment: Environment, output: Output): Promise<ExitCode> {
	const command = parseCommand(argv);
	if (command === undefined) {
		output.error(usage());
		return(2);
	}
	try {
		await runCommand(command, environment, output);
		return(0);
	} catch (error: unknown) {
		output.error(failureOutput(error, environment));
		return(1);
	}
}
