// Dodaje do wersji web ikonę i ustawienia "Do ekranu początkowego" dla iPhone'a
const fs = require('fs');
const [file, base] = process.argv.slice(2);
let html = fs.readFileSync(file, 'utf8');
const tags = [
  `<link rel="apple-touch-icon" href="${base}/apple-touch-icon.png">`,
  '<meta name="apple-mobile-web-app-capable" content="yes">',
  '<meta name="mobile-web-app-capable" content="yes">',
  '<meta name="apple-mobile-web-app-title" content="tradingjam">',
  '<meta name="apple-mobile-web-app-status-bar-style" content="black">',
  '<meta name="theme-color" content="#0b0f17">',
  '<style>html,body{background-color:#0b0f17}</style>',
  // 16.12.2026: czcionka Inter (z własnego serwera, bez Google Fonts) – wyrazista jak w aplikacjach bankowych.
  // Selektor #root * nadpisuje domyślną czcionkę systemową, ale nie ikony (mają czcionkę w stylu inline).
  `<link rel="preload" href="${base}/fonts/inter-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin>`,
  `<style>
@font-face{font-family:'Inter';font-style:normal;font-display:swap;font-weight:100 900;src:url(${base}/fonts/inter-latin-ext-wght-normal.woff2) format('woff2');unicode-range:U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF}
@font-face{font-family:'Inter';font-style:normal;font-display:swap;font-weight:100 900;src:url(${base}/fonts/inter-latin-wght-normal.woff2) format('woff2');unicode-range:U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD}
#root *{font-family:'Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,system-ui,sans-serif;font-feature-settings:'cv11','ss03';-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale;text-rendering:optimizeLegibility}
</style>`,
  // licznik odwiedzin (GoatCounter, bez ciasteczek)
  '<script data-goatcounter="https://tradingjam.goatcounter.com/count" async src="//gc.zgo.at/count.js"></script>',
].join('\n');
html = html.replace('</head>', tags + '\n</head>');
if (!/<title>/.test(html)) html = html.replace('</head>', '<title>tradingjam</title></head>');
else html = html.replace(/<title>[^<]*<\/title>/, '<title>tradingjam</title>');
fs.writeFileSync(file, html);
console.log('Dodano meta tagi do', file);
