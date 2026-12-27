import { memo } from 'react'
const sq = (x: number) => x * x
function point(i: number, j: number) {
  const u = i / 92,
    v = j / 50
  const h = (cx: number, cy: number, s: number) => Math.exp(-sq((u - cx) / s) - sq((v - cy) / (s * 1.6)))
  const z =
    150 * h(0.63, 0.43, 0.145) +
    81 * h(0.96, 0.64, 0.17) +
    56 * h(0.39, 0.71, 0.13) +
    24 * h(0.28, 0.3, 0.21) +
    4 * Math.sin(u * 24 + v * 18)
  return [Math.round(u * 850 - v * 135), Math.round(103 + v * 194 - z)]
}
function Terrain() {
  const [x, y] = point(58, 20)
  return (
    <svg className="terrain" viewBox="0 0 715 265" preserveAspectRatio="xMaxYMid slice" aria-hidden>
      <defs>
        <linearGradient id="face" x2=".25" y2="1">
          <stop stopColor="#a689ff" />
          <stop offset=".4" stopColor="#6247ef" />
          <stop offset="1" stopColor="#21194f" />
        </linearGradient>
        <linearGradient id="grid">
          <stop stopColor="#5855d7" />
          <stop offset=".4" stopColor="#8473ff" />
          <stop offset=".7" stopColor="#dab4ff" />
          <stop offset="1" stopColor="#8277fe" />
        </linearGradient>
        <radialGradient id="halo">
          <stop stopColor="#ae8aff" stopOpacity=".68" />
          <stop offset="1" stopColor="#7257ff" stopOpacity="0" />
        </radialGradient>
        <pattern id="dots" patternUnits="userSpaceOnUse" width="19" height="19">
          <circle cx="5" cy="5" r=".75" fill="#c2b3ff" opacity=".46" />
        </pattern>
      </defs>
      <rect width="715" height="265" fill="url(#dots)" />
      <ellipse cx={x} cy={y + 32} rx="286" ry="184" fill="url(#halo)" />
      {Array.from({ length: 49 }, (_, j) => {
        const line = (n: number) => Array.from({ length: 93 }, (_, i) => point(i, n))
        return (
          <g key={j}>
            <polygon
              points={[...line(j), ...line(j + 1).reverse()].join(' ')}
              fill={j < 21 ? '#5740d4' : '#251c65'}
              fillOpacity=".88"
            />
            <polyline
              points={line(j).join(' ')}
              stroke="url(#grid)"
              fill="none"
              opacity={Math.max(0.22, 1 - j / 62)}
              strokeWidth="1.25"
            />
            <path
              d={line(j)
                .map((p, i) => 'M' + p + 'L' + point(i, j + 1))
                .join('')}
              stroke="#ada0ff"
              strokeOpacity=".5"
              strokeWidth=".65"
            />
          </g>
        )
      })}
      {[
        [x, y + 2, 45],
        [...point(37, 34), 27],
        [...point(81, 32), 34],
      ].map(([a, b, len], i) => (
        <g key={i}>
          <ellipse cx={a} cy={b} rx="17" ry="6" fill="#ae87ff" stroke="#e4d6ff" opacity=".75" />
          <path d={'M' + a + ' ' + b + 'v-' + len} stroke="white" opacity=".9" />
          <circle cx={a} cy={b - len} r="22" fill="url(#halo)" />
          <circle cx={a} cy={b - len} r="5" fill="white" />
          <circle cx={a} cy={b - len} r="10" stroke="white" opacity=".5" fill="none" />
        </g>
      ))}
    </svg>
  )
}
export default memo(Terrain)
