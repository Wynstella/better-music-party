// Build-time only. Ship the exact palette function used by Music Party.
// No browser runtime or webview is required by the player.
const path = require("node:path")
const fs = require("node:fs")
const out = path.resolve(process.argv[2])
const web = path.resolve(__dirname, "../../music-party")
const ts = require(path.join(web, "node_modules/typescript"))
const content = fs.readFileSync(path.join(web, "src/utils/covercolor.ts"), "utf8")
const result = ts.transpileModule(content.replace("from 'colorthief'", "from './colorthief.cjs'"), {
  compilerOptions: {target:ts.ScriptTarget.ES2022, module:ts.ModuleKind.CommonJS}
})
fs.mkdirSync(out,{recursive:true})
fs.writeFileSync(path.join(out,"covercolor.cjs"), result.outputText)
const vendor=path.join(web, "node_modules/colorthief")
fs.copyFileSync(path.join(vendor,"dist/index.browser.cjs"),path.join(out,"colorthief.cjs"))
fs.copyFileSync(path.join(vendor,"LICENSE"),path.join(out,"LICENSE-ColorThief"))
const shaders=path.join(web,"node_modules/.pnpm/@paper-design+shaders@0.0.82/node_modules/@paper-design/shaders/dist")
for (const file of ["LICENSE","NOTICE"]) fs.copyFileSync(path.resolve(shaders,"..",file),path.join(out,file+"-PaperShaders"))
fs.copyFileSync(path.join(__dirname,"palette.cjs"),path.join(out,"palette.cjs"))

