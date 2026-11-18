# companion-module-onque-calltime

[Bitfocus Companion](https://bitfocus.io/companion) module for the **OnQue CallTime** stage timer.

User documentation is in [companion/HELP.md](./companion/HELP.md). License: [MIT](./LICENSE).

## Protocol

CallTime listens on TCP port **7788** by default (configurable in CallTime under Settings → Remote Control). Every
line in either direction is one JSON object followed by `\n`.

CallTime → client, on connect and whenever anything changes:

```json
{
	"type": "state",
	"timer": { "phase": "running", "durationMs": 300000, "remainingMs": 123400, "overtimeMs": 0 },
	"flash": null,
	"blackout": false,
	"presets": [{ "id": "…", "text": "Wrap up", "color": "red", "durationSec": 5 }],
	"quickPresets": [{ "label": "5 min", "ms": 300000 }],
	"overtimeEnabled": true
}
```

Client → CallTime, answered with `{"type":"ok"}` or `{"type":"error","message":"…"}`:

| Command                                                | Fields                                                                                                       |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `{"cmd":"status"}`                                     | none (answered with a `state` line)                                                                          |
| `{"cmd":"start"}` / `"pause"` / `"toggle"` / `"reset"` | none                                                                                                         |
| `{"cmd":"set"}`                                        | `duration`: `"05:00"`, `"1:05:00"`, `"5m30s"`, `"7"` (minutes), or `seconds`: number; optional `start: true` |
| `{"cmd":"adjust"}`                                     | `seconds` and/or `minutes` (negative to remove time)                                                         |
| `{"cmd":"flash"}`                                      | `text`, `color` (`"white"` / `"red"`), `seconds`                                                             |
| `{"cmd":"flashPreset"}`                                | `id` or 1-based `index` of a flash message; optional `color` override                                        |
| `{"cmd":"blackout"}`                                   | `state`: `true` / `"on"`, `false` / `"off"`, or `"toggle"` (default)                                         |

## Development

Requires Node.js 22 and Yarn 4 (`corepack enable`, or `npx corepack yarn …` where corepack isn't bundled with Node).

```bash
yarn install
yarn lint      # eslint + prettier
yarn test      # smoke test of definitions and parsing, plus a connection test against a fake CallTime server
yarn format    # apply prettier formatting
```

To run the module in Companion without packaging it, set **Developer modules path** in the Companion launcher to the
folder that contains this repository, then add an **OnQue CallTime** connection in the web UI.

## Packaging

```bash
yarn package   # writes pkg/ and onque-calltime-<version>.tgz
```

The `.tgz` can be loaded in Companion under **Modules → Import module** for testing. Releases are built by Bitfocus
from the `v<version>` git tag.
