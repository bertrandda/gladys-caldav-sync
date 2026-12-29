import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expandEvents } from '../src/ical.js';
import { PARIS_VTIMEZONE, ics, vevent } from './helpers.js';

const NEW_YORK_VTIMEZONE = `BEGIN:VTIMEZONE
TZID:America/New_York
BEGIN:DAYLIGHT
DTSTART:20070311T020000
RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU
TZOFFSETFROM:-0500
TZOFFSETTO:-0400
END:DAYLIGHT
BEGIN:STANDARD
DTSTART:20071104T020000
RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU
TZOFFSETFROM:-0400
TZOFFSETTO:-0500
END:STANDARD
END:VTIMEZONE`;

const window = {
  from: new Date('2026-09-28T12:00:00Z'),
  to: new Date('2027-01-01T12:00:00Z'),
};

test('a timed event with a VTIMEZONE is converted to UTC', () => {
  const [event] = expandEvents(
    [
      ics(
        PARIS_VTIMEZONE,
        `BEGIN:VEVENT
UID:dentist@example.com
DTSTART;TZID=Europe/Paris:20261014T090000
DTEND;TZID=Europe/Paris:20261014T093000
SUMMARY:Dentist
LOCATION:12 rue de la Paix
DESCRIPTION:Bring the X-rays
URL:https://example.com/booking/42
END:VEVENT`,
      ),
    ],
    window,
  );
  assert.deepEqual(event, {
    uid: 'dentist@example.com',
    occurrence: null,
    summary: 'Dentist',
    description: 'Bring the X-rays',
    location: '12 rue de la Paix',
    url: 'https://example.com/booking/42',
    start: '2026-10-14T07:00:00.000Z',
    end: '2026-10-14T07:30:00.000Z',
    allDay: false,
  });
});

test('a TZID without VTIMEZONE is resolved through the IANA database', () => {
  const [summer, winter] = expandEvents(
    [
      ics(`BEGIN:VEVENT
UID:winter
DTSTART;TZID=America/New_York:20261210T090000
DTEND;TZID=America/New_York:20261210T100000
SUMMARY:Winter
END:VEVENT`),
      ics(`BEGIN:VEVENT
UID:summer
DTSTART;TZID=America/New_York:20261001T090000
DURATION:PT1H
SUMMARY:Summer
END:VEVENT`),
    ],
    window,
  ).sort((a, b) => a.uid.localeCompare(b.uid));
  assert.equal(summer.start, '2026-10-01T13:00:00.000Z');
  assert.equal(summer.end, '2026-10-01T14:00:00.000Z');
  assert.equal(winter.start, '2026-12-10T14:00:00.000Z');
});

test('the date formatter of a zone is created once, not per occurrence', (t) => {
  const constructor = t.mock.method(Intl, 'DateTimeFormat');
  const expand = () =>
    expandEvents(
      [
        ics(`BEGIN:VEVENT
UID:daily
DTSTART;TZID=Asia/Tokyo:20260901T090000
DTEND;TZID=Asia/Tokyo:20260901T093000
RRULE:FREQ=DAILY
SUMMARY:Daily
END:VEVENT`),
      ],
      window,
    );
  const events = expand();
  assert.ok(events.length > 90);
  assert.equal(events[0].start, '2026-09-29T00:00:00.000Z');
  assert.deepEqual(expand(), events);
  assert.equal(constructor.mock.callCount(), 1);
});

test('the formatter cache ignores the case of a zone and is bounded', (t) => {
  const constructor = t.mock.method(Intl, 'DateTimeFormat');
  const startIn = (tzid) =>
    expandEvents(
      [
        ics(`BEGIN:VEVENT
UID:meeting
DTSTART;TZID="${tzid}":20261014T090000
SUMMARY:Meeting
END:VEVENT`),
      ],
      window,
    )[0].start;

  for (const tzid of ['Asia/Seoul', 'asia/seoul', 'ASIA/SEOUL']) {
    assert.equal(startIn(tzid), '2026-10-14T00:00:00.000Z');
  }
  assert.equal(constructor.mock.callCount(), 1);

  // 100 other zones (numeric offsets are valid ones) push the first one out.
  for (let i = 0; i < 100; i += 1) {
    const minutes = String(i % 60).padStart(2, '0');
    startIn(`+0${1 + Math.floor(i / 60)}:${minutes}`);
  }
  assert.equal(constructor.mock.callCount(), 101);
  assert.equal(startIn('Asia/Seoul'), '2026-10-14T00:00:00.000Z');
  assert.equal(constructor.mock.callCount(), 102);
});

test('the VTIMEZONE of a calendar does not apply to the other calendars', () => {
  const event = `BEGIN:VEVENT
UID:meeting
DTSTART;TZID=Asia/Manila:20261014T090000
SUMMARY:Meeting
END:VEVENT`;
  const wrongManila = `BEGIN:VTIMEZONE
TZID:Asia/Manila
BEGIN:STANDARD
DTSTART:19700101T000000
TZOFFSETFROM:-0500
TZOFFSETTO:-0500
END:STANDARD
END:VTIMEZONE`;
  const start = (...parts) => expandEvents([ics(...parts)], window)[0].start;
  // A calendar keeps its own definition...
  assert.equal(start(wrongManila, event), '2026-10-14T14:00:00.000Z');
  // ...and the next one is resolved through the IANA database.
  assert.equal(start(event), '2026-10-14T01:00:00.000Z');
});

// The same event must expand the same way whether the server sends the
// VTIMEZONE or omits it (RFC 7809). East and west of UTC: a time wrongly read
// as UTC ends the recurrence too early on one side only.
for (const [name, lines, days] of [
  ['UNTIL in UTC', 'RRULE:FREQ=DAILY;UNTIL=20261007T{utc}0000Z', [5, 6, 7]],
  ['UNTIL without zone', 'RRULE:FREQ=DAILY;UNTIL=20261007T090000', [5, 6, 7]],
  ['EXDATE in UTC', 'RRULE:FREQ=DAILY;COUNT=3\nEXDATE:20261006T{utc}0000Z', [5, 7]],
  ['EXDATE without zone', 'RRULE:FREQ=DAILY;COUNT=3\nEXDATE:20261006T090000', [5, 7]],
]) {
  test(`a recurring event with an ${name}, with or without VTIMEZONE`, () => {
    for (const [zone, vtimezone, utc] of [
      ['Europe/Paris', PARIS_VTIMEZONE, '07'],
      ['America/New_York', NEW_YORK_VTIMEZONE, '13'],
    ]) {
      const event = `BEGIN:VEVENT
UID:daily
DTSTART;TZID=${zone}:20261005T090000
${lines.replace('{utc}', utc)}
SUMMARY:Daily
END:VEVENT`;
      const starts = (...parts) => expandEvents([ics(...parts)], window).map((e) => e.start);
      const expected = days.map((day) => `2026-10-0${day}T${utc}:00:00.000Z`);
      assert.deepEqual(starts(event), expected, `${zone} without VTIMEZONE`);
      assert.deepEqual(starts(vtimezone, event), expected, `${zone} with VTIMEZONE`);
    }
  });
}

test('an UNTIL without time includes the occurrence of that day', () => {
  // [DTSTART, UNTIL, expected starts], the times in UTC.
  for (const [dtstart, until, expected] of [
    [';TZID=Europe/Paris:20261005T090000', '20261006', ['05T07:00', '06T07:00']],
    // The day is the one of the event: 23:30 in New York is the next day in UTC.
    [';TZID=America/New_York:20261005T233000', '20261006', ['06T03:30', '07T03:30']],
    // 00:30 in Paris on 07/10 is still 06/10 in UTC, but after the last day.
    [';TZID=Europe/Paris:20261005T003000', '20261006', ['04T22:30', '05T22:30']],
    [':20261005T090000Z', '20261006', ['05T09:00', '06T09:00']],
  ]) {
    const events = expandEvents(
      [
        ics(`BEGIN:VEVENT
UID:daily
DTSTART${dtstart}
RRULE:FREQ=DAILY;UNTIL=${until}
SUMMARY:Daily
END:VEVENT`),
      ],
      window,
    );
    assert.deepEqual(
      events.map((e) => e.start),
      expected.map((start) => `2026-10-${start}:00.000Z`),
      `DTSTART${dtstart}`,
    );
  }
});

test('a full-day event keeps its UNTIL', () => {
  const events = expandEvents(
    [
      ics(`BEGIN:VEVENT
UID:bins
DTSTART;VALUE=DATE:20261005
RRULE:FREQ=DAILY;UNTIL=20261007
SUMMARY:Bins
END:VEVENT`),
    ],
    window,
  );
  assert.deepEqual(
    events.map((e) => e.start),
    ['2026-10-05', '2026-10-06', '2026-10-07'],
  );
});

test('a modified occurrence only replaces the one of its own event', () => {
  // A feed holds every event in one VCALENDAR; these ones share their slots.
  const daily = (uid) => `BEGIN:VEVENT
UID:${uid}
DTSTART:20261005T090000Z
RRULE:FREQ=DAILY;COUNT=3
SUMMARY:${uid}
END:VEVENT`;
  const events = expandEvents(
    [
      ics(
        daily('a'),
        `BEGIN:VEVENT
UID:a
RECURRENCE-ID:20261006T090000Z
DTSTART:20261006T150000Z
SUMMARY:a (moved)
END:VEVENT
BEGIN:VEVENT
UID:a
RECURRENCE-ID:20261007T090000Z
DTSTART:20261007T090000Z
STATUS:CANCELLED
SUMMARY:a
END:VEVENT`,
        daily('b'),
      ),
    ],
    window,
  );
  const startsOf = (uid) =>
    events.filter((e) => e.uid === uid).map((e) => [e.summary, e.start.slice(8, 13)]);
  assert.deepEqual(startsOf('a'), [
    ['a', '05T09'],
    ['a (moved)', '06T15'],
  ]);
  assert.deepEqual(startsOf('b'), [
    ['b', '05T09'],
    ['b', '06T09'],
    ['b', '07T09'],
  ]);
});

// A daily event of 3 days, whose second occurrence has a broken override.
for (const [name, override, expected, errorCount] of [
  [
    'an unreadable one is reported, its slot keeps the regular occurrence',
    'RECURRENCE-ID:20261006T090000Z\nDTSTART:\nSUMMARY:Broken',
    ['Daily 05T09-10', 'Daily 06T09-10', 'Daily 07T09-10'],
    1,
  ],
  [
    'an unreadable RECURRENCE-ID is reported',
    'RECURRENCE-ID:\nDTSTART:20261006T110000Z\nSUMMARY:Broken',
    ['Daily 05T09-10', 'Daily 06T09-10', 'Daily 07T09-10'],
    1,
  ],
  [
    'a cancelled one does not need a DTSTART',
    'RECURRENCE-ID:20261006T090000Z\nSTATUS:CANCELLED',
    ['Daily 05T09-10', 'Daily 07T09-10'],
    0,
  ],
  [
    'a cancelled one does not need a readable DTSTART',
    'RECURRENCE-ID:20261006T090000Z\nDTSTART:\nSTATUS:CANCELLED',
    ['Daily 05T09-10', 'Daily 07T09-10'],
    0,
  ],
  [
    'without DTSTART it stays in its slot',
    'RECURRENCE-ID:20261006T090000Z\nSUMMARY:Renamed',
    ['Daily 05T09-10', 'Renamed 06T09-10', 'Daily 07T09-10'],
    0,
  ],
]) {
  test(`modified occurrence: ${name}`, () => {
    const errors = [];
    const events = expandEvents(
      [
        ics(`BEGIN:VEVENT
UID:daily
DTSTART:20261005T090000Z
DTEND:20261005T100000Z
RRULE:FREQ=DAILY;COUNT=3
SUMMARY:Daily
END:VEVENT
BEGIN:VEVENT
UID:daily
${override}
END:VEVENT`),
      ],
      window,
      { onError: (error) => errors.push(error) },
    );
    assert.deepEqual(
      events.map((e) => `${e.summary} ${e.start.slice(8, 13)}-${e.end.slice(11, 13)}`),
      expected,
    );
    assert.equal(errors.length, errorCount);
  });
}

test('a modified occurrence without DTSTART takes the zone of its event', () => {
  for (const override of [
    'RECURRENCE-ID:20261006T090000',
    // The end without zone is in the one of the event too.
    'RECURRENCE-ID:20261006T130000Z\nDTEND:20261006T100000',
  ]) {
    for (const definition of [[], [NEW_YORK_VTIMEZONE]]) {
      const events = expandEvents(
        [
          ics(
            ...definition,
            `BEGIN:VEVENT
UID:daily
DTSTART;TZID=America/New_York:20261005T090000
DTEND;TZID=America/New_York:20261005T100000
RRULE:FREQ=DAILY;COUNT=2
SUMMARY:Daily
END:VEVENT
BEGIN:VEVENT
UID:daily
${override}
SUMMARY:Renamed
END:VEVENT`,
          ),
        ],
        window,
      );
      assert.deepEqual(
        events.map((e) => [e.summary, e.start, e.end]),
        [
          ['Daily', '2026-10-05T13:00:00.000Z', '2026-10-05T14:00:00.000Z'],
          ['Renamed', '2026-10-06T13:00:00.000Z', '2026-10-06T14:00:00.000Z'],
        ],
      );
    }
  }
});

test('without VTIMEZONE, a RECURRENCE-ID and a DTEND in UTC are matched', () => {
  const events = expandEvents(
    [
      ics(`BEGIN:VEVENT
UID:daily
DTSTART;TZID=America/New_York:20261005T090000
DTEND:20261005T140000Z
RRULE:FREQ=DAILY;COUNT=2
SUMMARY:Daily
END:VEVENT
BEGIN:VEVENT
UID:daily
RECURRENCE-ID:20261006T130000Z
DTSTART;TZID=America/New_York:20261006T110000
DTEND;TZID=America/New_York:20261006T120000
SUMMARY:Moved
END:VEVENT`),
    ],
    window,
  );
  assert.deepEqual(
    events.map((e) => [e.occurrence, e.summary, e.start, e.end]),
    [
      ['20261005T130000Z', 'Daily', '2026-10-05T13:00:00.000Z', '2026-10-05T14:00:00.000Z'],
      ['20261006T130000Z', 'Moved', '2026-10-06T15:00:00.000Z', '2026-10-06T16:00:00.000Z'],
    ],
  );
});

test('a non-IANA TZID is looked for in the other objects of the calendar', () => {
  const event = (uid) => `BEGIN:VEVENT
UID:${uid}
DTSTART;TZID=Romance Standard Time:20261014T090000
SUMMARY:Meeting
END:VEVENT`;
  const definition = PARIS_VTIMEZONE.replace('Europe/Paris', 'Romance Standard Time');
  const events = expandEvents([ics(event('a')), ics(definition, event('b'))], window);
  assert.deepEqual(
    events.map((e) => e.start),
    ['2026-10-14T07:00:00.000Z', '2026-10-14T07:00:00.000Z'],
  );

  // Defined nowhere in the calendar: read in the timezone of the container.
  const [undefinedZone] = expandEvents([ics(event('a'))], window);
  assert.equal(undefinedZone.start, new Date(2026, 9, 14, 9).toISOString());
});

test('a full-day event keeps its calendar dates, end exclusive', () => {
  const [single, defaultEnd] = expandEvents(
    [
      ics(`BEGIN:VEVENT
UID:holidays
DTSTART;VALUE=DATE:20261019
DTEND;VALUE=DATE:20261102
SUMMARY:Holidays
END:VEVENT
BEGIN:VEVENT
UID:birthday
DTSTART;VALUE=DATE:20261103
SUMMARY:Birthday
END:VEVENT`),
    ],
    window,
  );
  assert.equal(single.allDay, true);
  assert.equal(single.start, '2026-10-19');
  assert.equal(single.end, '2026-11-02');
  assert.equal(defaultEnd.start, '2026-11-03');
  assert.equal(defaultEnd.end, '2026-11-04');
});

test('a recurring event is expanded, with EXDATE and a modified occurrence', () => {
  const events = expandEvents(
    [
      ics(
        PARIS_VTIMEZONE,
        `BEGIN:VEVENT
UID:weekly
DTSTART;TZID=Europe/Paris:20261005T090000
DTEND;TZID=Europe/Paris:20261005T100000
RRULE:FREQ=WEEKLY;COUNT=6
EXDATE;TZID=Europe/Paris:20261012T090000
SUMMARY:Weekly
END:VEVENT
BEGIN:VEVENT
UID:weekly
RECURRENCE-ID;TZID=Europe/Paris:20261019T090000
DTSTART;TZID=Europe/Paris:20261019T140000
DTEND;TZID=Europe/Paris:20261019T150000
SUMMARY:Weekly (moved)
END:VEVENT`,
      ),
    ],
    window,
  );
  assert.deepEqual(
    events.map((e) => [e.occurrence, e.summary, e.start]),
    [
      ['20261005T070000Z', 'Weekly', '2026-10-05T07:00:00.000Z'],
      ['20261019T070000Z', 'Weekly (moved)', '2026-10-19T12:00:00.000Z'],
      // After the switch to winter time: still 09:00 in Paris.
      ['20261026T080000Z', 'Weekly', '2026-10-26T08:00:00.000Z'],
      ['20261102T080000Z', 'Weekly', '2026-11-02T08:00:00.000Z'],
      ['20261109T080000Z', 'Weekly', '2026-11-09T08:00:00.000Z'],
    ],
  );
});

test('an endless recurrence stops at the end of the window', () => {
  const events = expandEvents(
    [
      ics(`BEGIN:VEVENT
UID:daily
DTSTART:20200101T060000Z
DTEND:20200101T061500Z
RRULE:FREQ=DAILY
SUMMARY:Daily
END:VEVENT`),
    ],
    window,
  );
  // 28/09 12:00 → 01/01 12:00: the 28/09 06:00 one ended before the window.
  assert.equal(events[0].start, '2026-09-29T06:00:00.000Z');
  assert.equal(events.at(-1).start, '2027-01-01T06:00:00.000Z');
  assert.equal(events.length, 95);
});

test('a recurring full-day event is expanded by dates', () => {
  const events = expandEvents(
    [
      ics(`BEGIN:VEVENT
UID:bins
DTSTART;VALUE=DATE:20261001
DTEND;VALUE=DATE:20261002
RRULE:FREQ=MONTHLY;BYMONTHDAY=1
SUMMARY:Bins
END:VEVENT`),
    ],
    window,
  );
  assert.deepEqual(
    events.map((e) => [e.occurrence, e.start, e.end]),
    [
      ['20261001', '2026-10-01', '2026-10-02'],
      ['20261101', '2026-11-01', '2026-11-02'],
      ['20261201', '2026-12-01', '2026-12-02'],
      // The window ends on 01/01 at noon UTC: that day overlaps it.
      ['20270101', '2027-01-01', '2027-01-02'],
    ],
  );
});

test('cancelled events, cancelled occurrences and events outside the window are left out', () => {
  const events = expandEvents(
    [
      ics(`BEGIN:VEVENT
UID:cancelled
DTSTART:20261010T100000Z
STATUS:CANCELLED
SUMMARY:Cancelled
END:VEVENT
BEGIN:VEVENT
UID:old
DTSTART:20250110T100000Z
DTEND:20250110T110000Z
SUMMARY:Old
END:VEVENT
BEGIN:VEVENT
UID:series
DTSTART:20261001T100000Z
RRULE:FREQ=DAILY;COUNT=2
SUMMARY:Series
END:VEVENT
BEGIN:VEVENT
UID:series
RECURRENCE-ID:20261002T100000Z
DTSTART:20261002T100000Z
STATUS:CANCELLED
SUMMARY:Series
END:VEVENT
BEGIN:VTODO
UID:todo
DTSTART:20261010T100000Z
SUMMARY:A task
END:VTODO`),
    ],
    window,
  );
  assert.deepEqual(
    events.map((e) => e.uid + '/' + e.occurrence),
    ['series/20261001T100000Z'],
  );
});

test('an unreadable object is reported and the others are kept', () => {
  const errors = [];
  const events = expandEvents(
    [
      'not an iCalendar object',
      ics(`BEGIN:VEVENT
UID:ok
DTSTART:20261010T100000Z
SUMMARY:OK
END:VEVENT`),
    ],
    window,
    { onError: (error) => errors.push(error) },
  );
  assert.equal(errors.length, 1);
  assert.deepEqual(
    events.map((e) => e.uid),
    ['ok'],
  );
});

test('in strict mode, an unreadable object throws instead of being left out', () => {
  const readable = ics(vevent('ok', '20261010T100000Z', '20261010T110000Z'));
  assert.throws(
    () => expandEvents([readable, readable.replace('END:VCALENDAR', '')], window, { strict: true }),
    /^Error: unreadable iCalendar object: /,
  );
  // One broken event is not a broken object: the others are kept.
  const errors = [];
  const broken = 'BEGIN:VEVENT\nUID:broken\nDTSTART:tomorrow\nEND:VEVENT';
  const events = expandEvents(
    [ics(broken, vevent('ok', '20261010T100000Z', '20261010T110000Z'))],
    window,
    { strict: true, onError: (error) => errors.push(error) },
  );
  assert.deepEqual(
    events.map((e) => e.uid),
    ['ok'],
  );
  assert.equal(errors.length, 1);
});

test('in strict mode, a text without any readable event throws', () => {
  const read = (...components) => expandEvents([ics(...components)], window, { strict: true });
  const broken = (uid) => `BEGIN:VEVENT\nUID:${uid}\nDTSTART:20261020\nEND:VEVENT`;
  assert.throws(() => read(broken('a'), broken('b')), /none of its 2 event\(s\) could be read/);
  assert.throws(() => read('BEGIN:VEVENT\nDTSTART:20261020T100000Z\nEND:VEVENT'), /none of its 1/);
  assert.throws(
    () => read('BEGIN:VEVENT\nUID:c\nRECURRENCE-ID:never\nEND:VEVENT'),
    /none of its 1/,
  );
  // No event at all, or none in the window, is a valid calendar.
  assert.deepEqual(read(), []);
  assert.deepEqual(read(vevent('old', '20200101T100000Z', '20200101T110000Z')), []);
  assert.deepEqual(read(broken('a'), vevent('old', '20200101T100000Z', '20200101T110000Z')), []);
});

test('the feeds ical.js does not read as they are', () => {
  const calendar = (uid) => ics(vevent(uid, '20261010T100000Z', '20261010T110000Z'));
  const uids = (text) => expandEvents([text], window, { strict: true }).map((e) => e.uid);
  assert.deepEqual(uids(`\uFEFF${calendar('bom')}`), ['bom']);
  assert.deepEqual(uids(calendar('cr').replaceAll('\r\n', '\r\r\n')), ['cr']);
  // Several VCALENDARs in a row.
  assert.deepEqual(uids(['a', 'b'].map(calendar).join('\r\n')), ['a', 'b']);
  assert.deepEqual(uids(['a', 'b', 'c'].map(calendar).join('\r\n')), ['a', 'b', 'c']);
  // Not a calendar: an error, not a calendar without events.
  assert.throws(() => uids(vevent('alone', '20261010T100000Z', '20261010T110000Z')), /VCALENDAR/);
});
