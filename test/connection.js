// Connection test: runs the real module class against a fake CallTime TCP server and checks the reported
// statuses, reconnect backoff, and that destroy() / configUpdated() leave no sockets or timers behind.
// Runs with plain Node after `yarn install` (takes a few seconds because it waits for real reconnects).
import assert from 'node:assert/strict'
import net from 'node:net'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

// Capture module log output instead of printing it, and catch any stray console output from the module
const logs = []
globalThis.COMPANION_LOGGER = (_source, level, message) => logs.push([level, message])
const consoleCalls = []
for (const fn of ['log', 'info', 'warn', 'error']) {
	const orig = console[fn]
	console[fn] = (...args) => {
		consoleCalls.push([fn, ...args])
		orig(...args)
	}
}

// CALLTIME_ENTRY=pkg/onque-calltime/main.js runs the same checks against the packaged build
const entry = process.env.CALLTIME_ENTRY
	? pathToFileURL(path.resolve(process.env.CALLTIME_ENTRY)).href
	: '../src/main.js'
const { default: CallTimeInstance } = await import(entry)

const STATE = {
	type: 'state',
	timer: { phase: 'running', durationMs: 300000, remainingMs: 240000, overtimeMs: 0 },
	flash: null,
	blackout: false,
	presets: [{ id: 'p1', text: 'Wrap up', color: 'red', durationSec: 5 }],
	quickPresets: [{ label: '5 min', ms: 300000 }],
	overtimeEnabled: true,
}

/** Minimal stand-in for the context Companion hands to InstanceBase. */
function createInstance() {
	const ctx = {
		id: 'test',
		label: 'calltime',
		_isInstanceContext: true,
		statuses: [],
		variables: {},
		updateStatus: (status, message) => ctx.statuses.push([status, message]),
		setActionDefinitions() {},
		setFeedbackDefinitions() {},
		setPresetDefinitions() {},
		setVariableDefinitions() {},
		setVariableValues: (values) => Object.assign(ctx.variables, values),
		checkAllFeedbacks() {},
		checkFeedbacks() {},
		checkFeedbacksById() {},
	}
	return { inst: new CallTimeInstance(ctx), ctx }
}

/** Fake CallTime: answers status with a state line and everything else with ok. */
async function startFakeCallTime(port = 0) {
	const clients = new Set()
	const received = []
	const server = net.createServer((sock) => {
		clients.add(sock)
		sock.on('close', () => clients.delete(sock))
		sock.on('error', () => {})
		let buf = ''
		sock.on('data', (chunk) => {
			buf += chunk
			let nl
			while ((nl = buf.indexOf('\n')) >= 0) {
				const msg = JSON.parse(buf.slice(0, nl))
				buf = buf.slice(nl + 1)
				received.push(msg)
				sock.write(msg.cmd === 'status' ? JSON.stringify(STATE) + '\n' : '{"type":"ok"}\n')
			}
		})
	})
	await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
	return {
		port: server.address().port,
		clients,
		received,
		dropClients: () => clients.forEach((c) => c.destroy()),
		close: () =>
			new Promise((resolve) => {
				clients.forEach((c) => c.destroy())
				server.close(resolve)
			}),
	}
}

async function waitFor(what, condition, timeoutMs = 5000) {
	const start = Date.now()
	while (!condition()) {
		if (Date.now() - start > timeoutMs) assert.fail(`timed out waiting for: ${what}`)
		await sleep(10)
	}
}

const lastStatus = (ctx) => ctx.statuses.at(-1)?.[0]
const activeHandles = () =>
	process.getActiveResourcesInfo().filter((r) => r === 'TCPSocketWrap' || r === 'Timeout' || r === 'TCPWRAP')

// ─── Bad config never opens a socket ──────────────────────────────────────────
{
	const { inst, ctx } = createInstance()
	await inst.init({ host: '', port: 7788 })
	assert.equal(lastStatus(ctx), 'bad_config')
	assert.equal(inst.socket, null)
	await inst.configUpdated({ host: '198.51.100.1', port: 99999 })
	assert.equal(lastStatus(ctx), 'bad_config')
	assert.match(ctx.statuses.at(-1)[1], /1 to 65535/)
	assert.equal(inst.socket, null)
	assert.equal(inst.reconnectTimer, null)
	await inst.destroy()
}

// ─── Connects, reports Ok, receives state, sends commands ─────────────────────
const server1 = await startFakeCallTime()
const { inst, ctx } = createInstance()
await inst.init({ host: '127.0.0.1', port: server1.port })
assert.equal(lastStatus(ctx), 'connecting')
await waitFor('status ok', () => lastStatus(ctx) === 'ok')
await waitFor('state applied', () => ctx.variables.time === '04:00')
assert.deepEqual(server1.received[0], { cmd: 'status' }, 'asks for status on connect')
assert.equal(ctx.variables.preset_1_text, 'Wrap up')
assert.equal(inst.send({ cmd: 'start' }), true)
await waitFor('start command received', () => server1.received.some((m) => m.cmd === 'start'))

// ─── CallTime drops the connection: ConnectionFailure, then reconnect after 1 s ─
server1.dropClients()
await waitFor('connection failure', () => lastStatus(ctx) === 'connection_failure')
assert.equal(inst.socket, null)
assert.ok(inst.reconnectTimer, 'reconnect scheduled')
assert.equal(inst.send({ cmd: 'start' }), false, 'commands are dropped while disconnected')
const dropAt = Date.now()
await waitFor('reconnected', () => lastStatus(ctx) === 'ok', 3000)
const reconnectMs = Date.now() - dropAt
assert.ok(reconnectMs >= 900 && reconnectMs < 2500, `reconnected after ~1s (took ${reconnectMs}ms)`)
assert.equal(inst.reconnectDelay, 1000, 'backoff resets after a successful connection')

// ─── CallTime unreachable: retries back off 1 s → 2 s → 4 s, failure logged once ─
const unreachablePort = server1.port
logs.length = 0
await server1.close()
await waitFor('third retry scheduled', () => logs.some(([, m]) => m === 'Reconnecting to CallTime in 4s'), 6000)
const retries = logs.filter(([, m]) => m.startsWith('Reconnecting to CallTime in')).map(([, m]) => m.split(' in ')[1])
assert.deepEqual(retries, ['1s', '2s', '4s'])
const lostWarnings = logs.filter(([level, m]) => level === 'warn' && m.startsWith('Connection to CallTime lost'))
assert.equal(lostWarnings.length, 2, 'one warning for the drop, one for the first refused connection, none per retry')
assert.equal(lastStatus(ctx), 'connection_failure')

// ─── configUpdated: resets backoff, closes the old socket, connects to the new target ─
const server2 = await startFakeCallTime()
await inst.configUpdated({ host: '127.0.0.1', port: server2.port })
await waitFor('connected to second server', () => lastStatus(ctx) === 'ok' && server2.clients.size === 1)
const server3 = await startFakeCallTime()
await inst.configUpdated({ host: '127.0.0.1', port: server3.port })
await waitFor('moved to third server', () => server3.clients.size === 1 && server2.clients.size === 0)
assert.equal(lastStatus(ctx), 'ok')

// ─── destroy(): socket closed, no timers, and no reconnect afterwards ─────────
await inst.destroy()
await waitFor('server sees the client leave', () => server3.clients.size === 0)
assert.equal(inst.socket, null)
assert.equal(inst.reconnectTimer, null)
await server2.close()
await server3.close()
const statusCount = ctx.statuses.length
await sleep(1500)
assert.equal(ctx.statuses.length, statusCount, 'no status changes after destroy')
assert.deepEqual(activeHandles(), [], 'no sockets or timers left running')

// Also check destroy() while a reconnect is pending
{
	const { inst: inst2, ctx: ctx2 } = createInstance()
	await inst2.init({ host: '127.0.0.1', port: unreachablePort })
	await waitFor('first failure', () => lastStatus(ctx2) === 'connection_failure')
	assert.ok(inst2.reconnectTimer)
	await inst2.destroy()
	assert.equal(inst2.reconnectTimer, null)
	await sleep(50)
	assert.deepEqual(activeHandles(), [], 'pending reconnect cancelled by destroy()')
}

assert.deepEqual(consoleCalls, [], 'module never writes to console directly')
console.log('connection test passed')
