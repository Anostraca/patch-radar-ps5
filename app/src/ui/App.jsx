// SPDX-License-Identifier: GPL-3.0-or-later
// The one screen of Patch Radar: installed games on the left, what the sources list for the
// focused game on the right. It compares versions and shows the result; it downloads and installs
// nothing.
//
// Everything runs on the render thread. The first frame is drawn before the installed scan, the
// list is drawn from the cached state as soon as the scan is done, and source checks run in the
// background (a few requests at a time, see core/http.js), updating the rows as answers arrive.
import {memo, useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {View, Text, Image, FocusScope, FileSystem, Http, DeviceInfo, BackHandler, Controller, useController, useFocus} from '@ps5-react/core';
import background from '../../assets/background.png';
import mark from '../../assets/mark.png';
import {createScan, scanInstalled, scanTitle} from '../core/scan.js';
import {createHttpClient} from '../core/http.js';
import {createStore, emptyState} from '../core/store.js';
import {computeGame} from '../core/status.js';
import {createRefresher, planJobs, countMainJobs} from '../core/refresh.js';
import {adapters} from '../core/sources/index.js';
import {
  FILTERS, FILTER_LABELS, buildRows, summary, stepFilter, toggleHidden, toggleSource, buildDebug, createGameCache, EXIT_CLOSED, exitDialogStep,
  progressFraction, ANY_FORMAT, formatOptions, formatWindow, stepFormat, isDpadStep, mergeScan, replaceTitle, focusAfter, progressLabel, queueRefresh,
} from './model.js';
import {clip, displayName, firmwareText, clockText, localOffsetMinutes, msToNextMinute} from './format.js';
import {GameList} from './GameList.jsx';
import {GameDetail} from './GameDetail.jsx';
import {SourcesScreen} from './SourcesScreen.jsx';
import {Hint} from './Hint.jsx';
import {version} from '../../app.json';
import {startMusic, stopMusic, setMusicEnabled, isMusicPlaying} from './music.js';

// The button shown for the sources screen. OPTIONS is bound too, but whether the host passes it to
// the app is not confirmed on hardware; change this label once it is.
export const SOURCES_BUTTON = 'R2';

const OWN_TITLE_ID = 'PPSA99562';
const SCAN_DELAY_MS = 500; // lets "Reading installed games..." reach the screen before the scan blocks the thread
const FIRST_REFRESH_DELAY_MS = 300; // lets the cached list reach the screen before the first request
// Reading the installed games again before a refresh: this much of it per timer turn, then the
// screen gets its frame. A file takes what the console's disk takes, so the share is in time.
const SCAN_SLICE_MS = 6;
const DEBUG_NAME = 'debug';
const MESSAGE_BYTES = 200;

const SCAN_FAILED_TEXT = 'Cannot read installed games: no file access. The jailbreak may not be running, or this version may not support your firmware.';
const NO_GAMES_TEXT = 'No installed games found.';

// Labels are in the numeral face, in capitals with wide spacing; only a count carries a colour.
const head = 'font-num text-row text-dim tracking-[0.08em]';
const hint = 'font-num text-label text-dim tracking-[0.12em]'; // as in Hint.jsx: a class string cannot be imported

// Lists of buttons for a hint: the same objects on every render.
const FILTER_BUTTONS = ['l1', 'r1'];
const CLOSE_BUTTONS = ['circle', SOURCES_BUTTON];

const messageOf = error => String((error && error.message) || error);

// The active tab is in the accent over a bar of it, the others grey.
function Tab({label, active}) {
  return (
    <View className="h-[30px] justify-between">
      <View className="h-[3px]" />
      <Text className={active ? 'font-num text-table text-neon tracking-[0.14em]' : 'font-num text-table text-dim tracking-[0.14em]'}>{label}</Text>
      <View className={active ? 'h-[3px] bg-neon' : 'h-[3px]'} />
    </View>
  );
}

// A count in its colour ('update' | 'warn' | 'plain', else grey) and what it counts in grey.
function Count({n, word, tone}) {
  return (
    <View className="flex-row items-center gap-2">
      <Text className={tone === 'update' ? 'font-num text-row text-neon tracking-[0.08em]'
        : tone === 'warn' ? 'font-num text-row text-warn tracking-[0.08em]'
          : tone === 'plain' ? 'font-num text-row text-fg tracking-[0.08em]'
            : head}>{String(n)}</Text>
      <Text className={head}>{word}</Text>
    </View>
  );
}

// The two small angles that mark a panel's top left and bottom right corner.
function Corners() {
  return (
    <>
      <View className="absolute left-0 top-0 size-[14px] border-l-2 border-t-2 border-neon" />
      <View className="absolute right-0 bottom-0 size-[14px] border-r-2 border-b-2 border-neon" />
    </>
  );
}

// Shown in place of the two panes while there is no list. Focusable, so the buttons keep working.
function Notice({text}) {
  return (
    <View focusable autoFocus className="h-[56px] justify-center px-[22px] border border-neon/25 bg-panel/80 focused:border-neon">
      <Text className="font-inter text-row text-fg truncate">{text}</Text>
    </View>
  );
}

// How far a refresh run is, in the gap between the header and the tabs: over the content's whole
// width and outside the layout, so nothing moves when it comes and goes. `fraction` is 0 to 1, or
// null between runs. On its own so that a finished job redraws this and the count beside the
// totals, not the panes.
const RefreshBar = memo(function RefreshBar({fraction}) {
  if (fraction === null) return null;
  return (
    <View className="absolute left-[44px] right-[44px] top-[86px] h-[4px] bg-neon/15">
      <View className="h-[4px] bg-neon" style={{width: `${Math.round(fraction * 1000) / 10}%`}} />
    </View>
  );
});

// The console's version, and under it the date and time when the host tells its time zone
// (`clock` is null when it does not: then the box has the header's height to itself).
const Corner = memo(function Corner({firmware, clock}) {
  return (
    <View className="h-[48px] items-end justify-center gap-[2px]">
      <View className={clock !== null ? 'h-[30px] px-[14px] justify-center border border-neon' : 'h-[36px] px-[14px] justify-center border border-neon'}>
        <Text className="font-head text-row text-fg tracking-[0.1em]">{firmware ? `FW ${firmware}` : 'FW ?'}</Text>
      </View>
      {clock !== null ? <Text className="font-num text-label text-dim tracking-[0.08em]">{clock}</Text> : null}
    </View>
  );
});

// One value of the format filter. Smaller than a status tab: the status is the first filter.
function Chip({label, active}) {
  return (
    <View className="h-[18px] justify-center">
      <Text className={active ? 'font-num text-label text-neon tracking-[0.12em]' : 'font-num text-label text-dim tracking-[0.12em]'}>{label}</Text>
      {active ? <View className="absolute left-0 right-0 bottom-0 h-[2px] bg-neon" /> : null}
    </View>
  );
}

// The format filter, a slim row under the status tabs: `ANY` and the formats store entries are
// listed in, the chosen one marked like the active tab. The directional pad's left and right step
// through them and stop at the ends. The row is there also when ANY is all there is; values that
// do not fit are counted at the side they are on (see formatWindow).
const FormatRow = memo(function FormatRow({options, value}) {
  const {chips, before, after} = formatWindow(options, value);
  return (
    <View className="h-[18px] flex-row items-center justify-between">
      <View className="flex-row items-center gap-[22px]">
        <Text className="w-[64px] font-num text-label text-dim/60 tracking-[0.12em]">FORMAT</Text>
        {before > 0 ? <Text className="font-num text-label text-dim/60 tracking-[0.12em]">{`+${before}`}</Text> : null}
        {chips.map(name => <Chip key={name} label={name} active={name === value} />)}
        {after > 0 ? <Text className="font-num text-label text-dim/60 tracking-[0.12em]">{`+${after}`}</Text> : null}
      </View>
      <Hint button="dpad-lr" label="FORMAT" />
    </View>
  );
});

const exitButton = 'w-[170px] h-[46px] items-center justify-center border border-neon/25 focused:border-neon focused:bg-neon/15';

// Asks before Circle leaves the app, over the dimmed main screen. STAY has the focus; `onPress`
// gets 'stay', 'exit' or 'circle'. While it is up no button reaches the main screen (`onAction`
// sees their names), and when it goes the list has the focus where it was.
function ExitDialog({onPress, onAction}) {
  const back = () => {
    onPress('circle');
    return true;
  };
  const action = name => {
    onAction(name);
    return true;
  };
  return (
    <FocusScope trap autoFocus onBack={back} onAction={action}>
      <View className="absolute inset-0 items-center justify-center bg-ink/60">
        <View className="px-[44px] py-[30px] gap-[24px] items-center border border-neon bg-ink">
          <Text className="font-head text-title text-fg tracking-[0.2em]">EXIT PATCH RADAR?</Text>
          <View className="flex-row gap-6">
            <View focusable autoFocus onPress={() => onPress('stay')} className={exitButton}>
              <Text className="font-head text-row text-fg tracking-[0.1em]">STAY</Text>
            </View>
            <View focusable onPress={() => onPress('exit')} className={exitButton}>
              <Text className="font-head text-row text-fg tracking-[0.1em]">EXIT</Text>
            </View>
          </View>
          <View className="flex-row items-center gap-[10px]">
            <Hint button="cross" label="SELECT" />
            <Text className={hint}>·</Text>
            <Hint button="circle" label="STAY" />
          </View>
          <Corners />
        </View>
      </View>
    </FocusScope>
  );
}

export function App() {
  // What the timers and button handlers read and write. React state below mirrors the parts that
  // are drawn; handlers never wait for a render to see the current value.
  const liveRef = useRef(null);
  if (liveRef.current === null) {
    liveRef.current = {
      phase: 'starting', store: null, refresher: null,
      titles: [], sources: [], state: emptyState(), config: {firmware: null, hidden: [], music: true},
      firmwareRaw: null, firmwareUsed: null, utcOffset: null, scanErrors: [], scanDebug: undefined,
      focusedId: null, sourcesOpen: false, exit: EXIT_CLOSED, actionsSeen: [], lastRun: null, http: null, mainDoneAt: null,
      rows: [], scanning: false, scanTimer: null, lastScan: null, follow: null,
      queue: [], asked: undefined, // see queueRefresh: what waits, and what a button asked the refresh in progress for
      format: ANY_FORMAT, formats: [ANY_FORMAT],
      views: createGameCache(computeGame), // one view per title, computed again only when its data changed
    };
  }
  const live = liveRef.current;

  const [session, setSession] = useState({phase: 'starting', titles: [], sources: [], firmware: null, message: null});
  const [cache, setCache] = useState(live.state);
  const [hidden, setHidden] = useState(live.config.hidden);
  const [filter, setFilter] = useState(FILTERS[0]);
  const [format, setFormat] = useState(ANY_FORMAT); // for this session: not kept in config.json
  const [focusedId, setFocusedId] = useState(null);
  const [progress, setProgress] = useState(null);
  const [queued, setQueued] = useState(false); // a refresh waits for the one in progress
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [music, setMusic] = useState(true);
  const [exitOpen, setExitOpen] = useState(false);
  const [scanFailed, setScanFailed] = useState(false); // the installed games could not be read again; the list is the last one read
  const [, setTick] = useState(0);

  const writeDebug = useCallback(() => {
    if (!live.store) return;
    try {
      const games = live.titles.map(title => live.views.get(title, live.state, live.sources, adapters, live.firmwareUsed));
      live.store.writeDebug(DEBUG_NAME, buildDebug({
        stage: live.phase, now: Date.now(), titles: live.titles, games, sources: live.sources, state: live.state,
        scanErrors: live.scanErrors, scanDebug: live.scanDebug, firmwareRaw: live.firmwareRaw, firmwareUsed: live.firmwareUsed,
        actionsSeen: live.actionsSeen, lastRun: live.lastRun, lastScan: live.lastScan,
        music: {enabled: live.config.music !== false, playing: isMusicPlaying()},
      }));
    } catch {
      // the debug file is a convenience; it never takes the screen down
    }
  }, []);

  // How many requests a run would make now; with `main`, only those its progress counts (no notes).
  const plannedJobs = (options, main = false) => {
    try {
      const jobs = planJobs(live.state, live.sources, adapters, live.titles, Date.now(), options);
      return main ? countMainJobs(jobs, live.sources, adapters) : jobs.length;
    } catch {
      return 0;
    }
  };

  // What the console says about itself and can change while the app is open: the firmware, and the
  // clock's offset (summer time). When it cannot be asked, what was known stays.
  const readDevice = () => {
    try {
      const info = DeviceInfo.get();
      live.firmwareRaw = info && info.firmware !== undefined ? info.firmware : null;
      live.utcOffset = localOffsetMinutes(info);
    } catch {
      return;
    }
    live.firmwareUsed = firmwareText(live.firmwareRaw, live.config.firmware);
  };

  // The list of installed games after it was read again, whole or one title of it (see mergeScan).
  // A game that is gone leaves the views and, when the cursor was on it, hands the cursor on.
  const applyTitles = (merged, startedAt, ms) => {
    // Rows above the cursor may come or go: the cursor is to stay on its game (see the effect on `rows`).
    if (merged.titles !== live.titles) live.follow = focusAfter(live.rows.map(row => row.titleId), merged.removed, live.focusedId);
    if (merged.removed.length > 0) {
      live.views.forget(merged.removed);
      const next = focusAfter(live.rows.map(row => row.titleId), merged.removed, live.focusedId);
      if (next !== live.focusedId) {
        live.focusedId = next;
        setFocusedId(next);
      }
    }
    live.titles = merged.titles;
    live.lastScan = {at: startedAt, ms, added: merged.added.length, removed: merged.removed.length, changed: merged.changed.length, kept: merged.kept};
    setSession(current => (current.titles === live.titles && current.firmware === live.firmwareUsed
      ? current : {...current, titles: live.titles, firmware: live.firmwareUsed}));
  };

  const setQueue = queue => {
    live.queue = queue;
    setQueued(queue.length > 0);
  };

  // After a refresh: the next one a button asked for meanwhile.
  const runQueued = () => {
    live.asked = undefined;
    if (live.queue.length === 0) return;
    const [titleId, ...rest] = live.queue;
    setQueue(rest);
    runRefresh(titleId === null ? {force: true} : {force: true, titleId}, true);
  };

  // The run itself: asks the sources about the games in the list.
  const startRun = (options, manual) => {
    const startedAt = Date.now();
    // A run trims the cache to the installed games and saves it: never with an empty list.
    if (live.titles.length === 0) {
      setProgress(null);
      setQueue([]);
      return;
    }
    const planned = plannedJobs(options, true);
    // Shown at once; the first answer can take seconds.
    setProgress(planned > 0 ? {done: 0, total: planned} : null);
    live.mainDoneAt = null;
    live.refresher.start(options).then(result => {
      setProgress(null);
      setTick(tick => tick + 1);
      if (!manual && result.done === 0) return; // a tick with nothing due
      live.lastRun = {startedAt, finishedAt: Date.now(), done: result.done, failedSources: result.failedSources,
        slowed: result.slowed, retried: result.retried, serial: result.serial, net: result.net,
        mainDoneAt: live.mainDoneAt, limits: live.http ? live.http.limits() : null};
      writeDebug();
    }).then(runQueued);
  };

  // Refresh this: that game's installed version and name are read again first. A game that is no
  // longer installed leaves the list, and nothing is asked about it.
  const rescanTitle = titleId => {
    const startedAt = Date.now();
    let read;
    try {
      read = scanTitle(FileSystem, titleId);
    } catch (error) {
      read = {present: null, title: null, errors: [messageOf(error)], failed: true};
    }
    readDevice();
    if (read.errors.length > 0) live.scanErrors = read.errors.concat(live.scanErrors.filter(text => !read.errors.includes(text)));
    setScanFailed(read.present === null);
    // Not read: the game stays as it was known.
    const merged = read.present === false ? replaceTitle(live.titles, titleId, null)
      : read.present === true && !read.failed ? replaceTitle(live.titles, titleId, read.title)
        : replaceTitle(live.titles, null, null);
    applyTitles(merged, startedAt, Date.now() - startedAt);
    return read.present !== false;
  };

  // Starts a refresh. While one is in progress, one that a button asked for (`force`) waits for its
  // end, and any other is dropped. `manual` runs always leave a debug record. With
  // `rescan` the installed games are read again first (one game for a run about one game): in
  // turns of SCAN_SLICE_MS, so that the screen keeps its frames while the files are read.
  const runRefresh = useCallback((options, manual, rescan = true) => {
    const refresher = live.refresher;
    if (!refresher || live.phase !== 'ready') return;
    const asked = options.force ? options.titleId ?? null : undefined;
    if (live.scanning || refresher.isRunning()) {
      if (asked !== undefined) setQueue(queueRefresh(live.queue, asked, live.asked));
      return;
    }
    live.asked = asked;
    if (!rescan) {
      startRun(options, manual);
      return;
    }
    if (typeof options.titleId === 'string') {
      if (rescanTitle(options.titleId)) {
        startRun(options, manual);
      } else {
        writeDebug();
        runQueued();
      }
      return;
    }
    const startedAt = Date.now();
    let spent = 0;
    let scan = null;
    live.scanning = true;
    const finish = result => {
      live.scanning = false;
      live.scanTimer = null;
      readDevice();
      const merged = mergeScan(live.titles, result.titles, result.failed);
      // A scan that found nothing: the list stays, the errors say why.
      setScanFailed(merged.kept);
      live.scanErrors = merged.kept && result.errors.length === 0 ? ['rescan: no installed games found, list kept'] : result.errors;
      if (!merged.kept) live.scanDebug = result.debug;
      applyTitles(merged, startedAt, spent);
      startRun(options, manual);
    };
    const turn = () => {
      const from = Date.now();
      let result = null;
      try {
        if (scan === null) scan = createScan(FileSystem, {ownTitleId: OWN_TITLE_ID});
        let finished = false;
        do {
          finished = scan.step();
        } while (!finished && Date.now() - from < SCAN_SLICE_MS);
        if (finished) result = scan.result();
      } catch (error) {
        result = {titles: [], errors: [messageOf(error)], debug: {ps4: []}, failed: []};
      }
      spent += Date.now() - from;
      if (result !== null) {
        finish(result);
        return;
      }
      setProgress({phase: 'scan', done: scan.done, total: scan.total});
      live.scanTimer = setTimeout(turn, 0);
    };
    turn();
  }, []);

  useEffect(() => {
    let firstRefresh = null;
    let recheck = null;
    const scan = setTimeout(() => {
      let next;
      try {
        const store = createStore(FileSystem);
        const config = store.loadConfig();
        const sources = store.loadSources();
        const state = store.loadState();
        let firmwareRaw = null;
        try {
          const info = DeviceInfo.get();
          firmwareRaw = info && info.firmware !== undefined ? info.firmware : null;
          live.utcOffset = localOffsetMinutes(info);
        } catch {
          firmwareRaw = null;
        }
        const firmwareUsed = firmwareText(firmwareRaw, config.firmware);
        const {titles, errors, debug} = scanInstalled(FileSystem, {ownTitleId: OWN_TITLE_ID});
        // No titles, with or without errors: nothing to check, and the cache is left as it is.
        const phase = titles.length > 0 ? 'ready' : errors.length > 0 ? 'scan-failed' : 'no-games';
        Object.assign(live, {phase, store, titles, sources, state, config, firmwareRaw, firmwareUsed, scanErrors: errors, scanDebug: debug});
        const http = createHttpClient({request: Http.request, now: Date.now, setTimeout, clearTimeout});
        live.http = http;
        live.refresher = createRefresher({
          http, adapters, store, now: Date.now,
          getTitles: () => live.titles,
          getSources: () => live.sources,
          getState: () => live.state,
          setState: nextState => {
            live.state = nextState;
            setCache(nextState);
          },
          onProgress: (done, total) => setProgress({done, total}),
          // The rest is through: the bar goes. Notes still on their way get a quiet word instead;
          // a refresh asked for meanwhile waits for them (see runQueued).
          onMainDone: ({at, notesLeft}) => {
            live.mainDoneAt = at;
            live.asked = undefined;
            setProgress(notesLeft ? {phase: 'notes'} : null);
          },
        });
        next = {
          phase, titles, sources, firmware: firmwareUsed,
          message: phase === 'ready' ? null : phase === 'scan-failed' ? SCAN_FAILED_TEXT : NO_GAMES_TEXT,
        };
        setCache(state);
        setHidden(config.hidden);
        // The owner's choice, before anything asks for music.
        setMusicEnabled(config.music !== false);
        setMusic(config.music !== false);
      } catch (error) {
        live.phase = 'failed';
        next = {phase: 'failed', titles: [], sources: [], firmware: null, message: `Startup failed: ${messageOf(error)}`};
      }
      setSession(next);
      writeDebug();
      // A scan without titles starts no refresh, now or later (runRefresh wants 'ready'): a run prunes
      // the cache to the installed titles and saves it, and an empty list would wipe it.
      if (next.phase !== 'ready') return;
      // The games were read a moment ago: the first run does not read them again.
      firstRefresh = setTimeout(() => runRefresh({}, true, false), FIRST_REFRESH_DELAY_MS);
      // Once a minute, as the minute changes: the clock and the ages on screen move on, and
      // sources that are due are checked (a no-op until a source's interval has passed). The
      // installed games are read again only for a tick that has something to ask.
      const everyMinute = () => {
        setTick(tick => tick + 1);
        runRefresh({}, false, plannedJobs({}) > 0);
        recheck = setTimeout(everyMinute, msToNextMinute(Date.now()));
      };
      recheck = setTimeout(everyMinute, msToNextMinute(Date.now()));
    }, SCAN_DELAY_MS);
    return () => {
      clearTimeout(scan);
      if (firstRefresh !== null) clearTimeout(firstRefresh);
      if (recheck !== null) clearTimeout(recheck);
      if (live.scanTimer !== null) clearTimeout(live.scanTimer);
    };
  }, []);

  const openSources = useCallback(() => {
    live.sourcesOpen = true;
    setSourcesOpen(true);
  }, []);
  const closeSources = useCallback(() => {
    live.sourcesOpen = false;
    setSourcesOpen(false);
  }, []);

  // Every distinct button name that reached the app, in order; the debug file is rewritten on a new one.
  const record = useCallback(action => {
    const name = String(action);
    if (live.actionsSeen.includes(name)) return;
    live.actionsSeen.push(name);
    writeDebug();
  }, []);

  const onFocusTitle = useCallback(titleId => {
    live.focusedId = titleId;
    setFocusedId(titleId);
  }, []);

  // Every button that can touch the exit dialog goes through here: 'circle', the dialog's 'stay'
  // and 'exit', and the main screen's buttons, which get 'pass' back only while no dialog is up.
  const press = useCallback(button => {
    const {dialog, effect} = exitDialogStep(live.exit, button, live.sourcesOpen);
    live.exit = dialog;
    setExitOpen(dialog.open);
    if (effect === 'close-sources') {
      closeSources();
    } else if (effect === 'exit') {
      stopMusic(); // fades out instead of being cut off
      BackHandler.exitApp();
    }
    return effect;
  }, []);

  const onAction = useCallback(action => {
    record(action);
    if (press(action) !== 'pass') return true;
    switch (action) {
      case 'triangle':
        runRefresh({force: true}, true);
        return true;
      case 'square':
        if (live.focusedId) runRefresh({force: true, titleId: live.focusedId}, true);
        return true;
      case 'l1':
        setFilter(current => stepFilter(current, -1));
        return true;
      case 'r1':
        setFilter(current => stepFilter(current, 1));
        return true;
      case 'l2':
        if (live.focusedId && live.store) {
          live.config = {...live.config, hidden: toggleHidden(live.config.hidden, live.focusedId)};
          setHidden(live.config.hidden);
          live.store.saveConfig(live.config);
        }
        return true;
      case 'options':
      case 'r2':
        openSources();
        return true;
      default:
        return false;
    }
  }, []);

  // Left and right on the directional pad step the format filter. They reach the app past the
  // focus manager (which has nowhere to go sideways from the list), so the screens over the list
  // are asked about here. The first press of each is noted in the debug record.
  useController(action => {
    if (action !== 'left' && action !== 'right') return;
    if (live.phase !== 'ready' || live.sourcesOpen || live.exit.open) return;
    // The left stick sends the same two actions: only the directional pad steps the format.
    let pad = null;
    try {
      pad = Controller.getState();
    } catch {
      pad = null;
    }
    if (!isDpadStep(action, pad)) return;
    record(action);
    const next = stepFormat(live.formats, live.format, action === 'left' ? -1 : 1);
    if (next === live.format) return;
    live.format = next;
    setFormat(next);
  });

  // Cross on a row of the sources screen: the source is used from the next refresh on, or no longer.
  const onToggleSource = useCallback(id => {
    if (!live.store) return;
    live.sources = toggleSource(live.sources, id);
    live.store.saveSources(live.sources);
    setSession(current => ({...current, sources: live.sources}));
    writeDebug();
  }, []);

  // Cross on the music row of the sources screen: on or off at once, and kept in config.json.
  const onToggleMusic = useCallback(() => {
    const on = live.config.music === false;
    live.config = {...live.config, music: on};
    setMusicEnabled(on);
    setMusic(on);
    if (live.store) live.store.saveConfig(live.config);
    writeDebug();
  }, []);

  const onSourcesAction = useCallback(action => {
    record(action);
    if (action === 'options' || action === 'r2') closeSources();
  }, []);

  // Circle: close the sources screen or the exit dialog, else ask whether to leave the app.
  const onBack = useCallback(() => {
    press('circle');
    return true;
  }, []);

  // Circle with nothing focused goes past every FocusScope and ends here.
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', onBack);
    return () => subscription.remove();
  }, []);

  const {phase, titles, sources, firmware} = session;
  // The music starts once the first screen after "Reading installed games..." is up (no-op when it
  // is turned off); the debug record then says whether the loop runs.
  useEffect(() => {
    if (phase === 'starting') return;
    startMusic();
    writeDebug();
  }, [phase]);
  const games = useMemo(
    () => titles.map(title => live.views.get(title, cache, sources, adapters, firmware)),
    [titles, cache, sources, firmware],
  );
  // The formats to choose from follow the data; a chosen one stays chosen, and in the row, when it is gone from it.
  const formats = useMemo(() => formatOptions(games, format), [games, format]);
  live.formats = formats;
  const rows = useMemo(() => buildRows(games, filter, hidden, format), [games, filter, hidden, format]);
  live.rows = rows;
  // The list keeps the cursor on its place, not on its game. After the installed games were read
  // again the cursor goes back to the game it was on, when that row is near enough to be on screen
  // or next to it (a row further away does not exist to be focused: the cursor then stays in place).
  const {focus} = useFocus();
  useEffect(() => {
    const want = live.follow;
    live.follow = null;
    if (typeof want === 'string' && want !== live.focusedId && !live.sourcesOpen && !live.exit.open && rows.some(row => row.titleId === want)) focus(want);
  }, [rows]);
  // Stores that are turned off: the detail pane says so in their place.
  const offStores = useMemo(
    () => sources.filter(source => !source.enabled && adapters[source.type] && adapters[source.type].kind === 'store').map(source => source.id),
    [sources],
  );
  const totals = useMemo(() => summary(games, hidden), [games, hidden]);
  const focusedGame = useMemo(() => {
    if (!focusedId) return null;
    return rows.find(game => game.titleId === focusedId) || null;
  }, [rows, focusedId]);

  const now = Date.now();
  const notice = phase === 'starting' ? 'Reading installed games...'
    : phase !== 'ready' ? clip(displayName(session.message), MESSAGE_BYTES) : null;
  const emptyText = format !== ANY_FORMAT
    ? (filter === 'updates' ? `No games with a newer ${format} version.` : `No games listed in ${format} in this filter.`)
    : filter === 'hidden' ? 'No hidden games.' : 'No games in this filter.';

  return (
    <View className="w-screen h-screen bg-ink">
      <Image source={background} layer className="absolute inset-0 w-screen h-screen" resizeMode="stretch" />
      <FocusScope autoFocus onAction={onAction} onBack={onBack}>
        <View className="flex-1 px-[44px] py-[32px] gap-4">
          <View className="h-[48px] flex-row items-center justify-between">
            <View className="flex-row items-center gap-[14px]">
              <Image source={mark} className="size-[40px]" />
              <Text className="font-head text-title text-fg tracking-[0.2em]">PATCH RADAR</Text>
            </View>
            {phase === 'ready' ? (
              <View className="flex-row items-center gap-6">
                <Count n={totals.total} word={totals.total === 1 ? 'GAME' : 'GAMES'} tone="plain" />
                <Count n={totals.updates} word={totals.updates === 1 ? 'UPDATE' : 'UPDATES'} tone={totals.updates > 0 ? 'update' : 'dim'} />
                {totals.needFirmware > 0
                  ? <Count n={totals.needFirmware} word={totals.needFirmware === 1 ? 'NEEDS NEWER FW' : 'NEED NEWER FW'} tone="warn" />
                  : null}
                {progress || queued ? <Text className={progress && progress.phase === 'notes' && !queued ? hint : head}>{progressLabel(progress, queued)}</Text>
                  : scanFailed ? <Text className="font-num text-row text-warn tracking-[0.08em]">LOCAL SCAN FAILED</Text> : null}
              </View>
            ) : null}
            {phase === 'ready' ? <Corner firmware={firmware} clock={clockText(now, live.utcOffset)} /> : null}
          </View>
          <RefreshBar fraction={phase === 'ready' ? progressFraction(progress) : null} />
          {/* The two filters, each with its buttons at the right edge: by status, and under it by format. */}
          <View className="gap-[6px]">
            <View className="h-[30px] flex-row items-center justify-between border-b border-neon/25">
              <View className="flex-row items-center gap-[30px]">
                {FILTERS.map(name => <Tab key={name} label={FILTER_LABELS[name].toUpperCase()} active={name === filter} />)}
              </View>
              <Hint button={FILTER_BUTTONS} label="STATUS" />
            </View>
            <FormatRow options={formats} value={format} />
          </View>
          {notice !== null ? (
            <View className="flex-1">
              <Notice text={notice} />
            </View>
          ) : (
            <View className="flex-1 flex-row gap-6">
              <View className="w-[500px] py-[10px] border border-neon/25 bg-panel/80">
                <GameList rows={rows} format={format} emptyText={emptyText} emptyButton={filter === 'hidden' && format === ANY_FORMAT ? 'l2' : null}
                  onFocusTitle={onFocusTitle} />
                <Corners />
              </View>
              <View className="flex-1 border border-neon/25 bg-panel/80">
                <GameDetail game={focusedGame} hidden={focusedGame !== null && hidden.includes(focusedGame.titleId)} now={now} offStores={offStores}
                  format={format} />
                <Corners />
              </View>
            </View>
          )}
          <View className="h-[18px] flex-row items-center justify-between">
            <View className="flex-row items-center gap-[34px]">
              <Hint button="triangle" label="REFRESH ALL" />
              <Hint button="square" label="REFRESH THIS" />
              <Hint button="l2" label="HIDE / SHOW" />
              <Hint button={SOURCES_BUTTON} label="SOURCES" />
              <Hint button="circle" label="EXIT" />
            </View>
            <Text className={hint}>{`VERSION INFO ONLY · NO DOWNLOADS · V${version}`}</Text>
          </View>
        </View>
      </FocusScope>
      {sourcesOpen ? (
        <SourcesScreen sources={sources} state={cache} adapters={adapters} now={now} closeButtons={CLOSE_BUTTONS}
          onClose={closeSources} onAction={onSourcesAction} onToggle={onToggleSource} music={music} onToggleMusic={onToggleMusic} />
      ) : null}
      {exitOpen ? <ExitDialog onPress={press} onAction={record} /> : null}
    </View>
  );
}
