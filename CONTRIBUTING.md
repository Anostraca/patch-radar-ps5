# Contributing

Bug reports, fixes and new source adapters are welcome as GitHub issues and pull requests.

## Scope rules

Patch Radar tells you when newer versions of your installed games exist, not how to get them. These limits are
not negotiable; pull requests that cross them are declined:

- no downloading, installing, queueing or handing off of game content to another app;
- no download links stored, shown or logged, and no "open this page" shortcuts to them;
- no browsing of games that are not installed;
- no accounts, logins, user credentials, cookies, debrid or other paid-link services;
- no bot-protection or challenge circumvention and no browser impersonation: requests identify
  as the framework's own HTTP client. Reading a public page the way a browser does, including a
  short-lived page key the site embeds for its own request, is allowed only if the key is used
  once, in memory, and never stored or logged;
- no writes outside the app's own data folder, and no changes to system or DNS settings;
- no jailbreak, exploit or circumvention code.

## Adding a source adapter

An adapter lives in `app/src/core/sources/`, is registered in `index.js` and is listed by type in
`KNOWN_TYPES` in `app/src/core/store.js`. Look at an existing adapter of the same kind first.

- It requests only the source's public listing or search answer for installed titles, and keeps
  only the fields the app shows: version, format, region, short notes, and for official data
  size, date and required firmware. Everything else in the answer is discarded in memory.
- It builds each result from a fixed list of fields, and every kept field goes through its
  cleaner in `app/src/core/formats.js`. Link fields are never copied; a link hidden in a kept
  field must not survive.
- It must not store URLs, page keys or other tokens, and its error texts must not quote links.
  The one exception is a listing-crawl adapter, which may keep the path (no host, no query) of
  a matched game's page on its own site; that path is never shown, logged or exported.
- A source is only added if the pages it needs are open to automated clients per the site's
  robots.txt, and its lookups stay on those paths.
- It sends requests only to its own source URL and gives up like the others (size cap, time
  limit); a site that refuses it is shown as unavailable.
- A new default source needs a short justification in the pull request and a row in the
  README's sources table. Every default source must be possible to switch off.

## Tests

Every change to `app/src/core` needs tests. Run `npm test` (Node's built-in test runner) and
make sure it passes. Parser tests use sample answers with invented data in `tests/fixtures/`;
add one for every new adapter, including a case where a link is placed in a kept field.

## Licence of contributions

Patch Radar is GPL-3.0-or-later. By sending a contribution you agree that it is licensed under
the same terms (inbound = outbound). Do not add code or assets you may not license that way.
