import { InstanceBase, InstanceStatus, TCPHelper } from '@companion-module/base'
import { UpgradeScripts } from './upgrades.js'
import { getConfigFields, parseConfig } from './config.js'
import { getActions } from './actions.js'
import { getFeedbacks, feedbackSignature } from './feedbacks.js'
import { getVariableDefinitions, getVariableValues } from './variables.js'
import { getPresets } from './presets.js'
import { emptyState, normalizeState } from './util.js'

export { UpgradeScripts }

/** First reconnect delay; doubles after every failed attempt up to RECONNECT_MAX_MS. */
const RECONNECT_MIN_MS = 1000
const RECONNECT_MAX_MS = 30000
/** Drop anything that never ends in a newline once it gets this big. */
const MAX_LINE_BUFFER = 1024 * 1024

export default class CallTimeInstance extends InstanceBase {
	config = {}
	/** @type {TCPHelper | null} */
	socket = null
	reconnectTimer = null
	reconnectDelay = RECONNECT_MIN_MS
	lastFailure = null
	buffer = ''
	state = emptyState()
	definitionsKey = null
	feedbackKey = null
	variablesKey = null

	async init(config) {
		this.config = config
		this.rebuildDefinitions()
		this.connect()
	}

	async destroy() {
		this.disconnect()
	}

	async configUpdated(config) {
		this.config = config
		this.reconnectDelay = RECONNECT_MIN_MS
		this.lastFailure = null
		// The connection label may have changed, and presets reference it in $(label:time)
		this.rebuildDefinitions()
		this.connect()
	}

	getConfigFields() {
		return getConfigFields()
	}

	// ─── Connection ────────────────────────────────────────────────────────────

	connect() {
		this.disconnect()

		const target = parseConfig(this.config)
		if ('error' in target) {
			this.updateStatus(InstanceStatus.BadConfig, target.error)
			return
		}
		const { host, port } = target

		this.updateStatus(InstanceStatus.Connecting)
		// Reconnection is handled here (with backoff) rather than by TCPHelper's fixed-interval retry
		const socket = new TCPHelper(host, port, { reconnect: false })
		this.socket = socket

		socket.on('connect', () => {
			if (socket !== this.socket) return
			this.reconnectDelay = RECONNECT_MIN_MS
			this.lastFailure = null
			this.buffer = ''
			this.updateStatus(InstanceStatus.Ok)
			this.log('info', `Connected to CallTime at ${host}:${port}`)
			this.send({ cmd: 'status' })
		})
		socket.on('data', (chunk) => {
			if (socket === this.socket) this.onData(chunk)
		})
		socket.on('error', (err) => this.onConnectionLost(socket, err.message))
		socket.on('end', () => this.onConnectionLost(socket, 'CallTime closed the connection'))
	}

	onConnectionLost(socket, reason) {
		if (socket !== this.socket) return // a socket we have already replaced or destroyed

		// Drop this socket straight away so a following 'end'/'error' for it is ignored
		socket.destroy()
		this.socket = null
		this.buffer = ''

		this.updateStatus(InstanceStatus.ConnectionFailure, reason)
		// Only log a failure once, not on every retry while CallTime is unreachable
		if (reason !== this.lastFailure) {
			this.lastFailure = reason
			this.log('warn', `Connection to CallTime lost: ${reason}`)
		}
		this.scheduleReconnect()
	}

	scheduleReconnect() {
		if (this.reconnectTimer) return
		const delay = this.reconnectDelay
		this.reconnectDelay = Math.min(delay * 2, RECONNECT_MAX_MS)
		this.log('debug', `Reconnecting to CallTime in ${delay / 1000}s`)
		this.reconnectTimer = setTimeout(() => {
			this.reconnectTimer = null
			this.connect()
		}, delay)
	}

	/** Close the socket and cancel any pending reconnect. Safe to call at any time. */
	disconnect() {
		if (this.reconnectTimer) {
			clearTimeout(this.reconnectTimer)
			this.reconnectTimer = null
		}
		if (this.socket) {
			this.socket.destroy()
			this.socket = null
		}
		this.buffer = ''
	}

	send(msg) {
		if (!this.socket || !this.socket.isConnected) {
			this.log('warn', `Not connected to CallTime - dropped command "${msg.cmd}"`)
			return false
		}
		try {
			return this.socket.send(JSON.stringify(msg) + '\n')
		} catch (err) {
			this.log('warn', `Could not send "${msg.cmd}" to CallTime: ${err.message}`)
			return false
		}
	}

	onData(chunk) {
		this.buffer += chunk.toString('utf8')
		let nl
		while ((nl = this.buffer.indexOf('\n')) >= 0) {
			const line = this.buffer.slice(0, nl).trim()
			this.buffer = this.buffer.slice(nl + 1)
			if (!line) continue
			let msg
			try {
				msg = JSON.parse(line)
			} catch {
				this.log('warn', `Ignoring non-JSON line from CallTime: ${line.slice(0, 80)}`)
				continue
			}
			this.handleMessage(msg)
		}
		if (this.buffer.length > MAX_LINE_BUFFER) {
			this.log('warn', 'Discarding oversized message from CallTime')
			this.buffer = ''
		}
	}

	handleMessage(msg) {
		if (!msg || typeof msg !== 'object') return
		if (msg.type === 'state') {
			this.applyState(normalizeState(msg))
		} else if (msg.type === 'error') {
			this.log('warn', `CallTime rejected "${msg.cmd ?? '?'}": ${msg.message}`)
		}
	}

	// ─── State -> Companion ────────────────────────────────────────────────────

	applyState(state) {
		this.state = state

		// Actions, feedbacks, variables and presets depend on the configured messages/durations
		const definitionsKey = JSON.stringify([state.presets, state.quickPresets, this.label])
		if (definitionsKey !== this.definitionsKey) this.rebuildDefinitions()

		const values = getVariableValues(state)
		const variablesKey = JSON.stringify(values)
		if (variablesKey !== this.variablesKey) {
			this.variablesKey = variablesKey
			this.setVariableValues(values)
		}

		const feedbackKey = feedbackSignature(state)
		if (feedbackKey !== this.feedbackKey) {
			this.feedbackKey = feedbackKey
			this.checkAllFeedbacks()
		}
	}

	rebuildDefinitions() {
		this.definitionsKey = JSON.stringify([this.state.presets, this.state.quickPresets, this.label])
		this.setActionDefinitions(getActions(this))
		this.setFeedbackDefinitions(getFeedbacks(this))
		this.setVariableDefinitions(getVariableDefinitions(this.state))
		this.variablesKey = null // re-send every value after the definitions change
		const { structure, presets } = getPresets(this.state, this.label)
		this.setPresetDefinitions(structure, presets)
	}
}
