import React from 'react';
import Svg, { Circle, Path, Rect } from 'react-native-svg';

export default function QProofGlyph({ name, color, size = 22 }: {
  name: 'add' | 'more' | 'bitcoin' | 'vault' | 'copy';
  color: string;
  size?: number;
}) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" accessible={false}>
      {name === 'more' ? [5, 12, 19].map(x => <Circle key={x} cx={x} cy={12} r={1.75} fill={color} />) : (
        <>
          {name === 'copy' && <Rect x={8} y={8} width={12} height={12} rx={2.5} stroke={color} strokeWidth={1.7} />}
          <Path d={{
            add: 'M12 5v14M5 12h14',
            bitcoin: 'M9 4.5v3M13 4.5v3M9 16.5v3M13 16.5v3M7 7.5h6a2.25 2.25 0 0 1 0 4.5H9m-2 4.5h7a2.25 2.25 0 0 0 0-4.5h-1M9 7.5v9',
            vault: 'M12 3 4.5 6v5.5c0 4.3 2.7 7.3 7.5 9.5 4.8-2.2 7.5-5.2 7.5-9.5V6L12 3Zm0 8.5v3M10.5 11.5a1.5 1.5 0 1 1 3 0 1.5 1.5 0 0 1-3 0Z',
            copy: 'M5 16a2 2 0 0 1-2-2V6a3 3 0 0 1 3-3h8a2 2 0 0 1 2 2',
          }[name]} fill="none" stroke={color} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
        </>
      )}
    </Svg>
  );
}
