import React from 'react';
import {AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig} from 'remotion';
import {fonts, palette} from './theme.js';

export const DataCard = ({eyebrow = '关键数据', value = '38', unit = '%', title = '完播率提升', note = '对比上期 5 条作品', accent = 'indigo'}) => {
  const frame = useCurrentFrame();
  const {fps, durationInFrames} = useVideoConfig();
  const c = palette(accent);
  const pop = spring({frame, fps, config: {damping: 13, mass: 0.9}});
  const bar = interpolate(frame, [18, 78], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  const noteIn = interpolate(frame, [42, 66], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  const exit = interpolate(frame, [durationInFrames - 14, durationInFrames - 1], [1, 0], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  const ring = interpolate(frame, [8, 86], [0, 0.78], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  const radius = 128;
  const circumference = 2 * Math.PI * radius;

  return (
    <AbsoluteFill style={{backgroundColor: c.bg, color: c.ink, fontFamily: fonts.sans, overflow: 'hidden'}}>
      <div style={{position: 'absolute', inset: 0, background: `radial-gradient(circle at 82% 12%, ${c.glow}66 0%, transparent 46%), radial-gradient(circle at 8% 88%, ${c.accentSoft}AA 0%, transparent 52%)`}} />
      <div style={{position: 'relative', zIndex: 1, height: '100%', padding: '120px 96px', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', opacity: exit}}>
        <div>
          <div style={{display: 'flex', alignItems: 'center', gap: 18}}>
            <span style={{width: 46, height: 46, borderRadius: 14, background: c.accent, display: 'inline-block', transform: `rotate(${interpolate(pop, [0, 1], [-30, 0])}deg) scale(${interpolate(pop, [0, 1], [0.4, 1])})`}} />
            <span style={{fontSize: 34, letterSpacing: 6, fontWeight: 700, color: c.accent}}>{eyebrow}</span>
          </div>
          <div style={{marginTop: 54, fontSize: 72, lineHeight: 1.2, fontWeight: 750, overflowWrap: 'anywhere'}}>{title}</div>
        </div>
        <div style={{display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 40}}>
          <div style={{display: 'flex', alignItems: 'baseline', gap: 10, transform: `scale(${interpolate(pop, [0, 1], [0.72, 1])})`, transformOrigin: 'left center'}}>
            <span style={{fontSize: 250, lineHeight: 0.95, fontWeight: 850, letterSpacing: -8, color: c.ink}}>{value}</span>
            <span style={{fontSize: 78, fontWeight: 750, color: c.accent}}>{unit}</span>
          </div>
          <svg width="320" height="320" viewBox="0 0 320 320" aria-hidden="true">
            <circle cx="160" cy="160" r={radius} fill="none" stroke={`${c.muted}33`} strokeWidth="24" />
            <circle
              cx="160"
              cy="160"
              r={radius}
              fill="none"
              stroke={c.accent}
              strokeWidth="24"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={circumference * (1 - ring)}
              transform="rotate(-90 160 160)"
            />
            <circle cx="160" cy="160" r="58" fill={c.accentSoft} opacity={0.9} />
            <circle cx="160" cy="160" r={28 + 8 * Math.sin(frame / 7)} fill={c.accent} opacity="0.9" />
          </svg>
        </div>
        <div>
          <div style={{height: 16, borderRadius: 99, background: `${c.muted}26`, overflow: 'hidden'}}>
            <div style={{height: '100%', width: `${bar * 100}%`, borderRadius: 99, background: `linear-gradient(90deg, ${c.accent}, ${c.glow})`}} />
          </div>
          <div style={{marginTop: 34, fontSize: 40, lineHeight: 1.5, color: c.muted, opacity: noteIn, transform: `translateY(${interpolate(noteIn, [0, 1], [24, 0])}px)`, overflowWrap: 'anywhere'}}>{note}</div>
        </div>
      </div>
    </AbsoluteFill>
  );
};
