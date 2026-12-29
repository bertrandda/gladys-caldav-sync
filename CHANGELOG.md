# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

## [1.2.0] - 2026-12-29

### Fixed

- Memory growth, and slow synchronizations, with calendars whose events name a
  timezone without defining it (`TZID` without `VTIMEZONE`): the date formatter
  of each timezone is now created once and reused.
- The timezone definitions of a calendar no longer apply to the other
  calendars, where they could shift the events that name the same timezone
  without defining it.
- Recurring events whose timezone is not defined next to them no longer lose
  their last occurrence, nor keep deleted or moved ones, when the server writes
  the end of the recurrence (`UNTIL`), the exclusions (`EXDATE`) or the modified
  occurrences (`RECURRENCE-ID`) in UTC. An end or an exclusion written without
  timezone is read in the one of the event.
- The documentation says that an event without time zone is read in the time
  zone configured in Gladys, not in UTC.
- In a webcal subscription, moving or cancelling an occurrence of an event no
  longer replaces the occurrence of another event at the same time.
- The last occurrence of a recurring event is no longer missing when the end of
  the recurrence is a date without time (`UNTIL=20261007`).
- A modified or cancelled occurrence with a missing or unreadable start no longer
  removes the other occurrences of its event.
- Calendars no longer stay in error (`CALENDAR_NOT_FOUND`) until the next
  restart when they come back after the server listed none, or after being
  deleted from Gladys: they are created again with their events.
- An event whose URL starts with a capital letter (`Https://…`, as phone
  keyboards write it) no longer prevents the synchronization of its whole
  calendar.
- A webcal subscription whose feed is cut short, or has no readable event, is now
  reported in error and keeps its events in Gladys, instead of silently losing
  them all. The feeds holding several calendars in a row, starting with a byte
  order mark or with doubled carriage returns are now read.
- Replacing a calendar when 50 are already synced, or switching to an account
  that exceeds 50 calendars with the previous one, no longer blocks the
  synchronization.
- A very big webcal feed no longer makes the integration run out of memory and
  restart in a loop, for every user: a feed is now limited to 10 MB (instead of
  20 MB) and 150,000 lines, and reported in error beyond.

## [1.1.2] - 2026-12-01

### Changed

- The account form and the documentation say that an app password is
  mandatory, not only recommended, when two-factor authentication is on
  (Google, Infomaniak…), and the troubleshooting explains the "Invalid
  credentials … 401 Unauthorized" error.

## [1.1.1] - 2026-11-29

### Fixed

- Passwords and usernames with accented or other non-ASCII characters (é, ç,
  €…) are sent in UTF-8, as the former Gladys CalDAV integration did. Servers
  such as Infomaniak refused them ("Invalid credentials: PROPFIND … returned
  401 Unauthorized"), and characters beyond Latin-1 (€, œ…) failed the
  connection.

## [1.1.0] - 2026-11-08

### Added

- Webcal subscriptions: the calendars the CalDAV account is subscribed to by
  URL (Nextcloud, iCloud, SOGo…) are synced like the other calendars. The
  integration reads each feed at its address, without the CalDAV credentials,
  and writes it to Gladys only when its content changed.

## [1.0.1] - 2026-11-05

### Added

- "Provider" list in the account form: Google, iCloud, Fastmail and
  Infomaniak no longer need a server URL. A typed URL is still used first,
  so existing accounts are unchanged.
- "Detailed logs" setting: debug logs of every step of the sync and of the
  CalDAV requests, to diagnose a calendar that fails.
- More context in the logs: URL of a failing calendar, skipped calendars,
  objects the server could not return.

### Fixed

- A calendar no longer fails entirely ("Collection query failed: 404 Not
  Found", seen on Google) when the server lists an object it then cannot
  return: the calendar is read again with a single query and only the
  unreadable objects are skipped.

## [1.0.0] - 2026-10-29

### Added

- One-way sync of CalDAV calendars into the Gladys calendar (Gladys 5.2.0 or
  later): every user enables the integration with their own server and
  credentials in the "My calendars" block.
- Recurring events expanded over the sync window (RRULE, EXDATE, modified
  occurrences), time zones and full-day events handled.
- Events deleted on the server, and calendars removed from it, are deleted
  from Gladys.
- Settings: sync interval, days of history and days ahead.
- "Sync now" action in the Configuration screen.
- Connection status reporting the accounts that fail to sync.

[Unreleased]: https://github.com/bertrandda/gladys-caldav-sync/compare/v1.2.0...HEAD
[1.2.0]: https://github.com/bertrandda/gladys-caldav-sync/compare/v1.1.2...v1.2.0
[1.1.2]: https://github.com/bertrandda/gladys-caldav-sync/compare/v1.1.1...v1.1.2
[1.1.1]: https://github.com/bertrandda/gladys-caldav-sync/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/bertrandda/gladys-caldav-sync/compare/v1.0.1...v1.1.0
[1.0.1]: https://github.com/bertrandda/gladys-caldav-sync/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/bertrandda/gladys-caldav-sync/releases/tag/v1.0.0
