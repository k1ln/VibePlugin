// node tests/shot.mjs out.png [sound] [script] [WxH]
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs"; import { execFileSync } from "node:child_process"; import { tmpdir } from "node:os"; import { join } from "node:path";
const [out, sound = "", js = "", size = "1280x970"] = process.argv.slice(2);
const stub = `<script>window.vstai={setParam(){},onParam(c){window.__p=c},onDisplay(c){window.__d=c},noteOn(){},noteOff(){}}</script>`, run = `<script>setTimeout(()=>{try{${sound ? `__sawrise.load(${JSON.stringify(sound)});` : ""}${js}}catch(e){document.body.textContent=e.stack}},80)</script>`;
const f = join(mkdtempSync(join(tmpdir(), "saw-")), "s.html"); writeFileSync(f, readFileSync(new URL("../gui.html", import.meta.url), "utf8").replace("<body>", "<body>" + stub).replace("</body>", run + "</body>"));
execFileSync("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", ["--headless=new", "--disable-gpu", "--hide-scrollbars", "--window-size=" + size.replace("x", ","), "--virtual-time-budget=1500", "--screenshot=" + out, "file://" + f], { stdio: "ignore" });
