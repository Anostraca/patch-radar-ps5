// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import {createFakeClock} from './helpers/fake-clock.mjs';
import {hostOf, HttpError, createHttpClient} from '../app/src/core/http.js';

function response(status = 200, body = '', headers = {}) {
  return {status, headers, text: async () => body};
}

// Fake Http.request: records every call and leaves it pending until the test settles it.
function fakeRequest() {
  const calls = [];
  function request(url, options) {
    return new Promise((resolve, reject) => { calls.push({url, options, resolve, reject}); });
  }
  return {request, calls};
}

function setup(extra = {}) {
  const clock = createFakeClock();
  const net = fakeRequest();
  const client = createHttpClient({
    request: net.request, now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, ...extra,
  });
  return {clock, calls: net.calls, client};
}

// Fake Http.request that answers by itself after latencyOf(url) ms of fake time (null: never), and
// records what was under way: every start, the most requests at once, overall and per host.
function autoNet(clock, latencyOf) {
  const net = {starts: [], inFlight: 0, peak: 0, perHost: new Map(), peakPerHost: new Map()};
  net.request = (url, options) => {
    const host = hostOf(url);
    const count = delta => {
      net.inFlight += delta;
      net.perHost.set(host, (net.perHost.get(host) || 0) + delta);
      net.peak = Math.max(net.peak, net.inFlight);
      net.peakPerHost.set(host, Math.max(net.peakPerHost.get(host) || 0, net.perHost.get(host)));
    };
    net.starts.push({url, host, at: clock.now()});
    count(1);
    return new Promise((resolve, reject) => {
      const latency = latencyOf(url);
      const land = () => {
        count(-1);
        resolve(response(200, url));
      };
      if (latency !== null) clock.setTimeout(land, latency);
      // An aborted request leaves the native layer with an AbortError, 100 ms later.
      else options.signal.addEventListener('abort', () => clock.setTimeout(() => { count(-1); reject(new Error('Http.request: cancelled')); }, 100));
    });
  };
  net.startsOf = host => net.starts.filter(start => start.host === host).map(start => start.at);
  return net;
}

// A native layer that answers one request at a time, in the order it got them, as the console seems
// to: a request waits for all those sent before it. An aborted one leaves at once.
function serialNet(clock, latencyOf) {
  const net = {starts: [], waiting: [], current: null, inFlight: 0};
  const serve = () => {
    if (net.current !== null || net.waiting.length === 0) return;
    const item = net.waiting.shift();
    net.current = item;
    item.timer = clock.setTimeout(() => {
      net.current = null;
      net.inFlight -= 1;
      item.resolve(response(200, item.url));
      serve();
    }, latencyOf(item.url));
  };
  net.request = (url, options) => new Promise((resolve, reject) => {
    const item = {url, resolve, timer: null};
    net.starts.push({url, at: clock.now(), alone: net.inFlight === 0});
    net.inFlight += 1;
    net.waiting.push(item);
    options.signal.addEventListener('abort', () => {
      const at = net.waiting.indexOf(item);
      if (at >= 0) net.waiting.splice(at, 1);
      else if (net.current === item) {
        clock.clearTimeout(item.timer);
        net.current = null;
      } else return;
      net.inFlight -= 1;
      reject(new Error('Http.request: cancelled'));
      serve();
    });
    serve();
  });
  return net;
}

// The client's timers, counted: the runtime allows 64 live ones.
function countedTimers(clock) {
  const live = new Set();
  const timers = {
    peak: 0,
    live,
    setTimeout(fn, ms) {
      const id = clock.setTimeout(() => {
        live.delete(id);
        fn();
      }, ms);
      live.add(id);
      timers.peak = Math.max(timers.peak, live.size);
      return id;
    },
    clearTimeout(id) {
      live.delete(id);
      clock.clearTimeout(id);
    },
  };
  return timers;
}

// Tracks how a promise settles, and keeps a rejection from counting as unhandled.
function outcome(promise) {
  const result = {done: false, value: undefined, error: undefined};
  promise.then(
    value => { result.done = true; result.value = value; },
    error => { result.done = true; result.error = error; },
  );
  return result;
}

test('fake clock: advance runs due timers in time order and settles promise chains between them', async () => {
  const clock = createFakeClock();
  const log = [];
  clock.setTimeout(() => log.push(`late@${clock.now()}`), 300);
  clock.setTimeout(() => {
    log.push(`early@${clock.now()}`);
    Promise.resolve().then(() => Promise.resolve()).then(() => log.push('chain'));
    clock.setTimeout(() => log.push(`nested@${clock.now()}`), 100);
  }, 100);
  clock.setTimeout(() => log.push('tie-first'), 200);
  clock.setTimeout(() => log.push('tie-second'), 200);
  const cancelled = clock.setTimeout(() => log.push('cancelled'), 150);
  clock.clearTimeout(cancelled);
  clock.setTimeout(() => log.push('not yet'), 301);

  await clock.advance(300);
  assert.deepEqual(log, ['early@100', 'chain', 'tie-first', 'tie-second', 'nested@200', 'late@300']);
  assert.equal(clock.now(), 300);
  await clock.advance(1);
  assert.equal(log.at(-1), 'not yet');
});

test('fake clock: advance(0) flushes microtasks without moving time', async () => {
  const clock = createFakeClock();
  let settled = false;
  Promise.resolve().then(() => Promise.resolve()).then(() => { settled = true; });
  await clock.advance(0);
  assert.equal(settled, true);
  assert.equal(clock.now(), 0);
});

test('hostOf returns the lowercase host name', () => {
  assert.equal(hostOf('https://A.b/c?d'), 'a.b');
  assert.equal(hostOf('http://Example.COM'), 'example.com');
  assert.equal(hostOf('https://example.com:8443/x'), 'example.com');
  assert.equal(hostOf('https://user:pw@Example.com/x'), 'example.com');
  assert.equal(hostOf('https://example.com?q=http://other.host/'), 'example.com');
  assert.equal(hostOf('https://example.com#frag/x'), 'example.com');
  assert.equal(hostOf('example.com/path?u=https://other.host/'), 'example.com');
  assert.equal(hostOf('http://[::1]:8080/x'), '[::1]');
  assert.equal(hostOf('http://192.0.2.140:19113/'), '192.0.2.140');
  assert.equal(hostOf(''), '');
  assert.equal(hostOf(undefined), '');
});

test('HttpError is an Error with a kind', () => {
  const error = new HttpError('timeout', 'gave up');
  assert.ok(error instanceof Error);
  assert.equal(error.kind, 'timeout');
  assert.equal(error.message, 'gave up');
  assert.equal(error.name, 'HttpError');
});

test('two gets to one host: the second starts 250 ms after the first started, while the first is under way', async () => {
  const {clock, calls, client} = setup();
  const first = outcome(client.get('https://a.example/1'));
  const second = outcome(client.get('https://A.example/2'));
  await clock.advance(0);
  assert.equal(calls.length, 1);
  await clock.advance(249);
  assert.equal(calls.length, 1);
  await clock.advance(1);
  assert.equal(calls.length, 2);
  assert.equal(first.done, false);
  assert.equal(calls[1].url, 'https://A.example/2');
  calls[1].resolve(response(200, 'two'));
  calls[0].resolve(response(200, 'one'));
  await clock.advance(0);
  assert.equal(first.value.text, 'one');
  assert.equal(second.value.text, 'two');
});

test('the host gap is measured from the start of the previous request, not from its end', async () => {
  const {clock, calls, client} = setup();
  const first = outcome(client.get('https://a.example/1'));
  await clock.advance(200);
  calls[0].resolve(response());
  await clock.advance(0);
  assert.ok(first.done);
  outcome(client.get('https://a.example/2'));
  await clock.advance(49);
  assert.equal(calls.length, 1);
  await clock.advance(1);
  assert.equal(calls.length, 2);
  assert.equal(clock.now(), 250);
});

test('a get issued after the gap has passed starts at once', async () => {
  const {clock, calls, client} = setup();
  outcome(client.get('https://a.example/1'));
  await clock.advance(0);
  calls[0].resolve(response());
  await clock.advance(250);
  outcome(client.get('https://a.example/2'));
  await clock.advance(0);
  assert.equal(calls.length, 2);
});

test('gets to different hosts: no gap, both under way at once', async () => {
  const {clock, calls, client} = setup();
  outcome(client.get('https://a.example/1'));
  const second = outcome(client.get('https://b.example/1'));
  await clock.advance(0);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, 'https://b.example/1');
  assert.equal(clock.now(), 0);
  calls[1].resolve(response(200, 'b'));
  await clock.advance(0);
  assert.equal(second.value.text, 'b');
});

test('at most four requests in flight over all hosts: the fifth starts when one settles', async () => {
  const {clock, calls, client} = setup();
  for (const host of ['a', 'b', 'c', 'd', 'e', 'f']) outcome(host === 'c' ? client.post(`https://${host}.example/1`, {body: 'x'}) : client.get(`https://${host}.example/1`));
  await clock.advance(5000);
  assert.deepEqual(calls.map(call => call.url), ['https://a.example/1', 'https://b.example/1', 'https://c.example/1', 'https://d.example/1']);
  calls[2].resolve(response());
  await clock.advance(0);
  assert.equal(calls.length, 5);
  assert.equal(calls[4].url, 'https://e.example/1');
  calls[0].reject(new Error('Http.request: Could not connect to server'));
  await clock.advance(0);
  assert.equal(calls.length, 6);
  assert.equal(calls[5].url, 'https://f.example/1');
});

test('maxInFlight: 1 is the old one-at-a-time client', async () => {
  const {clock, calls, client} = setup({maxInFlight: 1, timeoutMs: 10000});
  outcome(client.get('https://a.example/1'));
  outcome(client.get('https://b.example/1'));
  outcome(client.post('https://c.example/1', {body: 'x'}));
  await clock.advance(5000);
  assert.equal(calls.length, 1);
  calls[0].resolve(response());
  await clock.advance(0);
  assert.equal(calls.length, 2);
  calls[1].reject(new Error('Http.request: Could not connect to server'));
  await clock.advance(0);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].url, 'https://c.example/1');
});

test('at most two requests in flight on one host, started 250 ms apart; the third waits for one to end', async () => {
  const {clock, calls, client} = setup();
  for (let i = 1; i <= 4; i++) outcome(client.get(`https://a.example/${i}`));
  await clock.advance(0);
  assert.equal(calls.length, 1);
  await clock.advance(250);
  assert.equal(calls.length, 2);
  await clock.advance(5000); // the gap is long past: the host is at its limit
  assert.equal(calls.length, 2);
  calls[1].resolve(response());
  await clock.advance(0);
  assert.deepEqual(calls.map(call => call.url), ['https://a.example/1', 'https://a.example/2', 'https://a.example/3']);
  // the fourth: its turn comes with the next end, and not sooner than 250 ms after the third started
  await clock.advance(100);
  calls[0].resolve(response());
  await clock.advance(149);
  assert.equal(calls.length, 3);
  await clock.advance(1);
  assert.equal(calls.length, 4);
});

test('overlap: 4 in flight overall, 2 per host, starts on one host at least 250 ms apart, a handful of timers', async () => {
  const clock = createFakeClock();
  const net = autoNet(clock, () => 1000);
  const timers = countedTimers(clock);
  const client = createHttpClient({request: net.request, now: clock.now, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout});
  const results = [];
  for (let i = 0; i < 12; i++) {
    for (const host of ['a', 'b', 'c']) results.push(outcome(client.get(`https://${host}.example/${i}`)));
  }
  await clock.advance(60000);

  assert.equal(results.filter(result => result.done && result.error === undefined).length, 36);
  assert.equal(net.peak, 4);
  for (const host of ['a.example', 'b.example', 'c.example']) {
    assert.equal(net.peakPerHost.get(host), 2, host);
    const starts = net.startsOf(host);
    assert.equal(starts.length, 12);
    for (let i = 1; i < starts.length; i++) assert.ok(starts[i] - starts[i - 1] >= 250, `${host}: ${starts[i - 1]} then ${starts[i]}`);
  }
  // 36 requests of 1 s, four at a time: nine seconds and the odd gap, not 36
  assert.ok(net.starts[35].at < 10000, `last start at ${net.starts[35].at}`);
  // one give-up timer per request under way and one wake-up, however many wait
  assert.ok(timers.peak <= 5, `peak ${timers.peak} timers`);
  assert.equal(timers.live.size, 0);
  assert.deepEqual(client.deadHosts(), []);
});

test('fair pick: the oldest waiting request of a host that may start goes first', async () => {
  const {clock, calls, client} = setup({maxInFlight: 2});
  for (const path of ['a.example/1', 'a.example/2', 'a.example/3', 'b.example/1', 'c.example/1', 'b.example/2']) outcome(client.get(`https://${path}`));
  await clock.advance(0);
  // a/2 is older than b/1, but host a is inside its start gap: b/1 does not wait for it
  assert.deepEqual(calls.map(call => call.url), ['https://a.example/1', 'https://b.example/1']);
  await clock.advance(300);
  calls[1].resolve(response());
  await clock.advance(0);
  // now a/2 may start, and it is the oldest
  assert.equal(calls[2].url, 'https://a.example/2');
  calls[0].resolve(response());
  await clock.advance(0);
  // a/3 is the oldest, but two starts on a are 250 ms apart: c/1 goes, b/2 after it
  assert.equal(calls[3].url, 'https://c.example/1');
  calls[3].resolve(response());
  await clock.advance(0);
  assert.equal(calls[4].url, 'https://b.example/2');
  calls[4].resolve(response());
  await clock.advance(249);
  assert.equal(calls.length, 5);
  await clock.advance(1);
  assert.equal(calls[5].url, 'https://a.example/3');
});

test('one slow host does not delay the requests of another', async () => {
  const clock = createFakeClock();
  const net = autoNet(clock, url => (hostOf(url) === 'slow.example' ? 5000 : 100));
  const client = createHttpClient({request: net.request, now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout});
  const slow = [];
  const quick = [];
  for (let i = 0; i < 6; i++) slow.push(outcome(client.get(`https://slow.example/${i}`)));
  for (let i = 0; i < 6; i++) quick.push(outcome(client.get(`https://quick.example/${i}`)));
  await clock.advance(1400);

  // six quick ones, 250 ms apart from the first moment on, although six slow ones were asked for first
  assert.deepEqual(net.startsOf('quick.example'), [0, 250, 500, 750, 1000, 1250]);
  assert.equal(quick.filter(result => result.done).length, 6);
  assert.deepEqual(net.startsOf('slow.example'), [0, 250]);
  assert.equal(slow.filter(result => result.done).length, 0);
  await clock.advance(20000);
  assert.deepEqual(net.startsOf('slow.example'), [0, 250, 5000, 5250, 10000, 10250]);
  assert.equal(slow.filter(result => result.done && result.error === undefined).length, 6);
});

test('a clock that jumps back does not stall a host', async () => {
  const clock = createFakeClock();
  let offset = 100000;
  const net = fakeRequest();
  const client = createHttpClient({request: net.request, now: () => clock.now() + offset, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout});
  outcome(client.get('https://a.example/1'));
  await clock.advance(0);
  offset = 0; // the console clock was set back by 100 s
  outcome(client.get('https://a.example/2'));
  await clock.advance(0);
  assert.equal(net.calls.length, 2);
});

test('request never settles: given up on after 15 s, asked once more by the client, then timeout and host dead', async () => {
  const {clock, calls, client} = setup();
  const hung = outcome(client.get('https://dead.example/1'));
  await clock.advance(0);
  assert.equal(calls.length, 1);
  const signal = calls[0].options.signal;
  assert.equal(signal.aborted, false);
  let abortEvents = 0;
  const onAbort = () => { abortEvents++; };
  const removed = () => { abortEvents += 100; };
  signal.addEventListener('abort', onAbort, {once: true});
  signal.addEventListener('abort', removed);
  signal.removeEventListener('abort', removed);

  await clock.advance(14999);
  assert.equal(signal.aborted, false);
  assert.equal(client.isSerial(), false);
  await clock.advance(1);
  assert.equal(signal.aborted, true);
  assert.equal(abortEvents, 1);
  // the first time nobody is blamed: the caller waits on, the host is not dead, and from here on
  // the client sends one request at a time
  assert.equal(hung.done, false);
  assert.deepEqual(client.deadHosts(), []);
  assert.equal(client.isSerial(), true);
  // asked again once the request given up on has left the native layer (here: never, so 2 s)
  await clock.advance(1999);
  assert.equal(calls.length, 1);
  await clock.advance(1);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, 'https://dead.example/1');
  assert.equal(calls[1].options.signal.aborted, false);

  await clock.advance(14999);
  assert.equal(hung.done, false);
  await clock.advance(1);
  assert.ok(hung.error instanceof HttpError);
  assert.equal(hung.error.kind, 'timeout');
  assert.equal(hung.error.message, 'no answer from dead.example in 15000 ms');
  assert.equal(calls[1].options.signal.aborted, true);
  assert.deepEqual(client.deadHosts(), ['dead.example']);
  assert.equal(clock.now(), 32000);

  await assert.rejects(client.get('https://DEAD.example/2'), error => error instanceof HttpError && error.kind === 'dead-host');
  await assert.rejects(client.post('https://dead.example/3', {body: '{}'}), error => error.kind === 'dead-host');
  assert.equal(calls.length, 2);

  // one at a time already: the next host that does not answer is dead at once, as before
  const other = outcome(client.get('https://silent.example/1'));
  await clock.advance(2000);
  assert.equal(calls.length, 3);
  await clock.advance(15000);
  assert.equal(other.error.kind, 'timeout');
  assert.deepEqual(client.deadHosts(), ['dead.example', 'silent.example']);
  await clock.advance(60000);
  assert.equal(calls.length, 3);
});

test('a native layer that answers one at a time: requests that waited too long behind others are asked again, nothing fails', async () => {
  // Four go out at once, the console works them off one by one, 8 s each for the searches: the
  // ones at the back of that line get no answer in 15 s through no fault of their hosts.
  const clock = createFakeClock();
  const net = serialNet(clock, url => (hostOf(url) === 'official.example' ? 1000 : 8000));
  const client = createHttpClient({request: net.request, now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout});
  const paths = ['store.example/1', 'store.example/2', 'store.example/3', 'search.example/1', 'official.example/1', 'official.example/2'];
  const results = paths.map(path => outcome(client.get(`https://${path}`)));
  await clock.advance(14999);
  assert.equal(client.isSerial(), false);
  assert.equal(net.starts.length, 5);
  await clock.advance(120000);

  for (let i = 0; i < paths.length; i++) assert.equal(results[i].value && results[i].value.text, `https://${paths[i]}`, paths[i]);
  assert.deepEqual(client.deadHosts(), []);
  assert.equal(client.isSerial(), true);
  // from the first give-up on, a request is sent only when nothing else is under way
  const later = net.starts.filter(start => start.at >= 15000);
  assert.ok(later.length >= 4, `${later.length} starts`);
  assert.ok(later.every(start => start.alone), JSON.stringify(later));
  const stats = client.stats();
  assert.equal(stats.hosts['official.example'].timeouts, 1);
  assert.equal(stats.requests, net.starts.length);
  assert.equal(stats.peakInFlight, 4);
});

test('falling back to one at a time: what is under way ends first, then the request given up on is asked again before the others', async () => {
  const {clock, calls, client} = setup();
  const hung = outcome(client.get('https://hung.example/1'));
  const others = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(host => outcome(client.get(`https://${host}.example/1`)));
  const answer = async n => {
    calls[n].resolve(response(200, calls[n].url));
    await clock.advance(0);
  };
  await clock.advance(0);
  assert.equal(calls.length, 4); // hung, a, b, c
  await clock.advance(3000);
  await answer(1);
  await answer(2);
  await answer(3);
  assert.equal(calls.length, 7); // d, e, f took the three free slots
  await clock.advance(12000);
  assert.equal(clock.now(), 15000);
  assert.equal(calls[0].options.signal.aborted, true);
  assert.equal(hung.done, false);
  assert.equal(client.isSerial(), true);
  await clock.advance(500);
  calls[0].reject(new Error('Http.request: cancelled'));
  await clock.advance(0);
  assert.equal(calls.length, 7); // its slot is free, but d, e and f are still under way
  await answer(4);
  await answer(5);
  assert.equal(calls.length, 7);
  assert.equal(others.filter(result => result.done && result.error === undefined).length, 5);
  await answer(6);
  // nothing under way: the oldest request goes, and that is the one that was given up on
  assert.equal(calls.length, 8);
  assert.equal(calls[7].url, 'https://hung.example/1');
  calls[7].resolve(response(200, 'slow, but there'));
  await clock.advance(0);
  assert.equal(hung.value.text, 'slow, but there');
  assert.equal(calls.length, 9);
  assert.equal(calls[8].url, 'https://g.example/1');
  await clock.advance(5000);
  assert.equal(calls.length, 9); // one at a time
  await answer(8);
  assert.equal(calls[9].url, 'https://h.example/1');
  // a request sent alone has no second chance: 15 s, then its host is dead
  await clock.advance(15000);
  assert.equal(others[7].error.kind, 'timeout');
  assert.deepEqual(client.deadHosts(), ['h.example']);
});

test('requests under way when the client falls back get their second try too, one at a time', async () => {
  const {clock, calls, client} = setup();
  const hung = ['h1', 'h2', 'h3', 'h4'].map(host => outcome(client.get(`https://${host}.example/1`)));
  const waiting = outcome(client.get('https://ok.example/1'));
  const second = outcome(client.get('https://ok.example/2'));
  await clock.advance(15000);
  assert.deepEqual(client.deadHosts(), []);
  assert.equal(hung.filter(result => result.done).length, 0);
  assert.equal(calls.filter(call => call.options.signal.aborted).length, 4);
  assert.equal(calls.length, 4); // all four slots are held by requests the client gave up on
  await clock.advance(1999);
  assert.equal(calls.length, 4);
  await clock.advance(1);
  assert.equal(calls.length, 5);
  assert.equal(calls[4].url, 'https://h1.example/1');
  await clock.advance(14999);
  assert.deepEqual(client.deadHosts(), []);
  await clock.advance(1);
  assert.equal(hung[0].error.kind, 'timeout'); // no answer twice
  assert.deepEqual(client.deadHosts(), ['h1.example']);
  assert.equal(calls.length, 5);
  await clock.advance(2000);
  for (const [n, host] of [[5, 'h2'], [6, 'h3'], [7, 'h4']]) {
    assert.equal(calls.length, n + 1);
    assert.equal(calls[n].url, `https://${host}.example/1`);
    calls[n].resolve(response(200, host));
    await clock.advance(0);
  }
  assert.deepEqual(hung.slice(1).map(result => result.value.text), ['h2', 'h3', 'h4']);
  assert.equal(calls[8].url, 'https://ok.example/1');
  await clock.advance(1000);
  assert.equal(calls.length, 9);
  calls[8].resolve(response(200, 'fine'));
  await clock.advance(0);
  calls[9].resolve(response(200, 'too'));
  await clock.advance(0);
  assert.equal(waiting.value.text, 'fine');
  assert.equal(second.value.text, 'too');
  assert.deepEqual(client.deadHosts(), ['h1.example']);
});

test('a request given up on is not asked again when its host died in the meantime', async () => {
  const {clock, calls, client} = setup();
  const first = outcome(client.get('https://h.example/1'));
  const second = outcome(client.get('https://h.example/2'));
  await clock.advance(15000);
  assert.equal(calls.length, 2);
  assert.equal(first.done, false);
  calls[1].reject(new Error('Http.request: Could not connect to server'));
  await clock.advance(0);
  assert.equal(second.error.kind, 'transport');
  assert.deepEqual(client.deadHosts(), ['h.example']);
  await clock.advance(2000);
  assert.equal(first.error.kind, 'timeout');
  assert.equal(first.error.message, 'no answer from h.example in 15000 ms');
  assert.equal(calls.length, 2);
});

test('a request with its own timeoutMs keeps it when it is asked again', async () => {
  const {clock, calls, client} = setup({abortSettleMs: 100});
  const quick = outcome(client.get('https://a.example/1', {timeoutMs: 500}));
  await clock.advance(500);
  assert.equal(quick.done, false);
  await clock.advance(100);
  assert.equal(calls.length, 2);
  await clock.advance(499);
  assert.equal(quick.done, false);
  await clock.advance(1);
  assert.equal(quick.error.message, 'no answer from a.example in 500 ms');
});

test('resetRun: several at a time again, and no host is dead for having been asked twice', async () => {
  const {clock, calls, client} = setup();
  const slow = outcome(client.get('https://slow.example/1'));
  await clock.advance(15000);
  assert.equal(client.isSerial(), true);
  calls[0].reject(new Error('Http.request: cancelled'));
  await clock.advance(0);
  assert.equal(calls.length, 2); // asked again as soon as the first try has left
  calls[1].resolve(response(200, 'at last'));
  await clock.advance(0);
  assert.equal(slow.value.text, 'at last');
  for (const host of ['a', 'b', 'c', 'd', 'e']) outcome(client.get(`https://${host}.example/1`));
  await clock.advance(1000);
  assert.equal(calls.length, 3);

  client.resetRun();
  assert.equal(client.isSerial(), false);
  await clock.advance(0);
  assert.equal(calls.length, 6); // four under way
  assert.deepEqual(client.deadHosts(), []);
});

test('a client made for one request at a time never falls back: isSerial stays false', async () => {
  const {clock, calls, client} = setup({maxInFlight: 1});
  const hung = outcome(client.get('https://hung.example/1'));
  await clock.advance(14999);
  assert.equal(hung.done, false);
  await clock.advance(1);
  assert.equal(hung.error.kind, 'timeout');
  assert.equal(client.isSerial(), false);
  assert.deepEqual(client.deadHosts(), ['hung.example']);
  assert.equal(calls.length, 1);
});

for (const mode of ['rejects', 'resolves']) {
  test(`one slot: after a timeout the next request waits until the aborted request ${mode}`, async () => {
    const unhandled = [];
    const onUnhandled = reason => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    try {
      const {clock, calls, client} = setup({maxInFlight: 1, timeoutMs: 10000});
      const hung = outcome(client.get('https://hung.example/1'));
      const next = outcome(client.get('https://ok.example/1'));
      await clock.advance(9999);
      assert.equal(hung.done, false);
      await clock.advance(1);
      assert.equal(hung.error.kind, 'timeout');
      assert.equal(clock.now(), 10000);
      assert.equal(calls.length, 1);

      await clock.advance(300);
      assert.equal(calls.length, 1);
      let textCalls = 0;
      if (mode === 'rejects') {
        const abortError = new Error('Http.request: cancelled');
        abortError.name = 'AbortError';
        calls[0].reject(abortError);
      } else {
        calls[0].resolve({status: 200, headers: {}, text: async () => { textCalls++; return 'late'; }});
      }
      await clock.advance(0);
      assert.equal(clock.now(), 10300);
      assert.equal(calls.length, 2);
      assert.equal(calls[1].url, 'https://ok.example/1');
      assert.equal(textCalls, 0);
      assert.equal(hung.error.kind, 'timeout');

      // Its own 10 s start when it is passed to request, and the 2 s fallback is gone.
      await clock.advance(9999);
      assert.equal(next.done, false);
      assert.equal(calls.length, 2);
      await clock.advance(1);
      assert.equal(next.error.kind, 'timeout');
      assert.equal(clock.now(), 20300);
      assert.deepEqual(unhandled, []);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
}

test('one slot: aborted request never settles, the next request starts 2000 ms after the abort', async () => {
  const {clock, calls, client} = setup({maxInFlight: 1, timeoutMs: 10000});
  const hung = outcome(client.get('https://hung.example/1'));
  const next = outcome(client.get('https://ok.example/1'));
  await clock.advance(9999);
  assert.equal(hung.done, false);
  await clock.advance(1);
  assert.equal(hung.error.kind, 'timeout');
  assert.equal(calls[0].options.signal.aborted, true);
  assert.equal(calls.length, 1);
  await clock.advance(1999);
  assert.equal(calls.length, 1);
  await clock.advance(1);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, 'https://ok.example/1');

  // The next request's own 10 s count from 12 000, not from when it was queued.
  await clock.advance(9999);
  assert.equal(next.done, false);
  await clock.advance(1);
  assert.equal(next.error.kind, 'timeout');
  assert.equal(clock.now(), 22000);
});

test('abortSettleMs can be overridden', async () => {
  const {clock, calls, client} = setup({abortSettleMs: 500, maxInFlight: 1, timeoutMs: 10000});
  const hung = outcome(client.get('https://hung.example/1'));
  outcome(client.get('https://ok.example/1'));
  await clock.advance(10000);
  assert.equal(hung.error.kind, 'timeout');
  await clock.advance(499);
  assert.equal(calls.length, 1);
  await clock.advance(1);
  assert.equal(calls.length, 2);
});

test('one slot: a get issued while an abort is settling waits too; a dead-host get does not', async () => {
  const {clock, calls, client} = setup({maxInFlight: 1, timeoutMs: 10000});
  outcome(client.get('https://hung.example/1'));
  await clock.advance(10500);
  const dead = outcome(client.get('https://hung.example/2'));
  const live = outcome(client.get('https://ok.example/1'));
  await clock.advance(0);
  assert.equal(dead.error.kind, 'dead-host');
  assert.equal(calls.length, 1);
  await clock.advance(1499);
  assert.equal(calls.length, 1);
  await clock.advance(1);
  assert.equal(calls.length, 2);
  calls[1].resolve(response(200, 'ok'));
  await clock.advance(0);
  assert.equal(live.value.text, 'ok');
});

test('one slot: requests already queued for a host that dies fail without calling request', async () => {
  const {clock, calls, client} = setup({maxInFlight: 1, timeoutMs: 10000});
  const first = outcome(client.get('https://dead.example/1'));
  const second = outcome(client.get('https://dead.example/2'));
  const third = outcome(client.get('https://dead.example/3'));
  const other = outcome(client.get('https://ok.example/1'));
  await clock.advance(10000);
  assert.equal(first.error.kind, 'timeout');
  assert.equal(second.error.kind, 'dead-host');
  assert.equal(third.error.kind, 'dead-host');
  assert.equal(clock.now(), 10000);
  assert.equal(calls.length, 1);
  await clock.advance(2000);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, 'https://ok.example/1');
  calls[1].resolve(response(200, 'fine'));
  await clock.advance(0);
  assert.equal(other.value.text, 'fine');
});

test('request rejects with a connection error: kind transport, host dead', async () => {
  const {clock, calls, client} = setup();
  const failed = outcome(client.get('https://down.example/1'));
  await clock.advance(0);
  calls[0].reject(new Error('Http.request: Could not connect to server'));
  await clock.advance(0);
  assert.ok(failed.error instanceof HttpError);
  assert.equal(failed.error.kind, 'transport');
  assert.match(failed.error.message, /Could not connect to server/);
  assert.deepEqual(client.deadHosts(), ['down.example']);
  await assert.rejects(client.get('https://down.example/2'), error => error.kind === 'dead-host');
  assert.equal(calls.length, 1);
});

// `request` throws instead of starting when the native queue is full. That is trouble on this side,
// not a host that failed to answer.
test('request throws synchronously: the host is not dead, the request is tried again after abortSettleMs', async () => {
  const clock = createFakeClock();
  const timers = countedTimers(clock);
  const started = [];
  let refusals = 1;
  const request = url => {
    started.push(`${url.replace('https://', '')}@${clock.now()}`);
    if (refusals-- > 0) throw new Error('download/request queue is full (8 tasks)');
    return Promise.resolve(response(200, 'ok'));
  };
  const client = createHttpClient({request, now: clock.now, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout});
  const first = outcome(client.get('https://healthy.example/1'));
  const second = outcome(client.get('https://healthy.example/2'));
  const other = outcome(client.get('https://other.example/1'));
  await clock.advance(1999);
  // nothing is started while the native side is full, on any host; nobody is failed either
  assert.deepEqual(started, ['healthy.example/1@0']);
  assert.equal(first.done || second.done || other.done, false);
  assert.deepEqual(client.deadHosts(), []);
  assert.equal(timers.live.size, 1); // the one wake-up
  await clock.advance(1);
  // the request that was refused goes first again, the others follow at their usual pace
  assert.deepEqual(started, ['healthy.example/1@0', 'healthy.example/1@2000', 'other.example/1@2000']);
  await clock.advance(250);
  assert.deepEqual(started.slice(3), ['healthy.example/2@2250']);
  assert.equal(first.value.text, 'ok');
  assert.equal(second.value.text, 'ok');
  assert.equal(other.value.text, 'ok');
  assert.deepEqual(client.deadHosts(), []);
  assert.equal(timers.live.size, 0);
});

test('request keeps throwing: two more tries, then kind busy without the URL; no slot and no timer is lost', async () => {
  const clock = createFakeClock();
  const timers = countedTimers(clock);
  const net = fakeRequest();
  let full = true;
  let tries = 0;
  const request = (url, options) => {
    if (full) {
      tries += 1;
      throw new Error(`download/request queue is full (8 tasks): ${url}`);
    }
    return net.request(url, options);
  };
  const client = createHttpClient({request, now: clock.now, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout});
  const first = outcome(client.get('https://a.example/secret-path?key=1'));
  const second = outcome(client.post('https://a.example/2', {body: 'x'}));
  await clock.advance(3999);
  assert.equal(tries, 2);
  assert.equal(first.done, false);
  await clock.advance(1);
  assert.equal(tries, 3); // at 0, 2000 and 4000
  assert.ok(first.error instanceof HttpError);
  assert.equal(first.error.kind, 'busy');
  assert.ok(!/a\.example|secret|key=|:\/\//.test(first.error.message), first.error.message);
  assert.notEqual(first.error.hostAnswered, true);
  assert.deepEqual(client.deadHosts(), []);
  assert.equal(second.done, false); // the next one has its own tries, after the same pause
  await clock.advance(1999);
  assert.equal(tries, 3);
  await clock.advance(1);
  assert.equal(tries, 4);

  full = false; // the native side has room again
  await clock.advance(2000);
  assert.equal(net.calls.length, 1);
  assert.equal(net.calls[0].url, 'https://a.example/2');
  net.calls[0].resolve(response(200, 'through'));
  await clock.advance(0);
  assert.equal(second.value.text, 'through');
  // every slot is still there: four at once
  for (const host of ['b', 'c', 'd', 'e', 'f']) outcome(client.get(`https://${host}.example/1`));
  await clock.advance(0);
  assert.equal(net.calls.length, 5);
  for (const call of net.calls.slice(1)) call.resolve(response());
  await clock.advance(0);
  assert.equal(net.calls.length, 6);
  net.calls[5].resolve(response());
  await clock.advance(60000);
  assert.equal(timers.live.size, 0);
  assert.ok(timers.peak <= 5, `peak ${timers.peak} timers`);
});

test('request throws synchronously while another is under way: that one is left alone', async () => {
  const clock = createFakeClock();
  const net = fakeRequest();
  let refusals = 1;
  const client = createHttpClient({
    request(url, options) {
      if (url.endsWith('/bad') && refusals-- > 0) throw new TypeError('invalid arguments');
      return net.request(url, options);
    },
    now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, abortSettleMs: 500,
  });
  const good = outcome(client.get('https://a.example/good'));
  const bad = outcome(client.get('https://b.example/bad'));
  await clock.advance(499);
  assert.equal(net.calls.length, 1); // the good one went out before the refusal and stays out
  assert.equal(net.calls[0].options.signal.aborted, false);
  net.calls[0].resolve(response(200, 'good'));
  await clock.advance(1);
  assert.equal(good.value.text, 'good');
  assert.equal(net.calls.length, 2); // tried again after abortSettleMs, here 500 ms
  net.calls[1].resolve(response(200, 'after all'));
  await clock.advance(0);
  assert.equal(bad.value.text, 'after all');
  assert.deepEqual(client.deadHosts(), []);
});

test('an oversized response is a transport error but does not mark the host dead', async () => {
  const {clock, calls, client} = setup();
  const failed = outcome(client.get('https://big.example/1', {maxBytes: 10}));
  await clock.advance(0);
  calls[0].reject(new Error('Http.request: response exceeds maxBytes'));
  await clock.advance(0);
  assert.equal(failed.error.kind, 'transport');
  assert.deepEqual(client.deadHosts(), []);
});

test('resetRun empties deadHosts', async () => {
  const {clock, calls, client} = setup();
  outcome(client.get('https://down.example/1'));
  outcome(client.get('https://hung.example/1'));
  await clock.advance(0);
  calls[0].reject(new Error('Http.request: Could not connect to server'));
  await clock.advance(15000 + 2000 + 15000); // no answer, and none when asked once more
  assert.deepEqual(client.deadHosts().sort(), ['down.example', 'hung.example']);
  client.deadHosts().push('not.kept');
  assert.equal(client.deadHosts().length, 2);

  client.resetRun();
  assert.deepEqual(client.deadHosts(), []);
  const again = outcome(client.get('https://down.example/2'));
  await clock.advance(2000);
  assert.equal(calls.length, 4);
  calls[3].resolve(response(200, 'back'));
  await clock.advance(0);
  assert.equal(again.value.text, 'back');
});

test('a late resolution or rejection after the client gave up does nothing', async () => {
  const unhandled = [];
  const onUnhandled = reason => { unhandled.push(reason); };
  process.on('unhandledRejection', onUnhandled);
  try {
    const {clock, calls, client} = setup();
    const hungA = outcome(client.get('https://a.example/1'));
    const hungB = outcome(client.get('https://b.example/1'));
    await clock.advance(5000);
    const live = outcome(client.get('https://c.example/1'));
    await clock.advance(10000);
    assert.equal(calls[0].options.signal.aborted, true);
    assert.equal(calls[1].options.signal.aborted, true);
    assert.equal(calls.length, 3);

    // the first try of each, given up on, lands late
    let textCalls = 0;
    const late = {status: 200, headers: {}, text: async () => { textCalls++; return 'late'; }};
    calls[0].resolve(late);
    const abortError = new Error('Http.request: cancelled');
    abortError.name = 'AbortError';
    calls[1].reject(abortError);
    await clock.advance(0);
    assert.equal(textCalls, 0);
    assert.equal(hungA.done, false);
    assert.equal(hungB.done, false);
    assert.equal(live.done, false);
    assert.deepEqual(client.deadHosts(), []);
    assert.equal(calls.length, 3); // c is under way: the two wait for it

    calls[2].resolve(response(200, 'mine'));
    await clock.advance(0);
    assert.equal(live.value.text, 'mine');
    assert.equal(calls.length, 4);
    assert.equal(calls[3].url, 'https://a.example/1');

    // the second try gets no answer either, and its late answer changes nothing
    await clock.advance(15000);
    assert.equal(hungA.error.kind, 'timeout');
    calls[3].resolve(late);
    await clock.advance(0);
    assert.equal(textCalls, 0);
    assert.equal(hungA.error.kind, 'timeout');
    assert.equal(hungA.value, undefined);
    assert.deepEqual(client.deadHosts(), ['a.example']);
    assert.equal(calls[4].url, 'https://b.example/1');
    calls[4].resolve(response(200, 'after all'));
    await clock.advance(0);
    assert.equal(hungB.value.text, 'after all');
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('status 404 resolves; text is the awaited res.text()', async () => {
  const {clock, calls, client} = setup();
  const result = outcome(client.get('https://a.example/missing'));
  await clock.advance(0);
  let releaseText;
  calls[0].resolve({
    status: 404,
    headers: {'content-type': 'text/html'},
    text: () => new Promise(resolve => { releaseText = resolve; }),
  });
  await clock.advance(0);
  assert.equal(result.done, false);
  releaseText('not found');
  await clock.advance(0);
  assert.deepEqual(result.value, {status: 404, headers: {'content-type': 'text/html'}, text: 'not found'});
  assert.equal(result.error, undefined);
  assert.deepEqual(client.deadHosts(), []);
});

test('a finished request leaves no timeout behind', async () => {
  const {clock, calls, client} = setup();
  const result = outcome(client.get('https://a.example/1'));
  await clock.advance(0);
  const signal = calls[0].options.signal;
  calls[0].resolve(response(200, 'ok'));
  await clock.advance(60000);
  assert.equal(result.value.text, 'ok');
  assert.equal(signal.aborted, false);
  assert.deepEqual(client.deadHosts(), []);
});

test('the timeout also covers a text() that never settles', async () => {
  const {clock, calls, client} = setup({maxInFlight: 1, timeoutMs: 10000});
  const result = outcome(client.get('https://a.example/1'));
  outcome(client.get('https://b.example/1'));
  await clock.advance(4000);
  calls[0].resolve({status: 200, headers: {}, text: () => new Promise(() => {})});
  await clock.advance(5999);
  assert.equal(result.done, false);
  await clock.advance(1);
  assert.equal(result.error.kind, 'timeout');
  // The request itself had settled: its slot is free at once, nothing to wait for before the next one.
  assert.equal(calls.length, 2);
});

test('a failing text() is a transport error', async () => {
  const {clock, calls, client} = setup();
  const result = outcome(client.get('https://a.example/1'));
  await clock.advance(0);
  calls[0].resolve({status: 200, headers: {}, text: async () => { throw new Error('bad body'); }});
  await clock.advance(0);
  assert.equal(result.error.kind, 'transport');
});

test('get and post pass method, headers, body and maxBytes to request', async () => {
  const {clock, calls, client} = setup();
  outcome(client.get('https://a.example/1'));
  outcome(client.get('https://b.example/1', {headers: {accept: 'application/json'}, maxBytes: 2048}));
  outcome(client.post('https://c.example/1', {headers: {'content-type': 'application/json'}, body: '{"a":1}', maxBytes: 4096}));
  await clock.advance(0);
  calls[0].resolve(response());
  await clock.advance(0);
  calls[1].resolve(response());
  await clock.advance(0);
  assert.equal(calls.length, 3);

  const {signal: s0, ...plain} = calls[0].options;
  assert.deepEqual(plain, {method: 'GET'});
  assert.equal(typeof s0.addEventListener, 'function');
  assert.equal(typeof s0.removeEventListener, 'function');

  const {signal: s1, ...get} = calls[1].options;
  assert.deepEqual(get, {method: 'GET', headers: {accept: 'application/json'}, maxBytes: 2048});

  const {signal: s2, ...post} = calls[2].options;
  assert.deepEqual(post, {method: 'POST', headers: {'content-type': 'application/json'}, body: '{"a":1}', maxBytes: 4096});
  assert.notEqual(s1, s2);
});

test('timeoutMs, hostStartGapMs, maxPerHost and maxInFlight can be overridden', async () => {
  const {clock, calls, client} = setup({timeoutMs: 300, hostStartGapMs: 50, maxPerHost: 3, maxInFlight: 3});
  const onA = [1, 2, 3, 4].map(n => outcome(client.get(`https://a.example/${n}`)));
  outcome(client.get('https://b.example/1'));
  const urls = () => calls.map(call => call.url.replace('https://', ''));
  await clock.advance(49);
  assert.deepEqual(urls(), ['a.example/1', 'b.example/1']);
  await clock.advance(1);
  assert.deepEqual(urls(), ['a.example/1', 'b.example/1', 'a.example/2']);
  await clock.advance(100); // three in all: the limit, although host a could take one more
  assert.equal(calls.length, 3);
  calls[0].resolve(response());
  await clock.advance(0);
  assert.equal(calls[3].url, 'https://a.example/3');
  calls[1].resolve(response());
  await clock.advance(49); // a slot is free, the start gap of host a is not over
  assert.equal(calls.length, 4);
  await clock.advance(1);
  assert.equal(calls[4].url, 'https://a.example/4'); // the third request under way on host a
  assert.equal(clock.now(), 200);
  await clock.advance(149);
  assert.equal(calls[2].options.signal.aborted, false);
  await clock.advance(1); // a/2 started at 50
  assert.equal(calls[2].options.signal.aborted, true);
  assert.equal(onA[1].done, false); // given up on for the first time: it is asked again
  assert.equal(client.isSerial(), true);
});

test('a request may carry its own timeoutMs, which overrides the client default for that request only', async () => {
  const {clock, calls, client} = setup({maxInFlight: 1});
  const slow = outcome(client.get('https://catalog.example/big.json', {maxBytes: 4096, timeoutMs: 30000}));
  await clock.advance(0);
  assert.equal(calls.length, 1);
  // The option is for the client: it is not passed on to request.
  const {signal, ...options} = calls[0].options;
  assert.deepEqual(options, {method: 'GET', maxBytes: 4096});
  await clock.advance(15000);
  assert.equal(slow.done, false, 'the 15 s default does not apply');
  assert.equal(signal.aborted, false);
  await clock.advance(14999);
  assert.equal(slow.done, false);
  await clock.advance(1);
  assert.equal(slow.error.kind, 'timeout');
  assert.equal(slow.error.message, 'no answer from catalog.example in 30000 ms');
  assert.equal(signal.aborted, true);
  assert.deepEqual(client.deadHosts(), ['catalog.example']);

  // The next request, without the option, is back on the default.
  const next = outcome(client.get('https://other.example/1'));
  await clock.advance(2000);
  assert.equal(calls.length, 2);
  await clock.advance(14999);
  assert.equal(next.done, false);
  await clock.advance(1);
  assert.equal(next.error.kind, 'timeout');
  assert.equal(next.error.message, 'no answer from other.example in 15000 ms');
});

test('post takes timeoutMs too, and a shorter one than the default gives up sooner', async () => {
  const {clock, calls, client} = setup({maxInFlight: 1});
  const quick = outcome(client.post('https://a.example/1', {body: '{}', timeoutMs: 500}));
  await clock.advance(0);
  const {signal, ...options} = calls[0].options;
  assert.deepEqual(options, {method: 'POST', body: '{}'});
  await clock.advance(499);
  assert.equal(quick.done, false);
  await clock.advance(1);
  assert.equal(quick.error.kind, 'timeout');
  assert.equal(signal.aborted, true);
});

test('a timeoutMs that is not a positive number falls back to the client default', async () => {
  for (const timeoutMs of [0, -5, NaN, Infinity, '30000', null, undefined, {}]) {
    const {clock, calls, client} = setup({timeoutMs: 300, maxInFlight: 1});
    const hung = outcome(client.get('https://a.example/1', {timeoutMs}));
    await clock.advance(299);
    assert.equal(calls.length, 1);
    assert.equal(hung.done, false, String(timeoutMs));
    await clock.advance(1);
    assert.equal(hung.error.kind, 'timeout', String(timeoutMs));
  }
});

// ---------------------------------------------------------------- several at once: give-up, dead host, slow-down

test('a host dies with one request in flight and others queued: the queued ones are skipped, the one in flight ends by itself', async () => {
  const {clock, calls, client} = setup();
  const first = outcome(client.get('https://down.example/1'));
  const second = outcome(client.get('https://down.example/2'));
  const queued = [3, 4, 5].map(n => outcome(client.get(`https://down.example/${n}`)));
  const other = outcome(client.get('https://ok.example/1'));
  await clock.advance(250);
  assert.deepEqual(calls.map(call => call.url), ['https://down.example/1', 'https://ok.example/1', 'https://down.example/2']);

  calls[0].reject(new Error('Http.request: Could not connect to server'));
  await clock.advance(0);
  assert.equal(first.error.kind, 'transport');
  for (const result of queued) assert.equal(result.error.kind, 'dead-host');
  assert.deepEqual(client.deadHosts(), ['down.example']);
  assert.equal(second.done, false); // under way: nobody cancels it
  assert.equal(calls[2].options.signal.aborted, false);
  await assert.rejects(client.get('https://down.example/6'), error => error.kind === 'dead-host');
  assert.equal(calls.length, 3);

  calls[2].resolve(response(200, 'answered after all'));
  calls[1].resolve(response(200, 'ok'));
  await clock.advance(0);
  assert.equal(second.value.text, 'answered after all');
  assert.equal(other.value.text, 'ok');
  assert.deepEqual(client.deadHosts(), ['down.example']); // one answer does not bring the host back in this run
  await assert.rejects(client.get('https://down.example/7'), error => error.kind === 'dead-host');
});

test('slowDown: the host gets one request at a time, 1000 ms after the previous one ended; other hosts keep their pace', async () => {
  const {clock, calls, client} = setup();
  const urls = () => calls.map(call => call.url.replace('https://', ''));
  outcome(client.get('https://busy.example/1'));
  await clock.advance(0);
  calls[0].resolve(response(429, 'slow down'));
  await clock.advance(100);
  client.slowDown('busy.example');
  for (let i = 2; i <= 4; i++) outcome(client.get(`https://busy.example/${i}`));
  outcome(client.get('https://quick.example/1'));
  outcome(client.get('https://quick.example/2'));
  await clock.advance(0);
  assert.deepEqual(urls(), ['busy.example/1', 'quick.example/1']);
  await clock.advance(250);
  assert.deepEqual(urls(), ['busy.example/1', 'quick.example/1', 'quick.example/2']);
  await clock.advance(649); // 999 ms after busy/1 ended
  assert.equal(calls.length, 3);
  await clock.advance(1);
  assert.equal(calls[3].url, 'https://busy.example/2');
  await clock.advance(5000); // one at a time: busy/3 waits for busy/2, however long that takes
  assert.equal(calls.length, 4);
  calls[3].resolve(response());
  await clock.advance(999);
  assert.equal(calls.length, 4);
  await clock.advance(1);
  assert.equal(calls[4].url, 'https://busy.example/3');
  calls[4].reject(new Error('Http.request: response exceeds maxBytes')); // an end is an end
  await clock.advance(999);
  assert.equal(calls.length, 5);
  await clock.advance(1);
  assert.equal(calls[5].url, 'https://busy.example/4');
});

test('slowDown takes a URL as well, waits for requests under way, and resetRun undoes it', async () => {
  const {clock, calls, client} = setup({slowGapMs: 400});
  for (let i = 1; i <= 5; i++) outcome(client.get(`https://busy.example/${i}`));
  await clock.advance(250);
  assert.equal(calls.length, 2);
  client.slowDown('https://Busy.example/anything?x=1');
  calls[0].resolve(response());
  await clock.advance(5000);
  assert.equal(calls.length, 2); // one of the two that had started is still under way
  calls[1].resolve(response());
  await clock.advance(399);
  assert.equal(calls.length, 2);
  await clock.advance(1);
  assert.equal(calls.length, 3);

  client.resetRun(); // a new run: full speed again, and no gap left over from the old one
  await clock.advance(0);
  assert.equal(calls.length, 4);
  await clock.advance(5000);
  assert.equal(calls.length, 4); // two under way: the host's ordinary limit
  calls[2].resolve(response());
  await clock.advance(0);
  assert.equal(calls.length, 5);
});

test('get, post, resetRun, deadHosts, slowDown, slowedHosts, isSerial, pace and stats are the whole client', () => {
  const {client} = setup();
  assert.deepEqual(Object.keys(client).sort(), ['deadHosts', 'get', 'isSerial', 'pace', 'post', 'resetRun', 'slowDown', 'slowedHosts', 'stats']);
});

test('stats: requests, most at once, time with something under way, summed latency, and per host count, average, longest and timeouts', async () => {
  const clock = createFakeClock(5000);
  const latency = {'a.example': 1000, 'b.example': 400, 'hung.example': null};
  const net = autoNet(clock, url => latency[hostOf(url)]);
  const client = createHttpClient({request: net.request, now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout});
  const empty = {peakInFlight: 0, requests: 0, busyMs: 0, sumLatencyMs: 0, hosts: {}};
  assert.deepEqual(client.stats(), empty);

  // a/1 and b/1 at 0, a/2 at 250, a/3 when a/1 has ended at 1000: something is under way until 2000
  for (const path of ['a.example/1?token=secret', 'a.example/2', 'a.example/3', 'b.example/1']) outcome(client.get(`https://${path}`));
  await clock.advance(300);
  assert.deepEqual(client.stats(), {peakInFlight: 3, requests: 3, busyMs: 300, sumLatencyMs: 0, hosts: {}});
  await clock.advance(200);
  assert.deepEqual(client.stats(), {peakInFlight: 3, requests: 3, busyMs: 500, sumLatencyMs: 400, hosts: {'b.example': {n: 1, avgMs: 400, maxMs: 400, timeouts: 0}}});
  await clock.advance(4500); // idle from 2000 on
  const first = {
    peakInFlight: 3, requests: 4, busyMs: 2000, sumLatencyMs: 3400,
    hosts: {'b.example': {n: 1, avgMs: 400, maxMs: 400, timeouts: 0}, 'a.example': {n: 3, avgMs: 1000, maxMs: 1000, timeouts: 0}},
  };
  assert.deepEqual(client.stats(), first);
  assert.ok(first.sumLatencyMs / first.busyMs > 1.5); // requests overlapped

  latency['b.example'] = 701;
  outcome(client.get('https://b.example/2'));
  await clock.advance(1000);
  assert.deepEqual(client.stats().hosts['b.example'], {n: 2, avgMs: 551, maxMs: 701, timeouts: 0}); // 550.5 rounded
  assert.equal(client.stats().busyMs, 2701);
  assert.equal(client.stats().sumLatencyMs, 4101);

  // a request the client gives up on counts with the time it was waited for, each time it is sent
  outcome(client.get('https://hung.example/1'));
  await clock.advance(60000);
  const stats = client.stats();
  assert.deepEqual(stats.hosts['hung.example'], {n: 2, avgMs: 15000, maxMs: 15000, timeouts: 2});
  assert.equal(stats.requests, 7);
  assert.equal(stats.sumLatencyMs, 34101);
  assert.equal(stats.busyMs, 32701);
  assert.equal(stats.peakInFlight, 3);
  // host names only, and a copy
  assert.ok(!/secret|token|https|\/1/.test(JSON.stringify(stats)), JSON.stringify(stats));
  stats.hosts['a.example'].n = 99;
  stats.requests = 99;
  assert.equal(client.stats().hosts['a.example'].n, 3);

  client.resetRun();
  assert.deepEqual(client.stats(), empty);
});

test('stats: one request after the other gives summed latency equal to the busy time; a host named __proto__ is a host like any other', async () => {
  const clock = createFakeClock();
  const net = serialNet(clock, () => 1000);
  const client = createHttpClient({request: net.request, now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, maxInFlight: 1});
  for (const host of ['a.example', 'b.example', '__proto__', 'c.example']) outcome(client.get(`https://${host}/1`));
  await clock.advance(10000);
  const stats = client.stats();
  assert.equal(stats.requests, 4);
  assert.equal(stats.peakInFlight, 1);
  assert.equal(stats.busyMs, 4000);
  assert.equal(stats.sumLatencyMs, 4000);
  assert.deepEqual(Object.keys(stats.hosts), ['a.example', 'b.example', '__proto__', 'c.example']);
  assert.deepEqual(JSON.parse(JSON.stringify(stats)).hosts['c.example'], {n: 1, avgMs: 1000, maxMs: 1000, timeouts: 0});
  assert.equal(Object.getPrototypeOf(stats.hosts), Object.prototype);
});

test('slowedHosts lists the hosts slowed in this run, each once, in the order it happened', async () => {
  const {clock, calls, client} = setup();
  assert.deepEqual(client.slowedHosts(), []);
  outcome(client.get('https://B.example/1'));
  outcome(client.get('https://c.example/1'));
  client.slowDown('https://a.example/x');
  await clock.advance(0);
  calls[0].resolve(response(503, ''));
  calls[1].resolve(response(200, ''));
  await clock.advance(0);
  client.slowDown('a.example');
  client.slowDown('b.example');
  assert.deepEqual(client.slowedHosts(), ['a.example', 'b.example']);
  client.slowedHosts().push('not.kept');
  assert.equal(client.slowedHosts().length, 2);
  client.resetRun();
  assert.deepEqual(client.slowedHosts(), []);
});

test('an answer with status 429 or 503 slows its host down by itself, whoever asked', async () => {
  for (const status of [429, 503]) {
    const {clock, calls, client} = setup();
    const first = outcome(client.get('https://cdn.example/a'));
    outcome(client.get('https://cdn.example/b'));
    outcome(client.get('https://cdn.example/c'));
    outcome(client.get('https://other.example/1'));
    outcome(client.get('https://other.example/2'));
    await clock.advance(100);
    calls[0].resolve(response(status, 'slow down'));
    await clock.advance(0);
    assert.equal(first.value.status, status); // the caller still gets the answer as it is
    assert.deepEqual(client.deadHosts(), []);
    await clock.advance(999); // 250 ms after the first start would have been the ordinary pace
    assert.deepEqual(calls.map(call => call.url.replace('https://', '')), ['cdn.example/a', 'other.example/1', 'other.example/2']);
    await clock.advance(1);
    assert.equal(calls[3].url, 'https://cdn.example/b');
    await clock.advance(3000);
    assert.equal(calls.length, 4); // one at a time
    calls[3].resolve(response(200, 'b'));
    await clock.advance(1000);
    assert.equal(calls[4].url, 'https://cdn.example/c');

    client.resetRun();
    outcome(client.get('https://cdn.example/d'));
    await clock.advance(0);
    assert.equal(calls.length, 6, `${status}: a new run starts at full speed`);
  }
  // other refusals are the caller's business
  for (const status of [200, 304, 403, 404, 500, 502]) {
    const {clock, calls, client} = setup();
    outcome(client.get('https://cdn.example/a'));
    outcome(client.get('https://cdn.example/b'));
    await clock.advance(0);
    calls[0].resolve(response(status, ''));
    await clock.advance(250);
    assert.equal(calls.length, 2, String(status));
  }
});

test('pace: the host gets one request at a time and at least gapMs between two starts, in every run; other hosts keep their pace', async () => {
  const {clock, calls, client} = setup();
  client.pace('https://Site.example/category/x/', 1000);
  const starts = [];
  const seen = () => {
    for (let i = starts.length; i < calls.length; i++) starts.push(`${calls[i].url.replace('https://', '')}@${clock.now()}`);
    return starts;
  };
  for (let i = 1; i <= 4; i++) outcome(client.get(`https://site.example/${i}`));
  outcome(client.get('https://other.example/1'));
  outcome(client.get('https://other.example/2'));
  await clock.advance(0);
  assert.deepEqual(seen(), ['site.example/1@0', 'other.example/1@0']);
  await clock.advance(250);
  assert.deepEqual(seen().slice(2), ['other.example/2@250']);
  await clock.advance(5000);
  assert.equal(calls.length, 3); // one at a time, however long the first takes
  calls[0].resolve(response());
  await clock.advance(0);
  assert.deepEqual(seen().slice(3), ['site.example/2@5250']); // more than a second after the first start: at once
  calls[3].resolve(response());
  await clock.advance(999);
  assert.equal(calls.length, 4); // answered at once, but two starts are a second apart
  await clock.advance(1);
  assert.deepEqual(seen().slice(4), ['site.example/3@6250']);
  assert.deepEqual(client.slowedHosts(), []); // a pace is not a "slow down" from the host

  // a "slow down" answer on top of it: also a second after the answer
  await clock.advance(1500);
  calls[4].resolve(response(429, ''));
  await clock.advance(999);
  assert.equal(calls.length, 5);
  await clock.advance(1);
  assert.deepEqual(seen().slice(5), ['site.example/4@8750']);
  calls[5].resolve(response());
  await clock.advance(0);

  // the next run: still one at a time, and still a second after the last start of the run before
  client.resetRun();
  outcome(client.get('https://site.example/5'));
  outcome(client.get('https://site.example/6'));
  await clock.advance(999);
  assert.equal(calls.length, 6);
  await clock.advance(1);
  assert.deepEqual(seen().slice(6), ['site.example/5@9750']);
  calls[6].resolve(response());
  await clock.advance(1000);
  assert.deepEqual(seen().slice(7), ['site.example/6@10750']);

  // taken back: the ordinary limits again
  calls[7].resolve(response());
  client.pace('site.example', 0);
  outcome(client.get('https://site.example/7'));
  outcome(client.get('https://site.example/8'));
  await clock.advance(250);
  assert.deepEqual(seen().slice(8), ['site.example/7@11000']);
  await clock.advance(250);
  assert.deepEqual(seen().slice(9), ['site.example/8@11250']); // two under way, 250 ms apart
});

// ---------------------------------------------------------------- redirects

test('followRedirects: only "do not follow" is passed on, as the boolean Http.request reads; the answer says where it came from', async () => {
  const {clock, calls, client} = setup();
  const kept = outcome(client.get('https://a.example/1', {headers: {}, maxBytes: 100, followRedirects: false}));
  const posted = outcome(client.post('https://b.example/1', {body: 'x', followRedirects: false}));
  const usual = outcome(client.get('https://c.example/1', {followRedirects: true}));
  const odd = outcome(client.get('https://d.example/1', {followRedirects: 'no'}));
  await clock.advance(0);
  const sent = calls.map(call => {
    const {signal, ...options} = call.options;
    return options;
  });
  assert.deepEqual(sent, [
    {method: 'GET', headers: {}, maxBytes: 100, followRedirects: false},
    {method: 'POST', body: 'x', followRedirects: false},
    {method: 'GET'}, // the native default (follow) is left alone
    {method: 'GET'}, // anything but false is not passed: the native layer refuses a non-boolean
  ]);

  // the 3xx comes back as an answer, with the address it came from when the native layer states it
  calls[0].resolve({status: 301, headers: {location: 'https://elsewhere.example/x'}, url: 'https://a.example/1', text: async () => ''});
  calls[2].resolve(response(200, 'body'));
  calls[3].resolve({status: 200, headers: {}, url: '', text: async () => 'body'});
  await clock.advance(0);
  assert.deepEqual(kept.value, {status: 301, headers: {location: 'https://elsewhere.example/x'}, text: '', url: 'https://a.example/1'});
  assert.deepEqual(usual.value, {status: 200, headers: {}, text: 'body'});
  assert.deepEqual(odd.value, {status: 200, headers: {}, text: 'body'});
  assert.equal(posted.done, false);
});

// ---------------------------------------------------------------- pace: one at a time in the native layer too

test('pace: a request given up on keeps the paced host\'s slot until it has left the native layer, not just for the usual two seconds', async () => {
  // Reviewer's case: after a give-up the slot was freed two seconds later while the native
  // request could still be running, so the paced host had two requests under way.
  const {clock, calls, client} = setup();
  client.pace('site.example', 1000);
  const first = outcome(client.get('https://site.example/1'));
  const second = outcome(client.get('https://site.example/2'));
  outcome(client.get('https://other.example/1'));
  await clock.advance(0);
  assert.deepEqual(calls.map(call => call.url), ['https://site.example/1', 'https://other.example/1']);
  calls[1].resolve(response());
  await clock.advance(15000); // no answer: given up, to be asked once more
  assert.equal(calls[0].options.signal.aborted, true);
  await clock.advance(5000); // far beyond the two seconds any other host waits
  assert.equal(calls.length, 2, 'the aborted request is still in the native layer: nothing else goes to the host');
  calls[0].reject(new Error('Http.request: cancelled')); // now it has left
  await clock.advance(0);
  assert.deepEqual(calls.slice(2).map(call => call.url), ['https://site.example/1']);
  calls[2].resolve(response(200, 'late'));
  await clock.advance(1000);
  assert.equal(first.value.text, 'late');
  assert.deepEqual(calls.slice(3).map(call => call.url), ['https://site.example/2']);
  calls[3].resolve(response());
  await clock.advance(0);
  assert.equal(second.done, true);
  assert.deepEqual(client.deadHosts(), []);
});

test('pace: a give-up that never leaves the native layer frees the paced host after pacedSettleMs; other hosts wait two seconds as before', async () => {
  const {clock, calls, client} = setup();
  client.pace('site.example', 1000);
  outcome(client.get('https://site.example/1'));
  outcome(client.get('https://plain.example/1'));
  await clock.advance(15000); // both given up; neither ever lands
  assert.equal(calls.length, 2);
  await clock.advance(2000);
  assert.deepEqual(calls.slice(2).map(call => call.url), ['https://plain.example/1'], 'an ordinary host: the usual wait');
  calls[2].resolve(response());
  await clock.advance(27999);
  assert.equal(calls.length, 3, 'the paced host still waits for its request to land');
  await clock.advance(1);
  assert.deepEqual(calls.slice(3).map(call => call.url), ['https://site.example/1'], '30 s after the give-up at the latest');

  // the bound can be set
  const short = setup({pacedSettleMs: 5000});
  short.client.pace('site.example', 1000);
  outcome(short.client.get('https://site.example/1'));
  await short.clock.advance(15000 + 4999);
  assert.equal(short.calls.length, 1);
  await short.clock.advance(1);
  assert.equal(short.calls.length, 2);
});
