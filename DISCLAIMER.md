# Disclaimer

This is a plain-language summary. It is not legal advice, and it cannot guarantee protection
in every jurisdiction. Where it and the licence differ, the licence (GPL-3.0-or-later, in
[LICENSE](LICENSE)) is the binding text.

## Purpose and position on piracy

Patch Radar exists so that you know when newer versions of the games you have installed exist,
not how to get them. It is against piracy. It is a version checker for games you own
and have installed, and nothing more.

## No downloads, no download links, no installation

Patch Radar never downloads, installs, queues or hands off any game content to another app.
The answers it requests from sources can contain links. No download links are stored, shown,
logged or followed: links are discarded in memory, and the tests check that none survive. The
only address the app keeps is, for the optional `superpsx` source, the path of each matched
game's listing page on that site, so the next check can read that page again without walking
the site. It is not a download link, it is never shown, logged or exported, and it is removed
when the game is uninstalled. It does not let you
browse games that are not installed on your console. It has no accounts, logins, user
credentials or cookies, uses no paid-link services, and does not circumvent any site's bot
protection or challenges. It writes only inside its own data folder and never changes system
or DNS settings.

## Third-party sources

- The default sources include official patch-history data from third-party sites, an
  unofficial patch-notes site, and community version lists kept by homebrew community sites.
  Patch Radar requests each source's public listing or search answer for the installed titles.
  Those answers are whole listing entries or posts that also contain other things, including
  links. The app keeps only the fields it shows (version, format, region, required firmware,
  date, size and short notes) and discards everything else in memory; the one exception is the
  listing-page path of `superpsx`, described above.
- `superpsx` is on by default; switch it off on the Sources screen if you do not want it. It walks that site's public
  PS5 and PS4 listing pages (only paths the site's robots.txt allows, never its search or API),
  one request at a time and at least a second apart, and accepts a match only when the game's
  page states the installed title ID.
- `notes-mp1st`, a second unofficial patch-notes site, is on by default; switch it off on the
  Sources screen if you do not want it. It sends the names of installed games that have a newer official version
  to that site.
- For the patch-history sources, the app reads a title's public patch-history page the way a
  browser does, including the short-lived page key the site embeds for its own patch-list
  request. The key is used once, in memory, and is never stored or logged.
- Patch Radar is not affiliated with, endorsed by or responsible for any of these sources. Their
  names in the app and in this repository are used only to identify where a version number came
  from.
- Their data may be wrong, incomplete or out of date, and a source may change or stop working
  at any time.
- Every source can be switched on or off on the Sources screen or in `sources.json` (see the
  README). Whether you use a source is your choice.

## Your responsibility

- Use Patch Radar only for games you own.
- Follow the law where you live and the terms that apply to your console, your account and the
  sites you contact.
- Running homebrew on a console may void its warranty and may lead to the console or the
  account being banned from online services. You run Patch Radar at your own risk.

## No warranty and no liability

Patch Radar is provided "as is", free of charge, without any warranty: not that it works, not
that its information is correct, and not that it is fit for any purpose. The authors and
contributors are not liable for any damage or loss that comes from using it or from being
unable to use it, including loss of data, a damaged or banned console or account, or wrong
version information, as far as the law allows.

This restates sections 15 (Disclaimer of Warranty), 16 (Limitation of Liability) and 17
(Interpretation of Sections 15 and 16) of the GNU General Public License, version 3. Those
sections are the binding text.

## Trademarks and no affiliation

"PlayStation", "PS5" and "PS4" are trademarks of their owner. Patch Radar is not affiliated with,
endorsed by or sponsored by Sony Interactive Entertainment. Game names and title IDs shown by the
app belong to their publishers and are shown only to identify installed games.

Patch Radar requires a console that already runs homebrew. This project provides no jailbreak,
exploit or other circumvention tool and does not explain how to obtain one.

## Contact and takedown

Operators of a source and rights holders can reach the maintainers through the GitHub issues of
this repository (`https://github.com/Anostraca/patch-radar-ps5/issues`). If the operator of a source
asks, that source is removed from the default configuration (for a source that is off by
default, such as `superpsx`, it is removed from the app). Reports of anything that looks
like a link to game content, or any other concern about this project, are welcome there too.
