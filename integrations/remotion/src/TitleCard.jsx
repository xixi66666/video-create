import React from 'react';
import {AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig} from 'remotion';
import {fonts, palette} from './theme.js';

export const TitleCard = ({kicker = '制作手记', title = '开场标题', subtitle = '一句话说明', accent = 'indigo'}) => {
  const frame = useCurrentFrame();
  const {fps, durationInFrames} = useVideoConfig();
  const c = palette(accent);
  const enter = spring({frame, fps, config: {damping: 14, mass: 0.8}});
  const line = interpolate(frame, [6, 38], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  const glow = interpolate(frame, [0, durationInFrames], [0.85, 1.12], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  const exit = interpolate(frame, [durationInFrames - 14, durationInFrames - 1], [1, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  return (
    <AbsoluteFill style={{backgroundColor: c.bg, color: c.ink, fontFamily: fonts.sans, overflow: 'hidden'}}>
      <div
        style={{
          position: 'absolute',
          width: 980,
          height: 980,
          right: -360,
          top: -280,
          borderRadius: '50%',
          background: `radial-gradient(circle, ${c.glow} 0%, transparent 68%)`,
          opacity: 0.55,
          transform: `scale(${glow}) rotate(${frame * 0.12}deg)`,
        }}
      />
      <div
        style={{
          position: 'absolute',
          width: 760,
          height: 760,
          left: -320,
          bottom: -260,
          borderRadius: '50%',
          background: `radial-gradient(circle, ${c.accentSoft} 0%, transparent 70%)`,
          opacity: 0.85,
          transform: `scale(${glow})`,
        }}
      />
      <div
        style={{
          position: 'absolute',
          inset: 56,
          borderRadius: 44,
          border: `2px solid ${c.accent}44`,
          transform: `scale(${interpolate(enter, [0, 1], [0.96, 1])})`,
        }}
      />
      <div style={{position: 'relative', zIndex: 1, padding: '0 104px', display: 'flex', flexDirection: 'column', justifyContent: 'center', height: '100%', opacity: exit}}>
        <div style={{display: 'flex', alignItems: 'center', gap: 20, opacity: interpolate(enter, [0, 1], [0, 1]), transform: `translateX(${interpolate(enter, [0, 1], [-46, 0])}px)`}}>
          <span style={{width: 56, height: 8, borderRadius: 99, background: c.accent}} />
          <span style={{fontSize: 34, letterSpacing: 8, color: c.accent, fontWeight: 700}}>{kicker}</span>
        </div>
        <div
          style={{
            marginTop: 42,
            fontSize: 108,
            lineHeight: 1.12,
            fontWeight: 800,
            letterSpacing: -2,
            transform: `translateY(${interpolate(enter, [0, 1], [110, 0])}px)`,
            opacity: interpolate(enter, [0, 1], [0, 1]),
            overflowWrap: 'anywhere',
          }}
        >
          {title}
        </div>
        <div style={{marginTop: 34, height: 8, width: `${line * 68}%`, borderRadius: 99, background: `linear-gradient(90deg, ${c.accent}, ${c.accent}22)`}} />
        <div
          style={{
            marginTop: 40,
            fontSize: 42,
            lineHeight: 1.5,
            color: c.muted,
            fontWeight: 500,
            opacity: interpolate(frame, [26, 48], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'}),
            transform: `translateY(${interpolate(frame, [26, 48], [28, 0], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'})}px)`,
            overflowWrap: 'anywhere',
          }}
        >
          {subtitle}
        </div>
      </div>
      <div style={{position: 'absolute', left: 104, right: 104, bottom: 88, height: 2, background: `${c.muted}33`}} />
      <div style={{position: 'absolute', left: 104, bottom: 80, width: `${interpolate(frame, [0, durationInFrames], [0, 100], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'})}%`, maxWidth: 'calc(100% - 208px)', height: 6, borderRadius: 99, background: c.accent, opacity: 0.8}} />
    </AbsoluteFill>
  );
};
