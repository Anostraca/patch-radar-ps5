// SPDX-License-Identifier: GPL-3.0-or-later
// Left pane: the installed games, one fixed-height focusable row each, windowed by VirtualList.
import {memo, useCallback, useEffect} from 'react';
import {View, Text, ScrollView, VirtualList, useIsFocused} from '@ps5-react/core';
import {clip, gameLabel, rowStatus} from './format.js';

const ROW_HEIGHT = 44; // logical px; must match h-[44px] of the row
// The viewport is eleven whole rows tall (11 * 44, h-[484px] below) and stops on row starts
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
function RowContent({game, onFocusTitle}) {
  const focused = useIsFocused();
  const titleId = game.titleId;
  useEffect(() => {
    if (focused) onFocusTitle(titleId);
  }, [focused, titleId, onFocusTitle]);
  return (
    <>
      <Text className="flex-1 font-inter text-row text-fg truncate">{clip(gameLabel(game), NAME_BYTES)}</Text>
      {rowStatus(game).map((piece, index) => <Piece key={index} tone={piece.tone} text={piece.text} />)}
    </>
  );
}

// `game` is a GameView; the app hands out the same object while nothing about the game changed,
// so an unchanged row is not drawn again. The row under the cursor has a bar at its left edge and
// a tinted ground.
const GameRow = memo(function GameRow({game, onFocusTitle}) {
  return (
    <View focusable scrollAnchor onFocus={() => onFocusTitle(game.titleId)}
      className="flex-1 h-[44px] flex-row items-center gap-[6px] pl-3 pr-4 border-l-4 border-transparent
        focused:border-neon focused:bg-neon/15">
      <RowContent game={game} onFocusTitle={onFocusTitle} />
    </View>
  );
});

/**
 * @param {{rows: object[], emptyText: string, onFocusTitle: (titleId: string | null) => void}} props
 *   `rows` are GameViews in display order; `onFocusTitle` must be stable.
 */
export const GameList = memo(function GameList({rows, emptyText, onFocusTitle}) {
  const renderItem = useCallback(({item}) => <GameRow game={item} onFocusTitle={onFocusTitle} />, [onFocusTitle]);

  if (rows.length === 0) {
    // Always something focusable: without a focused element the buttons do not reach the screen.
    return (
      <View focusable autoFocus onFocus={() => onFocusTitle(null)}
        className="h-[44px] justify-center pl-3 pr-4 border-l-4 border-transparent focused:border-neon">
        <Text className="font-inter text-table text-dim truncate">{emptyText}</Text>
      </View>
    );
  }
  return (
    <ScrollView className="h-[484px]" revealSnap revealInsets={{top: 0, bottom: 0}}>
      <VirtualList data={rows} keyExtractor={keyOf} renderItem={renderItem} itemHeight={ROW_HEIGHT} />
    </ScrollView>
  );
});
