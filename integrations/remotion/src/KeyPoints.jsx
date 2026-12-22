import React from 'react';
import {AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig} from 'remotion';
import {fonts, palette} from './theme.js';

export const KeyPoints = ({title = '三个要点', point1 = '先确认主体动作', point2 = '再核对对白时标', point3 = '最后检查安全区', accent = 'indigo'}) => {
  const frame = useCurrentFrame();
  const {fps, durationInFrames} = useVideoConfig();
  const c = palette(accent);
  const titleIn = spring({frame, fps, config: {damping: 15, mass: 0.8}});
  const points = [point1, point2, point3];
  const exit = interpolate(frame, [durationInFrames - 14, durationInFrames - 1], [1, 0], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  const sweep = interpolate(frame, [0, durationInFrames], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});

  return (
    <AbsoluteFill style={{backgroundColor: c.bg, color: c.ink, fontFamily: fonts.sans, overflow: 'hidden'}}>
      <div style={{position: 'absolute', inset: 0, opacity: 0.3, backgroundImage: `linear-gradient(${c.accent}22 1px, transparent 1px), linear-gradient(90deg, ${c.accent}22 1px, transparent 1px)`, backgroundSize: '96px 96px', transform: `translateY(${-frame * 0.6}px)`}} />
      <div style={{position: 'absolute', width: 900, height: 900, borderRadius: '50%', right: -380, top: -360, background: `radial-gradient(circle, ${c.glow}88 0%, transparent 68%)`, transform: `scale(${0.9 + 0.2 * sweep})`}} />
      <div style={{position: 'relative', zIndex: 1, height: '100%', padding: '128px 96px', display: 'flex', flexDirection: 'column', opacity: exit}}>
        <div style={{display: 'flex', alignItems: 'center', gap: 18}}>
          <span style={{width: 54, height: 10, borderRadius: 99, background: c.accent}} />
          <span style={{fontSize: 34, letterSpacing: 6, fontWeight: 700, color: c.accent}}>要点清单</span>
        </div>
        <div style={{marginTop: 34, fontSize: 88, lineHeight: 1.18, fontWeight: 820, letterSpacing: -1, transform: `translateY(${interpolate(titleIn, [0, 1], [60, 0])}px)`, opacity: interpolate(titleIn, [0, 1], [0, 1]), overflowWrap: 'anywhere'}}>{title}</div>
        <div style={{marginTop: 64, display: 'flex', flexDirection: 'column', gap: 28}}>
          {points.map((text, index) => {
            const start = 22 + index * 22;
            const enter = spring({frame: Math.max(0, frame - start), fps, config: {damping: 15, mass: 0.75}});
            return (
              <div
                key={index}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 30,
                  padding: '34px 36px',
                  borderRadius: 30,
                  background: `${c.accentSoft}CC`,
                  border: `2px solid ${c.accent}55`,
                  opacity: interpolate(enter, [0, 1], [0, 1]),
                  transform: `translateX(${interpolate(enter, [0, 1], [90, 0])}px)`,
                }}
              >
                <span style={{width: 76, height: 76, borderRadius: 24, background: c.accent, color: c.bg, display: 'grid', placeItems: 'center', fontSize: 42, fontWeight: 850, flex: 'none'}}>{index + 1}</span>
                <span style={{fontSize: 44, lineHeight: 1.45, fontWeight: 650, overflowWrap: 'anywhere'}}>{text}</span>
              </div>
            );
          })}
        </div>
        <div style={{marginTop: 'auto', height: 8, borderRadius: 99, background: `${c.muted}26`, overflow: 'hidden'}}>
          <div style={{height: '100%', width: `${sweep * 100}%`, borderRadius: 99, background: c.accent}} />
        </div>
      </div>
    </AbsoluteFill>
  );
};
