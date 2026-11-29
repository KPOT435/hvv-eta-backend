# HVV ETA backend

A Node.js TypeScript console service. Requires Node.js 22.18 or newer and has no dependencies to install.

Copy `.env.example` to `.env` if needed. Set `GEOFOX_API_URL` and `GEOFOX_STOP_NAME` in `.env`. Leave the credentials blank when using the local mock. For ambiguous stop names, use the city-qualified name exactly as Geofox returns it.

Start the mock in one terminal with `npm run mock`. In another terminal, run `npm start` for a board that refreshes every 30 seconds, or `DEBUG=true npm start -- --once` to print a single snapshot.

The service sends JSON POST requests to `checkName` and `departureList`. The mock exposes those endpoints for Stadionstraße. Its estimates are simulated. The board shows at most five upcoming buses per Geofox direction ID (1 and 6), labels scheduled times when a delay is unavailable, and omits cancelled departures. Confirm that these direction IDs match the intended boarding sides when testing a real stop.

When you receive Geofox credentials, set `GEOFOX_API_URL` to `https://gti.geofox.de/gti/public/` and fill in `GEOFOX_USER` and `GEOFOX_PASSWORD` in the Git-ignored `.env` file. The backend signs the JSON request with the supplied credentials. Live access has yet to be tested.

## Web board and API

Keep the `hvv-eta-client` checkout beside this repository. Start the Geofox mock with `npm run mock` in one terminal and the backend with `npm start` in another. Open `http://localhost:3000/` for the board. Set `PORT` in the backend environment or its `.env` file to change the HTTP port. The backend prints service uptime in hours, minutes, and seconds after every refresh attempt. Interactive terminals reuse the uptime line. Redirected output records one line per attempt. Set `DEBUG=true` in `.env` to also print departure snapshots and diagnostic messages. Use `DEBUG=true npm start -- --once` for a console-only snapshot.

`GET /api/departures` returns the configured stop, data source, last update time, and two direction groups with up to five departures each. Scheduled and estimated times are ISO 8601 UTC timestamps. A missing real-time estimate has null estimated time and delay. The backend shares each Geofox refresh across clients and returns HTTP 503 when it has no usable snapshot.

### HVV website endpoint

To use the HVV website endpoint, set `GEOFOX_API_URL=https://www.hvv.de/geofox/` and provide the browser session cookie string as `GEOFOX_COOKIE` in the ignored `.env` file. The cookie is only sent to that endpoint. Use `GEOFOX_STOP_ID` to disambiguate multiple exact name matches. The backend resolves the configured name first and only accepts the ID if it belongs to one of those matches.
