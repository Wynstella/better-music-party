import "@applemusic-like-lyrics/core/style.css";
import "../styles/stage.css";
import "../styles/globals.css";
import "../styles/vendor/glasswork.css";
import "../styles/glass.css";
import "../styles/controls-motion.css";
import "../styles/open-room.css";
import "../styles/room-surfaces.css";
import "../styles/room-social.css";
import "../styles/player-capsule.css";
import "../styles/room-edge-layout.css";
import "../styles/room-monet.css";
import "../styles/monet-lyrics.css";
import "../styles/windows.css";
import "../styles/ui-polish.css";
import "../styles/yearbook.css";
import type { AppProps } from "next/app";
import { PartyThemeProvider } from '../src/theme';
import { AtmosphereProvider } from '../src/components/atmosphere';
import { Glasswork } from '../src/components/glasswork';

export default function App({ Component, pageProps }: AppProps) {
  return (
    <PartyThemeProvider>
      <AtmosphereProvider>
        <Glasswork />
        <Component {...pageProps} />
      </AtmosphereProvider>
    </PartyThemeProvider>
  );
}
