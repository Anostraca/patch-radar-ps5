// SPDX-License-Identifier: GPL-3.0-or-later
// Sources overlay: one row per configured source with its state, last success and last error, a
// strip with the app's one setting (menu music), and what the app is and under which terms. Cross
// on a row turns that source, or the music, on or off.
import {View, Text, Image, FocusScope} from '@ps5-react/core';
import background from '../../assets/background.png';
import {version} from '../../app.json';
import {sourceRows} from './format.js';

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

// Eight sources fit above the "About" block. A source that is off is grey throughout.
function SourceRow({row, first, onToggle}) {
  const on = row.enabled === 'on';
  return (
    <View focusable autoFocus={first} onPress={() => onToggle(row.key)}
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
      <Text className="flex-1 font-num text-label text-dim tracking-[0.12em] truncate">SETTING · CROSS TURNS THE MENU MUSIC ON OR OFF</Text>
    </View>
  );
}

/**
 * @param {{sources: object[], state: object, adapters: object, now: number, closeLabel: string, onClose: () => void,
 *   onAction: (action: string) => void, onToggle: (id: string) => void, music: boolean, onToggleMusic: () => void}} props
 *   `adapters` (by source type) tell which sources are unofficial notes sites.
 *   `onAction` sees every button pressed while the overlay is open; none of them reach the main screen.
 *   `onToggle` gets the id of the source whose row Cross was pressed on.
 *   `music` is whether the menu music is on; `onToggleMusic` turns it.
 */
export function SourcesScreen({sources, state, adapters, now, closeLabel, onClose, onAction, onToggle, music, onToggleMusic}) {
  const rows = sourceRows(sources, state, now, adapters);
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
          {/* Everything but the bottom line; twelve px apart so that eight sources still fit. */}
          <View className="flex-1 gap-3">
            <View className="h-[48px] flex-row items-center justify-between">
              <Text className="font-head text-title text-fg tracking-[0.2em]">SOURCES</Text>
              <Text className={label}>CROSS TURNS A SOURCE ON OR OFF · USED FROM THE NEXT REFRESH</Text>
            </View>
            <View className="py-[10px] border border-neon/25 bg-panel/80">
              <View className="h-[24px] flex-row items-center gap-4 pl-4 pr-4">
                <Text className="w-[296px] font-num text-label text-dim tracking-[0.12em]">SOURCE</Text>
                <Text className="w-[70px] font-num text-label text-dim tracking-[0.12em]">USE</Text>
                <Text className="w-[190px] font-num text-label text-dim tracking-[0.12em]">LAST SUCCESS</Text>
                <Text className={label}>LAST ERROR</Text>
              </View>
              {rows.map((row, index) => <SourceRow key={row.key} row={row} first={index === 0} onToggle={onToggle} />)}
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
            <View className="px-[22px] py-[10px] gap-[4px] border border-neon/25 bg-panel/80">
              <Text className={label}>ABOUT</Text>
              <Text className="font-head text-row text-fg tracking-[0.1em]">{`Patch Radar ${version}`}</Text>
              <Text className={about}>Shows version information only. No downloads, no links.</Text>
              <Text className={about}>Provided as is, without warranty. GPL-3.0-or-later.</Text>
              <Text className={about}>Built with PS5 React - created by half144 and PS5 React contributors.</Text>
              <Text className={about}>https://github.com/half144/ps5-react</Text>
              <Corners />
            </View>
          </View>
          <View className="h-[30px] flex-row items-center justify-between">
            <View focusable autoFocus={rows.length === 0} onPress={onClose}
              className="h-[30px] justify-center px-[14px] border border-neon/25 focused:border-neon focused:bg-neon/15">
              <Text className={label}>{closeLabel}</Text>
            </View>
            <Text className={label}>VERSION INFO ONLY · NO DOWNLOADS</Text>
          </View>
        </View>
      </View>
    </FocusScope>
  );
}
