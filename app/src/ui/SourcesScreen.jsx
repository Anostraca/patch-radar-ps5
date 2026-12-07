// SPDX-License-Identifier: GPL-3.0-or-later
// Sources overlay: one row per configured source with its state, last success and last error, a
// strip with the app's one setting (menu music), and what the app is and under which terms. Cross
// on a row turns that source, or the music, on or off. Up to ten sources stand in full; with more
// the table keeps that height and scrolls with the cursor.
import {useState} from 'react';
import {View, Text, Image, FocusScope, ScrollView} from '@ps5-react/core';
import background from '../../assets/background.png';
import {version} from '../../app.json';
import {sourceRows} from './format.js';
import {Hint} from './Hint.jsx';

const label = 'font-num text-label text-dim tracking-[0.12em]';
const about = 'font-inter text-small text-fg truncate';

// The two small angles that mark a panel's top left and bottom right corner.
function Corners() {
  return (
    <>
      <View className="absolute left-0 top-0 size-[14px] border-l-2 border-t-2 border-neon" />
      <View className="absolute right-0 bottom-0 size-[14px] border-r-2 border-b-2 border-neon" />
    </>
  );
}

// Sources that fit above the music strip and the "About" block, at 36 px a row (h-[360px] below).
const VISIBLE_ROWS = 10;

// A source that is off is grey throughout. `onFocus` (optional) hears when the cursor comes to the row.
function SourceRow({row, first, onToggle, onFocus}) {
  const on = row.enabled === 'on';
  return (
    <View focusable scrollAnchor autoFocus={first} onPress={() => onToggle(row.key)} onFocus={onFocus}
      className="h-[36px] flex-row items-center gap-4 pl-3 pr-4 border-l-4 border-transparent
        focused:border-neon focused:bg-neon/15">
      <View className="w-[300px] flex-row items-center gap-3 overflow-hidden">
        <Text className={on ? 'font-num text-row text-fg' : 'font-num text-row text-dim'}>{row.id}</Text>
        {row.tag ? <Text className="font-num text-label text-official tracking-[0.12em]">{row.tag.toUpperCase()}</Text> : null}
      </View>
      <Text className={on ? 'w-[70px] font-head text-row text-neon' : 'w-[70px] font-num text-row text-dim'}>{row.enabled.toUpperCase()}</Text>
      <Text className={on ? 'w-[190px] font-num text-table text-fg truncate' : 'w-[190px] font-num text-table text-dim truncate'}>{row.lastOk}</Text>
      {row.error
        ? <Text className={on ? 'flex-1 font-inter text-small text-warn truncate' : 'flex-1 font-inter text-small text-dim truncate'}>{row.error}</Text>
        : <Text className="flex-1 font-num text-table text-dim">-</Text>}
    </View>
  );
}

// The one setting, in a strip of its own under the sources so that it is not taken for one.
function MusicRow({on, onToggle}) {
  return (
    <View focusable onPress={onToggle}
      className="h-[36px] flex-row items-center gap-4 pl-3 pr-4 border-l-4 border-transparent
        focused:border-neon focused:bg-neon/15">
      <Text className={on ? 'w-[300px] font-num text-row text-fg' : 'w-[300px] font-num text-row text-dim'}>MUSIC</Text>
      <Text className={on ? 'w-[70px] font-head text-row text-neon' : 'w-[70px] font-num text-row text-dim'}>{on ? 'ON' : 'OFF'}</Text>
      <View className="flex-1 flex-row items-center gap-[8px]">
        <Text className={label}>SETTING ·</Text>
        <Hint button="cross" label="TURNS THE MENU MUSIC ON OR OFF" />
      </View>
    </View>
  );
}

/**
 * @param {{sources: object[], state: object, adapters: object, now: number, closeButtons: string[], onClose: () => void,
 *   onAction: (action: string) => void, onToggle: (id: string) => void, music: boolean, onToggleMusic: () => void}} props
 *   `adapters` (by source type) tell which sources are unofficial notes sites.
 *   `closeButtons` are the buttons that close the screen, pictured on its close box.
 *   `onAction` sees every button pressed while the overlay is open; none of them reach the main screen.
 *   `onToggle` gets the id of the source whose row Cross was pressed on.
 *   `music` is whether the menu music is on; `onToggleMusic` turns it.
 */
export function SourcesScreen({sources, state, adapters, now, closeButtons, onClose, onAction, onToggle, music, onToggleMusic}) {
  const rows = sourceRows(sources, state, now, adapters);
  // More sources than fit: the table scrolls, and says which row of how many the cursor is on.
  const scrolls = rows.length > VISIBLE_ROWS;
  const [cursor, setCursor] = useState(0);
  const at = Math.min(cursor, rows.length - 1);
  const thumb = scrolls ? VISIBLE_ROWS / rows.length : 1;
  const items = rows.map((row, index) => (
    <SourceRow key={row.key} row={row} first={index === 0} onToggle={onToggle} onFocus={scrolls ? () => setCursor(index) : undefined} />
  ));
  const back = () => {
    onClose();
    return true;
  };
  const action = name => {
    onAction(name);
    return true;
  };
  return (
    <FocusScope trap autoFocus onBack={back} onAction={action}>
      <View className="absolute inset-0 bg-ink">
        <Image source={background} className="absolute inset-0 w-screen h-screen" resizeMode="stretch" />
        <View className="flex-1 px-[44px] py-[32px] gap-4">
          {/* Everything but the bottom line; twelve px apart so that ten sources fit. */}
          <View className="flex-1 gap-3">
            <View className="h-[48px] flex-row items-center justify-between">
              <Text className="font-head text-title text-fg tracking-[0.2em]">SOURCES</Text>
              <Hint button="cross" label="TURNS A SOURCE ON OR OFF · USED FROM THE NEXT REFRESH" />
            </View>
            <View className="py-[10px] border border-neon/25 bg-panel/80">
              <View className="h-[24px] flex-row items-center gap-4 pl-4 pr-4">
                <Text className="w-[296px] font-num text-label text-dim tracking-[0.12em]">SOURCE</Text>
                <Text className="w-[70px] font-num text-label text-dim tracking-[0.12em]">USE</Text>
                <Text className="w-[190px] font-num text-label text-dim tracking-[0.12em]">LAST SUCCESS</Text>
                <Text className="flex-1 font-num text-label text-dim tracking-[0.12em]">LAST ERROR</Text>
                {scrolls ? <Text className={label}>{`${at + 1} / ${rows.length}`}</Text> : null}
              </View>
              {scrolls ? (
                <ScrollView className="h-[360px]" revealSnap revealInsets={{top: 0, bottom: 0}}>{items}</ScrollView>
              ) : items}
              {scrolls ? (
                <View className="absolute right-[5px] top-[34px] w-[2px] h-[360px] bg-neon/15">
                  <View className="absolute left-0 w-[2px] bg-neon"
                    style={{top: `${Math.round((1 - thumb) * (at / (rows.length - 1)) * 1000) / 10}%`, height: `${Math.round(thumb * 1000) / 10}%`}} />
                </View>
              ) : null}
              {rows.length === 0 ? (
                <View className="h-[36px] justify-center px-4">
                  <Text className="font-inter text-table text-dim">No sources configured.</Text>
                </View>
              ) : null}
              <Corners />
            </View>
            <View className="border border-neon/25 bg-panel/80">
              <MusicRow on={music} onToggle={onToggleMusic} />
              <Corners />
            </View>
            {/* Two lines, so that the sources have the room. */}
            <View className="px-[22px] py-[10px] gap-[4px] border border-neon/25 bg-panel/80">
              <View className="h-[24px] flex-row items-center gap-4">
                <Text className={label}>ABOUT</Text>
                <Text className="font-head text-row text-fg tracking-[0.1em]">{`Patch Radar ${version}`}</Text>
                <Text className="flex-1 font-inter text-small text-fg truncate">Shows version information only. No downloads, no links. Provided as is, without warranty. GPL-3.0-or-later.</Text>
              </View>
              <Text className={about}>Built with PS5 React - created by half144 and PS5 React contributors. https://github.com/half144/ps5-react</Text>
              <Corners />
            </View>
          </View>
          <View className="h-[30px] flex-row items-center justify-between">
            <View focusable autoFocus={rows.length === 0} onPress={onClose}
              className="h-[30px] justify-center px-[14px] border border-neon/25 focused:border-neon focused:bg-neon/15">
              <Hint lead label="CLOSE" button={closeButtons} />
            </View>
            <Text className={label}>VERSION INFO ONLY · NO DOWNLOADS</Text>
          </View>
        </View>
      </View>
    </FocusScope>
  );
}
