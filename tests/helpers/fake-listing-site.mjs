// SPDX-License-Identifier: GPL-3.0-or-later
// An invented game site in the page structure the listing crawl adapter reads: two category
// listings with pagination, and one page per game. Every name, number, address and text here is
// made up; only the markup follows the real thing. Links that the adapter must never keep or
// follow point at example.invalid.

export const SITE = 'https://games.example.invalid';
export const CATEGORY = {ps5: '/category/ps5/ps5-games-latest/', ps4: '/category/ps4/ps4-games-free/'};
export const PER_PAGE = 20;

const escapeHtml = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/’/g, '&#8217;');

const head = title => `<!DOCTYPE html> <html lang="en-US"> <head><script data-no-optimize="1">var cfg={"ajax":"${SITE}/wp-admin/admin-ajax.php"};</script>
<meta charset="UTF-8"><title>${escapeHtml(title)}</title>
<link rel="alternate" type="application/rss+xml" href="${SITE}/feed/">
<script type="application/ld+json">{"@type":"WebPage","dateModified":"2031-01-02T03:04:05+00:00","url":"${SITE}/"}</script>
</head><body class="wp-theme-sample">
<nav><ul><li><a href="${SITE}${CATEGORY.ps5}">PS5</a></li><li><a href="${SITE}${CATEGORY.ps4}">PS4</a></li>
<li><a href="${SITE}/firmware-notes/">Firmware List</a></li><li><a href="${SITE}/?s=anything">Search</a></li></ul></nav>`;

// The script every ordinary page of such a site carries; it is not a challenge.
const foot = `<script>(function(){var u='/cdn-cgi/challenge-platform/scripts/jsd/main.js?ray=0000000000000000';})();</script></body></html>`;

function card(post, origin) {
  return `<article id="post-${post.id}" class="item hentry"> <div class="thumbnail"> <a data-bgset="${SITE}/wp-content/uploads/2031/01/${post.slug}.webp" class="penci-lazy penci-image-holder" href="${origin}/${post.slug}/" title="${escapeHtml(post.name)}"> </a> </div> <div class="grid-header-box"> <h2 class="penci-entry-title entry-title grid-title penci_grid_title_df"><a href="${origin}/${post.slug}/">${escapeHtml(post.name)}</a> </h2> </div> </article>`;
}

function pagination(category, page, pages) {
  if (pages <= 1) return '';
  const link = n => `<li><a class="page-numbers" href="${SITE}${category}page/${n}/">${n}</a></li>`;
  const items = [];
  for (let n = 1; n <= Math.min(pages, 3); n++) items.push(n === page ? `<li><span aria-current="page" class="page-numbers current">${n}</span></li>` : link(n));
  if (pages > 3) items.push('<li><span class="page-numbers dots">&hellip;</span></li>', link(pages));
  if (page < pages) items.push(`<li><a class="next page-numbers" href="${SITE}${category}page/${page + 1}/"><i class="fa fa-angle-right"></i></a></li>`);
  return `<div class="penci-pagination align-center"><ul class='page-numbers'> ${items.join(' ')} </ul></div>`;
}

/**
 * A listing page: `posts` are the entries of this page, `pages` what the pagination names as the
 * last page, `origin` the scheme and host its entries link to (the site's own by default).
 */
export function listingHtml(platform, posts, page = 1, pages = 1, origin = SITE) {
  const category = CATEGORY[platform];
  return `${head(`${platform.toUpperCase()} Games`)}<div class="penci-wrapper-data">${posts.map(entry => card(entry, origin)).join('\n')}</div>${pagination(category, page, pages)}${foot}`;
}

/**
 * A game page. post: {id, slug, name, title (the game's name), platform, update, tid, region,
 * size}; a field left out is not on the page. `details: false` leaves the "Details" list out, so
 * only the row of figures at the top states the facts.
 */
export function postHtml(post, {details = true} = {}) {
  const facts = [];
  if (post.size) facts.push(['Size', post.size]);
  if (post.update) facts.push(['Update', post.update]);
  if (post.tid) facts.push(['Version', `${post.tid} – ${post.region || 'EUR'}`]);
  facts.push(['Release', 'March 3, 2031']);
  const stats = facts.map(([k, v]) => `<div class="spsx-stat"><div class="spsx-stat-k">${k}</div><div class="spsx-stat-v">${escapeHtml(v)}</div></div>`).join('');
  const specs = [['Game Name', post.title || post.name], ['Platform', post.platform === 'ps4' ? 'PlayStation 4' : 'PlayStation 5'], ['Genre', 'Adventure'], ...facts.map(([k, v]) => [k === 'Release' ? 'Release Date' : k, v])];
  const list = `<dl class="spsx-specs">${specs.map(([k, v]) => `<dt>${k}</dt><dd>${escapeHtml(v)}</dd>`).join('')}</dl>`;
  return `${head(post.name)}<article id="post-${post.id}" class="post type-post status-publish">
<h1 class="post-title single-post-title entry-title">${escapeHtml(post.name)}</h1>
<div class="spsx-buy"><div class="spsx-buy-n">${escapeHtml(post.name)}</div><div class="spsx-buy-m">${[post.platform.toUpperCase(), post.size, post.update].filter(Boolean).join(' · ')}</div>
<a class="spsx-cta spsx-buy-dl" href="https://example.invalid/dl-${post.slug}/" target="_blank">Download</a>
<a class="spsx-cta" href="magnet:?xt=urn:btih:0000000000000000000000000000000000000000">Mirror</a></div>
<div class="spsx-meta">Updated: <time>January 2, 2031</time> · password: hunter2</div>
<div class="spsx-stats">${stats}</div>
<div class="spsx-pt-pane"><h2 class="spsx-pt-h">Details</h2>${details ? list : '<p>Soon.</p>'}</div>
<p>An invented description with a link to <a href="https://example.invalid/other-game/">another game</a> and to ${SITE}/wp-json/wp/v2/posts.</p>
</article>${foot}`;
}

/** What a site answers when it wants the visitor to prove something first. */
export const CHALLENGE_HTML = `<!DOCTYPE html><html lang="en-US"><head><title>Just a moment...</title><meta http-equiv="refresh" content="360"></head>
<body><div class="main-wrapper" role="main"><h1>games.example.invalid</h1><p>Verifying you are human. This may take a few seconds.</p></div>
<script>(function(){window._cf_chl_opt={cvId:'3',cZone:'games.example.invalid',cType:'managed'};var a=document.createElement('script');a.src='/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1?ray=0000000000000000';})();</script></body></html>`;

/** A listing page of the site's layout with no entry on it. */
export const EMPTY_LISTING_HTML = `${head('PS5 Games')}<div class="penci-wrapper-data"><p>Nothing found.</p></div>${foot}`;

/**
 * The site: `ps5` and `ps4` are its posts in listing order (the one changed last first).
 * respond(url) → {status, headers, body}. `answers` may hold a function (url, path, count) that
 * returns an answer to use instead, or undefined. Every request is recorded in `paths`.
 */
export function fakeSite({ps5 = [], ps4 = [], perPage = PER_PAGE, pages = null, answers = null} = {}) {
  const site = {ps5, ps4, paths: [], perPage, pages, answers};
  const html = body => ({status: 200, headers: {'content-type': 'text/html; charset=UTF-8'}, body});
  const missing = () => ({status: 404, headers: {'content-type': 'text/html; charset=UTF-8'}, body: `${head('Page not found')}<p>Nothing here.</p>${foot}`});
  site.respond = url => {
    const path = String(url).startsWith(SITE) ? String(url).slice(SITE.length) : `(other host) ${url}`;
    site.paths.push(path);
    if (typeof site.answers === 'function') {
      const special = site.answers(url, path, site.paths.filter(other => other === path).length);
      if (special !== undefined) return special;
    }
    for (const platform of ['ps5', 'ps4']) {
      const category = CATEGORY[platform];
      if (!path.startsWith(category)) continue;
      const rest = path.slice(category.length);
      const m = rest === '' ? ['', '1'] : /^page\/(\d+)\/$/.exec(rest);
      if (m === null) return missing();
      const page = parseInt(m[1], 10);
      const posts = site[platform];
      const last = Math.max(1, Math.ceil(posts.length / site.perPage));
      // `pages` overrides what the pagination claims (a listing that claims more pages than it has).
      const claimed = site.pages === null ? last : site.pages;
      if (page > Math.max(last, site.pages === null ? 0 : site.pages)) return missing();
      const onPage = posts.length === 0 ? [] : posts.slice(((page - 1) % last) * site.perPage, ((page - 1) % last + 1) * site.perPage);
      return html(listingHtml(platform, onPage, page, claimed));
    }
    const post = ps5.concat(ps4).find(other => path === `/${other.slug}/`);
    return post ? html(postHtml(post)) : missing();
  };
  /** The paths asked for that robots.txt closes to everybody: must always be empty. */
  site.closed = () => site.paths.filter(path => /wp-json|[?&]s=|\/search\/|rest_route|^\(other host\)|\?/.test(path));
  return site;
}

/**
 * What the console's Http.request makes of the site's answers. Left to itself (followRedirects
 * not false, no request headers of the caller's) it follows a 3xx that names a location, up to
 * five times and to any address; with followRedirects: false it hands the 3xx over. `respond` is
 * called for every address that is really asked. → the last answer, with `url`: where it came from.
 */
export function nativeAnswer(respond, url, options = {}) {
  const follows = options.followRedirects !== false && Object.keys(options.headers || {}).length === 0;
  let at = String(url);
  let answer = respond(at);
  for (let hops = 0; follows && hops < 5 && answer.status >= 300 && answer.status < 400 && answer.headers && answer.headers.location; hops++) {
    at = answer.headers.location;
    answer = respond(at);
  }
  return {...answer, url: at};
}

let nextId = 5000;
/** An invented post. `name` is what the listing shows (the site writes the platform after it). */
export function post(platform, title, fields = {}) {
  const id = fields.id || nextId++;
  const slug = fields.slug || (platform === 'ps5' ? `g${id}p5-${String(id).padStart(5, '0')}` : `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}-ps4-fpkg`);
  return {id, slug, platform, title, name: `${title} ${platform.toUpperCase()}`, update: 'v01.000.000', tid: null, region: 'EUR', size: '10 GB', ...fields};
}

/** `count` filler posts nobody has installed. */
export function fillers(platform, count, from = 1) {
  const out = [];
  for (let i = 0; i < count; i++) {
    out.push(post(platform, `Filler Game ${platform === 'ps5' ? 'Alpha' : 'Beta'} ${from + i}`, {tid: `${platform === 'ps5' ? 'PPSA' : 'CUSA'}${String(60000 + from + i)}`}));
  }
  return out;
}
