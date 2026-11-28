import "@applemusic-like-lyrics/core/style.css";
import "../styles/stage.css";
import "../styles/globals.css";
import "../styles/vendor/glasswork.css";
import "../styles/glass.css";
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
