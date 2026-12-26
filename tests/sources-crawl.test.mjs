// SPDX-License-Identifier: GPL-3.0-or-later
// The listing crawl source: a site that can only be read listing page by listing page. Every page
// here comes from tests/helpers/fake-listing-site.mjs: invented games on an invented host, in the
// markup the adapter reads. The runs go through the real refresher, HTTP client and store.
import test from 'node:test';
import assert from 'node:assert/strict';

import {superpsx, parseListing, parsePost, cleanPostPath, nameKeys, originOf, PACE_MS} from '../app/src/core/sources/superpsx.js';
import {adapters} from '../app/src/core/sources/index.js';
import {createRefresher} from '../app/src/core/refresh.js';
import {createHttpClient, HttpError} from '../app/src/core/http.js';
import {SourceFormatError} from '../app/src/core/formats.js';
import {createStore, emptyState} from '../app/src/core/store.js';
import {computeGame} from '../app/src/core/status.js';
import {buildDebug} from '../app/src/ui/model.js';
import {createFakeClock} from './helpers/fake-clock.mjs';
import {createFakeFs} from './helpers/fake-fs.mjs';
import {SITE, CATEGORY, fakeSite, nativeAnswer, post, fillers, listingHtml, postHtml, CHALLENGE_HTML, EMPTY_LISTING_HTML} from './helpers/fake-listing-site.mjs';

const T0 = 1700000000000;
const HOUR = 3600000;
const HOST = 'games.example.invalid';
const STATE_FILE = '/data/patch-radar/cache/state.json';
const CRAWL = {id: 'superpsx', type: 'listing-crawl', enabled: true, url: SITE, intervalMinutes: 1440};

// The diagnostic of a run that confirmed no game page.
const NO_PAGES = {matched: 0, withVersion: 0, noUpdateField: 0, updateUnparsed: 0, labels: [], otherLabels: 0, shapes: []};
const game = (titleId, name, fields = {}) => ({titleId, platform: titleId.startsWith('CUSA') ? 'ps4' : 'ps5', name, installedVersion: '01.000.000', ...fields});
const html = body => ({status: 200, headers: {'content-type': 'text/html; charset=UTF-8'}, body});
const page = (platform, n) => CATEGORY[platform] + (n === 1 ? '' : `page/${n}/`);
const isListing = path => path.startsWith('/category/');

// The invented site of most tests: 45 PS5 posts (three listing pages) and 25 PS4 posts (two).
function library() {
  const p5 = {
    lantern: post('ps5', 'Lantern Keepers', {tid: 'PPSA11111', update: 'v01.004.000', size: '42 GB', region: 'EUR'}),
    orchard: post('ps5', 'Marlows Orchard Deluxe Edition', {tid: 'PPSA22222', update: 'v01.012', size: '7.5 GB', region: 'USA'}),
    comet2: post('ps5', 'Tin Comet 2', {tid: 'PPSA33399'}),
    harbor: post('ps5', 'Glass Harbor', {tid: 'PPSA44445', update: 'v02.000.000'}), // another edition's ID
    paperA: post('ps5', 'Paper Kingdoms', {tid: 'PPSA55555'}),
    paperB: post('ps5', 'Paper Kingdoms', {tid: 'PPSA55555', update: 'v01.001.000'}),
    wolves: post('ps5', 'Copper Wolves', {tid: 'CUSA22222'}), // a PS5 post nobody on PS5 has installed
  };
  const p4 = {
    lantern: post('ps4', 'Lantern Keepers', {tid: 'CUSA11111', update: 'v1.03', size: '1.5 GB', region: 'USA'}),
    engines: post('ps4', 'Quiet Engines', {tid: 'PPSA66666'}), // a PS4 post nobody on PS4 has installed
    hollow: post('ps4', 'Hollow Signal', {tid: null, update: null, size: '56.15 GB'}), // states neither ID nor version
  };
  const a = fillers('ps5', 38);
  const b = fillers('ps4', 22);
  const ps5 = [...a.slice(0, 4), p5.paperA, ...a.slice(4, 21), p5.orchard, p5.comet2, ...a.slice(21, 30), p5.wolves, p5.paperB, ...a.slice(30, 37), p5.harbor, a[37], p5.lantern];
  const ps4 = [...b.slice(0, 9), p4.engines, ...b.slice(9, 20), p4.hollow, b[20], b[21], p4.lantern];
  return {p5, p4, ps5, ps4};
}

const INSTALLED = () => [
  game('PPSA11111', 'Lantern Keepers'),
  game('PPSA22222', 'Marlow’s Orchard™'),
  game('PPSA33333', 'Tin Comet'),
  game('PPSA44444', 'Glass Harbor'),
  game('PPSA55555', 'Paper Kingdoms'),
  game('PPSA66666', 'Quiet Engines'),
  game('CUSA11111', 'Lantern Keepers'),
  game('CUSA22222', 'Copper Wolves'),
  game('CUSA33333', 'Hollow Signal'),
];

// A console with the crawl source over the invented site: real HTTP client on the fake clock, real
// refresher, real store on the fake file system. `latency` is what an answer takes. The native
// request follows redirects the way the console's does (see nativeAnswer); with `deaf` it follows
// them whatever it is told.
function world({titles = INSTALLED(), sources = [CRAWL], state = emptyState(), latency = 200, site = null, deaf = false, ...siteOptions} = {}) {
  const clock = createFakeClock(T0);
  if (site === null) site = fakeSite(siteOptions);
  const net = {starts: [], options: [], inFlight: 0, peak: 0};
  const request = (url, options) => {
    net.starts.push({at: clock.now(), alone: net.inFlight === 0});
    net.options.push(options);
    net.inFlight += 1;
    net.peak = Math.max(net.peak, net.inFlight);
    return new Promise(resolve => clock.setTimeout(() => {
      net.inFlight -= 1;
      const answer = nativeAnswer(site.respond, url, deaf ? {} : options);
      resolve({status: answer.status, headers: answer.headers, url: answer.url, text: async () => answer.body});
    }, latency));
  };
  const http = createHttpClient({request, now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout});
  const fs = createFakeFs();
  const store = createStore(fs);
  const env = {clock, site, net, fs, titles, sources, current: state, progress: [], results: []};
  const refresher = createRefresher({
    http,
    adapters,
    store,
    now: clock.now,
    getTitles: () => env.titles,
    getSources: () => env.sources,
    getState: () => env.current,
    setState(next) {
      env.current = next;
    },
    onProgress(done, total) {
      env.progress.push([done, total]);
    },
  });
  /** One refresh, run to its end. */
  env.run = async options => {
    env.progress = [];
    const from = site.paths.length;
    let result = null;
    refresher.start(options).then(value => {
      result = value;
    });
    for (let i = 0; i < 200 && result === null; i++) await clock.advance(5000);
    assert.notEqual(result, null, 'the run ended');
    env.results.push(result);
    env.asked = site.paths.slice(from);
    return result;
  };
  env.later = hours => clock.advance(hours * HOUR);
  env.entry = titleId => env.current.titles[titleId] && env.current.titles[titleId].superpsx;
  env.health = () => env.current.sources.superpsx;
  env.onDisk = () => fs.readFile(STATE_FILE);
  return env;
}

// ---------------------------------------------------------------- the adapter and its parsers

test('adapter descriptor: a store source asked title by title, for PS5 and PS4 titles with a usable name, at its own pace', () => {
  assert.equal(superpsx.type, 'listing-crawl');
  assert.equal(superpsx.mode, 'title');
  assert.equal(superpsx.kind, 'store');
  assert.equal(superpsx.paceMs, PACE_MS);
  assert.ok(PACE_MS >= 1000);
  assert.equal(adapters['listing-crawl'], superpsx);
  assert.equal(superpsx.appliesTo(game('PPSA11111', 'Lantern Keepers')), true);
  assert.equal(superpsx.appliesTo(game('CUSA11111', 'Lantern Keepers')), true);
  assert.equal(superpsx.appliesTo(game('PPSA11111', 'PPSA11111')), false, 'a title known by its ID only cannot be looked for by name');
  assert.equal(superpsx.appliesTo({...game('PPSA11111', 'Lantern Keepers'), platform: 'ps3'}), false);
});

test('listing page: post number, path and name of every entry, and the page count of the pagination', () => {
  const posts = [post('ps5', 'Lantern Keepers', {id: 7001, slug: 'lk5-07001'}), post('ps5', 'Marlow’s Orchard', {id: 7002, slug: 's-7002'}), ...fillers('ps5', 18)];
  const listing = parseListing(listingHtml('ps5', posts, 1, 48), HOST, CATEGORY.ps5);
  assert.equal(listing.pages, 48);
  assert.equal(listing.posts.length, 20);
  assert.deepEqual(listing.posts[0], {id: 7001, path: '/lk5-07001/', name: 'Lantern Keepers PS5'});
  assert.deepEqual(listing.posts[1], {id: 7002, path: '/s-7002/', name: "Marlow's Orchard PS5"});
  // a middle page names its neighbours and the last one; a single page names none
  assert.equal(parseListing(listingHtml('ps4', posts, 2, 131), HOST, CATEGORY.ps4).pages, 131);
  assert.equal(parseListing(listingHtml('ps5', posts, 1, 1), HOST, CATEGORY.ps5).pages, 1);
  // the PS4 pagination says nothing about the PS5 listing
  assert.equal(parseListing(listingHtml('ps4', posts, 1, 131), HOST, CATEGORY.ps5).pages, 1);
  assert.deepEqual(parseListing(EMPTY_LISTING_HTML, HOST, CATEGORY.ps5), {posts: [], pages: 1});
  assert.deepEqual(parseListing(null, HOST, CATEGORY.ps5), {posts: [], pages: 1});
});

test('listing page: an entry is skipped unless it links to a post page of this very site', () => {
  const card = (id, href, name = 'Some Game PS5') => `<article id="post-${id}" class="item hentry"> <div class="grid-header-box"> <h2 class="penci-entry-title entry-title grid-title"><a href="${href}">${name}</a> </h2> </div> </article>`;
  const listing = parseListing(`<!DOCTYPE html><html><body>${[
    card(1, `${SITE}/good-one/`),
    card(2, 'https://example.invalid/elsewhere/'),
    card(3, `${SITE}/wp-json/wp/v2/posts/`),
    card(4, `${SITE}/?s=some+game`),
    card(5, `${SITE}/search/some-game/`),
    card(6, `${SITE}/good-one/?rest_route=/wp/v2/posts`),
    card(7, `${SITE}/category/ps5/ps5-games-latest/`),
    card(8, `${SITE}/two/segments/`),
    card(9, `${SITE}/wp-login.php`),
    card(10, 'magnet:?xt=urn:btih:0000000000000000000000000000000000000000'),
    card(11, `${SITE}/nameless/`, ' '),
    card(12, '/relative-one/'),
    `<article class="item hentry"><h2 class="entry-title"><a href="${SITE}/numberless/">Numberless PS5</a></h2></article>`,
  ].join('\n')}</body></html>`, HOST, CATEGORY.ps5);
  assert.deepEqual(listing.posts, [{id: 1, path: '/good-one/', name: 'Some Game PS5'}, {id: 12, path: '/relative-one/', name: 'Some Game PS5'}]);
});

test('post path: one segment between slashes, never a route the site closes', () => {
  for (const good of ['/sh2p5-08710/', '/s-28158/', '/07836-2626/', '/some-game-ps4-fpkg/', '/A_b-1/']) assert.equal(cleanPostPath(good), good);
  for (const bad of ['', '/', 'slug/', '/slug', '/a/b/', '/a/?s=x', '/?s=x', '/a/#x', '/wp-json/', '/wp-admin/', '/search/', '/feed/', '/category/', '/page/', '/a b/', '/a.php/', '//evil.example.invalid/', 'https://example.invalid/a/', `/${'a'.repeat(201)}/`, null, 7, {}]) {
    assert.equal(cleanPostPath(bad), null, String(bad).slice(0, 40));
  }
});

test('game page: title ID, region, version and size; nothing else', () => {
  const ps5 = post('ps5', 'Lantern Keepers', {tid: 'PPSA11111', update: 'v01.004.000', size: '42 GB', region: 'EUR'});
  assert.deepEqual(parsePost(postHtml(ps5)), {titleId: 'PPSA11111', region: 'EUR', version: 'v01.004.000', size: '42 GB'});
  const ps4 = post('ps4', 'Lantern Keepers', {tid: 'CUSA11111', update: 'v1.03', size: '1.5 GB', region: 'USA'});
  assert.deepEqual(parsePost(postHtml(ps4)), {titleId: 'CUSA11111', region: 'USA', version: 'v1.03', size: '1.5 GB'});
  // a page that states neither the ID nor a version (the site has such PS4 pages)
  const bare = post('ps4', 'Hollow Signal', {tid: null, update: null, size: '56.15 GB'});
  assert.deepEqual(parsePost(postHtml(bare)), {titleId: null, region: null, version: null, size: '56.15 GB'});
  // without the "Details" list the row of figures at the top states the same
  assert.deepEqual(parsePost(postHtml(ps5, {details: false})), {titleId: 'PPSA11111', region: 'EUR', version: 'v01.004.000', size: '42 GB'});
  // odd values are dropped, not kept as text
  const odd = post('ps5', 'Odd One', {tid: 'PPSA1111', update: 'see https://example.invalid/notes', size: 'ask <b>me</b>'});
  assert.deepEqual(parsePost(postHtml(odd)), {titleId: null, region: null, version: null, size: null});
  const spaced = post('ps5', 'Spaced', {tid: 'PPSA11111', update: 'V 1.02 (latest)', size: '900MB', region: 'asia'});
  assert.deepEqual(parsePost(postHtml(spaced)), {titleId: 'PPSA11111', region: 'ASIA', version: 'V1.02', size: '900 MB'});
});

test('game page: a page without the known blocks is an unexpected layout, said without quoting it', () => {
  for (const body of ['<!DOCTYPE html><html><body><h1>Lantern Keepers PS5</h1><a href="https://example.invalid/dl/">x</a></body></html>', EMPTY_LISTING_HTML, '', null]) {
    assert.throws(() => parsePost(body), error => error instanceof SourceFormatError && error.message === 'unexpected game page layout');
  }
});

test('names: an installed name as the site may list it, possessive written both ways', () => {
  assert.deepEqual(nameKeys('Marlow’s Orchard™'), ['marlow orchard', 'marlows orchard']);
  assert.deepEqual(nameKeys('Lantern Keepers'), ['lantern keepers']);
  assert.deepEqual(nameKeys('Lantern Keepers VII'), ['lantern keepers 7']);
  assert.deepEqual(nameKeys('PPSA11111'), []);
  assert.deepEqual(nameKeys(null), []);
});

// ---------------------------------------------------------------- first run

test('first run: both listings are walked to their end, then only the pages of matched installed titles are read', async () => {
  const lib = library();
  const env = world({ps5: lib.ps5, ps4: lib.ps4});
  const result = await env.run();

  // the first page of each listing (they say how many pages follow), then the rest in order
  assert.deepEqual(env.asked.filter(isListing), [page('ps5', 1), page('ps4', 1), page('ps5', 2), page('ps5', 3), page('ps4', 2)]);
  assert.deepEqual(env.asked.slice(0, 5).every(isListing), true, 'the index comes before any game page');
  // one page per proposed title; nothing for the sequel, the two-post name or the other platform's posts
  assert.deepEqual(env.asked.slice(5).sort(), [lib.p5.lantern, lib.p5.orchard, lib.p5.harbor, lib.p4.lantern, lib.p4.hollow].map(p => `/${p.slug}/`).sort());
  assert.deepEqual(env.site.closed(), []);
  assert.deepEqual({done: result.done, failedSources: result.failedSources, slowed: result.slowed, retried: result.retried}, {done: 14, failedSources: [], slowed: [], retried: 0});

  const at = env.entry('PPSA11111').checkedAt;
  assert.deepEqual(env.entry('PPSA11111'), {
    checkedAt: at,
    okAt: at,
    releases: [{version: 'v01.004.000', format: null, region: 'EUR', note: null, size: '42 GB'}],
    path: `/${lib.p5.lantern.slug}/`,
  });
  // listed as an edition, with the possessive the site's way
  assert.deepEqual(env.entry('PPSA22222').releases, [{version: 'v01.012', format: null, region: 'USA', note: null, size: '7.5 GB'}]);
  assert.equal(env.entry('PPSA22222').path, `/${lib.p5.orchard.slug}/`);
  // the markers: the three posts at the head of each listing, by number
  assert.deepEqual(env.health(), {
    lastOk: env.health().lastOk,
    lastTry: env.health().lastTry,
    etag: null,
    error: null,
    gaveUp: false,
    seen: {ps5: lib.ps5.slice(0, 3).map(p => p.id), ps4: lib.ps4.slice(0, 3).map(p => p.id), rules: 2},
    // three pages confirmed, each with a version
    diag: {matched: 3, withVersion: 3, noUpdateField: 0, updateUnparsed: 0, labels: [], otherLabels: 0, shapes: []},
  });
  assert.equal(JSON.stringify(JSON.parse(env.onDisk())), JSON.stringify(env.current), 'what is on disk is the state');
});

test('first run: a sequel, a name with two posts and a post without a match propose nothing', async () => {
  const lib = library();
  const env = world({ps5: lib.ps5, ps4: lib.ps4});
  await env.run();
  for (const id of ['PPSA33333', 'PPSA55555']) {
    const entry = env.entry(id);
    assert.deepEqual(entry, {checkedAt: entry.checkedAt, okAt: entry.okAt, releases: []}, id);
    assert.ok(entry.okAt > 0);
  }
  for (const unasked of [lib.p5.comet2, lib.p5.paperA, lib.p5.paperB]) assert.equal(env.asked.includes(`/${unasked.slug}/`), false);
});

test('match: a plain edition of the name wins over an edition with more words, which is another game', async () => {
  // As the site lists them: "<name> Deluxe Edition" next to "<name> Nightfall Deluxe Edition". Both
  // used to count as an edition of the first game, two of them, so neither was read.
  const own = post('ps5', 'AMBER RING Deluxe Edition', {tid: 'PPSA10001', update: 'v01.018.001'});
  const other = post('ps5', 'Amber Ring Nightfall Deluxe Edition', {tid: 'PPSA10002', update: 'v01.003.004'});
  for (const ps5 of [[own, other], [other, own]]) {
    const env = world({ps5: [...ps5, ...fillers('ps5', 5)], titles: [game('PPSA10001', 'AMBER RING'), game('PPSA10002', 'AMBER RING NIGHTFALL')]});
    await env.run();
    assert.deepEqual(env.entry('PPSA10001').releases.map(r => r.version), ['v01.018.001']);
    assert.deepEqual(env.entry('PPSA10002').releases.map(r => r.version), ['v01.003.004']);
    assert.deepEqual(env.asked.filter(path => !isListing(path)).sort(), [own, other].map(p => `/${p.slug}/`).sort(), 'each page once');
  }

  // Without a plain edition the longer one is proposed as before, and its page decides.
  const alone = world({ps5: [other, ...fillers('ps5', 5)], titles: [game('PPSA10002', 'Amber Ring')]});
  await alone.run();
  assert.deepEqual(alone.entry('PPSA10002').releases.map(r => r.version), ['v01.003.004']);

  // Two plain editions, or two longer ones: nobody knows which, no page is read.
  for (const names of [['Amber Ring Deluxe Edition', 'Amber Ring Ultimate Edition'], ['Amber Ring Nightfall Edition', 'Amber Ring Daybreak Edition']]) {
    const env = world({ps5: [...names.map(name => post('ps5', name, {tid: 'PPSA10001'})), ...fillers('ps5', 5)], titles: [game('PPSA10001', 'Amber Ring')]});
    await env.run();
    assert.deepEqual(env.entry('PPSA10001').releases, []);
    assert.equal(env.asked.every(isListing), true);
  }
});

test('platforms: a PS4 install is only matched against PS4 posts, a PS5 install against PS5 posts', async () => {
  const lib = library();
  const env = world({ps5: lib.ps5, ps4: lib.ps4});
  await env.run();
  // the same name installed on both: each gets the version of its own platform's post
  assert.deepEqual(env.entry('PPSA11111').releases.map(r => r.version), ['v01.004.000']);
  assert.deepEqual(env.entry('CUSA11111').releases, [{version: 'v1.03', format: null, region: 'USA', note: null, size: '1.5 GB'}]);
  assert.equal(env.entry('CUSA11111').path, `/${lib.p4.lantern.slug}/`);
  assert.notEqual(env.entry('PPSA11111').path, env.entry('CUSA11111').path);
  // PS4 install, post only in the PS5 listing (stating that very ID, even): not proposed, not read
  assert.deepEqual(env.entry('CUSA22222').releases, []);
  assert.equal('path' in env.entry('CUSA22222'), false);
  assert.equal(env.asked.includes(`/${lib.p5.wolves.slug}/`), false);
  // PS5 install, post only in the PS4 listing: the same the other way round
  assert.deepEqual(env.entry('PPSA66666').releases, []);
  assert.equal('path' in env.entry('PPSA66666'), false);
  assert.equal(env.asked.includes(`/${lib.p4.engines.slug}/`), false);

  // with only PS4 titles installed the PS5 listing is not even opened
  const ps4Only = world({ps5: lib.ps5, ps4: lib.ps4, titles: INSTALLED().filter(t => t.platform === 'ps4')});
  await ps4Only.run();
  assert.deepEqual(ps4Only.asked.filter(isListing), [page('ps4', 1), page('ps4', 2)]);
  assert.equal(ps4Only.asked.some(path => path.startsWith(CATEGORY.ps5)), false);
});

test('confirmation: a page that states another title ID, or none, is discarded with everything on it', async () => {
  const lib = library();
  const env = world({ps5: lib.ps5, ps4: lib.ps4});
  await env.run();
  // the name matched and the page was read once; it states PPSA44445
  assert.equal(env.asked.filter(path => path === `/${lib.p5.harbor.slug}/`).length, 1);
  const harbor = env.entry('PPSA44444');
  assert.deepEqual(harbor, {checkedAt: harbor.checkedAt, okAt: harbor.okAt, releases: []});
  // the PS4 page that states no ID at all
  assert.equal(env.asked.filter(path => path === `/${lib.p4.hollow.slug}/`).length, 1);
  const hollow = env.entry('CUSA33333');
  assert.deepEqual(hollow, {checkedAt: hollow.checkedAt, okAt: hollow.okAt, releases: []});
  assert.equal(env.onDisk().includes('v02.000.000'), false, 'the version of the other edition is nowhere');
  assert.equal(env.onDisk().includes('56.15'), false);
});

// ---------------------------------------------------------------- later runs

test('later run: known pages are read again without the listing; a listing is opened only for titles without a page, up to the marker', async () => {
  const lib = library();
  const env = world({ps5: lib.ps5, ps4: lib.ps4});
  await env.run();
  await env.later(25);

  // Meanwhile: two posts were touched and head the PS5 listing, one of them new and the game one
  // title waited for; a known page got a new version.
  const comet = post('ps5', 'Tin Comet', {tid: 'PPSA33333', update: 'v01.020.000', size: '3 GB'});
  env.site.ps5.unshift(comet, ...fillers('ps5', 1, 500));
  lib.p5.lantern.update = 'v01.005.000';
  const result = await env.run();

  // every marker post is on the first page: one listing page per platform
  assert.deepEqual(env.asked.filter(isListing), [page('ps5', 1), page('ps4', 1)]);
  // The known pages, the new post, and one more: of the two "Paper Kingdoms" posts only one is on
  // the page walked now, so it is proposed, and its page (which states the installed ID) decides.
  assert.deepEqual(env.asked.slice(2).sort(), [comet, lib.p5.lantern, lib.p5.orchard, lib.p4.lantern, lib.p5.paperA].map(p => `/${p.slug}/`).sort());
  assert.equal(env.entry('PPSA55555').path, `/${lib.p5.paperA.slug}/`);
  assert.equal(result.done, 9 + 2);
  assert.deepEqual(env.entry('PPSA33333').releases, [{version: 'v01.020.000', format: null, region: 'EUR', note: null, size: '3 GB'}]);
  assert.equal(env.entry('PPSA33333').path, `/${comet.slug}/`);
  assert.deepEqual(env.entry('PPSA11111').releases.map(r => r.version), ['v01.005.000']);
  assert.deepEqual(env.health().seen.ps5, env.site.ps5.slice(0, 3).map(p => p.id), 'the markers moved to the new head');
  assert.deepEqual(env.site.closed(), []);
});

test('later run: the walk goes on until the posts that headed the listing last time have come by, and no further', async () => {
  const lib = library();
  const env = world({ps5: lib.ps5, ps4: lib.ps4, titles: INSTALLED().filter(t => t.platform === 'ps5')});
  await env.run();
  await env.later(25);
  env.site.ps5.unshift(...fillers('ps5', 25, 600)); // 25 posts touched since: the old head is on page two
  await env.run();
  assert.deepEqual(env.asked.filter(isListing), [page('ps5', 1), page('ps5', 2)]);

  // every title has its page: no listing at all
  const known = world({ps5: lib.ps5, ps4: lib.ps4, titles: [game('PPSA11111', 'Lantern Keepers'), game('CUSA11111', 'Lantern Keepers')]});
  await known.run();
  await known.later(25);
  await known.run();
  assert.deepEqual(known.asked.sort(), [`/${lib.p5.lantern.slug}/`, `/${lib.p4.lantern.slug}/`].sort());
});

test('later run: markers that never come by end the walk at its cap; a newly installed game walks the whole listing again', async () => {
  const lib = library();
  const titles = [game('PPSA11111', 'Lantern Keepers'), game('PPSA33333', 'Tin Comet')];
  const env = world({ps5: lib.ps5, ps4: lib.ps4, titles});
  await env.run();
  await env.later(25);
  // the three marker posts are gone, and the listing has grown to 30 pages
  env.site.ps5.splice(0, 3);
  env.site.ps5.unshift(...fillers('ps5', 560, 1000));
  await env.run();
  assert.deepEqual(env.asked.filter(isListing), Array.from({length: 15}, (_, i) => page('ps5', i + 1)));

  await env.later(25);
  env.site.ps5.length = 45;
  env.titles = [...titles, game('PPSA77777', 'Brand New Game')];
  await env.run();
  assert.deepEqual(env.asked.filter(isListing), [page('ps5', 1), page('ps5', 2), page('ps5', 3)]);
});

test('later run: markers stored by a build with other matching rules do not count: the listing is walked whole once more', async () => {
  // An update of the app: the game was looked for and passed over, and its post is far behind the head.
  const own = post('ps5', 'Amber Ring Deluxe Edition', {tid: 'PPSA10001', update: 'v01.018.001'});
  const env = world({ps5: [...fillers('ps5', 40), own, ...fillers('ps5', 4, 700)], titles: [game('PPSA10001', 'Amber Ring'), game('PPSA10009', 'Not Listed')]});
  await env.run();
  const whole = [1, 2, 3].map(n => page('ps5', n));
  assert.deepEqual(env.asked.filter(isListing), whole);
  const {rules, ...oldMarks} = env.health().seen;
  assert.equal(rules, 2);
  const {path, ...passedOver} = env.entry('PPSA10001');
  assert.equal(path, `/${own.slug}/`);
  env.current = {...env.current,
    sources: {superpsx: {...env.health(), seen: oldMarks}},
    titles: {...env.current.titles, PPSA10001: {superpsx: {...passedOver, releases: []}}}};

  await env.later(25);
  await env.run();
  assert.deepEqual(env.asked.filter(isListing), whole);
  assert.deepEqual(env.entry('PPSA10001').releases.map(r => r.version), ['v01.018.001']);
  assert.deepEqual(env.health().seen, {...oldMarks, rules: 2});

  // Once: the next run stops at the markers again.
  await env.later(25);
  await env.run();
  assert.deepEqual(env.asked.filter(isListing), [page('ps5', 1)]);
});

test('page cap: a listing that claims 400 pages, and never ends, is left after 250', async () => {
  const env = world({ps5: fillers('ps5', 60), pages: 400, titles: [game('PPSA11111', 'Lantern Keepers')]});
  const result = await env.run();
  assert.deepEqual(env.asked, Array.from({length: 250}, (_, i) => page('ps5', i + 1)));
  assert.equal(result.done, 251);
  assert.deepEqual(env.progress[env.progress.length - 1], [251, 251]);
  assert.deepEqual(result.failedSources, []);
});

test('a listing page without entries, or a missing one, before the last page named: asked again, never taken for the end', async () => {
  // Reviewer's case: one odd page in the middle of the first walk. Before, the walk ended there
  // without a word, the markers were stored, and the rest of the listing was never read again.
  const target = post('ps5', 'Amber Lighthouse', {tid: 'PPSA10001', update: 'v01.003.000'});
  const ps5 = [...fillers('ps5', 50), target, ...fillers('ps5', 20, 300)]; // the game is on page 3
  for (const odd of [html(EMPTY_LISTING_HTML), {status: 404, headers: {}, body: '<!DOCTYPE html><html><body>Not found</body></html>'}]) {
    const env = world({ps5, titles: [game('PPSA10001', 'Amber Lighthouse')]});
    env.site.answers = (url, path, count) => (path === page('ps5', 2) && count === 1 ? odd : undefined);
    const result = await env.run();
    assert.deepEqual(env.asked.filter(isListing), [page('ps5', 1), page('ps5', 2), page('ps5', 2), page('ps5', 3), page('ps5', 4)]);
    assert.deepEqual(env.entry('PPSA10001').releases.map(r => r.version), ['v01.003.000']);
    assert.deepEqual(result.failedSources, ['superpsx'], 'the odd page is said');
    assert.equal(env.health().gaveUp, false);
    const last = env.progress[env.progress.length - 1];
    assert.equal(last[0], last[1]);
  }

  // The page stays odd: three tries, the source is given up for the run, no marker is stored and
  // no title counts as looked for. The next run walks the whole listing again.
  const env = world({ps5, titles: [game('PPSA10001', 'Amber Lighthouse')]});
  env.site.answers = (url, path) => (path === page('ps5', 2) ? html(EMPTY_LISTING_HTML) : undefined);
  const failed = await env.run();
  assert.deepEqual(failed.failedSources, ['superpsx']);
  assert.deepEqual(env.asked, [page('ps5', 1), page('ps5', 2), page('ps5', 2), page('ps5', 2)]);
  assert.deepEqual(env.health(), {lastOk: 0, lastTry: env.health().lastTry, etag: null, error: 'listing ended before its last page', gaveUp: true, diag: NO_PAGES});
  assert.deepEqual(env.current.titles, {});
  env.site.answers = null;
  await env.later(25);
  await env.run();
  assert.deepEqual(env.asked.filter(isListing), [1, 2, 3, 4].map(n => page('ps5', n)));
  assert.deepEqual(env.entry('PPSA10001').releases.map(r => r.version), ['v01.003.000']);
  assert.deepEqual(env.health().seen, {ps5: ps5.slice(0, 3).map(p => p.id), rules: 2});
});

// ---------------------------------------------------------------- progress

test('progress: the page count of each listing is in the total after its first page; done never passes total', async () => {
  const lib = library();
  const env = world({ps5: lib.ps5, ps4: lib.ps4});
  await env.run();
  // 9 titles and one page per listing to begin with; 3 PS5 pages known after the first answer, 2 PS4 pages after the second
  assert.deepEqual(env.progress.slice(0, 3), [[1, 13], [2, 14], [3, 14]]);
  assert.deepEqual(env.progress[env.progress.length - 1], [14, 14]);
  for (const [done, total] of env.progress) assert.ok(done <= total);
  for (let i = 2; i < env.progress.length; i++) assert.equal(env.progress[i][1], 14, 'the total stands from the second answer on');
});

// ---------------------------------------------------------------- pacing

test('pacing: one request at a time on the site, at least a second between two starts, however fast or slow it answers', async () => {
  const lib = library();
  for (const latency of [50, 200, 1700]) {
    const env = world({ps5: lib.ps5, ps4: lib.ps4, latency});
    await env.run();
    assert.equal(env.net.starts.length, 10);
    assert.equal(env.net.peak, 1);
    assert.equal(env.net.starts.every(start => start.alone), true);
    for (let i = 1; i < env.net.starts.length; i++) {
      const gap = env.net.starts[i].at - env.net.starts[i - 1].at;
      assert.ok(gap >= Math.max(PACE_MS, latency), `gap ${gap} at latency ${latency}`);
    }
    // and no slower than that: the pace or the answer, whichever takes longer
    assert.equal(env.net.starts[9].at - env.net.starts[0].at, 9 * Math.max(PACE_MS, latency));
  }
});

test('slow down: a 429 is asked once more after a pause; a second one ends the run for the source, markers unwritten', async () => {
  const lib = library();
  const env = world({ps5: lib.ps5, ps4: lib.ps4});
  env.site.answers = (url, path, count) => (path === page('ps5', 2) && count === 1 ? {status: 429, headers: {}, body: 'slow down'} : undefined);
  const result = await env.run();
  assert.deepEqual({failedSources: result.failedSources, slowed: result.slowed, retried: result.retried}, {failedSources: [], slowed: [HOST], retried: 1});
  assert.equal(env.asked.filter(path => path === page('ps5', 2)).length, 2);
  assert.equal(env.entry('PPSA11111').releases.length, 1);
  assert.equal(env.net.peak, 1);

  const twice = world({ps5: lib.ps5, ps4: lib.ps4});
  twice.site.answers = (url, path) => (path === page('ps5', 2) ? {status: 503, headers: {}, body: 'busy'} : undefined);
  const failed = await twice.run();
  assert.deepEqual(failed.failedSources, ['superpsx']);
  assert.deepEqual(twice.asked, [page('ps5', 1), page('ps4', 1), page('ps5', 2), page('ps5', 2)]);
  assert.equal(twice.health().error, 'status 503');
  assert.equal(twice.health().gaveUp, true);
  assert.equal('seen' in twice.health(), false);
  assert.deepEqual(twice.current.titles, {});
});

// ---------------------------------------------------------------- answers that end the run for the source

test('challenge page: the source is given up at once, for the run, with a text that names no page', async () => {
  const lib = library();
  // Told by the body: the console's native layer does not hand over the header that marks one.
  const challenges = [
    {status: 403, headers: {'content-type': 'text/html'}, body: CHALLENGE_HTML},
    {status: 503, headers: {}, body: CHALLENGE_HTML},
    {status: 200, headers: {}, body: CHALLENGE_HTML},
    {status: 302, headers: {location: 'https://challenge.example.invalid/'}, body: CHALLENGE_HTML},
  ];
  for (const challenge of challenges) {
    const env = world({ps5: lib.ps5, ps4: lib.ps4});
    env.site.answers = () => challenge;
    const result = await env.run();
    assert.deepEqual(env.asked, [page('ps5', 1)], 'one request, and no second try');
    assert.deepEqual(result.failedSources, ['superpsx']);
    assert.deepEqual(env.health(), {lastOk: 0, lastTry: env.health().lastTry, etag: null, error: 'challenge page: the site does not serve this client', gaveUp: true, diag: NO_PAGES});
    assert.deepEqual(env.current.titles, {});
    assert.deepEqual(env.progress[env.progress.length - 1], [1, 1]);
  }
});

test('refusal or an answer that is no page: given up at once as well', async () => {
  const lib = library();
  const cases = [
    [{status: 403, headers: {}, body: '<!DOCTYPE html><html><body>Forbidden</body></html>'}, 'refused: status 403'],
    [{status: 451, headers: {}, body: ''}, 'refused: status 451'],
    [{status: 200, headers: {'content-type': 'application/json'}, body: `{"link":"${SITE}/lk/","rendered":"x"}`}, 'answer is not an HTML page'],
    [{status: 200, headers: {}, body: ''}, 'answer is not an HTML page'],
  ];
  for (const [answer, text] of cases) {
    const env = world({ps5: lib.ps5, ps4: lib.ps4});
    env.site.answers = () => answer;
    const result = await env.run();
    assert.equal(env.asked.length, 1);
    assert.deepEqual(result.failedSources, ['superpsx']);
    assert.equal(env.health().error, text);
    assert.equal(env.health().gaveUp, true);
  }
});

test('challenge in the middle of a run: what was found is kept, nothing more is asked, and the next run goes on from there', async () => {
  const lib = library();
  const env = world({ps5: lib.ps5, ps4: lib.ps4});
  let closed = false;
  env.site.answers = (url, path) => {
    if (!isListing(path) && env.site.paths.filter(p => !isListing(p)).length === 3) closed = true;
    return closed ? {status: 403, headers: {'cf-mitigated': 'challenge'}, body: CHALLENGE_HTML} : undefined;
  };
  const result = await env.run();
  assert.deepEqual(result.failedSources, ['superpsx']);
  assert.equal(env.asked.filter(path => !isListing(path)).length, 3, 'two game pages read, the third refused, none after');
  assert.equal(env.health().error, 'challenge page: the site does not serve this client');
  assert.equal('seen' in env.health(), false, 'no marker of a run that did not get through');
  // the titles asked so far: two pages read, one title answered without a request (no post), one refused
  const entries = Object.keys(env.current.titles).map(id => env.entry(id));
  assert.equal(entries.length, 4);
  const refused = entries.filter(entry => entry.error);
  assert.equal(refused.length, 1);
  assert.equal(refused[0].error, 'challenge page: the site does not serve this client');
  // its page was found by the index: kept, so the next run can ask it without a walk
  assert.equal(cleanPostPath(refused[0].path), refused[0].path);

  // next day the site answers again: no marker, so the listings are walked; the kept pages are read
  env.site.answers = null;
  await env.later(25);
  const again = await env.run();
  assert.deepEqual(again.failedSources, []);
  assert.equal(env.health().error, null);
  assert.equal(env.entry('PPSA11111').releases.length, 1);
  assert.equal(env.entry('CUSA11111').releases.length, 1);
});

test('a first listing page of another layout fails the source after three tries; a game page gone is "not listed", its path forgotten', async () => {
  const lib = library();
  const env = world({ps5: lib.ps5, ps4: lib.ps4});
  env.site.answers = (url, path) => (path === page('ps5', 1) ? html(EMPTY_LISTING_HTML) : undefined);
  const result = await env.run();
  assert.deepEqual(result.failedSources, ['superpsx']);
  assert.deepEqual(env.asked, [page('ps5', 1), page('ps5', 1), page('ps5', 1)]);
  assert.equal(env.health().error, 'unexpected listing layout');

  const gone = world({ps5: lib.ps5, ps4: lib.ps4, titles: [game('PPSA11111', 'Lantern Keepers')]});
  await gone.run();
  assert.equal(typeof gone.entry('PPSA11111').path, 'string');
  await gone.later(25);
  gone.site.ps5.splice(gone.site.ps5.indexOf(lib.p5.lantern), 1);
  const after = await gone.run();
  assert.deepEqual(after.failedSources, []);
  const entry = gone.entry('PPSA11111');
  assert.deepEqual(entry, {checkedAt: entry.checkedAt, okAt: entry.okAt, releases: []});
});

// ---------------------------------------------------------------- what is kept, and where it never shows

const ENTRY_KEYS = ['checkedAt', 'okAt', 'releases', 'path', 'error'];

test('state.json: per installed title the kept fields and the post path; the markers; nothing else of the site', async () => {
  const lib = library();
  const env = world({ps5: lib.ps5, ps4: lib.ps4});
  await env.run();
  const text = env.onDisk();
  const state = JSON.parse(text);

  assert.deepEqual(Object.keys(state).sort(), ['catalogs', 'schema', 'sources', 'titles']);
  assert.deepEqual(state.catalogs, {});
  assert.deepEqual(Object.keys(state.titles).sort(), INSTALLED().map(t => t.titleId).sort(), 'installed titles only');
  let paths = 0;
  for (const titleId of Object.keys(state.titles)) {
    assert.deepEqual(Object.keys(state.titles[titleId]), ['superpsx']);
    const entry = state.titles[titleId].superpsx;
    for (const key of Object.keys(entry)) assert.ok(ENTRY_KEYS.includes(key), key);
    for (const release of entry.releases) {
      assert.deepEqual(Object.keys(release), ['version', 'format', 'region', 'note', 'size']);
      assert.equal(release.format, null);
      assert.equal(release.note, null);
    }
    if ('path' in entry) {
      paths += 1;
      assert.match(entry.path, /^\/[a-z0-9-]+\/$/);
      assert.equal(entry.releases.length, 1, 'a path is kept only with a confirmed page');
    }
  }
  assert.equal(paths, 3);
  assert.deepEqual(Object.keys(state.sources.superpsx).sort(), ['diag', 'error', 'etag', 'gaveUp', 'lastOk', 'lastTry', 'seen']);
  for (const mark of [...state.sources.superpsx.seen.ps5, ...state.sources.superpsx.seen.ps4]) assert.equal(typeof mark, 'number');

  // no address, no link of a page, no name from the listing, no date, nothing from a page's text
  for (const absent of ['http', 'example.invalid', HOST, 'magnet', 'hunter2', 'Filler', 'Lantern', 'category', 'wp-', '2031', 'January', 'Download', 'Adventure', 'PlayStation']) {
    assert.equal(text.includes(absent), false, absent);
  }
  // the title ID found on the page is the key the entry is stored under, and nothing else
  assert.equal(text.split('PPSA11111').length - 1, 1);
});

test('uninstall: the title\'s entry goes, its post path with it, in memory and on disk', async () => {
  const lib = library();
  const env = world({ps5: lib.ps5, ps4: lib.ps4});
  await env.run();
  const path = env.entry('PPSA11111').path;
  assert.equal(env.onDisk().includes(path), true);

  env.titles = env.titles.filter(t => t.titleId !== 'PPSA11111');
  await env.run(); // nothing is due: the run only tidies up
  assert.deepEqual(env.asked, []);
  assert.equal('PPSA11111' in env.current.titles, false);
  assert.equal(env.onDisk().includes(path), false);
  assert.equal(env.onDisk().includes('PPSA11111'), false);
  assert.equal(env.entry('PPSA22222').releases.length, 1, 'the others stay');
});

test('the post path is in no error text, not in the run result, not in the debug record, not in what a screen is built from', async () => {
  const lib = library();
  const slugs = [...lib.ps5, ...lib.ps4].map(p => p.slug);
  const free = (what, text) => {
    for (const slug of slugs) assert.equal(text.includes(slug), false, `${what}: ${slug}`);
    for (const absent of ['http', '/category/', 'page/', 'fpkg', 'p5-']) assert.equal(text.includes(absent), false, `${what}: ${absent}`);
  };
  // Runs that fail in every way the adapter knows, each on the game pages the index proposed.
  const failures = [
    [() => ({status: 500, headers: {}, body: '<!DOCTYPE html><html><body>Error</body></html>'}), true],
    [() => html('<!DOCTYPE html><html><body><h1>Lantern Keepers PS5</h1></body></html>'), false],
    [() => ({status: 403, headers: {}, body: CHALLENGE_HTML}), true],
    [() => ({status: 200, headers: {}, body: `see ${SITE}/${lib.p5.lantern.slug}/`}), true],
  ];
  const errors = new Set();
  for (const [failure, pathKept] of failures) {
    const env = world({ps5: lib.ps5, ps4: lib.ps4});
    env.site.answers = (url, path) => (isListing(path) ? undefined : failure());
    const result = await env.run();
    assert.deepEqual(result.failedSources, ['superpsx']);
    const texts = [env.health().error, ...Object.keys(env.current.titles).map(id => env.entry(id).error).filter(Boolean)];
    assert.ok(texts.length >= 2);
    for (const text of texts) {
      errors.add(text);
      free('error text', text);
    }
    free('run result', JSON.stringify(result));
    const games = env.titles.map(t => computeGame(t, env.current, env.sources, adapters, '10.01'));
    free('game views', JSON.stringify(games));
    free('debug record', JSON.stringify(buildDebug({stage: 'ready', now: env.clock.now(), titles: env.titles, games, sources: env.sources, state: env.current, scanErrors: [], lastRun: {startedAt: T0, finishedAt: env.clock.now(), ...result}})));
    // A page that could not be read: the failed title keeps the path the index found, for the
    // next run; it is in the state, and only there. A page that was the trouble itself: no path.
    assert.equal(Object.keys(env.current.titles).some(id => typeof env.entry(id).path === 'string'), pathKept);
  }
  assert.deepEqual([...errors].sort(), ['answer is not an HTML page', 'challenge page: the site does not serve this client', 'status 500', 'unexpected game page layout']);

  // and a good run: the same three, with every path in the state
  const env = world({ps5: lib.ps5, ps4: lib.ps4});
  const result = await env.run();
  const games = env.titles.map(t => computeGame(t, env.current, env.sources, adapters, '10.01'));
  free('run result', JSON.stringify(result));
  free('game views', JSON.stringify(games));
  free('debug record', JSON.stringify(buildDebug({stage: 'ready', now: env.clock.now(), titles: env.titles, games, sources: env.sources, state: env.current, scanErrors: [], lastRun: {startedAt: T0, finishedAt: env.clock.now(), ...result}})));
  assert.deepEqual(Object.keys(result.net.hosts), [HOST], 'the wire figures are by host name');
});

test('a path in the state that is not a post path is never asked for', async () => {
  const lib = library();
  const bad = ['/wp-json/wp/v2/posts/', '/?s=lantern', '/search/lantern/', 'https://example.invalid/x/', '/a/b/', '//example.invalid/'];
  for (const path of bad) {
    const state = {...emptyState(), titles: {PPSA11111: {superpsx: {checkedAt: T0 - 48 * HOUR, okAt: T0 - 48 * HOUR, releases: [], path}}}};
    const env = world({ps5: lib.ps5, ps4: lib.ps4, titles: [game('PPSA11111', 'Lantern Keepers')], state});
    await env.run();
    assert.deepEqual(env.site.closed(), [], path);
    assert.equal(env.asked.every(asked => isListing(asked) || asked === `/${lib.p5.lantern.slug}/`), true, path);
  }
});

// ---------------------------------------------------------------- switched off

test('disabled source: not one request, nothing in the state', async () => {
  const lib = library();
  const env = world({ps5: lib.ps5, ps4: lib.ps4, sources: [{...CRAWL, enabled: false}]});
  const result = await env.run();
  assert.deepEqual(env.site.paths, []);
  assert.equal(env.net.starts.length, 0);
  assert.equal(result.done, 0);
  assert.deepEqual(env.current, emptyState());
  // forced, too
  await env.run({force: true});
  assert.deepEqual(env.site.paths, []);
});

// ---------------------------------------------------------------- status

test('status: the source counts as a store; its versions go through the same reading as the other stores', async () => {
  const lib = library();
  const env = world({ps5: lib.ps5, ps4: lib.ps4});
  await env.run();
  const PROSPERO = {id: 'official-prospero', type: 'prospero-history', enabled: true, url: 'https://patches.example.invalid', intervalMinutes: 60};
  const sources = [PROSPERO, CRAWL];

  const view = computeGame(game('PPSA11111', 'Lantern Keepers', {installedVersion: '01.002.000'}), env.current, sources, adapters, '10.01');
  const line = view.lines.find(l => l.sourceId === 'superpsx');
  assert.equal(line.kind, 'store');
  assert.equal(line.state, 'ok');
  assert.deepEqual(line.entries, [
    {version: 'v01.004.000', listedAs: null, formats: [], regions: ['EUR'], note: null, newer: true, needsFirmware: null, size: '42 GB', date: null, notes: null, notesChars: null},
  ]);
  assert.equal(view.bestStoreVersion, 'v01.004.000');

  // a two-part version ("v01.012") is read against the official patches, as for every store:
  // 01.000.012 is a patch of this title and 01.012.000 is not, so that is the version meant
  const at = env.clock.now();
  const state = {
    ...env.current,
    sources: {...env.current.sources, 'official-prospero': {lastOk: at, lastTry: at, etag: null, error: null, gaveUp: false}},
    titles: {
      ...env.current.titles,
      PPSA22222: {
        ...env.current.titles.PPSA22222,
        'official-prospero': {checkedAt: at, okAt: at, patches: [{version: '01.000.012', requiredFirmware: null, isLatest: true}, {version: '01.000.004', requiredFirmware: null, isLatest: false}]},
      },
    },
  };
  const orchard = computeGame(game('PPSA22222', 'Marlow’s Orchard™', {installedVersion: '01.000.004'}), state, sources, adapters, '10.01');
  const listed = orchard.lines.find(l => l.sourceId === 'superpsx').entries;
  assert.equal(listed.length, 1);
  assert.equal(listed[0].version, '01.000.012');
  assert.equal(listed[0].listedAs, 'v01.012');
  assert.equal(listed[0].size, '7.5 GB');
  assert.deepEqual(listed[0].regions, ['USA']);
  assert.equal(listed[0].newer, true);

  // a title the source does not list, and a PS4 title
  const none = computeGame(game('PPSA33333', 'Tin Comet'), env.current, sources, adapters, '10.01').lines.find(l => l.sourceId === 'superpsx');
  assert.deepEqual([none.state, none.stale, none.entries], ['no-data', false, []]);
  const ps4 = computeGame(game('CUSA11111', 'Lantern Keepers', {installedVersion: '01.00'}), env.current, sources, adapters, '10.01').lines.find(l => l.sourceId === 'superpsx');
  assert.deepEqual(ps4.entries.map(e => [e.version, e.size, e.newer]), [['v1.03', '1.5 GB', true]]);
});

// ---------------------------------------------------------------- review regressions

// ---- redirects

test('source address: https and a host name, nothing more; anything else is refused with a text that does not quote it', () => {
  assert.equal(originOf({url: 'https://www.superpsx.com'}), 'https://www.superpsx.com');
  assert.equal(originOf({url: 'https://Games.Example.invalid/'}), 'https://games.example.invalid');
  const bad = [
    'http://games.example.invalid', 'https://games.example.invalid/category/ps5/', 'https://games.example.invalid/?s=x', 'https://games.example.invalid?x=1',
    'https://user:secret@games.example.invalid', 'https://games.example.invalid:8443', 'https://games.example.invalid/#x', 'ftp://games.example.invalid',
    'https://', 'https:///x', 'games.example.invalid', ' https://games.example.invalid', 'https://games.example.invalid//', '', null, 7,
  ];
  for (const url of bad) {
    assert.throws(() => originOf({url}), error => error instanceof SourceFormatError && error.givesUp === true && error.message === 'source address must be https and a host name, nothing more', String(url));
  }
  assert.throws(() => originOf(null), SourceFormatError);
});

test('redirects are never followed: a game page that redirects is gone, whatever it points to', async () => {
  const lib = library();
  const env = world({ps5: lib.ps5, ps4: lib.ps4});
  const away = {
    [`/${lib.p5.lantern.slug}/`]: [301, `${SITE}/?s=lantern+keepers`],
    [`/${lib.p5.orchard.slug}/`]: [302, 'https://elsewhere.example.invalid/orchard/'],
    [`/${lib.p4.lantern.slug}/`]: [307, 'https://files.example.invalid/dl/lantern-keepers.pkg'],
  };
  env.site.answers = (url, path) => (away[path] ? {status: away[path][0], headers: {location: away[path][1]}, body: ''} : undefined);
  const result = await env.run();

  assert.equal(env.net.options.length, 10);
  assert.equal(env.net.options.every(options => options.followRedirects === false), true, 'every request of the source says so');
  assert.deepEqual(env.site.closed(), [], 'no other host, no search, no query was asked');
  assert.deepEqual(result.failedSources, []);
  for (const id of ['PPSA11111', 'PPSA22222', 'CUSA11111']) {
    const entry = env.entry(id);
    assert.deepEqual(entry, {checkedAt: entry.checkedAt, okAt: entry.okAt, releases: []}, id);
  }
  assert.equal(env.onDisk().includes('elsewhere'), false);
  assert.equal(env.onDisk().includes('.pkg'), false);

  // a page that was the title's own and redirects one day: not listed any more, its path forgotten
  const known = world({ps5: lib.ps5, ps4: lib.ps4, titles: [game('PPSA11111', 'Lantern Keepers')]});
  await known.run();
  assert.equal(known.entry('PPSA11111').path, `/${lib.p5.lantern.slug}/`);
  await known.later(25);
  known.site.answers = (url, path) => (isListing(path) ? undefined : {status: 301, headers: {location: 'https://elsewhere.example.invalid/'}, body: ''});
  const after = await known.run();
  assert.deepEqual(after.failedSources, []);
  assert.deepEqual(known.entry('PPSA11111').releases, []);
  assert.equal('path' in known.entry('PPSA11111'), false);
  assert.deepEqual(known.site.closed(), []);
});

test('redirects are never followed: a listing that redirects ends the run for the source', async () => {
  const lib = library();
  for (const [where, target] of [[page('ps5', 1), 'https://elsewhere.example.invalid/category/ps5/ps5-games-latest/'], [page('ps5', 2), `${SITE}/?s=ps5`], [page('ps4', 2), `${SITE}/wp-json/wp/v2/posts`]]) {
    const env = world({ps5: lib.ps5, ps4: lib.ps4});
    env.site.answers = (url, path) => (path === where ? {status: 302, headers: {location: target}, body: ''} : undefined);
    const result = await env.run();
    assert.deepEqual(env.site.closed(), [], where);
    assert.equal(env.asked[env.asked.length - 1], where, 'nothing is asked after it');
    assert.deepEqual(result.failedSources, ['superpsx']);
    assert.deepEqual(env.health(), {lastOk: 0, lastTry: env.health().lastTry, etag: null, error: 'the listing redirects elsewhere', gaveUp: true, diag: NO_PAGES});
    assert.deepEqual(env.current.titles, {});
  }
});

test('the fake native layer follows a redirect unless told not to, as the console does; an answer from elsewhere is not looked at', async () => {
  const lib = library();
  // What the listing redirects to: a listing on another host that offers a post for an installed
  // title, whose page states the right ID.
  const bait = post('ps5', 'Lantern Keepers', {tid: 'PPSA11111', update: 'v09.999.000'});
  const elsewhere = 'https://elsewhere.example.invalid';
  const answers = (url, path) => {
    if (path === page('ps5', 1)) return {status: 301, headers: {location: `${elsewhere}/category/ps5/ps5-games-latest/`}, body: ''};
    if (url === `${elsewhere}/category/ps5/ps5-games-latest/`) return html(listingHtml('ps5', [bait], 1, 1, elsewhere));
    if (url === `${elsewhere}/${bait.slug}/`) return html(postHtml(bait));
    return undefined;
  };

  // The helper on its own: without the option the other host is asked.
  const site = fakeSite({ps5: lib.ps5, ps4: lib.ps4, answers});
  assert.equal(nativeAnswer(site.respond, SITE + page('ps5', 1), {headers: {}}).url, `${elsewhere}/category/ps5/ps5-games-latest/`);
  assert.equal(site.closed().length, 1);
  assert.equal(nativeAnswer(site.respond, SITE + page('ps5', 1), {headers: {}, followRedirects: false}).status, 301);
  assert.equal(site.closed().length, 1);

  // A native layer that follows whatever it is told (an older build, say): the client cannot stop
  // the request, but the answer came from another address and nothing of it is used.
  const env = world({ps5: lib.ps5, ps4: lib.ps4, deaf: true, answers});
  const result = await env.run();
  assert.deepEqual(result.failedSources, ['superpsx']);
  assert.equal(env.health().error, 'the listing redirects elsewhere');
  assert.deepEqual(env.current.titles, {});
  assert.equal(env.asked.some(path => path.includes(bait.slug)), false, 'the bait was never asked for');
  assert.equal(env.onDisk().includes('v09.999.000'), false);

  // The same for a game page: it redirects to a page elsewhere that states the installed ID.
  const deaf = world({ps5: lib.ps5, ps4: lib.ps4, deaf: true, titles: [game('PPSA11111', 'Lantern Keepers')]});
  deaf.site.answers = (url, path) => {
    if (path === `/${lib.p5.lantern.slug}/`) return {status: 302, headers: {location: `${elsewhere}/${bait.slug}/`}, body: ''};
    return url === `${elsewhere}/${bait.slug}/` ? html(postHtml(bait)) : undefined;
  };
  await deaf.run();
  assert.deepEqual(deaf.entry('PPSA11111').releases, []);
  assert.equal(deaf.onDisk().includes('v09.999.000'), false);
});

test('a source address with a path, a query or another scheme: nothing is asked, the source failed for the run, what is stored stays', async () => {
  const lib = library();
  const stored = {checkedAt: T0 - 48 * HOUR, okAt: T0 - 48 * HOUR, releases: [{version: 'v01.004.000', format: null, region: 'EUR', note: null, size: '42 GB'}], path: `/${lib.p5.lantern.slug}/`};
  for (const url of [`${SITE}/category/ps5/ps5-games-latest/`, `${SITE}/?s=x`, SITE.replace('https:', 'http:'), `https://user:secret@${HOST}`]) {
    const state = {...emptyState(), titles: {PPSA11111: {superpsx: stored}}};
    const env = world({ps5: lib.ps5, ps4: lib.ps4, sources: [{...CRAWL, url}], state});
    const result = await env.run();
    assert.deepEqual(env.site.paths, [], url);
    assert.deepEqual(result.failedSources, ['superpsx']);
    assert.equal(result.done, 0);
    assert.deepEqual(env.health(), {lastOk: 0, lastTry: T0, etag: null, error: 'source address must be https and a host name, nothing more', gaveUp: true});
    assert.deepEqual(env.current.titles, {PPSA11111: {superpsx: stored}}, 'results and paths stay as they were');
    assert.equal(env.onDisk().includes('secret'), false);
  }
});

// ---- host forms

test('host forms: links with and without "www." are this site; what is asked for is always the source\'s own host', async () => {
  const entries = [post('ps5', 'Lantern Keepers', {id: 8101, slug: 'lk5-08101', tid: 'PPSA11111', update: 'v01.004.000'}), ...fillers('ps5', 3)];
  const www = `https://www.${HOST}`;
  // the parser: either form, whichever the source's address has
  assert.deepEqual(parseListing(listingHtml('ps5', entries, 1, 1, www), HOST, CATEGORY.ps5).posts[0], {id: 8101, path: '/lk5-08101/', name: 'Lantern Keepers PS5'});
  assert.deepEqual(parseListing(listingHtml('ps5', entries, 1, 1, SITE), `www.${HOST}`, CATEGORY.ps5).posts[0], {id: 8101, path: '/lk5-08101/', name: 'Lantern Keepers PS5'});
  assert.deepEqual(parseListing(listingHtml('ps5', entries, 1, 1, `https://www2.${HOST}`), HOST, CATEGORY.ps5).posts, []);
  assert.deepEqual(parseListing(listingHtml('ps5', entries, 1, 1, `https://www.${HOST}.example.invalid`), HOST, CATEGORY.ps5).posts, []);

  // a run: the listing links to the www form, the source's address has none
  const env = world({ps5: entries, titles: [game('PPSA11111', 'Lantern Keepers')]});
  env.site.answers = (url, path) => (path === page('ps5', 1) ? html(listingHtml('ps5', entries, 1, 1, www)) : undefined);
  await env.run();
  assert.deepEqual(env.asked, [page('ps5', 1), '/lk5-08101/']);
  assert.deepEqual(env.site.closed(), [], 'no request to the www host');
  assert.deepEqual(env.entry('PPSA11111').releases.map(r => r.version), ['v01.004.000']);
});

// ---- a proposed page that is not the title's

const NEWS_HTML = '<!DOCTYPE html><html><body><h1>Amber Lighthouse PS5 news</h1></body></html>';

test('a proposed page of another layout: said for the run, its path not kept, and another post is tried when one comes by', async () => {
  // Reviewer's case: the path the index only proposed was stored with the failure, the title was
  // then left out of every later walk and failed on that page every day.
  const bad = post('ps5', 'Amber Lighthouse', {tid: 'PPSA10001'});
  const env = world({ps5: [bad, ...fillers('ps5', 30)], titles: [game('PPSA10001', 'Amber Lighthouse')]});
  env.site.answers = (url, path) => (path === `/${bad.slug}/` ? html(NEWS_HTML) : undefined);

  let result = await env.run();
  assert.deepEqual(result.failedSources, ['superpsx']);
  assert.deepEqual(env.entry('PPSA10001'), {checkedAt: env.entry('PPSA10001').checkedAt, okAt: 0, error: 'unexpected game page layout'});
  assert.equal(env.health().gaveUp, false);
  assert.deepEqual(env.health().seen, {ps5: env.site.ps5.slice(0, 3).map(p => p.id), rules: 2});

  // day 2: the title is back in the walk (a short one: it was looked for before)
  await env.later(25);
  result = await env.run();
  assert.deepEqual(env.asked, [page('ps5', 1), `/${bad.slug}/`]);
  assert.equal('path' in env.entry('PPSA10001'), false);

  // day 3: the game's real post heads the listing, as an edition; the page under the very name
  // is tried first, then that one
  const real = post('ps5', 'Amber Lighthouse Deluxe Edition', {tid: 'PPSA10001', update: 'v01.009.000'});
  env.site.ps5.unshift(real);
  await env.later(25);
  result = await env.run();
  assert.deepEqual(env.asked, [page('ps5', 1), `/${bad.slug}/`, `/${real.slug}/`]);
  assert.deepEqual(result.failedSources, []);
  assert.equal(env.health().error, null);
  assert.deepEqual(env.entry('PPSA10001').releases.map(r => r.version), ['v01.009.000']);
  assert.equal(env.entry('PPSA10001').path, `/${real.slug}/`);

  // day 4: only the confirmed page
  await env.later(25);
  await env.run();
  assert.deepEqual(env.asked, [`/${real.slug}/`]);
});

test('proposed pages of another layout do not give the source up: the titles after them are asked', async () => {
  // Reviewer's case: three such pages in a row gave the source up in every run.
  const old = ['Amber One', 'Amber Two', 'Amber Three', 'Amber Four'].map((name, i) => post('ps4', name, {tid: `CUSA1000${i + 1}`}));
  const good = post('ps4', 'Zinc Harbor', {tid: 'CUSA90001', update: 'v1.05'});
  const titles = [...old.map((p, i) => game(`CUSA1000${i + 1}`, p.title)), game('CUSA90001', 'Zinc Harbor')];
  const env = world({ps4: [...old, ...fillers('ps4', 10), good], titles});
  env.site.answers = (url, path) => (old.some(p => path === `/${p.slug}/`) ? html('<!DOCTYPE html><html><body><h1>old template</h1></body></html>') : undefined);
  for (const version of ['v1.05', 'v1.07']) {
    good.update = version;
    const result = await env.run();
    assert.deepEqual(result.failedSources, ['superpsx']);
    assert.equal(env.health().gaveUp, false);
    assert.equal(env.health().error, 'unexpected game page layout');
    assert.deepEqual(env.entry('CUSA90001').releases.map(r => r.version), [version]);
    for (const p of old) assert.equal(env.asked.filter(path => path === `/${p.slug}/`).length, 1);
    for (let i = 1; i <= 4; i++) assert.equal('path' in env.entry(`CUSA1000${i}`), false);
    await env.later(25);
  }
});

test('a page that was the title\'s own and changes its layout keeps its path and its results; a page that could not be read keeps the proposal', async () => {
  const lib = library();
  const env = world({ps5: lib.ps5, ps4: lib.ps4, titles: [game('PPSA11111', 'Lantern Keepers')]});
  await env.run();
  const before = env.entry('PPSA11111');
  await env.later(25);
  env.site.answers = (url, path) => (isListing(path) ? undefined : html(NEWS_HTML));
  const result = await env.run();
  assert.deepEqual(result.failedSources, ['superpsx']);
  assert.deepEqual(env.entry('PPSA11111'), {checkedAt: env.entry('PPSA11111').checkedAt, okAt: before.okAt, releases: before.releases, path: before.path, error: 'unexpected game page layout'});
  await env.later(25);
  env.site.answers = null;
  await env.run();
  assert.deepEqual(env.asked, [before.path]);
  assert.equal(env.entry('PPSA11111').error, undefined);

  // The proposed page answers 500: the proposal is kept; the next run reads that page, without a walk.
  const flaky = world({ps5: lib.ps5, ps4: lib.ps4, titles: [game('PPSA11111', 'Lantern Keepers')]});
  flaky.site.answers = (url, path) => (isListing(path) ? undefined : {status: 500, headers: {}, body: '<!DOCTYPE html><html><body>Error</body></html>'});
  await flaky.run();
  assert.deepEqual(flaky.entry('PPSA11111'), {checkedAt: flaky.entry('PPSA11111').checkedAt, okAt: 0, error: 'status 500', path: before.path});
  // ... and when that page then turns out to be no game page, the unconfirmed path goes
  await flaky.later(25);
  flaky.site.answers = (url, path) => (isListing(path) ? undefined : html(NEWS_HTML));
  await flaky.run();
  assert.deepEqual(flaky.asked, [before.path]);
  assert.equal('path' in flaky.entry('PPSA11111'), false);
  assert.equal(flaky.entry('PPSA11111').error, 'unexpected game page layout');
});

// ---- markers and runs that ask about some titles only

test('a run for some titles compares every installed title without a page, so none falls behind the markers', async () => {
  // Reviewer's case: A is "not listed"; its post appears and sinks to page two; a run in which
  // only B is due (a new install, or Square on one game) walks the listing and moves the markers.
  // Before, A was not compared in that walk and its post stayed behind the markers for good.
  for (const mode of ['new install', 'one title']) {
    const A = game('PPSA10001', 'Amber Lighthouse');
    const B = game('PPSA20002', 'Brand New Game');
    const env = world({ps5: fillers('ps5', 45), titles: [A]});
    await env.run();
    assert.deepEqual(env.entry('PPSA10001').releases, []);
    await env.later(12);
    const fresh = post('ps5', 'Amber Lighthouse', {tid: 'PPSA10001', update: 'v01.002.000'});
    env.site.ps5.unshift(...fillers('ps5', 25, 900), fresh);

    env.titles = [A, B];
    const result = await env.run(mode === 'one title' ? {titleId: 'PPSA20002', force: true} : undefined);
    assert.equal(env.asked.filter(isListing).length, 4, 'B was never looked for: the whole listing');
    // A was not due, and is asked all the same: the walk found a post for it
    assert.deepEqual(env.asked.filter(path => !isListing(path)), [`/${fresh.slug}/`], mode);
    assert.deepEqual(env.entry('PPSA10001').releases.map(r => r.version), ['v01.002.000'], mode);
    assert.equal(env.entry('PPSA10001').path, `/${fresh.slug}/`);
    assert.deepEqual(env.entry('PPSA20002').releases, []);
    assert.equal(result.done, 4 + 2);
    assert.deepEqual(env.progress[env.progress.length - 1], [6, 6]);
    assert.deepEqual(env.health().seen, {ps5: env.site.ps5.slice(0, 3).map(p => p.id), rules: 2}, 'and so the markers may move');
  }
});

test('titles that come due minutes apart: each run walks to the markers and no further, and nothing is missed', async () => {
  // 30 titles; every other one has a post. On a slow line the first run takes more than a
  // minute, so on the next day the titles come due over several of the app's minute ticks.
  const names = Array.from({length: 30}, (_, i) => `Drift Title ${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))}`);
  const ids = names.map((_, i) => `PPSA${10000 + i}`);
  const listed = names.map((name, i) => post('ps5', name, {tid: ids[i]})).filter((_, i) => i % 2 === 0);
  const env = world({ps5: [...listed, ...fillers('ps5', 100)], titles: names.map((name, i) => game(ids[i], name)), latency: 5000});
  await env.run();
  assert.equal(ids.filter(id => env.entry(id).path).length, 15);

  // During the day posts appear for two of the titles without one, and others push them down.
  const late = [post('ps5', names[21], {tid: ids[21], update: 'v01.007.000'}), post('ps5', names[25], {tid: ids[25], update: 'v01.008.000'})];
  await env.later(20);
  env.site.ps5.unshift(late[0], ...fillers('ps5', 12, 700), late[1], ...fillers('ps5', 4, 800));
  const runs = [];
  for (let minute = 0; minute < 6 * 60; minute++) {
    await env.clock.advance(60000);
    const result = await env.run();
    if (result.done > 0) runs.push({done: result.done, listing: env.asked.filter(isListing).length});
  }
  assert.ok(runs.length >= 2, 'the titles came due in more than one run');
  assert.ok(runs[0].listing <= 2, 'the first of them walks as far as the markers');
  for (const run of runs.slice(1)) assert.ok(run.listing <= 1, 'the later ones find the markers on the first page');
  assert.deepEqual(env.entry(ids[21]).releases.map(r => r.version), ['v01.007.000']);
  assert.deepEqual(env.entry(ids[25]).releases.map(r => r.version), ['v01.008.000']);
});

// ---- switched off in the middle of a walk

test('a source switched off during its walk: at most the request under way ends, the lane ends quietly, no marker is stored', async () => {
  const env = world({ps5: fillers('ps5', 2000), ps4: fillers('ps4', 1000), titles: [game('PPSA10001', 'Amber Lighthouse'), game('CUSA10001', 'Amber Lighthouse')]});
  const running = env.run();
  await env.clock.advance(10000);
  const before = env.site.paths.length;
  assert.ok(before >= 9);
  env.sources = [{...CRAWL, enabled: false}]; // the owner switches it off on the Sources screen
  const result = await running;
  assert.ok(env.site.paths.length - before <= 1, `${env.site.paths.length - before} requests after it was switched off`);
  assert.deepEqual(result.failedSources, []);
  assert.equal(result.done, env.site.paths.length);
  assert.deepEqual(env.progress[env.progress.length - 1], [result.done, result.done]);
  // nothing about the source is in the state: no failure, no marker, no title
  assert.deepEqual(env.current, emptyState());

  // switched on again: the walk starts over, from the first page
  env.sources = [CRAWL];
  env.site.ps5.length = 40;
  env.site.ps4.length = 20;
  const again = await env.run();
  assert.deepEqual(env.asked, [page('ps5', 1), page('ps4', 1), page('ps5', 2)]);
  assert.deepEqual(again.failedSources, []);
  assert.equal(typeof env.health().seen, 'object');
});

test('a title whose page is gone was not compared in that run\'s walk: the markers stay, and the next walk finds its new post', async () => {
  const lib = library();
  const titles = [game('PPSA11111', 'Lantern Keepers'), game('PPSA33333', 'Tin Comet')]; // one with a page, one without
  const env = world({ps5: lib.ps5, titles});
  await env.run();
  const marks = env.health().seen;
  const oldPath = env.entry('PPSA11111').path;

  // The game's post is replaced by a new one, which 25 other posts then push to page two.
  await env.later(25);
  const moved = post('ps5', 'Lantern Keepers', {tid: 'PPSA11111', update: 'v01.006.000'});
  env.site.ps5.splice(env.site.ps5.indexOf(lib.p5.lantern), 1);
  env.site.ps5.unshift(...fillers('ps5', 25, 1200), moved);
  await env.run();
  assert.deepEqual(env.asked.filter(isListing), [page('ps5', 1), page('ps5', 2)], 'walked for the title without a page');
  assert.equal(env.asked.includes(oldPath), true);
  assert.deepEqual(env.entry('PPSA11111').releases, []);
  assert.deepEqual(env.health().seen, marks, 'the markers did not move over the post of a title that was not compared');

  await env.later(25);
  await env.run();
  assert.deepEqual(env.entry('PPSA11111').releases.map(r => r.version), ['v01.006.000']);
  assert.equal(env.entry('PPSA11111').path, `/${moved.slug}/`);
  assert.deepEqual(env.health().seen, {ps5: env.site.ps5.slice(0, 3).map(p => p.id), rules: 2}, 'now they move');
});

// ---------------------------------------------------------------- the version diagnostic

// Installed games whose pages state no version in every way a page may: no "Update" field, one
// whose value is not a version, one whose value is a link and a word, and one with a version.
function diagWorld() {
  const posts = {
    plain: post('ps5', 'Velvet Orbit', {tid: 'PPSA77771', update: null, size: '12 GB'}),
    backport: post('ps5', 'Rusty Bell', {tid: 'PPSA77772', update: 'Update v1.05 (Backport 4.xx)'}),
    linked: post('ps5', 'Dune Choir', {tid: 'PPSA77773', update: 'see https://x.example.invalid/n Secret'}),
    good: post('ps5', 'Amber Gate', {tid: 'PPSA77774', update: 'v01.002.000'}),
  };
  const titles = [game('PPSA77771', 'Velvet Orbit'), game('PPSA77772', 'Rusty Bell'), game('PPSA77773', 'Dune Choir'), game('PPSA77774', 'Amber Gate')];
  const env = world({titles, ps5: [posts.plain, posts.backport, posts.linked, posts.good, ...fillers('ps5', 6)], ps4: []});
  return {env, posts};
}

test('diagnostic: counts, label names and value shapes of the confirmed pages without a version, and nothing else of them', async () => {
  const {env, posts} = diagWorld();
  await env.run();
  assert.deepEqual(env.health().diag, {
    matched: 4,
    withVersion: 1,
    noUpdateField: 1,
    updateUnparsed: 2,
    // the "Details" list of those pages, in page order, each name once
    labels: ['game name', 'platform', 'genre', 'size', 'version', 'release date', 'update'],
    otherLabels: 0,
    shapes: ['aaaaaa a9.99 (aaaaaaaa 9', 'aaa aaaaa://a.aaaaaaa.aa'],
  });
  // The entries themselves are as before: a page without a version is listed without one.
  assert.deepEqual(env.entry('PPSA77771').releases.map(r => r.version), [null]);
  assert.deepEqual(env.entry('PPSA77772').releases.map(r => r.version), [null]);
  assert.deepEqual(env.entry('PPSA77774').releases.map(r => r.version), ['v01.002.000']);
  // Of a page: no title, no name, no path, no value as written, no title ID.
  const diag = JSON.stringify(env.health().diag);
  for (const p of Object.values(posts)) {
    for (const absent of [p.slug, p.title, p.name, p.tid]) assert.equal(diag.includes(absent), false, absent);
  }
  for (const absent of ['Backport', 'Secret', 'example', 'http', 'v1.05', '4.xx', 'EUR', '12 GB', 'x.example', '/n ']) assert.equal(diag.includes(absent), false, absent);
  // what is stored says the same, on disk too
  assert.deepEqual(JSON.parse(env.onDisk()).sources.superpsx.diag, env.health().diag);
});

test('diagnostic: kept through save and load, replaced by the next run that asks the site, left alone by one that does not', async () => {
  const {env, posts} = diagWorld();
  await env.run();
  const first = env.health().diag;
  // what the app loads at its next start
  assert.deepEqual(createStore(env.fs).loadState().sources.superpsx.diag, first);

  // nothing due: the site is not asked, the diagnostic stays
  await env.later(1);
  await env.run();
  assert.deepEqual(env.asked, []);
  assert.deepEqual(env.health().diag, first);

  // a day later the known pages are read again; meanwhile two of them got a version
  await env.later(25);
  posts.plain.update = 'v01.001.000';
  posts.backport.update = 'v1.05';
  await env.run();
  assert.deepEqual(env.health().diag, {matched: 4, withVersion: 3, noUpdateField: 0, updateUnparsed: 1,
    labels: ['game name', 'platform', 'genre', 'size', 'update', 'version', 'release date'], otherLabels: 0, shapes: ['aaa aaaaa://a.aaaaaaa.aa']}, 'this run only, not added to the last');
});

test('diagnostic: a label that is not a known field name is only counted, never kept', async () => {
  // A hostile page: hundreds of labels that are links and names, long values, one known label.
  let list = '<dt>Version</dt><dd>PPSA77771 – EUR</dd>';
  for (let i = 0; i < 300; i++) {
    list += `<dt>https://dl.example.invalid/file${i}.pkg?Secret Game Title ${'x'.repeat(50)}</dt><dd>https://mega.nz/#!abc${i} &#x41;&#65;</dd>`;
  }
  list += '<dt>Velvet Orbit Deluxe</dt><dd>1</dd><dt>Size</dt><dd>12 GB</dd>';
  const page = '<!DOCTYPE html><html><body><dl class="spsx-specs">' + list + '</dl></body></html>';
  const http = {get: async () => ({status: 200, headers: {}, text: page})};
  const answer = await superpsx.fetchTitle(CRAWL, http, game('PPSA77771', 'Velvet Orbit'), {path: '/velvet-orbit/', confirmed: true, proposed: []});
  const crawl = superpsx.createCrawl(CRAWL, [], () => undefined, {}, []);
  for (let i = 0; i < 50; i++) crawl.note(answer);
  // forged checks: a label outside the known names is counted, a count is capped per page
  crawl.note({releases: [], check: {update: 'none', labels: ['https dl example', 7, null], otherLabels: 1e9}});
  crawl.note({releases: [], check: {update: 'none', labels: ['size'], otherLabels: -3}});
  const diag = crawl.diag();
  assert.deepEqual(diag.labels, ['version', 'size']);
  // 39 other labels a page (the parser reads at most 40 pairs): 50 pages, plus 3 + 40 forged
  assert.equal(diag.otherLabels, 50 * 39 + 3 + 40);
  const text = JSON.stringify(diag);
  for (const absent of ['http', 'dl', 'example', 'file', 'pkg', 'secret', 'velvet', 'orbit', 'deluxe', 'mega', 'abc']) {
    assert.equal(text.toLowerCase().includes(absent), false, absent);
  }
  assert.equal(text.length < 200, true, text);
});

test('diagnostic: bounded however many pages and labels there are', async () => {
  // A crawl's tally over many pages: at most 16 known label names and 8 shapes, each kept once.
  const crawl = superpsx.createCrawl(CRAWL, [], () => undefined, {}, []);
  const known = ['version', 'update', 'updates', 'update version', 'latest update', 'patch', 'game version', 'current version', 'size',
    'game size', 'region', 'language', 'languages', 'genre', 'release date', 'release', 'firmware', 'publisher', 'developer', 'format'];
  for (let i = 0; i < 40; i++) {
    crawl.note({releases: [], check: {update: 'unparsed', labels: [known[i % known.length], 'size'], otherLabels: 2, shape: `aaaa ${i}`}});
    crawl.note({releases: [], check: {update: 'unparsed', labels: ['size'], shape: 'aaaa 1'}});
  }
  crawl.note({releases: []}); // no page confirmed: not counted
  crawl.note({releases: [], check: {update: 'parsed'}});
  const diag = crawl.diag();
  assert.equal(diag.matched, 81);
  assert.equal(diag.updateUnparsed, 80);
  assert.equal(diag.withVersion, 1);
  assert.equal(diag.labels.length, 16);
  assert.deepEqual(diag.labels.slice(0, 3), ['version', 'size', 'update']);
  assert.equal(diag.otherLabels, 80);
  assert.equal(diag.shapes.length, 8);
  assert.equal(new Set(diag.shapes).size, 8);

  // One page with many labels, long ones and odd signs in them, and a long odd value.
  const labels = Array.from({length: 24}, (_, i) => `Field Number ${i} — the long name of it (PS5)!`);
  const page = '<!DOCTYPE html><html><body><dl class="spsx-specs"><dt>Version</dt><dd>PPSA77771 – EUR</dd><dt>Update</dt><dd>Ünïcode Bäse Gäme Edition Ω and then some more words</dd>'
    + labels.map(label => `<dt>${label}</dt><dd>x</dd>`).join('') + '</dl></body></html>';
  const http = {get: async () => ({status: 200, headers: {}, text: page})};
  const answer = await superpsx.fetchTitle(CRAWL, http, game('PPSA77771', 'Velvet Orbit'), {path: '/velvet-orbit/', confirmed: true, proposed: []});
  assert.equal(answer.releases[0].version, null);
  assert.equal(answer.check.update, 'unparsed');
  // Only known names are kept; the others are counted.
  assert.deepEqual(answer.check.labels, ['version', 'update']);
  assert.equal(answer.check.otherLabels, 24);
  assert.equal(answer.check.shape, '?a?aaaa a?aa a?aa aaaaaa');
  assert.equal(answer.check.shape.length, 24);
});
