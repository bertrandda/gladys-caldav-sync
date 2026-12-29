// -----------------------------------------------------------------------------
// iCalendar parsing and recurrence expansion (ical.js).
//
// Gladys stores occurrences, not rules: every recurring event is expanded here
// into its occurrences over the sync window (RRULE, RDATE, EXDATE handled by
// the ical.js iterator, modified occurrences taken from their RECURRENCE-ID
// override).
//
// Output, one entry per occurrence overlapping the window:
//   { uid, occurrence, summary, description, location, url, start, end, allDay }
//   - `occurrence` is null for a non-recurring event, else a compact UTC stamp
//     of its RECURRENCE-ID (`20261005T070000Z`, or `20261005` for a date);
//   - a timed event has ISO UTC `start` / `end`;
//   - a full-day event has `YYYY-MM-DD` dates, `end` EXCLUSIVE (iCalendar
//     DTEND convention), what Gladys expects with `full_day: true`.
// -----------------------------------------------------------------------------

import ICAL from 'ical.js';

// Upper bound of iterations per recurring event: a rule without end that
// starts long before the window must not loop forever.
const MAX_ITERATIONS = 20_000;
const DAY_MS = 24 * 60 * 60 * 1000;
// Option of ICAL.Event. Without it, ical.js relates to an event every modified
// occurrence of the VCALENDAR, those of the other events included.
const NO_OVERRIDE = { exceptions: [] };

const pad = (n) => String(n).padStart(2, '0');

function dateString(time) {
  return `${time.year}-${pad(time.month)}-${pad(time.day)}`;
}

// One formatter per zone, reused: each Intl.DateTimeFormat holds native memory
// the garbage collector is slow to release, and one expansion needs it
// thousands of times. The zone names come from the calendars, so the cache is
// bounded, and keyed in lower case (Intl ignores the case of a zone name).
const MAX_ZONE_FORMATTERS = 100;
const zoneFormatters = new Map();

// Throws a RangeError on an unknown zone (nothing is cached then).
function zoneFormatter(timeZone) {
  const key = timeZone.toLowerCase();
  let formatter = zoneFormatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    if (zoneFormatters.size >= MAX_ZONE_FORMATTERS) {
      // A Map iterates in insertion order: drop the oldest.
      zoneFormatters.delete(zoneFormatters.keys().next().value);
    }
    zoneFormatters.set(key, formatter);
  }
  return formatter;
}

// Offset (ms) of an IANA zone at a given instant, through Intl.
function zoneOffsetMs(timeZone, instantMs) {
  const parts = zoneFormatter(timeZone).formatToParts(new Date(instantMs));
  const get = (type) => Number(parts.find((part) => part.type === type).value);
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  );
  return asUtc - instantMs;
}

function isKnownIanaZone(tzid) {
  try {
    zoneFormatter(tzid);
    return true;
  } catch {
    return false;
  }
}

/**
 * An IANA zone usable by ical.js, for the TZIDs without VTIMEZONE. Handing the
 * zone to ical.js, rather than correcting its results, lets it compare the
 * occurrences with the UTC values of a rule (UNTIL, EXDATE, RECURRENCE-ID).
 */
class IanaZone extends ICAL.Timezone {
  constructor(tzid) {
    super({ tzid });
  }

  /** Offset (seconds) of a wall clock time of the zone. */
  utcOffset({ year, month, day, hour, minute, second }) {
    const wallAsUtc = Date.UTC(year, month - 1, day, hour, minute, second);
    // Two passes settle the offset across a DST change.
    const instant = wallAsUtc - zoneOffsetMs(this.tzid, wallAsUtc);
    return zoneOffsetMs(this.tzid, instant) / 1000;
  }
}

/** The timezone of the container, for the TZIDs nothing defines. */
class ContainerZone extends ICAL.Timezone {
  utcOffset({ year, month, day, hour, minute, second }) {
    const instant = new Date(year, month - 1, day, hour, minute, second).getTime();
    return (Date.UTC(year, month - 1, day, hour, minute, second) - instant) / 1000;
  }
}

/** A VCALENDAR looking for the zones it does not define with `findZone`. */
class Calendar extends ICAL.Component {
  constructor(jCal, findZone) {
    super(jCal);
    this.findZone = findZone;
  }

  getTimeZoneByID(tzid) {
    return super.getTimeZoneByID(tzid) ?? this.findZone(tzid);
  }
}

/**
 * Resolver of the TZIDs an object does not define (RFC 7809 lets servers omit
 * the standard VTIMEZONEs): the IANA database, then the VTIMEZONEs of the other
 * objects of the same calendar, then the timezone of the container, which
 * Gladys sets (`TZ`) to its own.
 *
 * The definitions never go through ICAL.TimezoneService: it is shared by the
 * whole process, and would apply them to the calendars of the other users.
 */
function createZoneFinder(calendars) {
  const zones = new Map();
  const find = (tzid) => {
    if (isKnownIanaZone(tzid)) {
      return new IanaZone(tzid);
    }
    for (const calendar of calendars) {
      for (const component of calendar.getAllSubcomponents('vtimezone')) {
        if (component.getFirstPropertyValue('tzid') === tzid) {
          return new ICAL.Timezone({ component, tzid });
        }
      }
    }
    return new ContainerZone({ tzid });
  };
  return (tzid) => {
    if (!zones.has(tzid)) {
      zones.set(tzid, find(tzid));
    }
    return zones.get(tzid);
  };
}

/**
 * Some producers write the TZID on DTSTART only: the other times of the event
 * without zone are then in the zone of DTSTART. To call before reading them.
 */
function inheritStartZone(vevent) {
  const tzid = vevent.getFirstProperty('dtstart').getParameter('tzid');
  if (!tzid) {
    return;
  }
  for (const name of ['dtend', 'exdate', 'rdate']) {
    for (const property of vevent.getAllProperties(name)) {
      if (!property.getParameter('tzid')) {
        property.setParameter('tzid', tzid);
      }
    }
  }
}

/**
 * Give the UNTIL of a timed event what it may lack compared with DTSTART, a
 * time or a zone: ical.js compares it as is with every occurrence.
 */
function completeUntil(vevent) {
  const start = vevent.getFirstPropertyValue('dtstart');
  if (start.isDate) {
    return;
  }
  for (const property of vevent.getAllProperties('rrule')) {
    const rule = property.getFirstValue();
    if (rule.until?.isDate) {
      // Midnight for ical.js, which would drop the occurrence of the last day.
      const { year, month, day } = rule.until;
      rule.until = new ICAL.Time(
        { year, month, day, hour: 23, minute: 59, second: 59 },
        start.zone,
      );
    } else if (rule.until?.zone === ICAL.Timezone.localTimezone) {
      rule.until.zone = start.zone;
    }
  }
}

/** Instant (ms) of a timed ICAL.Time; without zone, in the container's one. */
function toInstantMs(time) {
  return time.toJSDate().getTime();
}

function compactStamp(time) {
  if (time.isDate) {
    return `${time.year}${pad(time.month)}${pad(time.day)}`;
  }
  return new Date(toInstantMs(time)).toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
}

function textProperty(component, name) {
  const value = component.getFirstPropertyValue(name);
  return typeof value === 'string' ? value : value ? String(value) : '';
}

function addDays(date, days) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d) + days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * Build one occurrence from its component (the master, or the override of a
 * modified occurrence) and its effective start / end.
 */
function buildOccurrence(component, startTime, endTime, occurrence) {
  const base = {
    uid: textProperty(component, 'uid'),
    occurrence,
    summary: textProperty(component, 'summary'),
    description: textProperty(component, 'description'),
    location: textProperty(component, 'location'),
    url: textProperty(component, 'url'),
  };
  if (startTime.isDate) {
    const start = dateString(startTime);
    let end = endTime ? dateString(endTime) : addDays(start, 1);
    if (end <= start) {
      end = addDays(start, 1);
    }
    return { ...base, start, end, allDay: true };
  }
  const startMs = toInstantMs(startTime);
  let endMs = endTime ? toInstantMs(endTime) : startMs;
  if (endMs < startMs) {
    endMs = startMs;
  }
  return {
    ...base,
    start: new Date(startMs).toISOString(),
    end: new Date(endMs).toISOString(),
    allDay: false,
  };
}

/**
 * Whether an occurrence overlaps the window, by the rule of the Gladys core
 * (`start < to` and either `end > from` or `start >= from`). Full-day dates
 * are read as UTC midnights; the window bounds sit at UTC noon (see
 * src/sync.js), which gives the same answer whatever the instance timezone.
 */
export function overlapsWindow(event, window) {
  const from = window.from.getTime();
  const to = window.to.getTime();
  const start = Date.parse(event.start);
  const end = Date.parse(event.end);
  return start < to && (end > from || start >= from);
}

function isCancelled(component) {
  return textProperty(component, 'status').toUpperCase() === 'CANCELLED';
}

/**
 * Make a modified occurrence usable by ical.js, which needs its DTSTART.
 * Throws when one of its dates cannot be read: found in the middle of the
 * expansion, it would cost the event all its other occurrences.
 * @param {ICAL.Component} override
 * @param {ICAL.Component | null} master
 */
function prepareOverride(override, master) {
  if (isCancelled(override) || !override.hasProperty('dtstart')) {
    // The slot is all there is to know about a cancelled occurrence.
    const [, params, type, value] = override.getFirstProperty('recurrence-id').toJSON();
    override.removeAllProperties('dtstart');
    // Without zone, it is a time of the event (a time in UTC ignores the TZID).
    const tzid = params.tzid ?? master?.getFirstProperty('dtstart').getParameter('tzid');
    override.addProperty(
      new ICAL.Property(['dtstart', tzid ? { ...params, tzid } : { ...params }, type, value]),
    );
    if (isCancelled(override)) {
      override.removeAllProperties('dtend');
      override.removeAllProperties('duration');
    } else if (master && !override.hasProperty('dtend') && !override.hasProperty('duration')) {
      override.addPropertyWithValue('duration', new ICAL.Event(master, NO_OVERRIDE).duration);
    }
  }
  inheritStartZone(override);
  const event = new ICAL.Event(override);
  for (const time of [event.recurrenceId, event.startDate, event.endDate]) {
    compactStamp(time);
  }
}

/**
 * Parse an iCalendar text into the jCal of each VCALENDAR it holds: a feed may
 * chain several of them (RFC 5545 §3.4). Throws on anything else, which would
 * otherwise read as a calendar without events.
 * @param {string} text
 * @returns {Array<Array>}
 */
function parseCalendars(text) {
  // Two things some producers write and ical.js does not know: a byte order
  // mark first, and CR CR LF line endings (the CR would end up in the names).
  let clean = text.replace(/^\uFEFF/, '');
  if (clean.includes('\r\r\n')) {
    clean = clean.replace(/\r+\n/g, '\r\n');
  }
  // One component comes alone, several come in an array.
  const parsed = ICAL.parse(clean);
  const roots = Array.isArray(parsed[0]) ? parsed : [parsed];
  if (roots.some(([name]) => name !== 'vcalendar')) {
    throw new Error('not a VCALENDAR');
  }
  return roots;
}

/**
 * Expand the VEVENTs of a set of iCalendar texts into the occurrences
 * overlapping the window.
 * @param {string[]} icsTexts calendar objects fetched from the server
 * @param {{ from: Date, to: Date }} window
 * @param {object} [options]
 * @param {(error: Error) => void} [options.onError] called for every object or
 *   event that cannot be read (the others are still returned)
 * @param {boolean} [options.strict] throw when an object cannot be parsed or
 *   when none of the events can be read, instead of returning nothing for them
 * @returns {Array<object>} occurrences, see the header of this file
 */
export function expandEvents(icsTexts, window, { onError, strict = false } = {}) {
  // Group the VEVENTs by UID across objects: a modified occurrence normally
  // sits in the same object as its master, but nothing forbids splitting them.
  const byUid = new Map();
  const calendars = [];
  const findZone = createZoneFinder(calendars);
  let found = 0; // VEVENTs of the texts
  for (const text of icsTexts) {
    try {
      const parsed = parseCalendars(text).map((jCal) => new Calendar(jCal, findZone));
      calendars.push(...parsed);
      for (const vevent of parsed.flatMap((calendar) => calendar.getAllSubcomponents('vevent'))) {
        found += 1;
        const uid = textProperty(vevent, 'uid');
        const isOverride = vevent.hasProperty('recurrence-id');
        if (uid === '' || !(isOverride || vevent.hasProperty('dtstart'))) {
          continue;
        }
        if (!byUid.has(uid)) {
          byUid.set(uid, { master: null, exceptions: [] });
        }
        const entry = byUid.get(uid);
        if (isOverride) {
          entry.exceptions.push(vevent);
        } else {
          entry.master = vevent;
        }
      }
    } catch (error) {
      if (strict) {
        throw new Error(`unreadable iCalendar object: ${error.message}`, { cause: error });
      }
      onError?.(error);
    }
  }

  const occurrences = [];
  const keep = (occurrence) => {
    if (overlapsWindow(occurrence, window)) {
      occurrences.push(occurrence);
    }
  };

  let read = 0; // events (UID) expanded without error, in the window or not
  for (const { master, exceptions: overrides } of byUid.values()) {
    try {
      if (master) {
        inheritStartZone(master);
        completeUntil(master);
      }
      const exceptions = overrides.filter((override) => {
        try {
          prepareOverride(override, master);
          return true;
        } catch (error) {
          onError?.(error);
          return false;
        }
      });
      if (!master) {
        // Orphan overrides (the master was not returned by the time-range
        // query): each one stands as a single occurrence.
        for (const exception of exceptions) {
          if (isCancelled(exception)) continue;
          const event = new ICAL.Event(exception);
          const recurrenceId = exception.getFirstPropertyValue('recurrence-id');
          keep(
            buildOccurrence(exception, event.startDate, event.endDate, compactStamp(recurrenceId)),
          );
        }
        read += exceptions.length > 0 ? 1 : 0;
        continue;
      }

      const event = new ICAL.Event(master, { exceptions }); // see NO_OVERRIDE

      if (!event.isRecurring()) {
        if (!isCancelled(master)) {
          keep(buildOccurrence(master, event.startDate, event.endDate, null));
        }
        read += 1;
        continue;
      }

      const iterator = event.iterator();
      const toMs = window.to.getTime();
      for (let i = 0, next = iterator.next(); next && i < MAX_ITERATIONS; i += 1) {
        const details = event.getOccurrenceDetails(next);
        const component = details.item.component;
        const occurrenceStartMs = details.startDate.isDate
          ? Date.parse(dateString(details.startDate))
          : toInstantMs(details.startDate);
        // Overrides may move an occurrence later than its slot: stop only
        // once the regular slots are past the window.
        const slotMs = next.isDate ? Date.parse(dateString(next)) : toInstantMs(next);
        if (slotMs >= toMs && occurrenceStartMs >= toMs) {
          break;
        }
        if (!isCancelled(component)) {
          keep(
            buildOccurrence(
              component,
              details.startDate,
              details.endDate,
              compactStamp(details.recurrenceId),
            ),
          );
        }
        next = iterator.next();
      }
      read += 1;
    } catch (error) {
      onError?.(error);
    }
  }
  if (strict && found > 0 && read === 0) {
    throw new Error(`unreadable iCalendar object: none of its ${found} event(s) could be read`);
  }

  occurrences.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  return occurrences;
}
