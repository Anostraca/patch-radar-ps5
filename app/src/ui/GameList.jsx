// SPDX-License-Identifier: GPL-3.0-or-later
// Left pane: the installed games, one fixed-height focusable row each, windowed by VirtualList.
import {memo, useCallback, useEffect} from 'react';
import {View, Text, ScrollView, VirtualList, useIsFocused} from '@ps5-react/core';
import {clip, gameLabel, rowStatus} from './format.js';
import {Glyph} from './Hint.jsx';
import {newestInFormat} from './model.js';

const ROW_HEIGHT = 42; // logical px; must match h-[42px] of the row
// The viewport is eleven whole rows tall (11 * 42, h-[462px] below) and stops on row starts
// (revealSnap + scrollAnchor on every row), so no row is ever drawn cut in half.
const NAME_BYTES = 120;

// Rows are keyed by position, not by game: when a refresh re-sorts the list, the row under the
// cursor stays mounted and focused and shows the game that moved there (a row keyed by game would
// unmount with focus on it, and focus would jump to a neighbour).
const keyOf = (game, index) => `row-${index}`;

// One piece of a row's status in the numeral face, coloured by tone: 'plain' | 'dim' | 'update' |
// 'official' | 'warn'. A version to get stands out in the heavier cut.
function Piece({tone, text}) {
  return (
    <Text className={tone === 'update' ? 'font-head text-row text-neon'
      : tone === 'official' ? 'font-head text-row text-official'
        : tone === 'warn' ? 'font-num text-row text-warn'
          : tone === 'dim' ? 'font-num text-row text-dim'
            : 'font-num text-row text-fg'}>{text}</Text>
  );
}

// Inside the focusable row: tells the app which game is under the cursor, also when the game shown
// by the focused row changes without a focus move. The name takes the room the status leaves; the
// status stands at the right edge.
function RowContent({game, format, onFocusTitle}) {
  const focused = useIsFocused();
  const titleId = game.titleId;
  useEffect(() => {
    if (focused) onFocusTitle(titleId);
  }, [focused, titleId, onFocusTitle]);
  return (
    <>
      <Text className="flex-1 font-inter text-row text-fg truncate">{clip(gameLabel(game), NAME_BYTES)}</Text>
      {rowStatus(game, newestInFormat(game, format)).map((piece, index) => <Piece key={index} tone={piece.tone} text={piece.text} />)}
    </>
  );
}

// `game` is a GameView; the app hands out the same object while nothing about the game changed,
// so an unchanged row is not drawn again. The row under the cursor has a bar at its left edge and
// a tinted ground. The row answers to its title ID, so that the app can put the cursor back on a
// game whose row moved (see App.jsx).
const GameRow = memo(function GameRow({game, format, onFocusTitle}) {
  return (
    <View focusable scrollAnchor focusKey={game.titleId} onFocus={() => onFocusTitle(game.titleId)}
      className="flex-1 h-[42px] flex-row items-center gap-[6px] pl-3 pr-4 border-l-4 border-transparent
        focused:border-neon focused:bg-neon/15">
      <RowContent game={game} format={format} onFocusTitle={onFocusTitle} />
    </View>
  );
});

/**
 * @param {{rows: object[], format: string, emptyText: string, emptyButton?: string | null,
 *   onFocusTitle: (titleId: string | null) => void}} props
 *   `rows` are GameViews in display order; `onFocusTitle` must be stable. `format` is the format
 *   filter's value: with one chosen a row shows the newest newer version in that format, and looks as
 *   under ANY when no store lists one. `emptyButton`: the
 *   button that hides the selected game, named after `emptyText` when the list of hidden games is empty.
 */
export const GameList = memo(function GameList({rows, format, emptyText, emptyButton = null, onFocusTitle}) {
  const renderItem = useCallback(({item}) => <GameRow game={item} format={format} onFocusTitle={onFocusTitle} />, [format, onFocusTitle]);

  if (rows.length === 0) {
    // Always something focusable: without a focused element the buttons do not reach the screen.
    return (
      <View focusable autoFocus onFocus={() => onFocusTitle(null)}
        className="h-[42px] flex-row items-center gap-[10px] pl-3 pr-4 border-l-4 border-transparent focused:border-neon">
        <Text className="font-inter text-table text-dim">{emptyText}</Text>
        {emptyButton ? <Glyph button={emptyButton} /> : null}
        {emptyButton ? <Text className="font-inter text-table text-dim">hides the selected game.</Text> : null}
      </View>
    );
  }
  return (
    <ScrollView className="h-[462px]" revealSnap revealInsets={{top: 0, bottom: 0}}>
      <VirtualList data={rows} keyExtractor={keyOf} renderItem={renderItem} itemHeight={ROW_HEIGHT} />
    </ScrollView>
  );
});
