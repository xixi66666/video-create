export const fonts = {
  sans: '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Source Han Sans SC", sans-serif',
  mono: '"Cascadia Mono", "Consolas", "SFMono-Regular", monospace',
};

export const palettes = {
  indigo: {bg: '#0E1230', ink: '#F4F6FF', muted: '#B8C0E8', accent: '#7C6CFF', accentSoft: '#2A2660', glow: '#3B2FB8'},
  amber: {bg: '#1B1308', ink: '#FFF7E8', muted: '#E6CFA6', accent: '#F5A524', accentSoft: '#4A3312', glow: '#B86E0A'},
  emerald: {bg: '#071A15', ink: '#F0FFF9', muted: '#A9D8C7', accent: '#2ED3A3', accentSoft: '#123B30', glow: '#0E8C6B'},
};

export function palette(name) {
  return palettes[name] ?? palettes.indigo;
}
