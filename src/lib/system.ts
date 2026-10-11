// macOS services OmniFocus itself uses but Omni Automation does not expose:
// calendar events (Forecast) and this Mac's location (Nearby). Both run JXA
// against EventKit and CoreLocation, so the permission belongs to whichever app
// runs `of` (the terminal), granted in System Settings › Privacy & Security.

import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export type CalendarAccess = 'full' | 'writeOnly' | 'denied' | 'restricted' | 'notDetermined';

export interface CalEvent {
  id: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  calendar: string;
  location: string | null;
}

export interface CalendarResult {
  access: CalendarAccess;
  events: CalEvent[];
}

export interface GeoPoint {
  latitude: number;
  longitude: number;
  /** Where the point came from, for display: "this Mac" or what the user typed. */
  label: string;
}

function jxa(script: string, timeoutMs = 20_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'osascript',
      ['-l', 'JavaScript', '-'],
      { timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024 },
      (err, stdout) => {
        if (err) reject(err);
        else resolve(stdout.trim());
      }
    );
    child.stdin?.on('error', () => {});
    child.stdin?.end(script);
  });
}

// EKAuthorizationStatus: 0 not determined, 1 restricted, 2 denied, 3 full access, 4 write only.
const ACCESS: CalendarAccess[] = ['notDetermined', 'restricted', 'denied', 'full', 'writeOnly'];

export async function calendarEvents(from: Date, to: Date): Promise<CalendarResult> {
  const out = await jxa(`
    ObjC.import('EventKit');
    const status = Number($.EKEventStore.authorizationStatusForEntityType(0));
    const events = [];
    if (status === 3) {
      const store = $.EKEventStore.alloc.init;
      const pred = store.predicateForEventsWithStartDateEndDateCalendars(
        $.NSDate.dateWithTimeIntervalSince1970(${from.getTime() / 1000}),
        $.NSDate.dateWithTimeIntervalSince1970(${to.getTime() / 1000}),
        store.calendarsForEntityType(0));
      const list = store.eventsMatchingPredicate(pred);
      for (let i = 0; i < list.count; i++) {
        const e = list.objectAtIndex(i);
        events.push({
          id: ObjC.unwrap(e.eventIdentifier) || String(i),
          title: ObjC.unwrap(e.title) || '(no title)',
          start: new Date(e.startDate.timeIntervalSince1970 * 1000).toISOString(),
          end: new Date(e.endDate.timeIntervalSince1970 * 1000).toISOString(),
          allDay: !!e.allDay,
          calendar: ObjC.unwrap(e.calendar.title) || '',
          location: ObjC.unwrap(e.location) || null,
        });
      }
    }
    JSON.stringify({ status, events });
  `);
  const r = JSON.parse(out) as { status: number; events: CalEvent[] };
  return { access: ACCESS[r.status] ?? 'denied', events: r.events };
}

/** Shows macOS's calendar permission prompt (once) and waits for the answer. */
export async function requestCalendarAccess(): Promise<CalendarAccess> {
  const out = await jxa(
    `
    ObjC.import('EventKit');
    const store = $.EKEventStore.alloc.init;
    let done = false;
    store.requestFullAccessToEventsWithCompletion(() => { done = true; });
    const until = Date.now() + 110000;
    while (!done && Date.now() < until) $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.2));
    String(Number($.EKEventStore.authorizationStatusForEntityType(0)));
  `,
    120_000
  );
  return ACCESS[Number(out)] ?? 'denied';
}

/**
 * This Mac's location from CoreLocation. With `ask`, macOS may show its
 * permission prompt; without it, an app that has not been allowed gets an
 * error at once.
 */
export async function deviceLocation(ask: boolean): Promise<GeoPoint> {
  const out = await jxa(
    `
    ObjC.import('CoreLocation');
    const m = $.CLLocationManager.alloc.init;
    // CLAuthorizationStatus: 0 not determined, 1 restricted, 2 denied, 3 always, 4 when in use.
    let status = Number(m.authorizationStatus);
    if (status === 0 && ${ask}) m.requestWhenInUseAuthorization;
    if (status === 1 || status === 2 || (status === 0 && !${ask})) {
      JSON.stringify({ status });
    } else {
      m.startUpdatingLocation;
      const until = Date.now() + 15000;
      while (Date.now() < until) {
        $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.2));
        status = Number(m.authorizationStatus);
        if (status === 1 || status === 2) break;
        const loc = m.location;
        if (loc && !loc.isNil()) break;
      }
      m.stopUpdatingLocation;
      const loc = m.location;
      JSON.stringify(loc && !loc.isNil()
        ? { status, latitude: loc.coordinate.latitude, longitude: loc.coordinate.longitude }
        : { status });
    }
  `,
    30_000
  );
  const r = JSON.parse(out) as { status: number; latitude?: number; longitude?: number };
  if (typeof r.latitude === 'number' && typeof r.longitude === 'number') {
    return { latitude: r.latitude, longitude: r.longitude, label: 'this Mac' };
  }
  if (r.status === 1 || r.status === 2) {
    throw new Error(
      'Location access is off for this terminal: System Settings › Privacy & Security › Location Services'
    );
  }
  if (r.status === 0)
    throw new Error('This terminal has not been allowed to use Location Services yet');
  throw new Error('macOS did not report a location in time');
}

/** Great-circle distance in kilometres. */
export function distanceKm(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number }
): number {
  const rad = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * rad;
  const dLon = (b.longitude - a.longitude) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

/** "32.7157, -117.1611" → a point; anything else → null. */
export function parseLatLng(text: string): { latitude: number; longitude: number } | null {
  const m = text.trim().match(/^(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const latitude = Number(m[1]);
  const longitude = Number(m[2]);
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return { latitude, longitude };
}

/** The location the user last set, kept between runs. */
export function stateFile(): string {
  const base = process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state');
  return join(base, 'of-tui', 'state.json');
}

export function loadSavedLocation(file = stateFile()): GeoPoint | null {
  try {
    const s = JSON.parse(readFileSync(file, 'utf8')) as { location?: GeoPoint };
    return s.location ?? null;
  } catch {
    return null;
  }
}

export function saveLocation(location: GeoPoint | null, file = stateFile()): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ location }, null, 2)}\n`);
}
