import {createHmac} from "node:crypto";
import {readFile} from "node:fs/promises";
import {createServer} from "node:http";
import {setTimeout as sleep} from "node:timers/promises";

type Station = {
    id: string;
    name: string;
    combinedName?: string;
    type: string;
};

type Departure = {
    direction?: number;
    directionId?: number;
    timeOffset: number;
    delay?: number;
    cancelled?: boolean;
    line: { name: string; direction: string; type: { simpleType: string } };
};

const debug = process.env.DEBUG === "true";
const configuredUrl = process.env.GEOFOX_API_URL?.trim();
const stopName = process.env.GEOFOX_STOP_NAME?.trim();
if (!configuredUrl || !stopName) {
    if (debug) console.error("Set GEOFOX_API_URL and GEOFOX_STOP_NAME in .env.");
    process.exit(1);
}
const apiUrl = new URL(configuredUrl.endsWith("/") ? configuredUrl : configuredUrl + "/");
// const websiteApi = apiUrl.href === "https://www.hvv.de/geofox/";
const cookie = process.env.GEOFOX_COOKIE;
const stopId = process.env.GEOFOX_STOP_ID?.trim();
const user = process.env.GEOFOX_USER;
const password = process.env.GEOFOX_PASSWORD;

async function query<T>(method: string, request: object): Promise<T> {
    const body = JSON.stringify({version: apiUrl ? 47 : 63, ...request});
    const headers = new Headers({"Content-Type": "application/json", Accept: "application/json"});
    if (apiUrl) {
        headers.set("Origin", apiUrl.origin);
        headers.set("Referer", new URL("/de/fahrplaene/abfahrten", apiUrl).href);
        headers.set("X-Platform", "web");
        headers.set("X-Requested-With", "XMLHttpRequest");
        if (cookie) headers.set("Cookie", cookie);
    } else if (user && password) {
        headers.set("geofox-auth-user", user);
        headers.set("geofox-auth-type", "HmacSHA1");
        headers.set("geofox-auth-signature", createHmac("sha1", password).update(body).digest("base64"));
    }
    const response = await fetch(new URL(method, apiUrl), {
        method: "POST",
        headers,
        body,
        redirect: "error",
        signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) throw new Error(`${method}: HTTP ${response.status}`);

    const result = await response.json() as T & { returnCode: string; errorText?: string };
    if (result.returnCode !== "OK") {
        throw new Error(`${method}: ${result.errorText ?? result.returnCode}`);
    }
    return result;
}

function normalize(name: string) {
    return name.trim().normalize("NFC").toLocaleLowerCase("de-DE");
}

async function findStop(stopName: string, preferredId?: string) {
    const {results = []} = await query<{ results?: Station[] }>("checkName", {
        theName: {name: stopName, type: "STATION"},
        maxList: 20,
    });
    const matches = results.filter((station) =>
        station.type === "STATION" && station.id &&
        [station.name, station.combinedName].some((name) => name && normalize(name) === normalize(stopName)),
    );
    if (matches.length === 1) return matches[0];

    const preferred = matches.find(({id}) => id === preferredId);
    if (preferred) return preferred;

    const suggestions = results.map((station) => station.combinedName ?? station.name).join(", ");
    throw new Error(`Expected one exact match for "${stopName}", found ${matches.length}.${suggestions ? " Candidates: " + suggestions : ""}`);
}

interface BusDeparture {
    stopId: string;
    line: string;
    destination: string;
    scheduledTime: string;
    estimatedTime: string | null;
    delaySeconds: number | null;
    minutesRemaining: number;
    cancelled: boolean;
    realtime: boolean;
}

const directions = [
    {id: 1, name: "Forward"},
    {id: 6, name: "Reverse"},
];
const minute = 60_000;
const refreshInterval = 30_000;
const berlinTime = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Berlin",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const source = ["127.0.0.1", "localhost", "[::1]"].includes(apiUrl.hostname) ? "mock" : "geofox";

async function fetchBoard(station: Station) {
    // GTI offsets are in minutes from the requested Berlin timetable time.
    const referenceTime = Math.floor(Date.now() / minute) * minute;
    const parts = Object.fromEntries(berlinTime.formatToParts(referenceTime).map(({type, value}) => [type, value]));
    const {departures = []} = await query<{ departures?: Departure[] }>("departureList", {
        station: {id: station.id, type: "STATION"},
        time: {date: `${parts.day}.${parts.month}.${parts.year}`, time: `${parts.hour}:${parts.minute}`},
        serviceTypes: ["BUS"],
        useRealtime: true,
        maxTimeOffset: 60,
        maxList: 100,
    });

    const buses = departures.filter(({line}) => line.type.simpleType === "BUS").map((departure) => {
        const scheduled = referenceTime + departure.timeOffset * minute;
        const delaySeconds = departure.delay ?? null;
        const estimate = delaySeconds === null ? null : scheduled + delaySeconds * 1000;
        const bus: Omit<BusDeparture, "minutesRemaining"> = {
            stopId: station.id,
            line: departure.line.name,
            destination: departure.line.direction,
            scheduledTime: new Date(scheduled).toISOString(),
            estimatedTime: estimate === null ? null : new Date(estimate).toISOString(),
            delaySeconds,
            cancelled: departure.cancelled === true,
            realtime: estimate !== null,
        };
        return {directionId: departure.directionId ?? departure.direction, departureTime: estimate ?? scheduled, bus};
    }).sort((a, b) => a.departureTime - b.departureTime);

    const ungrouped = buses.filter(({directionId}) => !directions.some(({id}) => id === directionId));
    if (debug && ungrouped.length) console.warn(`${ungrouped.length} bus departures had no recognized direction ID.`);

    return {
        stop: {id: station.id, name: station.combinedName ?? station.name},
        source,
        updatedAt: new Date().toISOString(),
        buses,
    };
}

function formatBoard(snapshot: Awaited<ReturnType<typeof fetchBoard>>) {
    const now = Date.now();
    const currentMinute = Math.floor(now / minute) * minute;
    return {
        stop: snapshot.stop,
        source: snapshot.source,
        updatedAt: snapshot.updatedAt,
        directions: directions.map((direction) => ({
            ...direction,
            departures: snapshot.buses
                .filter(({
                             directionId,
                             departureTime
                         }) => directionId === direction.id && departureTime >= currentMinute)
                .slice(0, 5)
                .map(({departureTime, bus}) => ({
                    ...bus,
                    minutesRemaining: Math.max(0, Math.ceil((departureTime - now) / minute)),
                })),
        })),
    };
}

function printBoard(board: ReturnType<typeof formatBoard>) {
    const blocks = board.directions.map(({name, departures}) => {
        const rows = departures.map((bus) => {
            const eta = bus.minutesRemaining === 0 ? "due" : `${bus.minutesRemaining} min`;
            const status = bus.realtime ? "real-time estimate" : "scheduled";
            return `  ${bus.line} → ${bus.destination} | ${bus.cancelled ? "cancelled" : `${eta} | ${status}`}`;
        });
        return [name, ...(rows.length ? rows : ["  No upcoming buses"])].join("\n");
    });
    console.log([`${board.stop.name} · ${board.source}`, ...blocks].join("\n\n"));
}

function printUptime() {
    const uptimeSeconds = Math.floor(process.uptime());
    const uptime = [
        Math.floor(uptimeSeconds / 3600),
        Math.floor(uptimeSeconds / 60) % 60,
        uptimeSeconds % 60,
    ].map((part) => String(part).padStart(2, "0")).join(":");
    const message = `Uptime ${uptime}`;
    if (interactiveUptime) {
        process.stdout.cursorTo(0);
        process.stdout.clearLine(0);
        process.stdout.write(message);
    } else {
        console.log(message);
    }
}

const once = process.argv.includes("--once");
const interactiveUptime = process.stdout.isTTY && !once;
let station: Station | undefined;
let latest: Awaited<ReturnType<typeof fetchBoard>> | undefined;

if (!once) {
    const clientDirectory = new URL("../../hvv-eta-client/", import.meta.url);
    const files = new Map([
        ["/", {name: "index.html", type: "text/html"}],
        ["/index.html", {name: "index.html", type: "text/html"}],
        ["/styles.css", {name: "styles.css", type: "text/css"}],
        ["/board.js", {name: "board.js", type: "text/javascript"}],
    ]);
    const port = Number(process.env.PORT ?? 3000);

    createServer(async (request, response) => {
        const path = request.url?.split("?")[0] ?? "/";
        if (request.method !== "GET") {
            response.writeHead(405, {Allow: "GET"}).end();
            return;
        }
        if (path === "/api/departures") {
            response.writeHead(latest ? 200 : 503, {
                "Content-Type": "application/json; charset=utf-8",
                "Cache-Control": "no-store",
            }).end(JSON.stringify(latest ? formatBoard(latest) : {error: "Departures are temporarily unavailable."}));
            return;
        }
        const file = files.get(path);
        if (!file) {
            response.writeHead(404).end("Not found");
            return;
        }
        try {
            const body = await readFile(new URL(file.name, clientDirectory));
            response.writeHead(200, {
                "Content-Type": `${file.type}; charset=utf-8`,
                "Cache-Control": "no-cache",
            }).end(body);
        } catch {
            response.writeHead(404).end("Frontend file unavailable");
        }
    }).listen(port, () => {
        if (debug) console.log(`Departure board available at http://localhost:${port}/`);
    });
}

do {
    try {
        station ??= await findStop(stopName, stopId);
        latest = await fetchBoard(station);
        if (debug) printBoard(formatBoard(latest));
    } catch (error) {
        latest = undefined;
        if (debug) console.error(`Geofox update failed: ${error instanceof Error ? error.message : String(error)}`);
        if (once) process.exitCode = 1;
    }
    printUptime();
    if (!once) {
        await sleep(refreshInterval);
        if (interactiveUptime && debug) {
            process.stdout.cursorTo(0);
            process.stdout.clearLine(0);
        }
    }
} while (!once);
