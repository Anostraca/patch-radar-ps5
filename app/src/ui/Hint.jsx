// SPDX-License-Identifier: GPL-3.0-or-later
// A hint names a button by its picture: "(triangle) REFRESH ALL". The pictures are drawn by
// scripts/make-art.py at the size they are shown (36 render pixels high, 18 on screen), so they
// are copied to the screen as they are. One component for every hint keeps the gap and the height
// of the line the same everywhere.
import {memo} from 'react';
import {View, Text, Image} from '@ps5-react/core';
import triangle from '../../assets/buttons/triangle.png';
import circle from '../../assets/buttons/circle.png';
import cross from '../../assets/buttons/cross.png';
import square from '../../assets/buttons/square.png';
import l1 from '../../assets/buttons/l1.png';
import r1 from '../../assets/buttons/r1.png';
import l2 from '../../assets/buttons/l2.png';
import r2 from '../../assets/buttons/r2.png';
import dpadLr from '../../assets/buttons/dpad-lr.png';

const FACE = {triangle, circle, cross, square, 'dpad-lr': dpadLr}; // as wide as high; dpad-lr: the directional pad, left and right
const SHOULDER = {l1, r1, l2, r2};

// The text of a hint: the numeral face in capitals, grey, widely spaced.
const hintText = 'font-num text-label text-dim tracking-[0.12em]';

/** The picture of one button ('triangle', 'R2', ...); a button without a picture keeps its name. */
export const Glyph = memo(function Glyph({button}) {
  const name = String(button).toLowerCase();
  if (FACE[name]) return <Image source={FACE[name]} className="size-[18px]" />;
  if (SHOULDER[name]) return <Image source={SHOULDER[name]} className="w-[30px] h-[18px]" />;
  return <Text className={hintText}>{name.toUpperCase()}</Text>;
});

/**
 * One hint: the button's picture, then what it does.
 * @param {{button: string | string[], label?: string, lead?: boolean}} props
 *   `button`: a name or several (keep a list the same object between renders); `label`: the
 *   action, in capitals; `lead`: the label comes first ("CLOSE (circle) (R2)").
 */
export const Hint = memo(function Hint({button, label, lead = false}) {
  const names = Array.isArray(button) ? button : [button];
  const text = label ? <Text className={hintText}>{label}</Text> : null;
  return (
    <View className="h-[18px] flex-row items-center gap-[6px]">
      {lead ? text : null}
      {names.map(name => <Glyph key={name} button={name} />)}
      {lead ? null : text}
    </View>
  );
});
