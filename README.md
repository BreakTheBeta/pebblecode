# opencode for Pebble

Pebble C watch app plus a PebbleKit JS phone bridge for controlling opencode sessions on a remote machine over Tailscale.

## What it does

- Lists recent open opencode sessions as a scrollable watch dashboard.
- Shows each session's folder/title, agent, status, latest short summary, and optional full context.
- Marks sessions as `Needs input`, `Running`, `Done`, `Idle`, or `Error`.
- Refreshes the dashboard automatically about every 30 seconds while the app is open.
- Uses Pebble voice dictation to send a prompt back to the selected opencode session.
- Uses the phone's network connection, so Tailscale only needs to be active on the phone and remote machine.

## Build

Install the Pebble SDK, then run:

```sh
pebble build
pebble install --phone <phone-ip>
```

The watch app is written in C. `src/pkjs/index.js` is only the required phone-side HTTP bridge.

## Configure

Open app settings from the phone app and set:

- Base URL: `http://<tailscale-host-or-ip>:<port>`
- Username: usually `opencode`
- Password: leave blank unless the opencode server has `OPENCODE_SERVER_PASSWORD` set

On the remote machine, bind opencode to an address the phone can reach over Tailscale:

```sh
OPENCODE_SERVER_PASSWORD='<password>' opencode serve --hostname 0.0.0.0 --port 4096
```

Then set the watch app Base URL to `http://<tailscale-ip-or-name>:4096` and the same password. If you are using an unsecured test server, leave Password blank.

The bridge supports the current opencode desktop/server API routes:

- `GET /experimental/session` for global session listing, with `GET /api/session` as a fallback
- `GET /api/session/status`
- `GET /api/session/{id}/message`
- `GET /api/permission` and `POST /api/permission/{id}/reply`
- `GET /api/question` and `POST /api/question/{id}/reply`
- `POST /api/session/{id}/prompt_async`

It also falls back to the alternate `/api/*/request` and session-owned blocker routes used by related opencode server builds.

## Test

```sh
node --check src/pkjs/index.js
node test/bridge.test.js
node test/bridge.integration.test.js
pebble build
```

## Real device verification

Before calling the watch workflow complete, verify this on the phone and Pebble Time 2/Core Devices app:

1. Install `build/pebblecode.pbw`.
2. Start Tailscale on the phone and remote machine.
3. Start `opencode serve --hostname 0.0.0.0 --port 4096` on the remote machine.
4. Configure the app Base URL to the remote Tailscale URL.
5. Confirm the watch lists sessions from multiple project folders.
6. Confirm a busy session shows as `Running`, blockers show as `Needs input`, and completed sessions show as `Done`.
7. Select a session and read the latest summary.
8. Tap Select in the session detail view for full context.
9. Hold Select in the session detail view to send a dictated reply.

## opencode prompt behavior

Responses sent from the watch append a Pebble display instruction asking the agent to end with a summary under five sentences and to keep enough detail available for "See full context". This keeps the small-screen summary readable without changing global opencode behavior.
