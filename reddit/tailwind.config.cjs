/** Same theme as the hosted version's inline Tailwind config. */
module.exports = {
  content: ['./public/*.html', './src/client/**/*.{js,ts}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'system-ui', 'sans-serif'],
        mono: ['JetBrains Mono', 'monospace'],
      },
    },
  },
}
