export const DEFAULT_PORT = 7788

/**
 * IPv4 address, hostname, or IPv6 address (optionally in [brackets]).
 * Deliberately permissive: anything that passes is handed to the OS, which reports real lookup/connect errors.
 */
const HOST_REGEX =
	/^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.?|\[?[0-9A-Fa-f]*:[0-9A-Fa-f:.]*\]?)$/

export function getConfigFields() {
	return [
		{
			type: 'static-text',
			id: 'info',
			width: 12,
			label: 'Information',
			value:
				'Enter the IP address and port shown in CallTime under Settings > Remote Control (Bitfocus Companion). ' +
				'Use 127.0.0.1 when Companion runs on the same computer as CallTime.',
		},
		{
			type: 'textinput',
			id: 'host',
			label: 'CallTime IP address or hostname',
			width: 8,
			default: '127.0.0.1',
			minLength: 1,
			regex: HOST_REGEX.toString(),
		},
		{
			type: 'number',
			id: 'port',
			label: 'Port',
			width: 4,
			default: DEFAULT_PORT,
			min: 1,
			max: 65535,
		},
	]
}

/**
 * Validate the user's config.
 * @returns {{ host: string, port: number } | { error: string }}
 */
export function parseConfig(config) {
	const host = String(config?.host ?? '').trim()
	if (!host) return { error: 'Enter the IP address of the computer running CallTime' }
	if (!HOST_REGEX.test(host)) return { error: `"${host}" is not a valid IP address or hostname` }

	const rawPort = config?.port ?? DEFAULT_PORT
	const port = rawPort === '' ? NaN : Number(rawPort)
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		return { error: 'Port must be a whole number from 1 to 65535' }
	}

	// net.connect() wants IPv6 addresses without the brackets
	return { host: host.replace(/^\[(.*)\]$/, '$1'), port }
}
