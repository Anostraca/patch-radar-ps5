// SPDX-License-Identifier: GPL-3.0-or-later
// Right pane: what every source says about the focused game. Text only, nothing focusable.
//
// From the top: the name, three readout tiles (installed, in stores, official latest), two tables
// side by side (official versions newer than the installed one, and the stores), then what is new.
// Labels and numbers are in the numeral face (Chakra Petch, baked with ASCII); names and text a
// source wrote are in Inter, which has the accented letters.
import {View, Text} from '@ps5-react/core';
import {clip, detailView, gameLabel} from './format.js';

const NAME_BYTES = 120;
// Rows under the tiles: the pane is 450 px tall inside its padding, the name and the tiles take
// 160 of it, a table 20 px for its heading and 24 px a row, the changelog 36 px for its heading and
// 20 px a row (a row and a half, and five sixths of a row, as detailView counts them); eleven units
// never come to more than the 290 px left.
const MAX_UNITS = 11;
const BIG_CHARS = 7; // "100.056": the longest version a tile shows in the large size
const SHORT_VERSION_CHARS = 6; // "10.041": what the narrow version column of a table holds (52 px)

const label = 'font-num text-label text-dim tracking-[0.12em] truncate';

// Text of a tile's lower line or of a table cell's side note, coloured by tone.
function Small({tone, text}) {
  return (
    <Text className={tone === 'warn' ? 'font-inter text-small text-warn'
      : tone === 'plain' ? 'font-inter text-small text-fg'
        : 'font-inter text-small text-dim'}>{text}</Text>
  );
}

// The number of a tile. A version of up to seven characters is drawn large; a longer one, and a
// word that stands in for a version ("not listed"), one size down so that it stays inside the tile.
function Readout({tile}) {
  if (tile.isVersion && tile.value.length <= BIG_CHARS) {
    return (
      <Text className={tile.tone === 'update' ? 'font-head text-big text-neon'
        : tile.tone === 'official' ? 'font-head text-big text-official'
          : tile.tone === 'dim' ? 'font-head text-big text-dim'
            : 'font-head text-big text-fg'}>{tile.value}</Text>
    );
  }
  return (
    <Text className={tile.tone === 'update' ? 'font-head text-title text-neon truncate'
      : tile.tone === 'official' ? 'font-head text-title text-official truncate'
        : tile.tone === 'dim' ? 'font-head text-title text-dim truncate'
          : 'font-head text-title text-fg truncate'}>{tile.value}</Text>
  );
}

// One readout: a label, the number, one line under it. Framed in the accent only when it holds a
// version to get.
function Tile({tile}) {
  return (
    <View className={tile.frame ? 'flex-1 h-[100px] px-[14px] py-[9px] border border-neon bg-neon/10'
      : 'flex-1 h-[100px] px-[14px] py-[9px] border border-dim/35'}>
      <View className="h-[18px] justify-center">
        <Text className={tile.frame ? 'font-num text-label text-neon tracking-[0.16em]' : 'font-num text-label text-dim tracking-[0.16em]'}>
          {tile.label.toUpperCase()}
        </Text>
      </View>
      <View className="h-[46px] justify-center">
        <Readout tile={tile} />
      </View>
      <View className="h-[18px] flex-row items-center gap-2 overflow-hidden">
        {tile.sub.map((piece, index) => <Small key={index} tone={piece.tone} text={piece.text} />)}
      </View>
    </View>
  );
}

// A version in its column. The column is `wide` for the whole table when one of its versions has
// three groups ("3.000.005"), so that none is cut and the cells after it still line up.
function Version({tone, wide, text}) {
  if (wide) {
    return (
      <Text className={tone === 'update' ? 'w-[80px] font-num text-table text-neon truncate'
        : tone === 'dim' ? 'w-[80px] font-num text-table text-dim truncate'
          : 'w-[80px] font-num text-table text-fg truncate'}>{text}</Text>
    );
  }
  return (
    <Text className={tone === 'update' ? 'w-[52px] font-num text-table text-neon truncate'
      : tone === 'dim' ? 'w-[52px] font-num text-table text-dim truncate'
        : 'w-[52px] font-num text-table text-fg truncate'}>{text}</Text>
  );
}

const cell = 'font-num text-table text-dim';

// A row of the official table: version, date, then its size, or in amber the firmware it needs
// (next to a wide version column that takes the place of the date as well: the three do not fit).
function OfficialRow({row, wide}) {
  if (row.kind !== 'official') {
    return (
      <View className="h-[24px] flex-row items-center">
        <Text className="flex-1 font-num text-table text-dim truncate">{row.text}</Text>
      </View>
    );
  }
  return (
    <View className="h-[24px] flex-row items-center gap-2">
      <Version tone="plain" wide={wide} text={row.version} />
      {wide && row.warn ? null : <Text className="w-[94px] font-num text-table text-dim truncate">{row.date}</Text>}
      {row.warn
        ? <Text className="flex-1 font-num text-table text-warn truncate">{row.warn}</Text>
        : <Text className="flex-1 font-num text-table text-dim truncate">{row.size}</Text>}
    </View>
  );
}

// A row of the stores table. After the version: a "stale" mark, a firmware warning, formats and
// region, and what the source wrote about the entry; the last of them is cut where the row ends.
// With the format filter on, a version's rows have `match`: the versions in that format stand
// out (their formats in white), the others step back as a whole.
function StoreRow({row, wide}) {
  if (row.kind === 'note') {
    return (
      <View className="h-[24px] flex-row items-center gap-2">
        <View className="w-[76px]" />
        <Text className={row.match === false ? 'flex-1 font-inter text-small text-dim/40 truncate' : 'flex-1 font-inter text-small text-dim truncate'}>{row.text}</Text>
      </View>
    );
  }
  if (row.kind === 'store' && row.match === false) {
    return (
      <View className="h-[24px] flex-row items-center gap-2">
        <Text className="w-[76px] font-num text-table text-dim/40 truncate">{row.source}</Text>
        <Text className={wide ? 'w-[80px] font-num text-table text-dim/40 truncate' : 'w-[52px] font-num text-table text-dim/40 truncate'}>{row.version}</Text>
        {row.mark ? <Text className="font-num text-table text-dim/40">{row.mark}</Text> : null}
        {row.warn ? <Text className="font-num text-table text-dim/40">{row.warn}</Text> : null}
        {row.note && row.facts ? <Text className="font-num text-table text-dim/40">{row.facts}</Text> : null}
        {row.note
          ? <Text className="flex-1 font-inter text-small text-dim/40 truncate">{row.note}</Text>
          : <Text className="flex-1 font-num text-table text-dim/40 truncate">{row.facts}</Text>}
      </View>
    );
  }
  if (row.kind === 'state') {
    return (
      <View className="h-[24px] flex-row items-center gap-2">
        <Text className="w-[76px] font-num text-table text-dim truncate">{row.source}</Text>
        <Text className={row.mark ? 'font-num text-table text-dim' : 'flex-1 font-num text-table text-dim truncate'}>{row.text}</Text>
        {row.mark ? <Text className="flex-1 font-num text-table text-warn truncate">{row.mark}</Text> : null}
      </View>
    );
  }
  return (
    <View className="h-[24px] flex-row items-center gap-2">
      <Text className="w-[76px] font-num text-table text-dim truncate">{row.source}</Text>
      <Version tone={row.tone} wide={wide} text={row.version} />
      {row.mark ? <Text className="font-num text-table text-warn">{row.mark}</Text> : null}
      {row.warn ? <Text className="font-num text-table text-warn">{row.warn}</Text> : null}
      {row.note && row.facts ? <Text className={row.match ? 'font-num text-table text-fg' : cell}>{row.facts}</Text> : null}
      {row.note
        ? <Text className="flex-1 font-inter text-small text-dim truncate">{row.note}</Text>
        : <Text className={row.match ? 'flex-1 font-num text-table text-fg truncate' : 'flex-1 font-num text-table text-dim truncate'}>{row.facts}</Text>}
    </View>
  );
}

const isWide = table => table.rows.some(row => typeof row.version === 'string' && row.version.length > SHORT_VERSION_CHARS);

// The changelog: a rule, the heading, then per version one small line of what is known about the
// text (version, day, source) and the text in short lines; a closing line when there is one.
function Changelog({block}) {
  return (
    <View>
      <View className="h-[10px]" />
      <View className="h-px bg-neon/25" />
      <View className="h-[7px]" />
      <View className="h-[18px]">
        <Text className={label}>{block.heading.toUpperCase()}</Text>
      </View>
      {block.entries.map(item => (
        <View key={item.version}>
          <View className="h-[20px] flex-row items-center gap-2">
            <Text className="font-num text-label text-fg tracking-[0.12em]">{item.version}</Text>
            <Text className={item.mark ? 'font-num text-label text-dim tracking-[0.12em]' : 'flex-1 font-num text-label text-dim tracking-[0.12em] truncate'}>
              {`· ${item.meta}`.toUpperCase()}
            </Text>
            {item.mark ? <Text className="font-num text-label text-warn tracking-[0.12em]">{item.mark.toUpperCase()}</Text> : null}
          </View>
          {item.items.map((line, index) => (
            <View key={index} className="h-[20px] flex-row items-center gap-[8px]">
              <View className="w-[4px] h-[4px] bg-neon/60" />
              <Text className="flex-1 font-inter text-table text-fg truncate">{line}</Text>
            </View>
          ))}
        </View>
      ))}
      {block.note ? (
        <View className="h-[20px] justify-center">
          <Text className="font-num text-table text-dim truncate">{block.note}</Text>
        </View>
      ) : null}
    </View>
  );
}

/**
 * @param {{game: object | null, hidden: boolean, now: number, offStores: string[], format: string}} props
 *   `game` is a GameView; `offStores` are the ids of the store sources that are turned off;
 *   `format` is the format filter's value ('ANY' for none).
 */
export function GameDetail({game, hidden, now, offStores, format}) {
  if (!game) {
    return (
      <View className="flex-1 px-[22px] py-[18px]">
        <Text className="font-num text-label text-dim tracking-[0.12em]">NO GAME SELECTED</Text>
      </View>
    );
  }
  const platform = game.platform === 'ps4' ? 'PS4' : 'PS5';
  const view = detailView(game, now, MAX_UNITS, offStores, format);
  const official = view.official;
  const stores = view.stores;
  return (
    <View className="flex-1 px-[22px] py-[18px] overflow-hidden">
      <View className="h-[32px] flex-row items-center gap-4">
        <Text className="flex-1 font-inter text-name text-fg truncate">{clip(gameLabel(game), NAME_BYTES)}</Text>
        <Text className="font-num text-label text-dim tracking-[0.12em]">{`${game.titleId} · ${platform}${hidden ? ' · HIDDEN' : ''}`}</Text>
      </View>
      <View className="h-[14px]" />
      <View className="flex-row gap-3">
        {view.tiles.map(tile => <Tile key={tile.label} tile={tile} />)}
      </View>
      <View className="h-[14px]" />
      <View className="flex-row gap-5">
        {official ? (
          <View className="w-[282px]">
            <View className="h-[20px]">
              <Text className={label}>{official.heading.toUpperCase()}</Text>
            </View>
            {official.rows.map((row, index) => <OfficialRow key={index} row={row} wide={isWide(official)} />)}
          </View>
        ) : null}
        {stores ? (
          <View className="flex-1 overflow-hidden">
            <View className="h-[20px]">
              <Text className={label}>{stores.heading.toUpperCase()}</Text>
            </View>
            {stores.rows.map((row, index) => <StoreRow key={index} row={row} wide={isWide(stores)} />)}
          </View>
        ) : null}
      </View>
      {view.changelog ? <Changelog block={view.changelog} /> : null}
    </View>
  );
}
