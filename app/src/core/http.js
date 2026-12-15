// SPDX-License-Identifier: GPL-3.0-or-later
// HTTP client over an injected `request` (Http.request on the console).
// The native layer runs MAX_IN_FLIGHT requests at a time, throws when more than 8 wait, and a
// blocked host can hang for close to a minute. So callers queue here, one queue per host: at most
// maxInFlight requests under way over all hosts and maxPerHost on one host, hostStartGapMs between
// two starts on one host, a give-up timer with abort, and a host that failed once is skipped for
// the rest of the run. When a slot is free the oldest waiting request of a host that may start
// goes first, so a host that has to wait holds nobody else up. A request the client gave up on
// keeps its slot until it has left the native layer (or abortSettleMs have passed). A host that
// asks to slow down (an answer with status 429 or 503, or slowDown) gets one request at a time,
// slowGapMs after the previous one ended. When `request` throws instead of starting (the native
// queue is full), nothing is started for abortSettleMs and that request is tried again: the host
// had no part in it.
//
// A host can be given other limits for the run (limitHost): one of the classes in HOST_CLASSES,
// named by the adapter that asks it (its hostClass), so the numbers live here and not with the
// sites. A CDN takes many requests at once and close together, a site that answers from a
// database a few; every other host keeps maxPerHost and hostStartGapMs. A class holds only for the
// hosts on its own list (the exact name): a source whose address was changed to another site gets
// the ordinary limits there, and so does every other source on that site. A host that is slowed or
// has a pace of its own keeps that, whatever its class.
//
// The native layer may work off what it is given one request at a time, whatever it was built to
// do: then a request waits behind the others and gets no answer in time through no fault of its
// host. So the first request without an answer while several may be under way blames nobody: the
// client goes on with one request at a time for the rest of the run (isSerial), and that request,
// like every other that was sent while several were allowed, is asked once more when its turn
// comes. Only a request that was asked twice, or sent alone, makes its host a dead one.
//
// A host can be given a pace of its own (pace): one request at a time and at least so many ms
// between two starts, in every run. That is for a source that reads a site page by page. For
// such a host "one at a time" holds in the native layer too: a request the client gave up on
// keeps the host's slot until it has really left the native layer, however long the abort takes,
// and pacedSettleMs at the most (so a lost callback cannot block the host for good). The other
// hosts get its slot among all requests back after abortSettleMs, as always.
//
// The native layer follows redirects by itself, to any host. A caller that must stay on the
// address it asked for passes followRedirects: false and gets the 3xx answer; the answer's `url`
// (when the native layer states one) is the address the answer came from.
//
// stats() counts what the run did on the wire, by host name only, to tell real overlap from a
// native layer that takes one at a time.

const SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;

/** Lowercase host name of a URL, without user info or port. The runtime has no URL class. */
export function hostOf(url) {
  let rest = String(url == null ? '' : url).replace(SCHEME, '');
  let end = rest.length;
  for (const mark of ['/', '?', '#']) {
    const at = rest.indexOf(mark);
    if (at >= 0 && at < end) end = at;
  }
  rest = rest.slice(0, end);
  rest = rest.slice(rest.lastIndexOf('@') + 1);
  if (rest[0] === '[') {
    const close = rest.indexOf(']');
    if (close >= 0) rest = rest.slice(0, close + 1);
  } else {
    const colon = rest.indexOf(':');
    if (colon >= 0) rest = rest.slice(0, colon);
  }
  return rest.toLowerCase();
}

export class HttpError extends Error {
  /** @param {'timeout' | 'transport' | 'dead-host' | 'busy'} kind 'busy': the request could not be started on this side */
  constructor(kind, message) {
    super(message);
    this.name = 'HttpError';
    this.kind = kind;
  }
}

// The runtime has no AbortController. Http.request needs only these three members.
function createAbort() {
  const listeners = [];
  const signal = {
    aborted: false,
    addEventListener(type, listener) {
      if (type === 'abort' && typeof listener === 'function' && listeners.indexOf(listener) < 0) listeners.push(listener);
    },
    removeEventListener(type, listener) {
      const at = type === 'abort' ? listeners.indexOf(listener) : -1;
      if (at >= 0) listeners.splice(at, 1);
    },
  };
  function abort() {
    if (signal.aborted) return;
    signal.aborted = true;
    for (const listener of listeners.splice(0)) {
      try { listener({type: 'abort'}); } catch {}
    }
  }
  return {signal, abort};
}

// A body over maxBytes comes from a host that answers: no reason to skip that host.
function hostAnswered(error) {
  return String(error && error.message).indexOf('exceeds maxBytes') >= 0;
}

const START_RETRIES = 2; // more tries for a request that `request` refused to start
const SLOW_DOWN_STATUS = [429, 503];

/** Requests under way at once over all hosts: as many as the native layer's pool runs. */
export const MAX_IN_FLIGHT = 8;

/**
 * Per-host limits by class: requests under way at once on the host, ms between two starts, and the
 * hosts the class holds for (lowercase, exact names; one class per host). `default` is every other
 * host (the client's maxPerHost and hostStartGapMs).
 */
export const HOST_CLASSES = Object.freeze({
  default: Object.freeze({inFlight: 2, gapMs: 250, hosts: Object.freeze([])}),
  // files served from a CDN
  cdn: Object.freeze({inFlight: 6, gapMs: 50, hosts: Object.freeze(['raw.githubusercontent.com'])}),
  // a page and a lookup per title
  'patch-history': Object.freeze({inFlight: 3, gapMs: 150, hosts: Object.freeze(['prosperopatches.com', 'orbispatches.com'])}),
});

/**
 * The limits of a class for a host (a name or a URL): the class's own when the host is on its
 * list, else the default ones (an unknown or missing class name too).
 */
export function hostLimits(name, host) {
  const known = typeof name === 'string' && Object.prototype.hasOwnProperty.call(HOST_CLASSES, name);
  return known && HOST_CLASSES[name].hosts.indexOf(hostOf(host)) >= 0 ? HOST_CLASSES[name] : HOST_CLASSES.default;
}

export function createHttpClient({
  request, now, setTimeout, clearTimeout, timeoutMs = 15000, abortSettleMs = 2000,
  maxInFlight = MAX_IN_FLIGHT, maxPerHost = HOST_CLASSES.default.inFlight, hostStartGapMs = HOST_CLASSES.default.gapMs,
  slowGapMs = 1000, pacedSettleMs = 30000,
}) {
  const hosts = new Map(); // name → {name, queue, inFlight, lastStart, lastEnd}
  const dead = new Set(); // hosts given up on in this run
  const slow = new Set(); // hosts that asked to slow down in this run
  const paced = new Map(); // host → ms between two starts, one request at a time; kept over runs
  const limited = new Map(); // host → {inFlight, gapMs} of its class, for this run
  let inFlight = 0; // requests holding a native slot, the given-up ones that have not landed included
  let width = maxInFlight; // how many may hold a slot: 1 once a request got no answer among several
  let open = 0; // requests sent and neither answered, failed nor given up on
  let busySince = 0; // when `open` last left 0
  let seen = newStats();
  let arrivals = 0;
  let wake = null; // the one timer that waits for a host's gap, or the pause, to pass
  let pumping = false;
  let pausedUntil = 0; // nothing starts before this: `request` refused to start one

  function newStats() {
    return {peak: 0, requests: 0, busyMs: 0, sumMs: 0, hosts: new Map()};
  }

  // A request goes out.
  function sent() {
    seen.requests += 1;
    if (inFlight > seen.peak) seen.peak = inFlight;
    if (open === 0) busySince = now();
    open += 1;
  }

  // A request is over for the caller after `took` ms: answered, failed or given up on.
  function over(name, took, timedOut) {
    const ms = took > 0 ? took : 0;
    let host = seen.hosts.get(name);
    if (host === undefined) {
      host = {n: 0, sumMs: 0, maxMs: 0, timeouts: 0};
      seen.hosts.set(name, host);
    }
    host.n += 1;
    host.sumMs += ms;
    if (ms > host.maxMs) host.maxMs = ms;
    if (timedOut) host.timeouts += 1;
    seen.sumMs += ms;
    open -= 1;
    if (open === 0) seen.busyMs += busyFor(now());
  }

  function busyFor(t) {
    return t > busySince ? t - busySince : 0;
  }

  // What is left of the pause. A clock that jumped back does not stretch it.
  function pauseLeft(t) {
    const left = pausedUntil - t;
    return left > 0 && left <= abortSettleMs ? left : 0;
  }

  // How long until this host may start a request: 0 for now, Infinity when one of its own
  // requests has to end first. A clock that jumped back does not stall the host.
  function waitOf(host, t) {
    const slowed = slow.has(host.name);
    const pace = paced.get(host.name);
    const own = limited.get(host.name);
    const most = slowed || pace !== undefined ? 1 : own !== undefined ? own.inFlight : maxPerHost;
    if (host.inFlight >= most) return Infinity;
    const gap = pace !== undefined ? pace : own !== undefined ? own.gapMs : hostStartGapMs;
    const sinceStart = left(host.lastStart, gap, t);
    return slowed ? Math.max(sinceStart, left(host.lastEnd, slowGapMs, t)) : sinceStart;
  }

  // What is left of a gap that began at `since`.
  function left(since, gap, t) {
    if (since === null) return 0;
    const passed = t - since;
    return passed < 0 || passed >= gap ? 0 : gap - passed;
  }

  // Starts what may start, oldest first, and sets the wake-up for the earliest gap to pass.
  // A request that ends calls this again, so only gaps and the pause need a timer.
  function pump() {
    if (pumping) return; // called from inside the loop below, which goes on anyway
    pumping = true;
    let wait = Infinity;
    while (inFlight < width) {
      const t = now();
      const pause = pauseLeft(t);
      let pick = null;
      wait = Infinity;
      for (const host of hosts.values()) {
        if (host.queue.length === 0) continue;
        const hostWait = Math.max(waitOf(host, t), pause);
        if (hostWait > 0) {
          if (hostWait < wait) wait = hostWait;
        } else if (pick === null || host.queue[0].arrival < pick.queue[0].arrival) {
          pick = host;
        }
      }
      if (pick === null) break;
      start(pick, pick.queue.shift());
    }
    pumping = false;
    if (wake !== null) clearTimeout(wake);
    wake = null;
    if (inFlight < width && wait < Infinity) {
      wake = setTimeout(() => {
        wake = null;
        pump();
      }, wait);
    }
  }

  // The host did not answer: nothing more is sent to it in this run. What is under way stays.
  function kill(host) {
    dead.add(host.name);
    for (const job of host.queue.splice(0)) job.reject(skipped(host.name));
  }

  function skipped(name) {
    return new HttpError('dead-host', `skipped ${name}: it failed earlier in this run`);
  }

  function noAnswer(job) {
    return new HttpError('timeout', `no answer from ${job.host} in ${job.timeoutMs} ms`);
  }

  // A request given up on for the first time goes back to its place in its host's queue, unless
  // the host died while the request was leaving the native layer.
  function again(host, job) {
    if (dead.has(host.name)) {
      job.reject(noAnswer(job));
      return;
    }
    let at = 0;
    while (at < host.queue.length && host.queue[at].arrival < job.arrival) at++;
    host.queue.splice(at, 0, job);
  }

  // `request` threw instead of starting the request: the native queue is full, or it did not
  // like the call. Nothing was sent and no slot is taken. The request goes back to the head of
  // its queue for another try after a pause, a few times; then it fails without blame on the host.
  function refused(host, job) {
    job.refusals += 1;
    if (job.refusals > START_RETRIES) job.reject(new HttpError('busy', 'the request could not be started'));
    else host.queue.unshift(job);
    pausedUntil = now() + abortSettleMs;
  }

  // One call to `request`. The caller's promise is settled once: response with body, failure or
  // give-up. The slot is given back once: with that, or for a give-up when the request has landed.
  function start(host, job) {
    const {signal, abort} = createAbort();
    let pending;
    try {
      pending = request(job.url, {...job.options, signal});
    } catch {
      refused(host, job);
      return;
    }
    const wide = width > 1; // sent while several may be under way
    let settled = false; // over for the caller: answered, failed or given up on
    let freed = false;
    let hostFreed = false;
    let landed = false; // `request` itself resolved or rejected
    let held = false; // given up on, still in the native layer
    let retry = false; // to be asked once more when the slot is free
    let timer = null;
    let fallback = null;
    let hostFallback = null;
    host.inFlight += 1;
    inFlight += 1;
    const sentAt = now();
    host.lastStart = sentAt;
    sent();

    // The host's own slot goes back, and with it the request may be asked once more.
    const freeHost = () => {
      if (hostFreed) return;
      hostFreed = true;
      host.inFlight -= 1;
      if (retry) again(host, job);
    };
    // The slot among all requests goes back; the host's own too, unless it is to be kept.
    const free = keepHost => {
      if (!freed) {
        freed = true;
        inFlight -= 1;
      }
      if (keepHost !== true) freeHost();
      pump();
    };
    const close = timedOut => {
      settled = true;
      clearTimeout(timer);
      host.lastEnd = now();
      over(host.name, host.lastEnd - sentAt, timedOut);
    };
    const settle = (error, value) => {
      if (settled) return false;
      close(false);
      if (error === null) {
        job.resolve(value);
      } else {
        job.reject(error);
        if (!error.hostAnswered) kill(host);
      }
      return true;
    };
    const fail = error => {
      const failure = new HttpError('transport', String((error && error.message) || error));
      failure.hostAnswered = hostAnswered(error);
      if (settle(failure)) free();
    };
    timer = setTimeout(() => {
      if (settled) return;
      close(true);
      if (wide && !job.retried) {
        // Maybe it only waited behind the others: one at a time from here on, and once more.
        job.retried = true;
        retry = true;
        width = 1;
      } else {
        job.reject(noAnswer(job));
        kill(host);
      }
      abort();
      if (landed) {
        free();
      } else {
        held = true;
        if (paced.has(host.name)) {
          // A paced host is promised one request at a time on the wire: its own slot waits for
          // the native request itself, far longer than the slot among all requests does (the
          // other hosts are not held up by it).
          fallback = setTimeout(() => free(true), abortSettleMs);
          hostFallback = setTimeout(free, Math.max(pacedSettleMs, abortSettleMs));
        } else {
          fallback = setTimeout(free, abortSettleMs);
        }
      }
    }, job.timeoutMs);

    const land = () => {
      landed = true;
      if (held) {
        clearTimeout(fallback);
        if (hostFallback !== null) clearTimeout(hostFallback);
        free();
      }
    };
    const answer = Promise.resolve(pending);
    answer.then(land, land);
    // After a give-up the late response or AbortError lands here and is dropped by `settled`.
    answer.then(async response => {
      if (settled) return;
      const text = await response.text();
      // The host asks for less: it is slowed before the slot goes to the next request.
      if (!settled && SLOW_DOWN_STATUS.indexOf(response.status) >= 0) slow.add(host.name);
      const answer = {status: response.status, headers: response.headers || {}, text};
      // The address the answer came from, when the native layer says so.
      if (typeof response.url === 'string' && response.url !== '') answer.url = response.url;
      if (settle(null, answer)) free();
    }).catch(fail);
  }

  // `wait` is a request's own give-up time (a large catalog needs longer than the default).
  function send(method, url, {headers, body, maxBytes, timeoutMs: wait, followRedirects} = {}) {
    const options = {method};
    if (headers !== undefined) options.headers = headers;
    if (body !== undefined) options.body = body;
    if (maxBytes !== undefined) options.maxBytes = maxBytes;
    // Http.request's own option (a boolean, true when left out). Only "do not follow" is passed on.
    if (followRedirects === false) options.followRedirects = false;
    return new Promise((resolve, reject) => {
      const name = hostOf(url);
      if (dead.has(name)) {
        reject(skipped(name));
        return;
      }
      let host = hosts.get(name);
      if (host === undefined) {
        host = {name, queue: [], inFlight: 0, lastStart: null, lastEnd: null};
        hosts.set(name, host);
      }
      const own = typeof wait === 'number' && wait > 0 && wait < Infinity;
      host.queue.push({arrival: arrivals++, host: name, url, options, timeoutMs: own ? wait : timeoutMs, refusals: 0, retried: false, resolve, reject});
      pump();
    });
  }

  return {
    get(url, {headers, maxBytes, timeoutMs, followRedirects} = {}) {
      return send('GET', url, {headers, maxBytes, timeoutMs, followRedirects});
    },
    post(url, {headers, body, maxBytes, timeoutMs, followRedirects} = {}) {
      return send('POST', url, {headers, body, maxBytes, timeoutMs, followRedirects});
    },
    /** Start of a refresh run: every host gets a new chance, at full speed, several at a time. */
    resetRun() {
      dead.clear();
      slow.clear();
      limited.clear();
      width = maxInFlight;
      seen = newStats();
      busySince = now();
      for (const host of hosts.values()) {
        if (!paced.has(host.name)) host.lastStart = null; // a host with a pace of its own keeps it over runs
        host.lastEnd = null;
      }
      pump();
    },
    /**
     * From now on this host (a name or a URL) gets one request at a time, with at least gapMs
     * between two starts. Stays over runs; a gapMs that is not a positive number takes it back.
     */
    pace(host, gapMs) {
      const name = hostOf(host);
      if (typeof gapMs === 'number' && gapMs > 0 && gapMs < Infinity) paced.set(name, gapMs);
      else paced.delete(name);
    },
    /**
     * For the rest of the run this host (a name or a URL) gets the limits of a class in
     * HOST_CLASSES, when it is on that class's list; otherwise nothing changes. Returns the limits
     * in force for the host now, {inFlight, gapMs} (a pace counts, a slow-down for the run does not).
     */
    limitHost(host, className) {
      const name = hostOf(host);
      const limits = hostLimits(className, name);
      if (limits !== HOST_CLASSES.default) {
        limited.set(name, {inFlight: limits.inFlight, gapMs: limits.gapMs});
        pump();
      }
      const pace = paced.get(name);
      const own = limited.get(name);
      return pace !== undefined ? {inFlight: 1, gapMs: pace}
        : own !== undefined ? {inFlight: own.inFlight, gapMs: own.gapMs} : {inFlight: maxPerHost, gapMs: hostStartGapMs};
    },
    /**
     * The limits this client works with now, for the debug record: requests at once over all
     * hosts, the limits of a host without a class, and the hosts with a class or a pace.
     */
    limits() {
      const byHost = {};
      const put = (name, value) => Object.defineProperty(byHost, name, {value, enumerable: true, writable: true, configurable: true});
      limited.forEach((value, name) => put(name, {inFlight: value.inFlight, gapMs: value.gapMs}));
      paced.forEach((gapMs, name) => put(name, {inFlight: 1, gapMs}));
      return {maxInFlight, perHost: {inFlight: maxPerHost, gapMs: hostStartGapMs}, hosts: byHost};
    },
    /** For the rest of the run this host (a name or a URL) gets one request at a time, slowGapMs apart. */
    slowDown(host) {
      slow.add(hostOf(host));
    },
    /** The hosts slowed down in this run, in the order it happened. */
    slowedHosts() {
      return [...slow];
    },
    deadHosts() {
      return [...dead];
    },
    /** true when this run fell back to one request at a time after a request got no answer. */
    isSerial() {
      return width < maxInFlight;
    },
    /**
     * What this run did so far: requests sent, the most holding a slot at once, the time with at
     * least one request waiting for its answer, the sum of the times from sending to the answer
     * (failure or give-up), and per host the requests that ended, their average and longest time
     * and how many were given up on. sumLatencyMs / busyMs near 1: no two overlapped.
     */
    stats() {
      const hostStats = {};
      seen.hosts.forEach((host, name) => {
        // defineProperty: a host may be named like a member of Object.prototype
        Object.defineProperty(hostStats, name, {
          value: {n: host.n, avgMs: Math.round(host.sumMs / host.n), maxMs: host.maxMs, timeouts: host.timeouts},
          enumerable: true, writable: true, configurable: true,
        });
      });
      return {
        peakInFlight: seen.peak,
        requests: seen.requests,
        busyMs: seen.busyMs + (open > 0 ? busyFor(now()) : 0),
        sumLatencyMs: seen.sumMs,
        hosts: hostStats,
      };
    },
  };
}
