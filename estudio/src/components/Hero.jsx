import { memo } from 'react';
import Aurora from '../bits/Aurora/Aurora.jsx';
import BlurText from '../bits/BlurText/BlurText.jsx';
import ShinyText from '../bits/ShinyText/ShinyText.jsx';

// memo: o App re-renderiza a cada evento de progresso; o topo animado só precisa mudar quando pausa/retoma
function Hero({ paused }) {
  return (
    <header className="hero">
      <div className="hero-bg" aria-hidden="true">
        <Aurora colorStops={['#3b0812', '#d4213d', '#1a0509']} amplitude={0.8} blend={0.55} speed={0.6} height={0.5}
          mouseInteraction={false} paused={paused} opacity={0.85} />
      </div>
      <div className="hero-inner">
        <div className="brand-chip"><span className="dot" />Dark Generator</div>
        <h1 className="sr-only">Estúdio de Clipe</h1>
        <div aria-hidden="true">
          <BlurText text="Estúdio de Clipe" className="hero-title" animateBy="words" delay={120} trigger="load" />
        </div>
        <p className="hero-sub">
          <ShinyText text="Música + capa → lyric video com letra sincronizada, vertical, Shorts e textos para publicar."
            color="#b4b2ad" shineColor="#ffffff" speed={3.2} delay={1.2} disabled={paused} />
        </p>
        <p className="hero-note">Tudo roda no seu navegador: nenhum arquivo sai do seu computador.</p>
      </div>
    </header>
  );
}

export default memo(Hero);
