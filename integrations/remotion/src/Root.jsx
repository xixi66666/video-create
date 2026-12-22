import React from 'react';
import {Composition} from 'remotion';
import {TitleCard} from './TitleCard.jsx';
import {DataCard} from './DataCard.jsx';
import {KeyPoints} from './KeyPoints.jsx';

export const RemotionRoot = () => (
  <>
    <Composition
      id="TitleCard"
      component={TitleCard}
      durationInFrames={90}
      fps={30}
      width={1080}
      height={1920}
      defaultProps={{kicker: '制作手记', title: '开场标题', subtitle: '一句话说明', accent: 'indigo'}}
    />
    <Composition
      id="DataCard"
      component={DataCard}
      durationInFrames={120}
      fps={30}
      width={1080}
      height={1920}
      defaultProps={{eyebrow: '关键数据', value: '38', unit: '%', title: '完播率提升', note: '对比上期 5 条作品', accent: 'indigo'}}
    />
    <Composition
      id="KeyPoints"
      component={KeyPoints}
      durationInFrames={150}
      fps={30}
      width={1080}
      height={1920}
      defaultProps={{title: '三个要点', point1: '先确认主体动作', point2: '再核对对白时标', point3: '最后检查安全区', accent: 'indigo'}}
    />
  </>
);
