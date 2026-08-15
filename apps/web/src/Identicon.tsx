export function Identicon({
  bytes,
  size = 40,
  className = '',
}: {
  bytes: number[] | Uint8Array;
  size?: number;
  className?: string;
}) {
  const raw = Array.from(bytes);
  if (raw.length === 0) {
    return <span className={`mini-identicon ${className}`}>▒</span>;
  }

  // Derive palette from initial bytes
  const hueByte = raw[0] ?? 0;
  const colorMap = ['#B869FF', '#50D9FF', '#FF8708', '#82EC3E', '#FF4D6D', '#FFC83B'];
  const fgColor = colorMap[hueByte % colorMap.length] ?? '#B869FF';
  const bgColor = '#0E0E19';

  // 5x5 symmetric grid (3 columns determine all 5)
  // 15 bits needed for 5 rows x 3 columns
  const grid: boolean[][] = [];
  let byteIndex = 1;
  let bitIndex = 0;

  for (let row = 0; row < 5; row++) {
    const rowCells: boolean[] = [];
    for (let col = 0; col < 3; col++) {
      const byte = raw[byteIndex % raw.length] ?? 0;
      const bit = ((byte >> bitIndex) & 1) === 1;
      rowCells.push(bit);
      bitIndex++;
      if (bitIndex >= 8) {
        bitIndex = 0;
        byteIndex++;
      }
    }
    // Mirror: col 3 = col 1, col 4 = col 0
    grid.push([rowCells[0]!, rowCells[1]!, rowCells[2]!, rowCells[1]!, rowCells[0]!]);
  }

  return (
    <svg
      className={`ono-identicon ${className}`}
      width={size}
      height={size}
      viewBox="0 0 5 5"
      aria-hidden="true"
      style={{
        display: 'inline-block',
        verticalAlign: 'middle',
        backgroundColor: bgColor,
        border: '1px solid #302D3E',
        imageRendering: 'pixelated',
        flexShrink: 0,
      }}
    >
      {grid.map((row, rIdx) =>
        row.map((active, cIdx) =>
          active ? (
            <rect
              key={`${rIdx}-${cIdx}`}
              x={cIdx}
              y={rIdx}
              width="1"
              height="1"
              fill={fgColor}
            />
          ) : null,
        ),
      )}
    </svg>
  );
}
