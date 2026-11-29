import { createServer } from "node:http";

const station = {
  id: "Mock:Stadionstrasse",
  name: "Stadionstraße",
  combinedName: "Hamburg, Stadionstraße",
  type: "STATION",
};

const routes = [
  { name: "2", destination: "Berliner Tor", direction: 1, offset: 1, delay: 120 },
  { name: "3", destination: "Kraftwerk Tiefstack", direction: 1, offset: 4, delay: 0 },
  { name: "X3", destination: "Meßberg", direction: 1, offset: 7 },
  { name: "2", destination: "Aneken", direction: 6, offset: 2, delay: 60 },
  { name: "3", destination: "Schenefelder Platz", direction: 6, offset: 5, delay: 0 },
  { name: "X3", destination: "Schenefelder Platz", direction: 6, offset: 8, delay: 120 },
];
const startedAt = Date.now();

createServer(async (request, response) => {
  response.setHeader("Content-Type", "application/json");
  try {
    if (request.method !== "POST") {
      response.writeHead(405).end(JSON.stringify({ returnCode: "ERROR" }));
      return;
    }
    request.setEncoding("utf8");
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);

    if (request.url === "/gti/public/checkName") {
      const name = body.theName?.name?.trim().normalize("NFC").toLocaleLowerCase("de-DE");
      const matches = [station.name, station.combinedName].some((label) => label.toLocaleLowerCase("de-DE") === name);
      response.end(JSON.stringify({ returnCode: "OK", results: matches ? [station] : [] }));
      return;
    }

    if (request.url === "/gti/public/departureList") {
      if (body.station?.id !== station.id) {
        response.end(JSON.stringify({ returnCode: "ERROR", errorText: "Unknown mock station ID" }));
        return;
      }
      const elapsedMinutes = Math.floor((Date.now() - startedAt) / 60_000);
      const departures = routes.flatMap((route, routeIndex) => {
        const firstTrip = Math.max(0, Math.ceil((elapsedMinutes - route.offset - (route.delay ?? 0) / 60) / 10));
        return Array.from({ length: 3 }, (_, index) => {
          const trip = firstTrip + index;
          return {
            direction: route.direction,
            timeOffset: route.offset + 10 * trip - elapsedMinutes,
            delay: body.useRealtime ? route.delay : undefined,
            serviceId: trip * routes.length + routeIndex,
            line: { name: route.name, direction: route.destination, type: { simpleType: "BUS" } },
          };
        });
      });
      response.end(JSON.stringify({ returnCode: "OK", departures }));
      return;
    }

    response.writeHead(404).end(JSON.stringify({ returnCode: "ERROR" }));
  } catch {
    response.writeHead(400).end(JSON.stringify({ returnCode: "ERROR", errorText: "Invalid mock request" }));
  }
}).listen(8787, "127.0.0.1", () => {
  console.log("Geofox mock listening at http://127.0.0.1:8787/gti/public/");
});
