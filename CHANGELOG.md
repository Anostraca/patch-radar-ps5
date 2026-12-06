# Changelog

## 01.000.000

First public release.

- Reads installed PS5 and PS4 games and their versions from local files on the console.
- Shows per game the installed version, the newest version named by community version lists
  (with format and region), and the newest official version with date, size and required
  firmware.
- Warns when a newer official version needs a newer firmware than the console has.
- Short official change-log preview for PS4 games; optional unofficial patch-notes preview for
  PS5 games, shown only when it matches a newer official version.
- Filters: All, Updates, Needs FW, Up to date, Unknown, Hidden. Hide or show a game with L2.
- Sources screen with each source's state, last success and last error; Cross switches a
  source on or off (also editable in `sources.json`).
- Original menu music, switched on or off on the Sources screen.
- Console art: home-screen tile and backgrounds.
- Screen drawn from a local cache; background refresh on start and every hour while open, or
  on request for all games or one game.
- Several requests at once, per-host limits, time limits, and back-off for sources that fail
  or ask to slow down; failing sources keep their older results, marked stale.
- Versions that community lists write in short form (for example `1.004`) are matched against known
  official versions.
- No downloads, no download links, no installation, no accounts.
