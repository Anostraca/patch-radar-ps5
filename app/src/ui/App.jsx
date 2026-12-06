// SPDX-License-Identifier: GPL-3.0-or-later
// The one screen of Patch Radar: installed games on the left, what the sources list for the
// focused game on the right. It compares versions and shows the result; it downloads and installs
// nothing.
//
// Everything runs on the render thread. The first frame is drawn before the installed scan, the
// list is drawn from the cached state as soon as the scan is done, and source checks run in the
// background (a few requests at a time, see core/http.js), updating the rows as answers arrive.
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {View, Text, Image, FocusScope, FileSystem, Http, DeviceInfo, BackHandler} from '@ps5-react/core';
import background from '../../assets/background.png';
import mark from '../../assets/mark.png';
import {scanInstalled} from '../core/scan.js';
import {createHttpClient} from '../core/http.js';
import {createStore, emptyState} from '../core/store.js';
import {computeGame} from '../core/status.js';
import {createRefresher, planJobs} from '../core/refresh.js';
import {adapters} from '../core/sources/index.js';
import {FILTERS, FILTER_LABELS, buildRows, summary, stepFilter, toggleHidden, toggleSource, buildDebug, createGameCache} from './model.js';
import {clip, displayName, firmwareText} from './format.js';
import {GameList} from './GameList.jsx';
import {GameDetail} from './GameDetail.jsx';
import {SourcesScreen} from './SourcesScreen.jsx';
import {startMusic, stopMusic, setMusicEnabled, isMusicPlaying} from './music.js';

// The button shown for the sources screen. OPTIONS is bound too, but whether the host passes it to
// the app is not confirmed on hardware; change this label once it is.
export const SOURCES_BUTTON = 'R2';

const OWN_TITLE_ID = 'PPSA99562';
const SCAN_DELAY_MS = 500; // lets "Reading installed games..." reach the screen before the scan blocks the thread
const FIRST_REFRESH_DELAY_MS = 300; // lets the cached list reach the screen before the first request
const RECHECK_MS = 60000; // the due check inside the refresher makes this a no-op until a source interval has passed
const DEBUG_NAME = 'debug';
const MESSAGE_BYTES = 200;

const SCAN_FAILED_TEXT = 'Cannot read installed games. Is the jailbreak chain running?';
const NO_GAMES_TEXT = 'No installed games found.';

// Labels are in the numeral face, in capitals with wide spacing; only a count carries a colour.
const head = 'font-num text-row text-dim tracking-[0.08em]';
const hint = 'font-num text-label text-dim tracking-[0.12em]';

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

export function App() {
  // What the timers and button handlers read and write. React state below mirrors the parts that
  // are drawn; handlers never wait for a render to see the current value.
  const liveRef = useRef(null);
  if (liveRef.current === null) {
    liveRef.current = {
      phase: 'starting', store: null, refresher: null,
      titles: [], sources: [], state: emptyState(), config: {firmware: null, hidden: [], music: true},
      firmwareRaw: null, firmwareUsed: null, scanErrors: [], scanDebug: undefined,
      focusedId: null, sourcesOpen: false, actionsSeen: [], lastRun: null,
      views: createGameCache(computeGame), // one view per title, computed again only when its data changed
    };
  }
  const live = liveRef.current;

  const [session, setSession] = useState({phase: 'starting', titles: [], sources: [], firmware: null, message: null});
  const [cache, setCache] = useState(live.state);
  const [hidden, setHidden] = useState(live.config.hidden);
  const [filter, setFilter] = useState(FILTERS[0]);
  const [focusedId, setFocusedId] = useState(null);
  const [progress, setProgress] = useState(null);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [music, setMusic] = useState(true);
  const [, setTick] = useState(0);

  const writeDebug = useCallback(() => {
    if (!live.store) return;
    try {
      const games = live.titles.map(title => live.views.get(title, live.state, live.sources, adapters, live.firmwareUsed));
      live.store.writeDebug(DEBUG_NAME, buildDebug({
        stage: live.phase, now: Date.now(), titles: live.titles, games, sources: live.sources, state: live.state,
        scanErrors: live.scanErrors, scanDebug: live.scanDebug, firmwareRaw: live.firmwareRaw, firmwareUsed: live.firmwareUsed,
        actionsSeen: live.actionsSeen, lastRun: live.lastRun,
        music: {enabled: live.config.music !== false, playing: isMusicPlaying()},
      }));
    } catch {
      // the debug file is a convenience; it never takes the screen down
    }
  }, []);

  // Starts a refresh run unless one is in progress. `manual` runs always leave a debug record.
  const runRefresh = useCallback((options, manual) => {
    const refresher = live.refresher;
    if (!refresher || live.phase !== 'ready' || refresher.isRunning()) return;
    const startedAt = Date.now();
    let planned = 0;
    try {
      planned = planJobs(live.state, live.sources, adapters, live.titles, startedAt, options).length;
    } catch {
      planned = 0;
    }
    // Shown at once; the first answer can take seconds.
    if (planned > 0) setProgress({done: 0, total: planned});
    refresher.start(options).then(result => {
      setProgress(null);
      setTick(tick => tick + 1);
      if (!manual && result.done === 0) return; // a tick with nothing due
      live.lastRun = {startedAt, finishedAt: Date.now(), done: result.done, failedSources: result.failedSources,
        slowed: result.slowed, retried: result.retried, serial: result.serial, net: result.net};
      writeDebug();
    });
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
        } catch {
          firmwareRaw = null;
        }
        const firmwareUsed = firmwareText(firmwareRaw, config.firmware);
        const {titles, errors, debug} = scanInstalled(FileSystem, {ownTitleId: OWN_TITLE_ID});
        // No titles, with or without errors: nothing to check, and the cache is left as it is.
        const phase = titles.length > 0 ? 'ready' : errors.length > 0 ? 'scan-failed' : 'no-games';
        Object.assign(live, {phase, store, titles, sources, state, config, firmwareRaw, firmwareUsed, scanErrors: errors, scanDebug: debug});
        const http = createHttpClient({request: Http.request, now: Date.now, setTimeout, clearTimeout});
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
      firstRefresh = setTimeout(() => runRefresh({}, true), FIRST_REFRESH_DELAY_MS);
      recheck = setInterval(() => {
        setTick(tick => tick + 1); // ages on screen move on
        runRefresh({}, false);
      }, RECHECK_MS);
    }, SCAN_DELAY_MS);
    return () => {
      clearTimeout(scan);
      if (firstRefresh !== null) clearTimeout(firstRefresh);
      if (recheck !== null) clearInterval(recheck);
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

  const onAction = useCallback(action => {
    record(action);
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

  // Circle: close the sources screen, else leave the app.
  const onBack = useCallback(() => {
    if (live.sourcesOpen) {
      closeSources();
    } else {
      stopMusic(); // fades out instead of being cut off
      BackHandler.exitApp();
    }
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
  const rows = useMemo(() => buildRows(games, filter, hidden), [games, filter, hidden]);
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
  const emptyText = filter === 'hidden' ? 'No hidden games. L2 hides the selected game.' : 'No games in this filter.';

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
                {progress ? <Text className={head}>{`REFRESHING ${progress.done}/${progress.total}`}</Text> : null}
              </View>
            ) : null}
            {phase === 'ready' ? (
              <View className="h-[36px] px-[14px] justify-center border border-neon">
                <Text className="font-head text-row text-fg tracking-[0.1em]">{firmware ? `FW ${firmware}` : 'FW ?'}</Text>
              </View>
            ) : null}
          </View>
          <View className="h-[30px] flex-row items-center justify-between border-b border-neon/25">
            <View className="flex-row items-center gap-[30px]">
              {FILTERS.map(name => <Tab key={name} label={FILTER_LABELS[name].toUpperCase()} active={name === filter} />)}
            </View>
            <Text className={hint}>L1 / R1 FILTER</Text>
          </View>
          {notice !== null ? (
            <View className="flex-1">
              <Notice text={notice} />
            </View>
          ) : (
            <View className="flex-1 flex-row gap-6">
              <View className="w-[500px] py-[10px] border border-neon/25 bg-panel/80">
                <GameList rows={rows} emptyText={emptyText} onFocusTitle={onFocusTitle} />
                <Corners />
              </View>
              <View className="flex-1 border border-neon/25 bg-panel/80">
                <GameDetail game={focusedGame} hidden={focusedGame !== null && hidden.includes(focusedGame.titleId)} now={now} offStores={offStores} />
                <Corners />
              </View>
            </View>
          )}
          <View className="h-[18px] flex-row items-center justify-between">
            <View className="flex-row items-center gap-[34px]">
              <Text className={hint}>TRIANGLE REFRESH ALL</Text>
              <Text className={hint}>SQUARE REFRESH THIS</Text>
              <Text className={hint}>L2 HIDE / SHOW</Text>
              <Text className={hint}>{`${SOURCES_BUTTON} SOURCES`}</Text>
              <Text className={hint}>CIRCLE EXIT</Text>
            </View>
            <Text className={hint}>VERSION INFO ONLY · NO DOWNLOADS</Text>
          </View>
        </View>
      </FocusScope>
      {sourcesOpen ? (
        <SourcesScreen sources={sources} state={cache} adapters={adapters} now={now} closeLabel={`CLOSE (CIRCLE OR ${SOURCES_BUTTON})`}
          onClose={closeSources} onAction={onSourcesAction} onToggle={onToggleSource} music={music} onToggleMusic={onToggleMusic} />
      ) : null}
    </View>
  );
}
