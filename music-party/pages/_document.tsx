import { ColorModeScript } from '@chakra-ui/react';
import { Head, Html, Main, NextScript } from 'next/document';

export default function Document() {
  return <Html lang="zh-CN"><Head /><body>
    <ColorModeScript initialColorMode="light" />
    <Main /><NextScript />
  </body></Html>;
}
